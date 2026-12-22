# Build Experiment Lab: guided lab

**You learn:** how to change one build setting, run the variants, and decide by numbers and not by
feeling.

Commands in **bold** are in the search box: press Ctrl+Shift+P and type the name.

## Before you start

- The text a run prints is in the panel Run output: open **Technical command and log** there.
- For the simulation you need Verilator. Every variant is a full chip build with LibreLane on the
  SKY130A process. **Setup readiness** shows what is installed.
- Step 5 starts three full builds, one after the other. Start it when the computer may work for a
  while, and leave it alone meanwhile: other heavy programs make a build slower or let it run out of
  memory.

## File map

- [src/dot2_mac.sv](src/dot2_mac.sv): the circuit.
- [tb/dot2_mac_tb.sv](tb/dot2_mac_tb.sv): the testbench.
- [constraints/dot2_mac.sdc](constraints/dot2_mac.sdc): the timing rules for the chip build.
- [README.md](README.md): the settings, and the measured numbers.

## Step-by-step workflow

1. **Simulate.** Search for **Simulate RTL**, or press F5. The output has the line
   `PASS dot2_mac accumulated 16226`.
2. **Look at the stages.** Add `valid`, `acc_valid` and `acc` to the waveform. The result of an input
   comes three clock edges later.
3. **Let the tool read the code.** Search for **Characterization & signoff**, open **Digital checks**,
   card **RTL lint**, and press **Run lint**. Expected: no entry.
4. **Build once.** Search for **Build ASIC**. You must see **Build accepted**, and every check in the
   list must say `passed`. Note the setup slack.
5. **Compare.** Search for **Build experiments…**. Give it a name and choose
   **Digital ASIC · LibreLane Classic**. Tick **Core utilization** and enter `35, 55`. The preview
   shows three runs: your project at 45 % and the two new values. Press **Start 3 runs**.
6. **Read the table.** Open **Runs & comparison**. Compare the core area, the packing, the setup slack
   and the design-rule errors.
7. **Decide.** Choose the variant you would take and say why, in one sentence with two numbers.
   **Review promotion…** shows what would change in the project. Confirm it, or leave the project as
   it is. After a change run **Build ASIC** again: the project then has a result of its own.

## Expected observations

| Step | You must see | It shows you that |
| --- | --- | --- |
| 1 | the PASS line | the sum of eight products is right, and clear works |
| 4 | every check `passed` | the settings of the project are a good starting point |
| 6 | three rows, different areas | packing changes the area |
| 6 | setup slack that hardly moves | packing is not the way to a faster circuit |

**What this teaches about NanoMuck:** an experiment never touches your project. Every variant runs
on a copy with its own settings, log and result, and only **Review promotion…** writes something back.

## Parameters and safe experiments

- **The clock.** Run a second experiment with **Clock period** and the values `12, 20`. The timing file
  takes the period from the project, so the variants really use it. A variant that is too slow is
  marked as violated. That is a result, not a fault of the experiment.
- **The strategy.** Compare `AREA 0` with `DELAY 2`: number of cells against slack.
- **Break the circuit, then repair it.** In `src/dot2_mac.sv` change `+ (2*WIDTH+1)'(a1_q * b1_q)` to
  `- (2*WIDTH+1)'(a1_q * b1_q)`, save and simulate. The testbench must stop with
  `acc is -16568, expected 16226`. Undo the change, save, and simulate again. It must pass.

## Troubleshooting

- **The experiment warns that the timing file has a fixed period:** someone wrote a number after
  `-period`. Put `$::env(CLOCK_PERIOD)` back, as in the template.
- **One variant fails:** its row stays in the table with its log. Very tight layouts can fail while the
  cells are placed or connected. Choose a lower utilization.
- **The build stops without a clear message:** the computer may have run out of memory. Close other
  programs and start again.
- **A check of the build says `review` or `failed`:** open its step in **Inspect ASIC run steps…**.

## Completion checklist and limits

- [ ] The simulation passes and lint shows no entry.
- [ ] The build of the project is accepted.
- [ ] You compared three variants and chose one with two numbers as the reason.
- [ ] You can say why an accepted layout may still be too slow.

This is a learning example, **not tapeout-ready certification**. A chip also needs pads, power,
protection, and the checks of the factory or shuttle that makes it.
