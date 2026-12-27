# Architecture

Describes version 0.6.0-beta.1. The plan for the
first long-term-support release is [docs/LTS_RELEASE_CHECKLIST.md](docs/LTS_RELEASE_CHECKLIST.md); the
toolchain and project-lock model is [docs/TOOLCHAIN_PINNING.md](docs/TOOLCHAIN_PINNING.md).

## Current topology

```text
Tauri 2 desktop shell
        |
React + Monaco frontend
        |
localhost REST + WebSocket
        |
nanomuckd (FastAPI)
        |-- project service
        |-- JSON Schema validation
        |-- event hub + job managers
        |-- Verilator adapter
        |-- ngspice transient adapter
        |-- Magic/Netgen layout-verification adapter
        |-- flow registry + LibreLane Classic adapter
        `-- Runtime interface
             |-- LinuxRuntime (real subprocess execution)
             `-- WslRuntime   (guarded boundary)
```

The desktop owns native integration. The frontend owns presentation and user interaction. The daemon owns validation, filesystem access, and future orchestration. The frontend must never parse EDA logs or spawn EDA processes.

## Where things are

| Folder | What it holds |
| --- | --- |
| `app/src/` | The window (React). `App.tsx` is the shell, `api/` the calls to the service, `components/` the panels with their tests beside them, `ide/` logic without a screen, `layout/` the regions, `wave/` the waveform viewer, `learning/` the beginner labs |
| `app/e2e/` | Browser tests of the built window against a real service |
| `daemon/nanomuckd/` | The service. `app.py` has the routes, `models.py` the shared data types, `adapters/` one file per external tool, `jobs/` and `flows/` the runs, `projects/` project files and samples, `build_evidence.py` the rules for accepting a build, `pdks.py` the process nodes, `targets/` Tiny Tapeout and wafer.space, `mnt/` the micro and nano calculators |
| `schemas/` | The JSON schemas of project files and records |
| `runtime/` | Scripts that run inside Linux (`linux/`), the setup of the Linux environment (`windows/`), the list of tool versions (`toolchains/`) |
| `src-tauri/` | The desktop shell and the Windows installer |
| `targets/` | Pinned files of process kits and shuttles, each with its source and checksums |
| `examples/` | Sample projects. `projects/templates.py` in the service says which of them the start page offers under **Examples** |
| `scripts/` | Build, release, pinning and evidence scripts |
| `tests/daemon/` | Tests of the service. Those that run real tools are opt-in ([Testing](docs/development/TESTING.md)) |
| `THIRD_PARTY/` | Licence texts, the source offer and the lists of parts |
| `docs/` | Guides and records; the pages that the window shows are listed in `app/src/ide/docs.ts` |

## Phase boundaries

Phase 0 establishes the monorepo, desktop shell, daemon, health API, WebSocket transport, status UI, tests, documentation, and CI.

Phase 1 adds a versioned portable project descriptor, project lifecycle APIs, safe file access, Counter template, file tree, Monaco editor boundary, and persistence.

Phase 2 adds the first real executable integration: Verilator simulation only. Jobs expose exact commands, the detected tool version, streamed logs, lifecycle events, cancellation, status, and VCD artifacts. Yosys and physical-design tools remain out of scope.

Phase 3 adds the first ASIC orchestration boundary. The flow registry selects the adapter named by `asic.flow`; the LibreLane adapter probes its executable and the selected PDK/SCL, generates a reproducible Classic-flow config, runs in an isolated project-local directory, and reports standardized stages, errors, metrics, and artifacts. Direct Yosys/OpenROAD control, tool installation, PDK installation, resume, and individual-step execution remain later work.

Phase 4 adds managed WSL2 lifecycle and real toolchain provisioning. The installer is a resumable state machine because enabling Windows components may require a reboot. The user chooses the distribution storage location and reviews all commands before the IDE starts an elevated installer. The runtime never unregisters or overwrites an unrelated distribution.

After provisioning, `WslRuntime` maps each Windows project directory with `wslpath` and invokes the named distribution with `--exec`, preserving argument boundaries. EDA processes run as the dedicated unprivileged user; provisioning alone uses root. Tool probes cover the installed digital, mixed-signal, analog, and verification executables.

`InteractiveToolManager` is an explicit allowlist boundary for WSLg GUI launches. It only accepts project-contained, tool-compatible files and constructs argument arrays for Xschem, Magic, KLayout, and OpenROAD. It does not accept arbitrary commands or shell fragments.

`EmbeddedToolManager` uses the same allowlisted file boundary but runs the native GUI on a private Xvfb display in managed WSL. x11vnc and noVNC expose it only on loopback; the desktop WebView embeds that session in a Native tab. The launcher loads installed SKY130A KLayout technology/layer files or Magic's `magicrc`, preserving the PDK and the application's own editing controls. Session credentials are generated per launch; the session is stopped when requested or when the daemon shuts down. The generated wrapper lives under the project's ignored `.wafersmith/embedded/` directory. This is a bridge to the real tools, not a parallel renderer or a replacement PDK.

Phase 5 adds the first native analog vertical slice. An `analog` project declaration identifies project-relative Xschem and SPICE files, transient step/stop values, and explicit signals. The frontend parses and edits the ordinary Xschem format for graphical placement, properties, and wiring; Xschem remains the authority for rendered previews and SPICE netlist generation. `POST /api/v1/simulations/spice` regenerates a run-local netlist from the saved schematic, executes a generated driver with ngspice, converts numeric `wrdata` to portable CSV, and presents the traces inside the same output workspace.

Phase 6 adds a `layout` project declaration and an editable Magic geometry canvas. Verification copies the saved `.mag` source into an isolated run, invokes Magic with the declared SKY130A technology for DRC, extraction, and GDS generation, renders that GDS through KLayout, and invokes Netgen against an explicit PDK reference circuit. Generated commands, reports, extracted SPICE, GDS, and preview remain artifacts. The daemon requires both a zero DRC count and an LVS report with no bad nets or elements; process exit alone is insufficient.

Phase 7 adds an optional `layout.postLayout` declaration. The same Magic extraction emits a second SPICE netlist with capacitances above 0.1 fF. A separate post-layout job requires a successful verification of byte-identical saved `.mag` source, combines the extracted subcircuit with an editable project-local bench and the declared SKY130 model corner, runs ngspice, and exports numeric waveform samples. It is capacitance-aware transient simulation, not full resistance extraction or CACE characterization.

Phase 8 adds a distinct `rc_transient` job, preserving the Phase 7 capacitance-only path. It requires a successful DRC/LVS run of byte-identical source, copies the Magic cell into an isolated run, flattens it in memory, enables unique-net and detailed resistance extraction, applies the project's `rcThresholdMilliohms`, and generates a SPICE network with `ext2spice extresist on`. The adapter counts actual resistor and capacitor elements and refuses to claim an RC result when either count is zero. It then runs the same editable bench and SKY130 corner through ngspice and publishes the waveform, summary, netlist, script, and driver. The tested Magic version is 8.3.623; older versions below 8.3.597 are not marked ready for this flow.

Phase 9 adds an optional `analog.pdk` and `analog.corner` declaration for transistor-level analog projects. The SKY130A path passes the installed `PDK_ROOT` and `xschemrc` to Xschem, produces the netlist inside an isolated run, copies the PDK's own ngspice `spinit` into that run, and loads the selected corner from `sky130.lib.spice`. The run directory is the ngspice working directory so no global configuration is modified. The initial template uses `sky130_fd_pr` symbols supplied by the PDK; the frontend deliberately hands their graphical editing to native Xschem instead of approximating these devices in a second canvas.

## Process nodes

`nanomuckd/pdks.py` is the single registry of process nodes. Each profile records the LibreLane PDK pin, standard-cell libraries, analog model loading (library, extra includes, generic-to-PDK corner mapping, startup file, compiled OSDI models), pinned signoff assets, fabrication routes and a per-domain status. The ngspice adapter and the LibreLane adapter read it instead of branching per PDK; `GET /api/v1/pdks` adds a runtime installation probe (PDK `SOURCES` revision against the pin, libraries, analog files). Signoff assets missing from a PDK release (the GF180MCU KLayout DRC deck) are pinned under `targets/pdks/` with a SHA-256 manifest, verified before each use and recorded in the job's tool versions. See [docs/PDKS.md](docs/PDKS.md).

## ASIC flow jobs

`POST /api/v1/flows/asic` validates the descriptor and adapter selection before creating work. Tool and PDK probes are read-only. Runs use `--manual-pdk` and an explicit PDK root, so execution cannot silently install or switch a PDK.

The daemon—not the frontend—maps confirmed log markers to the standard stage vocabulary. A successful LibreLane process is necessary but insufficient: the adapter also requires a real `final/gds/*.gds` artifact and fail-closed build acceptance (`build_evidence.py`): every required check must have recorded a passing result, judged by LibreLane's default policy regardless of user `ERROR_ON_*` overrides. The checklist is stored on the job (`buildEvidence`) and in `wafersmith-build-evidence.json`. Final `metrics.json` is parsed conservatively into a stable public metrics model, while raw metrics and `resolved.json` remain downloadable artifacts.

## Build experiments

`daemon/nanomuckd/experiments/` composes the existing `FlowJobManager` and ngspice `JobManager`; it has no separate EDA runner. A candidate is an in-memory descriptor (recorded baseline + parameter values) passed to the ordinary manager, tagged `Job.experiment`. Digital candidates read inputs from a hashed snapshot through `ProjectInfo.inputRoot` (never serialized) and `LibreLaneAdapter.input_files`, which is the same file set a manual build copies. Candidate jobs stay at the normal `.wafersmith/runs/<job-id>/` depth for Windows path limits. The versioned manifest is `.wafersmith/experiments/<id>/experiment.json`. A global slot keeps runs sequential, `owner.json` marks the live daemon, and reconciliation on project open never reruns work or upgrades unknown outcomes. Promotion goes through `ProjectService.save_settings` (stale-descriptor rejection) after the shared active-run check. See `docs/EXPERIMENTS.md`.

## Parameters, steps, terminals and chip assembly

* `librelane_vars.py` reads the installed LibreLane's flow/step variables through `runtime/linux/librelane-catalogue.py` (copied into a temporary folder the service owns and run in LibreLane's own environment; the opt-in `NANOMUCK_NIX_OFFLINE_READS=1`, off by default, forbids Nix downloads and builds in it and adds a time limit) and type-checks `asic.overrides`. Variables NanoMuck generates are owned by their settings.
* A process node in `pdks.py` can name a `toolchain`: a LibreLane of its own, pinned by commit and source hash, with its own PDK folder. `runtime/linux/ll-run.sh` runs it beside the runtime's. The adapter, the precheck, the repository checks, the terminal helpers and Open in OpenROAD all go through `pdks.own_toolchain_command`; `pdks.pdk_root` gives the node's PDK folder.
* `flow_steps.py` lists step directories of an ASIC run; the artifact route serves any file inside that job's own run directory. On WSL the run's former scratch path is re-pointed at copied outputs so recorded absolute paths resolve.
* `terminals.py` runs `runtime/linux/pty-bridge.py` through `Runtime.spawn` (WSL or local). WebSocket access requires an IDE Origin and a per-session token; browsers do not apply CORS to WebSockets.
* `workspace_ops.py` implements explorer file operations (trash instead of delete) and project search.
* `chip/` plans a sky130_ef_io pad ring (`planner.py`), elaborates core ports with Yosys and writes `chip/generated/*` (`service.py`), rotates the IO rows for the sky130 pad convention and aligns pads by their outer edge via a generated `PAD_CFG`, and applies the chip DRC policy (`drc_scope.py`, `magic_log.py`): pad orientation, location-aware findings, and a full-geometry Magic window re-check of abstract-view findings. The LibreLane adapter selects the Chip flow when a `chip` section exists.
* `chip/finishing.py` pre-generates the PDK seal ring and supplies LibreLane's seal-ring (and opt-in fill) scripts; `chip/startup.py` simulates the generated pad configuration with the foundry power-aware I/O models (Icarus Verilog) through two supply orders; `chip/electrical.py` splits slew/cap/fanout violators into pad-ring and core pins.
* `targets/tinytapeout.py` holds the maintained Tiny Tapeout profiles (ttsky26d on SKY130, ttgf26c on GF180MCU, ttihp27a on IHP SG13CMOS5L): pinned, hash-verified upstream assets in `targets/tinytapeout/`, Tiny Tapeout's merged LibreLane configuration, interface and tile checks against real outputs. `targets/tt_export.py` exports a repository in the official template layout only from a fresh, accepted build.

## Simulation jobs

`POST /api/v1/simulations` and `POST /api/v1/simulations/spice` validate and open the project, verify that the selected runtime has the real requested executable, create an in-memory job, and persist its public record under `.wafersmith/runs/<job-id>/job.json`.

The adapter runs two explicit commands: Verilator compilation with `--binary --timing --trace`, then the resulting executable. Combined stdout/stderr is streamed as `job.log` events. Lifecycle snapshots use `job.created`, `job.updated`, and `job.completed`. Each job is causally ordered; clients do not assume ordering across jobs.

The adapter never fabricates output. Missing tools cause HTTP 409 with the runtime probe explanation. Nonzero process results produce failed jobs. Cancellation terminates the managed process and produces a cancelled job.

## Project format

The JSON Schema in `schemas/project.schema.json` is authoritative. Descriptors use relative paths and ordinary files so projects remain useful without NanoMuck. The daemon validates descriptors on open and before writing the project file (`<name>.nanomuck`; `<name>.sbproj` from older versions). How the format is versioned, what an upgrade may change and how to share a project another user can reproduce: [docs/PROJECT_FORMAT_AND_UPGRADE_POLICY.md](docs/PROJECT_FORMAT_AND_UPGRADE_POLICY.md).

The project service resolves each requested file under a canonical project root, rejects traversal and absolute project-relative paths, supports UTF-8 text in the first release, and writes through a temporary file followed by an operating-system replacement.

## API and events

Public HTTP routes are under `/api/v1`. The event endpoint is `/ws/v1/events`. On connection, the daemon emits a consistent envelope:

```json
{
  "type": "connection.ready",
  "timestamp": "2026-01-01T00:00:00Z",
  "payload": {
    "protocolVersion": 1,
    "daemon": "nanomuckd",
    "version": "0.6.0-beta.1"
  }
}
```

Events on one future job will be emitted in causal order. No ordering across different jobs will be promised. After reconnecting, the frontend refreshes health via REST instead of treating the event stream as authoritative history. Reconnect attempts use capped exponential delay and eventually expose a manual retry.

## Runtime strategy

Linux uses `LinuxRuntime` for controlled subprocess execution. On Windows, the local daemon uses `WslRuntime` to execute structured commands inside the dedicated managed WSL2 distribution. If that distribution is absent it returns a precise setup state; installation is performed only by the separate reviewed, elevated, resumable setup path.

## Security baseline

The daemon binds to localhost by default. Tauri CSP limits connections to the local daemon. Project file operations validate canonical paths. Remote control, authentication, plugin execution, binary viewers, and untrusted workspace hardening need separate threat modeling before their respective phases. The current model, and what it does not defend, is in [SECURITY.md](SECURITY.md); the open trust-boundary items (SEC-2 to SEC-6) are in [docs/LTS_RELEASE_CHECKLIST.md](docs/LTS_RELEASE_CHECKLIST.md).
