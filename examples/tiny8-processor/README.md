# Tiny8: follow two numbers through a processor

Start with [GUIDE.md](GUIDE.md). It leads you step by step and says what you must see.

Tiny8 is a very small but real processor. It reads its program from a memory inside the chip, one
instruction at every clock edge. It has one working register of eight bits, the accumulator. Its adder
is built from single gates, so you can follow every carry.

```text
program counter -> program memory -> decoder -> arithmetic -> accumulator -> output port
```

## The program

| Address | Instruction | Accumulator afterwards | Output |
| --- | --- | --- | --- |
| 0 | `LDI 3` | 3 | |
| 1 | `ADD 5` | 8 | |
| 2 | `XOR 1` | 9 | |
| 3 | `OUT` | 9 | 9 |
| 4 | `LDI 2` | 2 | |
| 5 | `ADD 4` | 6 | |
| 6 | `OUT` | 6 | 6 |
| 7 | `HALT` | 6 | |

It stands in [src/program_rom.sv](src/program_rom.sv). Every instruction has 12 bits: the first four
say what to do, the other eight are a number. `12'h103` is `LDI` (1) with the number 3.

## The instructions

| Code | Name | What it does |
| --- | --- | --- |
| `0` | NOP | Nothing; go to the next instruction |
| `1` | LDI | Put the number into the accumulator |
| `2` | ADD | Add the number |
| `3` | XOR | Compare bit by bit: 1 where the two differ |
| `4` | AND | 1 only where both bits are 1 |
| `5` | OUT | Show the accumulator at the output; `output_valid` is 1 for one clock |
| `6` | JMP | Go on at the address in the lowest four bits |
| `7` | JNZ | The same, but only if the accumulator is not 0 |
| `F` | HALT | Stop |

The codes 8 to E do nothing, like NOP.

## The waveform that comes with the sample

`tiny8_cpu.vcd` is a recorded waveform of this program, so you can look at one before you have any
tool installed. Verilator wrote it from `tb/tiny8_cpu_tb.sv` and an older version of
`src/tiny8_cpu.sv`, whose reset acted at once. A simulation of your own writes a new file into the
folder of its run and leaves this one alone.

## Limits

Tiny8 is a teaching processor. The program is part of the chip and cannot be loaded later. There is no
data memory, no interrupt and no pads. It is not RISC-V; for that, look at the RISC-V samples.

This version was built on SKY130 on 19 December 2026: accepted, and all 15 checks passed. The worst
setup slack of nine corners is 11.8 ns of 20 ns. `PL_TARGET_DENSITY_PCT` in the project file lets the
cells stand closer (70 %). Without it the tool raised the value itself and printed a warning.
