# RISC-V Microcontroller Chip

**Objective:** a small computer as a whole chip of its own. It has its own pads for the wires, its own protection against
sparks, its own power supply and its own edge.

The processor is the one of the sample Tiny RISC-V Microcontroller, file by file the same. There it is a tile: a piece of a
chip that many people share, and the shared frame has the pads. Here the frame is yours. The process is GlobalFoundries
GF180MCU (180 nm), the frame is the official project template of wafer.space, and the size is their quarter slot:
1.94 x 2.53 mm.

**New here? Open [GUIDE.md](GUIDE.md).** It leads you through everything in 15 short lessons. This page is the reference.

The first build downloads its own tools, several gigabytes.

## The chip in one picture

```text
  +-------------------------- seal ring ---------------------------+
  |  corner     4 analog pads, 5 unused, 5 V, ground       corner  |
  |          +------------------------------------------+          |
  |  UART    |  core: the logic                         |  memory  |
  |  receive,|                                          |  pads,   |
  |  data    |  mcu_spi <- mcu_bus <- mcu_core          |  UART    |
  |  from the|                |     registers x1 to x15 |  send,   |
  |  memo-   |                +-- mcu_gpio              |  inputs, |
  |  ries,   |                +-- mcu_uart              |  5 V,    |
  |  5 V,    |                +-- mcu_timer             |  ground  |
  |  ground  |                                          |          |
  |          +------------------------------------------+          |
  |  corner     clock, reset, 5 V, ground, outputs         corner  |
  +----------------------------------------------------------------+
```

The chip has no memory for programs. The program is in one memory chip beside it and the data are in another one. They talk
over one data wire each way, called SPI. One instruction of 32 bits needs 64 clocks to arrive.

## What a whole chip has that a tile does not have

| Part | What it is for | Where you see it in **View layout** |
| --- | --- | --- |
| Pads | Squares of bare metal. A thin wire is fixed on each and leads to the package or the board | Layer `37/0` (Pad): the openings over the 56 pads |
| Pad cells | Around the metal: a strong driver, an input buffer, weak resistors to 5 V and to ground | Press **Cell outlines**: `gf180mcu_fd_io__bi_24t` (bidirectional), `gf180mcu_fd_io__in_c` (input), `gf180mcu_fd_io__in_s` (clock), `gf180mcu_fd_io__asig_5p0` (analog) |
| ESD diodes | A finger can carry thousands of volts. Diodes in every signal pad lead such a spark to the supply or to ground, before it reaches the thin transistors | Inside the pad cells. Layer `115/5` (DIODE_MK) marks the diodes, layer `24/5` (ESD_MK) marks the strong transistors that take the spark in the digital pads |
| ESD clamps | A spark on the supply itself. A circuit in every power pad and in every corner connects 5 V and ground for a moment | Inside `gf180mcu_fd_io__dvdd`, `gf180mcu_fd_io__dvss` and the corner cells |
| Power pads | 8 pads: 4 for 5 V and 4 for ground, one pair on each side, so that the current has short ways | `gf180mcu_fd_io__dvdd` and `gf180mcu_fd_io__dvss` |
| Corner and filler cells | They close the ring, so that the supply wires of the pads run around the whole chip | `gf180mcu_fd_io__cor` and `gf180mcu_fd_io__fill10`, `fill5`, `fill1` and `fillnc` |
| Core ring | Wide metal around the logic. It takes the power from the pads to the rows of cells | Just inside the pads, on Metal3 and Metal4, 25 micrometres wide |
| Seal ring | A closed wall at the edge. It stops cracks from the saw and keeps water out | The outermost shapes: the cell `sealring`, as large as the whole chip |
| Fill | Small pieces without a function. The factory polishes the layers flat, and for that no place may be empty | Layers with the ending `/4`, for example `34/4` (Metal1_Dummy) to `81/4` (Metal5_Dummy): all five, and `22/4` and `30/4` below them (silicon and gates) |
| ID cells | Places for the number of the project, the number of the run and a QR code of wafer.space | `gf180mcu_ws_ip__project_id`, `gf180mcu_ws_ip__shuttle_id`, `gf180mcu_ws_ip__qrcode_id`, `gf180mcu_ws_ip__marker`, `gf180mcu_ws_ip__logo` |

The pad library says what its protection is made for: 2,000 V from a person (human body model), 200 V from a machine (machine
model) and 500 V from the charged chip itself (charged device model). The analog pads have only the diodes for the first of the
three. This is what the documentation of the library says. This chip was never made or tested.

## Pads

Side and number are the same as in the list **Pin-out for bring-up** in the window **wafer.space target**. South and north count
from left to right, east and west from bottom to top.

| Side | # | Pad | What it does | Pull |
| --- | --- | --- | --- | --- |
| south | 1 | `clk_PAD` | Clock, 12.5 MHz | none |
| south | 2 | `rst_n_PAD` | Reset, 0 = reset | none |
| south | 3 | `DVSS 0` | Ground | none |
| south | 4 | `DVDD 0` | Supply, 5 V | none |
| south | 5 | `bidir_PAD[0]` | Output 0 | down |
| south | 6 | `bidir_PAD[1]` | Output 1 | down |
| south | 7 | `bidir_PAD[2]` | Output 2 | down |
| south | 8 | `bidir_PAD[3]` | Output 3 | down |
| south | 9 | `bidir_PAD[4]` | Not used | down |
| south | 10 | `bidir_PAD[5]` | Output 5 | down |
| south | 11 | `bidir_PAD[6]` | Output 6 | down |
| east | 1 | `bidir_PAD[7]` | Output 7 | down |
| east | 2 | `bidir_PAD[8]` | UART send | up |
| east | 3 | `bidir_PAD[9]` | Program memory select, 0 = selected | up |
| east | 4 | `bidir_PAD[10]` | RAM select, 0 = selected | up |
| east | 5 | `bidir_PAD[11]` | SPI clock to the memories | down |
| east | 6 | `bidir_PAD[12]` | Data to the memories | down |
| east | 7 | `bidir_PAD[13]` | Input 0 | down |
| east | 8 | `bidir_PAD[14]` | Input 1 | down |
| east | 9 | `DVSS 1` | Ground | none |
| east | 10 | `DVDD 1` | Supply, 5 V | none |
| east | 11 | `bidir_PAD[15]` | Input 2 | down |
| east | 12 | `bidir_PAD[16]` | Not used | down |
| east | 13 | `bidir_PAD[17]` | Input 4 | down |
| east | 14 | `bidir_PAD[18]` | Input 5 | down |
| east | 15 | `bidir_PAD[19]` | Input 6 | down |
| east | 16 | `bidir_PAD[20]` | Input 7 | down |
| east | 17 | `bidir_PAD[21]` | Not used | down |
| north | 1 | `analog_PAD[3]` | Not used | none |
| north | 2 | `analog_PAD[2]` | Not used | none |
| north | 3 | `DVSS 2` | Ground | none |
| north | 4 | `DVDD 2` | Supply, 5 V | none |
| north | 5 | `analog_PAD[1]` | Not used | none |
| north | 6 | `analog_PAD[0]` | Not used | none |
| north | 7 | `bidir_PAD[26]` | Not used | down |
| north | 8 | `bidir_PAD[25]` | Not used | down |
| north | 9 | `bidir_PAD[24]` | Not used | down |
| north | 10 | `bidir_PAD[23]` | Not used | down |
| north | 11 | `bidir_PAD[22]` | Not used | down |
| west | 1 | `bidir_PAD[37]` | Not used | down |
| west | 2 | `bidir_PAD[36]` | Not used | down |
| west | 3 | `bidir_PAD[35]` | Not used | down |
| west | 4 | `bidir_PAD[34]` | Not used | down |
| west | 5 | `bidir_PAD[33]` | Not used | down |
| west | 6 | `bidir_PAD[32]` | Not used | down |
| west | 7 | `bidir_PAD[31]` | Not used | down |
| west | 8 | `bidir_PAD[30]` | Not used | down |
| west | 9 | `bidir_PAD[29]` | Not used | down |
| west | 10 | `bidir_PAD[28]` | Not used | down |
| west | 11 | `bidir_PAD[27]` | Not used | down |
| west | 12 | `input_PAD[3]` | Not used | down |
| west | 13 | `input_PAD[2]` | Not used | down |
| west | 14 | `VSS 0` | Ground | none |
| west | 15 | `VDD 0` | Supply, 5 V | none |
| west | 16 | `input_PAD[1]` | Data from the memories | up |
| west | 17 | `input_PAD[0]` | UART receive | up |

"Pull" is a weak resistor inside the pad, 80 to 210 kOhm. It decides when nothing else drives the pad.

### What the pads do, and when

| Pads | While `rst_n_PAD` is 0, also without a clock | After the reset |
| --- | --- | --- |
| Outputs, UART send, the four memory pads | Off. Only the pulls hold them: outputs at 0, UART line at 1, both memories not selected | The chip drives them |
| Input 0 to 7 | Input on, pulled to 0 | The same |
| UART receive, data from the memories | Input on, pulled to 1 | The same |
| Not used, `bidir_PAD` | Driver off, input off, pulled to 0 | The same |
| Not used, `input_PAD[2]` and `input_PAD[3]` | Pulled to 0. This kind of pad has no driver, and its input is always on | The same |

So nothing on your board is pushed by a chip that has no clock yet, and the program memory can be written over the same wires.
The testbench checks this table all the time.

**The clock pad and the reset pad have no pull.** The frame decides that. The board must drive both at all times.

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

This is a documented part of RISC-V and **not a certified RISC-V core**. The official test suite was not run.

## Addresses

| Address | What | Notes |
| --- | --- | --- |
| `0x0000_0000` to `0x0001_FFFF` | Program memory, 128 KB | The processor starts at 0. A write does nothing. The same memory appears again up to `0x00FF_FFFF` |
| `0x0100_0000` to `0x0101_FFFF` | RAM, 128 KB | Read, write and run programs. The same memory appears again up to `0x01FF_FFFF` |
| `0x0200_0000` to `0x0200_00FF` | The chip's own registers | See the next table. The same registers appear again every 256 bytes up to `0x02FF_FFFF` |
| anything else | Nothing | Reads give 0 |

The sizes are those of the two memory chips below. The chip itself sends 24 address bits, enough for 16 MB each.

The chip's own registers are at `0x0200_0000` plus this offset. Always use `lw` and `sw`.

| Offset | Name | Read | Write | After reset |
| --- | --- | --- | --- | --- |
| `0x00` | `GPIO_OUT` | the output bits; bit 4 is 0 | sets the outputs; bit 4 does nothing | 0 |
| `0x04` | `GPIO_IN` | the inputs; bit 3 is the UART line | nothing | |
| `0x08` | `GPIO_RISE` | 1 = this input went from 0 to 1, or was already 1 when the reset ended; bit 3 is 0 | a 1 clears this bit | 0 |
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

`UART_DIV` starts with 217. That is about 57,600 baud on this chip. The programs here set it to 109, which is 115,200 baud less
0.5 %. Set `TIMECMP` at least 2,000 clocks ahead: if `TIME` has passed it already, the alarm comes only after one full round of the
counter, 344 seconds.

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
| `0x8000_000B` | UART or input (first, if both wait) |

A trapped instruction changes no register and no memory. These control registers exist; any other is an illegal instruction.

| Name | What it holds |
| --- | --- |
| `mstatus` | Bit 3: interrupts on. Bit 7: the same before the last trap. Bits 12:11 are always 1 |
| `mie`, `mip` | Which interrupts are allowed, which are waiting: bit 7 timer, bit 11 UART and inputs |
| `mepc`, `mcause` | Where and why. `mepc` has the bits 24:2, `mcause` has the bits 31 and 3:0 |
| `mtvec`, `misa`, `mtval` | Fixed: `0x10`, `0x4000_0010`, 0. A write does nothing |
| `mhartid`, `mvendorid`, `marchid`, `mimpid` | 0. A write is an illegal instruction |

## Speed

The clock is **12.5 MHz**: one clock is 80 ns. The chip is built for this clock, and the programs count with it. It does about 0.18
million instructions per second in straight code: about 69 clocks for one instruction. A jump needs about 135 and a load or store in
the RAM about 265. The self test, with everything in it, took about 79,840 clocks for 907 steps in the simulation, that is 88 on average.

A slower clock works too, with other numbers in the programs. Both memories keep their data by themselves, so nothing is lost when
the clock stands still.

## The board around the chip

This board was **not built**. The list says what the data sheets ask for.

**Everything runs at 5 V.** The cells and the pads are used as 5 V parts here, and the timing is calculated for 4.5 to 5.5 V only.
This decides which parts fit:

| Part | Example | Why it fits | Source |
| --- | --- | --- | --- |
| Program memory, 128 KB | ST M95M01E-F (EEPROM) | Supply 1.7 to 5.5 V, and 16 MHz at 4.5 V or more. The chip sends the byte FFh once after each reset. This memory does not know it, and then waits until it is not selected any more | ST DS14696, revision 2: section 5, tables 4, 6 and 10 |
| RAM, 128 KB | Microchip 23LC1024 (static RAM) | Supply 2.5 to 5.5 V, 20 MHz. It keeps its data by itself, so a slow clock does no harm | Microchip DS20005142C: tables 1-1, 1-2 and 2-1 |

**The memories of the Tiny Tapeout version do not fit.** They are 3.3 V parts, and this chip would drive 5 V into them. A level
shifter between chip and memory would solve that. But their RAM has a second problem: it must not stay selected for longer than
8 microseconds, and at 12.5 MHz reading one word takes 10.2.

| Pad of the chip | Program memory | RAM | Note |
| --- | --- | --- | --- |
| `bidir_PAD[9]` | S (select) | | |
| `bidir_PAD[10]` | | CS (select) | |
| `bidir_PAD[11]` | C (clock) | SCK | 6.25 MHz. The edges are fast: keep the wire short, and put a resistor of about 33 Ohm beside the chip |
| `bidir_PAD[12]` | D (data in) | SI | |
| `input_PAD[1]` | Q (data out) | SO | |
| none | W and HOLD to 5 V | HOLD and SIO2 to 5 V, with 10 kOhm each | No input of a memory may float |

| What else the board needs | Details |
| --- | --- |
| Supply, 5 V | Connect **all** 4 supply pads and **all** 4 ground pads. Put 100 nF beside each pair and beside each memory, and 10 uF once. These are usual values, not calculated ones |
| Clock | An oscillator with 12.5 MHz. Its output may have 5 V or 3.3 V: the pad takes everything above 2 V as 1 |
| Reset | A part that holds `rst_n_PAD` at 0 until the supply is stable and 10 clocks have passed, and then gives one clean, fast edge. The pad has no pull and no noise filter, so a resistor with a capacitor alone is not good enough. The chip has no power-on reset of its own |
| UART adapter | The chip sends with 5 V, so the input of the adapter must stand 5 V. Its output may have 3.3 V. 115,200 baud, 8 bits, no parity, 1 stop bit |
| Writing the program | A 5 V tool that drives S, C and D of the program memory while `rst_n_PAD` is 0, and lets go before the reset ends. The memory needs 3.5 V for a 1, so a 3.3 V tool does not work directly |
| LEDs at the outputs | With a resistor each. During the reset an output is only pulled to 0 weakly |
| Pads that are not used | Leave them open. The bidirectional pads and the inputs hold themselves; behind the analog pads there is no circuit |

## Your own program

```text
python3 sw/asm.py sw/hello.s
```

Run this in the terminal of NanoMuck: search (Ctrl+Shift+P) for **Toggle terminal panel**. The assembler is one Python file;
nothing has to be installed. It writes three files into `sw/images/`: `.bin` for the program memory, `.hex` for the simulator, and
`.lst`, which shows address, machine word and source line side by side.

| Program | What it does | Files in `sw/images/` |
| --- | --- | --- |
| `sw/pads.s` | Uses every pad and every part once. The first program for a new board | `pads`, and `pads_sim` with a fast UART |
| `sw/hello.s` | Says hello, then blinks output 0. Needs no RAM | `hello`, and `hello_sim` with short times |
| `sw/interrupts.s` | Timer, UART and input interrupts at the same time, stack in RAM | `interrupts` and `interrupts_sim` |
| `sw/selftest.s` | Every instruction and every trap | `selftest`, with the golden trace `selftest.trace` |

**The programs learn the clock in one place:** `CLOCK_HZ`, `CLOCKS_500MS` and `CLOCKS_BIT` at the top of `sw/mcu.inc`. For another clock
change these three, `CLOCK_NS` in `tb/mcu_chip_tb.sv` and the clock in the project settings together.

Programs are not part of the chip. A new program does not make an accepted build out of date.

## How it is checked

* **Simulate RTL** runs everything between the pads, with models of both memories, of the pulls in the pads, and of the tool that
  writes the program memory. It compares every instruction of the self test with the **golden trace**: a file that the reference model
  `verify/rv32e_model.py` wrote. It receives the text of the real program at 115,200 baud. It tries every input and every output.
* All the time it checks the rules for the pads: nothing drives in reset, nothing floats, no pad has both pulls, chip and board
  never drive the same pad, and the pads without a job are off.
* The build checks the layout: the rules of the factory with two programs, the comparison of layout and netlist, antenna rules, how
  full each layer is, the voltage drop in the power wires, and the timing at nine combinations of process, voltage, temperature and
  wires.
* The **official precheck** of wafer.space runs on the finished file, with their rules and their version of the process kit.

### What is not checked

* **No program runs on the finished gates.** NanoMuck does that for Tiny Tapeout tiles only. For this chip it compares the layout
  with the netlist, but nothing compares the netlist with the source text. The template of wafer.space has a command for such a
  simulation (`make sim-gl`). NanoMuck does not run it.
* The timing is calculated for 4.5 to 5.5 V. Nothing is known about 3.3 V.
* The protection against sparks is the work of the pad library. No check here calculates how good it is.
* The model of the pads in the testbench follows the documentation of the library. It knows 0, 1 and who drives, but no voltages.
* The board, the packaging and the tool that writes the program were never built.

## Numbers of the build

| What | Value |
| --- | --- |
| Build and precheck | 20 December 2026: accepted, every check `passed`. 28 minutes for the build and 36 for the precheck, without the download |
| Size of the chip | 1,936 x 2,531 micrometres with the seal ring. The slot fixes it |
| Logic | 4,746 cells with 138,873 square micrometres after synthesis. In the finished chip the logic fills 10.5 percent of the core |
| Setup timing, smallest reserve | 25.78 ns of 80 ns, at the corner with slow transistors, 125 °C and 4.5 V |
| Hold timing, smallest reserve | 0.34 ns, at the corner with fast transistors, -40 °C and 5.5 V |
| Rules of the factory | 0 findings in Magic DRC, KLayout DRC, LVS and the antenna check |
| Voltage drop | 0.006 mV of 5 V at the worst place. Only for a steady current, not for the moment when many gates switch |
| Official precheck | Passed: all 17 steps, with the checks for chip-on-board |

## Settings of the build, and why

They are in `asic.overrides` of the project file. With the settings of the template alone, every check of the factory passed too, but 854 pins had
signals that rise or fall too slowly at the slow corners: up to 5.5 ns, where 3 ns is the limit of the program. The core is in the middle of a big empty
frame, so many wires are long, and some gates are too weak for them.

| Setting | Value | Why |
| --- | --- | --- |
| `EXTRA_EXCLUDED_CELLS` | The delay cells, and the weakest size of 11 gates with three or more inputs, such as `nor4_1` and `oai32_1` | These gates have several transistors in a row. They were the slowest ones. **Leave out cells…** in the build settings marks them as *weak* and ticks them for you |
| `DESIGN_REPAIR_MAX_SLEW_PCT`, `DESIGN_REPAIR_MAX_CAP_PCT` | 30 | The repair after placement aims 30 % below the limit, because the real wires are not known yet |
| `RUN_POST_GRT_DESIGN_REPAIR` | `true` | A second repair, when the rough way of every wire is known |
| `GRT_DESIGN_REPAIR_MAX_SLEW_PCT`, `GRT_DESIGN_REPAIR_MAX_CAP_PCT` | 28 and 20 | The reserve of this second repair. With 35 it did not end in 11 minutes |
| `CTS_CLK_MAX_WIRE_LENGTH` | 300 micrometres | Shorter wires in the clock tree. Its first buffer had too much load |

With them no pin of the core is above a limit at any of the nine corners. The delay cells are in the list because a list in the project replaces the
list that the program writes by itself.

## Files

| Folder | Content |
| --- | --- |
| `src/` | The chip, one module per file. `chip_core.sv` is the top: everything between the pads. The frame adds `chip_top` around it |
| `tb/` | Testbench, models of both memories, the computer at the UART, trace checker |
| `sw/` | Assembler, programs, finished images |
| `verify/` | Reference model of the processor |

## What remains before a factory

Nothing here was submitted, and nobody has accepted anything.

1. **An open run.** A run is one production that people share. This project is made for Run 3 of wafer.space, which took files until
   16 December 2026. It is closed. Look at [wafer.space](https://wafer.space/) for the next one.
2. **The frame of that run.** It may differ from the one of Run 3: other rules, another ring, another precheck. Then NanoMuck needs
   the new files, and you build and check again.
3. **A review** by somebody who has made chips, above all of the pads, the supply and the board.
4. **A simulation of the finished gates.** See "What is not checked".
5. **Money.** On 19 December 2026 the site of wafer.space listed 3,000 US dollars for a quarter slot of Run 3 with 1,000 dies, and for
   fixing dies on small boards 1,500 dollars plus 1.50 for each die. Look up the price of your run yourself.
6. **Packaging.** A die is a bare piece of silicon. Somebody has to fix it and connect the wires. wafer.space offers this for chips
   that keep the standard ring, as this one does.
7. **A board and a plan for the first minutes:** supply with a current limit, clock, reset, then `pads` as the first program.

## Limits

* This is a lesson, not a promise of a working chip.
* wafer.space decides what it accepts. A passed precheck is not their acceptance.
* The chip needs two memory chips beside it, and it has no debug port. When the program memory is empty or wrong, it shows nothing.
