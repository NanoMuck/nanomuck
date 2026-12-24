// What the analyses cannot read: a latch, a memory that is written without a clock and a module
// without its contents.
(* blackbox *) module bought_macro(input wire clk, input wire d, output wire ready);
endmodule
module cannot_read(input wire clk, input wire open, input wire [1:0] at, input wire [3:0] d,
                   output reg [3:0] q, output reg r);
  reg [3:0] held;
  reg [3:0] store [0:3];
  wire ready;
  always @* if (open) held = d;
  always @* if (open) store[at] = d;
  bought_macro u_macro(.clk(clk), .d(held[0]), .ready(ready));
  always @(posedge clk) begin q <= held ^ store[at]; r <= ready; end
endmodule
