# SPDX-License-Identifier: Apache-2.0
# cocotb test for tt_um_wafersmith_counter (runs in Tiny Tapeout's test workflow).
#
# Inputs change and outputs are checked on the falling edge, half a cycle after the rising
# edge that updates the counter. Reading right at the rising edge would see the value from
# before that edge (the register updates after cocotb resumes), and would fail by one.

import cocotb
from cocotb.clock import Clock
from cocotb.triggers import ClockCycles, FallingEdge


@cocotb.test()
async def test_counter(dut):
    cocotb.start_soon(Clock(dut.clk, 10, unit="us").start())
    dut.ena.value = 1
    dut.ui_in.value = 0
    dut.uio_in.value = 0
    dut.rst_n.value = 0
    await ClockCycles(dut.clk, 5)
    await FallingEdge(dut.clk)
    dut.rst_n.value = 1
    await ClockCycles(dut.clk, 1)
    await FallingEdge(dut.clk)
    assert int(dut.uo_out.value) == 0

    dut.ui_in.value = 0b01          # enable, count up
    await ClockCycles(dut.clk, 5)
    await FallingEdge(dut.clk)
    assert int(dut.uo_out.value) == 5

    dut.ui_in.value = 0b11          # enable, count down
    await ClockCycles(dut.clk, 2)
    await FallingEdge(dut.clk)
    assert int(dut.uo_out.value) == 3

    dut.ui_in.value = 0             # hold
    await ClockCycles(dut.clk, 3)
    await FallingEdge(dut.clk)
    assert int(dut.uo_out.value) == 3
    assert int(dut.uio_oe.value) == 0
