`timescale 1ns/1ps
// Four-bit digital PWM: duty=8 makes the output high for half the period.
module pwm4 (
  input  logic clk,
  input  logic rst_n,
  input  logic [3:0] duty,
  output logic pwm_out
);
  logic [3:0] phase;
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) phase <= 4'd0;
    else phase <= phase + 4'd1;
  end
  assign pwm_out = phase < duty;
endmodule
