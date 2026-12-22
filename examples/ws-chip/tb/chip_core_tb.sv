`timescale 1ns/1ps
`default_nettype none

// Inputs change and outputs are checked on the falling edge, half a cycle away from the
// rising edge that updates the counter.
module chip_core_tb;
  reg clk = 0;
  reg rst_n = 0;
  reg [3:0] input_in = 0;
  wire [3:0] input_pu, input_pd;
  wire [37:0] bidir_out, bidir_oe, bidir_cs, bidir_sl, bidir_ie, bidir_pu, bidir_pd;
  wire [3:0] analog;

  chip_core #(.NUM_INPUT_PADS(4), .NUM_BIDIR_PADS(38), .NUM_ANALOG_PADS(4)) dut (
    .clk(clk), .rst_n(rst_n), .input_in(input_in), .input_pu(input_pu), .input_pd(input_pd),
    .bidir_in(38'd0), .bidir_out(bidir_out), .bidir_oe(bidir_oe), .bidir_cs(bidir_cs),
    .bidir_sl(bidir_sl), .bidir_ie(bidir_ie), .bidir_pu(bidir_pu), .bidir_pd(bidir_pd),
    .analog(analog)
  );

  always #20 clk = ~clk;

  initial begin
    $dumpfile("chip_core.vcd");
    $dumpvars(0, chip_core_tb);
    repeat (2) @(posedge clk);
    @(negedge clk);
    if (bidir_out !== 38'd0) begin $display("FAIL: reset, got %0d", bidir_out); $fatal(1); end
    if (bidir_oe !== {38{1'b1}}) begin $display("FAIL: pads not outputs"); $fatal(1); end
    rst_n = 1;
    input_in[0] = 1;                    // count up
    repeat (5) @(posedge clk);
    @(negedge clk);
    if (bidir_out !== 38'd5) begin $display("FAIL: expected 5, got %0d", bidir_out); $fatal(1); end
    input_in[1] = 1;                    // count down
    repeat (2) @(posedge clk);
    @(negedge clk);
    if (bidir_out !== 38'd3) begin $display("FAIL: expected 3, got %0d", bidir_out); $fatal(1); end
    input_in[0] = 0;                    // hold
    repeat (3) @(posedge clk);
    @(negedge clk);
    if (bidir_out !== 38'd3) begin $display("FAIL: hold, got %0d", bidir_out); $fatal(1); end
    $display("PASS: chip_core (wafer.space counter)");
    $finish;
  end
endmodule

`default_nettype wire
