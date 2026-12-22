# SPDX-License-Identifier: Apache-2.0
# mcu.inc - the clock, names of the chip registers, the first instructions, and two helpers.
# Every program starts with   .include "mcu.inc"   and has the labels  start  and  trap .

# ---- the clock -------------------------------------------------------------------------------
# The only place where the programs learn how fast the clock is. The assembler cannot divide, so
# the three numbers are written out. With another clock, work out all three again.
        .equ CLOCK_HZ,     12500000     # 12.5 MHz: one clock takes 80 ns
        .equ CLOCKS_500MS, 6250000      # CLOCK_HZ / 2: half a second
        .equ CLOCKS_BIT,   109          # CLOCK_HZ / 115200 = 108.5: one bit on the UART

# ---- addresses -------------------------------------------------------------------------------
        .equ RAM,          0x01000000   # 128 KB of memory for data; call ram_on first
        .equ IO,           0x02000000   # the registers below are at IO + offset
        .equ GPIO_OUT,     0x00         # outputs, bidir_PAD[7:0]; bit 4 is not used and stays 0
        .equ GPIO_IN,      0x04         # inputs, bidir_PAD[20:13]; bit 3 is the UART line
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

# ---- ram_on: once, before the first use of the RAM. Needs gp = IO, uses t0 ---------------------
# The RAM (23LC1024) can also talk over two or four data wires. It starts with one, as this chip
# needs it. The byte FFh brings it back to this mode, in case that anything changed it.
ram_on: li   t0, 0xFF
        sw   t0, RAM_CMD(gp)
        ret

# ---- the program follows ---------------------------------------------------------------------
