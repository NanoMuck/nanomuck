// mcu_reset: brings the reset pin into step with the clock, through two flip-flops.
// SPDX-License-Identifier: Apache-2.0
//
// The pin may change at any moment. If it changed just when the clock rises, some registers would
// leave the reset one clock before others. Behind two flip-flops all of them leave it together.
// These are the only flip-flops of the chip without a reset of their own, so the pin has to be 0
// for some clocks (the guide says 10) before the chip is in a known state.
`default_nettype none

module mcu_reset (
    input  wire  clk,
    input  wire  rst_n_pin,   // the pin, 0 = reset
    output logic rst_n        // the reset of all other registers, 0 = reset
);
    logic stage1;

    always_ff @(posedge clk) begin
        stage1 <= rst_n_pin;
        rst_n  <= stage1;
    end
endmodule
`default_nettype wire
