// Gives the ladder one value every 10 clocks: a ramp from 0 to 15, then one sine wave of 16 values,
// and then again from the start.
module sine_dac4 (
  input  logic clk,
  input  logic rst_n,    // active low, acts at the clock edge
  // The bits leave upside down, because the switches of the ladder turn them over once more.
  output logic b3_n,
  output logic b2_n,
  output logic b1_n,
  output logic b0_n
);
  logic [3:0] tick;      // counts the 10 clocks of one value
  logic [4:0] step;      // 0 to 15: the ramp, 16 to 31: the sine wave
  logic       sine;      // 1 during the sine wave
  logic [3:0] k;         // place in the ramp or in the sine wave
  logic [3:0] code;      // the value for this step

  assign {sine, k} = step;

  always_comb begin
    code = k;            // the ramp
    if (sine) begin
      case (k)           // 7.5 + 7.5 x sin(2 x pi x k / 16), rounded
        4'd0, 4'd8:   code = 4'd8;
        4'd1, 4'd7:   code = 4'd10;
        4'd2, 4'd6:   code = 4'd13;
        4'd3, 4'd5:   code = 4'd14;
        4'd4:         code = 4'd15;
        4'd9, 4'd15:  code = 4'd5;
        4'd10, 4'd14: code = 4'd2;
        4'd11, 4'd13: code = 4'd1;
        default:      code = 4'd0;
      endcase
    end
  end

  always_ff @(posedge clk) begin
    if (!rst_n) begin
      tick <= 4'd0;
      step <= 5'd0;
      {b3_n, b2_n, b1_n, b0_n} <= 4'b1111;
    end else begin
      {b3_n, b2_n, b1_n, b0_n} <= ~code;
      if (tick == 4'd9) begin
        tick <= 4'd0;
        step <= step + 5'd1;
      end else begin
        tick <= tick + 4'd1;
      end
    end
  end
endmodule
