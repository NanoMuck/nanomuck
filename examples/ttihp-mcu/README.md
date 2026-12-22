# Tiny RISC-V Microcontroller

A small computer on one chip, complete from the program text to the files for a chip factory: a RISC-V processor, 7 inputs,
7 outputs, a serial port (UART) and a timer. It is built as a 3x2 tile for Tiny Tapeout's shuttle TTIHP27a, in IHP's 130 nm
process SG13CMOS5L.

**New here? Open [GUIDE.md](GUIDE.md).** It leads you through everything in 14 short lessons. This page is the reference:
what the chip can do, which addresses it uses and where the files are.

The first build downloads about 1.7 GB (6.5 GB on disk), because this process needs a LibreLane of its own.

## The chip in one picture

```text
   flash chip            +--------------------- tile ---------------------+
   (the program) <--SPI--| mcu_spi <- mcu_bus <- mcu_core                 |
   RAM chip      <--SPI--|              |        registers x1 to x15      |
   (the data)            |              |        ALU, decoder, traps      |
                         |              +-- mcu_gpio  <-> inputs, outputs |
                         |              +-- mcu_uart  <-> serial port     |
                         |              +-- mcu_timer                     |
                         +------------------------------------------------+
```

The chip has no memory of its own. The program is in a flash chip and the data are in a RAM chip; both sit on a small board
that plugs into the Tiny Tapeout demo board (the "QSPI Pmod"). They talk over one data wire each way, called SPI. One
instruction of 32 bits needs 64 clocks to arrive. The processor then needs only about 5 more, so it can be simple: one
instruction after the other, no cache.

## Instructions

The processor knows **RV32E**: all basic 32-bit instructions of RISC-V, with 15 registers (`x1` to `x15`) instead of 31.

| Group | Instructions |
| --- | --- |
| Register with register | `add sub sll slt sltu xor srl sra or and` |
| Register with constant | `addi slti sltiu xori ori andi slli srli srai` |
| Large constants | `lui auipc` |
| Jumps | `jal jalr beq bne blt bge bltu bgeu` |
| Memory | `lb lh lw lbu lhu sb sh sw` |
| System | `ecall ebreak mret csrrw csrrs csrrc csrrwi csrrsi csrrci`; `fence fence.i wfi` do nothing |

There is no multiply, and there are no compressed or atomic instructions. A shift takes one clock for every bit.

This is a documented part of RISC-V and **not a certified RISC-V core**. The official test suite was not run. What was tested
is listed under [How it is checked](#how-it-is-checked).

## Addresses

| Address | What | Notes |
| --- | --- | --- |
| `0x0000_0000` to `0x00FF_FFFF` | Flash, 16 MB | The processor starts at 0. A write does nothing |
| `0x0100_0000` to `0x017F_FFFF` | RAM, 8 MB | Read, write and run programs. The same memory appears again at `0x0180_0000` |
| `0x0200_0000` to `0x0200_00FF` | The chip's own registers | See the next table. The same registers appear again every 256 bytes up to `0x02FF_FFFF` |
| anything else | Nothing | Reads give 0 |

The chip's own registers are at `0x0200_0000` plus this offset. Always use `lw` and `sw`.

| Offset | Name | Read | Write | After reset |
| --- | --- | --- | --- | --- |
| `0x00` | `GPIO_OUT` | the output bits; bit 4 is 0 | sets the pins `uo[7:0]`; bit 4 does nothing | 0 |
| `0x04` | `GPIO_IN` | the pins `ui[7:0]` | nothing | |
| `0x08` | `GPIO_RISE` | 1 = this pin went from 0 to 1, or was already 1 when the reset ended; bit 3 is 0 | a 1 clears this bit | 0 |
| `0x0C` | `GPIO_IE` | which `GPIO_RISE` bits cause an interrupt | the same | 0 |
| `0x10` | `UART_DATA` | the last byte received; reading makes room for the next | sends this byte; ignored while busy | 0 |
| `0x14` | `UART_STATUS` | bit 0: ready to send, bit 1: a byte is waiting, bit 2: a byte was lost | a 1 in bit 2 clears it | 1 |
| `0x18` | `UART_DIV` | clocks per bit, 12 bits, at least 8 | the same | 217 |
| `0x1C` | `UART_IE` | bit 0: interrupt while a byte is waiting | the same | 0 |
| `0x20` | `TIME` | counts clocks, 32 bits | nothing | 0 |
| `0x24` | `TIMECMP` | the alarm time | sets the alarm time and clears the alarm | `0xFFFF_FFFF` |
| `0x28` | `TIMER_STATUS` | bit 0: alarm. It comes when `TIME` is equal to `TIMECMP` | nothing | 0 |
| `0x30` | `RAM_CMD` | 0 | sends one byte as a command to the RAM chip | |
| `0x34` | `ID` | `0x53424D31`, the letters SBM1 | nothing | |
| `0xFC` | `SIM_EXIT` | 0 | nothing in the chip; a testbench ends the test here, 0 = passed | |

217 clocks per bit are 115200 baud at 25 MHz. Set `TIMECMP` at least 2,000 clocks ahead: if `TIME` has passed it already, the
alarm comes only after one full round of the counter, 172 seconds at 25 MHz.

## Traps and interrupts

When something special happens, the processor stores where it was in `mepc`, why in `mcause`, and goes to address `0x10`.
`mret` goes back. Interrupts are looked at between two instructions.

| `mcause` | Why |
| --- | --- |
| 0 | Jump to an address that is not a multiple of 4 (`mepc` is the jump itself) |
| 2 | Not an instruction of this chip |
| 3 | `ebreak` |
| 4, 6 | Load or store at a wrong address: words need a multiple of 4, halves a multiple of 2 |
| 11 | `ecall` |
| `0x8000_0007` | Timer alarm |
| `0x8000_000B` | UART or input pin (first, if both wait) |

A trapped instruction changes no register and no memory. These control registers exist; any other is an illegal instruction.

| Name | What it holds |
| --- | --- |
| `mstatus` | Bit 3: interrupts on. Bit 7: the same before the last trap. Bits 12:11 are always 1 |
| `mie`, `mip` | Which interrupts are allowed, which are waiting: bit 7 timer, bit 11 UART and pins |
| `mepc`, `mcause` | Where and why. `mepc` has the bits 24:2, `mcause` has the bits 31 and 3:0 |
| `mtvec`, `misa`, `mtval` | Fixed: `0x10`, `0x4000_0010`, 0. A write does nothing |
| `mhartid`, `mvendorid`, `marchid`, `mimpid` | 0. A write is an illegal instruction |

## Pins

| Pin | Function |
| --- | --- |
| `ui[0]` | input 0 |
| `ui[1]` | input 1 |
| `ui[2]` | input 2 |
| `ui[3]` | UART receive |
| `ui[4]` | input 4 |
| `ui[5]` | input 5 |
| `ui[6]` | input 6 |
| `ui[7]` | input 7 |
| `uo[0]` | output 0 |
| `uo[1]` | output 1 |
| `uo[2]` | output 2 |
| `uo[3]` | output 3 |
| `uo[4]` | UART send |
| `uo[5]` | output 5 |
| `uo[6]` | output 6 |
| `uo[7]` | output 7 |
| `uio[0]` | flash select (low = selected) |
| `uio[1]` | SPI data to the memories (SD0) |
| `uio[2]` | SPI data from the memories (SD1) |
| `uio[3]` | SPI clock |
| `uio[4]` | SD2 (always high) |
| `uio[5]` | SD3 (always high) |
| `uio[6]` | RAM A select (low = selected) |
| `uio[7]` | RAM B select (always high) |

`uio[2]` is the only one of these pins that is an input. While `rst_n` is 0, the chip lets go of all `uio` pins, so the demo board can write a new
program into the flash.

## Speed

The tile is built for a clock of 25 ns (40 MHz). All programs and the datasheet use **25 MHz**, because the way to the memory
chips and back needs time. At 25 MHz the chip does about 0.36 million instructions per second in straight code: about 69 clocks for
one instruction. A jump needs about 135 and a load or store in the RAM about 265. The self test, with everything in it, took 84,165
clocks for 950 steps in the simulation, that is 89 on average.

Use 20 MHz or more when a program uses the RAM: the RAM chip must not stay selected for longer than 8 microseconds.

## Your own program

```text
python3 sw/asm.py sw/hello.s
```

Run this in the terminal of NanoMuck: search (Ctrl+Shift+P) for **Toggle terminal panel**. The assembler is one Python file; nothing has to be installed. It writes three files into
`sw/images/`: `.bin` for the flash, `.hex` for the simulator, and `.lst`, which shows address, machine word and source line side by
side. A mistake is shown with its line, and then nothing is written. `python3 sw/asm.py --help` lists the options.

| Program | What it does | Files in `sw/images/` |
| --- | --- | --- |
| `sw/hello.s` | Says hello, then blinks `uo[0]`. Needs only the flash | `hello`, and `hello_sim` with short times |
| `sw/interrupts.s` | Timer, UART and pin interrupts at the same time, stack in RAM | `interrupts` and `interrupts_sim` |
| `sw/selftest.s` | Every instruction and every trap | `selftest`, with the golden trace `selftest.trace` |
| `sw/gl_smoke.s` | Short test for the finished gates | `gl_smoke`; it is also inside `test/test.py` |

Programs are not part of the chip. A new program does not make an accepted build out of date.

## How it is checked

* **Simulate RTL** runs the whole chip with models of the two memory chips. It compares every instruction of the self test with the
  **golden trace**: a file that the reference model `verify/rv32e_model.py` wrote. Then it reads the UART pin, the blinking
  output and the interrupts.
* `python3 verify/run_checks.py` in the terminal also tests the parts alone and compares 20 random programs. It ends by putting a
  mistake into a copy of the processor: the comparison must find it.
* The model was written from the RISC-V manuals and not from the hardware. It is compared with words that the Clang compiler made and with
  the simulator of another project.
* The export contains `test/test.py`. It runs on the source and again on the finished gates.

## Files

| Folder | Content |
| --- | --- |
| `src/` | The chip, one module per file. `tt_um_wafersmith_mcu.sv` is the top |
| `constraints/` | The clock and the times at the pins for the build |
| `tb/` | Testbench, models of flash and RAM, trace checker; `tb/unit/` tests single parts |
| `sw/` | Assembler, programs, finished images |
| `verify/` | Reference model, random programs, `run_checks.py` |
| `test/` | Test that goes into the export |

## Limits

* Nothing was submitted and no chip was made. The files are a finished exercise, not a promise of a working chip.
* Tiny Tapeout decides what it accepts. IHP calls this process kit a preview.
* The chip needs the QSPI Pmod. How to write the `.bin` file into the flash with the demo board was not tried.
