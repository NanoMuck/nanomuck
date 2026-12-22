// Requantiser shared by the quantised MAC and the matrix-vector accelerator (combinational).
//
// acc / 2**SHIFT rounded as ROUND says, then brought into OUT_BITS:
//   ROUND 0 truncate: arithmetic shift (floor, so -0.5 becomes -1)
//   ROUND 1 half up:  (acc + 2**(SHIFT-1)) >> SHIFT: ties go toward +infinity (-2.5 becomes -2)
//   ROUND 2 nearest even: more than half rounds up, exactly half goes to the even neighbour
// SHIFT = 0 drops nothing in every mode. SAT = 1 clamps to the OUT_BITS range, SAT = 0 keeps the low
// OUT_BITS bits (wraps). `clipped` is high whenever the rounded value did not fit OUT_BITS.
// ref/qref.py is the bit-exact model; its docstring has the table of worked examples.
`include "sb_params.svh"

module sb_requant #(
  parameter int ACC_BITS = `SB_QMAC_ACC_BITS,
  parameter int OUT_BITS = `SB_OUT_BITS,
  parameter int SHIFT    = `SB_SHIFT,
  parameter int ROUND    = `SB_ROUND,
  parameter int SAT      = `SB_SAT
) (
  input  logic signed [ACC_BITS-1:0] acc,
  output logic signed [OUT_BITS-1:0] out,
  output logic                       clipped
);
  localparam int QW = ACC_BITS + 1;  // the rounding carry needs one extra bit
  logic signed [QW-1:0] quotient;

  if (SHIFT == 0) begin : g_exact
    assign quotient = {acc[ACC_BITS-1], acc};
  end else begin : g_shift
    // The SHIFT bits that are dropped. Above the accumulator's width they are copies of its sign.
    wire [SHIFT-1:0] dropped;
    if (SHIFT <= ACC_BITS) begin : g_low
      assign dropped = acc[SHIFT-1:0];
    end else begin : g_sign
      assign dropped = {{(SHIFT-ACC_BITS){acc[ACC_BITS-1]}}, acc};
    end
    wire signed [ACC_BITS-1:0] shifted = acc >>> SHIFT;  // floor(acc / 2**SHIFT)
    wire half_bit = dropped[SHIFT-1];                    // the dropped bits are at least one half
    wire rest_set;                                       // ... and more than one half
    if (SHIFT > 1) begin : g_rest
      assign rest_set = |dropped[SHIFT-2:0];
    end else begin : g_no_rest
      assign rest_set = 1'b0;
    end
    wire floor_odd = shifted[0];
    wire round_up = (ROUND == 1) ? half_bit
                  : (ROUND == 2) ? (half_bit & (rest_set | floor_odd))
                  : 1'b0;
    wire signed [QW-1:0] floor_q = {shifted[ACC_BITS-1], shifted};
    assign quotient = floor_q + {{(QW-1){1'b0}}, round_up};
  end

  localparam logic signed [QW-1:0] QMAX = QW'((1 <<< (OUT_BITS - 1)) - 1);
  localparam logic signed [QW-1:0] QMIN = -QMAX - QW'(1);
  wire too_big   = quotient > QMAX;
  wire too_small = quotient < QMIN;
  assign clipped = too_big | too_small;

  always_comb begin
    if (SAT != 0 && too_big) out = QMAX[OUT_BITS-1:0];
    else if (SAT != 0 && too_small) out = QMIN[OUT_BITS-1:0];
    else out = quotient[OUT_BITS-1:0];
  end
endmodule
