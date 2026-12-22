// periph_tb: the bus, the pins, the UART, the timer and the reset, without the processor.
// SPDX-License-Identifier: Apache-2.0
//
// The bench reads and writes the registers as the processor would. The parts are connected as in
// the top of the chip. It moves its signals while the clock falls, half a clock away from the edge
// at which the flip-flops work.
`timescale 1ns/1ps
`default_nettype none

module periph_tb;
    localparam logic [31:0] GPIO_OUT     = 32'h0200_0000;
    localparam logic [31:0] GPIO_IN      = 32'h0200_0004;
    localparam logic [31:0] GPIO_RISE    = 32'h0200_0008;
    localparam logic [31:0] GPIO_IE      = 32'h0200_000C;
    localparam logic [31:0] UART_DATA    = 32'h0200_0010;
    localparam logic [31:0] UART_STATUS  = 32'h0200_0014;
    localparam logic [31:0] UART_DIV     = 32'h0200_0018;
    localparam logic [31:0] UART_IE      = 32'h0200_001C;
    localparam logic [31:0] TIME         = 32'h0200_0020;
    localparam logic [31:0] TIMECMP      = 32'h0200_0024;
    localparam logic [31:0] TIMER_STATUS = 32'h0200_0028;
    localparam logic [31:0] RAM_CMD      = 32'h0200_0030;
    localparam logic [31:0] ID           = 32'h0200_0034;

    logic clk = 1'b0;
    always #20 clk = ~clk;

    logic rst_pin = 1'b0;
    wire  rst_n;
    mcu_reset u_reset (.clk(clk), .rst_n_pin(rst_pin), .rst_n(rst_n));

    // ---- The bus, with the bench in place of the processor and of the memories -----------------
    logic        bus_valid = 1'b0;
    logic        bus_write = 1'b0;
    logic [1:0]  bus_size = 2'd2;
    logic        bus_instr = 1'b0;
    logic        bus_seq = 1'b0;
    logic [31:0] bus_addr = 32'd0;
    logic [31:0] bus_wdata = 32'd0;
    wire         bus_ready;
    wire  [31:0] bus_rdata;
    wire         spi_valid, spi_instr, spi_seq, spi_ram, spi_write, spi_cmd;
    wire  [1:0]  spi_size;
    wire  [23:0] spi_addr;
    wire  [31:0] spi_wdata;
    logic        spi_ready = 1'b0;
    wire  [1:0]  per_reg;
    wire         per_write, gpio_sel, uart_sel, timer_sel;
    wire  [31:0] per_wdata, gpio_rdata, uart_rdata, timer_rdata;

    mcu_bus u_bus (
        .bus_valid(bus_valid), .bus_instr(bus_instr), .bus_seq(bus_seq), .bus_write(bus_write),
        .bus_size(bus_size), .bus_addr(bus_addr), .bus_wdata(bus_wdata),
        .bus_ready(bus_ready), .bus_rdata(bus_rdata),
        .spi_valid(spi_valid), .spi_instr(spi_instr), .spi_seq(spi_seq), .spi_ram(spi_ram),
        .spi_write(spi_write), .spi_cmd(spi_cmd), .spi_size(spi_size), .spi_addr(spi_addr),
        .spi_wdata(spi_wdata), .spi_ready(spi_ready), .spi_rdata(32'h89AB_CDEF),
        .per_reg(per_reg), .per_write(per_write), .per_wdata(per_wdata),
        .gpio_sel(gpio_sel), .uart_sel(uart_sel), .timer_sel(timer_sel),
        .gpio_rdata(gpio_rdata), .uart_rdata(uart_rdata), .timer_rdata(timer_rdata));

    // ---- The peripherals and the pins ----------------------------------------------------------
    logic [7:0] pins = 8'h00;              // bit 3 is not used, the UART line is there
    logic       line = 1'b1;
    wire        probe_line;
    wire  [7:0] ui_in = {pins[7:4], line & probe_line, pins[2:0]};
    wire  [7:0] pins_in, pins_out;
    wire        irq_gpio, irq_uart, irq_timer, txd;

    mcu_sync #(.WIDTH(8), .RESET_VALUE(8'h08)) u_sync (
        .clk(clk), .rst_n(rst_n), .d(ui_in), .q(pins_in));
    mcu_gpio u_gpio (
        .clk(clk), .rst_n(rst_n), .sel(gpio_sel), .write(per_write), .reg_no(per_reg),
        .wdata(per_wdata[7:0]), .rdata(gpio_rdata), .irq(irq_gpio),
        .pins_in(pins_in), .pins_out(pins_out));
    mcu_uart u_uart (
        .clk(clk), .rst_n(rst_n), .sel(uart_sel), .write(per_write), .reg_no(per_reg),
        .wdata(per_wdata[11:0]), .rdata(uart_rdata), .irq(irq_uart), .rxd(pins_in[3]), .txd(txd));
    mcu_timer u_timer (
        .clk(clk), .rst_n(rst_n), .sel(timer_sel), .write(per_write), .reg_no(per_reg),
        .wdata(per_wdata), .rdata(timer_rdata), .irq(irq_timer));
    uart_probe #(.BIT_NS(640)) u_probe (.rst_n(rst_n), .rxd(txd), .txd(probe_line));

    // ---- Helpers -------------------------------------------------------------------------------
    int          checks = 0;
    logic [31:0] answer = 32'd0;
    logic [23:0] spi_place = 24'd0;         // the address that the memories got

    task automatic check(input logic good, input int number);
        checks = checks + 1;
        if (good !== 1'b1)                 // an unknown value is wrong, too
            $fatal(1, "FAIL: periph_tb: check %0d is wrong, the last answer was %h", number,
                   answer);
    endtask

    // One access. It starts and ends while the clock falls and takes one clock.
    task automatic access(input logic write, input logic [1:0] size, input logic [31:0] addr,
                          input logic [31:0] data);
        bus_valid = 1'b1;
        bus_write = write;
        bus_size  = size;
        bus_addr  = addr;
        bus_wdata = data;
        #10;
        answer = bus_rdata;
        if (bus_ready !== 1'b1) $fatal(1, "FAIL: periph_tb: no answer from address %h", addr);
        @(negedge clk);
        bus_valid = 1'b0;
    endtask
    task automatic store(input logic [31:0] addr, input logic [31:0] data);
        access(1'b1, 2'd2, addr, data);
    endtask
    task automatic check_read(input logic [31:0] addr, input logic [31:0] wanted, input int number);
        access(1'b0, 2'd2, addr, 32'hFFFF_FFFF);       // a read must not use the write data
        check(answer == wanted, number);
    endtask

    // Who gets a request? wanted: memories, command, RAM, pins, UART, timer, answered at once.
    // The request is gone again before the clock rises, so nothing happens in the registers.
    task automatic check_decode(input logic write, input logic [31:0] addr,
                                input logic [6:0] wanted, input int number);
        @(negedge clk);
        bus_valid = 1'b1;
        bus_write = write;
        bus_size  = 2'd2;
        bus_addr  = addr;
        #10;
        answer    = addr;
        spi_place = spi_addr;
        check({spi_valid, spi_cmd, spi_valid & spi_ram, gpio_sel, uart_sel, timer_sel, bus_ready}
              == wanted, number);
        bus_valid = 1'b0;
        @(negedge clk);
    endtask

    // A byte on the line to the chip, with any speed, with or without a stop bit.
    task automatic send(input logic [7:0] letter, input int bit_ns, input logic stop);
        line = 1'b0;
        #(bit_ns);
        for (int i = 0; i < 8; i++) begin
            line = letter[i[2:0]];
            #(bit_ns);
        end
        line = stop;
        #(bit_ns);
        line = 1'b1;
        @(negedge clk);
    endtask

    // The same with 16 clocks per bit, and the program reads UART_DATA in clock number "when".
    task automatic send_and_read(input logic [7:0] letter, input int when);
        logic [9:0] frame;
        frame = {1'b1, letter, 1'b0};
        for (int i = 0; i < 160; i++) begin
            line = frame[i[7:4]];
            if (i == when) access(1'b0, 2'd2, UART_DATA, 32'd0);
            else           @(negedge clk);
        end
    endtask

    logic [31:0] now = 32'd0;
    logic [9:0]  bits_out = 10'd0;

    initial begin
        // ---- Reset: two clocks behind the pin, in both directions ----
        repeat (4) @(negedge clk);
        check(!rst_n, 1);
        rst_pin = 1'b1;
        @(negedge clk);
        check(!rst_n, 2);
        @(negedge clk);
        check(rst_n, 3);
        check_read(GPIO_OUT, 32'd0, 4);
        check_read(GPIO_IN, 32'h0000_0008, 5);         // the UART line rests at 1
        check_read(GPIO_RISE, 32'd0, 6);
        check_read(GPIO_IE, 32'd0, 7);
        check_read(UART_STATUS, 32'h0000_0001, 8);
        check_read(UART_DIV, 32'd217, 9);              // 115200 baud at 25 MHz
        check_read(UART_IE, 32'd0, 10);
        check_read(TIMECMP, 32'hFFFF_FFFF, 11);
        check_read(TIMER_STATUS, 32'd0, 12);
        check(txd && pins_out == 8'h00 && !irq_gpio && !irq_uart && !irq_timer, 13);

        // ---- The bus: every area ----
        check_decode(1'b0, 32'h0000_0000, 7'b1_0_0_000_0, 20);
        check_decode(1'b0, 32'h00FF_FFFC, 7'b1_0_0_000_0, 21);
        check(spi_place == 24'hFFFFFC, 22);
        check_decode(1'b1, 32'h0000_0010, 7'b0_0_0_000_1, 23);      // a store to flash: nothing
        check_decode(1'b0, 32'h0100_0000, 7'b1_0_1_000_0, 24);
        check_decode(1'b1, 32'h0180_0010, 7'b1_0_1_000_0, 25);
        check(spi_place == 24'h000010, 26);                         // the RAM has 8 MB
        check_decode(1'b0, GPIO_OUT,      7'b0_0_0_100_1, 27);
        check_decode(1'b1, UART_IE,       7'b0_0_0_010_1, 28);
        check_decode(1'b0, TIMER_STATUS,  7'b0_0_0_001_1, 29);
        check_decode(1'b1, RAM_CMD,       7'b1_1_1_000_0, 30);
        check_decode(1'b0, RAM_CMD,       7'b0_0_0_000_1, 31);      // reading RAM_CMD gives 0
        check_decode(1'b1, ID,            7'b0_0_0_000_1, 32);
        check_decode(1'b1, 32'h0200_00FC, 7'b0_0_0_000_1, 33);      // SIM_EXIT: nothing
        check_decode(1'b0, 32'h0300_0000, 7'b0_0_0_000_1, 34);
        check_decode(1'b0, 32'hFFFF_FFFC, 7'b0_0_0_000_1, 35);
        check_read(ID, 32'h5342_4D31, 36);
        check_read(RAM_CMD, 32'd0, 37);
        check_read(32'h0300_0000, 32'd0, 38);
        check_read(32'h0200_00FC, 32'd0, 39);
        // The unused upper bits are 0, whatever the memory block shows there.
        spi_ready = 1'b1;
        access(1'b0, 2'd2, 32'h0000_0000, 32'd0);
        check(answer == 32'h89AB_CDEF, 40);
        access(1'b0, 2'd1, 32'h0000_0000, 32'd0);
        check(answer == 32'h0000_CDEF, 41);
        access(1'b0, 2'd0, 32'h0100_0000, 32'd0);
        check(answer == 32'h0000_00EF, 42);
        access(1'b0, 2'd0, ID, 32'd0);
        check(answer == 32'h0000_0031, 43);
        spi_ready = 1'b0;
        // These signals go straight on to the memory block.
        for (int i = 0; i < 64; i++) begin
            {bus_instr, bus_seq, bus_write, bus_size} = i[4:0];
            bus_wdata = {i[7:0], 24'h12_3456} ^ {32{i[5]}};
            #1;
            check({spi_instr, spi_seq, spi_write, spi_size} == i[4:0]
                  && spi_wdata == bus_wdata, 44);
        end
        {bus_instr, bus_seq} = 2'b00;
        @(negedge clk);
        @(negedge clk);

        // ---- Pins ----
        store(GPIO_OUT, 32'hFFFF_FFFF);
        check(pins_out == 8'hEF, 50);                  // bit 4 belongs to the UART
        check_read(GPIO_OUT, 32'h0000_00EF, 51);
        store(GPIO_OUT, 32'h0000_0081);
        check(pins_out == 8'h81, 52);
        store(GPIO_IE, 32'hFFFF_FFFF);
        check_read(GPIO_IE, 32'h0000_00F7, 53);        // bit 3 is the UART line
        store(GPIO_IE, 32'h0000_0001);
        pins = 8'hF7;
        @(negedge clk);
        check(pins_in == 8'h08, 54);
        @(negedge clk);
        check(pins_in == 8'hFF, 55);                   // two clocks later
        check(!irq_gpio, 56);
        @(negedge clk);
        check(irq_gpio, 57);
        check_read(GPIO_IN, 32'h0000_00FF, 58);
        check_read(GPIO_RISE, 32'h0000_00F7, 59);
        store(GPIO_RISE, 32'h0000_00F1);               // clears only these bits
        check(!irq_gpio, 60);
        check_read(GPIO_RISE, 32'h0000_0006, 61);
        pins = 8'h00;
        repeat (4) @(negedge clk);
        check_read(GPIO_RISE, 32'h0000_0006, 62);      // going down counts nothing
        pins = 8'h01;
        @(negedge clk);
        @(negedge clk);
        store(GPIO_RISE, 32'h0000_00FF);               // clear in the clock in which pin 0 rises
        check_read(GPIO_RISE, 32'h0000_0001, 63);      // the new edge is not lost
        store(GPIO_IE, 32'h0000_0002);
        check(!irq_gpio, 64);                          // pin 0 may no longer interrupt
        store(GPIO_RISE, 32'h0000_0001);
        check_read(GPIO_RISE, 32'd0, 65);

        // ---- Timer ----
        access(1'b0, 2'd2, TIME, 32'd0);
        now = answer;
        repeat (99) @(negedge clk);
        check_read(TIME, now + 32'd100, 70);
        now = answer;
        store(TIMECMP, now + 32'd10);
        repeat (8) @(negedge clk);
        check(!irq_timer, 71);
        @(negedge clk);
        check(irq_timer, 72);                          // TIME was equal one clock ago
        check_read(TIMER_STATUS, 32'h0000_0001, 73);
        check_read(TIMECMP, now + 32'd10, 74);
        repeat (20) @(negedge clk);
        check(irq_timer, 75);                          // it stays until TIMECMP is written
        store(TIMECMP, now);                           // a time that is over: no alarm
        check(!irq_timer, 76);
        repeat (20) @(negedge clk);
        check(!irq_timer, 77);
        access(1'b0, 2'd2, TIME, 32'd0);
        now = answer;
        store(TIMECMP, now + 32'd4);
        repeat (2) @(negedge clk);
        store(TIMECMP, 32'hFFFF_FFFF);                 // written in the clock of the alarm
        repeat (3) @(negedge clk);
        check(!irq_timer, 78);
        store(TIME, 32'd0);                            // TIME cannot be written
        access(1'b0, 2'd2, TIME, 32'd0);
        check(answer > now, 79);

        // ---- UART, sending: 10 bits of exactly 16 clocks ----
        store(UART_DIV, 32'hFFFF_F010);
        check_read(UART_DIV, 32'h0000_0010, 80);
        store(UART_DATA, 32'hFFFF_FFC5);
        bits_out = {1'b1, 8'hC5, 1'b0};
        for (int i = 0; i < 159; i++) begin
            check(txd == bits_out[i[7:4]], 81);
            @(negedge clk);
        end
        check(txd, 82);
        check_read(UART_STATUS, 32'd0, 83);            // the last clock of the stop bit
        check_read(UART_STATUS, 32'h0000_0001, 84);    // ready again
        store(UART_DATA, 32'h0000_0041);
        store(UART_DATA, 32'h0000_0042);               // ignored, the first one is still going
        repeat (200) @(negedge clk);
        check(u_probe.count == 2 && u_probe.text[0] == 8'hC5 && u_probe.text[1] == 8'h41, 85);

        // ---- UART, receiving ----
        u_probe.send(8'hC5);
        @(negedge clk);
        check(!irq_uart, 90);                          // not switched on yet
        store(UART_IE, 32'h0000_0001);
        check_read(UART_IE, 32'h0000_0001, 91);
        check(irq_uart, 92);
        check_read(UART_STATUS, 32'h0000_0003, 93);
        check_read(UART_DATA, 32'h0000_00C5, 94);      // reading it frees the place
        check(!irq_uart, 95);
        check_read(UART_STATUS, 32'h0000_0001, 96);
        send(8'h3A, 621, 1'b1);                        // 3 percent too fast
        check_read(UART_DATA, 32'h0000_003A, 97);
        send(8'hA3, 659, 1'b1);                        // 3 percent too slow
        check_read(UART_DATA, 32'h0000_00A3, 98);
        send(8'h11, 640, 1'b1);
        send(8'h22, 640, 1'b1);                        // nobody has read the first one
        check_read(UART_STATUS, 32'h0000_0007, 99);
        store(UART_STATUS, 32'h0000_0003);             // only a 1 in bit 2 clears the bit
        check_read(UART_STATUS, 32'h0000_0007, 100);
        check_read(UART_DATA, 32'h0000_0022, 101);
        store(UART_STATUS, 32'h0000_0004);
        check_read(UART_STATUS, 32'h0000_0001, 102);
        line = 1'b0;                                   // a short pulse is no start bit
        repeat (5) @(negedge clk);
        line = 1'b1;
        repeat (200) @(negedge clk);
        check_read(UART_STATUS, 32'h0000_0001, 103);
        send(8'h77, 640, 1'b0);                        // without a stop bit: dropped
        repeat (200) @(negedge clk);
        check_read(UART_STATUS, 32'h0000_0001, 104);

        // A program that reads just when the next byte arrives: whatever the moment, it either
        // gets the old byte and then the new one, or the chip says that a byte was lost.
        for (int i = 140; i < 160; i++) begin
            send_and_read(8'h55, -1);
            send_and_read(8'hAA, i);
            if (answer == 32'h0000_0055) begin
                repeat (20) @(negedge clk);
                check_read(UART_STATUS, 32'h0000_0003, 110);
                check_read(UART_DATA, 32'h0000_00AA, 111);
            end else begin
                check(answer == 32'h0000_00AA, 112);
                check_read(UART_STATUS, 32'h0000_0005, 113);
                store(UART_STATUS, 32'h0000_0004);
            end
            check_read(UART_STATUS, 32'h0000_0001, 114);
        end

        // ---- Reset again ----
        rst_pin = 1'b0;
        @(negedge clk);
        check(rst_n, 120);
        @(negedge clk);
        check(!rst_n && pins_out == 8'h00, 121);

        $display("PASS: periph_tb: %0d checks were right.", checks);
        $finish;
    end
endmodule
`default_nettype wire
