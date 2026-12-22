`timescale 1ns/1ps
module inference_mac_tb;
  logic clk = 0;
  always #5 clk = ~clk;
  logic rst_n = 0, valid = 0, first = 0, last = 0;
  logic signed [7:0] feature = 0, weight = 0;
  wire signed [23:0] result;
  wire result_valid;
  inference_mac dut(.*);
  task automatic sample(input logic signed [7:0] x, w,
                        input logic start_vector, end_vector,
                        input logic signed [23:0] expected);
    @(negedge clk);
    valid = 1; feature = x; weight = w; first = start_vector; last = end_vector;
    @(posedge clk); #1;
    assert (result_valid == end_vector) else $fatal(1, "valid/latency mismatch");
    if (end_vector) assert ($signed(result) == expected)
      else $fatal(1, "golden mismatch: got %0d expected %0d", $signed(result), expected);
  endtask
  initial begin
    $dumpfile("inference_mac.vcd"); $dumpvars(0, inference_mac_tb);
    repeat (2) @(posedge clk);
    @(negedge clk); rst_n = 1;
    // Dot product [3,-2,7,1] . [2,4,-1,3] = -6.
    sample(3, 2, 1, 0, 0);
    sample(-2, 4, 0, 0, 0);
    @(negedge clk); valid = 0;
    repeat (3) begin @(posedge clk); #1; assert (!result_valid) else $fatal; end
    sample(7, -1, 0, 0, 0);
    sample(1, 3, 0, 1, -6);
    // Single-element vector and signed extremes.
    sample(-128, -128, 1, 1, 16384);
    sample(127, -128, 1, 1, -16256);
    // Reset abandons any partial accumulation.
    sample(100, 100, 1, 0, 0);
    @(negedge clk); rst_n = 0; valid = 0;
    @(posedge clk); #1; assert (result == 0 && !result_valid) else $fatal;
    @(negedge clk); rst_n = 1;
    sample(2, 3, 1, 0, 0);
    sample(4, 5, 0, 1, 26);
    @(negedge clk); valid = 0;
    @(posedge clk); #1; assert (!result_valid) else $fatal;
    $display("PASS: portable signed MAC golden vectors, gaps, reset and latency");
    $finish;
  end
endmodule
