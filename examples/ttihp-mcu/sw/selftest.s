# SPDX-License-Identifier: Apache-2.0
# selftest.s - does every instruction and every trap what the RISC-V manual says?
#
# Each group puts its number into tp. A wrong result jumps to fail:, which ends the simulation with
# that number; 0 means that all groups passed. Nothing here depends on time, so the processor and
# the reference model must do exactly the same steps: the testbench compares each one with
# sw/images/selftest.trace. The expected numbers were worked out by hand from the manual.
        .include "mcu.inc"

start:  li   gp, IO
        call ram_on
        j    group1

fail:   sw   tp, SIM_EXIT(gp)           # the number of the group that went wrong
1:      j    1b

# Remembers why (a4), where (a5) and mstatus (s1), then goes on behind the instruction.
trap:   csrr a4, mcause
        csrr a5, mepc
        csrr s1, mstatus
        addi t2, a5, 4
        csrw mepc, t2
        mret

# ---- 1: every register keeps its own value, x0 stays 0 ---------------------------------------
group1: li   x1,  0x00000001
        li   x2,  0x00000020
        li   x3,  0x00000400
        li   x4,  0x00008000
        li   x5,  0x00100000
        li   x6,  0x02000000
        li   x7,  0x40000000
        li   x8,  0x00000008
        li   x9,  0x00000100
        li   x10, 0x00002000
        li   x11, 0x00040000
        li   x12, 0x00800000
        li   x13, 0x10000000
        li   x14, 0x80000000
        li   x15, 0x00000002
        addi x0,  x15, 5
        add  x1,  x1, x0
        add  x1,  x1, x2
        add  x1,  x1, x3
        add  x1,  x1, x4
        add  x1,  x1, x5
        add  x1,  x1, x6
        add  x1,  x1, x7
        add  x1,  x1, x8
        add  x1,  x1, x9
        add  x1,  x1, x10
        add  x1,  x1, x11
        add  x1,  x1, x12
        add  x1,  x1, x13
        add  x1,  x1, x14
        add  x1,  x1, x15
        li   x2,  0xD294A52B            # the sum when each one was right
        li   gp, IO
        li   tp, 1
        bne  x1, x2, fail
        bnez x0, fail

# ---- 2: add, addi, sub -----------------------------------------------------------------------
        li   tp, 2
        li   a0, 0x7FFFFFFF
        li   a1, 1
        add  a2, a0, a1                 # runs over into the sign
        li   a3, 0x80000000
        bne  a2, a3, fail
        li   a0, -1
        add  a2, a0, a1
        bnez a2, fail
        sub  a2, x0, a1
        bne  a2, a0, fail
        sub  a2, a3, a1
        li   a3, 0x7FFFFFFF
        bne  a2, a3, fail
        li   a0, 0x12345678
        addi a2, a0, -2048
        li   a3, 0x12344E78
        bne  a2, a3, fail
        addi a0, a0, 2047               # the same register as source and target
        li   a3, 0x12345E77
        bne  a0, a3, fail

# ---- 3: slt, slti, sltu, sltiu ---------------------------------------------------------------
        li   tp, 3
        li   a0, -5
        li   a1, 3
        slt  a2, a0, a1                 # -5 < 3
        li   a3, 1
        bne  a2, a3, fail
        slt  a2, a1, a0
        bnez a2, fail
        slt  a2, a1, a1
        bnez a2, fail
        sltu a2, a0, a1                 # without sign -5 is very large
        bnez a2, fail
        sltu a2, a1, a0
        bne  a2, a3, fail
        sltu a2, a1, a1
        bnez a2, fail
        slti a2, a0, -4
        bne  a2, a3, fail
        slti a2, a0, -5
        bnez a2, fail
        sltiu a2, a1, -1                # -1 becomes 0xFFFFFFFF
        bne  a2, a3, fail
        sltiu a2, a0, 5
        bnez a2, fail
        sltiu a2, a1, 3
        bnez a2, fail
        li   a0, 0x80000000             # the most negative against the most positive
        li   a1, 0x7FFFFFFF
        slt  a2, a0, a1
        bne  a2, a3, fail
        sltu a2, a0, a1
        bnez a2, fail
        seqz a2, x0
        bne  a2, a3, fail
        snez a2, a0
        bne  a2, a3, fail

# ---- 4: xor, or, and -------------------------------------------------------------------------
        li   tp, 4
        li   a0, 0xFF00F0C3
        li   a1, 0x0FF0AA55
        xor  a2, a0, a1
        li   a3, 0xF0F05A96
        bne  a2, a3, fail
        or   a2, a0, a1
        li   a3, 0xFFF0FAD7
        bne  a2, a3, fail
        and  a2, a0, a1
        li   a3, 0x0F00A041
        bne  a2, a3, fail
        xori a2, a0, -1
        li   a3, 0x00FF0F3C
        bne  a2, a3, fail
        ori  a2, a0, 0x70F
        li   a3, 0xFF00F7CF
        bne  a2, a3, fail
        andi a2, a0, -256
        li   a3, 0xFF00F000
        bne  a2, a3, fail

# ---- 5: shifts -------------------------------------------------------------------------------
        li   tp, 5
        li   a0, 0x80000181
        slli a2, a0, 4
        li   a3, 0x00001810
        bne  a2, a3, fail
        srli a2, a0, 4
        li   a3, 0x08000018
        bne  a2, a3, fail
        srai a2, a0, 4
        li   a3, 0xF8000018
        bne  a2, a3, fail
        slli a2, a0, 0
        bne  a2, a0, fail
        slli a2, a0, 31
        li   a3, 0x80000000
        bne  a2, a3, fail
        srli a2, a0, 31
        li   a3, 1
        bne  a2, a3, fail
        srai a2, a0, 31
        li   a3, -1
        bne  a2, a3, fail
        li   a1, 0xFFFFFFE1             # only the lowest five bits count: 1
        sll  a2, a0, a1
        li   a3, 0x00000302
        bne  a2, a3, fail
        srl  a2, a0, a1
        li   a3, 0x400000C0
        bne  a2, a3, fail
        sra  a2, a0, a1
        li   a3, 0xC00000C0
        bne  a2, a3, fail
        li   a1, 32                     # that is 0
        sra  a2, a0, a1
        bne  a2, a0, fail
        srai a2, a3, 8
        li   a3, 0xFFC00000
        bne  a2, a3, fail

# ---- 6: lui, auipc ---------------------------------------------------------------------------
        li   tp, 6
        lui  a0, 0xFFFFF
        li   a1, -4096
        bne  a0, a1, fail
here:   auipc a0, 0
        la   a1, here
        bne  a0, a1, fail
there:  auipc a0, 0x80001
        la   a1, there
        li   a2, 0x80001000
        add  a1, a1, a2
        bne  a0, a1, fail

# ---- 7: branches, taken and not taken --------------------------------------------------------
        li   tp, 7
        li   a0, -1
        li   a1, 1
        beq  a0, a0, 1f
        j    fail7
1:      beq  a0, a1, fail7
        bne  a0, a1, 1f
        j    fail7
1:      bne  a1, a1, fail7
        blt  a0, a1, 1f
        j    fail7
1:      blt  a1, a0, fail7
        blt  a1, a1, fail7
        bge  a1, a0, 1f
        j    fail7
1:      bge  a1, a1, 1f
        j    fail7
1:      bge  a0, a1, fail7
        bltu a1, a0, 1f
        j    fail7
1:      bltu a0, a1, fail7
        bltu a0, a0, fail7
        bgeu a0, a1, 1f
        j    fail7
1:      bgeu a0, a0, 1f
        j    fail7
1:      bgeu a1, a0, fail7
        li   a2, 3                      # a loop goes backwards
1:      addi a2, a2, -1
        bgt  a2, x0, 1b
        bnez a2, fail7
        beq  x0, x0, pad1               # 1 KB ahead and back again
back1:  beq  x0, x0, pad2               # 2 KB ahead and back again
back2:  ble  a0, a1, group8
fail7:  j    fail

# ---- 8: jal, jalr ----------------------------------------------------------------------------
group8: li   tp, 8
        j    2f
1:      la   a1, 3f                     # arrives here from below
        bne  ra, a1, fail8
        j    4f
2:      jal  ra, 1b                     # backwards
3:      j    fail8
4:      la   a0, 5f
        jalr a1, 0(a0)
        j    fail8
5:      la   a2, 4b
        addi a2, a2, 12
        bne  a1, a2, fail8
        la   a0, 6f + 100
        jalr a0, -99(a0)                # target and source are the same; bit 0 is dropped
        j    fail8
6:      la   a2, 6b - 4
        bne  a0, a2, fail8
        la   a0, 7f
        li   a1, 0x80000000
        or   a0, a0, a1                 # address bits above 24 are dropped
        jr   a0
        j    fail8
7:      call add_one
        call add_one
        addi a0, a0, -2
        li   a1, 0x80000000
        sub  a0, a0, a1
        la   a1, 7b
        beq  a0, a1, group9
fail8:  j    fail
add_one:
        addi a0, a0, 1
        ret

# ---- 9: loads from the flash -----------------------------------------------------------------
group9: li   tp, 9
        la   a0, bytes
        lw   a1, 0(a0)
        li   a2, 0x8281F27F
        bne  a1, a2, fail9
        lb   a1, 0(a0)
        li   a2, 0x7F
        bne  a1, a2, fail9
        lb   a1, 1(a0)
        li   a2, -14                    # 0xF2 with its sign
        bne  a1, a2, fail9
        lb   a1, 2(a0)
        li   a2, -127
        bne  a1, a2, fail9
        lbu  a1, 3(a0)
        li   a2, 0x82
        bne  a1, a2, fail9
        lbu  a1, 1(a0)
        li   a2, 0xF2
        bne  a1, a2, fail9
        lh   a1, 0(a0)
        li   a2, 0xFFFFF27F
        bne  a1, a2, fail9
        lh   a1, 4(a0)
        li   a2, 0x3412
        bne  a1, a2, fail9
        lhu  a1, 2(a0)
        li   a2, 0x8281
        bne  a1, a2, fail9
        addi a0, a0, 2047
        lw   a1, -2043(a0)              # the second word
        li   a2, 0x78563412
        bne  a1, a2, fail9
        lw   x0, 0(gp)                  # a load into x0 changes nothing
        bnez x0, fail9
        j    group10
fail9:  j    fail
bytes:  .byte 0x7F, 0xF2, 0x81, 0x82, 0x12, 0x34, 0x56, 0x78

# ---- 10: stores and loads in the RAM ---------------------------------------------------------
group10:
        li   tp, 10
        li   sp, RAM + 0x100
        li   a0, 0x89ABCDEF
        sw   a0, 0(sp)
        sw   a0, -4(sp)
        lw   a1, 0(sp)
        bne  a0, a1, fail10
        li   a0, 0x11223344             # a byte store takes the lowest byte only
        sb   a0, 0(sp)
        lw   a1, 0(sp)
        li   a2, 0x89ABCD44
        bne  a1, a2, fail10
        sb   a0, 3(sp)
        sb   a0, 1(sp)
        sb   a0, 2(sp)
        lw   a1, 0(sp)
        li   a2, 0x44444444
        bne  a1, a2, fail10
        sh   a0, 2(sp)
        lw   a1, 0(sp)
        li   a2, 0x33444444
        bne  a1, a2, fail10
        li   a0, 0x9ABCFEDC
        sh   a0, 0(sp)
        lh   a1, 0(sp)
        li   a2, 0xFFFFFEDC
        bne  a1, a2, fail10
        lhu  a1, 0(sp)
        li   a2, 0xFEDC
        bne  a1, a2, fail10
        lb   a1, 1(sp)
        li   a2, -2
        bne  a1, a2, fail10
        lbu  a1, 1(sp)
        li   a2, 0xFE
        bne  a1, a2, fail10
        lw   a1, -4(sp)                 # the neighbour is unchanged
        li   a2, 0x89ABCDEF
        bne  a1, a2, fail10
        sw   sp, 28(sp)                 # an offset whose bits look like register x28
        lw   a1, 28(sp)
        beq  a1, sp, group11
fail10: j    fail

# ---- 11: a program in the RAM ----------------------------------------------------------------
group11:
        li   tp, 11
        la   a0, small                  # copy four instructions
        li   a1, RAM + 0x200
        li   a2, 4
1:      lw   a3, 0(a0)
        sw   a3, 0(a1)
        addi a0, a0, 4
        addi a1, a1, 4
        addi a2, a2, -1
        bnez a2, 1b
        fence.i
        li   a1, RAM + 0x200
        jalr ra, 0(a1)
        bne  a0, a1, fail11             # a0: the address where it ran
        li   a1, 43
        beq  a3, a1, group12
fail11: j    fail
small:  auipc a0, 0
        li   a3, 42
        addi a3, a3, 1
        ret

pad1:   beq  x0, x0, back1              # for group 7

# ---- 12: addresses without memory, and writes to the flash -----------------------------------
group12:
        li   tp, 12
        la   a0, bytes
        lw   a1, 0(a0)
        sw   sp, 0(a0)                  # the flash cannot be written
        sb   sp, 1(a0)
        lw   a2, 0(a0)
        bne  a1, a2, fail12
        li   a0, 0x03000000
        sw   sp, 0(a0)
        lw   a1, 0(a0)                  # nothing is there: 0
        bnez a1, fail12
        li   a0, 0x81000100             # not the RAM: all address bits count
        lw   a1, 0(a0)
        beqz a1, group13
fail12: j    fail

# ---- 13: control registers -------------------------------------------------------------------
group13:
        li   tp, 13
        li   a1, -1
        csrr a0, mie                    # values after reset
        bnez a0, fail13
        csrr a0, mepc
        bnez a0, fail13
        csrr a0, mcause
        bnez a0, fail13
        csrr a0, mstatus
        li   a2, 0x1800
        bne  a0, a2, fail13
        csrrw a0, mstatus, a1           # gives the old value, writes the new one
        bne  a0, a2, fail13
        csrrci a0, mstatus, 8
        li   a2, 0x1888                 # only bits 3 and 7 can be written
        bne  a0, a2, fail13
        csrrsi a0, mstatus, 0
        li   a2, 0x1880
        bne  a0, a2, fail13
        csrrwi a0, mstatus, 31          # 31 is a number here, not register x31
        csrr a0, mstatus
        li   a2, 0x1808
        bne  a0, a2, fail13
        li   a3, 0xFFFFFF77             # all bits except the two that exist
        csrw mstatus, a3
        csrr a0, mstatus
        li   a2, 0x1800
        bne  a0, a2, fail13
        li   a3, 0xFFFFF77F
        csrw mie, a3
        csrr a0, mie
        bnez a0, fail13
        csrw mie, a1
        csrr a0, mie
        li   a2, 0x880
        bne  a0, a2, fail13
        li   a3, 0x80
        csrrc a0, mie, a3
        bne  a0, a2, fail13
        csrrs a0, mie, a3
        li   a2, 0x800
        bne  a0, a2, fail13
        csrrw x0, mie, x0
        csrrs a0, mie, x0
        bnez a0, fail13
        csrw mip, a1                    # no interrupt is waiting, writing does nothing
        csrr a0, mip
        bnez a0, fail13
        csrrw a0, mtvec, a1             # fixed
        li   a2, 0x10
        bne  a0, a2, fail13
        csrr a0, mtvec
        bne  a0, a2, fail13
        csrw mepc, a1
        csrr a0, mepc
        li   a2, 0x01FFFFFC
        bne  a0, a2, fail13
        li   a0, 0x1234
        csrrw a0, mepc, a0              # swap with one register
        bne  a0, a2, fail13
        csrrc a0, mepc, a1
        li   a2, 0x1234
        bne  a0, a2, fail13
        csrw mcause, a1
        csrr a0, mcause
        li   a2, 0x8000000F
        bne  a0, a2, fail13
        csrw mcause, x0
        csrr a0, mcause
        bnez a0, fail13
        csrw mtval, a1
        csrr a0, mtval
        bnez a0, fail13
        csrrw a0, misa, x0
        li   a2, 0x40000010             # 32 bits, letter E
        bne  a0, a2, fail13
        csrr a0, misa
        bne  a0, a2, fail13
        csrr a0, mhartid
        bnez a0, fail13
        csrrc a0, mvendorid, x0         # x0 means: do not write, so this is allowed
        bnez a0, fail13
        csrrsi a0, marchid, 0
        bnez a0, fail13
        csrrci a0, mimpid, 0
        beqz a0, group14
fail13: j    fail

# ---- 14: traps that the program asks for, and mstatus around them ----------------------------
group14:
        li   tp, 14
        csrw mstatus, x0
1:      ecall
        li   a0, 11
        bne  a4, a0, fail14
        la   a0, 1b
        bne  a5, a0, fail14
        li   a0, 0x1800                 # inside: interrupts off, they were off before
        bne  s1, a0, fail14
        csrr a1, mstatus
        li   a0, 0x1880                 # after mret
        bne  a1, a0, fail14
        csrrsi x0, mstatus, 8
1:      ebreak
        li   a0, 3
        bne  a4, a0, fail14
        la   a0, 1b
        bne  a5, a0, fail14
        li   a0, 0x1880                 # inside: off now, on before
        bne  s1, a0, fail14
        csrr a1, mstatus
        li   a0, 0x1888
        bne  a1, a0, fail14
        csrr a1, mtval
        bnez a1, fail14
        wfi                             # these three do nothing
        fence
        fence.i
        csrw mstatus, x0
        csrw mie, x0
        j    group15
fail14: j    fail

# ---- 15: wrong addresses ---------------------------------------------------------------------
group15:
        li   tp, 15
        li   a0, 0x600DF00D
        sw   a0, 0(sp)
        mv   a1, a0
        li   a2, 4                      # cause of a wrong load
        li   a4, 0
        lw   a1, 1(sp)
        bne  a4, a2, fail15
        li   a4, 0
        lw   a1, 2(sp)
        bne  a4, a2, fail15
        li   a4, 0
        lw   a1, 3(sp)
        bne  a4, a2, fail15
        li   a4, 0
        lh   a1, 1(sp)
        bne  a4, a2, fail15
        li   a4, 0
1:      lhu  a1, 3(sp)
        bne  a4, a2, fail15
        bne  a1, a0, fail15             # the register has its old value
        la   a3, 1b
        bne  a5, a3, fail15
        li   a2, 6                      # cause of a wrong store
        li   a4, 0
        sw   a2, 1(sp)
        bne  a4, a2, fail15
        li   a4, 0
        sw   a2, 2(sp)
        bne  a4, a2, fail15
        li   a4, 0
        sh   a2, 1(sp)
        bne  a4, a2, fail15
        li   a4, 0
        sh   a2, 3(sp)
        bne  a4, a2, fail15
        lw   a1, 0(sp)                  # the memory is unchanged
        bne  a1, a0, fail15
        mv   ra, a0
        li   a4, -1
1:      .word 0x006000EF                # jal ra, 1b + 6
        bnez a4, fail15                 # cause 0
        la   a3, 1b
        bne  a5, a3, fail15
        li   a4, -1
        la   a1, 1b + 2
        jalr ra, 0(a1)
        bnez a4, fail15
        bne  ra, a0, fail15             # no return address was written
        li   a4, -1
        .word 0x00000363                # beq x0, x0 to an address 6 further on
        bnez a4, fail15
        li   a4, -1
        .word 0x00001363                # bne x0, x0: not taken, so no trap
        bge  a4, x0, fail15
        j    group16
fail15: j    fail

pad2:   beq  x0, x0, back2              # for group 7

# ---- 16: words that are no instruction of this chip ------------------------------------------
group16:
        li   tp, 16
        li   a2, 2                      # the cause
        li   t0, 0x600DF00D
        mv   a0, t0
        li   a4, 0
        .word 0x00000000                # all bits 0
        bne  a4, a2, fail16
        li   a4, 0
        .word 0xFFFFFFFF                # all bits 1
        bne  a4, a2, fail16
        li   a4, 0
        .word 0x00000833                # add x16, x0, x0
        bne  a4, a2, fail16
        li   a4, 0
        .word 0x000802B3                # add t0, x16, x0
        bne  a4, a2, fail16
        li   a4, 0
        .word 0x010002B3                # add t0, x0, x16
        bne  a4, a2, fail16
        li   a4, 0
        .word 0x01412023                # sw x20, 0(sp)
        bne  a4, a2, fail16
        li   a4, 0
        .word 0x000A8463                # beq x21, x0, 8 further on
        bne  a4, a2, fail16
        li   a4, 0
        .word 0x00000837                # lui x16, 0
        bne  a4, a2, fail16
        li   a4, 0
        .word 0x027302B3                # mul t0, t1, t2
        bne  a4, a2, fail16
        li   a4, 0
        .word 0x02129293                # slli with a sixth shift bit
        bne  a4, a2, fail16
        li   a4, 0
        .word 0x00013283                # ld t0, 0(sp)
        bne  a4, a2, fail16
        li   a4, 0
        .word 0x000010E7                # jalr with the wrong function number
        bne  a4, a2, fail16
        li   a4, 0
        .word 0x00002063                # a branch that does not exist
        bne  a4, a2, fail16
        li   a4, 0
        .word 0x10200073                # sret: there is no supervisor mode
        bne  a4, a2, fail16
        li   a4, 0
        csrrw t0, 0x340, x0             # mscratch: this chip does not have it
        bne  a4, a2, fail16
        li   a4, 0
        csrr t0, 0xC00                  # cycle: neither
        bne  a4, a2, fail16
        li   a4, 0
        csrrw t0, mhartid, x0           # writing a register that is read only
        bne  a4, a2, fail16
        li   a4, 0
        csrrsi t0, marchid, 1
        bne  a4, a2, fail16
        li   a4, 0
        li   a1, 0
1:      csrrs t0, mvendorid, a1         # a1 is 0, but only x0 means "do not write"
        bne  a4, a2, fail16
        la   a3, 1b
        bne  a5, a3, fail16
        bne  t0, a0, fail16             # none of them wrote t0

        sw   x0, SIM_EXIT(gp)           # passed
1:      j    1b
fail16: j    fail
