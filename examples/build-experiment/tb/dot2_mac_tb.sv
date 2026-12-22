`timescale 1ns/1ps

module dot2_mac_tb;
  logic clk = 0;
  logic rst_n = 0;
  logic clear = 0;
  logic valid = 0;
  logic signed [7:0] a0 = 0, b0 = 0, a1 = 0, b1 = 0;
  logic signed [23:0] acc;
  logic acc_valid;
  longint expected = 0;

  dot2_mac dut (.*);
  always #5 clk = ~clk;

  // Inputs change at the falling edge, so the circuit never reads one while it changes.
  task automatic push(input int x0, input int y0, input int x1, input int y1);
    a0 = 8'(x0); b0 = 8'(y0); a1 = 8'(x1); b1 = 8'(y1); valid = 1;
    expected += x0 * y0 + x1 * y1;
    @(negedge clk);
  endtask

  initial begin
    $dumpfile("dot2_mac.vcd");
    $dumpvars(0, dot2_mac_tb);
    repeat (2) @(negedge clk);
    rst_n = 1;
    @(negedge clk);
    push(3, 4, 5, 6);
    push(-7, 8, 2, -9);
    push(127, 127, -128, -128);
    push(-128, 127, 1, 1);
    valid = 0;
    repeat (4) @(negedge clk);
    if (acc !== 24'(expected)) $fatal(1, "acc is %0d, expected %0d", acc, expected);
    clear = 1; @(negedge clk); clear = 0;
    repeat (4) @(negedge clk);
    if (acc !== 0) $fatal(1, "clear left acc at %0d", acc);
    $display("PASS dot2_mac accumulated %0d", expected);
    $finish;
  end
endmodule
