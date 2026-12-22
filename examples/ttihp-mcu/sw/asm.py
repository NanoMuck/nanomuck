#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Assembler for the Tiny RISC-V Microcontroller (instruction set RV32E).

It turns a program text (.s) into the bytes that go into the flash. One file, nothing to install:

    python3 sw/asm.py sw/hello.s                                    writes sw/images/hello.*
    python3 sw/asm.py sw/hello.s -D FAST=1 -o sw/images/hello_sim   the same with another constant
    python3 sw/asm.py sw/gl_smoke.s --embed test/test.py            also fills the block in test.py

It writes three files: .bin (for the flash), .hex (one byte per line, for the simulator) and
.lst (address, machine word and source line side by side).

What a program text may contain:
  labels        loop:   and numeric labels 1: used as 1b (the last one) or 1f (the next one)
  directives    .equ NAME, value   .org address   .align n (2 to the power n)   .include "file"
                .byte .half .word value, ...      .ascii .asciz "text"
  numbers       12  0x1F  0b101  'A'  . (this address)  + - * << & | ( )  %hi(value) %lo(value)
  comments      # or //
Mistakes are printed with file, line and what is allowed. Then nothing is written and the exit
code is 1.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

REGISTERS = {f"x{n}": n for n in range(16)}
REGISTERS.update({"zero": 0, "ra": 1, "sp": 2, "gp": 3, "tp": 4, "t0": 5, "t1": 6, "t2": 7,
                  "s0": 8, "fp": 8, "s1": 9, "a0": 10, "a1": 11, "a2": 12, "a3": 13, "a4": 14,
                  "a5": 15})
MISSING_REGISTERS = {f"x{n}" for n in range(16, 32)} | {"a6", "a7", "t3", "t4", "t5", "t6"} | {
    f"s{n}" for n in range(2, 12)}

CSRS = {"mstatus": 0x300, "misa": 0x301, "mie": 0x304, "mtvec": 0x305, "mepc": 0x341,
        "mcause": 0x342, "mtval": 0x343, "mip": 0x344, "mvendorid": 0xF11, "marchid": 0xF12,
        "mimpid": 0xF13, "mhartid": 0xF14}

# name: (funct3, funct7)
REG_REG = {"add": (0, 0), "sub": (0, 0x20), "sll": (1, 0), "slt": (2, 0), "sltu": (3, 0),
           "xor": (4, 0), "srl": (5, 0), "sra": (5, 0x20), "or": (6, 0), "and": (7, 0)}
SHIFT_IMM = {"slli": (1, 0), "srli": (5, 0), "srai": (5, 0x20)}
# name: funct3
REG_IMM = {"addi": 0, "slti": 2, "sltiu": 3, "xori": 4, "ori": 6, "andi": 7}
LOADS = {"lb": 0, "lh": 1, "lw": 2, "lbu": 4, "lhu": 5}
STORES = {"sb": 0, "sh": 1, "sw": 2}
BRANCHES = {"beq": 0, "bne": 1, "blt": 4, "bge": 5, "bltu": 6, "bgeu": 7}
CSR_REG = {"csrrw": 1, "csrrs": 2, "csrrc": 3}
CSR_IMM = {"csrrwi": 5, "csrrsi": 6, "csrrci": 7}
FIXED = {"fence": 0x0FF0000F, "fence.i": 0x0000100F, "ecall": 0x00000073, "ebreak": 0x00100073,
         "mret": 0x30200073, "wfi": 0x10500073}

# Short forms: the operands as they are written, and the real instruction.
SHORT = {
    "nop": ((), "addi", ("x0", "x0", "0")),
    "mv": (("rd", "rs"), "addi", ("{rd}", "{rs}", "0")),
    "not": (("rd", "rs"), "xori", ("{rd}", "{rs}", "-1")),
    "neg": (("rd", "rs"), "sub", ("{rd}", "x0", "{rs}")),
    "seqz": (("rd", "rs"), "sltiu", ("{rd}", "{rs}", "1")),
    "snez": (("rd", "rs"), "sltu", ("{rd}", "x0", "{rs}")),
    "j": (("label",), "jal", ("x0", "{label}")),
    "jr": (("rs",), "jalr", ("x0", "0({rs})")),
    "call": (("label",), "jal", ("ra", "{label}")),
    "ret": ((), "jalr", ("x0", "0(ra)")),
    "beqz": (("rs", "label"), "beq", ("{rs}", "x0", "{label}")),
    "bnez": (("rs", "label"), "bne", ("{rs}", "x0", "{label}")),
    "bgt": (("rs1", "rs2", "label"), "blt", ("{rs2}", "{rs1}", "{label}")),
    "ble": (("rs1", "rs2", "label"), "bge", ("{rs2}", "{rs1}", "{label}")),
    "csrr": (("rd", "csr"), "csrrs", ("{rd}", "{csr}", "x0")),
    "csrw": (("csr", "rs"), "csrrw", ("x0", "{csr}", "{rs}")),
    "csrs": (("csr", "rs"), "csrrs", ("x0", "{csr}", "{rs}")),
    "csrc": (("csr", "rs"), "csrrc", ("x0", "{csr}", "{rs}")),
}

FORMS = {"lui": ("rd", "value20"), "auipc": ("rd", "value20"), "jal": ("rd", "label"),
         "jalr": ("rd", "offset(rs1)"), "li": ("rd", "value"), "la": ("rd", "label")}
FORMS.update(dict.fromkeys(REG_REG, ("rd", "rs1", "rs2")))
FORMS.update(dict.fromkeys(REG_IMM, ("rd", "rs1", "value")))
FORMS.update(dict.fromkeys(SHIFT_IMM, ("rd", "rs1", "0 to 31")))
FORMS.update(dict.fromkeys(LOADS, ("rd", "offset(rs1)")))
FORMS.update(dict.fromkeys(STORES, ("rs2", "offset(rs1)")))
FORMS.update(dict.fromkeys(BRANCHES, ("rs1", "rs2", "label")))
FORMS.update(dict.fromkeys(CSR_REG, ("rd", "csr", "rs1")))
FORMS.update(dict.fromkeys(CSR_IMM, ("rd", "csr", "0 to 31")))
FORMS.update(dict.fromkeys(FIXED, ()))
FORMS.update({name: form for name, (form, _, _) in SHORT.items()})

DIRECTIVES = (".equ", ".org", ".align", ".byte", ".half", ".word", ".ascii", ".asciz", ".include")
FLASH_BYTES = 1 << 24
ESCAPES = {"n": 10, "r": 13, "t": 9, "0": 0, "\\": 92, '"': 34, "'": 39}
BEGIN, END = "# BEGIN PROGRAM", "# END PROGRAM"

TOKEN = re.compile(r"""\s*(?:
    (?P<number>0[xX][0-9a-fA-F]+|0[bB][01]+|\d+(?![\w.]))
  | (?P<local>\d+[bf](?!\w))
  | (?P<char>'(?:\\.|[^'\\])')
  | (?P<split>%hi|%lo)
  | (?P<name>[A-Za-z_][\w.]*)
  | (?P<sign><<|[-+*&|().])
)""", re.VERBOSE)


class AsmError(Exception):
    """One mistake in a program text."""


class Unknown(AsmError):
    """A name that has no value (yet)."""


class Line:
    """One source line: where it stands, its text, and what the first pass found out about it."""

    def __init__(self, file: str, number: int, text: str) -> None:
        self.file, self.number, self.text = file, number, text
        self.name, self.operands = "", []
        self.included = False
        self.address = 0
        self.size = 0
        self.code = b""


class Program:
    """The result: the bytes of the flash, the listing and the labels."""

    def __init__(self, code: bytes, listing: str, symbols: dict[str, int]) -> None:
        self.code, self.listing, self.symbols = code, listing, symbols


# ---- reading -----------------------------------------------------------------------------------

def read_source(path: Path, shown: str, stack: tuple[Path, ...] = ()) -> list[Line]:
    """The lines of a file, with every .include replaced by the lines of that file."""
    here = path.resolve()
    if here in stack:
        raise AsmError(f"{shown} includes itself")
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as error:
        reason = getattr(error, "strerror", None) or "it is not a UTF-8 text"
        raise AsmError(f"cannot read {shown}: {reason}") from None
    lines = []
    for number, content in enumerate(text.rstrip().split("\n"), 1):
        line = Line(shown, number, content.rstrip())
        lines.append(line)
        include = re.fullmatch(r'\s*\.include\s+"([^"]+)"\s*(?:(?:#|//).*)?', content)
        if include:
            line.included = True
            folder = shown.replace("\\", "/").rpartition("/")[0]
            name = f"{folder}/{include[1]}" if folder else include[1]
            try:
                lines += read_source(path.parent / include[1], name, (*stack, here))
            except AsmError as error:
                raise AsmError(f"{shown}:{number}: {error}") from None
    return lines


def without_comment(text: str) -> str:
    """The text before # or //, but not inside "text" or 'x'."""
    quote, index = "", 0
    while index < len(text):
        char = text[index]
        if quote:
            if char == "\\":
                index += 1
            elif char == quote:
                quote = ""
        elif char in "\"'":
            quote = char
        elif char == "#" or text.startswith("//", index):
            return text[:index]
        index += 1
    return text


def split_operands(text: str) -> list[str]:
    """Split at commas that are not inside "text", 'x' or brackets."""
    parts, part, depth, quote, index = [], "", 0, "", 0
    while index < len(text):
        char = text[index]
        if quote:
            if char == "\\":
                part += char
                index += 1
                char = text[index:index + 1]
            elif char == quote:
                quote = ""
        elif char in "\"'":
            quote = char
        elif char in "()":
            depth += 1 if char == "(" else -1
        elif char == "," and depth == 0:
            parts.append(part.strip())
            part, char = "", ""
        part += char
        index += 1
    if part.strip() or parts:
        parts.append(part.strip())
    if "" in parts:
        raise AsmError("a value is missing beside a comma")
    return parts


def text_bytes(operand: str) -> bytes:
    if len(operand) < 2 or operand[0] != '"' or operand[-1] != '"':
        raise AsmError(f'`{operand}` is not a text: write it in double quotes, "like this"')
    out, index, inner = bytearray(), 0, operand[1:-1]
    while index < len(inner):
        char = inner[index]
        if char == "\\":
            index += 1
            char = inner[index:index + 1]
            if char not in ESCAPES:
                raise AsmError(f"`\\{char}` is not known in a text, use one of: "
                               + " ".join("\\" + name for name in ESCAPES))
            out.append(ESCAPES[char])
        elif char == '"':
            raise AsmError('a double quote inside a text is written \\"')
        else:
            out += char.encode("utf-8")
        index += 1
    return bytes(out)


# ---- numbers and registers ---------------------------------------------------------------------

class Names:
    """Constants, labels and numeric labels, and the sums that use them."""

    def __init__(self, defines: dict[str, int]) -> None:
        self.values = dict(defines)
        self.fixed = set(defines)          # -D counts more than .equ
        self.local: list[tuple[str, int]] = []

    def define(self, name: str, value: int, *, label: bool) -> None:
        if not re.fullmatch(r"[A-Za-z_][\w.]*", name):
            raise AsmError(f"`{name}` is not a name: use letters, digits and _ , no digit first")
        if name in REGISTERS or name in MISSING_REGISTERS:
            raise AsmError(f"`{name}` is the name of a register, choose another name")
        if name in self.fixed and not label:
            return
        if name in self.values and (label or self.values[name] != value):
            raise AsmError(f"`{name}` exists already")
        self.values[name] = value

    def value(self, text: str, address: int) -> int:
        """Work out a sum such as  BASE + 4*(N-1)."""
        tokens, position = [], 0
        while text[position:].strip():
            match = TOKEN.match(text, position)
            if not match:
                raise AsmError(f"`{text.strip()}` is not a number, a name or a sum of them")
            tokens.append((str(match.lastgroup), match[0].strip()))
            position = match.end()
        tokens.append(("end", ""))
        levels = (("|",), ("&",), ("<<",), ("+", "-"), ("*",))
        at = 0

        def binary(level: int) -> int:
            nonlocal at
            if level == len(levels):
                return single()
            left = binary(level + 1)
            while tokens[at][1] in levels[level]:
                sign = tokens[at][1]
                at += 1
                right = binary(level + 1)
                if sign == "<<" and not 0 <= right <= 31:
                    raise AsmError(f"`<< {right}`: the shift must be 0 to 31")
                left = {"|": lambda a, b: a | b, "&": lambda a, b: a & b,
                        "<<": lambda a, b: a << b, "+": lambda a, b: a + b,
                        "-": lambda a, b: a - b, "*": lambda a, b: a * b}[sign](left, right)
            return left

        def single() -> int:
            nonlocal at
            kind, word = tokens[at]
            at += 1
            if word == "-":
                return -single()
            if word == "+":
                return single()
            if word == "(":
                inner = binary(0)
                if tokens[at][1] != ")":
                    raise AsmError(f"`{text.strip()}`: a closing bracket is missing")
                at += 1
                return inner
            if word == ".":
                return address
            if kind == "number":
                return int(word, 0) if word[:1] == "0" and len(word) > 1 and not word.isdigit() \
                    else int(word)
            if kind == "char":
                return ESCAPES[word[2]] if word[1] == "\\" and word[2] in ESCAPES else ord(word[1])
            if kind == "split":
                if tokens[at][1] != "(":
                    raise AsmError(f"write {word}(value)")
                inner = single()
                low = ((inner & 0xFFF) ^ 0x800) - 0x800
                return low if word == "%lo" else ((inner - low) >> 12) & 0xFFFFF
            if kind == "local":
                return self.local_label(word, address)
            if kind == "name":
                if word in self.values:
                    return self.values[word]
                raise Unknown(f"`{word}` is not known: no label and no .equ has this name")
            raise AsmError(f"`{text.strip()}` is not complete")

        result = binary(0)
        if tokens[at][0] != "end":
            raise AsmError(f"`{text.strip()}`: `{tokens[at][1]}` was not expected here")
        return result

    def local_label(self, word: str, address: int) -> int:
        number, direction = word[:-1], word[-1]
        if direction == "b":
            found = [at for name, at in self.local if name == number and at <= address]
            if found:
                return found[-1]
            raise AsmError(f"there is no label `{number}:` before this line")
        found = [at for name, at in self.local if name == number and at > address]
        if found:
            return found[0]
        raise Unknown(f"there is no label `{number}:` after this line")


def register(text: str) -> int:
    if text in REGISTERS:
        return REGISTERS[text]
    if text in MISSING_REGISTERS:
        raise AsmError(f"`{text}` does not exist in RV32E, use x0 to x15 (zero ra sp gp tp "
                       "t0-t2 s0 s1 a0-a5)")
    raise AsmError(f"`{text}` is not a register, use x0 to x15 (zero ra sp gp tp t0-t2 s0 s1 "
                   "a0-a5)")


def in_range(value: int, low: int, high: int, name: str, hint: str = "") -> int:
    if not low <= value <= high:
        raise AsmError(f"{value} does not fit into `{name}`: allowed are {low} to {high}{hint}")
    return value


# ---- instructions ------------------------------------------------------------------------------

def encode(name: str, operands: list[str], address: int, names: Names) -> int:
    """The machine word of one real instruction."""
    def number(text: str) -> int:
        return names.value(text, address)

    def memory(text: str) -> tuple[int, int]:
        match = re.fullmatch(r"(.*)\(\s*(\w+)\s*\)", text)
        if not match:
            raise AsmError(f"`{text}`: write offset(register), for example 4(sp)")
        offset = number(match[1]) if match[1].strip() else 0
        return in_range(offset, -2048, 2047, name) & 0xFFF, register(match[2])

    def distance(text: str, reach: int, hint: str) -> int:
        target = number(text)
        if target % 4:
            raise AsmError(f"`{text}` is address {target:#x}: jumps need a multiple of 4")
        away = target - address
        if not -reach <= away < reach:
            raise AsmError(f"`{text}` is {away} bytes away, `{name}` reaches {-reach} to "
                           f"{reach - 4} bytes{hint}")
        return away

    if name in FIXED:
        return FIXED[name]
    if name in REG_REG:
        f3, f7 = REG_REG[name]
        rd, rs1, rs2 = (register(item) for item in operands)
        return f7 << 25 | rs2 << 20 | rs1 << 15 | f3 << 12 | rd << 7 | 0x33
    if name in REG_IMM:
        rd, rs1 = register(operands[0]), register(operands[1])
        value = in_range(number(operands[2]), -2048, 2047, name,
                         ". Put a larger number into a register with li")
        return (value & 0xFFF) << 20 | rs1 << 15 | REG_IMM[name] << 12 | rd << 7 | 0x13
    if name in SHIFT_IMM:
        f3, f7 = SHIFT_IMM[name]
        rd, rs1 = register(operands[0]), register(operands[1])
        shift = in_range(number(operands[2]), 0, 31, name)
        return f7 << 25 | shift << 20 | rs1 << 15 | f3 << 12 | rd << 7 | 0x13
    if name in LOADS:
        offset, rs1 = memory(operands[1])
        return offset << 20 | rs1 << 15 | LOADS[name] << 12 | register(operands[0]) << 7 | 0x03
    if name in STORES:
        offset, rs1 = memory(operands[1])
        return (offset >> 5 << 25 | register(operands[0]) << 20 | rs1 << 15 | STORES[name] << 12
                | (offset & 0x1F) << 7 | 0x23)
    if name in BRANCHES:
        rs1, rs2 = register(operands[0]), register(operands[1])
        away = distance(operands[2], 4096,
                        ". Turn the condition around and go there with j") & 0x1FFF
        return (away >> 12 << 31 | (away >> 5 & 0x3F) << 25 | rs2 << 20 | rs1 << 15
                | BRANCHES[name] << 12 | (away >> 1 & 0xF) << 8 | (away >> 11 & 1) << 7 | 0x63)
    if name in ("lui", "auipc"):
        value = in_range(number(operands[1]), 0, 0xFFFFF, name)
        return value << 12 | register(operands[0]) << 7 | (0x37 if name == "lui" else 0x17)
    if name == "jal":
        away = distance(operands[1], 1 << 20, "") & 0x1FFFFF
        return (away >> 20 << 31 | (away >> 1 & 0x3FF) << 21 | (away >> 11 & 1) << 20
                | (away >> 12 & 0xFF) << 12 | register(operands[0]) << 7 | 0x6F)
    if name == "jalr":
        offset, rs1 = memory(operands[1])
        return offset << 20 | rs1 << 15 | register(operands[0]) << 7 | 0x67
    # the rest are the CSR instructions
    rd, csr = register(operands[0]), operands[1]
    if csr in CSRS:
        code = CSRS[csr]
    elif csr[:1].isdigit():
        code = in_range(number(csr), 0, 0xFFF, name)
    else:
        raise AsmError(f"`{csr}` is not a control register of this chip, use one of: "
                       + " ".join(CSRS))
    if name in CSR_REG:
        return code << 20 | register(operands[2]) << 15 | CSR_REG[name] << 12 | rd << 7 | 0x73
    value = in_range(number(operands[2]), 0, 31, name)
    return code << 20 | value << 15 | CSR_IMM[name] << 12 | rd << 7 | 0x73


def expand(line: Line, names: Names) -> list[int]:
    """The words of one instruction line; li and la can have two."""
    name, operands = line.name, line.operands
    if name in SHORT:
        form, real, pattern = SHORT[name]
        given = dict(zip(form, operands, strict=True))
        return [encode(real, [item.format(**given) for item in pattern], line.address, names)]
    if name not in ("li", "la"):
        return [encode(name, operands, line.address, names)]
    rd, value = register(operands[0]), names.value(operands[1], line.address)
    in_range(value, -(1 << 31), (1 << 32) - 1, name)
    low = ((value & 0xFFF) ^ 0x800) - 0x800
    high = ((value - low) >> 12) & 0xFFFFF
    addi = (low & 0xFFF) << 20 | rd << 7 | 0x13
    lui = high << 12 | rd << 7 | 0x37
    if line.size == 8:
        return [lui, addi | rd << 15]
    return [addi if high == 0 else lui]


def li_size(line: Line, names: Names) -> int:
    """li needs one instruction when the number is small or ends with twelve 0 bits."""
    try:
        value = names.value(line.operands[1], line.address)
    except Unknown:
        return 8                       # a label further down: always two
    low = ((value & 0xFFF) ^ 0x800) - 0x800
    return 4 if low == 0 or (value - low) & 0xFFFFFFFF == 0 else 8


# ---- two passes --------------------------------------------------------------------------------

def first_pass(line: Line, address: int, names: Names) -> int:
    """Take labels and constants, find out the size. Gives the address after this line."""
    text = without_comment(line.text).strip()
    while label := re.match(r"([\w.$]+)\s*:", text):
        if label[1].isdigit():
            names.local.append((label[1], address))
        else:
            names.define(label[1], address, label=True)
        text = text[label.end():].strip()
    line.address = address
    if not text:
        return address
    name, rest = [*text.split(None, 1), ""][:2]
    line.name, line.operands = name, split_operands(rest)
    count = len(line.operands)
    if name == ".include":
        if not line.included:
            raise AsmError('write .include "file", alone on its line')
        return address
    if name == ".equ":
        if count != 2:
            raise AsmError("write .equ NAME, value")
        names.define(line.operands[0], names.value(line.operands[1], address), label=False)
        return address
    if name in (".org", ".align"):
        if count != 1:
            raise AsmError(f"write {name} value")
        value = names.value(line.operands[0], address)
        if name == ".align":
            step = 1 << in_range(value, 0, 12, name)
            value = (address + step - 1) // step * step
        elif value < address:
            raise AsmError(f".org {value:#x} goes back: the program is at {address:#x} already")
        line.size = value - address
    elif name in (".byte", ".half", ".word"):
        if not count:
            raise AsmError(f"write {name} value, value, ...")
        line.size = count * {".byte": 1, ".half": 2, ".word": 4}[name]
        if name != ".byte" and address % (line.size // count):
            raise AsmError(f"{name} stands at address {address:#x}: put .align "
                           f"{1 if name == '.half' else 2} before it")
    elif name in (".ascii", ".asciz"):
        line.code = b"".join(text_bytes(item) + b"\0" * (name == ".asciz")
                             for item in line.operands)
        line.size = len(line.code)
    elif name.startswith("."):
        raise AsmError(f"`{name}` is not known, use one of: " + " ".join(DIRECTIVES))
    elif name not in FORMS:
        raise AsmError(f"`{name}` is not an instruction of this chip (RV32E has no mul, div, "
                       "compressed or atomic ones), use one of: " + " ".join(sorted(FORMS)))
    else:
        if count != len(FORMS[name]):
            raise AsmError(f"write {name} {', '.join(FORMS[name])}".rstrip())
        if address % 4:
            raise AsmError(f"an instruction stands at address {address:#x}: put .align 2 before "
                           "it")
        line.size = li_size(line, names) if name == "li" else 8 if name == "la" else 4
    if address + line.size > FLASH_BYTES:
        raise AsmError("the program is larger than the flash (16 MB)")
    return address + line.size


def second_pass(line: Line, names: Names) -> None:
    """Make the bytes of this line."""
    name = line.name
    if name in (".org", ".align"):
        line.code = bytes(line.size)
    elif name in (".byte", ".half", ".word"):
        width = {".byte": 1, ".half": 2, ".word": 4}[name]
        line.code = b"".join(
            (in_range(names.value(item, line.address), -(1 << (8 * width - 1)),
                      (1 << (8 * width)) - 1, name) & ((1 << (8 * width)) - 1)
             ).to_bytes(width, "little") for item in line.operands)
    elif name in FORMS:
        line.code = b"".join(word.to_bytes(4, "little") for word in expand(line, names))


def assemble(lines: list[Line], defines: dict[str, int] | None = None) -> Program:
    """Both passes over all lines; every mistake is collected before it stops."""
    names, mistakes, address = Names(defines or {}), [], 0

    def note(at: int, error: AsmError) -> None:
        line = lines[at]
        mistakes.append((at, f"{line.file}:{line.number}: {error}\n    {line.text.strip()}"))

    for at, line in enumerate(lines):
        try:
            address = first_pass(line, address, names)
        except AsmError as error:
            note(at, error)
            line.name = ""
    for at, line in enumerate(lines):
        try:
            second_pass(line, names)
        except AsmError as error:
            note(at, error)
    if mistakes:
        raise AsmError("\n".join(text for _, text in sorted(mistakes)))
    code = b"".join(line.code for line in lines)
    return Program(code, listing(lines), names.values)


def assemble_text(text: str, defines: dict[str, int] | None = None, name: str = "text") -> Program:
    """Assemble a string (no .include)."""
    return assemble([Line(name, number, content) for number, content
                     in enumerate(text.splitlines(), 1)], defines)


def listing(lines: list[Line]) -> str:
    """Address, word and source line. Data is shown byte by byte in the order of the memory."""
    out = []
    for line in lines:
        rows = []
        if line.name in FORMS:
            rows = [(line.address + at, f"{int.from_bytes(line.code[at:at + 4], 'little'):08x}")
                    for at in range(0, line.size, 4)]
        elif line.name in (".org", ".align"):
            rows = [(line.address, "")] if line.size else []
        else:
            rows = [(line.address + at, " ".join(f"{byte:02x}" for byte in line.code[at:at + 4]))
                    for at in range(0, line.size, 4)]
        first = f"{rows[0][0]:08x}  {rows[0][1]:<11}" if rows else " " * 21
        out.append(f"{first}  {line.text}".rstrip())
        out += [f"{at:08x}  {shown}" for at, shown in rows[1:]]
    return "\n".join(out) + "\n"


# ---- files -------------------------------------------------------------------------------------

def embed(path: Path, code: bytes) -> None:
    """Put the program between the two marker lines of a Python test."""
    text = path.read_bytes().decode("utf-8")
    end = "\r\n" if "\r\n" in text else "\n"
    lines = text.split(end)
    marks = [[number for number, line in enumerate(lines) if line.strip() == mark]
             for mark in (BEGIN, END)]
    if [len(found) for found in marks] != [1, 1] or marks[0][0] >= marks[1][0]:
        raise AsmError(f"{path.name} needs the lines `{BEGIN}` and `{END}`, each once")
    hexed = code.hex()
    block = ["PROGRAM_HEX = ("]
    block += [f'    "{hexed[at:at + 64]}"' for at in range(0, len(hexed), 64)]
    lines[marks[0][0] + 1:marks[1][0]] = [*block, ")"]
    path.write_bytes(end.join(lines).encode("utf-8"))


def image_files(program: Program) -> dict[str, bytes]:
    """The content of the three files."""
    return {"bin": program.code, "lst": program.listing.encode("utf-8"),
            "hex": "".join(f"{byte:02x}\n" for byte in program.code).encode("ascii")}


def define(text: str) -> tuple[str, int]:
    name, _, value = text.partition("=")
    try:
        return name, int(value, 0)
    except ValueError:
        raise argparse.ArgumentTypeError(f"`{text}`: write NAME=number") from None


def main(arguments: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Assembler for the Tiny RISC-V Microcontroller")
    parser.add_argument("source", help="the program text, for example sw/hello.s")
    parser.add_argument("-o", metavar="NAME", help="path of the three files without ending "
                        "(default: images/ beside the program, same name)")
    parser.add_argument("-D", metavar="NAME=VALUE", action="append", default=[], type=define,
                        help="set a constant; it counts more than .equ in the program")
    parser.add_argument("--embed", metavar="FILE",
                        help="also put the bytes into the marked block of this Python test")
    options = parser.parse_args(arguments)
    source = Path(options.source)
    base = Path(options.o) if options.o else source.parent / "images" / source.stem
    try:
        program = assemble(read_source(source, options.source.replace("\\", "/")),
                           dict(options.D))
        if not program.code:
            raise AsmError(f"{options.source} contains no instruction and no data")
        base.parent.mkdir(parents=True, exist_ok=True)
        for ending, data in image_files(program).items():
            Path(f"{base}.{ending}").write_bytes(data)
        if options.embed:
            embed(Path(options.embed), program.code)
    except AsmError as error:
        print(error, file=sys.stderr)
        return 1
    except OSError as error:
        print(f"cannot write the result: {error}", file=sys.stderr)
        return 1
    print(f"{base.name}: {len(program.code)} bytes, sum {sum(program.code):08x}")
    if options.embed:
        print(f"{options.embed}: program block written")
    return 0


if __name__ == "__main__":
    sys.exit(main())
