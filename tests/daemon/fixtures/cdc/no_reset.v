// busy has a reset. The one of ticks was forgotten: ticks only goes on from its own old value, and
// later follows it. The other registers need none: data is taken over, left starts again while
// busy is low, and slow has a start value (that is another finding). With BARE nothing is reset.
module no_reset(input wire clk, input wire rst, input wire go, input wire stop,
                input wire [3:0] d, output reg [3:0] ticks, output reg [3:0] later,
                output reg [3:0] data, output reg [3:0] left, output reg busy, output wire blink);
  reg [2:0] slow = 0;
  assign blink = slow[2];
`ifdef BARE
  always @(posedge clk) busy <= go | (busy & ~stop);
`else
  always @(posedge clk) if (rst) busy <= 0; else if (go) busy <= 1; else if (stop) busy <= 0;
`endif
  always @(posedge clk) ticks <= ticks + {3'b0, busy};
  always @(posedge clk) later <= ticks;
  always @(posedge clk) if (go) data <= d;
  always @(posedge clk) if (!busy) left <= 0; else left <= left + 1'b1;
  always @(posedge clk) slow <= slow + 1'b1;
endmodule
