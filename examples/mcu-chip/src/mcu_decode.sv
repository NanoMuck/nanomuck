// mcu_decode: reads one RV32E instruction word: which kind it is, its registers and its constant.
// SPDX-License-Identifier: Apache-2.0
//
// When illegal is 0, exactly one of the is_ outputs is 1. When illegal is 1, ignore all the others.
// RV32E has the registers x0 to x15. A higher register number makes the instruction illegal.
`default_nettype none

module mcu_decode (
    input  wire  [31:0] instr,
    output logic [31:0] imm,        // the constant inside the instruction, extended to 32 bits
    output logic [3:0]  rs1,
    output logic [3:0]  rs2,
    output logic [3:0]  rd,
    output logic        is_op,      // register with register
    output logic        is_opimm,   // register with constant
    output logic        is_lui,
    output logic        is_auipc,
    output logic        is_jal,
    output logic        is_jalr,
    output logic        is_branch,
    output logic        is_load,
    output logic        is_store,
    output logic        is_csr,
    output logic        is_ecall,
    output logic        is_ebreak,
    output logic        is_mret,
    output logic        is_nop,     // fence, fence.i and wfi: nothing to do in this processor
    output logic        illegal
);
    localparam logic [4:0] LOAD   = 5'b00000;
    localparam logic [4:0] FENCE  = 5'b00011;
    localparam logic [4:0] OPIMM  = 5'b00100;
    localparam logic [4:0] AUIPC  = 5'b00101;
    localparam logic [4:0] STORE  = 5'b01000;
    localparam logic [4:0] OP     = 5'b01100;
    localparam logic [4:0] LUI    = 5'b01101;
    localparam logic [4:0] BRANCH = 5'b11000;
    localparam logic [4:0] JALR   = 5'b11001;
    localparam logic [4:0] JAL    = 5'b11011;
    localparam logic [4:0] SYSTEM = 5'b11100;

    wire       full   = instr[1:0] == 2'b11;   // 11 in every 32-bit instruction
    wire [4:0] opcode = instr[6:2];
    wire [2:0] funct3 = instr[14:12];
    wire [6:0] funct7 = instr[31:25];

    assign rd  = instr[10:7];
    assign rs1 = instr[18:15];
    assign rs2 = instr[23:20];

    wire is_system = opcode == SYSTEM;
    wire plain     = full & is_system & (instr[19:7] == 13'd0);   // no register, no funct3
    wire is_wfi    = plain & (instr[31:20] == 12'h105);

    assign is_op     = opcode == OP;
    assign is_opimm  = opcode == OPIMM;
    assign is_lui    = opcode == LUI;
    assign is_auipc  = opcode == AUIPC;
    assign is_jal    = opcode == JAL;
    assign is_jalr   = opcode == JALR;
    assign is_branch = opcode == BRANCH;
    assign is_load   = opcode == LOAD;
    assign is_store  = opcode == STORE;
    assign is_csr    = is_system & (funct3[1:0] != 2'b00);
    assign is_ecall  = plain & (instr[31:20] == 12'h000);
    assign is_ebreak = plain & (instr[31:20] == 12'h001);
    assign is_mret   = plain & (instr[31:20] == 12'h302);
    assign is_nop    = (opcode == FENCE) | is_wfi;

    // ---- Is the instruction allowed? ---------------------------------------------------------
    wire rd_ok  = ~instr[11];            // the top bit of a register number: 1 means x16 to x31
    wire rs1_ok = ~instr[19];
    wire rs2_ok = ~instr[24];
    wire funct7_zero  = funct7 == 7'b0000000;
    wire funct7_other = funct7 == 7'b0100000;                  // sub, sra, srai
    wire shift_left   = funct3 == 3'b001;
    wire shift_right  = funct3 == 3'b101;

    wire jalr_ok   = funct3 == 3'b000;
    wire branch_ok = funct3[2:1] != 2'b01;
    wire load_ok   = (funct3[1:0] != 2'b11) & (funct3 != 3'b110);
    wire store_ok  = (funct3[1:0] != 2'b11) & ~funct3[2];
    wire fence_ok  = funct3[2:1] == 2'b00;
    wire opimm_ok  = funct7_zero | (funct7_other & shift_right) | ~(shift_left | shift_right);
    wire op_ok     = funct7_zero | (funct7_other & (shift_right | (funct3 == 3'b000)));
    wire csr_ok    = is_csr & rd_ok & (rs1_ok | funct3[2]);    // csrr?i has a number, not rs1

    logic fields_ok;
    always_comb
        case (opcode)
            LUI, AUIPC, JAL: fields_ok = rd_ok;
            JALR:    fields_ok = jalr_ok & rd_ok & rs1_ok;
            BRANCH:  fields_ok = branch_ok & rs1_ok & rs2_ok;
            LOAD:    fields_ok = load_ok & rd_ok & rs1_ok;
            STORE:   fields_ok = store_ok & rs1_ok & rs2_ok;
            OPIMM:   fields_ok = opimm_ok & rd_ok & rs1_ok;
            OP:      fields_ok = op_ok & rd_ok & rs1_ok & rs2_ok;
            FENCE:   fields_ok = fence_ok;
            SYSTEM:  fields_ok = csr_ok | is_ecall | is_ebreak | is_mret | is_wfi;
            default: fields_ok = 1'b0;
        endcase
    assign illegal = ~(fields_ok & full);

    // ---- The constant ------------------------------------------------------------------------
    // Each instruction format keeps its bits in other places. The sign is always bit 31.
    // csrrwi, csrrsi and csrrci have a number from 0 to 31 in the place of rs1.
    wire upper      = is_lui | is_auipc;
    wire no_low     = upper | is_system;
    wire sign       = instr[31];         // 0 for every CSR that can be written
    wire bit_11     = ~no_low & (is_jal ? instr[20] : (is_branch ? instr[7] : sign));
    wire [3:0] bits_4_1 = upper     ? 4'd0
                        : is_system ? instr[19:16]
                        : (is_branch | is_store) ? instr[11:8]
                        : instr[24:21];
    wire bit_0      = ~(upper | is_jal | is_branch)
                    & (is_system ? instr[15] : (is_store ? instr[7] : instr[20]));

    assign imm = {sign,
                  upper            ? instr[30:20] : {11{sign}},
                  (upper | is_jal) ? instr[19:12] : {8{sign}},
                  bit_11,
                  instr[30:25] & {6{~no_low}},
                  bits_4_1,
                  bit_0};
endmodule
`default_nettype wire
