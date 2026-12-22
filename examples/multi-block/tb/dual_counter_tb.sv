`timescale 1ns/1ps
`default_nettype none

// Inputs change and outputs are checked on the falling edge, half a cycle away from the
// rising edge that updates the counters.
module dual_counter_tb;
  reg clk = 0;
  reg rst_n = 0;
  reg [1:0] enable = 0;
  wire [3:0] a, b, diff;

  dual_counter dut (.clk(clk), .rst_n(rst_n), .enable(enable), .a(a), .b(b), .diff(diff));

  always #5 clk = ~clk;

  task check(input [3:0] want_a, input [3:0] want_b);
    if (a !== want_a || b !== want_b || diff !== (want_a ^ want_b)) begin
      $display("FAIL: a=%0d b=%0d diff=%0d, expected a=%0d b=%0d", a, b, diff, want_a, want_b);
      $fatal(1);
    end
  endtask

  initial begin
    $dumpfile("dual_counter.vcd");
    $dumpvars(0, dual_counter_tb);
    repeat (2) @(posedge clk);
    @(negedge clk);
    check(0, 0);
    rst_n = 1;
    enable = 2'b01;                   // only u_a counts
    repeat (3) @(posedge clk);
    @(negedge clk);
    check(3, 0);
    enable = 2'b11;                   // both count
    repeat (5) @(posedge clk);
    @(negedge clk);
    check(8, 5);
    enable = 2'b10;                   // only u_b counts, through wrap-around
    repeat (12) @(posedge clk);
    @(negedge clk);
    check(8, 1);
    $display("PASS: dual_counter (two count4 blocks)");
    $finish;
  end
endmodule
