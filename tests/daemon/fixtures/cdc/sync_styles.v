// Ways to take one bit over. Right: two registers in a row, also as a shift register, with a reset
// or side by side. Wrong: logic in front, a reset that the other clock gives, a first register
// that logic reads too, and one that an output shows.
module sync_styles(input wire clk_a, input wire clk_b, input wire rst_n, input wire [2:0] d,
                   output wire [6:0] q, output wire early);
  reg one, two, three, s1, s2, l1, l2, r1, r2, f1, f2, o1, o2;
  reg [1:0] shift, pair1, pair2, both;
  always @(posedge clk_a) begin {one, two, three} <= d; both <= d[1:0]; end
  always @(posedge clk_b) shift <= {shift[0], one};
  always @(posedge clk_b)
    if (!rst_n) begin s1 <= 0; s2 <= 0; end
    else begin s1 <= two; s2 <= s1; end
  always @(posedge clk_b) begin pair1 <= {three, one}; pair2 <= pair1; end
  always @(posedge clk_b) begin l1 <= one & two; l2 <= l1; end
  always @(posedge clk_b) begin if (both[1]) r1 <= 0; else r1 <= both[0]; r2 <= r1; end
  always @(posedge clk_b) begin f1 <= two; f2 <= f1; end
  always @(posedge clk_b) begin o1 <= three; o2 <= o1; end
  assign q = {shift[1], s2, ^pair2, l2, r2, f1 & f2, o2};
  assign early = o1;
endmodule
