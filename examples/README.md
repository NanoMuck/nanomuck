# Examples

This is the list of all example projects in the source. New here? Read [Examples](../docs/user-guide/EXAMPLES.md) instead: it says what each
sample teaches, what must be installed, how long the runs took and where to start.

Every example has a README and a `GUIDE.md`. The guide says what you need, what to do step by step, what you must see, and what the example does
not show. You work on your own copy; the example stays as it is.

No example is a promise that a check passes or that a factory accepts the result. Look at the checks of your own run.

## In the app

Two samples for each area, and an empty project. Open the menu button, then **File** and **Examples**, or **New project** for the empty one.

| Area | Sample | Guide |
| --- | --- | --- |
| Start | Empty project | [empty](empty/GUIDE.md) |
| Digital | Counter Lab | [counter](counter/GUIDE.md) |
| Digital | FIFO Lab | [digital-fifo](digital-learning/digital-fifo/GUIDE.md) |
| Analog | RC low-pass | [rc-transient](rc-transient/GUIDE.md) |
| Analog | SKY130 Op-Amp | [sky130-ota](sky130-ota/GUIDE.md) |
| Mixed signal | PWM to Analog Lab | [pwm-analog-lab](pwm-analog-lab/GUIDE.md) |
| Mixed signal | Sine DAC Lab | [sine-dac](sine-dac/GUIDE.md) |
| Thin film | Thin-film Resistor Lab | [microfabrication-process](microfabrication-process/GUIDE.md) |
| Thin film | Optical Filter Lab | [optical-filter](optical-filter/GUIDE.md) |
| MEMS and nano | Pressure Sensor Lab | [pressure-sensor](pressure-sensor/GUIDE.md) |
| MEMS and nano | Nanowire Sensor Lab | [nanowire-sensor](nanowire-sensor/GUIDE.md) |
| Processors | Tiny RISC-V Microcontroller | [ttihp-mcu](ttihp-mcu/GUIDE.md) |
| Processors | Tiny8 Processor | [tiny8-processor](tiny8-processor/GUIDE.md) |
| AI hardware | Portable inference MAC | [inference-mac](inference-mac/GUIDE.md) |
| AI hardware | Build Experiment Lab | [build-experiment](build-experiment/GUIDE.md) |
| Process nodes | GF180MCU Node Lab | [gf180-node](gf180-node/GUIDE.md) |
| Process nodes | IHP SG13G2 Node Lab | [ihp-node](ihp-node/GUIDE.md) |
| Tape-out | Tiny Tapeout IHP Tile Lab | [ttihp-counter](ttihp-counter/GUIDE.md) |
| Tape-out | Tiny Tapeout IHP UART Lab | [ttihp-uart](ttihp-uart/GUIDE.md) |
| Whole chips | wafer.space Chip Lab | [ws-chip](ws-chip/GUIDE.md) |
| Whole chips | RISC-V Microcontroller Chip | [mcu-chip](mcu-chip/GUIDE.md) |

## In the source only

The app does not offer these, and the installed app does not contain them. They stay here because their tests still run and because projects
were made from them. [How to open one](../docs/user-guide/EXAMPLES.md#an-example-that-is-no-longer-offered).

| Example | What it shows | Guide |
| --- | --- | --- |
| Digital Verification Lab | An adder, tested and compared with a reference | [digital-verification](digital-verification/GUIDE.md) |
| Registered 8-bit mux | Choosing between inputs | [digital-mux](digital-learning/digital-mux/GUIDE.md) |
| Registered 8-bit ALU | Arithmetic and logic | [digital-alu](digital-learning/digital-alu/GUIDE.md) |
| 4-bit PWM controller | A timer that makes pulses | [digital-pwm](digital-learning/digital-pwm/GUIDE.md) |
| Traffic-light FSM | A circuit with states | [digital-traffic](digital-learning/digital-traffic/GUIDE.md) |
| UART transmitter | A serial line, one direction | [digital-uart](digital-learning/digital-uart/GUIDE.md) |
| SKY130 CMOS Inverter | Two transistors as a drawing | [sky130-cmos-inverter](sky130-cmos-inverter/GUIDE.md) |
| SKY130 Inverter Layout | Two transistors as a layout | [sky130-inverter](sky130-inverter/GUIDE.md) |
| PWM Analog Chip Lab | Digital and analog blocks in one project | [pwm-analog-chip](pwm-analog-chip/GUIDE.md) |
| Multi-block Lab | One finished block, placed twice | [multi-block](multi-block/GUIDE.md) |
| Counter Chip Lab | A chip with its own pads on SKY130 | [chip-padframe](chip-padframe/GUIDE.md) |
| Chip Blocks Lab | Finished blocks inside a chip with pads | [chip-blocks](chip-blocks/GUIDE.md) |
| Tiny Tapeout Tile Lab | A tile for the shuttle ttsky26d, which has closed | [tt-counter](tt-counter/GUIDE.md) |
| Tiny Tapeout GF180 Tile Lab | A tile for the shuttle ttgf26c, which has closed | [ttgf-counter](ttgf-counter/GUIDE.md) |
| RISC-V Out-of-Order Chip | A large processor up to a wafer.space chip; builds take hours | [riscv-ooo](riscv-ooo/GUIDE.md) |
| ASAP7 Counter (learning) | A 7 nm process that nobody makes, for learning only | [asap7-counter](asap7-counter/GUIDE.md) |

## A good order

- Digital: Counter Lab, FIFO Lab, Tiny8 Processor, Portable inference MAC, Build Experiment Lab.
- Analog: RC low-pass, SKY130 Op-Amp, PWM to Analog Lab, Sine DAC Lab.
- Tape-out: Counter Lab, Tiny Tapeout IHP Tile Lab, Tiny Tapeout IHP UART Lab, Tiny RISC-V Microcontroller.
- Whole chips: wafer.space Chip Lab, RISC-V Microcontroller Chip. The second one is easier after the Tiny RISC-V Microcontroller.
- Another process: the sample on SKY130 first, then the GF180MCU or IHP SG13G2 Node Lab.
- Thin films and devices: Thin-film Resistor Lab, Optical Filter Lab, Pressure Sensor Lab, Nanowire Sensor Lab.

## What the tests check

Tests create a project from every example and check that its guide, its links and the files that it names are there. That is a check of the files.
It does not say that a chip build or a simulation passed. Runs with real tools are recorded apart from this list.
