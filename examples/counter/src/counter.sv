// Counts clock edges while enable is 1. The reset acts at the clock edge, like every input.

module counter #(
  parameter int WIDTH = 8
) (
  input  logic             clk,
  input  logic             rst_n,
  input  logic             enable,
  output logic [WIDTH-1:0] count
);
  always_ff @(posedge clk) begin
    if (!rst_n)
      count <= '0;
    else if (enable)
      count <= count + 1'b1;
  end
endmodule
