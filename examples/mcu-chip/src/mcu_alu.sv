// mcu_alu: the arithmetic of the processor: one adder, three logic functions, three comparisons.
// SPDX-License-Identifier: Apache-2.0
//
// op is the funct3 field of the instruction. alt = 1 turns the adder into a subtractor.
// The comparisons look at the result of a subtraction, so slt, sltu, eq, lt and ltu need alt = 1.
// Shifts are not done here: mcu_core does them one bit per clock.
`default_nettype none

module mcu_alu (
    input  wire  [31:0] a,
    input  wire  [31:0] b,
    input  wire  [2:0]  op,
    input  wire         alt,
    output logic [31:0] y,
    output logic        eq,      // a equals b
    output logic        lt,      // a is less than b, both with a sign
    output logic        ltu      // a is less than b, both without a sign
);
    // a - b is a + ~b + 1. The extra lowest bit brings the 1 in, so that one adder is enough.
    wire [31:0] b_in = b ^ {32{alt}};
    wire [32:0] wide = {a, 1'b1} + {b_in, alt};
    wire [31:0] sum  = wide[32:1];

    wire [31:0] differ = a ^ b_in;   // alt = 0: a xor b. alt = 1: all bits are 1 when a equals b
    wire [31:0] both   = a & b_in;   // alt = 0: a and b

    // With equal signs the sign of a - b decides. With different signs the signs decide.
    wire signs_differ = a[31] ^ b[31];
    assign eq  = &differ;
    assign lt  = signs_differ ? a[31] : sum[31];
    assign ltu = signs_differ ? b[31] : sum[31];

    wire pick_sum    = ~op[2] & ~op[1];             // add, sub
    wire pick_less   = ~op[2] &  op[1];             // slt, sltu
    wire pick_differ =  op[2] & ~(op[1] & op[0]);   // xor, and one half of or
    wire pick_both   =  op[2] &  op[1];             // and, and the other half of or
    wire less        = op[0] ? ltu : lt;

    assign y = ({32{pick_sum}}    & sum)
             | ({32{pick_differ}} & differ)
             | ({32{pick_both}}   & both)
             | {31'd0, pick_less & less};

    wire _unused = &{1'b0, wide[0]};
endmodule
`default_nettype wire
