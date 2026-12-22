`timescale 1ns/1ps
`default_nettype none

// Inputs change and outputs are checked on the falling edge.
module chip_core_tb;
  reg clk = 0;
  reg rst_n = 0;
  reg [1:0] enable = 0;
  wire [3:0] a, b;

  chip_core dut (.clk(clk), .rst_n(rst_n), .enable(enable), .a(a), .b(b));

  always #10 clk = ~clk;

  initial begin
    $dumpfile("chip_core.vcd");
    $dumpvars(0, chip_core_tb);
    repeat (2) @(posedge clk);
    @(negedge clk);
    if (a !== 0 || b !== 0) begin $display("FAIL: reset"); $fatal(1); end
    rst_n = 1;
    enable = 2'b01;
    repeat (3) @(posedge clk);
    @(negedge clk);
    if (a !== 3 || b !== 0) begin $display("FAIL: a=%0d b=%0d", a, b); $fatal(1); end
    enable = 2'b11;
    repeat (2) @(posedge clk);
    @(negedge clk);
    if (a !== 5 || b !== 2) begin $display("FAIL: a=%0d b=%0d", a, b); $fatal(1); end
    $display("PASS: chip_core (two count4 blocks)");
    $finish;
  end
endmodule
