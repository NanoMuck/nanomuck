// Asynchronous resets. Right: two or more registers in a row that go into the reset at once and
// leave it in step with their clock (pair, shift, long, high), and what they reset (used).
module resets(input wire clk, input wire clk_b, input wire rst_n, input wire rst_h,
              input wire other_n, input wire d, output wire [19:0] q, output wire early);
  reg pair1, pair2, high1, high2, used;
  reg [1:0] shift;
  reg [2:0] long;
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin pair1 <= 0; pair2 <= 0; end
    else begin pair1 <= 1; pair2 <= pair1; end
  always @(posedge clk or negedge rst_n) if (!rst_n) shift <= 0; else shift <= {shift[0], 1'b1};
  always @(posedge clk or negedge rst_n) if (!rst_n) long <= 0; else long <= {long[1:0], 1'b1};
  always @(posedge clk or posedge rst_h)
    if (rst_h) begin high1 <= 1; high2 <= 1; end
    else begin high1 <= 0; high2 <= high1; end
  always @(posedge clk or negedge pair2) if (!pair2) used <= 0; else used <= d;
`ifdef RIGHT
  assign q = {shift[1], long[2:1], high2, used};
`else
  // Wrong, straight from the pin: any register, one register alone, and pairs with a fault.
  reg plain, alone, bare1, bare2, edge1, edge2, late1, late2, seen1, seen2, show1, show2;
  reg mixed1, mixed2, turn1, turn2, stuck1, stuck2;
  always @(posedge clk or negedge rst_n) if (!rst_n) plain <= 0; else plain <= d;
  always @(posedge clk or negedge rst_n) if (!rst_n) alone <= 0; else alone <= 1;
  always @(posedge clk or negedge rst_n) if (!rst_n) bare1 <= 0; else bare1 <= 1;
  always @(posedge clk) bare2 <= bare1;                          // the second has no reset
  always @(posedge clk or negedge rst_n) if (!rst_n) edge1 <= 0; else edge1 <= 1;
  always @(negedge clk or negedge rst_n) if (!rst_n) edge2 <= 0; else edge2 <= edge1;
  always @(posedge clk or negedge rst_n) if (!rst_n) late1 <= 0; else late1 <= 1;
  always @(posedge clk_b or negedge rst_n) if (!rst_n) late2 <= 0; else late2 <= late1;
  always @(posedge clk or negedge rst_n)                         // logic reads the first, too
    if (!rst_n) begin seen1 <= 0; seen2 <= 0; end else begin seen1 <= 1; seen2 <= seen1; end
  always @(posedge clk or negedge rst_n)                         // an output shows the first
    if (!rst_n) begin show1 <= 0; show2 <= 0; end else begin show1 <= 1; show2 <= show1; end
  always @(posedge clk or negedge rst_n) if (!rst_n) mixed1 <= 0; else mixed1 <= 1;
  always @(posedge clk or negedge other_n) if (!other_n) mixed2 <= 0; else mixed2 <= mixed1;
  always @(posedge clk or negedge rst_n)                         // the second has 1 to take over
    if (!rst_n) begin turn1 <= 0; turn2 <= 0; end else begin turn1 <= 1; turn2 <= ~turn1; end
  always @(posedge clk or negedge rst_n)                         // the reset changes nothing
    if (!rst_n) begin stuck1 <= 1; stuck2 <= 1; end else begin stuck1 <= 1; stuck2 <= stuck1; end
  assign early = show1;

  // The pin sets one of these registers, or it loads a value into the other.
  reg set, loaded;
  always @(posedge clk or negedge rst_n or negedge other_n)
    if (!rst_n) set <= 0; else if (!other_n) set <= 1; else set <= d;
  always @(posedge clk or negedge rst_n) if (!rst_n) loaded <= d; else loaded <= plain;

  // Through logic behind the pin, from registers of the other clock, and by logic of this one.
  reg gate, gated, away, crossed, pulsed;
  always @(posedge clk) gate <= d;
  wire some_n = rst_n & gate;
  always @(posedge clk or negedge some_n) if (!some_n) gated <= 0; else gated <= d;
  always @(posedge clk_b or posedge gate) if (gate) away <= 0; else away <= 1;
  always @(posedge clk_b or negedge pair2) if (!pair2) crossed <= 0; else crossed <= 1;
  wire full = gate & plain;
  always @(posedge clk or posedge full) if (full) pulsed <= 0; else pulsed <= 1;
  assign q = {shift[1], long[2], high2, used, plain, alone, bare2, edge2, late2, seen1 & seen2,
              show2, mixed2, turn2, set, loaded, gated, away, crossed, pulsed, stuck2};
`endif
endmodule
