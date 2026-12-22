// mcu_regfile: the registers x1 to x15 of the processor. x0 does not exist and always reads 0.
// SPDX-License-Identifier: Apache-2.0
//
// One write port (at the clock edge) and one read port (without a clock).
// In a waveform the registers are x[1].value to x[15].value.
`default_nettype none

module mcu_regfile (
    input  wire         clk,
    input  wire         rst_n,
    input  wire         we,      // write wdata into register waddr at the next clock edge
    input  wire  [3:0]  waddr,
    input  wire  [31:0] wdata,
    input  wire  [3:0]  raddr,
    output logic [31:0] rdata
);
    // One write line per register: only the line of register waddr can be 1.
    wire [15:0] write_line = {15'd0, we} << waddr;

    wire [15:0][31:0] values;
    assign values[0] = 32'd0;

    genvar r;
    generate
        for (r = 1; r < 16; r = r + 1) begin : x
            logic [31:0] value;
            always_ff @(posedge clk or negedge rst_n)
                if (!rst_n)             value <= 32'd0;
                else if (write_line[r]) value <= wdata;
            assign values[r] = value;
        end
    endgenerate

    assign rdata = values[raddr];

    wire _unused = &{1'b0, write_line[0]};   // a write to x0 is lost
endmodule
`default_nettype wire
