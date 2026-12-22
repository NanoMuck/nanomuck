// mcu_bus: looks at the address of a request and passes it to the memories or to a peripheral.
// SPDX-License-Identifier: Apache-2.0
//
//   address bits 31:24   00 flash, 01 RAM (both through mcu_spi), 02 peripherals, the rest: nothing
//   address bits 7:4     the peripheral: 0 pins, 1 UART, 2 timer, 3 RAM_CMD and ID
//   address bits 3:2     the register in it
//
// Peripherals, stores to flash and empty addresses are answered in the same clock. A request to
// the memories waits for mcu_spi. There is no register in this file.
`default_nettype none

module mcu_bus (
    // from and to the processor
    input  wire         bus_valid,
    input  wire         bus_instr,
    input  wire         bus_seq,
    input  wire         bus_write,
    input  wire  [1:0]  bus_size,     // 0 byte, 1 half word, 2 word
    input  wire  [31:0] bus_addr,
    input  wire  [31:0] bus_wdata,
    output logic        bus_ready,
    output logic [31:0] bus_rdata,    // value in the low bits, the unused upper bits are 0
    // to and from the memories
    output logic        spi_valid,
    output logic        spi_instr,
    output logic        spi_seq,
    output logic        spi_ram,      // 1 RAM, 0 flash
    output logic        spi_write,
    output logic        spi_cmd,      // send only the byte spi_wdata[7:0] to the RAM chip
    output logic [1:0]  spi_size,
    output logic [23:0] spi_addr,
    output logic [31:0] spi_wdata,
    input  wire         spi_ready,
    input  wire  [31:0] spi_rdata,    // the unused upper bits can be anything
    // to and from the peripherals
    output logic [1:0]  per_reg,
    output logic        per_write,
    output logic [31:0] per_wdata,
    output logic        gpio_sel,
    output logic        uart_sel,
    output logic        timer_sel,
    input  wire  [31:0] gpio_rdata,
    input  wire  [31:0] uart_rdata,
    input  wire  [31:0] timer_rdata
);
    wire is_flash = bus_valid & (bus_addr[31:24] == 8'h00);
    wire is_ram   = bus_valid & (bus_addr[31:24] == 8'h01);
    wire is_per   = bus_valid & (bus_addr[31:24] == 8'h02);
    wire is_cmd   = is_per & (bus_addr[7:2] == 6'h0C) & bus_write;       // RAM_CMD, offset 30
    wire is_id    = is_per & (bus_addr[7:2] == 6'h0D);                   // ID, offset 34

    assign spi_valid = (is_flash & ~bus_write) | is_ram | is_cmd;
    assign spi_instr = bus_instr;
    assign spi_seq   = bus_seq;
    assign spi_ram   = ~is_flash;
    assign spi_write = bus_write;
    assign spi_cmd   = is_cmd;
    assign spi_size  = bus_size;
    assign spi_addr  = {bus_addr[23] & is_flash, bus_addr[22:0]};        // the RAM has 8 MB
    assign spi_wdata = bus_wdata;

    assign per_reg   = bus_addr[3:2];
    assign per_write = bus_write;
    assign per_wdata = bus_wdata;
    assign gpio_sel  = is_per & (bus_addr[7:4] == 4'h0);
    assign uart_sel  = is_per & (bus_addr[7:4] == 4'h1);
    assign timer_sel = is_per & (bus_addr[7:4] == 4'h2);

    assign bus_ready = spi_valid ? spi_ready : bus_valid;

    // Only one of these is selected. Without any the answer is 0.
    wire [31:0] answer = ({32{spi_valid}} & spi_rdata)
                       | ({32{gpio_sel}}  & gpio_rdata)
                       | ({32{uart_sel}}  & uart_rdata)
                       | ({32{timer_sel}} & timer_rdata)
                       | ({32{is_id}}     & 32'h5342_4D31);              // "SBM1"
    assign bus_rdata = answer & {{16{bus_size[1]}}, {8{bus_size != 2'd0}}, 8'hFF};
endmodule
`default_nettype wire
