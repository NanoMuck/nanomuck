`timescale 1ns/1ps
`default_nettype none
`include "uart_config.vh"

// Plays the computer at the other end of the line. One process sends bytes, the other reads the
// answers bit by bit, with its own idea of time. It looks at no signal inside the chip.
module tt_uart_tb;
  // The chip's bit lasts a whole number of clocks of 20 ns. The computer has another clock: its bits
  // are 2 % longer, and it starts between two clock edges. So the two are never in step.
  localparam int CHIP_BIT = 20 * 32'(`UART_CLOCKS_PER_BIT);
  localparam int PC_BIT = CHIP_BIT + CHIP_BIT / 50;
  localparam int BYTES = 16;
  localparam bit PARITY_USED = `UART_PARITY != 2'd0;
  localparam bit PARITY_ODD = `UART_PARITY == 2'd1;

  logic clk = 0;
  logic rst_n = 0;
  logic rx = 1;
  wire [7:0] uo_out, uio_out, uio_oe;
  wire tx = uo_out[4];
  wire error = uo_out[1];
  logic [7:0] got = 0;
  int answers = 0;

  tt_um_wafersmith_uart dut (
    .ui_in({4'b0000, rx, 3'b000}), .uo_out(uo_out), .uio_in(8'd0), .uio_out(uio_out),
    .uio_oe(uio_oe), .ena(1'b1), .clk(clk), .rst_n(rst_n)
  );

  always #10 clk = ~clk;

  // The bytes 00, 11, 22 ... FF. The last answer goes over the top: FF plus one is 00.
  function automatic logic [7:0] test_byte(input int number);
    return 8'(number * 17);
  endfunction

  task automatic send(input logic [7:0] value, input logic stop_bit);
    logic [7:0] rest;
    rest = value;
    rx = 0;
    #PC_BIT;
    repeat (8) begin
      rx = rest[0];
      rest = rest >> 1;
      #PC_BIT;
    end
    if (PARITY_USED) begin
      rx = (^value) ^ PARITY_ODD;
      #PC_BIT;
    end
    rx = stop_bit;
    #PC_BIT;
    rx = 1;
  endtask

  // Wait for the start bit, then look at the middle of every bit.
  task automatic read_answer;
    @(negedge tx);
    #(CHIP_BIT / 2);
    if (tx !== 1'b0) $fatal(1, "answer %0d: the start bit is too short", answers);
    repeat (8) begin
      #CHIP_BIT;
      got = {tx, got[7:1]};
    end
    if (PARITY_USED) begin
      #CHIP_BIT;
      if (tx !== ((^got) ^ PARITY_ODD)) $fatal(1, "answer %0d: wrong parity bit", answers);
    end
    #CHIP_BIT;
    if (tx !== 1'b1) $fatal(1, "answer %0d: the stop bit is missing", answers);
    answers = answers + 1;
  endtask

  initial begin
    $dumpfile("tt_uart.vcd");
    $dumpvars(0, tt_uart_tb);
    repeat (3) @(negedge clk);
    rst_n = 1;
    #(PC_BIT + 7);
    for (int i = 0; i < BYTES; i++) send(test_byte(i), 1'b1);
    // A frame with a wrong stop bit must be reported and must not be answered.
    send(8'h20, 1'b0);
    #(2 * PC_BIT);
    if (error !== 1'b1) $fatal(1, "a wrong stop bit must switch error on");
    send(8'h41, 1'b1);
    #(30 * PC_BIT);
    $fatal(1, "the chip sent only %0d answers", answers);
  end

  initial begin
    for (int i = 0; i < BYTES; i++) begin
      read_answer;
      if (got !== 8'(test_byte(i) + 8'd1))
        $fatal(1, "sent %02h, got %02h back, expected %02h", test_byte(i), got,
               8'(test_byte(i) + 8'd1));
    end
    read_answer;
    if (got !== 8'h42) $fatal(1, "after the bad frame: got %02h back, expected 42", got);
    if (error !== 1'b0) $fatal(1, "a good byte must switch error off");
    if (uio_oe !== 8'd0 || uio_out !== 8'd0) $fatal(1, "the uio pins must stay inputs");
    $display("PASS: %0d bytes echoed plus one", BYTES);
    $finish;
  end
endmodule
