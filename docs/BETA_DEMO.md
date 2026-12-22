# Beta demo: a failed run, the report that shows why, and the layout that worked

A short sequence to record or to show in person (about three minutes):
**open Counter → inspect a failed run → jump to the timing report → open the successful GDSII.**

It uses real builds of the Counter on SKY130A. Nothing in the recording runs a tool: the failed run
and the good one were built beforehand and are only read.

## Before you record (once, about five minutes of builds)

You need the Counter project with two finished builds: one that passes and, later, one that fails
on purpose. Both are real LibreLane builds.

1. Start NanoMuck. Open **Setup readiness** (the banner, the runtime item of the status bar in an open
   project, or the command palette, `Ctrl+Shift+P`) and check that app, service, runtime, tools and process kit read
   *Ready*. If one does not, fix it first; the demo needs the runtime.
2. Create the project: on the start screen choose the template **Counter** and a name, keep the folder that is filled
   in or choose another one, then **Create project**.
3. The build that passes: open **RTL to GDS pipeline** (command palette) and choose **Run RTL to GDS**
   (under **Run options** once the panel has a run to show). It simulates, then builds (about a minute). It ends accepted, with every check passed; that is the run whose layout you
   open at the end.
4. The build that fails: open `constraints/counter.sdc` in the Explorer and change
   `create_clock -name clk -period 10 [get_ports clk]` to `-period 1` and save (`Ctrl+S`). In
   **Project settings** (the project switcher in the top bar) set the clock period to 1 ns as well, so the settings and the constraints
   agree. Then **Run RTL to GDS** in the pipeline panel again (about two minutes). It fails in
   *Timing & power analysis*. Do not "fix" it.

Close NanoMuck and open it again if you like: both runs are saved and nothing below reruns them.

## The sequence

1. **Open Counter.** Menu button → **File** → **Open project…**, choose the Counter's project file. The overview says the
   latest ASIC build failed.
2. **Inspect the failed run.** Press `Ctrl+Shift+M` (Problems). The newest build has an error row,
   *LibreLane exited with code 2*. Say what it does not tell you: it names no step. Click **Open
   evidence** on that row.
   (Another way in: *Run review · violations & reports* in the command palette, choose the failed run, and click
   **Open evidence** next to *Setup timing* in the **Findings** list. A third: in the RTL to GDS
   pipeline panel, the *Timing & power analysis* stage that failed has the same button.)
3. **Jump to the timing report.** A `max.rpt` tab opens. Point at, from the top:
   * **Saved run** and *No tool is running and nothing was started*: this reads the files of that run;
   * **Failing stage**: *Timing & power analysis · Setup timing (step Checker.SetupViolations)*;
   * **LibreLane says**: *Setup violations found in the following corners:* and the corner list, in
     LibreLane's own words;
   * **Clock constraint**: `create_clock -name clk -period 1 [get_ports clk]`, the line the run was built with;
   * the status line, *Highlighted line N of max.rpt*, and the amber line in the report: the
     `slack (VIOLATED)` line whose number is the worst setup slack this build recorded (on the recorded
     Counter run, `-2.787961` at line 43 of the `max_ss_100C_1v60` report; your numbers will differ a little).
   Then click **Open evidence for Hold timing** in the header: the hold report opens at its own line.
   Say the limit out loud: the highlighted line is where OpenROAD reports the violation; why the
   design has it is for you to read.
4. **Open the successful GDSII.** The **RTL to GDS pipeline** panel. In the **Run** list choose the
   earlier run, the one that succeeded. Click **View layout**: the real layout opens in the viewer
   with the process's own layer names (for example `met1.drawing`). A green build is build
   acceptance, not foundry acceptance; the third card, *External fabrication acceptance*, says it is not established.

## If it does not look like this

* **The report opens at the top with *Opened the report; the exact line could not be identified
  reliably.*** The tool's output named no line that matches what it recorded; that is the honest
  answer, not an error. The header says why.
* **The layout viewer is small.** In a narrow place its layer list folds into a **Layers** button in the tab strip,
  and a viewer that cannot get its minimum size opens expanded (Esc restores). `Ctrl+M` expands it.
* **The pipeline panel shows the newest run.** To open an earlier run, such as the one that succeeded before the failure, choose it in the
  *Run* list of the panel; the list appears once the runs have loaded.
* **There is no Open evidence on a row.** Only build findings of a run have it. A passing build with
  nothing to review has none.
* **A notice says the build is still running.** Evidence is for finished builds.

## What was checked

* The last three steps of the sequence, on a trimmed copy of a real failed Counter build (1 ns clock),
  after stopping and starting the service: `app/e2e/open-evidence.spec.ts` (Run review, Problems from the
  keyboard, the pipeline panel, the highlighted line, the *not identified* sentence, and that no job,
  process or file of the saved runs changed).
* The preparation, through the product's own API, by `scripts/verify_rtl_to_gds.py` (the 1 ns failure).
* **Not checked:** this click path from an installed beta, on a clean machine, or by anyone but the
  developer's own PC. The paths were updated from the source for the redesigned window of 0.5.0-beta.2
  and not tried in its desktop window. Record it once yourself before you rely on the wording of a step.
