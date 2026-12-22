# Open evidence: from a failed build to the report that shows why

When a build fails, the question is *where*. **Open evidence** answers it in one click: from a
finding in **Problems**, **Run review** or the **RTL to GDS pipeline**, it opens the report of that
exact saved run in the viewer you already know, at the line the tool's output names, under a short
header that says what failed.

It is for a finished ASIC build (LibreLane). It works on a run from last week as well as on the one
that just ended, and after you restarted NanoMuck.

## How to use it

1. Finish (or reopen) a build that did not pass.
2. Click **Open evidence** on the finding:
   * **Problems** (`Ctrl+Shift+M`): every build finding of a run has the action on its row. A build
     that failed before it was judged is listed as *LibreLane exited with code 2*; the action opens
     the step that did not finish.
   * **Run review** (command palette, *Run review · violations & reports*; the **Review** view of Results): choose the run, and the
     **Findings** list at the top has one action per finding.
   * **RTL to GDS pipeline** (command palette, *RTL to GDS pipeline*): the stage that failed has the
     action next to *Inspect steps*.
3. A tab opens with the report. Keyboard users land on the header (it is a named region); the
   action is an ordinary button.

If the run had more than one failed finding (the Counter with a 1 ns clock fails both setup and
hold), the header offers the others: *Open evidence for Hold timing*.

## What the header says

| Row | What it is |
| --- | --- |
| **Saved run** | The run's readable name and id, and that this is read from the files the build wrote: no tool is running and nothing was started. |
| **Failing stage** | The pipeline stage, the finding and LibreLane's own step, for example *Timing & power analysis · Setup timing (step Checker.SetupViolations)*. |
| **LibreLane says** | The tool's own words for that step, copied from the run's `flow.log` and bounded to 1,200 characters. For a build check the words are the check's own detail, and the row reads *NanoMuck build check says*. When the tool wrote nothing the row says so (in the recorded Counter run LibreLane's `flow.log` has no message for the failed hold check). A build that stopped before any step ran has nothing of LibreLane's to quote: the row then reads *NanoMuck build record says* and gives the build's own error. When a tool stopped with an error, the row shows that error; the most common ones are in plain words, and the row then reads *NanoMuck says*. |
| **Clock constraint** | The `create_clock` line of the constraints file this run was built with, and the period. If the run has no constraints file, the clock period of its configuration. If neither was recorded: *Clock constraint: not recorded*. Shown for timing findings. |
| **What to try** | The same suggestion the pipeline panel gives for that check. For a failed finding it is in view at once; for one to review it opens with the report's place. |
| **Open rtl/bright.v, line 4** | A button, when the error of the tool names a file of your project. |
| **The line** | *Highlighted line 43 of max.rpt.* and why that line, or *Opened the report; the exact line could not be identified reliably.* |
| **Report** | Where the report is in the run (step folder, corner folder, file) and the tool that wrote it, for example `55-openroad-stapostpnr/max_ss_100C_1v60/max.rpt (OpenROAD)`. |

## What it never does

* It **never runs anything**: no job, no tool, no process. It reads files the build already wrote
  and answers with where to look.
* It **never writes**: not to the run, not to the project, not to the settings.
* It **never guesses a line**. A line is highlighted only when the tool's own output ties it to the
  finding (next section). Otherwise the report opens at the top and the header says so.
* It **never leaves the run**. The report must be a regular file inside that run's own folder
  (`.wafersmith/runs/<run>/design/runs/<run>`); a symbolic link or a junction on the way is
  refused, and no path comes from the request. A report larger than 8 MB is searched only at its
  start (and says so); the viewer itself shows files up to 64 MB.
* It does **not** turn a failure into a diagnosis. The highlighted line is where the tool says the
  violation is. Why the design has it is yours to read.

## How the line is found

There are three rules, and nothing else is ever highlighted.

1. **A slack line of a timing report.** For a setup or hold failure the run's STA step
   (`openroad-stapostpnr`) wrote one folder per corner, each with `max.rpt` (setup) and `min.rpt`
   (hold), and recorded the worst slack of every corner in its `state_out.json`. The corner is the
   worst recorded one among the corners the tool named in its message, else among the corners the
   build judges (`*tt*` for setup), else the worst of all; only corners whose report exists are
   considered. In that report the line is the `slack (VIOLATED)` line whose value **equals the
   slack the STA step recorded for that corner**. If two lines have that value, the first is used
   and the header says so; if none has, no line is named.
2. **LibreLane's own message line.** When the report that opens is the run's `flow.log` (no report
   of the finding was saved), the line is the first line LibreLane wrote under its
   `Running '<step>' at …` line for the step that failed.
3. **The error of the tool itself.** When neither rule names a line, the report and the logs of the
   failed step are searched for a line that says the tool's error, for
   example `rtl/bright.v:4: ERROR: …` or `[ERROR GRT-0116] …`. A tool stops at an error, so the
   last one counts; the linter goes on, so its first error counts.

Every other report, for example the DRC or LVS report of a failed physical check, opens at the top
with the sentence above. Lines are numbered the way the viewer numbers them (`\r\n`, `\n` and a lone
`\r` all end a line).

### The real example

The Counter with its clock set to 1 ns, built on SKY130A with LibreLane 3.0.14. The build ends with
`LibreLane exited with code 2`; nothing was recorded as a check. Opening evidence on that finding:

* stage *Timing & power analysis*, step `Checker.SetupViolations`, LibreLane says *Setup violations
  found in the following corners:* and lists six corners (`max_ff_n40C_1v95`, `max_ss_100C_1v60`, …);
* report `55-openroad-stapostpnr/max_ss_100C_1v60/max.rpt`, line 43:
  `-2.787961   slack (VIOLATED)`, the worst recorded setup slack;
* clock constraint `create_clock -name clk -period 1 [get_ports clk]`, line 7 of the constraints file
  staged for that run.

LibreLane lists in `flow.log` the corners it warns about; the corners that actually fail the build are
named only on the console when it quits (here the three `tt` corners for setup, and every corner for
hold). NanoMuck does not parse the console text, so the message and the report it opens can
differ from the corner the policy judges. The worst corner is the one a designer reads first, and the
run's summary table (`summary.rpt` of the same step) shows every corner.

## Where the information comes from

| What | Read from |
| --- | --- |
| Which findings exist | The run's recorded build checks (`job.json`) and its step folders (a step that has no `state_out.json` in a failed build did not finish) |
| The tool's message | `flow.log`, under the step's `Running` line |
| The report | The step that produced the result (for timing: the STA step's per-corner reports), else the failing step's own report or log, else `flow.log` |
| The clock | `design/config.json` of the run and the constraints file it names (a copy staged when the build started, so a later edit of your project's file does not change it) |

## Limits of this release

* ASIC builds that LibreLane ran. Other kinds of run have their own *Outputs*; they have no evidence view.
* A line is named for setup and hold timing failures and for the run's `flow.log`. Other findings
  open their report without a line.
* A run whose step folders or `flow.log` were removed still lists its finding; the header says that
  no saved report belongs to it.
* `flow.log` is searched up to 8 MB. If the failing step is further on, the header says so instead of
  claiming the tool wrote nothing.
* Evidence tabs are not restored when the app restarts: click the action again.
* This is not signoff and not a statement about fabrication. A build that passes its checks has no
  finding to open evidence for; review items of a passing build do have one.

## For tools

`GET /api/v1/jobs/{run}/evidence?check=<id>` or `?step=<step directory>` (neither: the first
finding). Read only; answers `{readOnly: true, runId, stage, stageLabel, step, tool, message,
report: {path, step, bytes, exists, …}, line: {number, text, confidence: "exact" | "none", how,
reason}, constraint: {kind: "clock", source: "sdc" | "config", file, line, text, periodNs} | null, …}`.
`409` while the build still runs, `404` when the run has no such finding (a passing build has none),
`422` for a selector that is not a name, `500` when the run's files cannot be read. The same findings are listed under `findings` in `GET /api/v1/jobs/{run}/findings`.
