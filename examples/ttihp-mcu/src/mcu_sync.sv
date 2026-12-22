// mcu_sync: brings input pins into step with the clock, through two flip-flops per pin.
// SPDX-License-Identifier: Apache-2.0
//
// A pin that changes just when the clock rises can leave the first flip-flop undecided for a
// moment. The second one looks a whole clock later, when the first has decided.
`default_nettype none

module mcu_sync #(
    parameter int WIDTH = 8,
    parameter logic [WIDTH-1:0] RESET_VALUE = '0
) (
    input  wire              clk,
    input  wire              rst_n,
    input  wire  [WIDTH-1:0] d,       // from the pins
    output logic [WIDTH-1:0] q        // the same, two clocks later
);
    logic [WIDTH-1:0] stage1;

    always_ff @(posedge clk or negedge rst_n)
        if (!rst_n) begin
            stage1 <= RESET_VALUE;
            q      <= RESET_VALUE;
        end else begin
            stage1 <= d;
            q      <= stage1;
        end
endmodule
`default_nettype wire
