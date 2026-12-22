# First LTS release: checklist, dependencies and acceptance tests

Date 2026-12-15. Version 0.5.0-rc.1. It is 0.5.0-beta.5 plus six merged changes: how the background service starts, the first setup of
the Linux environment, one question before a project's code runs, the removal of personal data with a check for it, sharing a
whole project, and the first journey from a new project to its results. The corrections of a joint review came on top
(section 5). Where this page names the commit `24c9128`, it is the source before those corrections.

**The candidate is for Windows only, and it is not an LTS release.** The project's owner decides when a release gets that name.
Nothing is signed, nothing was tested on a clean PC or by somebody from outside, and nothing after 0.4.0-alpha.4 is published.
The test numbers of this page are of `c59a1c9` and do not cover the corrections. The installer is built later. Its build manifest names
the commit it was built from. The test numbers of that commit, and what is checked on the installer, are recorded beside
the release ([the review of this candidate](RELEASE_CANDIDATE_REVIEW.md)).

This file turns the [installability audit](INSTALLABILITY_AND_PARITY_AUDIT.md) and the
[alpha checklist](ALPHA_RELEASE_CHECKLIST.md) into one release plan. It was first written on 2026-11-23 for
0.4.0-alpha.5. The status cells of section 2 and the
table of section 6 were written again on 2026-12-15 from the code, the tests and the evidence records. The earlier cells, with the
test counts of their day, are in the history of this file; the last commit that has them is `990bc55`.

**Release benchmark.** A new user can install NanoMuck, build an actual GDSII, diagnose a failed run, and
share a project that another user can reproduce on a supported machine.

* **Beta**: Windows 11 x64 only (guided WSL2, runtime and PDK setup).
* **LTS**: Windows 11 x64 and Ubuntu 24.04 LTS x64, with 12 months of critical fixes from the LTS release. On 2026-12-15 the
  owner decided to do Windows first, so Ubuntu comes after this candidate (part G of section 2). Whether an LTS release
  for Windows alone is possible, and whether there will be 12 months of fixes, is the owner's decision (section 7).

## 0. How to read this

Status: `done` (the acceptance test has a passing record), `built` (implemented and verified from source only),
`partly built`, `open`, `blocked: <what>`, and `deferred` (not part of this candidate). Evidence class per item, and a release
note may claim only what its class proves:

| Class | Meaning |
| --- | --- |
| **S** | Source: unit, integration or browser tests on a developer machine or CI from source |
| **H** | Hosted CI runner (carries developer tools; not a clean user machine) |
| **C** | Clean machine or VM on a named image, no developer tools, unattended |
| **I** | An independent tester on their own machine, including one design they brought |

The *Class* column says which class the acceptance test asks for. The class in brackets in the *Status* column is the one that
is recorded. **No item has a record of class C or I. Class H exists for 0.4.0-alpha.4 only.**

Some checks ran on the development PC with a packaged or installed build. They prove more than source tests and less than class
C, because that PC has developer tools and a Linux environment that was already set up. The records give them letters of
their own, and no letter counts as class C. ([BETA_VERIFICATION.md](BETA_VERIFICATION.md) also uses a letter C, for a smoke test of the
packaged service. That is not the class C of this file.)

| Letter | What was looked at on the development PC |
| --- | --- |
| A | The installed app or its files, read without driving it |
| B | The service from an unpacked installer, with the packaged interface in a browser without a window |
| R | The release tool and the folder that it wrote |
| W | The real window of the desktop app, driven by a script |

A check of an earlier build is evidence for that build. It is named with its version and is not a check of this candidate.

Each status cell names what is still missing, in three groups:

* **Code:** work that can be done in the source, with tests.
* **This PC:** a real run on the development PC, with the real tools or a test window. *Planned* means planned for this candidate.
* **Owner:** only the owner can supply it: a signing certificate, clean PCs, outside testers, legal review, a public place for
  the download, a contact address, 12 months of fixes.

Days are one-engineer estimates excluding external lead time. Owner column: `C` Claude, `X` Codex, `H` human/owner,
`E` external.

## 1. The audit, checked against the current tree (2026-11-23)

The first three columns are the record of 2026-11-23, with the line numbers of that day. The last column was added on 2026-12-15.

| Audit statement | Check | Result | On 2026-12-15 (`24c9128`) |
| --- | --- | --- | --- |
| ONBOARD-001: Ready is shown before the toolchain is verified | `daemon/nanomuckd/runtime/setup.py:49-54` sets `status="ready"` whenever the distribution exists and the state file is missing, unreadable (`raw = {}` at :48) or `not_started` | **Confirmed, open** (INS-1) | Fixed. Without a record of a finished setup the state is `not_started` (`daemon/nanomuckd/runtime/setup.py:216`) |
| Origin checks cover 13 of 73 mutating routes; runtime setup, which starts the elevated installer, has none | 126 route decorators and 73 mutating ones in `app.py`; `trusted_suite_request` is called 13 times; milestone work added more mutating routes (`/api/v1/scripts/run`, `/api/v1/pipelines`, `/api/v1/inference/apply`, ...); the events WebSocket checked nothing | **Confirmed; fixed today** by a global guard (SEC-1, section 5) | Still true: every route passes the guard |
| SECURITY.md says jobs run unprivileged | `runtime/windows/provision-eda.sh:54` writes `NOPASSWD:ALL` for `siliconbench`; WSL mounts the Windows drives | **Confirmed; wording corrected today**, hardening open (SEC-3) | Unchanged; the line is now `runtime/windows/provision-eda.sh:69` |
| Shell attaches to whatever listens on 8765 | `src-tauri/src/lib.rs:11-13` and `:16`: a TCP connect to 127.0.0.1:8765 is the whole check | **Confirmed, open** (SEC-4) | Still the whole check, now `src-tauri/src/lib.rs:15-21`. A dialog then says when the answer comes from something else |
| No updater, Windows NSIS only | `tauri.conf.json`: `targets ["nsis"]`, no updater config; `Cargo.toml` plugins: dialog only | **Confirmed** (UPD-1, LIN-1) | Still NSIS only. An updater exists and is switched off by a placeholder key and address |
| Unsigned | `scripts/build-windows.ps1:148` records `signatureStatus` only; nothing signs | **Confirmed** (INS-2) | Unchanged; the line is now `scripts/build-windows.ps1:168` |
| WebView2 not configured | no `webviewInstallMode` in `tauri.conf.json` | **Confirmed** (INS-10) | Correction: Tauri's default applied all along, so the installer downloads WebView2 when it is missing. The setting is now written down |
| SBOM gap | `.github/workflows/windows-installer.yml:90-119`: CycloneDX of the whole `.venv` (dev tools included, not the PyInstaller bundle's table) and npm prod deps; no Rust, no PDK/tool inventory | **Confirmed** (INS-3) | Closed for a release folder made on the development PC. The workflow is unchanged |
| KLayout (GPL-3.0-or-later) is bundled while NOTICE says tools are not redistributed | `pyproject.toml` depends on the `klayout` wheel; NOTICE lists KLayout only as provisioned into the runtime | **Confirmed, open**, needs counsel (INS-3) | NOTICE is corrected and a source offer is written. Counsel has read nothing |
| Version drift | README.md:13, SECURITY.md:10-11, ROADMAP.md:9/41/50, ARCHITECTURE.md:104 say 0.3; the build is 0.4.0a5 | **Confirmed, open** (INS-5) | Fixed, and tests fail when it comes back |
| "Pinned runtime" is partial | Nix installer fetched live unhashed, apt unpinned (`provision-eda.sh`) | **Confirmed** (INS-6, TC-1) | Still partial. The LibreLane commit is now compared, and another Verilator gives a warning |
| Linux has no shippable artefact | no bundle target, PowerShell-only daemon packaging, WSL-specific provisioning | **Confirmed** (LIN-1..6) | Unchanged, and out of scope for this candidate |
| The Counter flow works end to end | `scripts/verify_rtl_to_gds.py`: simulate, LibreLane build, accepted GDS, viewer, restart, 1 ns failure; evidence `docs/evidence/rtl-to-gds-counter.json` | **Confirmed from source** (FLOW-1) | Also done on the development PC with 0.5.0-beta.1 and with a trial build of 0.5.0-rc.1, not with the final candidate |

New facts on 2026-11-23: the pipeline record already stores exact tool and PDK versions per run
(`daemon/nanomuckd/pipeline.py`, `adapters/librelane.py: _record_tool_versions`), which is the seed of the
project lock (TC-2). This PC is Windows 11 Home (no Hyper-V host role), so clean-machine VMs cannot be made
locally with built-in tools (INS-4). An updater endpoint and a public download needed a
decision; it was made on 2026-12-19 (section 7).

## 2. Items by workstream

### A. Install and recovery

| ID | Item | Depends | Acceptance test | Class | Days | Owner | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| INS-1 | Truthful readiness for app, daemon, runtime, tools and PDK, shown separately; fix ONBOARD-001; first-run wizard with a default folder and preflight (virtualization, edition, disk, proxy); auto-resume after a restart | SEC-1 | pytest state matrix (missing, unreadable, `not_started`, distribution present but tools missing) never yields Ready without a passing doctor; e2e: fresh profile opens the wizard without Settings, Ready only after the doctor passes; clean VMs run the wizard through a reboot | S then C | 9 | C | **built (S).** One panel shows the app, the service, the runtime, the tools and the PDK separately. Its *Ready* comes from checks made at that moment, not from a file. The setup record is a separate thing: it becomes *ready* only after a setup that finished or a **Verify** that passed ([FIRST_RUN.md](user-guide/FIRST_RUN.md)). New in this candidate: Runtime Setup fills in a folder, shows the checks of this PC and the current step, opens by itself once after Windows restarted (or is offered in a message when the person is typing or has a dialog open), does not ask for the same restart again when WSL still fails after it (Windows can still need another one), and names the step that failed with a probable cause ([RUNTIME_SETUP.md](user-guide/RUNTIME_SETUP.md)). All of that was tested with stand-ins for WSL and Linux. **Code:** no step-by-step wizard, and a person still chooses **Resume setup** after the restart. **This PC, not planned:** the changed scripts have not run against real WSL; a setup from zero downloads several gigabytes. **Owner:** clean PCs: without WSL, with a real restart, with virtualization off, with a standard account, with a letter such as ü in the account name, behind a proxy, with a full disk |
| INS-2 | Code signing: installer, both executables, uninstaller; CI fails unless Authenticode is `Valid` | provider account | CI gate on `Get-AuthenticodeSignature`; clean-VM download shows the publisher; claim "signed", never "no warnings" | H, C | 4 + lead | H/E | **blocked: Owner.** No certificate and no signing account exist, and nothing in the build signs. 0.5.0-beta.1 to 0.5.0-beta.5 are all `NotSigned`. Windows warns about such an installer, and Smart App Control can refuse it ([INSTALL.md](user-guide/INSTALL.md)). Keys stay in approved release infrastructure. **Code**, once a certificate exists: the signing step and a CI check that fails unless the signature is `Valid` |
| INS-3 | Licence closure and SBOM of the packaged contents: correct NOTICE (KLayout is bundled), licence texts and a source offer in the installer, SBOM from the PyInstaller table plus `cargo cyclonedx` plus a tool/PDK inventory | none | CI gate: bundle contents versus SBOM must match; counsel review before "compliant" | H | 4 + counsel | C | **built (S).** `scripts/sbom` (service bundle, Rust crates, web interface, provisioned tools, and a gate that compares them with the bundle), `THIRD_PARTY/`, NOTICE, the licence texts and the source offer inside the installer, and `scripts/make-release-assets.ps1`, which collects the release folder. New in this candidate: it stops when it finds personal data, and it puts [INSTALL.md](user-guide/INSTALL.md) in the folder. The folders of 0.5.0-beta.1 to 0.5.0-beta.5 read COMPLETE (development PC, letter R), but all five hold the developer's personal data and stay on that PC. **Code:** the hosted release workflow still writes the older SBOMs and does not use this tool (`.github/workflows/windows-installer.yml:90-119`); the change is described in section 7 of [THIRD_PARTY.md](THIRD_PARTY.md). **This PC, planned:** the first release folder from the cleaned source. **Owner:** legal review: counsel has read nothing, and 14 licence decisions are pending |
| INS-4 | Clean-machine lab: Windows 11 Home and Pro fresh, Windows 10 22H2, a virtualization-off VM; nightly install, launch, daemon health, wizard path | INS-1, INS-2 | three consecutive unattended passes per image with artefacts (package SHA-256, recording, `/api/v1/health`, doctor output) | C | 10 | C | **blocked: Owner.** There is no clean Windows 11 PC or virtual machine. No build has passed on one. **Code**, once there is one: the unattended nightly job. Today three scripts check an installed or unpacked copy, none of them nightly or on a clean PC: `scripts/smoke-installed.ps1` (the service; the hosted installer workflow runs it too), `scripts/smoke-installed-gui.mjs` (the interface) and `scripts/smoke-installed-evidence.mjs` (from a failed run to its report and the layout) |
| INS-5 | Support matrix, public download, version and doc drift fixed | INS-4 for the matrix | review; `tests/daemon/test_packaging.py` keeps every manifest equal | S | 2 | C | **built (S).** [SUPPORT_MATRIX.md](SUPPORT_MATRIX.md) was compared with the code again on 2026-12-15. New: [INSTALL.md](user-guide/INSTALL.md), written for a stranger: check the file, install, upgrade, uninstall, remove everything. Tests fail when version statements, links, quoted messages or cited lines drift. **Owner:** a public place for the download (decision 2). No row of the matrix is a promise |
| INS-6 | Provisioning hardening: hashed Nix installer, per-stage timestamps and sizes, proxy/offline errors, decoded setup log, a built Nix profile instead of `nix develop` per command | TC-1 | nightly clean Ubuntu 24.04 provisioning with a recorded baseline | C | 6 | C | **partly built (S, with stand-ins).** Setup compares the commit of LibreLane with the recorded one and stops when it differs, warns about another Verilator, tries package downloads again, goes on after it was cut off, writes a readable log with named steps and a probable cause, and only warns when Xschem, ngspice or CACE cannot be installed (`runtime/windows/provision-eda.sh`). **Code, and then a real setup to prove it:** the Nix installer is still fetched live and unhashed (`provision-eda.sh:95`), Ubuntu's packages and image are not pinned, no step records its time or size, and every tool still starts through `nix develop` (`provision-eda.sh:155`). **Owner:** a clean host for a nightly setup |
| INS-7 | Uninstall that preserves work; in-app "Remove runtime" with typed confirmation | INS-1 | extend `windows-installer.yml` uninstall check; VM with a real distribution: projects and recorded runs unchanged | H, C | 3 | C | **partly built.** Class H, for 0.4.0-alpha.4 only: a hosted runner uninstalled the app and the project folders stayed. Development PC, letter A: the owner uninstalled the first beta build and the 11 projects, both state files and the Linux environment were unchanged; an 82 KB `uninstall.exe` was left. [INSTALL.md](user-guide/INSTALL.md) sections 6 and 7 say how to remove the app and how to remove everything by hand. **Code:** no **Remove runtime** in the app, and the uninstaller does not say what stays. **This PC, not planned:** three installer changes have never run in a real uninstall or a visible install: the fix for the file that was left, the question when the window is open, and the fix for a folder with an apostrophe. **Owner:** the same on a clean PC that has the Linux environment |
| INS-8 | Recovery: repair action (idempotent re-provision and re-check), reboot/resume, redacted local diagnostics bundle | INS-1 | fault injection: killed daemon, half-finished provisioning, full disk: each shows a message and a working repair button; bundle redaction tests | S, C | 5 | C | **built (S).** The repair plan and the redacted diagnostics bundle ([TROUBLESHOOTING_TOOLS.md](user-guide/TROUBLESHOOTING_TOOLS.md)). New in this candidate: one dialog says why the background service did not start (file missing, refused by Windows, ended early, another release or another program on its port, no answer); the service writes a log that is kept small (`%LOCALAPPDATA%\NanoMuck\logs\nanomuckd.log`); the window goes on trying until a late service answers; setup knows that Windows restarted ([LOCAL_TRUST.md](LOCAL_TRUST.md) section 12). **Code:** no command that restarts the service (the advice is to restart the PC), and a full disk gets guidance only, because repair never deletes. **This PC, planned:** the dialog has never been seen on a screen (it has only Rust tests), no installed app has written the log, and the window that goes on trying has unit tests (`app/src/runtime/useDaemon.test.ts`) and was tried once in a browser, with a test that was not kept. **This PC, not planned:** a repair of a really stuck Linux environment. **Owner:** a killed setup, a half-finished one and a full disk on a clean PC |
| INS-10 | WebView2 policy (fixed-version bootstrapper or offline installer) and an explicit failure screen | none | VM without WebView2 installs and launches | C | 2 | C | **partly built (S).** The installer looks for WebView2 and downloads it from Microsoft when it is missing. That was Tauri's default all along; it is now written down (`webviewInstallMode` in `src-tauri/tauri.conf.json`) and pinned by a test. The installer stops with a message when that download fails. An installer that carries WebView2 for a PC without Internet access is not built. **Owner:** a PC without WebView2; this path was never taken |

### B. Trust boundary

| ID | Item | Depends | Acceptance test | Class | Days | Owner | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| SEC-1 | Global Host/Origin guard on every HTTP and WebSocket route | none | `tests/daemon/test_trust_boundary.py`: enumerates every route, rejects foreign Origin and non-loopback Host (DNS rebinding), serves IDE origins and header-less clients | S | 1 | C | **done (S).** Every HTTP and WebSocket route is listed by the test. Also seen on the unpacked services of 0.5.0-beta.2 and 0.5.0-beta.3 (development PC, letter B): a foreign Origin and a Host that is not this PC were refused |
| SEC-2 | Per-user daemon port and token (shell hands the token to the webview), required on every request; protects against another local user | SEC-1 | two-user VM; port-in-use fallback; token file ACL test | S, C | 5 | C | **built (S), off by default.** It stays off in this candidate. With `NANOMUCK_REQUIRE_TOKEN=1` the shell makes a token that is kept in memory only, and the service asks for it on every route but the open health answer ([LOCAL_TRUST.md](LOCAL_TRUST.md)). So today another Windows user of the same PC can reach the service. There is no token file, so no test of its rights. **Code:** the port is the same for every user (8765), and a service left over from a crash would lock the next start out. **This PC, not planned:** the token never ran in a real window. **Owner:** a PC with two users, before the default changes |
| SEC-3 | Narrow passwordless sudo to what the installers need; document the `/mnt` exposure | none | sudoers audit test; installer flows still work in the provisioning smoke | S, C | 4 | C | **open; the exposure is written down.** [SECURITY.md](../SECURITY.md) says that jobs are not contained, and [RUNTIME_SETUP.md](user-guide/RUNTIME_SETUP.md) that the Linux environment is not a security boundary. The Linux user still has `NOPASSWD:ALL` (`provision-eda.sh:69`), and WSL opens the Windows files. **Code:** narrow the rule and add the audit test. **This PC, not planned:** a real setup must prove that the installers still work; the version installer needs the rule today |
| SEC-4 | The shell verifies a daemon on the port is NanoMuck at a compatible version (and owns the token) before attaching, else refuses or starts its own | SEC-2 | Rust test and a port-squatter fixture | S | 2 | C | **built (S) behind the same switch, so off by default.** With the switch on the shell never uses a service that it did not start. **With it off**, as shipped, a TCP connect still decides (`src-tauri/src/lib.rs:15-21`). New in this candidate: a dialog then says when the port belongs to another release of NanoMuck or to another program. It refuses nothing ([LOCAL_TRUST.md](LOCAL_TRUST.md) section 12). **This PC, planned:** the dialog has not been seen in a real window. **Owner:** decide whether to refuse the service of another release (decision 16) |
| SEC-5 | Project trust prompt before running third-party scripts or jobs from an imported project | none | untrusted project cannot start a job until accepted | S | 4 | C | **done (S).** New in this candidate: the code of a project cannot run before the person answers **Run code from this project?** with yes. Only a project that this version made in that folder from a template is not asked about. 26 routes refuse until then, and a test fails when a new route is in neither list (`tests/daemon/test_project_trust.py`, `app/e2e/trust.spec.ts`). The answer is kept outside the project, per folder; a project from before this release is asked about once too. **It is consent, not a sandbox:** after the yes the code runs with the person's rights (SEC-3). **This PC, planned:** the question has not been seen in a real window |
| SEC-6 | Threat model, external-style review, and a working private reporting channel | SEC-2 | review findings closed; SECURITY.md instructions tested on the repository | H | 3 | H/C | **open.** [SECURITY.md](../SECURITY.md) describes the model and what it does not defend, and says plainly that there is no public channel for reports and no promised reply time. **Code:** a written threat model. **Owner:** a contact address that somebody reads, and a reviewer from outside |

### C. Updates and toolchains (two independent paths)

| ID | Item | Depends | Acceptance test | Class | Days | Owner | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| UPD-1 | App and daemon as one compatible release pair (health reports both, compatibility range); Tauri updater with a signed manifest, verified metadata and release notes | INS-2, section 7 endpoint decision | updater fixture server with a test key: valid update installs; wrong key, tampered file and downgrade are refused | S then C | 7 | C | **built (S), inactive on purpose** ([UPDATES.md](UPDATES.md)). The app and the service compare their releases. The updater has a placeholder key and an address that cannot exist (`src-tauri/tauri.conf.json`), so no build can look for an update. A test server with a test key showed that a wrong key, a changed installer, a replayed signature and an older release are refused. **Owner:** a signing key, a public address and a certificate. **Then Code and a clean PC:** a signed update that really installs |
| UPD-2 | Settings: notify, install when idle, off; automatic check on by default | UPD-1 | settings persist and take effect; off performs no request (network capture) | S | 3 | C | **built (S), inactive** ([UPDATES.md](UPDATES.md) section 3). Notify (the default), install when idle and off are saved outside projects; with off the window, the shell and the service ask for nothing. **Owner:** a captured network trace of a build that has an address |
| UPD-3 | Apply only when it preserves unsaved work and active jobs or native sessions (activity API the shell can ask) | UPD-1 | update attempted during an active build is deferred; unsaved edits block it | S | 4 | C | **built (S), inactive** ([UPDATES.md](UPDATES.md) section 4). An update waits while a job, a terminal, a tool window or setup runs, and while the source editor holds unsaved text. **Code:** unsaved changes outside the source editor are not seen. **Owner:** an update during a real build on a clean PC |
| UPD-4 | Recovery from an interrupted or failed upgrade (keep the previous version, roll back) | UPD-1 | fault injection at every stage of the update; app returns to the previous working version with projects untouched. **Must pass before automatic install is enabled** | S, C | 6 | C | **open.** Nothing goes back by itself, so no release may set a real update key and address. Today an update is a new installer. Development PC, letter A: 0.5.0-beta.2 to 0.5.0-beta.5 were each installed over the one before. The two setup records were unchanged each time, and for 0.5.0-beta.5 the data of the window too. Going back to an older version was never tried; [ROLLBACK_AND_RECOVERY.md](ROLLBACK_AND_RECOVERY.md) says what to do **if an upgrade fails**. **Code:** the journal, the kept installer and the fault tests ([UPDATES.md](UPDATES.md) section 9); not part of this candidate. **Owner:** a clean PC |
| TC-1 | Versioned toolchain manifest: immutable source revisions or digests, exact tool and PDK versions, platform support, links to verification evidence; seeded from the verified flow (LibreLane 3.0.14 and its OpenROAD, Yosys, Magic, Netgen, KLayout revisions, SKY130A pin) | none | schema validation; every entry has a digest and an evidence link; manifest equals what `scripts/verify_rtl_to_gds.py` records | S | 4 | C | **built (S)** ([TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md)). `runtime/toolchains/lts-candidate.json` equals the versions recorded with the Counter build. It is packaged: the unpacked services of 0.5.0-beta.2 and 0.5.0-beta.3 listed one manifest and none invalid (letter B). New in this candidate: setup compares the LibreLane commit with it. The tools of the Counter build with the trial build of 0.5.0-rc.1 had the same versions (development PC, 2026-12-15). **This PC, only after another yes of the owner:** a Counter build with the final candidate. **Owner:** its status is still *candidate*; nobody has promoted it |
| TC-2 | Portable project lock (`nanomuck.lock.json`): bundle id, resolved versions, runtime generation; resolved before each run and recorded with the artifacts; open existing projects with a migration path; a missing pin names the exact version and the recovery options | TC-1 | project without a lock opens and offers to pin; run record contains the lock; missing pin shows version + options | S | 8 | C | **partly built (S)** ([TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md)). A build compares the lock with the installed tools, is refused when they differ, names the exact versions and the choices, and saves what it used. Opening never rewrites a project. New in this candidate: **File → Share project…** offers **Record them now** when a project has no lock, and an ASIC build that is refused opens a dialog with the choices. The dialog was tested with other versions in unit tests and with a damaged lock in a browser, always with a stand-in for the tools (`app/src/components/LockRefusalDialog.test.tsx`, `app/e2e/share.spec.ts`). **Code:** the pipeline panel and the build experiments show a refused start as text only; simulations are not compared with the lock; no page shows what a lock holds. **This PC, not planned:** a refusal with the real tools |
| TC-3 | Channels in the IDE: LTS, Preview, Custom; choose a tested bundle, retain an older version, change a project's pin explicitly, restore a previous bundle; new-project default upgrades independently of existing pins | TC-1, TC-2, TC-4 | UI and API tests; browser journey | S | 8 | C | **built as engine, API and typed client (S); deferred.** This candidate has one set of tools, so there is nothing to choose. **Code:** no screen and no browser journey. **Owner:** nothing is signed and the list of trusted keys is empty, so no set can read "tested" |
| TC-4 | Staged install: download aside, verify digest and authenticity, health and compatibility checks, atomic activation, last known good kept | TC-1 | invalid digest/signature, interrupted download, failed health check all leave the active bundle untouched | S, C | 10 | C | **built as an engine (S, against a stand-in); deferred.** The real runtime can only be read: it raises `NotAvailable` instead of adding a second set of tools ([TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md) section 19). **Code:** the real backend. **Owner:** a signing key for sets of tools, a decision on the signature code (declare `cryptography`, or have the one written here reviewed), and a clean PC |
| TC-5 | Bring-your-own tool versions where an adapter supports them, with visible compatibility; an OpenROAD override inside a managed LibreLane bundle is a custom combination until verified | TC-3 | incompatible combination is flagged and blocked or labelled; verified combinations carry evidence | S | 4 | C | **partly built (S); deferred.** A combination of versions can be judged: verified, or *custom, unverified*. **Code:** no custom version can be installed or chosen |
| TC-6 | Scheduled upstream audit: releases, advisories and dependency changes for LibreLane, OpenLane (adapter), OpenROAD, Yosys, PDKs; builds a candidate manifest, runs the gates, opens a PR or report with changelog, compatibility findings and results | TC-1, FLOW-1 | dry run opens a PR from a fixture upstream change with a populated report | H | 8 | C | **open; deferred.** Nothing watches the upstream projects |
| TC-7 | Promotion gate: publishing a candidate to LTS needs passing gates and maintainer approval | TC-6 | branch protection or environment approval is configured and proven by a refused unapproved promotion | H | 2 | H/C | **open; deferred.** Promotion is an edit by hand. **Owner:** who approves one |
| TC-8 | Release tests of the update system: project pinned to A reopens and reruns after B is installed while another project is migrated to B; invalid signature or digest; unavailable pin; interrupted download; incompatible combination; update during an active build | TC-2..4, UPD-1..4 | all six scenarios pass on a clean image | C | 6 | C | **built at source level (S); deferred.** Nine scenarios pass against a stand-in and a local server ([TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md) section 18). **Owner:** a clean PC, after TC-4 and UPD-4 |

### D. Digital flow proof

| ID | Item | Depends | Acceptance test | Class | Days | Owner | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| FLOW-1 | Counter RTL to GDSII on SKY130A: simulation, synthesis, physical flow, timing, configured checks, GDS opened in the IDE, versions/logs/reports saved | none | `.venv\Scripts\python.exe scripts\verify_rtl_to_gds.py` passes; from the installed IDE: same journey | S now; C later | 2 | C | **built (S), on an earlier build.** Counter went from Verilog to GDSII with all 24 checks passed on 2026-11-23, version 0.4.0-alpha.5 ([evidence](evidence/rtl-to-gds-counter.json)). Development PC, 0.5.0-beta.1: the owner ran it in the installed first beta build (letter A), and the same journey passed on the unpacked service with the packaged interface in a headless browser (letter B; [BETA_VERIFICATION.md](BETA_VERIFICATION.md)). On 2026-12-15 the service of a **trial build** of 0.5.0-rc.1 (`24c9128`) passed the same 24 checks with the real tools ([evidence](evidence/rtl-to-gds-counter-0.5.0-rc.1-trial.json)). That was the developer's PC, with a script and without the interface (letter B for the service alone), in an environment that an earlier setup had made. **It was not the final candidate**: the corrections of section 5 came later. No other run of a real tool is recorded after 0.5.0-beta.1. **This PC, only after another yes of the owner:** the same on the final candidate (section 6). **Owner:** the same from the installed app on a clean PC |
| FLOW-2 | The inference accelerator (`examples/inference-mac`) through the same journey on one pinned PDK | milestone 3 example | bit-exact simulation for three settings, Yosys statistics, one LibreLane SKY130A run accepted or its failure recorded with cause | S | 5 | C | **built (S), on an earlier build.** 229 of 230 checks on 2026-11-23, version 0.4.0-alpha.5 ([evidence](evidence/inference-lab-accelerator.json)). The one failure was a sentence; it is corrected, and the run was not repeated, so the recorded result stays *failed*. **This PC, not planned:** the same run on the candidate, and from an installed app. **Owner:** a clean PC, or the second machine of FLOW-4 |
| FLOW-3 | Deliberate failure, navigate to the evidence, fix, rerun | FLOW-1 | Counter 1 ns clock failure: names the step, quotes LibreLane, offers a fix, passes after the fix | S | 2 | C | **built (S) for Counter.** A 1 ns clock fails, the failed step is named, LibreLane is quoted, and **Open evidence** opens the report at the failing line ([OPEN_EVIDENCE.md](user-guide/OPEN_EVIDENCE.md)). Recorded with real tools on 0.4.0-alpha.5 and 0.5.0-beta.1. The trial build of 0.5.0-rc.1 also failed at 1 ns with the real tools, named the step and quoted LibreLane ([evidence](evidence/rtl-to-gds-counter-0.5.0-rc.1-trial.json)); the clock was not corrected and the build was not run again. On saved runs also in the real window on the development PC (letter W): 0.5.0-beta.1, then 0.5.0-beta.2 and 0.5.0-beta.3 with one check failed each (section 5). New in this candidate: a browser test makes three beginner's mistakes, and one click opens the place of each: a syntax error at its line, a testbench at the check that failed, a clock that is too fast at the slack in the report (`app/e2e/first-journey.spec.ts`). No tool runs in it; the run results are written by the test or copied from an earlier run. **Code:** a lint error inside a chip build shows the line of the log and does not open the source file. **This PC, only after another yes of the owner:** fail, fix and run again with the real tools on the final candidate (section 6). FLOW-2's failure was not walked |
| FLOW-4 | Reopen both runs after a restart; reproduce one from a shared project on a second supported machine | FLOW-1, FLOW-2, TC-2 | bundle exported on machine A, imported on machine B, rerun gives the same recorded versions and the same accepted result | C | 2 | C | **partly built.** Reopening after a restart: built, S and letter B on 0.5.0-beta.1. **The second machine has not happened.** New in this candidate: the files that a project names are ticked for the ZIP, the recorded tool versions among them, and a missing file is named when sharing and when opening. A test makes the ZIP of every template and opens it under another folder of the same PC (`tests/daemon/test_declared_files.py`, and one project in a browser in `app/e2e/share.spec.ts`); no real tool built such a copy. **Code:** a script can open a file whose name it makes while it runs, and the list cannot know that file. **Owner:** a second Windows 11 PC, or somebody who has one |
| FLOW-5 | Build checks, shuttle precheck and external acceptance shown as distinct results | none | pipeline record: three outcomes; external is never inferred | S | 0 | C | **done (S).** Build checks, the shuttle's own check and external acceptance are three results, and external acceptance is never inferred. A run with nothing judged reads *Incomplete*, not *Passed* (`tests/daemon/test_pipeline_hardening.py`, `app/e2e/pipeline.spec.ts`) |

### E. Troubleshooting usability

| ID | Item | Depends | Acceptance test | Class | Days | Owner | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| UX-1 | Project creation or import to settings, build and results as one coherent path | INS-1 | e2e from a fresh profile to a result in 6 clicks or fewer | S | 3 | C | **partly built (S).** The top bar always shows one next step, from a new project to simulation, build and review. New in this candidate: the start screen fills in a folder for projects and says at the field what is wrong with a name or a folder; a finished build opens its layout; the Overview has a **Layout** button; **Help** leads to the guides. **Code:** no test counts the clicks from a fresh profile to a result, so the limit of six is unproven |
| UX-2 | Project-relative references and machine-specific tool paths easy to find and edit | TC-2 | e2e: edit a binding, run uses it; the lock records it | S | 3 | C | **partly built (S).** Project settings hold paths inside the project; the places of tools on this PC are in **Design suite**, outside the project. **Code:** no test edits such a place and then shows that the run used it, and no page shows what a lock holds (TC-2) |
| UX-3 | Missing inputs surfaced before a build starts (sources, constraints, PDK, runtime, pins) with fix actions | TC-2 | fault injection per missing input: message plus a button, no stack trace | S | 3 | C | **partly built (S).** Runtime, tools and PDK are checked before a build starts, with a way to set them up; the *Sources & constraints* stage names missing files. A build that needs other tool versions is refused with the choices in a dialog (TC-2). **Code:** there is no test for each missing input that asks for a message and a button |
| UX-4 | A finding navigates to its report, source location or layout where supported | none | e2e: finding opens report line, source line, GDS region | S | 4 | C | **partly built (S).** A build finding opens its report at the line for setup and hold timing and for LibreLane's own message, else the report. A failed simulation opens the waveform at the failure or the source line. A DRC finding opens KLayout at its place. **Code:** no single browser test covers all three, and a DRC finding is not shown in the layout viewer of NanoMuck itself |
| UX-5 | Progress and cancellation that mean something (history-based ETA, keep-awake, RAM preflight) | none | cancel stops the tool tree; ETA shown only with history | S | 2 | C | **partly built (S).** Cancel stops the tools, also when it is pressed while the job is being created; a cancel that came too late is recorded as such. New in this candidate: a simulation whose Linux environment disappears ends as failed instead of running for ever. **Code:** no estimate from earlier runs, the PC is not kept awake (Runtime Setup only says so), and memory is checked before setup, not before a build |
| UX-6 | Reopen logs, waveforms and layouts without rerunning | none | restart, reopen, nothing reruns | S | 2 | C | **built (S).** The Counter record reopens both runs after a restart of the service with the same stages, results and GDS checksum, and no file or tool is touched when a saved run is opened (`app/e2e/open-evidence.spec.ts`). Development PC, letter W, on saved runs: 0.5.0-beta.1 to 0.5.0-beta.3. The earlier runs of a copied project: the picture of a layout did not show in the installed 0.5.0-beta.3 (82 passed, 3 failed), and every check passed in the installed 0.5.0-beta.4 (2026-12-08: 102 passed, 0 failed, 10 notes). Section 5 lists these runs; their records are kept outside the repository. **Code:** no source test opens a waveform again after the service was restarted; one opens it after the page was loaded again (`app/e2e/ide.spec.ts`). **This PC, planned:** the same on the candidate |
| UX-7 | Beginner walkthrough, and exact settings and commands for experts ("copy as command", raw `.sbproj`, terminal) | UX-1 | walkthrough e2e; every run offers its exact command | S | 4 | C | **partly built (S).** Every recorded run offers its exact command, for PowerShell or bash, with secrets replaced. The guides open inside the app. New in this candidate: the guide that the README of the Counter project names opens with one click, and **Help** starts with the first run guide and [Build your first chip](FIRST_CHIP.md) (`app/e2e/first-journey.spec.ts`). **Code:** no tour inside the window, no test that follows the guide from its first to its last step, and no view made for the raw `.sbproj` |
| UX-8 | Actionable errors for the 15 commonest faults | INS-8 | fault injection matrix | S | 5 | C | **partly built (S).** New in this candidate: a service that does not start, the steps of setup, a project that is not trusted, a Linux environment that disappears, a lint error, a killed tool, a ZIP that cannot be used and a damaged run record each give a sentence that says what to do. A fault in the window shows the unsaved text and a way back instead of an empty page. [TROUBLESHOOTING.md](TROUBLESHOOTING.md) has 56 entries, and a test compares the messages they quote with the code. **Code:** the list of the 15 commonest faults and a test that causes each one |
| UX-9 | Accessibility gates in CI (axe at 1280, 820 and 375 px; keyboard-only first run) | none | zero serious violations | S | 4 | C | **partly built (S).** Tests check the names of icon buttons, focus order, keyboard use and text length at 1100, 1440 and 2000 pixels in three themes, and the contrast of the theme colours (`app/e2e/audit.spec.ts`, `tests/daemon/test_theme_contrast.py`). A few screens are also checked at 820 and 375 pixels. **Code:** no axe, which would be a new dependency, and no first run with the keyboard alone. **Owner or a tester:** nobody has used the app with a screen reader; the [checklist for it](evidence/wave-sr-checklist-2026-11-30.md) is empty |

### F. Qualification and support

| ID | Item | Depends | Acceptance test | Class | Days | Owner | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| QUAL-1 | Independent testers complete the full workflow on clean supported machines, one with a design of their own | INS-4, FLOW-2 | signed-off tester reports with build, platform, toolchain and test case | I | 5 + weeks | H/E | **blocked: Owner.** No tester has been found. The way for them is written ([ALPHA_TESTER_GUIDE.md](ALPHA_TESTER_GUIDE.md), [INSTALL.md](user-guide/INSTALL.md)) |
| QUAL-2 | Support matrix, project format and upgrade policy, security reporting, rollback and troubleshooting guides, a maintenance policy the team can staff for 12 months | INS-5, TC-2, SEC-6 | doc review; links and commands tested | S | 6 | C | **built (S).** [SUPPORT_MATRIX.md](SUPPORT_MATRIX.md), [PROJECT_FORMAT_AND_UPGRADE_POLICY.md](PROJECT_FORMAT_AND_UPGRADE_POLICY.md), [ROLLBACK_AND_RECOVERY.md](ROLLBACK_AND_RECOVERY.md), [TROUBLESHOOTING.md](TROUBLESHOOTING.md), [INSTALL.md](user-guide/INSTALL.md) and [MAINTENANCE_POLICY.md](MAINTENANCE_POLICY.md). Links, quoted messages and cited lines are tested. **Owner:** the maintenance policy is a proposal until somebody is named who does the work for 12 months, and there is no address for security reports (SEC-6) |
| QUAL-3 | Evidence ledger by exact app build, platform, toolchain and test case | none | generator produces `docs/evidence/ledger.json` from the verification scripts' outputs | S | 3 | C | **built (S).** [evidence/ledger.json](evidence/ledger.json) is made by `scripts/evidence_ledger.py` and checked by a test. It has seven entries: two passed (Counter, from source and with a trial build of this candidate), three failed and two without a verdict. The entry of the trial build declares no class: it is neither from source nor from a clean PC. There is no entry for 0.5.0-beta.4, 0.5.0-beta.5 or the final candidate, and none of class H, C or I. **Code:** the verification scripts do not write the build and the platform into their results (`ledger_block` is there and not used). What is checked on the final candidate is recorded beside the release; an entry here would come with the next version of the source |
| QUAL-4 | Release candidate prepared for owner review; keys and credentials stay in approved release infrastructure; nothing published without approval | all gates | go/no-go table below | H | 3 | C/H | **partly built.** The source says 0.5.0-rc.1, and [RELEASE_CANDIDATE_REVIEW.md](RELEASE_CANDIDATE_REVIEW.md) is the review of this candidate. 0.5.0-beta.4 and 0.5.0-beta.5 never had one. **This PC, planned:** the build, its release folder, the check for personal data in it, and the record of what is checked on it. **Owner:** the sign-off. Nothing is signed, pushed, tagged or published without it |

### G. Linux (Ubuntu 24.04 LTS first)

**Out of scope for this candidate.** On 2026-12-15 the owner decided to do Windows first; Ubuntu comes later. The items stay here as they
were planned, and none is built. Whether an LTS release needs them is decision 17 of section 7.

| ID | Item | Depends | Acceptance test | Class | Days | Owner | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| LIN-1 | Shell for Linux: per-target sidecar daemon, deb package, CI on Ubuntu 24.04 | none | CI artefact installs in a minimal image | H, C | 5 | C | open; **out of scope for this candidate** (Windows first, see the note above) |
| LIN-2 | Daemon packaging: onedir or relocatable Python, glibc floor check | LIN-1 | container and VM install | C | 5 | C | open; **out of scope for this candidate** |
| LIN-3 | Native provisioning without WSL assumptions: consented, pinned, XDG paths, PDK in a user directory, readiness by pin, Ubuntu 24.04 user-namespace restrictions handled | TC-1 | `verify_rtl_to_gds.py` on a clean 24.04 matches the WSL reference | C | 12 | C | open; **out of scope for this candidate** |
| LIN-4 | Embedded GUIs and tool windows on Linux; browser tests on WebKitGTK | LIN-1 | CI plus Wayland and X11 VMs | C | 8 | C | open; **out of scope for this candidate** |
| LIN-5 | Update and uninstall through the package manager; first-run health checks | UPD-1, LIN-1 | VM upgrade keeps projects and toolchain | C | 9 | C | open; **out of scope for this candidate** |
| LIN-6 | Desktop integration, signed checksums, provenance | LIN-1 | package lint, signature verification | H | 5 | C | open; **out of scope for this candidate** |

Not LTS gates, kept on the roadmap and promoted to supported after their own end-to-end checks: the NAND-to-computer
course (milestone 2), analog and mixed-signal workflows, neuromorphic examples (milestone 4), micro and nano tools
(milestone 5). What can be used of them today is in the [support matrix](SUPPORT_MATRIX.md). Offline install (audit W7) is
deferred: the brief asks for guided setup, not offline. Rust is used only where a measurement shows a benefit; the
gate-level simulator already runs about 262,000 CPU cycles per second in TypeScript against a 20,000 target, so no
port is planned.

## 3. Dependencies and critical path

```mermaid
flowchart LR
  SEC1[SEC-1 done] --> INS1[INS-1 readiness]
  SEC1 --> SEC2[SEC-2 token] --> SEC4[SEC-4 attach check]
  INS1 --> INS4[INS-4 clean machines] --> QUAL1[QUAL-1 testers]
  INS2[INS-2 signing, external lead] --> UPD1[UPD-1 updater] --> UPD4[UPD-4 recovery] --> TC8[TC-8 release tests]
  TC1[TC-1 manifest] --> TC2[TC-2 project lock] --> TC3[TC-3 channels]
  TC1 --> TC4[TC-4 staged install] --> TC3
  TC2 --> TC8
  TC4 --> TC8
  TC1 --> TC6[TC-6 upstream audit] --> TC7[TC-7 promotion gate]
  FLOW1[FLOW-1 done from source] --> FLOW2[FLOW-2 accelerator] --> QUAL1
  TC2 --> FLOW4[FLOW-4 reproduce on a second machine]
  TC1 --> LIN3[LIN-3 native provisioning] --> LIN5[LIN-5 updates] --> LTS[LTS]
  QUAL1 --> BETA[Beta go/no-go]
  TC8 --> BETA
  LIN5 --> LTS
```

The diagram and the paths are those of 2026-11-23. On 2026-12-15: SEC-1, SEC-5 and FLOW-5 are done; LIN is out of scope for this
candidate; TC-3 to TC-8 and UPD-4 are deferred. Two kinds of work still stand between the candidate and an LTS release:

* **What code cannot supply:** a certificate (INS-2), clean PCs (INS-4), outside testers (QUAL-1), a second PC (FLOW-4), a
  contact address and an outside review (SEC-6), and the rest of the list under the table of section 6.
* **Work in the code.** The cells of section 2 name it under **Code**. The larger parts are going back after a failed update
  (UPD-4), the rule for `sudo` (SEC-3), a setup with pinned downloads (INS-6), **Remove runtime** (INS-7), the choice, the install and the
  upkeep of sets of tools (TC-3 to TC-7), and the gaps of part E. Linux (LIN-1 to LIN-6) comes on top, unless the owner decides
  otherwise (decision 17).

Critical paths: (1) **signing** (external lead time) to UPD-1 to UPD-4 to TC-8; (2) **TC-1 to TC-2 to TC-4 to TC-3
to TC-8** (the pin/channel model, about 40 engineer-days); (3) **INS-1 to INS-4 to QUAL-1** (needs a clean-machine
host and testers); (4) for LTS, **LIN-1..5** (44 engineer-days) after TC-1.

## 4. Re-estimate

This section is the estimate of 2026-11-23 and was not made again. Three of its inputs still hold on 2026-12-15: no certificate, no
clean PC, no tester. One changed: at `c59a1c9`, 3327 service tests passed (section 5). They took a little over six minutes on the
development PC.

Inputs checked on 2026-11-23:

* **Signing**: no certificate, provider account or signing step exists; identity validation takes weeks and cannot be
  started by code. The installer still records only the signature state.
* **Clean-machine access**: none. This PC is Windows 11 Home (no Hyper-V host or sandbox); hosted runners carry
  developer tools and no WSL; no Linux VM or second Windows machine is available to this work.
* **Regression runtime** (measured under load from other jobs): daemon suite 1498 tests in 81 s; frontend suite
  2,227 tests in 105 files on 2026-11-24 ([review of 0.5.0-beta.1](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.1.md)), its time
  was not recorded; the Counter pipeline check about 3 minutes; the largest recorded physical run
  (RISC-V, 8.5 to 9 h) is an optional soak test, not a gate. Regression time is not the bottleneck.
* **Testers**: none recruited.

Engineering effort remaining (days, one engineer): install and recovery 45, trust boundary 17, app updates 20,
toolchains and locks 50, digital-flow proof 11, usability 30, qualification 17, Linux 44; **about 234**. The Windows
beta subset (everything except Linux, usability beyond UX-1..7, TC-5..7) is about 150. Agents and Codex work in
parallel, so calendar time is shorter than effort, but verification, review and external steps do not compress.

| Release | Initial plan | Re-estimate | What moves it |
| --- | --- | --- | --- |
| Windows beta | 30 to 45 days | **45 to 70 days** (central 55) | signing identity started on day 1; a clean-machine host (cloud VMs) secured within 10 days; testers recruited by day 30. Each week either slips is a week added |
| Windows + Ubuntu 24.04 LTS | 120 to 180 days | **150 to 210 days** (central 175) | Linux native provisioning and packaging (44 days plus clean-distro testing), a second platform of qualification, and the 12-month support staffing decision |

Both are conditional on section 7. A beta with only supervised testers and the limits visible is the earliest
honest release; LTS is not honest before independent testers pass both platforms.

## 5. Done in this pass

On 2026-11-23:

* **SEC-1**: `daemon/nanomuckd/trust.py` (outermost ASGI middleware, HTTP and WebSocket) with
  `tests/daemon/test_trust_boundary.py` (34 tests) and a shared `tests/daemon/conftest.py` that trusts the test
  client's host name. Rules: the `Host` header must be loopback (DNS rebinding); a request that carries an `Origin`
  must come from the IDE, whatever its method; header-less clients are served. SECURITY.md describes the real model
  and states what it does not defend (another local user: SEC-2).
* Reproduce: `.venv\Scripts\python.exe -m pytest tests/daemon/test_trust_boundary.py tests/daemon/test_api.py -q`.

On 2026-12-15, the six changes merged in `c59a1c9`. All of it is class S:

* **Start of the background service** (INS-8, SEC-4): a log, one dialog that says why it did not start, and a window that goes
  on trying.
* **First setup of the Linux environment** (INS-1, INS-6): a folder filled in, the checks of the PC, the current step, no
  second request for the same restart when WSL still fails after it, a probable cause, and going on after a stop. Tested with
  stand-ins for WSL and Linux.
* **One question before a project's code runs** (SEC-5).
* **Personal data** (INS-3, INS-5): removed from the source, with a check that looks for it in the source and in a release
  folder. The check does not know the owner's private list of words yet, and the history of the repository still holds the data.
* **Sharing a project** (FLOW-4, TC-2, UX-8): the files a project needs are ticked, missing ones are named, a ZIP that cannot be
  used says why, and an ASIC build that is refused because of other tool versions offers the choices.
* **The first journey** (UX-1, UX-7, UX-8, FLOW-3): a folder filled in for projects, the layout after a build, guides under
  **Help**, a screen for a fault in the window, and plainer words for failed runs.

What the tests said about the merged source that day, on the development PC. Except where a row says otherwise the source is
`c59a1c9`. The commit after it, `24c9128`, changes nothing but the version number, in nine files:

| Tests | Result |
| --- | --- |
| Service, `pytest` | 3327 passed, 101 skipped, **1 failed**: a test that gives the cancelling of a build two seconds took eleven while other work ran on the PC. Its file was run again alone at `24c9128`: 62 passed |
| Interface, `vitest` | 3964 passed |
| Browser without a window, the whole suite | 222 passed, 7 skipped |
| Personal data in the source | 0 findings in 2224 files at `24c9128`. The private list of words was not there |
| Desktop shell, `cargo test` | 53 passed, 1 ignored (the test that starts the real service). It ran at 17:44 on `51683d4` and not again: since then only the version number of the shell changed. The log does not say which service file lay there: it has the size of the 0.5.0-beta.5 service, so it is probably not from this source. No test that ran starts it |

Skipped tests prove nothing. Those that need the real Linux tools are among them. These tests opened no desktop window and ran
no real tool. The numbers of the final commit are kept beside the release, with the other records of the candidate.

**Corrected after `c59a1c9`**, by a joint review of the six changes and by a second look at the corrections. The first two faults are
also in 0.5.0-beta.5:

* **Apply constraints**, **Save analysis settings** and the RC threshold wrote the whole project file as it was when the project was
  opened. Settings that were saved since were lost. Now they change only their own values. When another program or window has
  changed the project file, the save is refused once and the file is read again. The dialogs for Tiny Tapeout, wafer.space
  and the chip planner do the same.
* The last message of a run could be missed. A simulation that had failed then went on reading as running, and the next step said that
  it had passed. Shown with a stand-in, not with a real tool.
* Saving a source file that another program or window had changed asks first. The open file is read again when the window comes
  back to the front, and the cursor stays.
* A failed run shows its first error on its card. **Open log** is offered when a simulation recorded no waveform.
* A new project shows its next step, and **Simulate** and **Build** bring the panel with the button of the first run to the front
  (decision 18).
* After a restart of Windows, Runtime Setup does not open over somebody who is typing or has a dialog open. It is offered instead.
* The readme in a shared ZIP speaks to the person who opened it in NanoMuck and to the one who did not.
* The diagnostics bundle blanks more forms of account names: several words, an apostrophe, brackets. Names with a bracket that is
  not closed, or with a quotation mark at the edge of a word, are still blanked only in part.
* A damaged run record is left out wherever runs are read, and a damaged ZIP that is packed with LZMA is named as damaged.
* Smaller ones: the import dialog closes when the project is on the screen, Setup readiness opens at its headline, code blocks are drawn
  in the Help pages, and the log of the service leaves out one harmless trace.

**A run with the real tools on a trial build**, 2026-12-15. It belongs to FLOW-1 and FLOW-3: the packaged service of `24c9128`, 24 of 24
checks, on the development PC, without a window. The record is
[rtl-to-gds-counter-0.5.0-rc.1-trial.json](evidence/rtl-to-gds-counter-0.5.0-rc.1-trial.json). It is not the final candidate, and nothing
was run again after the failure. During the run Nix downloaded about 30 MB, against the condition of section 6.

What a script has driven in the real window so far (letter W), each time on an earlier build and with no new run of a tool. These are all
the runs whose record was found on the development PC, also those that failed. The runs of 0.5.0-beta.1 are described in its
[review](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.1.md), section 10.6; the other records are kept outside the repository:

| Build | Date | What was driven | Result |
| --- | --- | --- | --- |
| 0.5.0-beta.1, installed | 2026-11-24 | The first screen, twice | 8 passed and **2 failed**, then 9 passed and **1 failed**. Once the window refused an internal call of the app, which is corrected since. Both times the script waited for a dialog that was shown as a panel |
| 0.5.0-beta.1, installed | 2026-11-24 | From a failed run to its report, and the layout of the run that passed, on saved runs; three tries | 44 passed and **2 failed**, then 51 passed and **1 failed**, then 61 passed and 0 failed. The review puts the failures on the script, which was corrected between the tries |
| 0.5.0-beta.2, installed | 2026-11-30 | The same walk, twice | 3 passed and **1 failed**: the project given to the script had no failed run. Then 60 passed and **1 failed**: the list of layers showed numbers instead of names |
| 0.5.0-beta.3, installed | 2026-11-30 | The same walk | 60 passed, **1 failed**: the same one |
| 0.5.0-beta.3, installed | 2026-11-30 | The earlier runs of a copied project | 82 passed, **3 failed**, 2 known limits, 7 notes. All three have one cause: the security policy of the window blocked the picture of a layout. Corrected in 0.5.0-beta.4 |
| 0.5.0-beta.4, installed | 2026-12-08 | The same walk with more checks | 102 passed, 0 failed, 10 notes |
| 0.5.0-beta.4, unpacked | 2026-12-09 | Fast typing in the source editor with scripted keys | **13 of 26 typing runs failed**: text was lost or moved at 5, 8 and 10 ms between keys, not at 15, 20 and 30 ms. 0.5.0-beta.5 changed the editor for this; see the last row |
| 0.5.0-beta.4, unpacked | 2026-12-10 | The same, while the script slowed the page to a quarter of its speed | **15 of 21 typing runs failed**: all at 15, 20 and 30 ms, none at 10 ms. This is not a test of a slow computer |
| 0.5.0-beta.5, installed | 2026-12-10 | The same typing at 0 to 20 ms, at full speed and with the slowed page | 0 of 71 typing runs failed. The slowed page at 30 ms, where 0.5.0-beta.4 failed each time, was not tried, nor were a real keyboard and an input method (IME) |

## 6. Go/no-go table (filled at each checkpoint)

State on 2026-12-15. **No gate is met.** The corrections that came after `24c9128` (section 5) change no cell of this table.

| Gate | State | What is missing | Who |
| --- | --- | --- | --- |
| Signed installer, SBOM, checksums, notices (INS-2, INS-3) | **Not met.** Unsigned. The SBOMs, the notices, the source offer, the checksums and the check for personal data are built (S) | (1) a certificate and a signing step; (2) legal review of 14 licence decisions; (3) a release folder from the cleaned source; (4) the hosted release workflow still makes the older SBOMs | (1) and (2) Owner; (3) This PC, planned; (4) Code |
| Guided setup with truthful readiness proven on clean machines (INS-1, INS-4) | **Not met.** Built, and tested with stand-ins only (S) | (1) clean Windows 11 PCs; (2) one setup with the real WSL and the changed scripts | (1) Owner; (2) This PC, not planned |
| Trust boundary closed (SEC-1..4) | **Partly met (S).** SEC-1 is done, and so is SEC-5. Project code is not contained: the Linux user needs no password for `sudo` (SEC-3). The token against other users of the PC is off (SEC-2, SEC-4) | (1) a narrower rule for `sudo` and a written threat model; (2) the question about a project and the start dialog in a real window; (3) a contact address, an outside review and a PC with two users | (1) Code; (2) This PC, planned; (3) Owner |
| Update system proven (UPD, TC-1..4, TC-8) | **Not met.** An update is a new installer, run by hand. The updater is built and switched off (S) | (1) a key, a public address and a certificate; (2) going back after a failed update (UPD-4) | (1) Owner; (2) Code |
| Digital flow proven from the installed IDE (FLOW) | **Not met.** Counter passed on 0.4.0-alpha.5 from source, and on the development PC on 0.5.0-beta.1 and on a trial build of 0.5.0-rc.1 (its service, without the interface) | (1) Counter with the real tools on the final candidate, with a run that passes again after the failure; (2) the accelerator example once more; (3) a clean PC, and the same project on a second PC | (1) This PC, after another yes of the owner; (2) This PC, not planned; (3) Owner |
| Independent testers (QUAL-1) | **Not met.** None | People with PCs of their own | Owner |
| Linux (LIN) | **Out of scope for this candidate** by the owner's decision of 2026-12-15 (Windows first). No package exists | LIN-1 to LIN-6 | Later |

**What code alone cannot change:** a certificate, clean PCs, a second PC, outside testers, legal review, a public place for the
download, a contact address and 12 months of fixes. Until the owner supplies them, this build can be an unsigned candidate and
nothing more.

**Planned for this candidate on the development PC** (the owner allowed a test window on 2026-12-15): the window of the unpacked candidate
with throwaway settings, including fast typing; the installer build, its release folder and the check for personal data. Results
count only when they are recorded. Installing the candidate is not part of the plan.

**The real tools** were allowed the same day, for throwaway projects and on one condition: a run stops when a step wants to download
something or change the Linux environment. The run on the trial build (section 5) did not keep to it. The tools start through Nix,
which renewed its package index and fetched packages: about 135 new entries in its store, about 30 MB. It was noticed afterwards, in a
comparison of the environment before and after. The Ubuntu packages, the PDK and the sources of the tools were unchanged. Nothing was
removed again, and no other run was started. Counter on the final candidate, with the run that passes after the fix, therefore needs
another yes of the owner, who then also allows such downloads (decision 11).

**The bar was set on 2026-11-23** and is unchanged. A beta needs the first three gates, pins with a manual update, Counter, and
testers who are guided. The LTS needs all seven in full: SEC-5 and SEC-6 too, the whole update system, Counter and the
accelerator on two machines, independent testers on both platforms, and Linux. The beta builds went only to the owner's own
PC, with open gates and a review each up to 0.5.0-beta.3. The recommendations of that time follow as they were written; the one
for this candidate stands first.

**0.5.0-rc.1 (2026-12-15): no-go for anything public or signed, for other testers and for the LTS.** Whether the owner tries it
on the development PC is decided after the checks on the built candidate are recorded
([RELEASE_CANDIDATE_REVIEW.md](RELEASE_CANDIDATE_REVIEW.md), sections 4 and 6).

**2026-11-23, 0.4.0-alpha.5: no-go for beta or LTS.** The source-level product is credible for the Counter flow, and the next
unblocked work was INS-1, TC-1/TC-2 and INS-3.

**Recommendation after the beta cut (2026-11-24): go for a *supervised*, unsigned Windows beta, 0.5.0-beta.1, to named testers;
no-go for a public or unsupervised beta, for any "signed", "clean-machine tested" or "independently tested" claim, and for the LTS.**
The owner decided to ship an unsigned beta; the candidate was built from a clean commit and its installer tested unpacked (never
installed) on the development PC. The state of each gate at that candidate, the conditions of the supervised beta, what was not run
and the blockers are in [RELEASE_CANDIDATE_REVIEW_0.5.0-beta.1.md](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.1.md) (sections 2 and 10).

**Recommendation for 0.5.0-beta.2 (2026-11-30): go for a supervised, unsigned trial by the owner on the development PC; no-go
for other testers until that session passes (no real tool and no desktop window ran on that build); no-go for giving the
installer, the release folder or the source archive to anyone else until the developer's personal data in them is dealt
with (0.5.0-beta.1's hold the same); no-go for anything public or signed, and for the LTS**
([RELEASE_CANDIDATE_REVIEW_0.5.0-beta.2.md](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.2.md), sections 2 and 10).

**Recommendation for 0.5.0-beta.3 (2026-11-30): go for a supervised, unsigned trial by the owner on the development PC, once
the owner says yes to installing it; the same no-go for everyone else as for 0.5.0-beta.2 (no real tool and no desktop
window ran on this build; the personal data is unchanged), and for anything public or signed, and for the LTS**
([RELEASE_CANDIDATE_REVIEW_0.5.0-beta.3.md](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.3.md), sections 2 and 10).

## 7. Decisions the owner must make

The numbers 1 to 15 are those of section 4 of [the review of 0.5.0-beta.3](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.3.md#4-open-decisions-for-the-owner), which
explains 7 to 15 in full. Decided on 2026-12-15: Windows first (decision 17 is what is left of it), and the decisions 11 and 13
as written there.

1. **Signing**: which provider (an open-source programme or a managed service), and who holds the identity.
2. **Public distribution**: decided on 2026-12-19. A public repository in a GitHub organisation of the project's own, with its release
   page for the files. The owner makes the organisation and says when something is published. The updater stays switched off.
3. **Clean machines**: a cloud VM account or a dedicated host; without it the C class evidence cannot exist.
   Wanted: a Windows 11 PC without WSL, one with virtualization off, one with a standard account, and one with a letter such
   as ü in the account name; also a second PC that opens a shared project (FLOW-4).
4. **KLayout (GPL-3.0-or-later) in the installer**: decided on 2026-12-19: follow the GPL. The finished service program is offered as a
   whole under GPL-3.0-or-later, with its complete source beside every installer; our own source stays Apache-2.0. Legal advice is still advised.
5. **Closing the window**: stop running builds or keep them (open product decision from the alpha checklist). Today they go on.
6. **Support**: who staffs the 12 months of critical fixes.
7. **Security reports**: decided on 2026-12-19: GitHub's private vulnerability reporting on the public repository. To do: switch it on and test it (SEC-6).
8. **The date and the name of the LTS**, from which the 12 months run.
9. **The release files**: they stay on the release page for at least the three years of the source offer. Every source archive that the offer names is
   a file of the release since 0.5.0-rc.4, pthreads-win32 2.9.1 as well.
10. **The source offer**: decided on 2026-12-19: the issue tracker of the public repository.
11. **Real tools in the owner's Linux environment**: allowed for this candidate on 2026-12-15, in throwaway projects only and without
    downloads. The one run did download (section 6). Still open: whether another run may, because the tools are started through Nix.
12. **Offline reads of the Nix tools**: whether they become the default, after a check on a real runtime.
13. **Personal data**: decided on 2026-12-15 for the source, and removed there. Still open: it is in the history of the repository
    and in the release folders of 0.5.0-beta.1 to 0.5.0-beta.5, so those must not be given to anybody.
14. **Paths that differ only in capital letters**: whether they are the same project folder.
15. **Run folders without a record**: whether **Latest gate schematic** and cross-probing should pass over them.
16. **A service of another release on the port** (SEC-4): go on using it, as today with a dialog that says so, or refuse it.
17. **An LTS release for Windows alone**: whether the first LTS waits for Ubuntu.
18. **Which panel is in front before the first run**: until a project has a result, **Simulate** and **Build** now bring the panel
    with the button of the first run to the front each time, also over an open Terminal. Keep it, or only do it the first time.
