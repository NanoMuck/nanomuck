// A Gray pointer goes over as a bus, and beside it a plain number bit by bit.
module loose_bits(input wire ca, input wire cb, input wire [1:0] v, output reg [1:0] o,
                  output wire [2:0] seen);
  reg [2:0] n, g, g1, g2;
  reg [1:0] num, a, b;
  wire [2:0] next = n + 1;
  always @(posedge ca) begin n <= next; g <= next ^ (next >> 1); num <= num + v; end
  always @(posedge cb) begin g1 <= g; g2 <= g1; end
  always @(posedge cb) a <= {a[0], num[0]};
  always @(posedge cb) b <= {b[0], num[1]};
  always @(posedge cb) o <= {b[1], a[1]};
  assign seen = g2;
endmodule
