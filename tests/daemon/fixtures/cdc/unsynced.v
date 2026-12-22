module unsynced(input wire clk_a, input wire clk_b, input wire d, output reg q);
  reg a;
  always @(posedge clk_a) a <= d;
  always @(posedge clk_b) q <= a & d;   // samples clk_a data through logic
endmodule
