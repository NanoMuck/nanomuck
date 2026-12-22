# Portable inference MAC: guided lab

**You learn:** what a chip for neural networks calculates, how many bits it needs, and how to prove
that the circuit gives exactly the numbers of a reference program.

Commands in **bold** are in the search box: press Ctrl+Shift+P and type the name.

## Before you start

- The text a run prints is in the panel Run output: open **Technical command and log** there.
- Every simulation here needs Verilator. **Do not use Icarus for this sample**: it cannot read the
  lists of numbers in [generated/vectors.svh](generated/vectors.svh), and a try leaves a red entry
  until you simulate with Verilator again.
- The lab runs two Python scripts of the project in the managed Linux environment. A script runs with
  your rights, so read [ref/gen_vectors.py](ref/gen_vectors.py) before you start it for the first time.
- The chip build needs LibreLane and the SKY130A process files. **Setup readiness** shows what is
  installed.

## File map

Stage 1, one multiply-accumulate unit:

- [src/inference_mac.sv](src/inference_mac.sv): the unit. Signed 8 by 8 bits, a sum of 24 bits.
- [tb/inference_mac_tb.sv](tb/inference_mac_tb.sv): its testbench.
- [constraints/inference_mac.sdc](constraints/inference_mac.sdc): the timing rules for the chip build.

Stages 2 and 3, the circuits with settings:

- [src/sb_params.svh](src/sb_params.svh): the settings and their defaults. Wrong values stop the run.
- [src/sb_requant.sv](src/sb_requant.sv): shortens a long sum to a short number (shift, round, clamp).
- [src/qmac.sv](src/qmac.sv): stage 2, the unit with a choice of bits, rounding and clamping.
- [src/mv_accel.sv](src/mv_accel.sv): stage 3, the accelerator with several lanes.
- [tb/qmac_tb.sv](tb/qmac_tb.sv) and [tb/mv_accel_tb.sv](tb/mv_accel_tb.sv): the testbenches. They play
  the recorded inputs and compare every bit.

The reference program and the model:

- [ref/qref.py](ref/qref.py): the same arithmetic in Python, whole numbers only.
- [ref/gen_vectors.py](ref/gen_vectors.py): writes the four generated files for the present settings.
- [ref/train.py](ref/train.py): how the model was trained. Normally it only checks that training gives
  the same file again.
- [model/weights.json](model/weights.json): the trained weights, 4 rows of 36.

Written by the reference program. Do not edit them by hand, except in the exercise below:

- [generated/vectors.svh](generated/vectors.svh): inputs and expected results.
- [generated/weights.svh](generated/weights.svh): the weights with the chosen number of bits.
- [generated/expected_counts.svh](generated/expected_counts.svh): how often the sum or the output must
  go over its limit.
- [generated/reference-report.json](generated/reference-report.json): settings, accuracy, cycles.

Lab and notes:

- [ai/inference-lab.json](ai/inference-lab.json): what the lab window offers.
- [README.md](README.md): the arithmetic, the results and the limits.

## Step-by-step workflow

Stage 1, the unit alone:

1. **Simulate.** Search for **Simulate RTL**, or press F5. The output has the line
   `PASS: portable signed MAC golden vectors, gaps, reset and latency`.
2. **Look at the waveform.** Add `feature`, `weight`, `first`, `last`, `result` and `result_valid`.
   `first` starts a new sum, `last` shows the finished one.
3. **Let the tool read the code.** Search for **Characterization & signoff**, open **Digital checks**,
   card **RTL lint**, and press **Run lint**. Expected: no entry.
4. **Build the layout of this unit.** Search for **Build ASIC**. You must see **Build accepted**, and
   every check in the list must say `passed`.

Stages 2 and 3, the lab:

5. **Open the lab.** Search for **Quantised inference lab**. Choose the stage with the accelerator and
   the preset "Baseline: 8-bit, 4 lanes", and press **Apply to project**. This writes the settings, the
   top module and the testbench into the project file, and nothing else.
6. **Let the reference calculate.** Press **Generate**, read the question, and press
   **Run the script**. Python writes the inputs and the results it expects. The lab asks only once, as
   long as its panel stays open.
7. **Compare.** Press **Simulate** in the lab. You must see
   `PASS: accelerator matches the reference on 44 vectors (24 images)`, 0 mismatches, and 37 cycles for
   one picture.
8. **Change one setting.** Predict first: with 6 lanes one picture should take 25 cycles. Set the lanes
   to 6, then **Apply to project**, **Generate**, **Simulate**. It must pass, with
   25 cycles.
9. **Compare sizes.** Step 3 of the lab estimates the number of cells for three targets. More lanes
   are faster and larger.
10. **Go back.** Choose stage 1 in the lab and press **Apply to project**, then simulate once more. The
    project builds and simulates the unit alone again.

## Expected observations

| Stage | You must see | It shows you that |
| --- | --- | --- |
| 1 | the PASS line of step 1 | sums of signed numbers, pauses and reset are right |
| 2 | `PASS: quantised MAC matches the reference on 26 streams (267 terms)` | rounding and clamping are right, also at the limits |
| 3 | 0 mismatches, 37 cycles | the circuit gives every bit that the reference gives |
| 3 | 23 of 24 pictures right, as in the reference | eight bits are enough for this small task |

The number of cycles follows a formula: rows times (columns divided by lanes), plus 1. So 145 with 1
lane, 73 with 2, 49 with 3, 37 with 4, 25 with 6, 17 with 9 and 13 with 12.

**What this teaches about NanoMuck:** the lab keeps three things together: the settings, the
reference made for them, and the simulation. If one of them changes, the older results are marked as
out of date, and you see at once what has to run again.

## Parameters and safe experiments

| Setting | Values | Meaning |
| --- | --- | --- |
| `SB_DATA_BITS` | 4 to 12 | Bits of every input and weight |
| `SB_ACC_BITS` | 12 to 32 | Bits of the running sum |
| `SB_LANES` | 1, 2, 3, 4, 6, 9, 12 | Products in one clock |
| `SB_SHIFT`, `SB_OUT_BITS` | 0 to 16, 4 to 12 | How the sum is shortened |
| `SB_ROUND` | 0, 1, 2 | Cut off, round half up, round half to even |
| `SB_SAT` | 0, 1 | Over the limit: start again from the other end, or stay at the limit |
| `SB_WEIGHT_MEM` | 0, 1 | Weights fixed in the gates, or loaded into registers |

These exercises need the accelerator: apply it as in step 5, then generate and simulate as in steps 6
and 7. At the end do step 10, so that the project is back at stage 1.

- **A sum that is too short.** Use the preset "Saturation stress". The sum goes over its limit on
  purpose; the counters show how often, and the accuracy falls. The run still passes, because the
  reference expects the same.
- **A wrong expected number.** In `generated/vectors.svh` change one number in the list
  `SB_EXP_OUT`, save, and press F5. The run must fail and name the first difference. Then press
  **Generate** and then **Simulate** in the lab: the file is written again and the run
  passes. (The unit of stage 1 does not read this list: with it, the run would pass either way.)
- **The large chip.** With the baseline preset applied, **Build ASIC** builds the whole accelerator. It
  takes much longer. Expect items marked `review` (slow edges, one heavy load, timing at the slow
  corners); the README says why. To end with a clean result, do step 10 and run **Build ASIC** for the
  unit of stage 1 again.

Change one thing at a time, and end with a run that passes.

## Troubleshooting

- **`SB_LANES (5) must divide SB_COLS (36)`** or another message with a range: this combination is not
  possible. The lab, the reference and the circuit all refuse it.
- **`vectors.svh was generated for other parameters`:** the settings changed after the last
  **Generate**. Generate again, then simulate.
- **`weights.svh was generated for SB_DATA_BITS=8`:** the same cause, for the weights.
- **`localparam must have a value`:** this run used Icarus. Press F5 to simulate with Verilator.
- **The script cannot run:** the managed Linux environment has no `python3`, or the script took too
  long. `python3 -I -B ref/gen_vectors.py` in **New terminal** does the same.
- **The testbench reports mismatches you did not plan:** read the first one. It names the vector, the
  field, the expected and the real value. Never change the expected value to make the run pass.

## Completion checklist and limits

- [ ] Stage 1 passes, lint shows no entry, and the layout of the unit is accepted.
- [ ] The accelerator gives 0 mismatches and the number of cycles you predicted.
- [ ] You saw the testbench fail with a wrong number, and pass again after **Generate**.
- [ ] The project is back at stage 1.

The model is tiny and was trained on generated pictures; nothing is claimed about other pictures. The
numbers of cells for FPGAs are estimates without placing and routing.

This is a learning example, **not tapeout-ready certification**. A chip also needs pads, power,
protection, and the checks of the factory or shuttle that makes it.
