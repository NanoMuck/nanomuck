// =============================================================================
// ooo_fetch.sv — F1/F2 front-end: PC select, gshare PHT, BTB, RAS, skid buffer
//
// TIMING (sync-read imem, BRAM style — identical contract to the v1 core):
//   cycle N  : pc_reg drives imem_addr; BTB/PHT/RAS are read combinationally
//              with pc_reg (F1) and the prediction is registered alongside
//              the PC of the in-flight fetch.
//   cycle N+1: imem_rdata is valid (F2). The BRAM output register *is* the
//              F2 instruction register; a skid (hold_*) captures it when the
//              decode stage stalls.
//
// NEXT-PC PRIORITY (SPEC_OOO §2):
//   commit-redirect (trap/mret) > EX-redirect (mispredict) > DEC-redirect
//   (non-BTB JAL resolved statically in decode) > BTB-hit predicted target
//   (branch-taken / JAL / JALR-ret via RAS top) > PC+4.
//
// PREDICTOR:
//   gshare: PHT index = PC[9:2] ^ GHR, predict taken if PHT[idx][1].
//   BTB   : 64-entry direct mapped, index PC[7:2], tag PC[31:8], type tells
//           branch / jal / jalr-ret. JALR/ret predicted from RAS top.
//   GHR   : shifted at F1 for every BTB-hit conditional branch with the
//           predicted direction (fetch is not stalled and not redirected).
//           Each fetched instruction carries ghr_snap = GHR before its own
//           shift. On mispredict the recovery restores GHR <= snap << 1 |
//           actual (single write here, has priority over the F1 shift).
//   RAS   : 8 x 32. Push/pop happen at RENAME (single in-order point, no
//           races): calls (rd=x1/x5) push pc+4, returns pop. F1 only reads
//           the top combinationally for JALR prediction. On mispredict the
//           ROB-snapshotted pointer is restored (values above the restored
//           pointer may be stale: prediction-only effect, documented).
//   Updates (PHT/BTB) happen at branch resolution in EX via the bru_* port.
// =============================================================================
`include "ooo_defs.vh"

module ooo_fetch (
  input  wire        clk,
  input  wire        resetn,

  // imem (sync read)
  output wire [31:0] imem_addr,
  input  wire [31:0] imem_rdata,

  // backpressure: decode consumes the F2 bundle this cycle
  input  wire        dec_ready,

  // redirects (priority order)
  input  wire        com_red_valid,
  input  wire [31:0] com_red_target,
  input  wire        ex_red_valid,
  input  wire [31:0] ex_red_target,
  input  wire        dec_red_valid,
  input  wire [31:0] dec_red_target,

  // F2 bundle to decode
  output wire        f2_valid,
  output wire [31:0] f2_pc,
  output wire [31:0] f2_instr,
  output wire        f2_pred_taken,
  output wire [31:0] f2_pred_target,
  output wire [`GHR_W-1:0] f2_ghr_snap,
  output wire        f2_btb_hit,
  output wire [1:0]  f2_btb_type,

  // branch resolution update (from EX, registered there)
  input  wire        bru_valid,
  input  wire        bru_taken,        // actual outcome
  input  wire [31:0] bru_pc,
  input  wire [31:0] bru_target,       // actual taken target
  input  wire        bru_is_branch,
  input  wire        bru_is_jal,
  input  wire        bru_is_jalr,
  input  wire [`GHR_W-1:0] bru_ghr_snap,
  input  wire        bru_mispredict,

  // RAS control from rename
  input  wire        ras_push_valid,
  input  wire [31:0] ras_push_data,
  input  wire        ras_pop_valid,
  // RAS pointer restore from recovery (ROB snapshot)
  input  wire        ras_restore_valid,
  input  wire [`RAS_W-1:0] ras_restore_ptr,
  output wire [`RAS_W-1:0] ras_ptr_o     // current ptr (rename snapshot)
);

  // ------------------------------------------------------------------
  // Predictor storage
  // ------------------------------------------------------------------
  logic [`GHR_W-1:0] ghr;
  // NanoMuck: the PHT is one packed vector (2 bits per entry) so its reset is a
  // single assignment. Verilator does not support a delayed assignment to an
  // unpacked array inside a 256-iteration loop (BLKLOOPINIT). Same reset value
  // (weakly not-taken) and same update rule as before.
  logic [2*`N_PHT-1:0] pht;
  logic              btb_valid [0:`N_BTB-1];
  logic [25:0]       btb_tag   [0:`N_BTB-1];
  logic [31:0]       btb_target[0:`N_BTB-1];
  logic [1:0]        btb_type  [0:`N_BTB-1];
  logic [31:0]       ras [0:`N_RAS-1];
  logic [`RAS_W-1:0] ras_ptr;

  // ------------------------------------------------------------------
  // F1: PC register + combinational prediction with pc_reg
  // ------------------------------------------------------------------
  logic [31:0] pc_reg;

  assign imem_addr = pc_reg;

  wire [7:0]  pht_idx   = pc_reg[9:2] ^ ghr;
  wire        pht_taken = pht[{pht_idx, 1'b1}];
  wire [5:0]  btb_idx   = pc_reg[7:2];
  // NanoMuck: the 26-bit tag holds pc[31:8] zero-extended; written explicitly.
  wire        f1_btb_hit   = btb_valid[btb_idx] && (btb_tag[btb_idx] == {2'b00, pc_reg[31:8]});
  wire [1:0]  f1_btb_type  = btb_type[btb_idx];
  wire [31:0] ras_top      = ras[ras_ptr - `RAS_W'd1];
  assign ras_ptr_o = ras_ptr;

  wire        f1_pred_taken = f1_btb_hit &&
                              ((f1_btb_type == `BTB_JAL) ||
                               ((f1_btb_type == `BTB_BRANCH) && pht_taken) ||
                               (f1_btb_type == `BTB_JALR));
  wire [31:0] f1_pred_target = (f1_btb_type == `BTB_JALR) ? ras_top
                                                           : btb_target[btb_idx];

  wire        any_redirect = com_red_valid || ex_red_valid || dec_red_valid;
  wire [31:0] redirect_target = com_red_valid ? com_red_target :
                                ex_red_valid  ? ex_red_target  : dec_red_target;

  wire [31:0] next_pc = any_redirect  ? redirect_target :
                        f1_pred_taken ? f1_pred_target  : (pc_reg + 32'd4);

  // ------------------------------------------------------------------
  // F1 -> F2 pipeline registers (track the in-flight fetch)
  // ------------------------------------------------------------------
  logic [31:0] f1_pc_q;
  logic        f1_pred_taken_q;
  logic [31:0] f1_pred_target_q;
  logic [`GHR_W-1:0] f1_ghr_snap_q;
  logic        f1_btb_hit_q;
  logic [1:0]  f1_btb_type_q;

  logic        f_valid;      // rdata arriving this cycle belongs to the path
  logic        hold_valid;   // skid: F2 bundle captured across a stall
  logic [31:0] hold_instr;
  logic [31:0] hold_pc;
  logic        hold_pred_taken;
  logic [31:0] hold_pred_target;
  logic [`GHR_W-1:0] hold_ghr_snap;
  logic        hold_btb_hit;
  logic [1:0]  hold_btb_type;

  // F2 bundle (combinational view presented to decode)
  assign f2_valid       = f_valid;
  assign f2_pc          = hold_valid ? hold_pc          : f1_pc_q;
  assign f2_instr       = hold_valid ? hold_instr       : imem_rdata;
  assign f2_pred_taken  = hold_valid ? hold_pred_taken  : f1_pred_taken_q;
  assign f2_pred_target = hold_valid ? hold_pred_target : f1_pred_target_q;
  assign f2_ghr_snap    = hold_valid ? hold_ghr_snap    : f1_ghr_snap_q;
  assign f2_btb_hit     = hold_valid ? hold_btb_hit     : f1_btb_hit_q;
  assign f2_btb_type    = hold_valid ? hold_btb_type    : f1_btb_type_q;

  wire stall = f2_valid && !dec_ready;

  // ------------------------------------------------------------------
  // Sequential: PC, F1/F2 tracking, skid
  // ------------------------------------------------------------------
  always_ff @(posedge clk or negedge resetn) begin
    if (!resetn) begin
      pc_reg           <= 32'd0;
      f1_pc_q          <= 32'd0;
      f1_pred_taken_q  <= 1'b0;
      f1_pred_target_q <= 32'd0;
      f1_ghr_snap_q    <= {`GHR_W{1'b0}};
      f1_btb_hit_q     <= 1'b0;
      f1_btb_type_q    <= 2'd0;
      f_valid          <= 1'b0;
      hold_valid       <= 1'b0;
      hold_instr       <= 32'd0;
      hold_pc          <= 32'd0;
      hold_pred_taken  <= 1'b0;
      hold_pred_target <= 32'd0;
      hold_ghr_snap    <= {`GHR_W{1'b0}};
      hold_btb_hit     <= 1'b0;
      hold_btb_type    <= 2'd0;
    end else begin
      // the registered F1 info always tracks pc_reg (frozen on stall, so the
      // re-presented fetch keeps matching)
      f1_pc_q          <= pc_reg;
      f1_pred_taken_q  <= f1_pred_taken;
      f1_pred_target_q <= f1_pred_target;
      f1_ghr_snap_q    <= ghr;
      f1_btb_hit_q     <= f1_btb_hit;
      f1_btb_type_q    <= f1_btb_type;

      if (any_redirect) begin
        pc_reg     <= redirect_target;
        f_valid    <= 1'b0;      // kill the in-flight wrong-path fetch
        hold_valid <= 1'b0;      // kill the F2 bundle (wrong path)
      end else if (stall) begin
        pc_reg  <= pc_reg;
        f_valid <= f_valid;
        if (!hold_valid) begin
          hold_valid       <= 1'b1;
          hold_instr       <= imem_rdata;
          hold_pc          <= f1_pc_q;
          hold_pred_taken  <= f1_pred_taken_q;
          hold_pred_target <= f1_pred_target_q;
          hold_ghr_snap    <= f1_ghr_snap_q;
          hold_btb_hit     <= f1_btb_hit_q;
          hold_btb_type    <= f1_btb_type_q;
        end
      end else begin
        pc_reg     <= next_pc;
        f_valid    <= 1'b1;
        hold_valid <= 1'b0;
      end
    end
  end

  // ------------------------------------------------------------------
  // Predictor sequential state
  // ------------------------------------------------------------------
  wire        fetch_advancing = !any_redirect && !stall;
  wire        f1_shift_ghr = fetch_advancing && f1_btb_hit &&
                             (f1_btb_type == `BTB_BRANCH);

  wire [7:0]  bru_pht_idx = bru_pc[9:2] ^ bru_ghr_snap;
  wire [1:0]  bru_pht_old = pht[{bru_pht_idx, 1'b0} +: 2];

  integer i;
  always_ff @(posedge clk or negedge resetn) begin
    if (!resetn) begin
      ghr     <= {`GHR_W{1'b0}};
      ras_ptr <= `RAS_W'd0;
      pht     <= {`N_PHT{2'b01}};
      for (i = 0; i < `N_BTB; i = i + 1) begin
        btb_valid[i]  <= 1'b0;
        btb_tag[i]    <= 26'd0;
        btb_target[i] <= 32'd0;
        btb_type[i]   <= 2'd0;
      end
      for (i = 0; i < `N_RAS; i = i + 1) ras[i] <= 32'd0;
    end else begin
      // ---- GHR: mispredict restore beats the speculative F1 shift ----
      if (bru_mispredict && bru_is_branch)
        ghr <= {bru_ghr_snap[`GHR_W-2:0], bru_taken};
      else if (f1_shift_ghr)
        ghr <= {ghr[`GHR_W-2:0], pht_taken};

      // ---- PHT: 2-bit saturating update on every resolved branch ----
      if (bru_valid && bru_is_branch) begin
        if (bru_taken)
          pht[{bru_pht_idx, 1'b0} +: 2] <= (bru_pht_old == 2'b11) ? 2'b11 : bru_pht_old + 2'b01;
        else
          pht[{bru_pht_idx, 1'b0} +: 2] <= (bru_pht_old == 2'b00) ? 2'b00 : bru_pht_old - 2'b01;
      end

      // ---- BTB: allocate on taken branches and all jumps ----
      if (bru_valid && (bru_taken || bru_is_jal || bru_is_jalr)) begin
        btb_valid[bru_pc[7:2]]  <= 1'b1;
        btb_tag[bru_pc[7:2]]    <= {2'b00, bru_pc[31:8]};
        btb_target[bru_pc[7:2]] <= bru_target;
        btb_type[bru_pc[7:2]]   <= bru_is_jal  ? `BTB_JAL :
                                   bru_is_jalr ? `BTB_JALR : `BTB_BRANCH;
      end

      // ---- RAS: pointer restore (recovery) beats rename push/pop ----
      if (ras_restore_valid) begin
        ras_ptr <= ras_restore_ptr;
      end else if (ras_push_valid) begin
        ras[ras_ptr] <= ras_push_data;
        ras_ptr      <= ras_ptr + `RAS_W'd1;
      end else if (ras_pop_valid) begin
        ras_ptr      <= ras_ptr - `RAS_W'd1;
      end
    end
  end

endmodule
