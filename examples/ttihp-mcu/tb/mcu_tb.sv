// mcu_tb: the whole chip with a flash chip, a RAM chip and a computer at the UART.
// SPDX-License-Identifier: Apache-2.0
//
// It runs three programs, one after the other:
//   1  selftest    every instruction. Each step is compared with the list in selftest.trace
//   2  hello       a text on the UART, and a blinking pin. The waveform file starts here
//   3  interrupts  bytes to the UART, edges at a pin and the timer, all at the same time
//
// Any mistake stops the simulation with a line that contains the word FAIL.
// The programs come from sw/images/. They are not part of the chip.
`timescale 1ns/1ps
`default_nettype none

module mcu_tb;
    // What the program "hello" has to send. Change it together with the text in sw/hello.s.
    string hello_text = "Hello from my chip!";

    localparam int CLOCK_NS = 40;              // 25 MHz
    localparam int LIMIT    = 400000;          // no program needs so many clocks

    // ---- The chip ------------------------------------------------------------------------------
    logic       clk = 1'b0;
    logic       rst_n = 1'b0;
    logic [7:0] pins = 8'h00;                  // what the bench puts on ui_in; bit 3 is the UART
    wire        to_chip;                       // the UART line to the chip
    wire        miso;
    wire  [7:0] uo_out, uio_out, uio_oe;

    always #(CLOCK_NS / 2) clk = ~clk;

    // A pin that the chip does not drive is pulled to 1 by the board.
    wire  [7:0] uio = (uio_out & uio_oe) | ~uio_oe;

    tt_um_wafersmith_mcu dut (
        .ui_in({pins[7:4], to_chip, pins[2:0]}), .uo_out(uo_out),
        .uio_in({uio[7:3], miso, uio[1:0]}), .uio_out(uio_out), .uio_oe(uio_oe),
        .ena(1'b1), .clk(clk), .rst_n(rst_n));

    // ---- The board -----------------------------------------------------------------------------
    wire flash_miso, flash_sending, ram_miso, ram_sending;
    assign miso = flash_sending ? flash_miso : (ram_sending ? ram_miso : 1'b1);

    spi_flash_model u_flash (
        .rst_n(rst_n), .cs_n(uio[0]), .sck(uio[3]), .mosi(uio[1]),
        .miso(flash_miso), .sending(flash_sending),
        .wp_n(uio[4]), .hold_n(uio[5]), .other_cs_n(uio[6]));

    spi_ram_model u_ram (
        .rst_n(rst_n), .cs_n(uio[6]), .sck(uio[3]), .mosi(uio[1]),
        .miso(ram_miso), .sending(ram_sending));

    uart_probe #(.BIT_NS(16 * CLOCK_NS)) u_uart (
        .rst_n(rst_n), .rxd(uo_out[4]), .txd(to_chip));

    // ---- What the processor does ---------------------------------------------------------------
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

    int clocks = 0;                            // since the last reset
    always @(negedge clk)
        if (!rst_n) clocks = 0;
        else begin
            clocks = clocks + 1;
            if (clocks > LIMIT) begin
                show_sent;
                $fatal(1, "FAIL: after %0d clocks the program is not where it should be", LIMIT);
            end
            if (uio[7] !== 1'b1 || uio_oe[2] !== 1'b0)
                $fatal(1, "FAIL: uio[7] has to stay 1, and uio[2] has to stay an input");
        end

    // ---- Helpers -------------------------------------------------------------------------------
    int file = 0;

    // Put the open file into the flash and start the chip. The reset is longer than one byte on
    // the UART, so that nothing of the program before is left on the line.
    task automatic start;
        if (file == 0)
            $fatal(1, "FAIL: a program is missing in sw/images. Build it with sw/asm.py");
        rst_n = 1'b0;
        pins  = 8'h00;
        #1;
        if (uio_oe !== 8'h00)
            $fatal(1, "FAIL: in reset the chip still drives uio pins: uio_oe is %b", uio_oe);
        u_flash.load(file);
        $fclose(file);
        repeat (200) @(negedge clk);
        if (uio_oe !== 8'h00)
            $fatal(1, "FAIL: in reset the chip still drives uio pins: uio_oe is %b", uio_oe);
        rst_n = 1'b1;
        repeat (3) @(negedge clk);
        if (uio_oe !== 8'hFB)
            $fatal(1, "FAIL: uio_oe is %b after the reset, not 11111011", uio_oe);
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

    task automatic check_edges(input int wanted);
        if ({29'd0, uo_out[3:1]} !== wanted)
            $fatal(1, "FAIL: after %0d edges at ui[0] the count at uo[3:1] is %0d", wanted,
                   uo_out[3:1]);
    endtask

    // Count how often uo[0] changes.
    logic old_pin = 1'b0;
    int   blinks = 0;
    always @(negedge clk)
        if (!rst_n) begin
            old_pin = 1'b0;
            blinks  = 0;
        end else if (uo_out[0] != old_pin) begin
            old_pin = uo_out[0];
            blinks  = blinks + 1;
        end

    // ---- The three programs --------------------------------------------------------------------
    int length = 0;
    int place = 0;

    initial begin
        // ---- 1: every instruction ----
        file    = $fopen("../../../sw/images/selftest.hex", "r");
        compare = 1'b1;
        start;
        $display("selftest    %0d bytes, sum %h", u_flash.size, u_flash.sum);
        while (!ended && !failed) @(negedge clk);
        if (!failed) repeat (20) @(negedge clk);       // the last instruction may still be at work
        if (failed)
            $fatal(1, "FAIL: the processor did something else than the list, see the lines above");
        if (result !== 32'd0)
            $fatal(1, "FAIL: the self test says that its group %0d is wrong", result);
        if (checked === 13'd0 || checked !== u_trace.total)
            $fatal(1, "FAIL: the self test ended after %0d of %0d steps", checked, u_trace.total);
        if (clocks > 110 * int'(checked))
            $fatal(1, "FAIL: %0d clocks for %0d steps. Is the flash opened again for every word?",
                   clocks, checked);
        $display("            %0d instructions were right, in %0d clocks", checked, clocks);
        compare = 1'b0;

        // ---- 2: a text and a blinking pin ----
        $dumpfile("mcu.vcd");
        $dumpvars(0, mcu_tb);
        file = $fopen("../../../sw/images/hello_sim.hex", "r");
        start;
        $display("hello_sim   %0d bytes, sum %h", u_flash.size, u_flash.sum);
        wanted_text = {hello_text, "\015\n"};
        check_text;
        length = wanted_text.len();
        wanted_text = {hello_text, "\015\n...."};        // one dot for every change of uo[0]
        check_text;
        if (blinks != 4)
            $fatal(1, "FAIL: uo[0] changed %0d times, not 4 times", blinks);
        if ((uo_out & 8'hEF) !== 8'h00)
            $fatal(1, "FAIL: after 4 changes the output pins are %b, not 0", uo_out);
        $display("            the UART sent \"%s\", uo[0] changed %0d times", hello_text, blinks);

        // ---- 3: three kinds of interrupts ----
        file = $fopen("../../../sw/images/interrupts_sim.hex", "r");
        start;
        $display("interrupts_sim  %0d bytes, sum %h", u_flash.size, u_flash.sum);
        wanted_text = "Ready\015\n";
        check_text;
        length = wanted_text.len();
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
            place = length + i;
            if (u_uart.text[place[7:0]] !== 8'h61 + i[7:0])
                $fatal(1, "FAIL: byte %h came back as %h", 8'h61 + i[7:0],
                       u_uart.text[place[7:0]]);
            repeat (10000) @(negedge clk);
            check_edges(i + 1);
        end
        if (blinks < 4)
            $fatal(1, "FAIL: only %0d timer alarms", blinks);
        if (uo_out[7] !== 1'b0 || ended !== 1'b0)
            $fatal(1, "FAIL: an interrupt changed a register of the main program");
        if (u_uart.count != length + 3)
            $fatal(1, "FAIL: the chip sent %0d bytes, not %0d", u_uart.count, length + 3);
        if (u_ram.writes == 0)
            $fatal(1, "FAIL: the program did not use its stack in the RAM");
        $display("            3 bytes came back, 3 edges were counted, %0d timer alarms", blinks);

        $display("MCU PASS");
        $finish;
    end
endmodule
`default_nettype wire
