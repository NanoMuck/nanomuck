// A small design with everything that a proof has to handle: a table from a file, an assumption,
// a rule with a name, a rule whose case comes late, $display and two cover lines.
module lamps (input clk, input rst, input step, output reg [3:0] count, output reg [3:0] led);
  reg [3:0] picture [0:3];
  initial $readmemh("lamps.mem", picture);
  always @(posedge clk)
    if (rst) begin count <= 0; led <= 0; end
    else begin
      if (step) count <= count == 10 ? 0 : count + 1;
      led <= picture[count[1:0]];
    end
`ifdef FORMAL
  reg past = 0;
  always @(posedge clk) begin
    past <= 1;
    if (!past) assume (rst);
    if (past) in_range: assert (count < 10);
    if (past && !$past(rst))
      assert (led == picture[$past(count[1:0])]);
    if (past && count == 9) assert (!$past(rst));
    $display("led is %b", led);
    cover (past && led == 4'h3);
    cover (past && count == 12);
  end
`endif
endmodule
