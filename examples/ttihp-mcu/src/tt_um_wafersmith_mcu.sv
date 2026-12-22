// tt_um_wafersmith_mcu: the top of the chip. It connects the parts with each other and the pins.
// SPDX-License-Identifier: Apache-2.0
//
// A small RISC-V microcontroller in a Tiny Tapeout tile. The program is in a flash chip, the data
// are in a RAM chip. Both are on the QSPI Pmod, a small board for the uio pins.
//
//   ui_in[3]   UART receive; the other ui_in pins are inputs for the program
//   uo_out[4]  UART send; the other uo_out pins are outputs of the program
//   uio[0]     flash select (0 = selected)    uio[4], uio[5]  always 1 (no write protect, no hold)
//   uio[1]     SPI data to the memories       uio[6]          RAM select (0 = selected)
//   uio[2]     SPI data from the memories     uio[7]          second RAM: never selected
//   uio[3]     SPI clock
`default_nettype none

module tt_um_wafersmith_mcu (
    input  wire  [7:0] ui_in,
    output logic [7:0] uo_out,
    input  wire  [7:0] uio_in,
    output logic [7:0] uio_out,
    output logic [7:0] uio_oe,        // 1 = the chip drives this uio pin
    input  wire        ena,
    input  wire        clk,
    input  wire        rst_n
);
    wire rst_q_n;                     // the reset in step with the clock
    mcu_reset u_reset (.clk(clk), .rst_n_pin(rst_n), .rst_n(rst_q_n));

    wire [7:0] pins_in;
    mcu_sync #(.WIDTH(8), .RESET_VALUE(8'h08)) u_sync (        // the UART line rests at 1
        .clk(clk), .rst_n(rst_q_n), .d(ui_in), .q(pins_in));

    // ---- Processor and bus ---------------------------------------------------------------------
    wire        bus_valid, bus_instr, bus_seq, bus_write, bus_ready;
    wire [1:0]  bus_size;
    wire [31:0] bus_addr, bus_wdata, bus_rdata;
    wire        irq_timer, irq_uart, irq_gpio;

    mcu_core u_core (
        .clk(clk), .rst_n(rst_q_n),
        .bus_valid(bus_valid), .bus_instr(bus_instr), .bus_seq(bus_seq), .bus_write(bus_write),
        .bus_size(bus_size), .bus_addr(bus_addr), .bus_wdata(bus_wdata),
        .bus_ready(bus_ready), .bus_rdata(bus_rdata),
        .irq_timer(irq_timer), .irq_ext(irq_uart | irq_gpio));

    wire        spi_valid, spi_instr, spi_seq, spi_ram, spi_write, spi_cmd, spi_ready;
    wire [1:0]  spi_size;
    wire [23:0] spi_addr;
    wire [31:0] spi_wdata, spi_rdata;
    wire [1:0]  per_reg;
    wire        per_write, gpio_sel, uart_sel, timer_sel;
    wire [31:0] per_wdata, gpio_rdata, uart_rdata, timer_rdata;

    mcu_bus u_bus (
        .bus_valid(bus_valid), .bus_instr(bus_instr), .bus_seq(bus_seq), .bus_write(bus_write),
        .bus_size(bus_size), .bus_addr(bus_addr), .bus_wdata(bus_wdata),
        .bus_ready(bus_ready), .bus_rdata(bus_rdata),
        .spi_valid(spi_valid), .spi_instr(spi_instr), .spi_seq(spi_seq), .spi_ram(spi_ram),
        .spi_write(spi_write), .spi_cmd(spi_cmd), .spi_size(spi_size), .spi_addr(spi_addr),
        .spi_wdata(spi_wdata), .spi_ready(spi_ready), .spi_rdata(spi_rdata),
        .per_reg(per_reg), .per_write(per_write), .per_wdata(per_wdata),
        .gpio_sel(gpio_sel), .uart_sel(uart_sel), .timer_sel(timer_sel),
        .gpio_rdata(gpio_rdata), .uart_rdata(uart_rdata), .timer_rdata(timer_rdata));

    // ---- Memories and peripherals --------------------------------------------------------------
    wire flash_cs_n, ram_cs_n, sck, mosi;
    mcu_spi u_spi (
        .clk(clk), .rst_n(rst_q_n),
        .req_valid(spi_valid), .req_instr(spi_instr), .req_seq(spi_seq), .req_ram(spi_ram),
        .req_write(spi_write), .req_cmd(spi_cmd), .req_size(spi_size), .req_addr(spi_addr),
        .req_wdata(spi_wdata), .req_ready(spi_ready), .req_rdata(spi_rdata),
        .flash_cs_n(flash_cs_n), .ram_cs_n(ram_cs_n), .sck(sck), .mosi(mosi), .miso(uio_in[2]));

    wire txd;
    mcu_uart u_uart (
        .clk(clk), .rst_n(rst_q_n), .sel(uart_sel), .write(per_write), .reg_no(per_reg),
        .wdata(per_wdata[11:0]), .rdata(uart_rdata), .irq(irq_uart),
        .rxd(pins_in[3]), .txd(txd));

    mcu_timer u_timer (
        .clk(clk), .rst_n(rst_q_n), .sel(timer_sel), .write(per_write), .reg_no(per_reg),
        .wdata(per_wdata), .rdata(timer_rdata), .irq(irq_timer));

    wire [7:0] pins_out;
    mcu_gpio u_gpio (
        .clk(clk), .rst_n(rst_q_n), .sel(gpio_sel), .write(per_write), .reg_no(per_reg),
        .wdata(per_wdata[7:0]), .rdata(gpio_rdata), .irq(irq_gpio),
        .pins_in(pins_in), .pins_out(pins_out));

    // ---- Pins ----------------------------------------------------------------------------------
    assign uo_out  = {pins_out[7:5], txd, pins_out[3:0]};
    assign uio_out = {1'b1, ram_cs_n, 2'b11, sck, 1'b0, mosi, flash_cs_n};

    // While the reset pin is 0 the chip lets go of all uio pins, even without a clock. Then the
    // board can write the flash over the same wires.
    assign uio_oe  = 8'b1111_1011 & {8{rst_n & rst_q_n}};

    wire _unused = &{1'b0, ena, uio_in[7:3], uio_in[1:0], pins_out[4]};
endmodule
`default_nettype wire
