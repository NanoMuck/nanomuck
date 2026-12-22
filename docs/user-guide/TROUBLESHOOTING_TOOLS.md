# When something does not work: repair, a diagnostics bundle, and the exact command of a run

NanoMuck gives you three tools for the day a build or the setup does not work. **Repair** says what is
wrong and runs the few fixes that are safe to run from the app. The **diagnostics bundle** collects what a
person needs to help you into one redacted zip file on your own disk. **Copy as command** gives you the
exact command a run was started with, so you can run it again by hand. None of them sends your data anywhere.

> **Status of this guide (0.5.0-rc.1; the checks below were made with 0.5.0-beta.1, and the names of the
> redesigned window were updated from the source).** Checklist items INS-8 (recovery) and UX-7 (every run offers
> its exact command), evidence class S: written from the source and tested from source with fakes of the
> runtime, the process list and `wsl.exe`. On one developer PC (Windows 11 Home Single Language, managed runtime
> installed) the real service was asked for the repair plan and for a bundle preview and a saved bundle, and
> only read: no repair was run there. **Not checked on a clean machine**, and no repair has been run against a
> real stuck distribution, a real killed setup or a real full disk. [What has and has not been checked](#what-has-and-has-not-been-checked)
> says exactly what that means.

## Where to find them

| What | Where |
| --- | --- |
| Repair and the bundle | The **Health** view of **Setup and health**: **Diagnostics and repair** in the command palette (`Ctrl+Shift+P`), or **Diagnostics bundle for a bug report**, which opens the same view at the bundle. In the menu, **Help → Create a diagnostic report** opens it at the bundle, and **Help → Setup and health** opens the **Setup** view beside it. With no project open, the same view opens as a dialog |
| Repair, from the readiness check | In the **Setup** view (**Setup readiness** in the command palette), the **Repair the runtime** button of the Linux runtime and Design tools parts opens the repair plan |
| The command of a run | **Run output** (*Technical command and log*), **RTL to GDS** (*Tools and technology → Command line used*), **Run review** and the **Results library** (*How this run was started*), and **Inspect ASIC run steps** (*Exact LibreLane command* and each step's *Recorded command*) |

## Repair

Open the panel and it reads the setup record and the tool checks (the same checks as the readiness panel;
nothing on your PC is repaired by looking, but asking the tools for their versions can make Nix
[download small things](RUNTIME_SETUP.md#the-internet-after-setup)) and lists, in the order they should be done, what it
found and what could fix it. A PC with nothing wrong says *Nothing to repair*. A part that could not be checked is
listed under *Could not be checked*, and nothing is assumed about it.

Each fix says what is wrong, the evidence for it, the exact command or the steps, whether it needs
administrator approval or a restart, and what it cannot lose. **Repair never deletes or moves your projects,
your recorded runs or any of your files, never deletes, unregisters or replaces the NanoMuck Linux
environment or any other WSL distribution, never shuts down WSL as a whole, never asks Windows for
administrator approval, never changes a Windows setting, and never sends your data anywhere.** The panel
lists this under *What repair never does*, and the tests scan the code and every call it makes for it.

### The fixes

There are eleven, and four of them run from the app. The other seven need something only you should do (a
download, administrator approval, a restart, space on your drive), so they are explained and left to you, with
the button that opens Runtime Setup. One button there starts them. Its name follows the state of the setup: **Resume
setup**, **Repair / verify** or **Repair (re-run setup)**.

| Fix | What is wrong | What it does | Runs from the app? | Restart / approval |
| --- | --- | --- | --- | --- |
| **Recreate NanoMuck's settings folder** | The folder that holds the setup record, the logs and the repair log is gone (a clean-up tool removed it, say) | Creates the empty folder and its `logs` folder. Nothing else | Yes | None |
| **A file is where the settings folder should be** / **cannot write to it** | A file has the folder's name, or your account cannot write there | Nothing. Says what to do: rename or move the file yourself; let your account change files in the folder | No | None |
| **Mark the interrupted setup run as stopped** | The setup record says setup is running, but nothing is: the last update was over a minute ago and no process with `setup-wsl.ps1` or `provision-eda.sh` in its command line is alive. While the record says so, Resume setup and Verify stay disabled | Copies `runtime-setup.json` to `runtime-setup.before-repair-<time>.json` beside it, then records the run as stopped (its commands, its log and the install location are kept). Then you choose **Resume setup** | Yes | None |
| **Free up disk space** | Setup or a build stopped with *no space left on the device*, or the drive that holds the Linux disk has under 5 GB free | Nothing. You choose what to delete; repair never deletes files to make room | No | None |
| **Restart the Linux environment** | No tool answers (one program killed for lack of memory can leave WSL failing every session until the environment restarts), or the out-of-memory protection or the extra swap is set up but not running yet | `wsl.exe --terminate NanoMuck` (the managed distribution only), then asks the environment one question and says whether it answers. It starts again by itself | Yes | Stops what runs inside the environment: terminals and tool windows close. Save first. Waits for builds to finish |
| **Record that the tools pass now** | Every tool answers, but the setup record says the environment was never verified, is damaged, or still says the last setup run failed or that Windows has to restart. What the tools answer now outranks what the record says, as in the readiness check | The same check as the **Verify** button. Only if all tools answer, records *ready*. The old record is copied aside first | Yes | None |
| **Resume the setup that failed** / **Restart Windows, then resume setup** / **Resume setup** / **Set up the Linux environment** | The last setup run failed, WSL needs a Windows restart, Windows has restarted and setup is not finished, or WSL or the environment is not installed, and the tools do not all answer | Nothing here. Opens Runtime Setup | No | May need administrator approval; may need a Windows restart |
| **Wait until Linux answers again** | Some tools worked before and give no answer now, for example while a build needs the whole PC | Nothing here. Wait until nothing runs, then choose **Check again**. **Ask the tools again** in the search box asks only for the tools of the open project. If a tool still gives no answer, the button opens Runtime Setup, where you run setup again | No | None |
| **Re-run setup to install what is missing** | Some tools are not there or never answered, or the protections for large builds are missing | Nothing here. Opens Runtime Setup, where **Repair / verify** (**Repair (re-run setup)** while it says *Installed, not verified*) downloads and installs | No | Not expected: WSL is already installed |
| **Install or update the process kit (PDK)** | The project's PDK is missing, or at a different revision than this release pins | Nothing here. SKY130 is installed from Runtime Setup; GF180MCU and IHP SG13G2 have their own steps in [PDKS.md](../PDKS.md) | No | None |
| **Restart NanoMuck so window and service match** | The window and the background service are different builds | Nothing here. Close and reopen NanoMuck. If this stays, restart the computer: the background service can keep running after the window closes. If it still stays, run the newest installer; your projects and recorded runs are kept. | No | Restart NanoMuck |

### Running a fix

1. Choose the fix's button (for example **Restart the environment**). Nothing runs yet.
2. The panel shows **Before it runs**: every step, what it stops, and any restart. Choose **Run it**, or **Cancel**.
3. The panel says what happened in words (*Done*, *Nothing to change*, *Did not work*, *Not run*) and reads the plan again.

What the service enforces, whatever the window asks:

* It runs **only ids the plan lists right now**, only the ones that run from the app, and only after your
  confirmation (`acknowledged`). An id it does not know is refused (400); a known id that is not in the plan now, or
  one that is a step you take yourself, is refused (409).
* It **never runs while something is running**: a build, an RTL to GDS run, an experiment, a tool installation or
  Runtime Setup. A restart also waits for terminals and tool windows. A source that could not be read counts as
  running. While a runtime installation holds the service busy, repairs are refused like every other change.
* A setup record that changed under a minute ago is treated as running, and so is one when the process list could
  not be read: repair waits rather than guess. Staleness is proved again when the fix runs.
* Every fix is **idempotent**: run again, it finds nothing to do and says *Nothing to change*. Fixes run in plan
  order, and one that fails stops the rest (they are reported as *Not run*).
* Only one repair runs at a time, and it needs the IDE's own origin: a web page or a command-line client cannot start one.

### The repair log

Every fix that ran is written to `repair-log.json` in `%LOCALAPPDATA%\NanoMuck` (next to
`runtime-setup.json`): what, when it started and finished, how it ended, the command and the details. The panel
shows the newest 20 under *What repair has done on this PC*; the file keeps the newest 500. A damaged log is copied
aside (`repair-log.damaged-<time>.json`) before a new one is written, and the plan says so. The log is also an
entry of the diagnostics bundle.

## The diagnostics bundle

When a repair is not enough, or you want to report a problem, save a bundle and attach it to the bug report. It
is made on your PC, saved where you choose, and **nothing is sent**: the code that makes it imports no network
library, and a test fails if a socket is opened while a bundle is previewed and exported.

**If the window cannot reach the background service, there is no repair plan and no bundle:** the service makes both.
Attach its log instead: `%LOCALAPPDATA%\NanoMuck\logs\nanomuckd.log`, and `nanomuckd.log.1` beside it if it
is there. Only the secrets of terminals are blanked in these files. They can name files and folders, so read them first.
[T-01](../TROUBLESHOOTING.md#t-01-cannot-reach-the-nanomuck-service) says how to get the service back.

1. Choose **Preview what would be saved**. This writes nothing. Each file is listed with its size, a checkbox, what
   was replaced in it, and a button that shows its redacted text.
2. Untick what you would rather not share. A file with nothing to save is shown with the reason and cannot be ticked.
3. Choose the folder with **Choose folder…** (or type it in the field), then **Save bundle…**. If no folder was
   chosen yet, **Save bundle…** opens the folder dialog first. The zip is written there and the panel shows its
   path. **Open the zip and read it before you share it.**

### What is inside

| File | What it holds |
| --- | --- |
| `versions.json` | The app, service and runtime versions and builds, whether the service is packaged, the managed distribution |
| `platform.json` | Windows build and edition, processor, memory, WSL version, virtualization, free disk, the PC check of Runtime Setup, the *names* (not the values) of proxy variables that are set |
| `readiness.json` | The five readiness parts with their evidence |
| `doctor.json` | Every tool's answer and the runtime protections the doctor checks |
| `toolchains.json` | The toolchain bundles this app knows and what the runtime has installed |
| `locks.json` | The toolchain pin state of the projects with recent runs (not their sources) |
| `setup-record.json`, `setup-log.txt` | The Runtime Setup record, and its log lines (up to 500) |
| `jobs.json` | Recent run **records**: kind, status, times, tool versions, the commands as run, the settings digest, the error and the last log lines (10 runs and 80 lines each by default; the service allows up to 25 and 400) |
| `pipelines.json` | Recent RTL to GDS run records and the toolchain environment each recorded |
| `daemon-log.txt` | The last 300 lines of the service's log file. The app's own service writes one; a service started from a command line does not |
| `repair-log.json` | What repair did and when |
| `README.txt`, `manifest.json` | Always: what the bundle is and how to check it; every file with its size and **SHA-256** |

**What is never inside:** your project source files, testbenches or constraints; waveforms, layouts (GDS) or any other
output of a run; passwords, tokens or keys; anything from outside NanoMuck's own records and logs. A file over
512 KB after redaction is dropped with a reason (a log is cut to its end instead).

### What is replaced

Redaction works **by pattern, and is not a guarantee**.

| Replaced | Example | Becomes |
| --- | --- | --- |
| User names in paths | `C:\Users\ada\Documents` | `C:\Users\<user>\Documents` |
| Your home folder | `C:\Users\ada\chips` | `~\chips` |
| Your user name | `Logged in as ada` | `Logged in as <user>` |
| This computer's name | `DESKTOP-4F2A` | `<machine>` |
| The folder of the Linux disk | `D:\NanoMuck\wsl` | `<wsl-location>` |
| E-mail addresses | `ada@example.org` | `<email>` |
| IPv4 and IPv6 addresses (loopback and version numbers stay) | `10.1.2.3` | `<ip>` |
| Hardware addresses, Windows account ids | `aa:bb:cc:dd:ee:ff` | `<mac>`, `<sid>` |
| Proxy settings | `HTTPS_PROXY=http://proxy.corp:8080` | `HTTPS_PROXY=<proxy>` |
| Tokens and secrets: `Bearer` tokens, well-known key formats, URL credentials, private keys, and the value of any field named token, secret, key, password and the like (also the value after `--password`) | `Authorization: Bearer abc...` | `Authorization: Bearer <secret>` |
| The organisation in a OneDrive folder name | `OneDrive - Acme Ltd` | `OneDrive - <org>` |

**What stays as written:** project names, file and folder names, and the text of tool messages. A name shorter than three
characters is not replaced on its own. Account names of several words, with an apostrophe or with brackets are replaced in paths;
one with a bracket that is not closed, or with a quotation mark at the edge of a word, can be replaced only in part.
That is why the preview shows everything first, and why the panel says to read it.

### Where it may be saved, and how to check it

* Not inside any project's `.wafersmith` folder, and not inside the NanoMuck installation or settings folder
  (the service refuses both, also through a link). Choose Documents or the Desktop.
* The file is `nanomuck-diagnostics-<UTC time>.zip`, or `...-2.zip` and so on if that name exists: **a bundle never
  overwrites another file**, and a bundle that cannot be finished leaves no broken file behind.
* What is saved is exactly what was previewed (the preview is kept for 15 minutes; after that the bundle is made
  again and the panel says so). The zip is deterministic: the same entries give the same bytes, apart from the
  `createdAt` field of `manifest.json`.
* To check a file against the manifest in PowerShell:

```powershell
Expand-Archive .\nanomuck-diagnostics-20261124T100000Z.zip -DestinationPath .\bundle
Get-Content .\bundle\nanomuck-diagnostics\manifest.json | ConvertFrom-Json | Select-Object -ExpandProperty entries
Get-FileHash .\bundle\nanomuck-diagnostics\versions.json -Algorithm SHA256
```

## Copy as command

Beside every command NanoMuck recorded for a run there is a **Copy command** button.

* **Exact.** The recorded argument list, each argument quoted so the shell reads it back as that one argument:
  spaces, quotes, dollar signs, semicolons, accented letters and empty arguments included. Nothing is added,
  reordered or shortened. A test reads four hundred generated awkward argument lists back through a reader for
  each shell and compares them with the originals.
* **PowerShell or bash.** A switch above the command chooses the quoting; it applies to every command on the page
  and is remembered. PowerShell's single quotes are literal; a program name that needs quotes is called with `&`.
  The tests check how each *shell* reads the line back. How a *program* receives a double quote inside an argument
  is up to the PowerShell version: Windows PowerShell 5.1 and PowerShell before 7.3 change them on the way to a
  program, newer versions pass them as written. Recorded arguments rarely contain any.
* **No secrets.** The value after a password, token or key flag, a `NAME=value` whose name says so, a credential in a
  URL and well-known token formats are replaced by `<secret>` before the command is shown or copied, and the control says
  how many were hidden. A run's own arguments rarely hold any; this is a safeguard, and it errs towards hiding.
* **Where it ran.** The record is the argument list only. The tools live in the Linux runtime: run the command from a
  NanoMuck terminal, or from PowerShell after `wsl.exe --distribution NanoMuck --` (or `Wafersmith` or `SiliconBench`, if your Linux environment has an earlier name). A build's command is
  relative to its folder: **How this run was started** says which one (next to its configuration, `config.json`), and
  that on Windows the build itself works on a scratch copy of it. Environment variables are not recorded.
* **Settings.** **How this run was started** also shows the *settings digest* (a hash of the project settings that kind
  of run reads; it is how NanoMuck decides a result is out of date) and, when the run kept its configuration,
  **Show exact settings (config.json)**, which opens that file. The RTL to GDS record links the resolved
  configuration (`resolved.json`) the same way. A run that kept only a digest says so; the project file holds today's
  settings, not that run's.

## The service's routes

For people who want the data without the panel. All routes are under the service's Host/Origin guard.

| Route | Does |
| --- | --- |
| `GET /api/v1/repair/plan` | `{generatedAt, overall, summary, items[], busy[], unchecked[], log[], logProblem, never[]}`. Each item: `{id, order, title, problem, evidence[], command, steps[], action: {kind, label, target}, executable, whyNotExecutable, needsElevation, elevationNote, needsRestart, restartNote, canLoseData, dataSafety, interrupts, blockedBy[]}`. Query: `appVersion`, `appRevision`, `descriptorPath`, `refresh`. Writes nothing |
| `POST /api/v1/repair/run` | `{actionIds, acknowledged, appVersion?, appRevision?, descriptorPath?}` answers `{ok, results[], log[]}`. IDE origin only; 400 unknown id or no acknowledgement; 409 not in the plan now, not runnable from here, something running, or a repair already running |
| `POST /api/v1/diagnostics/preview` | `{descriptorPath?, appVersion?, appRevision?, jobLimit?, logLines?, refresh?}` answers `{previewId, entries[], totalBytes, alwaysIncluded[], redaction, never[], network}`. Writes nothing |
| `POST /api/v1/diagnostics/export` | `{destination, include[], previewId?, ...}` answers `{path, fileName, bytes, sha256, manifestSha256, entries[], skipped[], fromPreview, nextStep}`. IDE origin only; 400 unknown item, no usable folder or a refused folder |

The two routes that change something need the IDE's own origin, so they are meant for the app. The read-only ones
work from a command line:

```powershell
Invoke-RestMethod http://127.0.0.1:8765/api/v1/repair/plan | ConvertTo-Json -Depth 6
Invoke-RestMethod -Method Post http://127.0.0.1:8765/api/v1/diagnostics/preview -ContentType application/json -Body '{}'
```

## What has and has not been checked

Checked (class S, from source on a developer PC):

* The repair plan has a test for every one of its ten items, run against fakes of the runtime, the process list,
  `wsl.exe` and the setup record's host; the four fixes are tested for idempotency, refusal while something runs,
  unknown and unlisted ids, and a failure that stops the rest. Code scanning and a run of every fix with deletion
  patched to fail the test show that nothing is deleted, moved or run outside the one `wsl.exe --terminate` call.
* The redaction is tested with a corpus of 66 spellings (home folders in every slash style, other users' names, names of
  several words, with an apostrophe or with brackets, the Linux disk's folder, addresses, secrets, and things that must stay: versions, digests, loopback). A bundle built
  from a PC with a planted user, machine name, e-mail, address, token and password contains none of them, and no
  source, waveform or layout marker.
* A real service on one developer PC answered the plan (*Nothing needs repairing: every check passed just now*) and a
  preview of 12 entries (7 with something to save, 5 with a reason why not), and a bundle saved from those 7 entries
  contained neither that PC's user name nor its computer name. No repair was run there.
* The panel, the quoting for both shells and the copy control are tested in a browser-like environment with a fake clipboard.

**Not checked:** any of this on a clean machine (class C); a repair against a real stuck distribution, an interrupted
setup process or a full disk; the bundle on a PC with other user, proxy and OneDrive set-ups than that one; whether a
person who is not on the team can follow the panel (class I). Redaction by pattern cannot know a secret it has no
pattern for: read the bundle before you share it.
