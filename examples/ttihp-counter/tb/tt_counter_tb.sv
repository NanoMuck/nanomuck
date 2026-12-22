`timescale 1ns/1ps
`default_nettype none

// Inputs change and outputs are checked on the falling edge, half a cycle away from the
// rising edge that updates the counter, so the testbench never races the design.
module tt_counter_tb;
  reg clk = 0;
  reg rst_n = 0;
  reg [7:0] ui_in = 0;
  wire [7:0] uo_out, uio_out, uio_oe;

  tt_um_wafersmith_counter dut (
    .ui_in(ui_in), .uo_out(uo_out), .uio_in(8'd0), .uio_out(uio_out), .uio_oe(uio_oe),
    .ena(1'b1), .clk(clk), .rst_n(rst_n)
  );

  always #10 clk = ~clk;

  initial begin
    $dumpfile("tt_counter.vcd");
    $dumpvars(0, tt_counter_tb);
    repeat (2) @(posedge clk);
    @(negedge clk);
    if (uo_out !== 8'd0) begin $display("FAIL: reset, got %0d", uo_out); $fatal(1); end
    rst_n = 1;
    ui_in[0] = 1;                       // count up
    repeat (5) @(posedge clk);
    @(negedge clk);
    if (uo_out !== 8'd5) begin $display("FAIL: expected 5, got %0d", uo_out); $fatal(1); end
    ui_in[1] = 1;                       // count down
    repeat (2) @(posedge clk);
    @(negedge clk);
    if (uo_out !== 8'd3) begin $display("FAIL: expected 3, got %0d", uo_out); $fatal(1); end
    ui_in[0] = 0;                       // hold
    repeat (3) @(posedge clk);
    @(negedge clk);
    if (uo_out !== 8'd3) begin $display("FAIL: hold, got %0d", uo_out); $fatal(1); end
    if (uio_oe !== 8'd0 || uio_out !== 8'd0) begin $display("FAIL: uio driven"); $fatal(1); end
    $display("PASS: tt_um_wafersmith_counter");
    $finish;
  end
endmodule
