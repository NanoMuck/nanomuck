// spi_ram_model: the RAM chip of the QSPI Pmod (AP Memory APS6404L-3SQR), for simulation only.
// SPDX-License-Identifier: Apache-2.0
//
// It does not only answer, it also checks. A wrong command, a wrong number of bits or a wrong time
// stops the simulation with a message.
// The times are from the APS6404L-3SQR data sheet, revision 2.7, table 10 (page 27).
//
// The model knows the commands that the chip sends: 03h (read), 02h (write), and 66h and 99h, which
// a program has to send after power-on, one directly after the other (pages 10 and 21).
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
    logic [7:0]  memory [0:65535];    // 64 KB of the 8 MB
    int          writes = 0;          // number of stores since the power was switched on

    logic        armed = 1'b0;        // the last command was 66h
    logic        ready = 1'b0;        // 99h came directly after 66h
    logic [7:0]  command = 8'd0;
    logic [23:0] address = 24'd0;
    logic [7:0]  value = 8'd0;        // the byte that comes in or goes out
    int          bits = 0;            // bits since the select went low
    time         t_select = 0;
    time         t_deselect = 0;
    time         t_reset = 0;
    time         t_rise = 0;
    time         t_mosi = 0;

    initial begin
        miso    = 1'b0;
        sending = 1'b0;
    end

    // MOSI has to stay for 2 ns after SCK went up. One block checks this and notes the time. So a
    // change together with SCK is found, whichever of the two the simulator sees first.
    always @(mosi) begin
        if (rst_n && !cs_n && sck && $time - t_rise < 2)
            $fatal(1, "FAIL: RAM: MOSI changes together with the rising SCK");
        t_mosi = $time;
    end

    // One round of this loop is one access, from the falling to the rising select.
    always begin
        if (!rst_n) begin
            armed  = 1'b0;
            ready  = 1'b0;
            writes = 0;
            for (int i = 0; i < 65536; i++) memory[i[15:0]] = 8'hA5;
            wait (rst_n);
        end
        @(negedge cs_n or negedge rst_n);
        t_select = $time;
        bits     = 0;
        command  = 8'd0;
        if (rst_n && sck)
            $fatal(1, "FAIL: RAM: SCK has to be 0 when the select goes low");
        if (rst_n && $time - t_deselect < 18)
            $fatal(1, "FAIL: RAM: the select was high for less than 18 ns");
        if (rst_n && ready && $time - t_reset < 50)
            $fatal(1, "FAIL: RAM: less than 50 ns after the command 99h");

        while (rst_n && !cs_n) begin
            @(sck or cs_n or rst_n);
            if (rst_n && !cs_n && sck) begin                     // SCK rises: take a bit
                if ($time - t_select < 3)
                    $fatal(1, "FAIL: RAM: SCK rises less than 2.5 ns after the select");
                if ($time - t_select > 8000)
                    $fatal(1, "FAIL: RAM: selected for longer than 8 us, the RAM forgets data");
                if ($time - t_mosi < 2)
                    $fatal(1, "FAIL: RAM: MOSI changes together with the rising SCK");
                if (bits > 0 && $time - t_rise < 30)
                    $fatal(1, "FAIL: RAM: SCK is faster than 33 MHz");
                t_rise = $time;
                if (bits < 8)       command = {command[6:0], mosi};
                else if (bits < 32) address = {address[22:0], mosi};
                else if (command == 8'h02) value = {value[6:0], mosi};
                bits = bits + 1;
                if (bits == 8 && command !== 8'h03 && command !== 8'h02 && command !== 8'h66
                              && command !== 8'h99)
                    $fatal(1, "FAIL: RAM: command %h, expected 02, 03, 66 or 99", command);
                if (bits == 8 && (command == 8'h03 || command == 8'h02) && !ready)
                    $fatal(1, "FAIL: RAM: the program has to send 66h and 99h first");
                if (bits == 8 && command == 8'h99 && !armed)
                    $fatal(1, "FAIL: RAM: 99h has to come directly after 66h");
                if (bits == 32 && address[23:16] !== 8'd0)
                    $fatal(1, "FAIL: RAM: address %h is behind the 64 KB of the model", address);
                if (command == 8'h02 && bits > 32 && bits[2:0] == 3'd0) begin
                    memory[address[15:0]] = value;
                    address = address + 24'd1;
                end
            end else if (rst_n && !cs_n && command == 8'h03 && bits >= 32) begin
                if (bits[2:0] == 3'd0) begin                        // SCK falls: show the next bit
                    value   = memory[address[15:0]];
                    address = address + 24'd1;
                end else
                    value = {value[6:0], 1'b0};
                #6;                                                 // at most 5.5 ns
                miso    = value[7];
                sending = 1'b1;
            end
        end

        if (rst_n) begin
            if (sck || $time - t_rise < 3)
                $fatal(1, "FAIL: RAM: the select goes high before SCK is back at 0");
            if ($time - t_select > 8000)
                $fatal(1, "FAIL: RAM: selected for longer than 8 us, the RAM forgets data");
            if (bits == 0 || bits[2:0] != 3'd0)
                $fatal(1, "FAIL: RAM: selected for %0d bits, not for whole bytes", bits);
            if ((command == 8'h66 || command == 8'h99) && bits != 8)
                $fatal(1, "FAIL: RAM: 66h and 99h have to be sent alone");
            if ((command == 8'h03 || command == 8'h02) && bits < 40)
                $fatal(1, "FAIL: RAM: a read or write without data");
            if (command == 8'h02) writes = writes + 1;
            if (command == 8'h99) begin
                ready   = 1'b1;
                t_reset = $time;
            end
            armed = command == 8'h66;
        end
        t_deselect = $time;
        sending    = 1'b0;
    end
endmodule
`default_nettype wire
