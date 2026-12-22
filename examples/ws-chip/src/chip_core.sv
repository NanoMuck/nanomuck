// SPDX-License-Identifier: Apache-2.0
// The core of a wafer.space chip: the template's chip_top wraps it in the gf180mcu_fd_io
// pad ring. The port list and parameters are the template's; the pad counts come from the
// slot (0p5x0p5: 4 inputs, 38 bidirectional, 4 analog pads).
`default_nettype none

module chip_core #(
    parameter NUM_INPUT_PADS = 4,
    parameter NUM_BIDIR_PADS = 38,
    parameter NUM_ANALOG_PADS = 4
    )(
    `ifdef USE_POWER_PINS
    inout  wire VDD,
    inout  wire VSS,
    `endif

    input  wire clk,       // clock
    input  wire rst_n,     // reset (active low)

    input  wire [NUM_INPUT_PADS-1:0] input_in,   // input value
    output wire [NUM_INPUT_PADS-1:0] input_pu,   // pull-up
    output wire [NUM_INPUT_PADS-1:0] input_pd,   // pull-down

    input  wire [NUM_BIDIR_PADS-1:0] bidir_in,   // input value
    output wire [NUM_BIDIR_PADS-1:0] bidir_out,  // output value
    output wire [NUM_BIDIR_PADS-1:0] bidir_oe,   // output enable
    output wire [NUM_BIDIR_PADS-1:0] bidir_cs,   // input type (0 = CMOS, 1 = Schmitt)
    output wire [NUM_BIDIR_PADS-1:0] bidir_sl,   // slew rate (0 = fast, 1 = slow)
    output wire [NUM_BIDIR_PADS-1:0] bidir_ie,   // input enable
    output wire [NUM_BIDIR_PADS-1:0] bidir_pu,   // pull-up
    output wire [NUM_BIDIR_PADS-1:0] bidir_pd,   // pull-down

    inout  wire [NUM_ANALOG_PADS-1:0] analog     // analog pads (unused here)
);
    // Inputs: input_in[0] enables counting, input_in[1] counts down. No pulls.
    assign input_pu = {NUM_INPUT_PADS{1'b0}};
    assign input_pd = {NUM_INPUT_PADS{1'b0}};

    // Every bidirectional pad is an output carrying the counter.
    assign bidir_oe = {NUM_BIDIR_PADS{1'b1}};
    assign bidir_cs = {NUM_BIDIR_PADS{1'b0}};
    assign bidir_sl = {NUM_BIDIR_PADS{1'b0}};
    assign bidir_ie = {NUM_BIDIR_PADS{1'b0}};
    assign bidir_pu = {NUM_BIDIR_PADS{1'b0}};
    assign bidir_pd = {NUM_BIDIR_PADS{1'b0}};

    reg [NUM_BIDIR_PADS-1:0] count;
    always @(posedge clk) begin
        if (!rst_n)
            count <= {NUM_BIDIR_PADS{1'b0}};
        else if (input_in[0])
            count <= input_in[1] ? count - 1'b1 : count + 1'b1;
    end
    assign bidir_out = count;

    wire _unused = &{1'b0, bidir_in, input_in[NUM_INPUT_PADS-1:2]};
endmodule

`default_nettype wire
