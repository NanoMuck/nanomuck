# Workspace regions and historical review

The project workspace has four regions on the MIT-licensed `dockview-react` layout manager:
**Explorer** on the left, the **documents** in the centre (one column, or two after Split
right), the **right panels** (Project overview, Results, RTL to GDS pipeline, ASIC flow, Setup and
health) and the **console** under the documents (Problems & run history, Run output, Terminal).
Every panel has one home region and opens there as a tab. Opening a panel activates its tab and
opens its region if that was collapsed; it never splits the workspace and never closes, hides or
resizes another panel. Dragging a tab reorders tabs and moves a document between the two centre
columns; it never makes a group and never moves a panel to another region (**Move to** in the
panel menu does that). Configuration dialogs remain modal.

Each region has a minimum: Explorer 200 px, right panels 320 px, console 120 px high, a
document column 360 px wide and 240 px high. When the window cannot give every open region
its minimum, the least recently used side region collapses to a 36 px rail of icons and marks;
opening a rail collapses the next least recently used one. At most 5 panes are visible from
1252 px wide, 4 from 892 px, 3 from 608 px and 1 below. **Expand** (Alt+M, or a double-click on a
tab) fills the workspace with one panel and Esc restores it. A tab never shrinks below
96 px; the chevron in a strip lists the tabs that do not fit.

Saved outputs open as preview tabs (in italics): the next preview replaces the previous one
unless it was kept (panel menu, **Keep open**, or Split right). At most 12 documents stay open.
Close panels to hide them; their menu entry or the command palette reopens them. Closing the
native view does not stop its tool; use **Stop session** explicitly. **Pop out (experimental)** in the
panel menu floats a panel in a box inside the window; a separate window waits for a check in the
desktop app.

Layouts are saved per project in local storage under `nanomuck.layout.v2:<project>:<layout>`.
The tiling saved by earlier versions (`nanomuck.tiles.v1`) is not used and not deleted; the first
start says so once. Corrupt layout data falls back to the defaults with a notice; project files are
not changed. Output tabs are restored through recorded job IDs and paths, not copied payloads.
**Reset this layout**, in the menu button under *Layout*, moves every panel back to its default tab order, sizes and
rails; nothing is closed. The source editor still has one active editable file; multiple
source-editor groups are not implemented here.

## Completed runs

**Results library** (the panel **Results**) has one card for each run, the newest first: what it was (for a
circuit the analysis, the circuit and the corner), when it ran, how it ended and its files. The newest run is
open; press an older one to open it. A search or a format shows only the runs with a hit, open. The large
folders of a chip build are folded and named by their timing case. The run selector shows a single run: select
an old run, then Layouts to find GDS/ODB. Opening an output does not rerun tools.
GDS and ODB launch their native viewers through the existing runtime.

**Run review · violations & reports** selects any recorded project run:

- Checks: saved structured build evidence, including passing and missing checks, and the limits of a circuit simulation.
- Violations: KLayout report-database markers, with rule, cell and geometry.
- Events: warning/error messages grouped within each step, with source log links. Messages that this version knows
  stand apart: *events 0 · 47 known* means no normal warning and 47 known lines.
- Metrics: tool-provided per-step snapshots and unit-bearing metric names.
- Reports: saved report paths, including nested target-precheck directories.

**Limits.** A circuit simulation with limits shows them under *checks*: the measured value, what is allowed, and
Passed or Failed. A failed run shows them too. "Not checked" means that the limit belongs to another kind of analysis.
How to write them: [Limits on curves](characterization-and-signoff.md#limits-on-curves).

**Messages from the tools that this version knows.** The chip tools print some lines in good runs too.
Under *events* they stand in a group of their own, each with the reason. A line is in the group only if
its whole text, the step and the tool version are the same as in a run that was recorded and looked at. Where the same
line could also mean a fault, NanoMuck looks into the files of this run first. Anything
else is a normal warning. No check of a build uses this group.

Some tools print one kind of line thousands of times, each with another number or name. Such lines share one entry
with the true number of lines and the first one as the example; the log has them all.

The read-only `/api/v1/jobs/{id}/findings` endpoint scans the run's own directory.
It never changes a run or infers acceptance from a warning string. Intermediate
findings may be repaired in a later step. Metric snapshots are not summed.
Historical ASIC evidence also remains visible in Problems after newer runs, marked
"Earlier build <id>" at info severity, so it never counts as a blocker of the newer build.

Scan coverage is explicit: at most 1,500 report/log/metric files, 2 MB per log,
64 MB per KLayout marker database, and 5,000 distinct events/markers. Unreadable
or truncated files are listed. The UI limits visible event/marker rows to 250
and metric rows to 500 until the search is narrowed. Reports remain linked.
This is not an exhaustive parser for every EDA report format and is not signoff
certification. Missing reports or zero parsed events never imply a clean chip.
