`timescale 1ns/1ps

module counter_tb;
  logic clk = 0;
  logic rst_n = 0;
  logic enable = 0;
  logic [7:0] count;

  counter dut (.*);
  always #5 clk = ~clk;

  initial begin
    $dumpfile("counter.vcd");
    $dumpvars(0, counter_tb);
    #12 rst_n = 1;
    enable = 1;
    repeat (10) @(posedge clk);
    $finish;
  end
endmodule
