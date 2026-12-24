// Two clocks that have nothing in common but the enable of their gates.
module one_enable(input wire ca, input wire cb, input wire en, input wire [3:0] d,
                  input wire [1:0] w, input wire [1:0] r, output reg [3:0] q,
                  output reg ta, output reg tb);
  reg [3:0] a;
  reg [3:0] store [0:3];
  wire ga = ca & en;
  wire gb = cb & en;
  always @(posedge ca) ta <= en;
  always @(posedge cb) tb <= en;
  always @(posedge ga) a <= d;
  always @(posedge gb) store[w] <= a;
  always @(posedge gb) q <= store[r];
endmodule
