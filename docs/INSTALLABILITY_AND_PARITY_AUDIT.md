# Installability and parity audit

Date 2026-11-23. Source: HEAD `02aed21` plus an uncommitted tree (local 0.4.0-alpha.5; published prerelease alpha.4). Read-only review plus probes of the owner's Windows 11 Home machine. No installer, VM, WSL change or EDA job was run, so nothing here is clean-machine evidence.

> **Note of 2026-12-15.** This page is a dated record and stays as it was written. Every `file:line` below is a line of the
> tree of 2026-11-23, not of today's. The Windows app has changed since in the points of this table. All of them are
> tested from source or with stand-ins for WSL only: nothing was tried on a clean PC, and the rest of the page was not
> reviewed again.
>
> | Row | Now |
> | --- | --- |
> | A 3 | The installer and the uninstaller ask to close an open NanoMuck window before they ask to stop the service (`src-tauri/windows/hooks.nsh:36`, `:62`) |
> | A 4 | Downloading a missing WebView2 is configured (`src-tauri/tauri.conf.json:44`). Never tried on a PC without it |
> | A 5 | A dialog names the reason when the service does not start or port 8765 is taken, and the service writes a log ([T-01](TROUBLESHOOTING.md#t-01-cannot-reach-the-nanomuck-service)) |
> | A 6 | The start screen shows a **Setup** banner that leads to Runtime Setup. The gear opens the settings of the IDE |
> | A 7 | A folder outside the install folder is filled in. The checks of the PC, free space included, stand above the button ([FIRST_RUN.md](user-guide/FIRST_RUN.md#checking-this-pc-before-installing)) |
> | A 8 | Setup normally asks for one restart. It can ask again when Windows itself still has a restart pending. Runtime Setup opens by itself afterwards, or is offered in a message when the person is typing or has a dialog open; **Resume setup** stays a click. A failure names its step |
> | A 9 | Setup leaves the default WSL version of the PC alone |
> | A 10 | The commit of LibreLane is compared with the recorded one, and another Verilator than 5.020 is reported. **Still open:** the Nix installer is fetched live and unhashed, apt packages are not pinned, `sudo` needs no password |
> | A 11 | The app, the service, the runtime, the tools and the PDK are checked one by one; *Ready* needs all five |
> | E 7 | Built: one question before anything of a project runs that this version did not make here from a template ([Trusting a project](user-guide/WORKSPACE.md#trusting-a-project)). It is consent, not a sandbox |
>
> Still true: no signature, no clean-PC proof, no offline installation, no updater that works, no public download.
>
> Four files that the tables cite were working papers of the developers and are not in the public source:
> `CLAUDE_HANDOFF.md`, `MILESTONE_PROGRESS.md`, `UI_UX_PEER_REVIEW.md` and `UI_UX_REDESIGN.md`. What to do when Linux ran
> out of memory and no tool answers any more: **Restart the Linux environment** in
> [Troubleshooting tools](user-guide/TROUBLESHOOTING_TOOLS.md).

Labels: `file:line` is repo-derived (repo-relative, unique basenames shortened). **measured**: read-only probe of the owner's machine, n=1. **recalled**: background knowledge, verify first. **inferred**: from code, not reproduced.

**Verdict.** Neither OS is one-click. Windows is a working unsigned alpha: it installs per user and silently, but everything after is manual and unproven on a clean machine. Linux has no shippable artefact. For small digital designs on open PDKs the integration is credible; it is not Cadence/Synopsys parity.

## A. Windows today

| # | What the user does, sees or waits for | Evidence | Size / time |
|---|---|---|---|
| 1 | Download the installer from a **private** GitHub release; check SHA-256 by hand | ALPHA_TESTER_GUIDE.md:7-9,39-41 | 118,326,537 B (alpha.5; UI_UX_REDESIGN.md:117) |
| 2 | SmartScreen "unknown publisher"; never disable security | `NotSigned` in local alpha.5 manifest (measured); RELEASE_NOTES.md:80-85 | |
| 3 | NSIS install, per user, no admin; asks to stop a running service | tauri.conf.json:38; hooks.nsh:15-25 | 126 MB (measured) |
| 4 | WebView2 needed; nothing configures or checks it (default downloads a bootstrapper; recalled). Unhandled failure mode | no `webviewInstallMode` in tauri.conf.json | present, v157 (measured) |
| 5 | First launch: shell starts a PyInstaller one-file daemon on fixed port 8765; no wizard; start-failure reason not shown | lib.rs:10-45; build-windows.ps1:70-75; main.rs:2 | cold start unmeasured; CI allows 90 s (windows-installer.yml:61) |
| 6 | Find Runtime Setup (gear icon or Tools menu); nothing prompts | App.tsx:1261,1286; ALPHA_ONBOARDING_FEEDBACK.md:34-67 | |
| 7 | Pick an empty WSL folder (no default, no free-space check); toolchain and SKY130 pre-ticked | App.tsx:255-257; setup.py:98-105 | disk need unrecorded |
| 8 | UAC if WSL absent; `wsl --install --no-distribution`; possible **restart**, reopen, Resume | setup-wsl.ps1:82-95,112-123; RuntimeSetupPanel.tsx:45,53 | |
| 9 | `wsl --update`, WSL2 default, download Ubuntu 24.04 | setup-wsl.ps1:126-135 | download size unrecorded |
| 10 | Root script: apt packages, 8 GB swap, OOM policy, passwordless-sudo user, Nix via curl-to-sh (1 job, 1 connection), LibreLane 3.0.14, CACE, SKY130, doctor | provision-eda.sh:14-181 | about 6 min to ready (WSL pre-enabled, n=1 from file timestamps; measured); VHDX 16.2 GB after use (measured); optional nodes multi-GB (PDKS.md:81-82); repo records no base size or time |
| 11 | UI says Ready; known false-ready defect | ONBOARD-001 | |
| 12 | Counter, Save, Simulate (Verilator 5.020) | ALPHA_TESTER_GUIDE.md:59-64 | tool probe about 3.4 s (UI_UX_REDESIGN.md:139) |
| 13 | First full build (Counter, SKY130A) | RTL_TO_GDS.md:405-408 | about 62 s on 24 threads; RISC-V die about 8.5 h, 8 GB WSL RAM, 20 GB disk (riscv-ooo/README.md:19-21; BUILD_FROM_SCRATCH.md:12) |

ONBOARD-001 (inferred): its exact message exists only at `setup.py:53`, reached when the state file is missing, unreadable (`{}` at :47-48) or `not_started` while the distribution exists; a read racing the replace at `setup-wsl.ps1:28-30` would take it.

| Failure mode | State | Evidence |
|---|---|---|
| MAX_PATH | Mitigated: creation refuses 260+ characters, runs add depth, LongPathsEnabled is 0 here (measured). Docs advise `C:\chips`; Settings placeholder is `C:\Users\you\NanoMuck` | projects/service.py:216-220; ALPHA_RELEASE_CHECKLIST.md:122-127; SettingsDialog.tsx:30 |
| CRLF | Fixed: LF forced, test guard; one alpha tag failed on it | .gitattributes:2-3,14-15; RELEASE_NOTES.md:10-12 |
| OOM, swap | Fixed in provisioning plus health check (recovery: CLAUDE_HANDOFF.md section 7). WSL RAM cap unmanaged, no `.wslconfig` code; 7.6 of 15.4 GB here (measured) | provision-eda.sh:19-71; toolchain.py:62-83 |
| Unsigned, SmartScreen, AV | Open; only signature state recorded; one-file PyInstaller raises AV risk (recalled) | build-windows.ps1:148; CERTIFICATION_AND_LICENSING.md:85-92 |
| Daemon locks exe files | Fixed for install and uninstall (asks, stops); closing the window still leaves service and builds running | hooks.nsh:12-34; ALPHA_RELEASE_CHECKLIST.md:117-121 |
| Installer smoke test | Silent install on hosted runner, daemon API and UI, uninstall keeps projects; no window, no WSL; tags or dispatch only | windows-installer.yml:8-11,48-80; smoke-installed.ps1:8-9 |
| "Pinned runtime" (ROADMAP.md:26-27) | Partial: Nix installer fetched live unhashed, apt unpinned | provision-eda.sh:16,80 |

**One-click rating: 3/10.** Met: per-user install without admin, silent-install CI, WebView2 present where tested. Not met: signing, single consent, restart handling, no folder question, guided first run, truthful readiness, clean-machine proof, offline install, public download, updates. Blockers: W1 to W5.

## B. Linux today

**Exists.** `LinuxRuntime` runs tools on PATH; available if `verilator` or `librelane` exists (daemon/nanomuckd/runtime/linux.py:14-24). `scripts/dev.sh` runs from source; README tells Linux users to bring their own tools and PDK (README.md:60). Ubuntu CI: unit tests, Chromium e2e (ci.yml:50), real Verilator and Yosys tests (ci.yml:99-111), and `cargo check` against an empty placeholder `nanomuckd.exe` (ci.yml:83-97). No bundle build; no LibreLane, OpenROAD, Magic, Netgen, ngspice or PDK run (opt-in, TESTING.md:57-72). RTL_TO_GDS.md:341-343 claims native-Linux real-tool tests; I found no evidence.

| Need | Today | Gap |
|---|---|---|
| Package format | `targets` is `["nsis"]` (tauri.conf.json:29) | Tauri can build deb, rpm, AppImage (recalled); Flatpak needs its own manifest; none exist |
| Daemon | Shell launches `nanomuckd.exe` (lib.rs:20; tauri.conf.json:33-35); wheel only (pyproject.toml:36-37); PyInstaller script is PowerShell | per-target sidecar; onedir, since one-file unpacks to /tmp and fails on noexec (recalled) |
| System deps | CI installs `libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev` (ci.yml:92) | runtime deps undeclared; Ubuntu 22.04/24.04, Fedora untested; WebKitGTK is not Chromium and e2e never runs it |
| EDA and PDK | None. `provision-eda.sh` is root, apt and WSL specific (/etc/wsl.conf :56-61, sudoers :54, systemd units :36-49); target scripts hard-code `/opt/siliconbench` and `/nix` (tt-precheck.sh:41; orfs-run.sh:16,29; ws-run.sh:21-25) | native provisioning |
| Embedded GUIs | Refused unless runtime is WSL (tools.py:191-192) | Linux path for KLayout, Magic, Xschem, OpenROAD, GTKWave views |
| Health checks | OOM and swap checks WSL only; `ready` needs all ten tools (toolchain.py:52-56) | preflight: webkit libs, exec-able /tmp, user namespaces, disk, RAM, PDK pin, port |
| Integration, update, uninstall | No .desktop, MIME, AppStream, `.sbproj` association or updater (Cargo.toml:15-18); state in `~/NanoMuck` (setup.py:28) | XDG dirs; upgrade path; uninstall keeping projects and toolchain |
| glibc, distro | Untested | build on the oldest supported distro; AppImage needs libfuse2 on Ubuntu 22.04+; Ubuntu 24.04 restricts user namespaces (recalled) |

| Provisioning option | Root | Fit |
|---|---|---|
| Nix with LibreLane flake and FOSSi cache (today's WSL path) | once, for /nix (recalled) | reuses pins (provision-eda.sh:78-152); network only |
| Signed prebuilt relocatable bundle in `~/.local/share` | no | best one-click and offline; GPL source-offer duty (CERTIFICATION_AND_LICENSING.md:73-81) |
| conda or pixi environment | no | partial coverage, channel upkeep unverified (recalled) |
| apt or dnf | yes | versions lag; no OpenROAD in Ubuntu (recalled) |
| Podman or Docker | rootless possible | GUI forwarding, heavy; poor one-click |

Only clean machines prove: WebKitGTK launch (Wayland, X11, NVIDIA), AppImage FUSE, deb/rpm dependency resolution on minimal images, SELinux and AppArmor behaviour, noexec /tmp, provisioning from zero behind a proxy, first-run health checks.

## C. Prioritised plan

P0 blocks a clean install, P1 makes it reliable, P2 polishes. Days are my estimates for one engineer, excluding external approvals. Evidence that counts: artefacts of an unattended run on a named image (package SHA-256, image build, recording, `/api/v1/health`, doctor output, `scripts/verify_rtl_to_gds.py` JSON, timings), three consecutive passes. Matrix, no dev tools on any: Windows 11 Home and Pro fresh, a virtualization-off VM, Windows 10 22H2; Ubuntu 22.04, 24.04, Fedora.

| ID | Item | Days | Verify, then claim only |
|---|---|---|---|
| W1 P0 | First-run wizard and truthful readiness: per-component state, fix `setup.py:44-55`, default folder, preflight (virtualization, edition, disk, proxy), auto-resume after restart | 8 | e2e state matrix in CI; clean VMs. "Guided setup works on <images>" |
| W2 P0 | Code signing (SignPath Foundation or Azure Trusted Signing): installer, both exes, uninstaller; CI fails unless Authenticode Valid | 4 + weeks | CI check; clean-VM download. "Signed", never "no warnings" (reputation accrues; recalled) |
| W3 P0 | Licence closure: installer bundles KLayout's GPL-3.0-or-later package (`.venv` METADATA, measured; pyproject.toml:17; build-windows.ps1:78) while NOTICE:51 says tools are not redistributed. Fix NOTICE, add licence texts and source offer, SBOM from the PyInstaller table | 4 + counsel | CI gate: bundle versus SBOM. "Compliant" only after counsel |
| W4 P0 | Real clean-machine test: launch window, assert daemon and WebView2, interactive NSIS path; nightly self-hosted Hyper-V runner reverting images (hosted runners carry dev tools, recalled; no WSL, ALPHA_RELEASE_CHECKLIST.md:62-63) | 10 | nightly artefacts. "Installs and starts on <images>" |
| W5 P0 | Public download, support matrix (builds, editions, RAM, disk, x64 only), fix drift (README.md:13, SECURITY.md:10, ROADMAP.md:9 say 0.3) | 2 | review |
| W6 P1 | Provisioning hardening: hashed Nix installer, per-stage timestamps and sizes, proxy and offline errors, setup-log decoding (mojibake; measured), a built Nix profile instead of `nix develop` per command (provision-eda.sh:127-142; doctor showed a Nix SQLite "busy" error; measured) | 6 | nightly clean Ubuntu 24.04 provisioning, recorded baseline. "Pinned runtime" |
| W7 P1 | Offline install: signed runtime bundle via `wsl --import`; offline WebView2 | 10 | VM with network off. "Offline install" |
| W8 P1 | Auto-update: Tauri updater with signed manifest, runtime version manifest, idle-only, rollback | 7 | upgrade on clean VM, project hashes unchanged. "Signed auto-update" |
| W9 P1 | Telemetry-free diagnostics bundle: preview, redaction, local zip | 3 | redaction tests; idle network capture. "Telemetry-free" only after capture |
| W10 P1 | Uninstall that preserves work: settings and `runtime-setup.json` share the install folder (measured); in-app "Remove runtime" with typed confirmation | 3 | extend windows-installer.yml:72-80; VM with a real distro. "Uninstall keeps your work" |
| W11 P1 | Local security: per-user port and token; Origin/Host checks on every mutating route (13 of 73 call `trusted_suite_request`, app.py:341-464,871; runtime setup, which starts the elevated installer, does not; SECURITY.md:49 reads broader); version check before attaching (lib.rs:10-13); drop passwordless sudo (provision-eda.sh:54) | 5 | two-user VM, port-in-use, DNS-rebinding test |
| W12 P2 | `.sbproj` association, winget or MSI, ARM64, WSL sparse-VHD and memory guidance | 8 | no claims |
| L1 P0 | Cross-platform shell: sidecar daemon, deb, rpm, AppImage, CI on Ubuntu 22.04 | 5 | CI artefacts; clean-VM installs. "Linux preview packages" |
| L2 P0 | Daemon packaging: onedir or relocatable Python, glibc-floor check | 5 | container and VM install |
| L3 P0 | Native provisioning, consented and pinned, no WSL assumptions, `NANOMUCK_*` paths, PDK in XDG dir, readiness by pin | 12 | `verify_rtl_to_gds.py` per clean distro matches WSL reference. "Supported on <distros>" |
| L4 P0 | Embedded GUIs on Linux; e2e on real WebKitGTK via tauri-driver (recalled) | 8 | CI plus Wayland and X11 VMs. "UI tested on WebKitGTK" |
| L5 P1 | Update and uninstall (apt or dnf repository, AppImage updater), first-run health checks | 9 | VM upgrade keeps projects and toolchain |
| L6 P1 | .desktop, MIME, AppStream, signed checksums, provenance | 5 | "Signed checksums" |
| L7 P2 | Flathub decision, aarch64, HiDPI | 8 | no claims |

Totals: P0 about 58 days (Windows 28, Linux 30), P1 about 48, P2 about 16.

## D. Parity against commercial suites

| Area, verdict | NanoMuck today | Missing versus Cadence/Synopsys-class | Open tools (licence; recalled unless marked) |
|---|---|---|---|
| RTL entry, lint, CDC: partial | Monaco, regex hierarchy index (PROJECTS.md), Verilator lint (adapters/lint.py:42), structural CDC `cdc.py`, SDC assistant; "review", not signoff (ENGINEERING_CAPABILITY.md:73-82) | elaborator-grade SV, rule-deck lint, protocol and reset CDC | Verible, Surelog (Apache-2.0), slang (MIT) |
| Simulation, debug: competitive small | Verilator `--binary --timing --assert` (verilator.py:147-149), Icarus, VCD viewer, native GTKWave; no coverage flag | 4-state mixed language, UVM, SDF gate-level, coverage, driver tracing, farms | Verilator (LGPL-3.0 or Artistic-2.0), Icarus (GPL-2.0+) per NOTICE; cocotb (BSD-3), GHDL (GPL-2), Surfer (EUPL-1.2) |
| Formal: partial | Yosys `sat -prove-asserts`, `equiv_*` (adapters/digital.py:86-119); "not a complete SVA/SymbiYosys workflow" (ENGINEERING_CAPABILITY.md:55-57) | full SVA, engine portfolio, cover, large LEC | SymbiYosys (ISC), Z3 (MIT), yosys-slang |
| Synthesis: competitive small | LibreLane Yosys step, netlist viewers; no `stat` parsing (MILESTONE_PROGRESS.md:36) | timing- and physically-aware synthesis, UPF, clock gating | Yosys (ISC), ABC |
| DFT: none | no scan or ATPG (ROADMAP.md:48,84) | scan, ATPG, BIST | OpenROAD dft (BSD-3), Fault (Apache-2.0) |
| Floorplan to routing: competitive small | LibreLane, step inspector, eject and re-run, 410 variables, sweeps (RTL_TO_GDS.md:45-60); macro origins typed into JSON, no floorplan editor (:331-333) | interactive floorplan, hierarchy, multi-domain power, advanced nodes | OpenROAD (BSD-3, NOTICE) |
| STA: partial | OpenSTA corners via LibreLane, fail-closed checks (RTL_TO_GDS.md:84-108); standalone OpenSTA unsmoked (DESIGN_SUITE.md:48) | MMMC with OCV, SI-aware signoff, SDC verification | OpenSTA (GPL-3.0) |
| Power: partial, EM none | static vectorless IR; EM not judged; no dynamic IR (RTL_TO_GDS.md:317-326) | dynamic IR, EM signoff, thermal | OpenROAD PSM (BSD-3) |
| Physical verification: partial | Magic, KLayout DRC, Netgen LVS, XOR, density, pinned GF180 deck (PDKS.md:109-124), target prechecks; analog full-chip LVS unproven (RTL_TO_GDS.md:334-336) | certified foundry decks, ERC, ESD and latch-up, DFM | KLayout (GPL-3.0+, measured), Magic, Netgen |
| Extraction: partial | Magic C and RC on inverter and OTA, OpenRCX via LibreLane | foundry-correlated field-solver extraction | OpenRCX (BSD-3), FasterCap |
| Analog, mixed signal: competitive small | Xschem, ngspice DC/AC/tran, CACE, Monte Carlo, one-way VCD-to-SPICE (ANALOG_MIXED_FABRICATION_STATUS.md:6-46) | noise, stability, PSS, AMS co-simulation, sizing, analog P&R | ngspice (BSD-3), Xyce (GPL-3), OpenFASOC, ALIGN |
| Layout editing: partial | embedded KLayout or Magic over Xvfb and noVNC, one session (tools.py:189-192); read-only GDS viewer | schematic-driven layout, PCells, router | KLayout, Magic, gdsfactory (MIT) |
| Packaging, PCB: none | bring-up notes only (BRINGUP_COUNTER_CHIP.md) | package, bond wire, SI/PI, board | KiCad (GPL-3.0+) |
| Verification management: partial | freshness by fingerprints and settings digest, waivers, sweeps, run compare (freshness.py; experiments/service.py) | coverage merge, plans, farm | VUnit (MPL-2.0), FuseSoC |
| ECO: none | per-step eject and re-run only | netlist and metal ECO | OpenROAD incremental commands |
| MEMS, TCAD, solvers: none for solvers | exploratory thin-film resistor and coupon GDS with provenance (MICROFABRICATION.md); solvers planned (THIN_FILM_MEMS_ROADMAP.md:19-30); Gmsh, Elmer, SciPy not installed (MILESTONE_PROGRESS.md:21) | process and device TCAD, MEMS FEM, EM, nano-scale | Gmsh, Elmer (GPL), DEVSIM, Palace (Apache-2.0), openEMS (GPL-3), scikit-fem (BSD-3) |

Commercial signoff decks, certified foundry flows and fab acceptance are outside what an open stack can claim. A pass here is a pass of one open check on recorded inputs.

## E. UX for two audiences

**Serves beginners:** evidence-bound chip guide (ChipGuidePanel.tsx; FIRST_CHIP.md); overview with six result states and one next step (WORKSPACE.md:8-36); "Which tool when" (ToolGuide.tsx); NAND labs needing no runtime (DigitalOrientation.tsx); new-project wizard (ProjectSetupWizard.tsx); 28 templates with GUIDE.md; honest wording ("Simulation finished"); results reopen without rerunning; "what to try next" hints.

**Serves experts:** real terminal (`sb-ps`, `librelane-shell`); step inspector with eject and re-run; 410-variable editor; tool bindings; sweeps and run comparison; embedded native tools; portable bundles; raw `.sbproj`.

**Beginners blocked by:** no first-launch guide, folder prompt without default, restart as text, opaque failure text (setup-wsl.ps1:160), premature Ready, unsigned warnings, long runs with no keep-awake (riscv-ooo/README.md:19-21). **Experts blocked by:** no headless CLI, mostly unauthenticated REST, one embedded tool session (tools.py:189-192), no floorplan editor, one pinned LibreLane (wafer.space uses its own flake, ws-run.sh:8-12), tiles only float inside the window (ALPHA_RELEASE_CHECKLIST.md:114-115).

| # | Improvement, ranked by value | Test |
|---|---|---|
| 1 | First-run wizard: preflight, default folder, per-component readiness (ONBOARD-001/002) | e2e: fresh profile opens it without Settings; Ready only after doctor passes |
| 2 | One guided first-success path, Counter to GDS, with step narrative and history-based ETA | fresh profile to GDS in 6 clicks or fewer; timing recorded locally |
| 3 | Actionable errors and disabled reasons with fix buttons for the 15 commonest faults, plus diagnostics bundle | fault injection: message, fix button, no stack traces |
| 4 | Keep-awake, completion notifications, RAM preflight from per-worker figures (BUILD_PERFORMANCE.md:15-17) | wake lock asserted; warning when workers times RAM exceeds limit |
| 5 | Headless CLI and authenticated API, "copy as command" on every run | CLI build evidence hash equals the GUI run |
| 6 | Beginner and Expert modes over one action registry (UI_UX_PEER_REVIEW.md:28-44) | Beginner shows limited primary actions; every advanced item reachable from the palette |
| 7 | Project trust prompt before running third-party scripts (ALPHA_TESTER_GUIDE.md:3-5) | untrusted project cannot start a job until accepted |
| 8 | Floorplan and macro canvas with overlap checks and track-grid snapping | drag saves snapped coordinates the build uses |
| 9 | Waveform measurements, signal picker, persisted view (UI_UX_REDESIGN.md:175-177) | rise-time fixture within tolerance of ngspice `.meas` |
| 10 | Accessibility gates in CI | axe serious violations 0 at 1280, 820, 375 px; keyboard-only first run |

## F. Claims register

| May say today (evidence) | Must not say yet (unlocked by) |
|---|---|
| 0.4.0-alpha.4 is an experimental, unsigned Windows x64 preview in a private prerelease (ALPHA_COMPLETION_STATUS.md:6-10) | "One-click install" (W1 to W4, L1 to L4 on clean VMs) |
| The app installs per user without admin; runtime setup asks for approval, may restart, shows every command (setup-wsl.ps1:82-123) | "Works on Linux" (L1 to L4; today source-only) |
| CI installs it silently on a hosted runner, smoke-tests the daemon API and checks uninstall keeps projects; no window, no WSL (windows-installer.yml:48-80) | "Signed" or "no warnings" (W2, then observation) |
| On the developer machine Counter ran simulate, LibreLane and an accepted GDS in about a minute (RTL_TO_GDS.md:401-411) | "Clean-machine tested" for GUI, WSL or restart (W4) |
| Acceptance is fail-closed; accepted is not foundry acceptance (RTL_TO_GDS.md:74-108) | "Reproducible, pinned runtime" without the apt and Nix-installer caveat (W6) |
| Tiny Tapeout and wafer.space prechecks pass locally for bundled examples (ROADMAP.md:64-66) | "Jobs run unprivileged" (SECURITY.md:55; passwordless sudo, provision-eda.sh:54) |
| SKY130, GF180MCU-D, IHP SG13G2 verified on listed examples; ASAP7 learning only (PDKS.md:15-34) | "Installer ships no GPL tools" (NOTICE:51; W3) |
| It integrates open tools rather than reimplementing them (README.md:8-11) | "Offline install", "auto-update", "telemetry-free" (W7 to W9) |
| Linux runs from source with user-provided tools (README.md:60) | "Native Linux tested with real tools" (RTL_TO_GDS.md:341-343 lacks evidence) |
| Microfabrication is exploratory; `fabricationApproved` stays false (MICROFABRICATION.md) | "Runtime Ready" means toolchain ready (ONBOARD-001) |
| Uninstall keeps project folders and the WSL distribution (RELEASE_NOTES.md:94-99) | Version "0.3.x" statements (README.md:13; SECURITY.md:10; ROADMAP.md:9; ARCHITECTURE.md:104) |
| Open tools can run small designs end to end on open PDKs | "Competes with Cadence or Synopsys", "signoff-quality", "tapeout-ready", "foundry-certified", full SVA, CDC or co-simulation (section D; ENGINEERING_CAPABILITY.md) |
