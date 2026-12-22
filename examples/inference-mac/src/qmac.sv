// Stage 2: quantised streaming multiply-accumulate with saturation or wrap-around.
//
// Like inference_mac (stage 1): on `valid`, `first` starts a new vector and `last` publishes it with
// a one-cycle `result_valid`; `valid=0` holds the accumulator; reset is synchronous, active low.
// New: DATA_BITS and ACC_BITS are parameters, the accumulator wraps (SAT=0) or clamps (SAT=1), and
// the published value is also requantised (SHIFT, ROUND, OUT_BITS) by sb_requant.
//   result    accumulated dot product, ACC_BITS wide        quantized  requantised, OUT_BITS wide
//   ovf_count additions whose exact result did not fit ACC_BITS, counted since reset (16 bits,
//             stops at 65535)
//   sat_count published values that did not fit OUT_BITS (clamped or wrapped), same counter rules
// The accumulator must hold one full product (ACC_BITS >= 2 * DATA_BITS), so a single term never
// overflows by itself. Bit-exact model: ref/qref.py (mac, requantize, qmac_run).
`include "sb_params.svh"

module qmac #(
  parameter int DATA_BITS = `SB_DATA_BITS,
  parameter int ACC_BITS  = `SB_QMAC_ACC_BITS,
  parameter int SHIFT     = `SB_SHIFT,
  parameter int ROUND     = `SB_ROUND,
  parameter int SAT       = `SB_SAT,
  parameter int OUT_BITS  = `SB_OUT_BITS
) (
  input  logic                        clk,
  input  logic                        rst_n,
  input  logic                        valid,
  input  logic                        first,
  input  logic                        last,
  input  logic signed [DATA_BITS-1:0] feature,
  input  logic signed [DATA_BITS-1:0] weight,
  output logic signed [ACC_BITS-1:0]  result,
  output logic signed [OUT_BITS-1:0]  quantized,
  output logic                        result_valid,
  output logic [15:0]                 ovf_count,
  output logic [15:0]                 sat_count
);
  `SB_CHECK_COMMON(DATA_BITS, ACC_BITS, SHIFT, ROUND, SAT, OUT_BITS)

  localparam int PROD_BITS = 2 * DATA_BITS;
  localparam logic signed [ACC_BITS-1:0] ACC_MAX = {1'b0, {(ACC_BITS-1){1'b1}}};
  localparam logic signed [ACC_BITS-1:0] ACC_MIN = {1'b1, {(ACC_BITS-1){1'b0}}};

  logic signed [ACC_BITS-1:0] accumulator;
  wire signed [PROD_BITS-1:0] product = feature * weight;
  wire signed [ACC_BITS:0] base = first ? '0 : {accumulator[ACC_BITS-1], accumulator};
  wire signed [ACC_BITS:0] total =
      base + {{(ACC_BITS + 1 - PROD_BITS){product[PROD_BITS-1]}}, product};
  // total needs ACC_BITS+1 bits: it fits ACC_BITS exactly when its top two bits agree.
  wire overflow = total[ACC_BITS] != total[ACC_BITS-1];
  wire signed [ACC_BITS-1:0] next_acc =
      !overflow ? total[ACC_BITS-1:0]
                : (SAT != 0) ? (total[ACC_BITS] ? ACC_MIN : ACC_MAX)
                             : total[ACC_BITS-1:0];

  wire signed [OUT_BITS-1:0] requantized;
  wire requantized_clipped;
  sb_requant #(.ACC_BITS(ACC_BITS), .OUT_BITS(OUT_BITS), .SHIFT(SHIFT), .ROUND(ROUND),
               .SAT(SAT)) requant (
    .acc(next_acc), .out(requantized), .clipped(requantized_clipped));

  always_ff @(posedge clk) begin
    if (!rst_n) begin
      accumulator <= '0;
      result <= '0;
      quantized <= '0;
      result_valid <= 1'b0;
      ovf_count <= '0;
      sat_count <= '0;
    end else begin
      result_valid <= 1'b0;
      if (valid) begin
        accumulator <= next_acc;
        if (overflow && ovf_count != 16'hFFFF) ovf_count <= ovf_count + 16'd1;
        if (last) begin
          result <= next_acc;
          quantized <= requantized;
          result_valid <= 1'b1;
          if (requantized_clipped && sat_count != 16'hFFFF) sat_count <= sat_count + 16'd1;
        end
      end
    end
  end
endmodule
