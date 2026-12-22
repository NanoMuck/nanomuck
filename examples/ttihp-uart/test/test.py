# SPDX-License-Identifier: Apache-2.0
# cocotb test for tt_um_wafersmith_uart (runs in Tiny Tapeout's test workflow, and there also on
# the gates of the finished chip).
#
# It does what a program on a computer does: it puts bytes on the line and reads the answers.
# Nothing inside the chip is looked at. Pins change and are read at the falling clock edge, half a
# clock away from the edge where the registers change.

import re
from pathlib import Path

import cocotb
from cocotb.clock import Clock
from cocotb.triggers import ClockCycles, FallingEdge, Timer

CLOCK_US = 10
CONFIG = (Path(__file__).resolve().parent.parent / "src" / "uart_config.vh").read_text()


def setting(name):
    """A default from src/uart_config.vh, for example 16 from 8'd16."""
    return int(re.search(rf"`define {name} \d'd(\d+)", CONFIG)[1])


BIT_US = setting("UART_CLOCKS_PER_BIT") * CLOCK_US
PARITY = setting("UART_PARITY")


def frame(value):
    """The bits of one byte on the line: start, data with the lowest first, parity, stop."""
    data = [(value >> i) & 1 for i in range(8)]
    parity = [(sum(data) + (PARITY == 1)) % 2] if PARITY else []
    return [0, *data, *parity, 1]


async def send(dut, values):
    for value in values:
        for bit in frame(value):
            dut.ui_in.value = bit << 3
            await Timer(BIT_US, unit="us")


def tx(dut):
    return (int(dut.uo_out.value) >> 4) & 1


async def receive(dut):
    while tx(dut):
        await FallingEdge(dut.clk)
    await Timer(BIT_US // 2, unit="us")     # the middle of the start bit
    bits = [tx(dut)]
    for _ in frame(0)[1:]:
        await Timer(BIT_US, unit="us")
        bits.append(tx(dut))
    value = sum(bit << i for i, bit in enumerate(bits[1:9]))
    assert bits == frame(value), f"not a frame: {bits}"
    return value


@cocotb.test(timeout_time=1000, timeout_unit="ms")
async def test_echo(dut):
    cocotb.start_soon(Clock(dut.clk, CLOCK_US, unit="us").start())
    dut.ena.value = 1
    dut.ui_in.value = 1 << 3                # the line is quiet
    dut.uio_in.value = 0
    dut.rst_n.value = 0
    await ClockCycles(dut.clk, 5)
    await FallingEdge(dut.clk)
    dut.rst_n.value = 1
    await ClockCycles(dut.clk, 5)
    await FallingEdge(dut.clk)

    values = [i * 17 for i in range(16)]    # 00, 11, 22 ... FF
    cocotb.start_soon(send(dut, values))    # without a pause between two bytes
    for value in values:
        assert await receive(dut) == (value + 1) % 256
    assert int(dut.uio_oe.value) == 0
