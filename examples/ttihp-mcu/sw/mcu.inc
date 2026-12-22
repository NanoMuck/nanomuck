# SPDX-License-Identifier: Apache-2.0
# mcu.inc - names of the chip registers, the first instructions, and two helpers.
# Every program starts with   .include "mcu.inc"   and has the labels  start  and  trap .

# ---- addresses -------------------------------------------------------------------------------
        .equ RAM,          0x01000000   # 8 MB of memory for data; needs  call ram_on  first
        .equ IO,           0x02000000   # the registers below are at IO + offset
        .equ GPIO_OUT,     0x00         # output pins uo[7:0]; bit 4 belongs to the UART
        .equ GPIO_IN,      0x04         # input pins ui[7:0]
        .equ GPIO_RISE,    0x08         # 1 = this pin went from 0 to 1; write 1 to clear
        .equ GPIO_IE,      0x0C         # which GPIO_RISE bits interrupt
        .equ UART_DATA,    0x10         # read: last byte received; write: send a byte
        .equ UART_STATUS,  0x14         # bit 0 ready to send, bit 1 byte waiting, bit 2 byte lost
        .equ UART_DIV,     0x18         # clocks per bit
        .equ UART_IE,      0x1C         # bit 0: interrupt while a byte waits
        .equ TIME,         0x20         # counts clocks
        .equ TIMECMP,      0x24         # alarm when TIME gets this value; writing clears the alarm
        .equ TIMER_STATUS, 0x28         # bit 0: alarm
        .equ RAM_CMD,      0x30         # write: send one byte as a command to the RAM chip
        .equ ID,           0x34         # reads 0x53424D31, the letters SBM1
        .equ SIM_EXIT,     0xFC         # simulation only: ends the test, 0 = passed

# ---- address 0: the processor starts here ----------------------------------------------------
reset:  j    start
        .org 0x10                       # every trap and every interrupt comes here
        j    trap

# ---- send: waits until the UART is free, then sends the byte in a0. Needs gp = IO, uses t0 ----
send:   lw   t0, UART_STATUS(gp)
        andi t0, t0, 1
        beqz t0, send
        sw   a0, UART_DATA(gp)
        ret

# ---- ram_on: wakes the RAM chip up. Once, before the first use. Needs gp = IO, uses t0 ---------
# The chip wants 150 us after power-up. 20 rounds are about 4,000 clocks: 160 us at 25 MHz.
ram_on: li   t0, 20
1:      addi t0, t0, -1
        bnez t0, 1b
        li   t0, 0x66                   # "allow a reset"
        sw   t0, RAM_CMD(gp)
        li   t0, 0x99                   # "reset"
        sw   t0, RAM_CMD(gp)
        ret

# ---- the program follows ---------------------------------------------------------------------
