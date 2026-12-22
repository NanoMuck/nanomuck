# wafer.space Chip Lab

**Objective:** the smallest whole chip: a counter with 38 bits and one pad for each bit, in a complete frame of pads. You learn what
stands around the logic of a chip before you build something bigger.

The process is GlobalFoundries GF180MCU (180 nm). The frame is the official project template of wafer.space, and the size is their
quarter slot: 1.94 x 2.53 mm.

**Open [GUIDE.md](GUIDE.md).** It leads you through everything in 9 short lessons. The first build downloads its own tools, several
gigabytes.

## What the chip does

| Pads | Job |
| --- | --- |
| `clk_PAD` | Clock, 25 MHz |
| `rst_n_PAD` | Reset: 0 sets the counter to 0 at the next clock |
| `input_PAD[0]` | 1 = count, 0 = stand still |
| `input_PAD[1]` | 1 = count down, 0 = count up |
| `input_PAD[3:2]` | Not used |
| `bidir_PAD[37:0]` | The 38 bits of the counter, all outputs |
| `analog_PAD[3:0]` | Not used |
| 8 power pads | 5 V and ground |

The frame adds what a tile on a shared chip does not have: the pad cells with their protection against sparks (ESD), corners, power
rings, the seal ring at the edge, fill, and the ID cells of wafer.space.

## What is simple on purpose

This is a lesson about the frame, so the core is as small as possible. A real chip needs more care:

* The two inputs go into the counter directly. The board must change them in step with the clock. A button would need two registers in
  front of the counter.
* None of the four inputs has a pull. An open input takes any value, also the two that nobody uses. One of the experiments repairs this.
* All outputs drive all the time, also in reset.

The sample RISC-V Microcontroller Chip shows how these three things are done in a bigger chip.

## A build that was measured

On 20 December 2026 this design was built with the real tools, as it comes out of **Examples**:

| What | Result |
| --- | --- |
| Time | 51 minutes for the build and the precheck, without the download. A second chip was built at the same time |
| Rules of the factory, comparison with the netlist | 0 findings |
| Setup timing, smallest reserve | 4.45 ns, at 125 degrees and 4.5 V |
| Hold timing, smallest reserve | 0.45 ns, at -40 degrees and 5.5 V |
| Official precheck of wafer.space | Passed, 16 steps |
| To review | Nothing |

An earlier build on 9 October 2026 had the option **Chip-on-board packaging** switched on, as the guide does it. It passed the precheck with the checks for
this option too. One buffer had a load above its limit then. Since that day the setting `DESIGN_REPAIR_MAX_CAP_PCT` is 35, so the repair after placement
leaves more reserve. The pads are measured against the limit of their own library, 50 pF, and they have 3.5 pF. What your board adds is not in that number.

Your build can differ. Read its own checks.

## Limits

* Nothing was submitted and no chip was made. Run 3 of wafer.space, for which this project is set up, closed on 16 December 2026. The
  next run may have another frame.
* A passed precheck is not the acceptance of wafer.space, and it does not know what your chip is supposed to do.
* No program runs the test on the finished gates of this chip.
