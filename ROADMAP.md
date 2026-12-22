# NanoMuck roadmap

NanoMuck aims to be for open-source silicon what KiCad became for PCBs: one
installable, trustworthy workbench where a student, a startup, or a research
lab can take a design from RTL or a schematic to a verified, shuttle-ready GDS
on an open PDK, without assembling a toolchain by hand and without the IDE
hiding what the tools actually did.

This roadmap states where the project is (0.5.0-rc.6, a release candidate for Windows after five
betas that were not public), what is missing, and the order
we intend to close the gaps. Dates are targets, not commitments. Everything in
the "Done" column is backed by a real-tool run or an automated test. See
[docs/RTL_TO_GDS.md](docs/RTL_TO_GDS.md) and
[docs/ENGINEERING_CAPABILITY.md](docs/ENGINEERING_CAPABILITY.md) for the evidence.
The path to the first long-term-support (LTS) release, with dependencies, acceptance tests
and a go/no-go table, is [docs/LTS_RELEASE_CHECKLIST.md](docs/LTS_RELEASE_CHECKLIST.md).

## Principles that do not change

1. **Integrate, don't reimplement.** Yosys, OpenROAD, LibreLane, Magic, KLayout,
   Netgen, ngspice, Xschem and Verilator stay the engines. NanoMuck owns
   orchestration, provenance, the UI, and honest reporting.
2. **Never invent results.** No simulated progress, no "pass" without the
   tool's own artifact, and no tapeout claims the evidence cannot support.
3. **Portable projects.** A `.sbproj` file is plain JSON with relative paths.
   A project must stay usable without NanoMuck.
4. **Every parameter has one owner** and is visible. Every step is
   inspectable and can be re-run.
5. **Installable by anyone.** One installer per OS. The EDA runtime is
   provisioned reproducibly, and its versions are pinned and recorded.

## The path from idea to working silicon

```text
RTL / schematic → verified block → chip assembly → full-chip verification
                → shuttle submission → manufactured-chip testing
```

NanoMuck can already help someone design, simulate and build a digital block into
GDS. The main gap is the second half: turning that block into a **complete,
electrically safe chip that a specific fabrication service accepts**, with no missing
check hidden behind a successful tool run.

| Stage | State in 0.5.0-rc.6 |
| --- | --- |
| RTL / schematic | Done: Monaco + Verilator; Xschem + ngspice |
| Verified block | Done for digital (LibreLane, 80 inspectable steps, fail-closed build acceptance) and for the bundled analog labs |
| Chip assembly | Pad ring with verified orientation, drive modes, ESD and supply pads, PDK seal ring, verified metal fill and density, and a verified power-up requirement pass build acceptance; no POR circuit; one digital core, which may place hardened blocks as macros |
| Full-chip verification | Partial: DRC/LVS/STA per LibreLane defaults; no whole-chip IR/EM, ESD, latch-up or package model |
| Shuttle submission | **Tiny Tapeout SKY130 (ttsky26d)**, **GF180MCU (ttgf26c)** and **IHP SG13CMOS5L (ttihp27a)** profiles: pinned official template and tile data, Tiny Tapeout's own build configuration, profile checks, fresh-build export in the official layout |
| Manufactured-chip testing | Bring-up documents: generated per Tiny Tapeout export (demo board) and a test-board plan for the custom pad-ring chip. No test-access (scan) insertion yet |

### Current capability (0.5.0-rc.6)

| Area | Status |
| --- | --- |
| Desktop IDE (Tauri, Monaco, menus, palette, terminal, settings, find, explorer ops) | Done |
| Managed Windows runtime (WSL2 distro, partly pinned toolchain, SKY130A) | Done on the developer PC; not yet verified on a clean machine, and the toolchain is only partly pinned ([TOOLCHAIN_PINNING.md](docs/TOOLCHAIN_PINNING.md), LTS items INS-1, INS-4, INS-6) |
| Open process nodes ([PDKS.md](docs/PDKS.md)) | SKY130 in every domain. GF180MCU-D and IHP SG13G2: RTL → GDS accepted with real tools and transistor-level SPICE at all corners. Tiny Tapeout GF180 tile (ttgf26c) accepted with the official precheck. IHP SG13CMOS5L: RTL → GDS for the Tiny Tapeout IHP tile (ttihp27a), with its own LibreLane. One inverter went through both rule sets, the comparison and the curves from the layout on each of the three; larger layouts and chip assembly not yet. ASAP7: learning-only RTL → GDS through OpenROAD-flow-scripts (predictive, no fab) |
| Native Linux runtime | Done (user-provided tools and PDK) |
| Digital RTL → GDS with step inspection, partial runs, eject/re-run | Done |
| Full LibreLane variable catalogue with type checking | Done |
| **Fail-closed build acceptance** (missing, skipped or disabled checks block acceptance) | Done |
| Build experiments (sweeps, comparison, promotion, JSON/CSV export) | Done (digital + analog ngspice) |
| Analog: Xschem, ngspice, Magic layout, DRC/LVS, C and RC extraction | Done for the bundled labs |
| Chip assembly (sky130_ef_io pad ring, Chip flow) | Counter Chip Lab passes build acceptance: pads face the die edge, PDK seal ring, verified metal fill and density, DRC/LVS/timing, power-up check with foundry pad models |
| Tiny Tapeout SKY130 tile target (ttsky26d) | Done: local build with the shuttle's configuration and the official precheck (15/15) accepted with real tools; repository export |
| Tiny Tapeout GF180MCU tile target (ttgf26c) | Done: GF180 3.3 V configuration, official precheck (12/12) on the precheck's own PDK revision, repository checks |
| Tiny Tapeout IHP SG13CMOS5L tile target (ttihp27a) | Done: built with LibreLane 3.1.0rc1 in its own environment, official precheck (10/10), repository checks. Part of the program since 0.5.0-rc.3. Tiny Tapeout's own actions passed for the 1x1 counter tile on 2026-12-17; nothing was submitted |
| wafer.space GF180MCU Run 3 whole chip | Done (experimental): the official project template built in its own Nix environment; official precheck (with chip-on-board checks) passes on its own PDK revision; timing met at all corners ([guide](docs/WAFER_SPACE.md)) |
| Tutorial: an out-of-order RISC-V chip | The kv260-rv32-ooo FPGA core taken to a whole wafer.space die: chip SoC, software, pin-level simulation, ISS co-simulation, build and precheck ([examples/riscv-ooo](examples/riscv-ooo/README.md)) |
| Mixed-signal co-simulation | Partial (explicit VCD → SPICE handoff only) |
| macOS | Not supported |

## The biggest gaps

| Gap | What needs adding | Priority |
| --- | --- | --- |
| **Fail-closed evidence** | Missing reports, skipped checks or stale inputs block acceptance. *Build level done in 0.4-dev* (see [RTL_TO_GDS.md](docs/RTL_TO_GDS.md#build-acceptance-fail-closed)). Submission level done for the Tiny Tapeout export (fresh accepted build required). Waivers with a reason, an author and a date are done | P0 |
| **Reliable chip assembly** | *Pad-ring spacing violations fixed in 0.4-dev* (the ring was inside out; now rotated and checked). *Seal ring, verified metal fill, pattern density and a verified power-up requirement done.* Remaining: a POR circuit, local density rules, review of pad-ring power connections | P0 |
| **Target-specific submission** | *Tiny Tapeout SKY130 ttsky26d, GF180MCU ttgf26c and IHP ttihp27a profiles done* ([guide](docs/TINYTAPEOUT.md)). *Official precheck runs locally on its own PDK revision (15/15 SKY130, 12/12 GF180, 10/10 IHP).* *wafer.space Run 3 whole-chip profile done (template + official precheck).* *wafer.space chip-on-board checks done; 3.3 V library option wired (not yet built end to end).* *wafer.space panel in the IDE (slot, domain, SRAM placement with floorplan, asynchronous inputs, all-corner timing, precheck, GDS).* Remaining: a Caravel/ChipFoundry profile; refresh per shuttle | P0 |
| **Complete timing constraints** | *Missing-constraint detection done* (OpenSTA `check_setup` at every corner is a required check). *Starting SDC from the real ports done* (search for **Create timing constraints**). Remaining: generated clocks, multiple clocks and modes, exception (false/multicycle path) review | P1 |
| **Verification coverage** | Explicit coverage for formal, equivalence, CDC and reset checks, unsupported constructs and unverified interfaces, not a single green badge | P1 |
| **Multiple blocks/macros** | *Digital blocks done on SKY130, GF180MCU and IHP:* harden once, place as macros from accepted current builds, power-connected and grid-snapped, all checks clean (Multi-block Lab). *Blocks inside the SKY130 pad-ring chip done* (Chip Blocks Lab, accepted). Remaining: analog macros, more than one level, a floorplan editor | P1 |
| **Process nodes beyond SKY130** | *GF180MCU-D and IHP SG13G2 digital + analog done* (pinned GF180 KLayout DRC deck; IHP OSDI models). *Tiny Tapeout GF180 and IHP (SG13CMOS5L) profiles done. ASAP7 learning flow done (ORFS adapter).* *A whole GF180 chip through wafer.space's template.* Remaining: port layout labs (Magic/Netgen per node), NanoMuck's own chip planner for `gf180mcu_fd_io` / `sg13g2_io`, IHP HBT/RF flows | P1 |
| **Analog integration** | Carry schematic, layout, LEF/GDS and extracted views into assembly; prove full-chip LVS including analog devices and pads | P1 |
| **Power and reliability** | *Static IR drop is a build check (budget 5 % review / 10 % fail).* Remaining: dynamic IR, electromigration, whole-chip power integrity, documented EM/IR limits, supply sequencing, ESD/latch-up and package assumptions (some need approved external data) | P1 |
| **Physical-chip testing** | *Bring-up procedures and a test-board plan done* (Tiny Tapeout demo board; [custom chip](docs/BRINGUP_COUNTER_CHIP.md)). Remaining: scan/test-access insertion, package and pin documentation | P1 |

### Next chip-design work (concrete plans)

1. **Power-on reset.** Candidate: Chipalooza `sky130_sw_ip__por` (Apache-2.0); see
   [POR.md](docs/POR.md).
   * *Layout done:* a NanoMuck patch fixes three MIM spacing violations. Magic DRC 0,
     foundry KLayout deck 0, LVS "Circuits match uniquely".
   * *Power-up characterised:* the IP **fails its own Vreset spec (2.4–3.0 V)** at ss/85 °C
     and ff/−40 °C. At the sf corners and with fast ramps it releases with the 1.8 V supply.
     The schematic netlist shows the same. It needs a start-up design fix before it can be
     integrated.
   * Then: integrate it as a macro driving `ENABLE_H`/`HLD_H_N`, and prove full-chip LVS.
2. **Analog macro in the chip flow.** Place the PWM lab's Magic-built analog block behind
   `analog_esd_pad`s and pass full-chip LVS with the PDK pad CDLs.
3. **Multi-block assembly.** *Digital blocks done (see [RTL_TO_GDS.md](docs/RTL_TO_GDS.md#multi-block-assembly-hardened-digital-macros)).*
   *Blocks inside the pad-ring chip done (Chip Blocks Lab).* Next: analog macros.
4. **Local density rules.** Add windowed density checks beyond the PDK's whole-chip deck.

## What beginners need: a guided chip project

More parameters alone won't make chip design approachable. A **guided chip project**
walks through seven stages:

1. Choose a supported fabrication target.
2. Define function, interfaces, clocks and supplies.
3. Design and test the blocks.
4. Assemble the chip with validated pads and power.
5. Run the required checks and navigate failures.
6. Export a submission package with an explicit checklist.
7. Follow a documented bring-up and test procedure.

Each stage shows **what is required, what passed, what is missing, and exactly where
to fix it**. *Done as the **Chip project guide** (Ctrl+Shift+P): the seven stages computed from the
project and its recorded, fresh job evidence, each linked to the panel that fixes it.*
*Completion is bound to the current design files **and** the settings each result depends
on. An export counts only if it is unmodified, came from the current accepted build, and
passed the repository's own `test`/`gl_test`/`docs` checks. Bring-up is never marked done
by software. The whole path is one native test ([FIRST_CHIP.md](docs/FIRST_CHIP.md)).*
*The GitHub workflow results are read back and must belong to this exact export.* No user should need to read hidden scripts to find out why a build is
unsuitable for submission. The build-acceptance checklist (each check linked to the
step that produces it) is the first piece of this.

## One workspace, not many panels (IDE)

The capabilities exist; they need to feel like one IDE. In build order:

| Step | What users get | Status |
| --- | --- | --- |
| Project dashboard and **Problems** panel | Target, PDK, tool versions, latest results, unresolved problems (RTL, DRC, LVS, timing, runtime) in one list, each opening its source, report or native view, and one next action | *Done* ([workspace](docs/user-guide/WORKSPACE.md)): Overview tab, Problems panel (design, target, simulation, build, results, runtime; each opens its file/line, step or panel) |
| Run centre and clear result states | Running/queued/finished jobs with real step progress, elapsed time, cancel, resources; *completed* vs *passed* vs *review required* vs *stale* vs *submitted*, never one green badge | *Done except resource usage*: Runs tab (all runs of the project, durations, cancel, steps), six result states, live step inspector |
| Explicit waivers | Who accepted a *review* finding (for example the RISC-V tutorial's slew/capacitance items), why, for which design revision | *Done*: per build, reason + author + date in the project file; blocking findings cannot be waived |
| Workspace docking | Dockable, resizable, hideable panels; split editors; saved layouts; reliable full-screen native views | Partly: resizable Explorer, flow panel and bottom dock (height and state remembered). Split panels (**Split right**) and an arrangement kept per project and stage are done |
| Large outputs | Searchable, paginated reports; windowed waveforms with signal selection | Partly: viewer size limit, VCD compaction (50 MB → 0.5 MB on the RISC-V run), `simulation.traceDepth` |
| Digital cross-probing | Hierarchy → RTL → gates → timing path → layout | Partly: design hierarchy, Go to Definition, cross-probe |
| Analog workspace | Schematic and waveform side by side, net ↔ trace, operating points, analysis forms, measurement tables | Planned |
| Physical workspace | Native floorplan as the main canvas, macro placement with overlap checks, violation lists, layer presets | Partly: wafer.space floorplan, pad map, SRAM placement checks |
| Parameters | Grouped by purpose with units, defaults, ranges; Basic/Advanced; changes between runs | *Mostly done*: key parameters in the flow panel (Basic), all ~410 variables in settings (Advanced), **vs previous** in Runs; per-check "what to try next" in Problems |
| Build revision and updates | The installed build's revision visible; dependable signed updates | Revision visible (status bar, About; window/daemon mismatch warning). Signed updates planned |

Engineering gaps found in the same review (beyond the table above): routed gate-level
simulation, board/pad loading, the POR redesign, a finished full-chip PVT sweep, dynamic IR,
activity-based power, EM/ESD/latch-up with sourced limits, timing with generated clocks and
modes, broader formal/CDC coverage, general analog-macro import with full-chip LVS, and the
3.3 V wafer.space option end to end. They are tracked in the gap tables above.

## Platform and product work for public use

- **First LTS release** (Windows 11 x64; Ubuntu 24.04 planned): the checklist
  [docs/LTS_RELEASE_CHECKLIST.md](docs/LTS_RELEASE_CHECKLIST.md) holds every item, its acceptance test
  and its evidence class; today's recommendation there is *no-go*. Support levels:
  [docs/SUPPORT_MATRIX.md](docs/SUPPORT_MATRIX.md). The 12-month fix commitment is a proposal that needs the
  owner's decision: [docs/MAINTENANCE_POLICY.md](docs/MAINTENANCE_POLICY.md).
- *CI-built Windows installer with a fresh-machine install test, SBOMs and checksums done*
  (`windows-installer.yml`). Remaining: code signing (see
  [certification and licensing](docs/CERTIFICATION_AND_LICENSING.md)) and a Linux
  fresh-machine test.
- Dependable updates: Tauri updater with signed manifests; runtime image versioning.
- Portable projects: relocation tests and stable project schema migrations.
- Support diagnostics: a telemetry-free, user-reviewed diagnostic bundle.
- Linux packages; a macOS runtime (VM or container); an accessibility pass.
- Ecosystem: docs site, example gallery, adapter/plugin API. *Second and third open
  PDKs done (GF180MCU, IHP SG13G2; see [PDKS.md](docs/PDKS.md)).*

## Milestones

The next milestone is **one complete, supported beginner digital-chip workflow**. We
will not expand every domain at once.

| Milestone | Exit criteria |
| --- | --- |
| **0.4 "Beginner digital chip"** | Fail-closed evidence at build and submission level ✅ · Counter Chip Lab passes DRC and LVS ✅ · seal ring ✅ · verified metal fill and density ✅ · verified power-up requirement ✅ (documented sequencing; no POR circuit) · one shuttle target profile ✅ (Tiny Tapeout ttsky26d) · reproducible example with submission package and bring-up document ✅ (Tiny Tapeout Tile Lab) · public repo with DCO and signed CI-built installer · clean-machine install test |
| **0.5 "Guided chip project"** | The seven-stage guided workflow in the IDE · timing-constraint assistant with missing-constraint detection · verification-coverage report (formal/equivalence/CDC/reset) |
| **0.6 "Mixed chip"** | Analog macro + analog pads in a padframed chip with clean full-chip LVS · whole-chip IR/EM report with documented limits · a second open PDK (digital + analog ✅ GF180MCU, IHP SG13G2; chip assembly remaining) |
| **0.8 "Beta"** | Multi-macro hierarchy · `--from` resume · co-simulation · plugin API · auto-update · OpenSSF Best Practices "passing" |
| **1.0** | A real design taped out on an open shuttle using only NanoMuck, with its run bundle and bring-up results published |

## How to help

Pick an item above, open an issue to agree on scope, then follow
[CONTRIBUTING.md](CONTRIBUTING.md). P0 items are where help matters most.
