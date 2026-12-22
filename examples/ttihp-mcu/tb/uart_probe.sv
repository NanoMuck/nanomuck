// uart_probe: the other end of the two UART wires, as a USB adapter would be. For simulation only.
// SPDX-License-Identifier: Apache-2.0
//
// It measures time, not clocks of the chip, so a wrong divisor in the chip shows up as wrong text.
// Received bytes are kept in text[0], text[1] and so on; count says how many there are.
`timescale 1ns/1ps
`default_nettype none

module uart_probe #(
    parameter int BIT_NS = 640        // 16 clocks of 40 ns
) (
    input  wire  rst_n,               // 0: forget everything; has to last longer than one byte
    input  wire  rxd,                 // from the chip
    output logic txd                  // to the chip
);
    logic [7:0] text [0:255];
    int         count = 0;
    logic [7:0] value = 8'd0;

    initial txd = 1'b1;

    always begin
        if (!rst_n) begin
            count = 0;
            wait (rst_n);
        end
        @(negedge rxd or negedge rst_n);
        if (rst_n) begin
            #(BIT_NS / 2);                                // the middle of the start bit
            if (rxd !== 1'b0 && rst_n) $fatal(1, "FAIL: UART: the start bit is too short");
            for (int i = 0; i < 8; i++) begin
                #(BIT_NS);
                value = {rxd, value[7:1]};                // the lowest bit comes first
            end
            #(BIT_NS);
            if (rxd !== 1'b1 && rst_n) $fatal(1, "FAIL: UART: byte %h has no stop bit", value);
            if (rst_n && count < 256) begin
                text[count[7:0]] = value;
                count = count + 1;
            end
        end
    end

    task automatic send(input logic [7:0] letter);
        txd = 1'b0;
        #(BIT_NS);
        for (int i = 0; i < 8; i++) begin
            txd = letter[i];
            #(BIT_NS);
        end
        txd = 1'b1;
        #(BIT_NS);
    endtask
endmodule
`default_nettype wire
