`default_nettype none
// Top level: two hardened count4 macros and a little glue logic.
module dual_counter (
    input  wire       clk,
    input  wire       rst_n,
    input  wire [1:0] enable,
    output wire [3:0] a,
    output wire [3:0] b,
    output wire [3:0] diff
);
  count4 u_a (.clk(clk), .rst_n(rst_n), .enable(enable[0]), .count(a));
  count4 u_b (.clk(clk), .rst_n(rst_n), .enable(enable[1]), .count(b));
  assign diff = a ^ b;
endmodule
