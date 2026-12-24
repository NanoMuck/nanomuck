// clk_a writes and clk_b reads, and nothing tells one side what the other does.
module dual_ram(input wire clk_a, input wire clk_b, input wire we, input wire [1:0] wa,
                input wire [1:0] ra, input wire [3:0] d, output reg [3:0] q, output reg odd);
  reg [3:0] store [0:3];
  wire [3:0] now = store[wa ^ ra];
  always @(posedge clk_a) if (we) store[wa] <= d;
  always @(posedge clk_b) begin q <= store[ra]; odd <= ^now; end
endmodule
