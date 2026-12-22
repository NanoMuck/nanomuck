// chip_core.sv - the KRV32 out-of-order RISC-V SoC as a wafer.space chip core.
//
// wafer.space's template chip_top wraps this module in the gf180mcu_fd_io pad ring and
// passes the slot's pad counts as parameters (1x1 slot: 12 input, 40 bidirectional,
// 2 analog pads). Pin-out (pad index in chip_top's input_PAD / bidir_PAD):
//
//   input_PAD[0]     uart_rxd       (pull-up: the UART line idles high)
//   input_PAD[n>0]   unused         (pull-down)
//   bidir_PAD[0]     uart_txd       (output)
//   bidir_PAD[8:1]   gpio[7:0]      (true bidirectional: GPIO DIR register drives OE)
//   bidir_PAD[9]     trap_taken     (output, debug)
//   bidir_PAD[n>9]   unused         (input, pull-down)
//
// The reset pad is asynchronous; it is synchronised here (asserts at once, releases on
// a clock edge) because the core mixes asynchronous and synchronous resets.
`default_nettype none

module chip_core #(
    parameter NUM_INPUT_PADS  = 12,
    parameter NUM_BIDIR_PADS  = 40,
    parameter NUM_ANALOG_PADS = 2
    )(
    `ifdef USE_POWER_PINS
    inout  wire VDD,
    inout  wire VSS,
    `endif

    input  wire clk,       // clock pad
    input  wire rst_n,     // reset pad (active low)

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

    inout  wire [NUM_ANALOG_PADS-1:0] analog     // analog pads (unused)
);
    // ---- reset: asynchronous assert, synchronous release ----------------
    reg [1:0] reset_sync;
    always_ff @(posedge clk or negedge rst_n) begin
        if (!rst_n) reset_sync <= 2'b00;
        else        reset_sync <= {reset_sync[0], 1'b1};
    end
    wire resetn = reset_sync[1];

    // ---- the SoC ----------------------------------------------------------
    wire       uart_txd;
    wire [7:0] gpio_out, gpio_oe;
    wire       trap_taken;

    asic_soc #(.BAUDDIV_RESET(32'd58)) u_soc (    // 6.67 MHz / 115200
        .clk        (clk),
        .resetn     (resetn),
        .uart_rxd   (input_in[0]),
        .uart_txd   (uart_txd),
        .gpio_out   (gpio_out),
        .gpio_oe    (gpio_oe),
        .gpio_in    (bidir_in[8:1]),
        .trap_taken (trap_taken)
    );

    // ---- input pads: RX pulled up, the rest pulled down -------------------
    assign input_pu = {{(NUM_INPUT_PADS-1){1'b0}}, 1'b1};
    assign input_pd = {{(NUM_INPUT_PADS-1){1'b1}}, 1'b0};

    // ---- bidirectional pads -------------------------------------------------
    localparam USED = 10;   // bidir_PAD[9:0] carry signals; the rest are idle inputs
    assign bidir_out = {{(NUM_BIDIR_PADS-USED){1'b0}}, trap_taken, gpio_out, uart_txd};
    assign bidir_oe  = {{(NUM_BIDIR_PADS-USED){1'b0}}, 1'b1,       gpio_oe,  1'b1};
    assign bidir_ie  = {{(NUM_BIDIR_PADS-USED){1'b0}}, 1'b0,       ~gpio_oe, 1'b0};
    assign bidir_pd  = {{(NUM_BIDIR_PADS-USED){1'b1}}, 1'b0,       8'h00,    1'b0};
    assign bidir_pu  = {NUM_BIDIR_PADS{1'b0}};
    assign bidir_cs  = {NUM_BIDIR_PADS{1'b0}};    // CMOS input buffers
    assign bidir_sl  = {NUM_BIDIR_PADS{1'b0}};    // fast edges

    wire _unused = &{1'b0, input_in[NUM_INPUT_PADS-1:1], bidir_in[NUM_BIDIR_PADS-1:9],
                     bidir_in[0]};
endmodule

`default_nettype wire
