// Four-bit PWM: in every 16 clocks the output is high for "duty" clocks.
// duty = 8 makes it high for half of the time.
module pwm4 (
  input  logic       clk,
  input  logic       rst_n,    // active low, acts at the clock edge
  input  logic [3:0] duty,
  output logic       pwm_out
);
  logic [3:0] phase;           // counts 0 to 15 and starts again

  always_ff @(posedge clk) begin
    if (!rst_n) phase <= 4'd0;
    else        phase <= phase + 4'd1;
  end

  assign pwm_out = phase < duty;
endmodule
