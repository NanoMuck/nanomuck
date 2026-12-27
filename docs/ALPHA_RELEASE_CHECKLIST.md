# Alpha candidate checklist

Updated 2026-10-13. This is a release gate/evidence record, not proof of qualification.
It records the alpha **0.4.0-alpha.4** (`pyproject.toml`: `0.4.0a4`). On 2026-11-24 the source
became **0.5.0-beta.1**, the first unsigned Windows beta; on 2026-11-30 it became **0.5.0-beta.2** and then
**0.5.0-beta.3**, on 2026-12-08 **0.5.0-beta.4**, on 2026-12-09 **0.5.0-beta.5**, on 2026-12-15 the release
candidate **0.5.0-rc.1**, on 2026-12-17 **0.5.0-rc.2**, on 2026-12-19 **0.5.0-rc.3** and **0.5.0-rc.4**, and on 2026-12-22 **0.5.0-rc.5**, **0.5.0-rc.6** (the first public version) and **0.5.0-rc.7**, on 2026-12-23 **0.5.0-rc.8**, on 2026-12-24 **0.5.0-rc.9** and on 2026-12-27 the beta **0.6.0-beta.1** (`pyproject.toml`: `0.6.0b1`). What the candidate contains and what it does not is in
[RELEASE_NOTES.md](RELEASE_NOTES.md); what the first beta left out is in
[RELEASE_SET_0.5.0-beta.1.md](RELEASE_SET_0.5.0-beta.1.md). The identity is set in every
manifest and lockfile; `tests/daemon/test_packaging.py` keeps them equal. The gates below are
still the gates; a beta or a candidate goes out with the unchecked ones open and says so. A changed label
does not change qualification.

> **The first long-term-support (LTS) release has its own checklist.** This file is the alpha record
> of 2026-10-13. The plan, dependencies, acceptance tests, evidence classes (S, H, C, I) and the
> go/no-go table for the LTS are in [LTS_RELEASE_CHECKLIST.md](LTS_RELEASE_CHECKLIST.md).

## Candidate evidence

Each candidate's evidence (exact commit, CI and installer run IDs, SHA-256 manifest,
Authenticode status, SBOMs, installed-app smoke log, manual results) is recorded with its
artifacts in `EVIDENCE.md`, not here, because committing it would change the revision it
describes. Re-run the review after any implementation or version change: a green older
revision does not qualify a newer installer.

- Superseded candidates: `31ee5d5` (no export or uninstall coverage; CRLF export and
  service-lock defects) and `b869655` (0.3.0, verified; replaced by the 0.4.0-alpha.1
  integration of docking, run review and CPU controls).
- Installers are not code-signed (Authenticode **NotSigned**). Report the verified
  signature state for the chosen artifact; never suggest disabling device security.
- Packaged desktop GUI, no-WSL provisioning and first-user/native-view onboarding are NOT
  established by the automated tests. Manual evidence is required.
- Local builds from a dirty working tree are labelled `<commit>-dirty` and are not release
  artifacts; only the CI installer built from the exact commit is.
- The RISC-V run `asic-5ede3eacc351` finished (8 h 55 min): accepted, wafer.space official
  precheck clear, max slew/cap and CDC items for review. That is a clean local result, not
  submission or tapeout acceptance.

## Alpha scope

An experimental Windows hardware-workbench preview for supervised learning and
early feedback: project/edit/save, configured digital and analog workflows,
embedded native tools, persisted results and exploratory thin-film mask review.
Not a production tapeout/signoff product, fabrication service or substitute for
lab training and approval. Heavy EDA tooling/PDKs require separate runtime setup;
not every tool is contained in the Windows installer.

The first tester journey should be small: create Counter → edit/save → simulate →
view waveform → close/reopen app → reopen output without rerunning. Then RC
Transient and Thin-film Resistor Lab/coupon. Do not require an hours-long ASIC
build to establish that installation and onboarding work.

## Release gates

Record revision, OS, test date, outcome and evidence for each gate. Untested means
untested, not passed. Fix data loss, startup failures and misleading results before
inviting testers. Clearly limit distribution to platforms actually exercised.

### Source, artifact and security

- [ ] Choose prerelease version/tag; align Python, npm workspace, Cargo/Tauri and
  lockfile identity without breaking updater/version parsing.
- [ ] Push reviewed intended changes; exclude live PVT artifacts, private paths,
  personal screenshots, temporary projects, credentials and generated installer files.
- [ ] All required CI jobs pass on the exact final source revision; record skips
  and which tests actually execute EDA tools rather than mocks.
- [ ] Build from clean CI; verify downloaded installer SHA-256 against its manifest.
- [ ] Installer workflow smoke (`scripts/smoke-installed.ps1`, from the revision after
  31ee5d5): on a fresh runner, the installed daemon reports the exact version and commit, serves the
  UI, creates a project from every template, verifies pinned Tiny Tapeout and wafer.space
  assets, lists process nodes, and runs microfabrication device and coupon exports
  through the bundled KLayout; uninstall removes the app and keeps project folders. Its
  log `smoke-installed.txt` ships with the installer. No EDA tool runs there (no WSL on the
  runner) and the desktop window is not exercised.
- [ ] Include source revision, installer, checksums, dependency/license notices and
  available SBOMs. Current Python/npm SBOMs do not automatically cover Rust, native
  solver binaries or downloaded PDKs; inventory those separately or state the gap.
- [ ] State unsigned status if applicable. Hash integrity is not publisher signing.
  Do not claim signed/reproducible byte-identical builds without corresponding evidence.
- [ ] Verify SECURITY.md reporting instructions actually work on the repository;
  review exposed service/origin boundaries and prevent unintended project execution.
- [ ] Prepare release notes and issue instructions; get explicit publish approval
  before pushing a release tag or making the draft public.

### Installer and runtime — manual desktop test

- [ ] Finish existing jobs and save native edits before uninstall. Confirm on-disk
  job status, logs and artifacts, not just an idle UI or missing process.
- [ ] Preserve projects, `.wafersmith` history and WSL/PDKs; record what uninstall
  removes. Deleting preferences/runtime is a separate explicit choice.
- [ ] Install chosen candidate with normal security settings, open from Start/shortcut
  without development servers, and confirm matching app/daemon revision.
- [ ] No refused connection, permanent loading screen or repeated console flashing.
- [ ] Open/create/browse/save use correct dialogs and handle cancel/errors clearly.
- [ ] Existing WSL runtime is detected; separate no-WSL fresh-machine test verifies
  setup, custom location, cancellation, restart/resume and actionable failure messages.
- [ ] Do not represent reinstall on an existing WSL machine as full fresh provisioning.
- [ ] Uninstall/reinstall preserves selected data and does not terminate unrelated tools.

### First workflows and recovery

- [ ] Counter: save, simulate, verify expected waveform, reopen historical output.
- [ ] RC Transient: run SPICE, inspect units/traces and reopen its persisted results.
- [ ] Resistor coupon: parameter edit/save, real GDS/review/CSV export, native KLayout
  opening, rule failure markers, historical export and out-of-date status after edits.
- [ ] Native session: resize/full screen, stop/restart and sensible failure recovery.
  No promise of recovering unsaved edits from a dead native session.
- [ ] Failed/cancelled run: actionable Problems/logs, no false passed status and
  explicit distinction between generated artifacts and passing checks.
- [ ] Multiple projects/runs: correct isolation and stable results after restart;
  reopening outputs never automatically reruns generation/simulation.
- [ ] Offline tool detection and missing-tool actions are understandable; no silent
  download, installation or expensive run just to open a project.
- [ ] Keyboard navigation, focus, resize and theme readability exercised on desktop.

## Known limitations to keep visible

- No blanket digital/analog/mixed-signal signoff or foundry/shuttle acceptance.
- Universal native cross-probing, exact STA path highlighting and full SVA/qualified
  CDC coverage are not promised by the current open-source tool integrations.
- Thin-film geometry is exploratory; no confirmed lab process, manufacturing
  qualification, multilayer production mask flow, FEM/heater/MEMS qualification.
- Docking floats tiles inside the IDE window only (no separate OS windows) and keeps one
  editable source file at a time.
- Long physical runs can be resource-intensive. A progress percentage is not an ETA.
- Closing the window stops only the service's launcher process; the service (and a
  running build) keeps running. The installer and uninstaller stop it first, after asking
  (found by the uninstall check in the installer smoke test: a still-running service kept
  `nanomuckd.exe` locked). Whether closing the window should stop or keep builds is an
  open product decision.
- Windows paths of 260+ characters are not supported. Project creation now refuses such
  a location up front with an explanation (choose a folder nearer the drive root) instead
  of failing with a misleading "file not found" (regression test
  `tests/daemon/test_projects.py`). Runs inside a project add long paths of their own
  (an ASIC build's `.wafersmith/runs/<id>/design/runs/<id>/...`), so keep projects
  in short folders such as `C:\chips`.
- Passing DRC alone does not establish timing, electrical reliability or fabricated
  functionality; record target-check warnings instead of hiding them for release.

## Tester handoff and go/no-go

Ship a short installation guide, one recommended first example, expected outputs,
disk/runtime prerequisites, uninstall/data-preservation notes, limitations and
feedback route. Ask bug reports for revision, OS, workflow, expected/actual behavior
and relevant logs; redact personal paths/secrets before uploading diagnostics.

GO for a small experimental alpha only when startup/data-preservation and the
recommended first workflows have evidence on the packaged app, exact-revision CI
passes, artifact identity is verified and limitations are visible. Otherwise keep
it a private pre-alpha candidate and list the remaining gates. Wider public
distribution and a release announcement are distinct publication decisions.

## Where the evidence is

The evidence for a specific candidate (revision, CI runs, hashes, smoke log, manual results)
is kept with that candidate's artifacts, since recording it in the repository would
change the revision it describes.
