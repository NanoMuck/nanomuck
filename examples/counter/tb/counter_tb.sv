`timescale 1ns/1ps

module counter_tb;
  logic clk = 0;
  logic rst_n = 0;
  logic enable = 0;
  logic [7:0] count;

  counter dut (.*);
  always #5 clk = ~clk;

  initial begin
    $dumpfile("counter.vcd");
    $dumpvars(0, counter_tb);
    repeat (2) @(negedge clk);
    if (count !== 0) $fatal(1, "reset must clear count");
    rst_n = 1;
    enable = 1;
    for (int expected = 1; expected <= 260; expected++) begin
      @(negedge clk);
      if (count !== 8'(expected))
        $fatal(1, "count mismatch at cycle %0d: got %0d", expected, count);
    end
    enable = 0;
    repeat (3) begin
      @(negedge clk);
      if (count !== 8'd4) $fatal(1, "disabled counter changed");
    end
    rst_n = 0;
    @(negedge clk);
    if (count !== 0) $fatal(1, "reset after counting did not clear count");
    $display("PASS: counter reset, enable, hold and 8-bit wraparound");
    $finish;
  end
endmodule
