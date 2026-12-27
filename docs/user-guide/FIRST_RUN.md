# First run: from a fresh install to a first build

This guide takes you from the installed app to your first layout, in [eight steps](#the-path-in-eight-steps). This path was tried on one PC only:
see [About this page](#about-this-page).

NanoMuck does not say **Ready to build** because a folder exists or a file says so. It checks five
separate things, each by asking the thing itself, and shows them one by one with what to do about the
ones that are not fine. This guide walks the first-run path and explains every state and every button.

## What you need

| Need | Why | What NanoMuck does about it |
| --- | --- | --- |
| Windows 11, 64-bit Intel or AMD (x64) | The only system this release is tested on. Windows 10 version 2004 or newer can run WSL2 but is not a tested system; ARM is not supported | *Check this PC* says which case you are in |
| Hardware virtualization turned on in the PC's firmware (Intel VT-x, AMD SVM) | WSL2 cannot start without it | *Check this PC* reads it where Windows allows and says "unknown" when it cannot tell |
| About 20 GB free on a local NTFS drive for the Linux environment (40 GB recommended) | The Linux environment is a virtual disk file | Reads the free space of the folder you chose; see [How much disk space is enough](#how-much-disk-space-is-enough) |
| About 8 GB of memory available to WSL for large designs | Large builds were measured with 8 GB; small designs such as the Counter need less | Reads installed memory and the limit in `.wslconfig` |
| Internet access, during setup and afterwards | Setup downloads several gigabytes of packages and the PDK. Later, most tools check for small downloads when they start ([the internet after setup](RUNTIME_SETUP.md#the-internet-after-setup)) | Names proxy settings it can see; see [Proxies and restricted networks](#proxies-and-restricted-networks) |
| Windows administrator approval once, if WSL is not turned on yet | Turning on a Windows feature is a system change | Windows shows its own prompt when setup needs it; a restart may follow |

Time: the only measurement is about 6 minutes from a PC that already had WSL turned on, on one machine
and run once. A first install on a slower connection or a PC that needs a restart takes longer.

## The path in eight steps

| Step | What you do | What you should see |
| --- | --- | --- |
| 1 | Install NanoMuck and open it: [Install](INSTALL.md) has the steps, the warnings of Windows and when to stop. The installer is not signed; never turn off Windows security to run it. On some new Windows 11 PCs Smart App Control blocks unsigned programs. If it blocks this one, this version cannot be used on that PC. Do not turn it off. (Not checked yet.) | The start screen. The first start can be slow. If the window cannot reach its background service, a dialog says why |
| 2 | Look at the **Setup** banner at the top of the start screen. It names the first thing that blocks a build and offers the one next action | For example *Blocked: Linux runtime (WSL2)* with **Set up the runtime** |
| 3 | Optional: choose **Details** on the banner, or search (Ctrl+Shift+P) for **Setup readiness**. In an open project this is the **Setup** view of **Setup and health** | The five parts, each with a state, one sentence and its actions |
| 4 | Optional: under *Check this PC before installing* choose **Check this PC**. Runtime Setup shows the most important of these checks by itself | Windows, WSL, virtualization, folder, disk, memory and proxy, each with a message and a next step |
| 5 | Choose **Set up the runtime** (or, after a passing PC check, **Continue to Runtime Setup with this folder**). A folder is filled in; change it now if you want another one, because it stays after the installation. Read the checks of this PC. **Review plan** shows the exact commands. Then choose **Install runtime** | Nothing is installed until you choose Install runtime. Then you see the current step, the time and the last line of the log. Windows may ask for administrator approval |
| 6 | If setup asks for a restart, choose **Restart** in Windows, not **Shut down**, and open NanoMuck again | Runtime Setup opens once and says *Windows has restarted. Choose Resume setup to continue.* If you are typing or have a dialog open, a message offers it instead: choose **Open Runtime setup** there. Setup does not go on by itself |
| 7 | Wait until the banner is gone. The start screen has the sample Counter Lab selected and a **Parent folder** filled in: `NanoMuck` in your home folder, or the projects folder of the IDE settings. Keep it or choose another one, then choose **Create project** | The project opens, with its guide in the Explorer. `NanoMuck` in your home folder is made with it; for another folder that does not exist the card offers **Create this folder** |
| 8 | Search (Ctrl+Shift+P) for **Simulate RTL**, then for **Build ASIC** ([ASIC flow](ASIC_FLOW.md)) | The waveform, and after the build the layout (a GDSII file). They open by themselves. While you type or work in the editor, a message offers them instead. **Results library** opens them again later |

What to do next: [Examples](EXAMPLES.md) lists the samples by area and says where to start.

**Ready to build** is about your computer, not your design: it does not mean a design will pass its
checks, and it is not foundry or shuttle acceptance.

A project that this version made here from a template runs without a question. Every other project, for example one
that somebody sent you or your own from an older version, asks once **Run code from this project?** before anything of
it runs: [Trusting a project](WORKSPACE.md#trusting-a-project).

## The five parts and their states

Each part has its own state. A state is always shown with an icon and a word, never by colour alone.

| State | What it means |
| --- | --- |
| **Ready** | Checked just now and fine |
| **Needs attention** | Works, but something is off that you should look at |
| **Blocked** | Cannot work until this is fixed |
| **Working** | A setup run is changing it right now |
| **Not checked** | The check did not finish or the fact could not be read, so nothing is assumed |

**How the overall answer is decided.** *Ready to build* appears only when all five parts are Ready.
A part that is Not checked is never counted as Ready. If any part is Working, the answer is *Setting up*;
otherwise, if any part is Blocked, *Blocked*; otherwise *Needs attention* or *Could not check*. The banner
names the first part that stops the answer and offers its one next action.

**How current it is.** The panel reads the state when the app connects, when you change project, when
you choose **Check again**, and every few seconds while setup is working. While tools give no answer it asks
again after 15 seconds, 30 seconds and one minute, and then every five minutes. The service remembers each
answer for about five seconds, so a second look does not start the tools again; **Check again** skips
that memory. Each check has a time limit; one that runs over says *Not checked* with the reason.

**What a check never does.** Reading readiness never installs a missing tool and never repairs anything. The only
thing this feature ever writes is the setup record, and only after you choose **Verify** (or **Check
again** on a part, which is the same explicit verification) and every tool answered. A check does start the tools to ask
for their versions, though, and most of them start through Nix, which can then renew its package index and download small
helper programs ([the internet after setup](RUNTIME_SETUP.md#the-internet-after-setup)).

## The app

*Is the window you are looking at the same build as the background service it talks to?* The window
reports its own version and build revision with every check and the service compares them with its own.

| State | What it says | What to do |
| --- | --- | --- |
| Ready | The window and the service are the same build | Nothing |
| Needs attention | Different versions, or built from different commits | Close and reopen NanoMuck. If this stays, restart the computer: the background service can keep running after the window closes. If it still stays, run the newest installer; your projects and recorded runs are kept. The installer replaces the window and the service together |
| Not checked | The window did not say which build it is, or a build revision could not be read on one side. Installed builds record one; a source checkout without git cannot | Nothing to fix; the two builds are simply not confirmed identical |

A build made from a working tree with uncommitted changes is marked `-dirty`; it still matches the
service when the commit matches, and the sentence says so.

## The service

*Is the background service answering?* This check is served by the service itself, so if you can read
it, the service is running. It shows the version, the build, the API version and how long it has been up.
It proves nothing about the tools; the next three parts do that.

If the window cannot reach the service at all, it says **Blocked: Background service** by itself and
every other part is Not checked. Close and reopen NanoMuck. If this stays, restart the computer: the
background service can keep running after the window closes. If it still stays, run the newest installer;
your projects and recorded runs are kept.

## The Linux runtime

*Does a Linux environment exist that the design tools run in, and does it work right now?* On Windows
NanoMuck keeps a private Ubuntu inside WSL2, called `NanoMuck`, in a folder you choose. It never
touches your other WSL distributions, and it leaves the default WSL version of this PC alone.

Ready is decided by **checking**, not by a file: the environment exists and every one of the ten tools
answered its version command a moment ago, so a distribution that exists but was never verified is not
called ready. The *Setup record* row in the details shows what setup wrote down; it is evidence, not the
verdict.

| State | What it says | What to do |
| --- | --- | --- |
| Blocked | WSL is not installed | **Set up the runtime**. Windows may ask for administrator approval and a restart |
| Blocked | The `NanoMuck` environment is not installed yet | **Set up the runtime** |
| Blocked | Windows has to restart to finish enabling WSL | Restart, reopen NanoMuck, choose **Resume setup**. What is already installed stays |
| Blocked | Setup is not finished: Windows has restarted | **Resume setup** |
| Blocked | The last setup run failed (the error is quoted) | **Resume setup**. The setup log in Runtime Setup shows what happened |
| Working | Setup is running (the step is shown) | Wait, or **Watch progress** in Runtime Setup. You can close that window: setup goes on, and a message tells you when it has ended |
| Needs attention | Installed, but a tool is missing, or gives no answer after a setup that did not finish | **Check again** (looks only) or **Repair the runtime** (opens the [repair plan](#what-each-button-does)) |
| Needs attention | The tools answer, but the protections that keep large builds alive are missing (out-of-memory policy, extra swap) | **Repair the runtime**. Small designs such as the Counter still build |
| Not checked | The check failed or timed out. The first check after Windows starts can be slow because WSL has to start | **Check again** |
| Not checked | Installed, but some tools gave no answer: Linux may be busy, for example with a build | Nothing: NanoMuck asks again by itself. If it stays when nothing runs, **Repair the runtime** |
| Ready | The Linux environment is installed and every tool answered just now | Nothing |

**Linux stays awake while you work.** Windows stops the Linux environment about 15 seconds after its last
program, and starting it again takes a few seconds. So while a NanoMuck window is open, one tiny program keeps
it awake until ten minutes after its last use. Linux keeps its memory for that time. The program starts only
after something has used Linux. The questions the window repeats by itself do not count as a use. It ends half a minute after you close the window, and `wsl --shutdown` ends it at once.

On a Linux computer the tools run directly and this part checks that they answer. Linux is not a
supported installation target in this release.

**Interrupted setup.** If the setup record says setup is working, no run of this service is behind it (the
app, the service or the PC stopped), and Windows has started since the last record or nothing has been
recorded for 30 minutes, Runtime Setup says **Stopped** with the words *Setup was interrupted* and **Resume setup** is offered. The 30 minutes is a
judgement, not a measurement: a very long silent step in a setup that outlived a restarted service can be
called interrupted before it is.

**Runtime Setup's own headline.** Runtime Setup shows what the setup record says. A distribution that
exists but whose tools nobody verified reads **Installed, not verified** and offers **Verify**; the
record becomes *ready* only after a completed setup run or a Verify that passed. If the tools failed
since, the headline reads *Ready, but N of 10 tools did not answer* rather than plain Ready.

## The tools

*Does every required tool answer, and with what version?* Ten programs: Verilator, LibreLane, Yosys,
OpenROAD, KLayout, Magic, Netgen, Xschem, ngspice and CACE. Each is started with its version flag, in the
Linux environment, and has to answer; the version it printed is shown under **Details**. This is the same
set of checks as `siliconbench-toolchain-doctor`, the script setup runs before it records *ready*.

| State | What it says | What to do |
| --- | --- | --- |
| Blocked | A tool a digital build needs is missing, or gives no answer after a setup that did not finish (Verilator, LibreLane, Yosys, OpenROAD, KLayout, Magic, Netgen); the missing ones are named | **Repair the runtime** opens the [repair plan](#what-each-button-does). **Repair / verify** in Runtime Setup installs what is missing |
| Needs attention | The digital tools are there; only analog tools are missing (Xschem, ngspice, CACE) | Digital builds work. The analog and mixed-signal labs need them: **Repair the runtime** |
| Blocked | No tool can run until the Linux runtime is installed | Fix the Linux runtime first |
| Working | The tools are being installed; they are checked when setup ends | Wait |
| Not checked | The check timed out or failed; the reason is shown | **Check again** |
| Not checked | Some tools gave no answer: Linux may be busy. **Details** shows what each one said when it last answered | Nothing: NanoMuck asks again by itself. If it stays when nothing runs, **Repair the runtime** |
| Ready | All ten answered with their versions. If Ubuntu installed another Verilator than 5.020, the one this release was checked with, the row says so | Nothing. If the lock file of a project records another Verilator than yours, only a run of the **RTL to GDS** panel that also simulates is refused ([which runs compare what](../TOOLCHAIN_PINNING.md#5-resolving-before-a-run)) |

## The PDK

*Is the process kit your project uses installed, at the revision this release was tested with?* The PDK
is the foundry's data for a manufacturing process. The part checks the PDK of the open project (SKY130A
when no project is open): that it is installed in the Linux runtime, that its cell libraries and, where
the node has them, its analog simulation models are there, and that the installed revision equals the
revision this release pins. The pinned and installed revisions are listed in full under **Details**.

| State | What it says | What to do |
| --- | --- | --- |
| Blocked | The PDK is not installed in the Linux runtime (or the runtime is not there to hold it) | SKY130: run Runtime Setup with the SKY130 option ticked. GF180MCU and IHP SG13G2 are optional downloads (583 MB and 407 MB; unpacked they need more room): [Installing GF180MCU and IHP SG13G2](../PDKS.md#installing-gf180mcu-and-ihp-sg13g2) |
| Needs attention | Installed at another revision than the one this release pins (both are shown), or parts of it are missing | Builds use the installed revision, so results may differ from the ones this release was tested with. Re-running setup installs the pinned one |
| Needs attention: not downloaded yet | A process with its own LibreLane (IHP SG13CMOS5L) that no build has used yet | Start the build: the first one downloads both, which needs the internet and can take well over ten minutes. Runtime Setup does not install it |
| Not checked | Linux did not answer every question, for example because a build keeps it busy; NanoMuck does not know this PDK; or no release of it is pinned to compare against | **Check again**, or choose one of the PDKs listed in **Process nodes (PDKs)** (command palette) in the project settings |
| Working | The PDK is installed as part of setup | Wait |
| Ready | Installed at the pinned revision with its libraries present | Nothing |

## What each button does

| Button | What it does | What it never does |
| --- | --- | --- |
| **Set up the runtime** | Opens Runtime Setup with a folder filled in. There you see the checks of this PC and, with **Review plan**, the exact commands | Install anything by itself. Installing needs you to choose **Install runtime** there |
| **Resume setup** | Opens Runtime Setup so you can resume a setup that stopped or needs a restart | Delete what is already installed |
| **Watch progress** | Opens Runtime Setup showing the live setup record | Change anything |
| **Check again** (on a part) and **Verify** (in Runtime Setup) | Starts each tool's version command and checks the two large-build protections. If all ten tools answer, it records *ready* in the setup record | Install, repair or change any tool. If a tool does not answer, nothing is recorded and the missing ones are named |
| **Check again** (in the header) | Reads all five parts again, skipping the five-second memory | Change anything |
| **Repair the runtime** | Opens the repair plan: what is wrong, and what fixes it ([Repair](TROUBLESHOOTING_TOOLS.md#repair)). Missing tools are a download, so the plan sends you to Runtime Setup, where **Repair / verify** (or **Repair (re-run setup)**) runs setup again. That needs the network and takes minutes | Start a fix before you choose and confirm it. Remove or move an existing WSL distribution or your projects |
| **What this means** | Shows the matching section of this guide inside the panel | Leave the window |
| **Check this PC** | Reads facts about this PC and the folder you typed | Install or change anything |
| **Continue to Runtime Setup with this folder** | Appears after a passing PC check and opens Runtime Setup with that folder filled in | Start the installation |

## Checking this PC before installing

**Check this PC** (in the Setup readiness panel) is computed only when you ask. Each line has a value, a
plain-language message and a next step, and one of four states: *OK*, *Worth a look*, *Fix first*,
*Not checked*. A line that says *Fix first* should be fixed before setup. Runtime Setup still lets you go on
when you tick **Install anyway**, because a check can be wrong. Two stops stay: setup does not start in a folder
that is not empty, and not without WSL when the drive of Windows has less room than WSL alone takes (1.1 GB).

| Check | What it looks at | When it says *Fix first* |
| --- | --- | --- |
| Windows version | Edition, build number and processor type | Older than Windows 10 version 2004 (build 19041): update Windows |
| Windows Subsystem for Linux | Whether WSL is installed and its version | Never: a missing WSL is a next step, because setup installs it |
| Virtualization | Whether a hypervisor is running or the firmware reports virtualization on. Windows hides the firmware switch from itself while its own hypervisor runs, so a running hypervisor counts as on | Off in the firmware and no hypervisor running: turn on Intel VT-x or AMD SVM in the firmware settings, or enable nested virtualization in a virtual machine |
| Where the Linux disk goes | The folder: full path, local NTFS drive, empty, not too long | A relative path, a network share, a whole drive, a path over 200 characters, a folder that is not empty, a folder that Windows compresses or encrypts, a path that is a file, a drive that does not exist, or a drive that is not NTFS |
| Free disk space, or one line for each drive | Free space of the drive the folder is on, against the minimum below. When that is not the drive of Windows, each drive has a line with its letter: *Drive C: (Windows and WSL)* and *Drive D: (the Linux disk)*. A third line comes when Windows keeps its temporary files on yet another drive | Less than 20 GB free for the Linux disk; less than 5 GB free on the drive of Windows, or 2 GB when WSL is there already; less than 1 GB on a separate drive for temporary files. Never when the Linux environment is installed: a repair can always start |
| Memory | Installed memory and the limit WSL gets (half of the installed memory unless `.wslconfig` says otherwise) | Never: *Worth a look* below 8 GB, with the exact `.wslconfig` line to add |
| Network proxy | Proxy variables in the environment, shown without user names or passwords | Never |

**The suggested folder.** When you choose none, the check suggests a short folder under your local app data
(`%LOCALAPPDATA%\NanoMuck-Linux`), and falls back to `C:\NanoMuck\wsl` when that path would be long.
If that drive has less than the recommended 40 GB free, it names a local drive that has the room, and Runtime
Setup fills in the folder `NanoMuck\wsl` there, or `NanoMuck-linux` when a folder `NanoMuck` with something in it
is there already. If Windows compresses or encrypts the suggested folder, the check suggests `C:\NanoMuck\wsl` or that
folder on another drive, when one of them can take the Linux disk. The suggested folder is checked like one that you
choose. They are all outside `%LOCALAPPDATA%\NanoMuck`, where the app itself is installed. An environment
that is already installed stays in its folder. Keep the folder short: Windows paths stop at 260 characters and WSL
adds file names under it. Write the folder down: you need it if you ever remove everything ([Install, section 7](INSTALL.md#7-remove-everything)).

### How much disk space is enough

The minimum is **20 GB free**, recommended **40 GB**. How that was worked out:

> Measured on one machine, not on a clean one: the managed distribution's virtual disk (toolchain, SKY130
> and the 8 GB swap file that setup reserves inside it) was 16.2 GB when the installability audit recorded
> it (docs/INSTALLABILITY_AND_PARITY_AUDIT.md) and 17.6 GB (18,950,914,048 bytes) when read again on
> 2026-11-23. The minimum is that size rounded up to 20 GB. How much room setup needs at its peak, while it
> downloads, was never measured, so a drive with only 20 GB free can still run out; setup then stops with an
> error and resumes once you free space. The wafer.space RISC-V tutorial asks for about 20 GB of free disk on
> top of an installed runtime (examples/riscv-ooo/BUILD_FROM_SCRATCH.md), so 40 GB is recommended. Sizes are
> in GB of 1,073,741,824 bytes, as Windows shows them. The drive of Windows needs 5 GB besides that, or 2 GB
> when WSL is there already. Measured on one machine: the folder of WSL itself takes 1168 MB, its swap file
> 36 MB while nothing runs (it can grow to a quarter of the memory), and the file of Ubuntu 370 MB until it is
> unpacked. The rest is an estimate: room for the installation of WSL and for Windows itself.

When the Linux disk goes to the drive of Windows too, both needs count there: 25 GB, or 22 GB when WSL is there
already.

The same text is shown in the panel under *How the disk minimum was worked out*. Sources: the
[installability audit](../INSTALLABILITY_AND_PARITY_AUDIT.md) and the
[RISC-V build guide](../../examples/riscv-ooo/BUILD_FROM_SCRATCH.md); the provisioning script
(`runtime/windows/provision-eda.sh`) is where the 8 GB swap file comes from.

### Proxies and restricted networks

Setup downloads inside Linux, and so do most tools later when they start
([the internet after setup](RUNTIME_SETUP.md#the-internet-after-setup)). So the proxy that matters is the one Linux
sees. WSL can pass Windows' proxy settings to Linux (`autoProxy` under `[wsl2]` in `.wslconfig`, on unless you turned it off). The
check can only see proxy *environment variables*; a proxy configured only in Windows' own settings is not
visible to it. If a download fails, allow these hosts, taken from the setup script
(`runtime/windows/provision-eda.sh`) and not tested behind a proxy:

| What is downloaded | Host |
| --- | --- |
| WSL and the Ubuntu image (`wsl --install --web-download`) | Downloaded by Windows with its own network settings |
| Ubuntu packages | Ubuntu's package servers (by default `archive.ubuntu.com` and `security.ubuntu.com`) |
| The Nix installer | `artifacts.nixos.org` |
| The EDA tool builds | `nix-cache.fossi-foundation.org`, and Nix's own binary cache (by default `cache.nixos.org`) |
| LibreLane and CACE sources, PDK releases | `github.com` and the hosts GitHub redirects downloads to |

Which servers Nix contacts after setup was not recorded. Its package index can come from a host that is not in this table,
such as `channels.nixos.org` (inferred, not observed).

## If something goes wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| *Blocked: Background service* | The window cannot reach the service | Close and reopen NanoMuck. If this stays, restart the computer: the background service can keep running after the window closes. If it still stays, run the newest installer; your projects and recorded runs are kept. |
| A dialog at the start: the background service *could not start*, *is missing*, *has not answered yet* or cannot be reached, or another version *is still running* | The dialog names the cause. Another program can use the port 8765, or security software can have removed the file | Do what the dialog says. More help: [T-01](../TROUBLESHOOTING.md#t-01-cannot-reach-the-nanomuck-service), [T-03](../TROUBLESHOOTING.md#t-03-the-window-never-opens-or-stays-blank) and [T-04](../TROUBLESHOOTING.md#t-04-the-window-and-the-service-are-different-builds) |
| *Not checked* on the runtime, tools or PDK | A check timed out. The first one after Windows starts can be slow | **Check again** |
| *Installed, not verified* in Runtime Setup | The environment exists but nobody verified its tools, for example after an older version of NanoMuck | **Verify**. If it fails, the missing tools are named; then choose **Repair (re-run setup)** |
| *Windows has to restart* | WSL components were enabled and Windows must restart | Choose **Restart**, not **Shut down**. Open NanoMuck again and choose **Resume setup** |
| *Windows approved setup with another account* | The Linux environment would belong to that account, so nothing was changed | Ask an administrator to run `wsl --install --no-distribution` once in an administrator terminal and restart Windows. Then choose **Resume setup** |
| *Digital design is ready* and a sentence about Xschem, ngspice and CACE | The analog tools could not be installed | Digital projects work. Choose **Repair / verify** to try again |
| *Setup was interrupted* | The app, the service or the PC stopped while setup was working | **Resume setup**. What is already installed stays |
| *Virtualization is turned off in this PC's firmware* | WSL2 cannot start without it. A restart alone does not turn it on | Restart into the firmware settings (BIOS or UEFI), turn on Intel VT-x or AMD SVM (in a virtual machine: nested virtualization), then **Resume setup** |
| Setup stops for lack of space | Less room than setup needed at its peak. It can be another drive than the one of your folder: WSL itself, its swap file and the download of Ubuntu go to the drive of Windows | Runtime Setup names the drive, what it has free now and how much has to be free. Free space there, then **Resume setup**. Another drive for the Linux disk can be chosen only while the Linux environment does not exist yet |
| *It stopped at the same place again* | The setup before it stopped at the same step for the same reason | First do what the list below it says. **Resume setup** alone does not help |
| A download fails | Network or proxy | See [Proxies and restricted networks](#proxies-and-restricted-networks) |

**To report a problem**, search (Ctrl+Shift+P) for **Diagnostics bundle for a bug report**, save the bundle and
attach it. The background service makes it, so it cannot be saved while the service is down. Attach the log of the
service instead: `%LOCALAPPDATA%\NanoMuck\logs\nanomuckd.log`, and `nanomuckd.log.1` if it is there. It
holds the start of the service, warnings and errors. Read what you send first: it can name files and folders.

The setup record is `%LOCALAPPDATA%\NanoMuck\runtime-setup.json`; if a
setup step wrote it while it was read, NanoMuck looks again a few times before it decides the record is
damaged, and a damaged or unreadable record is ignored (never believed as *ready*). The file
`runtime-setup-last-stop.json` beside it holds only where the setup before this one stopped, and why.

## For scripts and support

The same answers are available over the local service (loopback only):

| Route | Answer |
| --- | --- |
| `GET /api/v1/readiness` | `{ overall, ready, components[{ id, label, state, summary, detail, evidence[{ label, value }], actions[{ id, label, kind, target? }] }], checkedAt, preflight }`. Query: `descriptorPath` (the project whose PDK is checked), `appVersion` and `appRevision` (the window's own build; without them the app part is *Not checked* and the overall answer cannot be *ready*), `refresh`, `preflight`, `location` |
| `GET /api/v1/readiness/preflight?location=` | The PC checks above, with `canStart`, `suggestedLocation`, `minimumFreeBytes`, `minimumDerivation` and, after a setup that stopped, `stop` (why, what to do, and whether it stopped there before) |
| `POST /api/v1/runtime/wsl/verify` | The explicit verification behind **Verify** and **Check again**. `{ passed, message, state, evidence, missing }`. Answers 409 while setup is running or when there is no distribution to verify |

Action kinds are `open_runtime_setup`, `verify`, `repair` and `open_guide`. States are `ready`,
`attention`, `blocked`, `working` and `unknown`; the overall answer is one of the first four.

## What has and has not been checked

Checked from source on one developer PC (evidence class S in the
[release checklist](../LTS_RELEASE_CHECKLIST.md), item INS-1):

* every state of every part, the overall rule over all 3,125 combinations of five states, unknown and
  timed-out checks, the cache and the bound on each check, and that a readiness check never starts an
  installation or writes the record, against a fake runtime, setup record, toolchain and PC;
* the setup record matrix (missing, empty, damaged, wrong types, *not started*, *failed*, *ready* with the
  distribution gone, a record replaced while it was read);
* the real service against this PC's managed runtime: all five parts read *Ready* and the PC checks
  answered with the real Windows, WSL, virtualization, disk and memory values;
* browser tests (Playwright, real services, fresh profiles) of the banner, the panel and Runtime Setup:
  against a service pointed at a Linux distribution that does not exist (WSL itself is installed on this PC,
  so the *WSL is not installed* wording is covered by unit tests only) it shows *Blocked* with its next
  action, on the start screen and on the project dashboard, and never says *Ready to build*, installs
  nothing and writes no setup record; against this PC's real runtime with a fresh profile it says
  *Installed, not verified*, and the record becomes *ready* only after **Verify** passes;
* the first project from the start screen: the folder that is filled in and made with the project, a name that cannot be
  used, and a parent folder that does not exist (`app/e2e/first-journey.spec.ts`). That a finished build opens its
  layout is covered by unit tests; no build ran for it;
* text contrast of the banner and the panel in the dark, light and high-contrast themes (every text at
  least 4.5:1; the lowest is 4.58:1 in the light theme) and the keyboard path (Tab order inside the panel,
  visible focus, Escape closes) in the same browser tests.

**Not checked.** A clean Windows 11 Home or Pro machine without developer tools; a PC with virtualization
off; a restart in the middle of setup; a real proxy; a full disk; a non-English Windows; Windows 10; a screen
narrower than about 800 pixels (the panel itself fits at 375 pixels, but the start screen of the app around
the banner does not). These need clean machines (checklist items INS-1 class C and INS-4), and no one has run
them. Until they have, the statement "guided setup works" is not made for any image.

## About this page

> **Status of this guide (0.6.0-beta.1).** Written from the source and checked on one developer PC
> (Windows 11 Home Single Language, build 26300, managed runtime already installed) with 0.5.0-beta.1; the
> names of the redesigned window were updated from the source and not tried in the desktop window. Runtime Setup
> changed after that check: the filled-in folder, the checks above the button, the restart and the messages were
> tested with stand-ins for WSL only. Step 7 and the layout of step 8 were tested from source, in a headless browser
> and with unit tests. The first-run path has **not** been run on a clean machine yet;
> [What has and has not been checked](#what-has-and-has-not-been-checked) lists exactly what that means.
