# NanoMuck documentation

## Using NanoMuck

New here? Start with [First run](user-guide/FIRST_RUN.md), then let the window show you around: [Learn the IDE](user-guide/LEARNING.md).

| Guide | What it covers |
| --- | --- |
| [Install, upgrade and remove](user-guide/INSTALL.md) | Checking the installer, the Windows warning, upgrading, and removing everything including the Linux environment |
| [First run](user-guide/FIRST_RUN.md) | From the installed app to the first layout, and what each state and button of the setup check means |
| [Runtime setup](user-guide/RUNTIME_SETUP.md) | The managed Linux environment on Windows: its folder, what is installed, continuing after a restart |
| [Learn the IDE](user-guide/LEARNING.md) | Short guided lessons inside the window, and six beginner labs that build the first gates from NAND |
| [Examples](user-guide/EXAMPLES.md) | The 20 samples in ten areas: what you learn, what must be installed, how long the runs took, where to start |
| [The window](user-guide/WORKSPACE.md) | Stages, the next-step button, panels, files, problems, waivers, history, settings, terminal |
| [Panel regions and run review](WORKSPACE_AND_RUN_REVIEW.md) | How panels are arranged and saved, and how to read the findings of one run |
| [Projects](user-guide/PROJECTS.md) | Making a project, the project file, build settings, sharing, design hierarchy |
| [Simulation](user-guide/SIMULATION.md) | Running a digital test and reading its result |
| [Waveforms](user-guide/WAVEFORMS.md) | The viewer for recorded digital signals |
| [ASIC flow](user-guide/ASIC_FLOW.md) | From Verilog to a layout: starting a build, watching it, reading its checks |
| [Pads, memories and blocks](user-guide/PADS_AND_BLOCKS.md) | The pad plan, a memory or an own layout in a wafer.space chip, and blocks that are built once and placed often |
| [Improve design](user-guide/DESIGN_REPAIR.md) | What blocks the design, and reviewed one-click repairs |
| [Design suite](user-guide/DESIGN_SUITE.md) | Tool versions, a second simulator, digital signals in a circuit simulation, the AI helper |
| [Open evidence](user-guide/OPEN_EVIDENCE.md) | From a finding of a failed build to its report in the run, at the line the tool names; what it never does |
| [Process nodes (PDKs)](PDKS.md) | SKY130, GF180MCU, IHP SG13G2, IHP SG13CMOS5L and ASAP7: what works per domain, evidence, installing nodes, fabrication routes |
| [Analog workbench](user-guide/ANALOG_WORKBENCH.md) | Xschem, ngspice, Magic layout, DRC/LVS, extraction |
| [Build settings](BUILD_SETTINGS.md) | Every project setting, units and defaults |
| [Build experiments](EXPERIMENTS.md) | Parameter sweeps, comparison, promotion, export |
| [RTL → GDS coverage](RTL_TO_GDS.md) | What runs, parameter ownership, step debugging, chip/pad assembly, open gaps |
| [FPGA → ASIC handoff](FPGA_TO_ASIC.md) | Importing Vivado-era RTL |
| [Characterization and signoff](characterization-and-signoff.md) | Lint, formal checks, CACE, Monte Carlo, limits on curves, target checks |
| [Inference lab](INFERENCE_LAB.md) | A small circuit for neural networks: precision, rounding, lanes, and its reference model |
| [Microfabrication](MICROFABRICATION.md) · [Test coupons](THIN_FILM_COUPONS.md) | Thin-film resistors: process facts, one device, an array of variants |
| [MNT workbench](mnt/README.md) · [its course](mnt/COURSE.md) | Planning small cleanroom devices: films, optics, membranes, lithography, measurements |
| [Full-chip PVT](FULLCHIP_PVT.md) | The PWM mixed-signal PVT matrix |
| [**Build your first chip**](FIRST_CHIP.md) | A beginner's path with the Tiny Tapeout IHP Tile Lab: from the template to an accepted build and a checked folder, what makes a result count, what was really run |
| [Tiny Tapeout target profile](TINYTAPEOUT.md) | Maintained digital-tile targets (ttsky26d, ttgf26c, ttihp27a): local pre-flight build, profile checks, repository export |
| [Tutorial: an out-of-order RISC-V chip](../examples/riscv-ooo/README.md) | An example in the source only, not in the app. From an FPGA core to a whole GF180 die: memory redesign for silicon, software, pin-level simulation, golden-model co-simulation, build and official precheck |
| [wafer.space whole-chip profile](WAFER_SPACE.md) | A whole GF180MCU chip in wafer.space's pinned template (pad ring, seal ring, ID cells), built in its own environment and checked with its official precheck |
| [Tiny Tapeout analog notes](tinytapeout-target.md) | Notes on the analog tile template of Tiny Tapeout, and what is not implemented for it |
| [Power-on reset IP](POR.md) | Qualification of the candidate POR with real tools: DRC, LVS, foundry deck findings, what is left |
| [Counter Chip Lab bring-up](BRINGUP_COUNTER_CHIP.md) | Test board, supply sequencing and bring-up plan for the custom pad-ring chip (an example in the source only) |

## Project and community

| Document | Purpose |
| --- | --- |
| [Release notes](RELEASE_NOTES.md) | What this release contains, what was checked, known limits |
| [Release history](RELEASE_HISTORY.md) | The versions before 0.5.0-rc.6, which were not public |
| [What is in 0.5.0-beta.1](RELEASE_SET_0.5.0-beta.1.md) | The Windows beta's release set: what is in it, what was left out and why |
| [Beta demo](BETA_DEMO.md) | A three-minute sequence: a failed run, its timing report, then the layout of the run that worked |
| [Troubleshooting tools](user-guide/TROUBLESHOOTING_TOOLS.md) | The repair plan, the diagnostics bundle and copy-as-command |
| [Support matrix](SUPPORT_MATRIX.md) | What is supported where, and the evidence class of each claim |
| [Troubleshooting](TROUBLESHOOTING.md) | 56 messages the product shows, with their causes and fixes |
| [Project format and upgrades](PROJECT_FORMAT_AND_UPGRADE_POLICY.md) · [Rollback and recovery](ROLLBACK_AND_RECOVERY.md) | Versioning, sharing a project, going back |
| [LTS release checklist](LTS_RELEASE_CHECKLIST.md) | The plan, gates and go/no-go table of the first long-term-support release |
| [Local trust](LOCAL_TRUST.md) · [Toolchain pinning](TOOLCHAIN_PINNING.md) · [Updates](UPDATES.md) | The access token (off by default), the toolchain manifest and project lock, the update design |
| [Third-party components](THIRD_PARTY.md) | What ships, what is provisioned, the licence gate |
| [Roadmap](../ROADMAP.md) | Vision, what is missing, milestones |
| [Licensing, certification and trust](CERTIFICATION_AND_LICENSING.md) | License choice, signing, trademark, CRA, shuttles, foundation path |
| [Governance](../GOVERNANCE.md) | Roles and decision making |
| [Contributing](../CONTRIBUTING.md) | Setup, checks, design rules, DCO |
| [Security](../SECURITY.md) | Vulnerability reporting and security model |
| [Engineering capability](ENGINEERING_CAPABILITY.md) | Exact scope of each capability and its evidence |

## Development

| Document | Purpose |
| --- | --- |
| [Architecture](../ARCHITECTURE.md) | Desktop ↔ daemon ↔ runtime boundaries, phases, which folder holds what |
| [Testing](development/TESTING.md) | Unit, contract and real-tool integration tests, and what often goes wrong |
