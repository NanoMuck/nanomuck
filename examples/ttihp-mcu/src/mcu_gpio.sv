// mcu_gpio: the input and output pins of the program.
// SPDX-License-Identifier: Apache-2.0
//
//   register 0  GPIO_OUT   the output pins; bit 4 belongs to the UART and stays 0
//   register 1  GPIO_IN    the input pins; bit 3 is the UART line
//   register 2  GPIO_RISE  1 = this pin went from 0 to 1; writing a 1 clears the bit
//   register 3  GPIO_IE    which bits of GPIO_RISE interrupt
//
// Bit 3 of GPIO_RISE and GPIO_IE stays 0: the UART has its own interrupt.
`default_nettype none

module mcu_gpio (
    input  wire         clk,
    input  wire         rst_n,
    input  wire         sel,          // 1 for one clock: the program reads or writes a register
    input  wire         write,
    input  wire  [1:0]  reg_no,
    input  wire  [7:0]  wdata,
    output logic [31:0] rdata,
    output logic        irq,
    input  wire  [7:0]  pins_in,      // already in step with the clock
    output logic [7:0]  pins_out
);
    localparam logic [7:0] OUTPUTS = 8'b1110_1111;
    localparam logic [7:0] INPUTS  = 8'b1111_0111;

    logic [7:0] pins_old;              // the input pins one clock ago
    logic [7:0] rise;
    logic [7:0] enable;

    wire       change   = sel & write;
    wire [7:0] went_up  = pins_in & ~pins_old;
    wire [7:0] to_clear = wdata & {8{change & (reg_no == 2'd2)}};

    always_ff @(posedge clk or negedge rst_n)
        if (!rst_n) begin
            pins_out <= 8'd0;
            pins_old <= 8'd0;
            rise     <= 8'd0;
            enable   <= 8'd0;
        end else begin
            pins_old <= pins_in & INPUTS;
            rise     <= ((rise & ~to_clear) | went_up) & INPUTS;
            if (change & (reg_no == 2'd0)) pins_out <= wdata & OUTPUTS;
            if (change & (reg_no == 2'd3)) enable   <= wdata & INPUTS;
        end

    logic [7:0] value;
    always_comb
        case (reg_no)
            2'd0:    value = pins_out;
            2'd1:    value = pins_in;
            2'd2:    value = rise;
            default: value = enable;
        endcase

    assign rdata = {24'd0, value};
    assign irq   = |(rise & enable);
endmodule
`default_nettype wire
