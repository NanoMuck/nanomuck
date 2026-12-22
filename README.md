# NanoMuck

**An open-source desktop workbench for making chips on open PDKs.** It takes RTL,
schematics and layouts through simulation, synthesis, place-and-route, DRC/LVS,
extraction and pad-ring assembly. Every command, log, report and artifact stays
in view.

NanoMuck is an *integration layer*. Yosys, OpenROAD, LibreLane, Magic, KLayout,
Netgen, ngspice, Xschem and Verilator do the engineering. NanoMuck installs and
pins them, drives them reproducibly, shows every step, and reports their results
without embellishment.

> **Status: 0.5.0-rc.7, a release candidate for Windows 11 x64, unsigned.** What it contains, and what it does
> not, is in [docs/RELEASE_NOTES.md](docs/RELEASE_NOTES.md). Digital RTL → GDS, analog labs and build
> experiments work with real tools on Windows (managed WSL2) and Linux. Builds are
> accepted **fail-closed**: a missing, skipped or disabled check blocks acceptance.
> **Examples** offers 20 samples, two for each of ten areas ([examples](docs/user-guide/EXAMPLES.md)).
> The padframed Counter Chip Lab (source only) passes build acceptance with a PDK seal ring, verified
> metal fill and density, and a verified power-up requirement (there is no POR circuit). The
> maintained submission targets are **Tiny Tapeout SKY130 (ttsky26d)**, **GF180MCU
> (ttgf26c)** and **IHP SG13CMOS5L (ttihp27a)**: local pre-flight with Tiny Tapeout's own configuration and official precheck,
> and an export in the official layout ([guide](docs/TINYTAPEOUT.md)). A whole GF180MCU chip of
> your own builds in wafer.space's pinned template and passes its official precheck
> ([guide](docs/WAFER_SPACE.md)). Hardened digital
> blocks can be placed as macros, also inside the pad-ring chip; ASAP7 builds as a
> learning-only flow through OpenROAD-flow-scripts. Nothing NanoMuck produces is
> a tapeout certificate. See [ROADMAP.md](ROADMAP.md) for what is missing. The plan, gates and
> acceptance tests for the first long-term-support (LTS) release are in
> [docs/LTS_RELEASE_CHECKLIST.md](docs/LTS_RELEASE_CHECKLIST.md) and what is supported where is in
> [docs/SUPPORT_MATRIX.md](docs/SUPPORT_MATRIX.md). No LTS release exists: nothing is signed, and no
> clean-machine or independent testing has been done.

## What you can do today

*Search for* means the **Find an action** box in the top bar (Ctrl+Shift+P): type the name, then press Enter.

| Workflow | Where in the IDE | Docs |
| --- | --- | --- |
| Write and simulate RTL (Verilator, waveforms) | Search for **Simulate RTL** | [Simulation](docs/user-guide/SIMULATION.md) |
| Build a digital block to GDS (LibreLane, SKY130A) | Search for **Build ASIC** | [ASIC flow](docs/user-guide/ASIC_FLOW.md) |
| Design on other open nodes: GF180MCU and IHP SG13G2 (RTL → GDS and transistor-level SPICE, all corners; a sample for each), and ASAP7 as a learning-only flow through OpenROAD-flow-scripts; see what each node supports and what is installed | Search for **Process nodes** | [Process nodes](docs/PDKS.md) |
| See and debug every flow step; stop after a step; eject/re-run one step | Search for **Inspect ASIC run steps** | [RTL → GDS](docs/RTL_TO_GDS.md#3-seeing-and-debugging-every-step) |
| Open each DRC finding at its location in KLayout; check timing constraints and clock-domain crossings as build checks; start an SDC from the real ports | Build checklist → Show locations; search for **Create timing constraints** | [RTL → GDS](docs/RTL_TO_GDS.md#3-seeing-and-debugging-every-step) |
| Own any of LibreLane's ~410 variables, type-checked | Project build settings → Advanced LibreLane variables | [Parameter ownership](docs/RTL_TO_GDS.md#2-parameters-who-owns-what) |
| Sweep parameters and compare runs with provenance | Search for **Build experiments** | [Experiments](docs/EXPERIMENTS.md) |
| Design an exploratory thin-film resistor using process provenance, live mask geometry, KLayout width/spacing checks and GDS review export (not lab approval) | In a Thin-film Resistor Lab project, search for **Microfabrication process** | [Microfabrication workspace](docs/MICROFABRICATION.md) |
| Harden a block once and place several copies as macros, also inside the pad-ring chip; the top build uses only accepted, current block builds | Search for **Build block**, then for **Build ASIC** | [Multi-block assembly](docs/RTL_TO_GDS.md#multi-block-assembly-hardened-digital-macros) |
| Plan pinout, drive modes (push-pull/open-drain), ESD and supply pads; build a padframed chip with seal ring and power-up check | Search for **Chip & pads** | [Chip assembly](docs/RTL_TO_GDS.md#4-chip-level-integration-pads-esd-pinout-power) |
| Build a Tiny Tapeout tile (SKY130, GF180MCU or IHP) with the shuttle's own configuration and official precheck, export a submission-ready repository | Search for **Tiny Tapeout target** | [Tiny Tapeout target](docs/TINYTAPEOUT.md) |
| Build a whole GF180MCU chip (pad ring, seal ring, ID cells) for a wafer.space run from its official template, checked with its official precheck; edit slot, supply, SRAM placement (floorplan) and asynchronous pads, see the pad map, all-corner timing and the GDS to submit | In a project with this target, search for **wafer.space target**, then for **Build ASIC** | [wafer.space target](docs/WAFER_SPACE.md) |
| See the whole project in one place: target, technology, every result with a distinct state (passed, review required, failed, out of date, running, not run), problems from RTL, target, simulation and build in one list that opens each at its source, every run, waivers for review findings, and one next step | Overview tab; Problems/Runs (Ctrl+Shift+M); status bar | [Workspace](docs/user-guide/WORKSPACE.md) |
| Start from an empty project and add your own files and settings; build the large RISC-V example (source only) by hand with a click-by-click guide | New project; Settings → Projects folder | [Build from scratch](examples/riscv-ooo/BUILD_FROM_SCRATCH.md) |
| Watch a build live: current step and elapsed time, every step's files, the running step's log; tune grouped key parameters (density, repair margins, routing layers…) with units and defaults | Search for **Inspect ASIC run steps**; ASIC flow panel → Key parameters | [ASIC flow](docs/user-guide/ASIC_FLOW.md) |
| Follow current findings to their exact run, relevant settings and verification steps; keep historical failures separate; dock characterization and cross-probing together | Improve design; Characterization & signoff; Cross-probe above the workspace | [Design repair](docs/user-guide/DESIGN_REPAIR.md) |
| Navigate the design: the instance tree from your RTL, each port's connection, hard macros with their placement, missing modules, unconnected inputs and unused modules; in the editor, hover a module for its ports and F12 / Ctrl+click to open its definition | Search for **Design hierarchy** (Ctrl+Shift+H); editor | [Projects](docs/user-guide/PROJECTS.md#design-hierarchy-and-navigation) |
| Learn with a sample: digital, analog, mixed signal, thin film, MEMS and nano, processors, AI hardware, process nodes, tape-out | Examples; **GUIDE.md** of the project | [Examples](docs/user-guide/EXAMPLES.md) |
| Make a small computer from its program to the files for a chip factory: a RISC-V microcontroller in a Tiny Tapeout tile | Examples → Tiny RISC-V Microcontroller | [Guide](examples/ttihp-mcu/GUIDE.md) |
| Read a large tutorial: an out-of-order RISC-V processor from FPGA RTL to a precheck-checked wafer.space die | In the source only | [Tutorial](examples/riscv-ooo/README.md) |
| Make a first chip with the Tiny Tapeout IHP Tile Lab: simulate, build, official precheck, export, run the repository's own test/gl_test/docs checks | Search for **Chip project guide**, then for **Tiny Tapeout target** | [First chip](docs/FIRST_CHIP.md) |
| Follow the seven stages from target to bring-up; a stage counts only with a result for the current files *and* settings | Search for **Chip project guide** | [First chip](docs/FIRST_CHIP.md#what-makes-a-result-count) |
| Capture schematics, run ngspice, draw layout, DRC/LVS, C/RC extraction | Analog labs | [Analog workbench](docs/user-guide/ANALOG_WORKBENCH.md) |
| Use a real terminal in the EDA runtime, command palette, find in files | Terminal (Ctrl+\`), Ctrl+Shift+P | — |

## Install

* **Windows 11 (x64):** read [Install, upgrade and remove](docs/user-guide/INSTALL.md), then
  run `NanoMuck_<version>_x64-setup.exe`. The installer adds the app only. In the app,
  **Set up the runtime** opens **Runtime Setup**, with a folder for the Linux environment
  filled in. **Review plan** shows the main commands first; the last one runs the script that
  installs the Linux tools. Nothing is installed before you choose **Install runtime**. It
  creates a private WSL2 environment and installs the tools (only partly pinned yet:
  [toolchain pinning](docs/TOOLCHAIN_PINNING.md)) and the SKY130A process kit. It may need
  Windows administrator approval and a restart. Afterwards most tools still start through Nix,
  which can download small things without asking
  ([the internet after setup](docs/user-guide/RUNTIME_SETUP.md#the-internet-after-setup)).
  See [first run](docs/user-guide/FIRST_RUN.md)
  and [runtime setup](docs/user-guide/RUNTIME_SETUP.md).
  Before anything of a project runs that this version did not make here from a template,
  NanoMuck asks you once for each folder. Your own projects from an older version are
  asked about too ([trusting a project](docs/user-guide/WORKSPACE.md#trusting-a-project)).
  Windows 10 22H2 is planned and untested. The installer is not code-signed. Download it only from
  [the releases of this project](https://github.com/nanomuck/nanomuck/releases) and compare its
  SHA-256 with `SHA256SUMS.txt` there ([support matrix](docs/SUPPORT_MATRIX.md)).
* **Linux:** build from source (below) with your own LibreLane/Yosys/Verilator and PDK.
* **macOS:** not supported yet (see the roadmap).

## Project documents

[Documentation index](docs/README.md) · [Roadmap](ROADMAP.md) ·
[Architecture](ARCHITECTURE.md) · [Contributing](CONTRIBUTING.md) ·
[Governance](GOVERNANCE.md) · [Security](SECURITY.md) ·
[Licensing & certification path](docs/CERTIFICATION_AND_LICENSING.md)

## Capability details by phase

NanoMuck is an open-source desktop workbench for hardware projects. The long-term goal is to make open-source silicon workflows coherent and understandable while keeping source files, commands, logs, reports, and artifacts accessible. It is an integration layer, not a replacement EDA engine.

The repository implements **Phase 0 through Phase 9** plus later extensions:

Later experimental extensions include native tool embedding, characterization,
mixed-signal integration examples and digital engineering checks. See
[engineering capability status](docs/ENGINEERING_CAPABILITY.md) for exact scope
and remaining limitations; the phase label is not a tapeout qualification claim.

- Tauri 2 desktop shell with a React, TypeScript, Vite, and Monaco frontend
- local Python FastAPI daemon (`nanomuckd`)
- versioned health and WebSocket APIs with reconnect state in the UI
- portable JSON project file (`.nanomuck`), its schema and validated project APIs
- native open-folder/file dialogs in the desktop shell
- project creation from the canonical Counter template
- project open, file tree, text editing, and atomic save
- explicit FPGA-to-ASIC RTL import, vendor/dependency review and hashed handoff ZIPs
  ([Vivado handoff guide](docs/FPGA_TO_ASIC.md)); no automatic FPGA build/program support
- a real asynchronous simulation job model with status, stages, cancellation, persistence, logs, commands, and artifacts
- a Verilator adapter that compiles and runs SystemVerilog on a configured Linux runtime
- live job events over WebSocket and a simulation console in the IDE
- VCD generation and artifact access for the canonical Counter project
- explicit `LinuxRuntime` execution and a guarded `WslRuntime` boundary
- a registered LibreLane Classic adapter with explicit SKY130/SCL readiness checks
- isolated ASIC run directories, generated versioned configuration, stage state, structured errors, final metrics, and artifact discovery
- an ASIC flow navigator that never invents tool progress or output
- resumable, elevated WSL2 installation at a user-selected Windows location
- direct Windows-daemon execution through a dedicated managed WSL distribution
- reproducible provisioning and verification for the digital, mixed-signal, and analog tool suite
- allow-listed WSLg launch boundaries for Xschem, Magic, KLayout, and OpenROAD
- a portable ngspice analog-project definition and canonical RC low-pass template
- a graphical Xschem-compatible circuit editor with component placement, dragging, properties, wiring, deletion, source view, and a rendered preview
- real cancellable ngspice transient jobs with streamed logs and preserved driver decks
- plotted multitrace analog waveforms that open automatically inside the IDE
- an editable, layered Magic layout canvas with visibility controls and rectangle geometry tools
- real SKY130A Magic DRC/extraction, KLayout GDS rendering, and Netgen LVS
- a canonical CMOS inverter layout that must match the official SKY130 reference cell
- a post-layout transient workflow with Magic-extracted capacitance, editable SPICE stimulus, SKY130 device models, and in-IDE ngspice waveforms
- a separate detailed RC transient that extracts distributed resistors and capacitors with Magic, reports component counts, and plots the ngspice result

LibreLane invokes Yosys and OpenROAD as part of its Classic flow. Phase 5 adds ngspice transient simulation and schematic capture; Phase 6 adds editable Magic geometry, extraction, DRC, rendered GDS, and LVS for the canonical SKY130 inverter. Phase 7 adds a capacitance-aware transient; Phase 8 adds detailed RC extraction and simulation. The SKY130 six-transistor op-amp example extends this with a project-local LVS reference and a real post-layout follower transient, but it is not general analog characterization. There is no simulated EDA progress: digital flow requires a real final GDS, analog simulation requires numeric trace data, layout verification requires clean DRC and matching LVS, and RC simulation requires actual extracted resistors and capacitors.

## Repository map

```text
app/                 React UI and Monaco editor
src-tauri/           Tauri 2 desktop shell
daemon/              nanomuckd API, project service, runtime boundaries
schemas/             portable project schema
examples/counter/    canonical Counter starter project
examples/rc-transient/ canonical ngspice RC starter project
  examples/README.md        all examples: 20 samples in the app, the others in the source only
  examples/sky130-ota/      PDK-native six-transistor op-amp layout and follower bench
  examples/tiny8-processor/ gate-level eight-bit processor and SKY130 ASIC build
  examples/pwm-analog-lab/  digital PWM, analog OTA, and explicit VCD-to-SPICE handoff
  examples/ttihp-mcu/       RISC-V microcontroller in a Tiny Tapeout tile
runtime/             managed WSL and EDA provisioning scripts
tests/               daemon contract and project-safety tests
docs/                development and user documentation
.github/workflows/   CI baseline
```

## Prerequisites

- Node.js 24 or later
- Python 3.11 or later
- Rust stable and the [Tauri 2 system prerequisites](https://v2.tauri.app/start/prerequisites/) for desktop development
- Verilator 5.x plus a C++ compiler and GNU Make for simulation
- optional for Phase 3: a compatible LibreLane installation and SKY130 PDK in Linux

## Quick start

### Windows desktop

From PowerShell:

```powershell
.\scripts\dev.ps1
```

The script creates `.venv`, installs both dependency sets, starts `nanomuckd`, waits for health readiness, and launches Tauri. It stops the daemon when the app exits.

The desktop window has one top bar: a menu button (**File**, **View**, **Help**), the stage bar
**Write / Simulate / Build / Review** (Alt+1 to Alt+4; each stage arranges the panels and carries a
mark from the recorded runs), search (**Ctrl+Shift+P**: every command is there, with the reason when
it cannot run), the run button with its menu, and **Settings**. Drag the thin edges beside Explorer,
above run output, or beside the right-hand panels to resize them; sizes are remembered per project
and stage. Use **View > Panels** to show or hide panels. In a Native
tab, **Full screen** lets Xschem, Magic, KLayout, or OpenROAD occupy the IDE and requests desktop-window full-screen; use
**Restore IDE** (or Escape while the IDE has keyboard focus) to return. Native edits
still need to be saved in the underlying tool before stopping its session.

For a distributable Windows installer, install the build tools first:
`.venv\Scripts\python -m pip install -e ".[dev,package]"`. Then run `powershell -NoProfile -ExecutionPolicy Bypass
-File scripts\build-windows.ps1`. The NSIS installer is written under
`src-tauri\target\release\bundle\nsis` when the Windows toolchain permits the build.

## Output workspace

Generated outputs stay inside the IDE. Successful digital simulations automatically open their
VCD waveform in a zoomable signal viewer. Analog transient runs open a multitrace voltage plot.
A finished ASIC build opens its layout. While you type, or work in the editor, nothing comes in front: a
notice offers **Open the layout** instead. A build that failed opens its synthesized netlist or, without one, the
layout or a picture that it made.
**Results library** opens the layout too, with zoom and scrolling. JSON metrics/configuration,
LEF, Verilog netlists, reports, and logs open in read-only Monaco tabs. GDS and ODB remain
available as binary build outputs and are represented visually by the generated layout tab.

### Linux desktop

```bash
./scripts/dev.sh
```

### Browser-only frontend development

Run the daemon and frontend in separate terminals:

```text
python -m venv .venv
.venv\Scripts\python -m pip install -e ".[dev]"
.venv\Scripts\python -m nanomuckd
```

```text
npm install
npm run dev
```

Open `http://127.0.0.1:1420`. Browser mode cannot show native file dialogs, so it asks for paths as a development fallback.

## API

- `GET /api/v1/health`
- `GET /api/v1/runtime/wsl`
- `POST /api/v1/runtime/wsl/plan`
- `POST /api/v1/runtime/wsl/setup`
- `GET /api/v1/tools`
- `POST /api/v1/tools/launch`
- `GET /api/v1/tools/launch/{launch_id}`
- `POST /api/v1/tools/launch/{launch_id}/cancel`
- `WS /ws/v1/events`
- `POST /api/v1/projects`
- `POST /api/v1/projects/open`
- `GET /api/v1/projects/files`
- `GET /api/v1/projects/file`
- `PUT /api/v1/projects/file`
- `GET /api/v1/tools/verilator`
- `GET /api/v1/tools/ngspice`
- `POST /api/v1/simulations`
- `POST /api/v1/simulations/spice`
- `GET /api/v1/tools/layout`
- `POST /api/v1/layout/verify`
- `GET /api/v1/tools/librelane`
- `GET /api/v1/flows/adapters`
- `POST /api/v1/flows/asic`
- `GET /api/v1/jobs`
- `GET /api/v1/jobs/{job_id}`
- `POST /api/v1/jobs/{job_id}/cancel`
- `GET /api/v1/jobs/{job_id}/artifacts/{path}`

The daemon binds to `127.0.0.1:8765` by default. API docs are available at `http://127.0.0.1:8765/docs` while it runs.

## Verification

```text
pytest
ruff check daemon tests
npm test
npm run check
npm run build
cargo check --manifest-path src-tauri/Cargo.toml
```

See [ARCHITECTURE.md](ARCHITECTURE.md), [CONTRIBUTING.md](CONTRIBUTING.md), and [docs/user-guide/PROJECTS.md](docs/user-guide/PROJECTS.md).

## Phase 2 simulation

Run `nanomuckd` inside Linux with `verilator` on `PATH`. Open a project and select **Simulate**. The UI displays the exact compile/run commands and live output. Run records and VCD files are stored under the project's ignored `.wafersmith/runs/` directory.

On Windows, search (Ctrl+Shift+P) for **Runtime setup**. Keep the folder that is filled in or choose another empty folder on a local drive, review the plan, and install. A Windows restart may be required. Once ready, the ordinary Windows daemon transparently runs simulation and ASIC jobs in the managed `NanoMuck` WSL2 distribution.

From the same panel, a project can open the installed Xschem, Magic, KLayout, or OpenROAD GUI **inside the IDE**. The managed WSL runtime starts a private, loopback-only display and streams the real application into a Native tab. Xschem loads the installed SKY130A `xschemrc`, KLayout loads its technology and layer palette, and Magic loads its startup file. Open a generated GDS or ODB from its output tab to inspect the actual design in the native tool, or open a saved `.sch`/`.mag` source from the editor toolbar. This is not a second layout renderer or a PDK-colored approximation. Save edits inside the native application before stopping its session. Only one embedded GUI session runs at a time.

## Phase 3 ASIC flow

Run `nanomuckd` in Linux with `librelane` on `PATH`, or use the managed WSL runtime on Windows. The Counter project targets `sky130A` and `sky130_fd_sc_hd`. Open the workflow panel to inspect readiness and start the Classic flow.

Each run copies declared RTL into `.wafersmith/runs/<job-id>/design`, writes `config.json`, records the exact CLI arguments and tool version, and streams output. NanoMuck uses LibreLane's manual-PDK mode: it will report a missing PDK, not download one implicitly. See [docs/user-guide/ASIC_FLOW.md](docs/user-guide/ASIC_FLOW.md).

See [docs/user-guide/RUNTIME_SETUP.md](docs/user-guide/RUNTIME_SETUP.md) for managed WSL setup, security boundaries, pinned sources, and the exact current analog-tool scope.

## Phase 5 analog simulation

The **Analog workbench** now configures transient, DC transfer sweeps, and AC
frequency response, with direct native Xschem/Magic access and SKY130 corner
selection. AC magnitude and phase remain in the IDE as separate plots.
See the [analog characterization walkthrough](docs/user-guide/ANALOG_WORKBENCH.md).

Create a project from the sample **RC low-pass**. Its drawing opens in the graphical schematic editor. Add resistors, capacitors, sources, ground, labels, and wires; drag components or edit their values in the property panel, then save. **Xschem preview** renders the saved file with Xschem after you choose **Run Xschem and render** (Xschem runs Tcl that a project can contain, so render only projects you trust) and **Source** exposes the underlying `.sch` text for advanced edits. **Run SPICE** first regenerates the SPICE netlist from the saved schematic with Xschem, then runs ngspice and opens the results as an in-IDE plot. Generated netlist, driver deck, and exact commands remain visible as run artifacts.

## Phase 6 physical layout and LVS

The sample **SKY130 Op-Amp** has a layout. The inverter that this section describes is an example in the source only (`examples/sky130-inverter`). The `.mag` file opens as a layered geometry canvas: inspect or hide layers, select and move rectangles, draw new PDK-layer rectangles, edit coordinates, and save back to the ordinary Magic source. **DRC + Extract + LVS** runs the saved layout through Magic, renders the generated GDS with KLayout, and compares the extracted transistor network to the official `sky130_fd_sc_hd__inv_1` SPICE reference with Netgen. A run passes only when Magic reports zero DRC violations and Netgen reports no bad nets or elements.

## Phase 7 post-layout transient

The same template now includes `tb/inverter.cir`, an ordinary editable SPICE stimulus. After a successful DRC + LVS run, **Post-layout transient** simulates the saved, verified layout's capacitance-aware extraction using ngspice and the SKY130A device models. The plotted `v(A)` and `v(Y)` traces, generated driver, and extracted SPICE open as in-IDE artifacts. Edit the bench or analysis settings in the project file to explore another stimulus. If you change the layout, verify it again before simulating; NanoMuck refuses to reuse an extraction for a different saved source.

The supplied inverter bench drives a 1.8 V pulse into `A`, adds a small load on `Y`, and records both nodes for 12 ns. It is deliberately editable rather than a hidden fixed command. `layout.postLayout` in the project descriptor selects the bench path, SKY130 model corner (`tt`, `ss`, or `ff`), time step, stop time, and plotted signals. Magic emits a second `parasitic.spice` with capacitors above 0.1 fF; the **C transient** job uses that exact artifact from a successful verification of the same saved layout. This C-only mode does not include resistance parasitics.

## Phase 8 detailed RC transient

After DRC + LVS passes, choose **RC transient** to flatten the verified layout in memory, run Magic's detailed resistance extraction, and simulate the resulting RC network with the same editable bench. **C transient** remains available for a capacitance-only comparison. The RC run exposes `rc.spice`, `rc-summary.json`, exact Magic/ ngspice scripts and commands, and a plotted waveform in the IDE. `rcThresholdMilliohms` is editable in the layout panel or the project file; zero asks Magic to consider all eligible networks. If Magic emits no resistor or capacitor components, the RC job fails rather than presenting a false RC result. The canonical inverter produced 11 resistors and 6 capacitors on the installed SKY130A runtime. This follows [Magic's documented detailed R-C extraction flow](https://opencircuitdesign.com/magic/howto.html); applicability to other PDKs or arbitrary analog layouts has not yet been validated. CACE characterization and automated sweeps remain future work.

## Phase 9 PDK-native transistor schematic

The example `examples/sky130-cmos-inverter` (source only) is a two-transistor inverter with the actual `sky130_fd_pr` Xschem symbols. The sample **SKY130 Op-Amp** uses the same symbols. The project descriptor selects `sky130A` and a model corner (`tt`, `ss`, or `ff`). **Open in native Xschem** uses the PDK's installed `xschemrc`; **Run SPICE** netlists the saved schematic, copies the PDK's own ngspice startup settings into the isolated run, loads its model library, and plots input/output voltages in the IDE. The generated netlist, `.spiceinit`, driver, and waveform are run artifacts. The PDK remains external to the portable project; this template needs a compatible installed SKY130A runtime. It does not claim schematic-to-layout LVS or a generalized analog design flow.

## SKY130 op-amp layout example

Create a project from the sample **SKY130 Op-Amp** to inspect a PDK-native, six-transistor
single-stage OTA in Magic. The project includes a local transistor-level SPICE
reference, so Netgen LVS compares against the intended op-amp rather than a
standard-cell library. Run **DRC + LVS**, then **Post-layout transient** to see
the closed-loop follower traces inside NanoMuck. The verified sample passes
Magic DRC with zero violations, matches LVS uniquely, and yields numeric
ngspice waveform samples with the SKY130 model library and PDK startup settings.
This is an educational core, not a compensated or characterized production
amplifier; see [the example notes](examples/sky130-ota/README.md).

## Tiny8 processor and mixed-signal learning lab

Create a project from the sample **Tiny8 Processor** for an eight-bit stored-program
accumulator machine. Its ALU is assembled from gate primitives; Verilator
checks the two-output program, and the SKY130 LibreLane flow produces a real
mapped netlist and GDS. See [the Tiny8 walkthrough](examples/tiny8-processor/README.md).

When **Build ASIC** has ended, open its `synthesis-*.nl.v` from the **Results library**
or choose **View → Latest gate schematic**. Select a mapped cell in **Start
at this gate**, then choose **Open native Yosys view**. This opens the installed Yosys
`show` output in interactive xdot inside NanoMuck's Native pane. Start with
a cell-sized neighborhood; **Whole design** is available but inherently dense.
Use xdot's search and zoom controls to inspect connectivity. The diagram is a
logical standard-cell netlist, not the physically placed chip or the
source-level RTL. It requires the managed WSL runtime, SKY130A PDK, and a real
`.nl.v` synthesis artifact. Close the Native session to return to the editor.

Create a project from the sample **PWM to Analog Lab** to explore digital, analog, and
layout views in one project. Simulate the PWM RTL, click **RTL → SPICE** to
transfer its actual VCD transitions into the analog source, then run the
SKY130 transistor-level OTA/RC simulation. You can independently build the
digital block, verify the native Magic OTA layout, and run a post-layout
transient with the same PWM edges against its capacitance extraction. These are verified
blocks, **not a tapeout-ready combined chip**: the full-chip floorplan,
physical analog passives, padframe, power, and shuttle-specific signoff remain
unimplemented. The [mixed-signal walkthrough](examples/pwm-analog-lab/README.md)
names each gap explicitly.

## Testing this candidate

Start with [Install, upgrade and remove](docs/user-guide/INSTALL.md) and the
[tester guide](docs/ALPHA_TESTER_GUIDE.md), then the [guided examples](docs/user-guide/EXAMPLES.md).
What was checked, what is open and who can close it are in
[the review of this candidate](docs/RELEASE_CANDIDATE_REVIEW.md) and
[the LTS checklist](docs/LTS_RELEASE_CHECKLIST.md). A completed tool run is not
foundry/shuttle acceptance. The preview installer is unsigned; do not disable
Windows security to install it. Linux tools and PDKs need separate runtime setup.

## License

Our own source code and the window `nanomuck.exe` are under the Apache License 2.0 ([LICENSE](LICENSE)). The finished service program
`nanomuckd.exe` contains KLayout and is therefore offered as a whole under the GNU General Public License, version 3 or later.

The Windows installer also contains third-party software under other licenses, among it the KLayout
Python package (GPL-3.0-or-later). What it contains, and where its source is, are in [NOTICE](NOTICE),
[THIRD_PARTY/SOURCE_OFFER.txt](THIRD_PARTY/SOURCE_OFFER.txt) and
[docs/THIRD_PARTY.md](docs/THIRD_PARTY.md). No lawyer has reviewed these texts yet.
