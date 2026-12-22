/*
 * NanoMuck Tiny Tapeout tile: an 8-bit counter.
 * SPDX-License-Identifier: Apache-2.0
 *
 * ui_in[0]  enable: count on each clock while high
 * ui_in[1]  direction: 0 = up, 1 = down
 * uo_out    current count
 * uio       unused (inputs)
 */

`default_nettype none

module tt_um_wafersmith_counter (
    input  wire [7:0] ui_in,
    output wire [7:0] uo_out,
    input  wire [7:0] uio_in,
    output wire [7:0] uio_out,
    output wire [7:0] uio_oe,
    input  wire       ena,
    input  wire       clk,
    input  wire       rst_n
);

  reg [7:0] count;

  always @(posedge clk) begin
    if (!rst_n)
      count <= 8'd0;
    else if (ui_in[0])
      count <= ui_in[1] ? count - 8'd1 : count + 8'd1;
  end

  assign uo_out  = count;
  assign uio_out = 8'd0;
  assign uio_oe  = 8'd0;

  wire _unused = &{ena, ui_in[7:2], uio_in, 1'b0};

endmodule
