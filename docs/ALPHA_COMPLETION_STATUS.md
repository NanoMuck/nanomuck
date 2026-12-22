# Alpha integration and release evidence

The current published preview is recorded first. Historical source-development
checkpoints are retained below with their original scope and limitations.

## Published preview — 0.4.0-alpha.4 (13 October 2026)

The experimental prerelease (tag `v0.4.0-alpha.4`)
is published in the existing **private** repository. Source tag:
`02fc611f4c8bb99cf33fd0e1910657c123302961`. See release EVIDENCE.md for exact CI links.

- All eight tag CI gates passed. Windows installer run 38407702648 passed build,
  installed daemon/UI smoke (22 template selections plus targets and real KLayout
  microfabrication exports), uninstall preserving projects, inventories, checksums
  and strict source/artifact readiness. Downloaded manifest/checksums reverified.
- DOMPurify 3.4.16/source-map-js 1.2.2 locked; npm audit reports zero known advisories.
  Local backend: 521 pass/48 skips; frontend: 182; browser: 29; bridge: 17 pass.
- Tauri build-file LF checkout policy resolved cloud dirty flags. Gates were not
  disabled. Earlier failed candidates remain unpublished and tags were not moved.
- The old PC app was unregistered. Leftover binaries and both desktop profiles
  were recoverably archived in a local NanoMuck-backups folder. Projects,
  completed GDS/run history, WSL/PDKs and runtime settings were preserved.
- An optional additional local packaged-daemon launch was tool-policy blocked;
  it was not retried or bypassed. The six learning subtemplates have source test
  coverage but were not part of the 22-selection packaged smoke. Manual GUI and
  fresh no-WSL onboarding remain tester work. The installer is unsigned, not certified.

Historical development checkpoints below are retained as dated evidence, not
the current release status. The old app is not installed; the tester installs
the verified release manually and follows ALPHA_TESTER_GUIDE.md.

## 2026-10-13 — final alpha candidate checks

- Codex owns integration/build verification; Claude reviewed the current design-suite
  guide, tester guide and Windows release workflow through the agent bridge.
- Fixed contradictory GTKWave/package claims and beginner sharing/tool navigation.
  Windows workflow now enforces release mode, tag/version agreement, uninstall exit
  status and source/artifact readiness; publishes signature-state build manifest.
- Local final checks: backend 520 pass/48 skips, frontend 182 pass, browser 29 pass,
  full Python lint and TypeScript/Vite production build pass. Packaging/bridge checks
  separately pass 32 tests. Browser shutdown reports a non-failing Windows asyncio
  connection-reset callback; existing bundle-size/Monaco warnings remain.
- Installer CI and manual recipient onboarding are separate gates. The daemon SBOM
  describes the build environment, not a complete PyInstaller payload or separately
  installed WSL/PDK inventory. Installer is unsigned; no signing or attestation claim.
- Live generated PVT JSON files are excluded from this candidate commit and retained
  locally. Existing completed chip outputs, project histories and WSL are preserved.

## 2026-10-13 — native GTKWave takeover and real runtime test

- Human-approved, audited takeover retained the blocked task's reservations and
  permission history. Codex implemented the adapter; Claude reviewed command safety
  and test strength. Leading-option filenames are treated as files, not GTKWave flags.
- Native VCD/FST launch is wired into Design suite → Tools & workflow → Native GTKWave.
  The viewer uses the existing loopback native tab, full-screen and stop controls.
  Missing inputs/tools and unsupported signal cross-probing produce explicit errors;
  no PDK is required. Startup dimensions fill the native pane.
- With explicit human approval, installed Ubuntu GTKWave `3.3.116-1build2` and
  `libjudydebian1`; no package upgrades/removals, repository additions or security
  bypass. Runtime generation was updated, preserving prior run files while treating
  earlier evidence as potentially stale.
- Real managed-WSL launch/stop passed, including a leading-option filename.
  Computer-use visual inspection confirmed the real viewer and a displayed clock
  waveform. User KLayout session and chip outputs were not stopped or changed.
- Frontend: 182 tests pass; production build passes (existing chunk-size warnings).
- Full daemon suite: 520 pass/48 skips; 17 bridge tests and changed-file Python lint
  pass. Separate opt-in real GTKWave tests pass for VCD and leading-option filename
  launch/stop. FST has unit coverage, not real FST visual validation.
- Source changes are **not installed into the desktop app**. Live bidirectional
  co-simulation, arbitrary-version compatibility and release acceptance remain open.
  Earlier checkpoints below describe their own historical state, not current GTKWave.

## 2026-10-13 — repository version discovery

- Added read-only available-version discovery and selection before exact-version
  preview/approval. Eight tool mappings: Icarus, GTKWave, OpenSTA, ngspice, Yosys,
  Verilator, KLayout and Magic. Unsupported tools use external bindings or Runtime setup.
- Claude's focused read-only audit identified stale approval and project-switch
  response problems. Fresh preview now clears approval even on failure; generation
  guards reject A→B→A late responses. Binary Packages-only entries are offered.
- Real managed-WSL discovery and ngspice dependency-plan simulation pass without
  package mutation. No actual installation, repository addition or security change.
- Full daemon run: 511 pass/46 skips before the final source-package regression;
  seven installer regressions pass after the audit fixes. Browser suite: 29 pass.
  Production build and changed-file lint pass. Final full frontend rerun: 181 pass.
- Remaining: native GTKWave task is still blocked/reserved, live bidirectional
  mixed-signal co-simulation is not implemented, arbitrary source/binary versions
  are not automatically installed or certified compatible. No desktop update installed.

## Latest checkpoint — recorded scalar digital/analog handoff

- Codex implemented a general recorded scalar VCD-to-SPICE include API and explicit
  Tools-panel form; Claude reviewed parser/injection/timing/provenance risks via the bridge.
- Hierarchical selection, configurable rails and edge transition, current run/input
  checks, bounded input and edge counts, immutable new export directories, waveform
  hash and duration manifest are covered. No existing circuit or trace is overwritten.
- 18 handoff tests pass. Full daemon suite before adding the opt-in native smoke:
  509 pass, 45 skips. Frontend: 177 pass; latest modified form: 4 targeted tests pass.
  All 29 browser tests pass; production build and changed-file lint pass.
- An additional real managed-WSL ngspice smoke passes: generated include drives a
  temporary 1k/1n RC filter with measured peak in the expected 0.60–0.66 V range.
  This opt-in test is skipped during ordinary CI. No real project/PVT files changed.
- This is offline feed-forward waveform transfer, **not live bidirectional co-simulation**.
  Arbitrary-version installation/compatibility, native GTKWave and real standalone
  OpenSTA validation remain unfinished. The earlier GTKWave task is still reserved
  and blocked by denied permissions; tools.py remains untouched.
- No desktop installation/uninstallation, commit/push or tapeout acceptance occurred.

## Later checkpoint — scoped installers, approvals and timing

- Added standalone OpenSTA netlist/Liberty/SDC/optional SPEF analysis with explicit
  trusted-Tcl consent, recorded input hashes/settings/script/report, cancellation,
  output error detection and preserved negative slack. It uses existing job history.
  The standalone binary is absent here; execution tests are fake-runtime tests.
- Added explicit single-existing-file AI proposals: bounded text, visible unified
  diff, separate approve/reject, source and descriptor stale checks, expiry/replay
  protection, active-project-run guard, atomic writes and manual recovery evidence.
  No autonomous commands or multi-file changes are enabled.
- Added supported exact-version apt packages for Icarus, GTKWave, OpenSTA, ngspice
  and Yosys. Full bounded plans, dependency simulation, repository version checks,
  fingerprinted approval, authentication options, no removals/downgrades, shared
  IDE mutation gate and non-cancellable apt execution are implemented. Installation
  attempts conservatively stale earlier evidence via a private generation marker.
  No actual package was installed; source/compatibility/isolation limits remain.
- Claude's native GTKWave implementation was denied permissions. Its task remains
  blocked/reserved; tools.py has no retained edits. A shell launch case and disabled
  explanatory control are groundwork, not a working native adapter. Another read-only
  Claude audit was completed; the concrete approval/install safety findings were fixed.
- General bidirectional mixed-signal co-simulation is still not implemented. The
  existing PWM handoff is not renamed or represented as a general solver.
- Verification: 176 frontend tests; 501 daemon tests, 45 skips; production build and
  changed-file lint pass. All 29 browser tests passed again after the final backend
  safety fixes. No installer, uninstall,
  commit, push, signoff or paid AI request was performed in this checkpoint.

The sections below preserve the earlier checkpoint rather than claiming it describes
all newer capabilities. Use DESIGN_SUITE.md for current usage/support boundaries.

## Added in this checkpoint

- Explicit Verilator/Icarus simulation choices in the docked Design suite. Icarus
  compiles project/block RTL and testbenches, applies includes/defines, runs vvp,
  streams logs and records VCD files through the existing simulation history.
- Missing runner and compilation failure checks. No fallback to fabricated output.
- Correct Icarus/vvp version flags in Linux, WSL and project-scoped runtime bindings.
- Claude read-only release/reset review through the local bridge. No desktop typing
  or permissions bypass; Codex owns changes and integration checks.
- Windows build `-Release` refuses a dirty tree and stages tracked example files.
  Normal development builds retain a dirty revision marker. Daemon freshness is
  checked; installer checksum/signature-status metadata is saved beside the installer.
  Exact generated example staging is removed in a confinement-checked finally block.
- User documentation for simulator choices and non-destructive clean-install testing.

## Verification evidence

- Full frontend suite before the new simulator UI test: 172 passed. The updated
  Design suite component's four tests subsequently passed; TypeScript checking passed.
- Full daemon suite before the final smoke/packaging additions: 484 passed, 45 skipped.
  Final Icarus plus packaging suite: 19 passed, including a real Counter compile/run
  with installed Icarus/vvp 12.0 in the managed WSL runtime.
- All 29 browser tests passed. Windows test-server disconnect callback warnings remain.
- Production frontend build passed; existing large-chunk/Monaco import warnings remain.
- Changed Python files pass lint; the Windows build script parses successfully.
- No installer was built here, no signing performed and no installer/reset tested.
- Attempting to invoke the Windows release script was blocked by this machine's
  PowerShell execution policy before the script ran. No policy was changed or bypassed.
  The dirty-tree refusal has static checks, not a successful live invocation here.

## Still required — do not label these complete

1. Versioned installation resolver: safe upstream packages, checksums, version/PDK
   compatibility, user-confirmed install plans, rollback and clean-machine tests.
   Arbitrary versions cannot be assumed interchangeable.
2. GTKWave native session adapter and standalone OpenSTA input/report adapter.
   Catalogue entries and flow-produced timing reports are not these adapters.
3. General mixed-signal co-simulation: an explicit supported solver/protocol,
   timestep/convergence and supply-domain semantics, and numerical reference tests.
   The current one-way RTL-to-SPICE PWM handoff is not a general coupled solver.
4. Approval-gated AI actions: bounded structured proposals, visible diffs/commands,
   input-fingerprint checks, per-action approval and rollback/recovery. Current AI
   support only generates/reviews text through compatible Chat Completions endpoints.
   Native Anthropic/Gemini APIs, vision and autonomous tool execution are not supported.
5. Release acceptance: reviewed committed source, complete documentation index,
   clean Windows installer/runtime tests, published component/license inventory,
   signature policy and candidate checksums. `-Release` is a source hygiene guard,
   not proof that tests, signing or third-party EDA integration passed.

## Reset policy

Follow [the tester guide](ALPHA_TESTER_GUIDE.md). Application binaries/shortcuts,
private bindings, WebView state, projects/history and WSL/PDK data have different
lifetimes. The installed program and settings currently share a parent directory;
inventory and back up exact settings first. Preserve all user projects, completed
EDA outputs and live PVT evidence. Do not unregister WSL as routine uninstall.
No deletion or uninstall was performed at this checkpoint.

Documentation is updated in the checkout. Nothing in this checkpoint establishes
that all dirty changes were reviewed/committed, pushed, bundled or installed.

## Release maintainer check (moved here from the tester guide, 2026-12-15)

Run `python scripts/alpha-readiness.py --installer <exact-file> --checksums <manifest>`.
This read-only check verifies source/version/document and checksum prerequisites.
A passing checksum is not a signature, CI provenance or release approval. Manual
desktop/no-WSL/native tests and exact-revision CI remain separate required evidence.

### Local preparation evidence — 11 October 2026

Historical evidence below is superseded by the 13 October final-check record above.
Local verification at that time: 520 backend tests, 182 frontend tests, production build and full Python lint pass.
Real GTKWave VCD launch/display/stop was checked in managed WSL; FST has unit coverage.
These local checks are not a fresh-recipient installer or a foundry qualification.

This is a development snapshot, not the final candidate qualification:

- Full backend suite before adding the readiness checker: 391 passed, 45 native
  opt-in tests skipped. The checker added three passing regression tests.
- The earlier docking build passed 64 frontend unit tests and 17 browser workflows.
- New readiness/checker tests pass lint. A subsequent whole backend/tests lint
  audit found formatting failures in the shared implementation; integration must
  repair them and rerun the gate before release.
- Version identities currently align, but the source tree is dirty. A final clean
  commit, exact-revision CI run and matching artifact manifest are still required.
- Do not reuse these numbers to qualify an artifact produced after further changes.
