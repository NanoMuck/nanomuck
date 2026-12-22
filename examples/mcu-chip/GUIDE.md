# RISC-V Microcontroller Chip: a whole chip of your own

**Goal:** you take a small computer to a whole chip, with its own pads, its own protection against sparks and its own edge, and you
understand what each of these parts is for.
**You need:** no experience with chips. The sample Tiny RISC-V Microcontroller teaches the processor and its programs more slowly. If
words like testbench or waveform are new to you, do that one first.

This is a lesson, **not tapeout-ready certification**. Nothing here is sent to anybody.

Words that you meet again and again:

| Word | Meaning |
| --- | --- |
| Die | One chip as a bare piece of silicon |
| Core | The middle of the die: the logic |
| Pad | A place at the edge where a wire from outside touches the chip |
| Pad cell | The circuit that belongs to a pad: driver, input, protection |
| ESD | Electrostatic discharge: a spark, for example from your finger |
| Pull | A weak resistor in the pad. It holds the pad at 1 or 0 when nobody drives it |
| Slot | The size of chip that you rent. This one is a quarter slot, 1.94 x 2.53 mm |
| Frame, or template | What wafer.space puts around your core. Everybody in the run uses the same one |
| Precheck | The program of wafer.space that looks at a finished file before they take it |
| Process kit, or PDK | The files of the factory: building blocks, rules, electrical data |
| GDS | The file with all shapes of the finished chip |

## Before you start

- NanoMuck is open and connected. The bottom bar shows it.
- The tools are installed. If not, search (Ctrl+Shift+P) for **Runtime setup** and follow it.
- Lessons 0 to 8 need no chip build.
- Lesson 9 builds the chip. The first build and the first precheck download several gigabytes, because wafer.space fixes its own
  versions of the tools.
- How to find a command: press Ctrl+Shift+P, type the name, press Enter. This guide writes it as "search (Ctrl+Shift+P) for".
- Every lesson says what you must see. If you see something else, stop there and read the line "If not".

## File map

Read these two first:

- [README.md](README.md): the pads, the addresses, the board, and what is not checked.
- [src/chip_core.sv](src/chip_core.sv): the top. It connects the processor with the pads. The last part, "The pads", is new in this
  sample.

The parts of the processor. They are the same files as in the sample Tiny RISC-V Microcontroller:

- [src/mcu_core.sv](src/mcu_core.sv): the processor. It fetches an instruction, does it, and goes on.
- [src/mcu_decode.sv](src/mcu_decode.sv): finds out what the 32 bits of an instruction mean.
- [src/mcu_regfile.sv](src/mcu_regfile.sv): the 15 registers of the processor.
- [src/mcu_alu.sv](src/mcu_alu.sv): adds, subtracts and compares.
- [src/mcu_csr.sv](src/mcu_csr.sv): what is needed for traps and interrupts.
- [src/mcu_bus.sv](src/mcu_bus.sv): sends every load and store to the right part.
- [src/mcu_spi.sv](src/mcu_spi.sv): talks to the two memory chips. Where it says flash, this chip has an EEPROM.
- [src/mcu_uart.sv](src/mcu_uart.sv): the serial port.
- [src/mcu_timer.sv](src/mcu_timer.sv): counts clocks and gives an alarm.
- [src/mcu_gpio.sv](src/mcu_gpio.sv): the inputs and outputs of the program.
- [src/mcu_sync.sv](src/mcu_sync.sv): brings signals from outside in step with the clock.
- [src/mcu_reset.sv](src/mcu_reset.sv): does the same with the reset.

The test:

- [tb/mcu_chip_tb.sv](tb/mcu_chip_tb.sv): the testbench. It plays the board and checks the rules for the pads.
- [tb/spi_eeprom_model.sv](tb/spi_eeprom_model.sv): plays the program memory.
- [tb/spi_ram_model.sv](tb/spi_ram_model.sv): plays the RAM.
- [tb/uart_probe.sv](tb/uart_probe.sv): plays the computer at the serial port.
- [tb/trace_check.sv](tb/trace_check.sv): compares every instruction with the golden trace.

The programs:

- [sw/mcu.inc](sw/mcu.inc): names that all programs use, and the clock.
- [sw/pads.s](sw/pads.s): uses every pad once. The first program for a new board.
- [sw/hello.s](sw/hello.s), [sw/interrupts.s](sw/interrupts.s), [sw/selftest.s](sw/selftest.s): three more.
- [sw/asm.py](sw/asm.py): the assembler. It turns program text into bytes.
- [verify/rv32e_model.py](verify/rv32e_model.py): the reference model. It knows what each instruction must do.

## Step-by-step workflow

### Lesson 0: What you build, and why it needs more than logic

1. Open [README.md](README.md) and look at the picture "The chip in one picture".

A transistor in the core is far thinner than a hair and breaks at a few volts too much. A wire on a board is huge against it, and a
finger can carry thousands of volts. So logic alone is not a chip. Between the two worlds stand the pads: they make the weak signals of
the core strong, and they lead sparks away.

In a Tiny Tapeout tile you never see this, because the shared frame has the pads for everybody. Here you get a frame of your own:

- a ring of 56 pads: 2 for clock and reset, 4 inputs, 38 bidirectional ones, 4 analog ones and 8 for the supply
- corner cells, filler cells, a ring of wide metal for the power
- the seal ring at the edge, fill in all empty places, and the cells with the number of the project

**You learned:** a chip is logic plus a frame, and the frame is most of what touches the world.

### Lesson 1: Create the project and look around

1. Open the menu **File**, then **Examples**.
2. At **Example** choose **RISC-V Microcontroller Chip**. It is in the area **Whole chips**.
3. At **Parent folder** choose a folder with a short path.
4. Press **Create project**.
   - You see: the README on the left, the Overview beside it.
   - If not: read the text under the field **Parent folder**. It says what is missing.
5. Search (Ctrl+Shift+P) for **Design hierarchy**, or press Ctrl+Shift+H.
   - You see: `chip_core` at the top and 12 modules below it.
   - If a module is marked as missing: one file of `src` is not in the project. Create the project again.

There are no pads in this tree. The build puts them around `chip_core` later. The frame calls the result `chip_top`.

### Lesson 2: The eight wires of a pad

1. Open [src/chip_core.sv](src/chip_core.sv) and go to the part `The pads`, near the end.

Every bidirectional pad has the same eight wires to the core:

| Wire | What it does |
| --- | --- |
| `out` | The value that the pad drives |
| `oe` | 1 = the driver is on |
| `in` | What the pad sees |
| `ie` | 1 = the input is on |
| `pu`, `pd` | 1 = pull to 5 V, pull to ground |
| `cs` | 1 = the input ignores small noise |
| `sl` | 1 = slow edges. They disturb the neighbours less |

2. Find the line that begins with `assign bidir_oe`. Read it from left to right: the pads without a job, 8 inputs, 4 memory pads, the UART, the
   outputs.
   - `{4{run}}` means: these four drivers are on only while `run` is 1.
3. Find `wire run`. It is 0 as soon as the reset pin is 0. The clock is not needed for that.

**Why that matters.** When you switch on a board, the supply comes first and the clock later. Without a clock the registers of the chip hold
anything. If the drivers were on already, the chip could push against another chip on the board, or select both memories. Here it lets go
of everything until it knows what it does.

**You learned:** for every pad you decide three things: what it does in reset, what it does later, and what happens when nobody drives it.

### Lesson 3: Simulate

1. Search (Ctrl+Shift+P) for **Simulate RTL**, or press F5. The first time it needs longer, because the simulator is built first.
   - You see in **Run output**, with some numbers between them:

```text
907 steps were right
"Hello from my chip!" came at 115200 baud
the text was right, and every input reached its output
the UART sent "Hello from my chip!", output 0 changed 4 times
3 bytes came back, 3 edges were counted, 5 timer alarms
MCU CHIP PASS
```

   - If it says that a tool is missing: search (Ctrl+Shift+P) for **Runtime setup**.
   - If it says `FAIL` and you changed nothing: the line with `FAIL` says what is wrong. Create the project again and compare.

| Part | Program | What the testbench does |
| --- | --- | --- |
| 1 | `selftest` | Every instruction and every trap. It compares 907 steps with the golden trace |
| 2 | `hello` | The program as you would write it into the real memory. The text must come at 115,200 baud |
| 3 | `pads_sim` | Leaves all inputs open, then gives each input a 1, and looks at the outputs |
| 4 | `hello_sim` | `hello` with short waiting times, so that the blinking can be seen |
| 5 | `interrupts_sim` | Sends a letter and wants it back, pulses an input, waits for the timer |

Before each program the testbench stops the clock, puts the chip into reset and writes the program memory **through the pads**, as a real
tool on a real board does it.

### Lesson 4: Watch the pads

A finished simulation opens its waveform. It begins with part 3, about 62,157 microseconds after the start.

1. Click into the waveform and press `A`. The list of all signals opens.
2. Press `/`, type `bidir_oe` and double-click the one directly under `mcu_chip_tb`. These are the drivers of the 38 pads.
3. Do the same with `rst_n`, `clk`, `writer` and `pad`. `writer` is 1 while the tool writes the program memory. `pad` is what you would measure
   outside.
4. Look at the time from 62,157 to 66,588 microseconds.
   - You see: `rst_n` is 0, `writer` is 1, the clock stands still, and `bidir_oe` is 0. The chip drives nothing.
5. Click `pad` in the rows and press `E`. The bus opens into single wires. Look at `pad[9]`, `pad[11]` and `pad[12]`.
   - You see: the tool writes. `pad[10]`, the select of the RAM, stays at 1. Nobody drives it. The pull holds it.
6. Go to 66,589.7 microseconds.
   - You see: `rst_n` went to 1 a moment before. Two clocks later `bidir_oe` is `1FEF` in hex. That are the pads 0 to 12 without pad 4.

**You learned:** the same three wires serve two masters, one after the other, and never both.

### Lesson 5: Break the pads

A test is only worth something if it can fail.

1. In [src/chip_core.sv](src/chip_core.sv) find the line that begins with `assign bidir_pu`. Change `4'b0011` to `4'b0001`. Now the select of the RAM has no
   pull any more.
2. Press Ctrl+S, then F5.
   - You see a failed simulation with this line:

```text
FAIL: pads: one pad floats: oe 0000000000, pu 0000000300, pd 3ffffff8ff
```

   On a real board such a pad takes any value, for example from the noise of a lamp. The RAM could feel selected while you write the
   program memory.
3. Change the number back to `4'b0011`.
4. Find `wire run = rst_n & rst_q_n;` and change it to `wire run = 1'b1;`. Press Ctrl+S, then F5.
   - You see:

```text
FAIL: pads: the chip drives while the reset pin is 0: oe 0000001fef
```

   Now the chip would push against the tool that writes the memory. Two strong drivers on one wire can destroy each other.
5. Change the line back. Press Ctrl+S, then F5.
   - You see: `MCU CHIP PASS`. Do not go on before you see it.

### Lesson 6: A program for this chip

1. Open [sw/mcu.inc](sw/mcu.inc). At the top are three numbers: the clock, the clocks in half a second, and the clocks in one bit of the UART.
2. Open [sw/hello.s](sw/hello.s). In the last line change `Hello from my chip!` to a text of your own. Press Ctrl+S.
3. Search (Ctrl+Shift+P) for **Toggle terminal panel**. Type these two lines. The first one is for the real chip, the second one has short
   waiting times for the simulation:

```text
python3 sw/asm.py sw/hello.s
python3 sw/asm.py sw/hello.s -D FAST=1 -o sw/images/hello_sim
```

   - You see: the name, the number of bytes and a sum, twice.
   - If you see a file name, a number and a message: that is the line with the mistake. Nothing was written.
4. Open [tb/mcu_chip_tb.sv](tb/mcu_chip_tb.sv). Change the text in the line with `hello_text =` to yours. Press Ctrl+S, then F5.
   - You see: `MCU CHIP PASS`, with your text.

### Lesson 7: Let two tools read the text

1. Search (Ctrl+Shift+P) for **Characterization & signoff** and open the tab **Digital checks**.
2. On the card **RTL lint** press **Run lint**. Lint reads the source and finds suspicious places.
   - You see: the run ends as `succeeded`, and there is no warning.
   - If there is a warning: it names file and line. Did you undo lesson 5?
3. On the card **Clock / reset review** press **Run review**.
   - You see in the log: `in 1 clock domain(s) (clk)`. All registers use the same clock.

### Lesson 8: Look at the frame

1. Search (Ctrl+Shift+P) for **wafer.space target**.
   - You see at the top that the last day for files has passed. Run 3 closed on 16 December 2026. You can still build and check for it.
2. At **Slot** you see `0p5x0p5`, the quarter slot. Leave it.
   - A slot is fixed: the size, the number of pads and their places. You cannot buy a smaller piece, and a bigger one costs more.
3. Look at the drawing under **Floorplan and pads** and put the mouse on single pads.
   - You see the name and the job of each pad. The dashed area in the middle is the core.
4. Open **Pin-out for bring-up**.
   - You see: 56 pads. Find `bidir_PAD[9]`: side east, number 3. It is the select of the program memory. You would give this list to the
     person who connects the wires.
5. Look at **Asynchronous inputs**. Nine pads have a tick: the reset, the UART and the seven inputs.
   - These signals change whenever they like. Two registers in the core bring each of them in step with the clock. So the build leaves out
     one check for them: that they stay the same for a moment after the clock (hold). The other check (setup) stays. `input_PAD[1]` has no tick: the data from the memories follow the clock of the chip.
6. **Chip-on-board packaging** has a tick. With it the precheck also looks at the ID cells and at the openings of the pads.
   - You see at the end: `Saved target settings are valid.`

### Lesson 9: Build the chip

1. In the same window press **Build chip**. The first build downloads its tools first.
2. Search (Ctrl+Shift+P) for **RTL to GDS pipeline** and watch.

| Stage | What happens |
| --- | --- |
| Synthesis | Your text becomes a list of small building blocks, called cells |
| Floorplan & power grid | The frame: pads, corners, the metal rings for the power |
| Placement | Every cell gets a place in the core |
| Clock tree | The clock must reach all registers at nearly the same time |
| Routing | The wires between the cells, and from the core to the pads |
| Timing & power analysis | Is every path fast enough, when the chip is hot and when it is cold? |
| Physical verification | Seal ring and fill, then: are all rules of the factory kept? Is the layout the same circuit as the netlist? |

   - You see at the end, in **wafer.space target**: `Accepted, and wafer.space's official precheck passed.`
   - This took 28 minutes for the build and 36 for the precheck on the PC where this guide was made, without the download.
   - If it stops: search (Ctrl+Shift+P) for **Problems & run history**. The newest line says which step failed and why.

### Lesson 10: Read the result

1. Look at the table of the corners in **wafer.space target**. A corner is one combination of fast or slow transistors, voltage, temperature
   and wires. There are nine.
   - You see: a reserve in ns for setup and for hold in each line. No number may be below 0.
2. Search (Ctrl+Shift+P) for **Run review** and open the section **checks**.

| What | In the build for this guide | Meaning |
| --- | --- | --- |
| Area after synthesis | 1,608,928 square micrometres | 1,470,000 of them are the pads. Your logic has 138,873 |
| Logic in the finished core | 10.5 percent | The core has 1.73 square millimetres. The rest has cells that only fill the rows, because the slot is fixed. The program counts many of them in **Utilisation**, so that number is higher |
| Setup timing, smallest reserve | 25.78 ns, slow transistors at 125 °C and 4.5 V | So much earlier than the next clock the slowest signal arrives |
| Hold timing, smallest reserve | 0.34 ns, fast transistors at -40 °C and 5.5 V | So much later than needed the fastest signal changes |
| Magic DRC, KLayout DRC | 0 findings each | Two programs check the rules of the factory |
| LVS | 0 differences | The shapes are the same circuit as the netlist |

### Lesson 11: See the parts of a chip

1. Search (Ctrl+Shift+P) for **RTL to GDS pipeline** and press **View layout**.
   - You see: a frame of big blocks around an area of fine rows. The blocks are the pads, the rows are your logic. Scroll to zoom, drag to
     move, press `0` to see all of it.
2. Press **Cell outlines** and zoom in on one pad at the right edge, until you can read its name.
   - You see: `gf180mcu_fd_io__bi_24t`. "bi" is bidirectional, "24" is the strength of its driver in milliampere.
3. Find these cells. The table in [README.md](README.md), "What a whole chip has that a tile does not have", says what each of them does:
   - a supply pad: `gf180mcu_fd_io__dvdd`, and a ground pad beside it: `gf180mcu_fd_io__dvss`
   - a corner: `gf180mcu_fd_io__cor`
   - the cells of wafer.space: their names begin with `gf180mcu_ws_ip__`
4. In the list of layers press **None** and switch on only `37/0`. You can type `37/0` into **Filter layers**.
   - You see: one square opening over each pad, 60 x 60 micrometres. Only there the metal is bare, and at the thin line around the chip, the seal ring. Everything else is under glass.
5. Switch on `81/0` too. This is Metal5, the highest metal.
   - You see: a square under each opening, closed rings that run through all the pads, and 44 lines across the core, 5 micrometres wide. Rings and lines carry the power. The patterns in three corners are the logo, a marker and the ID of wafer.space. The ID has only zeros here, because no chip was ordered.
6. Press **All** and zoom in on a corner of the chip.
   - You see: the seal ring, the closed line at the edge.

If the list shows only numbers and no names: the names come from the process kit. The numbers are the same for everybody who uses this process.

**You learned:** you can point at the protection, the pads and the seal ring of your chip. They are not a drawing. They are the shapes
that the factory would use.

### Lesson 12: The check of wafer.space

1. Search (Ctrl+Shift+P) for **Run review**, section **checks**, and find **wafer.space official precheck**.
   - You see: `passed`.
   - If not: the line names the first step that failed. The precheck stops there.

It looks at the finished file only: one top cell, the right size, nothing on forbidden layers, how full the layers are, antenna rules and the rules of the
factory, the ID cells and the openings of the pads. It does not know what your chip is supposed to do. A chip that does nothing at all
could pass it.

### Lesson 13: What nobody has checked

1. Open [README.md](README.md) and read "What is not checked".

The most important line: no program has run on the finished gates of this chip. The simulation of lesson 3 used your text. The build made gates
from it, and the checks compared the layout with these gates. If the step between text and gates had a mistake, nothing here would
find it. For a Tiny Tapeout tile NanoMuck makes this test. For a whole chip it does not.

**You learned:** a list of passed checks is only as good as the list of checks that are missing.

### Lesson 14: The board, and what is left for you

1. Read "The board around the chip" in [README.md](README.md). The chip runs at 5 V, so both memories must be 5 V parts. Parts for 3.3 V
   can be damaged.
2. Read "What remains before a factory" there.

You have the file that a factory would get. **Nothing was submitted, and nobody has accepted anything.** The run is closed, the next one may have
another frame, and somebody with experience should look at the chip before you pay for it.

## Expected observations

| Where | What you see |
| --- | --- |
| Simulate RTL | `907 steps were right`, `came at 115200 baud`, `MCU CHIP PASS` |
| Lesson 5, step 2 | `FAIL: pads: one pad floats` |
| Lesson 5, step 4 | `FAIL: pads: the chip drives while the reset pin is 0` |
| Clock / reset review | 1 clock domain |
| wafer.space target | 56 pads, 9 asynchronous inputs, `Saved target settings are valid.` |
| Build | Accepted. All checks say `passed`, none says `review` |
| Official precheck | `passed`: all 17 steps ran |

## Parameters and safe experiments

Change one thing at a time, and simulate after each change. Work in your own copy; the template stays as it is.

| Setting | Value | Where |
| --- | --- | --- |
| Clock | 80 ns (12.5 MHz) | Project settings, `sw/mcu.inc` and `CLOCK_NS` in the testbench. All three must fit together |
| Slot | `0p5x0p5` | **wafer.space target** |
| Supply | 5 V | **wafer.space target**, `Supply domain` |

The chip must be in reset for at least 10 clocks at the start. The bigger slots work with the same source: `chip_core` gets the number of pads from the
frame and switches the extra ones off. The places of the pads are then different, so read the pin-out again. The testbench always uses the
quarter slot.

Exercises, from easy to hard:

1. **A light chain.** Write a program that moves a 1 through the outputs 0 to 3. Start from [sw/hello.s](sw/hello.s).
2. **An output for pad 21.** Make `bidir_PAD[21]` show `run`, so that a light says "not in reset any more". In `src/chip_core.sv` change `USED` to 22
   and put one more bit behind `{REST{...}}` in each of the seven lines: `run` for `out` and `oe`, `1'b1` for `pd` and `sl`, `1'b0` for the others. In
   the testbench change `DRIVERS` to `38'h20_1FEF`. Now the old build is out of date and you need a new one.
3. **A dimmer.** Add a register to [src/mcu_gpio.sv](src/mcu_gpio.sv) that keeps an output on for a part of the time. All four places of the pin registers are
   in use, so give it a new address in [src/mcu_bus.sv](src/mcu_bus.sv).
4. **Load a program over the serial port.** A small program receives another one, writes it into the RAM and jumps to `0x01000000`. The
   processor can run programs from the RAM.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| `python3: command not found` | You are in a Windows terminal. Use the terminal of NanoMuck |
| A line like `sw/hello.s:20: ...` | The assembler found a mistake in this line. Nothing was written. Fix it and build again |
| `FAIL: pads: ...` | A rule for the pads is broken. The numbers are in hex, one bit for each pad, pad 0 at the right |
| `FAIL: pads: chip and board drive the same pad` | You changed an input to an output. Change the testbench too, if you want that |
| `FAIL: RAM: ...` or `FAIL: program memory: ...` | The chip breaks a rule of this memory. The message says which one |
| `FAIL: UART: byte ... has no stop bit` | The number in `UART_DIV` does not fit to the clock. Look at `CLOCKS_BIT` in `sw/mcu.inc` |
| `TRACE FAIL: instruction ...` | The processor did something else than the model. Find the address in `sw/images/selftest.lst` |
| `TRACE FAIL` after you changed `sw/selftest.s` | The golden trace is old. Type `python3 verify/rv32e_model.py sw/images/selftest.bin --trace sw/images/selftest.trace` |
| A red run stays in the list | Run the same thing again after the repair. The newest run counts |
| `Out of date` at the build | You changed the source or a setting after the build. Build again |
| The build stops in lesson 9 | Search (Ctrl+Shift+P) for **Inspect ASIC run steps**, open the last step and read its log |

## Completion checklist and limits

- [ ] I can say what a pad cell does, and what ESD is.
- [ ] I know what every pad does while the reset is 0.
- [ ] I broke two rules of the pads, and the simulation found both.
- [ ] My build is accepted. I looked at all nine corners.
- [ ] I found a pad, a corner, the seal ring and an ID cell in the layout.
- [ ] I can say what the official precheck does not know.
- [ ] I know what is still missing for a real chip.

Limits of this lesson:

- The processor is a documented part of RISC-V (RV32E), not a certified RISC-V core. The official test suite was not run.
- The finished gates were not simulated, and the board was not built.
- Run 3 is closed. Only wafer.space decides what it accepts, and only a real chip shows whether it works.
