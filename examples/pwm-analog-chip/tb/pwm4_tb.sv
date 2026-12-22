`timescale 1ns/1ps
module pwm4_tb;
  logic clk = 0;
  logic rst_n = 0;
  logic [3:0] duty = 4'd8;
  wire pwm_out;
  integer high_count = 0;
  integer samples = 0;

  pwm4 dut (.*);
  always #5 clk = ~clk;
  always @(negedge clk) begin
    if (rst_n) begin
      if (pwm_out) high_count = high_count + 1;
      samples = samples + 1;
    end
  end

  initial begin
    $dumpfile("pwm4.vcd");
    $dumpvars(0, pwm4_tb);
    #12 rst_n = 1;
    repeat (256) @(posedge clk);
    @(negedge clk);
    #1; // Let the negedge sample counter update before checking it.
    if (samples != 256 || high_count != 128)
      $fatal(1, "PWM duty check failed: high %0d of %0d", high_count, samples);
    $display("PWM PASS: %0d high of %0d samples", high_count, samples);
    $finish;
  end
endmodule
