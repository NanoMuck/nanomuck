# SPDX-License-Identifier: Apache-2.0
# interrupts.s - three things at the same time, each with its own interrupt.
#
#   timer     changes output 0 every half second
#   UART      sends every byte back that arrives
#   input 0   counts how often it went from 0 to 1 and shows the count on outputs 3 to 1
#
# It first sends "Ready". The main program only looks at its own registers: an interrupt must not
# change them. If one is wrong, output 7 goes to 1. The registers are kept on a stack in RAM.
#   python3 sw/asm.py sw/interrupts.s                                      for the chip
#   python3 sw/asm.py sw/interrupts.s -D FAST=1 -o sw/images/interrupts_sim   for the simulation
        .include "mcu.inc"

        .equ FAST, 0
        .equ PERIOD, CLOCKS_500MS - FAST*(CLOCKS_500MS - 10000)       # between two timer alarms
        .equ DIVIDER, CLOCKS_BIT - FAST*(CLOCKS_BIT - 16)             # clocks per UART bit
        .equ STACK, RAM + 0x1000                                      # grows down from here
        .equ PATTERN, 0x5AC3960F

start:  li   gp, IO
        li   t0, DIVIDER
        sw   t0, UART_DIV(gp)
        call ram_on
        li   sp, STACK

        la   s0, text
letter: lbu  a0, (s0)
        beqz a0, enable
        call send
        addi s0, s0, 1
        j    letter

enable: li   t0, 1
        sw   t0, GPIO_RISE(gp)          # forget an edge from before
        sw   t0, GPIO_IE(gp)            # pin 0 may interrupt
        sw   t0, UART_IE(gp)            # a received byte may interrupt
        lw   t0, TIME(gp)
        li   t1, PERIOD
        add  t0, t0, t1
        sw   t0, TIMECMP(gp)            # first alarm
        li   t0, 1<<7 | 1<<11
        csrw mie, t0                    # timer and external interrupts
        li   s1, PATTERN
        mv   t0, s1                     # the four registers that trap: uses
        mv   t1, s1
        mv   a0, s1
        mv   ra, s1
        csrrsi x0, mstatus, 8           # interrupts on

main:   bne  t0, s1, broken
        bne  t1, s1, broken
        bne  a0, s1, broken
        bne  ra, s1, broken
        j    main

# ---- every interrupt comes here --------------------------------------------------------------
trap:   addi sp, sp, -16
        sw   ra, 0(sp)
        sw   t0, 4(sp)
        sw   t1, 8(sp)
        sw   a0, 12(sp)
        csrr t0, mcause
        li   t1, 0x80000007
        beq  t0, t1, timer
        li   t1, 0x8000000B
        bne  t0, t1, broken             # not an interrupt: a mistake in the program

        lw   t0, UART_STATUS(gp)
        andi t0, t0, 2
        beqz t0, pin                    # no byte is waiting
        lw   a0, UART_DATA(gp)
        call send                       # the same byte back

pin:    lw   t0, GPIO_RISE(gp)
        andi t0, t0, 1
        beqz t0, done
        sw   t0, GPIO_RISE(gp)          # seen: clear it
        lw   t0, GPIO_OUT(gp)
        andi t1, t0, 1                  # keep the blinking pin
        addi t0, t0, 2                  # count in bits 3:1
        andi t0, t0, 0x0E
        or   t0, t0, t1
        sw   t0, GPIO_OUT(gp)
        j    done

timer:  lw   t0, TIMECMP(gp)
        li   t1, PERIOD
        add  t0, t0, t1
        sw   t0, TIMECMP(gp)            # next alarm; this also clears the old one
        lw   t0, GPIO_OUT(gp)
        xori t0, t0, 1
        sw   t0, GPIO_OUT(gp)

done:   lw   ra, 0(sp)
        lw   t0, 4(sp)
        lw   t1, 8(sp)
        lw   a0, 12(sp)
        addi sp, sp, 16
        mret

broken: csrrci x0, mstatus, 8           # interrupts off
        li   t0, 0x80
        sw   t0, GPIO_OUT(gp)           # output 7: something is wrong
        li   t0, 1
        sw   t0, SIM_EXIT(gp)
1:      j    1b

text:   .asciz "Ready\r\n"
