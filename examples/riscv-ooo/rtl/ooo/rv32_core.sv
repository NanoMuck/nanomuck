// =============================================================================
// rv32_core.sv — out-of-order speculative RV32IM core (Tomasulo + ROB +
// register renaming + branch prediction). Drop-in replacement for the
// in-order core: EXACT v1 port contract (SPEC_OOO §0).
//
// Pipeline: F1 (PC select + predict) -> F2 (imem rdata, skid) -> DEC ->
// REN (RAT + free list + ROB/RS/STQ alloc) -> ISSUE (RS wakeup & select) ->
// EX (ALU 1c | MDU multi | LSU 2c) -> CDB (1 broadcast port, arbitrated
// CSR-commit > MDU > LSU > ALU) -> COMPLETE (ROB done) -> COMMIT (head,
// in-order; traps precise; CSR ops + MRET execute here; stores write dmem
// only here).
//
// This top level wires the stages, arbitrates the single CDB, and hosts the
// OOO_DEBUG performance counters.
// =============================================================================
`include "ooo_defs.vh"

module rv32_core (
  input  wire        clk,
  input  wire        resetn,
  output wire [31:0] imem_addr,
  input  wire [31:0] imem_rdata,
  output wire [31:0] dmem_addr,
  output wire [31:0] dmem_wdata,
  output wire [3:0]  dmem_wstrb,
  output wire        dmem_req,
  input  wire [31:0] dmem_rdata,
  output wire        trap_taken
);

  // ------------------------------------------------------------------
  // Inter-stage wires
  // ------------------------------------------------------------------
  // fetch <-> decode
  wire        f2_valid, f2_pred_taken, f2_btb_hit;
  wire [31:0] f2_pc, f2_instr, f2_pred_target;
  wire [`GHR_W-1:0] f2_ghr_snap;
  wire [1:0]  f2_btb_type;
  wire        dec_ready;
  wire        dec_red_valid;
  wire [31:0] dec_red_target;

  // decode -> rename bundle
  wire        d_valid, d_b_imm, d_uses_rs1, d_uses_rs2, d_rd_valid;
  wire        d_pred_taken, d_is_call, d_is_ret, d_need_rs, d_need_stq;
  wire [31:0] d_pc, d_imm, d_pred_target;
  wire [1:0]  d_fu, d_a_sel;
  wire [3:0]  d_alu_op, d_exc;
  wire [2:0]  d_f3, d_op_type;
  wire [4:0]  d_rs1, d_rs2, d_rd;
  wire [`GHR_W-1:0] d_ghr_snap;
  wire [11:0] d_csr_addr;
  wire        ren_ready;

  // rename -> ROB
  wire        ren_rob_valid, rob_rd_valid, rob_full;
  wire [31:0] rob_pc;
  wire [2:0]  rob_op_type;
  wire [4:0]  rob_rd;
  wire [`PREG_W-1:0] rob_pd_new, rob_pd_old;
  wire [3:0]  rob_exc;
  wire [`GHR_W-1:0] rob_ghr_snap;
  wire [`RAS_W-1:0] rob_ras_snap;
  wire [11:0] rob_csr_addr;
  wire [2:0]  rob_csr_f3;
  wire [4:0]  rob_rs1;
  wire [`ROB_W-1:0] rob_tail, rob_head;

  // rename -> RS
  wire        ren_rs_valid, rs_dest_valid, rs_r1, rs_r2, rs_pred_taken, rs_full;
  wire [1:0]  rs_fu, rs_a_sel, rs_brj;
  wire [3:0]  rs_alu_op;
  wire [2:0]  rs_f3;
  wire [31:0] rs_pc, rs_imm, rs_v1, rs_v2, rs_pred_target;
  wire [`PREG_W-1:0] rs_pd_tag, rs_q1, rs_q2;
  wire [`ROB_W-1:0] rs_rob_idx;
  wire [`GHR_W-1:0] rs_ghr_snap;

  // rename -> STQ
  wire        ren_stq_valid, stq_r1, stq_r2, stq_full;
  wire [`ROB_W-1:0] stq_rob_idx;
  wire [`PREG_W-1:0] stq_q1, stq_q2;
  wire [31:0] stq_v1, stq_v2, stq_imm;
  wire [2:0]  stq_f3;

  // RS issue bundles
  wire        iss_alu_valid, iss_alu_dest_valid, iss_alu_pred_taken, alu_accept;
  wire [3:0]  iss_alu_op;
  wire [2:0]  iss_alu_f3;
  wire [1:0]  iss_alu_a_sel, iss_alu_brj;
  wire [31:0] iss_alu_pc, iss_alu_imm, iss_alu_v1, iss_alu_v2, iss_alu_pred_target;
  wire [`PREG_W-1:0] iss_alu_pd_tag;
  wire [`ROB_W-1:0] iss_alu_rob_idx;
  wire [`GHR_W-1:0] iss_alu_ghr_snap;

  wire        iss_mdu_valid, mdu_accept;
  wire [2:0]  iss_mdu_f3;
  wire [31:0] iss_mdu_v1, iss_mdu_v2;
  wire [`PREG_W-1:0] iss_mdu_pd_tag;
  wire [`ROB_W-1:0] iss_mdu_rob_idx;

  wire        iss_ld_valid, lsu_accept;
  wire [2:0]  iss_ld_f3;
  wire [31:0] iss_ld_v1, iss_ld_imm;
  wire [`PREG_W-1:0] iss_ld_pd_tag;
  wire [`ROB_W-1:0] iss_ld_rob_idx;

  // CDB
  wire        cdb_valid;
  wire [`PREG_W-1:0] cdb_tag;
  wire [31:0] cdb_value;
  wire [`ROB_W-1:0] cdb_rob;

  wire        alu_cdb_req, mdu_cdb_req, lsu_cdb_req, csr_cdb_valid;
  wire [`PREG_W-1:0] alu_cdb_tag, mdu_cdb_tag, lsu_cdb_tag, csr_cdb_tag;
  wire [31:0] alu_cdb_value, mdu_cdb_value, lsu_cdb_value, csr_cdb_value;
  wire [`ROB_W-1:0] alu_cdb_rob, mdu_cdb_rob, lsu_cdb_rob;
  wire        alu_cdb_grant, mdu_cdb_grant, lsu_cdb_grant;

  // branch resolution / predictor update
  wire        br_mispredict, bru_valid, bru_taken, bru_is_branch, bru_is_jal, bru_is_jalr;
  wire [`ROB_W-1:0] br_mis_rob;
  wire [31:0] br_mis_target, bru_pc, bru_target;
  wire [`GHR_W-1:0] bru_ghr_snap;

  // recovery / flush
  wire        flush_valid, recovery_busy, tflush;
  wire [`ROB_W-1:0] flush_idx;
  wire        ex_red_valid, com_red_valid;
  wire [31:0] ex_red_target, com_red_target;
  wire        walk_valid, walk_rd_valid;
  wire [4:0]  walk_rd;
  wire [`PREG_W-1:0] walk_pd_old, walk_pd_new;

  // commit
  wire        com_valid, com_rd_valid, com_store_valid, minstret_inc;
  wire [4:0]  com_rd;
  wire [`PREG_W-1:0] com_pd_new, com_pd_old;
  wire [`ROB_W-1:0] com_store_rob;

  // RAS
  wire        ras_push_valid, ras_pop_valid, ras_restore_valid;
  wire [31:0] ras_push_data;
  wire [`RAS_W-1:0] ras_restore_ptr, ras_ptr;

  // CSR
  wire [4:0]  csr_rs1_arch;
  wire [`PREG_W-1:0] csr_rs1_tag;
  wire [31:0] csr_operand, csr_wdata, csr_rdata, csr_mtvec, csr_mepc;
  wire [11:0] csr_addr;
  wire [2:0]  csr_f3;
  wire        csr_we, trap_en, mret_en;
  wire [31:0] trap_pc, trap_cause;

  // PRF
  wire [`PREG_W-1:0] prf_raddr1, prf_raddr2, trace_raddr;
  wire [31:0] prf_rdata1, prf_rdata2, prf_rdata3, trace_rdata;

  // store done (STQ -> ROB)
  wire        stq_done_valid;
  wire [`ROB_W-1:0] stq_done_rob;

  // ------------------------------------------------------------------
  // CDB arbitration: CSR-commit > MDU > LSU > ALU (losers hold)
  // ------------------------------------------------------------------
  assign cdb_valid = csr_cdb_valid || mdu_cdb_req || lsu_cdb_req || alu_cdb_req;
  assign {cdb_tag, cdb_value, cdb_rob} =
      csr_cdb_valid ? {csr_cdb_tag, csr_cdb_value, com_store_rob} :  // rob unused
      mdu_cdb_req   ? {mdu_cdb_tag, mdu_cdb_value, mdu_cdb_rob} :
      lsu_cdb_req   ? {lsu_cdb_tag, lsu_cdb_value, lsu_cdb_rob} :
                      {alu_cdb_tag, alu_cdb_value, alu_cdb_rob};

  assign mdu_cdb_grant = !csr_cdb_valid && mdu_cdb_req;
  assign lsu_cdb_grant = !csr_cdb_valid && !mdu_cdb_req && lsu_cdb_req;
  assign alu_cdb_grant = !csr_cdb_valid && !mdu_cdb_req && !lsu_cdb_req && alu_cdb_req;

  // flush broadcast to decode (kills the decode bundle)
  wire dec_flush = ex_red_valid || com_red_valid;

  // ------------------------------------------------------------------
  // Front-end
  // ------------------------------------------------------------------
  ooo_fetch u_fetch (
    .clk(clk), .resetn(resetn),
    .imem_addr(imem_addr), .imem_rdata(imem_rdata),
    .dec_ready(dec_ready),
    .com_red_valid(com_red_valid), .com_red_target(com_red_target),
    .ex_red_valid(ex_red_valid),   .ex_red_target(ex_red_target),
    .dec_red_valid(dec_red_valid), .dec_red_target(dec_red_target),
    .f2_valid(f2_valid), .f2_pc(f2_pc), .f2_instr(f2_instr),
    .f2_pred_taken(f2_pred_taken), .f2_pred_target(f2_pred_target),
    .f2_ghr_snap(f2_ghr_snap),
    .f2_btb_hit(f2_btb_hit), .f2_btb_type(f2_btb_type),
    .bru_valid(bru_valid), .bru_taken(bru_taken), .bru_pc(bru_pc),
    .bru_target(bru_target), .bru_is_branch(bru_is_branch),
    .bru_is_jal(bru_is_jal), .bru_is_jalr(bru_is_jalr),
    .bru_ghr_snap(bru_ghr_snap), .bru_mispredict(br_mispredict),
    .ras_push_valid(ras_push_valid), .ras_push_data(ras_push_data),
    .ras_pop_valid(ras_pop_valid),
    .ras_restore_valid(ras_restore_valid), .ras_restore_ptr(ras_restore_ptr),
    .ras_ptr_o(ras_ptr)
  );

  ooo_decode u_decode (
    .clk(clk), .resetn(resetn),
    .f2_valid(f2_valid), .f2_pc(f2_pc), .f2_instr(f2_instr),
    .f2_pred_taken(f2_pred_taken), .f2_pred_target(f2_pred_target),
    .f2_ghr_snap(f2_ghr_snap),
    .f2_btb_hit(f2_btb_hit), .f2_btb_type(f2_btb_type),
    .dec_ready(dec_ready),
    .dec_red_valid(dec_red_valid), .dec_red_target(dec_red_target),
    .flush(dec_flush),
    .d_valid(d_valid), .d_pc(d_pc), .d_fu(d_fu), .d_alu_op(d_alu_op),
    .d_f3(d_f3), .d_a_sel(d_a_sel), .d_b_imm(d_b_imm),
    .d_uses_rs1(d_uses_rs1), .d_uses_rs2(d_uses_rs2),
    .d_rs1(d_rs1), .d_rs2(d_rs2), .d_rd(d_rd), .d_rd_valid(d_rd_valid),
    .d_imm(d_imm), .d_op_type(d_op_type), .d_exc(d_exc),
    .d_pred_taken(d_pred_taken), .d_pred_target(d_pred_target),
    .d_ghr_snap(d_ghr_snap),
    .d_is_call(d_is_call), .d_is_ret(d_is_ret),
    .d_need_rs(d_need_rs), .d_need_stq(d_need_stq), .d_csr_addr(d_csr_addr),
    .ren_ready(ren_ready)
  );

  // ------------------------------------------------------------------
  // Rename / ROB / RS / PRF
  // ------------------------------------------------------------------
  ooo_rename u_rename (
    .clk(clk), .resetn(resetn),
    .d_valid(d_valid), .d_pc(d_pc), .d_fu(d_fu), .d_alu_op(d_alu_op),
    .d_f3(d_f3), .d_a_sel(d_a_sel), .d_b_imm(d_b_imm),
    .d_uses_rs1(d_uses_rs1), .d_uses_rs2(d_uses_rs2),
    .d_rs1(d_rs1), .d_rs2(d_rs2), .d_rd(d_rd), .d_rd_valid(d_rd_valid),
    .d_imm(d_imm), .d_op_type(d_op_type), .d_exc(d_exc),
    .d_pred_taken(d_pred_taken), .d_pred_target(d_pred_target),
    .d_ghr_snap(d_ghr_snap),
    .d_is_call(d_is_call), .d_is_ret(d_is_ret),
    .d_need_rs(d_need_rs), .d_need_stq(d_need_stq), .d_csr_addr(d_csr_addr),
    .ren_ready(ren_ready),
    .rob_full(rob_full), .rob_tail(rob_tail),
    .rs_full(rs_full), .stq_full(stq_full),
    .recovery_busy(recovery_busy), .flush(flush_valid), .tflush(tflush),
    .prf_raddr1(prf_raddr1), .prf_raddr2(prf_raddr2),
    .prf_rdata1(prf_rdata1), .prf_rdata2(prf_rdata2),
    .cdb_valid(cdb_valid), .cdb_tag(cdb_tag), .cdb_value(cdb_value),
    .ren_rob_valid(ren_rob_valid), .rob_pc(rob_pc), .rob_op_type(rob_op_type),
    .rob_rd(rob_rd), .rob_rd_valid(rob_rd_valid),
    .rob_pd_new(rob_pd_new), .rob_pd_old(rob_pd_old), .rob_exc(rob_exc),
    .rob_ghr_snap(rob_ghr_snap), .rob_ras_snap(rob_ras_snap),
    .rob_csr_addr(rob_csr_addr), .rob_csr_f3(rob_csr_f3), .rob_rs1(rob_rs1),
    .ren_rs_valid(ren_rs_valid), .rs_fu(rs_fu), .rs_alu_op(rs_alu_op),
    .rs_f3(rs_f3), .rs_a_sel(rs_a_sel), .rs_pc(rs_pc), .rs_imm(rs_imm),
    .rs_pd_tag(rs_pd_tag), .rs_dest_valid(rs_dest_valid),
    .rs_rob_idx(rs_rob_idx), .rs_brj(rs_brj),
    .rs_q1(rs_q1), .rs_q2(rs_q2), .rs_r1(rs_r1), .rs_r2(rs_r2),
    .rs_v1(rs_v1), .rs_v2(rs_v2),
    .rs_pred_taken(rs_pred_taken), .rs_pred_target(rs_pred_target),
    .rs_ghr_snap(rs_ghr_snap),
    .ren_stq_valid(ren_stq_valid), .stq_rob_idx(stq_rob_idx),
    .stq_q1(stq_q1), .stq_q2(stq_q2), .stq_r1(stq_r1), .stq_r2(stq_r2),
    .stq_v1(stq_v1), .stq_v2(stq_v2), .stq_imm(stq_imm), .stq_f3(stq_f3),
    .com_valid(com_valid), .com_rd_valid(com_rd_valid), .com_rd(com_rd),
    .com_pd_new(com_pd_new), .com_pd_old(com_pd_old),
    .walk_valid(walk_valid), .walk_rd_valid(walk_rd_valid),
    .walk_rd(walk_rd), .walk_pd_old(walk_pd_old), .walk_pd_new(walk_pd_new),
    .ras_push_valid(ras_push_valid), .ras_push_data(ras_push_data),
    .ras_pop_valid(ras_pop_valid), .ras_ptr(ras_ptr),
    .rrat_raddr(csr_rs1_arch), .rrat_tag(csr_rs1_tag)
  );

  ooo_rob u_rob (
    .clk(clk), .resetn(resetn),
    .ren_rob_valid(ren_rob_valid), .rob_pc(rob_pc), .rob_op_type(rob_op_type),
    .rob_rd(rob_rd), .rob_rd_valid(rob_rd_valid),
    .rob_pd_new(rob_pd_new), .rob_pd_old(rob_pd_old), .rob_exc(rob_exc),
    .rob_ghr_snap(rob_ghr_snap), .rob_ras_snap(rob_ras_snap),
    .rob_csr_addr(rob_csr_addr), .rob_csr_f3(rob_csr_f3), .rob_rs1(rob_rs1),
    .rob_full(rob_full), .rob_tail(rob_tail), .rob_head(rob_head),
    .cdb_valid(cdb_valid), .cdb_rob(cdb_rob),
    .stq_done_valid(stq_done_valid), .stq_done_rob(stq_done_rob),
    .br_mispredict(br_mispredict), .br_mis_rob(br_mis_rob),
    .br_mis_target(br_mis_target),
    .flush_valid(flush_valid), .flush_idx(flush_idx),
    .ex_red_valid(ex_red_valid), .ex_red_target(ex_red_target),
    .recovery_busy(recovery_busy),
    .ras_restore_valid(ras_restore_valid), .ras_restore_ptr(ras_restore_ptr),
    .walk_valid(walk_valid), .walk_rd_valid(walk_rd_valid),
    .walk_rd(walk_rd), .walk_pd_old(walk_pd_old), .walk_pd_new(walk_pd_new),
    .com_valid(com_valid), .com_rd_valid(com_rd_valid), .com_rd(com_rd),
    .com_pd_new(com_pd_new), .com_pd_old(com_pd_old),
    .com_store_valid(com_store_valid), .com_store_rob(com_store_rob),
    .csr_rs1_arch(csr_rs1_arch), .csr_rs1_tag(csr_rs1_tag),
    .csr_operand(csr_operand),
    .csr_addr(csr_addr), .csr_f3(csr_f3), .csr_wdata(csr_wdata),
    .csr_we(csr_we), .csr_rdata(csr_rdata),
    .csr_cdb_valid(csr_cdb_valid), .csr_cdb_tag(csr_cdb_tag),
    .csr_cdb_value(csr_cdb_value),
    .trap_en(trap_en), .trap_pc(trap_pc), .trap_cause(trap_cause),
    .mret_en(mret_en), .csr_mtvec(csr_mtvec), .csr_mepc(csr_mepc),
    .com_red_valid(com_red_valid), .com_red_target(com_red_target),
    .tflush(tflush), .trap_taken(trap_taken),
    .minstret_inc(minstret_inc),
    .trace_raddr(trace_raddr), .trace_rdata(trace_rdata)
`ifdef OOO_TRACE
    , .trace_st_addr(dmem_addr), .trace_st_wdata(dmem_wdata),
    .trace_st_wstrb(dmem_wstrb)
`endif
  );

  ooo_rs u_rs (
    .clk(clk), .resetn(resetn),
    .ren_rs_valid(ren_rs_valid), .rs_fu(rs_fu), .rs_alu_op(rs_alu_op),
    .rs_f3(rs_f3), .rs_a_sel(rs_a_sel), .rs_pc(rs_pc), .rs_imm(rs_imm),
    .rs_pd_tag(rs_pd_tag), .rs_dest_valid(rs_dest_valid),
    .rs_rob_idx(rs_rob_idx), .rs_brj(rs_brj),
    .rs_q1(rs_q1), .rs_q2(rs_q2), .rs_r1(rs_r1), .rs_r2(rs_r2),
    .rs_v1(rs_v1), .rs_v2(rs_v2),
    .rs_pred_taken(rs_pred_taken), .rs_pred_target(rs_pred_target),
    .rs_ghr_snap(rs_ghr_snap),
    .rs_full(rs_full),
    .cdb_valid(cdb_valid), .cdb_tag(cdb_tag), .cdb_value(cdb_value),
    .iss_alu_valid(iss_alu_valid), .iss_alu_op(iss_alu_op),
    .iss_alu_f3(iss_alu_f3), .iss_alu_a_sel(iss_alu_a_sel),
    .iss_alu_pc(iss_alu_pc), .iss_alu_imm(iss_alu_imm),
    .iss_alu_v1(iss_alu_v1), .iss_alu_v2(iss_alu_v2),
    .iss_alu_pd_tag(iss_alu_pd_tag), .iss_alu_dest_valid(iss_alu_dest_valid),
    .iss_alu_rob_idx(iss_alu_rob_idx), .iss_alu_brj(iss_alu_brj),
    .iss_alu_pred_taken(iss_alu_pred_taken),
    .iss_alu_pred_target(iss_alu_pred_target),
    .iss_alu_ghr_snap(iss_alu_ghr_snap),
    .alu_accept(alu_accept),
    .iss_mdu_valid(iss_mdu_valid), .iss_mdu_f3(iss_mdu_f3),
    .iss_mdu_v1(iss_mdu_v1), .iss_mdu_v2(iss_mdu_v2),
    .iss_mdu_pd_tag(iss_mdu_pd_tag), .iss_mdu_rob_idx(iss_mdu_rob_idx),
    .mdu_accept(mdu_accept),
    .iss_ld_valid(iss_ld_valid), .iss_ld_f3(iss_ld_f3),
    .iss_ld_v1(iss_ld_v1), .iss_ld_imm(iss_ld_imm),
    .iss_ld_pd_tag(iss_ld_pd_tag), .iss_ld_rob_idx(iss_ld_rob_idx),
    .lsu_accept(lsu_accept),
    .flush_valid(flush_valid), .flush_idx(flush_idx), .rob_head(rob_head),
    .tflush(tflush),
    .com_store_ev(com_store_valid), .retire_ev(com_valid),
    .lsu_cdb_grant_ev(lsu_cdb_grant)
  );

  ooo_prf u_prf (
    .clk(clk), .resetn(resetn),
    .we(cdb_valid), .waddr(cdb_tag), .wdata(cdb_value),
    .raddr1(prf_raddr1), .raddr2(prf_raddr2),
    .rdata1(prf_rdata1), .rdata2(prf_rdata2),
    .raddr3(csr_rs1_tag), .rdata3(csr_operand),
    .raddr4(trace_raddr), .rdata4(trace_rdata)
  );

  // ------------------------------------------------------------------
  // Functional units
  // ------------------------------------------------------------------
  ooo_alu u_alu (
    .clk(clk), .resetn(resetn),
    .iss_alu_valid(iss_alu_valid), .iss_alu_op(iss_alu_op),
    .iss_alu_f3(iss_alu_f3), .iss_alu_a_sel(iss_alu_a_sel),
    .iss_alu_pc(iss_alu_pc), .iss_alu_imm(iss_alu_imm),
    .iss_alu_v1(iss_alu_v1), .iss_alu_v2(iss_alu_v2),
    .iss_alu_pd_tag(iss_alu_pd_tag), .iss_alu_dest_valid(iss_alu_dest_valid),
    .iss_alu_rob_idx(iss_alu_rob_idx), .iss_alu_brj(iss_alu_brj),
    .iss_alu_pred_taken(iss_alu_pred_taken),
    .iss_alu_pred_target(iss_alu_pred_target),
    .iss_alu_ghr_snap(iss_alu_ghr_snap),
    .alu_accept(alu_accept),
    .alu_cdb_req(alu_cdb_req), .alu_cdb_tag(alu_cdb_tag),
    .alu_cdb_value(alu_cdb_value), .alu_cdb_rob(alu_cdb_rob),
    .alu_cdb_grant(alu_cdb_grant),
    .br_mispredict(br_mispredict), .br_mis_rob(br_mis_rob),
    .br_mis_target(br_mis_target),
    .bru_valid(bru_valid), .bru_taken(bru_taken), .bru_pc(bru_pc),
    .bru_target(bru_target), .bru_is_branch(bru_is_branch),
    .bru_is_jal(bru_is_jal), .bru_is_jalr(bru_is_jalr),
    .bru_ghr_snap(bru_ghr_snap),
    .flush_valid(flush_valid), .flush_idx(flush_idx), .rob_head(rob_head),
    .tflush(tflush)
  );

  ooo_mdu u_mdu (
    .clk(clk), .resetn(resetn),
    .iss_mdu_valid(iss_mdu_valid), .iss_mdu_f3(iss_mdu_f3),
    .iss_mdu_v1(iss_mdu_v1), .iss_mdu_v2(iss_mdu_v2),
    .iss_mdu_pd_tag(iss_mdu_pd_tag), .iss_mdu_rob_idx(iss_mdu_rob_idx),
    .mdu_accept(mdu_accept),
    .mdu_cdb_req(mdu_cdb_req), .mdu_cdb_tag(mdu_cdb_tag),
    .mdu_cdb_value(mdu_cdb_value), .mdu_cdb_rob(mdu_cdb_rob),
    .mdu_cdb_grant(mdu_cdb_grant),
    .flush_valid(flush_valid), .flush_idx(flush_idx), .rob_head(rob_head),
    .tflush(tflush)
  );

  ooo_lsu u_lsu (
    .clk(clk), .resetn(resetn),
    .ren_stq_valid(ren_stq_valid), .stq_rob_idx(stq_rob_idx),
    .stq_q1(stq_q1), .stq_q2(stq_q2), .stq_r1(stq_r1), .stq_r2(stq_r2),
    .stq_v1(stq_v1), .stq_v2(stq_v2), .stq_imm(stq_imm), .stq_f3(stq_f3),
    .stq_full(stq_full),
    .cdb_valid(cdb_valid), .cdb_tag(cdb_tag), .cdb_value(cdb_value),
    .lsu_cdb_req(lsu_cdb_req), .lsu_cdb_tag(lsu_cdb_tag),
    .lsu_cdb_value(lsu_cdb_value), .lsu_cdb_rob(lsu_cdb_rob),
    .lsu_cdb_grant(lsu_cdb_grant),
    .iss_ld_valid(iss_ld_valid), .iss_ld_f3(iss_ld_f3),
    .iss_ld_v1(iss_ld_v1), .iss_ld_imm(iss_ld_imm),
    .iss_ld_pd_tag(iss_ld_pd_tag), .iss_ld_rob_idx(iss_ld_rob_idx),
    .lsu_accept(lsu_accept),
    .dmem_addr(dmem_addr), .dmem_wdata(dmem_wdata), .dmem_wstrb(dmem_wstrb),
    .dmem_req(dmem_req), .dmem_rdata(dmem_rdata),
    .com_store_valid(com_store_valid), .com_store_rob(com_store_rob),
    .stq_done_valid(stq_done_valid), .stq_done_rob(stq_done_rob),
    .flush_valid(flush_valid), .flush_idx(flush_idx), .rob_head(rob_head),
    .tflush(tflush)
  );

  ooo_csr u_csr (
    .clk(clk), .resetn(resetn),
    .addr(csr_addr), .wdata(csr_wdata), .op(csr_f3[1:0]), .we(csr_we),
    .rdata(csr_rdata),
    .trap_en(trap_en), .trap_pc(trap_pc), .trap_cause(trap_cause),
    .mret_en(mret_en), .mtvec_o(csr_mtvec), .mepc_o(csr_mepc),
    .instret_inc(minstret_inc)
  );

  // ------------------------------------------------------------------
  // Debug/performance counters (SPEC_OOO §10)
  // ------------------------------------------------------------------
`ifdef OOO_DEBUG
  integer dbg_cycles, dbg_commits, dbg_mispredicts;
  integer dbg_stall_ren, dbg_stall_rob, dbg_stall_rs, dbg_stall_stq;
  integer dbg_rec_cycles;
  always @(posedge clk or negedge resetn) begin
    if (!resetn) begin
      dbg_cycles <= 0; dbg_commits <= 0; dbg_mispredicts <= 0;
      dbg_stall_ren <= 0; dbg_stall_rob <= 0; dbg_stall_rs <= 0;
      dbg_stall_stq <= 0; dbg_rec_cycles <= 0;
    end else begin
      dbg_cycles <= dbg_cycles + 1;
      if (minstret_inc)   dbg_commits     <= dbg_commits + 1;
      if (br_mispredict)  dbg_mispredicts <= dbg_mispredicts + 1;
      if (d_valid && !ren_ready) begin
        dbg_stall_ren <= dbg_stall_ren + 1;
        if (rob_full)      dbg_stall_rob <= dbg_stall_rob + 1;
        if (rs_full)       dbg_stall_rs  <= dbg_stall_rs + 1;
        if (stq_full)      dbg_stall_stq <= dbg_stall_stq + 1;
      end
      if (recovery_busy)  dbg_rec_cycles  <= dbg_rec_cycles + 1;
    end
  end
  final begin
    $display("OOO_DEBUG cycles=%0d commits=%0d mispredicts=%0d ren_stall=%0d (rob=%0d rs=%0d stq=%0d) rec_cycles=%0d",
             dbg_cycles, dbg_commits, dbg_mispredicts, dbg_stall_ren,
             dbg_stall_rob, dbg_stall_rs, dbg_stall_stq, dbg_rec_cycles);
  end
`endif

endmodule
