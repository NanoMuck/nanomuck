# FIFO Lab: guided lab

**You learn:** the difference between trying a circuit and proving it. You test a queue, prove its
control block, compare a part with a table, and see one small mistake caught three times.

Commands in **bold** are in the search box: press Ctrl+Shift+P and type the name.

## Before you start

- The text a run prints is in the panel Run output: open **Technical command and log** there.
- For the simulation you need Verilator, and Icarus if you want to run a second simulator. The proofs
  need Yosys. The chip build needs LibreLane and the SKY130A process files. **Setup readiness** shows
  what is installed.
- Do **Counter Lab** first. This one takes its words (clock, reset, testbench) as known.

## File map

- [src/digital_fifo.sv](src/digital_fifo.sv): the top, with the four bytes.
- [src/fifo_ctrl.sv](src/fifo_ctrl.sv): the control block.
- [src/fifo_next.sv](src/fifo_next.sv): the decision, gates only.
- [tb/digital_fifo_tb.sv](tb/digital_fifo_tb.sv): the testbench. Each line is one clock cycle with its
  expected answer.
- [formal/fifo_assert.sv](formal/fifo_assert.sv): the rules for the proof.
- [reference/fifo_level.sv](reference/fifo_level.sv): the decision as a table.
- [constraints/digital_fifo.sdc](constraints/digital_fifo.sdc): the timing rules for the chip build.
- [README.md](README.md): the signals and the three parts.

## Step-by-step workflow

1. **Simulate.** Search for **Simulate RTL**, or press F5. The output has the line
   `PASS: 4-word synchronous FIFO`.
2. **A second opinion.** Open **Design suite**, then **Tools & workflow**, and press
   **Simulate with Icarus**. You get the same PASS line from another simulator.
3. **Look at the waveform.** Add `wr`, `rd`, `din`, `dout` and `level`. Find the byte `99`: it comes
   when the queue is full, and it never comes out.
4. **Let the tool read the code.** Search for **Characterization & signoff**, open **Digital checks**,
   card **RTL lint**, and press **Run lint**. Expected: no entry.
5. **Prove the control block.** Card **Formal checks**, button **Run formal checks**. The report must
   say `passed` with the mode `induction`.
6. **Compare with the table.** Card **Reference equivalence**, button **Run equivalence**. The report
   must say `passed`.
7. **Make one mistake.** In `src/fifo_next.sv` change the line of `take_write` to
   `assign take_write = wr && level != 3'd4;`. Now a write to a full queue is refused even if a byte
   leaves in the same cycle. Save, and run three things again:
   - **Simulate RTL** fails with `the queue holds 3 words, expected 4`.
   - **Run equivalence** fails: one input gives another answer than the table.
   - **Run formal checks** fails and writes a waveform of a case that breaks a rule.
8. **Repair it.** Undo the change, save, and run the same three again. All three must pass.
9. **See the structure.** **Design hierarchy** shows the top, the control block `control` and, inside
   it, `decide`, with their connections.
10. **Build the layout.** Search for **Build ASIC**. You must see **Build accepted**, and every check
    in the list must say `passed`.

## Expected observations

| Step | You must see | It shows you that |
| --- | --- | --- |
| 1, 2 | the PASS line twice | two independent programs agree on 24 clock cycles |
| 5 | passed, by induction | the rules hold for ever, not only in the cycles someone thought of |
| 6 | passed | the decision is right for all 32 inputs |
| 7 | three failures | one mistake, three ways to find it |
| 10 | every check `passed` | the layout fits the rules and the circuit |

**Induction** in one sentence: if the state is good now, it is good after the next clock edge,
whatever comes in; and after a reset it is good. So it is always good.

**What this teaches about NanoMuck:** simulation, proof and comparison are three separate results.
Each keeps its own report, and a green one never stands in for another one that has not run.

## Parameters and safe experiments

- **A rule that is false.** In `formal/fifo_assert.sv` change `level <= 3'd4` in the first `assert` to
  `level <= 3'd3` and run the formal checks. They must fail, because four bytes may wait. Open the
  waveform of the failing case. Then undo the change and run the formal checks again: they must pass.
- **Read and write together.** Add a `cycle` line to the testbench with `wr` and `rd` at 1 while two
  bytes wait. Predict `dout` and the number of bytes first.

Change one thing at a time, and end with a run that passes.

## Troubleshooting

- **The formal checks fail without a change from you:** open the report and the log of the run. Look
  for the first line with `ERROR` or `FAIL`, and compare the files with the template.
- **The testbench stops at a line you added:** `dout` shows the byte of the *last* read. It keeps its
  value when nothing is read.
- **A tool is missing:** **Setup readiness** names it and **Runtime setup** installs it.
- **A check of the build says `review` or `failed`:** open its step in **Inspect ASIC run steps…**.

## Completion checklist and limits

- [ ] The testbench passes on two simulators.
- [ ] The proof and the comparison pass, and you saw all three fail with the mistake of step 7.
- [ ] You can say which rule no proof here covers: that the right byte comes out.
- [ ] The build is accepted.

This is a learning example, **not tapeout-ready certification**. The proof covers the control block
and the four rules in the file, nothing else. A chip also needs pads, power, protection, and the
checks of the factory or shuttle that makes it.
