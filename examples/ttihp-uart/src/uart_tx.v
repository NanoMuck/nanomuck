/*
 * UART transmitter: puts a byte on the line, bit by bit.
 * SPDX-License-Identifier: Apache-2.0
 */

`default_nettype none

module uart_tx #(
    parameter [7:0] CLOCKS_PER_BIT = 8'd16,
    parameter [1:0] PARITY = 2'd0
) (
    input  wire       clk,
    input  wire       rst_n,
    input  wire       start,   // data waits; it is taken at a clock edge where ready is 1
    input  wire [7:0] data,
    output wire       ready,
    output wire       busy,
    output wire       tx
);

  // Start bit, eight data bits, parity if there is one, stop bit.
  localparam [3:0] BITS = (PARITY == 2'd0) ? 4'd10 : 4'd11;

  reg  [9:0] frame;            // the lowest bit is on the line
  reg  [3:0] bits_left;
  reg  [7:0] clocks;

  wire last_clock = clocks == CLOCKS_PER_BIT - 8'd1;
  // Odd parity makes the number of ones odd, even parity makes it even. Without parity the stop bit
  // stands here already.
  wire after_data = (PARITY == 2'd0) ? 1'b1 : (^data) ^ (PARITY == 2'd1);

  // The next byte may follow the last clock of a stop bit without a pause.
  assign ready = bits_left == 4'd0 || (bits_left == 4'd1 && last_clock);
  assign busy  = bits_left != 4'd0;
  assign tx    = frame[0];

  always @(posedge clk) begin
    if (!rst_n) begin
      frame     <= 10'h3ff;
      bits_left <= 4'd0;
      clocks    <= 8'd0;
    end else if (start && ready) begin
      frame     <= {after_data, data, 1'b0};
      bits_left <= BITS;
      clocks    <= 8'd0;
    end else if (busy) begin
      if (last_clock) begin
        // Ones follow from the top: the stop bit, and then the quiet line.
        frame     <= {1'b1, frame[9:1]};
        bits_left <= bits_left - 4'd1;
        clocks    <= 8'd0;
      end else begin
        clocks <= clocks + 8'd1;
      end
    end
  end

endmodule
