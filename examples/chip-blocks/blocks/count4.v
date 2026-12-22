`default_nettype none
// A 4-bit counter, hardened once and placed as a macro.
module count4 (
    input  wire       clk,
    input  wire       rst_n,
    input  wire       enable,
    output reg  [3:0] count
);
  always @(posedge clk) begin
    if (!rst_n) count <= 4'd0;
    else if (enable) count <= count + 4'd1;
  end
endmodule
