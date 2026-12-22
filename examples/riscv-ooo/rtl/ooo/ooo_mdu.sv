// =============================================================================
// ooo_mdu.sv — mul/div FU for the OoO core (adapted from rtl/inorder/rv32_muldiv.sv)
//
//   op = funct3: 000 MUL  001 MULH  010 MULHSU  011 MULHU
//                100 DIV  101 DIVU  110 REM     111 REMU
//
// Multiplies: combinational, result registered at the end of the issue
// cycle (1-cycle). Divides: iterative restoring divider, ~34 cycles; the
// unit accepts a new op only when idle (SPEC_OOO §5: not pipelined across
// divs). The completed result waits in the FU output register for the CDB
// (highest priority client); losers elsewhere hold.
//
// A mispredicted branch kills an in-flight younger divide (state reset to
// IDLE) and/or a younger result waiting for the CDB. tflush resets all.
// RISC-V divide corner cases (div-by-zero, signed overflow) are handled
// exactly as in the verified in-order unit.
// =============================================================================
`include "ooo_defs.vh"

module ooo_mdu (
  input  wire        clk,
  input  wire        resetn,

  // issue bundle from RS
  input  wire        iss_mdu_valid,
  input  wire [2:0]  iss_mdu_f3,
  input  wire [31:0] iss_mdu_v1,
  input  wire [31:0] iss_mdu_v2,
  input  wire [`PREG_W-1:0] iss_mdu_pd_tag,
  input  wire [`ROB_W-1:0] iss_mdu_rob_idx,
  output wire        mdu_accept,

  // CDB (highest priority client)
  output wire        mdu_cdb_req,
  output wire [`PREG_W-1:0] mdu_cdb_tag,
  output wire [31:0] mdu_cdb_value,
  output wire [`ROB_W-1:0] mdu_cdb_rob,
  input  wire        mdu_cdb_grant,

  // flush
  input  wire        flush_valid,
  input  wire [`ROB_W-1:0] flush_idx,
  input  wire [`ROB_W-1:0] rob_head,
  input  wire        tflush
);

  // ------------------------------------------------------------------
  // Combinational multipliers (same-cycle, on the issue operands)
  // ------------------------------------------------------------------
  wire signed [63:0] p_ss = $signed(iss_mdu_v1) * $signed(iss_mdu_v2);
  wire        [63:0] p_uu = iss_mdu_v1 * iss_mdu_v2;
  wire signed [32:0] a_su   = {iss_mdu_v1[31], iss_mdu_v1};
  wire signed [32:0] b_su   = {1'b0, iss_mdu_v2};
  wire signed [65:0] p_su66 = a_su * b_su;
  wire        [63:0] p_su   = p_su66[63:0];

  reg [31:0] mul_result;
  always @* begin
    case (iss_mdu_f3[1:0])
      2'b00:   mul_result = p_ss[31:0];
      2'b01:   mul_result = p_ss[63:32];
      2'b10:   mul_result = p_su[63:32];
      default: mul_result = p_uu[63:32];
    endcase
  end

  // ------------------------------------------------------------------
  // Iterative restoring divider (from rv32_muldiv, + kill)
  // ------------------------------------------------------------------
  localparam [1:0] S_IDLE = 2'd0;
  localparam [1:0] S_RUN  = 2'd1;
  localparam [1:0] S_FIN  = 2'd2;

  logic [1:0]  state;
  logic [4:0]  cnt;
  logic [31:0] divisor;
  logic [31:0] quot;
  logic [32:0] rem;
  logic        neg_q;
  logic        neg_r;
  logic        rem_sel;
  logic        div_zero;
  logic [31:0] a_save;
  // in-flight bookkeeping
  logic [`PREG_W-1:0] cur_tag;
  logic [`ROB_W-1:0]  cur_rob;

  wire is_signed = ~iss_mdu_f3[0];

  wire [32:0] rem_sh  = {rem[31:0], quot[31]};
  wire [31:0] quot_sh = {quot[30:0], 1'b0};
  wire        sub_ge  = rem_sh >= {1'b0, divisor};

  reg [31:0] div_result;
  always @* begin
    if (div_zero)
      div_result = rem_sel ? a_save : 32'hFFFF_FFFF;
    else if (rem_sel)
      div_result = neg_r ? (~rem[31:0] + 32'd1) : rem[31:0];
    else
      div_result = neg_q ? (~quot + 32'd1) : quot;
  end

  // ------------------------------------------------------------------
  // Output register + CDB handshake
  // ------------------------------------------------------------------
  logic               out_valid;
  logic [`PREG_W-1:0] out_tag;
  logic [31:0]        out_value;
  logic [`ROB_W-1:0]  out_rob;

  wire iss_killed = flush_valid &&
                    `OOO_YOUNGER(iss_mdu_rob_idx, flush_idx, rob_head);
  wire cur_killed = flush_valid &&
                    `OOO_YOUNGER(cur_rob, flush_idx, rob_head);
  wire out_killed = flush_valid &&
                    `OOO_YOUNGER(out_rob, flush_idx, rob_head);

  assign mdu_accept = (state == S_IDLE) && (!out_valid || mdu_cdb_grant);

  assign mdu_cdb_req   = out_valid && !out_killed;
  assign mdu_cdb_tag   = out_tag;
  assign mdu_cdb_value = out_value;
  assign mdu_cdb_rob   = out_rob;

  always_ff @(posedge clk or negedge resetn) begin
    if (!resetn) begin
      state    <= S_IDLE;
      cnt      <= 5'd0;
      divisor  <= 32'd0;
      quot     <= 32'd0;
      rem      <= 33'd0;
      neg_q    <= 1'b0;
      neg_r    <= 1'b0;
      rem_sel  <= 1'b0;
      div_zero <= 1'b0;
      a_save   <= 32'd0;
      cur_tag  <= `PREG_W'd0;
      cur_rob  <= {`ROB_W{1'b0}};
      out_valid<= 1'b0;
      out_tag  <= `PREG_W'd0;
      out_value<= 32'd0;
      out_rob  <= {`ROB_W{1'b0}};
    end else if (tflush) begin
      state    <= S_IDLE;
      out_valid<= 1'b0;
    end else begin
      // ---- output register ----
      if (out_killed || mdu_cdb_grant) out_valid <= 1'b0;

      // ---- divider FSM ----
      case (state)
        S_IDLE: begin
          if (iss_mdu_valid && !iss_killed) begin
            if (iss_mdu_f3[2]) begin
              // start a divide
              cur_tag  <= iss_mdu_pd_tag;
              cur_rob  <= iss_mdu_rob_idx;
              rem_sel  <= iss_mdu_f3[1];
              neg_q    <= is_signed & (iss_mdu_v1[31] ^ iss_mdu_v2[31]);
              neg_r    <= is_signed & iss_mdu_v1[31];
              a_save   <= iss_mdu_v1;
              if (iss_mdu_v2 == 32'd0) begin
                div_zero <= 1'b1;
                state    <= S_FIN;
              end else begin
                div_zero <= 1'b0;
                quot     <= (is_signed && iss_mdu_v1[31]) ? (~iss_mdu_v1 + 32'd1)
                                                          : iss_mdu_v1;
                divisor  <= (is_signed && iss_mdu_v2[31]) ? (~iss_mdu_v2 + 32'd1)
                                                          : iss_mdu_v2;
                rem      <= 33'd0;
                cnt      <= 5'd0;
                state    <= S_RUN;
              end
            end else begin
              // multiply: 1 cycle, straight into the output register
              out_valid <= 1'b1;
              out_tag   <= iss_mdu_pd_tag;
              out_value <= mul_result;
              out_rob   <= iss_mdu_rob_idx;
            end
          end
        end

        S_RUN: begin
          if (cur_killed) begin
            state <= S_IDLE;          // mispredicted-path divide: abandon
          end else begin
            if (sub_ge) begin
              rem  <= rem_sh - {1'b0, divisor};
              quot <= {quot_sh[31:1], 1'b1};
            end else begin
              rem  <= rem_sh;
              quot <= quot_sh;
            end
            if (cnt == 5'd31) state <= S_FIN;
            else              cnt   <= cnt + 5'd1;
          end
        end

        S_FIN: begin
          if (cur_killed) begin
            state <= S_IDLE;
          end else begin
            out_valid <= 1'b1;        // out reg is guaranteed empty (MDU was
            out_tag   <= cur_tag;     // busy, nothing else could fill it)
            out_value <= div_result;
            out_rob   <= cur_rob;
            state     <= S_IDLE;
          end
        end

        default: state <= S_IDLE;
      endcase
    end
  end

endmodule
