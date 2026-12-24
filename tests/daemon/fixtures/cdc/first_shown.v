// Two registers in a row take a bit over, and an output of the design shows the first of them.
// WORSE: a second crossing has one register only.
module first_shown(input wire ca, input wire cb, input wire d, output reg q, output wire first,
                   output reg one);
  reg a, s1;
  always @(posedge ca) a <= d;
  always @(posedge cb) begin s1 <= a; q <= s1; end
  assign first = s1;  // a test pin
`ifdef WORSE
  always @(posedge cb) one <= a;
`endif
endmodule
