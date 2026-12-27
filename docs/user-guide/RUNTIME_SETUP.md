# Managed WSL2 runtime

The design tools are Linux programs. NanoMuck installs them in a Linux system of its own, a WSL2 distribution, in a Windows folder that you can choose. [First run](FIRST_RUN.md) leads through it step by step; this page says what setup does.

Open **Runtime Setup** with **Set up the runtime** on the Setup banner of the start screen, or search (Ctrl+Shift+P) for **Runtime setup**. An empty folder is already filled in. Change it if you want another one, look at the exact commands with **Review plan**, and choose **Install runtime**. Nothing is installed before that.

## The folder

The suggestion is `%LOCALAPPDATA%\NanoMuck-Linux`. If that path would be too long, it is `C:\NanoMuck\wsl`. If its drive has less than 40 GB free and another drive inside the PC has that much, it is the folder `NanoMuck\wsl` on that drive, or `NanoMuck-linux` when a folder `NanoMuck` with something in it is there already. If Windows compresses or encrypts the suggested folder, it is `C:\NanoMuck\wsl` or that folder on another drive, when one of them can take the Linux disk. An environment that already exists stays where it is: when the program was called SiliconBench it suggested `%LOCALAPPDATA%\SiliconBench-Linux`, and older versions `%LOCALAPPDATA%\SiliconBench\wsl`, which is inside the folder of that program. Do not delete that folder while you use the environment.

The folder has to be new or empty. When it is not, Runtime Setup names a folder beside it that works; it changes and deletes nothing in the old one. A file `ext4.vhdx` in the folder is a Linux disk. A setup that was cut off can leave one, and it can also belong to another Linux system, so setup does not touch it. The one exception is the folder of a setup that stopped: while WSL has not said yet whose disk it is, Runtime Setup says so, and you can go on. Setup asks WSL first, and uses the disk only when it is its own. A folder that Windows compresses or encrypts cannot take the Linux disk. The folder that is filled in is checked like one that you choose.

## Installation lifecycle

Setup downloads several gigabytes and needs at least 20 GB free on the drive of that folder (40 GB recommended). The drive of Windows needs 5 GB besides that, or 2 GB when WSL is there already, also when the folder is on another drive: WSL itself, its swap file and the download of Ubuntu go there. Each drive has a line of its own. When WSL is not there yet and the drive of Windows has less room than WSL alone takes (1.1 GB), setup does not start, also not with **Install anyway**, and Windows is not asked for approval. [How the figures were worked out](FIRST_RUN.md#how-much-disk-space-is-enough). It can take a long time: use a connection without a data limit and keep the PC awake. Runtime Setup shows the checks of this PC under the folder. A check can be wrong, so one that says what to fix first does not forbid setup: tick **Install anyway** to go on.

The installer requests Windows administrator approval if WSL is not turned on yet, because enabling WSL is an operating-system change. It installs or updates WSL, leaves the default distribution and the default WSL version of this PC alone, and installs Ubuntu 24.04 as a WSL2 distribution under the name `NanoMuck` using the selected `--location`. The Linux environment belongs to the Windows account that installs it. If another account (an administrator) approves the prompt, setup stops before it changes anything and says what to do.

If Windows requires a restart, the setup record changes to `reboot_required`. Choose **Restart** in Windows, not **Shut down**, and open NanoMuck again. Runtime Setup then opens once by itself, unless you are typing, working in the editor or have a dialog open. In that case the message *Windows has restarted: runtime setup can go on.* offers it with **Open Runtime setup**. If you do not take the offer, you get it again at the next start of NanoMuck. Nothing goes on until you choose **Resume setup**. Setup normally asks for one restart. It can ask again when Windows itself still has a restart pending. If WSL still does not work after the restart, setup says why. If virtualization is turned off in the firmware, setup says so at once, because a restart alone does not turn it on. Setup sees what is already installed and does not delete it.

While setup works, Runtime Setup lists the steps of this run with **Done**, **Running** or **Waiting**, and what it does now in the step that runs. A repair of an environment that exists has no step *Download Ubuntu*. The bar shows how many steps are done. It shows no percentage and no time that is left, because nobody knows them: the steps are not equally long, and *Install the chip tools* is normally the longest. *Last sign* is the time since the last line of the log. After two minutes without a line it says that big downloads can be quiet; after 30 minutes it says how to look whether the download still goes on, and what to do if not. *The download server did not answer in time. Setup tries again by itself.* is no error. Only when such lines keep coming for some minutes does it say to look at the internet connection; another network can help then. When nothing comes after such a line, no try has failed since then, and only the sentence about quiet downloads stays.

You can close Runtime Setup while setup works. The line at the bottom of the window names the step, and a message tells how setup ended: finished, stopped, or waiting for a restart of Windows. It stays until you close it. You can close NanoMuck too: its background service finishes the setup, and the next start of NanoMuck tells you how it ended. The PC has to stay on and awake.

When setup has ended, Runtime Setup says **Ready**, or **Ready, but** with what is missing, or **Stopped** with the reason. If a step fails, it names the step. A line that starts with *Probably:* is a guess from the end of the log and quotes the line it is based on; the log (its last 500 lines) stays below it. When a drive has too little room, it is named with what it has free now. Below that is a list of all that has to be done before **Resume setup** can help. When setup stops a second time at the same step for the same reason, Runtime Setup says so.

The installer refuses drive roots, folders that are not empty, and concurrent setup runs. It never unregisters, moves, or deletes an existing WSL distribution. Once the Linux environment exists, its folder is shown but cannot be changed here.

## EDA toolchain

The optional full toolchain installs:

- Verilator
- LibreLane (the actively maintained continuation of OpenLane 2), Yosys, OpenROAD, KLayout, Magic, and Netgen
- Xschem, ngspice, and CACE
- the LibreLane-pinned SKY130 PDK when selected

LibreLane is pinned to release `3.0.14`. CACE 2.5.6 is pinned to commit `d71c8da5f8d8a5bfb4cfb2640714bdd374a9b84a`. Nix uses the FOSSi Foundation binary cache so the underlying EDA dependency graph remains reproducible. Setup compares the commit of LibreLane with the one this release was checked with and stops when it differs. Verilator comes from Ubuntu: this release was checked with 5.020, and setup warns when another one is installed. The runtime doctor starts every tool before setup is marked ready. If only Xschem, ngspice or CACE do not answer, setup ends with *Digital design is ready* and says that analog projects will not run yet; **Repair / verify** tries them again.

After setup, the Windows `nanomuckd` process executes tool commands directly in the managed distribution as the `siliconbench` user (the Linux side keeps the earlier name of the program). That Linux user can use `sudo` without a password, and WSL can open the files of your Windows account: the Linux environment keeps the tools together, it is not a security boundary. Run only projects and scripts you trust: NanoMuck asks once before it runs anything of a project that it did not make here from a template ([Trusting a project](WORKSPACE.md#trusting-a-project)). Project working directories are translated with `wslpath`; commands are passed as argument arrays rather than interpolated shell text.

## The internet after setup

**NanoMuck uses the internet after setup too, and it does not ask first.** Every tool in the list above except Verilator starts through the Nix package manager. That happens in a chip build, an analog simulation and a layout check, and also when NanoMuck only asks the tools for their versions, which it does each time it opens. Nix renews its index of packages when its copy is older than about an hour, and it can download small helper programs. A simulation with Verilator or Icarus does not go through Nix.

**Measured once, on the developer's PC on 2026-12-15:** the first run of the Counter example with the real tools after three weeks (one simulation and two chip builds) added about 135 entries to the store of Nix, about 30 MB. The packages that Ubuntu installed, the process kit and the sources of the tools did not change. Which step downloaded what, and from which servers, was not recorded. That it comes from Nix when a tool starts was read in the code.

**Without internet:** what a run does then was not measured. Plan for a connection. If a run or a version check stops right at its start, try it again with one. If a proxy or a firewall limits your network, the hosts in [First run](FIRST_RUN.md#proxies-and-restricted-networks) may be needed after setup as well.

NanoMuck starts Nix on the sources of the tools, not on your project. Some steps download more when you use them for the first time, such as the official checks of Tiny Tapeout and wafer.space and the other process kits; their pages say so.

## Native tools in the window

When a project is open, the tool matrix opens Xschem, Magic, KLayout, and OpenROAD in a Native tab inside NanoMuck. A compatible active project file is passed when selected (`.sch`/`.sym`, `.mag`/`.gds`/`.lef`, `.gds`/`.oas`/`.lef`, or `.odb` respectively); otherwise KLayout and OpenROAD open the last finished chip, and Xschem and Magic open without a file. OpenROAD does not start before there is a finished chip. Generated GDS/ODB outputs have a direct native-tool action. The managed WSL setup installs the local display bridge (Xvfb, x11vnc, noVNC, websockify, xdotool). The bridge and session are local-only; stop the session in the Native tab after saving in the underlying application. Xschem, KLayout and Magic start with the files of the project's own process (SKY130, GF180MCU, SG13G2 or SG13CMOS5L). If that process kit is not installed, the window names it and says how to install it.

## What has been checked

The setup scripts were run in tests with stand-ins for WSL, Windows' administrator prompt, the package servers and the tools. The answers of the WSL stand-in were written from its documentation, not recorded. The changed scripts have **not** been run against real WSL yet, and not on a clean PC, after a real restart, on a PC with virtualization off, or with approval by another account.

## Scope

The runtime setup installs and verifies real digital, mixed-signal, and analog executables, enables Verilator and LibreLane jobs through WSL, and provides a local bridge for four native GUIs in the IDE. NanoMuck integrates ngspice transients, Magic extraction, DRC, LVS, and inverter-level capacitance-only and detailed RC transients. Broader analog-layout support and CACE characterization remain future workflows; installed executables alone are not represented as completed IDE workflows.
