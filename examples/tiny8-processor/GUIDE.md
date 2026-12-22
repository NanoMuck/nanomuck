# Tiny8 Processor: guided lab

**You learn:** how a processor is made of a counter, a memory, a decoder and an adder, and how to
follow one instruction from the source to the waveform and to the gates.

Commands in **bold** are in the search box: press Ctrl+Shift+P and type the name.

## Before you start

- The text a run prints is in the panel Run output: open **Technical command and log** there.
- For the simulation you need Verilator. The chip build needs LibreLane and the SKY130A process files.
  **Setup readiness** shows what is installed.
- Keep the table "The program" of [README.md](README.md) open beside the waveform.

## File map

- [src/tiny8_cpu.sv](src/tiny8_cpu.sv): the processor: registers and decoder.
- [src/program_rom.sv](src/program_rom.sv): the program.
- [src/gate_alu8.sv](src/gate_alu8.sv): the arithmetic for eight bits.
- [src/full_adder_gate.sv](src/full_adder_gate.sv): the adder for one bit, made of five gates.
- [tb/tiny8_cpu_tb.sv](tb/tiny8_cpu_tb.sv): the testbench. It expects the outputs 9 and 6 and no other.
- [constraints/tiny8_cpu.sdc](constraints/tiny8_cpu.sdc): the timing rules for the chip build.
- [README.md](README.md): the program and all instructions.

## Step-by-step workflow

1. **Simulate.** Search for **Simulate RTL**, or press F5. The output shows `Tiny8 OUT[0] = 9`, then
   `Tiny8 OUT[1] = 6`, and ends with `Tiny8 PASS`.
2. **Follow the program.** Open the waveform. Add `pc`, `instruction`, `accumulator`, `output_data`
   and `output_valid`. At every clock edge one row of the table in the README happens.
3. **Let the tool read the code.** Search for **Characterization & signoff**, open **Digital checks**,
   card **RTL lint**, and press **Run lint**. Expected: no entry. The signal `unused_carry` is left
   open on purpose, and its name says so to the tool.
4. **Change the program, then repair it.** In `src/program_rom.sv` change the first instruction from
   `12'h103` to `12'h104` (`LDI 4`). Work out the first output on paper. Save and simulate. The
   testbench must stop with `first output was 8, expected 9`. Undo the change, save, and simulate
   again. It must pass.
5. **See the structure.** **Design hierarchy** shows the processor, its program memory `rom`, the
   arithmetic `alu`, and the adder of one bit. The design uses this adder eight times; the list shows it once.
6. **Build the layout.** Search for **Build ASIC**. You must see **Build accepted**, and every check
   in the list must say `passed`.
7. **Find the processor in the gates.** **Latest gate schematic** shows the cells of the chip. Choose
   **Browser overview** to see them drawn, and type `dfxtp`, the SKY130 flip-flop, in its search field:
   these cells hold the registers you saw in the waveform.

## Expected observations

| Step | You must see | It shows you that |
| --- | --- | --- |
| 1 | 9, then 6, then `Tiny8 PASS` | the program ran and stopped |
| 2 | `accumulator` goes 3, 8, 9, 2, 6 | every instruction takes one clock |
| 4 | red, then green | a program is part of the specification: whoever changes it must change the expected answer too |
| 6 | every check `passed` | the layout fits the rules and the circuit |

Why can step 4 give 8 and not 9? `LDI 4`, `ADD 5` gives 9, and `XOR 1` turns the last bit: 9 is
`1001`, 8 is `1000`.

**What this teaches about NanoMuck:** one name leads you through all views. Search for
**Cross-probe** to switch it on, then double-click `accumulator` in the waveform: NanoMuck finds it
in the design.

## Parameters and safe experiments

- **A loop.** Write a program that counts 3, 2, 1 with `ADD 255` and `JNZ`, and shows every value.
  Adding 255 to an eight-bit number is the same as taking 1 away. Change the expected outputs in the
  testbench as well; it must pass at the end.
- **A new instruction.** The codes 8 to E are free. Add one that shifts the accumulator by one place.
  Change the decoder, use it in the program, and teach the testbench the new output.

Change one thing at a time, and end with a run that passes.

## Troubleshooting

- **The simulation never ends:** your program has no `HALT` that it can reach. Stop the run, and check
  the jump addresses.
- **`unexpected extra output`:** the program shows more values than the testbench expects.
- **A tool is missing:** **Setup readiness** names it and **Runtime setup** installs it.
- **A check of the build says `review` or `failed`:** open its step in **Inspect ASIC run steps…**.

## Completion checklist and limits

- [ ] You followed all eight rows of the table in the waveform.
- [ ] You saw the testbench fail with the changed program, and pass again after the repair.
- [ ] Lint shows no entry.
- [ ] The build is accepted, and you found flip-flops in the gate schematic.

This is a learning example, **not tapeout-ready certification**. A chip also needs pads, power,
protection, and the checks of the factory or shuttle that makes it.
