#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Reference model of the Tiny RISC-V Microcontroller: what every instruction must do.

It was written from the RISC-V manuals (unprivileged: RV32I and RV32E; privileged: machine mode)
and from the tables in README.md, and not from the hardware sources. So a mistake in the hardware
shows up as a difference between the two.

    python3 verify/rv32e_model.py sw/images/selftest.bin --trace sw/images/selftest.trace
    python3 verify/rv32e_model.py sw/images/hello_sim.bin --steps 2000

The first line writes the golden trace: one line of 40 hex digits for every instruction or trap,
which are the five words  pc, kind, value, address, data:

    kind 0000_000r   the instruction wrote `value` into register r (r = 0: it wrote none)
    kind 1000_000s   a store of size s (0 byte, 1 half, 2 word) of `data` to `address`
    kind F000_0000   a trap, `value` is its cause

The second line shows what a program sends over the UART. The model knows no clocks: it counts 100
for every instruction, which is enough to try a program but says nothing about the real speed.
Reading flash behind the program or RAM that was never written stops the model, because the answer
of a real chip is not known.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

WORD = 0xFFFF_FFFF
TRAP_ADDRESS = 0x10
RAM_BYTES = 1 << 23
MAX_TRACE_LINES = 4096
CLOCKS = 100                       # counted for every instruction, see above

# causes of a trap
WRONG_JUMP, ILLEGAL, BREAKPOINT, WRONG_LOAD, WRONG_STORE, ECALL = 0, 2, 3, 4, 6, 11
TIMER_IRQ, EXTERNAL_IRQ = 0x8000_0007, 0x8000_000B

KIND_STORE, KIND_TRAP = 0x1000_0000, 0xF000_0000

CSR_NAMES = {0x300: "mstatus", 0x301: "misa", 0x304: "mie", 0x305: "mtvec", 0x341: "mepc",
             0x342: "mcause", 0x343: "mtval", 0x344: "mip", 0xF11: "mvendorid",
             0xF12: "marchid", 0xF13: "mimpid", 0xF14: "mhartid"}

ALU = {(0, 0): "add", (0, 0x20): "sub", (1, 0): "sll", (2, 0): "slt", (3, 0): "sltu",
       (4, 0): "xor", (5, 0): "srl", (5, 0x20): "sra", (6, 0): "or", (7, 0): "and"}
WITH_CONSTANT = {"addi": "add", "slti": "slt", "sltiu": "sltu", "xori": "xor", "ori": "or",
                 "andi": "and", "slli": "sll", "srli": "srl", "srai": "sra"}
ALU_IMM = {0: "addi", 2: "slti", 3: "sltiu", 4: "xori", 6: "ori", 7: "andi"}
BRANCHES = {0: "beq", 1: "bne", 4: "blt", 5: "bge", 6: "bltu", 7: "bgeu"}
LOADS = {0: "lb", 1: "lh", 2: "lw", 4: "lbu", 5: "lhu"}
STORES = {0: "sb", 1: "sh", 2: "sw"}
CSR_OPS = {1: "csrrw", 2: "csrrs", 3: "csrrc", 5: "csrrwi", 6: "csrrsi", 7: "csrrci"}
WHOLE_WORDS = {0x0000_0073: "ecall", 0x0010_0073: "ebreak", 0x3020_0073: "mret",
               0x1050_0073: "wfi"}


class ModelError(Exception):
    """The program did something whose result is not defined, or it did not end."""


def signed(value: int, bits: int = 32) -> int:
    """The low `bits` of a value, read as a number with a sign."""
    value &= (1 << bits) - 1
    return value - (1 << bits) if value >> (bits - 1) else value


# ---- decoding ----------------------------------------------------------------------------------

class Instruction:
    """The fields of one instruction. Only the fields that its format has are filled."""

    def __init__(self, name: str, rd: int = 0, rs1: int = 0, rs2: int = 0, imm: int = 0,
                 csr: int = 0) -> None:
        self.name, self.rd, self.rs1, self.rs2, self.imm, self.csr = name, rd, rs1, rs2, imm, csr


def decode(word: int) -> Instruction | None:
    """The instruction in a word, or None when RV32E does not have it."""
    opcode, f3, f7 = word & 0x7F, word >> 12 & 7, word >> 25
    rd, rs1, rs2 = word >> 7 & 31, word >> 15 & 31, word >> 20 & 31
    imm_i = signed(word >> 20, 12)
    imm_s = signed(f7 << 5 | rd, 12)
    imm_b = signed((word >> 31) << 12 | (word >> 7 & 1) << 11 | (word >> 25 & 63) << 5
                   | (word >> 8 & 15) << 1, 13)
    imm_u = word & 0xFFFF_F000
    imm_j = signed((word >> 31) << 20 | (word >> 12 & 255) << 12 | (word >> 20 & 1) << 11
                   | (word >> 21 & 1023) << 1, 21)
    found: Instruction | None = None
    if opcode == 0x37:
        found = Instruction("lui", rd=rd, imm=imm_u)
    elif opcode == 0x17:
        found = Instruction("auipc", rd=rd, imm=imm_u)
    elif opcode == 0x6F:
        found = Instruction("jal", rd=rd, imm=imm_j)
    elif opcode == 0x67 and f3 == 0:
        found = Instruction("jalr", rd=rd, rs1=rs1, imm=imm_i)
    elif opcode == 0x63 and f3 in BRANCHES:
        found = Instruction(BRANCHES[f3], rs1=rs1, rs2=rs2, imm=imm_b)
    elif opcode == 0x03 and f3 in LOADS:
        found = Instruction(LOADS[f3], rd=rd, rs1=rs1, imm=imm_i)
    elif opcode == 0x23 and f3 in STORES:
        found = Instruction(STORES[f3], rs1=rs1, rs2=rs2, imm=imm_s)
    elif opcode == 0x13 and f3 in ALU_IMM:
        found = Instruction(ALU_IMM[f3], rd=rd, rs1=rs1, imm=imm_i)
    elif opcode == 0x13 and (f3, f7) in ((1, 0), (5, 0), (5, 0x20)):
        found = Instruction(ALU[f3, f7] + "i", rd=rd, rs1=rs1, imm=rs2)
    elif opcode == 0x33 and (f3, f7) in ALU:
        found = Instruction(ALU[f3, f7], rd=rd, rs1=rs1, rs2=rs2)
    elif opcode == 0x0F and f3 in (0, 1):
        found = Instruction("fence.i" if f3 else "fence")
    elif word in WHOLE_WORDS:
        found = Instruction(WHOLE_WORDS[word])
    elif opcode == 0x73 and f3 in CSR_OPS:
        if f3 < 4:
            found = Instruction(CSR_OPS[f3], rd=rd, rs1=rs1, csr=word >> 20)
        else:                                          # the field of rs1 is a number here
            found = Instruction(CSR_OPS[f3], rd=rd, imm=rs1, csr=word >> 20)
    if found and max(found.rd, found.rs1, found.rs2) > 15:
        return None                                    # RV32E has x0 to x15 only
    return found


def to_text(word: int) -> str | None:
    """The word as asm.py reads it, jumps relative to the instruction; None if not in RV32E."""
    found = decode(word)
    if found is None:
        return None
    name, rd, rs1, rs2, imm = found.name, found.rd, found.rs1, found.rs2, found.imm
    if name in ("lui", "auipc"):
        return f"{name} x{rd}, {imm >> 12:#x}"
    if name == "jal":
        return f"jal x{rd}, . + {imm}"
    if name in BRANCHES.values():
        return f"{name} x{rs1}, x{rs2}, . + {imm}"
    if name == "jalr" or name in LOADS.values():
        return f"{name} x{rd}, {imm}(x{rs1})"
    if name in STORES.values():
        return f"{name} x{rs2}, {imm}(x{rs1})"
    if name in ALU.values():
        return f"{name} x{rd}, x{rs1}, x{rs2}"
    if name in CSR_OPS.values():
        last = imm if name.endswith("i") else f"x{rs1}"
        return f"{name} x{rd}, {CSR_NAMES.get(found.csr, hex(found.csr))}, {last}"
    if name in WHOLE_WORDS.values() or name.startswith("fence"):
        return name
    return f"{name} x{rd}, x{rs1}, {imm}"


# ---- peripherals -------------------------------------------------------------------------------

class Devices:
    """The registers at 0x0200_0000, good enough to try the programs (not exact in time)."""

    def __init__(self) -> None:
        self.time = 0
        self.pins = 0x08                # the UART line rests at 1
        self.out = self.rise = self.rise_enable = 0
        self.sent = bytearray()
        self.busy_until = 0
        self.received: int | None = None
        self.last = 0
        self.lost = False
        self.divider, self.uart_enable = 217, 0
        self.compare, self.alarm = WORD, False
        self.ram_commands: list[int] = []
        self.exit_code: int | None = None

    def advance(self, clocks: int) -> None:
        if (self.compare - self.time - 1) & WORD < clocks:
            self.alarm = True
        self.time = (self.time + clocks) & WORD

    def set_pins(self, value: int) -> None:
        self.rise |= value & ~self.pins & 0xF7
        self.pins = value

    def receive(self, byte: int) -> None:
        if self.received is None:
            self.received = self.last = byte
        else:
            self.lost = True

    def irq_timer(self) -> bool:
        return self.alarm

    def irq_external(self) -> bool:
        return bool(self.rise & self.rise_enable
                    or self.uart_enable and self.received is not None)

    def ready(self) -> bool:
        return self.time >= self.busy_until

    def read(self, offset: int) -> int:
        if offset == 0x10:
            self.received = None
            return self.last
        return {0x00: self.out, 0x04: self.pins, 0x08: self.rise, 0x0C: self.rise_enable,
                0x14: self.ready() | (self.received is not None) << 1 | self.lost << 2,
                0x18: self.divider, 0x1C: self.uart_enable, 0x20: self.time, 0x24: self.compare,
                0x28: int(self.alarm), 0x34: 0x5342_4D31}.get(offset, 0)

    def write(self, offset: int, value: int) -> None:
        if offset == 0x00:
            self.out = value & 0xEF
        elif offset == 0x08:
            self.rise &= ~value
        elif offset == 0x0C:
            self.rise_enable = value & 0xF7
        elif offset == 0x10 and self.ready():
            self.sent.append(value & 0xFF)
            self.busy_until = self.time + 10 * self.divider
        elif offset == 0x14 and value & 4:
            self.lost = False
        elif offset == 0x18:
            self.divider = value & 0xFFF
        elif offset == 0x1C:
            self.uart_enable = value & 1
        elif offset == 0x24:
            self.compare, self.alarm = value, False
        elif offset == 0x30:
            self.ram_commands.append(value & 0xFF)
        elif offset == 0xFC:
            self.exit_code = value


# ---- the processor -----------------------------------------------------------------------------

class Machine:
    """Registers, control registers and memories. `step` does one instruction or one trap."""

    def __init__(self, flash: bytes, *, ram_base: int = 0x0100_0000, ram: bytes = b"",
                 start: int = 0, pc_mask: int = 0x01FF_FFFC) -> None:
        self.flash, self.ram_base = flash, ram_base
        self.ram = dict(enumerate(ram))            # only the bytes that were written
        self.devices = Devices()
        self.x = [0] * 16
        self.pc, self.pc_mask = start, pc_mask
        self.irq_on = self.irq_on_before = False   # mstatus bits 3 and 7
        self.mie = self.mepc = self.mcause = 0

    # memory ------------------------------------------------------------------------------------

    def read(self, address: int, size: int) -> int:
        area = address >> 24
        if area == 2:
            return self.devices.read(address & 0xFC) & ((1 << (8 * size)) - 1)
        if area == 0:
            if address + size > len(self.flash):
                raise ModelError(f"reads flash at {address:#010x}, behind the program")
            return int.from_bytes(self.flash[address:address + size], "little")
        if area != self.ram_base >> 24:
            return 0
        offset = address % RAM_BYTES
        if any(offset + n not in self.ram for n in range(size)):
            raise ModelError(f"reads RAM at {address:#010x} that was never written")
        return sum(self.ram[offset + n] << (8 * n) for n in range(size))

    def write(self, address: int, size: int, value: int) -> None:
        area = address >> 24
        if area == 2:
            self.devices.write(address & 0xFC, value)
        elif area == self.ram_base >> 24:
            for n in range(size):
                self.ram[address % RAM_BYTES + n] = value >> (8 * n) & 0xFF

    # control registers -------------------------------------------------------------------------

    def pending(self) -> int:
        return self.devices.irq_timer() << 7 | self.devices.irq_external() << 11

    def csr_read(self, number: int) -> int:
        return {0x300: 0x1800 | self.irq_on_before << 7 | self.irq_on << 3, 0x301: 0x4000_0010,
                0x304: self.mie, 0x305: TRAP_ADDRESS, 0x341: self.mepc, 0x342: self.mcause,
                0x344: self.pending()}.get(number, 0)

    def csr_write(self, number: int, value: int) -> None:
        if number == 0x300:
            self.irq_on, self.irq_on_before = bool(value & 8), bool(value & 0x80)
        elif number == 0x304:
            self.mie = value & 0x880
        elif number == 0x341:
            self.mepc = value & self.pc_mask
        elif number == 0x342:
            self.mcause = value & 0x8000_000F

    # one step ----------------------------------------------------------------------------------

    def trap(self, cause: int) -> tuple[int, int, int, int, int]:
        pc = self.pc
        self.mepc, self.mcause, self.pc = pc, cause, TRAP_ADDRESS
        self.irq_on, self.irq_on_before = False, self.irq_on
        return pc, KIND_TRAP, cause, 0, 0

    def step(self) -> tuple[int, int, int, int, int]:
        """Do the next instruction (or take an interrupt); the five words of the trace line."""
        waiting = self.pending() & self.mie if self.irq_on else 0
        self.devices.advance(CLOCKS)
        if waiting:
            return self.trap(EXTERNAL_IRQ if waiting & 0x800 else TIMER_IRQ)
        pc, word = self.pc, self.read(self.pc, 4)
        found = decode(word)
        if found is None:
            return self.trap(ILLEGAL)
        name, imm = found.name, found.imm
        a, b = self.x[found.rs1], self.x[found.rs2]
        following = (pc + 4) & self.pc_mask
        target, result = following, None

        if name == "ecall":
            return self.trap(ECALL)
        if name == "ebreak":
            return self.trap(BREAKPOINT)
        if name == "mret":
            target = self.mepc
            self.irq_on, self.irq_on_before = self.irq_on_before, True
        elif name == "lui":
            result = imm
        elif name == "auipc":
            result = pc + imm
        elif name in ("jal", "jalr"):
            target, result = pc + imm if name == "jal" else (a + imm) & ~1, following
        elif name in BRANCHES.values():
            taken = {"beq": a == b, "bne": a != b, "blt": signed(a) < signed(b),
                     "bge": signed(a) >= signed(b), "bltu": a < b, "bgeu": a >= b}[name]
            target = pc + imm if taken else following
        elif name in LOADS.values():
            address, size = (a + imm) & WORD, {"b": 1, "h": 2, "w": 4}[name[1]]
            if address % size:
                return self.trap(WRONG_LOAD)
            result = self.read(address, size)
            if name in ("lb", "lh"):
                result = signed(result, 8 * size)
        elif name in STORES.values():
            address, size = (a + imm) & WORD, {"b": 1, "h": 2, "w": 4}[name[1]]
            if address % size:
                return self.trap(WRONG_STORE)
            self.write(address, size, b)
            self.pc = following
            return pc, KIND_STORE | size >> 1, 0, address, b & ((1 << (8 * size)) - 1)
        elif name.startswith("csr"):
            number, immediate = found.csr, name.endswith("i")
            value = imm if immediate else a
            writes = name[:5] == "csrrw" or bool(imm if immediate else found.rs1)
            if number not in CSR_NAMES or writes and number >> 10 == 3:
                return self.trap(ILLEGAL)
            result = self.csr_read(number)
            if writes:
                self.csr_write(number, {"w": value, "s": result | value,
                                        "c": result & ~value}[name[4]])
        elif name in ALU.values():
            result = self.calculate(name, a, b)
        elif name in WITH_CONSTANT:
            result = self.calculate(WITH_CONSTANT[name], a, imm & WORD)
        # fence, fence.i and wfi do nothing

        if target & 2:
            return self.trap(WRONG_JUMP)               # no register is written
        self.pc = target & self.pc_mask
        if result is None or found.rd == 0:
            return pc, 0, 0, 0, 0
        self.x[found.rd] = result & WORD
        return pc, found.rd, result & WORD, 0, 0

    @staticmethod
    def calculate(name: str, a: int, b: int) -> int:
        shift = b & 31
        if name == "add":
            return a + b
        if name == "sub":
            return a - b
        if name == "sll":
            return a << shift
        if name == "srl":
            return a >> shift
        if name == "sra":
            return signed(a) >> shift
        if name == "slt":
            return int(signed(a) < signed(b))
        if name == "sltu":
            return int(a < b)
        return {"xor": a ^ b, "or": a | b, "and": a & b}[name]


def run(machine: Machine, steps: int) -> list[tuple[int, int, int, int, int]]:
    """Run until the program writes SIM_EXIT, at most `steps` steps. Gives the trace."""
    trace = []
    while machine.devices.exit_code is None and len(trace) < steps:
        try:
            trace.append(machine.step())
        except ModelError as error:
            raise ModelError(f"at {machine.pc:#010x} the program {error}") from None
    return trace


def trace_text(trace: list[tuple[int, int, int, int, int]]) -> str:
    return "".join("".join(f"{word:08x}" for word in line) + "\n" for line in trace)


def golden_trace(image: bytes) -> str:
    """The trace of a program that ends with SIM_EXIT 0 within the size of the checker."""
    machine = Machine(image)
    trace = run(machine, MAX_TRACE_LINES + 1)
    if machine.devices.exit_code is None or len(trace) > MAX_TRACE_LINES:
        raise ModelError(f"the program does not end within {MAX_TRACE_LINES} lines")
    if machine.devices.exit_code:
        raise ModelError(f"the program reports a mistake: SIM_EXIT {machine.devices.exit_code}")
    return trace_text(trace)


def main(arguments: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Reference model of the microcontroller")
    parser.add_argument("image", help="a .bin file made by sw/asm.py")
    parser.add_argument("--trace", metavar="FILE", help="write the golden trace of a program "
                        "that ends with SIM_EXIT")
    parser.add_argument("--steps", type=int, default=20000, help="stop after so many instructions")
    options = parser.parse_args(arguments)
    try:
        image = Path(options.image).read_bytes()
        if options.trace:
            text = golden_trace(image)
            Path(options.trace).write_bytes(text.encode("ascii"))
            lines = text.splitlines()
            traps = sum(line[8:16] == f"{KIND_TRAP:08x}" for line in lines)
            print(f"{options.trace}: {len(lines)} lines, {len(lines) - traps} instructions and "
                  f"{traps} traps")
            return 0
        machine = Machine(image)
        trace = run(machine, options.steps)
    except (ModelError, OSError) as error:
        print(f"{options.image}: {error}", file=sys.stderr)
        return 1
    devices = machine.devices
    print(f"{len(trace)} instructions and traps, outputs {devices.out:08b}")
    print(f"sent over the UART: {bytes(devices.sent)!r}")
    if devices.exit_code is not None:
        print(f"the program ended the simulation with {devices.exit_code}")
    return 1 if devices.exit_code else 0


if __name__ == "__main__":
    sys.exit(main())
