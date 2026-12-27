# Examples

NanoMuck brings 20 sample projects: two for each of ten areas. There is also an empty project for your own files. Every sample has a guide
that says what to do, what you must see, and how to repair what you broke on purpose.

On this page: [open a sample](#open-a-sample), [where to start](#where-to-start), [the ten areas](#the-ten-areas),
[what must be installed](#what-must-be-installed), [how long it takes](#how-long-it-takes),
[an example that is no longer offered](#an-example-that-is-no-longer-offered).

## Open a sample

1. On the start page press **Examples**. In an open project: the menu button at the top left, then **File** and **Examples**.
2. Choose a sample. The list is sorted by area.
3. At **Parent folder** choose a folder with a short path. Press **Create project**.
4. The README of the project opens. Open **GUIDE.md** in the Explorer and follow its steps.

You work on your own copy. You can break everything in it; the template stays as it is.

## Where to start

| You want to | Take | Then |
| --- | --- | --- |
| See how a chip comes from a text | Counter Lab | FIFO Lab, Tiny8 Processor |
| Work with voltages and curves | RC low-pass | SKY130 Op-Amp, PWM to Analog Lab |
| Plan thin films or small devices, without any chip tools | Thin-film Resistor Lab | Optical Filter Lab, Pressure Sensor Lab |
| Prepare a tile that can be handed to Tiny Tapeout | Counter Lab | Tiny Tapeout IHP Tile Lab with [Build your first chip](../FIRST_CHIP.md), then the Tiny RISC-V Microcontroller |
| Make a whole chip with its own pads | wafer.space Chip Lab | RISC-V Microcontroller Chip |

You do not know the window yet? [Learn the IDE](LEARNING.md) shows it in short lessons, with these samples.

## The ten areas

The guide of a sample is the file **GUIDE.md** in the project that you create. All guides together:
[list of the samples](../../examples/README.md).

### Digital

| Sample | What you build | What you learn |
| --- | --- | --- |
| **Counter Lab** | An 8-bit counter, up to its layout on SKY130 | Clock, reset, testbench, waveform, a failure on purpose, the chip build and its checks |
| **FIFO Lab** | A queue for four bytes | Trying a circuit, and proving it for every order of requests |

### Analog

| Sample | What you build | What you learn |
| --- | --- | --- |
| **RC low-pass** | One resistor and one capacitor | Predicting a curve, limits on it, frequency response, random parts |
| **SKY130 Op-Amp** | An amplifier with six transistors | Drawing, 45 conditions, random parts, layout, and the circuit read back from the layout |

### Mixed signal

| Sample | What you build | What you learn |
| --- | --- | --- |
| **PWM to Analog Lab** | A digital pulse signal, a filter and an amplifier | How a digital signal becomes a voltage, and how both simulations work together |
| **Sine DAC Lab** | A converter from numbers to voltages that makes a sine wave | Checking 21 voltages at once, and what real switches do to them |

### Thin film

| Sample | What you build | What you learn |
| --- | --- | --- |
| **Thin-film Resistor Lab** | A resistor from one metal film, and a test mask with nine variants | Squares and sheet resistance, and keeping apart what you know and what you assume |
| **Optical Filter Lab** | A mirror for red light from 11 films | Film thickness, a run card, and what an error of 2 % does |

### MEMS and nano

| Sample | What you build | What you learn |
| --- | --- | --- |
| **Pressure Sensor Lab** | A thin silicon membrane with four resistors | Process, five masks, run card, evaluation of a measurement |
| **Nanowire Sensor Lab** | A silicon wire 100 nm wide | Writing with an electron beam, two masks, evaluation of width and current |

The measured values in these samples, and in the Optical Filter Lab, are made up for the lesson. The guides say so at each place.

### Processors

| Sample | What you build | What you learn |
| --- | --- | --- |
| **Tiny RISC-V Microcontroller** | A small computer on one chip: processor, inputs, outputs, serial port, timer | The whole way from a program to the files for a chip factory, in 14 short lessons |
| **Tiny8 Processor** | A very small processor of eight bits | Following one instruction from the source to the waveform and the gates |

### AI hardware

| Sample | What you build | What you learn |
| --- | --- | --- |
| **Portable inference MAC** | The multiply-and-add unit of a neural network | How many bits are enough, and comparing a circuit with a reference program |
| **Build Experiment Lab** | A unit that adds two products in each clock | Changing one build setting and deciding by numbers |

### Process nodes

| Sample | What you build | What you learn |
| --- | --- | --- |
| **GF180MCU Node Lab** | A counter and an inverter on GlobalFoundries GF180MCU | The same steps with the files of another factory |
| **IHP SG13G2 Node Lab** | The same two parts on IHP SG13G2 | The same steps, and a second comparison of layout and circuit |

### Tape-out

Tape-out means: handing a finished design to the factory.

| Sample | What you build | What you learn |
| --- | --- | --- |
| **Tiny Tapeout IHP Tile Lab** | A counter in a tile, your part of a chip that many people share | Build, official precheck, export of a folder for Tiny Tapeout |
| **Tiny Tapeout IHP UART Lab** | A tile that receives a byte on a serial line and sends it back, plus one | Inputs from outside, two machines with different clocks, testing only through the pins |

### Whole chips

A tile is a part of a chip that many people share. These two samples are whole chips of their own, with everything that stands around the logic:
pads, protection against sparks (ESD), power pads, a seal ring at the edge. They use GlobalFoundries GF180MCU and the official project template
of wafer.space.

| Sample | What you build | What you learn |
| --- | --- | --- |
| **wafer.space Chip Lab** | The smallest whole chip: a counter with one pad for each bit | The frame around a chip, the official precheck, and where to see each part in the layout |
| **RISC-V Microcontroller Chip** | The computer of the Tiny RISC-V Microcontroller as a chip of its own | What every pad does in reset and later, the board around the chip, and what is still missing before a factory |

The wafer.space run that this template belongs to closed on 16 December 2026. You can still build and check for it.

## What must be installed

| Samples | What they need |
| --- | --- |
| Digital, Analog, Mixed signal, AI hardware, Tiny8 Processor | The chip tools and the SKY130 process files. Search (Ctrl+Shift+P) for **Runtime setup**; it installs both |
| Thin film, MEMS and nano | Nothing more than the app. Only looking at a mask in KLayout needs the chip tools |
| GF180MCU Node Lab | The chip tools, and the GF180MCU files: a download of 583 MB |
| IHP SG13G2 Node Lab | The chip tools, and the SG13G2 files: a download of 407 MB, and once for the IHP processes 27 MB and about 28 MB of helper programs |
| Both tape-out samples, Tiny RISC-V Microcontroller | The chip tools. The first build of a tile then downloads about 1.7 GB by itself (6.5 GB on disk), because this process needs a LibreLane of its own |
| Both whole chips | The chip tools. The first build and the first precheck then download several GB by themselves, because wafer.space fixes its own versions of the tools and of the GF180MCU files |

How to install the two process kits: [Installing GF180MCU and IHP SG13G2](../PDKS.md#installing-gf180mcu-and-ihp-sg13g2). What is ready on your PC:
search (Ctrl+Shift+P) for **Setup readiness**.

**Portable inference MAC works with Verilator only.** The second simulator, Icarus, cannot read its lists of numbers.

## How long it takes

These times were measured on 19 December 2026 on one PC, with other programs running beside them. Your PC can be faster or slower. How long
you need to read and try was not measured.

| Sample | Run | Time |
| --- | --- | --- |
| Counter Lab | Chip build | 3 min 28 s |
| FIFO Lab | Chip build | 2 min 19 s |
| Tiny8 Processor | Chip build | 1 min 22 s |
| Build Experiment Lab | One chip build. Its experiment starts three | 2 min 19 s |
| Portable inference MAC | Chip build of the small unit | 3 min 53 s |
| GF180MCU Node Lab | Chip build of the counter | 3 min 33 s |
| IHP SG13G2 Node Lab | Chip build of the counter | 2 min 27 s |
| Tiny Tapeout IHP Tile Lab | Tile build, without the first download | 2 min 56 s |
| Tiny Tapeout IHP UART Lab | Tile build, without the first download | 3 min 13 s |
| Tiny RISC-V Microcontroller | Tile build, without the first download | 18 min 34 s |
| RISC-V Microcontroller Chip | Chip build, without the first download | 28 min 24 s, and then 36 min for the official precheck |
| RC low-pass | Monte Carlo, 20 runs with random parts | 2 min 18 s |
| SKY130 Op-Amp | CACE, 45 conditions | 9 min 48 s |
| Sine DAC Lab | Monte Carlo, 25 runs | 12 min 58 s |

Monte Carlo and CACE have become faster since these three runs: they load the models less often, or run several cases at the same time ([how](../characterization-and-signoff.md#monte-carlo-parts-that-are-not-exact)).

The wafer.space Chip Lab was built on 9 October 2026: about 15 minutes for the chip and about 23 for the official precheck, without the first
download.

The first ten builds in this table were accepted, and every check in their lists said `passed`. That is the result of these runs. It does not say
that your changed copy will pass, and it is not the acceptance of a factory.

## An example that is no longer offered

Earlier versions had more samples. They are still in the source of NanoMuck, in the folder `examples`, and their tests still run.
[The list](../../examples/README.md#in-the-source-only) names them all.

**A project that you made from one of them is yours.** Open it as before, with **Open project…**.

**To get one that you do not have:**

1. Get the source of NanoMuck: the file `nanomuck-<version>-source.zip` next to the installer on
   [the release page](https://github.com/nanomuck/nanomuck/releases), or the repository itself.
2. Copy the folder of the example, for example `examples/tt-counter`, to a place of your own with a short path. Do not work inside the source.
3. Search (Ctrl+Shift+P) for **Open project…** and choose the project file in your copy (here it still ends in `.sbproj`).
4. Before the first run NanoMuck asks **Run code from this project?** It asks this for every folder that it did not make itself:
   [Trusting a project](WORKSPACE.md#trusting-a-project).

**What to take instead:**

| You look for | Take |
| --- | --- |
| Digital Verification, Registered Mux, ALU, Digital PWM or Traffic FSM Lab | Counter Lab for the basics, FIFO Lab for proofs |
| UART Transmitter Lab | Tiny Tapeout IHP UART Lab |
| SKY130 CMOS inverter, SKY130 inverter layout | SKY130 Op-Amp. An inverter is in both process node samples |
| PWM Analog Chip Lab | PWM to Analog Lab |
| Tiny Tapeout Tile Lab (SKY130) and GF180 Tile Lab | Tiny Tapeout IHP Tile Lab. The last days of the other two shuttles have passed; [their profiles are still there](../TINYTAPEOUT.md#choose-a-shuttle) |
| RISC-V Out-of-Order Chip | RISC-V Microcontroller Chip. It is much smaller, and it uses the same wafer.space template |
| Counter Chip Lab | wafer.space Chip Lab. Pads on SKY130 are still there without a sample: [pads and blocks](../RTL_TO_GDS.md#4-chip-level-integration-pads-esd-pinout-power) |
| Multi-block Lab, Chip Blocks Lab | No sample. The functions are still there: [pads and blocks](../RTL_TO_GDS.md#4-chip-level-integration-pads-esd-pinout-power) |
| ASAP7 Counter | No sample. The function is still there: [ASAP7](../PDKS.md#asap7-learning-only) |

## What a sample is not

A sample is a lesson. It is **not tapeout-ready certification**, and nothing in NanoMuck sends a design to anybody. Read the checks of your own
run. A check that did not run is not a check that passed.
