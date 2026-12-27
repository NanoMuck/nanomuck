# NanoMuck for Windows: tester guide

**Not installed yet? Start with [Install, upgrade and remove NanoMuck](user-guide/INSTALL.md)** (`INSTALL.md` in the
release folder): checking the file, the Windows warning, upgrading, and removing everything.

If you read this page next to the installer (there it is called `TESTER_GUIDE.md`), its links do not open. The same pages
are in the folder `docs` of the file `nanomuck-<version>-source.zip`, which came with the installer.

**Current release: 0.6.0-beta.1, an unsigned Windows beta** for Windows 11 x64. It is not a
long-term release; no long-term release exists yet. The [release notes](RELEASE_NOTES.md) say what is new, what was
checked and what was not.

## What is not claimed

* **It is not signed.** Windows will warn that the publisher is unknown. Compare the SHA-256 of the file with
  `SHA256SUMS.txt` from the same release, and **never turn off Windows security** to run it. On some new Windows 11 PCs
  Smart App Control blocks unsigned programs; then this version cannot be used on that PC.
* **Nobody has tried it on a clean PC, and nobody outside the project has tested it.** You may be the first. When this
  page was written (15 December 2026), the new parts below were tested from source only, with stand-ins for WSL. They had
  not been seen in an installed window, and the changed setup scripts had not run against real WSL.
* **It is for learning and feedback.** A passing build means that the recorded checks passed. It is not acceptance by a
  foundry or a shuttle, not a fabrication service, and no permission to make a lab mask.
* **It does not protect you from a project.** It asks before it runs a project's code, but after your yes that code can
  read and change your Windows files. Say yes only to projects from people you trust.
* **Not in this release:** automatic updates, a support period, a Linux or macOS version.

## What is new: please try these first

If your PC has no `NanoMuck` Linux environment yet, begin with number 3. Number 1 needs a project: make one with steps
3 and 4 of the next section.

1. **One question before a project's code runs.** Copy a project folder in the Windows Explorer, open the copy with
   **Open project…** and run the simulation. NanoMuck must ask **Run code from this project?** Choose **Cancel**:
   nothing may start, and you can still read and edit the files. Run again and choose **Trust this project**: it runs,
   and this folder is not asked about again. A project that this version made here from a template is not asked about.
   Projects from an older version are, your own included, once each
   ([Trusting a project](user-guide/WORKSPACE.md#trusting-a-project)). **If anything of such a project runs before the
   question, stop and tell us.**
2. **The installer and an open window.** Type something in a throwaway file, do not save it, and start the installer. If
   it recommends to uninstall the older version first, choose **Do not uninstall**. It must then say *NanoMuck is
   open. Save your files and close its window, then choose Retry.* **If your window closes without that message, tell us.**
3. **Setting up the Linux tools** (**Set up the runtime** on the start screen). A folder is filled in, the checks of your
   PC stand below it, and while setup works you see the step, the time and the last line of the log. After a restart of
   Windows, open NanoMuck again: Runtime Setup must be shown and wait for **Resume setup**. A failure names its step. On a PC without the
   Linux environment this is the most useful test of all: write down what Windows asked, how long it took and where you
   did not know what to do. If the environment is there already, do not remove it for this test.
4. **A start that goes wrong.** If the background service does not start, or another program uses its port, a dialog must
   say so. The service also writes a log now: `%LOCALAPPDATA%\NanoMuck\logs\nanomuckd.log`. Please look once
   whether that file is there. If a dialog appears, send us its words and this file.
5. **Sharing a project.** In a project choose **File → Share project…**. The files it needs must be ticked. Choose **Create
   the ZIP**, then open that ZIP with **Open a shared project (ZIP)…** (start screen or **File**) under a new name. Is
   every file there that you need? It must ask before its first run. Best of all: send the ZIP to somebody with another
   PC. Nobody has done that yet.
6. **The first project and the first layout.** On the start screen a folder for your projects is filled in. After **Build
   ASIC** the layout must open by itself, or a message must offer it while you type. The first run guide and
   **Troubleshooting** are in the menu under **Help**: was something missing there that you needed?

You cannot cause the next one on purpose. If the whole window says *Something in this window stopped working*, choose **Copy**
under your unsaved text first, then **Copy the error details**, and send us those
([T-55](TROUBLESHOOTING.md#t-55-something-in-this-window-stopped-working)).

**If you used an older version.** 0.5.0-beta.4 could drop characters when you typed fast: check what you typed there. In
0.5.0-beta.3 the window gave up unsaved text without asking. With a project that someone else wrote, read the security
fixes in the release notes: in 0.5.0-beta.2, 0.5.0-beta.1 and the 0.4.0 alphas a chip build with blocks could take block
files from outside such a project, and before 0.5.0-beta.2 opening it could run its code.

New versions are on [the release page of the project](https://github.com/nanomuck/nanomuck/releases).

## Start here: the main path in about twenty minutes

The command palette (**Find an action** in the top bar, `Ctrl+Shift+P`) opens every panel and
command named below; the [workspace guide](user-guide/WORKSPACE.md) describes the window.

1. **Check the file.** Compare `Get-FileHash .\NanoMuck_0.6.0-beta.1_x64-setup.exe` with `SHA256SUMS.txt` and
   the build manifest of the same release. Windows will warn that the publisher is unknown (unsigned): do not
   turn off Windows security.
2. **Install** (current user, no administrator). Over an earlier version: save, let builds finish, close NanoMuck
   and run the installer; it asks before it stops the background service. Your projects and the Linux environment stay.
   If NanoMuck is not in the Start menu, tick the Desktop shortcut on the last page or start
   `%LOCALAPPDATA%\NanoMuck\nanomuck.exe`.
3. **First start:** look at the **Setup** banner on the start screen. If it asks, set up the Linux tools as in
   [First run](user-guide/FIRST_RUN.md) (20 GB free, better 40 GB, and 5 GB besides that on the drive of Windows; internet, also after the setup; administrator approval once; maybe a Windows
   restart). The twenty minutes do not count this setup. Not needed if everything reads Ready. **If a tool you know is
   installed reads as missing, tell us** with the diagnostics bundle.
4. **Create a project** from the template **Counter Lab**. The parent folder is filled in (`NanoMuck` in your home folder);
   it is made with the project.
5. **RTL to GDS pipeline** (command palette) → **Run RTL to GDS** (about three and a half minutes on the PC where it was tried; under **Run options** once the
   panel shows a run): eleven stages and three separate answers (build checks, precheck, external acceptance).
   **View layout** opens the real GDS, with the process's layer names, if it is not open already.
6. **Look at the waveform** of the simulation: from Results or the pipeline's simulation stage. Click to place the
   cursor, `Ctrl` and the wheel to zoom, `A` to add signals, `M` for a marker, `K` to measure
   ([waveforms](user-guide/WAVEFORMS.md)). **Save view**, close the tab and open it again: it should come back.
7. **Make it fail on purpose** (see [the demo](BETA_DEMO.md)): clock period 1 ns in the constraints and in the
   project settings, run again (about two minutes). It fails in *Timing & power analysis*.
8. **Open evidence:** in *Problems* (`Ctrl+Shift+M`), *Run review* or the failed stage of the pipeline panel, choose
   **Open evidence**. You get the report of that exact run under a header with the failing stage, LibreLane's
   message and the clock constraint, and the matching line highlighted when the tool names it
   ([what it does and never does](user-guide/OPEN_EVIDENCE.md)). It starts no tool.
9. **Typing, and unsaved text (please try them first on a throwaway file):** type a few lines in a source file as fast
   as you can, with pauses and without: nothing may be missing, and the cursor must stay where you typed. Type
   something, do not save, and
   click another file in the Explorer. It must ask **Save**, **Discard changes** or **Cancel**; **Cancel** keeps your
   text. **If the other file opens without a question, stop and tell us.** **Move to trash** on a file must also ask.
   Then **close the window with an unsaved edit**: it should ask **Save and close**, **Discard and close** or
   **Cancel**. Open the app again: the runs are still there and nothing reruns.
10. **Copy the project:** with no build running, copy the Counter folder in Explorer and open the
    copy with **Open project…**. The Overview shows its results as not run and says how many earlier runs came with the
    folder; **Results** lists them under **Earlier runs from another folder**: open a report, the GDS and a waveform
    from one. Then **Run RTL to GDS** in the copy. NanoMuck asks whether you trust the project, because the question
    belongs to the folder; this one is yours. The new run counts in the copy, and the original project is as you left
    it. A project with hardened blocks needs each block built again in the copy (**Build block …**) before **Build
    ASIC**.
11. **No recorded check in the desktop window, so please try:** a picture from a build in **Results** (the layout
    preview) and a picture file of a project, with its percentage (**Actual size** is 100 %) and **Fit to window**; dragging a waveform signal onto the rows; dragging a file from Explorer
    onto the window (nothing should happen); **Copy link** at a link in **Learn**; a double-click on a **Find in files**
    result while a file is unsaved (the question must stay open); dragging tabs between regions, **Expand** (`Alt+M`),
    **Pop out (experimental)**, **View → Zoom**, Windows display scaling of 125 % or 150 %, **Export** of a waveform
    picture, and the ASIC flow panel's variables on your installed tools.
12. **Send back:** the release and revision (**Help → About**), your Windows version, the run name, what you did and
    expected, and the **diagnostics bundle** (command palette, *Diagnostics bundle for a bug report*; you see what is
    in it before it is saved, and nothing is sent anywhere). The background service makes the bundle. If it does not
    run, send its log file instead (item 4 of the list above).

## Install and start

[Install, upgrade and remove NanoMuck](user-guide/INSTALL.md) has the steps. The installer does not contain the Linux
tools and the PDK: **Runtime setup** downloads them, which takes time and storage. Afterwards most tools still start
through Nix, which can download small things without asking
([the internet after setup](user-guide/RUNTIME_SETUP.md#the-internet-after-setup)). Deep project and run paths can exceed
the path limit of Windows. If a message says that a path is too long, make the project in a short folder such as `C:\chips`.

### Clean testing without losing your designs

Do not delete user projects, `.wafersmith` run histories, completed
GDS files or live PVT data. Uninstalling the program and making a fresh Linux environment are different
operations. The program is registered for your Windows account only and installed at `%LOCALAPPDATA%\NanoMuck`. The
same folder holds its settings: the setup record, local tool bindings, the projects you said yes to
(`project-trust`) and the logs of the service. Back it up before you delete it.
If you used the program under an earlier name, **the Linux environment itself can be in
`%LOCALAPPDATA%\SiliconBench\wsl` or the folder that Wafersmith was given**: never delete that folder without looking.
An override through `NANOMUCK_SETTINGS_DIR` can relocate the bindings and the answers about trust.
Do not select an installer option to delete application data without inspecting it: it
also deletes your work in the Learn course.
Never unregister the WSL distribution as routine cleanup: it contains tools, PDKs
and potentially Linux-side designs. Use a separate Windows user or machine for a
genuinely fresh installation test while preserving the existing runtime.

Clean-test checklist: verify candidate checksum/signature status; install; launch
without a development server; configure runtime; create Counter; save; simulate;
reopen historical waveform after restart; share the project as a ZIP and open it in
a new folder (it must ask before its first run); try RC low-pass; record failures with build identity and run names.
Only uninstall the old application after a replacement candidate passes build and
packaging checks. Existing outputs must remain reopenable after reinstall.

## First test: minutes, not an overnight chip build

Windows release builds start the IDE and its background service without a console
window. Tool and run logs remain inside the IDE and are saved with each run. The service writes its start, warnings and
errors to `%LOCALAPPDATA%\NanoMuck\logs\nanomuckd.log` (the one before it is `nanomuckd.log.1`; each holds at
most 5 MB). Single requests are not listed and the secrets of terminals are blanked, but an error can name a file or
folder. If the service or a screen misbehaves, run **Diagnostics bundle for a bug report** from
the command palette (**Preview what would be saved**, then **Save bundle…**) and attach that zip; it holds the end of
this log. If the window cannot reach the service, the bundle cannot be made: attach the log files themselves, after
reading them. [T-01](TROUBLESHOOTING.md#t-01-cannot-reach-the-nanomuck-service) says what to try.
Development/command-line launches keep their output in their terminal.

1. Create **Counter Lab**. Open its README and source/testbench.
2. Edit a comment, then use **Save** or **Ctrl+S**. Confirm the unsaved marker clears.
3. **Run simulation** (the run button in the top bar, or F5). Inspect the waveform output in the
   IDE after the run succeeds.
   Look for the reset, clock and increasing count; successful compilation alone is
   not proof the testbench checked the desired behavior.
4. Close/reopen the app and project. Open **Results** (*Results library* in the command
   palette), select the completed simulation and reopen its waveform. This must not start another
   simulation.
5. Try **RC low-pass** next: run SPICE and inspect the input pulse
   and delayed output. The initial zero-volt solution is normal, not the waveform.
6. Optionally try the thin-film resistor/coupon lab and its recorded export. These
   are exploratory geometry/rule checks, not an approved college fabrication process.

### From RTL to a layout (needs the managed runtime with LibreLane and SKY130A)

7. Open **Setup readiness** (the banner, the runtime item of the status bar in an open project,
   or the command palette) before the first build: five parts (app, service, runtime, tools, process kit)
   must read Ready. If one does not, the panel says what to do; **Diagnostics and repair**
   (the **Health** view) shows a repair plan you approve step by step, and **Diagnostics
   bundle for a bug report** shows what a bundle contains before it is saved. The bundle is
   sent nowhere.
8. On Counter, open the **RTL to GDS pipeline** and run it. The simulation runs
   first, then the build (about three and a half minutes on the PC where it was tried). Open the layout in the viewer.
   Check that *Build checks*, *Target precheck* and *External fabrication acceptance* are
   three separate answers, and that the last one says it is not established. A green
   build is build acceptance, not foundry acceptance.
9. Make it fail on purpose: set the clock period to 1 ns, run again, and follow the
   record to the step that failed, LibreLane's own message and the suggested fix.
   Restore the period and run again. Close and reopen the app: the runs are still there,
   and opening them does not run anything.
10. Optional (the chip build of the small unit took about four minutes): create **Portable
    inference MAC**, open its Inference lab, change a parameter, simulate and read the
    summary. It says which corners a timing number is about and that FPGA place and route
    was not performed.

## Arrange your workspace

Open **Design suite** from the command palette (or **View → Panels**). Its
**Tools & workflow** page offers explicit Icarus/Verilator runs, **Tool versions** a
package-version preview, and **GTKWave** the native viewer. GTKWave must be installed separately in WSL: use Runtime
setup or the supported exact-version installer. Enter a saved project VCD/FST path,
open native GTKWave, select signals and Append them. No simulation rerun is required.

Drag dock tabs to group them or split at an edge; drag dividers to resize. The
dock tab is the only title a panel has. Its **...** menu holds **Expand** (or
**Restore**; Alt+M, or double-click the tab, and Escape restores), **Pop out
(experimental)** and **Close**. **View > Panels** lists every panel with a check:
checking opens it, unchecking closes it, and the palette has **Go to <panel>**.
**View > Reset this layout** returns to the default arrangement (Explorer left,
editor in the centre, tools as tabs on the right, console below) without closing
anything. Popped-out windows remain **inside** NanoMuck. Positions are saved
per project. Resetting the layout must not change project files. Multiple
editable-source groups and independent OS popout windows are not part of this
release.

## Inspect old builds without rebuilding

Open the project that owns the run, then **Results library**. Select the exact run
by status, duration/date and ID, and filter **Layouts**, **Waveforms**, **Netlists**
or **Reports**. GDS/ODB outputs offer the existing native viewers where supported.
Runs that came with a copied or moved folder are listed below, read-only and not counted, under
**Earlier runs from another folder** ([copying or moving a project](user-guide/PROJECTS.md#copying-or-moving-a-project)).

Open **Run review · violations & reports** to choose any recorded run and inspect
Checks, Violations, Events, Metrics and Reports. An older completed run remains
available when the newest run failed or was cancelled. Read the step/corner:
intermediate violations may have been fixed later. Metrics are snapshots, not
numbers to sum. The reader has explicit file/size/row limits and does not parse
every tool format. Missing findings never mean all checks passed.

**Export findings JSON / CSV** saves all indexed findings from the selected run,
including rows outside the current visible/search-filtered list, tool versions,
timestamps and scan limitations. It does not rerun tools or export omitted log
content. Common paths and token patterns are redacted by default; that is best
effort, not a guarantee. Review the file before sharing, especially for private
design names or unusual credential formats. JSON preserves numeric metric types;
CSV neutralizes formula-looking strings for spreadsheet safety.

## Recovery and upgrades

- If startup or a viewer fails, record the visible error and build revision. Check
  runtime status and reconnect/restart actions; do not repeatedly rerun the design.
- Save edits and stop native sessions before upgrading. Wait for builds to finish.
  Closing the app window can leave its background service and builds running.
- Uninstall removes the app, not projects or their `.wafersmith` history, nor
  the managed WSL/PDKs. Removing those requires a separate deliberate action
  ([Install, section 7](user-guide/INSTALL.md#7-remove-everything)).
- Closing a native view is different from stopping its session. Unsaved native
  edits cannot be guaranteed recoverable after a failed session.

## Licences and source: what comes with the installer

NanoMuck's own code is under the Apache License 2.0. The installer also contains
other people's software, among it the KLayout Python package (GPL-3.0-or-later) inside
the background service, and the source of parts like that has to be available to you.
The release therefore comes as a **folder**, not as one file: the installer and its
checksum, `RELEASE_ASSETS.md` (what each file is), the source of this exact version,
the source archives of KLayout, PyInstaller, Graphviz, Expat and pthreads-win32, the
licence files that the packages carry and four software bills of materials. **Keep the folder together, and pass on the folder, not the installer alone.**

After installing, the legal texts are in the install folder (`%LOCALAPPDATA%\NanoMuck`):
`NOTICE.txt`, `LICENSE.txt`, `THIRD_PARTY\SOURCE_OFFER.txt` (how to get the source, with a
written offer for those who did not receive it) and `THIRD_PARTY\licenses`. If a file of
the release is missing from what you got, take it from the release page of the project. No lawyer has reviewed these texts yet, and they are not
legal advice.

## Feedback checklist

Report the release/build revision, Windows version, example/workflow, what you
clicked, expected result, actual result, and whether it reproduces after reopening.
Include the run ID and relevant report names, and the exact words of any dialog. Before attaching logs/screenshots,
remove private project contents, personal paths, tokens and other sensitive data.
Open an issue on [the page of the project](https://github.com/nanomuck/nanomuck/issues). It is public: read what you write and attach first.
A security problem is reported in private ([SECURITY.md](../SECURITY.md)).
