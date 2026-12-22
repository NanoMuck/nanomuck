// =============================================================================
// ooo_rob.sv — reorder buffer (32, circular) + commit logic + recovery walk
//
// Entry: {valid, done, pc, op_type, rd, rd_valid, pd_new, pd_old, exc,
//         ghr_snap, ras_snap, csr_addr, csr_f3, rs1}  (SPEC_OOO §4, plus the
//         CSR-execution fields needed by the §8 "execute at commit" choice).
//
// COMMIT (head, in-order, 1/cycle):
//   * exc != 0        -> precise trap: CSR mepc/mcause/mstatus, flush ALL,
//                        redirect mtvec, trap_taken pulse, no minstret.
//   * MRET            -> CSR mret side effects, flush ALL, redirect mepc.
//   * CSR             -> execute AT COMMIT (serializing): operand read from
//                        the retire view (PRF[rRAT[rs1]], uimm for imm forms),
//                        old CSR value driven onto the CDB (highest priority),
//                        write side effect at the commit edge.
//   * STORE (done)    -> pulse com_store_* (ooo_lsu writes dmem this cycle).
//   * otherwise (done)-> rRAT[rd] <- pd_new, free pd_old, minstret++.
//
// BRANCH MISPREDICT RECOVERY (SPEC_OOO §7, "actions next cycle"):
//   Cycle of the pulse (flush_valid broadcast): all state holding younger
//   instructions (RS/STQ/FU output regs/MDU in-flight) is invalidated with
//   the circular age test vs rob_head; fetch is redirected; GHR/RAS restore
//   fire; ROB tail <- branch+1; then recovery_busy walks the ROB from the
//   old tail-1 down to branch+1, one entry/cycle, pulsing walk_* so the
//   rename stage restores sRAT[rd]<-pd_old, frees pd_new and clears its busy
//   bit. Commits of older instructions and CDB broadcasts proceed during the
//   walk. A nested mispredict from an OLDER branch re-arms the walk
//   (extends it downward) with the older branch's snapshots — the younger
//   branch's recovery was itself wrong-path.
// =============================================================================
`include "ooo_defs.vh"

module ooo_rob (
  input  wire        clk,
  input  wire        resetn,

  // allocation from rename
  input  wire        ren_rob_valid,
  input  wire [31:0] rob_pc,
  input  wire [2:0]  rob_op_type,
  input  wire [4:0]  rob_rd,
  input  wire        rob_rd_valid,
  input  wire [`PREG_W-1:0] rob_pd_new,
  input  wire [`PREG_W-1:0] rob_pd_old,
  input  wire [3:0]  rob_exc,
  input  wire [`GHR_W-1:0] rob_ghr_snap,
  input  wire [`RAS_W-1:0] rob_ras_snap,
  input  wire [11:0] rob_csr_addr,
  input  wire [2:0]  rob_csr_f3,
  input  wire [4:0]  rob_rs1,
  output wire        rob_full,
  output wire [`ROB_W-1:0] rob_tail,
  output wire [`ROB_W-1:0] rob_head,

  // done marking
  input  wire        cdb_valid,
  input  wire [`ROB_W-1:0] cdb_rob,
  input  wire        stq_done_valid,
  input  wire [`ROB_W-1:0] stq_done_rob,

  // mispredict (registered in the ALU, valid for one cycle)
  input  wire        br_mispredict,
  input  wire [`ROB_W-1:0] br_mis_rob,
  input  wire [31:0] br_mis_target,
  output wire        flush_valid,        // broadcast: kill younger this cycle
  output wire [`ROB_W-1:0] flush_idx,
  output wire        ex_red_valid,       // fetch redirect
  output wire [31:0] ex_red_target,
  output wire        recovery_busy,
  output wire        ras_restore_valid,  // RAS pointer restore (to fetch)
  output wire [`RAS_W-1:0] ras_restore_ptr,

  // recovery walk strobes (to rename)
  output wire        walk_valid,
  output wire        walk_rd_valid,
  output wire [4:0]  walk_rd,
  output wire [`PREG_W-1:0] walk_pd_old,
  output wire [`PREG_W-1:0] walk_pd_new,

  // commit -> rename (rRAT update + free pd_old)
  output wire        com_valid,
  output wire        com_rd_valid,
  output wire [4:0]  com_rd,
  output wire [`PREG_W-1:0] com_pd_new,
  output wire [`PREG_W-1:0] com_pd_old,

  // commit -> LSU (store write this cycle)
  output wire        com_store_valid,
  output wire [`ROB_W-1:0] com_store_rob,

  // commit-time CSR execution
  output wire [4:0]  csr_rs1_arch,       // -> rename rrat_raddr
  input  wire [`PREG_W-1:0] csr_rs1_tag, // <- rename rrat_tag (drives PRF rd3)
  input  wire [31:0] csr_operand,        // <- PRF[rRAT[rs1]]
  output wire [11:0] csr_addr,
  output wire [2:0]  csr_f3,
  output wire [31:0] csr_wdata,
  output wire        csr_we,
  input  wire [31:0] csr_rdata,
  output wire        csr_cdb_valid,      // CSR old-value broadcast (CDB client)
  output wire [`PREG_W-1:0] csr_cdb_tag,
  output wire [31:0] csr_cdb_value,

  // trap / mret at commit
  output wire        trap_en,
  output wire [31:0] trap_pc,
  output wire [31:0] trap_cause,
  output wire        mret_en,
  input  wire [31:0] csr_mtvec,
  input  wire [31:0] csr_mepc,
  output wire        com_red_valid,
  output wire [31:0] com_red_target,
  output wire        tflush,
  output wire        trap_taken,

  output wire        minstret_inc,

  // trace read of committed value (PRF port 4)
  output wire [`PREG_W-1:0] trace_raddr,
  input  wire [31:0]       trace_rdata
`ifdef OOO_TRACE
  // dmem bus view during a store commit (for the S line; trace-only)
  , input wire [31:0]      trace_st_addr,
  input  wire [31:0]       trace_st_wdata,
  input  wire [3:0]        trace_st_wstrb
`endif
);

  // ------------------------------------------------------------------
  // Storage
  // ------------------------------------------------------------------
  logic [`N_ROB-1:0] rb_valid;
  logic [`N_ROB-1:0] rb_done;
  logic [31:0]       rb_pc        [0:`N_ROB-1];
  logic [2:0]        rb_op_type   [0:`N_ROB-1];
  logic [4:0]        rb_rd        [0:`N_ROB-1];
  logic              rb_rd_valid  [0:`N_ROB-1];
  logic [`PREG_W-1:0] rb_pd_new   [0:`N_ROB-1];
  logic [`PREG_W-1:0] rb_pd_old   [0:`N_ROB-1];
  logic [3:0]        rb_exc       [0:`N_ROB-1];
  logic [`GHR_W-1:0] rb_ghr_snap  [0:`N_ROB-1];
  logic [`RAS_W-1:0] rb_ras_snap  [0:`N_ROB-1];
  logic [11:0]       rb_csr_addr  [0:`N_ROB-1];
  logic [2:0]        rb_csr_f3    [0:`N_ROB-1];
  logic [4:0]        rb_rs1       [0:`N_ROB-1];

  logic [`ROB_W-1:0] head, tail;
  logic [5:0]        count;              // 0..32

  logic [`ROB_W-1:0] walk_ptr, walk_end;
  logic              rec_busy;

  assign rob_head = head;
  assign rob_tail = tail;
  assign rob_full = (count == 6'd32);
  assign recovery_busy = rec_busy;

  // ------------------------------------------------------------------
  // Commit decision (combinational on the head entry)
  // ------------------------------------------------------------------
  wire       h_valid   = (count != 6'd0) && rb_valid[head];
  wire       h_exc     = rb_exc[head] != `EXC_NONE;
  wire [2:0] h_type    = rb_op_type[head];
  wire       h_done    = rb_done[head];

  wire trap_commit  = h_valid && h_exc;
  wire mret_commit  = h_valid && !h_exc && (h_type == `RT_MRET);
  wire csr_commit   = h_valid && !h_exc && (h_type == `RT_CSR);
  wire store_commit = h_valid && !h_exc && (h_type == `RT_STORE) && h_done;
  wire norm_commit  = h_valid && !h_exc && h_done &&
                      (h_type != `RT_CSR) && (h_type != `RT_MRET) &&
                      (h_type != `RT_STORE);

  wire retire_commit = norm_commit || store_commit || csr_commit || mret_commit;
  wire any_commit    = retire_commit || trap_commit;

  assign tflush      = trap_commit || mret_commit;
  assign trap_taken  = trap_commit;

  // -> rename
  assign com_valid    = norm_commit || store_commit || csr_commit;
  assign com_rd_valid = rb_rd_valid[head];
  assign com_rd       = rb_rd[head];
  assign com_pd_new   = rb_pd_new[head];
  assign com_pd_old   = rb_pd_old[head];

  // -> LSU
  assign com_store_valid = store_commit;
  assign com_store_rob   = head;

  // -> CSR module / CDB (execute-at-commit)
  assign csr_rs1_arch = rb_rs1[head];
  assign csr_addr     = rb_csr_addr[head];
  assign csr_f3       = rb_csr_f3[head];
  assign csr_wdata    = rb_csr_f3[head][2] ? {27'd0, rb_rs1[head]} : csr_operand;
  assign csr_we       = csr_commit &&
                        ((rb_csr_f3[head][1:0] == 2'b01) || (rb_rs1[head] != 5'd0));
  assign csr_cdb_valid = csr_commit && rb_rd_valid[head];
  assign csr_cdb_tag   = rb_pd_new[head];
  assign csr_cdb_value = csr_rdata;

  // trap / mret interface
  assign trap_en       = trap_commit;
  assign trap_pc       = rb_pc[head];
  assign trap_cause    = {28'd0, rb_exc[head]};
  assign mret_en       = mret_commit;
  assign com_red_valid = tflush;
  assign com_red_target= trap_commit ? csr_mtvec : csr_mepc;

  assign minstret_inc  = retire_commit;

  // trace
  assign trace_raddr = rb_pd_new[head];

  // ------------------------------------------------------------------
  // Mispredict recovery (pulse passthrough + walk)
  // ------------------------------------------------------------------
  assign flush_valid = br_mispredict;
  assign flush_idx   = br_mis_rob;
  assign ex_red_valid  = br_mispredict;
  assign ex_red_target = br_mis_target;
  assign ras_restore_valid = br_mispredict;
  assign ras_restore_ptr   = rb_ras_snap[br_mis_rob];

  wire [`ROB_W-1:0] mis_tail  = br_mis_rob + `ROB_W'd1;
  wire [`ROB_W-1:0] flush_len = tail - mis_tail;   // mod-32 wrap is intended

  // walk strobes (suppressed during a total flush — it wins over the walk)
  assign walk_valid   = rec_busy && !tflush;
  assign walk_rd_valid= rb_rd_valid[walk_ptr];
  assign walk_rd      = rb_rd[walk_ptr];
  assign walk_pd_old  = rb_pd_old[walk_ptr];
  assign walk_pd_new  = rb_pd_new[walk_ptr];

  // ------------------------------------------------------------------
  // Sequential
  // ------------------------------------------------------------------
  always_ff @(posedge clk or negedge resetn) begin
    if (!resetn) begin
      rb_valid  <= {`N_ROB{1'b0}};
      rb_done   <= {`N_ROB{1'b0}};
      head      <= {`ROB_W{1'b0}};
      tail      <= {`ROB_W{1'b0}};
      count     <= 6'd0;
      walk_ptr  <= {`ROB_W{1'b0}};
      walk_end  <= {`ROB_W{1'b0}};
      rec_busy  <= 1'b0;
    end else begin
      // ---- done marking (harmless on entries being reclaimed) ---------
      if (cdb_valid)      rb_done[cdb_rob]      <= 1'b1;
      if (stq_done_valid) rb_done[stq_done_rob] <= 1'b1;

      if (tflush) begin
        // ---- total flush: trap or mret at commit ----------------------
        rb_valid <= {`N_ROB{1'b0}};
        rb_done  <= {`N_ROB{1'b0}};
        head     <= {`ROB_W{1'b0}};
        tail     <= {`ROB_W{1'b0}};
        count    <= 6'd0;
        rec_busy <= 1'b0;
      end else begin
        // ---- normal commit: advance head ------------------------------
        if (retire_commit) begin
          head <= head + `ROB_W'd1;
        end

        // ---- allocation ------------------------------------------------
        if (ren_rob_valid) begin
          rb_valid[tail]    <= 1'b1;
          rb_done[tail]     <= 1'b0;
          rb_pc[tail]       <= rob_pc;
          rb_op_type[tail]  <= rob_op_type;
          rb_rd[tail]       <= rob_rd;
          rb_rd_valid[tail] <= rob_rd_valid;
          rb_pd_new[tail]   <= rob_pd_new;
          rb_pd_old[tail]   <= rob_pd_old;
          rb_exc[tail]      <= rob_exc;
          rb_ghr_snap[tail] <= rob_ghr_snap;
          rb_ras_snap[tail] <= rob_ras_snap;
          rb_csr_addr[tail] <= rob_csr_addr;
          rb_csr_f3[tail]   <= rob_csr_f3;
          rb_rs1[tail]      <= rob_rs1;
        end

        // ---- pointers / count ------------------------------------------
        if (br_mispredict) begin
          // tail snaps back to branch+1 (younger entries reclaimed; their
          // fields stay readable for the walk — rename is stalled)
          tail  <= mis_tail;
          count <= count - {1'b0, flush_len} + {5'd0, ren_rob_valid}
                         - {5'd0, retire_commit};
          walk_end <= br_mis_rob;
          if (flush_len != {`ROB_W{1'b0}}) begin
            rec_busy <= 1'b1;
            if (!rec_busy) walk_ptr <= tail - `ROB_W'd1;
            // nested mispredict (older branch): keep walk_ptr, extend down
          end
        end else begin
          tail  <= tail + {4'd0, ren_rob_valid};
          count <= count + {5'd0, ren_rob_valid} - {5'd0, retire_commit};
          // ---- recovery walk -------------------------------------------
          if (rec_busy) begin
            if (walk_ptr == (walk_end + `ROB_W'd1)) rec_busy <= 1'b0;
            else                                    walk_ptr <= walk_ptr - `ROB_W'd1;
          end
        end
      end
    end
  end

  // ------------------------------------------------------------------
  // Co-sim trace hooks (SPEC_OOO §10, binding format contract:
  // sim_ooo/README_TRACE.md)
  //   * S BEFORE the store's own C line, RAM-range stores only, with
  //     lane-shifted wdata + wstrb exactly as driven on the dmem bus
  //     (UART-region and other non-RAM stores are untraced).
  //   * C for EVERY retired instruction; rd decimal, 32 = no rd write.
  //     rd=x0 destinations (rd_valid=0, value discarded architecturally)
  //     still print the computed value: JAL/JALR link = pc+4, CSR = old
  //     CSR value. (ALU/load rd=x0 never occurs in generated or compiled
  //     code and prints 32/0 — documented trace limitation.)
  //   * T immediately AFTER the trapping instruction's own C line.
  // ------------------------------------------------------------------
`ifdef OOO_TRACE
  wire        tr_jj    = (h_type == `RT_JAL) || (h_type == `RT_JALR);
  wire        tr_hasrd = rb_rd_valid[head] || tr_jj || (h_type == `RT_CSR);
  wire [31:0] tr_value = rb_rd_valid[head]  ? (csr_commit ? csr_rdata
                                                           : trace_rdata) :
                         tr_jj              ? rb_pc[head] + 32'd4 :
                         (h_type == `RT_CSR) ? csr_rdata : 32'd0;
  always @(posedge clk) begin
    if (resetn) begin
      if (store_commit) begin
        if (trace_st_addr[31:16] == 16'h1000)
          $display("S %08x %08x %x", trace_st_addr, trace_st_wdata,
                   trace_st_wstrb);
        $display("C %08x %02d %08x", rb_pc[head], 32'd32, 32'd0);
      end
      if (norm_commit || csr_commit || mret_commit)
        $display("C %08x %02d %08x", rb_pc[head],
                 tr_hasrd ? {27'd0, rb_rd[head]} : 32'd32, tr_value);
      if (trap_commit) begin
        $display("C %08x %02d %08x", rb_pc[head], 32'd32, 32'd0);
        $display("T %08x", csr_mtvec);
      end
    end
  end
`endif

endmodule
