# The workspace

NanoMuck shows a project in one window. The files are on the left, the editor is in the middle, the **Overview**, the
**ASIC flow** and the **Results** are on the right, and **Problems**, **Run output** and the **Terminal** are at the bottom. Everything that
finds a problem reports it in the same place, and every entry there opens where the problem is.

New here? **Help → Learn the IDE** has short lessons that run inside the window ([Learn](LEARNING.md)).

On this page: [the top bar](#the-top-bar-and-the-stages), [the next step](#the-next-step), [panels](#panels),
[files](#files), [find text in all files](#find-text-in-all-files), [saving and finished runs](#unsaved-changes-and-finished-runs),
[Overview](#overview-the-dashboard), [Problems](#problems), [accepted findings](#accepted-findings), [History](#history-all-runs),
[trust](#trusting-a-project), [settings and themes](#settings-text-size-and-themes), [the terminal](#the-terminal).

## The top bar and the stages

One bar at the top is the only navigation:

- **Menu button** (top left): **File** (new, open, the projects of the last times, save, add and rename files, import, **Share project…**,
  **Open a shared project (ZIP)…**, **Close project**), **Edit**, **Run**, **Tools**, **Terminal**, **Panels**, the four stages, **Expand panel**, **Reset this layout**, the theme, the density, the zoom, and **Help** (lessons, the first run guide, your first
  chip, Troubleshooting, **Setup and health**, **Create a diagnostic report**, **Which tool when…**, the keys, the versions). The guides open
  inside the app. A row that cannot run is grey and says why when you point at it or focus it.
- **Project name**: go back to one of the last five projects, start, open or import a project, open this project's settings, or close it.
- **Stages** (middle): **Write**, **Simulate**, **Build**, **Review**, or **Alt+1** to **Alt+4**. A stage arranges the panels: which tab is in
  front, which region is open, the sizes. It never closes a document, never touches a file and never starts a run. Your changes to the
  arrangement are kept per project and per stage; **Reset this layout** puts the current stage back. It closes nothing; the message after it offers **Close them** for the panels the stage does not need, and **Close the other panels** in the search does the same. Documents, terminals and panels with unsaved work stay.
- **Find an action** (**Ctrl+Shift+P**): the complete list of commands. Type a word and press Enter: the marked row starts, and the best fitting one
  stands first. The words on the Run button are found too. Some commands are only here. A command that cannot run is grey, with the reason under its
  title; choosing it says the reason and starts nothing.
- **Run button**: the next step (below). Its arrow holds the other runs (Build ASIC, blocks, run steps, experiments) and **Run options**.
- **Settings** (the gear): the IDE settings.

The title of the window is the name of the project, with a dot (●) in front of it while something is not saved. When a build, a simulation or a
tool runs in another project, the line at the bottom says so; press it to go there.

While a dialog is open the window's shortcuts (F5, the search, Alt+1 to Alt+4 and the rest) do nothing until it is closed; only zoom still works.

**The mark beside a stage** comes from the recorded runs: Passed, Needs review, Failed, Running, Not run or Out of date. No mark means that
nothing is recorded. Only the project's own runs decide it, not a block build, an experiment's candidate or a tool installation. Four details:

- A later pass of another kind of run does not hide a failure, and a testbench that is out of date stays Out of date.
- An accepted build with review items left reads Needs review: a person has to decide. Other marks with the same colour say what they are:
  *Warnings* of the lint, *Limits not met*, *Not accepted*, *Only in part*.
- In a project with a digital and an analog circuit, a passed test of one does not stand for the other. **Simulate** says *Finished* when the
  SPICE simulation checked nothing, and *Not run* when one of the two has not run.
- A run that was left over when the service stopped counts like a cancelled one, because nobody knows how it ended. The Journey and the
  run list call it failed and say why.

## The next step

While a project is open, the run button and the highlighted row of the [Overview](#overview-the-dashboard) name the same next step:

| State of the project | The button says |
| --- | --- |
| No simulation yet, or the files changed since | **Run simulation**, **Run SPICE** or **Verify layout** |
| The last simulation failed | **Open failing check**: the waveform at the failure time when the run's log names one, else the source line, else the run's trace. When a data file was missing: the line that names it, and the reason. For a circuit: **Run output** at the red box with the reason |
| There is no circuit in the project yet | **Add your files** |
| There is a circuit, and its code was not checked yet | **Check the code**: it starts the check, before the first build (a circuit without a test can be checked too) |
| There is no test for the circuit, or no chip build is set up | **Set up a test**, then **Set up the chip build**: both open the right part of **Project settings** |
| A proof is set up and was not run yet | **Open the proofs** |
| The design has several clocks, and nobody looked at the signals between them | **Open the clock review** |
| The simulation and the checks passed, and no build is recorded | **Check the timing**: [a part of the time of a build](ASIC_FLOW.md#check-the-timing-before-layout). When the usual cases are too slow already, **Look at the times** |
| The times were checked, and no build is recorded | **Build chip**. It builds the digital part; an analog circuit needs its own layout first |
| The last build failed | **Open evidence**: the report of the check that stopped it. If it was the clock, the button then says **Edit clock constraint**. If signals arrive too early (hold), it says **Show the early pins**: a slower clock does not help there |
| The files changed since the last build, and the simulation passed again | **Re-run build** |
| The build passed with items to look at | **Review N findings**. When the chip is [too slow in one case](ASIC_FLOW.md#accepted-and-still-too-slow-in-one-case), the line beside it says which one and by how much |
| Nothing failed and nothing is out of date | **Choose a fabrication target**, or the target you chose |
| A circuit or a drawing without a chip build, and one check was never made | **Check the layout** or the simulation of the drawing |
| The same, and every check passed | **Share project**. F5 repeats the run |
| The same, but the project has a Magic layout and no settings to check it | **Open project settings**, at the part **Analog layout & extraction**. The check compares the layout with the circuit |
| A run is going | **Watch simulation**, **Watch layout check**, **Watch timing check**, **Watch build** or **Watch run** |
| A tool is missing | **Set up tools** |
| The connection to the service dropped | **Reconnecting** during the first quick tries, then **Retry connection**. The window still tries again every 10 seconds; the button tries at once |

The quick checks stand in the way only before the first build. After it, a change asks for the simulation and then for **Re-run build**. The arrow
beside the button holds the other runs at any time, so you can also build without them.

**F5** does not follow the button. It always starts the project's own simulation, circuit simulation or layout check.

## Panels

Every panel is a tab. Open or close one from the menu button under **Panels**, or search for its name. The panel menu (`...` in the strip of
tabs) has **Expand**, **Keep open**, **Split right**, the moves to the left, right, bottom or centre, **Float inside the window** and
**Close**. **Alt+M** or a double-click on a tab enlarges one panel, **Esc** brings the others back. Closing a panel does not stop a run. In the text, **Ctrl+M** makes Tab leave the text; the bar at the bottom shows it.

- **Compare two things:** **Split right** puts a document beside the other one. In Results, **Split →** does the same for a file of a run.
- **Review workspace** (in the search box) opens Results and Problems together.
- **Clear selection** (in the search box) drops the signal you selected for [cross-probing](WAVEFORMS.md#opening-a-waveform).
- A click on an output opens it as a preview in italics, and the next preview replaces it. **Keep open** keeps it.
- Pictures open in an image viewer, in the Explorer and in Results.
- Layout files (`.gds`, `.gds2`, `.oas`) open in the layout viewer, in the Explorer and in Results. The layers have the names of the process that made
  the file, or of your mask set; below the list stands where the names come from. The bar in the lower left corner of the drawing is as long as its
  text says. **Refresh** reads a file of the project again, for example after Magic has written it, and keeps the place you look at.

All rules of the regions are in [Workspace regions and historical review](../WORKSPACE_AND_RUN_REVIEW.md).

## Files

The **Explorer** on the left shows the files of the project. Click one to open it. A project opens on the file you had open last, at the same line.

**To add files,** press the **plus button** (+) at the top of the Explorer. It works in every project:

- **A new file:** choose the kind (circuit `.sv` or `.v`, testbench, schematic, layout, timing, C, notes and more), type a name and press **Enter**.
  The (i) beside each kind says in one sentence what it is for. The ending and the folder are added for you, and the file starts with the few lines its tool needs.
- **Files you already have:** **Choose files from this PC…** copies them into the project. Each one goes to the folder of its kind, and
  you can change the place in the list. When the project has a file with that name, leave the new one out or replace the old one; the other files
  go in all the same. Text files can have up to 5 MB. Layouts (`.gds`, `.oas`, `.lef`, `.lib`, `.def`: they go to `layout/`), pictures, PDF, `.csv`, `.vcd`, `.hex`, `.mem` and
  `.bin` can have up to 256 MB and arrive unchanged. Copy anything else into the project folder with Windows Explorer (**Show in folder** opens it).
- **Use it in the project** is ticked for circuit files, testbenches, include files and timing files. It writes the file into the project settings, so that the simulation and the build use it.
- **Start the design with …** appears when the files bring another module for the top: one that has the present top inside, or an own circuit beside the example of a new project. Look at the tick
  before you add the files: only what is below the top module is checked and built. The size of the example chip then goes away as well.

**The list keeps itself current.** It is read again when you come back to the window, after everything that you save or make here, when a run
ends, and every few seconds while a terminal or a drawing tool is open. **Refresh the file list** in the same menu reads it at once. If the
folder cannot be read, for example because its drive is gone, the Explorer says that the list may be old.

Right-click for the rest:

| Entry | What it does |
| --- | --- |
| **New file…**, **New folder…** | Right-click a folder or the empty area, type a path such as `src/adder.sv`, choose **Create**. Folders in the path are made too. On a file these two are grey |
| **Rename / move…** | Type the new path and choose **Rename**. Another folder in the path moves the file |
| **Move to project trash** | Asks first, then moves the file or folder into `.wafersmith/trash` inside the project. Nothing is erased |
| **Project trash…** | What you moved to the trash, also weeks ago, and the way back |
| **Refresh the file list** | Reads the project folder now |
| **Open terminal here** | A terminal in that folder |
| **Open to the side** | Shows a second text file beside the open one, for example the test beside the circuit. It is there to read; **Swap sides** changes the two, so you can write in the other one. On a narrow window it opens as a tab |
| **Show in folder** | Opens the folder in Windows and marks the file. Only in the desktop program |
| **Copy relative path** | The path as the project file writes it |

The same from the keyboard: search for **Add files…**, for **New file…**, for **New folder…**, for **Rename / move the open file…** or for
**Move the open file to project trash**.

**To bring something back,** choose **Undo** in the message that tells you about the move, or search for **Restore last trashed item**: both
restore the last item of this session. For an older one choose **Project trash…** in the same menu. It lists everything that lies in the trash
of this project, the newest first, each with **Bring back**. A file whose name is in use again stays in the trash until you rename the other one.

**A file that the project uses.** Before you rename it or move it to the trash, the question says what for, such as "It is a part of the
design." Leave the box ticked and the project settings follow: they name the file under its new path, or no longer name it. **Undo** and
**Bring back** put the entry back as well, as long as the window has been open since. A few places cannot stay empty, such as the drawing of
the layout check: they keep the old name until you choose another file in **Project settings**. The question comes for such a file even when
you switched the question for the trash off.

**The open file has text that is not saved.** Then you are asked once: save the text first, go on without it, or **Cancel**, which changes
nothing. The same question comes for a folder with that file in it.

What NanoMuck refuses, and why:

- The open project file cannot be renamed or trashed, and the folders `.wafersmith` and `.git` cannot be changed here.
- A name that exists already, a path outside the project, and the characters `< > : " | ? *`, which Windows does not allow.

After a rename, names in other files still point to the old place. Check **Project settings** (list of sources) and the files that include it.

## Find text in all files

Press **Ctrl+Shift+F**, or search for **Find in files**. Type a word, choose **Match case** or **Regex** if you need them, and press **Search**. Click a
line to open the file there.

It reads saved text only, files up to 2 MB, and skips the runs, the trash and exports. At most 500 hits are shown. If the list says that it was
cut, search for a longer word. Inside one file, Ctrl+F finds and Ctrl+H replaces.

## Unsaved changes and finished runs

- **Ctrl+S** saves. A run saves the open file before it starts.
- The project stays open when its last open file is closed or goes to the trash. The middle then says so; pick a file in the Explorer.
- An open file that is deleted or moved outside NanoMuck keeps its text on the screen, with **Save it again** and **Close it** above it. When the project has a new file with the same text, NanoMuck offers to go on in that one, with what you typed.
- Closing the window while a build or a simulation runs asks whether it goes on in the background or is stopped. In the background it is finished, the result is saved, and then NanoMuck ends completely.
- Closing the window with an unsaved file asks **Save and close**, **Discard and close** or **Cancel**. Reloading the page, or closing it in a browser, asks the browser's own question.
- A dialog with changes in it asks before Escape, a click outside or its close button throws them away, the project setup and the **FPGA to ASIC handoff** included; a file link in the handoff's findings asks the same question. While the handoff imports a folder it cannot be closed, and those links wait.
- In **Setup and health**, switching between **Setup** and **Health** keeps what Health was doing: a running repair, its result and a prepared support bundle.
- A link that opens another file (a finding, **Open failing check**, **Edit clock constraint**, Go to Definition) asks **Save**, **Discard changes** or **Cancel** first. A link into the file you are editing only moves to the line.
- Another project appears only once it is ready: opened by the service, its files read and, for a bundle, verified. If that fails, or the open file then holds text you typed meanwhile and have not saved, the project on screen stays as it is and a message says so. **New project**, or a project asked for later, wins over a slower earlier one. A project whose first declared source is missing opens on its project file, with a message.
- A file that is still being read does not replace text you type meanwhile: save it, then open the file again.
- A run that ends adds its output as a tab without moving the keyboard focus: a simulation its waveform, a chip build that finished its layout. While you are typing or working in the editor the tab stays behind, and a message offers to open it. It never replaces a preview you opened yourself, which includes a tab you opened from that message.
- A run that is still in progress when you reload the window or come back to its project is followed again, with **Stop** in Run output. The candidate runs of an experiment are not: **Experiments** and the run history show them, and the run button reads **Watch run**.

A file that changed on the disk meanwhile: [A file that changes outside the window](PROJECTS.md#a-file-that-changes-outside-the-window).

## Overview (the dashboard)

The **Overview** is the first tab on the right. Open it from **Panels** in the menu button, or search for **Project overview**. Nothing on it starts
by itself.

**Journey** is the list of every result the project can have: the simulation, the chip build, and so on. Each row has its state, one sentence,
the number of the run and its buttons. The row of the next step carries the mark **Next**.

| State | Meaning |
| --- | --- |
| Passed | Ran on the current files and settings and passed every check, or every finding to look at was accepted |
| Needs review | Passed the required checks, with findings that a person has to look at and decide |
| Warnings | The lint found something that is often a mistake. The lines are in **Problems** |
| Limits not met | The run ended, and a value is outside the limits of the project |
| Failed | Did not complete, or a required check failed |
| Out of date | A file that this run reads, or one of its settings, changed since; the line names the file. Run it again. A new timing file does not touch a simulation, and a changed testbench does not touch the chip |
| Running | In progress |
| Not run | Never run, or the last run was cancelled |

The buttons of a row:

- **Waveform** opens what the last simulation recorded; **Open log** stands there when it recorded none. **Layout** opens the layout of a finished
  chip build. **Outputs** shows every file of that run in Results. These three never start anything.
- **Run** and **Run again** start a run. **Inspect** shows the steps of a build. **Open** opens the place where this kind of check is started.
- A grey button says why below it, with **Check again**.

**Verify & characterize** above the list opens the panel [Characterization & signoff](../characterization-and-signoff.md), **Open Problems** the list of findings.

Below the list, folded:

- **Target & technology**: the fabrication target with its deadline, the top module, the process, the cells and the clock.
- **Evidence & prerequisites**: the seven stages from an idea to a chip, each with **Open step →**. The same list is in **Chip project guide**. A project with
  only a circuit or a drawing is asked for its own simulation or layout check there, and not for a testbench or a clock.

**Accepted findings** shows what somebody accepted, with the reason and the name.

In a copied or moved project the Overview also says how many earlier runs came with the folder and are not
counted, with **Show in Results** ([copying or moving a project](PROJECTS.md#copying-or-moving-a-project)).

## Problems

Open it with **Ctrl+Shift+M** (the same keys bring it to the front when it is behind another tab, and close it when it is in front), or with the two numbers in the bar at the bottom (errors and warnings). It has two views, **Current** and **History**.
**Current** lists:

* **design**: missing modules, unconnected inputs, unused modules, memory placements that name no instance; each opens the file and line;
* **target**: wafer.space or Tiny Tapeout settings that cannot work;
* **simulation**: errors and warnings of the last simulation, the last lint, a proof and the clock review, located in the source;
* **build**: every check of the last chip build that did not pass, with its step; click to open that step (design rule findings open their locations);
* **results**: results that are out of date;
* **runtime**: settings that an older installation lacks. Repair in **Runtime Setup** adds them.

The word at the start of a row says what kind of finding it is:

| Word | Meaning |
| --- | --- |
| Failed | Something is wrong, or a run stopped at it |
| Not decided | A proof ended without an answer. Nothing is wrong, and nothing is sure. It counts as a warning, not as an error, and it does not hold the next step back |
| Not checked | A tool could not read or handle this part, so it says nothing about it |
| Warning | A tool found something that is often a mistake |
| Needs review | It can be right or wrong. Only a person can decide |
| Info | Only to know, for example what an earlier chip build had |
| Out of date | A run said this about an older state of the project. The line below it says what to do |

One mistake is one row. When the simulation and the lint find the same at the same line, the row has the words of the newest run that says something about this
line, and *Also found by* names the others. After you change a file, the findings about it read *Out of date*. They are gone as soon as a lint has
read the new file and does not find them again. **Details: the tool's own words** below an entry shows what the simulator wrote.

**A loop** (*Circular combinational logic*) is a signal that is made from itself without a clock between. **Follow the loop, step by step**
lists the way through the design; each step leads to its line. Break the way at one step: take the old value from a register
(`always @(posedge clk)` with `<=`). Verilator shows one example of the way, and sometimes only different bits of one signal are meant.

A finding of a run names the run with its local date; point at it to see the exact time and the run ID. A build finding also says what to
try next. The buttons of a row are **Open evidence**, which shows the line of the report it came from ([how](OPEN_EVIDENCE.md)), and **Accept with reason…** where
that is possible.

**The button in the top bar counts the open findings,** and shows exactly these: *Shown: the 3 open findings*. **Show all** brings the notes and the earlier builds back. While the next build or another run goes on or waits, an empty list says so: it is not known yet whether a finding is gone. When it has ended, the list shows what is open then.

**To narrow the list,** switch **Errors**, **To look at** and **Info** on or off, choose one source instead of **All sources**, or type into **Filter findings**.
**Clear filters** shows everything again.

Messages that the chip tools print in every run are not errors of your design. They are in [Run review](../WORKSPACE_AND_RUN_REVIEW.md#completed-runs) under *events*.

## Accepted findings

Some findings ask for a decision, not for a repair, for example a slightly slow signal edge in an accepted build. If you looked at it and
accept it:

1. Press **Accept with reason…** beside the finding.
2. Write the reason (at least ten characters) and your name, then press **Accept this finding**.

The decision is stored in the project file (`waivers`) with the build, the check, the reason, the name and the date, so it is
reviewed and versioned with the design. It covers that build only: the next build shows the finding again. **Undo acceptance** takes it back.

Findings that block a build (design rules, the comparison with the circuit, failed timing…) cannot be accepted; they must be fixed.
A build reads *Passed* once every finding to look at is accepted.

## History: all runs

**History** in the Problems panel lists every run of the project, newest first, also those from earlier
sessions: kind, state (a chip build says *accepted*, [*completed*](ASIC_FLOW.md#read-the-result) or *finished, not accepted*), start time and duration. Its buttons:

- **Steps** opens the step inspector of a chip build, live while it runs. **Open** shows the output of any other run.
- **Outputs** opens the run in Results.
- **Stop** ends a run that is going. Use this and not `kill`, because then the run is recorded as cancelled and keeps its logs.
- **vs previous** shows what changed between a chip build and the one before it: every parameter and every design file that differs.

The bar at the bottom shows *● running* while something runs; click it to come here.

Runs that came with a copied or moved folder are not in this list: the view says how many there are, and Results
shows them read-only ([copying or moving a project](PROJECTS.md#copying-or-moving-a-project)).

## Trusting a project

A project can bring code of its own: testbenches, scripts, constraint files and commands in its
project file. Simulating, building or checking it, or opening it in a native tool, runs that code
with your permissions, and it can read and change your Windows files.

So before anything of a project runs for the first time, NanoMuck asks **Run code from this
project?** It does not ask about a project that it made itself on this PC from a template.

* **Trust this project** runs what you started. NanoMuck does not ask about this folder again.
* **Cancel** starts nothing. You can still read, edit and save every file: that runs nothing, so it
  asks nothing.

It asks once for each folder: a shared ZIP, an imported RTL folder, a project you opened from disk,
and every project from a version that did not ask yet, your own included. If the folder is copied,
moved or renamed, or deleted and put back, it asks again. **Chip & pads** reads the core's ports with
Yosys when it opens, so it shows *Waits until you trust this project.* and a button instead.

This is your consent, not a sandbox. NanoMuck does not check the code and does not limit what it
does after your yes, and the yes also covers files that are added or changed later. Go on only if you
trust who made the project. A terminal you open yourself is your own shell and does not ask. A lab
script and the picture of a schematic keep their own question.

Your answers are small files in `%LOCALAPPDATA%\NanoMuck\project-trust`, never in the project. To
take them all back, close NanoMuck and delete that folder: it then asks about every project again,
those from a template included. No setting turns the question off.

Two other questions or messages belong to safety and not to your design:

- **A build that does not start because of tool versions.** A project can record the versions it was built with. If yours are others, a dialog says which
  and what you can do ([a refused run](../TOOLCHAIN_PINNING.md#6-a-refused-run)).
- **An access token.** The service on your PC can ask every program for a key. It is off by default; [Local trust](../LOCAL_TRUST.md) says what it
  protects and how to turn it on.

## Settings, text size and themes

The gear opens the **IDE settings**: theme, colours, editor font size (8 to 32), tab size, word wrap, the small overview beside the text, **Auto save**, the question before
moving files to the trash, the folder for new projects, the font size of the terminal and, in the installed app, how NanoMuck updates itself. A
theme and its colours show at once; **Save settings** keeps your choices. **Restore defaults** fills in the defaults, and you save them. These settings belong to this PC. The
settings of a design are in **Project settings**.

**Larger text.** In the editor only: search for **Increase editor font size** or for **Decrease editor font size**. The whole window, in the installed app:
**Ctrl+=** and **Ctrl+-** (90 to 150 %), or **Ctrl** and the mouse wheel; **Ctrl+0** for 100 %. In a browser use the zoom of the browser. **Comfortable** and **Compact** in the menu change the
spacing of the rows.

**Themes.** Dark (the default), **Soft light** (light, but not too bright), light, high contrast, or **Match Windows**, which follows the Windows setting. Choose
one in the menu or in the settings, or click ◐ in the bar at the bottom. The editor, the waveforms and the other panels follow.

**Colours.** Each theme comes in seven families: **Mint** (the default), **Ocean**, **Violet**, **Paper**, **Rose**, **Graphite** and **Christmas**. Choose one under
**Colours** in the menu or in the settings. Red for wrong, amber for a warning and green for good stay the same. High contrast has its own colours. The text area
follows the theme only, not the family.

## Which tool when

**Which tool when…** in the **Help** menu lists every tool by the stage of the work. Each entry says when to use it, how, and where it is, with an
**Open** button. A tool that the project does not support says so. Search by what you want to do (waveform, timing, terminal…).

## Explanations, documentation and files

Longer explanations sit behind the **(i)** marks. Where the documentation says more, **Read
more** in the popover shows that page inside NanoMuck, over what you were doing: a dialog
stays as you left it underneath, and `Esc` closes the page. The pages ship with the app, so they
match its version and need no network or repository access. Links between those pages work
there; a link to anything else is written out, so you can copy it.

The bar above a page has **Contents** (its chapters), **All pages** (every page of the app) and the field
**Find on this page**, also with `Ctrl+F`: `Enter` goes to the next place, `Shift+Enter` to the one before.

**Raw output** in a viewer's strip shows an output as the tool wrote it. In a browser, **Open the
file** downloads the file itself. In the desktop app that link does not work, so NanoMuck shows
where a saved file is on your PC instead, with **Copy path**.

## The version

The bar at the bottom shows whether the background service runs: **Service running**, **Looking for
the service**, **No answer, trying again** or **Service stopped** (**Retry** then stands beside it).
Point at it to see the version and the source revision of the service and of this window. **About
NanoMuck & tool versions** in the **Help** menu shows those of the chip tools too. If the window and
the service come from different builds, the bar says so. Close and reopen NanoMuck. If this stays, restart the
computer: the background service can keep running after the window closes. If it still stays, run the
newest installer; your projects and recorded runs are kept.

## The terminal

Search (Ctrl+Shift+P) for **New terminal**, or press Ctrl, Shift and the key with the backtick (left of the 1 on many keyboards). Without Shift the same keys show or hide the panel. Each terminal tab is a Linux **bash** shell inside the NanoMuck runtime (the WSL
distribution `NanoMuck`, or `Wafersmith` or `SiliconBench` if it was set up under an earlier name of the program; `sb-help` shows which), started in the project folder, not Windows PowerShell. The
first lines show the project as both a Linux and a Windows path. Windows drives are under
`/mnt` (`E:\` is `/mnt/e`); the runtime's own files are at `\\wsl.localhost\NanoMuck\` (or `\\wsl.localhost\Wafersmith\` or `\\wsl.localhost\SiliconBench\`)
in Explorer.

| Command | What it does |
| --- | --- |
| `sb-help` | Where you are, how paths map, where runs, builds and PDKs live |
| `sb-ps` | Every process grouped by the run it belongs to (a build's Yosys, OpenROAD, Magic, KLayout, Netgen), with what each one does, its memory and how long it has run; then the IDE's terminals and tool windows; Linux services are counted (`sb-ps -a` lists them). Ends with memory and swap use |
| `sb-where PATH` | The same location as a Windows path or as a Linux path |
| `librelane-shell` | A shell with LibreLane's exact tool versions |
| `librelane-python` | Python inside LibreLane (`librelane.steps eject` / `run`) |

**Where am I?** and **What's running?** in the terminal header run `sb-help` or `sb-ps` in one terminal of their own, **Help**. If you have typed in it yourself, the next press opens a new one, so the answer always comes.
A second terminal of the project gets a number: `Traffic Light`, `Traffic Light 2`. The prompt shows the project and the folder in it, `Traffic Light/rtl $`, and not the name of your PC.

**Run in terminal** on a run step runs its command once: closing the Terminal panel and opening it again, or opening another project, starts a plain shell.
To stop a run, use **Stop** in [History](#history-all-runs), in the menu beside the button of the top bar, or on the page of the run.
