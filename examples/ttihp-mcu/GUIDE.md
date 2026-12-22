# Tiny RISC-V Microcontroller: your first chip

**Goal:** you take a small computer from its program to the files that a chip factory uses, and you understand every step.
**You need:** no experience with chips. If you have written a small program once, that is enough.

This is a lesson, **not tapeout-ready certification**. Nothing here is sent to anybody.

Words that you meet again and again:

| Word | Meaning |
| --- | --- |
| RTL | The description of the chip as text. Here it is written in SystemVerilog, in the folder `src` |
| Testbench | A program that plays the world around the chip and checks what the chip does |
| Simulation | The PC calculates what the chip would do, clock after clock |
| Clock | A signal that goes up and down for ever. At every rise the chip does one small step |
| Register | A place for one number inside the chip |
| Tile | Your part of a chip that many people share. Tiny Tapeout makes such shared chips |
| PDK, or process kit | The files of the factory: building blocks, rules, electrical data |
| GDS | The file with all shapes of the finished chip |

## Before you start

- NanoMuck is open and connected. The bottom bar shows it.
- The tools are installed. If not, search (Ctrl+Shift+P) for **Runtime setup** and follow it.
- Lessons 1 to 8 need no chip build.
- Lesson 9 builds the chip. The first build downloads about 1.7 GB and uses 6.5 GB on the disk, because this process needs a
  LibreLane of its own. LibreLane is the program that turns the text into shapes.
- How to find a command: press Ctrl+Shift+P, type the name, press Enter. This guide writes it as "search (Ctrl+Shift+P) for".
- Every lesson says what you must see. If you see something else, stop there and read the line "If not".

## File map

Read these two first:

- [README.md](README.md): what the chip can do, its addresses and its pins.
- [sw/hello.s](sw/hello.s): the first program.

The chip. The first file is the top, the others are its parts:

- [src/tt_um_wafersmith_mcu.sv](src/tt_um_wafersmith_mcu.sv): the top. It connects the parts with the pins.
- [src/mcu_core.sv](src/mcu_core.sv): the processor. It fetches an instruction, does it, and goes on.
- [src/mcu_decode.sv](src/mcu_decode.sv): finds out what the 32 bits of an instruction mean.
- [src/mcu_regfile.sv](src/mcu_regfile.sv): the 15 registers of the processor.
- [src/mcu_alu.sv](src/mcu_alu.sv): adds, subtracts and compares.
- [src/mcu_csr.sv](src/mcu_csr.sv): what is needed for traps and interrupts.
- [src/mcu_bus.sv](src/mcu_bus.sv): sends every load and store to the right part.
- [src/mcu_spi.sv](src/mcu_spi.sv): talks to the flash chip and the RAM chip.
- [src/mcu_uart.sv](src/mcu_uart.sv): the serial port.
- [src/mcu_timer.sv](src/mcu_timer.sv): counts clocks and gives an alarm.
- [src/mcu_gpio.sv](src/mcu_gpio.sv): the inputs and outputs.
- [src/mcu_sync.sv](src/mcu_sync.sv): brings signals from outside in step with the clock.
- [src/mcu_reset.sv](src/mcu_reset.sv): does the same with the reset.
- [constraints/mcu.sdc](constraints/mcu.sdc): how fast the clock is, and how much time the pins need. Outside the chip the way to the
  memory chips and back takes time, too. That is why the board runs at 25 MHz and not at 40 MHz.

The test:

- [tb/mcu_tb.sv](tb/mcu_tb.sv): the testbench. **Simulate RTL** runs it.
- [tb/spi_flash_model.sv](tb/spi_flash_model.sv) and [tb/spi_ram_model.sv](tb/spi_ram_model.sv): play the two memory chips, and
  complain when the chip breaks their rules.
- [tb/uart_probe.sv](tb/uart_probe.sv): plays the PC at the serial port.
- [tb/trace_check.sv](tb/trace_check.sv): compares every instruction with the golden trace.

The programs:

- [sw/asm.py](sw/asm.py): the assembler. It turns program text into bytes.
- [sw/interrupts.s](sw/interrupts.s), [sw/selftest.s](sw/selftest.s), [sw/gl_smoke.s](sw/gl_smoke.s): three more programs.
- [verify/rv32e_model.py](verify/rv32e_model.py): the reference model. It knows what each instruction must do.

## Step-by-step workflow

### Lesson 0: What you build

1. Open [README.md](README.md) and look at the picture "The chip in one picture".

The chip is a processor with a few parts around it. It has no memory inside. It reads its program from a flash chip next to it, over
thin wires, bit after bit. That makes it slow (about 0.36 million instructions per second), but small enough for a first chip.

### Lesson 1: Create the project and look around

1. Open the menu **File**, then **Examples**.
2. At **Example** choose **Tiny RISC-V Microcontroller**.
3. At **Parent folder** choose a folder with a short path.
4. Press **Create project**.
   - You see: the README on the left, the Overview beside it.
   - If not: read the text under the field **Parent folder**. It says what is missing.
5. Search (Ctrl+Shift+P) for **Design hierarchy**, or press Ctrl+Shift+H.
   - You see: `tt_um_wafersmith_mcu` at the top and 12 modules below it. Five of them are the processor: `mcu_core`, `mcu_decode`,
     `mcu_regfile`, `mcu_alu` and `mcu_csr`.
   - If a module is marked as missing: one file of `src` is not in the project. Create the project again.

**You learned:** a chip is a tree of modules. Each module is one file that does one job.

### Lesson 2: Read a program

1. Open [sw/hello.s](sw/hello.s). It sends a text over the serial port. Then it blinks an output for ever.
2. Open [sw/images/hello.lst](sw/images/hello.lst). This is the same program after the assembler.
3. Find this line:

```text
0000005c  00044503     letter: lbu  a0, (s0)
```

   - `0000005c` is the address: the place of this instruction in the flash chip.
   - `00044503` is the instruction as a number. Only this number is in the flash chip.
   - `letter: lbu a0, (s0)` is what a person wrote: load one byte into register `a0`, from the address that is in `s0`.

**You learned:** a program is a list of numbers. The assembler writes them for you, and the `.lst` file shows both sides.

### Lesson 3: Simulate

1. Search (Ctrl+Shift+P) for **Simulate RTL**, or press F5. The first time it needs longer, because the simulator is built first.
   - You see, in **Run output**: `950 instructions were right`, then `the UART sent "Hello from my chip!"`, and at the end
     `MCU PASS`.
   - If it says that a tool is missing: search (Ctrl+Shift+P) for **Runtime setup**.
   - If it says `FAIL` and you changed nothing: the line with `FAIL` says what is wrong. Create the project again and compare.

What was tested:

| Part | Program | What the testbench does |
| --- | --- | --- |
| 1 | `selftest` | Every instruction and every trap. It compares 950 steps with the golden trace |
| 2 | `hello_sim` | Reads the text from the pin `uo[4]`, bit by bit, as a PC would. Waits until `uo[0]` blinks |
| 3 | `interrupts_sim` | Sends a letter and wants it back, pulses a pin, waits for the timer |

The golden trace is a file that a second, much simpler program wrote: the reference model. Model and chip were made
separately. So a mistake must happen twice in the same way to stay hidden.

`hello_sim` is `hello` with short waiting times. Half a second would be 12.5 million clocks, too many for a simulation.

### Lesson 4: Look into the chip

A finished simulation opens its waveform: every signal, drawn over time.

1. Click into the waveform and press `A`. The list of all signals opens.
2. Press `/`, type `u_core.ir` and double-click `ir`. This is the instruction that the processor does now.
3. Do the same with `u_core.pc` and `pc`. This is its address. It counts words, so multiply by 4: `0x17` is the address `0x5C`.
4. Do the same with `u_core.state` and `state`. This is the step inside one instruction. At 1 the processor waits for the
   instruction from the flash. You see a 1 most of the time.
5. Do the same with `uio_out` and `uo_out`.
6. Click `uio_out` in the rows and press `E`. The bus opens into single wires.
   - `uio_out[0]` is the flash select: 0 means "I talk to you". `uio_out[3]` is the clock for the flash.
7. Zoom in with `+` until you see single pulses on `uio_out[3]`.
   - You see: 32 pulses for one instruction, because an instruction has 32 bits. Then `ir` changes. After a jump there are 32 pulses
     more, because the chip must first send the new address.
8. Click `uo_out` in the rows and press `E`. `uo_out[4]` is the serial port.
9. Find the first time when `uo_out[4]` goes to 0. Here begins the letter `H`.
   - You see: 0, then `0 0 0 1 0 0 1 0`, then 1. Each of them lasts 640 ns, that is 16 clocks.
   - The lowest bit comes first. Read backwards it is `0100 1000`, in hex `48`. This is the number of the letter `H`.

If you cannot find a signal: the list of scopes on the left is the tree of lesson 1. Open it down to `u_core`.

**You learned:** nothing in the chip is hidden. When something is wrong, you can look at every wire at every time.

### Lesson 5: Change the program

1. Open [sw/hello.s](sw/hello.s). In the last line change the text `Hello from my chip!` to a text of your own.
2. Press Ctrl+S.
3. Search (Ctrl+Shift+P) for **Toggle terminal panel**. The terminal opens at the bottom, in the folder of your project.
4. Type this and press Enter:

```text
python3 sw/asm.py sw/hello.s -D FAST=1 -o sw/images/hello_sim
```

   - You see: `hello_sim:`, the number of bytes and a sum.
   - If you see a file name, a number and a message: that is the line with the mistake. Nothing was written.
5. Click into the text in the editor, then press F5. While the keyboard is in Terminal, F5 belongs to the shell.
   - You see: **a failed simulation**. This is right! The line `The chip sent` shows the first 21 characters, so the beginning of your
     text. But the testbench still expects the old one, and it stops there.
6. Open [tb/mcu_tb.sv](tb/mcu_tb.sv), press Ctrl+F and search for `hello_text`. The old text is in the first line that you find.
   Change it to your text. Press Ctrl+S.
7. Press F5.
   - You see: `MCU PASS` again, with your text.
8. Build the same program for the real chip too, with the long waiting times:

```text
python3 sw/asm.py sw/hello.s
```

Now make a mistake on purpose. Write `add x17, x0, x0` as a new line under the line that begins with `start:`, save, and build again. The assembler says that `x17`
does not exist in RV32E, with the line number. Remove the line again.

**You learned:** a test is only worth something if it can fail. You have just seen it fail.

### Lesson 6: Break the hardware

1. Open [src/mcu_alu.sv](src/mcu_alu.sv). Find `a ^ b_in`. The sign `^` means "is different": the result bit is 1 when the two bits
   are not the same.
2. Change it to `a | b_in`. The sign `|` means "or". It is one character.
3. Press Ctrl+S, then F5.
   - You see a failed simulation with these lines:

```text
TRACE FAIL: instruction 7 of 950 is wrong (word 06600293)
  should be:  at 0000002c: x5 = 00000012
  the chip:   at 00000034: x5 = 00000066
```

4. Open [sw/images/selftest.lst](sw/images/selftest.lst) and look at the addresses `0000002c` to `00000034`:

```text
0000002c  fff28293     1:      addi t0, t0, -1
00000030  fe029ee3             bnez t0, 1b
00000034  06600293             li   t0, 0x66                   # "allow a reset"
```

   - The chip should go back to `2c`, but it went on to `34`. So the instruction between them is wrong: `bnez`, "jump when not 0".
   - The ALU finds out whether two numbers are equal with exactly the line that you changed.
5. Change the line back to `a ^ b_in`. Press Ctrl+S, then F5.
   - You see: `MCU PASS`. Do not go on before you see it. A failed run stays red until a good run of the same kind follows.

**You learned:** the first wrong step, with its address, leads you to the mistake. Compare this with "it does not work".

The same check can do more. This is optional. Type it in the terminal:

```text
python3 verify/run_checks.py
```

   - You see: one line with `PASS` for each check and at the end `All checks passed`. It tests the parts alone and runs 20 random
     programs. Then it makes the mistake of this lesson in a copy, and must find it.

### Lesson 7: Let two tools read the text

1. Search (Ctrl+Shift+P) for **Characterization & signoff**.
2. Open the tab **Digital checks**.
3. On the card **RTL lint** press **Run lint**. Lint reads the source and finds suspicious places: wires of different width, signals
   that nobody uses.
   - You see: the run ends as `succeeded`, and the log has no warning.
   - If there is a warning: it names file and line. Did you undo lesson 6?
4. Open the tab **Digital checks** again. On the card **Clock / reset review** press **Run review**.
   - You see in the log: `in 1 clock domain(s) (clk)`. All registers use the same clock. This is the simplest and safest way to build
     a chip.

### Lesson 8: Say who you are

1. Search (Ctrl+Shift+P) for **Tiny Tapeout target**.
   - You see: the shuttle `ttihp27a` and the tile size 3x2. A shuttle is one production run that many people share.
2. Type your name at **Author**. It will stand in the files of lesson 12. If you publish them, everybody can read it.
3. Press **Save details**.
   - You see: `Project details complete.`
   - If not: the red line says which field is empty.
4. Close the window and search (Ctrl+Shift+P) for **Chip project guide**.
   - You see: the seven stages to a chip. Stage 1, 2 and 3 are done. Stage 4 says "provided": Tiny Tapeout brings the frame with the
     pads and the power.

### Lesson 9: Build the chip

1. Search (Ctrl+Shift+P) for **Tiny Tapeout target**.
2. Press **Build tile**. The window closes and the build starts. The first build downloads the tools first.
3. Search (Ctrl+Shift+P) for **RTL to GDS pipeline** and watch.

| Stage | What happens |
| --- | --- |
| Synthesis | Your text becomes a list of small building blocks, called cells |
| Floorplan & power grid | The size of the tile and the wires for the power |
| Placement | Every cell gets a place |
| Clock tree | The clock must reach all registers at nearly the same time |
| Routing | The wires between the cells, on three layers of metal |
| Timing & power analysis | Is every path fast enough? |
| Physical verification | Are all rules of the factory kept? Is the layout the same circuit as the cells made from your text? |

   - You see at the end, in **Tiny Tapeout target**: the build "is accepted and matches the current design".
   - This took 19 minutes on the PC where this guide was made, without the download.
   - If it stops: search (Ctrl+Shift+P) for **Problems & run history**. The newest line says which step failed and why.

### Lesson 10: Look at your chip

1. Search (Ctrl+Shift+P) for **Run review** and open the section **checks**.
   - You see: no check failed, and none needs a review.

Compare your build with the one that was made for this guide. Small differences are normal when the tools are newer.

| What | In the build for this guide | Meaning |
| --- | --- | --- |
| Area after synthesis | 79,873 µm² | All cells together. 80,000 µm² would be a square with sides of 0.28 mm |
| Filled part of the tile | 54 % | With the cells that the later steps add. The rest is needed for wires |
| Setup timing, smallest reserve | 4.07 ns | So much earlier than the next clock the slowest signal arrives |
| Hold timing, smallest reserve | 0.04 ns | So much later than needed the fastest signal changes |
| Magic DRC, KLayout DRC | 0 and 0 | Two programs check the rules of the factory |
| LVS | 0 | The shapes are the same circuit as the cells made from your text |

2. Open the section **events**.
   - You see: 0 open messages, and the number of the known ones. The lines are under **Messages from the tools that this version knows**,
     each with its reason. Most of them are about files of the process kit, which you cannot change.
3. Search (Ctrl+Shift+P) for **Characterization & signoff**, open **Digital checks** and press **Explore timing paths**.
   - You see: the timing reports of your build. Open one: each line is a path from one register to another, with its reserve, called
     slack. Click a path to read in the report which cells it goes through, and how long each of them needs.
4. Search (Ctrl+Shift+P) for **Latest gate schematic**.
   - You see: your text as cells and wires.
5. Search (Ctrl+Shift+P) for **RTL to GDS pipeline** and press **View layout**.
   - You see: your chip. Scroll to zoom, drag to move, press `0` to see all of it. The regular rows are the cells.
6. Press **Open in native KLayout** if you want to look at single layers or measure something.

### Lesson 11: The check of Tiny Tapeout

1. Search (Ctrl+Shift+P) for **Run review**, section **checks**, and find **Tiny Tapeout official precheck**.
   - You see: `All 10 official precheck checks passed`.
   - If one failed: its name and a message are in the same line.

This is the program that Tiny Tapeout itself uses before it takes a design. It was already part of your build.

### Lesson 12: Make the package

1. Search (Ctrl+Shift+P) for **Tiny Tapeout target**.
2. Press **Export repository**.
   - You see: `Exported to`, a folder and a ZIP file. In it are your source, the settings of your build, the test and a data
     sheet. The layout is not in it: Tiny Tapeout builds it again from your source.
   - If the button is grey: the build is missing or no longer fits. The line above says why. Build again.
3. Press **Run repository checks**. The first time it downloads a few Python packages.
   - You see: `test: passed`, `gl_test: passed` and `docs: passed`. `gl_test` is the interesting one: it runs a program on the
     finished cells instead of on your text.
   - If one failed: the path of the log is in the line below.
4. Search (Ctrl+Shift+P) for **Chip project guide**.
   - You see: stage 6 is done, and stage 7 is "your turn".

### Lesson 13: What is left for you

You have all files. **Nothing was submitted, and nobody has accepted anything.** "Ready to submit" means that the checks on your PC
passed. It is not a promise that the silicon works.

If you want a real chip:

1. Read `docs/bringup.md` in the exported folder. It says how to test the chip when it comes back.
2. Put the folder into a public repository on GitHub. Tiny Tapeout's own checks run there. They count, not the ones on your PC.
3. In **Tiny Tapeout target** type the name of the repository and press **Check GitHub results**.
4. Submit in the Tiny Tapeout app. Look there for the price and the last day. The shuttle TTIHP27a was announced to close on 8 March
   2027.
5. You need the board with flash and RAM (QSPI Pmod). To write your `.bin` file into its flash, the demo board must hold the chip
   in reset. This step was not tried for this lesson.

## Expected observations

| Where | What you see |
| --- | --- |
| Simulate RTL | `950 instructions were right`, `Hello from my chip!`, `MCU PASS` |
| After lesson 6, step 3 | `TRACE FAIL: instruction 7 of 950 is wrong` |
| RTL lint | No warning |
| Clock / reset review | 1 clock domain |
| Build | Accepted, no check failed, none to review |
| Precheck | 10 of 10 |
| Repository checks | `test`, `gl_test` and `docs` passed |

## Parameters and safe experiments

Change one thing at a time, and simulate after each change. Work in your own copy; the template stays as it is.

| Setting | Value | Where |
| --- | --- | --- |
| Clock for the build | 25 ns (40 MHz) | `constraints/mcu.sdc` and the project settings; both must be equal |
| Clock on the board | 25 MHz | `target`, `info`, `clockHz` in the project settings |
| Synthesis strategy | `AREA 0` | Project settings, Digital ASIC build, `tuning` |
| Tile | 3x2 | Project settings |

Use 20 MHz or more on the board when a program uses the RAM. A slower clock keeps the RAM chip selected for too long, and it forgets
data. The chip must be in reset for at least 10 clocks at the start.

**Experiment: small or fast.** The same text can become a small chip or a fast one. Search (Ctrl+Shift+P) for **Project settings**,
open **Digital ASIC build**, find `tuning`, set `SYNTH_STRATEGY` to `DELAY 4`, press **Validate & apply** and build again. An early version of this chip needed 95,164 µm² with `DELAY 4` and 79,531 µm² with `AREA 0`. A small chip is easier to
wire, but slower: with a clock of 20 ns the small version was 1.6 ns too slow. That is why this project builds for 25 ns. On the board
the clock has 40 ns, so there is still room. Compare area and setup reserve of your two builds.
Only the area of the fast version was measured, its layout was never built. It may not fit: above about 90,000 µm² the wires get
crowded. At the end set the value back and build again, because your old build and the export are out of date now.

Exercises, from easy to hard. The first two change only a program, not the chip:

1. **Two lights.** In `sw/hello.s` let `uo[0]` and `uo[1]` blink in turn. Hint: start with `li a2, 1` instead of 0, and change the number in
   `xori` to 3. **Simulate RTL** then says `uo[0] changed 3 times, not 4 times`. That is right, because `uo[0]` now starts one step
   later. In `tb/mcu_tb.sv` change `blinks != 4` to `blinks != 3`, and two lines below `8'h00` to `8'h01`.
2. **Capital letters.** In `sw/interrupts.s` the chip sends back what it receives. Change small letters to capital ones first. Hint:
   the letters `a` to `z` are the numbers 97 to 122; subtract 32. **Simulate RTL** then says `byte 61 came back as 41`. That is what
   you wanted. In `tb/mcu_tb.sv` change `8'h61 + i[7:0]` to `8'h41 + i[7:0]` in the line that begins with `if (u_uart.text`.
3. **A dimmer.** Add a register to `src/mcu_gpio.sv` that keeps an output on for a part of the time. All four places of the pin
   registers are in use, so give it a new address in `src/mcu_bus.sv` and connect it in `src/tt_um_wafersmith_mcu.sv`. Now the text of the chip has
   changed, so the old build is out of date and you need a new one.
4. **Load a program over the serial port.** A small program in the flash receives another one, writes it into the RAM and jumps to
   `0x01000000`. The processor can run programs from the RAM.

Programs are not part of the chip. If you change only a program, your accepted build stays valid. A change in
`tb/mcu_tb.sv` does count: the window then shows your build as out of date. Change the file back, or build again.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| `python3: command not found` | You are in a Windows terminal. Use the terminal of NanoMuck |
| A line like `sw/hello.s:20: ...` | The assembler found a mistake in this line. Nothing was written. Fix it and build again |
| `TRACE FAIL: instruction ...` | The processor did something else than the model. Find the address in `sw/images/selftest.lst` |
| `TRACE FAIL` after you changed `sw/selftest.s` | The golden trace is old. Type `python3 verify/rv32e_model.py sw/images/selftest.bin --trace sw/images/selftest.trace` |
| `FAIL: RAM: the program has to send 66h and 99h first` | Your program uses the RAM before it woke it up. Put `call ram_on` at its start |
| `FAIL: RAM: selected for longer than 8 us` | The clock is too slow for the RAM chip |
| `FAIL: UART: byte ... has no stop bit` | The number in `UART_DIV` does not fit to the clock |
| A red run stays in the list | Run the same thing again after the repair. The newest run counts |
| "Out of date" at the build | You changed the source or a setting after the build. Build again |
| The build fails in lesson 9 | Search (Ctrl+Shift+P) for **Inspect ASIC run steps**, open the last step and read its log |

## Completion checklist and limits

- [ ] I can say which module does what.
- [ ] I changed a program, and the simulation showed my text.
- [ ] I broke the hardware and found the place from the address.
- [ ] Lint has no warning, and there is one clock.
- [ ] My build is accepted. I looked at the timing and at the layout.
- [ ] The three repository checks passed.
- [ ] I know what is still missing for a real chip.

Limits of this lesson:

- The processor is a documented part of RISC-V (RV32E), not a certified RISC-V core. The official test suite was not run.
- The test covers what it tests: every instruction, every trap, 20 random programs. It is not a proof.
- IHP calls this process kit a preview. Only Tiny Tapeout decides what it accepts, and only a real chip shows whether it works.
