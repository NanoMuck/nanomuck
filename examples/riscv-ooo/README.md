# Tutorial: an out-of-order RISC-V chip, from RTL to a precheck-clean die

Start with [GUIDE.md](GUIDE.md) for prerequisites, the file map, step-by-step workflow,
expected observations, safe experiments, troubleshooting and completion limits.

This project takes a real out-of-order processor that runs on an FPGA and turns it into a
complete chip you could send to fabrication: a whole GlobalFoundries 180 nm die with a pad
ring, a seal ring, a bootloader in ROM, RAM, a UART and GPIO. You will read the design,
compile programs for it, simulate it at the pins, check it against the official RISC-V
tests and a golden model, build the layout, and run the foundry broker's own submission
check, all inside NanoMuck.

> **What "ready" means here.** At the end, NanoMuck's build acceptance and
> wafer.space's official precheck pass on your machine. That is the same check
> wafer.space runs on submissions, but their own review is authoritative, and nothing
> here certifies that the silicon will work. Section 9 lists what is not verified.

**Time:** about 20 minutes of reading and simulation, then about 8½ hours of waiting for
the build and precheck on a laptop (24 threads, 8 GB for WSL). Most of that is KLayout's
full-die DRC, which runs in the build and again in the precheck. Keep the computer awake:
sleep pauses the build.

## 1. Create the project

This example is in the source of NanoMuck, not in the list under **Examples**. Copy the folder
`examples/riscv-ooo` to a place of your own and open the copy with **Open project…**. It contains:

| Folder | What is in it |
| --- | --- |
| `rtl/ooo/` | The out-of-order RV32IM core (from the earlier FPGA project `kv260-rv32-ooo`) |
| `rtl/soc/` | UART and GPIO peripherals (from the same repository) |
| `rtl/asic/` | What makes it a chip: RAM, boot ROM, SoC top, wafer.space `chip_core` |
| `sw/` | Bootloader, runtime, example programs, `build.sh`; `sw/images/` holds prebuilt programs |
| `tb/chip_tb.sv` | Board-level testbench: the chip's pins, a UART, pass/fail |
| `verify/` | Golden-model co-simulation (instruction-set simulator in Python) |
| `UPSTREAM.md` | Exactly what came from the FPGA project and every change made |
| `SPEC_OOO.md` | The core's specification |

## 2. The processor

`rv32_core` is a single-issue, out-of-order, speculative RV32IM core. Read `SPEC_OOO.md`
alongside this summary.

```
 F1 ──► F2 ──► DEC ──► REN ──► RS (8) ──► ALU / MDU / LSU ──► CDB ──► ROB (32) ──► commit
 PC, BTB,      decode   RAT,    wake-up      execute out of      one      in order:
 gshare, RAS            free    + select     order               result   registers,
                        list                                     bus      stores, traps
```

* **Register renaming** (`ooo_rename.sv`): the 32 architectural registers map onto 64
  physical ones (`ooo_prf.sv`). A free list hands out physical registers; a busy table
  marks results still in flight. This removes false dependencies (WAR/WAW).
* **Reservation stations** (`ooo_rs.sv`, Tomasulo): 8 entries wait for their operands,
  snoop the common data bus, and issue the oldest ready instruction.
* **Reorder buffer** (`ooo_rob.sv`, 32 entries): instructions complete in any order but
  retire in program order, so exceptions are precise. Stores reach memory only at commit.
* **Store queue** (`ooo_lsu.sv`, 8 entries): loads wait for older store addresses and take
  data forwarded from matching stores.
* **Branch prediction** (`ooo_fetch.sv`): gshare (8-bit history, 256 two-bit counters), a
  64-entry BTB and an 8-entry return-address stack. A mispredicted branch rewinds the
  rename map by walking the ROB back.

The memory interface is deliberately simple: an address in one cycle, data in the next,
for instruction fetch and data at the same time, and no wait signal. Keep that in mind:
it decides the chip's memory design.

## 3. From an FPGA SoC to a chip

The FPGA system (`soc_top` upstream) has a 4 KB boot ROM and a 64 KB RAM, both dual-port
block RAMs, plus a UART and GPIO. A chip has no block RAM for free, so three things change
(`rtl/asic/`, details in `UPSTREAM.md`):

1. **RAM.** GF180MCU's SRAM macros (512 × 8 bits, 0.43 × 0.48 mm) have one port, and the
   core needs two every cycle (fetch and data) with no way to wait. The chip therefore
   keeps **two copies** of its 4 KB RAM, eight macros each (`ram_copy.sv`, `asic_ram.sv`):
   the data copy serves loads and stores; the instruction copy serves fetch and takes
   every store made while fetch is *not* reading RAM. While the bootloader runs from ROM,
   a program it loads therefore lands in both copies. It then enters the program with
   `mret`, which takes effect only when it commits, after every earlier store has been
   written, so the out-of-order core cannot fetch the program before it is complete.
   The price: self-modifying code is not supported (RV32IM has no `FENCE.I` anyway), and
   16 macros cost about 3.4 mm². Programs get 4 KB including the stack; addresses repeat
   every 4 KB.

   *Why not flip-flops?* That was the first design: 4 KB of flip-flops with two read ports
   needs no software rule, but it is about 4.5 mm² of logic, synthesis exhausted the
   runtime's memory, and even when it was coaxed through, the write data and enables
   fanning out to 32,768 flip-flops across a 4 mm die missed the 40 ns clock by 75 ns.
   Memory macros exist for a reason.
2. **Boot ROM.** The bootloader is 368 bytes, so it becomes logic: `scripts/gen_boot_rom.py`
   turns it into a `case` statement (`boot_rom.sv`).
3. **Pins, clock and reset** (`chip_core.sv`). wafer.space's template supplies the pad ring
   (`chip_top`) and calls our `chip_core` with one signal per pad. The reset pad is
   synchronised (asserts at once, releases on a clock edge). The chip runs at 6.67 MHz
   (150 ns), so the UART starts at 58 clocks per bit (115200 baud, 0.2 % off).

Pin-out (all on the south side except UART RX):

| Signal | chip_top pad | Die side, position in `PAD_SOUTH` / `PAD_WEST` |
| --- | --- | --- |
| clock (6.67 MHz) | `clk_PAD` | south, 0 |
| reset (active low) | `rst_n_PAD` | south, 1 |
| UART TX (chip → host) | `bidir_PAD[0]` | south, 2 |
| GPIO 0–5 | `bidir_PAD[1..6]` | south, 3–7 and 9 |
| GPIO 6–7 | `bidir_PAD[7..8]` | south, 10–11 |
| trap (debug output) | `bidir_PAD[9]` | south, 12 |
| UART RX (host → chip) | `input_PAD[0]` | west, 19 |

Unused input and bidirectional pads are inputs with pull-downs. Power pads are the
template's (VDD/VSS core, DVDD/DVSS I/O, 5 V).

## 4. Software

Open the terminal (**Ctrl+`**; it runs in the EDA runtime, in the project folder) and build:

```
bash sw/build.sh
```

The first run fetches a pinned Clang/LLD (about 200 MB). It compiles the bootloader,
regenerates `rtl/asic/boot_rom.sv` from it, and builds every program in `sw/examples/` into
`sw/images/<name>.elf / .bin / .hex`:

| Program | Size | What it does |
| --- | --- | --- |
| `00_selftest` | 3056 B | Multiply/divide corner cases, memory and byte lanes, a 10-argument call chain, recursion, GPIO, `mcycle`; prints `KRV32-PASS` |
| `01_hello` | 1300 B | Prints a greeting, then echoes typed characters |
| `02_blink` | 1520 B | Toggles GPIO pins |
| `03_benchmark`, `04_perf` | 1752 B, 1856 B | Compute loops timed with `mcycle` |

To write your own program, copy a folder in `sw/examples/`, edit `main.c` (use `printf`,
`uart_getc`, `gpio_*` from `sw/hal.h`), and run `build.sh` again. The linker stops you if
code and data leave less than 256 bytes of stack.

## 5. Simulate the chip at its pins

Search (Ctrl+Shift+P) for **Simulate RTL**. `tb/chip_tb.sv` acts like a board with a USB-UART adapter:

1. it holds reset, then releases it; the bootloader prints `KRV32 BOOT`;
2. it uploads `sw/images/00_selftest.hex` over the RX pin with the bootloader's `L`
   command (length, then every byte, at 115200 baud: about 7 million clock cycles);
3. the bootloader answers `K` and enters the program with `mret`;
4. it decodes the TX pin and prints what the chip says;
5. it passes on `KRV32-PASS` after checking the GPIO pads, and fails on `KRV32-FAIL`, on a
   pulse of the trap pin, or after 12 million cycles.

This exercises the whole path a real board uses: bootloader, both RAM copies, and the
`mret` hand-over under out-of-order execution. Expected output:

```
chip_tb: ../../../sw/images/00_selftest.hex, 3056 bytes to upload
KRV32 BOOT
K
chip_tb: upload acknowledged ('K'); the program is running
APP START
VAL:-1234:4000000000:abcd:str:Z
GPIO:OUT=05 IN=A5
MCYCLE:132
KRV32-PASS
PASS: KRV32 out-of-order SoC loaded the self-test over UART and ran it
```

(`MCYCLE` is the cycle count of a short loop and can differ by a few cycles between core
revisions.) Open `chip.vcd` from the output list to see the UART, GPIO and trap pins. To run another
program, change `program_hex` in the testbench's program block (for example to
`../../../sw/images/03_benchmark.hex`) and adapt the pass condition.

## 6. Verify the processor

A self-test only covers what it tests. Three stronger checks run from the terminal:

**Official RISC-V architectural tests.** The RISC-V International test suite
(riscv-arch-test 2.7.4, the `rv32i_m` I and M sets: 46 tests) runs on the core, and each
test's signature is compared word for word with the official reference output. This is
the independent check: the references do not come from this project.

```
bash verify/arch-test.sh
```

Expected: `arch-test: 46 passed, 0 failed`. The first run fetches the suite.
`verify/arch/model_test.h` is the small target description every core needs (how a
test signals the end; where its signature is).

**Golden-model co-simulation.** Random instruction streams run on the RTL and on the
upstream instruction-set simulator (`verify/iss.py`); every retired instruction, register
write and store must match.

```
sh verify/cosim.sh "1 2 3 4 5 6 7 8" 1500
```

Expected: `cosim: ALL MATCH` with about 30,000 instructions compared. This is how the
changes in `UPSTREAM.md` were checked. Try more seeds, longer programs and `--no-mcycle`.

**SRAM wiring.** Simulation uses a behavioural RAM; the chip uses SRAM macros. This
check runs the macro version against the PDK's own SRAM model on 20,000 random reads,
writes and byte writes (needs the PDK, fetched by the first build):

```
bash verify/sram_check.sh
```

Expected: `PASS: … reads, … writes match the reference`.

## 7. Build the chip

The project targets **wafer.space GF180MCU Run 3**, slot `1x1` (3.93 × 5.12 mm, 12.9 mm² of
core area): about 2.1 mm² of core logic plus 16 SRAM macros (3.4 mm²). Search (Ctrl+Shift+P) for **Build ASIC**,
then:

* stages wafer.space's pinned project template (`chip_top`, pad ring, power grid, ID and
  logo cells) around your `chip_core`;
* places the 16 SRAM macros where `target.srams` in the project file says (two rows of
  four per copy, top left; instruction copy above the data copy) and generates their
  power grid in the template's form;
* runs the template's own LibreLane (3.1.0.dev2) in its own Nix environment: synthesis,
  floorplan, pad ring, placement, clock tree, routing, seal ring, fill, Magic and KLayout
  DRC, LVS, static timing at nine corners, IR drop;
* runs **wafer.space's official precheck** on the GDS.

**Why 6.67 MHz.** The FPGA version closes timing at 100 MHz on a 16 nm UltraScale+ device.
On GF180MCU's 5 V standard cells the core's longest register-to-register path (rename and
issue logic) is about 62 ns at the typical corner and about 86 ns at the slow corner
(ss, 125 °C, 4.5 V) before routing, so the template's default 40 ns clock fails by tens
of nanoseconds. Routing adds more: at 100 ns, timing repair reached +0.2 ns at the slow
corner against estimated wires, but the routed chip missed setup there by 19 ns (worst
path about 119 ns, through long, heavily loaded nets across a 3.9 × 5.1 mm die), while
the typical corner had 34 ns to spare. The project therefore uses 150 ns
(`asic.clock.periodNs`); the UART divisor follows (58 clocks per bit). Timing is signed
off at the slow corner, not the typical one: a chip that only works when it is cool and
its supply is high is not a working chip.

**Asynchronous inputs.** The template's timing constraints treat every input pad as if a
board drove it in step with the chip's clock (minimum input delay 0). Nothing on this
chip's board does: the reset button, the UART line and the GPIO pins change whenever they
like, and each passes through a two-flop synchroniser in the RTL (`chip_core.sv`,
`uart.sv`, `gpio.sv`). The clock tree that reaches 13,600 flops adds about 5 ns of
latency, so a hold check from those pads to their first flop fails by up to 3.3 ns at the
fast corner, and design repair cannot add that much delay. `target.asyncInputs` lists the
ten synchronised pads; for exactly those the build drops only the hold check
(`set_false_path -hold`), and setup stays timed. Declare a pad there only if your RTL
synchronises it.

The first build downloads the wafer.space environment and PDK (several GB). See
`docs/WAFER_SPACE.md` in NanoMuck for what the target does and its documented
deviations from the template.

**Reference result** (NanoMuck, 2026-10-11, build `asic-a11963f3f486`, 150 ns clock):

| Item | Result |
| --- | --- |
| Die | 3.93 × 5.12 mm (`1x1` slot, seal ring included), 74 pads |
| Contents | 176,903 standard cells (6,504 of them hold buffers), 16 SRAM macros, 5 ID/logo cells |
| Setup timing | **Met at all 9 corners**; worst +17.4 ns at ss, 125 °C, 4.5 V (max wire parasitics); +76.5 ns typical |
| Hold timing | **Met at all 9 corners**; worst +0.34 ns at ff, −40 °C |
| Routing DRC, Magic DRC, KLayout DRC | **0 / 0 / 0** |
| LVS | **Circuits match uniquely** |
| Antenna, GDS XOR, illegal overlaps, power-grid connectivity | 0 findings each |
| Static IR drop | 0.01 mV of 5 V (static, vectorless, nominal corner) |
| Timing constraints | Complete for every digital path. Not timed, by design: analog and input-only pads, the clock pad, and the 30 unused bidirectional pads, which the final netlist ties off (tie-low cell on each pad's output enable) |
| **wafer.space official precheck** | **All 16 steps ran and every check is clear** (open_pdks `d658698`) |
| Build time | 8 h 35 min |
| Chip project guide | Stages 1–6 done (stage 6 names `final/gds/chip_top.gds`, 226 MB); stage 7, bring-up, is yours |

*Review* items, not blocking under LibreLane's and the template's policy, and worth
understanding before you submit:

* **Max slew / max capacitance:** about 24,600 core pins exceed the library's transition
  limit and 477 its capacitance limit, mostly long, heavily loaded nets on this large die
  and the clock tree's leaf buffers. Static timing already includes these slews and still
  passes at every corner; the template does not run design repair after routing. Enabling
  it is one of the exercises.
* **Clock domains and resets:** one register is reset asynchronously straight from
  `rst_n`. That register is the first flop of the reset synchroniser itself
  (`chip_core.sv`), which is exactly where an asynchronous reset belongs.

The first accepted run needed one fix in NanoMuck, not in the design: the
timing-constraint check refused the 30 unused pads (it never exempts a bidirectional pad
by name). It now proves from the final netlist that each one's output enable is tied low,
and only those are exempt. The finished build was re-checked with that rule from its own
reports; nothing was rerun, and the job log records the re-check.

**wafer.space target** shows this project's target in one place: the 16 SRAM macros on
a floorplan of the core, the asynchronous pads, and after a build, setup and hold slack
at all nine corners, the precheck result and the GDS path. The template's checkers
require setup only at the typical corners; the panel marks the others, and this
tutorial expects all nine to pass.

Read the build checklist from top to bottom: every *required* item must pass; *review*
items are explained in their detail text. The **Chip project guide** shows where you
are: once the build is accepted and the precheck passes, stage 6 names the GDS to submit.
Open the layout from the build outputs (KLayout runs inside the IDE).

## 8. Submit and bring up

Submission happens on wafer.space's site (Run 3: GDS due 2026-12-16; check their page
for prices and dates). NanoMuck does not submit anything.

When chips arrive (bare dies or chip-on-board):

1. Supplies: 5 V core and I/O (VDD/DVDD), ground (VSS/DVSS), on the template's power pads.
2. A 6.67 MHz clock (150 ns) on `clk_PAD`, reset low then high on `rst_n_PAD`.
3. A USB-UART adapter that accepts 5 V signals (the I/O pads run at 5 V; use a level shifter
   for a 3.3 V adapter): its RX to `bidir_PAD[0]`, its TX to `input_PAD[0]`, 115200 8N1.
   After reset you should read `KRV32 BOOT`.
4. Load programs with upstream's `tools/uart_loader.py`
   (`--port COMx --baud 115200 load sw/images/01_hello.bin`); the chip accepts up to
   3840 bytes. `03_benchmark` prints cycle counts measured on your silicon.
5. If nothing appears: check the clock and reset first, then whether `bidir_PAD[9]`
   (trap) pulses.

## 9. What is and is not verified

Verified here: the official RISC-V architectural tests (46 of 46, RV32I and M); 30,087
random instructions against the ISS; the bootloader loading the self-test over UART and
the self-test passing at the chip's pins (Verilator); the SRAM-macro wiring against the
PDK's SRAM model; and the build's fail-closed acceptance plus the official precheck as
listed in section 7.

Not verified: gate-level simulation of the routed netlist; the parts of the privileged
architecture the core does not implement (interrupts, misaligned accesses, `FENCE.I`,
user mode); timing of the real board and pad loading; power-on behaviour of the pad ring
(there is no power-on-reset circuit, so hold reset low until the supplies are stable);
electromigration and ESD beyond the foundry pad cells; anything about the silicon itself.

## 10. Exercises

* **Area.** The 64-entry BTB is about 30 % of the core's flip-flops. Shrink `N_BTB` in
  `rtl/ooo/ooo_defs.vh` (and the index widths that use it), rerun the tests and the build,
  and compare area and `03_benchmark` cycles.
* **One RAM copy.** Add a fetch-stall input to the core (fetch waits a cycle when a load or
  store uses the RAM) and share one copy of eight macros. You save 1.7 mm² and lift the
  self-modifying-code rule, at the cost of a core change: rerun `arch-test.sh` and the
  co-simulation with random stalls to prove it.
* **Speed.** Lower `asic.clock.periodNs` until setup fails at the slow corner, then find
  the critical path in the step inspector's STA reports.
* **Slew.** In **Project build settings → Advanced LibreLane variables**, set
  `RUN_POST_GRT_DESIGN_REPAIR` and `RUN_POST_GRT_RESIZER_TIMING` to true and rebuild.
  Compare the *Max slew* and *Max capacitance* review items, the cell count and the
  slow-corner setup slack with the reference result above.
