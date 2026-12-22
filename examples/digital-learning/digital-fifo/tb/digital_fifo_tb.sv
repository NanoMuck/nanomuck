`timescale 1ns/1ps

// Inputs change at the falling clock edge and results are checked at the next falling edge, so the
// testbench never reads a value while it changes.
module digital_fifo_tb;
  logic clk = 0;
  logic rst_n = 0;
  logic wr = 0;
  logic rd = 0;
  logic [7:0] din = 0;
  logic [7:0] dout;
  logic [2:0] level;
  logic full, empty;

  digital_fifo dut (.*);
  always #5 clk = ~clk;

  // One clock cycle with these requests, then the expected output and number of words.
  task automatic cycle(input logic write, input logic read, input logic [7:0] value,
                       input logic [7:0] want, input logic [2:0] words);
    wr = write;
    rd = read;
    din = value;
    @(negedge clk);
    wr = 0;
    rd = 0;
    if (dout !== want) $fatal(1, "dout is %02h, expected %02h", dout, want);
    if (level !== words) $fatal(1, "the queue holds %0d words, expected %0d", level, words);
    if (full !== (words == 3'd4)) $fatal(1, "full is wrong with %0d words", words);
    if (empty !== (words == 3'd0)) $fatal(1, "empty is wrong with %0d words", words);
  endtask

  initial begin
    $dumpfile("digital_fifo.vcd");
    $dumpvars(0, digital_fifo_tb);
    repeat (2) @(negedge clk);
    rst_n = 1;
    cycle(0, 0, 8'h00, 8'h00, 3'd0);
    // Fill it. The fifth byte finds no place and is dropped.
    cycle(1, 0, 8'h11, 8'h00, 3'd1);
    cycle(1, 0, 8'h22, 8'h00, 3'd2);
    cycle(1, 0, 8'h33, 8'h00, 3'd3);
    cycle(1, 0, 8'h44, 8'h00, 3'd4);
    cycle(1, 0, 8'h99, 8'h00, 3'd4);
    // The bytes come out in the order they went in, also after the ring went round.
    cycle(0, 1, 8'h00, 8'h11, 3'd3);
    cycle(1, 0, 8'h55, 8'h11, 3'd4);
    cycle(0, 1, 8'h00, 8'h22, 3'd3);
    cycle(0, 1, 8'h00, 8'h33, 3'd2);
    cycle(0, 1, 8'h00, 8'h44, 3'd1);
    cycle(0, 1, 8'h00, 8'h55, 3'd0);
    // A read from an empty queue changes nothing.
    cycle(0, 1, 8'h00, 8'h55, 3'd0);
    // Both at once on an empty queue: only the write counts.
    cycle(1, 1, 8'h66, 8'h55, 3'd1);
    cycle(1, 0, 8'h77, 8'h55, 3'd2);
    cycle(1, 0, 8'h88, 8'h55, 3'd3);
    cycle(1, 0, 8'haa, 8'h55, 3'd4);
    // Both at once on a full queue: the oldest byte leaves and the new one takes its place.
    cycle(1, 1, 8'hbb, 8'h66, 3'd4);
    cycle(0, 1, 8'h00, 8'h77, 3'd3);
    cycle(0, 1, 8'h00, 8'h88, 3'd2);
    cycle(0, 1, 8'h00, 8'haa, 3'd1);
    cycle(0, 1, 8'h00, 8'hbb, 3'd0);
    // A reset throws away what waits.
    cycle(1, 0, 8'hcc, 8'hbb, 3'd1);
    rst_n = 0;
    cycle(0, 0, 8'h00, 8'h00, 3'd0);
    $display("PASS: 4-word synchronous FIFO");
    $finish;
  end
endmodule
