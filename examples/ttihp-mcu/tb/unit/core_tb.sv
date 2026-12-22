`timescale 1ns/1ps
// core_tb: the processor alone, with a memory of its own. Nothing else of the chip is needed.
// SPDX-License-Identifier: Apache-2.0
//
// A program of 104 words runs twice: with a memory that answers at once, then with a slower one.
// For each finished instruction and each trap the bench compares what the processor did with the
// table "expected". At the end it compares all registers. It also checks the rules of the bus.
//
// The program stores into LINES (0x0200_0000) to raise the two interrupt lines itself:
// bit 0 is the timer line, bit 1 the line of the pins and the UART.
`default_nettype none

module core_tb;
    localparam logic [1:0]  NOTHING = 2'd0;      // writes no register and no memory
    localparam logic [1:0]  WRITE   = 2'd1;      // writes a register: number, value
    localparam logic [1:0]  STORE   = 2'd2;      // writes memory: number of bytes, value
    localparam logic [1:0]  TRAP    = 2'd3;      // value is the cause
    localparam logic [7:0]  STEPS   = 8'd119;    // lines in the table "expected"
    localparam logic [31:0] LINES   = 32'h0200_0000;

    // ---- The program. Words that are not in the list are 0, which is no instruction. ----------
    function automatic logic [31:0] program_word(input logic [9:0] address);
        case (address)
            10'h000: program_word = 32'h0240_006F;  // jal x0, 0x24
            10'h010: program_word = 32'h0087_8067;  // jalr x0, 8(x15)
            10'h018: program_word = 32'h3420_2773;  // csrrs x14, mcause, x0
            10'h01C: program_word = 32'h0006_A023;  // sw x0, 0(x13)
            10'h020: program_word = 32'h3020_0073;  // mret
            10'h024: program_word = 32'h8765_40B7;  // lui x1, 0x87654
            10'h028: program_word = 32'h3210_8093;  // addi x1, x1, 0x321
            10'h02C: program_word = 32'h9E30_0113;  // addi x2, x0, -1565
            10'h030: program_word = 32'h0020_81B3;  // add x3, x1, x2
            10'h034: program_word = 32'h4020_81B3;  // sub x3, x1, x2
            10'h038: program_word = 32'h0020_91B3;  // sll x3, x1, x2
            10'h03C: program_word = 32'h0020_A1B3;  // slt x3, x1, x2
            10'h040: program_word = 32'h0011_31B3;  // sltu x3, x2, x1
            10'h044: program_word = 32'h0020_C1B3;  // xor x3, x1, x2
            10'h048: program_word = 32'h0020_D1B3;  // srl x3, x1, x2
            10'h04C: program_word = 32'h4020_D1B3;  // sra x3, x1, x2
            10'h050: program_word = 32'h0020_E1B3;  // or x3, x1, x2
            10'h054: program_word = 32'h0020_F1B3;  // and x3, x1, x2
            10'h058: program_word = 32'h0050_A213;  // slti x4, x1, 5
            10'h05C: program_word = 32'h0050_B213;  // sltiu x4, x1, 5
            10'h060: program_word = 32'hFFF0_C213;  // xori x4, x1, -1
            10'h064: program_word = 32'h7000_E213;  // ori x4, x1, 0x700
            10'h068: program_word = 32'h7F00_F213;  // andi x4, x1, 0x7F0
            10'h06C: program_word = 32'h01F0_9213;  // slli x4, x1, 31
            10'h070: program_word = 32'h0010_D213;  // srli x4, x1, 1
            10'h074: program_word = 32'h41F0_D213;  // srai x4, x1, 31
            10'h078: program_word = 32'h0000_D213;  // srli x4, x1, 0
            10'h07C: program_word = 32'h0020_8033;  // add x0, x1, x2
            10'h080: program_word = 32'h0080_02EF;  // jal x5, 8
            10'h084: program_word = 32'h0010_0073;  // ebreak: must be jumped over
            10'h088: program_word = 32'h00C2_82E7;  // jalr x5, 12(x5)
            10'h08C: program_word = 32'h0010_0073;  // ebreak: must be jumped over
            10'h090: program_word = 32'h0010_8463;  // beq x1, x1, 8
            10'h094: program_word = 32'h0010_0073;  // ebreak: must be jumped over
            10'h098: program_word = 32'h0010_9463;  // bne x1, x1, 8
            10'h09C: program_word = 32'h0050_C463;  // blt x1, x5, 8
            10'h0A0: program_word = 32'h0010_0073;  // ebreak: must be jumped over
            10'h0A4: program_word = 32'h0050_D463;  // bge x1, x5, 8
            10'h0A8: program_word = 32'h0050_E463;  // bltu x1, x5, 8
            10'h0AC: program_word = 32'h0050_F463;  // bgeu x1, x5, 8
            10'h0B0: program_word = 32'h0010_0073;  // ebreak: must be jumped over
            10'h0B4: program_word = 32'h0100_0637;  // lui x12, 0x01000
            10'h0B8: program_word = 32'h0016_2223;  // sw x1, 4(x12)
            10'h0BC: program_word = 32'h0046_2303;  // lw x6, 4(x12)
            10'h0C0: program_word = 32'h0066_1303;  // lh x6, 6(x12)
            10'h0C4: program_word = 32'h0066_5303;  // lhu x6, 6(x12)
            10'h0C8: program_word = 32'h0076_0303;  // lb x6, 7(x12)
            10'h0CC: program_word = 32'h0076_4303;  // lbu x6, 7(x12)
            10'h0D0: program_word = 32'h0026_02A3;  // sb x2, 5(x12)
            10'h0D4: program_word = 32'h0026_1323;  // sh x2, 6(x12)
            10'h0D8: program_word = 32'h0046_2383;  // lw x7, 4(x12)
            10'h0DC: program_word = 32'h0000_000F;  // fence
            10'h0E0: program_word = 32'h1050_0073;  // wfi
            10'h0E4: program_word = 32'h3010_2473;  // csrrs x8, misa, x0
            10'h0E8: program_word = 32'h341F_D473;  // csrrwi x8, mepc, 31
            10'h0EC: program_word = 32'h3416_6473;  // csrrsi x8, mepc, 12
            10'h0F0: program_word = 32'h3412_7473;  // csrrci x8, mepc, 4
            10'h0F4: program_word = 32'h3410_9473;  // csrrw x8, mepc, x1
            10'h0F8: program_word = 32'h3411_3473;  // csrrc x8, mepc, x2
            10'h0FC: program_word = 32'h3410_2473;  // csrrs x8, mepc, x0
            10'h100: program_word = 32'h0000_0797;  // auipc x15, 0
            10'h104: program_word = 32'h0000_0000;  // no instruction
            10'h108: program_word = 32'h0000_0797;  // auipc x15, 0
            10'h10C: program_word = 32'h0020_8833;  // add x16, x1, x2
            10'h110: program_word = 32'h0000_0797;  // auipc x15, 0
            10'h114: program_word = 32'h0028_84B3;  // add x9, x17, x2
            10'h118: program_word = 32'h0000_0797;  // auipc x15, 0
            10'h11C: program_word = 32'h0110_84B3;  // add x9, x1, x17
            10'h120: program_word = 32'h0000_0797;  // auipc x15, 0
            10'h124: program_word = 32'h0010_0073;  // ebreak
            10'h128: program_word = 32'h0000_0797;  // auipc x15, 0
            10'h12C: program_word = 32'h0000_0073;  // ecall
            10'h130: program_word = 32'h0000_0797;  // auipc x15, 0
            10'h134: program_word = 32'h0016_2483;  // lw x9, 1(x12)
            10'h138: program_word = 32'h0000_0797;  // auipc x15, 0
            10'h13C: program_word = 32'h0016_1483;  // lh x9, 1(x12)
            10'h140: program_word = 32'h0000_0797;  // auipc x15, 0
            10'h144: program_word = 32'h0016_2323;  // sw x1, 6(x12)
            10'h148: program_word = 32'h0000_0797;  // auipc x15, 0
            10'h14C: program_word = 32'h0060_04EF;  // jal x9, 6
            10'h150: program_word = 32'h0000_0797;  // auipc x15, 0
            10'h154: program_word = 32'h0010_84E7;  // jalr x9, 1(x1)
            10'h158: program_word = 32'h0000_0797;  // auipc x15, 0
            10'h15C: program_word = 32'h0000_0363;  // beq x0, x0, 6
            10'h160: program_word = 32'h0000_0797;  // auipc x15, 0
            10'h164: program_word = 32'h3400_94F3;  // csrrw x9, mscratch, x1
            10'h168: program_word = 32'h0000_0797;  // auipc x15, 0
            10'h16C: program_word = 32'hF140_94F3;  // csrrw x9, mhartid, x1
            10'h170: program_word = 32'h3420_2473;  // csrrs x8, mcause, x0
            10'h174: program_word = 32'h3420_9073;  // csrrw x0, mcause, x1
            10'h178: program_word = 32'h3420_2473;  // csrrs x8, mcause, x0
            10'h17C: program_word = 32'hF140_2473;  // csrrs x8, mhartid, x0
            10'h180: program_word = 32'h0200_06B7;  // lui x13, 0x02000
            10'h184: program_word = 32'h0100_0793;  // addi x15, x0, 16
            10'h188: program_word = 32'h0000_1537;  // lui x10, 1
            10'h18C: program_word = 32'h8805_0513;  // addi x10, x10, -1920
            10'h190: program_word = 32'h3004_6073;  // csrrsi x0, mstatus, 8
            10'h194: program_word = 32'h0030_0593;  // addi x11, x0, 3
            10'h198: program_word = 32'h00B6_A023;  // sw x11, 0(x13)
            10'h19C: program_word = 32'h3045_1073;  // csrrw x0, mie, x10
            10'h1A0: program_word = 32'h0010_0593;  // addi x11, x0, 1
            10'h1A4: program_word = 32'h00B6_A023;  // sw x11, 0(x13)
            10'h1A8: program_word = 32'h3000_24F3;  // csrrs x9, mstatus, x0
            10'h1AC: program_word = 32'h0000_006F;  // jal x0, 0
            default: program_word = 32'h0000_0000;
        endcase
    endfunction

    // ---- What must happen, step by step: {what, number, address of the instruction, value} -----
    function automatic logic [47:0] expected(input logic [7:0] number);
        case (number)
            8'd0:    expected = {NOTHING, 4'd0,  10'h000, 32'h0000_0000};  // jal x0, 0x24
            8'd1:    expected = {WRITE,   4'd1,  10'h024, 32'h8765_4000};  // lui x1, 0x87654
            8'd2:    expected = {WRITE,   4'd1,  10'h028, 32'h8765_4321};  // addi x1, x1, 0x321
            8'd3:    expected = {WRITE,   4'd2,  10'h02C, 32'hFFFF_F9E3};  // addi x2, x0, -1565
            8'd4:    expected = {WRITE,   4'd3,  10'h030, 32'h8765_3D04};  // add x3, x1, x2
            8'd5:    expected = {WRITE,   4'd3,  10'h034, 32'h8765_493E};  // sub x3, x1, x2
            8'd6:    expected = {WRITE,   4'd3,  10'h038, 32'h3B2A_1908};  // sll x3, x1, x2
            8'd7:    expected = {WRITE,   4'd3,  10'h03C, 32'h0000_0001};  // slt x3, x1, x2
            8'd8:    expected = {WRITE,   4'd3,  10'h040, 32'h0000_0000};  // sltu x3, x2, x1
            8'd9:    expected = {WRITE,   4'd3,  10'h044, 32'h789A_BAC2};  // xor x3, x1, x2
            8'd10:   expected = {WRITE,   4'd3,  10'h048, 32'h10EC_A864};  // srl x3, x1, x2
            8'd11:   expected = {WRITE,   4'd3,  10'h04C, 32'hF0EC_A864};  // sra x3, x1, x2
            8'd12:   expected = {WRITE,   4'd3,  10'h050, 32'hFFFF_FBE3};  // or x3, x1, x2
            8'd13:   expected = {WRITE,   4'd3,  10'h054, 32'h8765_4121};  // and x3, x1, x2
            8'd14:   expected = {WRITE,   4'd4,  10'h058, 32'h0000_0001};  // slti x4, x1, 5
            8'd15:   expected = {WRITE,   4'd4,  10'h05C, 32'h0000_0000};  // sltiu x4, x1, 5
            8'd16:   expected = {WRITE,   4'd4,  10'h060, 32'h789A_BCDE};  // xori x4, x1, -1
            8'd17:   expected = {WRITE,   4'd4,  10'h064, 32'h8765_4721};  // ori x4, x1, 0x700
            8'd18:   expected = {WRITE,   4'd4,  10'h068, 32'h0000_0320};  // andi x4, x1, 0x7F0
            8'd19:   expected = {WRITE,   4'd4,  10'h06C, 32'h8000_0000};  // slli x4, x1, 31
            8'd20:   expected = {WRITE,   4'd4,  10'h070, 32'h43B2_A190};  // srli x4, x1, 1
            8'd21:   expected = {WRITE,   4'd4,  10'h074, 32'hFFFF_FFFF};  // srai x4, x1, 31
            8'd22:   expected = {WRITE,   4'd4,  10'h078, 32'h8765_4321};  // srli x4, x1, 0
            8'd23:   expected = {NOTHING, 4'd0,  10'h07C, 32'h0000_0000};  // add x0, x1, x2
            8'd24:   expected = {WRITE,   4'd5,  10'h080, 32'h0000_0084};  // jal x5, 8
            8'd25:   expected = {WRITE,   4'd5,  10'h088, 32'h0000_008C};  // jalr x5, 12(x5)
            8'd26:   expected = {NOTHING, 4'd0,  10'h090, 32'h0000_0000};  // beq x1, x1, 8
            8'd27:   expected = {NOTHING, 4'd0,  10'h098, 32'h0000_0000};  // bne x1, x1, 8
            8'd28:   expected = {NOTHING, 4'd0,  10'h09C, 32'h0000_0000};  // blt x1, x5, 8
            8'd29:   expected = {NOTHING, 4'd0,  10'h0A4, 32'h0000_0000};  // bge x1, x5, 8
            8'd30:   expected = {NOTHING, 4'd0,  10'h0A8, 32'h0000_0000};  // bltu x1, x5, 8
            8'd31:   expected = {NOTHING, 4'd0,  10'h0AC, 32'h0000_0000};  // bgeu x1, x5, 8
            8'd32:   expected = {WRITE,   4'd12, 10'h0B4, 32'h0100_0000};  // lui x12, 0x01000
            8'd33:   expected = {STORE,   4'd4,  10'h0B8, 32'h8765_4321};  // sw x1, 4(x12)
            8'd34:   expected = {WRITE,   4'd6,  10'h0BC, 32'h8765_4321};  // lw x6, 4(x12)
            8'd35:   expected = {WRITE,   4'd6,  10'h0C0, 32'hFFFF_8765};  // lh x6, 6(x12)
            8'd36:   expected = {WRITE,   4'd6,  10'h0C4, 32'h0000_8765};  // lhu x6, 6(x12)
            8'd37:   expected = {WRITE,   4'd6,  10'h0C8, 32'hFFFF_FF87};  // lb x6, 7(x12)
            8'd38:   expected = {WRITE,   4'd6,  10'h0CC, 32'h0000_0087};  // lbu x6, 7(x12)
            8'd39:   expected = {STORE,   4'd1,  10'h0D0, 32'h0000_00E3};  // sb x2, 5(x12)
            8'd40:   expected = {STORE,   4'd2,  10'h0D4, 32'h0000_F9E3};  // sh x2, 6(x12)
            8'd41:   expected = {WRITE,   4'd7,  10'h0D8, 32'hF9E3_E321};  // lw x7, 4(x12)
            8'd42:   expected = {NOTHING, 4'd0,  10'h0DC, 32'h0000_0000};  // fence
            8'd43:   expected = {NOTHING, 4'd0,  10'h0E0, 32'h0000_0000};  // wfi
            8'd44:   expected = {WRITE,   4'd8,  10'h0E4, 32'h4000_0010};  // csrrs x8, misa, x0
            8'd45:   expected = {WRITE,   4'd8,  10'h0E8, 32'h0000_0000};  // csrrwi x8, mepc, 31
            8'd46:   expected = {WRITE,   4'd8,  10'h0EC, 32'h0000_001C};  // csrrsi x8, mepc, 12
            8'd47:   expected = {WRITE,   4'd8,  10'h0F0, 32'h0000_001C};  // csrrci x8, mepc, 4
            8'd48:   expected = {WRITE,   4'd8,  10'h0F4, 32'h0000_0018};  // csrrw x8, mepc, x1
            8'd49:   expected = {WRITE,   4'd8,  10'h0F8, 32'h0165_4320};  // csrrc x8, mepc, x2
            8'd50:   expected = {WRITE,   4'd8,  10'h0FC, 32'h0000_0200};  // csrrs x8, mepc, x0
            8'd51:   expected = {WRITE,   4'd15, 10'h100, 32'h0000_0100};  // auipc x15, 0
            8'd52:   expected = {TRAP,    4'd0,  10'h104, 32'h0000_0002};  // no instruction
            8'd53:   expected = {NOTHING, 4'd0,  10'h010, 32'h0000_0000};  // jalr x0, 8(x15)
            8'd54:   expected = {WRITE,   4'd15, 10'h108, 32'h0000_0108};  // auipc x15, 0
            8'd55:   expected = {TRAP,    4'd0,  10'h10C, 32'h0000_0002};  // add x16, x1, x2
            8'd56:   expected = {NOTHING, 4'd0,  10'h010, 32'h0000_0000};  // jalr x0, 8(x15)
            8'd57:   expected = {WRITE,   4'd15, 10'h110, 32'h0000_0110};  // auipc x15, 0
            8'd58:   expected = {TRAP,    4'd0,  10'h114, 32'h0000_0002};  // add x9, x17, x2
            8'd59:   expected = {NOTHING, 4'd0,  10'h010, 32'h0000_0000};  // jalr x0, 8(x15)
            8'd60:   expected = {WRITE,   4'd15, 10'h118, 32'h0000_0118};  // auipc x15, 0
            8'd61:   expected = {TRAP,    4'd0,  10'h11C, 32'h0000_0002};  // add x9, x1, x17
            8'd62:   expected = {NOTHING, 4'd0,  10'h010, 32'h0000_0000};  // jalr x0, 8(x15)
            8'd63:   expected = {WRITE,   4'd15, 10'h120, 32'h0000_0120};  // auipc x15, 0
            8'd64:   expected = {TRAP,    4'd0,  10'h124, 32'h0000_0003};  // ebreak
            8'd65:   expected = {NOTHING, 4'd0,  10'h010, 32'h0000_0000};  // jalr x0, 8(x15)
            8'd66:   expected = {WRITE,   4'd15, 10'h128, 32'h0000_0128};  // auipc x15, 0
            8'd67:   expected = {TRAP,    4'd0,  10'h12C, 32'h0000_000B};  // ecall
            8'd68:   expected = {NOTHING, 4'd0,  10'h010, 32'h0000_0000};  // jalr x0, 8(x15)
            8'd69:   expected = {WRITE,   4'd15, 10'h130, 32'h0000_0130};  // auipc x15, 0
            8'd70:   expected = {TRAP,    4'd0,  10'h134, 32'h0000_0004};  // lw x9, 1(x12)
            8'd71:   expected = {NOTHING, 4'd0,  10'h010, 32'h0000_0000};  // jalr x0, 8(x15)
            8'd72:   expected = {WRITE,   4'd15, 10'h138, 32'h0000_0138};  // auipc x15, 0
            8'd73:   expected = {TRAP,    4'd0,  10'h13C, 32'h0000_0004};  // lh x9, 1(x12)
            8'd74:   expected = {NOTHING, 4'd0,  10'h010, 32'h0000_0000};  // jalr x0, 8(x15)
            8'd75:   expected = {WRITE,   4'd15, 10'h140, 32'h0000_0140};  // auipc x15, 0
            8'd76:   expected = {TRAP,    4'd0,  10'h144, 32'h0000_0006};  // sw x1, 6(x12)
            8'd77:   expected = {NOTHING, 4'd0,  10'h010, 32'h0000_0000};  // jalr x0, 8(x15)
            8'd78:   expected = {WRITE,   4'd15, 10'h148, 32'h0000_0148};  // auipc x15, 0
            8'd79:   expected = {TRAP,    4'd0,  10'h14C, 32'h0000_0000};  // jal x9, 6
            8'd80:   expected = {NOTHING, 4'd0,  10'h010, 32'h0000_0000};  // jalr x0, 8(x15)
            8'd81:   expected = {WRITE,   4'd15, 10'h150, 32'h0000_0150};  // auipc x15, 0
            8'd82:   expected = {TRAP,    4'd0,  10'h154, 32'h0000_0000};  // jalr x9, 1(x1)
            8'd83:   expected = {NOTHING, 4'd0,  10'h010, 32'h0000_0000};  // jalr x0, 8(x15)
            8'd84:   expected = {WRITE,   4'd15, 10'h158, 32'h0000_0158};  // auipc x15, 0
            8'd85:   expected = {TRAP,    4'd0,  10'h15C, 32'h0000_0000};  // beq x0, x0, 6
            8'd86:   expected = {NOTHING, 4'd0,  10'h010, 32'h0000_0000};  // jalr x0, 8(x15)
            8'd87:   expected = {WRITE,   4'd15, 10'h160, 32'h0000_0160};  // auipc x15, 0
            8'd88:   expected = {TRAP,    4'd0,  10'h164, 32'h0000_0002};  // csrrw x9, mscratch, x1
            8'd89:   expected = {NOTHING, 4'd0,  10'h010, 32'h0000_0000};  // jalr x0, 8(x15)
            8'd90:   expected = {WRITE,   4'd15, 10'h168, 32'h0000_0168};  // auipc x15, 0
            8'd91:   expected = {TRAP,    4'd0,  10'h16C, 32'h0000_0002};  // csrrw x9, mhartid, x1
            8'd92:   expected = {NOTHING, 4'd0,  10'h010, 32'h0000_0000};  // jalr x0, 8(x15)
            8'd93:   expected = {WRITE,   4'd8,  10'h170, 32'h0000_0002};  // csrrs x8, mcause, x0
            8'd94:   expected = {NOTHING, 4'd0,  10'h174, 32'h0000_0000};  // csrrw x0, mcause, x1
            8'd95:   expected = {WRITE,   4'd8,  10'h178, 32'h8000_0001};  // csrrs x8, mcause, x0
            8'd96:   expected = {WRITE,   4'd8,  10'h17C, 32'h0000_0000};  // csrrs x8, mhartid, x0
            8'd97:   expected = {WRITE,   4'd13, 10'h180, 32'h0200_0000};  // lui x13, 0x02000
            8'd98:   expected = {WRITE,   4'd15, 10'h184, 32'h0000_0010};  // addi x15, x0, 16
            8'd99:   expected = {WRITE,   4'd10, 10'h188, 32'h0000_1000};  // lui x10, 1
            8'd100:  expected = {WRITE,   4'd10, 10'h18C, 32'h0000_0880};  // addi x10, x10, -1920
            8'd101:  expected = {NOTHING, 4'd0,  10'h190, 32'h0000_0000};  // csrrsi x0, mstatus, 8
            8'd102:  expected = {WRITE,   4'd11, 10'h194, 32'h0000_0003};  // addi x11, x0, 3
            8'd103:  expected = {STORE,   4'd4,  10'h198, 32'h0000_0003};  // sw x11, 0(x13)
            8'd104:  expected = {NOTHING, 4'd0,  10'h19C, 32'h0000_0000};  // csrrw x0, mie, x10
            8'd105:  expected = {TRAP,    4'd0,  10'h1A0, 32'h8000_000B};  // interrupt
            8'd106:  expected = {NOTHING, 4'd0,  10'h010, 32'h0000_0000};  // jalr x0, 8(x15)
            8'd107:  expected = {WRITE,   4'd14, 10'h018, 32'h8000_000B};  // csrrs x14, mcause, x0
            8'd108:  expected = {STORE,   4'd4,  10'h01C, 32'h0000_0000};  // sw x0, 0(x13)
            8'd109:  expected = {NOTHING, 4'd0,  10'h020, 32'h0000_0000};  // mret
            8'd110:  expected = {WRITE,   4'd11, 10'h1A0, 32'h0000_0001};  // addi x11, x0, 1
            8'd111:  expected = {STORE,   4'd4,  10'h1A4, 32'h0000_0001};  // sw x11, 0(x13)
            8'd112:  expected = {TRAP,    4'd0,  10'h1A8, 32'h8000_0007};  // interrupt
            8'd113:  expected = {NOTHING, 4'd0,  10'h010, 32'h0000_0000};  // jalr x0, 8(x15)
            8'd114:  expected = {WRITE,   4'd14, 10'h018, 32'h8000_0007};  // csrrs x14, mcause, x0
            8'd115:  expected = {STORE,   4'd4,  10'h01C, 32'h0000_0000};  // sw x0, 0(x13)
            8'd116:  expected = {NOTHING, 4'd0,  10'h020, 32'h0000_0000};  // mret
            8'd117:  expected = {WRITE,   4'd9,  10'h1A8, 32'h0000_1888};  // csrrs x9, mstatus, x0
            8'd118:  expected = {NOTHING, 4'd0,  10'h1AC, 32'h0000_0000};  // jal x0, 0
            default: expected = 48'd0;
        endcase
    endfunction

    // ---- The processor ------------------------------------------------------------------------
    logic        clk = 1'b0;
    logic        rst_n = 1'b0;
    logic        slow = 1'b0;                    // 1 = the memory needs 1 to 4 clocks
    wire         bus_valid, bus_instr, bus_seq, bus_write, bus_ready;
    wire  [1:0]  bus_size;
    wire  [31:0] bus_addr, bus_wdata, bus_rdata;
    logic [1:0]  lines;

    always #10 clk = ~clk;

    mcu_core dut (
        .clk(clk), .rst_n(rst_n), .bus_valid(bus_valid), .bus_instr(bus_instr),
        .bus_seq(bus_seq), .bus_write(bus_write), .bus_size(bus_size), .bus_addr(bus_addr),
        .bus_wdata(bus_wdata), .bus_ready(bus_ready), .bus_rdata(bus_rdata),
        .irq_timer(lines[0]), .irq_ext(lines[1]));

    // ---- The memory: the program, 32 bytes of RAM at 0x0100_0000, and LINES --------------------
    logic [255:0] ram;
    logic [1:0]   waited;
    wire          in_ram   = bus_addr[31:5] == 27'h008_0000;
    wire          at_lines = bus_addr == LINES;
    wire          is_byte  = bus_size == 2'd0;
    wire          is_half  = bus_size == 2'd1;
    wire          is_word  = bus_size == 2'd2;

    // A value stands in the low bits, the unused upper bits are 0.
    wire  [31:0]  mask     = is_byte ? 32'h0000_00FF : (is_half ? 32'h0000_FFFF : 32'hFFFF_FFFF);
    wire  [31:0]  ram_word = ram[{bus_addr[4:2], 5'd0} +: 32] >> {bus_addr[1:0], 3'd0};
    wire  [31:0]  fetched  = program_word(bus_addr[9:0]);

    assign bus_ready = bus_valid & (~slow | (waited == bus_addr[3:2]));
    assign bus_rdata = ~bus_ready ? 32'hDEAD_BEEF        // without bus_ready it means nothing
                     : (bus_instr ? fetched : (ram_word & mask));

    wire store = bus_valid & bus_write & bus_ready;

    always @(posedge clk or negedge rst_n)
        if (!rst_n) begin
            ram    <= 256'd0;
            lines  <= 2'd0;
            waited <= 2'd0;
        end else begin
            waited <= (bus_valid & ~bus_ready) ? (waited + 2'd1) : 2'd0;
            if (store & in_ram)
                case (bus_size)
                    2'd0:    ram[{bus_addr[4:0], 3'd0} +: 8]  <= bus_wdata[7:0];
                    2'd1:    ram[{bus_addr[4:1], 4'd0} +: 16] <= bus_wdata[15:0];
                    default: ram[{bus_addr[4:2], 5'd0} +: 32] <= bus_wdata;
                endcase
            if (store & at_lines) lines <= bus_wdata[1:0];
        end

    // ---- The rules of the bus -----------------------------------------------------------------
    wire  [69:0] request = {bus_valid, bus_instr, bus_seq, bus_write, bus_size,
                           bus_addr, bus_wdata};
    logic [69:0] held;                           // the request of the clock before
    logic        waiting;                        // it was not answered, so it must still be there
    logic        answered;                       // it was answered, so bus_valid must be 0 now
    logic [31:0] last_fetch;
    wire         wrong_address = (is_word & (bus_addr[1:0] != 2'd0)) | (is_half & bus_addr[0]);
    // This program never jumps to the very next word, so every fetch from there has bus_seq = 1.
    wire         next_word = bus_instr & (bus_addr == last_fetch + 32'd4);

    always @(posedge clk or negedge rst_n)
        if (!rst_n) begin
            held       <= 70'd0;
            waiting    <= 1'b0;
            answered   <= 1'b0;
            last_fetch <= 32'hFFFF_0000;
        end else begin
            held     <= request;
            waiting  <= bus_valid & ~bus_ready;
            answered <= bus_ready;
            if (bus_ready & bus_instr) last_fetch <= bus_addr;

            if (waiting & (request != held)) begin
                $display("FAIL: core_tb: the request changed before bus_ready came.");
                stop_bus();
            end
            if (answered & bus_valid) begin
                $display("FAIL: core_tb: bus_valid must be 0 for one clock after bus_ready.");
                stop_bus();
            end
            if (bus_valid & bus_instr & (bus_write | ~is_word)) begin
                $display("FAIL: core_tb: an instruction fetch must read a word.");
                stop_bus();
            end
            if (bus_valid & (wrong_address | (bus_size == 2'd3))) begin
                $display("FAIL: core_tb: the address on the bus does not fit the size.");
                stop_bus();
            end
            if (bus_valid & ~bus_instr & ~in_ram & ~at_lines) begin
                $display("FAIL: core_tb: a load or store goes to an address without memory.");
                stop_bus();
            end
            if (bus_valid & (bus_seq != next_word)) begin
                $display("FAIL: core_tb: bus_seq must be 1 only for a fetch from the next word.");
                stop_bus();
            end
        end

    task automatic stop_bus();
        $display("  bus address %h, pc %h, slow memory %0d", bus_addr, {7'd0, dut.pc, 2'd0}, slow);
        $fatal(1);
    endtask

    // ---- Compare every instruction -------------------------------------------------------------
    logic [7:0]  step;                           // the next line of "expected"
    logic [37:0] seen;                           // what this instruction wrote until now
    logic [9:0]  idle;                           // clocks since the last finished instruction
    wire         wrote  = dut.rf_we & (dut.rf_waddr != 4'd0);        // x0 counts as no write
    wire  [37:0] now    = dut.trap ? {TRAP, 4'd0, dut.trap_cause}
                        : wrote    ? {WRITE, dut.rf_waddr, dut.rf_wdata}
                        : store    ? {STORE, 4'd1 << bus_size, bus_wdata & mask}
                        : seen;
    wire  [47:0] got    = {now[37:32], dut.pc[9:2], 2'd0, now[31:0]};
    wire  [47:0] want   = expected(step);

    always @(posedge clk or negedge rst_n)
        if (!rst_n) begin
            step <= 8'd0;
            seen <= 38'd0;
            idle <= 10'd0;
        end else if (step != STEPS) begin
            if (dut.retire && dut.trap) begin
                $display("FAIL: core_tb: step %0d: retire and trap are 1 in the same clock.", step);
                $fatal(1);
            end
            if (((seen != 38'd0) && (store || wrote || dut.trap))
                || (dut.trap && (store || wrote))) begin
                $display("FAIL: core_tb: step %0d: the instruction at %h writes twice,", step,
                         {7'd0, dut.pc, 2'd0});
                $display("  or it writes something although it is a trap.");
                $fatal(1);
            end
            if (dut.retire || dut.trap) begin
                if (got !== want) begin
                    $display("FAIL: core_tb: step %0d of the program is wrong (slow memory %0d).",
                             step, slow);
                    $display("  Expected:");
                    describe(want);
                    $display("  The processor did:");
                    describe(got);
                    $fatal(1);
                end
                step <= step + 8'd1;
                seen <= 38'd0;
                idle <= 10'd0;
            end else begin
                seen <= now;
                idle <= idle + 10'd1;
            end
            if (idle == 10'd500) begin
                $display("FAIL: core_tb: step %0d: the processor stands still at address %h.",
                         step, {7'd0, dut.pc, 2'd0});
                $fatal(1);
            end
        end

    task automatic describe(input logic [47:0] what);
        case (what[47:46])
            WRITE:   $display("    the instruction at %h writes %h into x%0d", what[41:32],
                              what[31:0], what[45:42]);
            STORE:   $display("    the instruction at %h stores %h (%0d bytes)", what[41:32],
                              what[31:0], what[45:42]);
            TRAP:    $display("    a trap before or at the instruction at %h with cause %h",
                              what[41:32], what[31:0]);
            default: $display("    the instruction at %h writes nothing", what[41:32]);
        endcase
    endtask

    // ---- The two runs --------------------------------------------------------------------------
    task automatic check_register(input logic [3:0] number, input logic [31:0] value,
                                  input logic [31:0] wanted);
        if (value !== wanted) begin
            $display("FAIL: core_tb: at the end x%0d is %h, but it must be %h (slow memory %0d).",
                     number, value, wanted, slow);
            $fatal(1);
        end
    endtask

    task automatic run(input logic slow_memory);
        @(negedge clk);                          // between the edges at which the flip-flops work
        rst_n = 1'b0;
        slow  = slow_memory;
        repeat (4) @(negedge clk);
        if ((dut.pc !== 23'd0) || (dut.u_regfile.x[1].value !== 32'd0)) begin
            $display("FAIL: core_tb: reset does not clear pc and x1.");
            $fatal(1);
        end
        rst_n = 1'b1;
        while (step != STEPS) @(negedge clk);
        check_register(4'd1, dut.u_regfile.x[1].value, 32'h8765_4321);
        check_register(4'd2, dut.u_regfile.x[2].value, 32'hFFFF_F9E3);
        check_register(4'd3, dut.u_regfile.x[3].value, 32'h8765_4121);
        check_register(4'd4, dut.u_regfile.x[4].value, 32'h8765_4321);
        check_register(4'd5, dut.u_regfile.x[5].value, 32'h0000_008C);
        check_register(4'd6, dut.u_regfile.x[6].value, 32'h0000_0087);
        check_register(4'd7, dut.u_regfile.x[7].value, 32'hF9E3_E321);
        check_register(4'd8, dut.u_regfile.x[8].value, 32'h0000_0000);
        check_register(4'd9, dut.u_regfile.x[9].value, 32'h0000_1888);
        check_register(4'd10, dut.u_regfile.x[10].value, 32'h0000_0880);
        check_register(4'd11, dut.u_regfile.x[11].value, 32'h0000_0001);
        check_register(4'd12, dut.u_regfile.x[12].value, 32'h0100_0000);
        check_register(4'd13, dut.u_regfile.x[13].value, 32'h0200_0000);
        check_register(4'd14, dut.u_regfile.x[14].value, 32'h8000_0007);
        check_register(4'd15, dut.u_regfile.x[15].value, 32'h0000_0010);
    endtask

    initial begin
        run(1'b0);
        run(1'b1);
        $display("PASS: core_tb: %0d steps were right, with a fast and with a slow memory.", STEPS);
        $finish;
    end
endmodule
`default_nettype wire
