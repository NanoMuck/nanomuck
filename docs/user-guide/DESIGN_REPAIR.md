# Investigate and improve a design

**Improve design** collects the recorded findings of a project and says, for each one, where to look, what can be changed and how to check the
repair. It reads saved results only. It starts no tool, changes no file and accepts nothing for you.

## Open it

Search (Ctrl+Shift+P) for **Improve design**, or choose it under **Panels** in the menu button. It opens as a tab in the middle, beside the editor.

## Work through a finding

1. **Current design** lists the findings of the latest full runs: those that stop the chip, and those to look at. Type a net, a check or a run into the
   search field to narrow the list.
2. Read the card. Its heading is the finding. Below it stand the steps, each with its button: see the place in the report, change what causes it,
   build again.
3. Press the button of a step. **Inspect this run** opens exactly that run in Run review, with its checks, violations, events, metrics and reports. **Open source
   location** goes to the line, when the finding names one.
4. Change one thing on purpose: the source, a constraint or a setting. Then run the same check again and compare the numbers with the old run. The old
   run stays.

**Previous runs** shows what older runs found. Those cards are for comparison. They do not count as blockers of today.

When a source file or a setting changed since a run, a line says that some results are out of date. A pass from before the change is no new pass.
**Refresh evidence** reads everything again.

## If it stays empty or fails

| What you see | What it means |
| --- | --- |
| *No findings* | No saved run reported a problem. It does not prove that every check was run. **Results** says which ones did |
| *Could not refresh evidence* | The service did not answer. Choose **Refresh evidence**. What you still see is from the last good read |
| A finding you already repaired | The check was not run again since. Run it, then refresh |

## Typical repairs

- **A signal edge is too slow (transition).** Many pins are often a few wires: the finding names them, and **Show the wires** lists each one with its driving
  cell, the number of its inputs and the corner. When the repair after routing (`RUN_POST_GRT_DESIGN_REPAIR`) was off, switch it on first. When it was on, the
  finding says that it did not solve it. When the finding has **Allow more inputs**, press that first
  ([why](../characterization-and-signoff.md#amplifiers-on-the-slowest-path)) and build again. A wire that is still far over its limit then needs fewer inputs:
  split the signal in the source, or put a register in between and work it out one clock step earlier. A plain second copy of a register does not help, because the synthesis joins registers that are equal. A slower clock does not help either.
- **Too much load (capacitance).** Look at the clock tree, the length of the wire and the limit of the cell library.
- **Repair settings with a large value.** `DESIGN_REPAIR_MAX_SLEW_PCT` and `DESIGN_REPAIR_MAX_CAP_PCT` say how far beyond the limit the first repair
  goes; LibreLane takes 20. With 50 this step used 16 GB of memory on a chip with 73,635 nets and had not ended after 11 minutes. Go up in small steps.
  `GRT_DESIGN_REPAIR_MAX_SLEW_PCT` and `GRT_DESIGN_REPAIR_MAX_CAP_PCT` are the same for the repair after routing; LibreLane takes 10. A larger margin is a try and no cure.
- **Clock or reset findings.** Look at the real synchronizer and at how the reset is released. A check of the structure alone does not prove a clock crossing.
  A memory that is written with one clock and read with another needs a FIFO, or it stands still while it is read.
- **A memory block does not fit.** Compare the slot of the target with the full size of the block. A finding from an older, smaller slot may be gone.

Do not loosen a limit to make a warning disappear. A good setup time does not clear an electrical finding.

## Names of runs

A saved run has a readable name: project, kind of run and date. Results, Run review, **History** and the findings show it, and you can search for it in
Problems and Results. The ID of the run stays the name of its folder, and an accepted finding names it.

## Service and tools

**Connection & runtime identity** at the bottom of the panel unfolds the address of the service, its version and the state of the Linux environment.
**Inspect runtime setup** opens the setup. A window that answers and tools that work are two different things: the service can be fine while a chip tool is missing.

After a lost connection during a run request, look into **History** before you start the run again: the service may have received the first one.

For people who run the window from the source code: it looks for the service on port 8765 of this PC. `VITE_NANOMUCKD_HTTP` and `VITE_NANOMUCKD_WS` change that when the window is built.

The other engineering tools: [Characterization and signoff](../characterization-and-signoff.md), [Run review](../WORKSPACE_AND_RUN_REVIEW.md#completed-runs), and
**Cross-probe**, which finds a signal in the source and in the native tools ([Waveforms](WAVEFORMS.md)).
