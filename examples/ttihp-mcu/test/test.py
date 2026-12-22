# SPDX-License-Identifier: Apache-2.0
# cocotb test for tt_um_wafersmith_mcu (runs in Tiny Tapeout's test workflow, and there also on
# the gates of the finished chip).
#
# It stands for the board: a flash chip with a program, a RAM chip and a computer at the UART. Only
# pins are used, nothing inside the chip is looked at. Pins are read and changed at the falling
# clock edge, half a clock away from the edge where the registers change.
#
# The program is sw/gl_smoke.s. After a change of it, build it again and put it in here with
#   python3 sw/asm.py sw/gl_smoke.s --embed test/test.py

import cocotb
from cocotb.clock import Clock
from cocotb.triggers import ClockCycles, FallingEdge, Timer

# BEGIN PROGRAM
PROGRAM_HEX = (
    "6f0080040000000000000000000000006f00c00d83a2410193f21200e38c02fe"
    "23a8a10067800000930240019382f2ffe39e02fe9302600623a8510293029009"
    "23a8510267800000b70100029302000123ac510003a441039304400013558401"
    "eff05ffb131484009384f4ffe39804fe13050002eff01ffaeff01ffbb7050001"
    "938505043796c35a1306f66023a0c500a380b5003746c35a1306f60083a60500"
    "1305f0046304d6001305f003eff09ff683a201029382027d23a2510293020008"
    "7390423073600430638004001305d000eff05ff41305a000eff0dff383a24100"
    "93c2f2ff23a051006ff05fff1305b004eff05ff2930410007310403073002030"
)
# END PROGRAM

CLOCK_NS = 40                   # 25 MHz
BIT_CLOCKS = 16                 # the program sets UART_DIV to 16
FLASH_SELECT, MOSI, MISO, SCK, WP, HOLD, RAM_SELECT, RAM_B_SELECT = range(8)  # the uio pins
UART_IDLE = 1 << 3              # ui[3] rests at 1


class Chip:
    """One memory chip on the SPI wires: it takes a bit when SCK rises, shows one when SCK falls."""

    def __init__(self, name, data, empty):
        self.name, self.data = name, data
        self.empty = empty      # what a byte reads that was never written
        self.awake = False      # flash: the byte FFh came. RAM: the bytes 66h and 99h came
        self.last = None        # the last single byte
        self.writes = 0
        self.received = None    # bits since the select went to 0

    def step(self, selected, sck_rises, sck_falls, mosi):
        """The bit on MISO, or None while the chip does not drive it."""
        if not selected:
            if self.received is not None:
                self.finish()
            self.received = None
            return None
        if self.received is None:
            self.received, self.miso = [], None
        if sck_rises:
            self.received.append(mosi)
        count = len(self.received)
        if sck_falls and count >= 32 and self.byte(0) == 0x03:
            assert self.awake, f"{self.name}: a read before the chip was woken up"
            place = int.from_bytes(bytes(self.byte(i) for i in (1, 2, 3)), "big") + count // 8 - 4
            self.miso = self.data.get(place, self.empty) >> (7 - count % 8) & 1
        return self.miso

    def byte(self, number):
        bits = self.received[8 * number : 8 * number + 8]
        return sum(bit << (7 - i) for i, bit in enumerate(bits))

    def finish(self):
        """The select went back to 1."""
        assert self.received and len(self.received) % 8 == 0, f"{self.name}: not whole bytes"
        values = [self.byte(i) for i in range(len(self.received) // 8)]
        if len(values) == 1:
            if self.name == "flash":
                assert values == [0xFF], f"flash: unknown command {values[0]:02x}"
                self.awake = True
            else:
                assert values[0] in (0x66, 0x99), f"RAM: unknown command {values[0]:02x}"
                self.awake = self.awake or (self.last == 0x66 and values[0] == 0x99)
            self.last = values[0]
        else:
            self.last = None
            known = (0x03,) if self.name == "flash" else (0x02, 0x03)
            assert values[0] in known, f"{self.name}: unknown command {values[0]:02x}"
            assert len(values) > 4, f"{self.name}: a read or write without data"
            if values[0] == 0x02:
                assert self.awake, "RAM: a write before the chip was woken up"
                place = int.from_bytes(bytes(values[1:4]), "big")
                self.data.update({place + i: value for i, value in enumerate(values[4:])})
                self.writes += 1


async def board(dut, flash, ram):
    """Answer the chip at every falling clock edge."""
    old_sck, old_miso = 0, None
    while True:
        await FallingEdge(dut.clk)
        if int(dut.uio_oe.value) == 0:      # in reset the wires do not belong to the chip
            continue
        pins = int(dut.uio_out.value)
        pin = [pins >> i & 1 for i in range(8)]
        assert pin[FLASH_SELECT] or pin[RAM_SELECT], "flash and RAM are selected together"
        assert pin[WP] and pin[HOLD] and pin[RAM_B_SELECT], "uio[4], uio[5] and uio[7] must stay 1"
        sck = pin[SCK]
        rises, falls = sck and not old_sck, old_sck and not sck
        old_sck = sck
        selected = not (pin[FLASH_SELECT] and pin[RAM_SELECT])
        assert selected or not rises, "SCK runs, but no memory is selected"
        answers = [
            flash.step(not pin[FLASH_SELECT], rises, falls, pin[MOSI]),
            ram.step(not pin[RAM_SELECT], rises, falls, pin[MOSI]),
        ]
        miso = next((bit for bit in answers if bit is not None), 1)
        if miso != old_miso:
            dut.uio_in.value = miso << MISO
            old_miso = miso


def uart(dut):
    return int(dut.uo_out.value) >> 4 & 1


async def receive(dut):
    """The next byte that the chip sends."""
    for _ in range(20_000):
        if not uart(dut):
            break
        await FallingEdge(dut.clk)
    assert not uart(dut), "nothing comes from the UART (uo[4]) for 20,000 clocks"
    await ClockCycles(dut.clk, BIT_CLOCKS // 2)     # the middle of the start bit
    bits = []
    for _ in range(10):
        await FallingEdge(dut.clk)
        bits.append(uart(dut))
        await ClockCycles(dut.clk, BIT_CLOCKS)
    assert bits[0] == 0 and bits[9] == 1, f"not a byte with a start and a stop bit: {bits}"
    return sum(bit << i for i, bit in enumerate(bits[1:9]))


@cocotb.test(timeout_time=10, timeout_unit="ms")
async def test_program(dut):
    program = bytes.fromhex(PROGRAM_HEX)
    assert program, (
        "There is no program in test.py yet. "
        "Run: python3 sw/asm.py sw/gl_smoke.s --embed test/test.py"
    )
    flash, ram = Chip("flash", dict(enumerate(program)), 0xFF), Chip("RAM", {}, 0xA5)

    # In reset the chip lets go of all uio pins, also before the first clock edge.
    dut.ena.value = 1
    dut.clk.value = 0
    dut.ui_in.value = UART_IDLE
    dut.uio_in.value = 1 << MISO
    dut.rst_n.value = 0
    await Timer(100, unit="ns")
    assert int(dut.uio_oe.value) == 0, "uio_oe has to be 0 in reset"

    cocotb.start_soon(Clock(dut.clk, CLOCK_NS, unit="ns").start())
    await ClockCycles(dut.clk, 10)
    await FallingEdge(dut.clk)
    for pins in (dut.uo_out, dut.uio_out, dut.uio_oe):
        assert pins.value.is_resolvable, f"unknown outputs after 10 clocks of reset: {pins.value}"
    assert int(dut.uio_oe.value) == 0, "uio_oe has to be 0 in reset"
    assert uart(dut) == 1, "the UART line has to rest at 1"
    cocotb.start_soon(board(dut, flash, ram))
    dut.rst_n.value = 1
    await ClockCycles(dut.clk, 4)
    await FallingEdge(dut.clk)
    assert int(dut.uio_oe.value) == 0b1111_1011, "uio_oe is wrong after the reset"

    # SBM1 is read from the register ID. O comes after a good write and read of the RAM. K is sent
    # by the timer interrupt.
    sent = bytes([await receive(dut) for _ in range(9)])
    assert sent == b"SBM1 OK\r\n", f"the chip sent {sent}"
    assert ram.writes, "the program did not write to the RAM"

    # Now the outputs show the opposite of the inputs. uo[4] stays the UART line.
    for value in (0x00, 0xFF, 0x5A, 0xA5):
        dut.ui_in.value = value | UART_IDLE
        await ClockCycles(dut.clk, 2000)
        await FallingEdge(dut.clk)
        outputs = int(dut.uo_out.value)
        assert outputs | 1 << 4 == ~(value | UART_IDLE) & 0xFF | 1 << 4, (
            f"inputs {value | UART_IDLE:08b} give outputs {outputs:08b}"
        )

    # A reset in the middle of the work, too, lets go of all uio pins at once.
    dut.rst_n.value = 0
    await Timer(10, unit="ns")
    assert int(dut.uio_oe.value) == 0, "uio_oe has to be 0 in reset"
