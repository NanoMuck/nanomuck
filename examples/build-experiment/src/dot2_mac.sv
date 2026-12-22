// Two-lane signed dot-product accumulator: acc <= acc + a0*b0 + a1*b1.
// Large enough for floorplan/placement settings to change the result, small
// enough for a short SKY130 LibreLane run per experiment candidate.
module dot2_mac #(
  parameter int WIDTH = 8,
  parameter int ACC_WIDTH = 24
) (
  input  logic                        clk,
  input  logic                        rst_n,
  input  logic                        clear,
  input  logic                        valid,
  input  logic signed [WIDTH-1:0]     a0,
  input  logic signed [WIDTH-1:0]     b0,
  input  logic signed [WIDTH-1:0]     a1,
  input  logic signed [WIDTH-1:0]     b1,
  output logic signed [ACC_WIDTH-1:0] acc,
  output logic                        acc_valid
);
  logic signed [WIDTH-1:0] a0_q, b0_q, a1_q, b1_q;
  logic signed [2*WIDTH:0] sum_q;
  logic valid_q, valid_qq, clear_q, clear_qq;

  // The data path has no reset: nobody reads it before valid says so. A reset would put
  // one more gate into the longest path.
  always_ff @(posedge clk) begin
    // Stage 1: register operands.
    a0_q <= a0; b0_q <= b0; a1_q <= a1; b1_q <= b1;
    // Stage 2: products and their sum.
    sum_q <= (2*WIDTH+1)'(a0_q * b0_q) + (2*WIDTH+1)'(a1_q * b1_q);
  end

  always_ff @(posedge clk) begin
    if (!rst_n) begin
      {valid_q, valid_qq, clear_q, clear_qq} <= '0;
      acc <= '0;
      acc_valid <= 1'b0;
    end else begin
      // valid and clear travel next to the data through stages 1 and 2.
      valid_q <= valid; clear_q <= clear;
      valid_qq <= valid_q; clear_qq <= clear_q;
      // Stage 3: accumulate.
      if (clear_qq)
        acc <= '0;
      else if (valid_qq)
        acc <= acc + ACC_WIDTH'(sum_q);
      acc_valid <= valid_qq;
    end
  end
endmodule
