# wafer.space Chip Lab: the smallest whole chip

**Goal:** you build a whole chip around a counter, and you can point at its pads, its power rings and its seal ring.
**You need:** no experience with chips. Do the Counter Lab first if words like testbench and waveform are new to you.

This is a lesson, **not tapeout-ready certification**. Nothing here is sent to anybody.

| Word | Meaning |
| --- | --- |
| Die | One chip as a bare piece of silicon |
| Core | The middle of the die: the logic |
| Pad | A place at the edge where a wire from outside touches the chip |
| ESD | Electrostatic discharge: a spark, for example from your finger |
| Pull | A weak resistor in the pad. It holds the pad at 1 or 0 when nobody drives it |
| Slot | The size of chip that you rent. This one is a quarter slot, 1.94 x 2.53 mm |
| Precheck | The program of wafer.space that looks at a finished file before they take it |

## Before you start

- NanoMuck is open and connected. The bottom bar shows it.
- The tools are installed. If not, search (Ctrl+Shift+P) for **Runtime setup** and follow it.
- Lessons 1 to 5 need no chip build.
- Lesson 6 builds the chip. The first build and the first precheck download several gigabytes, because wafer.space fixes its own
  versions of the tools.
- How to find a command: press Ctrl+Shift+P, type the name, press Enter. This guide writes it as "search (Ctrl+Shift+P) for".

## File map

- [src/chip_core.sv](src/chip_core.sv): the chip between the pads. The counter is at the end, the pads are above it.
- [tb/chip_core_tb.sv](tb/chip_core_tb.sv): the testbench. It counts up, counts down, stands still, and compares.
- [README.md](README.md): what each pad does, what is simple on purpose, and the numbers of one real build.

## Step-by-step workflow

### Lesson 1: Create the project

1. Open the menu **File**, then **Examples**.
2. At **Example** choose **wafer.space Chip Lab**. It is in the area **Whole chips**.
3. At **Parent folder** choose a folder with a short path. Press **Create project**.
   - You see: the README on the left, the Overview beside it.
   - If not: read the text under the field **Parent folder**. It says what is missing.

### Lesson 2: Read the chip

1. Open [src/chip_core.sv](src/chip_core.sv).
2. Find `count - 1'b1 : count + 1'b1`. This is the whole job of the chip.
3. Look at the list at the top of the file. Every bidirectional pad has eight wires to the core: the value that it drives (`out`), the switch of
   the driver (`oe`), what it sees (`in`), the switch of the input (`ie`), two pulls (`pu`, `pd`), a filter for noise (`cs`), and slow edges (`sl`).
4. Find `assign bidir_oe`. All 38 bits are 1: every pad is an output.

**You learned:** the core decides for every pad what it is.

### Lesson 3: Simulate

1. Search (Ctrl+Shift+P) for **Simulate RTL**, or press F5.
   - You see in **Run output**: `PASS: chip_core (wafer.space counter)`.
   - If it says that a tool is missing: search (Ctrl+Shift+P) for **Runtime setup**.
2. The waveform opens. Press `A`, then `/`, type `bidir_out` and double-click it.
   - You see: the counter goes to 5, back to 3, and stays there.

### Lesson 4: Make it fail

1. In [src/chip_core.sv](src/chip_core.sv) change `count + 1'b1` to `count + 38'd2`. Press Ctrl+S, then F5.
   `38'd2` is the number 2 with 38 bits, as many as the counter has. With `2'd2` the simulator stops before the test: it warns that
   the two widths do not fit.
   - You see a failed simulation and the line `FAIL: expected 5, got 10`.
2. Change it back. Press Ctrl+S, then F5.
   - You see `PASS` again. Do not go on before you see it.

### Lesson 5: Look at the frame

1. Search (Ctrl+Shift+P) for **wafer.space target**.
   - You see at the top that the last day for files has passed. You can still build and check.
2. Put the mouse on single pads in the drawing under **Floorplan and pads**.
   - You see the name and the job of each pad. The dashed area in the middle is the core.
3. Open **Pin-out for bring-up**.
   - You see: 56 pads. 4 are inputs, 38 bidirectional, 4 analog, 8 for the supply, and one each for clock and reset.
4. Tick **Chip-on-board packaging** and press **Save target settings**. Now the precheck also looks at the ID cells and at the openings of the pads.
   - You see: `Saved target settings are valid.`

### Lesson 6: Build the chip

1. In the same window press **Build chip**.
2. Search (Ctrl+Shift+P) for **RTL to GDS pipeline** and watch the stages. Our build took about 15 minutes, and the precheck about 23, without the
   download.
   - You see at the end, in **wafer.space target**: `Accepted, and wafer.space's official precheck passed.`
   - If it stops: search (Ctrl+Shift+P) for **Problems & run history**. The newest line says which step failed and why.
3. Look at the table of the corners in the same window. A corner is one combination of transistors, voltage, temperature and wires.
   - You see: nine lines, and no number below 0.

### Lesson 7: See the parts

1. Search (Ctrl+Shift+P) for **RTL to GDS pipeline** and press **View layout**.
   - You see: a frame of big blocks, the pads, around a core that is nearly empty. 38 bits need very little room.
2. Press **Cell outlines** and zoom in until you can read names. Find:
   - `gf180mcu_fd_io__bi_24t`: one of the 38 bidirectional pads, with its driver and its protection against sparks
   - `gf180mcu_fd_io__dvdd` and `gf180mcu_fd_io__dvss`: the pads for 5 V and ground. They protect the supply against sparks
   - `gf180mcu_fd_io__cor`: a corner
   - names that begin with `gf180mcu_ws_ip__`: the ID cells of wafer.space
3. In the list of layers press **None** and switch on only `37/0`.
   - You see: the openings. Only there the metal is bare, so that a wire can be fixed on it. The thin line around them belongs to the seal ring.
4. Press **All** and zoom in on a corner of the chip.
   - You see: the seal ring, the closed line at the edge. It stops cracks from the saw and keeps water out.

### Lesson 8: The check of wafer.space

1. Search (Ctrl+Shift+P) for **Run review**, section **checks**, and find **wafer.space official precheck**.
   - You see: `passed`. If not, the line names the first step that failed.

The precheck looks at shapes only: the size, the layers, how full they are, the rules of the factory. It does not know that your chip is a counter.

### Lesson 9: What is left

You have the file that a factory would get. **Nothing was submitted, and nobody has accepted anything.** For a real chip you need an open run, a
review, money, somebody who fixes the die on a board, and a board. Go on with the sample RISC-V Microcontroller Chip: the same frame around a
small computer, with a description of the board.

## Expected observations

| Where | What you see |
| --- | --- |
| Simulate RTL | `PASS: chip_core (wafer.space counter)` |
| Lesson 4 | `FAIL: expected 5, got 10` |
| wafer.space target | 56 pads, `Saved target settings are valid.` |
| Build | Every check passed |
| Precheck | `passed` |

This is what our own build showed. Read the checks of yours.

## Parameters and safe experiments

Change one thing at a time, and simulate after each change. Work in your own copy; the template stays as it is.

| Setting | Value | Where |
| --- | --- | --- |
| Clock | 40 ns (25 MHz) | Project settings, Digital ASIC build |
| Slot | `0p5x0p5` | **wafer.space target** |
| Supply | 5 V | **wafer.space target**, `Supply domain` |

1. **Hold the open inputs.** Nobody drives `input_PAD[2]` and `input_PAD[3]`, so they take any value. Change the line with `assign input_pd` to
   `assign input_pd = {{(NUM_INPUT_PADS-2){1'b1}}, 2'b00};`. Now a weak resistor holds them at 0. Simulate, then build again.
2. **A faster clock.** Set 30 ns in the project settings and build again. Compare the reserve for setup in the nine corners.
3. **A bigger slot.** Choose another slot in **wafer.space target**. `chip_core` gets the new number of pads by itself, and the counter gets more
   bits. The testbench only fits the quarter slot.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| The build button is grey | Press **Save target settings** first, or read the red line above it |
| `Out of date` at the build | You changed the source or a setting after the build. Build again |
| The build stops | Search (Ctrl+Shift+P) for **Inspect ASIC run steps**, open the last step and read its log |
| The build never starts and a download fails | The first build needs the internet and several gigabytes of free space |
| A red run stays in the list | Run the same thing again after the repair. The newest run counts |

## Completion checklist and limits

- [ ] I can say which pads are inputs and which are outputs.
- [ ] I saw the simulation fail, and repaired the cause.
- [ ] My build is accepted, and I looked at all nine corners.
- [ ] I found a pad, a corner, the seal ring and an ID cell in the layout.
- [ ] I know what the precheck does not know.

Limits of this lesson:

- The core is a counter. It shows the frame, not how to design a chip.
- The finished gates were not simulated, and no board was built.
- Run 3 is closed. Only wafer.space decides what it accepts.
