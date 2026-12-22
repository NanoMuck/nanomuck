/*
 * NanoMuck Tiny Tapeout tile: a UART that sends every byte back, plus one.
 * SPDX-License-Identifier: Apache-2.0
 *
 * ui_in[3]   rx: bytes from the computer
 * uo_out[4]  tx: the answers
 * uo_out[0]  busy: an answer is on the line
 * uo_out[1]  error: the last byte had a wrong parity or stop bit and was not answered
 * uio        unused (inputs)
 */

`default_nettype none

`include "uart_config.vh"

module tt_um_wafersmith_uart (
    input  wire [7:0] ui_in,
    output wire [7:0] uo_out,
    input  wire [7:0] uio_in,
    output wire [7:0] uio_out,
    output wire [7:0] uio_oe,
    input  wire       ena,
    input  wire       clk,
    input  wire       rst_n
);

  wire [7:0] received;
  wire       received_valid, error;
  wire       tx, ready, busy;
  reg  [7:0] answer;
  reg        waiting;          // answer waits for the transmitter

  uart_rx #(.CLOCKS_PER_BIT(`UART_CLOCKS_PER_BIT), .PARITY(`UART_PARITY)) receiver (
    .clk(clk), .rst_n(rst_n), .rx(ui_in[3]),
    .data(received), .valid(received_valid), .error(error)
  );

  uart_tx #(.CLOCKS_PER_BIT(`UART_CLOCKS_PER_BIT), .PARITY(`UART_PARITY)) transmitter (
    .clk(clk), .rst_n(rst_n), .start(waiting), .data(answer),
    .ready(ready), .busy(busy), .tx(tx)
  );

  always @(posedge clk) begin
    if (!rst_n) begin
      answer  <= 8'd0;
      waiting <= 1'b0;
    end else if (received_valid) begin
      answer  <= received + 8'd1;
      waiting <= 1'b1;
    end else if (ready) begin
      waiting <= 1'b0;
    end
  end

  assign uo_out  = {3'b000, tx, 2'b00, error, busy};
  assign uio_out = 8'd0;
  assign uio_oe  = 8'd0;

  wire _unused = &{ena, ui_in[7:4], ui_in[2:0], uio_in, 1'b0};

endmodule
