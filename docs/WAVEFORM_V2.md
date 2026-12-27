# Waveform viewer v2: specification

Status: revision 2 (2026-11-24), proposal for owner approval, written on branch `feature/waveform-v2` (from `release/windows-beta`) and revised after three independent reviews (the review log is at the end). No product code is changed by this document. It is the document the implementers build from; it answers the owner's note of 2026-11-24 ("our waveform window lacks soo many features you need too add those as well") and sits beside `docs/UI_DESIGN_V2.md` (branch `feature/ui-redesign`), where viewers become documents in the centre region. This track owns the viewer's internals; the shell owns the document frame.

Evidence behind every number below was measured on the build PC and is summarised in section 6 and appendix A. The raw reports (code map, feature benchmark, data report, 40 fixtures, generators) live outside the repository in `C:/sbw/wave-design/`; milestone W0 copies the fixtures and generators into the repository so the tests do not depend on that folder. Figures marked "reviewer" come from the three reviews of revision 1 and were not re-run by the author; W2 and W8 confirm them.

## Owner's summary

Read this and section 9.2; the rest is reference for the implementers.

- **What it is.** One waveform engine and two viewers (digital VCD, analog CSV) replace today's two small ones: 74 features in v2.0 (T1), 48 planned for v2.1, 24 later or never. Three independent reviews found 4 blockers and 23 major problems; all are merged (review log at the end).
- **What changed after review.** The analog features you named are in v2.0: expression traces (core) and FFT (late, first to cut). So are level crossings, enum and state names, undo and a measure-across-runs table. Large traces get flow control, one memory budget and a model cache. Measurement definitions (phase margin, levels) are fixed and printed with each number. The wheel scrolls the rows and Ctrl+wheel zooms.
- **Cost and shape.** About 300 agent-hours (242-396) in 14 milestones, up from 202. With four agents at once about 135-145 hours elapse, and the new digital viewer reaches your tile (Beta N+1) after about 70 of them. The cut line in 8.1 says what slips first.
- **What needs you.** Q1 (scope and cost), Q16 (math traces, FFT, enum names: about 35 h), Q18 (may agents record real Icarus and ngspice runs on a private profile, and may the shipped testbenches print `$time` on failure). The other questions have defaults.
- **Not done here.** Nothing was built. The figures marked "reviewer" and every budget are confirmed in W2 and W8; the installed Tauri window is not measured yet.

## Decisions at a glance

| # | Decision | Why (evidence) |
|---|---|---|
| D1 | One engine, two renderers: digital rows (VCD) and analog lanes (CSV) share the worker, store, viewport, cursors, markers, persistence, export, commands and accessibility layer. | Both viewers lack the same things (zoom and pan, cursors, export, saved view, keyboard); duplicating them doubles the work. |
| D2 | Parse in a Web Worker. Default route: the main thread fetches (it has the token transport and a CSP that works), coalesces reads into chunks of at most 1 MiB, spends an 8 MiB credit window (the worker acknowledges each chunk) and transfers them; a user cancel terminates the worker. A worker-side fetch replaces this route if the W2 spike finds it within 10 % on speed and clean under the production CSP. The service only serves bytes; `?view=true` compaction leaves the viewer path. | Streaming parser: 1.03 s for 10 M changes (186 MB), 11.3 s for the 2.39 GB trace; Python parse is 3.3x slower than one JS worker. Without a window about 0.75 GB queues during the 2.39 GB download and a cancel waited 381 ms behind 400 MiB (reviewer). |
| D3 | Columnar typed-array model: `4·changes + payload + 8·timestamps` bytes (6.8-10.6 per change on six real traces, 8.1 on the 10 M file; today 68-87), transferred, never cloned. The header is packed as well (one UTF-8 name blob plus `Uint32Array` columns, decoded for visible rows only), never an array of objects. | Measured on 10 M changes; clone costs 153 ms against 3 ms for a transfer. Object headers cost 196-805 ms of main-thread time at 500,000 signals, packed 12 ms (reviewers). |
| D4 | One `<canvas>` for the waveform and one for the overlay (cursors, hover, flags); names, values, legend, tables and states are real DOM. | Today 1.46 M SVG elements for 1 M changes; first paint 7-11 s. DOM text keeps screen readers and the existing e2e contract working. |
| D5 | Colours only through `--wave-*` theme tokens read at draw time; redraw on theme change; a scan test forbids literals in the viewer sources. | Both viewers hard-code hex today; the light theme shows a dark SVG; the existing colour test never looks at TSX. |
| D6 | Rows and lanes are virtual: only visible rows are queried and drawn. | 30 rows x 1 M changes is 18.5 ms per frame if every row is queried, so only visible rows may be. |
| D7 | No new npm dependency, no vendored binary, no WASM in v2.0. | Owner constraint; the parser, charts, expressions, FFT and measurements are first-party TypeScript (about 15-20 k production lines by the module list of 5.2; the first draft's 6 k counted the engine only). |
| D8 | Saved views are visible project files (`waveform-views/<key>.sbview.json`), written only on an explicit Save, plus a per-viewer session memory for convenience; a view file whose content hash changed wins over the memory. | `.wafersmith/` is hidden, not git-selectable and written only by the daemon (`PROJECT_FORMAT_AND_UPGRADE_POLICY.md`). A teammate's `git pull` must reach people who opened the trace before. |
| D9 | The 64 MiB hard refusal goes away: fast to 128 MiB, progress and cancel to 1 GiB, subset load (Choose signals, then Load more signals) above that or when the projected model exceeds the budget. | The 40.8 MiB, 10 M-change file passes today's guard and cannot be shown; the 2.39 GB trace needs subset mode. |
| D10 | Cross-probe stays `onProbe(signalName)`; selection and probing are separated (a follow toggle), because every click opening a tile is wrong in a document viewer. | `UI_DESIGN_V2.md`: "cross-probe is a toggle". |
| D11 | Ctrl+wheel and pinch zoom at the pointer; the plain wheel scrolls the rows and zooms only when every row fits; Shift+wheel pans. | The benchmark's NAV-01 row says so; with 30 rows a zooming wheel makes the list unreachable on a trackpad. |
| D12 | The owner-named analog features are T1: expression traces and functions (MTH-01/02, core) and FFT (MTH-03, late, first to cut). Also T1-late after review: enum and state names (FMT-05), undo of view edits (SIG-15), measure across runs (MEA-06). | The owner's list names FFT and math traces; FMT-05 is benchmark value 5 and the first thing read when debugging an FSM. |
| D13 | Analog lanes are explicit objects (id, unit, trace membership, scale, range, lock) from the first saved file; the default is one lane per unit and the legend menu moves traces between lanes. Measurement conventions are explicit and printed (levels, phase-margin loop sign, crossings, "not reached in this sweep"). | The real 33-column file puts 7 voltage traces in one lane; the first draft's formula printed a phase margin of 231.9 degrees for a stage whose true margin is 52.0 (reviewer). |
| D14 | One process-wide model cache under one memory budget fed by the available RAM the service reports; hidden documents release their canvases; a signal subset is derived from the saved rows. | Twelve documents or Split right would otherwise mean twelve budgets and twelve parses. |

Contents: 1 Goals and non-goals; 2 Users and jobs (scenarios S-BEG, S-FAIL, S-ANA); 3 Features and acceptance criteria (3.0 catalogue, 3.1 digital, 3.2 analog, 3.3 both, 3.4 T2 and T3); 4 UX; 5 Architecture; 6 Performance budgets; 7 Test plan; 8 Work breakdown (milestones W0 to W8, with W3 and W5 split; file ownership; definition of done); 9 Risks and open questions for the owner; 10 What ships when; Appendix A evidence; the review log. **The owner's read** is the summary above and 9.2 (about three printed pages); the rest is the implementers' reference and is not meant to be read in one sitting.

## How to read this document

- **Ids and tiers.** Feature ids (`NAV-01`, `SIG-05`, ...) are the ids of the feature benchmark (137 rows, 19 tools surveyed); new ids are `STA-xx` (states) and, after review, `SMP-01`, `SMP-02`, `OPN-01`, `NAV-14` and `MEA-10`. **T1** is v2.0 (this specification builds it), **T2** is v2.1 (planned, criteria written when scheduled), **T3** is later or never. Within T1, **core** items must ship (benchmark value 5 and every item the owner's list names, except FFT, see 3.0); **late** items (benchmark value 4 and the promoted items marked late) may slip to v2.1 if the schedule requires, in the order given in section 8.1.
- **Acceptance criteria** are written Given / When / Then and are meant to be turned directly into tests. "Fixture X" is a file in the committed fixture set (section 7.1).
- **Words.** "Must" is a requirement, "should" is a default the implementer may change with a note in the milestone report. Times are shown with units chosen from the VCD timescale; numbers in budgets are for the reference machine (Core Ultra 9 275HX, 24 threads, Chromium family) unless stated.
- **Scope of the word "digital".** A VCD file. **"Analog"** is a CSV with a header row and numeric columns (what the ngspice adapter writes). Real-valued VCD variables are shown in the digital pane as numbers (FMT-04).

## 1. Goals and non-goals

### 1.1 Goals

| # | Goal | Measured by |
|---|---|---|
| G1 | Open every trace the flow produces without freezing the window, including the 2.39 GB RISC-V trace (152 M changes) through subset mode (Choose signals, then Load more signals). | Budgets B1-B8 and B20 (section 6); e2e on a generated 18 MB file and a 186 MB file. |
| G2 | Be right. Every declared signal is reachable (aliases included), a 4-state value is never drawn as 0, wide buses are exact, time is shown in the file's units, nothing is silently dropped. | 40 fixtures against `manifest.json` at three chunk sizes; the 15 constructs the current parser gets wrong (section 5.9). |
| G3 | Have the feature core of GTKWave and Surfer for digital and of LTspice and KiCad for analog, in the order of the owner's list (section 3.0). | The T1 acceptance criteria in section 3. |
| G4 | Make the first minute and the failed-run minute short: sensible rows already shown, open at the failing time, no empty canvas. | Scenarios S-BEG, S-FAIL, S-ANA (section 2.3) as e2e tests. |
| G5 | Work without a mouse and without colour vision: full keyboard operation, a values table as the text alternative, high contrast, reduced motion, colour-blind-safe traces with a non-colour channel. | Section 4.4 checks, run in the three themes. |
| G6 | Fit the shell redesign: a document from 360 px to full width, tools in the strip, no instruction paragraphs, help in popovers, tokens only. | Section 4.1 and the ViewerDocument adapter (INT-03). |
| G7 | Treat files and names as hostile input: no HTML injection, bounded memory and time, safe view-file handling. | Section 5.11 tests and the fuzz suite. |
| G8 | Be testable: parsing, queries, measurements, viewport, formatting and persistence are pure modules; budgets are enforced by tests. | Section 7. |

### 1.2 Non-goals for v2.0

- Reading FST, `.raw`, GHW, LXT, VPD or FSDB in the application (GTKWave stays the route for FST; section 9, Q3). `.vcd.gz` through the browser's `DecompressionStream` is T2 and costs no dependency.
- Live follow of a running simulation, split time viewports, animated zoom (T3).
- Eye diagrams, Smith and polar charts, scripted translators, protocol decoders (T2/T3, Q4), multi-page print.
- Comparing two digital runs (CMP-01..07, T2, Q5). Overlay of analog corners and runs **is** in v2.0 (AXS-09).
- Editing waveforms or testbenches from the viewer; schematic-aware probing back from a net (INT-08, T2).
- A service-side index or window API (3.3x to 9.5x slower than the browser parse; 4 ms per request), WebGL, any new dependency, a WASM parser.
- Replacing GTKWave. The native tool stays available ("Open in GTKWave", INT-07) and is the answer for FST and for files above the ceiling.
- Digital and analog traces on one shared time axis (AXS-13, T3) and opening a file from outside the project (OPN-01, T2); the user guide says so.

## 2. Users and jobs

### 2.1 Users

| Code | Who | Machine and habits | What they need most |
|---|---|---|---|
| S | Students and learners (nand2tetris-style courses, first counters and CPUs) | 8 GB laptop, integrated graphics, trackpad, small windows, little EDA vocabulary | Rows already chosen, values as numbers, X that is not 0, one-key stepping, a PNG for the lab report. |
| L | Labs and research groups (accelerators, analog blocks, PVT sweeps) | 16-32 GB, large traces (mv_accel: 235 signals, 288-bit buses; RISC-V: 1,798 signals), many corners | Hierarchy and search, 512-bit buses read correctly, corner overlay, measurements that match a scope's definitions, CSV out. |
| T | Small teams (Tiny Tapeout, wafer.space, FPGA-to-ASIC) | Shared git repository, CI logs, reviews | A view file that travels in git, open-at-failure from the run result, a figure for the review. |

### 2.2 Jobs the viewer must do

| Job | Frequency | Primary features |
|---|---|---|
| J1 See what my design did (read states over time) | every run | SIG-13, SIG-07, FMT-01/02, MRK-01, NAV-03 |
| J2 Find why a check failed | every failed run | INT-02, INT-05, SIG-05, NAV-07, SRC-01, SRC-05, MRK-03 |
| J3 Measure a period, delay, width, rise time, bandwidth | weekly | MRK-02, MEA-01/02/03/04/05, MRK-08 |
| J4 Compare an analog block across corners | per sign-off | AXS-09, AXS-02, MEA-05, MEA-06, EXP-03 |
| J5 Show a result to someone (report, review, bug) | weekly | EXP-01/03/04, PER-01 |
| J6 Come back tomorrow to the same view | daily | PER-01/02 |
| J7 Open a big trace without losing the machine | monthly | PRF-01/02/03/05, STA-02/04 |
| J8 Do all of it without a mouse, or with low vision | always for some users | NAV-06, ACC-01..04 |

### 2.3 Acceptance scenarios

Each scenario is an end-to-end test (Playwright, recorded files) and a manual walkthrough in the milestone report. A step passes only if it needs no dialog the table does not name.

**S-BEG: the Counter in under a minute** (fixture `real/counter.vcd`: Verilator output, 19,380 bytes, pinned by path and SHA-256 in the manifest; names and values below are read from that file, and the e2e test takes its expectations from the manifest, not from this text).

| Step | Time | The user sees and does | Features |
|---|---|---|---|
| 1 | 0-10 s | The run result's waveform opens. `clk`, `rst_n`, `count [7:0]` (and `enable` if it toggles) are already shown, clock and reset first; `WIDTH` and `expected` stay in the tree, off screen. The whole run is fitted, the value column filled, one cursor at the first change. No empty canvas, no dialog. The first rows are drawn within 250 ms. | SIG-13 NAV-03 PRF-01 MRK-01 |
| 2 | 10-25 s | `count` reads `0x00` ... `0xFF`. One key (`R`) switches it to decimal (the cycle is hex, unsigned, signed, binary, octal, ASCII). `rst_n` reads `0` until it is released. Ctrl+wheel zooms where the pointer is; the plain wheel scrolls the rows when they do not all fit. | FMT-01 NAV-01 SIG-07 |
| 3 | 25-40 s | A click on the wave places the cursor on the nearest edge; every value updates. `ArrowRight` steps through the changes of `count`. | MRK-01 NAV-07 |
| 4 | 40-50 s | `C` (or Shift+click) adds a second cursor. The readout says `Δ 10 ns · 100 MHz · 1 rising edge of clk`. | MRK-02 |
| 5 | 50-60 s | `/` searches the signal list, double-click adds a row, `R` changes the radix, `?` opens the shortcut sheet, Export > Image copies a PNG. Closing and reopening the document restores the view. | SIG-02 SIG-03 FMT-01 NAV-06 EXP-01 PER-01 |

**S-BEG-X** (4-state): on a recorded Icarus 12.0 counter with an uninitialised reset (`real/icarus-counter-x.vcd`, made by W0 through the product's own flow on a private profile; where that cannot be done without writing to the managed distribution, `01-icarus-style`, `11-values-xz` and `32-vhdl-states` stand in, labelled synthetic, until the owner records one, Q18) the reset reads `x`, hatched, never 0, and `R` on a bus with an unknown bit shows `x` in decimal. Steps 1 to 3 pass after W3c, step 4 after W4, step 5 after W6.

Keyboard-only variant: `Tab` moves strip, signal list, wave, overview; `ArrowDown` selects `count`, `R` cycles the radix, `ArrowRight` steps, `C` adds the second cursor, `?` shows the sheet, and the Export menu opens with `Enter` on its strip button. Every step is reachable and none traps focus.

**S-FAIL: a check failed at time T** (fixture: a recorded log whose failure carries an explicit simulation time, plus its VCD; W7 first measures which shipped examples produce one, INT-05).

| Step | What the viewer does | Features | T1? |
|---|---|---|---|
| 1 | "Open failing check" in Problems or Run review opens the waveform with a flag and the cursor at T, the view set to a few clock periods around T (not the whole run), a banner `Failed at 1,230 ns: <message>`. When the log shows an abort but no time, it opens at the end with `Run stopped at 1,230 ns` (the last time in the trace, read from the VCD and labelled as such); with neither, `No failure time in the log`. | INT-02 INT-05 NAV-04 MRK-03 | yes |
| 2 | A group `Failure at 1,230 ns` is created and expanded: the signals named by the event, or when none are named the default rows; other rows stay one click away. | SIG-05 SIG-13 | yes |
| 3 | The value column shows actual values at T. Expected value and ghost trace from a golden file. | MRK-01 CMP-03 | actual: yes; expected: T2 |
| 4 | Walk back: `ArrowLeft` previous change of the selected row, `Shift+ArrowLeft` previous rising edge, `V` then `Enter` finds the previous change into a value (backward while a failure flag exists, `Shift+Enter` goes forward), the find box's `All rows` scope finds the first x or z, `Shift+F3` previous match. | NAV-07 SRC-01 SRC-05 | yes |
| 5 | Double-click a row: the source opens through `onProbe`. Log timestamps link back to the viewer. | INT-01 INT-05 | probe: yes; log links: T2 |
| 6 | Save the view (explicit), export a PNG that includes the flag, copy the values. After a re-run the viewer reloads in place and the flag clears or moves. | PER-01 PER-02 EXP-01 EXP-04 | yes |

**S-ANA: check an analog block across corners** (fixtures: recorded ngspice runs of an RLC step, an inverting two-pole open loop with its `phase.csv`, a PWM into an RC and a 2,000-row slice of the real 33-column corner file; `rc-tran.csv`, `rc-ac.csv` + `phase.csv`; three small `pvt/*.csv` corner files named like the real `ff-125C-1.6V.csv`. Recordings that cannot be made without writing to the managed runtime are labelled synthetic, Q18).

| Step | What the viewer does | Features |
|---|---|---|
| 1 | The analysis result opens with lanes by unit (explicit lanes: the legend menu moves a trace to a new lane or gives every trace its own) and sensible traces on (names without hierarchy dots first, at most 8, else the first 8 in file order; the 25 internal nets of a 33-column corner file stay off but listed). AC results offer a one-click Bode view (dB and degrees lanes on a log frequency axis; `dB re 1 V/V` for a voltage stimulus). | AXS-01 AXS-02 AXS-04 AXS-05 |
| 2 | The legend is the readout: colour and line style, name, unit and the value at the cursor. A nanoamp trace is readable next to a volt trace. | AXS-01 AXS-06 |
| 3 | Two cursors give `Δx`, `Δy`, slope and `1/Δx`. The statistics for the window between them (min, max, peak-to-peak, mean, RMS) sit beside. | MRK-08 MEA-02 |
| 4 | Rise time, overshoot, settling, delay, period, gain at a frequency, -3 dB bandwidth, unity-gain frequency, gain and phase margin are one menu entry each, with the levels and thresholds printed and "not reached in this sweep" where the data does not reach them. Expressions such as `v(outp)-v(outn)` or `v(out)/v(in)` add computed traces. | MEA-01 MEA-03 MEA-04 MEA-05 MTH-01 MTH-02 |
| 5 | "Overlay run..." adds the other corners: colour keeps the trace when two or more traces are visible and keeps the run otherwise (Colour by: trace or run), line style always keeps the run, the legend shows one chip per run; from 7 runs a min-max band and the worst-case run appear. `Measure across runs` lists the chosen measurement for every run (copy, CSV). | AXS-09 MEA-06 INT-04 |
| 6 | CSV and PNG export (overlays as `run,x,trace,value` lines); Save view keeps lanes, ranges, expressions and overlays. | EXP-01 EXP-03 PER-01 |

## 3. Features and acceptance criteria

### 3.0 The owner's list, the catalogue and the cut line

The owner's list maps onto benchmark ids as follows. Every item named by the owner is T1 **core**, except FFT: it is named but marked **late** (first on the cut list among the named items, Q16), because the other named features stand without it.

| Owner's list | Ids | Tier |
|---|---|---|
| signal tree with search; radix and bit expansion | SIG-01 SIG-02 SIG-03; FMT-01 SIG-09 | T1 core |
| zoom to cursor, fit and region; wheel and drag pan; minimap | NAV-01 NAV-03; NAV-01 NAV-02; NAV-08 | T1 core; minimap late |
| two cursors with time difference; named markers with a table; value column | MRK-02; MRK-03 MRK-06; SIG-07 MRK-01 | T1 core |
| jump to next edge; search by value; period, frequency, duty, pulse width | NAV-07; SRC-01; MEA-01 | T1 core |
| trace toggles; stacked lanes per unit; log and dB axes; wheel zoom and pan | AXS-01; AXS-02; AXS-04 AXS-05; AXS-07 | T1 core |
| two cursors with delta and slope; peak, rise time, bandwidth, gain | MRK-08; MEA-02 MEA-04 MEA-05 | T1 core |
| overlay of corners and runs; FFT; math traces | AXS-09; MTH-03; MTH-01 MTH-02 | T1 core; T1 late; T1 core |
| saved views per project; export PNG and CSV | PER-01 PER-02; EXP-01 EXP-03 | T1 core |
| open at a failure time; cross-probe; keyboard map | INT-02 INT-05 NAV-04; INT-01; NAV-06 ACC-02 | T1 core |
| empty, loading, error and limit states with exact microcopy | STA-01..04 | T1 core |

Promoted from T2 because the list names them or because a core feature has no honest fallback without them. Revision 1 (8 rows): NAV-08 (minimap, now late), MRK-06 (marker table), MEA-01 (pulse metrics, digital and analog), MEA-04 and MEA-05 (edge and frequency-response measurements), PRF-05 (subset load, now core: it replaces the hard refusal), INT-05 (first failure time only), INT-07 (Open in GTKWave, late). After review (9 rows): MTH-01/02 (expression traces and functions, core) and MTH-03 (FFT, late), because the owner named them; MEA-03 (level crossings, core: MEA-04 and MEA-05 need it); SRC-05 (first x or z across the displayed rows, core, inside SRC-01); FMT-05 (enum and state names), SIG-15 (undo), MEA-06 (measure across runs) and AXS-12 (logic rows), all late. The move-to-lane part of AXS-03 belongs to AXS-02 (dual axes stay T2). Count: 74 T1 rows (53 of the benchmark, 17 promoted, 4 states), 48 T2 (5 new ids; PER-04 moved up from T3), 24 T3.

**T1 catalogue.** Scope: D digital, A analog, B both. Cut: **core** must ship in v2.0; **late** may slip to v2.1 in the order of section 8.1. Milestone: section 8.

| Id | Feature | Scope | Cut | Ms |
|---|---|---|---|---|
| PRF-01 | Worker parse into a columnar store, progress, cancel | B | core | W1 W2 |
| PRF-02 | Canvas renderer with HiDPI, tokens, overlay layer | B | core | W3 W5 |
| PRF-03 | Level of detail for dense digital rows | D | core | W3 |
| PRF-04 | Budgets and benchmark harness | B | core | W0 W2 |
| PRF-05 | Subset load, "Load more signals", memory budget and model cache (replaces the 64 MiB refusal) | B | core | W2 |
| PRF-09 | Untrusted-input hardening and fuzz tests | B | core | W1 W2 |
| AXS-10 | Min/max envelope for dense analog data (the pyramid only if B11 needs it) | A | core | W1 W5 |
| NAV-01 | Wheel and pinch zoom at the pointer | B | core | W3 W5 |
| NAV-02 | Pan by drag, Shift+wheel, keys | B | core | W3 W5 |
| NAV-03 | Fit, region, between cursors, history | B | core | W3 W5 |
| NAV-04 | Go to time with units or marker name | B | late | W4 |
| NAV-05 | Adaptive time ruler and grid | B | core | W1 W3 |
| NAV-06 | Keyboard command set, shortcut sheet, menu parity | B | core | W3 W4 W5 |
| NAV-07 | Edge and change navigation | D | core | W4 |
| NAV-08 | Overview strip (minimap); the owner checkpoint after W3c decides | B | late | W4 |
| SIG-01 | Scope tree browser | D | core | W3 |
| SIG-02 | Signal search, filter, hide constants | D | core | W3 |
| SIG-03 | Add signals fast | D | core | W3 |
| SIG-04 | Select, reorder, remove | D | core | W3 |
| SIG-05 | Groups and divider rows | D | core | W4 |
| SIG-07 | Sticky name and value columns | D | core | W3 |
| SIG-09 | Expand a bus into bit rows | D | core | W4 |
| SIG-12 | Per-signal colour from the token palette | B | late | W3 |
| SIG-15 | Undo and redo of view edits | B | late | W3 |
| SIG-13 | Smart default view on open, ranked by activity | B | core | W1 W3 W5 |
| FMT-01 | Per-signal radix | D | core | W1 W3 |
| FMT-02 | X and Z drawn with colour plus pattern | D | core | W1 W3 |
| FMT-03 | Bus shapes and text fitting | D | core | W3 |
| FMT-04 | Real-valued signals | D | late | W3 |
| FMT-05 | Value names (enum and state names) per row | D | late | W1 W4 |
| MRK-01 | Primary cursor, snap, value column | B | core | W3 |
| MRK-02 | Second cursor and delta readout | D | core | W4 |
| MRK-03 | Named markers | B | core | W4 |
| MRK-04 | Hover crosshair and tooltip | B | late | W3 |
| MRK-06 | Marker table | B | core | W4 |
| MRK-08 | Analog dual cursors with readout grid | A | core | W5 |
| SRC-01 | Value search with x and z wildcards, direction, all-rows scope | D | core | W1 W4 |
| SRC-05 | First x or z across the displayed rows (inside SRC-01) | D | core | W1 W4 |
| MEA-01 | Pulse metrics: period, frequency, duty, width (digital rows and analog traces) | B | core | W1 W4 W5 |
| MEA-02 | Analog window statistics | A | core | W1 W5 |
| MEA-03 | Level crossings: typed level, direction, previous and next | A | core | W1 W5 |
| MEA-04 | Edge measurements: rise, fall, overshoot | A | core | W1 W5 |
| MEA-05 | Frequency response: gain, bandwidth, unity gain, margin | A | core | W1 W5 |
| MEA-06 | Measure across runs: one table row per run | A | late | W5 |
| AXS-01 | Trace list, toggles, live legend | A | core | W5 |
| AXS-02 | Stacked explicit lanes, one per unit by default, move traces between lanes | A | core | W5 |
| AXS-04 | Log X and log Y axes | A | core | W5 |
| AXS-05 | dB and phase presentation, Bode preset | A | core | W5 |
| AXS-06 | Autoscale, typed range, SI ticks | A | core | W5 |
| AXS-07 | Box zoom, axis zoom, pan, history | A | core | W5 |
| AXS-09 | Run and corner overlay: colour by trace or run, up to 64 runs, min-max band | A | core | W5 |
| AXS-12 | Rail-to-rail traces as logic rows | A | late | W5 |
| MTH-01 | Expression traces: + - * / ^, trace names, SI numbers, no eval | A | core | W1 W5 |
| MTH-02 | Functions abs, sqrt, log10, db, deriv, integ and unit rules | A | core | W1 W5 |
| MTH-03 | FFT and spectrum: window, THD | A | late | W1 W5 |
| PER-01 | Versioned view file, fingerprint, session memory, hash precedence | B | core | W6 |
| PER-02 | Reload on re-run keeps the view | B | core | W6 |
| EXP-01 | PNG export and copy | B | core | W6 |
| EXP-03 | CSV export | B | core | W6 |
| EXP-04 | Copy values and readouts as text | B | late | W6 |
| INT-01 | Cross-probe by name; add-to-waveform handle | B | core | W6 |
| INT-02 | Focus request: open at time T | B | core | W6 |
| INT-03 | Viewer-document adapter, viewport sync, visibility, minimal run header | B | core | W6 |
| INT-04 | Run header and provenance | B | late | W6 |
| INT-05 | First failure time and message from the simulator log | B | core | W7 |
| INT-07 | Open in GTKWave from the limit states | B | late | W6 |
| ACC-01 | Colour-blind-safe palette and non-colour cues | B | core | W0 W3 W5 |
| ACC-02 | Full keyboard operation, focus, no traps | B | core | W3 W4 W5 W8 |
| ACC-03 | Screen-reader readout and values table | B | core | W3 W8 |
| ACC-04 | Contrast, forced colours, reduced motion, text scaling | B | core | W3 W8 |
| STA-01 | Empty states | B | core | W3 |
| STA-02 | Loading state | B | core | W2 W3 |
| STA-03 | Error and warning states | B | core | W2 W3 |
| STA-04 | Limit states | B | core | W2 W3 |

In the Ms column W3 stands for W3a, W3b-1, W3b-2 and W3c, and W5 for W5a and W5b (8.1 says which).

### 3.1 Digital (VCD) features

Rows are the unit of display; "the value at t" is the value of the last change at or before t (inclusive), exactly as `valueAt` does today. All durations are for the reference machine.

**SIG-01 Scope tree browser** (core)
- Given fixture `tiny8_cpu.vcd` (91 declared variables, 70 distinct id codes), when the signal browser opens, then scopes show as a tree with a kind icon, the number of signals directly inside and in total, and all 91 variables are listed; the 21 aliases carry an alias mark and the tooltip `same signal as <path>`.
- Given a scope with 10,000 signals, when it is expanded, then at most 60 list rows exist in the DOM and the expansion takes at most 50 ms.
- Given the browser is closed, then no tree node is in the DOM.

**SIG-02 Search and filter** (core)
- Given the browser, when I type `cnt`, then within 100 ms (1,798 signals) only signals whose name or path contains `cnt` (case-insensitive), with their parent scopes, remain; the matched text is marked; the field shows `12 of 1,798`. `*` and `?` are glob wildcards; text between slashes (`/^cnt\d+$/`) is a regular expression; an invalid expression shows the field error `Not a valid pattern` and nothing throws.
- Given no match, then the list shows `No signals match "cnt"`.
- Given the toggle `Hide constants`, then signals with at most one change after the initial dump are hidden from the tree (the status says `121 hidden`) and every signal's tooltip shows its change count; the toggle is on in the default view and remembered per viewer. Given a header of 500,000 declared signals, then the tree is visible within 250 ms and a filter answers within 250 ms with no main-thread task over 50 ms (B20); the filter runs on the packed name blob and decodes only the rows it shows.

**SIG-03 Add signals fast** (core)
- Given a signal in the browser, when I double-click it, press Enter or drag it onto the row list, then one row is added after the selected row (or at the end). If a row with the same path is already shown, that row is selected and scrolled into view and the status says `Already shown`; an alias path (same store, other path) is added as its own row; its tooltip names the other path (`same signal as {path}`). A row's key is its path plus its range text (`TOP.tb.q [5]`), so per-bit scalars of one name stay distinct, while `onProbe` receives the path without the range.
- Given a scope, when I choose Add scope, then its direct signals are added in declaration order (at most 200; above that the status says `Added 200 of 2,400. At most 200 at once: choose a smaller scope, or add again.`); Add recursively applies the same rule with a limit of 500.

**SIG-04 Select, reorder, remove** (core)
- Given rows, when I click a name, Ctrl+click, Shift+click, drag a row or press Alt+Up or Alt+Down, then the selection or order changes; Delete removes the selected rows from the view (never from the file); radix and colour changes apply to the whole selection.

**SIG-05 Groups and dividers** (core)
- Given selected rows, when I press Ctrl+G, then they move into a group `Group 1` (rename with F2). A group has a chevron and a colour tag; collapsed it shows one summary line and no waves; a divider is a labelled blank row. One level only (nested groups are T2). Groups, dividers and collapsed state are part of the view.

**SIG-07 Sticky name and value columns** (core)
- Given any pan or zoom, then names and values stay visible (they are DOM columns beside the canvas, never part of a scrolling surface); a splitter resizes the name column between 96 and 480 px (default 160) and the value column between 72 and 240 px (default 96); double-click auto-fits; the name tooltip shows the full path; values update in the same frame as the cursor.

**SIG-09 Expand bus** (core)
- Given `count [7:0]`, when I press `E` on it or click its chevron, then rows `count[7]` to `count[0]` appear below it, drawn as single-bit rows from the bus data; collapsing removes them. Buses wider than 64 bits expand their 64 low bits and say `Showing bits 63..0 of 512`.
- Test: for fixture `24-wide-vectors` (33, 64, 65, 128, 256, 1024 bits) every bit row equals the corresponding bit of the exact hex in the manifest; fixture `06-names-ranges` covers an ascending range (`rbus [0:7]`, where bit 0 is the most significant), an offset range and per-bit scalars (`q [5]`).

**SIG-12 Per-row colour** (late)
- Given a row, when I choose a colour from the palette menu (eight tokens), then the row uses it. Default colours cycle through the palette in row order. The view stores the palette index, not a colour value, so a theme change recolours it.

**SIG-13 Smart default view** (core)
- Given a file opened for the first time (no saved view, no session memory, no focus request), then rows are chosen like this, the same on every run. (1) *Scope.* S is the shallowest scope that directly contains a signal with a clock name; ties go to the scope with the most signals that change, then to the path in alphabetical order; with no clock, the shallowest scope with signals, same tie-break. (2) *Rows.* Clock rows (clock names that change at least twice), then reset rows (reset names that change at least once), then the other direct signals of S that change at least twice after the initial dump, in declaration order, skipping aliases of rows already shown, at most 24 rows. Signals with at most one change after the initial dump (constants: Verilator dumps parameters as `wire`, so the variable type cannot tell) and `parameter` variables are left out of the default set, counted, and reachable from the tree; they fill the view only when S has no changing signal at all, so the canvas is never empty. (3) *Names* are matched by tokens of the lower-cased leaf split at `_`, digits and case changes (`clk_100` and `core_clk` are clocks, `preset_val` is not a reset); a direction or polarity token (`i`, `o`, `n`, `ni`) is ignored. Clock tokens: `clk`, `clock`, `ck`, `aclk`, `pclk`, `hclk`, `mclk`, `sclk`, `sysclk`, `refclk`. Reset tokens: `rst`, `reset`, `rstn`, `resetn`, `nrst`, `nreset`, `aresetn`, `areset`, `presetn`, `hresetn`. (4) The whole trace is fitted. (5) The cursor is at the first change after the initial dump.
- Given S has more signals than the rows shown, then the status says `24 of 145 signals shown (121 that never change are hidden)`. Tests: (a) the manifest's `defaultRows` for `counter.vcd`, `tiny8_cpu.vcd`, `qmac.vcd`, `mv_accel.vcd` (reviewer: 145 direct signals in the testbench scope, 17 of which change, so the 24 rows are `clk`, `rst_n` and changing signals such as `in_we`, `in_addr`, `in_data`, `start`, `busy`, `done`), `04-scopes-hier` and `19-aliases`, each written by hand from the file and reviewed, never generated by the rule; (b) a table-driven test of 30 or more real clock and reset names with near misses (`preset_val`, a constant `clk_div_ratio`); (c) a property test: when S has 24 or more signals that change at least twice, every default row other than a clock or reset changes at least twice.

**FMT-01 Radix** (core)
- Given `count [7:0]` = 0xFB at the cursor, then the value column shows `0xFB` (hex), `0b11111011`, `251` (unsigned), `-5` (signed, two's complement of the width), `0o373` or `.` (ASCII, printable characters only) according to the row's radix. Hex pads to ceil(width/4) digits and carries `0x` (a 2-bit bus reads `0x1`, which keeps today's e2e text). Default: hex for buses, none for scalars. `R` and `Shift+R` cycle the radix of the selection in the order hex, unsigned decimal, signed decimal, binary, octal, ASCII (then `names` when the row has a value-name map), so one `R` on a bus gives decimal. The radix applies to the value column, bus labels, readouts, tooltips, exports and copied text.
- Given a bus wider than 256 bits, then decimal is offered as disabled with the reason `Too wide for decimal`.

**FMT-02 X and Z** (core)
- Given fixture `11-values-xz` (`bx`, `bz1`, `BX1Z` on 8 bits), then scalar x is drawn as a hatched band with the letter `x` in the value column and z as a dashed mid-level line with `z`; in hex a fully unknown nibble reads `x` or `z` and a partly unknown nibble reads `X` or `Z`; decimal, signed and ASCII show `x` when any bit is unknown. VHDL states `u w l h -` are kept and drawn like x, weak x, low, high and don't care, each with a distinct pattern.
- Test: no code path converts an unknown value to 0 (a property test over all fixtures compares the displayed text with the manifest's canonical value); the real 4-state recording is part of it.

**FMT-03 Bus shapes and text fit** (core)
- Given a bus segment w px wide, then w < 24: a filled sliver without text; otherwise the value is drawn in the segment (at least two glyphs plus an ellipsis), cut with an ellipsis when it does not fit; hovering shows hex, binary and decimal in a tooltip. Segment ends are drawn with a 3 px bevel. Label cost is bounded: at most 1,500 labels per frame (the rest draw without text), a label-bitmap cache for repeated values, and no new labels while a wheel or drag gesture runs and the previous frame took more than 12 ms (they return 100 ms after the gesture pauses). Reviewer, Chromium 156: 10,000 distinct `fillText` calls cost 38 ms of issue time plus 57 ms of raster against 2 ms plus 9 ms for 10,000 `fillRect`.

**FMT-04 Real-valued signals** (late)
- Given fixture `12-reals` (`r1.5`, nan, inf, exponent forms), then the value column shows `1.5`, `nan`, `inf` with at most 6 significant digits and the row draws as a stepped line scaled to the visible minimum and maximum.

**FMT-05 Value names** (late)
- Given a row and the radix menu entry `Names`, when I type a table of value and name pairs (`0` `IDLE`, `1` `FETCH`) or import a small JSON file (`{"TOP.cpu.state": {"0": "IDLE"}}`), then values that match show the name in the value column, bus labels, cursor bar, tooltip, find value (a search for `FETCH` matches `0x1`), CSV and PNG; unmapped values fall back to the row's radix; `x` and `z` are never mapped; at most 256 names per row. The map is part of the view (`names` on the row, reserved in `WaveViewState` version 1 from W0); RTL `localparam` extraction and FST or GHW enum tables stay T2.

**NAV-01 Wheel and pinch zoom** (core)
- Given the pointer over the wave pane at time t, when I scroll with Ctrl held (or pinch), then the span changes by the factor `1.25^(d/100)` where d is `deltaY` converted to pixels (`deltaMode` lines and pages) and clamped to ±300 per event: a notch of 100 is x1.25, ten events of 10 equal one of 100 within 0.5 px, and a trackpad's stream of small events zooms smoothly. The time under the pointer moves by at most 0.5 px. A pinch (wheel with `ctrlKey`) uses the same mapping with d multiplied by a constant that W3a tunes against a real trackpad stream. Zoom stops at 1 tick = 100 px and at 4 times the trace length. The Zoom buttons and `+` `-` zoom about the cursor when it is visible, else the view centre. Nothing animates.
- Given a plain wheel over the wave pane: when the rows overflow the pane it scrolls them; when every row fits it zooms like Ctrl+wheel; Shift+wheel and horizontal wheel pan. Wheel over the name or value column always scrolls the rows. The shortcut sheet and the (i) popover say `Ctrl+wheel zooms`.

**NAV-02 Pan** (core)
- Given a zoomed view, when I drag on the wave pane by dx px (movement under 4 px counts as a click), then the view moves by dx px. Shift+wheel, middle-button drag, PageUp and PageDown (90 % of the window), Home and End (trace start and end) and the overview strip also pan. The view is clamped to the trace plus a 5 % margin.

**NAV-03 Fit, region, between cursors, history** (core)
- Given any view, then `F` or Fit shows the whole trace with 2 % margins; Ctrl+drag (or region mode, `Shift+Z`) zooms to the box; `Z` zooms to the span between the cursors, or to 10 % of the current span around a single cursor; Backspace and Shift+Backspace walk a history of 50 views.
- Test: after zoom in, zoom out by the same factor, the view is identical to within 1 tick.

**NAV-04 Go to time** (late)
- Given `G`, when I enter `120 ns`, `1.5us`, `1.5 µs`, `120` (a plain number is in the view's display unit) or a marker name, then the cursor moves there (rounded to the nearest tick) and the view scrolls to include it. Anything else shows `Not a time (try 120 ns)` and changes nothing. Accepted units: s, ms, us, µs, ns, ps, fs.

**NAV-05 Adaptive ruler** (core)
- Given any zoom, then major ticks sit at 1, 2 or 5 times a power of ten, at least 80 px apart, labels never overlap, and one time unit is used for the whole ruler (the unit in which the major labels are between 1 and 999). Labels carry at most 6 significant digits. A file whose timescale line is multi-line (`$timescale\n  100 fs\n$end`) shows real units (today it shows `ticks`).

**NAV-06 Keyboard command set** (core): see 3.3.

**NAV-07 Edge and change navigation** (core)
- Given row `count` selected and the cursor at t, when I press ArrowRight, then the cursor moves to the first change of `count` after t (binary search; at most 10 ms for a row of 10 M changes), the value column updates and the view keeps the cursor inside it with a 10 % margin. At the last change the cursor stays and the live region says `No later change`. With no row selected, the arrows follow the union of the changes of the displayed rows (today's behaviour, and the contract of `ide.spec.ts`).
- Shift+Arrow jumps to the previous or next rising edge and Ctrl+Arrow to the falling edge of a single-bit row. On a bus the commands are disabled with the reason `Edges apply to single-bit rows`. The edge rules follow the file's language. Verilog files (the default: Verilator and Icarus): a rising edge is 0 to 1, 0 to x or z, or x or z to 1, and a falling edge is the mirror (IEEE 1800-2017 9.4.2), so the first edge of an uninitialised `reg clk` counts. Files that use the VHDL states `u w l h -`, or come from GHDL: the `rising_edge` rules, where a transition from x, u or w is not an edge. An edge that involves x or z gets a distinct tick on the row and the live region says `rising edge from x`. Arrow navigation also stops at a timestamp where the row changes several times (a glitch; the live region says `glitch, 3 changes`). Test: fixtures 01, 11, 21 and 32.

**NAV-08 Overview strip** (late; the owner checkpoint after W3c says whether it stays: no surveyed viewer documents one)
- Given a trace, then a 28 px strip under the rows shows the whole time range with the number of changes per bucket (the same counts the level of detail uses), the visible window as a rectangle, and the cursors, markers and failure flag as ticks. Click centres the view; dragging the rectangle pans; dragging its edges zooms. It is focusable, exposes its position as a scrollbar role (`aria-valuenow` as a percentage) and pans with the arrow keys. Hidden under 300 px height.

**MRK-01 Primary cursor, snap, value column** (core)
- Given a click on the wave pane, when snap is on and a change of the selected row (or, with none selected, of any displayed row) lies within 6 px, then the cursor snaps to it; otherwise it takes the nearest tick. `S` toggles snap. The status line reads `Cursor 120 ns`. The value column shows each row's value at the cursor. The initial cursor is the first change.
- Test: the value at every change time of every fixture equals the manifest value, and equals the legacy `valueAt` for the fixtures the manifest flags `legacyAgrees` (the legacy parser is wrong on 31 of 40, so the oracle runs only where it is right and the others assert `known difference`, which also documents the 15 fixed constructs).
- Given fixture `21-glitches` (several changes at one timestamp), then the row draws a tick at that column, the tooltip and the values table say `glitch x3 at this time`, the value column shows the last value, and a record that repeats the current value (`$dumpall`) is not a change.

**MRK-02 Second cursor and delta** (core)
- Given a cursor at 100 ns, when I press `C` (or Shift+click at 110 ns), then a second cursor appears and the status line reads `A 100 ns  B 110 ns  Δ 10 ns · 100 MHz`. When a clock row was identified (SIG-13; the status says `clock: clk` and the Measure menu changes it), `· 1 rising edge of clk` follows: the number of rising edges of that row in (A, B]. Only when the clock is regular (every period within 1 % of the median) a fractional count follows (`= 1.25 cycles`, two decimals); a gated, divided or irregular clock gets the edge count alone. Pressing `C` again switches the active cursor, Shift+`C` or Esc removes the second. Δ is B minus A; the frequency uses |Δ| and reads `-` at 0.

**MRK-03 Named markers** (core)
- Given the cursor at t, when I press `M`, then marker `M1` appears (a flag on the ruler and a dashed line). F2 renames it, dragging moves it, Delete removes the selected marker; `[` and `]` (or `,` and `.`, or Markers > Previous and Next) jump to the previous and next marker; Go to time accepts marker names. At most 200 markers; they are part of the view. Failure flags (INT-02) are markers of kind `flag`.

**MRK-04 Hover crosshair and tooltip** (late)
- Given the pointer over a row, then after 150 ms a crosshair and a tooltip show the time, the row's value there and `changed 30 ns earlier`. The tooltip is DOM text (`role="tooltip"`), takes no focus and closes on leave or Esc.

**MRK-06 Marker table** (core)
- Given markers, when I open Markers (strip button or Shift+M), then a `<table>` lists name, time, Δ to the previous marker and Δ to the cursor. Clicking a row moves the cursor; the name is editable in place; Copy as text puts the table on the clipboard as tab-separated lines. The table opens as a bottom sheet under 480 px width and shows at most 100 rows with a `Show more` row (B10).

**SRC-01 Search by value** (core)
- Given row `count` selected, when I press `V` and enter `0x0F`, then `Enter` jumps to the next change into a matching value: a change whose new value matches and whose previous value did not (a match that lasts zero time counts, fixture `21-glitches`). The direction is forward by default and backward while a failure flag exists; `Shift+Enter` or the direction toggle in the find box flips it. `F3` and `Shift+F3` go to the later and the earlier match; the status shows `3 matches` (`999+` above 999) and `Wrapped to the first match` after wrapping; no match shows `No match for 0x0F`. The pattern follows the row's radix (or its names); in hex and binary `x`, `z` and `?` match one nibble or bit (`0b1x0x`); on a scalar, `0`, `1`, `x`, `z`.
- Given the scope toggle `All rows` and the pattern `x` (or `z`), then the search covers every displayed row and jumps to the first change into a value with an unknown bit, naming the row in the status (SRC-05).
- Test: counted comparisons, at most one per change over 1 M changes and a single pass over the displayed rows; the 50 ms of the first draft is recorded by `scripts/wave/perf.mjs`, not gated.

**MEA-01 Digital pulse metrics** (core)
- Given scalar row `clk` selected and cursors A and B on two rising edges, when I open Measure, then it shows `Period 10 ns`, `Frequency 100 MHz`, `Duty 50 %`, `High 5 ns`, `Low 5 ns`, `Cycles 1`. With a single cursor it shows the pulse that contains it: `Pulse width 5 ns (high)`. With no cursor it shows minimum, mean and maximum period and the cycle count for the visible window. Edges that involve x or z are not counted; the panel says `2 unknown transitions`. The definitions are printed under the numbers (period between like-direction edges, duty = high time over period).
- Test: `counter.vcd` gives exactly 10 ns, 100 MHz, 50 %; a generated clock with a known period sequence gives the analytic mean to within 1 tick.

### 3.2 Analog (CSV) features

The viewer reads what the ngspice adapter writes: the first column is the x axis (`time`, `frequency_hz`, `sweep_V`, `sweep_A`), every other column is a trace (`v(node)`, `i(source)`, `mag(v(node))`, `phase_deg(v(node))`; `phase_deg` lives in a separate `phase.csv` for AC runs). Unit inference: x from the header (`time` s, `frequency_hz` Hz, `sweep_V` V, `sweep_A` A, anything else unitless); traces `v(` V, `i(` A, `mag(v(` V, `mag(i(` A, `phase_deg(` and `ph(` degrees, `db(` dB, anything else a unitless lane. The adapter already drops rows with a non-finite value (`_convert_wrdata`); for a CSV from another producer a non-finite cell becomes a gap at that sample. A duplicate x is kept as a vertical step (slope and interpolation guard `dx = 0`), a backward x is clamped and counted (`Time order fixed`), a decreasing x column is shown as it is, and quoted header names (`v(a,b)`), CRLF, a BOM and a trailing comma are read. The stimulus kind of an AC run comes from the analysis record or the run header: the dB lane reads `dB re 1 V/V` for a voltage stimulus, `dB ohm` for a current stimulus and plain `dB` when unknown (the adapter sets `acmag = 1` on the chosen source).

**AXS-01 Trace list, toggles, live legend** (core)
- Given `rc-tran.csv` (`time,v(in),v(out)`), then a legend column lists every trace with a checkbox, a swatch that shows colour **and** line style, the name, the unit and the value at cursor A (with two cursors: A, B and Δ). Unchecking a trace hides it in the same frame and the lane rescales (unless its range is locked). The state is part of the view.
- Given a file with more than 12 traces, then the legend has a filter field; under 480 px it is a popover `Traces (3 of 5)`.
- Given the real 33-column corner file shape (`time,v(CLK),v(RST),v(PWM),v(FILTER),v(PADOUT),i(VDD),v(VOUT),v(PADMON),v(xchip.VDPWR.t4760),...`), then at most 8 traces are on at first: those without a `.` in the name, in file order. When no name qualifies (every name has a dot) the first 8 in file order are on. The others are listed, off.

**AXS-02 Stacked lanes by unit** (core)
- Given `v(in)`, `v(out)` and `i(vdd)`, then two lanes appear (V and A), each with its own y axis, unit label and autoscale, sharing the x axis, the cursors and the zoom. Lanes are explicit objects (id, unit, traces, scale, range, lock): the default is one lane per unit, and the legend menu offers `Move to new lane`, `Move to lane N`, `One lane per trace` and `Remove lane`, so a 5 mV ripple is not a flat line in a 0 to 1.8 V lane and nA and mA currents do not share one. Lanes are at least 96 px high and split the height equally; more lanes than fit scroll vertically inside the document.
- Regression: a 1.0 to 1.8 nA trace in its own lane spans more than half the lane height (today 3e-7 px of 436 px, because the range was forced to include 0 and 1).
- Phase and dB get their own lanes; lanes follow the order V, A, dB, deg, other.

**AXS-04 Log X and log Y** (core)
- Given `rc-ac.csv` (x = `frequency_hz`), when I press `L` (or choose Log X), then the x axis is logarithmic with decade ticks (`1 Hz`, `10 Hz`, ...) and minor ticks at 2 to 9; zoom and pan work in log space; `Shift+L` does the same for the focused lane's y axis. Points with a non-positive coordinate are not drawn and the status shows `3 points are not shown on a log axis`. Cursor values are interpolated linearly in the displayed coordinates (what the eye sees). The chip offers `Plot |y|` (sign marked) for a lane whose data is negative, such as a supply current. On a log x lane a cursor delta reads as a ratio, decades and octaves and the slope as unit per decade (one pole: -20 dB per decade), and `1/Δx` is hidden unless x is time.

**AXS-05 dB, phase and Bode** (core)
- Given an AC result, then the strip offers Bode: a `dB` lane (20·log10 of the magnitude; zero magnitude is clipped to -200 dB and flagged) and a `deg` lane (phase, unwrapped, degrees) on a log frequency axis. `D` switches any `mag(...)` trace between linear and dB.
- Given the one-pole fixture (R·C known), then the magnitude at f = 1/(2πRC) reads -3.01 dB within 0.05 dB and the phase -45° within 0.5°.
- Given `phase.csv` next to `waveforms.csv` of the same job (the host passes it as `companions`), then both load into one model, joined on the frequency column (relative tolerance 1e-9); a mismatch shows `Phase file does not match` and the viewer works without it.

**AXS-06 Autoscale, typed range, SI ticks** (core)
- Given a lane, then autoscale fits the data inside the visible x window with 5 % padding and never forces 0 or 1 into the range; `A` re-autoscales; typing a minimum and maximum in the lane's axis popover locks the range (lock icon, `aria-pressed`). A constant trace gets a range of ±5 % of its value (±1 unit when 0).
- Ticks sit at 1, 2 or 5 times a power of ten, at least 80 px apart on x and 40 px on y, with SI prefixes and units (`500 mV`, `10 µs`, `1.8 nA`); no two labels overlap.

**AXS-07 Zoom, pan, box zoom, history** (core, replaces the 1x-4x slider)
- Given the plot, then Ctrl+wheel and pinch zoom x at the pointer (the NAV-01 mapping); a plain wheel zooms x too while the lanes fit and scrolls the lanes when they do not; the wheel over a lane's axis gutter zooms that lane's y; Shift+wheel pans; a drag pans in Pan mode and draws a box (x range and the lane's y range) in Zoom mode (`Shift+Z`, a strip toggle remembered per viewer; Ctrl+drag always draws the box); double-click autoscales all lanes and fits x; `F` fits; Backspace and Shift+Backspace walk 50 views. The x span cannot drop below 8 sample spacings or 1e-12 of the full span.
- The plot fills the document at any width from 360 px (today a fixed 1100 px canvas).

**AXS-09 Corner and run overlay** (core)
- Given corner files with identical trace names (`tt-27C-1.8V.csv`, `ss-125C-1.6V.csv`, `ff--40C-1.95V.csv`), when I choose Overlay run... and pick files, then each selected trace (the selected traces or the focused lane; default all visible) is drawn once per run. `Colour by: trace | run` is automatic: colour identifies the run when two or fewer traces are visible and the trace otherwise, and line style (solid, dashed, dotted, dash-dot, long dash, dot-dot-dash, cycling) always identifies the run as the second channel. Up to 64 runs may be shown (a PVT matrix is 45, Monte Carlo more): from 7 runs lines turn thin and translucent, a min-max band across runs is drawn and the worst-case run is highlighted; ordered parameters (temperature, voltage) use a sequential ramp. The legend gains one chip per run, labelled from the file stem when it matches `<process>-<temp>C-<volt>V` (`ff · -40 °C · 1.95 V`), otherwise the file name, each with a visibility toggle. The main run is the reference and cannot be removed. Above 64 runs the picker says `Showing 64 of {n} runs`.
- With the cursor, each trace's readout shows every run's value and the spread (max minus min). Runs with another x kind are refused (`These runs use different x axes`); a trace missing in a run is skipped and listed in a chip. Overlay CSV export is long format (`run,x,trace,value`), never silently resampled, because the runs' adaptive time grids differ.
- The host supplies the candidates (`overlayCandidates: {label, src}[]`, from the project's recorded runs and `pvt/` folders); the viewer fetches each through the same worker.

**MRK-08 Dual cursors with readout grid** (core)
- Given a click (cursor A) and a Shift+click (cursor B), then the grid shows, per visible trace, `A`, `B` and `Δy`; below it `Δx`, `1/Δx` (a frequency when x is time) and `slope = Δy/Δx` for the selected trace (on a log x axis: ratio, decades, octaves and unit per decade, AXS-04). Values between samples are interpolated and marked with a hollow dot on the trace and the word `interpolated` in the readout; values at a sample get a filled dot. Cursors drag; the arrow keys move the active cursor by one sample of the selected trace.

**MEA-02 Window statistics** (core)
- Given cursors A and B (or the visible window with fewer than two), then for each visible trace: minimum, maximum, peak-to-peak, mean, RMS, integral (trapezoid) and the times of minimum and maximum over [A, B], with the definition printed (`Mean over the span, trapezoidal`; RMS is the square root of the trapezoid of the squares, which is what is printed).
- Test: a sine of amplitude 1 over an integer number of periods gives RMS 0.7071 within 0.2 % and mean 0 within 0.01; a ramp's integral is exact; a jittered grid of 12 points per period holds the same 0.2 % (reviewer: the trapezoid of squares gives -0.55 %, +0.10 % and +0.02 % at 6, 10 and 20 points per period, the exact integral of the piecewise-linear signal -3 % at 10, so the quadrature is named); statistics over [A, B] of 1 M samples use prefix sums and take at most 16 ms (B21).

**MEA-03 Level crossings** (core)
- Given a trace and a typed level (default: 50 % between base and top), when I choose Crossings, then Measure lists the crossings inside the span (rising, falling or either), `N` and `Shift+N` move cursor A to the next and previous crossing, and crossing times use linear interpolation. Test: a 1 kHz sine crosses 0 every 0.5 ms within 1 µs; a trace that never reaches the level says `Level not reached in this span`.

**MEA-04 Edge measurements** (core)
- Given a selected trace and a span, then Measure shows base (the value at cursor A), top (the time-weighted median of the last 20 % of the span, checked for flatness: a tail that leaves top ± the settling band (x % below, default 2 % of the amplitude) prints `No settled level in the span` instead of a number, and the panel says why; the other measurements that need a level keep a tail range of at most 1 %), amplitude, rise time and fall time between 10 % and 90 % of the amplitude (20/80 selectable), overshoot and undershoot ((max - top) / amplitude), settling time (the last time the trace is outside top ± x %, default 2 %), the delay to a second trace at 50 % of each amplitude, and the maximum slew rate in the span. A histogram mode (at least 256 bins, time-weighted) is an option for traces without a clean tail. Every number prints its levels and thresholds, and the base, top and 10/90 lines are drawn on the plot. Crossing times use linear interpolation.
- Test (tolerances in percentage points of the amplitude, not relative): an RC step of 1 V gives a 10-90 rise time of 2.197·RC within 1 % and 0 % overshoot; second-order steps with ζ = 0.1, 0.3 and 0.7 over spans of 1, 2 and 5 ringing cycles and a settled span give the analytic overshoot exp(-πζ/√(1-ζ²)) within 1 point when the span holds the peak and the settled tail (reviewer: a 100-bin histogram read 38.2-40.1 % for 37.2 % and 359-531 % for 72.9 % at ζ = 0.1); the same measurements on the recorded ngspice runs agree with their `.meas` results where those exist.

**MEA-05 Frequency-response readouts** (core)
- Given a dB lane (or a `mag(...)` trace) over frequency, then Measure shows: gain at the cursor frequency, DC gain (the lowest-frequency sample, printed as the reference), -3 dB bandwidth (first frequency where the gain is 3.01 dB under the DC gain, interpolated on log f), every 0 dB crossing (listed; the unity-gain frequency is the last downward one), the peak (a parabola through the three samples around the maximum, dB over log f; an unrefined value is labelled `sampled peak`) and, when a phase lane exists, phase margin and gain margin. A frequency the sweep does not reach prints `Not reached in this sweep` and is never extrapolated.
- Phase conventions: the phase is unwrapped from the lowest frequency (a jump of more than 180° between neighbours is a wrap). φ0 is the loop's DC phase: 0° unless the lowest-frequency phase is beyond ±135°, then +180° or -180° by its sign (an inverting open-loop bench). Phase margin = 180° + φ(f_u) - φ0 at the last downward 0 dB crossing f_u; the panel prints φ0 and a `Loop sign` toggle that flips it by 180°; gain margin is the gain at the frequency where φ(f) - φ0 reaches -180°. (The first draft's `180° + φ(f_u)` printed 231.9° for an inverting two-pole stage whose true margin is 52.0°, reviewer; `ngspice.py` writes the principal-value phase, `180/PI*ph(...)`, with no unwrap.)
- Test: the one-pole fixture gives f(-3 dB) = 1/(2πRC) within 0.5 % with 20 points per decade or more (0.66 % at 10, 2.6 % at 5, reviewer; the workbench default is 40); an integrator fixture gives the unity-gain frequency within 0.5 % and a phase margin of 90° ±1°; an inverting two-pole stage (A0 = 1000, poles at 1 kHz and 1 MHz) gives 52° ±1°; a phase that starts at -180° gives the same margin; a peaked response with three 0 dB crossings reports the last and lists all three; a sweep that starts above the pole prints `Not reached in this sweep`; a Q = 10 resonance peak is within 0.5 dB.

**MEA-06 Measure across runs** (late)
- Given an overlay of runs, when I open `Measure across runs` and choose measurements (value at the cursor, min, max, mean, gain at a frequency, bandwidth, unity-gain frequency, phase margin), then a table lists one row per run and one column per measurement, computed per run in the worker with the same definitions; Copy and CSV export it. Test: three corner files give the values computed directly on each file.

**MEA-01 on analog traces** (core)
- Given an analog trace and a threshold (default 50 % between base and top), then Measure shows period, frequency, duty, pulse width and the delay to a second trace, with the threshold printed, using the crossings of MEA-03. Test: a generated PWM of known period and duty into an RC gives them within one sample interval.

**MTH-01 and MTH-02 Math traces** (core, analog)
- Given the expression field (`X`), when I type `v(outp) - v(outn)`, `v(out) / v(in)`, `-i(vdd)`, `abs(i(vdd))`, `v(out) * i(vdd)`, `db(v(out) / v(in))` or `deriv(v(out))`, then a computed trace appears in the lane of its unit (colour and style like any trace, a `ƒ` mark in the legend) and updates when the data reloads or a run is overlaid (the expression is evaluated per run). The parser is hand-written recursive descent for `+ - * / ^`, unary minus, parentheses, trace names, numbers with SI suffixes and the functions `abs sqrt log10 db deriv integ`; no `eval` and no `Function`; an invalid expression shows the character position. Units follow the arithmetic (V·A is W, V/V is a ratio, `deriv` of V is V/s, `integ` of A is C); an unknown combination is unitless. Traces on different x grids are interpolated onto the first operand's grid. Computed traces export to CSV (flagged), are stored as text in the view (`exprs`) and offer no probe (`No source for a computed trace`).
- Test: grammar and precedence cases, the error position, the unit table, a differential trace of two shifted sines against the analytic result within 1e-9, and no code path that evaluates a string.

**MTH-03 FFT and spectrum** (late, analog; first on the cut list)
- Given a transient trace and a span [A, B], when I choose FFT, then the span is resampled from the adaptive SPICE time base to a uniform grid (N the next power of two at or above twice the sample count, at most 2^20), windowed (Hann by default, rectangular selectable), and plotted as dB over frequency in a new lane with the resolution `1/T`, the fundamental and the THD of the first ten harmonics printed. First-party radix-2 code, no dependency.
- Test: an irregularly sampled 1 kHz sine puts the peak within one bin of 1 kHz; a sine with a 5 % third harmonic reports THD 5 % ±0.5 %.

**AXS-10 Min/max decimation** (core)
- Given 1 M samples × 6 traces fully zoomed out, then each pixel column draws the min-max envelope of its samples, so a one-sample spike of 1000 times the signal amplitude stays visible. The envelope is brute force first; a lazily built pyramid (fan-in 16, +13 % memory) is added only if B11 fails on the generated 1 M × 6 file (late: no recorded analog file exceeds 39,185 rows). At finer zoom the samples themselves are drawn, with markers when samples are 12 px or more apart. First paint of 1 M × 6 takes at most 1.0 s (today 2.2 s) and interaction stays within one frame.
- Test: the envelope equals brute-force min and max for random windows and traces (and the pyramid, if built, equals the brute force).

**AXS-12 Logic rows** (late)
- Given a trace whose values sit on two rails (CLK, RST and PWM in the real corner file), when I choose `Show as logic`, then it moves to a 32 px row of the Logic lane drawn as a digital step with the threshold at 50 % between its minimum and maximum, and its analog value stays in the readout.

### 3.3 Both: engine, persistence, export, integration, keyboard, accessibility, states

#### Engine and performance

**PRF-01 Worker parse and columnar store** (core)
- Given the generated 10 M-change file (186 MB) served by the service, when it opens, then the signal tree is visible within 250 ms of the first byte, the rows are drawn when parsing completes (at most 3 s; 1.03 s measured), no main-thread task exceeds 50 ms while loading, and the model's typed arrays total `4·changes + Σ payload + 8·timestamps` bytes within 1 % (8.13 per change measured; aliases cost nothing; B6).
- Given a cancel at 300 ms, then the worker is terminated at once (no partial model is wanted) and the state is Cancelled within 100 ms even with a full credit window (a cooperative `cancel` message exists only for the memory-limit path, which keeps a partial model); after dispose the transferred buffers report `byteLength` 0.
- Given a consumer slower than the producer, then the bytes in flight never exceed the credit window (8 MiB) and the main thread stops reading the response while the credit is spent (protocol test with a slow consumer).
- Given the 40 fixtures at chunk sizes 1 MiB, 7 bytes and 1 byte, then every parse equals `manifest.json` (signals in order, each change with its exact decimal time and canonical value, issues, dump regions). The chunk size never changes a result.
- Given no `Worker` (jsdom, tests), then the same parser runs on the main thread in slices of at most 8 ms with identical results.
- Given a CSV of 1 M rows × 5 traces, then it parses in the worker in at most 1.0 s (343 ms measured) into one `Float64Array` per column.
- Given the compatibility prop `source: string`, then the text is encoded and transferred (never cloned) and the result equals the URL path's.

**PRF-02 Canvas renderer** (core)
- Given a 1,000-signal file, then the viewer holds at most 600 DOM elements at any time, whatever the number of changes or declared signals (tables closed; an open table adds at most 100 rows).
- Given `devicePixelRatio` 1, 1.25, 1.5 and 2, then each canvas backing store comes from the observer's `devicePixelContentBoxSize` (falling back to `round(cssWidth × dpr)`), so a one-pixel line is one device pixel at the common Windows scales of 125 % and 150 % too (one Playwright pixel check at `deviceScaleFactor` 1.25); a resize redraws within one frame; `contextlost` is answered by redrawing on `contextrestored`; a hidden document stops drawing and releases its backing stores.
- Given the theme changes (dark, light, contrast), then both canvases redraw within 100 ms with the new `--wave-*` values and no reload; under `forced-colors: active` the palette resolves to system colours.
- Given the sources, then no file under `app/src/wave/` or the two wrapper components contains `#rgb`, `rgb(`, `rgba(`, `hsl(`, `hsla(` or a named colour in a style or a draw call (scan test), and every `--wave-*` variable the code reads exists in all three theme blocks.
- Drawing is scheduled with `requestAnimationFrame`, coalesced, and an idle viewer draws nothing.

**PRF-03 Level of detail** (core, digital)
- Given a scalar row with 600,000 changes in 1,000 px, then every pixel column with two or more changes is a density block (never an alias of a few edges), a column with one change draws that edge at its sub-pixel position, and hovering a block says `142 changes here`. A bus column with several values is a "many values" hatch with the same count.
- Test: for random windows the per-column counts sum to the count found by two binary searches (no change lost), and a row issues at most twice as many draw calls as it has columns.

**PRF-04 Budgets and benchmark** (core): the budgets of section 6 are enforced by tests; counters and sizes in `npm test`; timings with a 3 times margin in the e2e suite; the millisecond figures of unit-level budgets (B12, B18, B21) only as non-gating records of `scripts/wave/perf.mjs`. A failing budget fails the build.

**PRF-05 Subset load and memory budget** (core)
- Given a file over 1 GiB, or whose projected model (computed at 5 % and 10 % of the bytes from the widths in the header and the model bytes so far per byte read) exceeds the budget, when it opens, then the header is parsed (tree visible within 100 ms), the Limit state `large` is shown and Choose signals opens the tree with checkboxes (default: the top scope and the clock rows). One pass keeps only the chosen signals. On the real 2.39 GB trace with 5 % of the signals: at most 10 s (6.8 s measured) and at most 200 MB (141 MB). Adding a signal that is not in the subset offers `Load {n} more signals`: another pass that keeps the previous subset, with progress and cancel (about 6.8 s on the 2.39 GB trace), so a large trace stays explorable. The chosen subset is derived from the saved rows and stored in the view, so reopening does not ask again.
- Given a memory budget, when parsing would exceed it, then the parse stops with `memory-budget` (no crash), keeps what it has and shows Limit state `budget`. The budget covers the peak, not only the final model: model, builder growth and the in-flight credit window (the builder grows by resizable `ArrayBuffer` and ends with `transfer(exactLength)`, or counts first above 256 MiB; peak at most 1.5 times the final model, B6b, measured from outside the process in W2).
- Budget = clamp(12.5 % of the available RAM the service reports (`GET /api/v1/system/memory`, 5.11), 512 MiB, 2 GiB); without the route `navigator.deviceMemory` (16 in the pane's Chromium 156, so "capped at 8" does not hold there; WebView2 158 is checked in W8), else 4 GiB. Beta default: 1 GiB. One budget is shared by every document through the model cache (5.4): hidden documents are evicted first, a second view of the same trace shares the model, and a reload builds the new model before dropping the old one unless the old one is over 25 % of the budget.

**PRF-09 Untrusted-input hardening** (core)

| Limit | Value | Over the limit |
|---|---|---|
| Declared signals | 500,000 (100,000 if B20 fails with the packed header) | Limit state M3 |
| Scope depth | 64 | deeper scopes are flattened, issue recorded |
| Name length | 4,096 characters | cut, issue recorded |
| Vector width | 65,536 bits | variable skipped, issue recorded |
| One token | 1 MiB | parse stops, `token-too-long` |
| Issues kept | 100 (the rest counted) | `{n} lines skipped` |
| File size | 8 GiB | Limit state M3 |
| Analog rows / columns | 20,000,000 / 512 | Limit states M5 / M6 |
| Saved view | 1 MiB, 5,000 rows, 200 markers, 512-character strings | rejected or trimmed, `Saved view not applied` |

- Given each fixture truncated at every byte offset (files under 8 KB), randomly byte-flipped and with random tokens inserted (seeded, 2,000 cases per fixture family), then the parse never throws to its caller, finishes within 10 steps per input byte (a step is one token consumed or one state transition, counted), and the model invariants hold (times strictly increasing, indexes in range, widths at least 1).
- Given a 1 GiB file with no newline, then the parse stops at the token limit without allocating beyond the budget.

#### Persistence

**PER-01 View file and session memory** (core)
- Given rows, groups, radices, value names, colours, markers, cursors, zoom, lanes and expressions, when I choose Save view, then `waveform-views/<key>.sbview.json` is written through the project file API (UTF-8, LF, two-space indent, sorted keys, no timestamps, so diffs are stable) and the unsaved dot clears; opening the same trace later restores the view. A unit test round-trips every field of `WaveViewState`. If the write fails (read-only folder, conflict, disk full) the dot stays and the status says `Could not save the view. {reason}. The file was not changed.` (tested on a read-only folder).
- Given a hand-written file with unknown fields, wrong types, 50,000 rows or 5 MB, then it is rejected or trimmed by the schema, the viewer opens with the default view and the chip `Saved view not applied` appears; the file is never overwritten except by an explicit Save.
- Without an explicit save the session memory (`localStorage`, key `nanomuck.wave.view.v1:<project>:<key>`, debounced 1 s, every access in try/catch) restores the last state, together with the SHA-256 prefix of the view file it was based on. Precedence on open: focus request (temporary); then the saved view file if its hash differs from the stored one (a teammate's `git pull`; the chip says `Saved view updated`); else session memory; else the saved view; else the smart default. Save and Revert clear the memory entry; unsaved edits at close live only in session memory and never reach the project. The memory keeps at most 30 views and 2 MB in total (least recently used first; a quota error evicts and retries once; unit test).
- Key: the project-relative artifact path for run outputs together with the analysis kind (`tran`, `ac`, `dc`, `mc`, `postlayout`, or the testbench id), because several results of one project share a file name (`waveforms.csv`; a `$dumpfile` shared by benches) and must not share a view; the job id is excluded so a re-run finds the same view; the project-relative path for project files. File name: the key with characters outside `[A-Za-z0-9._-]` replaced by `_`, cut to 80 characters, with `-<first 8 hex of SHA-256(key)>` appended whenever anything changed. Rows are stored by row key (full hierarchical path plus range text); times as decimal strings in timescale ticks.
- Given a view with a `fingerprint` (kind, x-axis name, timescale and a hash of the sorted signal or trace names), when it is opened on data whose kind, x axis or timescale differs, or in which more than half the rows are missing, then it is not applied and the chip says `Saved view does not match this file`; otherwise it applies and missing rows become ghost rows (PER-02). `waveform-views/` is documented in `docs/PROJECT_FORMAT_AND_UPGRADE_POLICY.md` (W6).

**PER-02 Reload on re-run keeps the view** (core)
- Given a viewer with zoom, cursors, markers and rows, when the same trace is produced again (a new job with the same artifact name, or the file changes), then the new data loads in place with the same window, cursors, markers and rows. Rows whose signal no longer exists stay as dimmed ghost rows (`not in this run`, no wave) and the chip `2 rows missing` lists them; new signals are not added by themselves; the view never resets silently. The new model is built before the old one is dropped (unless the old one is over 25 % of the budget), and a view whose fingerprint no longer matches is handled as in PER-01. Reload takes at most 1.2 times the first load.

#### Export

**EXP-01 PNG export and copy** (core)
- Given any view, when I choose Export > Image, then a PNG of names, values, waves, ruler, cursors, markers and flag is produced in the current theme's colours resolved to concrete values at export time, at device ratio 2, at most 8,192 px per side (`Image cut to 8192 px` otherwise), with a caption line (file, time range, timescale) that can be switched off. It is saved through the download mechanism `RunReviewExport` already uses. Copy image puts `image/png` on the clipboard and says `Could not copy the image` on failure. A 1920 × 1080 export takes at most 1 s; names and values (DOM text) are laid out on the export canvas by `export/png.ts`, not screenshotted.
- Test: the bytes start with the PNG signature, the size is as expected and sampled pixels match the palette.

**EXP-03 CSV export** (core)
- Given a digital view, then Export > CSV writes `time_<unit>` and one column per displayed row, one line per time at which any displayed row changes inside the chosen range (the view or the whole trace), the first line carrying every row's value at the range start (so a sub-range is self-contained), values in each row's radix (raw binary on request). More than 1,000,000 lines is refused with `Too many rows to export (limit 1,000,000)`.
- Given an analog view, then x and the visible traces are written at full precision (`Number.prototype.toString`, no prefixes), one line per sample in the range.
- Text cells that begin with `=`, `+`, `-`, `@`, a tab or a carriage return (names, string values) get a leading apostrophe; numbers never do (a signed-radix value such as `-5` is a number; a lone `-`, the VHDL don't-care state, is text and gets the apostrophe). Overlays are written as `run,x,trace,value`.

**EXP-04 Copy values** (late)
- Given a cursor, then Copy values puts `Time<TAB>120 ns` and one `name<TAB>value` line per row on the clipboard, values in the row's radix; with two cursors the columns are A, B and Δ.

#### Integration

**INT-01 Cross-probe** (core)
- Given the follow toggle off (default), when I click a row, then `onProbe` is not called; when I double-click it or press Enter, then `onProbe(path)` is called once with the full hierarchical path without the range (`TOP.tb.count`). With the toggle on, selecting a row calls it once, 150 ms after the selection settles. Until the toggle exists (W3c), a double-click or Enter probes and a single click only selects.
- Analog: `v(out)`, `i(vdd)` and `mag(v(out))` probe themselves; `phase_deg(v(out))` and `db(v(out))` probe the inner trace (today the backend rejects `phase_deg(...)`); a computed trace (T2) shows the control disabled with `No source for a computed trace`.
- The handle's `addSignals(paths)` adds rows (the inverse command) and returns the paths it did not find.

**INT-02 Focus request** (core)
- Given the prop `focus = {id, time, window?, flag?, rows?, banner?}` with an `id` not seen before, then the viewer once: places the primary cursor at `time` (`"end"` allowed), sets the view to `window` (default: five clock periods each side when a clock was identified, else 5 % of the trace each side), adds a flag marker with its label, creates the group `Failure at <time>` with `rows` (the default rows when empty) and expands it, and shows `banner` until dismissed. The same `id` again does nothing; a new `id` replaces the previous flag and group. Only viewport, cursor, flag and group are overridden; the rest of the view is kept.
- `time` is `{value: string, unit?}` in decimal text (exact above 2^53); without a unit it is in timescale ticks.
- A `counterexample.vcd` of a failed proof opens at its last step with `time: "end"`; naming the violated property is T2 (INT-06).

**INT-03 Viewer-document adapter** (core)
- Given the redesign's host (or none), then the document exposes `getState()` (JSON-serialisable `WaveViewState`), `setState()`, `getViewport()` and `setViewport()` with `onViewChange(state)` (so the shell can keep two documents on one time axis, Split right as Compare), `focus()`, `addSignals()`, `commands()` (id, title, key, enabled, reason, for the strip and the palette), `exportImage()` and `exportCsv()`, and the props `onStatus({title, subtitle})`, `onShowRaw`, `onRequestExpand`, `hidden` (a hidden document stops drawing and releases its canvases), `toolsHost?: HTMLElement` (the toolbar renders into the host's strip by portal; without it the viewer draws its own compact toolbar). Esc cancels what it can and otherwise bubbles to the shell, so an Expanded document can be restored from the keyboard. A minimal run header is part of the contract: the (i) popover shows file name and size, span, producer, signals declared and shown, changes, and Show raw output. A stub host test mounts it at 360 × 240, calls every method and checks the contract. `source?: string` and `onProbe?` keep working; every new prop is optional. Dialogs use the shell's Dialog when it lands; until then the viewer's own dialog has the same scrim, focus trap and focus return.

**INT-04 Run header** (late; the minimum header is in INT-03): (i) opens a popover (not a paragraph) with file name and size, producer and version (`$version`), timescale, time span, signals declared, shown and aliased, change count, corner tag (analog, from the file stem), load time, and Show raw output. The line behind it reads `<name> · <span>`.

**INT-05 First failure time and message** (core, service)
- Given recorded Verilator 5.020 and Icarus 12.0 logs of failing runs, when the service parses a job's log, then it returns the first failure `{time: {value, unit, source}, message, signals?, source?: {path, line}}`. A time is accepted only from a simulator banner or message that carries an explicit unit (Icarus `$finish called at 1230 (1ps)`, from knowledge; a `Time:` line when the Verilator version prints one; a message token such as `1230 ns`), and a message-derived time is marked `from message`. Without one the route returns no time (never a guess).
- Measure first (W7 step 1): run one failing variant of each shipped example on a private profile and record whether Verilator 5.020 and Icarus 12.0 print a time for `$fatal`, `$stop` and `assert`. No testbench under `examples/` prints `$time`, `$realtime` or `%t` today, so this decides what S-FAIL can promise. When a log shows an abort (`$fatal`, `$stop`, `Aborting...`) but no time, "Open failing check" opens at `Run stopped at <last time in the trace>`, a fact read from the VCD and labelled as such, not a failure time; otherwise the banner is `No failure time in the log`. Putting a time print into the shipped testbenches is the owner's call (Q18). Logs are recorded by running the flow from source on a private profile without writes to the managed distribution; where that is impossible the fixture is hand-authored from the documented format and labelled synthetic.
- Test: fixtures for an assertion, `$error`, `$fatal`, `$stop`, `$finish` with and without a time, a unit mismatch (`1230` in ps against a ns trace), and a log that only contains the word "fail" (no event).

**INT-07 Open in GTKWave** (late): the Limit states M3 and M4 and the strip menu offer `Open in GTKWave` when the host passes `onOpenNative`; without the callback the action is absent. When GTKWave is not installed (the managed runtime lists the package without a version and has no `fst2vcd`), the action shows state M7 with `Set up tools` instead of failing.

#### Keyboard map (NAV-06) and pointer map

Keys act only while the viewer has focus, never at document level (WCAG 2.1.4 is met by this scoping), and never while an editable control (`input`, `textarea`, `select`, `contenteditable`) has focus or while an IME composition is active (`isComposing`), so typing `cnt` in the filter presses no command. Keys are matched by `event.key` with an `event.code` fallback for the bracket, slash and comma pairs (tests for de-DE and fr-FR layouts), and the shortcut sheet shows the keys of the current layout. The map is data in `state/keymap.ts`; a test asserts that no two commands of one mode share a key and that none uses a shell key (Ctrl+B, Ctrl+M, Ctrl+W, Ctrl+Shift+P, Alt+1 to Alt+4, Alt+M, F6, Ctrl+Tab). W3c verifies on the installed runtime under CDP (7.7) that `F3`, `Ctrl+G` and `Backspace` reach the page, and W8 repeats it in the Tauri shell or by the owner's checklist; any that do not are rebound. Every command also has a menu path. Esc cancels in this order: a drag, an open popover, the second cursor, the selection; with nothing to cancel it bubbles to the shell.

| Group | Command: key |
|---|---|
| Time | fit: `F`; zoom in: `+` or `=`; zoom out: `-`; previous / next zoom: `Backspace` / `Shift+Backspace`; zoom to cursors: `Z`; region mode: `Shift+Z`; pan: `PageUp` / `PageDown`; start / end: `Home` / `End`; go to time: `G` |
| Cursors (digital) | previous / next change: `ArrowLeft` / `ArrowRight`; previous / next rising edge: `Shift+ArrowLeft` / `Shift+ArrowRight`; falling: `Ctrl+ArrowLeft` / `Ctrl+ArrowRight`; second cursor, then swap active: `C`; remove second: `Shift+C`; snap: `S`; find value: `V`, then `Enter` (`Shift+Enter` the other direction); later / earlier match: `F3` / `Shift+F3` |
| Cursors (analog) | step one sample: `ArrowLeft` / `ArrowRight`; second cursor, swap: `C`; remove second: `Shift+C` |
| Markers | add: `M`; previous / next: `[` / `]` or `,` / `.`; table: `Shift+M`; rename: `F2` |
| Rows (digital) | select previous / next: `ArrowUp` / `ArrowDown`; extend: `Shift+ArrowUp` / `Shift+ArrowDown`; move: `Alt+ArrowUp` / `Alt+ArrowDown`; remove: `Delete`; group: `Ctrl+G`; radix next / previous: `R` / `Shift+R`; expand bus: `E`; add signals: `A`; filter: `/` |
| Lanes (analog) | log x: `L`; log y (focused lane): `Shift+L`; dB (focused lane): `D`; autoscale: `A`; pan or zoom mode: `Shift+Z`; expression field: `X`; next / previous crossing: `N` / `Shift+N`; toggle selected trace: `Space`; select trace: `ArrowUp` / `ArrowDown` in the legend |
| View | measure panel: `K`; values table: `T`; undo / redo of view edits: `Ctrl+Z` / `Ctrl+Shift+Z`; shortcut sheet: `?`; cancel: `Esc` |

Pointer (digital): click places the cursor; Shift+click the second; drag pans (region mode: drag zooms to a region; Ctrl+drag always does); Ctrl+wheel and pinch zoom at the pointer; a plain wheel scrolls the rows and zooms only when every row fits; Shift+wheel and middle-drag pan; wheel over the name or value column scrolls rows; right-click or the context-menu key opens the row menu (radix, names, colour, group, expand, remove, copy path). Pointer (analog): click cursor A, Shift+click cursor B, drag pans (Zoom mode: draws a box; Ctrl+drag always does), Ctrl+wheel zooms x, a plain wheel zooms x while the lanes fit, wheel over an axis gutter zooms that lane's y, double-click autoscales. The sheet lists this map.

#### Accessibility

**ACC-01 Colour-blind-safe palette and non-colour cues** (core)
- Given the three themes, then each of the eight `--wave-trace-*` colours reaches 3:1 against `--wave-bg`, and a unit test simulates protanopia, deuteranopia and tritanopia and asserts a pairwise CIE76 distance of at least 20 between all palette entries. If eight colours cannot meet it, the palette shrinks to the largest set that does (at least six) and the non-colour channel carries the rest.
- Non-colour channel: x is hatched and z dashed; buses carry their value text; analog traces rotate line styles (solid, dashed, dotted, dash-dot, long dash, dot-dot-dash), draw sample markers (circle, square, triangle, diamond, cross) when samples are 12 px or more apart, and show a direct label at the right end of the trace when a lane has at most six traces; legend swatches show the line style.

**ACC-02 Full keyboard operation** (core)
- Given only a keyboard, then every pointer feature has a key or a menu path (the tests in section 7 walk S-BEG, S-FAIL and S-ANA by keyboard), focus order is strip, signal list, wave, overview, tables, the focus ring (`--focus`, 2 px) is visible on every stop, the list uses a roving tabindex, and nothing traps focus. `Tab` leaves the canvas; arrow keys act inside it.

**ACC-03 Screen-reader readout and values table** (core)
- The canvas keeps `role="img"` and the name `Simulation waveform, {shown} signals over {span}` (analog: `Analog waveform, {n} traces over {span}`) but is not focusable. The one focusable control of the wave pane is the time cursor: `role="slider"` named `Cursor time`, `aria-orientation="horizontal"`, `aria-valuemin`, `aria-valuemax` and `aria-valuenow` in ticks, `aria-valuetext` (`120 ns`) and `aria-keyshortcuts`, so the arrow keys keep their native slider contract and NVDA and JAWS switch to focus mode by themselves (a focusable `img` would leave the arrows to the browse cursor). A polite live region (debounced 300 ms) announces the cursor time and the values that changed.
- The values table is the primary screen-reader path: `T` or the Table button swaps the canvas pane for a real `<table>`: caption `Values at 120 ns`, columns Signal, Value, Changed, Next change (analog: Trace, Unit, A, B, Δ, Min, Max); a second table lists the changes of the selected row inside the view (at most 100 rows with `Show more`, each a button that moves the cursor). Neither table exists in the DOM while hidden. Everything the canvas shows can be read and operated here.
- The `.wave-cursor-bar` element stays (single line, one row high): the time and up to four `name = value` pairs (selected rows first, then displayed order), then `+N more`. Tests that pinned the SVG viewer or the old focusable `img` (`WaveformViewer.ui.test.tsx`, `ide.spec.ts`) are rewritten on purpose (7.3).

**ACC-04 Contrast, forced colours, reduced motion, scaling** (core)
- Text is 4.5:1 and cursors, boundaries and focus are 3:1 in all three themes (a test computes the pairs from the theme blocks). Under `forced-colors: active` the canvas uses system colours and keeps the non-colour channel. Under `prefers-reduced-motion: reduce` there is no animation (the viewer has none by default; this guards later work). Icon-only targets are the shell's `--h-ctl` (28 px) and nothing is below 24 px. At 200 % zoom the page has no horizontal scroll (the plot pans inside). Font sizes come from `--fs-*` tokens read at draw time; the zoom range 90-150 % of the shell is honoured.

#### States (STA-01..04) and exact microcopy

Rules (from `UI_DESIGN_V2.md`): sentence case, at most 12 words per visible sentence, numbers with units, an error says what happened, what it affects and what to do, and Show raw output is present in Empty-from-file and Error states when the host can show the text and the file holds one. Skeleton rows appear after 300 ms; the document is `aria-busy` while loading; progress is `role="progressbar"`. All strings live in `app/src/wave/ui/strings.ts` and the tests assert them verbatim. `{x}` marks a value.

| Id | State | Title | Line | Actions |
|---|---|---|---|---|
| E1 | No source (the run has no waveform) | `No waveform yet` | `Run a simulation to record signals.` | `Run simulation` (only when the host passes `onRun`) |
| E2 | VCD with no variables (the 21-byte header-only file) | `No signals in this file` | `The run ended before anything was dumped.` | `Show raw output` |
| E3 | Every row removed | `No signals shown` | `Add signals from the signal list.` | `Add signals` |
| E4 | CSV with a header and no rows | `No data rows` | `This file has a header and no numbers.` | `Show raw output` |
| E5 | Every trace hidden | `No traces shown` | `All traces are hidden.` | `Show all traces` |
| E6 | Filter matches nothing | `No signals match "{q}"` | none | `Clear filter` |
| L1 | Reading, total known | `Reading {name}` | `{read} of {total}` | `Cancel` |
| L2 | Reading, total unknown | `Reading {name}` | `{read} read` | `Cancel` |
| L3 | Header ready, values loading | tree visible; status `Reading values: {pct} %` | none | `Cancel` |
| L4 | Reading CSV | `Reading {name}` | `{n} rows` | `Cancel` |
| L5 | Cancelled | `Loading cancelled` | `{name} was not loaded.` | `Load again`, `Choose signals` (when the header is known) |
| L6 | Reloading after a re-run | old data stays; chip `Reloading` | none | none |
| L7 | Loading more signals | `Reading {name}` | `Adding {n} signals · {pct} %` | `Cancel` |
| R1 | Not a VCD | `Not a VCD file` | `{name} has no VCD header.` | `Show raw output` |
| R2 | CSV without a numeric column | `Not an analog result` | `{name} has no numeric columns.` | `Show raw output` |
| R3 | Network failure | `Could not read {name}` | `The service stopped sending the file.` | `Retry`, `Show raw output` |
| R4 | HTTP error | `Could not read {name}` | `The service answered {status}.` | `Retry`, `Show raw output` |
| R5 | Worker failed or silent for 10 s | `The waveform reader stopped` | `Your project was not changed.` | `Retry`, `Show raw output` |
| R6 | Allocation failed | `Not enough memory for {name}` | `Choose fewer signals to load.` | `Choose signals` |
| R7 | A file without a byte | `This file is empty` | `{name} has no content. Run the simulation again. If it stays empty, check $dumpfile in the testbench.` (an analog result: `{name} has no content. Run the simulation again.`) | none |
| M1 | Large: size over 1 GiB or projection over the budget | `{name} is large ({size})` | `All {n} signals need about {proj}. Choose which to load.` | `Choose signals`, `Open in GTKWave` |
| M2 | Budget reached while parsing | `Memory limit reached` | `Loaded up to {time} of {end}. Choose fewer signals to see the rest.` | `Choose signals`, `Keep partial view` |
| M3 | Over the ceiling | `{name} is too large for this viewer` | `Files over 8 GB open in GTKWave.` (or `More than 500,000 signals.`) | `Open in GTKWave` |
| M4 | FST or other binary (by extension on the host's open path, no fetch; or a `.vcd` whose first 24 bytes are not text) | `{name} is an FST file` | `This viewer reads VCD and CSV. GTKWave opens FST.` | `Open in GTKWave` |
| M5 | CSV over 20 M rows | `{name} has {n} rows` | `The limit is 20 million rows.` | `Show raw output` |
| M6 | CSV over 512 columns | `{name} has {n} columns` | `The limit is 512 traces.` | `Show raw output` |
| M7 | GTKWave chosen but not installed | `GTKWave is not installed` | `Set up the tools to open this file there.` | `Set up tools` (host `onSetupTools`) |
| N1 | Document under 300 × 160 px | `Make this panel larger` | `The waveform needs 300 by 160 pixels.` | `Expand` (host `onRequestExpand`) |

Warning chips (status line, never blocking; each is a status button that opens a popover (the shell kit's chips are information, not controls; reviewer)): `Incomplete file` (`{name} ends at {time}. Everything before it is shown.`), `{n} lines skipped` (`{n} lines were not valid VCD. First: line {k}.`), `Time order fixed` (`{n} timestamps went backwards and were clamped.`), `Times are approximate` (`Times above 9,007,199,254,740,991 ticks lose precision.`), `{n} rows missing`, `Saved view not applied` (`{reason}. The file was not changed.`), `Phase file does not match`, `{n} points are not shown on a log axis`. Other strings: `Already shown`, `No later change`, `No earlier change`, `No match for {value}`, `{k} matches`, `Wrapped to the first match`, `Not a time (try 120 ns)`, `Not a valid pattern`, `Image copied`, `Could not copy the image`, `Image cut to 8192 px`, `Too many rows to export (limit 1,000,000)`, `Edges apply to single-bit rows`, `Too wide for decimal`, `No source for a computed trace`, `Failed at {time}: {message}`, `No failure time in the log`, `Run stopped at {time}`, `Saved view updated`, `Saved view does not match this file`, `Could not save the view. {reason}. The file was not changed.`, `{n} signals are constant or idle`, `clock: {name}`. Choose signals dialog: title `Choose signals to load`, summary `{k} of {n} signals · about {proj}`, buttons `Load` and `Cancel` (and `Load {n} more signals` when a signal outside the subset is added); Load is disabled with the reason `Over the memory limit` when the projection exceeds the budget.

Acceptance (STA-01..04): Given each row above, when its condition is produced by a fixture (`26-empty`, `27-header-only`, `28-not-a-vcd`, `17-truncated-*`, a 24-byte FST header, a generated large file with a tiny budget, a failing fetch, a killed worker), then the state shows exactly these strings, the listed actions work, the project is unchanged, and Show raw output calls `onShowRaw`.

### 3.4 T2 and T3

T2 (v2.1, 48 rows) is scheduled after the T1 evidence; criteria are written when a row is scheduled. The owner-named FFT and math traces moved to T1 (3.2).

| Area | T2 rows (id: title) |
|---|---|
| Navigation | NAV-09 clock-cycle ruler and bands; NAV-10 marker-to-marker navigation; NAV-14 relative time (zero at a marker or cursor) |
| Signals | SIG-06 nested groups; SIG-08 alias rows; SIG-10 custom bit slices; SIG-11 virtual buses; SIG-14 port and type filters; SIG-16 row height and compact mode |
| Formats | FMT-06 instruction decoders; FMT-07 fixed-point, float and offset; FMT-08 bus as analog trace; FMT-09 protocol decoders |
| Markers | MRK-05 measure by dragging; MRK-07 auto-markers from search and failures; MRK-09 cursor attached to a trace; MRK-10 horizontal cursors; MRK-11 cursor stepping across runs |
| Measure and search | MEA-07 import simulator `.measure` results; MEA-10 group delay; SRC-02 multi-condition search; SRC-03 highlight all matches; SMP-01 value just before the clock edge (what the flop captured); SMP-02 sample-on-clock table |
| Analog | AXS-03 dual y axes (moving traces between lanes is T1); AXS-08 XY mode; AXS-11 interpolation and sample markers |
| Math | MTH-04 calculus and filtering functions |
| Compare | CMP-01 overlay two digital runs; CMP-02 mismatch highlighting; CMP-03 expected-value overlay; CMP-04 spec bands and masks; CMP-07 difference traces |
| Export and views | EXP-02 SVG export; EXP-05 copy as WaveDrom; EXP-06 save selection as a smaller VCD; EXP-07 export markers and measurements; EXP-08 export a GTKWave save file; PER-03 named view presets; PER-04 import GTKWave save files |
| Formats in | PRF-06 raw and FST ingestion (including `.vcd.gz` through `DecompressionStream`); OPN-01 open a file from disk (picker or drop, read by the worker with `File.stream()`, no service round trip) |
| Integration | INT-06 failure and event track; INT-08 schematic and netlist cross-probe; INT-09 learning workbench live link; INT-10 command palette entries |
| Access | ACC-05 touch and trackpad gestures; ACC-06 full transitions table (ACC-03 ships a minimal change list) |

T3 (24 rows, later or never): NAV-11 follow live simulation, NAV-12 split time viewports, NAV-13 animated zoom and pan, SIG-17 hide or solo rows, SIG-18 array and memory viewer, SIG-19 signal badges, FMT-10 number formatting options, FMT-11 scripted translators, FMT-12 auto-derived enums, MRK-12 shared cursor time across viewers, MRK-13 bookmarks, MEA-08 bit-field statistics, MEA-09 eye and jitter statistics, SRC-04 expression search, SRC-06 trigger-style alignment, AXS-13 mixed-signal lanes, AXS-14 polar and Smith charts, MTH-05 digital virtual signals, MTH-06 corner statistics, CMP-05 time offset alignment, CMP-06 automatic signal matching, PRF-07 live incremental loading, PRF-08 parse cache, INT-11 external control protocol. The UI documentation says plainly that eye diagrams, Smith and polar charts, FSDB and other vendor databases, scripted translators and multi-page print are not planned.

## 4. UX

### 4.1 Layout inside a document of 360 px to full width

The viewer is a centre-region document (`UI_DESIGN_V2.md`, section 1): at least 360 × 240 or the shell opens it Expanded; under 300 × 160 it shows only state N1 and an `Expand` action. Layout follows the **container** width (a `ResizeObserver` on the document root; never a viewport media query, because the same viewer sits in one or two columns).

```
wide, 720 px and up
+--------------------------------------------------------------------------+
| strip (shell): Fit  - +  Region | Cursor  Markers  Measure  Find | Add  Table  Export  (i)  ... |
+---------------------+----------+-----------------------------------------+
| names (sticky)      | values   | ruler   0          20 ns          40 ns |
| clk                 | 1        | __|-----|_____|-----|_____|-----|____  |
| rst                 | 0        | xxxxxxx_____________________________    |
| count [3:0]         | 0x5      | [0x0][0x1][0x2][0x3][0x4][0x5]          |
+---------------------+----------+-----------------------------------------+
| overview: ||| ||||| |[=== window ===]| ||||                              |
| A 100 ns  B 110 ns  D 10 ns - 100 MHz = 1 cycle of clk     24 of 58 shown |
+--------------------------------------------------------------------------+

narrow, 360 px
+-------------------------------------+
| strip: Fit  Signals (12)  Export (i) ... |
+------------+------+-----------------+
| names 96   | val  | ruler           |
|            | 72   | waves 192 px    |
+------------+------+-----------------+
| status: one line, cursor and delta  |
+-------------------------------------+
```

| Zone | Wide (720+) | Medium (480-719) | Narrow (under 480) |
|---|---|---|---|
| Tools | all in the strip; the rest in the `...` menu | priority tools in the strip, others in `...` | Fit, Signals, Export, (i), `...` |
| Names and values | 160 and 96 px (resizable 96-480 and 72-240) | 128 and 88 | 96 and 72 (the minimum; wave pane at least 192 px) |
| Signal browser | left drawer, 260 px | bottom sheet, 60 % height | popover `Signals (12)` over the document |
| Markers, Measure, Find | right drawer, 280 px | bottom sheet | bottom sheet, full width |
| Overview strip | shown (28 px) | shown | hidden |
| Analog legend | left column, 200 px | 160 px | popover `Traces (3 of 5)` |

Heights: ruler 28 px, one row `--row-list` (32 px comfortable, 28 compact), status line 24 px, overview 28 px. At the minimum 240 px a document shows the strip, the ruler, four rows and the status line; the overview hides under 300 px. There is **one scroller**: rows scroll vertically; time never scrolls (the viewport is the navigation), which removes the audit's P13 case (a 33,980 px wide scroller inside a 159 px tile). Panels in drawers and sheets are lazy: they are not in the DOM while closed.

### 4.2 What is visible by default, and what is one step away

| Level | Content | Reached by |
|---|---|---|
| 0, always | ruler, rows, value column, one cursor with its readout line, status line, Fit, Zoom, Add signals, Table, Export, (i) | nothing |
| 1, one action | signal browser, second cursor, markers and the marker table, find value, radix and colour per row, groups, bus expansion, Measure, Go to time, view save and revert | strip button, row menu, or key |
| 2, menu or key | log and dB axes, typed ranges, thresholds, overlay runs, follow toggle, snap, shortcut sheet, run header | `...` menu, axis popover, `?` |

Nothing at level 0 needs reading. There is no instruction paragraph: the sentence that `WaveformViewer.tsx:103` shows today ("Hover the waveform, or focus it and use ...") is deleted; its content lives in the `?` sheet and the (i) popover (at most 40 words and a docs link). Icon-only buttons carry names and `--h-ctl` targets (28 px); disabled commands say why in their tooltip.

### 4.3 Visual rules

- One row = one `--row-list` height; scalar waves use 60 % of it, buses 80 %; selected rows get the `--wave-select` band and a 2 px accent bar at the left, never colour alone.
- Line width 1 device-independent px (1 device px at ratio 2 is 0.5 CSS px: use `1 / dpr` rounding to whole device pixels); selected row 1.5; cursors 1; failure flag 2 with a triangle head.
- The active cursor is solid, the other dashed; cursor labels sit on the ruler with the time; marker names sit on the ruler.
- Text: names in `--font-ui` `--fs-body`; values and bus labels in `--font-mono` at the same scale.
- Names: the leaf plus the range (`count [7:0]`). A scope prefix shared by every row is shown once as a badge (`in TOP.tb`, as `commonScope` in `ide/engineering.ts` does today); rows from different scopes show the shortest unique suffix (`dut.count`). The full path is the tooltip and the `onProbe` argument.
- Tokens (all under `--wave-*`, defined in `app/src/wave/wave.css`; chrome ones alias the shell's semantic tokens, new ones are added to all three theme blocks by `scripts/generate-themes.py`): `--wave-bg`, `--wave-row-alt`, `--wave-grid`, `--wave-ruler`, `--wave-text`, `--wave-text-muted`, `--wave-lane-sep`, `--wave-cursor`, `--wave-cursor-b`, `--wave-marker`, `--wave-flag`, `--wave-x`, `--wave-z`, `--wave-density`, `--wave-select`, `--wave-focus`, `--wave-trace-1` to `--wave-trace-8`. Canvas code never names a colour; it calls `readPalette(getComputedStyle(root))` once per frame batch (the `SpikeRasterViewer` pattern).
- Chips: a status chip that opens a popover is rendered as a status button (the shell kit treats chips as information, not controls; reviewer); pure information stays a chip. Warnings and the failure banner use the kit's banner and chip styles, not new ones.

### 4.4 Accessibility

The criteria are ACC-01..04 in section 3.3; this is how they combine.

- **Keyboard-only beginner path.** S-BEG runs from the keyboard in the e2e suite: `Tab` to the signal list, `ArrowDown` to `count`, `R` to cycle the radix, `Tab` to the wave, `ArrowRight` to step, `C` for the second cursor, `?` for the sheet, `Tab` to the strip and `Enter` on Export. No step needs the pointer; no step needs a time limit.
- **Values table and slider.** `T` (or the Table button) shows the whole state as tables, the primary screen-reader path; the time cursor is a focusable slider (ACC-03) and the live region announces the cursor time and the values that changed, debounced at 300 ms. An owner-run NVDA and Windows Narrator checklist (W8) records what is actually spoken.
- **High contrast.** The `contrast` theme sets the `--wave-*` tokens to its high-contrast values; `forced-colors: active` maps the canvas to system colours. Cursors, flags and the focus ring are 3:1 or better in every theme (tested from the theme blocks).
- **Reduced motion.** No animation in v2.0; if one is added (T3 NAV-13) it must read `prefers-reduced-motion`.
- **Colour-blind-safe trace palette with a non-colour channel.** Eight tokens, validated under three simulated deficiencies (ACC-01); line style, sample markers, hatch, dash and value text carry the same information without colour.
- **Focus and names.** Rows are `role="listbox"` options with roving tabindex; group headers are buttons with `aria-expanded`; every command has an accessible name equal to its title.

## 5. Architecture

### 5.1 Data flow

```
service (FileResponse: 200 and 206)           host: OutputViewer, Explorer open, analog workbench
   | bytes                                       | props: src or source, onProbe, focus, companions, ...
   v                                             v
main thread: fetch (token wrapper, CSP proven) -> coalesce to 1 MiB -> 8 MiB credit window -> transfer
   |
   v
worker/parse.worker.ts --header, progress, issue, done (buffers transferred)--> worker/engine.ts (client)
                                                                                    |
                                          model/ (typed arrays, immutable once done)<+
                                                                                    |
       state/ (WaveViewState: JSON) <--> persist (view file, session memory)        |
            |                                                                       |
       view/ (viewport, rows, markers)  --> query/ (value at, edges, columns, search, measure, pyramid)
            |                                                                       |
       render/ (frame scheduler, canvases, hit test)      ui/ (DOM: names, values, legend, tables, states)
```

The model never changes after `done`; a re-run builds a new model and the state is carried over (PER-02); finished models live in one refcounted cache under one budget (5.4). All modules except `worker/parse.worker.ts`, `render/frame.ts` and `ui/` are pure and run in node tests.

### 5.2 Modules under `app/src/wave/`

| Path | Responsibility | Key exports |
|---|---|---|
| `model/types.ts` | all public types (below) | `DigitalModel`, `AnalogModel`, `SignalMeta`, `Store`, `Issue`, `WaveViewState`, `WaveFocusRequest`, `WaveSourceRef` |
| `model/store.ts`, `hierarchy.ts`, `time.ts`, `packed.ts`, `analog.ts` | column builders and slabs, scope tree, timescale and exact time, the packed header (name blob plus typed columns, lazy decode, filter), analog model and unit inference | `buildStore`, `scopeTree`, `parseTimescale`, `formatTime`, `inferUnit`, `PackedHeader`, `nameAt` |
| `parse/vcd.ts` | streaming byte tokenizer, chunk safe, subset filter, limits | `createVcdParser(options)` -> `{push(chunk), finish()}` |
| `parse/csv.ts`, `sniff.ts`, `limits.ts` | typed CSV parser, format detection, the limit table of PRF-09 | `createCsvParser`, `sniffFormat`, `LIMITS` |
| `worker/protocol.ts`, `parse.worker.ts`, `engine.ts`, `inline.ts`, `cache.ts` | message types (credit window, load sources), worker entry, client with flow control, progress and cancel, main-thread fallback with the same interface, process-wide model cache | `openWave(source, options): WaveSession`, `ModelCache` |
| `query/digital.ts`, `defaults.ts` | value at, next and previous change, edge filters per language, glitch stops, per-column summaries, activity counts, the smart default rows | `valueAt`, `nextChange`, `columnSummary`, `defaultRows` |
| `query/radix.ts`, `search.ts` | radix formatting (hex, udec, sdec, bin, oct, ascii, value names), value patterns and search with direction and all-rows scope | `formatValue`, `compilePattern`, `findValue` |
| `query/analog.ts`, `decimate.ts`, `expr.ts`, `fft.ts` | interpolation, min/max envelope (the pyramid only if B11 needs it), expression parser and evaluator (no eval), radix-2 FFT with windows | `interpolate`, `envelope`, `compileExpr`, `fft` |
| `query/measure-digital.ts`, `measure-analog.ts` | period, frequency, duty, pulse width; statistics on prefix sums, levels, edges, crossings, delay, settling, slew, frequency response with unwrap, phase and gain margin, peak refinement | `measurePulse`, `windowStats`, `edgeMetrics`, `crossings`, `responseMetrics` |
| `view/viewport.ts`, `units.ts`, `ticks.ts`, `rows.ts`, `markers.ts`, `layout.ts`, `hit.ts` | time to pixel math, zoom and pan with history, SI formatting, tick generation (linear and log), row and lane layout, marker set, hit testing | `zoomAt`, `panBy`, `fit`, `niceTicks`, `layoutRows`, `hitTest` |
| `render/contract.ts`, `frame.ts`, `palette.ts`, `digital.ts`, `analog.ts`, `ruler.ts`, `overlay.ts`, `overview.ts` | `DrawInput` types, rAF scheduler and DPR, token palette reader and theme observer, draw functions of `(ctx, DrawInput)` | `scheduleFrame`, `readPalette`, `drawDigitalRows` |
| `state/store.ts`, `history.ts`, `actions.ts`, `selectors.ts`, `commands.ts`, `keymap.ts`, `persist.ts`, `session.ts` | the reducer store (`useSyncExternalStore`), the command registry, the keymap data, the view-file schema with validator and migration, session memory | `createWaveStore`, `COMMANDS`, `parseViewFile`, `serializeView` |
| `export/png.ts`, `csv.ts`, `text.ts` | image, CSV and clipboard text builders | `renderPng`, `toCsv`, `copyText` |
| `integration/probe.ts`, `focus.ts`, `handle.ts` | probe names, focus request application, the ViewerDocument handle | `probeName`, `applyFocus`, `useWaveHandle` |
| `ui/` | `WaveDocument.tsx`, `SignalTree.tsx`, `RowList.tsx`, `ValueColumn.tsx`, `WaveCanvas.tsx`, `Legend.tsx`, `MarkerTable.tsx`, `MeasurePanel.tsx`, `FindValue.tsx`, `ValuesTable.tsx`, `StateViews.tsx`, `ShortcutSheet.tsx`, `CursorSlider.tsx`, `ChooseSignals.tsx`, `Strip.tsx`, `strings.ts` | the DOM parts and every user-visible string |
| `compat.ts`, `wave.css`, `index.ts` | the four legacy exports on top of the new model; token aliases; the public entry | `parseVcd`, `valueAt`, `changeTimes`, `parseAnalogCsv` |

`components/WaveformViewer.tsx` and `components/AnalogWaveformViewer.tsx` become wrappers of a few lines that render `ui/WaveDocument` in digital or analog mode and re-export the four legacy functions from `compat.ts`, so the imports of the existing tests keep working until those tests are rewritten on purpose.

### 5.3 Data model

```ts
type StateCode = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;   // 0, 1, x, z, u, w, l, h, - (the VHDL states are kept)

interface Store {                       // one per distinct id code; aliases share it
  kind: "bit" | "vec" | "real" | "str" | "event";
  n: number;                            // changes
  ts: Uint32Array;                      // index into DigitalModel.times; sorted, glitches repeat an index
  state?: Uint8Array;                   // bit: one StateCode per change
  words?: Uint32Array; stride?: number; // vec: ceil(width / 32) words per change, value bits
  unknown?: Uint32Array;                // vec: lazy plane, bit set = x or z (a second plane tells z from x)
  f64?: Float64Array;                   // real
  strings?: string[];                   // str: table, at most 64 MiB in total
}
interface SignalMeta {                  // one per declared $var (aliases included); decoded on demand from PackedHeader, for visible rows and filter hits only
  id: number; path: string; key: string;  // path "TOP.tb.count" has NO range; key = path + range text, unique per declaration
  leaf: string; scope: number; type: VarType; width: number;
  range?: [msb: number, lsb: number]; label: string;     // display only: "count [7:0]"
  store: number; alias: boolean; aliasOf?: number; changes: number;   // changes = the store's n (constants have 0 or 1)
}
interface PackedHeader {                // what the worker transfers: no object per signal
  names: Uint8Array; nameOff: Uint32Array;                         // one UTF-8 blob, one offset per declaration (+ end)
  scope: Uint32Array; width: Uint32Array; store: Uint32Array; flags: Uint8Array;   // flags: var type, alias, range kind
  rangeMsb: Int32Array; rangeLsb: Int32Array;
  scopeNames: Uint8Array; scopeOff: Uint32Array; scopeParent: Uint32Array; scopeKind: Uint8Array;
}
interface DigitalModel {
  kind: "digital"; times: Float64Array;  // distinct timestamps that carry a change, ascending
  endTime: number;                      // last timestamp seen (even without a change)
  timescale: { count: 1 | 10 | 100; unit: "s"|"ms"|"us"|"ns"|"ps"|"fs"|"ticks" };
  scopes: Scope[]; signals: SignalMeta[]; stores: Store[];
  gaps: Float64Array;                   // $dumpoff regions as [start, end) pairs: drawn "not dumped", not x
  issues: Issue[]; producer?: string; stats: { bytes: number; changes: number; modelBytes: number; loadMs: number };
}
interface AnalogModel {
  kind: "analog"; x: Float64Array; xAxis: { name: string; unit: string };
  traces: { name: string; unit: string; role: "v"|"i"|"mag"|"phase"|"db"|"other"|"derived"; y: Float64Array; expr?: string }[];   // derived: computed from expr, never probed
  issues: Issue[]; run?: { label: string; corner?: { process: string; tempC: number; volt: number } };
}
```

- A time step exists only if a change follows it; empty timestamps allocate nothing (Verilator writes 99.6 % empty timestamps in the depth-1 RISC-V trace).
- Times beyond 2^53 ticks are parsed exactly (`BigInt(...)` called as a function, never a `0n` literal, because the `safari13` build target rejects literals, from knowledge) and flagged `inexact-time`; the model keeps `Float64` approximations.
- Hex of a vector is built from the words (never `parseInt` on bits: it is wrong above 53 bits); decimal uses `BigInt` up to 256 bits.
- Packing: the worker packs columns into at most 8 slabs (`ArrayBuffer`) and the client builds typed-array views, so a 1,800-signal file hands over a handful of buffers, not thousands (the 2.39 GB test showed a 343 ms worst frame while receiving about 3,600 buffers, most likely because of them). Slabs grow by resizable `ArrayBuffer` (Chromium 114+) and end with `transfer(exactLength)`, or a counting pass above 256 MiB; the first draft's "exact-size allocation at the end, no trim copy" had no mechanism (a trim copy took 776 ms and Node peaked at 1,267 MB for a 1,056 MB model). Size is `4·changes + Σ payload + 8·timestamps`: 4 B per change in `ts`, 1 B per scalar change or 4·⌈w/32⌉ B per vector change, 8 B per distinct timestamp (6.8 to 10.6 B per change on the six real traces, 13 B for a scalar with one change per timestamp, 20 B for a 64-bit bus, 48 B for a 288-bit bus; reviewer).

### 5.4 Worker protocol and loading

```ts
// main -> worker
type Request =
  | { type: "open"; id: number; format: "auto" | "vcd" | "csv"; options: OpenOptions; source: LoadSource }
  | { type: "chunk"; id: number; buffer: ArrayBuffer; last: boolean }   // transferred; spends credit
  | { type: "cancel"; id: number }       // cooperative; only the memory-limit path (a user cancel terminates the worker)
  | { type: "dispose"; id: number };
type LoadSource =
  | { kind: "chunks" }                                                  // default: the main thread fetches and posts chunks
  | { kind: "fetch"; url: string; headers: Record<string, string> }     // only if the W2 spike adopts a worker-side fetch
  | { kind: "file"; file: File };                                       // reserved for OPN-01 (T2)
interface OpenOptions { maxModelBytes: number; subset?: string[]; keepSubset?: boolean; limits: typeof LIMITS; totalBytes?: number; windowBytes: number }

// worker -> main
type Event =
  | { type: "ack"; id: number; bytes: number }                          // credit returned after a chunk is parsed
  | { type: "header"; id: number; format: string; producer?: string; timescale: TimeScale; packed: PackedHeader; declared: number; aliases: number }   // typed arrays, transferred
  | { type: "progress"; id: number; bytes: number; total: number | null; changes: number; endTime: number; projectedModelBytes: number }
  | { type: "issues"; id: number; issues: Issue[]; counted: number }
  | { type: "done"; id: number; model: TransferredModel }              // slabs transferred, never cloned
  | { type: "limit"; id: number; reason: "model-budget" | "too-many-signals" | "file-too-large" | "rows" | "columns"; projected: number; budget: number }
  | { type: "error"; id: number; code: ErrorCode; message: string };
```

- **Who fetches, and flow control.** Default source `chunks`: the main thread (`worker/engine.ts`) fetches with the app's own `fetch`, which already carries the SEC-2 token header (`api/token.ts` wraps `fetch` on the main thread only; a worker's `fetch` is not wrapped and has no `window.__SB_TOKEN__`) and already works under the production CSP (`connect-src` lists only the service origin). It reads `response.body`, coalesces reads into chunks of at most 1 MiB (the first read is flushed at once and then every 20 ms at the latest, so a slow source never waits for a full chunk) and transfers each chunk. A **credit window** (`windowBytes`, 8 MiB) bounds the bytes in flight: a chunk spends its size, the worker returns it with `ack` after parsing the chunk, and the main thread does not call `reader.read()` while the credit is spent, so TCP back-pressure reaches the service. Without it about 0.75 GB is still queued when the 2.39 GB download ends (the service delivers about 312 MB/s against a 181-234 MB/s parse), outside every budget, and a cancel waits behind it (reviewer, Chromium 156: 381 ms after 400 MiB were posted); in-flight bytes now count in the budget. The data report measured this route 7 % slower than a worker that fetches by itself at 1 MiB chunks (1,281 ms against 1,192 ms for 186 MB) and 37 % slower at 64 KB; its 2.39 GB and 186 MB browser runs used worker-side fetch, so B7 on the main-thread route is unproven until W2.
- **Worker-side fetch** (`LoadSource` `fetch`) has no queue and no coalescing; it takes the token header from the open request, never from a global and never from the URL. W2 decides by a spike under the production CSP and with a token: it wins if its speed is within 10 % of the main-thread route (not only if it is faster) and the CSP and token behave; the choice, the 2.39 GB run and the long-task count on the chosen route go in the W2 report.
- **Order and timing.** `header` (packed) as soon as `$enddefinitions` is read (10-85 ms measured even for 2.39 GB; 500,000 signals post in 12 ms and split in 2.6-19 ms, against 196-805 ms as objects, reviewers; B20); `progress` every 100 ms; the first rows may draw only after `done` for files up to 128 MiB (about 1 s); above that the tree and a progress bar show while loading (partial drawing from a snapshot is T2).
- **Limits and projection.** At 5 % and 10 % of the bytes the worker projects `model = modelBytesSoFar / bytesSoFar × bytesRemaining`, using the widths from the header for the first estimate (the layout costs `4·changes + Σ payload + 8·timestamps`, so a file of 64-bit buses is 20 B per change, not a constant 8), adds the credit window and the builder's growth slack, and pauses with `limit` when the sum exceeds `maxModelBytes`; the client answers with a subset (a new `open` with `subset`; `keepSubset` for "Load more signals") or `cancel`. Preflight guess from size alone: dense Verilator-like files about 0.44 B of model per byte, sparse ones 0.006.
- **Cancel and watchdog.** A user cancel calls `worker.terminate()` at once (0 ms measured; no partial model is wanted), aborts the fetch and respawns the worker lazily; the cooperative `cancel` message exists only for the memory-limit path, which keeps a partial model (it is handled behind every chunk already posted). The client terminates and respawns the worker if no event arrives for 10 s (error R5). A new `open` never reuses a half-finished session.
- **Fallback.** `worker/inline.ts` implements the same `WaveSession` on the main thread, parsing in slices of at most 8 ms with `setTimeout(0)` yields. It is used when `Worker` is missing (jsdom) or construction throws (a blocked CSP), and is what the unit and component tests run. Both paths share `parse/vcd.ts`.
- **Bundling.** `import ParseWorker from "./parse.worker?worker"` (the pattern of `editor/monaco.ts:3`). No `eval`, no remote script, no `importScripts`. Vite's default worker format is classic IIFE, which the `safari13` target accepts (from knowledge; W2 confirms it with the production build); module workers are not required.
- **Sections (stretch, T1-late).** Above 64 MiB `min(4, cores - 2)` section workers, each fed by its own `Range` request, split at `\n#` boundaries and merged by concatenation (2.5 times faster at 4 workers); the W2 spike includes a real cross-origin `Range` fetch, because `cors_allow_headers()` allows only `Content-Type` and the token header and `Content-Range` is not exposed, which the `TestClient` tests cannot see. Free-form token files, a `$comment` containing `\n#`, and `$dumpoff` spans that cross a boundary fall back to one worker.
- **Model cache and lifecycle.** `worker/cache.ts` keeps one process-wide cache of finished models keyed by (url, size, etag), refcounted by documents, under one global budget. A hidden document (INT-03 `hidden`) stops drawing and releases its canvas backing stores, and its model is evicted first; a replaced preview and a second view of the same trace (Split right) share the model. A reload parses the new model before dropping the old one unless the old one is over 25 % of the budget, in which case it is dropped first and the document shows `Reloading`. The subset chosen for a large file is derived from the saved rows and stored in the view.

### 5.5 Queries and level of detail

- **Digital.** A row's value at t is the last change at or before t: binary search of `times` for t, then of `store.ts` for that index. A pixel column's content comes from two binary searches (the previous column's index is the lower bound, with galloping): the value at the left edge, the number of changes inside, the value at the right edge. Only visible rows are queried and results are cached per (row, viewport, width); a view change invalidates the cache. Edge navigation, value search and the cursor readout are binary searches or one linear scan of a typed array (1 M changes in at most 50 ms). Cost bound: at most `2·ceil(log2 n) + 2` probes per column (counted in tests).
- **Dense rows.** A column with two or more changes is a density block carrying its count. Above 1 M changes in one signal a 4096-bucket count level is built lazily so full-view frames stay under 2 ms per row.
- **Buses.** Segments are drawn between changes; a column with several values is a "many values" hatch. Hex labels come from words.
- **Analog.** The envelope per pixel column is brute force (measured faster up to about 100 k visible samples); a lazy min/max pyramid (fan-in 16, +13 % memory, 10 ms per 1 M samples, pays from about 1 M visible samples) is built only if B11 needs it. Window statistics use prefix sums (mean, RMS and integral in O(1)) and a scan for minimum and maximum (B21). Interpolation is linear in the displayed coordinates.

### 5.6 Rendering

- Per document: one waveform canvas and one overlay canvas (cursors, markers, hover, selection box, flag), stacked; names, values, legend, tables, drawers and states are DOM. The overlay redraws on every pointer move at no cost to the waveform canvas.
- `render/frame.ts` coalesces invalidations (`rows`, `time`, `cursor`, `theme`, `size`) into one `requestAnimationFrame`; an idle viewer draws nothing. Canvas size is `round(cssSize × dpr)`; the context is scaled once; the observer's `devicePixelContentBoxSize` is used when available (125 % and 150 % scales); `contextlost` and `contextrestored` redraw; widths are snapped to whole device pixels. Text widths are cached per (font, string).
- Draw functions are pure in `(ctx, DrawInput)` where `ctx` is a minimal `CanvasLike` interface. Component tests pass a recording context and assert semantic output (a bus segment with label `0x1` at the right x, an x-band hatch, a density block with count 142); only Playwright checks real pixels.
- `view/hit.ts` maps a pixel to `{region: "wave" | "ruler" | "marker" | "cursor" | "overview" | "gutter", row?, time, edge?}` using the same layout as drawing; the pointer handlers, snap and the tooltip use it.
- Stats for tests and perf: the root element carries `data-wave-stats` (JSON `{frames, lastDrawMs, rowsDrawn, columnsQueried, probes, labels, changes, modelBytes, loadMs, inflightBytes}`), updated at most four times a second. It is the only channel e2e and perf tests read; nothing is exposed on `window`.

### 5.7 State, commands and the persistence schema

`WaveViewState` is JSON-serialisable and is what `getState()`, the view file and the session memory hold. Ephemeral state (hover, drag, load progress, popovers) is outside it.

```json
{
  "format": "wafersmith.waveform-view",
  "version": 1,
  "kind": "digital",
  "key": "wave.vcd",
  "timescale": "1ps",
  "fingerprint": "7f3a9c01",
  "rows": [
    { "type": "signal", "path": "TOP.tb.clk" },
    { "type": "signal", "path": "TOP.tb.count", "radix": "udec", "color": 3, "expanded": false },
    { "type": "signal", "path": "TOP.tb.dut.state", "radix": "names", "names": { "0": "IDLE", "1": "FETCH" } },
    { "type": "group", "name": "Failure at 1,230 ns", "collapsed": false, "color": 5,
      "rows": [ { "type": "signal", "path": "TOP.tb.dut.ovf" } ] },
    { "type": "divider", "label": "Outputs" }
  ],
  "viewport": { "from": "0", "to": "120000" },
  "cursors": { "a": "5000", "b": null, "active": "a", "snap": true },
  "markers": [ { "name": "reset release", "time": "20000" } ],
  "layout": { "nameWidth": 160, "valueWidth": 96 }
}
```

Analog views carry `lanes` (explicit objects `{id, unit, traces: [name], scale: lin|log|db, range, lock, logic}`), `hidden` (trace names), `xScale`, `runs` (file keys, visibility, `colourBy`), `thresholds`, `exprs` (`[{name, expr}]`: text only, never results) and `measures`. `fingerprint` is the first 8 hex characters of the SHA-256 of the sorted signal paths (digital) or trace names (analog) joined with the x-axis name and timescale (PER-01). `names` (FMT-05), `lanes[].traces` and `exprs` are reserved in version 1 from W0, so no migration is needed when they ship. Rules: every time is a decimal string in timescale ticks (digital) or x units (analog); every number is finite; strings are at most 512 characters; limits as in PRF-09; unknown fields are dropped; a `version` above the reader's opens the default view and never overwrites the file; migrations are pure functions `v1 -> v2` with tests. The validator is hand-written (no schema dependency) and returns `{state, problems}`.

`state/commands.ts` is the single registry: `{id, title, keys, modes, enabled(state) -> {ok, reason?}, run(ctx)}`. The keymap, the strip and context menus, the shortcut sheet, `commands()` of the handle and, later, the shell's palette (INT-10) all derive from it, so a command cannot exist without a menu path and a key (a test enforces both). View edits (rows, groups, radix, names, lanes, expressions) push onto a 50-step history (`state/history.ts`, SIG-15); cursor moves, zoom and loading do not.

### 5.8 Theming through tokens

- `wave.css` defines the `--wave-*` variables on the viewer root. Chrome ones alias the shell's semantic tokens (`--bg`, `--panel`, `--panel-2`, `--border`, `--muted`, `--text`, `--accent`, and the redesign's `--focus`); the colours with no semantic home (the eight trace colours, x, z, density, flag) are new `--c-*` entries added to the three theme blocks (`:root`, `[data-theme="light"]`, `[data-theme="contrast"]`) through `scripts/generate-themes.py` (single writer: W0), in the authored-table form once Phase 0 of the redesign lands.
- The renderer reads the palette with `getComputedStyle` at draw time (the `ide/spikeRaster.ts` `readPalette` pattern) and subscribes to a `MutationObserver` on `document.documentElement` for `data-theme`, plus `matchMedia` for `forced-colors` and `prefers-contrast`; any change schedules a `theme` invalidation.
- A new test file `tests/daemon/test_wave_rules.py` (not `test_packaging.py`, which others edit) scans `app/src/wave/**` and the two wrapper components for colour literals and for `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `dangerouslySetInnerHTML`, `eval(` and `new Function`, and checks that every `--wave-*` name used exists in all three theme blocks. Export resolves tokens to concrete colours at export time only.

### 5.9 Parser contract: what the 40 fixtures pin

`manifest.json` is the authority; these are the rules it encodes, and the fifteen constructs the current `parseVcd` gets wrong (9 of 40 fixtures parse correctly today; 25 if the cosmetic range-in-name is ignored; the manifest's `legacyAgrees` flag marks the fixtures where the legacy oracle may be compared).

| Construct | Required behaviour |
|---|---|
| Aliases (one id, several `$var`) | every `$var` is a signal; they share one store (tiny8: 91 shown, today 70; RISC-V trace: 1,798, today 1,200) |
| Multi-line `$timescale`, `$scope`, `$var`, `$date`, `$version` | token based: a command runs to `$end` whatever the lines |
| Free-form tokens | several records per line, keywords split over lines, vector value and id on separate lines |
| `$comment` in the body | skipped to `$end`; `#999` or `b1010 !` inside it is not data |
| Reals `r1.5`, exponent, `.5`, `nan`, `inf`, `R` | `real` store, not a 64-bit bus |
| Strings `s<text>` and events | string table; events are times only and drawn as a pulse, not a held level |
| VHDL states `u w l h -` | kept as states 4 to 8 |
| Times above 2^53 | exact through `BigInt(...)`, flagged `inexact-time` |
| Duplicate or backward timestamps | duplicates join one step; a backward time is clamped to the previous and counted (`Time order fixed`) |
| Vectors above 53 bits | words, exact hex; 169 wrong labels in `mv_accel` today |
| Range in the name | `path` has none; `range` is a field; `label` adds ` [7:0]` for display; `onProbe` gets `path` |
| Vector normalisation | `b1` on 8 bits is `00000001`; `bx` is `xxxxxxxx`; the left-extension rule applies (`bz1`, `BX1Z`) |
| `$dumpoff` | a gap drawn "not dumped", not x |
| A signal never dumped | row shows `not dumped`, value `-`, not x |
| Truncation, CRLF, BOM, blank trailing space | a partial last record is dropped and `Incomplete file` shown; CRLF and BOM are handled |
| Empty, header-only, not a VCD | states R7, E2, R1; never a crash |
| End time | the last timestamp seen |
| Per-bit declarations of one name (`q [5]`, `q [6]`) | distinct row keys (path plus range text); `path` stays `top.q` for probing |
| A repeated value (`$dumpall`, the same value again) | not a change: no tick, no navigation stop |
| Several changes at one timestamp (glitches) | kept in file order; the row is marked and NAV-07 stops there |
| Parameters dumped as `wire` | ordinary signals with at most one change; SIG-13 ranks by activity, not by variable type |

### 5.10 Integration

- **`OutputViewer.tsx`** (first hunk in W3c, so the new viewer is fed by URL from the first beta; later hunks in W6): for `isWave` and `isAnalogWave` it no longer fetches text. It renders the viewer with `src = { url: api.artifactUrl(job.id, artifact.path), name: artifact.name, key: artifact.name }` (no `?view=true`; `JobArtifact` has no size, so the total comes from `Content-Length`), and passes `focus`, `companions` (the job's `phase.csv`), `overlayCandidates`, `onShowRaw` and `onOpenNative` (its tool type gains `"gtkwave"`). The 64 MiB guard stays for the text types only. Today the guard reads `content-length`, so a response without it passes; the viewer's limits do not depend on that header. An `.fst` entry shows M4 with Open in GTKWave and is never fetched (the raw route keeps refusing it with 415).
- **Explorer and the editor route** (`App.tsx` near 1403-1414): a `.vcd` opens the waveform document with `src` built from the existing `GET /api/v1/projects/raw` route, which becomes available for `.vcd` and `.csv` (5.11). The analog branch keeps `source={editorText}` (compat path). W3c adds an `api.rawFileRequest(root, path)` next to `rawFileUrl` so no token goes into a URL.
- **Analog workbench**: `AnalogWorkbench.tsx` is untouched; it only edits and applies the analysis, after which `App` opens `waveforms.csv` as today.
- **Problems and Run review**: a finding that carries a failure event gets an action `Open waveform at failure` that calls `focus`; the redesign's `nextStep()` ("Open failing check") uses the same call. The shell track wires both (Q10); if it has not by W6, W6 adds the action as a hunk of at most 40 lines in `ProblemsDock.tsx` and `RunReview.tsx`.
- **Learning workbench**: `toVcd` output goes through the `source` prop unchanged.
- **Theme and shell**: `ide/theme.ts` is unchanged; the viewer listens to `data-theme`. The redesign's `ViewerDocument` host calls the INT-03 handle.

### 5.11 Service routes and their tests

| Route | Status | Behaviour and change | Tests |
|---|---|---|---|
| `GET /api/v1/jobs/{job_id}/artifacts/{artifact_path:path}` | exists | No code change. Starlette 1.6.0 `FileResponse` answers `Range` (probe: `206`, `Content-Range: bytes 10-19/1000`, `Accept-Ranges: bytes`, `ETag`). The viewer stops sending `?view=true`; compaction stays for other callers. | `tests/daemon/test_waveforms.py`: `test_artifact_range`, `test_artifact_is_not_compacted_without_view`, `test_artifact_head_has_length`, plus the existing path-membership test |
| `GET /api/v1/projects/raw` | exists, images and PDF only (`RAW_MEDIA`) | One change: add `.vcd` (`application/vnd.vcd`) and `.csv` (`text/csv`) to `RAW_MEDIA`. Everything else stays: `_inside_root`, 404 for a missing file, 415 for other types, the `script-src 'none'` header. | `tests/daemon/test_waveform_routes.py`: bytes equal the file, `Range`, `HEAD`, `..` and absolute paths refused, a path outside the root through a junction refused, `.vcd` accepted, `.exe` and `.fst` refused with 415 |
| `PUT /api/v1/projects/file` and `GET /api/v1/projects/file` | exist | No change. Saved views are ordinary project files in `waveform-views/`; W6 verifies the route accepts them (UTF-8 `.json`, a visible folder) and adds a test. | `test_waveform_routes.py::test_view_file_roundtrip` |
| `GET /api/v1/jobs/{job_id}/sim-events` | new, W7 | The first failure of a simulation job parsed from its log artifacts (INT-05). Lives in `daemon/nanomuckd/sim_events.py` with an `APIRouter`; `app.py` gains one include line. Reuses the artifact route's job lookup and path checks. | `tests/daemon/test_sim_events.py` with recorded Verilator 5.020 and Icarus 12.0 logs |
| `GET /api/v1/system/memory` | new, W2 | `{totalBytes, availableBytes}` for the memory budget (`GlobalMemoryStatusEx` through `ctypes` on Windows, `/proc/meminfo` on Linux, `null` elsewhere). Lives in `daemon/nanomuckd/sysinfo.py` with an `APIRouter`; `app.py` gains one include line. | `tests/daemon/test_sysinfo.py` |

No route returns parsed waveform data; the service only serves bytes. A browser `Range` request from the app origin needs the CORS lists of `trust.py` checked (only `Content-Type` and the token header are allowed and `Content-Range` is not exposed): the W2 spike makes a real cross-origin `Range` fetch, and `trust.py` is changed only if the sections stretch is kept. W6 documents `waveform-views/` in `docs/PROJECT_FORMAT_AND_UPGRADE_POLICY.md`.

### 5.12 Error handling for malformed and truncated files

- The parser is total: any byte sequence yields a model plus issues, or a typed error (`not-a-vcd`, `too-large`, `memory-budget`, `token-too-long`, `internal`). It never throws across the worker boundary.
- Issue kinds: `skipped-line` (malformed record or unknown id), `time-order`, `inexact-time`, `truncated`, `width-limit`, `name-limit`, `depth-limit`. The first 100 are kept with line numbers, the rest counted. Warnings show as chips (3.3); the data that was valid is shown.
- A truncated file drops the incomplete last record, keeps everything before it and shows `Incomplete file`; a header cut before `$enddefinitions` is R1 or E2 depending on what it holds.
- A failed fetch, an HTTP error, a worker crash and an allocation failure map to R3 to R6; each leaves the document responsive, the project untouched and the previous view state in memory so Retry restores it.
- Analog CSV: the header row is required (quoted names, a BOM and CRLF are read); a row whose cell count differs is skipped and counted; for files from other producers a non-finite cell becomes a gap at that sample (the ngspice adapter already drops such rows); a duplicate x is kept as a vertical step, a backward x is clamped and counted, a decreasing x column is shown as it is; a file with no numeric column is R2.

### 5.13 Security

- **Signal and trace names are untrusted text.** They reach the canvas through `fillText` and the DOM through React text nodes and props; the scan test forbids `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `dangerouslySetInnerHTML`, `eval` and `new Function` anywhere under `app/src/wave/`. Display strings are cleaned: C0 and C1 controls and the bidirectional override and isolate characters (U+202A-202E, U+2066-2069) are replaced by a visible placeholder so a name cannot reorder text around it. Tooltips and ARIA labels are set through props, not markup.
- **Size and time limits** are those of PRF-09; the parser's work is linear in the input, tokens are bounded, and the worker watchdog ends a stuck session.
- **Saved views are untrusted input.** Reads are size-checked before `JSON.parse` (at most 1 MiB), parsed inside try/catch, and validated field by field; failures leave the file alone. Writes go only through `api.writeFile(root, "waveform-views/<name>.sbview.json", text)`; the name is built from the key by the rule in PER-01 and never from signal names or file contents; path safety is the service's `_inside_root`; a write failure (read-only folder, conflict, disk full) leaves the file and the dot untouched and says `Could not save the view`. The viewer never writes outside that folder and never creates hidden folders.
- **Token.** Requests use the app's token-wrapped `fetch`; the worker never sees the token (if W2 adopts a worker-side fetch it gets the header in the open request, never from a global and never in a URL); the token is never placed in a URL by this feature, in a log, in the view file or in exported files.
- **Export.** CSV cells are protected against formula injection (EXP-03); PNG export draws only the viewer's own canvases.
- **Browser storage** (session memory, preferences) is wrapped in try/catch and the viewer works without it.
- **CSP.** No change: no new origin, no `unsafe-eval`, workers from `'self'` (Vite's bundled worker) and `blob:` stay as they are.

## 6. Performance budgets

Reference machine: Core Ultra 9 275HX, 24 threads, 15.4 GB, Chromium family (the pane's Chromium 156; the installed WebView2 is 158.0.4370.33). Nothing was measured inside the Tauri window itself; W8 re-measures every row in the installed engine (the installed Edge/WebView2 runtime driven over CDP with a private user-data folder, 7.7; never the owner's install). Budgets carry a margin of at least 2.5 times over what was measured so that a laptop passes; "measured" is the prototype or the current viewer.

### 6.1 Where the current viewers stand (the baseline to beat)

| Case | Today | Budget |
|---|---|---|
| 1.0 M changes, 8 signals (11 MiB) | first paint 11.5 s, 1.46 M SVG elements, 404 MB heap; one mouse move 1.5 s; one zoom-slider step 19 s | B3, B9, B10 |
| 1.0 M changes, 1,000 signals | first paint 7.1 s; mouse move 1.5 s; the readout bar is 2,705 px high and the plot area 0 px | B2, B9, B10 |
| 10 M changes, 100 signals (40.8 MiB, under the 64 MiB guard) | does not mount in 180 s | B4 |
| 2.39 GB, 152 M changes | refused after the service already compacted it | B5, PRF-05 |
| 1 M samples × 6 traces (71 MiB) | first paint 2.2 s; mouse move 1.35 s; zoom step 3.9 s | B11 |
| tiny8, 70 signals | readout bar 293 px, plot area 639 px shrinks to 369 px on first hover | B9, ACC-03 (one-line readout) |

### 6.2 Budgets

| Id | Scenario | Budget | Measured (prototype) | Tested by |
|---|---|---|---|---|
| B1 | Small file (up to 1 MB): rows drawn after the response ends | 150 ms | current 46 ms | e2e, 3× margin |
| B2 | Any size up to 100,000 declared signals: signal tree visible after the first byte | 250 ms | 10-85 ms, 2.39 GB included (1,798 signals) | e2e on 18 MB and 186 MB generated files; B20 above that |
| B3 | 1 M changes (18 MB): model ready | 1.0 s | 121 ms parse | e2e |
| B4 | 10 M changes (186 MB): model ready | 3 s | 1.03 s (Node), 1.33 s (Chromium, with fetch) | perf script, manual |
| B5 | 2.39 GB, 152 M changes. B5a, engine capability (manual, `maxModelBytes` passed explicitly, evidence file): full model with progress and cancel. B5b, product behaviour at the default budget: Limit state M1 within 100 ms of the header, then a 5 % subset | B5a 25 s and 1.1 GB; B5b 10 s and 200 MB | B5a 11.3 s and 1,056 MB (3 % under the 1 GiB default, so it cannot run at the default); B5b 6.8 s and 141 MB | manual, evidence file |
| B6 | Digital model size | within 1 % of `4·changes + Σ payload + 8·timestamps` (about 8 B per change on dense Verilator output, up to 20 B for 64-bit buses) | 8.13 on the 10 M file; 6.8-10.6 on six real traces; 13 B for a scalar with one change per timestamp (reviewer) | unit: `expectedBytes(model)` on three seeded shapes (dense scalar, sparse scalar, wide bus) and on mv_accel |
| B6a | Analog model size | at most 8 B per sample and trace, +13 % when the pyramid exists | 8 | unit |
| B6b | Peak memory while loading (model, builder growth, in-flight window) | at most 1.5 × the final model plus the window | Node peak RSS 1,267 MB for a 1,056 MB model; no browser measurement yet | W2 manual (RSS of the renderer process); unit on the growth policy |
| B7 | Main-thread tasks over 50 ms while loading, on the chosen route, including the 2.39 GB file and a 200,000-signal header | 0 | 0 on the worker-side route at 186 MB; 4 frames over 50 ms (343 ms worst) at 2.39 GB | e2e `longtask` observer; W2 manual on 2.39 GB |
| B8 | Cancel to stopped (terminate), with a full credit window | 100 ms | terminate 0 ms; a cooperative cancel took 381 ms behind 400 MiB (reviewer) | unit (protocol), e2e |
| B9 | Frame time while panning, zooming or moving the cursor over 30 visible rows with 1 M changes each | p95 16.7 ms, draw median 8 ms, no task over 50 ms | 1.8 ms issue time for 30 rows × 2,000 columns without text; 18.5 ms if every row is queried uncached | e2e with `data-wave-stats` (counters); p95 in `scripts/wave/perf.mjs` |
| B9b | The same over 30 bus rows of 8-64 bits with distinct values (text) | p95 16.7 ms; at most 1,500 labels per frame | 10,000 distinct `fillText` calls: 38 ms issue plus 57 ms raster (reviewer) | counters in e2e; p95 in `scripts/wave/perf.mjs` |
| B10 | DOM elements in the default document (tables closed; an open table adds at most 100 rows) | 600 whatever the data | 1.46 M today | unit and e2e |
| B11 | 1 M samples × 6 traces: first paint; interaction (brute-force envelope first; the pyramid only if this fails) | 1.0 s; p95 16.7 ms | pyramid 1.99 ms per frame at 10 M | e2e |
| B12 | Cursor readout for 100 rows over 10 M changes each | 5 ms | 158 ms for one readout today | unit (counted probes; the 5 ms is recorded in `perf.mjs`) |
| B13 | Probes per pixel column; pyramid nodes per query | at most `2·ceil(log2 n) + 2`; at most `2·16·levels` | | unit counters (deterministic) |
| B14 | Theme change to redrawn canvases | 100 ms | | e2e |
| B15 | PNG 1920 × 1080; CSV of 1 M lines | 1 s; 3 s | | e2e, unit |
| B16 | View file parse and validate, 5,000 rows | 50 ms | | unit |
| B17 | Reload after a re-run | 1.2 × first load | | e2e |
| B18 | Value search over 1 M changes; edge step on 10 M changes; filter over 1,798 signals | counters: one comparison per change; at most `2·ceil(log2 n) + 2` probes; one pass over the names. Recorded, not gated: 50 ms; 10 ms; 100 ms | | unit (counters); `perf.mjs` (ms) |
| B19 | Cold start of the viewer code (worker bundle plus modules) | no more than 200 KB gzip added to the app bundle | | build report in the milestone |
| B20 | Header of 500,000 declared signals (packed): tree visible; filter | 250 ms; 250 ms; no main-thread task over 50 ms (PRF-09 lowers the limit to 100,000 if this fails) | as objects 805 ms (reviewer, `v8.deserialize`) or 196 ms (reviewer, Chromium) at 500 k; packed 12 ms | e2e with a generated header |
| B21 | Statistics over [A, B] at 1 M samples (prefix sums; min and max by scan) | 16 ms | | unit counters; `perf.mjs` |

### 6.3 How the budgets are tested

1. **Deterministic first** (every `npm test`, CI-size, no clocks): the 40 fixtures at three chunk sizes; `expectedBytes(model)` against the `byteLength` sums on three seeded shapes (dense scalar, sparse scalar, wide bus) and on the fixtures (B6); counted probes and pyramid nodes (B13); protocol rules (header before the first progress, a user cancel terminates the worker within 100 ms with a full window, in-flight bytes never exceed the credit window with a slow consumer, transferred buffers have `byteLength` 0, a tiny `maxModelBytes` aborts with `memory-budget`); DOM element counts (B10).
2. **One relative speed check** in the same run: the new parser is at least 2 times faster than the legacy `parseVcd` kept as an oracle in `__tests__/legacy` on the same generated 1 M-change file (2.9 times measured), plus an absolute floor of 25 MB/s (150-180 measured). Absolute timing floors are otherwise avoided because they are flaky on shared runners.
3. **Playwright in real Chromium** (`npm run e2e`, needs `app/dist`): B1-B3, B7, B9-B11, B14, B15, B17 with a margin of 3 times and one retry, reading only `data-wave-stats` and `PerformanceObserver` `longtask` entries (a `longtask` needs 50 ms, so it cannot assert a frame time: B9 and B9b gate on counters here and record p95 by rAF-delta sampling or long-animation-frame entries in the headed, non-gating `scripts/wave/perf.mjs`). Generated files are written to a temporary folder and removed afterwards; no large file is committed (the generator is seeded and about 40 lines).
4. **Perf script** (`scripts/wave/perf.mjs`, run by hand and in W8): B4, B5, the p95 of B9 and B9b, B12, B18 and B21 on the big files, writing `docs/evidence/wave-perf-<date>.json`. It does not gate pull requests; a regression of more than 30 % against the last record is reported in the milestone.
5. A budget that fails after a legitimate change is changed only with a line in the milestone report that says why.

## 7. Test plan

### 7.1 Fixtures and generators

| Set | Contents | Where it lives |
|---|---|---|
| Synthetic VCD | 40 files (22 KB) and `manifest.json` (ground truth: timescale, end time, signals, every change with its exact time and canonical value, issues, dump regions, wide-vector hex; policies: backward time clamped and counted, glitches kept in file order, extension states kept, empty timestamps allocate nothing, end time = last timestamp) | `app/src/wave/__fixtures__/vcd/` (copied in W0 from the evidence folder; W0 adds `defaultRows` (written by hand from the file, never generated by the rule) to six entries (counter, tiny8, qmac, mv_accel, 04-scopes-hier, 19-aliases) and a `legacyAgrees` flag to every entry) |
| Real VCD | each pinned by path and SHA-256 in the manifest: `counter.vcd` (Verilator, 19,380 bytes: clk, rst_n, enable, count [7:0] and the dut scope), `tiny8_cpu.vcd` (5.6 KiB, 91 declared / 70 ids / 185 changes), `qmac.vcd` (at most 120 KB), a trimmed `mv_accel.vcd` slice (145 direct signals in the testbench scope); all produced by the repository's own examples. `counter_small.vcd` (11,429 bytes, 12 signals) is generated and labelled synthetic. A 4-state `icarus-counter-x.vcd` is recorded by W0 through the product's own flow on a private profile with no write to the managed distribution; if that is impossible `01-icarus-style`, `11-values-xz` and `32-vhdl-states` stand in, labelled synthetic (Q18) | `app/e2e/fixtures/wave/real/` (at most 250 KB in total) |
| Analog | `rc-tran.csv` (real, 687 rows); `rc-ac.csv` and `phase.csv` (analytic one-pole, generated, labelled synthetic); three small corner files named `tt-27C-1.8V.csv`, `ss-125C-1.6V.csv`, `ff--40C-1.95V.csv` (seeded, 33 columns with the real naming style, 2,000 rows); recorded with the project's own ngspice adapter where the flow runs without writing to the managed distribution (else analytic, labelled synthetic): an underdamped RLC step (tran), an inverting two-pole open loop (ac plus `phase.csv`, principal-value phase), a PWM into an RC (tran) and a 2,000-row slice of the real 33-column file; CSV edge cases (quoted header, duplicate x, CRLF with BOM, trailing comma, a phase that starts at -180°) | `app/e2e/fixtures/wave/analog/` |
| Analytic signals | sine, RC step, second-order step, integrator and one-pole responses with known answers | generated inside the tests |
| Failure logs | recorded (or, where recording would write to the managed distribution, hand-authored from the documented formats and labelled synthetic) Verilator 5.020 and Icarus 12.0 logs of failing and passing runs, with and without a time, and a unit mismatch | `tests/daemon/fixtures/sim-events/` (W7) |
| Large | seeded generators: 1 M and 10 M changes (18.5 B per change like Verilator), 1,000 signals × 1 k, 100 × 100 k, analog 1 M × 6 | `scripts/wave/gen-vcd.mjs`, `gen-csv.mjs` (with a 200,000-signal header generator for B20); output only inside the agent's private profile folder |
| Oracles | the legacy `parseVcd`, `valueAt`, `changeTimes`, `parseAnalogCsv` (compared only on fixtures the manifest flags `legacyAgrees`) | `app/src/wave/__tests__/legacy/` |

### 7.2 Unit tests (vitest, node environment)

- **Parser**: 40 fixtures × chunk sizes 1 MiB, 7 B and 1 B equal the manifest; the real files' change counts equal the recorded counts; the fuzz suite of PRF-09 (seeded, 2,000 cases per family, a few seconds); subset parse keeps exactly the chosen signals; limits produce the typed errors; CSV runs the same 1 MiB, 7 B and 1 B chunk sizes.
- **Model and queries**: `valueAt` equals the manifest everywhere and the oracle on the `legacyAgrees` fixtures (the others assert `known difference`), at every change time and at 1,000 random times; the SIG-13 table-driven and property tests; edge rules per language (fixtures 01, 11, 21, 32); `columnSummary` against brute force on random windows (no change lost); next and previous change, rising and falling edges, value search with wildcards (hex nibbles, binary, scalar, `x`), search wrap; radix formatting for widths 1 to 1,024 and every radix, with x and z.
- **Measurements**: the analytic cases of MEA-01 to MEA-05 with the stated tolerances, including the phase-margin cases (inverting two-pole 52°, a phase starting at -180°, three crossings, a sweep starting above the pole), ζ = 0.1, 0.3 and 0.7 over 1, 2 and 5 ringing cycles, a Q = 10 peak, RMS on a jittered grid of 12 points per period, and the same measurements on the recorded ngspice runs against their `.meas` results; the expression parser and FFT cases of MTH-01 to MTH-03.
- **View math**: zoom anchored at the pointer (a property test: random pointer positions and zoom sequences, the time under the pointer moves at most 0.5 px; ten wheel events of `deltaY` 10 equal one of 100 within 0.5 px, `deltaMode` lines and pages, the ±300 clamp); clamps; history; ticks for widths 120 to 2,000 px (nice numbers, labels never overlap, one unit per ruler, log decades); time and SI formatting (at most 6 significant digits, no ps and ns mixed in one readout).
- **Persistence**: round trip of every `WaveViewState` field; the hostile corpus (50,000 rows, 5 MB, wrong types, `__proto__` and `constructor` keys, 10,000-character strings, deep nesting, unknown versions, truncated JSON) is rejected or trimmed without throwing and without prototype pollution; the file-name rule (collisions, traversal characters, 80-character cut, hash suffix); migrations; the fingerprint mismatch; a changed view file winning over session memory (hash); the `localStorage` quota path with least-recently-used eviction (30 views, 2 MB); a read-only folder giving `Could not save the view`.
- **Commands and keymap**: unique keys per mode, no reserved shell key, every command has a menu path and a key (or a stated reason); no command runs while an input has focus or during IME composition; the bracket, slash and comma pairs work on de-DE and fr-FR layouts.
- **Palette**: contrast of every `--wave-*` pair against `--wave-bg` and simulated colour-vision distances, computed from the three theme blocks in `styles.css`; the strings file: every sentence at most 12 words, every string used.
- **Worker protocol** (through the inline engine and a `MessageChannel` for transfer semantics): header before progress, a user cancel within 100 ms with a full window, in-flight bytes never above the credit window with a slow consumer, the packed header round trip (200,000 signals, decoded lazily), `byteLength` 0 after transfer, budget abort, the main-thread fetch is called with the plain URL and never carries a token in it.

### 7.3 Component tests (vitest + jsdom, recording canvas context)

jsdom has no `Worker`, `OffscreenCanvas`, `ResizeObserver` or canvas 2D context (measured); the tests use the inline engine, a stub `ResizeObserver` and the recording context.
- The DOM contract: `role="img"` named `Simulation waveform, 2 signals over 10 ns`, not focusable, with the focusable `role="slider"` named `Cursor time` carrying `aria-valuetext`; `.wave-cursor-bar` is one line with the time and at most four `name = value` pairs; the value column text for hex, decimal, x and z; keyboard stepping (ArrowRight and ArrowLeft) updates the readout.
- Draw assertions on the recording context: a bus segment labelled `0x1` at the right x; an x band with its hatch call; a density block for a dense fixture with the count in the tooltip; cursors, markers and the flag on the overlay; theme change repaints with the new palette values (the palette reader is stubbed).
- Behaviour: tree virtualisation (at most 60 rows), filter, add and duplicate handling, selection and reorder, groups, bit expansion, radix cycling, find value, marker table, go to time, follow toggle and double-click probing, the legend toggles, the analog readout grid, the values table and live region, every state row of the STA table with its exact strings and actions, the shortcut sheet, chips that open popovers being buttons, Esc bubbling when nothing is cancellable, state N1 and the save-failure message, a hidden document releasing its canvases, `contextlost` recovery, tables capped at 100 rows.
- **Tests that pin the old implementation are rewritten on purpose**, in the milestone that replaces the code, with the reason in the commit message: `WaveformViewer.ui.test.tsx` (SVG `text` and `title` assertions, "in TOP.tb", "20 ns simulated") and `AnalogWaveformViewer.ui.test.tsx` (1100 px canvas, margins 72 and 24, readout in `.output-toolbar`). `WaveformViewer.test.ts` and `AnalogWaveformViewer.test.ts` keep passing through `compat.ts` until W8 decides whether to retire them.

### 7.4 End-to-end tests (Playwright, real Chromium, recorded files)

`wave-beginner.spec.ts` (S-BEG on the pinned real counter plus S-BEG-X on the 4-state fixture, with a keyboard-only variant; real `WheelEvent`s with Ctrl and with trackpad-sized deltas), `wave-failure.spec.ts` (S-FAIL with a recorded log and the events route), `wave-analog.spec.ts` (S-ANA, three corners, the recorded RLC and two-pole runs), `wave-limits.spec.ts` (generated large file with a tiny budget: Limit states, Choose signals, Load more signals, cancel with a full window), `wave-theme.spec.ts` (dark, light, contrast, `forced-colors`, `prefers-reduced-motion` by `emulateMedia`; one pixel check at `deviceScaleFactor` 1.25), `wave-narrow.spec.ts` (360, 480 and 720 px: no horizontal page scroll, tools in `...`, popovers, state N1 below 300 px), `wave-persist.spec.ts` (Save view, reopen, re-run replaced by serving a changed file, rows missing, a teammate's changed view file winning over session memory, a read-only folder), `wave-export.spec.ts` (PNG download: signature and size; CSV text), `wave-perf.spec.ts` (section 6.3 item 3), and the existing `app/e2e/ide.spec.ts:834-861` updated to the new DOM (one `ArrowRight` instead of two with the first-change initial cursor; the accessible name moves to the slider and region). Each agent runs the suites with its own `SB_E2E_PORT` (8920-8939) and `SB_E2E_PROFILE` (a private folder under `C:/sbw/wave-design/env/<label>/`); W0 changes `app/playwright.config.ts` (today port 8799 hard-coded, `reuseExistingServer: false`, only `PYTHONPATH` passed) to read both, keeping 8799 and a fresh temporary profile as the CI defaults; large generated files are written inside that profile; never port 8765, never the owner's profile. They take screenshots at 360, 720 and 1440 px in three themes for review; screenshots are evidence, not pixel gates.

### 7.5 Accessibility tests

No new dependency, so no axe in v2.0 (if Phase 4 of the redesign adds an axe sweep, the wave suites join it). Automated: roles, names and states asserted in the component tests; focus order and the absence of traps by `Tab` and `Shift+Tab` sequences in e2e; the slider's `aria-valuetext`, the values table and the live-region text; contrast and colour-vision tests from tokens (7.2); `forced-colors` and `prefers-reduced-motion` emulated in e2e; S-BEG and S-FAIL walked by keyboard only; targets measured in e2e; 200 % zoom with no horizontal page scroll. What assistive technology actually says cannot be asserted here: W8 ships a manual checklist with the expected utterances for NVDA and Windows Narrator (it ships with Windows 11), run and recorded by the owner (an owner action, not an agent test), and the automated definition of done stops at roles, names and live-region text.

### 7.6 Service tests (pytest)

`tests/daemon/test_waveforms.py` (Range through the real artifact route, no compaction without `?view=true`, `HEAD`, the existing compaction tests unchanged), `tests/daemon/test_waveform_routes.py` (the raw route for `.vcd` and `.csv`, traversal, junction escape, 415, view-file round trip), `tests/daemon/test_wave_rules.py` (colour literals, forbidden DOM sinks, `--wave-*` tokens in all three themes), `tests/daemon/test_sim_events.py` (W7), `tests/daemon/test_sysinfo.py` (the memory route, W2), and the existing `test_packaging.py` and `test_gtkwave.py` unchanged.

### 7.7 Manual checks in the real window

At W3c, W6 and W8, never in the owner's install, never `%LOCALAPPDATA%/NanoMuck`, never port 8765. Engine measurements and key delivery (`F3`, `Ctrl+G`, `Backspace`, `Ctrl+Arrow`) run by driving the installed Edge/WebView2 runtime executable with Playwright over CDP, with a private `--user-data-dir` and a port in 8920-8939 (record both Chromium versions). The owner's installed application is not launched for this: it would start a second service on 8765 and share its profile. Checks that need the Tauri shell itself (clipboard image write, download dialogs, display scaling 125 % and 150 %, a token-enabled launch with `NANOMUCK_REQUIRE_TOKEN=1`) use a private Tauri build only where the toolchain is already installed (no downloads), else they are the owner's checklist. The 2.39 GB trace is run once. Each check is a line in the milestone report with a screenshot or a number.

### 7.8 Gates for every pull request

`npm run check`, `npm test`, `npm run build`, the e2e suites the milestone touches (with the agent's own `SB_E2E_PORT` and `SB_E2E_PROFILE`), and `pytest tests/daemon/test_waveforms.py tests/daemon/test_waveform_routes.py tests/daemon/test_wave_rules.py tests/daemon/test_sysinfo.py tests/daemon/test_packaging.py`. A milestone is not done while any of them fails or while a budget it owns is unmeasured.

## 8. Work breakdown

### 8.1 Milestones

Each milestone merges on its own, leaves the application releasable and has a written report (changes, checks run, limitations, blockers). Estimates are agent-hours of one agent working alone, including tests, the report and integration with its neighbours, not including waiting for the owner. Revision 1 set them at a third of the benchmark's planning days; the reviews measured that third as 0.21 to 0.28 for W2, W3 and W5 and counted 15-20 k production lines behind the module list, so the figures are now about 0.4 of the benchmark's days (about 92 human days for the 74 rows). The upper figure assumes rework.

| Id | Title | Scope (rows) | Depends on | Estimate |
|---|---|---|---|---|
| W0 | Foundations | Step 0: a read-only diff of the main tree's uncommitted edits to every shared file (`WaveformViewer.tsx`, `AnalogWaveformViewer.tsx`, `OutputViewer.tsx`, `App.tsx`, `api/client.ts`, `ProblemsDock.tsx`, `RunReview.tsx`, `app.py`) and a reservation or interface-handoff request through the team bridge for each, recording what is ported or superseded. Then: public types and frozen interfaces (`model/types.ts` with the `derived` role and the `names`, `lanes` and `exprs` seams, `render/contract.ts`, `worker/protocol.ts` with the credit window, `LoadSource` and the packed header, the parser interface); the 40 fixtures, the manifest (`legacyAgrees`, hand-written `defaultRows` for six entries, SHA-256 pins), real recordings (Icarus 4-state, ngspice analog) and seeded generators; the legacy parser as oracle; `--wave-*` tokens in the three themes (ACC-01 palette, validated) and `wave.css`; `test_wave_rules.py`; the PRF-04 harness; `app/playwright.config.ts` (`SB_E2E_PORT`, `SB_E2E_PROFILE`) | none | 10 h (8-14) |
| W1a | Digital data engine | Streaming VCD parser with all fixture rules, columnar model, packed header builder, hierarchy, exact time, limits and fuzz (PRF-01 parse, PRF-09); queries: value at, edges per language, glitch stops, activity counts, column summaries, search with direction and all-rows scope (SRC-01/05), radix, x/z and value names (FMT-01, FMT-02, FMT-05 logic), `defaultRows` (SIG-13 logic), pulse metrics (MEA-01 math); `compat-digital.ts` | W0 | 18 h (15-24) |
| W1b | Analog data engine | Typed CSV parser with the duplicate, backward and quoting policies, analog model, unit and stimulus inference, interpolation, envelope (brute force), SI formatting and ticks including log (NAV-05 math), statistics on prefix sums, levels, edges, crossings, delay, settling, slew, analog pulse metrics (MEA-01 to MEA-04 math), frequency response with unwrap, phase and gain margin, peak refinement (MEA-05 math), `phase.csv` join, expression parser and evaluator (MTH-01/02), FFT (MTH-03); recorded analog fixtures; `compat-analog.ts` | W0 | 24 h (20-30) |
| W2 | Worker, loading and limits | Worker entry, engine client with the credit window and terminate-cancel, watchdog, inline fallback, packed header transfer (B20), subset load, "Load more signals", measured projection, builder growth and peak accounting (PRF-05), model cache and visibility contract, the memory budget from the service route (`sysinfo.py`), STA-02..04 logic; service tests: Range through the artifact route, `.vcd` and `.csv` in `RAW_MEDIA`, the memory route; the spike of worker-side fetch (within 10 %, production CSP, token) and a cross-origin `Range` fetch; the 2.39 GB run again on the chosen route with long-task counts; the sections stretch | W0, W1a parser interface (not its completion) | 22 h (18-28) |
| W3a | Digital renderer and view math | Frame scheduler, canvas sizing from `devicePixelContentBoxSize`, context loss, palette and theme observer, ruler, digital rows with level of detail (PRF-02, PRF-03, FMT-02/03/04 drawing), label rules and cache, glitch and x-edge ticks, overlay layer, viewport (zoom with the wheel mapping, pan, fit, history: NAV-01/02/03/05), layout, hit testing | W0, W1a | 20 h (16-26) |
| W3b-1 | Digital document core | State store and history (SIG-15), commands and keymap (input-focus rule, layouts, extension slots), `WaveDocument`, rows, selection (SIG-04), sticky name and value columns (SIG-07), smart default view UI (SIG-13), cursor, snap and hover (MRK-01, MRK-04), radix menu (FMT-01), colours (SIG-12), states and `strings.ts` including N1 (STA-01..04), wrappers and `compat.ts`, rewritten UI tests; removes the SVG viewer and the instruction sentence at `WaveformViewer.tsx:103` | W0, W1a (W2 and W3a in parallel on the frozen interfaces; the inline engine in jsdom) | 18 h (14-24) |
| W3b-2 | Signal tree and accessible surface | Virtualised tree (SIG-01), filter with glob, regex and hide-constants (SIG-02), add signals (SIG-03), drag reorder, Choose signals dialog, shortcut sheet, values table and live region, the cursor slider (ACC-03), strip with `toolsHost`, popovers, undo UI | W3b-1 | 16 h (12-22) |
| W3c | Wire-up and first integration | The first hunks of `OutputViewer.tsx` and `App.tsx` (URL source, no text fetch, no `?view=true`, Explorer `.vcd`, `.fst` to M4), `api.rawFileRequest`, `onProbe` on Enter and double-click, integration of W2, W3a and W3b (draw contract, engine client), S-BEG steps 1 to 3 e2e on the pinned counter, the key-delivery check on the installed runtime, the release note of what the old viewer had that the new one lacks | W2, W3a, W3b-2 | 10 h (7-14) |
| W4 | Digital features | Groups and dividers (SIG-05), bit expansion (SIG-09), edge, change and glitch navigation UI (NAV-07), second cursor and edge count (MRK-02), markers and table (MRK-03, MRK-06), find value with direction and all-rows scope (SRC-01/05 UI), go to time (NAV-04), value names UI (FMT-05), overview strip (NAV-08, late), pulse metrics panel (MEA-01), digital keymap (NAV-06) | W3a, W3b-2 | 32 h (28-42) |
| W5a | Analog renderer and lanes | Analog drawing, explicit lanes and the legend menu (AXS-02), legend, toggles and live values (AXS-01), log, dB and Bode (AXS-04, AXS-05), autoscale, typed range and SI ticks (AXS-06), zoom, pan, box zoom, Pan or Zoom mode, history (AXS-07), envelope wiring (AXS-10), dual cursors with decade and octave readouts (MRK-08), logic rows (AXS-12, late), analog default traces (SIG-13), analog keymap, wrapper and rewritten UI tests | W1b, W3a, W3b-1 | 26 h (22-34) |
| W5b | Analog measurement, overlay, math | Measure panels: statistics, pulse metrics, crossings, edges, delay, settling, slew, frequency response with the printed conventions (MEA-01 to MEA-05), expression field and computed traces (MTH-01/02), FFT lane (MTH-03, late), run and corner overlay with colour-by, many runs and the band (AXS-09), Measure across runs (MEA-06, late), overlay CSV; S-ANA e2e | W5a, W3b-2 | 30 h (24-40) |
| W6 | Persistence, export, integration | View file with fingerprint, session memory with hash precedence and LRU, save failure (PER-01), reload in place and ghost rows (PER-02), PNG with its own layout, and clipboard (EXP-01), CSV (EXP-03), copy values (EXP-04), follow toggle and handle (INT-01), focus request (INT-02), ViewerDocument adapter with viewport sync, visibility and Esc bubbling (INT-03), extended run header (INT-04), Open in GTKWave with the not-installed path (INT-07), the later hunks of `OutputViewer.tsx` and `App.tsx` (companions, overlay candidates, focus), the `waveform-views/` paragraph of the project format policy | W3b-2, W3c (W4 and W5 in parallel on their own files) | 32 h (26-42) |
| W7 | Failure events (service) | Step 1 measures which simulator logs carry a time for `$fatal`, `$stop` and assertions; `sim_events.py`, the route, recorded or hand-authored logs, units and `from message`, tests (INT-05); starts with W0's schema | W0 | 12 h (10-16) |
| W8 | Integration, accessibility, performance, evidence, docs | Integration pass over W4 to W6 (about 6 h), keyboard-only and screen-reader pass with the owner-run NVDA and Narrator checklist (ACC-02/03/04), three-theme and three-width screenshots, `wave-perf.spec.ts` and `scripts/wave/perf.mjs`, re-measurement in the installed engine (B1 to B21, the 2.39 GB file once), `docs/user-guide/WAVEFORMS.md`, this document's status table, the decision on retiring the four legacy exports, the owner's answers recorded | W4, W5b, W6, W7 | 30 h (22-40) |

Total 300 h (242-396), against 202 h (169-266) in revision 1 (the review log says what each review added). The critical path W0, W1a, W3b-1, W3b-2, W3c, W6, W8 is about 134 h (the W5 path is about 120 h); with the parallel plan in 8.2 and four agents at once the elapsed time is about 135-145 agent-hours, with owner checkpoints after W3c (the digital viewer is visible; NAV-08 and the wheel mapping are judged there) and after W5b and W6. With one agent, or when usage limits allow fewer than four, the order by value is W0, W1a, W2, W3a, W3b-1, W3b-2, W3c (Beta N+1), then W6 (save, export, probe), W4, W1b, W5a, W5b, W7, W8.

**Cut line** if the schedule must give: slip in this order, never past the first "never": the section-parallel parse (stretch), INT-04 (extended), EXP-04, MRK-04, FMT-04, SIG-12, AXS-12, NAV-08, MTH-03, MEA-06, NAV-04, SIG-15, FMT-05, INT-07. Never slip: PRF-01/02/03/05/09 (so a file over the budget always has the Choose signals path), FMT-01/02, SIG-13, MRK-01, PER-01/02, ACC-01..04, STA-01..04, INT-01/02/03, MEA-03/04/05 with their printed conventions, MTH-01/02.

### 8.2 Parallel plan and file ownership

Agents working at the same time own disjoint files. Rule for shared files: one milestone writes each, and the edit is a small, self-contained hunk (at most 40 lines) reported to the owner with the other branches known to touch the same lines.

| Step | Runs in parallel | Why it is safe |
|---|---|---|
| 1 | W0, then W7 (starts with W0's schema) | W7 is service-only |
| 2 | W1a, W1b, W2 | disjoint directories; W2 codes against the frozen parser interface |
| 3 | W3a, W3b-1 (then W3b-2); W5a may start once W1b and W3a are in | disjoint directories joined by the frozen `render/contract.ts` |
| 4 | W3c alone (the integration point), then W4, W5b, W6 | each owns its own files and its own slice of the extension points |
| 5 | W8 | needs everything merged; touches no one else's work in progress |

Interface files pass on after W0: `worker/protocol.ts` to W2, `render/contract.ts` to W3a (with W3b-1's written agreement in the pull request), `model/types.ts` to W1a, with W1b adding the analog part in its own commit. A change names every affected milestone in its commit message; there may be no W0 owner left to ask. Integration allowances are explicit: W3c after W3, and the first task of W8 after W4 to W6.

| Owner | Creates and owns | Single-writer shared files it may touch | Must not touch |
|---|---|---|---|
| W0 | `model/types.ts`, `worker/protocol.ts`, `render/contract.ts` (frozen interfaces), `__fixtures__/**`, `__tests__/legacy/**`, `wave.css`, `app/e2e/fixtures/wave/**`, `scripts/wave/gen-*.mjs`, `tests/daemon/test_wave_rules.py`, the PRF-04 harness | `scripts/generate-themes.py` and the generated block of `app/src/styles.css` (W0 only); `app/playwright.config.ts` (W0 only: `SB_E2E_PORT`, `SB_E2E_PROFILE`) | everything else |
| W1a | `parse/vcd.ts`, `limits.ts`, `sniff.ts`; `model/store.ts`, `hierarchy.ts`, `time.ts`, `packed.ts`; `query/digital.ts`, `defaults.ts`, `radix.ts`, `search.ts`, `measure-digital.ts`; `compat-digital.ts`; their tests; `model/types.ts` after W0 | none | the analog files |
| W1b | `parse/csv.ts`; `model/analog.ts`; `query/analog.ts`, `decimate.ts`, `measure-analog.ts`, `expr.ts`, `fft.ts`; `view/units.ts`, `view/ticks.ts`; `compat-analog.ts`; their tests; the analog part of `model/types.ts` in its own commit | none | the digital files |
| W2 | `worker/parse.worker.ts`, `engine.ts`, `inline.ts`, `cache.ts`, `sections.ts`, `worker/protocol.ts` after W0; `daemon/nanomuckd/sysinfo.py`; `tests/daemon/test_waveforms.py` (additions), `test_waveform_routes.py`, `test_sysinfo.py` | `daemon/nanomuckd/app.py` (the `RAW_MEDIA` entries and one include line), `app/vite.config.ts` (only if the spike needs a worker option), `daemon/nanomuckd/trust.py` (CORS lists, only if the sections stretch is kept) | `parse/**`, `ui/**` |
| W3a | `render/frame.ts`, `palette.ts`, `digital.ts`, `ruler.ts`, `overlay.ts`; `view/viewport.ts`, `rows.ts`, `layout.ts`, `hit.ts`, `markers.ts`; `render/contract.ts` after W0 | none | `ui/**`, `state/**` |
| W3b-1 | `state/store.ts`, `history.ts`, `actions.ts`, `selectors.ts`, `keymap.ts`, `state/commands/{index,common,digital,analog}.ts` and `state/slices/{common,digital,analog}.ts` (empty slots), `ui/WaveDocument.tsx`, `RowList.tsx`, `ValueColumn.tsx`, `WaveCanvas.tsx`, `StateViews.tsx`, `strings.ts`, `compat.ts`, `index.ts`, `components/WaveformViewer.tsx`, their tests | none | `render/**` |
| W3b-2 | `ui/SignalTree.tsx`, `ChooseSignals.tsx`, `ShortcutSheet.tsx`, `ValuesTable.tsx`, `CursorSlider.tsx`, `Strip.tsx`; additions to `ui/strings.ts` (after W3b-1 has merged) | none | `render/**` |
| W3c | `app/e2e/wave-beginner.spec.ts` (steps 1 to 3) | `app/src/components/OutputViewer.tsx` and `app/src/App.tsx` (the first hunks of 5.10, at most 40 lines each), `app/src/api/client.ts` (`rawFileRequest` only), `app/e2e/ide.spec.ts` (the lines of 7.4) | `ui/**`, `render/**`, except integration fixes named in the report |
| W4 | `ui/digital/**`, `state/commands/digital.ts`, `state/slices/digital.ts`, `render/overview.ts` | none | the other slots |
| W5a | `ui/analog/**` (legend, lanes, axes, cursors), `render/analog.ts`, `state/commands/analog.ts`, `state/slices/analog.ts`, `components/AnalogWaveformViewer.tsx`, their tests | none | the other slots |
| W5b | `ui/analog/measure/**`, `ui/analog/expr/**`, `ui/analog/overlay/**`, `state/commands/analog-measure.ts`, `state/slices/analog-measure.ts` | none | W5a's files, except by a note in both reports |
| W6 | `state/persist.ts`, `session.ts`, `state/commands/common.ts`, `state/slices/common.ts`, `export/**`, `integration/**`, `ui/common/**` | `OutputViewer.tsx` and `App.tsx` (the later hunks of 5.10), `api/client.ts`, `ProblemsDock.tsx` and `RunReview.tsx` (the failure action, only if the shell track has not wired it, Q10), `docs/PROJECT_FORMAT_AND_UPGRADE_POLICY.md` (one paragraph on `waveform-views/`) | `ui/digital/**`, `ui/analog/**` |
| W7 | `daemon/nanomuckd/sim_events.py`, `tests/daemon/test_sim_events.py`, `tests/daemon/fixtures/sim-events/**` | `daemon/nanomuckd/app.py` (one include line; W2 adds its own) | `adapters/**` |
| W8 | `docs/user-guide/WAVEFORMS.md`, `docs/evidence/**`, `scripts/wave/perf.mjs`, `app/e2e/wave-*.spec.ts` (final form) | `app/package.json` (the `perf:wave` script only) | feature code, except accessibility fixes made after the others have merged |

### 8.3 Definition of done

Every milestone:
1. All tests of its scope pass (unit, component, e2e as listed in section 7, run with the agent's own `SB_E2E_PORT` and `SB_E2E_PROFILE`), together with `npm run check`, `npm run build` and the pytest gates of 7.8; no previously green test was weakened; tests rewritten on purpose say why in the commit message.
2. No colour literal and no forbidden DOM sink in `app/src/wave/**` (the scan test); every user-visible string is in `ui/strings.ts`.
3. The budgets the milestone owns are measured and recorded in its report (section 6); an unmeasured budget is not done.
4. New UI passes the accessibility checks of 7.5 for what it adds (roles, names, keyboard path, focus order, contrast).
5. No new dependency: `git diff` shows no change in `dependencies` of `app/package.json`, in the lock files or in `daemon` requirements.
6. The worktree builds, the viewers still open on today's files, and the milestone can be reverted alone.
7. Documentation: the status table below and, from W3b-1 on, the user guide section are updated.
8. Committed with `git commit -s`; the report lists what changed, which checks ran with their results, the limitations and any blocker, and says what was not verified (for example the installed engine).

Milestone specifics (a milestone names only the scenario steps it can pass): **W0** also: the fixtures reproduce from the generators, the hand-written `defaultRows` are listed in the report, two e2e runs with different `SB_E2E_PORT` and profile run side by side, and the main-tree diff review and the reservation requests are recorded; **W1a/W1b**: all fixture, fuzz and analytic tests pass and B6, B12, B13, B18, B21 are met by counters; **W2**: B2, B6b, B7, B8, B20 on the generated files, the Range, raw-route and memory-route tests, the spike result and the 2.39 GB run on the chosen route in the report; **W3a/W3b-1/W3b-2**: B9, B9b, B10, B14 on the digital viewer, the SVG viewer is gone from the wrapper; **W3c**: B1 and S-BEG steps 1 to 3 pass on the pinned counter, the 64 MiB refusal is gone for traces, and the release note lists what the old viewer had that the new one lacks; **W4**: S-BEG step 4 and the keyboard variant, and S-FAIL step 4, pass; **W5b**: S-ANA passes, B11, B21; **W6**: S-BEG step 5, S-FAIL steps 1, 2, 5 and 6 and the persistence and export e2e pass; **W7**: parser fixtures from real or labelled-synthetic logs, no event without an explicit time; **W8**: B1 to B21 re-measured in the installed engine, the three scenarios pass by keyboard only, screenshots in three themes at three widths, the owner's NVDA and Narrator checklist recorded, the open questions answered or recorded.

### 8.4 Status (update in each milestone commit)

| Id | State | Merged | Report |
|---|---|---|---|
| W0 | built on feature/waveform-v2, awaiting merge | | milestone report in the commit and C:/sbw/notes/wave-build-W0.md |
| W1a | built on feature/waveform-v2, awaiting merge | | milestone report in the commit and C:/sbw/notes/wave-build-W1a.md |
| W1b | built on feature/waveform-v2, awaiting merge | | milestone report in the commit and C:/sbw/notes/wave-build-W1b.md |
| W2 | built on feature/waveform-v2, awaiting merge; B6b met in the tree (renderer peak 1.25 to 1.27 x the model in Chromium, three runs, the builders free replaced buffers at once); open: B5b 11.9 to 14.0 s against 10 s on the generated 2.33 GB trace (parser skip path, W8 repeats it with the real trace), sections stretch slipped (cut line) | | milestone report in the commit, docs/evidence/wave-w2-2026-11-25.md and C:/sbw/notes/wave-build-W2.md |
| W3a | built on feature/waveform-v2, awaiting merge; acceptance A1 to A6 pass; B9 (issue median 6.3 to 7.3 ms of 8), B9b (1,500 labels, median 5.3 to 6.4 ms) and B14 (3 to 11 ms of 100) measured in Chromium; open: the pinch gain is not tuned against a trackpad, the installed engine is not measured (W8) | | milestone report in the commit, docs/evidence/wave-w3a-2026-11-25.md and C:/sbw/notes/wave-build-W3a.md |
| W3b-1 | built on feature/waveform-v2, awaiting merge; acceptance A1 to A7 and B10 pass (state store with a 50-step history, command registry and keymap with the input-focus, IME and AltGr rules, WaveDocument with rows, values, canvas, cursor slider, hover, row menu and every state of the STA table, the thin wrapper and compat.ts; the SVG viewer is gone); open: the plan's `24 of 145` is checked on a generated scope of the same shape because the pinned mv_accel is a slice that says `12 of 145 (133 hidden)`, `ide.spec.ts` 834-861 and 972-973 still read the old DOM (W3c), the analog wrapper keeps its own `parseAnalogCsv` until W5a, the toolbar is a minimal stand-in for the W3b-2 strip | | milestone report in the commit, docs/user-guide/WAVEFORMS.md and C:/sbw/notes/wave-build-W3b-1.md |
| W3b-2 | built on feature/waveform-v2, awaiting merge; acceptance A1 to A5 and B10 pass (virtualised signal tree with glob, regex and Hide constants, add signal, scope and subtree, drag and Alt+Arrow reorder, Choose signals and Load more signals, shortcut sheet with the current layout, values table and change list, cursor slider, live region at 300 ms, strip with `toolsHost`); open: the strip is a plain toolbar without roving arrow keys, tree rows carry `aria-level` but no set size, the tree is not shown while the values still load (L3), the screen-reader speech and the installed engine are not measured (W8), cancelling Load more signals shows the cancelled state | | milestone report in the commit and C:/sbw/notes/wave-build-W3b-2.md |
| W3c | built on feature/waveform-v2, awaiting merge; acceptance A1 to A5 pass: the digital viewer is fed by URL from run outputs and from the Explorer (raw route), `.fst` shows M4, Enter and double-click cross-probe, Raw output reads the text on demand, the memory budget is asked from the service; B1 15 to 51 ms median, B9 draw median 3.4 ms, B10 66 elements, B14 30 ms at most (Chromium 141 and Edge 158, headless); F3, Ctrl+G, Backspace and Ctrl+Arrow delivered in the installed Edge over CDP; open: a visible window and the Tauri shell are not measured (W8), the owner checkpoint (NAV-08, wheel mapping, default rows) | | milestone report in the commit, docs/evidence/wave-w3c-2026-11-29.md and C:/sbw/notes/wave-build-W3c.md |
| W4 | built on feature/waveform-v2, awaiting merge; acceptance A1 to A8 pass (groups and dividers, bus bits, second cursor with delta and clock, markers with table and go to time, find value, value names, measure panel, S-BEG step 4 and keyboard variant, S-BEG-X and S-FAIL step 4 in real Chromium) plus NAV-07 edges and glitches and NAV-08 overview; B10 (66 elements by default, 100 table rows added), B12 (24 probes a row at 10 M changes) and B18 (1 comparison a change, 24 probes an edge step) measured; open: names reach CSV and PNG through the shared formatter and are asserted there when W6 builds the exports, the failure flag direction is not built (W6 sets it), the overview is on trial until the owner checkpoint | | milestone report in the commit, docs/evidence/wave-w4-2026-11-25.md and C:/sbw/notes/wave-build-W4.md |
| W5a | built on feature/waveform-v2, awaiting merge; acceptance A1 to A6 pass: explicit lanes, legend with line styles and live values, log, dB and Bode axes, autoscale and locked ranges, the wheel map, Pan or Zoom mode, box zoom, 50 views, two cursors with the readout grid, logic rows, analog keymap, values table; B11 on a generated 1 M x 6 CSV (69 MiB) in headless Chromium: parse 372 ms, first frame 32 ms, draw p95 9.3 ms (brute force alone took 15 ms per frame in Node, so the min-max pyramid was built); the app does not pass `phase.csv` or a tools host yet (W6) | | |
| W5b | built on feature/waveform-v2, awaiting merge; acceptance A1 to A5 pass: measure panel with printed levels and drawn guides, expression traces, FFT, run overlay (colour by trace or run, band and worst case from seven), measure across runs, overlay CSV, S-ANA steps 1 to 5 in real Chromium with the pointer and by keyboard; B21 prefix sums of 1 M samples 7.1 ms, worst query 3.89 ms (Node, recorded); the recorded runs are analytic stand-ins and synthetic corner files (Q18); open: the app passes no `overlayCandidates` or `phase.csv` yet (W6), the installed engine and screen-reader speech are not measured (W8) | | milestone report in the commit and C:/sbw/notes/wave-build-W5b.md |
| W6 | built on feature/waveform-v2, awaiting merge: saved views and session memory (digital and analog), reload in place, PNG, CSV and copy values, focus, follow, the handle and Open waveform at failure in Run review and the Problems panel, with `Run stopped at` for an aborted run (needs W7: the route's answer is assumed, `aborted: true` included; S-FAIL ran against a synthetic answer); the tools of a digital document are in the dock strip (INT-03; analog tools stay in the document, a change in `ui/analog`); analog ghost rows are named by the chip but not drawn; the 7.5 checks of what W6 adds run in `app/e2e/wave-access.spec.ts` (no screen reader: W8) | | C:/sbw/notes/wave-build-W6.md |
| W7 | built on feature/waveform-v2, awaiting merge: `sim_events.py` and `GET /api/v1/jobs/{id}/sim-events`; A1 and A2 pass on synthetic logs; the A3 report is written, but nothing was measured on a simulator (no recorded run of either: formats unverified); no shipped example prints a time, so S-FAIL can promise `Run stopped at`; open: a failed Verilator or Icarus run lists no trace (adapters), so `Open waveform at failure` does not show for it | | docs/evidence/wave-w7-2026-11-29.md and C:/sbw/notes/wave-build-W7.md |
| W8 | built on feature/waveform-v2, awaiting merge: A1 (S-BEG, S-FAIL and S-ANA by keyboard in the real app) and A2 (360, 480, 720 px, N1 by width) pass in Playwright Chromium; A3 re-measured in the installed Edge 158 with the generated 2.33 GB trace (the real trace is off limits), B5b misses its budget; A4 (NVDA and Narrator) is the owner's checklist, not run; A5: status, questions and the retirement decision recorded. Open: N1 never shows under 160 px of height, no Expand action in the app, the Tauri window is not measured | | docs/evidence/wave-w8-2026-11-30.md, wave-perf-2026-11-30.json, wave-sr-checklist-2026-11-30.md |
| FIX-W | review fixes on feature/review-fixes-wave: Load more signals keeps the view and a viewer error stays in its document; FFT DC offset and short spans; AC phase in measurements and expressions, phase margin pairing; edge levels; saved views per testbench, Revert and newer files; analog outputs by URL; one memory budget divided between the open documents. Open (PRF-05, D14): the shared model cache of worker/cache.ts (one model for two views, eviction of hidden documents) is not wired in | | commit messages and C:/sbw/notes/fix-waveform.md |

## 9. Risks and open questions

### 9.1 Risks

| # | Risk | Effect | Mitigation | Where |
|---|---|---|---|---|
| RK1 | The worker's `fetch` is not wrapped by the SEC-2 token transport and its CSP is unproven in the packaged app; the main-thread route has no flow control of its own | a blocked fetch, or an unbounded queue (about 0.75 GB at 2.39 GB) and a slow cancel | the main thread fetches under an 8 MiB credit window and a user cancel terminates the worker; worker-side fetch wins only if within 10 % and clean under the CSP (W2 spike) | W2 |
| RK2 | jsdom has no `Worker`, canvas or `ResizeObserver` | untestable viewer | inline engine, recording context, pure modules, Playwright for pixels | W0, W3 |
| RK3 | Memory: `navigator.deviceMemory` was assumed capped at 8 GB, but the pane's Chromium 156 returns 16 here, and what matters on an 8 GB laptop is the available RAM, which the browser does not give | a wrong budget either way | the service reports available RAM (Q9, W2); one budget for all documents through the model cache; WebView2 158 checked in W8 | W2 |
| RK4 | The viewer-document contract is a proposal on another branch | rework at the seam | INT-03 is an adapter with optional props; `toolsHost` is optional; nothing else depends on it | W6 |
| RK5 | Merge conflicts with `feature/ui-redesign` (it edits `WaveformViewer.tsx:103`) and with uncommitted work in the main tree (`WaveformViewer.tsx` and `AnalogWaveformViewer.tsx` differ by 288 and 144 lines, `OutputViewer.tsx` by 178, `App.tsx` by 3,320 including branch drift; reviewer) | lost work or a broken merge | W0 step 0: a read-only diff and a reservation or interface-handoff request through the team bridge for each shared file, and a recorded note of what is ported or superseded; new modules, thin wrappers, single-writer shared files, hunks of at most 40 lines; this track deletes line 103, and "take this track's file" applies only after that note | W0, W3c, W6 |
| RK6 | Evidence limits: Chromium rather than WebView2; no Icarus or GHDL file on the PC (dialects from knowledge); benchmark pages were summarised by a small model, so key names and menu names need a check before they enter user documentation; no Tauri-window measurement | numbers differ in the installed app | budgets carry 2.5 to 3 times margin; W8 re-measures in the installed engine; fixtures cover the dialects from the format definition | W8 |
| RK7 | The failure-event parser depends on log formats; no testbench under `examples/` prints a time, and a time in a log has a unit (`$time` in the module unit, `%t` in the precision unit, simulator banners) | a wrong time shown as a fact | explicit times with explicit units only, `from message` marking, the measure-first step, the `Run stopped at` fallback read from the VCD, recorded fixtures | W7 |
| RK8 | A colour-blind-safe palette of eight may not exist at 3:1 on all three themes | fewer colours | the palette shrinks to the largest valid set (at least six); the non-colour channel carries the rest | W0 |
| RK9 | Shortcuts may be consumed by WebView2 or collide with the shell (`F3`, `Ctrl+G`, `Backspace`, `Ctrl+Arrow`) | a command that does nothing | the keymap is data; W3c verifies delivery on the installed runtime under CDP and W8 in the Tauri shell or by the owner's checklist; rebind | W3b-1, W3c |
| RK10 | Scope: 74 rows, about 300 agent-hours (242-396) | late or partial delivery | the cut line in 8.1; the serial order by value; owner checkpoints after W3c, W5b and W6 | all |
| RK11 | Timing tests are flaky on shared runners | red builds that mean nothing | counters and sizes gate; timings use 3 times margin, one retry; the perf script does not gate | W2, W8 |
| RK12 | Four-state designs with millions of x or z make the unknown plane large | memory above the budget | the lazy `unknown` plane is in the model from the start; the budget projection counts it | W1a |
| RK13 | Section-parallel parsing assumes line-oriented writers | wrong data on odd files | fallback to one worker for free-form files, `$comment` with `\n#` and spanning `$dumpoff`; the single worker already meets B4 and B5 | W2 |
| RK14 | A wheel-zoom viewer inside a scrolling document can trap the page scroll or the row list | frustration | Ctrl+wheel zooms; the plain wheel scrolls rows and zooms only when every row fits; the strip and keys always work (D11) | W3a |
| RK15 | Decimal formatting of wide buses with `BigInt` costs time per frame | slow redraw | formatted strings are cached per (row, value index); decimal is refused above 256 bits | W1a |
| RK16 | Measurement conventions differ from LTspice and ViVA (levels, phase-margin sign, crossings) | a confident wrong number | conventions printed with every result; recorded runs compared with ngspice `.meas`; Q17 | W1b, W5b |
| RK17 | Canvas text is expensive (10,000 labels cost 38-57 ms in Chromium; reviewer) | missed frames on bus-heavy views | label cap and cache, no new labels during gestures, B9b | W3a |
| RK18 | A screen reader may not speak a canvas page the way this specification assumes | ACC-03 untested in practice | slider and tables as the contract; an owner-run NVDA and Narrator checklist in W8 | W3b-2, W8 |
| RK19 | Parallel capacity (three to four agents at once) may not exist under usage limits | the 135-145 h elapsed plan becomes 300 h | the serial order by value in 8.1; Beta N+1 is useful on its own | all |
| RK20 | Real 4-state and analog recordings cannot be made without writing to the managed distribution | S-BEG-X and S-ANA lean on synthetic files | labelled synthetic fixtures; an owner-run recording list (Q18) | W0, W1b |

### 9.2 Open questions for the owner

Each has a default the team will use until the owner says otherwise.

**Answers as of 2026-11-30 (W8):** no answer to Q1 to Q20 is recorded; every default in the table is in use. The one statement of the
owner on record is the request of 2026-11-24 that started this track (the waveform window lacks many features and they are to be added).

**Retirement decision (W8-A5, follows Q7's default):** the four legacy exports `parseVcd`, `valueAt`, `changeTimes` (through
`compat-digital.ts`) and `parseAnalogCsv` (through `compat-analog.ts`) **stay in v2.0** and are removed in the first release after it,
together with the compat modules and `WaveformViewer.test.ts`, `WaveformViewer.ui.test.tsx` and `AnalogWaveformViewer.test.ts`, after
any assertion that still matters has moved to `app/src/wave/__tests__`. No application code imports them (only tests do, 2026-11-30); the
legacy oracle under `__tests__/legacy` stays for the relative speed check of 6.3.

| # | Question | Default |
|---|---|---|
| Q1 | Are the promotions (revision 1: minimap, marker table, pulse metrics, edge and response measurements, subset load, first-failure parse, Open in GTKWave; after review: expression traces, FFT, enum names, undo, level crossings, measure across runs, first x or z across rows, logic rows) and the 74-row T1 at about 300 agent-hours (242-396) acceptable, or should the cut line move? | as written |
| Q2 | **Dependencies and licences.** v2.0 adds no package and no binary. Later options reviewed and not taken: a charting library for analog (uPlot, MIT, from knowledge), D3 (ISC), the Rust `wellen` waveform parser through WASM (BSD-3-Clause, from knowledge; needs a Rust toolchain and a vendored binary blob; the CSP already allows `wasm-unsafe-eval`), `libfst` (MIT upstream, from knowledge). Any vendored code needs the review `docs/THIRD_PARTY.md` describes. Do you want any of them considered for v2.1? | none |
| Q3 | **FST.** Keep GTKWave as the only FST route in v2.0? The installed Verilator 5.020 supports `--trace-fst` (the flow passes only `--trace`); FST is typically an order of magnitude smaller on disk (from knowledge) but would not make the viewer faster, since the VCD scanner already loads the largest real trace in 11 s. Reading FST in the browser needs zlib (available as `DecompressionStream`), LZ4 and FastLZ decoders and the block layout, about 1 to 2 k lines (data report estimate). | VCD stays; FST through GTKWave; revisit with the W8 big-file evidence |
| Q4 | **Protocol decoders** (UART, SPI, I2C, and instruction decoders): wanted for the Tiny Tapeout and FPGA audience? If yes they are in-house, declarative and T2; scripted translators never run user code in the renderer (T3). | not before v2.1, decide after tester feedback |
| Q5 | **Compare runs.** Analog overlay of corners and runs is in v2.0. Digital compare (overlay, mismatch highlight, expected-value ghost) is T2: which comparisons matter (golden against new, before against after a fix), what identifies a run, and does Split right become Compare with a shared time axis? | analog only in v2.0 |
| Q6 | **Saved views.** Visible `waveform-views/<key>.sbview.json`, written on an explicit Save and meant to be committed, plus a per-viewer session memory that never touches the project? The alternative, `.wafersmith/`, is hidden, not git-selectable and written only by the service. | as written |
| Q7 | Delete the SVG viewers when W3 passes (default), or keep a hidden preference for one beta? | delete; the four legacy exports stay one release |
| Q8 | Leave `compact_vcd`, `?view=true` and the `.view.vcd` filtering in the two adapters untouched after the viewer stops using them, or remove them? | untouched |
| Q9 | Add a small service route reporting available RAM (W2) so the memory budget follows the machine (8 GB laptops matter more than 16 GB ones), and a T2 setting `Waveform memory limit`? | yes to the route; the setting is T2 |
| Q10 | Failure events: parse simulator logs in the service (W7) and let the shell team wire `Open waveform at failure` into Problems and Run review and into the next-step button through the `focus` prop? | yes |
| Q11 | Keyboard: are single-letter commands acceptable while the viewer has focus, and are there shell shortcuts beyond the reserved list that the viewer must avoid? Is the wheel mapping of D11 (Ctrl+wheel zooms, the plain wheel scrolls rows) right for your habits? | as in 3.3 |
| Q12 | `.vcd.gz` through the browser's `DecompressionStream` (no dependency): v2.1? | yes, v2.1 |
| Q13 | PNG export with light colours while the app is dark (print-friendly): T2, or sooner? | T2 |
| Q14 | Analog format: switch the ngspice adapter to the binary `.raw` (8 bytes per value, no 1.95 s Python conversion for 16 MB) and read it in the viewer? | keep CSV (the adapter prints 9 significant digits, so very long runs can repeat times; the duplicate-x policy covers it); reading `.raw` is a 60-line job once the adapter emits it |
| Q15 | Name column: the leaf plus range (`count [7:0]`), with a shared scope prefix shown once as a badge (`in TOP.tb`), and the shortest unique suffix when rows come from different scopes. | as stated |
| Q16 | **FFT, math traces and enum names** are T1 as the owner's list and the reviews require (expression traces core; FFT, enum names, undo and measure-across-runs late): about 35 h in total, FFT first to be cut. Confirm, or defer them with the seams kept (the `derived` trace role, the `exprs` and `names` fields) so that v2.1 needs no format change? | as written |
| Q17 | **Measurement conventions** (MEA-04/05): levels from the cursor A value and the settled tail, 10/90 thresholds, phase margin with the printed loop sign at the last downward 0 dB crossing. Match LTspice `.meas` where it differs, or keep these? | keep, printed with every number |
| Q18 | **Real recordings and testbenches.** May agents run the product's own flow from source on a private profile (Icarus 12.0, Verilator 5.020, ngspice) to record fixtures, provided nothing is written to the managed distribution, and otherwise label hand-authored files synthetic until you record them? May the shipped testbenches in `examples/` print `$time` on failure, so that S-FAIL has a real time (none does today)? | yes to the first; the second is your call, nothing changed meanwhile |
| Q19 | **Lanes and overlays.** Lane control through the legend menu (no drag between lanes in v2.0), logic rows late, up to 64 overlaid runs with a min-max band above 6, Monte Carlo and 45-corner matrices included? | as written |
| Q20 | **Open a file from outside the project** (OPN-01: a picker or a drop read by the worker, no service round trip) and GTKWave `.gtkw` import (PER-04, moved up to T2): v2.1? | v2.1 |

## 10. What ships when, relative to the shell redesign

The redesign (`UI_DESIGN_V2.md`, phases 0 to 4) changes the frame around viewers; this track changes what is inside. The two meet at `OutputViewer`, the document contract, the tokens and the command palette, and the plan keeps each seam small.

| This track | Independent of the redesign? | What it needs from the redesign, and until then |
|---|---|---|
| W0 to W3c (foundations, engines, worker, digital viewer, wire-up) | yes: new modules, thin wrappers, today's tiles host the viewer, which lays out by container width and works from 360 px up (state N1 below 300 px; the audit's P01 and P15 tiles under 200 px show it until the shell's Expanded rule lands) | tokens: W0 adds `--wave-*` through the current generator; Phase 0 moves them into the authored table (a mechanical change by the UI track, after which its contrast test covers the wave pairs) |
| W4, W5a, W5b (digital features, analog viewer) | yes | none |
| W6 persistence, export, cross-probe, focus | yes, with a compact toolbar inside the viewer | Phase 2 (viewers as documents): passes `toolsHost` and the strip takes over the tools; until then the viewer draws its own toolbar. `Open waveform at failure` appears as a button in today's Problems and Run review; Phase 3's `nextStep()` calls the same `focus` |
| W7 failure events | yes (service only) | none |
| W8 evidence | after the others | Phase 4's screenshots and axe sweep, if present, include the wave suites |

**Release train.**
1. **Beta N+1**: W0 to W3c: the new digital viewer with its engine (fast open of big traces, real units, every signal, zoom, pan, cursor, values, X and Z, themes, keyboard basics, `onProbe` on Enter and double-click) replaces the SVG viewer inside the existing tile, fed by URL from the first hunk of `OutputViewer.tsx`; the 64 MiB refusal is gone for traces. The release note lists what the old viewer had that this one lacks (no saved view, no PNG, no follow toggle until W6).
2. **Beta N+2**: W4, W5a and W5b: the digital features and the analog viewer, with measurements and math.
3. **Beta N+3**, or with the redesign's Phase 2 and 3 if those land first: W6 and W7: saved views, export, open at failure, the document adapter.
4. **v2.0**: W8 evidence: budgets re-measured in the installed engine, the three scenarios by keyboard, the user guide, the owner's answers to section 9.2 recorded here.

**Branches.** `feature/waveform-v2` merges into `release/windows-beta`, milestone by milestone, after the owner's checkpoint; `feature/ui-redesign` rebases onto it and takes this track's version of `WaveformViewer.tsx` and `AnalogWaveformViewer.tsx` (line 103 is gone). Nothing here touches the main tree's uncommitted work, the owner's installed beta, port 8765 or `%LOCALAPPDATA%/NanoMuck`. A milestone is reverted by reverting its merge; the legacy exports keep the old tests meaningful until W8.

## Appendix A. Evidence

Outside the repository, on the build PC (`C:/sbw/wave-design/`); the figures quoted above are copied from them, and W0 copies the fixtures and generators into the repository.

| File | Contents |
|---|---|
| `code-map.md`, `current-metrics.json`, `measure-current.mjs`, `harness/`, `gen/` | the map of the current viewers (line references on `176d180`), the baseline measurements, the gaps that can be proven, the rewrite risks |
| `benchmark.md`, `features.json`, `features.src.txt`, `build_benchmark.py` | 137 features in 14 areas rated against 19 tools from public documentation; 15 usability patterns; 10 common mistakes; the beginner and failed-run paths; scope measurement conventions |
| `data-report.md`, `results/*.json`, `fixtures/` (40 files and `manifest.json`), `bench/` | real waveform files on the PC, format coverage, parser prototype (`vcd-stream.mjs`), throughput, worker and transfer measurements, the 2.39 GB run, the recommended architecture |
| `docs/UI_DESIGN_V2.md` (branch `feature/ui-redesign`), `docs/UI_AUDIT.md` | the shell redesign; the audit's waveform findings: P03 (the instruction sentence at `WaveformViewer.tsx:103`), P13 (a 33,980 px wide waveform scroller in a 159 px tile), P01 and P15 (tiles under 200 px) |
| `daemon/nanomuckd/app.py` (artifact route 1227, raw route 768, file routes 755 and 785), `api/token.ts`, `docs/LOCAL_TRUST.md`, `docs/PROJECT_FORMAT_AND_UPGRADE_POLICY.md` | the service seams this specification relies on: `FileResponse` ranges, `RAW_MEDIA`, the SEC-2 token transport, `.wafersmith/` versus visible project files |

## Review log (revision 2, 2026-11-24)

Three independent reviews of revision 1 (A: digital and UX, B: analog, C: architecture and process) raised 4 blockers, 23 majors and about 35 minors, and listed missing features. Every blocker and major is accepted; where a part is answered instead, the reason is in the decision. Reviewer figures are marked "reviewer" in the text and were not re-run by the author. Four claims were checked against the repository for this revision and hold: the phase in `ngspice.py` is a principal value with no unwrap, `playwright.config.ts` hard-codes port 8799 and passes only `PYTHONPATH`, no testbench under `examples/` prints a time, and the benchmark's NAV-01 row says the plain wheel scrolls the signal list. Length: this document is about 33,700 words, roughly 61 printed pages at 550 words a page, not the six pages asked for. The acceptance criteria the build briefs are cut from do not fit in six pages, so the owner's read is limited to the summary at the top and 9.2 (about three pages), and growth was held to what the findings required.

| Finding (reviewer, severity) | Decision |
|---|---|
| A1 SIG-13 picks constants as default rows (blocker) | Accepted. Activity ranking, constants left out and counted, token-based clock and reset names, a deterministic tie-break, hand-written `defaultRows` for six real files, table-driven and property tests (3.1). |
| A2 S-BEG cannot pass on any file named counter.vcd; no real 4-state trace (major) | Accepted. Fixtures pinned by SHA-256, scenario text from the pinned file, radix cycle defined, S-BEG-X on an Icarus recording or labelled synthetic (2.3, 7.1, Q18). |
| A3 and C2 The header as an object array costs 196-805 ms at 500 k signals (major) | Accepted. Packed header, B20, the PRF-09 limit tied to it (5.3, 5.4). |
| A4 Enum and state names left out (major) | Accepted. FMT-05 is T1 late; `names` is reserved in version 1. |
| A5 No testbench prints a simulation time, so S-FAIL degrades (major) | Accepted. W7 measures first; `Run stopped at` is read from the VCD and never guessed; units are required; a `$time` print in `examples/` is the owner's call (Q18). |
| A6-A19 Minors: edges per language, cycle readout, search direction, PRF-05 gaps, B6 formula, oracle flag, PER-01 precedence, wheel formula, keymap in inputs, glitches, M4 trigger, row identity, CSV range, estimates | Accepted as written in 3.1, 3.3, 5.4, 6.2 and 8.1. |
| B1 FFT and math traces are owner-named but T2 (blocker) | Accepted. MTH-01/02 core, MTH-03 late and first to cut; Q16; `derived`, `exprs` and `names` reserved from W0. |
| B2 Phase margin is wrong for inverting stages; no gain margin or "not reached" (blocker) | Accepted. The φ0 rule, unwrap, last crossing, gain margin and four tests (MEA-05). |
| B3 Lanes cannot be rearranged (major) | Accepted. Explicit lanes with membership, a legend menu, logic rows late. Dual axes (AXS-03) stay T2: the menu answers the reviewer's examples. |
| B4 Histogram levels misread ringing (major) | Accepted. Explicit levels, a flatness check, drawn lines, ζ tests in points (MEA-04). |
| B5 The overlay rule and the cap of 6 runs (major) | Accepted. Colour by trace or run, 64 runs, a band above 6 (AXS-09). |
| B6 No measurement across corners (major) | Accepted. MEA-06 late, long-format CSV. |
| B7 No crossings, delay or period on analog traces (major) | Accepted. MEA-03 core, MEA-01 on analog, delay, settling and slew in MEA-04. |
| B8 W1b and W5 under-estimated (major) | Accepted. W1b 24 h, W5 split into W5a and W5b (8.1). |
| B9 Analog fixtures never see a real SPICE grid (major) | Accepted. Recorded runs where no write to the managed distribution is needed, else labelled synthetic; RK16, RK20, Q18. |
| B10-B17 Minors: peak refinement, quadrature, log-axis readouts, CSV contract, pyramid, default-trace fallback, AC units, pointer map | Accepted. The pyramid is late; a drag keeps panning, with a Pan or Zoom toggle (the claim about LTspice habits is unverified). |
| C1 No flow control; a cancel waits behind the queue (blocker) | Accepted. Credit window, terminate-cancel, in-flight bytes budgeted; worker-side fetch wins within 10 % in the W2 spike. |
| C3 B6 and the projection are not properties of the model (major) | Accepted. Formula-based B6, measured projection, builder growth, B6b. |
| C4 One budget per file; no cache or lifecycle (major) | Accepted. Model cache, hidden documents release canvases, subset persisted, RAM route; the deviceMemory premise is corrected (RK3). |
| C5 The release train against file ownership (major) | Accepted. W3c wire-up; each milestone names only the steps it can pass. |
| C6 View identity, precedence and save failure (major) | Accepted. Key by path and analysis kind, fingerprint, hash precedence, save-failure strings, a policy paragraph. |
| C7 The plain wheel zooms against the benchmark (major) | Accepted (D11). |
| C8 B9 ignores the cost of text (major) | Accepted. Label cap and cache, B9b; p95 recorded by a non-gating script. |
| C9 The screen-reader contract (major) | Accepted. Slider and tables; an owner-run NVDA and Narrator checklist. |
| C10 The e2e harness hard-codes port 8799 (major) | Accepted; W0 hunk in `playwright.config.ts`. |
| C11 Estimates and the parallel plan (major) | Accepted: 300 h, W3b split, W3c, integration allowances, a serial order. Answered in part: the installed app is not launched for engine measurements, because a second instance would start a service on 8765 and share the owner's profile; the installed runtime is driven over CDP instead (7.7). |
| C12 Scope against the owner's list (major) | Accepted. Q16; NAV-08 late; FMT-05 and SIG-15 late. |
| C13 Mismatches with the shell redesign (major) | Accepted. Esc bubbling, status buttons, the shell Dialog, a minimal header in INT-03, `--h-ctl`, state N1, viewport sync; the extended header (INT-04) stays late. |
| C14 Minors: failure-time units, GTKWave not installed, row key, DOM budget, test policy, cut line and B5, keyboard tests, session quota, process files, CORS Range, canvas sizing | Accepted (5.4, 5.11, 6.2, 6.3, 7.7, 8.1). |
| Missing features, all three reviews | T1 where they close a stated gap (FMT-05, SIG-15, SRC-05, MTH-01 to MTH-03, MEA-03, MEA-06, AXS-12); the rest T2 with ids (SMP-01, SMP-02, OPN-01, NAV-14, MEA-10, PER-04) or as listed in 3.4. |
| "What held up" (A) | Recorded; no action. |
