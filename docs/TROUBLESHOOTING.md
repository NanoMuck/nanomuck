# Troubleshooting

**Start here.** Open **Setup readiness** (the **Setup** view of **Setup and health**, described in
[FIRST_RUN.md](user-guide/FIRST_RUN.md): the banner, the runtime item of the status bar in an open project, or the
command palette, `Ctrl+Shift+P`).
It checks five things by asking each one now (the app, the background service, the Linux runtime, the tools and the
PDK), shows a state for each, and names the first one to fix with one button. Most entries below are a deeper
explanation of what that panel says. Nothing in the panel installs or changes anything until you choose a button.

How this page was made and what was checked stands at its end: [About this page](#about-this-page).

## Ten messages to look at first

| You see | It means | Do this |
| --- | --- | --- |
| *NanoMuck's service does not answer* | The window cannot talk to the program in the background | Wait a minute, then press **Retry** in the status bar ([T-01](#t-01-cannot-reach-the-nanomuck-service)) |
| *Windows says the publisher is unknown* | The installer is not signed | Compare the file with the published checksum; never turn off Windows security ([T-53](#t-53-windows-says-the-publisher-is-unknown)) |
| *Hardware virtualization is off* | Linux cannot start on this PC yet | Turn on Intel VT-x or AMD SVM in the settings of the PC's firmware ([T-09](#t-09-hardware-virtualization-is-off)) |
| *Setup needs at least 20 GB free* (22 or 25 GB when Windows is on that drive too) | The drive is too full for the Linux environment, or the drive of Windows is too full for WSL | Free some space on the drive that is named; for the Linux disk you can also choose another drive ([T-10](#t-10-not-enough-free-disk-space)) |
| *Windows has to restart* | Windows turned on a part that needs a restart | Choose **Restart**, not **Shut down**, then open NanoMuck again ([T-16](#t-16-windows-has-to-restart)) |
| *Runtime setup failed* | One step of the setup stopped | Read the log in **Runtime Setup**, repair the cause, choose **Resume setup** ([T-19](#t-19-runtime-setup-failed)) |
| *Installed, not verified* | The Linux tools are there, but nobody has checked them | Choose **Verify** ([T-20](#t-20-installed-but-not-verified)) |
| *The simulation failed* | A file has a mistake, or the testbench found a fault | Press **Open** beside the file and line, and repair the first error first ([T-39](#t-39-the-simulation-failed)) |
| *Timing failed* | The circuit is too slow for its clock | Make the clock period longer, then build again ([T-31](#t-31-timing-failed-setup-violations)) |
| A red **DRC** or **LVS** check | The layout breaks a rule, or differs from the circuit | Choose **Show locations** in the Build checklist, or open the LVS report ([T-33](#t-33-a-drc-or-lvs-check-failed)) |

Your message is not here? Press **Ctrl+F** and type a few of its words. All entries stand in the [index](#index).

## How to read an entry

Every entry has the same four parts, and an identifier (T-01 and so on) that will not change when entries are added
at the end.

| Part | What it holds |
| --- | --- |
| **You see** | The message, exactly as the product shows it (the pieces in code formatting), and where you meet it |
| **It means** | The cause, in plain words. *Inferred* marks a cause read from the code and not reproduced |
| **Try** | Safe steps first. Commands are PowerShell. A step that stops running work or changes WSL says so |
| **Evidence** | Where to look yourself, then the `file:line` of the message in the repository |

## Where the records are

| What | Where (Windows) |
| --- | --- |
| The log of the background service: its start, warnings and errors ([T-01](#t-01-cannot-reach-the-nanomuck-service) says what is in it). The app writes it; a service that you start yourself from a command line writes to that window instead | `%LOCALAPPDATA%\NanoMuck\logs\nanomuckd.log`, the one before it `nanomuckd.log.1` |
| The setup record, with the setup log (the last 500 lines) | `%LOCALAPPDATA%\NanoMuck\runtime-setup.json`, shown in **Runtime Setup** |
| A run's job record, with the commands, tool versions and errors | `<project>\.wafersmith\runs\<job>\job.json` |
| The toolchain a run used | `<project>\.wafersmith\runs\<job>\environment.json` |
| A pipeline (simulate, then build) | `<project>\.wafersmith\pipelines\<id>\pipeline.json` |
| A build's step folders, reports and logs | `<project>\.wafersmith\runs\<job>\design\runs\<job>\` |

**Reporting a problem** ([ALPHA_TESTER_GUIDE.md](ALPHA_TESTER_GUIDE.md) has the full list): the version and build
revision (status bar, or **Help, About NanoMuck & tool versions**), your Windows version, the example or workflow,
what you clicked, what you expected, what happened, the run id, and the readiness panel's text. Attach the diagnostics
bundle: search (Ctrl+Shift+P) for **Diagnostics bundle for a bug report**. The service makes it, so if the service does
not answer, attach the two log files of the table instead. Read either one first and remove personal paths and secrets.

## Index

| Group | Entries |
| --- | --- |
| The window cannot reach the service | [T-01](#t-01-cannot-reach-the-nanomuck-service), [T-02](#t-02-blocked-background-service), [T-03](#t-03-the-window-never-opens-or-stays-blank), [T-04](#t-04-the-window-and-the-service-are-different-builds), [T-05](#t-05-the-installer-says-the-service-is-still-running), [T-06](#t-06-an-output-tab-says-the-daemon-stopped-sending-the-file), [T-07](#t-07-http-403-from-the-service), [T-08](#t-08-a-part-says-not-checked-in-time) |
| Checking this PC and setting up the Linux runtime | [T-09](#t-09-hardware-virtualization-is-off), [T-10](#t-10-not-enough-free-disk-space), [T-11](#t-11-the-folder-path-for-the-linux-disk-is-too-long), [T-12](#t-12-the-project-path-would-be-too-long), [T-13](#t-13-the-folder-is-not-empty), [T-14](#t-14-the-drive-is-a-network-share-or-not-ntfs), [T-15](#t-15-a-drive-root-or-a-relative-path), [T-16](#t-16-windows-has-to-restart), [T-17](#t-17-administrator-approval-was-declined), [T-18](#t-18-setup-stopped-before-it-finished), [T-19](#t-19-runtime-setup-failed), [T-20](#t-20-installed-but-not-verified), [T-21](#t-21-protections-for-large-builds-are-missing), [T-22](#t-22-less-memory-than-the-largest-tutorial-asks-for), [T-23](#t-23-a-proxy-is-configured), [T-24](#t-24-an-untested-windows-or-processor), [T-25](#t-25-the-managed-linux-distribution-is-not-installed), [T-26](#t-26-the-distribution-is-gone-although-setup-said-ready), [T-27](#t-27-cannot-map-a-windows-path-into-wsl), [T-28](#t-28-runtime-setup-is-already-running) |
| Simulations and builds | [T-29](#t-29-librelane-is-not-available), [T-30](#t-30-the-process-kit-pdk-is-missing), [T-31](#t-31-timing-failed-setup-violations), [T-32](#t-32-a-hold-check-failed), [T-33](#t-33-a-drc-or-lvs-check-failed), [T-34](#t-34-librelane-exited-with-an-error-code), [T-35](#t-35-magic-reported-unexpected-errors), [T-36](#t-36-no-final-gds-was-produced), [T-37](#t-37-the-wsl-flow-workspace-could-not-be-prepared-or-copied), [T-38](#t-38-unresolved-hdl-dependencies), [T-39](#t-39-the-simulation-failed), [T-40](#t-40-a-simulation-will-not-start), [T-41](#t-41-a-lab-script-fails), [T-42](#t-42-a-native-tool-window-will-not-open), [T-43](#t-43-the-service-stopped-during-a-build), [T-44](#t-44-the-pipeline-cannot-start) |
| Toolchain pins | [T-45](#t-45-the-run-was-not-started-because-the-toolchain-differs-from-the-pin), [T-46](#t-46-the-toolchain-lock-cannot-be-used) |
| Projects, sharing and recorded runs | [T-47](#t-47-invalid-project-descriptor), [T-48](#t-48-project-settings-changed-on-disk), [T-49](#t-49-choose-a-nanomuck-project), [T-50](#t-50-importing-a-shared-zip-fails), [T-51](#t-51-creating-a-shared-zip-fails), [T-52](#t-52-the-runs-of-a-copied-or-moved-project-do-not-count) |
| Install, first start and upgrade | [T-53](#t-53-windows-says-the-publisher-is-unknown), [T-54](#t-54-an-upgrade-did-not-finish) |
| The window and the first project | [T-55](#t-55-something-in-this-window-stopped-working), [T-56](#t-56-the-parent-folder-cannot-be-used) |

## 1. The window cannot reach the service

### T-01: Cannot reach the NanoMuck service

**You see:** `NanoMuck's service does not answer.`, in any panel. After an action you just started, the message adds that it
*may have been done already*. While you save, it says that your text is not saved and stays in the window. The status bar says
**Checking runtime**, later **Runtime offline** with a **Retry** button. A dialog may name the cause:
`NanoMuck's background service could not start`, `NanoMuck cannot reach its background service` or
`NanoMuck's background service has not answered yet`.

**Checking runtime** alone, in the first seconds, is no fault: the service answers at once, and Windows has not told it yet
which Linux this PC has. The text changes by itself when it knows.

**It means:** The window cannot talk to the background service: it is not running yet, it stopped, or something else
owns the port. The dialog says which: Windows refused to start the service, the service stopped before it was ready,
another program uses port 8765, a service that this window cannot use is still running, or something is there but did
not answer in time (this can be NanoMuck's own service on a busy PC).

**Try:**

1. Wait a minute. The first start can be slow (how long it takes was never measured), and the window keeps trying by
   itself: often at first, then 10 seconds after each failed try. **Retry** tries at once. If something holds the port
   and never answers, each try takes 15 seconds and the **Retry** button comes after about three minutes.
2. Close and reopen NanoMuck. If this stays, restart the computer: the background service can keep running after
   the window closes. If it still stays, run the newest installer; your projects and recorded runs are kept.
3. Do **not** start the same run again until you have looked at the Runs list: the first one may be running.
4. Check that the service answers:

   ```powershell
   Invoke-RestMethod http://127.0.0.1:8765/api/v1/health
   ```

**Evidence:** the service log, `%LOCALAPPDATA%\NanoMuck\logs\nanomuckd.log` (the one before it is
`nanomuckd.log.1`; each holds at most 5 MB). Every start writes its time, version, build and process number first,
then warnings and errors. If the dialog says that the service stopped and names no file, this start wrote nothing. The
diagnostics bundle is made by the service, so it cannot be saved while the service is down: attach this file instead.
Requests are not listed in it and the secrets of terminals are blanked, but an error message can name a file or folder,
so read it before you send it. The dialogs are tested in source only, not yet on an installed app. Source:
`app/src/api/endpoints.ts:19`; `daemon/nanomuckd/__main__.py:82`; `src-tauri/src/launch_trust.rs:977`;
`src-tauri/src/launch_trust.rs:1022`.

### T-02: Blocked, Background service

**You see:** The banner **Blocked: Background service** with `The background service cannot be reached.`; every other
part of the readiness panel then reads *Not checked*.

**It means:** The same cause as T-01, shown by the readiness panel.

**Try:** Close and reopen NanoMuck. If this stays, restart the computer: the background service can keep running
after the window closes. If it still stays, run the newest installer (it replaces the window and the service
together); your projects and recorded runs are kept.

**Evidence:** the readiness panel and the log in T-01. Source: `app/src/ide/readiness.ts:228`.

### T-03: The window never opens or stays blank

**You see:** No window, or a blank one. Or the window opens with a dialog titled
`NanoMuck's background service is missing`, which names the folder it looked in.

**It means:** With the dialog: the app looks for `nanomuckd.exe` next to itself and did not find it. The install is
damaged, or security software removed or blocked the file. Without it the cause is not known from here: a missing
service alone does not keep the window from opening.

**Try:**

1. Run the same installer again.
2. If the file disappears again, look in the history (quarantine list) of your security software. Do not turn it off.
3. Look for the file: `%LOCALAPPDATA%\NanoMuck\nanomuckd.exe`.

**Evidence:** the install folder. The dialog is tested in source only, not yet on an installed app. Source:
`src-tauri/src/launch_trust.rs:1051`; `src-tauri/src/lib.rs:143`; `src-tauri/src/main.rs:2`.

### T-04: The window and the service are different builds

**You see:** In the readiness **app** part: `This window is version` X `but the background service is version` Y, or the
two builds differ. At the start a dialog titled `Another version of NanoMuck is still running` may say it first.
If the program of an earlier name still runs, the title is `Wafersmith is still open` or `SiliconBench is still open`. Its background service can keep running after its window is closed.

**It means:** The shell starts its own service only if **nothing answers** on `127.0.0.1:8765` (a plain TCP connect).
An older service left running, or another program on that port, is used as if it were the right one. That is the
default; since this release the app says so in a dialog, and still changes nothing. An optional token mode, off unless you set `NANOMUCK_REQUIRE_TOKEN=1`, checks what is on the port and
refuses a service the shell did not start ([LOCAL_TRUST.md](LOCAL_TRUST.md)); no release turns it on.

**Try:** Close NanoMuck, restart the computer and open it again. The restart stops a build that is still running;
your projects and recorded runs are kept. Without a restart:

1. Close NanoMuck.
2. Find the owner of the port:

   ```powershell
   Get-NetTCPConnection -LocalPort 8765 | ForEach-Object { Get-Process -Id $_.OwningProcess }
   ```

3. If it is an old `nanomuckd`, or `wafersmithd` or `siliconbenchd` (the services of this program under its earlier names), stop it.
   **This also stops a build it is running** (saved results stay):

   ```powershell
   Stop-Process -Name nanomuckd
   ```

   For the other one, write `siliconbenchd` instead of `nanomuckd`.

4. Reopen the app.

**Evidence:** the readiness panel's app part lists both versions and builds. The dialog is tested in source only, not
yet on an installed app. Source: `daemon/nanomuckd/readiness.py:447`; `src-tauri/src/launch_trust.rs:998`;
`src-tauri/src/lib.rs:21`.

### T-05: The installer says the service is still running

**You see:** The installer or the uninstaller asks `The NanoMuck background service is still running.` Before that
it may say `NanoMuck is open. Save your files and close its window`.

**It means:** Closing the window leaves the service, and any build it is running, alive. Install and uninstall must stop
it or `nanomuckd.exe` stays locked. An open window may hold edits you have not saved, so it asks for
that before it stops the service.

**Try:** Save your files, close the window, wait a few seconds and choose Retry. Let builds finish and save native
edits, then choose OK. Cancel keeps everything as it is. For an upgrade, save and close **before** you start the installer: its first choice,
to uninstall the older version first, runs that version's own uninstaller, which does not ask you to save.

**Evidence:** the question itself. The questions are tested in source only, not yet in a real install. Source:
`src-tauri/windows/hooks.nsh:37`; `src-tauri/windows/hooks.nsh:63`.

### T-06: An output tab says the daemon stopped sending the file

**You see:** An output tab says `The daemon stopped sending the file` under *Output could not be loaded*.

**It means:** The service stopped, the connection was lost, or the file is very large.

**Try:** Reopen the tab. If the service is down, see T-01 and T-02. For a very large file use the native tool that offers
it.

**Evidence:** the log in T-01. Source: `app/src/components/OutputViewer.tsx:193`.

### T-07: HTTP 403 from the service

**You see:** An HTTP 403 whose text is `This service answers only requests addressed to the local machine` or
`Requests from other web pages are refused.`

**It means:** On purpose. The service answers only requests addressed to `127.0.0.1` or `localhost`, and only web pages
that are the IDE itself. A browser tab on another site, a proxy or a forwarded host name is refused.

**Try:** Use the app window. For a script, address `127.0.0.1` and send no `Origin` header. Do not forward the port to
other machines. If you started the service with the optional access token (`NANOMUCK_TOKEN`, off by default), a
script must also send the token, and a request without it gets HTTP 401 ([LOCAL_TRUST.md](LOCAL_TRUST.md)).

**Evidence:** the 403 body. Source: `daemon/nanomuckd/trust.py:74`; `daemon/nanomuckd/trust.py:77`;
`docs/LOCAL_TRUST.md:45`.

### T-08: A part says Not checked in time

**You see:** A readiness part says *Not checked* with `The service did not answer the readiness check in time.`

**It means:** The check timed out. The first one after Windows starts can be slow because WSL has to start.

**Try:** Choose **Check again**. Nothing is assumed in the meantime: *Not checked* is never counted as ready.

**Evidence:** the panel's reason line. Source: `app/src/api/readinessClient.ts:59`.

## 2. Checking this PC and setting up the Linux runtime

### T-09: Hardware virtualization is off

**You see:** **Check this PC** says `Hardware virtualization is off, and WSL2 cannot start without it.` (state *Fix first*). Setup
stops with `Virtualization is turned off in this PC's firmware`, or, after a restart that it asked for, with
`Windows has restarted, but virtualization is turned off`.

**It means:** WSL2 needs hardware virtualization. It is off in the firmware and no hypervisor is running.

**Try:** Restart into the firmware settings (BIOS or UEFI) and turn on Intel VT-x or AMD SVM (the name varies:
*Virtualization Technology*, *SVM Mode*). In a virtual machine, enable nested virtualization. Then choose **Check this
PC** again, or **Resume setup**.

**Evidence:** the check line shows its basis (for example "a hypervisor is running"). Source:
`daemon/nanomuckd/readiness.py:1171`; `daemon/nanomuckd/runtime/setup.py:54`;
`runtime/windows/setup-wsl.ps1:228`.

### T-10: Not enough free disk space

**You see:** `Setup needs at least` 20 GB free and a drive that has less, or for the drive of Windows `and setup needs at least`
5 GB there, or `has too little free space` with the letter of the drive. A setup that did not start for this reason says
`alone needs more than that.`

**It means:** The drive holding the Linux disk is too full, or the drive of Windows is. 20 GB for the Linux disk is the
measured size (about 17.6 GB) rounded up; 40 GB is recommended. How much setup needs while it downloads was **never
measured**, so a drive near 20 GB can still run out. The drive of Windows needs 5 GB besides that, or 2 GB when WSL is
there already, also when the Linux disk is on another drive.

**Try:** Free space on the drive that is named. For the Linux disk you can also choose a roomier drive (the check suggests
one); for the drive of Windows that does not help. To look:

```powershell
Get-PSDrive C, D
```

If setup stops for lack of space, free space and choose **Resume setup**. When WSL is not there yet and the drive of
Windows has less room than WSL alone takes (1.1 GB), setup does not start at all, also not with **Install anyway**.

**Evidence:** the line "How the disk minimum was worked out" in the panel. Source: `daemon/nanomuckd/readiness.py:1263`;
`daemon/nanomuckd/readiness.py:1337`; `daemon/nanomuckd/readiness.py:114`; `daemon/nanomuckd/runtime/stops.py:100`;
`daemon/nanomuckd/runtime/setup.py:451`.

### T-11: The folder path for the Linux disk is too long

**You see:** `That path is too long: Windows stops at 260 characters`.

**It means:** The folder you typed for the Linux disk is over 200 characters (the limit leaves room for the file names
WSL adds).

**Try:** Use a short folder such as `C:\NanoMuck\wsl`.

**Evidence:** the check line shows the character count. Source: `daemon/nanomuckd/readiness.py:1197`.

### T-12: The project path would be too long

**You see:** Creating a project says `The project path would be too long for Windows`.

**It means:** A file inside the new project would need 260 characters or more. Windows tools then fail with a
misleading "file not found". Builds add their own depth under `.wafersmith`.

**Try:** Create the project in a short folder such as `C:\chips` instead of the one that is filled in, or give it a shorter
name. **Create this folder** makes `C:\chips` when it does not exist yet.

**Evidence:** the message gives the needed length. Source: `daemon/nanomuckd/projects/service.py:267`.

### T-13: The folder is not empty

**You see:** The folder is named, and that it `is not empty`, or `There is already a Linux disk in the folder`. The setup script itself
says `is not empty and the NanoMuck Linux environment is not installed there` and names the folder.

**It means:** The Linux disk needs a new or an empty folder. Setup never deletes what is in a folder. A setup that was cut off can
leave the file `ext4.vhdx` there.

**Try:** Leave the folder as it is and choose a new one; the check names one that works. Do not empty it: the program NanoMuck
itself, or another Linux system, can be in it. After a setup that stopped, the check can say instead that WSL has not
said yet whether the disk is the one of NanoMuck. Then go on with setup: it asks WSL first, and uses the disk only when it
is its own.

**Evidence:** the check line. Source: `daemon/nanomuckd/runtime/drives.py:224`; `daemon/nanomuckd/readiness.py:1204`;
`runtime/windows/setup-wsl.ps1:262`.

### T-14: The drive is a network share or not NTFS

**You see:** `WSL2 cannot keep its disk on a network share.` or `WSL2 keeps its disk on an NTFS drive`.

**It means:** WSL2 stores the Linux disk as a file that must be on a local NTFS drive. A removable drive works, but the
environment disappears when it is unplugged.

**Try:** Choose a folder on a drive inside this PC.

**Evidence:** the check line names the drive type. Source: `daemon/nanomuckd/readiness.py:1216`;
`daemon/nanomuckd/readiness.py:1188`.

### T-15: A drive root or a relative path

**You see:** Setup refuses the folder: `A drive root cannot store the distribution.` or `Choose an absolute Windows folder`.

**It means:** A whole drive, or a path without a drive letter, cannot be used.

**Try:** Enter a full path to a folder, such as `C:\NanoMuck\wsl`.

**Evidence:** the error shown in Runtime Setup. Source: `runtime/windows/setup-wsl.ps1:206`;
`daemon/nanomuckd/runtime/setup.py:410`.

### T-16: Windows has to restart

**You see:** `Windows has to restart to finish enabling WSL.` The setup script itself says
`Windows enabled WSL components.` After the restart: `Setup is not finished: Windows has restarted.`

**It means:** Turning on WSL switched on Windows components, and Windows needs a restart. This is normal on a first
setup.

**Try:** Restart Windows: choose **Restart**, not **Shut down** (with fast startup on, *Shut down* does not count as a
restart). Open NanoMuck again: Runtime Setup opens once and says `Windows has restarted. Choose Resume setup to continue.`
While you type or have a dialog open, the message `Windows has restarted: runtime setup can go on.` offers it instead.
Setup does **not** go on by itself. What is already installed stays. Setup normally asks for one restart.
It can ask again when Windows itself still has a restart pending. If WSL still does not work after the restart, it says
`Windows has restarted, but WSL still does not work` and what WSL says.

**Evidence:** the setup record's status `reboot_required`. Source: `daemon/nanomuckd/readiness.py:575`;
`runtime/windows/setup-wsl.ps1:236`; `runtime/windows/setup-wsl.ps1:232`; `app/src/App.tsx:1980`.

### T-17: Administrator approval was declined

**You see:** `Administrator approval was declined or could not be requested.` or
`Windows approved setup with another account.`

**It means:** Enabling WSL is a Windows system change and needs administrator approval. The prompt was declined, or the
account cannot approve. A Linux environment belongs to one Windows account, so setup also stops, before it changes
anything, when another account (an administrator) approved the prompt.

**Try:** Choose **Resume setup** and approve the Windows prompt. On a standard account, ask whoever manages the PC to run
`wsl --install --no-distribution` once in an administrator terminal and to restart Windows; then choose **Resume setup**.

**Evidence:** the setup record's error. Source: `runtime/windows/setup-wsl.ps1:196`; `runtime/windows/setup-wsl.ps1:178`.

### T-18: Setup stopped before it finished

**You see:** `Setup stopped before it finished` (the record then reads *Setup was interrupted*).

**It means:** The record said setup was working and no run of this service stands behind it, and either Windows has started
since the last line was written or nothing was written for 30 minutes. So the app, the service or the PC stopped. The
30 minutes is a judgement, not a measurement.

**Try:** Choose **Resume setup**. A very long silent step after a service restart can be called interrupted too early.

**Evidence:** the record's `updatedAt`. Source: `daemon/nanomuckd/runtime/setup.py:295`;
`daemon/nanomuckd/runtime/setup.py:41`.

### T-19: Runtime setup failed

**You see:** `Runtime setup failed. Review the setup log and retry safely.` and a step line such as `failed with exit code`.
Also `This WSL is too old.`

**It means:** One setup step failed; Runtime Setup names the step. A line that starts with *Probably:* is a guess from the
last lines of the log and quotes the line it is based on. Without such a line the cause is not known.

**Try:** Open **Runtime Setup** and read the log (the last 500 lines are kept). Fix the cause, then choose
**Resume setup**. For a WSL that is too old, run `wsl --update` in a terminal first. For downloads behind a proxy see T-23.

**Evidence:** `runtime-setup.json`; the log in Runtime Setup. Source: `runtime/windows/setup-wsl.ps1:261`; `runtime/windows/setup-wsl.ps1:307`;
`runtime/windows/setup-wsl.ps1:169`; `runtime/windows/setup-wsl.ps1:30`; `daemon/nanomuckd/runtime/setup.py:472`.

### T-20: Installed but not verified

**You see:** Runtime Setup says *Installed, not verified* with `its tools have not been verified`; the readiness panel says
`The distribution is installed but not verified`.

**It means:** The Linux environment exists but nobody has checked its tools (for example it was made by an older
NanoMuck), or some tools do not answer.

**Try:** Choose **Verify**. If it names missing tools, choose **Repair the runtime**. That button starts nothing: it opens
the repair plan, which says what is wrong and what fixes it. Missing tools are installed from **Runtime Setup**, with
**Repair (re-run setup)**; that needs the network and takes minutes. The same button is called **Repair / verify** once the
tools were verified (the repair plan always uses that name) and **Resume setup** after a setup that failed. The entries
below that name **Repair the runtime** mean this way.

**Evidence:** the tool list with each tool's printed version. Source: `daemon/nanomuckd/runtime/setup.py:49`;
`daemon/nanomuckd/readiness.py:631`.

### T-21: Protections for large builds are missing

**You see:** `The tools answer, but protections that keep large builds alive are missing.`

**It means:** Two protections that an older install lacks are not in place. The first is systemd's out-of-memory policy:
without it, **one tool killed for lack of memory makes systemd stop every WSL session**, builds included, until the
distribution restarts. The second is the 8 GB swap file. Small designs such as the Counter still build.

**Try:** Choose **Repair the runtime**. To look yourself (write `Wafersmith` or `SiliconBench` if `wsl --list` shows that name and no `NanoMuck`):

```powershell
wsl -d NanoMuck -- cat /proc/swaps
wsl -d NanoMuck -- cat /etc/systemd/system.conf.d/siliconbench.conf
```

**Evidence:** the two lines in the runtime part's details. Source: `daemon/nanomuckd/readiness.py:640`;
`daemon/nanomuckd/toolchain.py:89`; `runtime/windows/provision-eda.sh:79`.

### T-22: Less memory than the largest tutorial asks for

**You see:** The Memory line of the PC check: `Less than the 8 GB the largest tutorial design asks for.`

**It means:** WSL gets half the installed memory unless `.wslconfig` says otherwise. Small designs usually build; the
RISC-V tutorial was run with 8 GB.

**Try:** Only if the PC has memory to spare, put `memory=8GB` under `[wsl2]` in `%UserProfile%\.wslconfig`, then run:

```powershell
wsl --shutdown
```

That stops **every** WSL distribution: save work and let builds finish first. Raising build workers needs more memory
(about 1.8 GB per DRC worker on the large GF180 design) and can make a run slower or killed:
[BUILD_PERFORMANCE.md](BUILD_PERFORMANCE.md).

**Evidence:** the check line shows installed memory and the limit WSL gets. Source: `daemon/nanomuckd/readiness.py:1295`;
`daemon/nanomuckd/readiness.py:132`; `docs/BUILD_PERFORMANCE.md:15`.

### T-23: A proxy is configured

**You see:** The Network proxy line: `A proxy is configured here.`

**It means:** Setup downloads inside Linux, and most tools do so later when they start
([the internet after setup](user-guide/RUNTIME_SETUP.md#the-internet-after-setup)). Linux has to reach the same servers.
The check sees only proxy *environment variables* (shown without user names or passwords), not a proxy set only in Windows' own settings.

**Try:** Allow the hosts listed in [FIRST_RUN.md](user-guide/FIRST_RUN.md#proxies-and-restricted-networks) and keep WSL's
`autoProxy` on. **Not tested behind a proxy.**

**Evidence:** the check line. Source: `daemon/nanomuckd/readiness.py:1317`.

### T-24: An untested Windows or processor

**You see:** `Windows 10 is not a tested system for this release` (or `WSL's installer needs Windows 10 version 2004`,
`x64` only, `Windows Server is not a tested system`).

**It means:** The PC check calls Windows 11 on a 64-bit Intel or AMD PC the system this release is tested on (in
practice only Windows 11 Home was exercised: [SUPPORT_MATRIX.md](SUPPORT_MATRIX.md)). Windows 10 from build 19041 can
run WSL2 but is untested; older builds, ARM and Server are not supported.

**Try:** Use Windows 11 x64, or continue at your own risk. See [SUPPORT_MATRIX.md](SUPPORT_MATRIX.md).

**Evidence:** the check line shows the build number. Source: `daemon/nanomuckd/readiness.py:1131`;
`daemon/nanomuckd/readiness.py:1115`; `daemon/nanomuckd/readiness.py:1121`; `daemon/nanomuckd/readiness.py:1126`.

### T-25: The managed Linux distribution is not installed

**You see:** `Open Runtime Setup to install it at a location you choose.` (the full text starts "Managed WSL2
distribution 'NanoMuck' is not installed.")

**It means:** The managed Linux environment does not exist on this PC.

**Try:** In **Runtime Setup** choose **Install runtime** into an empty folder. It never touches another WSL distribution.
Your projects are not affected. To see what WSL has:

```powershell
wsl -l -v
```

**Evidence:** `wsl -l -v` lists the distributions. Source: `daemon/nanomuckd/runtime/wsl.py:349`.

### T-26: The distribution is gone although setup said ready

**You see:** `Choose Install runtime to set it up again.` (the record said *ready* but the distribution is gone).

**It means:** The distribution that setup recorded as ready was removed (for example by `wsl --unregister`), so the record
is no longer believed.

**Try:** Choose **Install runtime** into a new empty folder. Never unregister the distribution as routine cleanup: it
holds the tools and the PDK.

**Evidence:** the setup record against `wsl -l -v`. Source: `daemon/nanomuckd/runtime/setup.py:218`.

### T-27: Cannot map a Windows path into WSL

**You see:** `Cannot map Windows path into WSL`.

**It means:** WSL could not translate the Windows path of the project (`wslpath` failed): the drive is not there, the path
is a network share, or WSL has stopped.

**Try:** Keep the project on a local drive. Choose **Check again** in the readiness panel.

**Evidence:** the path in the message. Source: `daemon/nanomuckd/runtime/wsl.py:556`.

### T-28: Runtime setup is already running

**You see:** `Runtime setup is already running` (HTTP 409 when you start setup again).

**It means:** Only one setup runs at a time.

**Try:** Choose **Watch progress**. If nothing has changed for 30 minutes, see T-18.

**Evidence:** the setup record's progress. Source: `daemon/nanomuckd/runtime/setup.py:425`.

## 3. Simulations and builds

### T-29: LibreLane is not available

**You see:** A build will not start: LibreLane `was not found.` `Install it from Setup and health.`

**It means:** The build tool is not found in the Linux environment. When a tool `gave no answer` instead, nothing is
missing: Linux may be busy. NanoMuck has asked several times by then. Try again.

**Try:** Open the readiness panel, its **tools** part: it names what is missing. Choose **Repair the runtime**.

**Evidence:** the tools part lists each tool's version or "not found". Source: `daemon/nanomuckd/tool_ready.py:35`.

### T-30: The process kit (PDK) is missing

**You see:** `LibreLane is ready, but` the PDK `was not found under` its folder. In the process-node list (command palette, **Process
nodes (PDKs)**), the same case reads `Not installed at` a folder, then `Install the PDK in Runtime setup.` or
`No button installs it: How to install opens the page with the commands.`

**It means:** The process kit the project uses is not installed in the Linux environment. SKY130 is installed by setup if
ticked; GF180MCU and IHP SG13G2 are optional downloads (583 MB and 407 MB). IHP SG13CMOS5L is downloaded by the first
build that uses it, so for that one the panel says `Not downloaded yet` and you only need to start the build.

**Try:** Run Runtime Setup with the SKY130 option ticked, or follow
[PDKS.md](PDKS.md#installing-gf180mcu-and-ihp-sg13g2). Check the project's `asic.pdk`.

**Evidence:** the PDK part of the readiness panel lists the pinned and installed revisions. Source:
`daemon/nanomuckd/adapters/librelane.py:276`; `daemon/nanomuckd/pdks.py:882`;
`daemon/nanomuckd/pdks.py:739`.

### T-31: Timing failed, setup violations

**You see:** **Timing failed.** The run names the step and quotes the tool: `LibreLane says:` then
`Setup violations found in the following corners:`.

**It means:** The design cannot meet its clock at some corner. The recorded example is the Counter with a 1 ns clock: six
corners fail and the build is *failed*.

**Try:**

1. Lengthen the clock period, or shorten the critical path shown in the step's `max.rpt`. The timing repair after routing
   (Key parameters: `RUN_POST_GRT_RESIZER_TIMING`) can help too when it was off. When it was on in this build, NanoMuck says so and
   does not offer it again. On SKY130 it also says when amplifiers for the limit of 10 inputs make the slowest path long, and opens
   that setting ([Amplifiers on the slowest path](characterization-and-signoff.md#amplifiers-on-the-slowest-path)).
2. Rebuild. The older passing run is then marked out of date, not deleted.

**Evidence:** the pipeline record and the step folder's `max.rpt`. The recorded failure is in
`docs/evidence/rtl-to-gds-counter.json:412`. Source: `daemon/nanomuckd/pipeline.py:651`;
`daemon/nanomuckd/overview.py:93`.

### T-32: A hold check failed

**You see:** A **hold** check is red in the build checklist, with the suggestion `Check the min.rpt path`.

**It means:** A path is too fast at some corner, often an input with no synchronizer.

**Try:** Open the failing path in the step's `min.rpt`. Declare an input asynchronous only if the RTL really synchronizes
it, or raise the hold-repair margin.

**Evidence:** the step's `min.rpt`. Source: `daemon/nanomuckd/overview.py:96`.

### T-33: A DRC or LVS check failed

**You see:** A **DRC** or **LVS** check is red in the build checklist, with the suggestion
`Show locations, open each finding in KLayout` (DRC) or `Open the LVS report in the step` (LVS).

**It means:** A design-rule or layout-versus-schematic check found something. Most come from macro placement or custom
layout; LVS usually means an unconnected or shorted net, or a macro without its netlist.

**Try:** In the Build checklist choose **Show locations** and open each finding in KLayout. For routing DRC lower the
placement density or add routing layers; for LVS open the LVS report in the step. **Run review** lists every violation
with its rule and cell.

**Evidence:** **Run review, violations and reports**; the step folders. Source: `daemon/nanomuckd/overview.py:100`;
`daemon/nanomuckd/overview.py:103`; `daemon/nanomuckd/overview.py:107`.

### T-34: LibreLane exited with an error code

**You see:** `LibreLane exited with code` followed by a number. If the gates did not fit, you see `The design does not fit in` or
`The design is too full for` instead, with how much of the room they need and what the last step added, or that detailed
placement found no place for some of the gates.

**It means:** A flow step failed. The failed stage and step are named in the run, with the tool's own words after
`LibreLane says:`.

**Try:** Search (Ctrl+Shift+P) for **Inspect ASIC run steps** and open the failed step's log. Fix the cause and rerun. For a kill or a very slow
run see T-22. For a design that does not fit, take the size that the advice under the message names (for Tiny Tapeout a larger
tile, for wafer.space a larger slot), or make the design smaller. The button beside the message in **Problems** leads to that
setting; the size of a block of your own stands in the project file. The room is the area inside the edge of the chip, without
the hard blocks and without the fixed cells at the ends of the rows. Between about 60 % and 90 % a design can still be built, but
routing takes longer and may fail.

**Evidence:** `<job>\job.json` (`errorDetails`); the step's log. Source: `daemon/nanomuckd/adapters/librelane.py:795`;
`daemon/nanomuckd/adapters/librelane.py:167`.

### T-35: Magic reported unexpected errors

**You see:** `Magic reported` N `unexpected error(s), e.g.` and the first error.

**It means:** In a chip-assembly flow, Magic's logs hold errors that are not on the list of known, accepted PDK issues.

**Try:** Open **Run review**, choose **events** there and then **Open source log** at the Magic step. Known issues are logged as `Accepted known PDK issue`.

**Evidence:** the Magic step log. Source: `daemon/nanomuckd/adapters/librelane.py:764`.

### T-36: No final GDS was produced

**You see:** `LibreLane exited successfully but no final GDS was produced.`

**It means:** The flow ended without a final layout file. A deliberately partial run (stopped after a step) is never
judged for acceptance either.

**Try:** Run the whole flow (not "to step"). Read `flow.log`.

**Evidence:** `flow.log` among the run's outputs. Source: `daemon/nanomuckd/adapters/librelane.py:827`.

### T-37: The WSL flow workspace could not be prepared or copied

**You see:** `Could not prepare the WSL flow workspace.` or `The WSL flow finished, but its output could not be copied to the project.`

**It means:** The build works in a scratch folder inside Linux and copies the results back; one copy failed: the Linux disk
is full, WSL stopped, or a file was locked by security software.

**Try:** Check free space (T-10) and choose **Check again**; rerun. The scratch folder is `/tmp/nanomuck-flow-<job>`. It stays when the copy back fails.

**Evidence:** the run's log lines. Source: `daemon/nanomuckd/adapters/librelane.py:716`;
`daemon/nanomuckd/adapters/librelane.py:737`.

### T-38: Unresolved HDL dependencies

**You see:** a sentence that names a source and the file that it includes, `..., which was not found. Put the file into the
project, or ...`, with `(Unresolved HDL dependencies)` behind it.

**It means:** A file that a source brings in with `` `include `` is not in the project, not beside this source and in no
include folder. The build stops before a tool starts. The branches of `` `ifdef `` are all read, also those that this build does
not use.

**Try:** Put the file beside the source, or add its folder to **Include folders** (project switcher, **Project settings**,
**RTL inputs**).

**Evidence:** the names listed in the message. Source: `daemon/nanomuckd/adapters/librelane.py:313`,
`daemon/nanomuckd/interop.py:354`.

### T-39: The simulation failed

**You see:** `Verilator compilation failed with exit code` or `Simulation failed with exit code`, followed by a number.
Before it stand the file, the line and what is wrong there, when the simulator said it.

**It means:** The files did not compile, or the testbench found a fault. A failing testbench is a result, not an
installation problem. A warning does not stop a simulation; warnings are in **Problems**.

**Try:** Press **Open** with the file and line in **Run output**, or click the entry in **Problems**. Repair the first
error first. Without a file and a line, read the end of **Technical command and log**.

**Evidence:** the simulation job's log. Source: `daemon/nanomuckd/adapters/verilator.py:399`;
`daemon/nanomuckd/adapters/verilator.py:430`.

### T-40: A simulation will not start

**You see:** `Verilator simulation cannot start.` (or, for analog, ngspice `cannot start.`) or
`Simulation input does not exist`. Or, for any run: `Nothing was started: you did not trust this project.` or
`Nothing was started: NanoMuck has no record of making this project on this PC`.

**It means:** Either the Linux runtime is not available (see T-20 and T-25) or a file listed in the project is missing.
*Nothing was started* means that the project was not made here from a template and nobody has said yes to **Run code
from this project?** ([Trusting a project](user-guide/WORKSPACE.md#trusting-a-project)).

**Try:** Fix the runtime first. For a missing file, put it back, or press **Open the list of files** in **Run output** and
take it off the list. After *Nothing was started*, start the run again in the window and choose **Trust this project**,
but only if you trust who made it: its code can read and change your Windows files.

**Evidence:** the message names the file. Source: `daemon/nanomuckd/adapters/verilator.py:306`;
`daemon/nanomuckd/adapters/verilator.py:330`; `daemon/nanomuckd/tool_ready.py:34`;
`app/src/ide/projectTrust.ts:9`; `daemon/nanomuckd/project_trust.py:34`.

### T-41: A lab script fails

**You see:** Python 3 `was not found.` `Install it from Setup and health.`, or
`Script timed out after` N `s and was killed`, or
`Script exited with status` followed by a number, or `Script output exceeded` a size.

**It means:** Some labs run a project script (for example one that regenerates test vectors) in the Linux environment.
It runs only when you start it, for at most 60 seconds unless the lab asks for more (300 at most), and its output is
capped. A script is not a sandbox: it runs with your permissions and can read your Windows files.

**Try:** Read the last lines of the script's output, which the message repeats. A timeout usually means a loop or a very
large design; shorten the work. If Python 3 was not found, choose **Repair the runtime**.

**Evidence:** `script-manifest.json` and `output.log` beside the run record. Source:
`daemon/nanomuckd/tool_ready.py:35`; `daemon/nanomuckd/script_runner.py:344`;
`daemon/nanomuckd/script_runner.py:346`; `daemon/nanomuckd/script_runner.py:342`.

### T-42: A native tool window will not open

**You see:** `Embedded EDA tools require the managed WSL runtime`, `Close the current embedded tool before opening another one`,
`Embedded tool display is missing` followed by names, or `is not installed in the managed runtime`.

**It means:** Native tool windows (Magic, KLayout, Xschem, OpenROAD, GTKWave) run in the Linux environment and show on a
virtual display. Only one can be open at a time, and the display helpers come from setup.

**Try:** Close the open tool, then try again. If the display helpers or the tool are missing, choose **Repair the runtime**
(the message itself says to run the updated setup).

**Evidence:** the Tools list in the readiness panel. Source: `daemon/nanomuckd/tools.py:580`;
`daemon/nanomuckd/tools.py:578`; `daemon/nanomuckd/tools.py:591`; `daemon/nanomuckd/tools.py:615`.

### T-43: The service stopped during a build

**You see:** `The daemon stopped during this build; its outcome is unknown.` (a saved run says
`NanoMuck stopped while this was running: outcome unknown. Start it again.`)

**It means:** The service stopped while the run was recorded as running: a restart, a crash, an installer, or
`Stop-Process`. The outcome is **unknown, and never shown as passed**.

**Try:** Read the run's log before deciding anything, then rerun on purpose. Nothing reruns by itself.

**Evidence:** the run's files under `.wafersmith`. Source: `daemon/nanomuckd/pipeline.py:919`;
`daemon/nanomuckd/jobs/manager.py:24`.

### T-44: The pipeline cannot start

**You see:** `A pipeline needs RTL inputs and an ASIC build` (or `A pipeline run is already active in this project`).

**It means:** **Run RTL to GDS** needs both a `design` and an `asic` section, and allows one pipeline run per project at a
time.

**Try:** Add them under **Project settings** (project switcher), or wait for or cancel the active run.

**Evidence:** the project file. Source: `daemon/nanomuckd/pipeline_runs.py:105`;
`daemon/nanomuckd/pipeline_runs.py:108`.

## 4. Toolchain pins

These refer to a project's `nanomuck.lock.json`. Background and the full text of a refusal:
[TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md#6-a-refused-run).

### T-45: The run was not started because the toolchain differs from the pin

**You see:** `but the installed toolchain differs, so the run was not started` (HTTP 409; the message lists the exact versions
on both sides).

**It means:** The project is pinned to a toolchain bundle and what is installed does not satisfy it. Nothing was started.

**Try:** An ASIC build opens a dialog with the choices; one that is not possible says why. **Use this PC's tools from now
on** rewrites only the lock file. **Run once with this PC's tools** is recorded as custom and unverified: it does not
reproduce the sender's result. Do not delete the lock just to get past it unless you accept an unpinned run. The pipeline
panel and the build experiments show the message as text: start **Build ASIC** to get the dialog. While no Linux tools
are installed the build says that LibreLane was not found instead, without a dialog: open **Runtime Setup** first.
See [TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md#6-a-refused-run).

**Evidence:** `environment.json` of the run (after a custom run); the message. Source:
`daemon/nanomuckd/toolchains/resolve.py:495`.

### T-46: The toolchain lock cannot be used

**You see:** `cannot be used, so the run was not` started, naming `nanomuck.lock.json` (or `written by a newer NanoMuck`).

**It means:** The lock is not valid JSON, does not match its schema, is a link out of the folder, or was written by a newer
NanoMuck. The app never edits a lock it cannot read.

**Try:** Restore the file from version control, or ask the sender for it. The dialog that **Build ASIC** opens can also
replace it deliberately (**Use this PC's tools from now on**), when your installed tools equal a known bundle. A lock from
a newer release needs the newer app.

**Evidence:** the message lists the exact problem. Source: `daemon/nanomuckd/toolchains/resolve.py:487`;
`daemon/nanomuckd/toolchains/lock.py:135`; `daemon/nanomuckd/toolchains/lock.py:32`.

## 5. Projects, sharing and recorded runs

### T-47: Invalid project descriptor

**You see:** `Invalid project descriptor at` a place, then a reason. Or `The project file` with its name and `cannot be read`, then the
line and what is wrong there.

**It means:** In the first case the project file does not match `schemas/project.schema.json`. Almost every object is closed: an extra key is an
error, and so is a `schemaVersion` other than 1. In the second case the file is damaged: a comma is missing, only half of it was written,
or another program saved it in another form than UTF-8.

**Try:** The window that says it shows the text with the line. Correct it and press **Save and open**, or press **Use good settings** when that button is
there ([A project that does not open](user-guide/PROJECTS.md#a-project-that-does-not-open)). A project from a newer NanoMuck says `1 was expected` at
`schemaVersion`: update the app. See [PROJECT_FORMAT_AND_UPGRADE_POLICY.md](PROJECT_FORMAT_AND_UPGRADE_POLICY.md).

**Evidence:** the schema; the message. Source: `daemon/nanomuckd/projects/service.py:128`; `daemon/nanomuckd/projects/plain_errors.py:70`.

### T-48: Project settings changed on disk

**You see:** One of three, depending on where you save:

* in the project settings: `Project settings changed on disk. Reload before applying.`
* in the other forms that save settings, such as the build constraints, the analog settings, Tiny Tapeout, wafer.space and the chip
  planner: `The project file was changed outside this form, so your change was not saved.`
* in the editor: a question with the title `The file was changed elsewhere`.

**It means:** The file was changed by Git, another program or another window after it was read here. Nothing was written over
it.

**Try:** In the project settings, choose **Discard edits & reload** and make your change again. In the other forms the file has been
read again: check the values and save once more. In the editor, **Keep my text** replaces the file with your text, **Load the file**
drops your text, and **Cancel** changes nothing.

**Evidence:** the file's modified time. Source: `daemon/nanomuckd/projects/service.py:99`; `app/src/App.tsx:1418`;
`app/src/App.tsx:1461`.

### T-49: Choose a NanoMuck project

**You see:** `Choose a NanoMuck project: a file that ends in .nanomuck, or in` `.sbproj from an older version.`

**It means:** The path is a folder, or a file of another kind.

**Try:** Open the project file inside the project folder. It ends in `.nanomuck` or `.sbproj`.

**Evidence:** the file name. Source: `daemon/nanomuckd/projects/service.py:313`.

### T-50: Importing a shared ZIP fails

**You see:** One of these in **Open a shared project (ZIP)…**: `This is not a ZIP file, or it did not arrive whole`,
`This ZIP was not made with Share project in NanoMuck`, `There is no NanoMuck project in this ZIP`,
`… in this ZIP was changed or damaged`,
`The project file … cannot be used by this version of NanoMuck`, `… exists already. Choose a new folder`,
`There is no folder …`, `… belongs to the project …`, `NanoMuck cannot write to …`, or
`The project path would be too long for Windows`.

**It means:** The ZIP or the place for it failed a check, and the message names the file or folder. Nothing was left behind.

**Try:** For a damaged or changed ZIP, copy it again and compare its SHA-256 with the sender's. A ZIP that was not made with
**Share project…** is an ordinary one: extract it and open its project file. When there is no project in it, ask the sender
to use **Share project…**. A project file that cannot be used can come
from a newer NanoMuck: ask the sender which version they have. A project cannot stand inside another one: choose the
folder that the message names. Otherwise choose a **new** folder name, or a shorter folder that exists, for example
`C:\chips`.

```powershell
Get-FileHash .\project.zip -Algorithm SHA256
```

**Evidence:** the sender's checksum. Source: `daemon/nanomuckd/design_suite.py:573`;
`daemon/nanomuckd/design_suite.py:527`; `daemon/nanomuckd/design_suite.py:502`;
`daemon/nanomuckd/design_suite.py:507`; `daemon/nanomuckd/design_suite.py:661`;
`daemon/nanomuckd/projects/parent_folder.py:102`.

### T-51: Creating a shared ZIP fails

**You see:** `Hidden files and folders are not shared.`, `Programs are not shared.`, `A ZIP holds at most 64 MiB`,
`A ZIP holds at most 2000 files` or `Review selected files and redistribution rights before sharing`.

**It means:** You selected a hidden file or folder, a key, an executable, a DLL or a ZIP; or more than 64 MiB or 2000
files; or you did not tick the review box.

**Try:** Remove those files from the selection, share large outputs separately, and tick the box once you have reviewed
the selection. A hidden file or a key that the project needs is marked `cannot be shared` in the list. See
[section 6 of the policy](PROJECT_FORMAT_AND_UPGRADE_POLICY.md#6-sharing-a-project-so-another-user-can-reproduce-it).

**Evidence:** the panel's file list. Source: `daemon/nanomuckd/design_suite.py:293`;
`daemon/nanomuckd/design_suite.py:295`; `daemon/nanomuckd/design_suite.py:448`;
`daemon/nanomuckd/design_suite.py:430`; `daemon/nanomuckd/design_suite.py:425`.

### T-52: The runs of a copied or moved project do not count

**You see:** After copying or moving a project folder, the Overview shows its results as not run, the guide shows those
steps to do, and the Runs tab and Run review do not list the earlier runs. The Overview and the Runs tab say how many
`… earlier runs came with this folder and are not counted here.` with `Show in Results`, which lists them under
`Earlier runs from another folder`. Run review and the pipeline panel name them too, without the button.

**It means:** A run record names the folder it was made in and counts only there, so a record that came with someone
else's project cannot pass as yours. **Results** lists such records, read-only, under **Earlier runs from another
folder**: you can open their files, and the saved outcome is shown only as recorded there. They do not count in the
Overview, the guide, sign-off or exports. Block builds that came with the folder must be built again here: until then
chip assembly says the block has not been built. 0.5.0-beta.2 and earlier releases do not list earlier runs at all.

**Try:** Run again to get a result for this folder. The app asks first whether you trust the project, because the question
is asked once per folder. For blocks, search (Ctrl+Shift+P) for **Build block** and build each one before the top build. A folder returned to its exact old path lists its runs as before.

* A record that differs from the folder only in letter case or slashes (for example after a case-only rename) says
  `Recorded under a different spelling of this folder's path`. Pipelines, the Inference lab, chip assembly and
  **Latest gate schematic** treat it as this folder's, so they can show or use it while Results lists it as earlier:
  a block built here does not have to be built again for the top build. The job lists, the Overview, the guide,
  sign-off and exports compare the path as written and do not count it. Chip assembly and **Latest gate schematic**
  also look past a `\\?\` prefix, as left by opening the project file through such a path.
* Files that a record lists outside its own run folder are not shown, and the row says how many.
* A run folder with no `job.json` is not listed at all. **Latest gate schematic** and cross-probing can still use its
  netlist, in a copy too.
* Results lists the newest 500 earlier runs and says how many more there are.
* History that a `.wafersmith` or `runs` link or junction keeps **outside** the project folder is not listed,
  and chip assembly takes no block build from it (it says the block has not been built).
* Open tabs of an earlier run come back when the project is opened again. If a file does not load after the service
  restarted, choose **Refresh** in Results.
* A ZIP made with **Share project…** carries no run history.

**Evidence:** `<project>\.wafersmith\runs\<job>\job.json` (its `projectRoot`). Source:
`app/src/components/EarlierRuns.tsx:26`; `app/src/components/EarlierRuns.tsx:30`; `app/src/components/EarlierRuns.tsx:90`;
`daemon/nanomuckd/earlier_runs.py:63`; `daemon/nanomuckd/blocks.py`;
`daemon/nanomuckd/job_records.py`.

## 6. Install, first start and upgrade

### T-53: Windows says the publisher is unknown

**You see:** Windows SmartScreen says the publisher is unknown. The release notes say: `The installer is UNSIGNED.`

**It means:** The installer is not signed. A matching checksum shows that the file is the one the list was made for, not who made it.

**Try:** Check the file against `SHA256SUMS.txt` **from the same release**. Never turn off Windows security to run it. The
build manifest records `signatureStatus`. [INSTALL.md](user-guide/INSTALL.md) goes through the installation step by step.

On some new Windows 11 PCs Smart App Control blocks unsigned programs. If it blocks this one, this version cannot be used
on that PC. Do not turn it off. (Not yet checked on such a PC.)

```powershell
Get-FileHash .\NanoMuck_<version>_x64-setup.exe -Algorithm SHA256
```

**Evidence:** `SHA256SUMS.txt` and the installer's `.manifest.json`. Source: `docs/RELEASE_NOTES.md:5`;
`scripts/build-windows.ps1`.

### T-54: An upgrade did not finish

**You see:** The installer of a newer version stops. For example you chose **Cancel** at
`NanoMuck is open. Save your files and close its window` or at
`The NanoMuck background service is still running.`, or it reports a file that it cannot replace. Or the window
still shows the old version after the upgrade.

**It means:** The program files were not all replaced. The old background service was still running and kept its file in use,
or the installer was closed too early. An upgrade changes the program only: your projects, their recorded runs, the
setup record and the Linux environment are not part of it.

**Try:**

1. Let builds finish, save your files and close NanoMuck.
2. Run the **same** installer again. If it says that NanoMuck is open, close its window and choose **Retry**. When
   it asks to stop the background service, choose **OK**. This stops a build or simulation that is still running.
3. If it stops again, restart Windows and run the installer once more before you start NanoMuck.
4. If it recommends to uninstall the older version first, choose **Do not uninstall**: the uninstall is not needed. If
   NanoMuck still does not start, uninstall it in the Windows Settings and run the installer again. Leave **Delete
   the application data** unticked: it also deletes your work in the Learn course.
5. Look at **About NanoMuck & tool versions** (menu button, **Help**): it shows the version you have.
6. Do not unregister the Linux environment `NanoMuck` (or `Wafersmith` or `SiliconBench`, if it was set up under an earlier name of the program). It would delete the tools and does not help here.

*Not yet verified*: no upgrade was interrupted on purpose. To go back to the older version, see
[ROLLBACK_AND_RECOVERY.md](ROLLBACK_AND_RECOVERY.md#if-an-upgrade-fails).

**Evidence:** the details in the installer's own window, and the version that **About** shows. Source:
`src-tauri/windows/hooks.nsh:37`; `src-tauri/windows/hooks.nsh:63`.

## 7. The window and the first project

### T-55: Something in this window stopped working

**You see:** The whole window shows `Something in this window stopped working.` with **Reload the window** and **Copy the
error details**.

**It means:** A part of the window met data or a state that it cannot draw. The files you saved are not affected, and a run
that was started goes on in the background service.

**Try:**

1. If the page shows unsaved text of yours, choose **Copy** under it and paste it somewhere safe first. A reload loses it.
2. Choose **Reload the window**. Your project opens again.
3. If the page comes back, choose **Open without this project**. The project stays as it is, and the start screen opens.
   Try another project, or a new Counter, to see whether the fault belongs to that project.
4. Choose **Copy the error details** and send them with your report. They hold technical text and can hold folder names:
   read them first.

**Evidence:** the copied error details. Source: `app/src/components/AppErrorBoundary.tsx:42`;
`app/src/components/AppErrorBoundary.tsx:53`.

### T-56: The parent folder cannot be used

**You see:** Creating a project says one of these: `does not exist.` after the name of a folder,
`Windows does not allow NanoMuck to write in` a folder, `There is not enough free space on the disk of` a folder,
`belongs to the project` after the name of a folder, or `Enter the full path of the parent folder`. **Import RTL / FPGA →
ASIC** says `belongs to the project` too.

**It means:** The project goes into a new folder inside the parent folder, and NanoMuck cannot write there, or the parent
folder is inside another project: the new files would belong to both. Nothing was created.

**Try:** Choose **Create this folder** when the card offers it: it makes that one folder and nothing above it. Otherwise use
**Browse** and pick a folder of your own. The folder that is filled in at the first start, `NanoMuck` in your home
folder, needs no step: it is made with the first project. For a folder inside another project, choose the folder that the
message names. RTL that lies inside another project: copy its folder to a place outside, and import the copy. The message
also names the project file: if it only lies there by mistake, move it to another folder.

**Evidence:** the folder in Windows Explorer. Source: `daemon/nanomuckd/projects/parent_folder.py:28`;
`daemon/nanomuckd/projects/parent_folder.py:39`; `daemon/nanomuckd/projects/parent_folder.py:42`;
`daemon/nanomuckd/projects/parent_folder.py:102`; `daemon/nanomuckd/projects/parent_folder.py:119`.

## What this page does not cover

* **A PC without Microsoft's WebView2.** The app needs it and Windows 11 normally has it. If it is missing, the installer
  downloads it from Microsoft and installs it, so the PC needs the Internet then. If that fails, the installer stops
  and says that it failed to install WebView2; connect to the Internet and run it again. The installer is configured
  that way (`src-tauri/tauri.conf.json:45`). *Not yet verified* on a PC without WebView2 (checklist item INS-10).
* Anything that needs a clean machine to confirm: a restart in the middle of setup, virtualization turned off, a full
  disk, a real proxy, a non-English Windows ([FIRST_RUN.md](user-guide/FIRST_RUN.md#what-has-and-has-not-been-checked)).
* The repair plan and the diagnostics bundle (checklist item INS-8) are described in
  [TROUBLESHOOTING_TOOLS.md](user-guide/TROUBLESHOOTING_TOOLS.md), not in the entries above. Setup does not go on by
  itself after a restart of Windows: Runtime Setup opens, and you choose **Resume setup**
  ([T-16](#t-16-windows-has-to-restart)).
* Problems in the upstream tools themselves (LibreLane, Yosys, OpenROAD, KLayout, Magic, Netgen, Verilator): report them
  upstream and quote the tool's own message from the step log.

## About this page

Date 2026-11-24, version updated and read again against the source 2026-12-15. Source: version 0.5.0-rc.1. Checklist item QUAL-2 of the
[LTS release checklist](LTS_RELEASE_CHECKLIST.md). Written from the **messages the product really shows**: every
entry quotes text found in the source and names the file and line where it lives.

> **Status.** Evidence class S: written by reading the source and, for the readiness, setup, build and timing
> messages, from the recorded runs ([evidence ledger](evidence/ledger.json)). No entry was reproduced on a clean
> machine (class C) and none was reviewed by an independent tester (class I). *Not yet verified* is written
> wherever a step was not tried. Line numbers drift whenever a file changes: **search for the quoted text if the
> line has moved**. `tests/daemon/test_evidence_ledger.py` fails when a quoted message disappears from the file
> an entry cites, so a stale entry is found by a test and not by a user.

This page is also in the app: **Help**, **Troubleshooting** in the menu. The first run guide and the first chip guide are
beside it.
