`timescale 1ns/1ps
// Compares every output value with a table that was typed by hand: 32 codes x 10 clocks.
module sine_dac4_tb;
  logic clk_n;
  logic clk;
  logic rst_n;
  logic b3_n, b2_n, b1_n, b0_n;
  logic [3:0] expected [0:31];
  logic [3:0] code;
  integer samples;

  sine_dac4 dut (
    .clk  (clk),
    .rst_n(rst_n),
    .b3_n (b3_n),
    .b2_n (b2_n),
    .b1_n (b1_n),
    .b0_n (b0_n)
  );

  assign code = ~{b3_n, b2_n, b1_n, b0_n};

  // A clock of 100 MHz. It is made from its opposite so that its first rising edge comes at
  // time 0, after every part of the simulation has started. The reset then acts at once, and
  // the bits have known values from the first moment. The analog simulation needs that.
  assign clk = ~clk_n;
  initial begin
    clk_n = 1'b0;
    forever #5 clk_n = ~clk_n;
  end

  initial begin
    $dumpfile("sine_dac4.vcd");
    $dumpvars(0, sine_dac4_tb);
    rst_n = 1'b0;
    samples = 0;
    // The ramp.
    expected[0]  = 4'd0;   expected[1]  = 4'd1;   expected[2]  = 4'd2;   expected[3]  = 4'd3;
    expected[4]  = 4'd4;   expected[5]  = 4'd5;   expected[6]  = 4'd6;   expected[7]  = 4'd7;
    expected[8]  = 4'd8;   expected[9]  = 4'd9;   expected[10] = 4'd10;  expected[11] = 4'd11;
    expected[12] = 4'd12;  expected[13] = 4'd13;  expected[14] = 4'd14;  expected[15] = 4'd15;
    // One sine wave.
    expected[16] = 4'd8;   expected[17] = 4'd10;  expected[18] = 4'd13;  expected[19] = 4'd14;
    expected[20] = 4'd15;  expected[21] = 4'd14;  expected[22] = 4'd13;  expected[23] = 4'd10;
    expected[24] = 4'd8;   expected[25] = 4'd5;   expected[26] = 4'd2;   expected[27] = 4'd1;
    expected[28] = 4'd0;   expected[29] = 4'd1;   expected[30] = 4'd2;   expected[31] = 4'd5;

    #12 rst_n = 1'b1;
    @(posedge clk);                             // 20 ns: the first value after the reset
    for (int k = 0; k < 32; k++) begin
      repeat (10) begin
        @(negedge clk);                         // in the middle between two changes
        samples = samples + 1;
        if (code !== expected[k])
          $fatal(1, "Step %0d: code %0d, expected %0d", k, code, expected[k]);
      end
    end
    $display("PASS: 32 codes, %0d samples", samples);
    #85;                                        // until 3.3 us, a little past the analog run
    $finish;
  end
endmodule
