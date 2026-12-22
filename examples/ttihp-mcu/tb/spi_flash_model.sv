// spi_flash_model: the flash chip of the QSPI Pmod (Winbond W25Q128JV), for simulation only.
// SPDX-License-Identifier: Apache-2.0
//
// It does not only answer, it also checks. A wrong command, a wrong number of bits, a signal that
// changes too early or too late: each stops the simulation with a message.
// The times are from the W25Q128JV data sheet, revision F, section 9.6 (page 64).
//
// The model knows the two commands that the chip sends: 03h (read) and the single byte FFh.
// It starts in the "continuous read" mode in which the controller of the board may leave a flash.
// In this mode the flash takes the first byte for an address, so FFh has to come first.
`timescale 1ns/1ps
`default_nettype none

module spi_flash_model (
    input  wire  rst_n,               // 0: the chip is in reset and the board writes the flash
    input  wire  cs_n,
    input  wire  sck,
    input  wire  mosi,
    output logic miso,
    output logic sending,             // 1 = the flash drives miso
    input  wire  wp_n,
    input  wire  hold_n,
    input  wire  other_cs_n           // the select of the RAM on the same wires
);
    logic [7:0]  memory [0:65535];    // 64 KB of the 16 MB; behind them every byte reads FFh
    int          size = 0;            // bytes in the program file
    logic [31:0] sum = 32'd0;         // all bytes added, the same number that sw/asm.py prints

    logic        continuous = 1'b1;
    logic [7:0]  command = 8'd0;
    logic [23:0] address = 24'd0;
    logic [7:0]  out = 8'd0;
    int          bits = 0;            // bits since the select went low
    time         t_select = 0;
    time         t_deselect = 0;
    time         t_rise = 0;
    time         t_mosi = 0;

    // Put a program into the flash: one byte per line, two hex digits. The caller opens the file.
    logic [7:0]  value = 8'd0;
    int          found = 0;
    task automatic load(input int file);
        for (int i = 0; i < 65536; i++) memory[i[15:0]] = 8'hFF;
        size  = 0;
        sum   = 32'd0;
        found = $fscanf(file, "%h", value);
        while (found == 1) begin
            if (size == 65536) $fatal(1, "FAIL: the program is larger than the flash model");
            memory[size[15:0]] = value;
            sum   = sum + {24'd0, value};
            size  = size + 1;
            found = $fscanf(file, "%h", value);
        end
        if (size == 0) $fatal(1, "FAIL: the program file is empty or not in hex");
    endtask

    initial begin
        miso    = 1'b0;
        sending = 1'b0;
    end

    // MOSI has to stay for 2 ns after SCK went up. One block checks this and notes the time. So a
    // change together with SCK is found, whichever of the two the simulator sees first.
    always @(mosi) begin
        if (rst_n && !cs_n && sck && $time - t_rise < 2)
            $fatal(1, "FAIL: flash: MOSI changes together with the rising SCK");
        t_mosi = $time;
    end

    // Both memories share the wires.
    always @(posedge sck)
        if (rst_n && cs_n && other_cs_n)
            $fatal(1, "FAIL: SPI: SCK runs, but no memory is selected");
    always @(negedge cs_n or negedge other_cs_n)
        if (rst_n && !cs_n && !other_cs_n)
            $fatal(1, "FAIL: SPI: flash and RAM are selected together");

    // One round of this loop is one access, from the falling to the rising select.
    always begin
        if (!rst_n) begin
            continuous = 1'b1;
            wait (rst_n);
        end
        @(negedge cs_n or negedge rst_n);
        t_select = $time;
        bits     = 0;
        command  = 8'd0;
        if (rst_n && sck)
            $fatal(1, "FAIL: flash: SCK has to be 0 when the select goes low");
        if (rst_n && $time - t_deselect < 10)
            $fatal(1, "FAIL: flash: the select was high for less than 10 ns");

        while (rst_n && !cs_n) begin
            @(sck or cs_n or rst_n);
            if (rst_n && !cs_n && sck) begin                     // SCK rises: take a bit
                if (!wp_n || !hold_n)
                    $fatal(1, "FAIL: flash: SD2 and SD3 have to be 1");
                if ($time - t_select < 3)
                    $fatal(1, "FAIL: flash: SCK rises less than 3 ns after the select");
                if ($time - t_mosi < 1)
                    $fatal(1, "FAIL: flash: MOSI changes together with the rising SCK");
                if (bits > 0 && $time - t_rise < 20)
                    $fatal(1, "FAIL: flash: SCK is faster than 50 MHz");
                t_rise = $time;
                if (bits < 8)       command = {command[6:0], mosi};
                else if (bits < 32) address = {address[22:0], mosi};
                bits = bits + 1;
                if (bits == 8 && command !== 8'h03 && command !== 8'hFF)
                    $fatal(1, "FAIL: flash: command %h, expected 03 or FF", command);
                if (bits == 8 && command == 8'h03 && continuous)
                    $fatal(1, "FAIL: flash: the byte FFh has to come before the first command");
            end else if (rst_n && !cs_n && command == 8'h03 && bits >= 32) begin
                if (bits[2:0] == 3'd0) begin                        // SCK falls: show a bit
                    out     = (address[23:16] == 8'd0) ? memory[address[15:0]] : 8'hFF;
                    address = address + 24'd1;
                end else
                    out = {out[6:0], 1'b0};
                #6;                                                 // the longest time allowed
                miso    = out[7];
                sending = 1'b1;
            end
        end

        if (rst_n) begin
            if (sck || $time - t_rise < 3)
                $fatal(1, "FAIL: flash: the select goes high before SCK is back at 0");
            if (bits[2:0] != 3'd0)
                $fatal(1, "FAIL: flash: selected for %0d bits, not for whole bytes", bits);
            if (command == 8'hFF && bits != 8)
                $fatal(1, "FAIL: flash: FFh has to be sent alone");
            if (command == 8'h03 && bits < 40)
                $fatal(1, "FAIL: flash: a read without data");
            if (bits == 0)
                $fatal(1, "FAIL: flash: selected without a command");
            if (command == 8'hFF) continuous = 1'b0;
        end
        t_deselect = $time;
        sending    = 1'b0;
    end
endmodule
`default_nettype wire
