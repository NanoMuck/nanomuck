module single(input wire clk, input wire rst_n, input wire en, output reg [3:0] q);
  always @(posedge clk) if (!rst_n) q <= 0; else if (en) q <= q + 1;
endmodule
