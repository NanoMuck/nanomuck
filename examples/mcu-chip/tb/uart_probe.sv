// uart_probe: the other end of the two UART wires, as a USB adapter would be. For simulation only.
// SPDX-License-Identifier: Apache-2.0
//
// It measures time, not clocks of the chip, so a wrong divisor in the chip shows up as wrong text.
// Received bytes are kept in text[0], text[1] and so on; count says how many there are.
`timescale 1ns/1ps
`default_nettype none

module uart_probe (
    input  wire [31:0] bit_ns,        // how long one bit is, in ns; change it only in reset
    input  wire  rst_n,               // 0: forget everything; has to last longer than one byte
    input  wire  rxd,                 // from the chip
    output logic txd                  // to the chip
);
    logic [7:0] text [0:255];
    int         count = 0;
    logic [7:0] value = 8'd0;
    int unsigned half_bit_ns;         // a variable: Verilator 5.020 cannot build #(bit_ns / 2)

    initial txd = 1'b1;

    always begin
        if (!rst_n) begin
            count = 0;
            wait (rst_n);
        end
        @(negedge rxd or negedge rst_n);
        if (rst_n) begin
            half_bit_ns = bit_ns / 2;
            #(half_bit_ns);                               // the middle of the start bit
            if (rxd !== 1'b0 && rst_n) $fatal(1, "FAIL: UART: the start bit is too short");
            for (int i = 0; i < 8; i++) begin
                #(bit_ns);
                value = {rxd, value[7:1]};                // the lowest bit comes first
            end
            #(bit_ns);
            if (rxd !== 1'b1 && rst_n) $fatal(1, "FAIL: UART: byte %h has no stop bit", value);
            if (rst_n && count < 256) begin
                text[count[7:0]] = value;
                count = count + 1;
            end
        end
    end

    task automatic send(input logic [7:0] letter);
        txd = 1'b0;
        #(bit_ns);
        for (int i = 0; i < 8; i++) begin
            txd = letter[i];
            #(bit_ns);
        end
        txd = 1'b1;
        #(bit_ns);
    endtask
endmodule
`default_nettype wire
