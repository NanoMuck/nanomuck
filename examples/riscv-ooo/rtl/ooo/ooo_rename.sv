// =============================================================================
// ooo_rename.sv — register renaming: sRAT, rRAT, free list (bitmask), busy table
//
// Structures (SPEC_OOO §3):
//   * sRAT[32]   speculative arch->phys map (renaming view)
//   * rRAT[32]   retire arch->phys map (commit view; source of truth on traps)
//   * free list  32-bit bitmask + count; bit i set == preg p(32+i) is free.
//                (p0..p31 are the reset mappings and are never tracked; a
//                freed pd_old < 32 is simply dropped — documented, harmless:
//                at most 32 arch regs ever leak their reset preg, afterwards
//                all traffic is in p32..p63. Trap rebuild covers p32..p63
//                minus rRAT mappings, exactly per SPEC_OOO §7.)
//   * busy[64]   scoreboard: phys-reg pending-write bits (set at rename,
//                cleared by the CDB broadcast)
//
// Per instruction (single width): read sRAT for src tags; capture ready
// operand values from the PRF (with same-cycle CDB bypass — the value being
// broadcast right now); allocate a fresh preg for rd_valid instructions;
// write the ROB entry, RS entry (if any) and STQ entry (if any).
//
// Stall (ren_ready=0) when: ROB full, RS full (and insn needs one), STQ full
// (store), free list empty (needs preg), or a recovery/flush is in progress.
//
// Recovery interfaces:
//   * branch mispredict: ooo_rob walks flushed entries tail->branch+1 and
//     pulses walk_* per entry: sRAT[rd] <- pd_old, busy[pd_new] <- 0,
//     free_mask[pd_new-32] <- 1. (Youngest-first walk; the OLDEST flushed
//     writer of an arch reg is processed last and wins — correct restore.)
//   * trap/mret (tflush): sRAT <- rRAT; busy cleared; free list rebuilt as
//     "p32..p63 not mapped by rRAT" (one-cycle combinational rebuild).
// =============================================================================
`include "ooo_defs.vh"

module ooo_rename (
  input  wire        clk,
  input  wire        resetn,

  // decoded bundle
  input  wire        d_valid,
  input  wire [31:0] d_pc,
  input  wire [1:0]  d_fu,
  input  wire [3:0]  d_alu_op,
  input  wire [2:0]  d_f3,
  input  wire [1:0]  d_a_sel,
  input  wire        d_b_imm,
  input  wire        d_uses_rs1,
  input  wire        d_uses_rs2,
  input  wire [4:0]  d_rs1,
  input  wire [4:0]  d_rs2,
  input  wire [4:0]  d_rd,
  input  wire        d_rd_valid,
  input  wire [31:0] d_imm,
  input  wire [2:0]  d_op_type,
  input  wire [3:0]  d_exc,
  input  wire        d_pred_taken,
  input  wire [31:0] d_pred_target,
  input  wire [`GHR_W-1:0] d_ghr_snap,
  input  wire        d_is_call,
  input  wire        d_is_ret,
  input  wire        d_need_rs,
  input  wire        d_need_stq,
  input  wire [11:0] d_csr_addr,
  output wire        ren_ready,

  // resource status
  input  wire        rob_full,
  input  wire [`ROB_W-1:0] rob_tail,
  input  wire        rs_full,
  input  wire        stq_full,
  input  wire        recovery_busy,
  input  wire        flush,            // mispredict pulse (cycle before walk)
  input  wire        tflush,           // total flush (trap/mret commit)

  // PRF read ports (source capture)
  output wire [`PREG_W-1:0] prf_raddr1,
  output wire [`PREG_W-1:0] prf_raddr2,
  input  wire [31:0]       prf_rdata1,
  input  wire [31:0]       prf_rdata2,

  // CDB broadcast (busy clear + rename-time bypass)
  input  wire        cdb_valid,
  input  wire [`PREG_W-1:0] cdb_tag,
  input  wire [31:0] cdb_value,

  // ROB allocation
  output wire        ren_rob_valid,
  output wire [31:0] rob_pc,
  output wire [2:0]  rob_op_type,
  output wire [4:0]  rob_rd,
  output wire        rob_rd_valid,
  output wire [`PREG_W-1:0] rob_pd_new,
  output wire [`PREG_W-1:0] rob_pd_old,
  output wire [3:0]  rob_exc,
  output wire [`GHR_W-1:0] rob_ghr_snap,
  output wire [`RAS_W-1:0] rob_ras_snap,
  output wire [11:0] rob_csr_addr,
  output wire [2:0]  rob_csr_f3,
  output wire [4:0]  rob_rs1,

  // RS allocation
  output wire        ren_rs_valid,
  output wire [1:0]  rs_fu,
  output wire [3:0]  rs_alu_op,
  output wire [2:0]  rs_f3,
  output wire [1:0]  rs_a_sel,
  output wire [31:0] rs_pc,
  output wire [31:0] rs_imm,
  output wire [`PREG_W-1:0] rs_pd_tag,
  output wire        rs_dest_valid,
  output wire [`ROB_W-1:0] rs_rob_idx,
  output wire [1:0]  rs_brj,           // 0=none 1=branch 2=jal 3=jalr
  output wire [`PREG_W-1:0] rs_q1,
  output wire [`PREG_W-1:0] rs_q2,
  output wire        rs_r1,
  output wire        rs_r2,
  output wire [31:0] rs_v1,
  output wire [31:0] rs_v2,
  output wire        rs_pred_taken,
  output wire [31:0] rs_pred_target,
  output wire [`GHR_W-1:0] rs_ghr_snap,

  // STQ allocation
  output wire        ren_stq_valid,
  output wire [`ROB_W-1:0] stq_rob_idx,
  output wire [`PREG_W-1:0] stq_q1,
  output wire [`PREG_W-1:0] stq_q2,
  output wire        stq_r1,
  output wire        stq_r2,
  output wire [31:0] stq_v1,
  output wire [31:0] stq_v2,
  output wire [31:0] stq_imm,
  output wire [2:0]  stq_f3,

  // commit update (from ooo_rob)
  input  wire        com_valid,
  input  wire        com_rd_valid,
  input  wire [4:0]  com_rd,
  input  wire [`PREG_W-1:0] com_pd_new,
  input  wire [`PREG_W-1:0] com_pd_old,

  // recovery walk strobes (from ooo_rob)
  input  wire        walk_valid,
  input  wire        walk_rd_valid,
  input  wire [4:0]  walk_rd,
  input  wire [`PREG_W-1:0] walk_pd_old,
  input  wire [`PREG_W-1:0] walk_pd_new,

  // RAS events (to fetch) + snapshot (into ROB entry)
  output wire        ras_push_valid,
  output wire [31:0] ras_push_data,
  output wire        ras_pop_valid,
  input  wire [`RAS_W-1:0] ras_ptr,

  // retire-view RAT read for commit-time CSR operand (PRF[rRAT[rs1]])
  input  wire [4:0]  rrat_raddr,
  output wire [`PREG_W-1:0] rrat_tag
);

  // ------------------------------------------------------------------
  // Structures
  // ------------------------------------------------------------------
  logic [`PREG_W-1:0] srat [0:31];
  logic [`PREG_W-1:0] rrat [0:31];
  logic [31:0]        free_mask;      // bit i: preg (32+i) is free
  logic [5:0]         free_count;     // 0..32
  logic [`N_PREG-1:0] busy;

  assign rrat_tag = rrat[rrat_raddr];

  // ------------------------------------------------------------------
  // Allocation feasibility
  // ------------------------------------------------------------------
  wire alloc_block = recovery_busy || flush || tflush;
  wire res_ok = !rob_full && !alloc_block &&
                (!d_need_rs   || !rs_full)  &&
                (!d_need_stq  || !stq_full) &&
                (!d_rd_valid  || (free_count != 6'd0));
  assign ren_ready = res_ok;
  wire consume = d_valid && res_ok;

  // first set bit of free_mask (priority encoder, bit 0 = preg 32)
  reg [4:0] alloc_idx;
  integer k;
  always @* begin
    alloc_idx = 5'd0;
    for (k = 31; k >= 0; k = k - 1)
      if (free_mask[k]) alloc_idx = k[4:0];
  end
  wire [`PREG_W-1:0] alloc_p = {1'b1, alloc_idx};   // 32 + idx

  // ------------------------------------------------------------------
  // Source operand capture (ready bits + values, with CDB bypass)
  // ------------------------------------------------------------------
  wire [`PREG_W-1:0] t1 = srat[d_rs1];
  wire [`PREG_W-1:0] t2 = srat[d_rs2];

  assign prf_raddr1 = t1;
  assign prf_raddr2 = t2;

  wire src1_ready = !d_uses_rs1 || !busy[t1] ||
                    (cdb_valid && (cdb_tag == t1));
  wire [31:0] src1_val = !d_uses_rs1 ? 32'd0 :
                         !busy[t1]     ? prf_rdata1 : cdb_value;

  wire src2_ready = d_b_imm || !d_uses_rs2 || !busy[t2] ||
                    (cdb_valid && (cdb_tag == t2));
  wire [31:0] src2_val = d_b_imm     ? d_imm      :
                         !d_uses_rs2 ? 32'd0      :
                         !busy[t2]   ? prf_rdata2 : cdb_value;

  // ------------------------------------------------------------------
  // Allocation strobes + entry fields
  // ------------------------------------------------------------------
  assign ren_rob_valid = consume;
  assign rob_pc        = d_pc;
  assign rob_op_type   = d_op_type;
  assign rob_rd        = d_rd;
  assign rob_rd_valid  = d_rd_valid;
  assign rob_pd_new    = d_rd_valid ? alloc_p : `PREG_W'd0;
  assign rob_pd_old    = srat[d_rd];
  assign rob_exc       = d_exc;
  assign rob_ghr_snap  = d_ghr_snap;
  assign rob_ras_snap  = ras_ptr + (d_is_call ? 3'd1 : 3'd0)
                               - (d_is_ret  ? 3'd1 : 3'd0);
  assign rob_csr_addr  = d_csr_addr;
  assign rob_csr_f3    = d_f3;
  assign rob_rs1       = d_rs1;

  assign ren_rs_valid  = consume && d_need_rs;
  assign rs_fu         = d_fu;
  assign rs_alu_op     = d_alu_op;
  assign rs_f3         = d_f3;
  assign rs_a_sel      = d_a_sel;
  assign rs_pc         = d_pc;
  assign rs_imm        = d_imm;
  assign rs_pd_tag     = d_rd_valid ? alloc_p : `PREG_W'd0;
  assign rs_dest_valid = d_rd_valid;
  assign rs_rob_idx    = rob_tail;
  assign rs_brj        = (d_op_type == `RT_BRANCH) ? 2'd1 :
                         (d_op_type == `RT_JAL)    ? 2'd2 :
                         (d_op_type == `RT_JALR)   ? 2'd3 : 2'd0;
  assign rs_q1         = t1;
  assign rs_q2         = t2;
  assign rs_r1         = src1_ready;
  assign rs_r2         = src2_ready;
  assign rs_v1         = src1_val;
  assign rs_v2         = src2_val;
  assign rs_pred_taken = d_pred_taken;
  assign rs_pred_target= d_pred_target;
  assign rs_ghr_snap   = d_ghr_snap;

  assign ren_stq_valid = consume && d_need_stq;
  assign stq_rob_idx   = rob_tail;
  assign stq_q1        = t1;
  assign stq_q2        = t2;
  assign stq_r1        = src1_ready;
  assign stq_r2        = src2_ready;
  assign stq_v1        = src1_val;
  assign stq_v2        = src2_val;
  assign stq_imm       = d_imm;
  assign stq_f3        = d_f3;

  assign ras_push_valid = consume && d_is_call;
  assign ras_push_data  = d_pc + 32'd4;
  assign ras_pop_valid  = consume && d_is_ret;

  // ------------------------------------------------------------------
  // Sequential state updates
  // ------------------------------------------------------------------
  wire com_free  = com_valid && com_rd_valid && (com_pd_old >= `PREG_W'd32);
  wire walk_free = walk_valid && walk_rd_valid;   // pd_new is always >= 32
  wire alloc_now = consume && d_rd_valid;

  // Count only 0->1 transitions of the free bitmask: a nested (older)
  // mispredict arriving mid-walk lets the walk re-process entries the first
  // walk already reclaimed (idempotent for sRAT/busy, but a naive count++
  // per walked entry double-counts and desynchronizes free_count from the
  // bitmask — observed in silicon bring-up as alloc handing out mapped
  // pregs). Guarding the count makes double-free harmless by construction.
  // NanoMuck: the free mask covers p32..p63, so its index is preg - 32, which for
  // those pregs is exactly preg[4:0]. Writing it that way states the 5-bit width (no
  // truncation warning, which Verilator treats as an error in NanoMuck).
  wire [4:0] com_free_idx  = com_pd_old[4:0];
  wire [4:0] walk_free_idx = walk_pd_new[4:0];
  wire com_free_new  = com_free  && !free_mask[com_free_idx];
  wire walk_free_new = walk_free && !free_mask[walk_free_idx];

  // free-list rebuild on total flush: p32..p63 not mapped by rRAT
  logic [31:0] rebuild_mask;
  logic [5:0]  rebuild_count;
  integer j;
  always @* begin
    rebuild_mask  = 32'hFFFF_FFFF;
    rebuild_count = 6'd0;
    for (j = 0; j < 32; j = j + 1)
      if (rrat[j] >= `PREG_W'd32)
        rebuild_mask[rrat[j][4:0]] = 1'b0;          // rrat[j] - 32 (rrat[j] >= 32)
    for (j = 0; j < 32; j = j + 1)
      rebuild_count = rebuild_count + {5'd0, rebuild_mask[j]};
  end

  integer i;
  always_ff @(posedge clk or negedge resetn) begin
    if (!resetn) begin
      for (i = 0; i < 32; i = i + 1) begin
        srat[i] <= i[`PREG_W-1:0];
        rrat[i] <= i[`PREG_W-1:0];
      end
      free_mask  <= 32'hFFFF_FFFF;
      free_count <= 6'd32;
      busy       <= {`N_PREG{1'b0}};
    end else if (tflush) begin
      // trap / mret: speculative map := retire map, rebuild free list
      for (i = 0; i < 32; i = i + 1) srat[i] <= rrat[i];
      if (com_valid && com_rd_valid) rrat[com_rd] <= com_pd_new;
      free_mask  <= rebuild_mask;
      free_count <= rebuild_count;
      busy       <= {`N_PREG{1'b0}};
    end else begin
      // ---- sRAT: recovery walk beats new rename (they never coincide) --
      if (walk_valid && walk_rd_valid) srat[walk_rd] <= walk_pd_old;
      else if (alloc_now)              srat[d_rd]    <= alloc_p;

      // ---- rRAT: commit only ----------------------------------------
      if (com_valid && com_rd_valid)   rrat[com_rd] <= com_pd_new;

      // ---- free list bitmask ----------------------------------------
      if (alloc_now) free_mask[alloc_idx]                 <= 1'b0;
      if (com_free)  free_mask[com_free_idx]              <= 1'b1;
      if (walk_free) free_mask[walk_free_idx]             <= 1'b1;
      free_count <= free_count + {5'd0, com_free_new} + {5'd0, walk_free_new}
                              - {5'd0, alloc_now};

      // ---- busy scoreboard ------------------------------------------
      if (alloc_now)                       busy[alloc_p]     <= 1'b1;
      if (walk_valid && walk_rd_valid)     busy[walk_pd_new] <= 1'b0;
      if (cdb_valid && (cdb_tag != `PREG_W'd0)) busy[cdb_tag] <= 1'b0;
    end
  end

endmodule
