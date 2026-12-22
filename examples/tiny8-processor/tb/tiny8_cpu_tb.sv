`timescale 1ns/1ps
module tiny8_cpu_tb;
  logic clk = 0;
  logic rst_n = 0;
  wire [7:0] output_data;
  wire output_valid, halted;
  integer seen = 0;

  tiny8_cpu dut (.*);
  always #10 clk = ~clk;

  always @(negedge clk) begin
    if (output_valid) begin
      if (seen == 0 && output_data !== 8'd9) $fatal(1, "first output was %0d, expected 9", output_data);
      if (seen == 1 && output_data !== 8'd6) $fatal(1, "second output was %0d, expected 6", output_data);
      if (seen > 1) $fatal(1, "unexpected extra output");
      $display("Tiny8 OUT[%0d] = %0d", seen, output_data);
      seen = seen + 1;
    end
  end

  initial begin
    $dumpfile("tiny8_cpu.vcd");
    $dumpvars(0, tiny8_cpu_tb);
    #25 rst_n = 1;
    wait (halted);
    @(negedge clk);
    if (seen != 2) $fatal(1, "expected two outputs, got %0d", seen);
    $display("Tiny8 PASS");
    $finish;
  end
endmodule
