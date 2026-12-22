// mcu_csr: the control and status registers (CSRs) for traps and interrupts in machine mode.
// SPDX-License-Identifier: Apache-2.0
//
// Real registers: mstatus (bits 3 and 7), mie (bits 7 and 11), mepc (bits 24:2), mcause (31, 3:0).
// mip shows the two interrupt lines. The rest is fixed; writes to mip, mtval, mtvec and misa are
// ignored. Every other number, and a write to a read-only CSR, is "bad": an illegal instruction.
`default_nettype none

module mcu_csr (
    input  wire         clk,
    input  wire         rst_n,
    input  wire  [11:0] addr,
    input  wire  [1:0]  op,            // 0 none, 1 write, 2 set bits, 3 clear bits
    input  wire         wants_write,   // the instruction wants to change the CSR
    input  wire         commit,        // 1 for one clock: do it now
    input  wire  [31:0] wvalue,
    output logic [31:0] rvalue,        // the old value; 0 when op is 0
    output logic        bad,           // unknown CSR, or a write to a read-only one
    input  wire         trap,          // 1 for one clock: save pc and cause, interrupts off
    input  wire  [31:0] trap_cause,
    input  wire         mret,          // 1 for one clock: back from the trap
    input  wire  [24:2] pc,
    output logic [24:2] mepc,
    input  wire         irq_timer,
    input  wire         irq_ext,
    output logic        irq_take,      // an interrupt is waiting and allowed
    output logic [31:0] irq_cause
);
    logic       mstatus_mie;           // interrupts allowed
    logic       mstatus_mpie;          // the value of mstatus_mie before the trap
    logic       mie_timer;
    logic       mie_ext;
    logic [4:0] mcause;                // bit 4: interrupt; bits 3:0: number

    wire used           = op != 2'd0;
    wire is_mstatus     = used & (addr == 12'h300);
    wire is_misa        = used & (addr == 12'h301);
    wire is_mie         = used & (addr == 12'h304);
    wire is_mtvec       = used & (addr == 12'h305);
    wire is_mepc        = used & (addr == 12'h341);
    wire is_mcause      = used & (addr == 12'h342);
    wire is_mtval       = used & (addr == 12'h343);
    wire is_mip         = used & (addr == 12'h344);
    wire is_information = used & ((addr == 12'hF11) | (addr == 12'hF12)       // always 0, read-only
                                | (addr == 12'hF13) | (addr == 12'hF14));

    wire known = is_mstatus | is_misa | is_mie | is_mtvec | is_mepc | is_mcause | is_mtval | is_mip
               | (is_information & ~wants_write);
    assign bad = used & ~known;

    assign rvalue = ({32{is_mstatus}} & {19'd0, 2'b11, 3'd0, mstatus_mpie, 3'd0, mstatus_mie, 3'd0})
                  | ({32{is_misa}}    & 32'h4000_0010)                        // 32 bits, RV32E
                  | ({32{is_mie}}     & {20'd0, mie_ext, 3'd0, mie_timer, 7'd0})
                  | ({32{is_mtvec}}   & 32'h0000_0010)
                  | ({32{is_mepc}}    & {7'd0, mepc, 2'd0})
                  | ({32{is_mcause}}  & {mcause[4], 27'd0, mcause[3:0]})
                  | ({32{is_mip}}     & {20'd0, irq_ext, 3'd0, irq_timer, 7'd0});

    // Setting or clearing no bits (x0) writes the old value back, which changes nothing.
    wire [31:0] new_value = (op == 2'd3) ? (rvalue & ~wvalue)
                                         : (wvalue | (rvalue & {32{op[1]}}));

    always_ff @(posedge clk or negedge rst_n)
        if (!rst_n) begin
            mstatus_mie  <= 1'b0;
            mstatus_mpie <= 1'b0;
            mie_timer    <= 1'b0;
            mie_ext      <= 1'b0;
            mepc         <= 23'd0;
            mcause       <= 5'd0;
        end else if (trap) begin            // a trap wins: the instruction writes nothing
            mepc         <= pc;
            mcause       <= {trap_cause[31], trap_cause[3:0]};
            mstatus_mpie <= mstatus_mie;
            mstatus_mie  <= 1'b0;
        end else if (mret) begin
            mstatus_mie  <= mstatus_mpie;
            mstatus_mpie <= 1'b1;
        end else if (commit) begin
            if (is_mstatus) begin
                mstatus_mie  <= new_value[3];
                mstatus_mpie <= new_value[7];
            end
            if (is_mie) begin
                mie_timer <= new_value[7];
                mie_ext   <= new_value[11];
            end
            if (is_mepc)   mepc   <= new_value[24:2];
            if (is_mcause) mcause <= {new_value[31], new_value[3:0]};
        end

    // The pin and UART interrupt (11) goes before the timer interrupt (7).
    wire ext_waits = mie_ext & irq_ext;
    assign irq_take  = mstatus_mie & (ext_waits | (mie_timer & irq_timer));
    assign irq_cause = ext_waits ? 32'h8000_000B : 32'h8000_0007;

    wire _unused = &{1'b0, trap_cause[30:4], new_value[30:25]};
endmodule
`default_nettype wire
