#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Random test programs: the text of a program that always ends and never reads unknown memory.

    python3 verify/random_program.py 7 > my_random.s     the program with the number 7

The same number always gives the same program. verify/run_checks.py runs 20 of them on the
hardware and on the model and compares every instruction.
"""

from __future__ import annotations

import random
import sys

WORK = [1, *range(5, 16)]        # registers that a program may change at any time
READ = [0, 2, 3, 4, *WORK]       # registers that it may read: x2 data, x3 loops, x4 trap handler
REG_REG = ("add", "sub", "sll", "slt", "sltu", "xor", "srl", "sra", "or", "and")
REG_IMM = ("addi", "slti", "sltiu", "xori", "ori", "andi")
BRANCHES = ("beq", "bne", "blt", "bge", "bltu", "bgeu")
LOADS, STORES = {"lb": 1, "lbu": 1, "lh": 2, "lhu": 2, "lw": 4}, {"sb": 1, "sh": 2, "sw": 4}
EDGES = (0, 1, -1, 2047, -2048, 0x7FF, 4, 31)
BLOCK = 64                       # bytes of RAM that the program uses
FLASH = 4096                     # the flash repeats after so many bytes, see Writer.far
ILLEGAL = {                      # words that RV32E does not have
    "mul x5, x6, x7": 0x027302B3, "add x16, x0, x0": 0x00000833, "add x5, x16, x0": 0x000802B3,
    "add x5, x0, x16": 0x010002B3, "lw x17, 0(x2)": 0x00012883, "sw x20, 0(x2)": 0x01412023,
    "beq x21, x0, . + 8": 0x000A8463, "csrrw x5, mscratch, x6": 0x340312F3,
    "csrrw x5, mhartid, x0": 0xF14012F3, "all bits 0": 0, "all bits 1": 0xFFFFFFFF,
    "slli with bit 25": 0x02129293, "ld x5, 0(x2)": 0x00013283, "sret": 0x10200073,
    "jalr with funct3 1": 0x000010E7, "csrrsi x5, mvendorid, 1": 0xF110E2F3}


class Writer:
    """Collects the lines of one program."""

    def __init__(self, seed: int) -> None:
        self.random, self.lines, self.labels = random.Random(seed), [], 0
        self.copy = 0

    def label(self) -> str:
        self.labels += 1
        return f"L{self.labels}"

    def to(self) -> str:
        return f"x{self.random.choice([0, *WORK, *WORK])}"

    def source(self) -> str:
        return f"x{self.random.choice(READ)}"

    def constant(self) -> int:
        pick = self.random
        return pick.choice(EDGES) if pick.random() < 0.3 else pick.randint(-2048, 2047)

    def calculate(self) -> None:
        pick = self.random
        kind = pick.random()
        if kind < 0.45:
            line = f"{pick.choice(REG_REG)} {self.to()}, {self.source()}, {self.source()}"
        elif kind < 0.75:
            line = f"{pick.choice(REG_IMM)} {self.to()}, {self.source()}, {self.constant()}"
        elif kind < 0.88:
            name = pick.choice(("slli", "srli", "srai"))
            line = f"{name} {self.to()}, {self.source()}, {pick.randint(0, 31)}"
        else:
            line = f"{pick.choice(('lui', 'auipc'))} {self.to()}, {pick.getrandbits(20):#x}"
        self.lines.append("    " + line)

    def memory(self) -> None:
        pick = self.random
        name = pick.choice([*LOADS, *STORES])
        size = LOADS.get(name) or STORES[name]
        offset = pick.randrange(0, BLOCK, size)
        register = self.to() if name in LOADS else self.source()
        self.lines.append(f"    {name} {register}, {offset}(x2)")

    def branch(self) -> None:
        pick, end = self.random, self.label()
        first = self.source()
        second = first if pick.random() < 0.2 else self.source()
        self.lines.append(f"    {pick.choice(BRANCHES)} {first}, {second}, {end}")
        for _ in range(pick.randint(1, 4)):
            self.calculate()
        self.lines.append(f"{end}:")

    def jump(self) -> None:
        pick, end = self.random, self.label()
        if pick.random() < 0.5:
            self.lines.append(f"    jal {self.to()}, {end}")
            self.calculate()
        else:
            base, odd = pick.choice(WORK), pick.randint(0, 1)      # bit 0 of a target is dropped
            self.lines += [f"    auipc x{base}, 0", f"    jalr {self.to()}, {12 + odd}(x{base})"]
            self.calculate()
        self.lines.append(f"{end}:")

    def far(self) -> None:
        """Jump into another copy of the program: all bits of the distance of a jal, and branches
        that go back as far as they can."""
        pick, end, copy = self.random, self.label(), self.copy
        if copy and pick.random() < 0.5:
            self.copy -= 1
            self.lines.append(f"    beq x0, x0, {end} - {FLASH}")
        else:
            self.copy = pick.randint(max(0, copy - 255), copy + 255)
            self.lines.append(f"    jal {self.to()}, {end} + {FLASH}*({self.copy - copy})")
        self.lines.append(f"{end}:")

    def loop(self) -> None:
        start = self.label()
        self.lines += [f"    li x3, {self.random.randint(1, 3)}", f"{start}:"]
        for _ in range(self.random.randint(1, 4)):
            self.random.choice((self.calculate, self.calculate, self.memory))()
        self.lines += ["    addi x3, x3, -1", f"    bnez x3, {start}"]

    def control(self) -> None:
        pick = self.random
        csr = pick.choice(("mstatus", "mepc", "mcause", "mie", "mip", "mtvec", "mtval", "misa"))
        name = pick.choice(("csrrw", "csrrs", "csrrc"))
        if pick.random() < 0.5:
            line = f"{name}i {self.to()}, {csr}, {pick.randint(0, 31)}"
        else:
            line = f"{name} {self.to()}, {csr}, {self.source()}"
        if pick.random() < 0.15:
            line = f"csrr {self.to()}, {pick.choice(('mhartid', 'mvendorid', 'mimpid'))}"
        self.lines.append("    " + line)

    def trap(self) -> None:
        pick = self.random
        kind = pick.randrange(6)
        if kind == 0:
            line = pick.choice(("ecall", "ebreak"))
        elif kind < 3:
            text, word = pick.choice(list(ILLEGAL.items()))
            line = f".word {word:#010x}    # {text}"
        elif kind == 3:
            name = pick.choice(("lh", "lhu", "lw", "sh", "sw"))
            wrong = pick.choice((1, 3) if "h" in name else (1, 2, 3))
            line = f"{name} x{pick.choice(WORK)}, {pick.randrange(0, BLOCK, 4) + wrong}(x2)"
        elif kind == 4:
            base = pick.choice(WORK)
            self.lines.append(f"    auipc x{base}, 0")
            line = f"jalr x{pick.choice(WORK)}, 10(x{base})    # not a multiple of 4"
        else:
            line = ".word 0x00000363    # beq x0, x0 to an address that is not a multiple of 4"
        self.lines.append("    " + line)

    def other_memory(self) -> None:
        """Flash is read only, empty addresses read 0, RAM appears a second time."""
        pick, base = self.random, self.random.choice(WORK)
        self.lines += [f"    lui x{base}, {pick.choice((0x00000, 0x01800, 0x03000, 0x80000)):#x}",
                       f"    sw {self.source()}, 4(x{base})", f"    lw {self.to()}, 4(x{base})"]


def program(seed: int, length: int = 500, *, chip: bool = True) -> str:
    """The text of one program of about `length` statements.

    chip=True: for the microcontroller, with traps, control registers and SIM_EXIT at the end. The
    flash must hold the program again and again, every FLASH bytes (see flash_content).
    chip=False: only what every RV32I simulator has; RAM starts at 0x1000_0000 and the program
    ends with a jump to address 0.
    """
    write = Writer(seed)
    lines = write.lines
    lines.append(f"# random program {seed}")
    if chip:
        lines += ["    j start", "    .org 0x10", "    csrr x4, mepc", "    addi x4, x4, 4",
                  "    csrw mepc, x4", "    mret", "start:", "    li x4, 0x02000030",
                  "    li x5, 0x66", "    sw x5, 0(x4)", "    li x5, 0x99", "    sw x5, 0(x4)",
                  "    li x2, 0x01000000"]
    else:
        lines.append("    li x2, 0x10008000")
    for number in (*WORK, 3):
        lines.append(f"    li x{number}, {write.random.getrandbits(32):#x}")
    for offset in range(0, BLOCK, 4):
        lines.append(f"    sw x{write.random.choice(WORK)}, {offset}(x2)")
    kinds = [(write.calculate, 50), (write.memory, 22), (write.branch, 12), (write.jump, 5),
             (write.loop, 3)]
    if chip:
        kinds += [(write.control, 5), (write.trap, 5), (write.other_memory, 2), (write.far, 3)]
    while len(lines) < length:
        write.random.choices([kind for kind, _ in kinds], [share for _, share in kinds])[0]()
    if chip:
        lines += ["    lui x5, 0x2000", "    sw x0, 0xFC(x5)    # SIM_EXIT", "    j ."]
    else:
        lines.append("    jalr x0, 0(x0)")
    return "\n".join(lines) + "\n"


def flash_content(code: bytes) -> bytes:
    """16 MB that repeat the program every FLASH bytes, as the bench verify/random_tb.sv does."""
    if len(code) > FLASH:
        raise ValueError(f"the random program is larger than {FLASH} bytes")
    return code.ljust(FLASH, b"\xff") * ((1 << 24) // FLASH)


if __name__ == "__main__":
    sys.stdout.write(program(int(sys.argv[1]) if len(sys.argv) > 1 else 1))
