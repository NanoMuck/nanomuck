/*
 * UART receiver: turns the bits on the line into bytes.
 * SPDX-License-Identifier: Apache-2.0
 *
 * One frame: a start bit (0), eight data bits with the lowest first, an optional parity bit, a stop
 * bit (1). Between two frames the line is 1.
 */

`default_nettype none

module uart_rx #(
    parameter [7:0] CLOCKS_PER_BIT = 8'd16,
    parameter [1:0] PARITY = 2'd0
) (
    input  wire       clk,
    input  wire       rst_n,
    input  wire       rx,      // straight from the pin
    output reg  [7:0] data,
    output reg        valid,   // 1 for one clock: data holds a new byte
    output reg        error    // the last frame had a wrong parity or stop bit
);

  // The bits of a frame: 0 is the start bit, 1 to 8 the data, then parity if there is one, stop.
  localparam [3:0] STOP = (PARITY == 2'd0) ? 4'd9 : 4'd10;

  // The computer on the other side has its own clock, so rx can change at any moment, also right at
  // our clock edge. Then the first register may need a moment to settle. The second one gives it a
  // whole clock for that. Only `line` may be used below, never rx.
  reg  [1:0] sync;
  wire       line = sync[1];
  reg        line_before;      // the line one clock ago

  reg        busy;
  reg  [7:0] wait_clocks;      // clocks until the middle of the next bit
  reg  [3:0] bit_no;
  reg        ones_odd;         // the number of ones so far is odd

  wire parity_ok = (PARITY == 2'd0) || (ones_odd == (PARITY == 2'd1));

  always @(posedge clk) begin
    if (!rst_n) begin
      sync        <= 2'b00;
      line_before <= 1'b0;
      busy        <= 1'b0;
      wait_clocks <= 8'd0;
      bit_no      <= 4'd0;
      ones_odd    <= 1'b0;
      data        <= 8'd0;
      valid       <= 1'b0;
      error       <= 1'b0;
    end else begin
      sync        <= {sync[0], rx};
      line_before <= line;
      valid       <= 1'b0;
      if (!busy) begin
        // A frame begins when the line falls. Half a bit later comes the middle of the start bit.
        busy        <= line_before && !line;
        wait_clocks <= CLOCKS_PER_BIT >> 1;
        bit_no      <= 4'd0;
        ones_odd    <= 1'b0;
      end else if (wait_clocks != 8'd0) begin
        wait_clocks <= wait_clocks - 8'd1;
      end else begin
        wait_clocks <= CLOCKS_PER_BIT - 8'd1;
        bit_no      <= bit_no + 4'd1;
        if (bit_no == 4'd0) begin
          busy <= !line;       // the line is 1 again: that was a spike and not a start bit
        end else if (bit_no == STOP) begin
          busy  <= 1'b0;
          valid <= line && parity_ok;
          error <= !(line && parity_ok);
        end else begin
          ones_odd <= ones_odd ^ line;
          if (bit_no <= 4'd8)
            data <= {line, data[7:1]};
        end
      end
    end
  end

endmodule
