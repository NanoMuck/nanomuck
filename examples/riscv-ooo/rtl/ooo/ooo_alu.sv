// =============================================================================
// ooo_alu.sv — integer ALU FU + branch/jump resolution (1-cycle pipelined)
//
// Issue cycle M: the RS presents a ready bundle; the ALU result, branch
// condition and branch target are computed COMBINATIONALLY and registered
// at the end of M into the FU output register. Cycle M+1: the output
// register requests the CDB until granted (CDB priority: MDU > LSU > ALU;
// losers hold, per SPEC_OOO §5).
//
// Branches/jumps resolve here (EX): actual outcome + target are compared
// with the prediction carried in the bundle; a mismatch pulses
// br_mispredict (registered, i.e. "actions next cycle" per SPEC_OOO §7).
// The branch itself still broadcasts on the CDB (dummy tag 0 for plain
// branches — ROB done-marking only; JAL/JALR deliver link = pc+4).
// Every resolved branch/jump also drives bru_* (PHT/BTB update, GHR repair
// info for the fetch unit).
//
// A younger op issuing in the same cycle as an older branch's mispredict
// flush is killed here (and in the RS) — it never reaches the output reg.
// =============================================================================
`include "ooo_defs.vh"

module ooo_alu (
  input  wire        clk,
  input  wire        resetn,

  // issue bundle from RS
  input  wire        iss_alu_valid,
  input  wire [3:0]  iss_alu_op,
  input  wire [2:0]  iss_alu_f3,
  input  wire [1:0]  iss_alu_a_sel,
  input  wire [31:0] iss_alu_pc,
  input  wire [31:0] iss_alu_imm,
  input  wire [31:0] iss_alu_v1,
  input  wire [31:0] iss_alu_v2,
  input  wire [`PREG_W-1:0] iss_alu_pd_tag,
  input  wire        iss_alu_dest_valid,
  input  wire [`ROB_W-1:0] iss_alu_rob_idx,
  input  wire [1:0]  iss_alu_brj,       // 0=none 1=branch 2=jal 3=jalr
  input  wire        iss_alu_pred_taken,
  input  wire [31:0] iss_alu_pred_target,
  input  wire [`GHR_W-1:0] iss_alu_ghr_snap,
  output wire        alu_accept,

  // CDB
  output wire        alu_cdb_req,
  output wire [`PREG_W-1:0] alu_cdb_tag,
  output wire [31:0] alu_cdb_value,
  output wire [`ROB_W-1:0] alu_cdb_rob,
  input  wire        alu_cdb_grant,

  // branch resolution (registered; valid during cycle M+1)
  output reg         br_mispredict,
  output reg  [`ROB_W-1:0] br_mis_rob,
  output reg  [31:0] br_mis_target,
  output reg         bru_valid,
  output reg         bru_taken,
  output reg  [31:0] bru_pc,
  output reg  [31:0] bru_target,
  output reg         bru_is_branch,
  output reg         bru_is_jal,
  output reg         bru_is_jalr,
  output reg  [`GHR_W-1:0] bru_ghr_snap,

  // flush
  input  wire        flush_valid,
  input  wire [`ROB_W-1:0] flush_idx,
  input  wire [`ROB_W-1:0] rob_head,
  input  wire        tflush
);

  // ------------------------------------------------------------------
  // Combinational execute (issue cycle M)
  // ------------------------------------------------------------------
  wire [31:0] a = (iss_alu_a_sel == `A_PC)   ? iss_alu_pc :
                  (iss_alu_a_sel == `A_ZERO) ? 32'd0      : iss_alu_v1;
  wire [31:0] b = iss_alu_v2;                 // imm already folded into v2

  reg [31:0] alu_y;
  always @* begin
    case (iss_alu_op)
      `ALU_ADD:  alu_y = a + b;
      `ALU_SUB:  alu_y = a - b;
      `ALU_SLL:  alu_y = a << b[4:0];
      `ALU_SLT:  alu_y = ($signed(a) < $signed(b)) ? 32'd1 : 32'd0;
      `ALU_SLTU: alu_y = (a < b) ? 32'd1 : 32'd0;
      `ALU_XOR:  alu_y = a ^ b;
      `ALU_SRL:  alu_y = a >> b[4:0];
      `ALU_SRA:  alu_y = $signed(a) >>> b[4:0];
      `ALU_OR:   alu_y = a | b;
      `ALU_AND:  alu_y = a & b;
      default:   alu_y = 32'd0;
    endcase
  end

  // branch condition
  reg br_taken;
  always @* begin
    case (iss_alu_f3)
      3'b000:  br_taken = (iss_alu_v1 == iss_alu_v2);                    // BEQ
      3'b001:  br_taken = (iss_alu_v1 != iss_alu_v2);                    // BNE
      3'b100:  br_taken = ($signed(iss_alu_v1) <  $signed(iss_alu_v2));  // BLT
      3'b101:  br_taken = ($signed(iss_alu_v1) >= $signed(iss_alu_v2));  // BGE
      3'b110:  br_taken = (iss_alu_v1 <  iss_alu_v2);                    // BLTU
      3'b111:  br_taken = (iss_alu_v1 >= iss_alu_v2);                    // BGEU
      default: br_taken = 1'b0;
    endcase
  end

  wire is_brj       = (iss_alu_brj != 2'd0);
  wire actual_taken = (iss_alu_brj == 2'd1) ? br_taken : is_brj;  // jal/jalr always
  wire [31:0] actual_target =
      (iss_alu_brj == 2'd3) ? ((iss_alu_v1 + iss_alu_imm) & 32'hFFFF_FFFE)
                            :  (iss_alu_pc + iss_alu_imm);

  wire mispredict = is_brj &&
                    ((actual_taken != iss_alu_pred_taken) ||
                     (actual_taken && (actual_target != iss_alu_pred_target)));

  wire [31:0] result = ((iss_alu_brj == 2'd2) || (iss_alu_brj == 2'd3))
                       ? (iss_alu_pc + 32'd4)          // link
                       : alu_y;

  wire iss_killed = flush_valid &&
                    `OOO_YOUNGER(iss_alu_rob_idx, flush_idx, rob_head);

  // ------------------------------------------------------------------
  // Output register + CDB handshake
  // ------------------------------------------------------------------
  reg                  out_valid;
  reg  [`PREG_W-1:0]   out_tag;
  reg  [31:0]          out_value;
  reg  [`ROB_W-1:0]    out_rob;

  assign alu_cdb_req   = out_valid && !(flush_valid &&
                         `OOO_YOUNGER(out_rob, flush_idx, rob_head));
  assign alu_cdb_tag   = out_tag;
  assign alu_cdb_value = out_value;
  assign alu_cdb_rob   = out_rob;

  assign alu_accept = !out_valid || alu_cdb_grant;

  wire out_killed = flush_valid && `OOO_YOUNGER(out_rob, flush_idx, rob_head);

  always_ff @(posedge clk or negedge resetn) begin
    if (!resetn) begin
      out_valid      <= 1'b0;
      out_tag        <= `PREG_W'd0;
      out_value      <= 32'd0;
      out_rob        <= {`ROB_W{1'b0}};
      br_mispredict  <= 1'b0;
      br_mis_rob     <= {`ROB_W{1'b0}};
      br_mis_target  <= 32'd0;
      bru_valid      <= 1'b0;
      bru_taken      <= 1'b0;
      bru_pc         <= 32'd0;
      bru_target     <= 32'd0;
      bru_is_branch  <= 1'b0;
      bru_is_jal     <= 1'b0;
      bru_is_jalr    <= 1'b0;
      bru_ghr_snap   <= {`GHR_W{1'b0}};
    end else if (tflush) begin
      out_valid     <= 1'b0;
      br_mispredict <= 1'b0;
      bru_valid     <= 1'b0;
    end else begin
      // ---- FU output register ----
      if (out_killed || alu_cdb_grant)
        out_valid <= 1'b0;
      if (iss_alu_valid && !iss_killed) begin
        out_valid <= 1'b1;
        out_tag   <= iss_alu_dest_valid ? iss_alu_pd_tag : `PREG_W'd0;
        out_value <= result;
        out_rob   <= iss_alu_rob_idx;
      end

      // ---- branch resolution event (cycle M+1) ----
      br_mispredict <= iss_alu_valid && !iss_killed && mispredict;
      br_mis_rob    <= iss_alu_rob_idx;
      br_mis_target <= actual_taken ? actual_target : (iss_alu_pc + 32'd4);

      bru_valid     <= iss_alu_valid && !iss_killed && is_brj;
      bru_taken     <= actual_taken;
      bru_pc        <= iss_alu_pc;
      bru_target    <= actual_target;
      bru_is_branch <= (iss_alu_brj == 2'd1);
      bru_is_jal    <= (iss_alu_brj == 2'd2);
      bru_is_jalr   <= (iss_alu_brj == 2'd3);
      bru_ghr_snap  <= iss_alu_ghr_snap;
    end
  end

endmodule
