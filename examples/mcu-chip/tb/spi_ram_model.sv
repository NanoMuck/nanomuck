// spi_ram_model: the RAM beside the chip (Microchip 23LC1024), for simulation only.
// SPDX-License-Identifier: Apache-2.0
//
// 128 KB for data. It works at 5 V, as the pads of the chip do. It is a static RAM: it keeps its
// data by itself, so the chip may read and write as slowly as it likes. (The RAM that the Tiny
// Tapeout version of this processor uses has to be let go after 8 us. At 12.5 MHz reading a word
// takes 10 us, so that RAM does not work with this chip.)
//
// The model does not only answer, it also checks. A wrong command, a wrong number of bits or a
// wrong time stops the simulation with a message.
// The times are from the data sheet DS20005142C, table 1-2, for -40 to 85 degrees Celsius.
//
// It knows the commands that the chip sends: 03h (read), 02h (write), and the single byte FFh, which
// brings the RAM back to its simple mode with one data wire (table 2-1).
// A byte that was never written reads A5h, so that a forgotten store is easy to see.
`timescale 1ns/1ps
`default_nettype none

module spi_ram_model (
    input  wire  rst_n,               // 0: as if the power was just switched on
    input  wire  cs_n,
    input  wire  sck,
    input  wire  mosi,
    output logic miso,
    output logic sending              // 1 = the RAM drives miso
);
    logic [7:0]  memory [0:131071];
    int          writes = 0;          // number of stores since the power was switched on
    int          resets = 0;          // how often FFh came since then

    logic [7:0]  command = 8'd0;
    logic [23:0] address = 24'd0;
    logic [7:0]  value = 8'd0;        // the byte that comes in or goes out
    int          bits = 0;            // bits since the select went low
    time         t_select = 0;
    time         t_deselect = 0;
    time         t_rise = 0;
    time         t_fall = 0;
    time         t_mosi = 0;

    initial begin
        miso    = 1'b0;
        sending = 1'b0;
    end

    // MOSI has to stay for 10 ns after SCK went up. One block checks this and notes the time. So a
    // change together with SCK is found, whichever of the two the simulator sees first.
    always @(mosi) begin
        if (rst_n && !cs_n && sck && $time - t_rise < 10)
            $fatal(1, "FAIL: RAM: MOSI changes too early after the rising SCK");
        t_mosi = $time;
    end

    // In reset the pull-up in the pad has to keep the RAM unselected.
    always @(negedge cs_n)
        if (!rst_n && $time > 0)
            $fatal(1, "FAIL: RAM: it is selected while the chip is in reset");

    // One round of this loop is one access, from the falling to the rising select.
    always begin
        if (!rst_n) begin
            writes = 0;
            resets = 0;
            for (int i = 0; i < 131072; i++) memory[i[16:0]] = 8'hA5;
            wait (rst_n);
        end
        @(negedge cs_n or negedge rst_n);
        t_select = $time;
        bits     = 0;
        command  = 8'd0;
        if (rst_n && sck)
            $fatal(1, "FAIL: RAM: SCK has to be 0 when the select goes low");
        if (rst_n && $time - t_deselect < 25)
            $fatal(1, "FAIL: RAM: the select was high for less than 25 ns");

        while (rst_n && !cs_n) begin
            @(sck or cs_n or rst_n);
            if (rst_n && !cs_n && sck) begin                     // SCK rises: take a bit
                if ($time - t_select < 25)
                    $fatal(1, "FAIL: RAM: SCK rises less than 25 ns after the select");
                if ($time - t_mosi < 10)
                    $fatal(1, "FAIL: RAM: MOSI changes too late before the rising SCK");
                if (bits > 0 && ($time - t_rise < 50 || $time - t_fall < 25))
                    $fatal(1, "FAIL: RAM: SCK is faster than 20 MHz");
                t_rise = $time;
                if (bits < 8)       command = {command[6:0], mosi};
                else if (bits < 32) address = {address[22:0], mosi};
                else if (command == 8'h02) value = {value[6:0], mosi};
                bits = bits + 1;
                if (bits == 8 && command !== 8'h03 && command !== 8'h02 && command !== 8'hFF)
                    $fatal(1, "FAIL: RAM: command %h, expected 02, 03 or FF", command);
                if (bits == 32 && address[23:17] !== 7'd0)
                    $fatal(1, "FAIL: RAM: address %h is behind its 128 KB", address);
                if (command == 8'h02 && bits > 32 && bits[2:0] == 3'd0) begin
                    memory[address[16:0]] = value;
                    address = address + 24'd1;
                end
            end else if (rst_n && !cs_n) begin                   // SCK falls: show the next bit
                if ($time - t_rise < 25)
                    $fatal(1, "FAIL: RAM: SCK was 1 for less than 25 ns");
                t_fall = $time;
                if (command == 8'h03 && bits >= 32) begin
                    if (bits[2:0] == 3'd0) begin
                        value   = memory[address[16:0]];
                        address = address + 24'd1;
                    end else
                        value = {value[6:0], 1'b0};
                    #24;                                         // valid after at most 25 ns
                    miso    = value[7];
                    sending = 1'b1;
                end
            end
        end

        if (rst_n) begin
            if (sck || $time - t_fall < 50)
                $fatal(1, "FAIL: RAM: the select goes high less than 50 ns after SCK is back at 0");
            if (bits == 0 || bits[2:0] != 3'd0)
                $fatal(1, "FAIL: RAM: selected for %0d bits, not for whole bytes", bits);
            if (command == 8'hFF && bits != 8)
                $fatal(1, "FAIL: RAM: FFh has to be sent alone");
            if ((command == 8'h03 || command == 8'h02) && bits < 40)
                $fatal(1, "FAIL: RAM: a read or write without data");
            if (command == 8'h02) writes = writes + 1;
            if (command == 8'hFF) resets = resets + 1;
        end
        t_deselect = $time;
        sending    = 1'b0;
    end
endmodule
`default_nettype wire
