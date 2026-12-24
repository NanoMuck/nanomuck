# Rollback and recovery

Date 2026-11-24, version updated and read again against the source 2026-12-15. Source: version 0.5.0-rc.1. Checklist item QUAL-2 of the
[LTS release checklist](LTS_RELEASE_CHECKLIST.md). Troubleshooting for a failure in progress is in
[TROUBLESHOOTING.md](TROUBLESHOOTING.md); the rules for projects are in
[PROJECT_FORMAT_AND_UPGRADE_POLICY.md](PROJECT_FORMAT_AND_UPGRADE_POLICY.md).

> **Status.** Written from the source, the installer scripts and the project's own records (evidence class
> S). **Nothing here was run on a clean machine** (class C), nothing is signed, and the update system
> (UPD-1 to UPD-4, TC-3, TC-4) is **not in any release**: today an update is a new installer you run by hand,
> and no release has a way to roll the toolchain back. Where a step has not been tried, it says *not yet
> verified*. The repair plan and the redacted diagnostics bundle (checklist item INS-8, tested from source) are
> described in [TROUBLESHOOTING_TOOLS.md](user-guide/TROUBLESHOOTING_TOOLS.md), not here. After a restart of Windows that
> setup asked for, open NanoMuck again: Runtime Setup is then shown, and going on stays your click on **Resume setup**.

## 1. In short

* **Your projects and their recorded runs are not touched** by installing, upgrading or uninstalling the
  app. They are ordinary folders on your disk.
* **The managed Linux environment** (the `NanoMuck` WSL2 distribution with the tools and the PDK) is not
  touched by the app's installer or uninstaller either. It has its own life.
* **Rolling the app back** means uninstalling it and running the older installer, which you must have kept.
  No release has an updater and there is no "go back" button.
* **Rolling the toolchain back** has no way in any release. If a rebuilt toolchain no longer matches a project's
  lock, the run is refused with the exact versions on both sides, and nothing is changed behind your back.
* **Back up before you change anything**: section 5 lists what and where.

## 2. What can be rolled back today

| Thing | Rolled back today? | How | Limits |
| --- | --- | --- | --- |
| The app and its background service (they are one release pair) | Yes, by hand | Uninstall, then run the older installer | You need the older installer and its checksum file: keep both when you upgrade. That an installer accepts being run over a *newer* installation is *not yet verified* |
| Your projects, run history, results | Not affected | nothing to undo | Section 7 |
| The project format | Not affected today | the only format is version 1 | Version 0.5.0-rc.5 and before do not know the ending `.nanomuck`: rename the project file to `.sbproj`, the content is the same. If the project uses a setting that the older version does not know (own blocks in a chip, a time or a range in a Monte Carlo measurement, a DC sweep that ends below zero), the older version refuses it and names the place: take the setting out there, or keep a copy of the project from before the update. A project written by a newer format cannot be opened by an older app ([policy](PROJECT_FORMAT_AND_UPGRADE_POLICY.md#3-the-project-file-and-its-versions)) |
| The toolchain lock | Not affected today | the lock format is 1 | A lock written by a newer NanoMuck is refused by an older one ([policy](PROJECT_FORMAT_AND_UPGRADE_POLICY.md#4-the-toolchain-lock)). An app older than the lock feature (0.4.0-alpha.4 or before) does not know the file at all and does not check it |
| The toolchain (Linux tools and PDK) | **No way in any release** | **Repair / verify** runs setup again (section 6), with today's versions; a copy of the whole distribution that **you** made is the only complete restore | Older tool versions cannot be selected: switching and restoring bundles is TC-3 and TC-4. The setup script pins some things and not others ([SUPPORT_MATRIX.md](SUPPORT_MATRIX.md#5-the-pinned-toolchain-and-the-pdks)) |
| Settings (tool bindings, setup record) | Yes, from your own copy | Section 5 | They share a folder with the installed app |
| A running build | No | | Closing the window does not stop it; an install or uninstall stops it |

## 3. Before you upgrade, reinstall or roll back

1. **Let builds finish and save native edits.** Closing the window leaves the background service, and any build
   it is running, alive. The installer and the uninstaller ask before they stop it: "A build or simulation that
   is running will stop; results already saved in your projects are kept." (`src-tauri/windows/hooks.nsh:62`).
   Before that, both ask to close an open window: "NanoMuck is open. Save your files and close its window,
   then choose Retry." (`src-tauri/windows/hooks.nsh:36`). The installers and uninstallers of the 0.5.0 betas
   and earlier do not ask you to save, so save your files first.
   Unsaved edits in an embedded native tool cannot be recovered.
2. **Write down what you run.** The status bar shows the version and the build revision of the background service;
   **Help, About NanoMuck & tool versions** shows the build revision of the window too (a build from uncommitted
   sources ends in `-dirty`).
3. **Keep the installer you are running** and the `SHA256SUMS.txt` and manifest from its release. Without them
   there is nothing to go back to.
4. **Back up** (section 5). In particular copy `%LOCALAPPDATA%\NanoMuck\` (settings share the install folder).
5. **Do not tick "Delete the application data"** in the uninstaller unless you mean it: it is unticked by default,
   and it deletes your work in the Learn course (your chips and your progress) and the IDE's own preferences
   (projects folder, theme, recent project, saved layouts).
6. **Do not unregister the WSL distribution** as part of this. It holds the tools and the PDK, and potentially
   Linux-side designs ([ALPHA_TESTER_GUIDE.md](ALPHA_TESTER_GUIDE.md)).

## 4. Rolling the app back

**Back to 0.5.0-rc.4 or older:** the program was called Wafersmith in 0.5.0-rc.4, and SiliconBench before. Its installer is
`Wafersmith_<version>_x64-setup.exe` or `SiliconBench_<version>_x64-setup.exe`, and it installs beside NanoMuck, not over it.
Close NanoMuck and restart the computer (only one of them can run at a time, and the background service can keep running
after the window closes). Then start the old program, or install it again. It does not find a Linux environment that
NanoMuck made. Runs made with NanoMuck are in `.wafersmith`: Wafersmith shows them, SiliconBench does not. The steps below
are for two versions of NanoMuck.

1. Do section 3.
2. Check the older installer: `Get-FileHash .\NanoMuck_<version>_x64-setup.exe -Algorithm SHA256`, and compare
   the result with the line in that release's `SHA256SUMS.txt`. The installers are **not code-signed**, so a
   matching hash shows only that the file is the one the list was made for, not who made it. Never turn off Windows
   security to run it.
3. Uninstall: **Windows Settings, Apps, NanoMuck**. This removes the Windows application only; projects, their
   `.wafersmith` history, the Linux environment (`NanoMuck`, `Wafersmith` or `SiliconBench`), the PDKs and the tools stay
   ([RELEASE_NOTES.md](RELEASE_NOTES.md)).
4. Run the older installer. It installs per user, without administrator approval.
5. Open NanoMuck, then search (Ctrl+Shift+P) for **Setup readiness**. The **app** part says whether the window
   and the background service are the same build ([FIRST_RUN.md](user-guide/FIRST_RUN.md#the-app)). Then
   open a project and run the Counter once.
6. If a run is refused because the project records other tool versions, read the message: it names the exact versions on both
   sides. 0.5.0-rc.1 shows the choices in a dialog when you start an ASIC build; the betas only show the text
   ([TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md#6-a-refused-run)).

Not yet verified: that step 4 works without step 3 (an installer run over a newer one), and a rollback on a PC
with real projects. The only recorded install-and-uninstall evidence is a hosted CI runner for 0.4.0-alpha.4
([ALPHA_COMPLETION_STATUS.md](ALPHA_COMPLETION_STATUS.md)).

### If an upgrade fails

An upgrade replaces the program files and nothing else, so a failed one does not change your projects, their recorded
runs, the setup record or the Linux environment.

1. Follow [An upgrade did not finish](TROUBLESHOOTING.md#t-54-an-upgrade-did-not-finish): close NanoMuck, run the
   **same** installer again, and restart Windows before a third try.
2. If the new version still does not start, go back to the older one with the steps above. You need the older
   installer, which you kept in section 3.
3. Do not delete `%LOCALAPPDATA%\NanoMuck` and do not unregister the Linux environment to repair an upgrade.

*Not yet verified*: no upgrade was interrupted on purpose, and nothing undoes a failed upgrade by itself (UPD-4).

### What a rollback can hide

* Runs of a kind the older release does not know are not listed (their files remain), and a record it cannot
  read is skipped without a message.
* A project pinned by a newer app is not checked by an app that predates the lock.
* An older app has older PC-check and readiness rules.
* The 0.5.0 betas and the alphas do not ask **Run code from this project?** They run a project's code without a question.
  They also have no dialog for a refused run and no log file of the service.
  The answers you gave stay in `%LOCALAPPDATA%\NanoMuck\project-trust` and count again after the next upgrade.
  Answers given in SiliconBench are in the folder of that program and do not count in NanoMuck.

## 5. What to back up, and where

| What | Where | Why |
| --- | --- | --- |
| Your projects, with their `.wafersmith` folders | the folders you chose. 0.5.0-rc.1 fills in `NanoMuck` in your home folder, for example `C:\Users\<you>\NanoMuck`. This is not the folder of the app in the next row | The designs, the recorded runs and results. Restore to the **same path**: recorded runs count only in the folder they were made in |
| The app's own data | `%LOCALAPPDATA%\NanoMuck\` | Holds the setup record `runtime-setup.json`, the local tool bindings under `tool-bindings\`, your answers about trust under `project-trust\` (they count only for the same folder on the same disk), the log of the background service under `logs\`, and the installed program. `NANOMUCK_SETTINGS_DIR` moves the bindings and the answers elsewhere |
| The Linux disk of the managed distribution | the folder you gave Runtime Setup; `runtime-setup.json` records it as `installLocation` | The tools, the Nix store and the PDK. About 17.6 GB on the developer PC ([FIRST_RUN.md](user-guide/FIRST_RUN.md#how-much-disk-space-is-enough)) |
| `%UserProfile%\.wslconfig` | the Windows profile folder | Only if you set the memory limit there |
| The installer, its `SHA256SUMS.txt` and its manifest, for every release you may want back | wherever you keep downloads | The only way to roll the app back |
| Your work in the Learn course, and the IDE preferences (projects folder, theme, recent project, saved layouts) | `%LOCALAPPDATA%\dev.nanomuck.app`, the data folder of the window; the uninstaller's "Delete the application data" box deletes it | Your chips from the course are nowhere else. **Export my work** in the course saves them as one file. The preferences can be set again |

**Where the Linux disk is.** Runtime Setup fills in `%LOCALAPPDATA%\NanoMuck-Linux`
(`daemon/nanomuckd/readiness.py:1019`), or `C:\NanoMuck\wsl` when that path would be too long
(`daemon/nanomuckd/readiness.py:1021`), or `NanoMuck\wsl` on a drive with more room. All of them are outside the
folder the app installs into. **The 0.5.0 betas, when the program was called SiliconBench, suggested
`%LOCALAPPDATA%\SiliconBench\wsl`, which is inside the folder of that program**, and an environment that exists stays where
it is. Look at the line `installLocation` in `%LOCALAPPDATA%\SiliconBench\runtime-setup.json`. If your Linux
disk is inside the install folder, never delete that folder: whether uninstalling the app leaves the disk there
untouched has **not been verified**. The CI uninstall check looks at the daemon file and a project folder only
(`.github/workflows/windows-installer.yml`).

A copy of the whole distribution is the only complete way back for the toolchain. WSL can write one with
`wsl.exe --export` and read one with `wsl.exe --import`; they are standard WSL commands and are **not exercised by
this project's tests** (*not yet verified*). Restoring under the name the app looks for (`NanoMuck`; if there is none,
`SiliconBench`; or the name in `NANOMUCK_WSL_DISTRO`) first needs the damaged distribution to be gone, which is a destructive step:
do it only with a backup you have checked, and never as routine cleanup. If you only want to look at a backup,
import it under another name.

## 6. When the Linux environment is wrong

Work down this list. Steps 1 and 2 only look. Steps 3 to 5 change something, each after your click.

1. **Read the readiness panel** (search (Ctrl+Shift+P) for **Setup readiness**). It checks five parts by asking each one now, and tells
   you which is the first to fix ([FIRST_RUN.md](user-guide/FIRST_RUN.md)). A part that says *Not checked* means a
   check timed out or failed, not that the part is fine.
2. **Check again** (a part's button) looks only. If every tool answers, it records *ready* in the setup record.
3. **Resume setup** (in Runtime Setup) is for a setup that was interrupted or needs a restart: finished steps are
   not repeated destructively ([RUNTIME_SETUP.md](user-guide/RUNTIME_SETUP.md)).
4. **Repair the runtime** opens the repair plan: what is wrong, and what fixes it. Four of its fixes run from there after
   you confirm them; the others say what you do ([TROUBLESHOOTING_TOOLS.md](user-guide/TROUBLESHOOTING_TOOLS.md#repair)).
5. **Repair / verify** in Runtime Setup runs the setup script again. The button is called **Repair (re-run setup)** while
   Runtime Setup says *Installed, not verified*, and **Resume setup** after a setup that failed. It needs the network and
   takes minutes ([FIRST_RUN.md](user-guide/FIRST_RUN.md#what-each-button-does)).

What running setup again **does**: installs again what the setup script installs, adds the protections for
large builds that an older installation lacks (out-of-memory policy, extra swap), and verifies the tools.

What it **does not** do:

* It does not remove, move or unregister a WSL distribution, and it does not touch your projects or recorded runs.
* It does not restore an older toolchain. It installs what the script pins **now**, and some parts are not
  pinned: the Nix installer is fetched live and apt packages are not pinned (audit item INS-6). Rebuilding on another
  day can therefore give a different Verilator, and a project locked to the old version is then refused
  (`pinned-mismatch`) until you supply that version yourself. Setup warns when it installed another Verilator than
  5.020, the one this release was checked with.
* It does not turn hardware virtualization on, repair Windows features, free disk space or fix a network or proxy.
* It does not rescue a run that was killed for lack of memory; start it again after fixing the cause
  ([TROUBLESHOOTING.md](TROUBLESHOOTING.md)).
* It does not repair a damaged project file or a damaged lock; the app never edits a lock it cannot read.

**Built, and described elsewhere:** an idempotent repair with a visible plan and a redacted local diagnostics
bundle ([TROUBLESHOOTING_TOOLS.md](user-guide/TROUBLESHOOTING_TOOLS.md)); checklist item INS-8 (section A of the
[checklist](LTS_RELEASE_CHECKLIST.md#a-install-and-recovery)). After a restart of Windows, Runtime Setup is shown once
when you open NanoMuck. **Not built:** setup that goes on without a click.

## 7. Project and run safety

What the source guarantees (evidence class S):

* **Opening never rewrites a project file or a lock.** Writes happen on an explicit Save, Apply or Pin, through a
  temporary file that replaces the old one (`daemon/nanomuckd/projects/service.py:600-627`). When another program or window has
  changed the file since it was read, the editor asks first, and a settings form refuses the save once
  ([T-48](TROUBLESHOOTING.md#t-48-project-settings-changed-on-disk)).
* **A simulation or an ASIC build copies its inputs into `.wafersmith/runs/<job>/` and works there**; it does
  not edit your sources ([README.md](../README.md#phase-3-asic-flow)). Actions you start on purpose that
  generate project files (the chip planner's `chip/generated/*`, a lab's script that regenerates test
  vectors) say so in their own guides.
* **A failed or cancelled run never passes.** A run that was still going when the service stopped is shown as
  interrupted, its outcome called unknown (`daemon/nanomuckd/pipeline.py:220-242`; the pipeline's own text is
  "The daemon stopped during this run; its outcome is unknown." at `daemon/nanomuckd/pipeline.py:1045`).
* **Import never overwrites.** The portable ZIP is imported into a new folder, and a half-done import is removed
  (`daemon/nanomuckd/design_suite.py:475-537`).
* **Uninstalling does not remove the WSL distribution** and the installer never unregisters one
  ([RUNTIME_SETUP.md](user-guide/RUNTIME_SETUP.md)).
* **A project that this version did not make here from a template runs nothing before you say yes**, once for each folder. A
  project that you restore from a backup or move asks again. This is consent, not a sandbox
  ([Trusting a project](user-guide/WORKSPACE.md#trusting-a-project)).

What to avoid:

* Do not copy a project folder to another path and expect its results to follow. The old runs stay on disk and Results
  lists them as earlier runs that do not count (0.5.0-beta.2 and earlier do not list them). Block builds that came
  with the folder must be built again here. Restore a backup to the same path to have its runs count.
* Do not run a build while you repair or replace the toolchain: today Runtime Setup does not check whether a
  build is running before it re-runs setup, and a run that starts on half-installed tools fails with the
  tool's own message.
* Do not delete `.wafersmith` to "clean up": it holds the evidence of what each result was made from.

## 8. Planned and not built

| Item | What it will give | State |
| --- | --- | --- |
| UPD-1 to UPD-4 | A signed updater, update only when work is safe, recovery from a failed or interrupted update to the previous working version | open; **UPD-4 must pass before automatic install is enabled** |
| TC-3, TC-4 | Several toolchain bundles side by side, a staged install with a last-known-good bundle, restore of a previous bundle | open |
| INS-7 | In-app removal of the runtime with a typed confirmation, and an uninstaller that preserves work | open |
| INS-8 | A repair action, reboot-and-resume and a redacted diagnostics bundle | repair plan and bundle built (from source). After a restart Runtime Setup opens; setup does not go on without a click |
| TC-8 | Release tests: a project on bundle A still reruns after bundle B is installed; interrupted downloads; an update during a build | open, needs clean images |

## 9. Verify it yourself

```powershell
# what the installer does to a running service (the text quoted in section 3)
.venv\Scripts\python.exe -m pytest tests\daemon\test_packaging.py -k "installer_stops" -q -p no:cacheprovider
# the project rules in section 7
.venv\Scripts\python.exe -m pytest tests\daemon\test_projects.py tests\daemon\test_design_suite.py tests\daemon\test_release_compat.py -q -p no:cacheprovider
```
