// mcu_chip_tb: the whole core of the chip at its pads, with the board around it.
// SPDX-License-Identifier: Apache-2.0
//
// The board has a program memory, a RAM, a computer at the UART, some buttons, and a connector
// for the tool that writes the program memory while the chip is in reset.
//
// The bench runs five programs. Before each one it stops the clock, puts the chip into reset and
// writes the program through the pads of the chip, as it is done on a real board:
//   1  selftest    every instruction. Each step is compared with the list in selftest.trace
//   2  hello       the program as it is made for the real chip: the text has to come at 115200 baud
//   3  pads        every pad and every part once. The waveform file starts here
//   4  hello       again, but with short times, so that the blinking pad can be seen
//   5  interrupts  bytes to the UART, edges at a pad and the timer, all at the same time
//
// All the time it checks the rules for the pads, see the task check_pads.
// Any mistake stops the simulation with a line that contains the word FAIL.
// The programs come from sw/images/. They are not part of the chip.
`timescale 1ns/1ps
`default_nettype none

module mcu_chip_tb;
    // What the program "hello" has to send. Change it together with the text in sw/hello.s.
    string hello_text = "Hello from my chip!";

    localparam int CLOCK_NS = 80;              // 12.5 MHz, as in the project settings
    localparam int BIT_SIM  = 16 * CLOCK_NS;   // one UART bit in the programs for the simulation
    localparam int BIT_REAL = 8681;            // one UART bit at 115200 baud, in ns
    localparam int LIMIT    = 400000;          // no program needs so many clocks

    logic clk = 1'b0;
    logic clock_on = 1'b0;
    logic rst_n = 1'b0;

    always begin
        if (!clock_on) begin
            clk = 1'b0;
            @(posedge clock_on);
        end
        #(CLOCK_NS / 2);
        clk = ~clk;
    end

    // ---- The chip: everything between the pads ---------------------------------------------------
    wire  [3:0] input_in, input_pu, input_pd, analog;
    wire [37:0] bidir_in, bidir_out, bidir_oe, bidir_cs, bidir_sl, bidir_ie, bidir_pu, bidir_pd;

    chip_core #(.NUM_INPUT_PADS(4), .NUM_BIDIR_PADS(38), .NUM_ANALOG_PADS(4)) dut (
        .clk(clk), .rst_n(rst_n),
        .input_in(input_in), .input_pu(input_pu), .input_pd(input_pd),
        .bidir_in(bidir_in), .bidir_out(bidir_out), .bidir_oe(bidir_oe), .bidir_cs(bidir_cs),
        .bidir_sl(bidir_sl), .bidir_ie(bidir_ie), .bidir_pu(bidir_pu), .bidir_pd(bidir_pd),
        .analog(analog));

    // ---- What the board drives -------------------------------------------------------------------
    logic       writer = 1'b0;                 // 1 while the tool for the program memory is at work
    logic       w_cs_n = 1'b1;
    logic       w_sck  = 1'b0;
    logic       w_mosi = 1'b0;
    logic [7:0] pins    = 8'h00;               // inputs 7 to 0 of the program
    logic [7:0] pins_on = 8'h00;               // 1 = the board drives this input. Bit 3 stays 0

    // The tool leaves the select of the RAM alone: the pull-up of the pad has to hold it.
    wire [37:0] board_oe  = {17'd0, pins_on, writer, writer, 1'b0, writer, 9'd0};
    wire [37:0] board_out = {17'd0, pins,    w_mosi, w_sck,  1'b0, w_cs_n, 9'd0};

    wire  to_chip;                             // the UART line from the computer
    wire  rom_miso, rom_sending, ram_miso, ram_sending;
    wire  [3:0] input_on  = {2'b00, rom_sending | ram_sending, 1'b1};
    wire  [3:0] input_val = {2'b00, rom_sending ? rom_miso : ram_miso, to_chip};

    // ---- The pads: the driver of the chip wins, then the board, then the pulls -------------------
    logic [37:0] pad;
    always_comb
        for (int i = 0; i < 38; i++)
            pad[i] = bidir_oe[i] ? bidir_out[i] : (board_oe[i] ? board_out[i] : bidir_pu[i]);
    assign bidir_in = pad & bidir_ie;          // an input that is off gives 0 to the chip
    assign input_in = (input_on & input_val) | (~input_on & input_pu);

    wire [7:0] outputs = pad[7:0];

    // ---- The parts on the board ------------------------------------------------------------------
    spi_eeprom_model u_rom (
        .chip_runs(rst_n), .cs_n(pad[9]), .sck(pad[11]), .mosi(pad[12]),
        .miso(rom_miso), .sending(rom_sending), .other_cs_n(pad[10]));

    spi_ram_model u_ram (
        .rst_n(rst_n), .cs_n(pad[10]), .sck(pad[11]), .mosi(pad[12]),
        .miso(ram_miso), .sending(ram_sending));

    logic [31:0] bit_ns = BIT_SIM;
    uart_probe u_uart (
        .bit_ns(bit_ns), .rst_n(rst_n), .rxd(pad[8]), .txd(to_chip));

    // ---- What the processor does -----------------------------------------------------------------
    wire store = dut.u_core.bus_valid & dut.u_core.bus_write & dut.u_core.bus_ready;

    logic         compare = 1'b0;              // 1 while the self test runs
    wire          failed;
    wire  [12:0]  checked;
    trace_check u_trace (
        .clk(clk), .rst_n(rst_n), .enable(compare),
        .pc(dut.u_core.pc), .ir(dut.u_core.ir), .retire(dut.u_core.retire),
        .trap(dut.u_core.trap), .trap_cause(dut.u_core.trap_cause),
        .rf_we(dut.u_core.rf_we), .rf_waddr(dut.u_core.rf_waddr), .rf_wdata(dut.u_core.rf_wdata),
        .store(store), .store_size(dut.u_core.bus_size), .store_addr(dut.u_core.bus_addr),
        .store_data(dut.u_core.bus_wdata), .failed(failed), .checked(checked));

    // A program ends a test with a store to SIM_EXIT. The chip itself ignores it.
    logic        ended = 1'b0;
    logic [31:0] result = 32'd0;
    always @(posedge clk)
        if (!rst_n)
            ended <= 1'b0;
        else if (store && dut.u_core.bus_addr == 32'h0200_00FC) begin
            ended  <= 1'b1;
            result <= dut.u_core.bus_wdata;
        end

    // ---- The rules for the pads ------------------------------------------------------------------
    localparam logic [37:0] DRIVERS = 38'h1FEF;   // pads 12 to 0 without 4
    localparam logic [37:0] INPUTS  = 38'h1E_E000;   // pads 20 to 13 without 16

    task automatic check_pads;
        if ((bidir_pu & bidir_pd) !== 38'd0 || (input_pu & input_pd) !== 4'd0)
            $fatal(1, "FAIL: pads: one pad has pull-up and pull-down together");
        if ((bidir_oe & bidir_ie) !== 38'd0)
            $fatal(1, "FAIL: pads: driver and input are on together: oe %h, ie %h", bidir_oe,
                   bidir_ie);
        if ((bidir_oe & board_oe) !== 38'd0)
            $fatal(1, "FAIL: pads: chip and board drive the same pad: oe %h, board %h", bidir_oe,
                   board_oe);
        if ((bidir_oe | board_oe | bidir_pu | bidir_pd) !== ~38'd0 || (input_pu | input_pd) !== 4'hF)
            $fatal(1, "FAIL: pads: one pad floats: oe %h, pu %h, pd %h", bidir_oe, bidir_pu,
                   bidir_pd);
        if (((bidir_oe | bidir_pu | ~bidir_pd) & ~(DRIVERS | INPUTS)) !== 38'd0)
            $fatal(1, "FAIL: pads: an unused pad is not off with a pull-down: oe %h, pu %h, pd %h",
                   bidir_oe, bidir_pu, bidir_pd);
        if (bidir_ie !== INPUTS)
            $fatal(1, "FAIL: pads: the inputs are %h, not %h", bidir_ie, INPUTS);
        if (!rst_n) begin
            if (bidir_oe !== 38'd0)
                $fatal(1, "FAIL: pads: the chip drives while the reset pin is 0: oe %h", bidir_oe);
            if (pad[10] !== 1'b1 || (pad[9] !== 1'b1 && !writer))
                $fatal(1, "FAIL: pads: a memory is selected in reset: RAM %b, program memory %b",
                       pad[10], pad[9]);
            if (pad[8] !== 1'b1 || outputs !== 8'h00)
                $fatal(1, "FAIL: pads: in reset the UART line is %b, not 1, or the outputs are %b",
                       pad[8], outputs);
        end
        if (input_pu !== 4'b0011 || input_pd !== 4'b1100 || bidir_pu !== 38'h700)
            $fatal(1, "FAIL: pads: a pull is wrong: input pu %b, pd %b, bidir pu %h", input_pu, input_pd,
                   bidir_pu);
    endtask

    int clocks = 0;                            // since the last reset
    always @(negedge clk) begin
        #1;                                    // whatever else happens at this moment is done now
        check_pads;
        if (rst_n && clocks > 3 && bidir_oe !== DRIVERS)
            $fatal(1, "FAIL: pads: the drivers are %h, not %h", bidir_oe, DRIVERS);
    end
    always @(negedge clk)
        if (!rst_n) clocks = 0;
        else begin
            clocks = clocks + 1;
            if (clocks > LIMIT) begin
                show_sent;
                $fatal(1, "FAIL: after %0d clocks the program is not where it should be", LIMIT);
            end
        end

    // ---- The tool that writes the program memory -------------------------------------------------
    logic [7:0]  image [0:131071];
    int          size = 0;                     // bytes in the program file
    logic [31:0] sum = 32'd0;                  // all bytes added, as sw/asm.py prints it
    logic [7:0]  byte_read = 8'd0;
    int          found = 0;

    // One byte per line, two hex digits. The caller opens the file.
    task automatic read_file(input int file);
        if (file == 0)
            $fatal(1, "FAIL: a program is missing in sw/images. Build it with sw/asm.py");
        size  = 0;
        sum   = 32'd0;
        found = $fscanf(file, "%h", byte_read);
        while (found == 1) begin
            if (size == 131072) $fatal(1, "FAIL: the program is larger than its memory");
            image[size[16:0]] = byte_read;
            sum   = sum + {24'd0, byte_read};
            size  = size + 1;
            found = $fscanf(file, "%h", byte_read);
        end
        $fclose(file);
        if (size == 0) $fatal(1, "FAIL: the program file is empty or not in hex");
    endtask

    // Send one byte, the highest bit first, and take the byte that comes back.
    task automatic w_byte(input logic [7:0] letter);
        for (int i = 7; i >= 0; i--) begin
            w_mosi = letter[i];
            #100;
            w_sck = 1'b1;
            byte_read = {byte_read[6:0], input_in[1]};
            #100;
            w_sck = 1'b0;
            check_pads;
        end
    endtask

    task automatic w_start(input logic [7:0] command);
        w_cs_n = 1'b0;
        #100;
        w_byte(command);
    endtask

    task automatic w_stop;
        #100;
        w_cs_n = 1'b1;
        #100;
    endtask

    logic [23:0] place = 24'd0;
    task automatic write_program;
        for (int i = 0; i < size; i++) begin
            place = i[23:0];
            if (place[7:0] == 8'd0) begin      // a new page of 256 bytes
                w_start(8'h06);                // "allow one write"
                w_stop;
                w_start(8'h02);                // "write", then the address
                w_byte(place[23:16]);
                w_byte(place[15:8]);
                w_byte(place[7:0]);
            end
            w_byte(image[place[16:0]]);
            if (place[7:0] == 8'hFF || i == size - 1) begin
                w_stop;                        // now the memory writes the page
                w_start(8'h05);                // "status": bit 0 is 1 until it is finished
                w_byte(8'h00);
                while (byte_read[0]) begin
                    #100000;
                    w_byte(8'h00);
                end
                w_stop;
            end
        end
        w_start(8'h03);                        // read everything back
        w_byte(8'h00);
        w_byte(8'h00);
        w_byte(8'h00);
        for (int i = 0; i < size; i++) begin
            place = i[23:0];
            w_byte(8'h00);
            if (byte_read !== image[place[16:0]])
                $fatal(1, "FAIL: program memory: byte %0d is %h, but %h was written", i, byte_read,
                       image[place[16:0]]);
        end
        w_stop;
    endtask

    // ---- Helpers ---------------------------------------------------------------------------------
    // Stop the chip at any moment, write the open file into the program memory, start the chip.
    task automatic start(input int file, input int uart_bit);
        rst_n = 1'b0;
        #1;
        check_pads;                            // the reset pin alone is enough, no clock is needed
        clock_on = 1'b0;
        pins_on  = 8'h00;
        #(CLOCK_NS);
        read_file(file);
        writer = 1'b1;
        write_program;
        writer = 1'b0;
        bit_ns = uart_bit;
        check_pads;
        clock_on = 1'b1;
        repeat (10) @(negedge clk);            // as short as the guide allows
        rst_n = 1'b1;
        repeat (5) @(negedge clk);
    endtask

    // What the chip has sent since the reset, for a message. Line ends are left out.
    task automatic show_sent;
        $write("The chip sent %0d bytes: ", u_uart.count);
        for (int i = 0; i < u_uart.count; i++)
            if (u_uart.text[i[7:0]] >= 8'h20) $write("%c", u_uart.text[i[7:0]]);
        $write("\n");
    endtask

    task automatic wait_sent(input int wanted);
        while (u_uart.count < wanted) @(negedge clk);
    endtask

    string wanted_text = "";                   // \015 is the sign "carriage return" (CR)
    task automatic check_text;
        wait_sent(wanted_text.len());
        for (int i = 0; i < wanted_text.len(); i++)
            if (u_uart.text[i[7:0]] !== wanted_text[i]) begin
                show_sent;
                $fatal(1, "FAIL: byte %0d is %h, but the bench expects %h", i + 1,
                       u_uart.text[i[7:0]], wanted_text[i]);
            end
    endtask

    task automatic check_outputs(input logic [7:0] wanted, input logic [7:0] given);
        if (outputs !== wanted)
            $fatal(1, "FAIL: with the inputs %b the outputs are %b, not %b", given, outputs, wanted);
    endtask

    task automatic check_edges(input int wanted);
        if ({29'd0, outputs[3:1]} !== wanted)
            $fatal(1, "FAIL: after %0d edges at input 0 the count at outputs 3 to 1 is %0d", wanted,
                   outputs[3:1]);
    endtask

    // Count how often output 0 changes.
    logic old_pin = 1'b0;
    int   blinks = 0;
    always @(negedge clk)
        if (!rst_n) begin
            old_pin = 1'b0;
            blinks  = 0;
        end else if (outputs[0] != old_pin) begin
            old_pin = outputs[0];
            blinks  = blinks + 1;
        end

    // ---- The five programs -----------------------------------------------------------------------
    int length = 0;
    int index = 0;

    initial begin
        // ---- 1: every instruction ----
        compare = 1'b1;
        start($fopen("../../../sw/images/selftest.hex", "r"), BIT_SIM);
        $display("selftest    %0d bytes, sum %h", size, sum);
        while (!ended && !failed) @(negedge clk);
        if (!failed) repeat (20) @(negedge clk);       // the last instruction may still be at work
        if (failed)
            $fatal(1, "FAIL: the processor did something else than the list, see the lines above");
        if (result !== 32'd0)
            $fatal(1, "FAIL: the self test says that its group %0d is wrong", result);
        if (checked === 13'd0 || checked !== u_trace.total)
            $fatal(1, "FAIL: the self test ended after %0d of %0d steps", checked, u_trace.total);
        if (clocks > 110 * int'(checked))
            $fatal(1, "FAIL: %0d clocks for %0d steps. Is the memory opened again for every word?",
                   clocks, checked);
        if (u_ram.resets != 1)
            $fatal(1, "FAIL: the RAM got the command FFh %0d times, not once", u_ram.resets);
        $display("            %0d steps were right, in %0d clocks", checked, clocks);
        compare = 1'b0;

        // ---- 2: the program for the real chip, at the real speed of the UART ----
        start($fopen("../../../sw/images/hello.hex", "r"), BIT_REAL);
        $display("hello       %0d bytes, sum %h", size, sum);
        wanted_text = {hello_text, "\015\n"};
        check_text;
        $display("            \"%s\" came at 115200 baud", hello_text);

        // ---- 3: every pad ----
        $dumpfile("mcu_chip.vcd");
        $dumpvars(0, mcu_chip_tb);
        start($fopen("../../../sw/images/pads_sim.hex", "r"), BIT_SIM);
        $display("pads        %0d bytes, sum %h", size, sum);
        wanted_text = "SBM1 OK\015\n";
        check_text;
        repeat (1000) @(negedge clk);
        check_outputs(8'b1110_0111, 8'b0000_1000);     // nothing is connected: the pulls decide
        pins_on = 8'b1111_0111;
        for (int i = 0; i < 8; i++)
            if (i != 3) begin
                pins = 8'd1 << i;
                repeat (1000) @(negedge clk);          // the outputs show the opposite
                check_outputs(~pins & 8'b1110_0111, pins | 8'b0000_1000);
            end
        $display("            the text was right, and every input reached its output");

        // ---- 4: a text and a blinking pad ----
        start($fopen("../../../sw/images/hello_sim.hex", "r"), BIT_SIM);
        $display("hello_sim   %0d bytes, sum %h", size, sum);
        wanted_text = {hello_text, "\015\n...."};        // one dot for every change of output 0
        check_text;
        if (blinks != 4)
            $fatal(1, "FAIL: output 0 changed %0d times, not 4 times", blinks);
        if (outputs !== 8'h00)
            $fatal(1, "FAIL: after 4 changes the outputs are %b, not 0", outputs);
        if (u_ram.writes != 0)
            $fatal(1, "FAIL: hello used the RAM, but it should work without one");
        $display("            the UART sent \"%s\", output 0 changed %0d times", hello_text, blinks);

        // ---- 5: three kinds of interrupts ----
        start($fopen("../../../sw/images/interrupts_sim.hex", "r"), BIT_SIM);
        $display("interrupts_sim  %0d bytes, sum %h", size, sum);
        wanted_text = "Ready\015\n";
        check_text;
        length  = wanted_text.len();
        pins    = 8'h00;
        pins_on = 8'h01;                               // a button at input 0
        repeat (4000) @(negedge clk);                  // the program switches its interrupts on
        for (int i = 0; i < 3; i++) begin
            pins[0] = 1'b1;
            if (i < 2) begin                           // first one after the other, then together
                repeat (10000) @(negedge clk);
                check_edges(i + 1);
            end
            u_uart.send(8'h61 + i[7:0]);               // a, b, c
            repeat (200) @(negedge clk);
            pins[0] = 1'b0;
            wait_sent(length + i + 1);
            index = length + i;
            if (u_uart.text[index[7:0]] !== 8'h61 + i[7:0])
                $fatal(1, "FAIL: byte %h came back as %h", 8'h61 + i[7:0],
                       u_uart.text[index[7:0]]);
            repeat (10000) @(negedge clk);
            check_edges(i + 1);
        end
        if (blinks < 4)
            $fatal(1, "FAIL: only %0d timer alarms", blinks);
        if (outputs[7] !== 1'b0 || ended !== 1'b0)
            $fatal(1, "FAIL: an interrupt changed a register of the main program");
        if (u_uart.count != length + 3)
            $fatal(1, "FAIL: the chip sent %0d bytes, not %0d", u_uart.count, length + 3);
        if (u_ram.writes == 0)
            $fatal(1, "FAIL: the program did not use its stack in the RAM");
        $display("            3 bytes came back, 3 edges were counted, %0d timer alarms", blinks);

        $display("MCU CHIP PASS");
        $finish;
    end
endmodule
`default_nettype wire
