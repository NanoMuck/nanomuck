# Portable inference MAC · FPGA-to-ASIC building block and quantised inference lab

Start with [GUIDE.md](GUIDE.md). It leads you step by step and says what you must see.

A neural network is mostly one operation: multiply two numbers and add the product to a running sum
(multiply-accumulate, MAC). This sample has that operation as a circuit, first alone and then four
times in a small accelerator that recognises pictures of 6 by 6 dots.

**This sample uses Verilator only.** The other simulator, Icarus, cannot read the lists of numbers in
[generated/vectors.svh](generated/vectors.svh). If you start it by accident, the run fails with
"localparam must have a value" and the entry stays in Problems until you simulate with Verilator again.

## What is in this sample

| Part | What it does |
| --- | --- |
| [ref/qref.py](ref/qref.py) | The same calculation in Python with whole numbers: the reference for the circuit |
| [ref/train.py](ref/train.py) | Trained the small network once and wrote [model/weights.json](model/weights.json). You do not need to run it |
| [ref/gen_vectors.py](ref/gen_vectors.py) | Writes the test pictures, the weights and the expected results for the circuit |
| [src/sb_params.svh](src/sb_params.svh), [src/sb_requant.sv](src/sb_requant.sv), [src/qmac.sv](src/qmac.sv), [src/mv_accel.sv](src/mv_accel.sv) | The circuit of the accelerator |
| [tb/qmac_tb.sv](tb/qmac_tb.sv), [tb/mv_accel_tb.sv](tb/mv_accel_tb.sv) | The tests: every bit and the number of clock cycles must be equal to the reference |
| [ai/inference-lab.json](ai/inference-lab.json) | The settings of the panel **Quantised inference lab** |

The numbers for gates are estimates of Yosys. Place and route for an FPGA, its timing and a tapeout are
**not performed** and not claimed (see Limits).

## Stage 1: the portable MAC

A small, synthesizable signed fixed-point dot-product unit, **not a trained
character-recognition network**. It illustrates a portable compute core
without Xilinx DSP/BRAM/PLL primitives. There is no FPGA bitstream, measured board result or
claimed tapeout-ready chip in this example.

### Interface and arithmetic

Each rising edge with `valid=1` accepts one signed 8-bit feature and weight.
`first=1` starts a new vector; `last=1` publishes the accumulated result with a
one-cycle `result_valid` pulse. A single-element vector uses both flags. `valid=0`
holds the accumulator. The caller must mark every vector's first/last samples.
Reset is synchronous active-low. There is no output backpressure: capture each
valid result. Use at most 64 terms per vector; arithmetic wraps at 24 bits rather
than saturating. Quantization scaling, activation and weight storage are external.

### Try it in NanoMuck

Steps 1 to 4 of [GUIDE.md](GUIDE.md) simulate this unit, check its source and build its layout on
SKY130. On an FPGA a multiplier is a ready-made block; on a chip it is made of several hundred gates,
and you can see them.

## Stages 2 and 3: the quantised inference lab

Stage 2 (`qmac`) adds precision, accumulator width, rounding and saturation to the MAC, with
overflow and saturation counters. Stage 3 (`mv_accel`) is a matrix-vector accelerator: `ROWS`
outputs over `COLS` inputs, `LANES` multiply-accumulates per clock, the weights in a ROM or a
loadable array, requantisation (shift, rounding, clamp or wrap) and an argmax class. It classifies
6x6 glyph images (bar, cross, ring, slash) with an original linear model (4 x 36 weights, no
bias) that [ref/train.py](ref/train.py) trained offline on generated images. A bit-exact integer
Python reference ([ref/qref.py](ref/qref.py), standard library only) produces the vectors the
benches replay and the expected results they compare against, bit for bit.

| Parameter | Range | Default | Meaning |
| --- | --- | --- | --- |
| `SB_DATA_BITS` | 4..12 | 8 | Signed width of features and weights |
| `SB_ACC_BITS` | 12..32 | 24 (stage 2), 20 (stage 3) | Signed accumulator width, at least 2 x `SB_DATA_BITS` |
| `SB_LANES` | 1..12 dividing 36 | 4 | Multiply-accumulates per clock: 1, 2, 3, 4, 6, 9 or 12 |
| `SB_ROWS`, `SB_COLS` | fixed | 4, 36 | Classes and pixels, fixed by the trained model |
| `SB_SHIFT` | 0..16 | 9 | Right shift of the requantiser |
| `SB_ROUND` | 0, 1, 2 | 1 | Truncate (floor), half up, nearest even; negative values follow the arithmetic shift |
| `SB_SAT` | 0, 1 | 1 | Wrap or saturate, for the accumulator and the output |
| `SB_OUT_BITS` | 4..12 | 8 | Signed output width |
| `SB_WEIGHT_MEM` | 0, 1 | 0 | Weights as constants in logic (ROM) or a loadable register array |

The parameters are `design.defines` of the project (`-DSB_LANES=6` ...); the lab's
**Apply to project** writes them, the RTL refuses invalid combinations at elaboration (`$error`) and
[ref/gen_vectors.py](ref/gen_vectors.py) refuses them before writing anything. Meaning, ranges,
presets and rules are in [ai/inference-lab.json](ai/inference-lab.json).

**Arithmetic contract.** The products of one group of `LANES` columns are summed exactly, added
to the accumulator, and the sum is clamped (`SB_SAT=1`) or wrapped (`SB_SAT=0`) to `SB_ACC_BITS`;
an overflow event counts a group addition that did not fit. After the last group of a row the
accumulator is divided by 2**`SB_SHIFT` with the rounding mode and clamped or wrapped to
`SB_OUT_BITS`; a saturation event counts an output that did not fit. The class is the argmax of
the outputs, the lowest index winning a tie. Clamping is not associative, so the lane count can
change where an accumulator clamps; wrapping gives the same result for every lane count. The
table of worked rounding examples for negative values and ties is the docstring of
[ref/qref.py](ref/qref.py).

**Cycles.** `cycles per inference = ROWS * (COLS / LANES) + 1`: 37 cycles at the default 4 lanes,
145 with 1 lane, 25 with 6 and 13 with 12. The bench measures the latency of every vector and
fails if it differs. With `SB_WEIGHT_MEM=1` the weights are written once first (`ROWS * COLS` =
144 cycles) and every input vector takes `COLS` write cycles; the exact accounting is in
[tb/mv_accel_tb.sv](tb/mv_accel_tb.sv) and `generated/reference-report.json`.

**Results line.** Each bench ends with `PASS:` (or a `FAIL:` line followed by `$fatal`) and
exactly one line `SB_RESULT {json}` printed before any `$fatal`: vectors, mismatches, the first
mismatch (field, expected, actual), measured and predicted cycles, overflow and saturation counts
against the expected ones, the RTL's accuracy on the 24 images and the parameters the bench was
compiled with. NanoMuck saves it as `sb-result.json` next to the run's other artifacts. The
benches also notice vectors that were generated for other parameters than the ones compiled in.

## Accuracy and what the numbers are

The default 8-bit configuration scores:
float baseline 23 of 24, quantised reference 23 of 24 on this 24-image synthetic set
(4 classes x 6 generated images that training never saw); the one error is a bar read as a slash.
The 4-bit preset happens to score 24 of 24: with 24 images a difference of one image is not
evidence that fewer bits are better. No accuracy claim is made for any other data: these are
generated glyphs, not handwriting. The RTL classifies the same 24 images exactly like the
reference (the bench checks it), and
[generated/reference-report.json](generated/reference-report.json) holds the float and quantised
accuracy, the per-class confusion matrices, the predicted cycles, the model hash and the SHA-256
of every generated file for the parameters last generated.

## Resource estimates (Yosys 0.62, measured once, 2026-11-23)

`synth -flatten` of `mv_accel` (technology-independent gates, from the lab's synthesis
statistics step; each total counts Yosys's one bookkeeping `$scopeinfo` cell): the 8-bit 4-lane
baseline is 6,642 cells (491 flip-flops); one lane 3,115; the 4-bit preset 3,446; the 12-bit
12-lane preset 18,629; weights in a register array 11,112 (the array adds about 1,150 flip-flops:
there is no SRAM macro here). `synth_ice40` maps the baseline to 3,542 cells (2,926 LUT4, 483
flip-flops, 131 carry) and `synth_xilinx -family xc7` to 1,746 cells (203 flip-flops, 4 DSP
blocks); only the baseline was mapped through the product's route, so there are no FPGA figures
for the other presets here (run them in the lab). **These are estimates**: a technology mapping
without placement, routing, timing or vendor tools. The Resources table in the lab records the
exact command, source hashes and version of every run you start.

## Two chip builds, and why the project starts with the small one

The project builds the MAC of stage 1 (`inference_mac`). It is the part that is meant to come out with
every check `passed`.

The whole accelerator (`mv_accel`, baseline preset) went through LibreLane on SKY130A once, on
23 November 2026 with a 25 ns clock. The build was accepted, but **four items were left for review**:

| Item | What it said | Why |
| --- | --- | --- |
| Max slew | 1,473 pins change too slowly | Single cells drive many others over long wires |
| Max capacitance | 1 pin drives too much | The same cause |
| Setup | Met at the typical corners, missed by 3.8 to 4.8 ns at the three slow ones | 25 ns is too short for four products and their sum in one clock |
| Constraints | No timing file of its own | The project has one now |

The standard cells cover 74,733 um2 of a 115,736 um2 core, and the build took about 16 minutes. A
period near 30 ns is the next thing to try: change the period in **Project settings** and after `-period` in
`constraints/inference_mac.sdc`. The record is in
`docs/evidence/inference-lab-accelerator.json` of the repository.

## Limits

- FPGA place and route, timing closure and board bring-up are **not performed**: there is no
  Vivado, Quartus or nextpnr integration, and no bitstream or board result exists.
- Nothing here is tapeout readiness. An ASIC build of the configured SKY130A flow checks the
  build; it is not signoff and not a certified result.
- The model is small, original and trained on generated images: no claim beyond the stated
  24-image set. The weights are never retrained by the lab (`python3 -I -B ref/train.py` only
  checks that training reproduces the committed file).
- Reproducibility: integers only, a mulberry32-style PRNG, no timestamps; the generated files are
  byte-identical on every run and between the managed runtime's Python 3.12 and host Python 3.13.
  Keep LF line endings when you edit or copy the generated files: their hashes are recorded.

## With Vivado

Keep a separate board wrapper supplying a real clock/reset and feature/weight
transport (UART/AXI/etc.). Add this same source to Vivado, set its synthesis top
inside that wrapper, and run the same golden vectors in the supported simulator.
Specify constraints for the **actual board** and check timing before programming.
No board model, XDC or Vivado build is fabricated here. A passing FPGA design can
then be compared with the ASIC RTL/netlist using identical test vectors.

The example's ASIC clock target is 25 ns (40 MHz), editable in the project.
An initial 10 ns physical trial produced GDS but missed setup timing by about
4.36 ns; output generation is not timing closure. Do not assume this unpipelined
multiplier/accumulator meets a fast FPGA clock in SKY130. To increase throughput,
explore pipelining/parallel MACs and reverify latency, arithmetic and physical timing.

Before extending to a real inference engine, agree on tensor/character encoding,
weights/model license, numeric scaling, latency, memory capacity, protocol and
power/area target. See docs/FPGA_TO_ASIC.md in the source repository.
Chip pads/power/shuttle integration and full signoff are separate from this core.
