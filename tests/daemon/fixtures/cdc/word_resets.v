// A word of a memory that is written with ca resets a register of cb at once: nothing takes the
// word over at a clock, and still it goes from one clock to the other.
module word_resets(input wire ca, input wire cb, input wire we, input wire [1:0] wa,
                   input wire [3:0] d, output reg flag);
  reg [3:0] words [0:3];
  reg [1:0] ra;
  always @(posedge ca) begin if (we) words[wa] <= d; ra <= wa; end
  wire r = words[ra][0];
  always @(posedge cb or posedge r) if (r) flag <= 0; else flag <= 1;
endmodule
