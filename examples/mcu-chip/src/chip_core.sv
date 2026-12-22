// chip_core: the microcontroller between the pads of its own chip.
// SPDX-License-Identifier: Apache-2.0
//
// The build puts this module into a ring of pads. A pad is the place where a wire of the package
// touches the chip. Every pad cell (gf180mcu_fd_io) also holds the strong output driver, the input
// buffer and the diodes that lead a spark from a finger away from the thin transistors (ESD).
//
//   input_PAD[0]       UART receive (pull-up: the line rests at 1)
//   input_PAD[1]       SPI data from the memories (pull-up)
//   input_PAD[3:2]     not used (pull-down)
//   bidir_PAD[7:0]     outputs of the program (pull-down); pad 4 is not used
//   bidir_PAD[8]       UART send (pull-up)
//   bidir_PAD[9]       select of the program memory, 0 = selected (pull-up)
//   bidir_PAD[10]      select of the RAM, 0 = selected (pull-up)
//   bidir_PAD[11]      SPI clock (pull-down)
//   bidir_PAD[12]      SPI data to the memories (pull-down)
//   bidir_PAD[20:13]   inputs of the program (pull-down); number 3 is the UART, so pad 16 is not used
//   the other pads     not used: driver and input off, pull-down on
//
// Four rules hold for every pad, and tb/mcu_chip_tb.sv checks them all the time:
//   1  While the reset pin is 0 no pad drives, even without a clock. The board can then write the
//      program memory over the same wires, and nothing on the board is pushed by a chip that does
//      not know yet what it wants.
//   2  No pad floats. If neither the chip nor the board drives it, a weak resistor in the pad
//      (a pull, 80 to 210 kOhm) holds it. The pulls keep both memories unselected.
//   3  No pad has pull-up and pull-down together.
//   4  Driver and input of a pad are never on together: the pad library does not allow it.
//
// The pulls stay on while a pad drives. The driver is far stronger, so this only costs a little
// current (at most 5.5 V / 80 kOhm = 69 uA for a pad).
//
// Besides these there are pads for the clock, the reset and the power. The frame adds them. The
// clock pad and the reset pad have no pull: the board has to drive both of them at all times.
`default_nettype none

module chip_core #(
    parameter NUM_INPUT_PADS  = 4,
    parameter NUM_BIDIR_PADS  = 38,
    parameter NUM_ANALOG_PADS = 4
    )(
    `ifdef USE_POWER_PINS
    inout  wire VDD,
    inout  wire VSS,
    `endif

    input  wire clk,
    input  wire rst_n,                           // 0 = reset

    input  wire [NUM_INPUT_PADS-1:0]  input_in,  // what the input pads see
    output wire [NUM_INPUT_PADS-1:0]  input_pu,  // 1 = weak resistor to 1
    output wire [NUM_INPUT_PADS-1:0]  input_pd,  // 1 = weak resistor to 0

    input  wire [NUM_BIDIR_PADS-1:0]  bidir_in,  // what the pads see
    output wire [NUM_BIDIR_PADS-1:0]  bidir_out, // what the pads drive
    output wire [NUM_BIDIR_PADS-1:0]  bidir_oe,  // 1 = the pad drives
    output wire [NUM_BIDIR_PADS-1:0]  bidir_cs,  // 1 = input that ignores small noise (Schmitt)
    output wire [NUM_BIDIR_PADS-1:0]  bidir_sl,  // 1 = slow, gentle edges
    output wire [NUM_BIDIR_PADS-1:0]  bidir_ie,  // 1 = the input works
    output wire [NUM_BIDIR_PADS-1:0]  bidir_pu,
    output wire [NUM_BIDIR_PADS-1:0]  bidir_pd,

    inout  wire [NUM_ANALOG_PADS-1:0] analog     // not used
);
    // ---- Reset and inputs in step with the clock -------------------------------------------------
    wire rst_q_n;
    mcu_reset u_reset (.clk(clk), .rst_n_pin(rst_n), .rst_n(rst_q_n));

    wire [7:0] pins_in;
    mcu_sync #(.WIDTH(8), .RESET_VALUE(8'h08)) u_sync (          // the UART line rests at 1
        .clk(clk), .rst_n(rst_q_n),
        .d({bidir_in[20:17], input_in[0], bidir_in[15:13]}), .q(pins_in));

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
        .flash_cs_n(flash_cs_n), .ram_cs_n(ram_cs_n), .sck(sck), .mosi(mosi), .miso(input_in[1]));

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

    // ---- The pads ------------------------------------------------------------------------------
    localparam int USED = 21;                    // bidir_PAD[20:0] have a job
    localparam int REST = NUM_BIDIR_PADS - USED;

    assign input_pu = {{(NUM_INPUT_PADS-2){1'b0}}, 2'b11};
    assign input_pd = {{(NUM_INPUT_PADS-2){1'b1}}, 2'b00};

    // 0 as soon as the reset pin is 0, and 1 two clocks after it went back to 1.
    wire run = rst_n & rst_q_n;

    // From left to right: not used, 8 inputs, 4 memory pads, UART, outputs 7 to 5, pad 4, 3 to 0.
    // The outputs to the memories have fast edges: the pad library gives a speed for these only.
    assign bidir_out = {{REST{1'b0}}, 8'h00, mosi, sck, ram_cs_n, flash_cs_n, txd, pins_out};
    assign bidir_oe  = {{REST{1'b0}}, 8'h00, {4{run}}, run,  {3{run}}, 1'b0, {4{run}}};
    assign bidir_ie  = {{REST{1'b0}}, 8'hF7, 4'b0000,  1'b0, 3'b000,   1'b0, 4'b0000};
    assign bidir_cs  = {{REST{1'b0}}, 8'hF7, 4'b0000,  1'b0, 3'b000,   1'b0, 4'b0000};
    assign bidir_pu  = {{REST{1'b0}}, 8'h00, 4'b0011,  1'b1, 3'b000,   1'b0, 4'b0000};
    assign bidir_pd  = {{REST{1'b1}}, 8'hFF, 4'b1100,  1'b0, 3'b111,   1'b1, 4'b1111};
    assign bidir_sl  = {{REST{1'b0}}, 8'h00, 4'b0000,  1'b1, 3'b111,   1'b0, 4'b1111};

    wire _unused = &{1'b0, input_in[NUM_INPUT_PADS-1:2], bidir_in[NUM_BIDIR_PADS-1:21],
                     bidir_in[16], bidir_in[12:0]};
endmodule
`default_nettype wire
