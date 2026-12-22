module synced(input wire clk_a, input wire clk_b, input wire d, output reg q);
  reg a, s1;
  always @(posedge clk_a) a <= d;
  always @(posedge clk_b) begin s1 <= a; q <= s1; end   // two-flop synchroniser
endmodule
