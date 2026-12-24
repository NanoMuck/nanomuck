# Build experiments and run comparison

**Build experiments** runs one project several times with controlled
setting changes, then compares what the tools actually reported. Example: build
a digital design at 35 %, 45 % and 55 % core utilization and compare timing,
area and DRC/LVS counts.

The workflow reuses the existing **Build ASIC** (LibreLane) and **Run SPICE**
(ngspice) job managers. Each candidate is an ordinary job, so its logs,
artifacts, cancellation and history behave like a manual run. It is an
exploration aid. It is not signoff, and an export is never a tapeout certificate.

## Quick start

1. Create **Build Experiment Lab** from **Examples** (group *AI hardware*),
   or open any project with an `asic` or `analog` section.
2. Save open files. Search (Ctrl+Shift+P) for **Build experiments**.
3. Name the experiment, pick a workflow, tick one to four parameters and enter
   explicit candidate values (for example `35, 45, 55`).
4. Read the preview: every configuration, the exact run count against your run
   limit, the inputs that will be snapshotted, and any errors or warnings.
   No duration is estimated.
5. **Start**. Runs execute one at a time. Switch to *Runs & comparison* to watch
   progress, cancel, open artifacts, compare and export.

## Supported workflows and parameters

Only fields that an adapter actually reads are offered. Bounds come from
`schemas/project.schema.json`.

| Workflow | Parameter | Unit | Consumed as |
| --- | --- | --- | --- |
| Digital ASIC (LibreLane Classic) | `asic.tuning.FP_CORE_UTIL` | % | `FP_CORE_UTIL` in the generated `config.json` |
| | `asic.tuning.PL_TARGET_DENSITY_PCT` | % (55, not 0.55) | `PL_TARGET_DENSITY_PCT` |
| | `asic.tuning.SYNTH_STRATEGY` | enum | `SYNTH_STRATEGY` |
| | `asic.clock.periodNs` | ns | `CLOCK_PERIOD` |
| Analog SPICE (ngspice) | `analog.corner` | tt / ss / ff / sf / fs | the model files of the node in `analog.pdk` |
| | `analog.analysis.stop` | s, V or Hz (SPICE suffixes) | `tran` / `dc` / `ac` stop |
| | `analog.analysis.step` | s or V | `tran` / `dc` step (not AC) |

Applicability is checked against the baseline:

- Core utilization is rejected when the project sets `asic.dieArea`. LibreLane
  then uses `FP_SIZING=absolute` and ignores utilization. Remove the die area in
  **Project settings** first.
- You can write a clock as a period or as a frequency, for example `20, 25 MHz`. The line below
  the field shows what a frequency was understood as.
- The clock period is rejected when the project SDC sets the clock itself. The layout
  and its timing take that number, so every build would get the same clock.
  With `create_clock -period $::env(CLOCK_PERIOD)` the file takes the number of each
  build, and periods can be compared. When it cannot be told whether the file does that
  (another variable, another file), the page says so. Retry, Resume and taking over the settings
  of an older experiment refuse for the same reason.
- Placement density below core utilization is flagged, because global placement
  commonly fails in that case.
- Model corners are offered for every project with `analog.pdk` (SKY130, GF180MCU,
  SG13G2, SG13CMOS5L). On the last three, resistors, capacitors, bipolars and
  diodes stay typical. A corner sweep is
  not Monte Carlo, mismatch or full PVT coverage. Use the existing
  characterization and Monte Carlo workflows for those.

**Mixed signal is not offered.** The PWM-to-analog bridge is example-specific and
needs manual stage ordering. Run its digital and analog sections as separate
experiments.

The run count is the Cartesian product of the candidate values, plus one
baseline run unless a candidate already equals the baseline. For a Tiny Tapeout or
wafer.space project a value that the project does not set comes from the round (for
example placement density 60 %). The field names it, and a run with that value is left
out, because it is the baseline. The default limit
is 8 and the hard maximum is 64. Values are validated individually, and every
candidate descriptor is validated by the project schema before anything runs.

## Isolation and reproducibility

- **The working project is never edited between candidates.** Each candidate is
  an in-memory descriptor: the recorded baseline plus that candidate's settings.
- **Digital inputs are snapshotted** at experiment start into
  `.wafersmith/experiments/<id>/inputs/`. These are exactly the files LibreLane
  would copy: sources, resolved `` `include `` files, include-directory headers,
  `design.dependencies` and the SDC. Every file is SHA-256 hashed. Before each
  candidate the snapshot is re-hashed; a modified or missing file fails that
  candidate without running it. Edits to your working sources after start do
  not reach candidates.
- **Analog inputs are verified in place.** The declared schematic, netlist and
  descriptor inputs are hashed at start and checked before each candidate. A
  change fails the remaining candidates instead of mixing results. Local
  symbols and `.include` files outside those declarations are not covered.
- **Referenced, not copied:** the PDK (root, name and `nodeinfo.json`
  commit/reference when present) and the tool installation (version string).
  A runtime upgrade mid-experiment is not detected beyond those strings.
- Candidate jobs are stored at the normal `.wafersmith/runs/<job-id>/` depth.
  Nesting them would exceed Windows path limits on systems without long-path
  support. Each job carries `experiment: {experimentId, candidateId}`.
- The manifest `.wafersmith/experiments/<id>/experiment.json`
  (`kind: wafersmith.experiment`, `schemaVersion: 1`) records the baseline
  descriptor and hash, candidate settings and descriptor hashes,
  generated-config hashes, input hashes, tool/PDK versions, job IDs, attempts,
  timestamps, status, errors, measurements, notes and limitations.

## Execution, cancellation and restart

- Runs are sequential across all experiments, to avoid exhausting WSL memory.
  If another run of the same tool is active (for example a manual Build ASIC),
  the experiment waits.
- **Cancel experiment** cancels the running job and marks queued candidates
  *cancelled before start*. **Cancel run** acts on one candidate.
- While running, the daemon writes `owner.json` (pid and token). A second
  NanoMuck daemon opening the same project shows the experiment read-only.
- After a crash or restart, a candidate whose job record is terminal is adopted
  from that record. A candidate still marked running becomes **interrupted:
  outcome unknown**, and never-started candidates stay **pending**. Nothing
  reruns automatically. **Resume** starts pending candidates; **Retry** creates
  a new job for a failed, cancelled or interrupted candidate, keeping the
  attempt history.
- While an experiment is running, **Project settings** refuses changes,
  as it does for other active runs.

## Reading the comparison

Each row is a candidate. Four evidence columns are deliberately kept apart:

| Column | Meaning |
| --- | --- |
| Process | The tool exited successfully (ASIC: exit 0 *and* a final GDS). |
| Artifacts | Key outputs written (GDS, ODB, netlists, metrics, reports, waveforms). |
| Timing | Setup and hold worst slack both ≥ 0 at the flow's own STA corners. Negative slack is *Violated*. When no path was timed it is *Unavailable*, and the slack columns stay empty. Not full PVT/signoff timing. |
| Verification evidence | LibreLane-reported routing/Magic/KLayout DRC and LVS counts. Not foundry-qualified signoff. |

Digital metric columns come from LibreLane `final/metrics.json`: setup/hold
worst slack and TNS (ns), standard-cell and core area (µm²), standard-cell count
(excluding fill/tap), placed utilization (%, converted from a fraction), routed
wirelength (µm), DRC/LVS/antenna counts, max-slew/max-cap violation counts and
an estimated total power (W, default activity). Analog columns are the measurements you configure: final,
minimum, maximum or mean of an exported signal, with unit V or A (V/V for AC
magnitude).

Hover a header or cell to see its origin (file and key or column). A missing
value shows **unavailable** and is never treated as zero. Deltas are arithmetic
differences from the baseline run. No winner is inferred, because "better"
depends on your objective.

Select a row to see the candidate's settings, hashes, attempts and evidence
details. From there you can open its `config.json`, reports, netlists,
waveforms and layout preview in IDE output tabs, open GDS/ODB in the embedded
native KLayout/OpenROAD session, or show its log.

## Promoting a candidate

Choose a succeeded candidate, then **Use in project…** at the top of the run.
The daemon shows:

- each experiment parameter's current value next to the proposed value;
- descriptor sections changed since the experiment baseline (those are
  preserved, because only experiment parameters are applied);
- design inputs changed since the snapshot (the candidate's results then
  describe the snapshot, not your current sources);
- blockers: a running experiment or project run, a non-succeeded candidate, or
  no change to apply.

Applying requires the confirmation checkbox. The IDE first applies the same
safeguards as Project settings (saved editor, no running native session).
The daemon then checks the reviewed descriptor still matches the file on disk
(stale-state rejection), validates the schema and writes atomically. Sources,
native schematics and layouts, and unrelated settings are never touched. Earlier
outputs remain historical, so rerun the build for current evidence.

## Export

**Export JSON + CSV** writes `experiment-exports/<id>/experiment.json` (the full
manifest, comparison rows, limitations, `readyForTapeout: false` and an explicit
"not a tapeout certificate" statement) and `comparison.csv`. The CSV has one row
per candidate and metric, with value, unit, baseline value, delta, origin,
status, settings and hashes. Unavailable values are empty cells, never 0.

## HTTP API

All routes take the project's `descriptorPath`. They are under `/api/v1/experiments`:
`GET /catalogue`, `POST /preview`, `POST /` (create and start), `GET /`, `GET /{id}`,
`POST /{id}/cancel`, `POST /{id}/resume`, `POST /{id}/candidates/{cid}/cancel`,
`POST /{id}/candidates/{cid}/retry`, `GET /{id}/promotion?candidateId=`,
`POST /{id}/promote` (`expectedDescriptor`, `confirm: true`) and `POST /{id}/export`.

## Verification status

Automated tests (`tests/daemon/test_experiments.py`,
`app/src/components/ExperimentsPanel.test.tsx`) use deterministic test-double
runtimes. They verify orchestration, isolation, provenance, cancellation,
restart reconciliation, stale promotion and UI states. They are not evidence
that any EDA tool ran. See the change report for the real-tool smoke run
performed when this feature was added.
