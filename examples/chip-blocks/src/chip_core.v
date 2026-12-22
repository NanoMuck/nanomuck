`default_nettype none
// Core of the Chip Blocks Lab: two hardened count4 macros behind the pad ring.
module chip_core (
    input  wire       clk,
    input  wire       rst_n,
    input  wire [1:0] enable,
    output wire [3:0] a,
    output wire [3:0] b
);
  count4 u_a (.clk(clk), .rst_n(rst_n), .enable(enable[0]), .count(a));
  count4 u_b (.clk(clk), .rst_n(rst_n), .enable(enable[1]), .count(b));
endmodule
