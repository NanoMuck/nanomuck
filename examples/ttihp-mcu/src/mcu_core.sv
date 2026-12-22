// mcu_core: the processor. It works on one RV32E instruction at a time, without a pipeline.
// SPDX-License-Identifier: Apache-2.0
//
// The steps of an instruction, as they appear in the signal state:
//
//   CHECK  look for a waiting interrupt; it is a trap before the instruction at pc
//   FETCH  read the instruction word at pc from the bus into ir
//   READ   copy the first register (rs1) into a
//   EXEC   calculate and write the result, or find out that the instruction is a trap
//   SHIFT  only for shifts: move a by one bit per clock, then write it
//   MEM    only for loads and stores: one access on the bus
//   NEXT   the instruction is finished, pc becomes pc + 4
//   JUMP   the instruction is finished, pc becomes the jump target
//
// There is one adder (in mcu_alu). It calculates results, addresses, jump targets and pc + 4, each
// in another step. A trap saves pc in mepc and goes on at address 0x10; see mcu_csr.
`default_nettype none

module mcu_core (
    input  wire         clk,
    input  wire         rst_n,
    output logic        bus_valid,   // request; stays the same until bus_ready
    output logic        bus_instr,   // 1 = instruction fetch
    output logic        bus_seq,     // fetch from the last fetched address + 4
    output logic        bus_write,
    output logic [1:0]  bus_size,    // 0 byte, 1 half word, 2 word
    output logic [31:0] bus_addr,
    output logic [31:0] bus_wdata,
    input  wire         bus_ready,   // 1 for one clock: the request is done
    input  wire  [31:0] bus_rdata,
    input  wire         irq_timer,
    input  wire         irq_ext
);
    localparam logic [2:0] CHECK = 3'd0;
    localparam logic [2:0] FETCH = 3'd1;
    localparam logic [2:0] READ  = 3'd2;
    localparam logic [2:0] EXEC  = 3'd3;
    localparam logic [2:0] SHIFT = 3'd4;
    localparam logic [2:0] MEM   = 3'd5;
    localparam logic [2:0] NEXT  = 3'd6;
    localparam logic [2:0] JUMP  = 3'd7;

    logic [2:0]  state;
    logic [24:2] pc;          // address of the instruction being worked on; bits 1:0 are always 0
    logic [31:0] ir;          // the instruction word
    logic [31:0] a;           // the first operand, and the place where shifts happen
    logic [4:0]  shifts_left; // how many one-bit shifts are still to do
    logic        in_sequence; // the next fetch follows the last one directly

    // ---- The instruction -----------------------------------------------------------------------
    wire [31:0] imm;
    wire [3:0]  rs1, rs2, rd;
    wire is_op, is_opimm, is_lui, is_auipc, is_jal, is_jalr, is_branch, is_load, is_store;
    wire is_csr, is_ecall, is_ebreak, is_mret, is_nop, illegal;
    wire [2:0] funct3 = ir[14:12];

    mcu_decode u_decode (
        .instr(ir), .imm(imm), .rs1(rs1), .rs2(rs2), .rd(rd),
        .is_op(is_op), .is_opimm(is_opimm), .is_lui(is_lui), .is_auipc(is_auipc),
        .is_jal(is_jal), .is_jalr(is_jalr), .is_branch(is_branch),
        .is_load(is_load), .is_store(is_store), .is_csr(is_csr),
        .is_ecall(is_ecall), .is_ebreak(is_ebreak), .is_mret(is_mret), .is_nop(is_nop),
        .illegal(illegal));

    wire is_alu   = is_op | is_opimm;
    wire is_shift = is_alu & (funct3[1:0] == 2'b01);
    wire is_less  = is_alu & (funct3[2:1] == 2'b01);      // slt, sltu
    wire is_link  = is_jal | is_jalr;                     // writes the address behind the jump

    // ---- Registers: rs1 is read in READ, rs2 in all later steps --------------------------------
    wire        rf_we;
    wire [3:0]  rf_waddr = rd;
    wire [31:0] rf_wdata;
    wire [31:0] rf_rdata;

    mcu_regfile u_regfile (
        .clk(clk), .rst_n(rst_n), .we(rf_we), .waddr(rf_waddr), .wdata(rf_wdata),
        .raddr((state == READ) ? rs1 : rs2), .rdata(rf_rdata));

    // ---- The adder and what it works on --------------------------------------------------------
    //            left       right                  left           right
    //   FETCH    pc         0          EXEC lui    0              constant
    //   NEXT     pc         4               auipc  pc             constant
    //   SHIFT    a          0               jal(r) pc             4
    //   MEM      a          constant        op     a              rs2 (branches too)
    //   JUMP     pc         constant        csrr?  a              0
    //   (jalr)   a          constant        csrr?i 0              constant
    //                                       others a              constant
    wire left_pc    = (state == FETCH) | (state == NEXT) | ((state == JUMP) & ~is_jalr)
                    | ((state == EXEC) & (is_auipc | is_link));
    wire left_a     = ~(left_pc | is_lui | (is_csr & funct3[2]));
    wire right_rs2  = (state == EXEC) & (is_op | is_branch);
    wire right_four = (state == NEXT) | ((state == EXEC) & is_link);
    wire right_imm  = (state == MEM) | (state == JUMP)
                    | ((state == EXEC) & ~(is_op | is_branch | is_link | (is_csr & ~funct3[2])));

    wire [31:0] left  = ({32{left_a}} & a) | {7'd0, {23{left_pc}} & pc, 2'd0};
    wire [31:0] right = ({32{right_rs2}} & rf_rdata) | ({32{right_imm}} & imm)
                      | {29'd0, right_four, 2'd0};

    wire [2:0]  alu_op  = funct3 & {3{(state == EXEC) & is_alu}};      // 0 = add
    wire        alu_alt = (state == EXEC) & (is_branch | is_less | (is_op & ir[30]));
    wire [31:0] y;
    wire        eq, lt, ltu;

    mcu_alu u_alu (
        .a(left), .b(right), .op(alu_op), .alt(alu_alt), .y(y), .eq(eq), .lt(lt), .ltu(ltu));

    wire shift_done  = shifts_left == 5'd0;
    wire shift_in    = ir[30] & a[31];                    // srai, sra: copy the sign

    // ---- Jumps and traps: everything that can go wrong is known in EXEC ------------------------
    // beq bne: equal or not. blt bge: less or not. Bit 0 of funct3 turns the answer around.
    wire taken = is_branch & ((funct3[2] ? (funct3[1] ? ltu : lt) : eq) ^ funct3[0]);

    // Bit 1 of the target must be 0. For jalr this is the second bit of a + constant.
    wire bad_target = ((is_jal | taken) & imm[1])
                    | (is_jalr & (a[1] ^ imm[1] ^ (a[0] & imm[0])));
    wire bad_access = (is_load | is_store)
                    & ((funct3[1:0] == 2'd1) ? y[0] : (funct3[1] & (y[1] | y[0])));
    wire csr_bad;

    wire irq_take;
    wire [31:0] irq_cause;
    wire irq_now = (state == CHECK) & irq_take;
    wire fault   = (state == EXEC)
                 & (illegal | csr_bad | is_ecall | is_ebreak | bad_target | bad_access);

    wire retire  = (state == NEXT) | (state == JUMP);     // the instruction is finished
    wire trap    = irq_now | fault;

    // 0 wrong jump target, 2 illegal, 3 ebreak, 4 wrong load, 6 wrong store, 11 ecall
    wire [3:0]  fault_cause = {is_ecall,
                               (is_load | is_store) & ~illegal,
                               illegal | csr_bad | is_ebreak | is_ecall | is_store,
                               is_ebreak | is_ecall};
    wire [31:0] trap_cause  = irq_now ? irq_cause : {28'd0, fault_cause};

    wire [31:0] csr_rvalue;
    wire [24:2] mepc;

    mcu_csr u_csr (
        .clk(clk), .rst_n(rst_n), .addr(ir[31:20]), .op(funct3[1:0] & {2{is_csr}}),
        .wants_write((funct3[1:0] == 2'd1) | (ir[19:15] != 5'd0)),
        .commit(state == EXEC), .wvalue(y), .rvalue(csr_rvalue), .bad(csr_bad),
        .trap(trap), .trap_cause(trap_cause), .mret((state == JUMP) & is_mret), .pc(pc),
        .mepc(mepc), .irq_timer(irq_timer), .irq_ext(irq_ext),
        .irq_take(irq_take), .irq_cause(irq_cause));

    // ---- Bus -----------------------------------------------------------------------------------
    assign bus_valid = (state == FETCH) | (state == MEM);
    assign bus_instr = state == FETCH;
    assign bus_seq   = bus_instr & in_sequence;
    assign bus_write = (state == MEM) & is_store;
    assign bus_size  = bus_instr ? 2'd2 : funct3[1:0];
    assign bus_addr  = y;
    assign bus_wdata = rf_rdata;

    // lb and lh copy the sign of the value into the upper bits; lbu and lhu (funct3[2]) do not.
    wire load_byte = funct3[1:0] == 2'd0;
    wire load_half = funct3[1:0] == 2'd1;
    wire load_sign = ~funct3[2] & ((load_byte & bus_rdata[7]) | (load_half & bus_rdata[15]));
    wire [31:0] load_value = {bus_rdata[31:16] | {16{load_sign}},
                              bus_rdata[15:8]  | {8{load_sign & load_byte}},
                              bus_rdata[7:0]};

    // ---- Result --------------------------------------------------------------------------------
    assign rf_wdata = ({32{~((state == MEM) | is_csr)}} & y)
                    | ({32{state == MEM}} & load_value)
                    | csr_rvalue;                                      // 0 for all but CSR
    assign rf_we = ((state == EXEC) & ~fault
                    & ((is_alu & ~is_shift) | is_lui | is_auipc | is_link | is_csr))
                 | ((state == SHIFT) & shift_done)
                 | ((state == MEM) & is_load & bus_ready);

    // ---- Steps ---------------------------------------------------------------------------------
    logic [2:0] next_state;
    always_comb
        case (state)
            CHECK:   next_state = FETCH;               // at pc, or at 0x10 after an interrupt
            FETCH:   next_state = bus_ready ? READ : FETCH;
            READ:    next_state = EXEC;
            EXEC: begin
                if (trap)                              next_state = CHECK;
                else if (is_load | is_store)           next_state = MEM;
                else if (is_shift)                     next_state = SHIFT;
                else if (is_link | is_mret | taken)    next_state = JUMP;
                else                                   next_state = NEXT;
            end
            SHIFT:   next_state = shift_done ? NEXT : SHIFT;
            MEM:     next_state = bus_ready ? NEXT : MEM;
            default: next_state = CHECK;               // NEXT and JUMP
        endcase

    always_ff @(posedge clk or negedge rst_n)
        if (!rst_n) begin
            state       <= CHECK;
            pc          <= 23'd0;
            ir          <= 32'd0;
            a           <= 32'd0;
            shifts_left <= 5'd0;
            in_sequence <= 1'b0;
        end else begin
            state <= next_state;

            if ((state == FETCH) & bus_ready) ir <= bus_rdata;

            if (state == READ)       a <= rf_rdata;
            else if (state == SHIFT) a <= funct3[2] ? {shift_in, a[31:1]} : {a[30:0], 1'b0};

            // The number of shifts is the second operand of EXEC. Other steps do not look at it.
            shifts_left <= (state == SHIFT) ? (shifts_left - 5'd1) : right[4:0];

            if (retire | trap) begin
                pc          <= trap ? 23'h4 : (is_mret ? mepc : y[24:2]);     // 23'h4 is 0x10
                in_sequence <= state == NEXT;
            end
        end

    wire _unused = &{1'b0, is_nop};
endmodule
`default_nettype wire
