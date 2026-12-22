// =============================================================================
// ooo_rs.sv — 8 unified reservation stations (all FU types share one array)
//
// Tomasulo: operands are captured into the entry at rename (ready ones from
// the PRF via the rename stage); pending ones carry a phys-tag (q1/q2) and
// snoop the CDB every cycle — a tag match captures the value and sets the
// ready bit. An entry with r1 && r2 is eligible to issue.
//
// ISSUE: oldest-ready selection approximated by RS slot order (SPEC_OOO §5
// explicitly allows this). Up to 2 grants/cycle: ALU first, then MDU, then
// LSU (load candidate); the load grant also requires lsu_accept (memory
// disambiguation + port, computed in ooo_lsu combinationally against the
// presented candidate — no combinational loop: accept depends only on the
// candidate bundle, never on the grants).
//
// FUs latch the issued bundle at the clock edge (issue cycle = EX cycle for
// the ALU; address-present cycle for the LSU; start cycle for the MDU).
//
// FLUSH: entries younger than a mispredicted branch (circular age compare
// against rob_head) are invalidated; tflush clears everything.
// =============================================================================
`include "ooo_defs.vh"

module ooo_rs (
  input  wire        clk,
  input  wire        resetn,

  // allocation from rename
  input  wire        ren_rs_valid,
  input  wire [1:0]  rs_fu,
  input  wire [3:0]  rs_alu_op,
  input  wire [2:0]  rs_f3,
  input  wire [1:0]  rs_a_sel,
  input  wire [31:0] rs_pc,
  input  wire [31:0] rs_imm,
  input  wire [`PREG_W-1:0] rs_pd_tag,
  input  wire        rs_dest_valid,
  input  wire [`ROB_W-1:0] rs_rob_idx,
  input  wire [1:0]  rs_brj,
  input  wire [`PREG_W-1:0] rs_q1,
  input  wire [`PREG_W-1:0] rs_q2,
  input  wire        rs_r1,
  input  wire        rs_r2,
  input  wire [31:0] rs_v1,
  input  wire [31:0] rs_v2,
  input  wire        rs_pred_taken,
  input  wire [31:0] rs_pred_target,
  input  wire [`GHR_W-1:0] rs_ghr_snap,
  output wire        rs_full,

  // CDB snoop
  input  wire        cdb_valid,
  input  wire [`PREG_W-1:0] cdb_tag,
  input  wire [31:0] cdb_value,

  // issue: ALU
  output wire        iss_alu_valid,
  output wire [3:0]  iss_alu_op,
  output wire [2:0]  iss_alu_f3,
  output wire [1:0]  iss_alu_a_sel,
  output wire [31:0] iss_alu_pc,
  output wire [31:0] iss_alu_imm,
  output wire [31:0] iss_alu_v1,
  output wire [31:0] iss_alu_v2,
  output wire [`PREG_W-1:0] iss_alu_pd_tag,
  output wire        iss_alu_dest_valid,
  output wire [`ROB_W-1:0] iss_alu_rob_idx,
  output wire [1:0]  iss_alu_brj,
  output wire        iss_alu_pred_taken,
  output wire [31:0] iss_alu_pred_target,
  output wire [`GHR_W-1:0] iss_alu_ghr_snap,
  input  wire        alu_accept,

  // issue: MDU
  output wire        iss_mdu_valid,
  output wire [2:0]  iss_mdu_f3,
  output wire [31:0] iss_mdu_v1,
  output wire [31:0] iss_mdu_v2,
  output wire [`PREG_W-1:0] iss_mdu_pd_tag,
  output wire [`ROB_W-1:0] iss_mdu_rob_idx,
  input  wire        mdu_accept,

  // issue: LSU load candidate (accepted iff lsu_accept)
  output wire        iss_ld_valid,
  output wire [2:0]  iss_ld_f3,
  output wire [31:0] iss_ld_v1,
  output wire [31:0] iss_ld_imm,
  output wire [`PREG_W-1:0] iss_ld_pd_tag,
  output wire [`ROB_W-1:0] iss_ld_rob_idx,
  input  wire        lsu_accept,

  // flush / recovery
  input  wire        flush_valid,
  input  wire [`ROB_W-1:0] flush_idx,
  input  wire [`ROB_W-1:0] rob_head,
  input  wire        tflush,

  // block-clear events for the load retry mask
  input  wire        com_store_ev,       // store committed this cycle
  input  wire        retire_ev,          // any instruction retired
  input  wire        lsu_cdb_grant_ev    // load pipe drained to CDB
);

  // ------------------------------------------------------------------
  // Entry storage
  // ------------------------------------------------------------------
  logic [`N_RS-1:0]   e_valid;
  logic [1:0]         e_fu        [0:`N_RS-1];
  logic [3:0]         e_alu_op    [0:`N_RS-1];
  logic [2:0]         e_f3        [0:`N_RS-1];
  logic [1:0]         e_a_sel     [0:`N_RS-1];
  logic [31:0]        e_pc        [0:`N_RS-1];
  logic [31:0]        e_imm       [0:`N_RS-1];
  logic [`PREG_W-1:0] e_pd_tag    [0:`N_RS-1];
  logic               e_dest_valid[0:`N_RS-1];
  logic [`ROB_W-1:0]  e_rob_idx   [0:`N_RS-1];
  logic [1:0]         e_brj       [0:`N_RS-1];
  logic [`PREG_W-1:0] e_q1        [0:`N_RS-1];
  logic [`PREG_W-1:0] e_q2        [0:`N_RS-1];
  logic               e_r1        [0:`N_RS-1];
  logic               e_r2        [0:`N_RS-1];
  logic [31:0]        e_v1        [0:`N_RS-1];
  logic [31:0]        e_v2        [0:`N_RS-1];
  logic               e_pred_taken [0:`N_RS-1];
  logic [31:0]        e_pred_target [0:`N_RS-1];
  logic [`GHR_W-1:0]  e_ghr_snap  [0:`N_RS-1];

  assign rs_full = &e_valid;

  // allocation slot: lowest invalid entry
  reg [`RS_W-1:0] alloc_slot;
  integer k;
  always @* begin
    alloc_slot = `RS_W'd0;
    for (k = `N_RS-1; k >= 0; k = k - 1)
      if (!e_valid[k]) alloc_slot = k[`RS_W-1:0];
  end

  // ------------------------------------------------------------------
  // Issue selection: lowest-index ready entry per FU
  // ------------------------------------------------------------------
  wire [`N_RS-1:0] killed;
  genvar g;
  generate
    for (g = 0; g < `N_RS; g = g + 1) begin : gen_kill
      assign killed[g] = flush_valid &&
                         `OOO_YOUNGER(e_rob_idx[g], flush_idx, rob_head);
    end
  endgenerate

  // Load retry mask: an LSU candidate that ooo_lsu REJECTS (disambiguation
  // block, port busy, non-speculative-peripheral rule) is masked so a lower
  // slot cannot starve older unblocked loads behind it (that pattern
  // deadlocks: blocked youngest load in slot 0, older load in slot 1 whose
  // progress would clear the block). The mask clears on any event that can
  // change a block condition: CDB broadcast, store commit, any retire,
  // load-pipe drain, flush.
  logic [`N_RS-1:0] ld_wait;
  wire ld_clear_ev = cdb_valid || com_store_ev || retire_ev || lsu_cdb_grant_ev ||
                     flush_valid || tflush;

  reg               found_alu, found_mdu, found_ld;
  reg  [`RS_W-1:0]  sel_alu, sel_mdu, sel_ld;
  integer s;
  always @* begin
    found_alu = 1'b0; found_mdu = 1'b0; found_ld = 1'b0;
    sel_alu = `RS_W'd0; sel_mdu = `RS_W'd0; sel_ld = `RS_W'd0;
    for (s = `N_RS-1; s >= 0; s = s - 1) begin
      if (e_valid[s] && e_r1[s] && e_r2[s] && !killed[s] &&
          !((e_fu[s] == `FU_LSU) && ld_wait[s])) begin
        case (e_fu[s])
          `FU_ALU: begin found_alu = 1'b1; sel_alu = s[`RS_W-1:0]; end
          `FU_MDU: begin found_mdu = 1'b1; sel_mdu = s[`RS_W-1:0]; end
          default: begin found_ld  = 1'b1; sel_ld  = s[`RS_W-1:0]; end
        endcase
      end
    end
  end

  // grant budget: at most 2 issues per cycle (ALU + one other)
  wire grant_alu = found_alu && alu_accept;
  wire grant_mdu = found_mdu && mdu_accept;
  wire ld_budget = !(grant_alu && grant_mdu);
  wire grant_ld  = found_ld && lsu_accept && ld_budget;

  assign iss_alu_valid      = grant_alu;
  assign iss_alu_op         = e_alu_op[sel_alu];
  assign iss_alu_f3         = e_f3[sel_alu];
  assign iss_alu_a_sel      = e_a_sel[sel_alu];
  assign iss_alu_pc         = e_pc[sel_alu];
  assign iss_alu_imm        = e_imm[sel_alu];
  assign iss_alu_v1         = e_v1[sel_alu];
  assign iss_alu_v2         = e_v2[sel_alu];
  assign iss_alu_pd_tag     = e_pd_tag[sel_alu];
  assign iss_alu_dest_valid = e_dest_valid[sel_alu];
  assign iss_alu_rob_idx    = e_rob_idx[sel_alu];
  assign iss_alu_brj        = e_brj[sel_alu];
  assign iss_alu_pred_taken = e_pred_taken[sel_alu];
  assign iss_alu_pred_target= e_pred_target[sel_alu];
  assign iss_alu_ghr_snap   = e_ghr_snap[sel_alu];

  assign iss_mdu_valid      = grant_mdu;
  assign iss_mdu_f3         = e_f3[sel_mdu];
  assign iss_mdu_v1         = e_v1[sel_mdu];
  assign iss_mdu_v2         = e_v2[sel_mdu];
  assign iss_mdu_pd_tag     = e_pd_tag[sel_mdu];
  assign iss_mdu_rob_idx    = e_rob_idx[sel_mdu];

  assign iss_ld_valid       = found_ld && ld_budget;
  assign iss_ld_f3          = e_f3[sel_ld];
  assign iss_ld_v1          = e_v1[sel_ld];
  assign iss_ld_imm         = e_imm[sel_ld];
  assign iss_ld_pd_tag      = e_pd_tag[sel_ld];
  assign iss_ld_rob_idx     = e_rob_idx[sel_ld];

  // ------------------------------------------------------------------
  // Sequential: alloc, CDB snoop, grant clear, flush
  // ------------------------------------------------------------------
  // load rejected by the LSU this cycle -> mask it (see ld_wait above)
  wire ld_rejected = iss_ld_valid && !lsu_accept;

  integer i;
  always_ff @(posedge clk or negedge resetn) begin
    if (!resetn) begin
      e_valid <= {`N_RS{1'b0}};
      ld_wait <= {`N_RS{1'b0}};
    end else if (tflush) begin
      e_valid <= {`N_RS{1'b0}};
      ld_wait <= {`N_RS{1'b0}};
    end else begin
      // ---- load retry mask ----
      if (ld_clear_ev)
        ld_wait <= {`N_RS{1'b0}};
      else if (ld_rejected)
        ld_wait[sel_ld] <= 1'b1;
      if (grant_ld) ld_wait[sel_ld] <= 1'b0;
      if (flush_valid) ld_wait <= ld_wait & ~killed;

      for (i = 0; i < `N_RS; i = i + 1) begin
        // CDB snoop (operand capture)
        if (e_valid[i] && cdb_valid) begin
          if (!e_r1[i] && (e_q1[i] == cdb_tag)) begin
            e_v1[i] <= cdb_value;
            e_r1[i] <= 1'b1;
          end
          if (!e_r2[i] && (e_q2[i] == cdb_tag)) begin
            e_v2[i] <= cdb_value;
            e_r2[i] <= 1'b1;
          end
        end
        // invalidate on grant or branch-mispredict flush
        if ((grant_alu && (sel_alu == i[`RS_W-1:0])) ||
            (grant_mdu && (sel_mdu == i[`RS_W-1:0])) ||
            (grant_ld  && (sel_ld  == i[`RS_W-1:0])) ||
            killed[i])
          e_valid[i] <= 1'b0;
      end

      // allocation (after clears; alloc_slot is never a granted slot
      // because granted entries were still valid when the slot was chosen)
      if (ren_rs_valid) begin
        e_valid[alloc_slot]        <= 1'b1;
        e_fu[alloc_slot]           <= rs_fu;
        e_alu_op[alloc_slot]       <= rs_alu_op;
        e_f3[alloc_slot]           <= rs_f3;
        e_a_sel[alloc_slot]        <= rs_a_sel;
        e_pc[alloc_slot]           <= rs_pc;
        e_imm[alloc_slot]          <= rs_imm;
        e_pd_tag[alloc_slot]       <= rs_pd_tag;
        e_dest_valid[alloc_slot]   <= rs_dest_valid;
        e_rob_idx[alloc_slot]      <= rs_rob_idx;
        e_brj[alloc_slot]          <= rs_brj;
        e_q1[alloc_slot]           <= rs_q1;
        e_q2[alloc_slot]           <= rs_q2;
        e_r1[alloc_slot]           <= rs_r1;
        e_r2[alloc_slot]           <= rs_r2;
        e_v1[alloc_slot]           <= rs_v1;
        e_v2[alloc_slot]           <= rs_v2;
        e_pred_taken[alloc_slot]   <= rs_pred_taken;
        e_pred_target[alloc_slot]  <= rs_pred_target;
        e_ghr_snap[alloc_slot]     <= rs_ghr_snap;
      end
    end
  end

endmodule
