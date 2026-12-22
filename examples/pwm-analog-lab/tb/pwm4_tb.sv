`timescale 1ns/1ps
// Counts how often the output is high in 64 periods: 64 x 16 clocks = 1,024 samples.
module pwm4_tb;
  localparam logic [3:0] DUTY = 4'd8;          // change this to try another value

  logic       clk_n;
  logic       clk;
  logic       rst_n;
  logic [3:0] duty;
  logic       pwm_out;
  integer     high_count;
  integer     samples;

  pwm4 dut (
    .clk    (clk),
    .rst_n  (rst_n),
    .duty   (duty),
    .pwm_out(pwm_out)
  );

  // A clock of 100 MHz. It is made from its opposite so that its first rising edge comes at
  // time 0, after every part of the simulation has started. The reset then acts at once, and
  // pwm_out has a known value from the first moment. The analog simulation needs that.
  assign clk = ~clk_n;
  initial begin
    clk_n = 1'b0;
    forever #5 clk_n = ~clk_n;
  end

  initial begin
    $dumpfile("pwm4.vcd");
    $dumpvars(0, pwm4_tb);
    rst_n = 1'b0;
    duty = DUTY;
    high_count = 0;
    samples = 0;
    #12 rst_n = 1'b1;
    repeat (1024) begin
      @(negedge clk);                           // in the middle between two changes
      samples = samples + 1;
      if (pwm_out === 1'b1) high_count = high_count + 1;
    end
    if (high_count != 64 * DUTY)
      $fatal(1, "PWM duty check failed: %0d high of %0d, expected %0d",
             high_count, samples, 64 * DUTY);
    $display("PWM PASS: %0d high of %0d samples", high_count, samples);
    $finish;
  end
endmodule
