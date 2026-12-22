// Portable streaming signed 8x8 multiply / 24-bit accumulate.
// On valid: first starts a new vector, last emits its dot product.
// No FPGA DSP/RAM primitive, hidden clock generation or pretrained model.
module inference_mac (
  input logic clk,
  input logic rst_n,
  input logic valid,
  input logic first,
  input logic last,
  input logic signed [7:0] feature,
  input logic signed [7:0] weight,
  output logic signed [23:0] result,
  output logic result_valid
);
  logic signed [23:0] accumulator;
  wire signed [15:0] product = feature * weight;
  wire signed [23:0] extended_product = {{8{product[15]}}, product};
  wire signed [23:0] next_sum = first ? extended_product : accumulator + extended_product;
  always_ff @(posedge clk) begin
    if (!rst_n) begin
      accumulator <= '0;
      result <= '0;
      result_valid <= 1'b0;
    end else begin
      result_valid <= 1'b0;
      if (valid) begin
        accumulator <= next_sum;
        if (last) begin
          result <= next_sum;
          result_valid <= 1'b1;
        end
      end
    end
  end
endmodule
