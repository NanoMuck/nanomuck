# SPDX-License-Identifier: Apache-2.0
# hello.s - the first program: says hello over the UART, then blinks output 0 for ever.
#
# Needs only the program memory. 115200 baud, and a change every half second.
#   python3 sw/asm.py sw/hello.s                                     for the chip
#   python3 sw/asm.py sw/hello.s -D FAST=1 -o sw/images/hello_sim    short times for the simulation
        .include "mcu.inc"

        .equ FAST, 0
        .equ HALF_SECOND, CLOCKS_500MS - FAST*(CLOCKS_500MS - 3000)   # between two changes
        .equ DIVIDER, CLOCKS_BIT - FAST*(CLOCKS_BIT - 16)             # clocks per UART bit

start:  li   gp, IO                     # gp: address of all chip registers
        li   t0, DIVIDER
        sw   t0, UART_DIV(gp)

        la   s0, text                   # s0: the next letter
letter: lbu  a0, (s0)
        beqz a0, ready                  # the text ends with a 0
        call send
        addi s0, s0, 1
        j    letter

ready:  lw   s1, TIME(gp)               # s1: time of the last change
        li   a1, HALF_SECOND
        li   a2, 0                      # a2: what the pins show
wait:   lw   t0, TIME(gp)
        sub  t0, t0, s1                 # so long ago was the last change
        bltu t0, a1, wait
        add  s1, s1, a1
        xori a2, a2, 1
        sw   a2, GPIO_OUT(gp)           # output 0 changes
        li   a0, '.'
        call send
        j    wait

trap:   j    trap                       # this program causes no trap

text:   .asciz "Hello from my chip!\r\n"
