// spi_eeprom_model: the program memory beside the chip (ST M95M01E-F), for simulation only.
// SPDX-License-Identifier: Apache-2.0
//
// An EEPROM keeps its data without power, like a flash chip, but nobody has to erase it first.
// This one has 128 KB and works at 5 V, as the pads of the chip do.
//
// The model does not only answer, it also checks. A wrong command, a wrong number of bits, a signal
// that changes too early or too late: each stops the simulation with a message.
// The times are from the data sheet DS14696, revision 2, table 10, column 4.5 V to 5.5 V.
//
// Two can talk to it, one after the other over the same wires:
//   the chip, while it runs     03h (read) and, once after each reset, the single byte FFh. This
//                               memory does not know FFh. Its data sheet (section 5) says that it
//                               then waits until it is not selected any more. So FFh does no harm.
//   the board, while the chip   06h (allow one write), 02h (write up to 256 bytes of one page),
//   is in reset                 05h (read the status: bit 0 is 1 while it writes), 03h (read)
`timescale 1ns/1ps
`default_nettype none

module spi_eeprom_model (
    input  wire  chip_runs,           // 0: the chip is in reset and the board writes the program
    input  wire  cs_n,
    input  wire  sck,
    input  wire  mosi,
    output logic miso,
    output logic sending,             // 1 = the memory drives miso
    input  wire  other_cs_n           // the select of the RAM on the same wires
);
    logic [7:0]  memory [0:131071];   // a new memory reads FFh everywhere
    int          pages = 0;           // pages written so far

    logic        was_running = 1'b0;  // chip_runs at the start of this access
    logic        may_write = 1'b0;    // 06h was sent
    logic [7:0]  command = 8'd0;
    logic [23:0] address = 24'd0;
    logic [7:0]  value = 8'd0;        // the byte that comes in or goes out
    int          bits = 0;            // bits since the select went low
    time         t_select = 0;
    time         t_deselect = 0;
    time         t_rise = 0;
    time         t_fall = 0;
    time         t_mosi = 0;
    time         t_written = 0;       // the last write is finished at this time

    initial begin
        miso    = 1'b0;
        sending = 1'b0;
        for (int i = 0; i < 131072; i++) memory[i[16:0]] = 8'hFF;
    end

    // MOSI has to stay for 10 ns after SCK went up. One block checks this and notes the time. So a
    // change together with SCK is found, whichever of the two the simulator sees first.
    always @(mosi) begin
        if (!cs_n && sck && $time - t_rise < 10)
            $fatal(1, "FAIL: program memory: MOSI changes too early after the rising SCK");
        t_mosi = $time;
    end

    // Both memories share the wires.
    always @(posedge sck)
        if (cs_n && other_cs_n)
            $fatal(1, "FAIL: SPI: SCK runs, but no memory is selected");
    always @(negedge cs_n or negedge other_cs_n)
        if (!cs_n && !other_cs_n)
            $fatal(1, "FAIL: SPI: program memory and RAM are selected together");

    // One round of this loop is one access, from the falling to the rising select.
    always begin
        @(negedge cs_n);
        t_select    = $time;
        t_fall      = $time;
        bits        = 0;
        command     = 8'd0;
        was_running = chip_runs;
        if (sck)
            $fatal(1, "FAIL: program memory: SCK has to be 0 when the select goes low");
        if ($time - t_deselect < 25)
            $fatal(1, "FAIL: program memory: the select was high for less than 25 ns");

        while (!cs_n) begin
            @(sck or cs_n);
            if (!cs_n && sck) begin                              // SCK rises: take a bit
                if ($time - t_select < 20)
                    $fatal(1, "FAIL: program memory: SCK rises less than 20 ns after the select");
                if ($time - t_fall < 25 && bits > 0)
                    $fatal(1, "FAIL: program memory: SCK was 0 for less than 25 ns");
                if ($time - t_mosi < 10)
                    $fatal(1, "FAIL: program memory: MOSI changes too late before the rising SCK");
                t_rise = $time;
                if (bits < 8)       command = {command[6:0], mosi};
                else if (bits < 32) address = {address[22:0], mosi};
                else if (command == 8'h02) value = {value[6:0], mosi};
                bits = bits + 1;
                if (bits == 8 && was_running && command !== 8'h03 && command !== 8'hFF)
                    $fatal(1, "FAIL: program memory: the chip sends %h, expected 03 or FF", command);
                if (bits == 8 && !was_running && command !== 8'h03 && command !== 8'h02
                              && command !== 8'h05 && command !== 8'h06)
                    $fatal(1, "FAIL: program memory: the board sends %h, expected 02, 03, 05 or 06",
                           command);
                if (bits == 8 && command !== 8'h05 && $time < t_written)
                    $fatal(1, "FAIL: program memory: it still writes the last page");
                if (bits == 8 && command == 8'h02 && !may_write)
                    $fatal(1, "FAIL: program memory: 06h has to come before every write");
                if (bits == 32 && address[23:17] !== 7'd0)
                    $fatal(1, "FAIL: program memory: address %h is behind its 128 KB", address);
                if (command == 8'h02 && bits > 32 && bits[2:0] == 3'd0) begin
                    memory[address[16:0]] = value;
                    address[7:0] = address[7:0] + 8'd1;             // stays inside the page
                end
            end else if (!cs_n) begin                            // SCK falls: show the next bit
                if ($time - t_rise < 25)
                    $fatal(1, "FAIL: program memory: SCK was 1 for less than 25 ns");
                t_fall = $time;
                if ((command == 8'h03 && bits >= 32) || (command == 8'h05 && bits >= 8)) begin
                    if (bits[2:0] != 3'd0)
                        value = {value[6:0], 1'b0};
                    else if (command == 8'h05)
                        value = {6'd0, may_write, $time < t_written};
                    else begin
                        value   = memory[address[16:0]];
                        address = address + 24'd1;
                    end
                    #24;                                         // valid after at most 25 ns
                    miso    = value[7];
                    sending = 1'b1;
                end
            end
        end

        // A reset of the chip may end an access at any point. That is no mistake.
        if (chip_runs == was_running) begin
            if (sck || $time - t_rise < 20)
                $fatal(1, "FAIL: program memory: the select goes high too early after SCK");
            if (bits == 0 || bits[2:0] != 3'd0)
                $fatal(1, "FAIL: program memory: selected for %0d bits, not for whole bytes", bits);
            if ((command == 8'hFF || command == 8'h06) && bits != 8)
                $fatal(1, "FAIL: program memory: %h has to be sent alone", command);
            if ((command == 8'h03 || command == 8'h02) && bits < 40)
                $fatal(1, "FAIL: program memory: a read or write without data");
            if (command == 8'h06) may_write = 1'b1;
            if (command == 8'h02) begin
                may_write = 1'b0;
                pages     = pages + 1;
                t_written = $time + 3500000;                     // 3.5 ms for one page
            end
        end
        t_deselect = $time;
        sending    = 1'b0;
    end
endmodule
`default_nettype wire
