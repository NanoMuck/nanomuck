# The Windows betas on the development PC: what was verified, and how

> **The name.** The program was called SiliconBench then. Only its name was changed in this record afterwards. The real files are
> `SiliconBench_<version>_x64-setup.exe`, `siliconbench.exe` and `siliconbenchd.exe`, the install folder was `%LOCALAPPDATA%\SiliconBench`,
> and the variables began with `SILICONBENCH_`. Sizes and checksums are those of the files with the old name.

**0.5.0-beta.3** (2026-11-30): its installer is recorded in
[section 14](#14-050-beta3-what-was-verified-on-its-installer-and-what-was-not). **0.5.0-beta.2** (2026-11-30): its
installer is recorded in [section 13](#13-050-beta2-what-was-verified-on-its-installer-and-what-was-not), one of its
settings in [section 12](#12-050-beta2-the-offline-nix-reads-are-an-opt-in). **Sections 1 to 11 are the record of
0.5.0-beta.1:** written 2026-11-24 by the beta:verify work. Nothing here was pushed, tagged, signed or published.

* **Installer:** `NanoMuck_0.5.0-beta.1_x64-setup.exe`, 52,723,044 bytes, SHA-256
  `e6a2e511553296d8e4573bee00e928fbaca19b4916c2c8cd2b2e4e1cd9dd7aa5`, built from `41c49dc` (the tip of
  `release/windows-beta`). **Not signed** (Authenticode `NotSigned` on the installer and on all three programs in it).
* **Machine-readable record:** [evidence/installed-beta-journey-0.5.0-beta.1.json](evidence/installed-beta-journey-0.5.0-beta.1.json)
  (every check with its result, class and notes).
* **This record is about the first build.** The candidate that went to the owner was a different build (installer
  `9c69ae27…785f`, from `fb2f85d`); what changed and what was retested on it is [section 11](#11-what-changed-since-the-installer-of-41c49dc-was-tested-and-what-was-retested),
  and its checks are in [its release review](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.1.md).
* **Every check here ran on the development PC**: Windows 11 Home Single Language (build 26300, x64) that built the
  software and already had the managed WSL2 runtime. **None ran on a clean machine, none was done by an independent
  tester.** Where a check says "installed", read the class below.

## 1. The short version

**35 checks: 27 PASS, 3 FAIL, 5 NOT RUN.** The 3 FAIL (Y-A7, Y-A9, Y-B6) are defects or limits that the checks found (the Start Menu shortcut, the leftover `uninstall.exe`, a moved project losing its run history), not test errors. The NOT RUN items need the installed desktop window, a clean machine, or an installer run.

| Question | Answer |
| --- | --- |
| Does the new Rust shell create a window and start the service in an installed app? | **Yes**, in the owner's own install (class A, seen read-only): a window titled `NanoMuck` with the version badge, an open project and a "Runtime ready" tile, the service started as its child on 8765, and the owner ran RTL to GDS through it. The fallback shell is not needed. Not seen: a window driven by a script (the owner uninstalled at about 10:06 and no installer may be run here) |
| Does the first-chip journey work from the installed build? | The owner did it in the installed app (Counter, 11 stages, 2 min 14 s) and we read the record back. We repeated it on the **installed build's service** with the **packaged UI** in headless Chromium (class B, **not the desktop window**): create the project, simulate and see the waveform, run RTL to GDS (11 stages, 1 min 2 s, "Build checks passed, needs review"), open the real layout (31 layers with the process's names, zoom works), restart the service, open a new window: the same run, the same stages and outcomes, the same GDS checksum, no job started |
| Does an alpha-to-beta upgrade keep the user's work? | **Yes, as far as it was checked.** The owner upgraded the installed 0.4.0-alpha.5 at 09:38; afterwards the two state files were byte-identical to the values recorded before, the managed WSL runtime worked (the owner's pipeline ran through it) and the owner's projects were intact. A project made by the real alpha.5 daemon (a simulation, a build that crashed in the alpha, a build that reached a GDS) opens in the beta without any of its 909 files changing, lists every run, opens logs, reports, waveform and GDS, and the pipeline view says what it cannot confirm |
| First run on a fresh profile? | With the distribution present: Runtime setup reads "Installed, Not Verified", Verify (isolated profile only) turns it to "ready"; **no Setup banner is shown** because the five parts read Ready from live probes (the owner's brief expected a banner). Without the distribution (emulated): banner "Blocked: Linux runtime (WSL2)", a PC check of seven facts, the exact elevated `wsl.exe` commands in the plan, nothing installed. Class B; **not a PC without WSL** |
| What went wrong? | Two install problems and one first-run support problem: the **Start Menu shortcut is removed by WSLg** once the runtime has run (measured), the **service writes no log** when the shell starts it, and the **uninstaller leaves `uninstall.exe`** after an uninstall through the installer. Details in section 4. Fixes for two of them (and a cosmetic one) are on the branch; none is in the tested installer |
| What is not verified? | Anything inside the installed desktop window driven by a script, closing the real app, a clean machine, a PC without WSL, a restart of Windows, a proxy, a full disk, a second Windows user, the silent (`/S`) install, the Windows Settings uninstall route, an older build installed over a newer one (section 8) |

## 2. How the checks were run, and what each class is

The owner installed the beta at 09:38 (interactive installer, a Downloads copy of the tested file), used it, and
uninstalled it at about 10:06, before this verification could run an installer. We were told not to run any installer, not to
touch the installed app and not to start a window of it. So the evidence is of these kinds:

| Class | What it is |
| --- | --- |
| **A** | The installed beta **as the owner installed, used and uninstalled it**, inspected by us read-only: files and their hashes, the registry, shortcuts, processes, the Uninstall key, one screenshot of the owner's window, the saved run records. We did not drive it |
| **B** | The `nanomuckd.exe` of the installed beta (taken from the installer; byte-identical to the installed file, SHA-256 `ae2e5c28...399b`) on a spare port with an isolated profile (its own `LOCALAPPDATA` and settings folder, with a **copy** of this PC's two state files where the PC's state matters), with the packaged user interface in headless Chromium. This proves the packaged service and the packaged UI. It does **not** prove the Tauri shell, WebView2 or the installer |
| **C** | The packaged-service smoke tests of the packaging phase (no install) |
| **D** | The 0.4.0-alpha.5 daemon, extracted from the alpha.5 installer (SHA-256 `bdddde77...5f35`, built from `02aed21-dirty`), run from a copy in an isolated profile to make alpha-format saved results |
| **S** | From source |

Safety rules kept: no installer or uninstaller was run (two installer scripts were compiled with makensis into a temporary
folder to check the syntax of the installer fixes, and deleted unrun), no process of the owner was stopped, nothing was written
to `%LOCALAPPDATA%\NanoMuck` or the default WebView2 profile, port 8765 was only read, `runtime-setup.json` and
`runtime-generation.json` were never written (Verify was pressed only in throwaway profiles), the owner's project was hashed
before and after it was read (1,080 files, no change). The one change to the PC outside the verification workspace was a few
minutes of harmless test shortcuts in the Start Menu (section 4.1), removed afterwards.

## 3. The checks

| Id | Check | Result | Class |
| --- | --- | --- | --- |
| X-01 | The 16 files inside the beta installer are byte-identical to the files found installed on this PC (installer sha256 e6a2e511..7aa5) | **PASS** | A+C |
| X-02 | The new Rust shell creates a window and starts the service in the installed app | **PASS** | A |
| X-03 | First screen: title, version 0.5.0-beta.1, status bar 'nanomuckd 0.5.0-beta.1 . 41c49dc', no build-mismatch badge, no connection-refused or loading screen, no Setup banner when all five parts are ready | **PASS** | B |
| X-04 | The readiness panel says exactly what the service's readiness says for this PC (five parts Ready, 'Ready to build'); Verify not clicked | **PASS** | B |
| X-05 | Settings > Updates exists, says plainly that a browser window has no updater, and no error shows in the status bar | **PASS** | B |
| X-06 | Settings > Updates in the DESKTOP window says the build has no update key and does not look for updates | **NOT RUN** | none |
| X-07 | Diagnostics and repair opens read-only ('Nothing to repair', no fix run, bundle only previewed) | **PASS** | B |
| X-08 | Counter project created from the start screen; Simulate runs; the waveform opens (6 signals over 2.66 us); the job succeeded and kept counter.vcd | **PASS** | B |
| X-09 | RTL to GDS from the pipeline tile: all eleven stages ran; build checks 'Accepted, needs review' (13 passed, 2 review), target precheck not applicable, external acceptance not established; tool and PDK versions shown | **PASS** | B |
| X-10 | The real layout opens in the viewer: counter.gds (339,734 bytes), canvas drawn, 31 layers with the PDK's names, zoom changes the view | **PASS** | B |
| X-11 | Close the window, restart the service, start a new window: the last project reopens by itself, the saved run shows the same eleven stages, outcomes and GDS checksum, and no job is started by inspecting it | **PASS** | B |
| X-12 | Same journey through the packaged service's API including the deliberate 1 ns timing failure: 24 of 24 checks (accepted run, restart, failure names the step, quotes LibreLane, offers the clock-period fix, other outcomes untouched, earlier run marked stale, failure reopens after a restart) | **PASS** | B-API |
| X-13 | First run, empty profile, distribution exists: all five parts Ready and no banner; Runtime setup reads 'Installed, Not Verified'; Verify (isolated profile) passes and the record turns 'Ready ... all 10 tools answered' | **PASS** | B |
| X-14 | First run on a PC without the Linux environment (distribution name that does not exist): banner 'Blocked: Linux runtime (WSL2) ... Set up the runtime'; the PC check reads seven facts; Review plan shows the exact wsl.exe commands; nothing installed, no setup record written | **PASS** | B |
| X-15 | The CDP connection path of scripts/smoke-installed-gui.mjs works | **PASS** | B |
| X-16 | Every check inside the installed desktop window, closing the real app completely, the service staying after close | **NOT RUN** | none |
| X-17 | Runtime setup from zero, WSL install and reboot, a second Windows user, a proxy, a full disk, a PC without WSL | **NOT RUN** | none |
| Y-A1 | The beta installer was installed per user on the development PC: the Uninstall key says 0.5.0-beta.1, the install folder holds the installer's 15 files, uninstall.exe and the user's two state files, nothing else | **PASS** | A |
| Y-A2 | Every installed file equals the file inside the installer, and the 13 legal files equal their sources in the tip | **PASS** | A |
| Y-A3 | The alpha-to-beta upgrade kept the user's runtime-setup.json and runtime-generation.json byte for byte | **PASS** | A |
| Y-A4 | The installer's hook stopped the old 0.4.0-alpha.5 service and the new service took its port | **PASS** | A |
| Y-A5 | The new Rust shell created a window and started the packaged service in the installed app; the managed WSL runtime survived the upgrade and the owner ran RTL to GDS through it | **PASS** | A |
| Y-A6 | The owner's own first-chip run in the installed beta (<owner-test-projects>/beta Counter Lab, pipeline pl-3be8f96fffa5, 09:42 to 09:44): eleven stages ran, three separate outcomes, tool and PDK versions recorded, a real GDS whose checksum matches the record and that the layout service can read | **PASS** | A |
| Y-A7 | A Start Menu shortcut exists after an install and stays after the managed runtime starts | **FAIL** | A |
| Y-A8 | Uninstall keeps the user's data: after the owner's uninstall the registry key, the desktop shortcut, the application files and the processes are gone; the setup record, projects and the WSL distribution are untouched | **PASS** | A |
| Y-A9 | The uninstaller removes itself | **FAIL** | A |
| Y-D1 | Alpha-format saved results were made by the real 0.4.0-alpha.5 daemon (extracted from the alpha.5 installer, sha256 bdddde77..) in an isolated profile: a Verilator simulation and two LibreLane ASIC builds of the Counter | **PASS** | D |
| Y-B1 | The alpha-made project opens in the beta service without being rewritten; every saved run is listed; logs, reports, waveform and GDS open; the pipeline view handles runs that have no pipeline manifest and says what it cannot confirm; the run environment reads 'unrecorded'; the lock state is 'unpi... | **PASS** | B |
| Y-B2 | The same in the packaged user interface: Results, Run review, the RTL to GDS pipeline view and the GDS viewer open the alpha runs | **PASS** | B |
| Y-B3 | The migration offer: the lock state of an alpha project is 'unpinned'; pinning is explicit and writes nanomuck.lock.json and nothing else | **PASS** | B |
| Y-B4 | The beta reads this PC's managed WSL runtime as ready (five parts, live probes) and the setup record the upgrade left as 'ready' | **PASS** | B |
| Y-B5 | Closing the window leaves the background service (and any build) running, as the release notes say | **PASS** | B |
| Y-B6 | A project copied or moved to another folder keeps its run history | **FAIL** | B |
| Y-N1 | The alpha-to-beta upgrade done by us with the installer on this PC (backup, silent /S run, in-place overwrite, old service stopped by the hook) | **NOT RUN** | - |
| Y-N2 | Any check on a clean machine, on a PC without WSL, or by a second Windows user | **NOT RUN** | - |

`X-nn` are the first-screen, journey and first-run checks on the service copy; `Y-nn` are the installed-app, upgrade-safety and
installer checks; `Fn` and `Y-Fn` are findings (section 4). Every row says its class in the machine-readable file, with the
evidence files and notes. The evidence files themselves live
in the verification workspace and are not in the repository (they hold screenshots and full run records); their SHA-256
values are listed in the JSON so that they can be matched if they are kept.

## 4. Findings

| Id | Finding | Severity | Status |
| --- | --- | --- | --- |
| F1 | The installed app never writes the service log that the guides tell people to attach | medium (support), not a blocker | **documented in the cut** (no code change): the tester guide, TROUBLESHOOTING, ROLLBACK_AND_RECOVERY, FIRST_RUN and the release notes now say the file is normally absent and point to the diagnostics bundle; the service itself is unchanged |
| F2 | The New project form shows the folder example with two backslashes instead of one | cosmetic | fixed (560ef0a, one line in app/src/App.tsx); in the candidate, not in the installer that was tested first |
| F3 | Reading the record of a build at the instant it ends can answer HTTP 400 with a raw WinError 3 | low (rare, transient) | open; listed as a known limit in the release notes, not fixed |
| F4 | Settings > Updates shows 'Release channel: LTS. A tested set of tools that the maintainers promoted' on an unsigned beta | low (wording) | **fixed in the cut**: for the LTS channel the sentence now says that this beta is unsigned and no set of tools has been promoted yet (`UpdateSettings.tsx`, one test line added) |
| F5 | Expectation versus product: no Setup banner for a distribution that exists but is not verified | information | not a defect |
| Y-F1 | uninstall.exe stays in the install folder after an uninstall through the installer's maintenance page | low (cosmetic, harmless, no registry entry) | cause known; fix (632f055) is in the candidate, compiled, **not run in a real uninstall** (no installer or uninstaller may be run on this PC without the owner's say-so) |
| Y-F2 | The installer's Start Menu shortcut is removed by WSLg once the runtime has started | medium for first-run (the Desktop shortcut is optional on the Finish page) | cause measured; fix (cb14491) is in the candidate, **not run in a real install**; the release notes tell testers where else to start the app |
| Y-F3 | A project copied or moved to another folder shows no saved runs | low | by design (records must name the project's own root); documented in the release notes. Changed after this record: later builds list such runs read-only as earlier runs, still not counted (not verified on an installer) |
| Y-F4 | Showing a waveform writes a compact copy (<name>.view.vcd) beside the saved VCD | informational | same in alpha.5; not a regression |
| Y-F5 | The 0.4.0-alpha.5 ASIC flow crashes at its last step for the Counter (known; fixed in the beta) | informational for the upgrade | an alpha.5 user's Counter builds are saved as failed with no GDS; the beta shows them as Failed with seven stages 'Not confirmed' and does not call them passed |
| Y-F6 | No screen for the project lock in this beta | informational | known (TC-3 built as engine and API only) |

Commits on the branch `wip/first-run-evidence` (none is in the tested installer; each needs the candidate to be rebuilt):

| Commit | What |
| --- | --- |
| `560ef0a` | New project form: the folder example showed two backslashes, now one (F2, cosmetic) |
| `632f055` | Installer hook: move a still-running `uninstall.exe` out of the install folder after an in-place uninstall (Y-F1). Compiles with makensis; **not run** in a real uninstall |
| `f1dc4f0` | `scripts/smoke-installed-gui.mjs` and `--daemon-exe` / `--profile` for `scripts/verify_rtl_to_gds.py` |
| `cb14491` | Installer config: no `startMenuFolder` (Y-F2). **Not run** in a real install |

### 4.1 The Start Menu shortcut is removed by WSLg (Y-F2)

After the owner's interactive install there was no `NanoMuck.lnk` in `Start Menu\Programs\NanoMuck`, only the Desktop
shortcut from the Finish page; the packaging phase had seen the same folder with alpha.5 installed. The installer puts its
shortcut in a folder named after the product, `NanoMuck`, and WSLg keeps the shortcuts of the Linux apps of the managed
distribution, which is also named `NanoMuck`, in the same folder. Measured with harmless test shortcuts (target
`notepad.exe`, all removed afterwards): a `NanoMuck.lnk` in `Programs\NanoMuck` **disappeared** within seconds of the
stopped distribution starting, while WSLg rewrote its own two shortcuts; one in `Programs\` itself and one in
`Programs\NanoMuck IDE\` **survived** the same sync. So every tester who has run Runtime setup loses the Start Menu
shortcut the next time the distribution starts. Until a fixed installer ships: start the app from the Desktop shortcut (tick
it on the Finish page) or `%LOCALAPPDATA%\NanoMuck\nanomuck.exe`. The fix (`cb14491`) leaves `startMenuFolder` out,
which puts the shortcut in `Programs\` (the Tauri default). It was not run in a real install.

### 4.2 `uninstall.exe` stays after an uninstall through the installer (Y-F1)

After the owner's uninstall `%LOCALAPPDATA%\NanoMuck` held the two state files and an 82,626-byte `uninstall.exe`
(byte-identical to the uninstaller inside the installer, with no Uninstall key). The owner had run the installer twice (the last
launch of the Downloads copy was at 10:06:13); its "Already installed" page uninstalls with `uninstall.exe _?=<folder>`, which
the NSIS manual (3.2.2) says "stops the uninstaller from copying itself to the temporary directory". The uninstaller then
runs in place, a running program cannot be deleted (measured on a copy of `ping.exe`: delete refused, move allowed), and the
Tauri template deletes it nowhere else (the NSIS manual's own example does, after the wait). Uninstalling from Windows
Settings, Apps starts the plain uninstall string, NSIS runs a copy from `%TEMP%` and the file is deleted (per the manual; not
tested here). Harmless and cosmetic. The fix (`632f055`, `NSIS_HOOK_POSTUNINSTALL`) moves the file to `%TEMP%` and tries
`RMDir`; it compiles, has a source test and was **not** run in a real uninstall. Recommendation: do not put it in beta.1 unless
the candidate is rebuilt anyway and an uninstall can be tested; say in the tester guide to uninstall from Windows Settings,
Apps, and that a leftover `uninstall.exe` can be deleted by hand.

### 4.3 The service writes no log when the shell starts it (F1)

`src-tauri/src/lib.rs` starts `nanomuckd.exe` with standard input, output and error on the null device;
`daemon/nanomuckd/__main__.py` creates `%LOCALAPPDATA%\NanoMuck\logs\nanomuckd.log` only when `sys.stdout` is
`None`, which it is not with null handles. Reproduced with the real executable started that way, and seen on the owner's
install (no `logs` folder). `ALPHA_TESTER_GUIDE.md`, `TROUBLESHOOTING.md`, `ROLLBACK_AND_RECOVERY.md` and
`user-guide/FIRST_RUN.md` say the log exists in the installed app. Job and run logs are unaffected: a failed build stays
debuggable. Options: say in those four documents that the installed app keeps no service log yet, or fix it (Rust: open the log
and pass it as the child's output; or Python: treat a null output like a missing one) with log rotation, which needs a rebuilt
installer.

> **Note of 2026-12-15.** F1 is fixed in the source after 0.5.0-beta.5. The app now tells
> the service to write `%LOCALAPPDATA%\NanoMuck\logs\nanomuckd.log`, at most 5 MB, with the one before it as
> `nanomuckd.log.1` ([LOCAL_TRUST.md](LOCAL_TRUST.md), "The log"). Tested from source only: no installed app has written
> it yet. The four guides named above were changed to say so. The rows of this record about F1 stay as they were measured.

## 5. The owner's own install, use and uninstall (class A)

Inspected read-only at 10:00 (installed and running) and 10:10 (uninstalled); the baseline of the install before the upgrade is
the record of the packaging phase (alpha.5 files, the two state files and their hashes).

| What | Result |
| --- | --- |
| Uninstall key, file version | `DisplayVersion` 0.5.0-beta.1, `InstallLocation` and `UninstallString` under `%LOCALAPPDATA%\NanoMuck`; `nanomuck.exe` file version 0.5.0-beta.1 |
| Files | 15 of 15 installed files equal the files inside the installer; 13 legal texts (NOTICE, LICENSE, source offer, 10 licences) equal their sources in the tip; `uninstall.exe` equals the one inside the installer |
| The old service | the alpha.5 service (PID 18384) was gone; the beta service, started by the new shell at 09:38:25, held port 8765 and answered 0.5.0-beta.1, revision 41c49dc. Inferred from the process list, not watched live |
| The state files | `runtime-setup.json` (`39cd7bac...`) and `runtime-generation.json` (`6ccb8d3d...`) byte-identical to the values recorded before the upgrade: after the install, after the owner's use, after the uninstall |
| The first-chip run the owner made | `pl-3be8f96fffa5`, 2 min 14 s: eleven stages ran (sources and RTL checks "needs review", nine passed), build checks passed with items to review, target precheck not applicable, external acceptance not established; Verilator 5.020, LibreLane 3.0.14, Yosys 0.62, OpenROAD `dcf36133a` recorded, environment "unpinned: default bundle lts-2026.1-candidate"; the GDS checksum in the record equals the file; the layout service reads 31 layers with the process's names. Read back through a copy of the service, GET requests only, over the original path |
| The managed WSL runtime | survived: distribution `NanoMuck` (v2), the owner's pipeline ran through it, and a service copy reads all five readiness parts as ready from the record the upgrade left ("ready") |
| The owner's uninstall | application files, the Uninstall key, the Desktop shortcut and the processes are gone; both state files, the WebView2 profile (`dev.nanomuck.app`), the 11 projects under the owner's test folder and the WSL distribution are untouched; left: `uninstall.exe` (4.2) and the two WSLg shortcuts |
| Closing the window | the shell stops only the launcher of the service, which leaves the service (and a build) running, as the release notes say: terminating only the launcher of a service copy left the service answering. Mechanism test on a copy; not seen with the real window |

Not seen by us: the first seconds after the launch, the layout opened in the owner's window, a restart and reopen in that
window.

## 6. Upgrade safety: a project made with 0.4.0-alpha.5, opened in 0.5.0-beta.1 (classes D and B)

The alpha install had already been replaced, so the alpha binaries could not be copied from the install folder. The alpha.5
daemon was extracted from the alpha.5 installer (the `nanomuckd.exe` in it is the 113,207,910-byte file the packaging phase
measured in the installed alpha) and run from a copy on its own port with an isolated profile. Through its HTTP API, as the alpha
window does, it made the Counter project `alpha-counter` with one Verilator simulation and two LibreLane builds:
`asic-b2a508c070b9` **failed** with the alpha.5 adapter crash ("Internal error in the flow adapter: RuntimeError: coroutine
raised StopIteration", no GDS: what an alpha.5 user got for the Counter) and `asic-7967ff8c0890`, stopped at
`Magic.StreamOut`, succeeded with a real GDS. The beta's service (from the installer) then opened the project.

| Check | Result |
| --- | --- |
| The project opens; every file (909) has the same SHA-256 afterwards; the `.sbproj` is byte-identical | pass. After the user interface also showed a waveform there was one more file, the viewer's compact copy `counter.view.vcd` beside the VCD (the alpha made the same copy) |
| Results lists the simulation and both builds; the crashed one shows the message the alpha recorded | pass (API 31 of 31, packaged UI 22 of 22) |
| Logs and reports of the alpha runs open; the waveform opens; Run review reads all three runs and lists 265 reports of the StreamOut run | pass |
| The alpha GDS opens in the layout viewer: 31 layers with the process's names, 60,855 shapes in the window, the canvas is drawn | pass |
| The RTL to GDS view of a run **with no pipeline manifest** | says what it can and cannot show: the StreamOut build is "Incomplete" ("Partial run ... never judged"); the crashed build is "Failed" with the physical stage failed and seven stages "Not confirmed", never "Passed" |
| The run environment | "Not recorded: it predates toolchain locks ... not assumed to be the current toolchain" for the alpha runs; the beta's own run reads "unpinned: default bundle lts-2026.1-candidate" |
| The project lock | `unpinned`, with the offer "Pin this project to lts-2026.1-candidate". On a **copy**: reading changes nothing; pinning writes `nanomuck.lock.json` and nothing else. There is **no screen** for the lock in this beta; the offer is in the API only |
| Nothing was started by looking | the only POST was `/api/v1/projects/open` |

A side fact (Y-B6): a project copied or moved to another folder shows **no saved runs**, because the records name the folder
they were made in (`load_jobs` in `pipeline.py` accepts only a matching `projectRoot`). Not a regression; portable bundles are
the supported way to move a project.

What this does not show: an upgrade run by us (the owner had done it), a project that was open in the alpha window at the time,
an alpha whose runtime was not yet set up, any template other than the Counter.

## 7. The first-chip journey and the first run on the service copy (class B)

Done with `scripts/smoke-installed-gui.mjs` against the installed build's service on spare ports (8871 to 8875), each on its
own isolated profile:

* **First screen** (a copy of this PC's two state files): title `NanoMuck`, version badge 0.5.0-beta.1, status bar
  "nanomuckd 0.5.0-beta.1 . 41c49dc", no "different builds" warning, no connection-refused or loading screen, no Setup
  banner, the readiness panel lists the five parts with the sentences the service gave, "Ready to build", Diagnostics and repair
  opens read-only ("Nothing to repair"), Settings has an Updates section, no console error, no failed request (14 of 14).
  Settings, Updates in a **browser** says "Updates are made by the NanoMuck desktop app ..."; the wording of the **desktop**
  window for the placeholder key ("This build has no update signing key yet, so it cannot verify an update and does not look
  for one ...", `updates.rs`) was **not seen in a window**.
* **Journey** (17 of 17): Counter created from the start screen, Simulate, waveform (6 signals over 2.66 us), RTL to GDS in
  1 min 2 s with all eleven stages run, three separate outcomes, the tool and process-kit versions shown (Verilator, LibreLane
  v3.0.14, Yosys 0.62, OpenROAD `dcf36133a`, KLayout 0.30.7, Magic 8.3.623, Netgen 1.5.316, sky130A `8afc8346a57f`), the real
  `counter.gds` (339,734 bytes) drawn with 31 layers, zoom works.
* **Reopen** (13 of 13): window closed, service restarted, a new window on the same web profile: the last project reopens, the
  saved run has the same stages, outcomes and GDS SHA-256, and the job list is the same (3 to 3): inspecting started no job.
* **Failure** (API, 24 of 24, the service started with its output on the null device as the shell starts it): the 1 ns
  clock fails timing, the record names the step, quotes LibreLane, offers the clock-period fix, the other outcomes stay
  untouched, the earlier run is marked out of date, and the failure reopens after a restart. One earlier attempt hit F3 (a
  one-off HTTP 400 while the failing build ended); the rerun had none.
* **First run, distribution present** (empty profile): all five parts Ready, no banner; Runtime setup "Installed, Not
  Verified" with a Verify button; Verify (throwaway profile only) records "Verified ... all 10 tools answered" (15 of 15).
* **First run, no distribution** (emulated with `NANOMUCK_WSL_DISTRO`): banner "Blocked: Linux runtime (WSL2)", the PC check
  reads seven facts, "Review plan" shows the exact elevated `wsl.exe` commands, "Install runtime" is offered and was not
  clicked, nothing was written (17 of 17).
* The CDP path of the script was exercised against a Chromium with a DevTools port (14 of 14); the real window was not.

## 8. Putting the alpha back

There is no copy of the alpha install folder: the owner's install replaced it before this verification started. A read-only
copy of the two state files, the facts of the alpha.5 installer (118,326,537 bytes, SHA-256
`bdddde774a7d3cb3ba2351e782cd7719298f05569a23939f216ebc78950c5f35`, still in the main tree's
`src-tauri\target\release\bundle\nsis`) and the steps are in the verification workspace (`backup-install-alpha5\RESTORE.md`).
In short: check the installer's hash against its `.sha256` file, close the app, run it per user (`/S` for silent), check the
Uninstall key and the two state files' hashes. The installers never write or delete the state files, projects, run records or
the WSL distribution. **Installing an older build over a newer one has not been verified.**

## 9. What still needs a clean PC (or the owner)

* Runtime setup from zero: WSL install, the private distribution, tools and PDK download, a restart of Windows and the manual
  resume, a proxy, a full disk, virtualization off. Everything above had the runtime already.
* A PC without WSL, a second Windows user, SmartScreen and Defender on a downloaded unsigned installer (Windows 10 is not
  supported by this beta and was not tried).
* The installed desktop window driven by `scripts/smoke-installed-gui.mjs --mode first-screen --cdp` (Settings, Updates with the
  placeholder key, the Diagnostics tile, the status bar), closing the real app completely and starting it again, a restart and
  reopen in that window.
* The installer itself: the Start Menu result of an install with the defaults and of `/S`, an upgrade over a running window, the
  Windows Settings uninstall route, an older build over a newer one, and the two prepared installer fixes (`632f055`, `cb14491`).

## 10. Reproduce

```powershell
# The installed build's service, from the installer (never installed): 7-Zip extracts it; run it on a spare port with its own profile
& "C:\Program Files\7-Zip\7z.exe" x NanoMuck_0.5.0-beta.1_x64-setup.exe -o<new empty folder> nanomuckd.exe
$env:LOCALAPPDATA = "<temp profile>"; $env:NANOMUCK_SETTINGS_DIR = "<temp profile>\settings"    # this process only
Start-Process <folder>\nanomuckd.exe -ArgumentList '--port','8871' -WindowStyle Hidden

# The user interface checks of the installed build (first screen, journey, reopen, first run)
node scripts/smoke-installed-gui.mjs --mode first-screen --url http://127.0.0.1:8871 --out <dir>
node scripts/smoke-installed-gui.mjs --mode journey --url http://127.0.0.1:8871 --user-data <dir> --project-parent <short folder> --project-name beta-counter --state <state.json> --out <dir>
node scripts/smoke-installed-gui.mjs --mode reopen  --url http://127.0.0.1:8871 --user-data <same dir> --state <state.json> --out <dir>
node scripts/smoke-installed-gui.mjs --mode first-run --url http://127.0.0.1:8872 --verify --out <dir>      # a throwaway profile ONLY: Verify writes runtime-setup.json

# The same checks in the real installed window (when an installer may be run):
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9333"; & "$env:LOCALAPPDATA\NanoMuck\nanomuck.exe"
node scripts/smoke-installed-gui.mjs --mode first-screen --cdp http://127.0.0.1:9333 --expect-version 0.5.0-beta.1 --out <dir>
```

The upgrade checks (an alpha-made project opened in the beta, with a hash of every file before and after, the pin on a copy,
the read of the owner's run) were small scripts in the verification workspace and are described in section 6; the
packaged-service journey including the 1 ns failure is `scripts/verify_rtl_to_gds.py --daemon-exe <exe> --profile <folder>`.
The demo sequence of the final candidate (section 11) is `scripts/smoke-installed-evidence.mjs --daemon-exe <exe> --profile <folder> --project-parent <short folder> --out <dir>`.

Later note: both smoke scripts now drive the redesigned window (top bar, command palette, Setup and health), so they check
builds made from this revision on, not the builds recorded above. To check the evidence script itself against a service from
source, give `--daemon-exe <python> --daemon-arg -m --daemon-arg nanomuckd`; its evidence file says it was not a
packaged build.

Still to check on a real managed runtime (no Nix and no Xschem ran for these changes): Setup and health reports every
installed tool, the LibreLane variables load, the chip planner shows the core's ports of a chip project, and a
schematic's **Xschem preview** draws it after **Run Xschem and render**. From 0.5.0-beta.2 the no-download Nix settings
of the first three are an opt-in, off by default ([section 12](#12-050-beta2-the-offline-nix-reads-are-an-opt-in)).

## 11. What changed since the installer of 41c49dc was tested, and what was retested

Sections 1 to 10 describe the **first** build: installer `e6a2e511…7aa5`, built from `41c49dc`. The candidate for the owner is a
**different build**: installer SHA-256 `9c69ae27995a633b217e579c11579704d038f09abd5f407650822457015c785f`, 52,751,987 bytes, built from
`fb2f85d8c7fe59fe0fd0dda40e1f9139f28f31b9` (three branches merged, 34 commits on `41c49dc`), **NotSigned**. Anything that touched the
service, the window or the installer meant a rebuild, so it was rebuilt and its own results are below and in
[its release review](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.1.md). Everything ran on the **development PC**, on the installer **unpacked with
7-Zip and never installed** (no installer may be run here without the owner's say-so): the packaged service on a spare port with an
isolated `LOCALAPPDATA`, the bundled web interface in headless Chromium, real tools in the managed WSL runtime. That is class B of
section 2: not the desktop window, not a clean machine, not an independent tester.

| Changed since `41c49dc` | Where | In the installer | Retested on the final installer's service |
| --- | --- | --- | --- |
| **Open evidence**: `GET /api/v1/jobs/{id}/evidence`, findings in the run-review answer | `daemon/` (`run_evidence.py` new, `app.py` 16 lines, `run_findings.py` 4) | yes (the service) | 49 pytest of its own; the demo on the extracted service: a real failed build, three places, a restart, nothing started: **65 of 65** |
| Open evidence in the window: header, line highlight, buttons in Problems, Run review and the failed stage | `app/src` (18 files) | yes (the UI is inside both programs) | 31 new vitest (2,227 in all); the Playwright suite (70); the same demo |
| New project form shows one backslash (F2); the Updates sentence no longer says a maintainer promoted a tool set (F4) | `app/src` | yes | vitest; **not looked at in a desktop window** |
| No Start Menu folder of the installer's own (`cb14491`); a running `uninstall.exe` is moved out after an in-place uninstall (`632f055`) | `src-tauri/tauri.conf.json`, `src-tauri/windows/hooks.nsh` | yes | the packaging tests, and `makensis` compiled it in the build; **never run in a real install or uninstall** |
| Licence data: NOTICE, 17 licence texts with their `SOURCES.json`, the finished source offer (no open fields) | `NOTICE`, `THIRD_PARTY/`, installer resources | yes | the smoke script on the extracted tree: 21 installed legal files equal their sources; the release tool's licence gate: 0 findings |
| `examples/inference-mac/README.md` carries the measured Yosys figures | `examples/` | yes (packaged examples) | the document tests |
| Guides, release notes, tester guide, checklist and progress documents, this record | `docs/` | no | the document tests (links, quoted messages, versions) |
| Release folder tool, SBOM scripts, smoke scripts, a fixture pinned byte for byte | `scripts/`, `tests/`, `.gitattributes` | no | 44 + more pytest; a real run: 16 files, hashes verified |

**Unchanged** since the first build: the shell's source (`src-tauri/src`) and the service's project, run-record, readiness, lock and
upgrade code. The first build's results about the shell and about upgrade safety (sections 5 to 8, classes A and D) are therefore
**carried, not repeated**; where this section says a check was re-run, it was.

**Re-run on the final installer, passing** (details, counts and evidence files: [its release review](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.1.md) section 10):
the programs inside the installer against the build output (the service byte for byte; the shell except for Tauri's 3-byte package-type
marker); the packaged smoke (19 of 19, 21 legal files equal); the first screen (14); the Counter journey at API level including the 1 ns
failure, a restart and the reopen (24 of 24); the first-chip journey in the window (17) and the reopen in a new window (13) after a first
attempt that was cut short by one reset connection in the script's own polling client (not repeated; the script now asks again); the
demo sequence (65 of 65); an alpha-made project opened by the final service (30 of 31: the one miss is the file count, 910 against the 909
of the manifest, because the **known** waveform cache `counter.view.vcd` of the earlier UI session is in the folder; the 909 original
files were hashed again and are identical).

**Not re-run**: the owner's installed window, an upgrade run by the installer, the Start Menu result, the uninstall (and the
`uninstall.exe` fix), SmartScreen, a clean machine, a PC without WSL, a second user, runtime setup from zero (section 9 still applies
in full).

## 12. 0.5.0-beta.2: the offline Nix reads are an opt-in

The review of the redesigned window found that views which only read could run code that a downloaded project ships, and
could start Nix downloads or builds with no time limit. 0.5.0-beta.2 fixes the first for good and offers the answer to the
second as a setting that is **off by default**, because it has not been checked on a real managed runtime and could make a
healthy installation report its tools as missing.

| Read | Default (as in 0.5.0-beta.1) | With `NANOMUCK_NIX_OFFLINE_READS=1` |
| --- | --- | --- |
| A tool's version (Setup and health, panels that open) | The bare version command; no time limit of the service's own, except the ten seconds a project tool suite's probe already had. One difference from beta.1: such a suite asks OpenROAD `-version`, its own flag, which the managed wrapper runs as the same command | `NIX_CONFIG` with `substitute = false` and `max-jobs = 0`; two minutes. The native Linux runtime also asks each tool its own version question and treats a failing answer as missing |
| The LibreLane variable catalogue | `nix develop --accept-flake-config --quiet` | `nix develop --offline --max-jobs 0 --no-write-lock-file`; three minutes; a missing environment is said so |
| The chip planner's reading of the core's ports with Yosys | Yosys as a build runs it | The same `NIX_CONFIG`; three minutes; a missing environment is said so |

**In both settings**, a downloaded project's own code does not run in these reads: the catalogue helper runs from a folder
the service creates, a project tool suite's version probe starts in an empty folder, and project values cannot add commands
to the planner's Yosys script. The terminal helpers and the Xschem preview's go-ahead do not depend on the setting either.

**Checked from source only (class S):** the commands of both settings and the isolation, with test doubles
(`tests/daemon/test_read_only_checks.py`, `tests/daemon/test_read_only_views.py`,
`tests/daemon/test_project_code_isolation.py`), and the catalogue script and the version wrapper of both settings run once
by Git Bash with a stand-in for Nix. **Nothing ran on a real managed runtime in either setting**: no Nix, WSL tool or
Xschem was started, because the owner has not allowed it in the managed distribution.

**How to try the opt-in:** set the user environment variable (`setx NANOMUCK_NIX_OFFLINE_READS 1`), sign out of Windows
and in again so the app and its background service start with it, then go through the four checks above. To go back, delete
the variable and sign out and in again. Runtime setup run with this version also keeps both tool environments from Nix
garbage collection in either setting; that step has not run on a real runtime either.

## 13. 0.5.0-beta.2: what was verified on its installer, and what was not

Written 2026-11-30 by the cut of 0.5.0-beta.2. Nothing was pushed, tagged, signed, published or installed.

* **Installer:** `NanoMuck_0.5.0-beta.2_x64-setup.exe`, 53,310,921 bytes, SHA-256
  `628bf68d5e9f5a89293a531e8e62224e036ec3b571a3adf2561d01892f8049a3`, built from `144b1e6` (clean tree of
  `release/windows-beta`, `scripts/build-windows.ps1 -Release`, offline). **Not signed** (`NotSigned` on the installer,
  both programs and the uninstaller).
* **This record and the release review were committed after the build.** Only `docs/` differs between `144b1e6` and the
  commit that holds them.
* **Corrected on 2026-11-30**, after a second automated pass over the candidate (another agent on the same PC, not an
  independent tester): N-09 no longer claims the window-close and zoom commands, which had no recorded check; N-13 and
  N-14 record two searches made afterwards, N-25 is new, and the list owed to a real runtime has the terminal and one
  Step Inspector command. **N-14 found the developer's personal data in the packaged files: a blocker for giving this
  build to anyone else** ([the review, section 2](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.2.md#blocker-personal-data-in-the-package)).
  The installer is unchanged.
* **Machine-readable record:** [evidence/packaged-retest-0.5.0-beta.2.json](evidence/packaged-retest-0.5.0-beta.2.json)
  (the checks that ran, with their classes, what was not verified, and the SHA-256 of the raw files, which stay outside
  the repository). The go or no-go, the install command and the demo are in
  [the release review](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.2.md).
* **Everything ran on the development PC** (Windows 11 Home Single Language, build 26300), with
  `NANOMUCK_WSL_DISTRO` set to a distribution that does not exist, private profile folders and spare ports. **No
  installer or uninstaller was run, the desktop app was not started, and the managed Linux environment was not used: no
  Nix, no simulator and no build tool ran** (the one layout library used was the KLayout package inside the service, for
  the microfabrication exports of the smoke test). Nothing ran on a clean machine, and nothing was tested by an
  independent tester.

| Class | What it is |
| --- | --- |
| **S** | From source: the worktree at `144b1e6` |
| **P** | The packaged programs inspected as files after unpacking the installer with 7-Zip. Nothing is run |
| **B** | The installer unpacked with 7-Zip, never installed: its service on a spare port with a private profile and the packaged interface in headless Chromium. **No managed runtime and none of its tools**, unlike class B of section 2 |
| **R** | The release tool |

| Id | Check | Result | Class |
| --- | --- | --- | --- |
| N-01 | Gates on `144b1e6`: `ruff check daemon tests scripts` clean; `pytest tests` 2,764 passed, 101 skipped, 0 failed; TypeScript clean; themes current; vitest 235 files, 3,642 passed; `vite build` with revision `144b1e6`, not `-dirty` | **PASS** | S |
| N-02 | Playwright, whole suite, serial: 163 passed, 7 skipped by the specs (five need an EDA runtime or a verified distribution, one makes screenshots, one is a known failure: a waveform tile under 160 px high is clipped), 0 failed. A stand-in service that runs no tool stands for a ready runtime | **PASS** | S |
| N-03 | `cargo check` and `cargo test --release`, offline and locked: 41 passed, 1 ignored | **PASS** | S |
| N-04 | Release build from the clean commit, offline: exit 0; manifest `revision` `144b1e6`, `releaseMode` true, `NotSigned`; no updater files; the tree stayed clean | **PASS** | S |
| N-05 | The installer unpacked (31 files): `nanomuckd.exe` byte for byte the build output; `nanomuck.exe` differs from it in 3 bytes, Tauri's package-type marker (`UNK` to `NSS`); the installer, both programs, the uninstaller and the plug-ins are `NotSigned` | **PASS** | P |
| N-06 | Packaged-service smoke, 20 of 20, with `scripts/smoke-installed.ps1` (`-ExpectVersion 0.5.0-beta.2 -ExpectRevision 144b1e6 -InstallDir`): 64 ok lines: version and revision, bundled interface, 22 templates, target assets and process nodes, microfabrication device and coupon exports, readiness *blocked* without a runtime, toolchain manifest, inference lab, project lock, foreign Origin and non-loopback Host refused, 21 installed legal files equal their sources; state only under the temporary profile | **PASS** | B |
| N-07 | First screen of the packaged interface (`scripts/smoke-installed-gui.mjs --mode first-screen`): 15 pass, 2 notes: title, status bar `nanomuckd 0.5.0-beta.2 · 144b1e6`, the window's own readiness request reports that revision, no "different builds" warning, the *Blocked* banner (expected here), Runtime setup, readiness (the same five parts as the service says), Diagnostics and Updates read only, no console error, no failed request | **PASS** | B |
| N-08 | Packaged contents: every project module and data file from the release worktree; 586 data files equal their tracked sources; all templates and targets complete; no project test, fixture or browser-test stand-in (the shuttle templates' own test folders are product content); runtime scripts without carriage returns; the 95 packaged evidence files of the PWM example match (`scripts/check-packaged-evidence.py`) | **PASS** | P |
| N-09 | The interface copies: the service's equals a rebuild of the commit without Tauri's variables (119 files), the window's (`app/dist`, built by Tauri) equals a rebuild with `TAURI_ENV_PLATFORM=windows`; both carry `144b1e6` and no source map; the shell holds `ipc: http://ipc.localhost` in its content security policy and the file names of the window's copy | **PASS** | P |
| N-10 | First screen of the window's copy of the interface, served by the service from source on a spare port: 15 pass, 2 notes | **PASS** | S |
| N-11 | The 156 npm packages the build used equal `package-lock.json`; the four SBOM component lists equal 0.5.0-beta.1's | **PASS** | S, R |
| N-12 | Release folder (`make-release-assets.ps1`): COMPLETE, 16 files, licence gate 0 findings (29 warnings), readiness audit passed; 15 of 15 hashes of `SHA256SUMS.txt` verified | **PASS** | R |
| N-13 | **Made after the retest.** The shell holds the window-close and zoom commands: `plugin:window\|destroy` and `plugin:webview\|set_webview_zoom` occur once each in the build output and in the unpacked program, and not in the unpacked shell of 0.5.0-beta.1 (a byte search, `shell-commands.json`; it does not show that the window closes or zooms) | **PASS** | P |
| N-14 | **Made after the retest.** No personal data of the developer in what would be handed out: a byte search of the unpacked installer, every file and Python module of the service, the release folder (archives member by member) and the window's built interface for the account name, the local project path and the e-mail address (`personal-data-scan.json`). **Found:** `examples/pwm-analog-chip/layout/combined/core-em-native.log`, `density.log` and `fullchip-pvt.json` inside the service and the source archive; `docs/CLAUDE_HANDOFF.md` in the source archive. Nothing else matched. 0.5.0-beta.1 has the same (`personal-data-scan-beta1.json`) | **FAIL** | P |
| N-20 | Installing this installer, upgrading over 0.5.0-beta.1 (settings, projects, run records, window layout), uninstalling, the silent `/S` install | **NOT RUN** | - |
| N-21 | Anything in the desktop (WebView2) window: opening it, closing it with and without unsaved text, the content-security-policy fix, zoom, tab dragging, Pop out, picture export, display scaling, the waveform viewer | **NOT RUN** | - |
| N-22 | Anything with real tools or the managed runtime (the list below), the changed terminal and Step Inspector commands included: they have not run on Linux for this build (the source test starts the terminal bridge on Windows, where it stops for lack of `fcntl`) | **NOT RUN** | - |
| N-23 | A clean machine, a PC without WSL, runtime setup from zero, a second user, a proxy, a full disk, SmartScreen and Defender | **NOT RUN** | - |
| N-24 | Code signing, hosted CI, independent testers, `npm audit` (it needs the network) | **NOT RUN** | - |
| N-25 | Waveform viewer timings on this build: the recorded measurement ([evidence/wave-perf-2026-11-30.json](evidence/wave-perf-2026-11-30.json)) is of the earlier commit `92c5735`, and the viewer changed afterwards | **NOT RUN** | - |

**Owed to a real managed runtime** (nothing may run in the owner's environment until they say so; this is the list the
first supervised session goes through):

1. **Setup and health** finds every tool and the process kit (leave `NANOMUCK_NIX_OFFLINE_READS` unset).
2. A Verilator simulation of the Counter, and its waveform in the new viewer.
3. **RTL to GDS** of the Counter, the layout in the viewer, then the 1 ns failure and **Open evidence**.
4. The LibreLane variables load.
5. The chip planner shows the core's ports of a chip project.
6. A schematic's **Xschem preview** draws it after **Run Xschem and render**.
7. A terminal opens (command palette, *New terminal*), its first lines name the project's folder, and `sb-help` and
   `sb-ps` answer. The security fix changed how it starts: Python with `-I`, the project's tools folder last in `PATH`.
8. One Step Inspector command runs: on the Counter build of item 3, **Inspect steps**, **Prepare debug path** (under
   **Exact LibreLane command**), select a step that recorded a command, and **Run in terminal** next to the **eject**
   command. It writes `eject-run.sh` in that step's folder with no Python error (the command now sets
   `PYTHONSAFEPATH=1`).
9. Runtime setup (or its repair) keeps both tool environments from Nix garbage collection.
10. Only then, if wanted: items 1, 4 and 5 again with the opt-in of section 12.

**Found by this retest.** No check of the retest itself failed. The search made afterwards (N-14) found the developer's
personal data, which is older than this release: neither the installer, the release folder nor the source archive goes to
anyone else until the owner has decided how to remove it, or to accept it. One more thing to know: the interface inside
the window and the one the service serves are two builds of one source for different browser targets
(`app/vite.config.ts`, unchanged since the alpha), so a browser check of the service is not a check of the window's copy.
N-10 renders the window's copy once; WebView2 has not.

**How it was run** (scripts and raw files in the build workspace, `C:\sbw\beta2`): `build.ps1` (the build),
`r1-extract.ps1`, `run-packaged-smoke.ps1` (this candidate's copy of the beta.1 wrapper), `r3-first-screen.ps1`,
`ui-variants.sh` with `package_check.py` and `deps_check.py`, `r5-window-ui.ps1`, `a1-release-assets.ps1`; afterwards,
for N-13 and N-14, `shell_commands.py` and `personal_data_scan.py` (read only; beta.1's installer was unpacked with
7-Zip into a new folder for both). The gates N-01 to N-03 were run by the step that prepared the build commit. The
commands a reviewer can repeat are in
[the release review, section 10.5](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.2.md#105-reproduce-the-unpacked-installer-checks).

## 14. 0.5.0-beta.3: what was verified on its installer, and what was not

Written 2026-11-30 by the cut of 0.5.0-beta.3. Nothing was pushed, tagged, signed, published or installed.

* **Installer:** `NanoMuck_0.5.0-beta.3_x64-setup.exe`, 53,326,796 bytes, SHA-256
  `4b3269a694f550521472c5feec648246d3e28a966ddccb7516774184534f4376`, built from `3ca639a` (clean tree of
  `release/windows-beta`, `scripts/build-windows.ps1 -Release`, offline). **Not signed** (`NotSigned` on the installer,
  both programs and the uninstaller).
* **This record and the release review were committed after the build.** Only `docs/` differs between `3ca639a` and the
  commit that holds them.
* **Machine-readable record:** [evidence/packaged-retest-0.5.0-beta.3.json](evidence/packaged-retest-0.5.0-beta.3.json)
  (the checks that ran, with their classes, what was not verified, and the SHA-256 of the raw files, which stay outside
  the repository). The go or no-go, the install command and the demo are in
  [the release review](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.3.md).
* **Everything ran on the development PC** (Windows 11 Home Single Language, build 26300), with
  `NANOMUCK_WSL_DISTRO` set to a distribution that does not exist, private profile folders and ports 8960 to 8999.
  **No installer or uninstaller was run, the desktop app was not started, and nothing ran in a Linux distribution: no
  Nix, no simulator and no build tool** (the one layout library used was the KLayout package inside the service, for the
  microfabrication exports of the smoke test). Nothing ran on a clean machine, and nothing was tested by an independent
  tester.

| Class | What it is |
| --- | --- |
| **S** | From source: the worktree at `3ca639a` |
| **P** | The packaged programs inspected as files after unpacking the installer with 7-Zip. Nothing is run |
| **B** | The installer unpacked with 7-Zip, never installed: its service on a spare port with a private profile and the packaged interface in headless Chromium. **No managed runtime and none of its tools** |
| **R** | The release tool and read-only checks of what it wrote |

| Id | Check | Result | Class |
| --- | --- | --- | --- |
| V-01 | Gates on `3ca639a`: `ruff check daemon tests scripts` clean; `pytest tests` 2,836 passed, 101 skipped, 0 failed; TypeScript clean; themes current; vitest 236 files, 3,650 passed; `vite build` with revision `3ca639a`, not `-dirty` | **PASS** | S |
| V-02 | Playwright, whole suite, serial: 163 passed, 7 skipped by the specs (five need an EDA runtime or a verified distribution, one makes screenshots, one is a known failure: the clipped short waveform panel), 0 failed. A stand-in service that runs no tool stands for a ready runtime | **PASS** | S |
| V-03 | `cargo check` and `cargo test --release`, offline and locked: 41 passed, 1 ignored | **PASS** | S |
| V-04 | Release build from the clean commit, offline: exit 0; manifest `revision` `3ca639a`, `releaseMode` true, `NotSigned`; no updater files; the tree stayed clean | **PASS** | S |
| V-05 | The installer unpacked (31 files, the same names as 0.5.0-beta.2): `nanomuckd.exe` byte for byte the build output; `nanomuck.exe` differs from it in 3 bytes, Tauri's package-type marker (`UNK` to `NSS`); the installer, both programs, the uninstaller and the plug-ins are `NotSigned` | **PASS** | P |
| V-06 | Packaged-service smoke, 20 of 20, with `scripts/smoke-installed.ps1` (`-ExpectVersion 0.5.0-beta.3 -ExpectRevision 3ca639a -InstallDir`): 64 ok lines: version and revision, bundled interface, 22 templates, target assets and process nodes, microfabrication device and coupon exports, readiness *blocked* without a runtime, toolchain manifest, inference lab, project lock, foreign Origin and non-loopback Host refused, 21 installed legal files equal their sources; state only under the temporary profile | **PASS** | B |
| V-07 | First screen of the packaged interface (`scripts/smoke-installed-gui.mjs --mode first-screen`): 15 pass, 2 notes: title, status bar `nanomuckd 0.5.0-beta.3 · 3ca639a`, the window's own readiness request reports that revision, no "different builds" warning, the *Blocked* banner (expected here), Runtime setup, readiness (the same five parts as the service says), Diagnostics and Updates read only, no console error, no failed request. A preload recorded the browser's requests: all went to the private port | **PASS** | B |
| V-08 | Packaged contents, 21 of 21: every project module and data file from the release worktree; 586 data files equal their tracked sources; all templates and targets complete; no project test, fixture or browser-test stand-in (the shuttle templates' own test folders are product content); runtime scripts without carriage returns; the 95 packaged evidence files of the PWM example match (`scripts/check-packaged-evidence.py`) | **PASS** | P |
| V-09 | The interface copies: the service's equals a rebuild of the commit without Tauri's variables (119 files), the window's equals a rebuild with `TAURI_ENV_PLATFORM=windows`; both carry `3ca639a` and no source map; the shell holds `ipc: http://ipc.localhost` in its content security policy, the version and the file names of the window's copy | **PASS** | P |
| V-10 | First screen of the window's copy of the interface, served by the service from source on a spare port: 15 pass, 2 notes; all browser requests to the private port | **PASS** | S |
| V-11 | The 156 npm packages the build used equal `package-lock.json`; the four SBOM component lists equal 0.5.0-beta.2's | **PASS** | S, R |
| V-12 | Release folder (`make-release-assets.ps1`): COMPLETE, 16 files, licence gate 0 findings (29 warnings), readiness audit passed; 15 of 15 hashes of `SHA256SUMS.txt` verified twice; installer copy equal to the build output; release notes and tester guide equal to the build commit | **PASS** | R |
| V-13 | The shell holds the window-close and zoom commands: `plugin:window\|destroy` and `plugin:webview\|set_webview_zoom` occur once each in the build output and in the unpacked program (a byte search; it does not show that the window closes or zooms) | **PASS** | P |
| V-14 | No personal data of the developer in what would be handed out: a byte search of the unpacked installer, every file and Python module of the service, the release folder (archives member by member) and the window's built interface for the account name, the local project path and the e-mail address. **Found:** `examples/pwm-analog-chip/layout/combined/core-em-native.log`, `density.log` and `fullchip-pvt.json` inside the service and the source archive; `docs/CLAUDE_HANDOFF.md` in the source archive. Nothing else matched. The same files and counts as 0.5.0-beta.2 | **FAIL** | P |
| V-15 | A copied project on the unpacked service, with saved run records written as fixtures (as `tests/daemon/test_earlier_runs.py` writes them), no tool: 12 of 12: the runs count in their own folder; a copy lists them as earlier runs naming the original, lists no job of its own, counts nothing in the Overview, serves a listed file as data and refuses an unlisted one; a re-check from the copy is refused and the original is unchanged; the copy's saved runs are not written; a second folder reusing the ids lists and serves its own | **PASS** | B |
| V-16 | The source archive's comment is the build commit, and its 2,151 files equal the commit's files (line endings aside), none missing or extra | **PASS** | R |
| V-17 | A search of the lines added from `144b1e6` to `3ca639a` for key, token or password literals found none | **PASS** | S |
| V-20 | Installing this installer, upgrading over 0.5.0-beta.2 (settings, projects, run records, window layout), uninstalling, the silent `/S` install | **NOT RUN** | - |
| V-21 | Anything in the desktop (WebView2) window: opening it, closing it with and without unsaved text, zoom, tab dragging, Pop out, picture export, display scaling, the waveform viewer, the earlier-runs section | **NOT RUN** | - |
| V-22 | Anything with real tools or the managed runtime (the list below), a hardened-block build and chip assembly with the new rule included | **NOT RUN** | - |
| V-23 | The earlier-runs section clicked in the packaged interface (no browser test of the suite opens it), and a project or records written by 0.5.0-beta.2 opened by this service | **NOT RUN** | - |
| V-24 | A clean machine, a PC without WSL, runtime setup from zero, a second user, a proxy, a full disk, SmartScreen and Defender | **NOT RUN** | - |
| V-25 | Code signing, hosted CI, independent testers, `npm audit` (it needs the network) | **NOT RUN** | - |
| V-26 | Waveform viewer timings on this build | **NOT RUN** | - |

**Owed to a real managed runtime** (nothing ran there in this cut). The list of [section 13](#13-050-beta2-what-was-verified-on-its-installer-and-what-was-not)
still applies in full: none of its items has a recorded check. 0.5.0-beta.3 adds:

11. A hardened-block build, then the top build in the same folder: it assembles as before. In a copy of the project the
    top build says the block has not been built until **Build block …** has run there.
12. A copy of a project with real builds: its runs are listed under **Earlier runs from another folder**, their reports,
    layout and waveform open, **Run RTL to GDS** in the copy counts there, and the original is unchanged.

**Found by this retest.** No check failed except the search for personal data (V-14), whose result is the same as for
0.5.0-beta.2: neither the installer, the release folder nor the source archive goes to anyone else until the owner has
decided how to remove it, or to accept it.

**Found afterwards**, by a second automated pass (another agent on the same PC, not an independent tester;
[review, section 10.6](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.3.md#106-a-second-automated-pass-after-this-review-was-written)): it opened
files of earlier runs in the packaged interface in headless Chromium (part of V-23), and found three low-severity
problems, listed in [section 5 of the review](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.3.md#5-known-limitations): the netlist view of an
earlier run asks for controls that are not there; **Latest gate schematic** still takes a netlist from a run folder with
no run record; a JSON file in the editor raises errors in the browser console. No row of the table above was changed, and
the installer is unchanged.

**How it was run** (scripts and raw files in the build workspace, `C:\sbw\beta3`): `build.ps1` (the build),
`r1-extract.ps1`, `run-packaged-smoke.ps1` (this candidate's copy of the wrapper), `r3-first-screen.ps1` with
`browser-ports.cjs` and a Node preload that refuses the installed app's port, `ui-variants.sh` with `package_check.py`,
`deps_check.py` and `shell_commands.py`, `r5-window-ui.ps1`, `moved_folder_check.py`, `a1-release-assets.ps1`,
`release_folder_check.py`, `personal_data_scan.py` and `diff_scan.py`. The gates V-01 to V-03 were run by the step that
prepared the build commit. The commands a reviewer can repeat are in
[the release review, section 10.5](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.3.md#105-reproduce-the-unpacked-installer-checks).
