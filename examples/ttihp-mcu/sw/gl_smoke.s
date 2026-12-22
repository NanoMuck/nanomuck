# SPDX-License-Identifier: Apache-2.0
# gl_smoke.s - a short program for the test of the finished gates (test/test.py). It touches every
# part of the chip once and shows everything at the pins:
#   sends "SBM1 OK": SBM1 is read from the register ID, O is sent after a good RAM write and read
#   (else ?), K is sent by the timer interrupt. Then the outputs show the opposite of the inputs.
#   python3 sw/asm.py sw/gl_smoke.s --embed test/test.py
        .include "mcu.inc"

start:  li   gp, IO
        li   t0, 16
        sw   t0, UART_DIV(gp)

        lw   s0, ID(gp)                 # four letters, the first one in bits 31:24
        li   s1, 4
1:      srli a0, s0, 24
        call send
        slli s0, s0, 8
        addi s1, s1, -1
        bnez s1, 1b
        li   a0, ' '
        call send

        call ram_on
        li   a1, RAM + 0x40
        li   a2, 0x5AC3960F
        sw   a2, (a1)
        sb   a1, 1(a1)                  # byte 1 becomes 0x40
        li   a2, 0x5AC3400F
        lw   a3, (a1)
        li   a0, 'O'
        beq  a2, a3, 2f
        li   a0, '?'
2:      call send

        lw   t0, TIME(gp)
        addi t0, t0, 2000
        sw   t0, TIMECMP(gp)
        li   t0, 1<<7
        csrw mie, t0
        csrrsi x0, mstatus, 8
3:      beqz s1, 3b                     # until the interrupt sets s1

        li   a0, '\r'
        call send
        li   a0, '\n'
        call send
4:      lw   t0, GPIO_IN(gp)
        not  t0, t0
        sw   t0, GPIO_OUT(gp)
        j    4b

trap:   li   a0, 'K'
        call send
        li   s1, 1
        csrw mie, x0                    # no more alarms
        mret
