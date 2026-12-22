# NanoMuck UI audit

Date: 2026-11-24. Branch `feature/ui-redesign`, cut from `release/windows-beta` at 41c49dc (0.5.0-beta.1).
This is the audit phase of the UI/UX redesign: what the current shell does, measured, before anything changes. No code was changed. File and line numbers are those of 41c49dc; many lines have moved since.
Read with `docs/UNIFIED_WORKSPACE.md`.

The owner's words (2026-11-24, with a screenshot of the installed beta): "also completely redesign the UI. some looks nice some looks ugly. and once everything is opened it's all messy. like why would you list window, float and other options and why would you need to tell everything. see if I open everything it's very messy."
The owner liked the pipeline cards and the status chips. Direction: a modern IDE for chip design that is beginner-friendly and expert-friendly; one obvious next action for a beginner; never hide real tool output; honest status; accessible; readable in dark, light and high contrast.

## Method, scope and limits

- Build: `vite build` of 41c49dc served against a private daemon (port 8880, private `LOCALAPPDATA` and settings folder), so no real project or setting was touched. Fixtures: "beta Counter Lab" (passing RTL simulation and ASIC run; 0 errors, 1 warning) and "Counter Timing Failure" (timing failure; 1 error).
- Scenarios: S2 default layout (Explorer, editor, Project overview: 3 tiles); S3a the "owner set" (9 tiles); S3 everything open (20 tiles, all opened through the real menus: 14 visible, 6 behind tabs); S4 failed run; S5 smaller windows; S6 light and high contrast; S7 dialogs; S8 menus; S9 window controls; `P-<tile>` one maximized shot per tile. Default size 2000x1250, dark theme.
- Measured in the DOM by scripts in `C:/sbw/ui-audit` (`measure.mjs`, `panels.mjs`, `dialogs.mjs`, `overflow.mjs`, `boundary.mjs`; start the daemon with `start-daemon.ps1 -Port 8880`, rebuild fixtures with `make-all.sh`). Data and screenshots stay outside the repository and are cited by file name, abbreviated: `S3-everything` is `S3-everything-2000x1250-dark.png` (section 7).
- Not measured: keyboard order of the main shell, screen-reader output, browser zoom or text-size changes, motion, run durations and render time, the native session tile (needs a running native tool). "Installed, Not Verified" and the Diagnostics repair list come from the clean private profile and are not product defects.
- Severity: blocker = contradicts the brief or fails a core task for an ordinary user; major = clearly hurts clarity, accessibility or consistency; minor = polish or an edge case.

## 1. Summary

### The ten most damaging problems (evidence in section 4)

1. **P01 Tiling without limits.** 20 peer tiles split one dock into 14 groups (9 under 200 px, none under 160 px); text wraps word by word and tiles scroll inside tiles; the editor itself is hidden.
2. **P02 The "Windows" strip.** A permanent row with a select, Focus, Float, Maximize, Hide, Restore, Reset layout and a 10 px instruction sentence puts window-manager internals in front of every user.
3. **P03 Prose everywhere.** 17 text blocks over 12 words with everything open (14 of them prose; 2 in the default view), some at 16 px above 10 px labels.
4. **P04 No obvious next action, and it does not follow the state.** The Overview says "Choose a fabrication target" with a passing build (S2) and again with a failed build and 1 blocker (S4).
5. **P05 Three navigation systems plus a palette.** 59 menu items, 14 workflow actions, 7 rail buttons, 60 palette entries; one tile opens up to six ways; nothing says where you are.
6. **P06 Chrome eats the screen.** Five fixed rows (217 px, 17.4% of 1250 px) before the first tab; shell chrome 30.8% with everything open and 53.5% at 1100x720, where content is 30.5%.
7. **P07 No shared type, size or control scale.** 11 font sizes, 5 families, 17 button heights, 7 radii, 8 panel-title sizes, 4 chip implementations.
8. **P08 Controls without visible boundaries.** 4 of 56 meet 3:1 in dark, 0 in light; 31 have neither border nor fill; 18 controls are under 24 px.
9. **P09 Light and high contrast are generated, not designed.** Light fails AA for 17 of 96 text elements in the default view (worst 2.37:1); high contrast passes text but is a patchwork; 421 hex tokens against 8 semantic variables.
10. **P10 Dialogs ignore the keyboard.** Escape closes 1 of 16, focus moves in for 4 of 16, Tab leaves all 16; three backdrops, four base font sizes.

### Why "everything open" is messy (structural, not cosmetic)

The shell has one layout rule and no layout model. Each of the 21 `WorkspaceTile` registrations in `App.tsx` (lines 1392-1502) is a peer that asks dockview to split beside the editor (11 ask for `side="right"`, 3 for `below`, 2 for `left`; the rest tab into the editor group) and the only limit is a 160 px minimum width (`TileWorkspace.tsx:52`). Opening is mostly additive, and the few actions that close other tiles do so as side effects (the Waveform button opens Results and closes Overview; opening an output closes Run output and ASIC flow; Split output closes Overview), so there is no rule a user can learn. Twenty tiles therefore become 14 groups, 9 narrower than 200 px, and at 1100 px the dock reaches 1836 px while the page cannot scroll sideways. Every tile is a full-height scrolling document with its own header, close button, title size, prose and form controls (maximized, none overflows horizontally), so a narrow tile can only wrap words and scroll inside another scroller (34 containers, 18 nested). Chrome multiplies with tiles: 14 tab strips and header rows worth 12.3% of the screen sit on top of five fixed rows worth 17.4%, leaving 58.3% for content at 2000x1250 and 30.5% at 1100x720. Because tiles are independent and each is reachable from several menus, the same fact is repeated in many of them (the failed build of S4 appears in five places) and the user must correlate them by eye. The shell hands that burden to the user through a Windows strip, a Reset layout that is not a default layout and an instruction sentence, instead of deciding what is visible for the task at hand.

## 2. Measurements

### 2.1 Default (S2) against everything open (S3), dark, 2000x1250

| Metric | S2 default | S3 everything | S3a owner set | S4 failed run |
|---|---:|---:|---:|---:|
| Tiles open / visible | 3 / 2 | 20 / 14 | 9 / 7 | 5 / 4 |
| DOM elements | 654 | 5,839 | 3,162 | 1,236 |
| Visible interactive controls (in DOM) | 61 (65) | 124 (397) | 90 (177) | 85 (106) |
| ...of those under 24 px / without accessible name | 3 / 0 | 18 / 0 | 11 / 0 | 5 / 0 |
| Distinct font sizes | 7 | 11 | 9 | 8 |
| Font families | 2 | 5 | 5 | 5 |
| Button radii / heights / radius-height combinations | 7 / 11 / 12 | 7 / 17 / 27 | 7 / 14 / 22 | 7 / 13 / 18 |
| Input radii / heights | 1 / 1 | 4 / 7 | 4 / 4 | 3 / 3 |
| Chip radii / heights | 2 / 2 | 3 / 4 | 1 / 4 | 2 / 4 |
| Distinct text / background / border colours | 20 / 15 / 10 | 33 / 27 / 22 | 32 / 24 / 18 | 27 / 22 / 16 |
| Tab strips: dock groups / `role=tablist` / strip-like rows | 2 / 2 / 9 | 14 / 16 / 35 | 7 / 7 / 19 | 4 / 4 / 13 |
| Scroll containers: capable / nested / scrolling now / nested and both scrolling | 5 / 2 / 0 / 0 | 34 / 18 / 13 / 2 | 18 / 9 / 5 / 0 | 9 / 4 / 1 / 0 |
| Text blocks over 12 words, shown without interaction | 2 | 17 | 9 | 5 |
| Repeated visible strings (2 or more occurrences) | 8 | 17 | 12 | 19 |
| Shell chrome, % of screen (app + dock) | 25.5 (22.7 + 2.8) | 30.8 (22.7 + 8.1) | 27.4 | 27.4 |
| Panel header rows, % of screen | 5.6 | 12.3 | 4.5 | 5.0 |
| Content (tile bodies minus headers), % | 69.1 | 58.3 | 68.6 | 68.0 |
| Text contrast failures, WCAG AA | 0 of 96 | 1 of 205 (4.17:1) | 1 of 161 (4.17:1) | 0 of 156 |

Font sizes: S2 10, 11, 12, 13, 14, 16, 21 px; S3 9, 9.2, 10, 11, 12, 13, 13.3, 14, 15, 16, 18 px. S3 families: Inter, monospace, Cascadia Code, Consolas and Arial (the browser default of a native control that does not inherit the font; 3 elements). S3 button radii: 0, 3, 4, 5, 6, 7, 12 px; heights run from 11 to 68 px. S3 chips use four classes (`eng-badge`, `eng-pill`, `rd-chip`, `status-pill`). The five rows above the dock are the title bar 56, menu bar 36, workflow bar 49, editor tabs 36 and Windows strip 40 = 217 px, which puts the first dock tab at 17.4% of the height in every scenario.

### 2.2 Smaller windows (dark)

| Viewport | S2 chrome / content | S3 chrome / panel headers / content | S3 visible controls | S3 groups under 200 px | S3 groups outside the window (dock right edge) |
|---|---:|---:|---:|---:|---:|
| 2000x1250 | 25.5% / 69.1% | 30.8% / 12.3% / 58.3% | 124 | 9 of 14 | 0 (2000 px) |
| 1440x900 | 34.9% / 58.3% | 42.5% / 16.2% / 42.5% | 95 | 10 of 13 | 2 (1676 px) |
| 1100x720 | 43.3% / 49.2% | 53.5% / 17.0% / 30.5% | 75 | 11 of 14 | 8 (1836 px) |

At 1440x900 the groups beyond the window are "ASIC flow" and "Compare"; at 1100x720 eight groups, from "Cross-probe" to "Compare". The page width equals the viewport at every size and the horizontal scrollbar is hidden, so they cannot be reached (`overflow.json`).

### 2.3 Contrast and control boundaries by theme

| Theme | S2 text failing AA | S3 text failing AA | S2 buttons, selects, inputs (56) with border or fill at 3:1 or more | faint (under 3:1) | no border and no fill |
|---|---:|---:|---:|---:|---:|
| dark | 0 of 96 | 1 of 205 (4.17:1) | 4 | 21 | 31 |
| light | 17 of 96 (worst 2.37:1) | 28 of 205 (worst 2.47:1) | 0 | 25 | 31 |
| high contrast | 0 of 96 | 0 of 205 | 5 | 20 | 31 |

Light failures in S2: the Passed chip, the Review chip, the primary button and accent-coloured text. The one dark failure is the terminal hint "Linux shell · NanoMuck runtime" (11 px). Controls with neither border nor fill include File, Edit, View, Run, Terminal, Tools, Windows, Help and the rail buttons Simulate, Build, Review; the six Windows-strip buttons have a 1.32:1 border in dark, 1.29:1 in light and 1:1 in high contrast. High contrast has no text failures but patchwork surfaces (`S6-default` and `S6-everything`, contrast variants). Colour system: 421 hex tokens (`--c-<hex>`) with 814 uses against 8 semantic variables; the light and contrast sets are generated by mirroring lightness (audit notes).

### 2.4 Long text shown without interaction (S2: 2 blocks; S3: 17)

Of the 17 blocks detected in S3, 14 are prose (listed); the other 3 are the pipeline's stop-after select options, the run card's status line (`pipeline.ts:344`) and the Learn tile's title line.

| Tile | Component file and line | Words | px | Starts with |
|---|---|---:|---:|---|
| shell (S2, S3) | `components/TileWorkspace.tsx:115` | 15 | 10 | "Drag tabs to group or split. Drag dividers to resize..." |
| overview (S2) | `daemon/nanomuckd/guide.py:116`, rendered by `Dashboard.tsx` | 19 | 12 | "No target yet. For a first chip, start from the Tiny Tapeout Tile Lab example..." |
| results | `components/ResultsBrowser.tsx:46` | 19 | 13.3 | "Recorded outputs from all project runs. Historical outputs may be out of date..." |
| pinned | `components/WaveformViewer.tsx:103` | 15 | 12 | "Hover the waveform, or focus it and use ..." |
| flow | `components/FlowPanel.tsx:120` | 29 | 16 | "Uses CPUs available inside Linux/WSL, not necessarily every host core..." |
| flow | `components/FlowPanel.tsx:121` | 33 | 16 | "On this large tutorial, budget roughly 2 GB per DRC worker..." |
| pipeline | `components/PipelinePanel.tsx:761` | 26 | 12 | "Runs the simulation, then the ASIC flow. It starts the real tools..." |
| pipeline | `app/src/ide/pipeline.ts:352` | 27 | 12 | "The build checks were judged and every required check passed..." |
| problems | text from the run record (also `app/src/ide/fixtures/pipelineCounter.json:35`) | 19 | 11 | "Next: Constrain the listed ports in the project SDC..." |
| review | `components/RunReview.tsx:29` | 17 | 12 | "Every run remains selectable..." |
| inference | `components/InferenceLab.tsx:603` | 24 | 13 | "This project has no inference lab. The lab needs the descriptor..." |
| characterization | `components/CharacterizationPanel.tsx:246` | 23 | 16 | title plus "Each check says what it proves and what it does not..." |
| readiness | text found at `components/DiagnosticsPanel.tsx:305` | 16 | 13 | "The app, the service, the runtime, the tools and the PDK all checked out just now." |
| diagnostics | `components/DiagnosticsPanel.tsx:303` | 39 | 12 | "Looks at the setup record and the tool checks and lists what could fix what it finds..." |
| learning | `components/LearningWorkbench.tsx:150` | 25 | 12 | "Learning only. These labs simulate logic in your browser..." |

### 2.5 Dialogs and panels

Dialogs (`dialogs.json`: 17 attempted, 16 opened as dialogs; "Run steps" did not open one):

| Measure | Result |
|---|---|
| Escape closes the dialog | 1 of 16 (Command palette); code scan: 19 of 22 modal dialogs have no Escape handler, and the 3 that do work only with focus inside |
| Focus moves into the dialog on open | 4 of 16 (Which tool when, Command palette, Find in files, Import portable project) |
| Tab leaves the dialog (no focus trap) | 16 of 16 |
| Base font sizes / heading sizes | 10, 11, 12, 16 px / 14, 16, 24 px |
| Backdrops | 3: rgba(0,0,0,0.667) (`project-settings-overlay`), rgba(5,7,10,0.66) with blur(8px) (`runtime-modal`), rgba(0,0,0,0.4) (`palette-backdrop`) |
| Size, share of the window | width 28% (IDE settings) to 100% (Runtime setup, FPGA handoff, portable import); height 13% (Tiny Tapeout) to 94% |
| Close control | "Close" in 8, an x glyph in 4, "Close handoff" in 1, none found in 2 (Command palette, Microfabrication), icon-only without an accessible name in 1 (Runtime setup) |

Panels (`panels.json`, each tile maximized in turn, 1924x970 px):
- The first heading-like text in a panel uses 8 sizes: 11, 12, 13, 15, 16, 18, 21 and 24 px.
- 14 of the 17 panels that have their own header repeat the dock tab's close button.
- No tile overflows horizontally when maximized: the failure is the width allotted to tiles, not their content.
- Visible controls per tile: Design suite 71, ASIC flow 24, Results library 21, Overview 18, Pipeline 16, Run review 16, down to 1 for the editor.

### 2.6 Duplicated information

- Repeated visible strings: S2 8, S3 17, S3a 12, S4 19 (table 2.1). Cross-tile examples recorded by the probe: `counter.vcd` 3 times (editor tab row, Results card, Compare tile); "How this run was started" 3 times (Results, Run review); "Timing constraints: Complete, but generic: no project SDC." in Pipeline and Problems (S3a); "LibreLane exited with code 2" and the run id in Overview and Problems (S4); "Check again" in Setup readiness and Diagnostics; "Runs" in Problems and Characterization; "Ready" in Characterization and Setup readiness; "Refresh" in Results and Inference lab.
- In S4 the failed ASIC build is shown in the status bar (error count 1), the Review rail button (red dot), the Overview (blocker count, Results row, Problems chip), the Pipeline card and the Problems dock.
- Setup state is told by the title bar "Connected" chip, the status bar "Runtime: wsl · available", a `SetupBanner` in the Overview (`App.tsx:1400`) and in ASIC flow (`App.tsx:1502`), the Setup readiness tile, the Diagnostics tile and the Runtime setup dialog; "Runtime setup" itself is a title-bar button, the rail gear and a Tools item.

## 3. Inventory

### 3.1 Tiles: 21 registrations in `App.tsx:1392-1502` (20 reachable headless)

Components live in `app/src/components/`. Menu names refer to section 3.2.

| id | Dock tab title | Component | Opened by | Duplicates or overlaps |
|---|---|---|---|---|
| `design` | file name, e.g. `counter.sv` | editor plus `LayoutEditor` and the schematic, netlist and analog viewers (App.tsx:1401) | always present (no `onClose`, so Hide is disabled); Focus editor | a file-tab row above the dock repeats its tab (S2) |
| `explorer` | Explorer | `FileTree` | rail Sources; View and Windows menus; Ctrl+B | `aside.sidebar` (App.tsx:1336) is a second Explorer when no file is open |
| `overview` | Project overview | `Dashboard`, `SetupBanner` | rail Overview; workflow Overview button | restates results, problems and setup shown elsewhere |
| `results` | Results library | `ResultsBrowser` | Windows menu; Inspect menu | run list and "How this run was started" repeat Run review |
| `review` | Run review · findings | `RunReview` | Windows menu; Inspect menu; Results "Review findings" | findings overlap Problems |
| `problems` | Problems & run history | `ProblemsDock` | rail Review; Windows menu; Verify menu; status bar; Ctrl+Shift+M | counts also in status bar, rail badge, Overview |
| `simulation` | Run output | `RunOutputPanel` | rail Simulate; View menu | Overview RTL simulation row; Pipeline stage |
| `flow` | ASIC flow | `FlowPanel`, `SetupBanner` | rail Build; View, Windows and Implement menus; 2 palette entries | configures the build the Pipeline runs; third place after Project settings (P20) |
| `pipeline` | RTL to GDS pipeline | `PipelinePanel` | View menu; Implement menu | ASIC flow, Run review, Overview ASIC build row (the owner likes its cards) |
| `terminal` | Terminal | `TerminalPanel` | rail terminal icon; Terminal menu; Ctrl+` | none; a real bash in the WSL distro |
| `readiness` | Setup readiness | `ReadinessPanel` | Tools menu; `SetupBanner` | Diagnostics, Runtime setup, status bar, title bar |
| `diagnostics` | Diagnostics and repair | `DiagnosticsPanel` | Tools menu | Setup readiness ("Check again" in both) |
| `learning` | Learn · NAND to computer | `LearningWorkbench` | Tools menu | none |
| `design-health` | Improve design · repair path | `DesignHealthPanel` | Verify menu | Problems; the Overview next step |
| `characterization` | Characterization & signoff | `CharacterizationPanel` | Verify menu | its Runs list repeats Problems -> Runs |
| `suite` | Design suite · tools, sharing & AI | `DesignSuitePanel` | Design menu | 71 visible controls, the densest tile |
| `inference` | Quantised inference lab | `InferenceLab` | Design menu; View menu | offered when the project has no lab (P19) |
| `cross-probe` | Cross-probe · shared signal | `CrossProbePanel` | Inspect menu; set when a signal is probed | overlaps the waveform views |
| `output:<job>:<path>` | `<artifact> · <job>` | `OutputViewer` (up to 12 kept, App.tsx:294) | Overview Waveform and Outputs; Results; Run output | `pinned` is a second copy of one artifact |
| `pinned` | Compare · `<artifact>` | `OutputViewer` | Results "Split ->"; Inspect -> Split current output (disabled until an output is open) | `counter.vcd` appears 3 times in S3 |
| `native` | Native `<tool>` | `EmbeddedToolViewer` | Windows -> Show native session and View -> Full-screen native tool (both disabled until a native tool runs); Design suite (GTKWave) | not reachable headless; not measured |

Outside the dock: 16 dialogs were measured (IDE settings, Project settings, Runtime setup, Chip project guide, Which tool when, Process nodes, Keyboard shortcuts, About, Command palette, Find in files, Chip & pads, Build experiments, Microfabrication, Tiny Tapeout, Import RTL / FPGA, Import portable project), plus the new-project wizard (`S7-new-project-wizard`).

### 3.2 The three navigation systems

| System | Where in code | Contents | User goal it serves | Observed problem |
|---|---|---|---|---|
| Menu bar | `App.tsx:1288` (`nav.menu-bar`) | 8 menus, 59 items (63 rows with 4 separators): File 5, Edit 9, View 8, Run 3, Terminal 4, Tools 20, Windows 6, Help 4 | application commands from desktop IDEs: files and projects, editing, showing panels, running, setup, help | Tools mixes settings, four external tool launchers (Xschem, Magic, KLayout, OpenROAD), target planners and diagnostics; View and Windows both show and hide the same tiles under different labels |
| Workflow menus | `WorkspaceActions.tsx`, mounted at `App.tsx:1349` (`nav.workbench-commandbar`) | Overview button; Design 3, Verify 3, Implement 3, Inspect 5 (14 actions with one-line descriptions); Focus editor, Versions | "where am I in the chip flow and what next": open the view for a stage; never starts a run (comment in code) | same targets as View and Windows; each use is two clicks and the popover closes on blur; Inference lab is offered without a lab (P19) |
| Activity rail | `App.tsx:1315-1334` (`aside.activity-bar`) | 7 buttons: Sources, Simulate, Build, Overview, Review (red dot on errors), Terminal (no label), gear = Runtime setup (no label) | frequent panel toggles | "active" means the tile is open, so Sources and Overview are both active in S2; Simulate and Build are disabled when the project lacks that tool |

Also navigating: the command palette (`CommandPalette.tsx`; a search button at `App.tsx:1311`; the list is cut at 60 entries by `slice(0, 60)` at line 60), the title bar ("Runtime setup", "Connected"), the status bar (Problems, Design connected, theme toggle, version) and the editor toolbar (Simulate, Save). Entry points counted: 59 + 14 + 7 = 80, plus 60 palette entries. ASIC flow opens six ways (rail, View, Windows, Implement, two palette entries); Problems seven (rail, Windows, Verify, status bar, Ctrl+Shift+M, palette, Overview Open Problems).

### 3.3 Window-management controls

| Control | Code | What it does in dockview | Observed |
|---|---|---|---|
| "Windows" label and select | `TileWorkspace.tsx:105-108`, CSS `workspace-shell.css:42-50`, `styles.css:2277` | lists every open tile by title; changing it only sets `selected`, the buttons act on that tile | a second way to pick a tile next to the tab bar |
| Focus | `:109` | `add()` if the tile is missing, then `panel.api.setActive()` and focus its content (`reveal`, `:39-43`) | select plus click for what a tab click does |
| Float | `:110` | `api.addFloatingGroup(panel, { width: 640, height: 420, position: { left: 40, top: 40 } })` | fixed size and place, clips content (`S9-float-design-suite`); the strip has no control to dock it back |
| Maximize | `:111` | `api.maximizeGroup(panel)`: the tile's whole group fills the dock | the strip and chrome stay |
| Hide | `:112` | calls the tile's `onClose`, an `App.tsx` state setter such as `setResultsOpen(false)`, not a dockview call | disabled for the editor; tooltip says "reopen it from the workspace tools", a name no control carries |
| Restore | `:113` | `api.exitMaximizedGroup()` | always enabled; does not dock a floating group |
| Reset layout | `:114` calling `reset` (`:55-62`) | `api.clear()`, re-adds the editor, then every open tile in source order using its `side`, `group` and `preferredWidth` hints; `suppress` stops `onClose` | not a stored default; all open tiles come back and the editor ends in a 160 px column (`S9-after-reset-layout`); no confirmation |
| Drag-hint sentence | `:115` | static `<small>`, 15 words, 10 px | says "Close panels to hide them" beside a Hide button |
| Focus editor (workflow bar) | `WorkspaceActions.tsx`, `onFocus` | removes Overview, Results, pinned and native tiles, keeps Explorer and Problems (audit notes; `explore5.json`) | not what "Focus" does |
| View -> Reset panel sizes | `App.tsx:1306` | a second reset; the audit did not record what it resets | |
| Persistence | `:66-80`, key `nanomuck.tiles.v1:<descriptorPath>` (`App.tsx:1391`) | `api.toJSON()` on every layout change; `fromJSON` on load, falling back to `reset` with a warning | the owner's layout is whatever the last drag produced |
| Tile sync | `:84-93` | re-adds any tile missing from the dock when the children change | closing the editor's tab leaves a ghost file tab ("counter.sv Simulate Save") and the editor returns on the next unrelated open (`explore5.json`) |
| Tab and panel close | dockview tab; each panel header | both close the tile | 14 of 17 headed panels show a second close button; no tab context menu (`explore5.json`) |

## 4. Problem list

"Change in" names the file or component the redesign must change, not a fix. Screenshot names are abbreviated (section 7); `.json` names are in the audit data folder. Grouping: structure P01, P02, P05, P06, P11, P12, P13, P15, P16, P17, P18, P20; content and honesty P03, P04, P14, P19, P23, P25, P27; visual system and accessibility P07, P08, P09, P10; plain defects P21, P22, P24, P26, P28.

### Blocker

| # | Problem | Evidence | Change in |
|---|---|---|---|
| P01 | Tiling without limits: every feature is a peer tile that splits the dock. S3: 14 groups, 9 under 200 px, none under 160; words wrap one per line ("Checked 38 s ago" breaks into four lines in `peek1`); a 159 px tile holds a 33,980 px wide waveform scroller and a file name runs one letter per line; the editor and Overview are not visible at all (background tabs of the "Learn" group). The owner's saved layout looks the same. | `S3-everything`, `S3a-owner-set`, `S5-everything-1440x900`, `S5-everything-1100x720`, all `P-*`, `peek1.png`; `overflow.json` | `TileWorkspace.tsx` (`add`: `minimumWidth: 160`, `side`), `App.tsx:1392-1502` |
| P02 | The "Windows" strip: a permanent 40 px row with a select, six buttons and the 10 px sentence "Drag tabs to group or split. Drag dividers to resize. Close panels to hide them." It exposes dockview calls to every user, repeats what tabs and dividers already do, and is the owner's named complaint. | `S2-default`, `S3-everything`, `S8-menu-Windows-open`, `S9-float-design-suite`, `S9-after-reset-layout`, `peek1.png` | `TileWorkspace.tsx:104-116`, `workspace-shell.css:42-50`, `styles.css:2277` |
| P03 | "Tell everything": 17 text blocks over 12 words in S3 (14 prose), 2 in S2, always visible. ASIC flow prose is 16 px, larger than the 10-11 px labels it explains. Much of it is honest and worth keeping ("not a fabrication acceptance"), but it belongs behind an info affordance or on one line. | `S3-everything`, `S2-default`, `P-flow`, `P-diagnostics`, `P-learning`, `peek1.png`; `paragraph-sources.json` | the files in table 2.4, notably `FlowPanel.tsx:120-121`, `DiagnosticsPanel.tsx:303`, `PipelinePanel.tsx:761`, `pipeline.ts:352`, `guide.py:116` |
| P04 | No obvious next action, and the Overview does not follow the state: S2 offers "Choose a fabrication target / Open Tiny Tapeout" while the ASIC build awaits review; S4 shows the same card beside a failed ASIC build and 1 blocker. The failure's own next step ("Jump to Timing & power analysis") appears only in the Pipeline tile. The Overview tile carries 18 visible controls. | `S2-default`, `S4-failed-run-pipeline-problems`, `S4a-failed-overview`; `panels.json` | `Dashboard.tsx`, `daemon/nanomuckd/guide.py:116`, `PipelinePanel.tsx` |
| P05 | Navigation: 59 menu items, 14 workflow actions, 7 rail buttons, 60 palette entries, plus title bar, status bar and toolbar buttons; nothing shows where the user is. One tile opens up to six ways; View (8) and Windows (6) overlap; Tools holds 20 mixed items. | `S8-menu-View-open`, `S8-menu-Windows-open`, `S8-menu-Tools-open`, `S8-workflow-Inspect-open`, `S8-workflow-Verify-open`; `inventory-menus.json` | `App.tsx:1277-1348`, `WorkspaceActions.tsx`, `CommandPalette.tsx` |

### Major

| # | Problem | Evidence | Change in |
|---|---|---|---|
| P06 | Chrome: five fixed rows above the dock (title bar 56, menu bar 36, workflow bar 49, editor tabs 36, Windows strip 40 = 217 px, 17.4% of 1250 px); shell chrome 25.5% (S2) and 30.8% (S3); 43.3% and 53.5% at 1100x720 with 30.5% content. | `S2-default`, `S3-everything`, `S5-default-1100x720`, `S5-everything-1100x720`; `metrics-*.json` | `App.tsx:1277-1391`, `workspace-shell.css`, `styles.css` |
| P07 | No type, size or control scale: 11 font sizes, 5 families (Arial = native controls), 17 button heights, 7 radii; panel titles in 8 sizes (11-24 px); four chip classes with 3 radii and 4 heights, so even the liked chips drift. | `S3-everything`, all `P-*`; `metrics-S3`, `panels.json` | `styles.css`, `components/*.css` (13 files), chip styles in `engineering-panels.css` (`eng-badge`, `eng-pill`), `readiness.css` (`rd-chip`) and `styles.css` (`status-pill`) |
| P08 | Controls have no visible boundary: of 56 buttons, selects and inputs in S2 only 4 (dark), 0 (light) and 5 (high contrast) reach 3:1; 31 have neither border nor fill (File to Help, rail buttons); 18 controls are under 24 px in S3 (3 in S2), e.g. a 62x16 tab button, an 11x11 close, the 183x22 "Find an action". | `S2-default`, `S6-default-2000x1250-light`, `S6-default-2000x1250-contrast`; `boundary.json`, `metrics-S3` | button, tab and menu rules in `styles.css`, `workspace-shell.css` |
| P09 | Themes: light fails AA for 17 of 96 text elements in S2 (worst 2.37:1: Passed chip, Review chip, primary button, accent text) and 28 of 205 in S3 (2.47:1); high contrast has 0 text failures but patchwork surfaces; dark S3 has 1 (terminal hint, 4.17:1). Cause: 421 hex tokens (814 uses) against 8 semantic variables, light and contrast generated by mirroring lightness. | `S6-default-2000x1250-light`, `S6-everything-2000x1250-light`, `S6-*-contrast`; `metrics-S2`, `metrics-S3` | `styles.css` theme tokens and the generator of the light and contrast sets |
| P10 | Dialogs: Escape closes 1 of 16; focus moves in for 4 of 16; Tab leaves 16 of 16; 3 backdrops, 4 base font sizes, widths 28-100% of the window; the Runtime setup close button has no accessible name; 19 of 22 modal dialogs have no Escape handler. | `S7-settings-dialog`, `S7-runtime-setup`, `S7-new-project-wizard`, `S7x-*`; `dialogs.json`, `dialogs-escape.json` | one shared modal for `project-settings-overlay`, `runtime-modal`, `palette-backdrop` (`styles.css`); `SettingsDialog.tsx`, `ProjectSettingsPanel.tsx`, `RuntimeSetupPanel.tsx`, `ToolGuide.tsx` |
| P11 | Window-manager defects: Float opens a fixed 640x420 box at (40,40) that clips content; Reset layout is not a default (re-adds all tiles in source order, the editor ends in a 160 px column); closing the editor's tab leaves a ghost file tab and the editor returns on the next unrelated open; Focus editor removes four tiles while Focus only activates; opening an output closes Run output and ASIC flow while the Waveform button opens Results and closes Overview; no tab context menu. | `S9-float-design-suite`, `S9-after-reset-layout`; `explore5.json`, `panels.json` | `TileWorkspace.tsx:55-62, 84-93, 109-114`, `WorkspaceActions.tsx` (`onFocus`), `App.tsx` open handlers |
| P12 | The dock can leave the window and the page cannot scroll to it: at 1440x900, 2 of 13 groups end beyond the viewport (right edge 1676 px); at 1100x720, 8 of 14 (1836 px); `bodyScrollWidth` stays at the viewport width. | `S5-everything-1440x900`, `S5-everything-1100x720`; `overflow.json` | `TileWorkspace.tsx` (dockview sizing), `styles.css:2276-2307` |
| P13 | Nested scrolling: 34 scroll-capable containers, 18 nested, 13 scrolling at once, 2 nested pairs both scrolling (waveform scroller 33,980 px wide in a 159 px tile; ASIC flow 2,568 px and pipeline 5,044 px tall in 160x970 tiles). | `S3-everything`; `metrics-S3` | `.tile-content`, `.flow-panel`, `.pl-panel`, `.results-browser`, `.wave-scroll` styles |
| P14 | The same fact in many places in different words: S4's failed build is in the status bar, rail badge, Overview (count, row, chip), Pipeline card and Problems row; setup state is in the title bar, status bar, two banners, two tiles and a dialog; S3 has 17 repeated strings. | `S4-failed-run-pipeline-problems`, `S3-everything`; `metrics-S3`, `metrics-S4` | `Dashboard.tsx`, `PipelinePanel.tsx`, `ProblemsDock.tsx`, `ReadinessPanel.tsx` (`SetupBanner`), `DiagnosticsPanel.tsx`, status bar `App.tsx:1635` |
| P15 | Squeezed forms and viewers: ASIC flow's thread, corner and worker fields show "Defaul"; the Check again button sits on top of the Setup readiness title; in the installed app the layout viewer opened in a 324x242 px tile at 1280x800 with a zero-height layer list until maximized (section 6). | `S3-everything`, `P-flow`, `peek1.png` | `FlowPanel.tsx` (Build performance fields), `ReadinessPanel.tsx`, layout viewer (`OutputViewer.tsx`, `gdsViewer.css`) |
| P16 | Each panel carries its own header, title size and close button on top of the dock tab: 14 of 17 headed panels repeat the dock tab's close (ASIC flow shows two in `peek1.png`); titles run from 11 to 24 px. | `S3-everything`, `peek1.png`; `panels.json` | each panel's header markup; `TileWorkspace.tsx` |
| P17 | Two Explorers and two file-tab strips: `aside.sidebar` when no file is open and the Explorer tile otherwise; the `.editor-tabs` row (with Simulate and Save) repeats the editor's dock tab (S2 shows `counter.sv` twice). | `S2-default`, `S2b-editor` | `App.tsx:1336-1344`, `:1392`, the editor tab row |
| P18 | Rail: Sources and Overview are both "active" in S2; Terminal and the gear are icon-only; the gear opens Runtime setup, not settings, and the title bar has a second "Runtime setup" button. | `S2-default`, `S3-everything` | `App.tsx:1315-1334`, title bar `:1277-1287` |
| P19 | Dead ends offered as actions: Design -> Quantised inference lab (and View -> Show quantised inference lab) open a tile that says "This project has no inference lab". | `S3-everything` (inference tile) | workflow `design` group in `App.tsx`, `InferenceLab.tsx:603` |
| P20 | Build setup and start are split over Project settings (dialog), ASIC flow (tile), RTL to GDS pipeline (tile), Run -> Build ASIC and the rail's Build button, with overlapping descriptions ("Sources, constraints and build parameters", "Configure and inspect the physical implementation flow", "Run RTL to GDSII and reopen what every stage did"); a beginner cannot tell which one to use. | `S3-everything` (ASIC flow beside pipeline); `inventory-menus.json` | `App.tsx:1349` workflow groups, `FlowPanel.tsx`, `PipelinePanel.tsx`, `ProjectSettingsPanel.tsx` |

### Minor

| # | Problem | Evidence | Change in |
|---|---|---|---|
| P21 | A squeezed terminal garbles prompt lines. | `P-terminal` | `TerminalPanel.tsx` (refit on resize) |
| P22 | Diagnostics shows "Terminal ... is open in ." (empty working directory). A real defect, unlike the repair list. | `P-diagnostics` | `DiagnosticsPanel.tsx` |
| P23 | Three date formats, e.g. "20 Nov 13:00" on the pipeline card and "20 Nov 2026, 12:00:00 UTC" in Results and Problems. | `S3-everything`, `S4-failed-run-pipeline-problems` | `app/src/ide/pipeline.ts`, `ResultsBrowser.tsx`, `ProblemsDock.tsx` |
| P24 | Run review shows status as plain text and a detached checkbox. | `P-review` | `RunReview.tsx` |
| P25 | Project settings text points to "Tools -> Design suite"; the Tools menu has no such item (it is under the Design workflow menu). | `S7x-project-settings` | `ProjectSettingsPanel.tsx` |
| P26 | The palette list is cut at 60 entries; it is also the only dialog that closes on Escape and takes focus on open (keep that). | `S7x-command-palette` | `CommandPalette.tsx:60` |
| P27 | The Hide tooltip says "reopen it from the workspace tools"; no control has that name. | `S2-default` | `TileWorkspace.tsx:112` |
| P28 | All tiles stay mounted (`renderer: "always"`): 397 controls in the DOM against 124 visible in S3; effect on speed not measured. | `S3-everything`; `metrics-S3` | `TileWorkspace.tsx:48` |

## 5. What works and should be kept

- **Pipeline stage cards and status chips** (`PipelinePanel.tsx`, `app/src/ide/pipeline.ts`): one row per stage with name, one-line result, duration, chip (Passed, Needs review, Failed, dashed Not run) and a chevron to the step; summary chips ("1 failed", "1 need review", "8 passed", "1 not run"); "First failure: ... Jump to ..."; a collapsed "What do the states mean?" (`S4-failed-run-pipeline-problems`, `P-pipeline`). Keep as the visual vocabulary, as one chip component instead of four.
- **Honest status wording**: "Build checks passed, needs review", "That is not a target precheck result and not a fabrication acceptance", "Not run yet.", "Review required", "Completed runs are tool results to read, not passes" (`pipeline.ts:344-352`, `Dashboard.tsx`). Keep the meaning, shorten it and move the long form behind a disclosure.
- **Overview Results table**: one row per activity (RTL simulation, RTL lint, ASIC build) with a status chip, run id and one or two actions, and "Target & technology" and "Design journey · evidence & prerequisites" collapsed (`S2-default`). Good progressive disclosure to extend.
- **Workflow grouping** Design / Verify / Implement / Inspect with one-line descriptions, Escape to close, focus returned to the trigger, and a reason shown for a disabled item ("Open an output first to compare it beside the design") in `WorkspaceActions.tsx`. The best model of the user's goals: make it the spine.
- **Command palette** ("Find an action", `CommandPalette.tsx`): grouped, searchable, takes focus, closes on Escape. Promote it as the expert path.
- **Real output stays reachable**: "Technical command and log" in Run output, "How this run was started" in Results, a real Terminal tile (bash in the WSL distro). Never hide these.
- **Status bar and rail badge**: version and commit, runtime state, problem counts, design connectivity, theme toggle; the red dot on Review in S4.
- **Measured positives**: dark default view has 0 text contrast failures; high contrast has 0 in S2 and S3; no control without an accessible name in any scenario (0 of 61, 90, 124, 85); every tile fits horizontally when maximized, so tile content is sound and the allocation of width is the problem.
- **dockview as the engine**: tabs, splits, groups, float, maximize, JSON persistence per project with a safe fallback and a visible warning (`TileWorkspace.tsx:63-82`). Keep it behind curated layouts.
- **Rules worth keeping**: navigation never starts an expensive run implicitly (`WorkspaceActions.tsx`); Diagnostics "Nothing runs until you choose a repair and confirm it" and never deletes projects or runs.

## 6. Facts from the installed app's real window (added by the coordinator, 2026-11-24, about 12:40)

Source: `C:/sbw/real-window/peek1.png` (2561x1566 px, read once) and the coordinator's observations. The status bar of `peek1.png` shows 0.5.0-beta.1 build fb2f85d (this audit used 41c49dc) and the High contrast theme.

- The installed 0.5.0-beta.1 still shows the "Windows" strip (Focus, Float, Maximize, Hide, Restore, Reset layout) and the sentence "Drag tabs to group or split. Drag dividers to resize. Close panels to hide them." So P02 ships in the beta, not only on the audited branch.
- The owner's saved layout has a Setup readiness column so narrow (under a tenth of the window width) that its text wraps almost word by word, while the Explorer holds roughly the left half of the window for seven file rows (P01, P15).
- ASIC flow shows a long explanatory paragraph at 16 px ("Uses CPUs available inside Linux/WSL ...") and a truncated field ("Defaul"), and the panel has its own close button beside the dock tab's (P03, P15, P16).
- At the default window size 1280x800 the layout viewer opened in a 324x242 px tile and its layer list had zero height until the tile was maximized (P01, P15).

## 7. Evidence index (kept outside the repository)

Shots in `C:/sbw/ui-audit/shots`; every `S` file ends in `-2000x1250-dark.png` unless a size or theme is part of the name below.
- S1 `start`; S2 `default`; S2b `editor`; S3a `owner-set`; S3 `everything`; S4 `failed-run-pipeline-problems`; S4a `failed-overview`; S4b `run-steps-dialog`.
- S5 `default` and `everything` at `1440x900` and `1100x720`; S6 `default` and `everything` as `2000x1250-light` and `2000x1250-contrast`.
- S7 `new-project-wizard`, `runtime-setup`, `settings-dialog`; S7x `chip-guide`, `command-palette`, `keyboard-shortcuts`, `process-nodes`, `project-settings`, `tool-guide`; S8 `menu-Tools-open`, `menu-View-open`, `menu-Windows-open`, `workflow-Inspect-open`, `workflow-Verify-open`; S9 `float-design-suite`, `after-reset-layout`.
- `P-<tile>.png` for characterization, cross-probe, design-health, design, diagnostics, explorer, flow, inference, learning, output, overview, pinned, pipeline, problems, readiness, results, review, simulation, suite, terminal. Data: `data/metrics-*.json`, `tables.md`, `panels.json`, `dialogs.json`, `dialogs-escape.json`, `boundary.json`, `overflow.json`, `paragraph-sources.json`, `explore5.json`, `inventory-menus.json`.

## 8. Resolution log (added 2026-11-25, end of phase 1)

The sections above are the audit as written. These lines come from the built UI of branch `feature/ui-redesign` (Counter project with two recorded runs, private daemon, headless Chromium, shell chrome as defined in section 2.1). The data stays outside the repository: `C:/sbw/ui-build/env/gate/measure-out` (`results.json` and shots at 1500x940 in three themes) and `C:/sbw/ui-build/env/gate/audit-data` (`metrics-*.json` from the section 2 script).

**Resolved**

- **P02** resolved (0109acf, 964f738, 8bb2fa0). The Windows strip, its select, buttons and instruction sentence are gone; a tab, View > Panels and the palette open a panel, and the panel menu holds the window commands. Evidence: the e2e test "no Windows strip", `app/src/components/TileWorkspace.test.tsx`.
- **P03** resolved except three panels (04947ae, d0fcb55, c15d776, 7a97693, 76df6f4, 1ed1381). The prose of table 2.4 is behind (i) popovers of at most 40 words; `app/e2e/prose.spec.ts` scans the default view and every panel in View > Panels and finds 0 offenders. The guard still defers Design suite (9 blocks), Improve design (4) and the Learn course text. Audit method: 0 blocks over 12 words in the default view (was 2) and at most 1 with everything open (was 17).
- **P10** resolved (e38bb95, d02f6d3, 3b8c1c6). 26 modal dialogs use one `Modal`: one scrim, widths 480 / 640 / 880, Escape, focus trapped and returned, a named close button (the Runtime setup close button has a name now). Left as they are because they are not modals: the inference-lab popover, four inline confirmations, the Learn overlay and the canvas notices. Evidence: the dialog contract in `app/src/ui/testing.tsx` used by `app/src/components/Dialogs.simple.test.tsx` and `app/src/components/Dialogs.workbench.test.tsx`, and the e2e specs.
- **P16** resolved (964f738). The dock tab strip is the only header of the 13 panels of the kill list: no own header row, no second close button; panel tools and the (...) menu sit in the strip.
- **P17** resolved (586c6d4, a008390). One Explorer (`aside.sidebar` is deleted) and no `.editor-tabs` row: the dock tab of the editor shows the file name and a dot while it has unsaved changes, and Simulate and Save sit in the strip.
- **P23** resolved (e1b945d). One date form ("20 Nov 12:00", UTC in the tooltip) from `app/src/ide/dates.ts` and the `When` component in Pipeline, Results, Problems and the panels.
- **P27** resolved (0109acf, 586c6d4). The Hide tooltip went with the strip; no source text says "workspace tools" or "reopen it from".

**Improved or measured, still open**

- **P01** resolved (phase 2.2). Everything open is 4 groups (left, documents, right, console) at 1100x720, 1440x900 and 2000x1250 and 3 at 900x700 and 820x600, none under its minimum (Explorer 200, right 320, console 120 high, document column 360); the narrowest pane is 276 px (was 13 groups, 8 under 200 px, narrowest 100 px at 1500x940). `e2e/regions.spec.ts`.
- **P05** resolved (phase 3.1). The menu bar (7 menus), the workflow row (14 actions) and the rail (7 buttons) are gone: one 44 px top bar holds a menu button, the project switcher, four stages, search, the split primary and Settings; the menu button, the primary's menu and the palette (no cut at 60) list one command registry, and a command that cannot run says why. `e2e/stagebar.spec.ts`.
- **P06** resolved (phases 1 and 3.1). Rows above the dock 217 -> 44 px (the top bar), status bar 28. Shell chrome now, default / everything open: 1500x940 11.1% / 13.0%, 2000x1250 8.3% / 10.0%, 1440x900 11.6% / 13.5%, 1100x720 14.4% / 16.2%; the target of 13% with everything open is met at 1500x940 (12.97% by geometry: 72 px of rows and four 32 px strips; a first build measured 13.6% because the 4 px dockview sash boxes counted, they are now a 1 px divider with an 8 px grab area, and `e2e/stagebar.spec.ts` guards the share). Before (phase 1): Shell chrome, default / everything open: 2000x1250 19.7% / 24.9% (was 25.5% / 30.8%); 1500x940 25.9% / 32.2%; 1440x900 27.0% / 33.8% (was 34.9% / 42.5%); 1100x720 33.5% / 44.0% (was 43.3% / 53.5%). Title bar, menu bar, workflow row and rail were 22.1% of 1500x940 and went in phase 3.1, so the phase 1 target of 20% is met at every size above (1100x720 with everything open is 16.2%).
- **P07** resolved for type, size and colour (phase 4, migrate; measured on the built UI: Counter project with two recorded runs, default view and everything open without the terminal, 1100x720, 1500x940 and 2000x1250, three themes, 18 states; script and results in `C:/sbw/ui-build/env/migrate`). Text sizes 12, 13 and 15 px (the `--fs-*` steps; was 11 sizes), two families (UI and mono; was 5), push buttons 28 or 36 px (was 19 heights) and list rows 32 or 52 px; every stylesheet takes spacing from `--sp-*` and radii from `--r-box` and `--r-pill`. Pipeline, run history and results states are the kit `Chip`. Left: most panels still draw their own `button`, `select` and `input` elements (styled from the tokens) instead of `ui/Button` and `ui/Field`, and some state labels outside those three lists keep their own classes.
- **P08** resolved for target size (phase 4, migrate; measured on the built UI: Counter project with two recorded runs, default view and everything open without the terminal, 1100x720, 1500x940 and 2000x1250, three themes, 18 states; script and results in `C:/sbw/ui-build/env/migrate`). Controls under 24 px: 0 in all 18 states (was 3 and 12). Bordered buttons, selects and inputs take `--border-control` (3:1 in every theme, a tested pair); ghost and strip icon buttons are borderless by design. The audit's per-control boundary count was not run again.
- **P09** resolved for text (phase 4, migrate; measured on the built UI: Counter project with two recorded runs, default view and everything open without the terminal, 1100x720, 1500x940 and 2000x1250, three themes, 18 states; script and results in `C:/sbw/ui-build/env/migrate`). Text under the WCAG AA ratio: 0 in all 18 states (light was 7 of 76 and 9 of 136, worst 3.03:1). No legacy `--c-*` colour is left in any stylesheet (a test fails if one returns), the dock inherits the theme's colour scheme (dockview forced dark native controls in the light theme), and the light accent is #0a7557 so it passes on all four surfaces. Not checked again: forced-colors mode, and text drawn inside SVG viewers and the editor, which the script does not read.
- **P11** resolved except one item (phase 2.2). No Float strip, no ghost editor tab (e2e), opening a panel closes no other (phase 2.1), Reset this layout moves every panel back to the preset's arrangement and closes nothing. Left: a tab context menu (the panel menu holds the commands) and Float is still a fixed box inside the window until the desktop-shell check of `docs/DOCKVIEW_SPIKE.md` section 5.
- **P12** resolved (phase 2.2). `e2e/regions.spec.ts` asserts, at 1100x720, 1440x900, 2000x1250, 900x700 and 820x600 with everything open, that no group lies outside the workspace and the page does not scroll sideways.

- **P13** open (phase 2.2, not re-measured). The cause that made tiles scroll inside tiles of 160 px is gone (no region is under its minimum); each panel still scrolls inside its region.
- **P15** resolved for the viewers (phase 2.3), improved elsewhere (phase 2.2). The right panels have 320 px at least and the documents 360 px. The layout viewer is a document of the centre: its tools are in the strip, its layer list sits beside the drawing from 480 px (collapsible) and is a popover under it, and the list has a minimum height of its own, so the zero-height list of the 324x242 px tile cannot occur; `e2e/viewers.spec.ts` measures the list at 1500 px and in the popover of a 520 px window (90 px high at least). A viewer that cannot have 360x240 opens Expanded.
- **P21** guarded (phase 2.2). A terminal that is hidden, collapsed to a rail or under about 20 columns by 3 rows is not fitted and no resize reaches the shell (unit test); not exercised against a live shell.
- **P28** resolved for the panels that are not viewers (phase 2.2). Every panel but the editor, the saved outputs, the native view and the terminal renders only while it is the visible tab: 75 controls in the page and 75 on screen with nine panels open at 1440x900 (S3: 397 against 124, counted with other rules).

- **P16** (viewers, phase 2.3). The layout, waveform, evidence, report and native viewers carry no title row, path row or toolbar of their own: the tab is the title, the tools are in the strip, run, file and time are behind the (i).

- **P18** resolved (phase 3.1). The rail is gone; the marks come from the recorded runs (Passed, Needs review, Failed, Running, Not run, or none); the gear is named Settings and opens the IDE settings, runtime setup is the status bar item.

- **P04** resolved (phase 3.2). One answer of `nextStep()` is the top bar's primary and the Journey's Next row; the Overview has no card and no filled button, and a fabrication target is offered only after a passed, reviewed build (unit table and `e2e/ide.spec.ts`).
- **P14** improved (phases 3.2 and 4). The Overview repeats no counts, problems or setup banner; the status bar owns state, and the Pipeline's first-failure banner shows only while the failing card is off screen. A failed Journey row shows its state and evidence only (migrate). Left: the Pipeline's "Why the run ended" still words the failure that Problems owns; the welcome screen keeps its setup banner.
- **P19** resolved (phase 3.2). Without `ai/inference-lab.json` the lab's commands are disabled with "This project has no inference lab."
- **P20** improved (phase 3.2). The primary starts runs, the ASIC settings lost their Build button and the RTL to GDS start moved under the Pipeline's Run options. Left: Project settings still edits the build sections, and the ASIC settings still show the live job.

- **P22** resolved (phase 4). A terminal opened in the project folder reads "is open in the project folder" (`tests/daemon/test_updates.py`).
- **P24** resolved (phase 4). Run review, now the Review view of Results, draws check and finding states as kit chips, and the redact box sits with the export buttons it changes.
- **P25** resolved for the app (phase 4). Project settings, Settings, the help dialog and the tool guide name the search, View > Panels and the project switcher. The five daemon messages that named "Tools > ..." now name today's way in (migrate).
- **P26** resolved (phase 3.1). The palette lists every command (no cut at 60) and still closes on Escape and takes focus on open (`e2e/stagebar.spec.ts`).

### State at gate 2 (end of phase 4, 2026-11-29, gates run on 6dd246d)

One line per problem. "Resolved" means a test or a measurement on the built UI shows it; anything not checked says so. Measurements: `e2e/audit.spec.ts` and the gate's script (`C:/sbw/ui-build/env/gate2/stagebar`).

- **P01** resolved: four regions, at most 5 panes, none under 200 px, none outside the window.
- **P02** resolved: no Windows strip.
- **P03** resolved except Design suite, Improve design and the Learn course text (deferred as documents); the layout viewer's keys and the terminal's empty text moved behind (i) at this gate.
- **P04** resolved: one next action from `nextStep()`.
- **P05** resolved: one top bar and one command registry.
- **P06** resolved: 11.1% by default and 13.0% with everything open at 1500x940 (was 25.5% and 30.8% at 2000x1250, now 8.3% and 10.0% there).
- **P07** partly: type 12, 13 and 15 px (one 20 px glyph with everything open), tokens for size, space and radius; about 460 buttons and 200 inputs still use their own markup instead of the kit.
- **P08** resolved for target size (none under 24 px in the measured states; the terminal's session list at 1100x720 was the last, fixed at this gate); bordered controls use a token tested at 3:1; the audit's per-control boundary count was not repeated.
- **P09** resolved for text (42 pairs, three themes, no text under 4.5:1 where measured); forced-colors and text drawn in SVG or by the editor not checked.
- **P10** resolved: one `Modal`; focus also returns to the menu button after a dialog opened from a menu, and a panel opened by an earlier command no longer takes the focus out of a dialog (both fixed at this gate).
- **P11** partly: no tab context menu; Float stays a box inside the window until the desktop-shell check.
- **P12** resolved: no group outside the window at the five sizes of `e2e/regions.spec.ts`.
- **P13** improved, measured again at 1500x940 and 2000x1250 with everything open: 13 scroll containers, 9 nested, 2 scrolling, no nested pair both scrolling (audit, 2000x1250: 34, 18, 13 and 2).
- **P14** partly: the Pipeline's "Why the run ended" and the welcome screen's setup banner still repeat facts; app notices are not in Problems.
- **P15** resolved for the viewers; the squeezed ASIC settings fields of the audit were not checked again.
- **P16** resolved: the dock tab strip is the only panel header.
- **P17** resolved: one Explorer, no second file-tab strip.
- **P18** resolved: no rail; the gear opens Settings.
- **P19** resolved: the inference lab's commands say why they are off.
- **P20** partly: Project settings still edits the build sections and the ASIC settings show the live job.
- **P21** guarded by a unit test; not exercised against a live shell.
- **P22** resolved.
- **P23** partly: the interface uses one date form, but run names worded by the service still carry "20 Nov 2026, 12:00:00 UTC" in Problems rows (seen at this gate).
- **P24** resolved.
- **P25** resolved.
- **P26** resolved.
- **P27** resolved.
- **P28** resolved for every panel that is not a viewer or the terminal.
