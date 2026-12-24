# NanoMuck projects

A project is an ordinary folder. It holds one project file that ends in `.nanomuck`, and your sources, testbenches, constraints, drawings and
notes. The runs are in the hidden folder `.wafersmith` inside it. Paths in the project file count from the project folder, so you can move or copy the
folder, and you can use the files with other programs too. The format is described in `schemas/project.schema.json`.

In Windows a double click on the project file opens it in NanoMuck. For a file that ends in `.sbproj`, click it with the right button and choose
**Open with**: other programs use that ending too, and what they open stays theirs.

Project files made with version 0.5.0-rc.5 or before end in `.sbproj`. They open as before and are saved under their old name; nothing is renamed. A project from the
example **Portable inference MAC** still ends in `.sbproj`, because the script it brings looks for that name. An older NanoMuck cannot open a file that ends in
`.nanomuck`: rename it to `.sbproj` there. The content is the same. If the project uses a setting that the older version does not know (own blocks in a chip, a time or a range in a Monte Carlo measurement, a DC sweep that ends below zero), the older version refuses it and names the place: take the setting out there, or keep a copy of the project from before the update.

On this page: [make a project](#make-a-project), [the hierarchy of a design](#design-hierarchy-and-navigation),
[drawings](#drawings-and-native-tools), [files that change outside](#a-file-that-changes-outside-the-window),
[a project that does not open](#a-project-that-does-not-open),
[copy or move](#copying-or-moving-a-project), [share](#sharing-a-project-with-another-person).

## Make a project

1. On the start screen choose **Create new project** for your own design, or **Examples** for a copy of a finished one. The examples stand in groups by area, two in each. In an open project the same two are in the **File** menu: **New project** and **Examples**.
2. Give it a **Project name**. Under **Parent folder** choose where its folder is made. **Always create new projects in this folder** remembers the choice.
3. Press **Create project**, or Enter in one of the two fields. If the folder or the name cannot be used, a sentence beside them says why, and nothing is made.

You get your own copy of the example. The example itself stays as it is, so you can break your copy and start again. A new project opens on its
`README.md`; `GUIDE.md` beside it is a lab with steps. Markdown files open as a page; **Edit Markdown** switches to the text.

A project that you made from a sample of an older version still opens, also when that sample is no longer in the list.

**Your own files:** choose **Create new project** and press **Create project**. A form opens. Choose a workflow (**Digital RTL**, **Analog SPICE / schematic**, **Physical layout
drawing**, **Thin film / MEMS**, …). The form then asks only what this kind needs: the **Chip process**, the name of the module, circuit or cell, the clock period (`40`, `40 ns` or `25 MHz`). Without a chip build the process and the clock
are kept on this PC, and **Digital ASIC build** in the project settings starts with them. The form
ticks the usual files; the others are under **More files**. The last line shows what will be written. Nothing is run. You fill the files. A process that is not installed can be added under **Process nodes** ([how](../PDKS.md)).

Verilog that you already have comes in with **Import RTL / FPGA → ASIC…** in the **File** menu ([FPGA to ASIC](../FPGA_TO_ASIC.md)). The settings of the
project (sources, top module, testbench, clock) are in **Project settings** ([every setting](../BUILD_SETTINGS.md)).

If **Create project** is grey, the form says why: the name is empty or cannot be a folder name, the parent folder is missing, or the service does not answer.

## Design hierarchy and navigation

**Design hierarchy** (Ctrl+Shift+H, or the command palette) indexes the project's RTL sources directly, without
running any tool, and shows the instance tree from the design top:

* every instance with its module; click one to see its ports (direction, width) and what each
  port is connected to in the parent, its parameter overrides, and buttons that open the
  module's definition and the line that instantiates it;
* **Synthesis view** (`SYNTHESIS` defined, as the build sees the design) and **Simulation view**
  (as the simulator sees it): for example, a RAM that is SRAM macros for the build and a
  register array for simulation. The simulation view starts at the top of the test and shows the
  design below it. Without a test it starts at the design;
* hard macros (the target's SRAM macro, hardened blocks) and library cells, and, for a
  wafer.space project, each macro's placement from `target.srams`;
* problems found before any tool runs: a module that no source defines, an SRAM placement that
  names no macro instance (or the wrong cell), a macro instance with no placement, input ports
  an instance leaves unconnected;
* the modules that the top module does not use. They are not checked and not built. When your whole
  design is among them, the wrong module is the top: choose the right one as **Top module** in **Project settings**;
* a module that stands in two files. The view opens the one that Verilator uses, the first in the list. Icarus Verilog and a chip build stop at this.

The index is for navigation and early integration checks, not an elaborator: a generate loop
is shown once (marked), and parameters are shown as written. For a wafer.space project the
top-level ports also say which `chip_top` pads the template connects them to; the
wafer.space panel's **Show in RTL** opens an SRAM row's instance here.

In the editor, hover a module name in Verilog/SystemVerilog to see where it is defined and its
ports, and press **F12** (or Ctrl+click) to open its definition, also in another file. The
index refreshes when the project opens and whenever a file is saved.

If the tree is empty or red, choose the top module and the sources in **Project settings**: the index reads only the files named there.

## Drawings and native tools

An analog project can hold a drawing (`.sch`) and a layout project a layout (`.mag`). NanoMuck shows both. A drawing of resistors, capacitors, sources, ground and net names can be made and changed here, also in a project with a chip process. A drawing with transistors is shown with a box for each of them, and only Xschem changes it; **Xschem preview** makes the real picture of the saved file and asks first, because Xschem can run code of the project. A layout shows its shapes, and the outline and the name of every part that Magic keeps in a file of its own. In its own small editors **Undo** and **Redo** (`Ctrl+Z`, `Ctrl+Y`) go up to 50 steps back until another file, or a newer text of this one, is shown; a click chooses a part, a wire or a shape, and `Delete` removes it. In the drawing editor `Ctrl` with the mouse wheel makes the sheet larger, and the arrow keys move the chosen part; `Enter` goes from the part to its fields and `Esc` back. The wires at a part come along when it moves, and the sheet says when it touches another wire, because that connects them. To edit a drawing with every function of its own program,
press **Open in native Xschem** above it; for a layout it is **Open in native Magic**. The program opens as a tab. Save there before you simulate, then press
**Stop session**.

The symbols of the transistors come from the installed process kit of the project's process, not from the project. Magic and KLayout too start with the files of that process. If the kit is missing, a message names it and says how
to install it. A finished layout file still opens in KLayout then, without the names of its layers. A transistor symbol also holds numbers that follow from its size (`ad`, `as`, `pd`, `ps`, `nrd`, `nrs`). If you change its width or its number of
fingers, change these too, otherwise the simulation uses the old ones.

## A file that changes outside the window

You can keep a project open while another editor, a script or a second NanoMuck window writes into its folder. The open
file is read again when you come back to the window, unless it holds unsaved text, and the cursor stays where it was. A short message
says so, and **Undo** starts from the new text: it cannot bring the older text back over the work of the other program. When you
save a file that has changed in the meantime, NanoMuck asks first: **Keep my text** replaces the file, **Load the file**
drops your text, and **Cancel** changes nothing. Auto save never replaces such a file; it says so and waits for **Ctrl+S**.

The forms that save settings do not write over a changed project file either. The save is refused once with a message, the file is
read again, and the next save counts. Check the values first: a form can show what is in the file now instead of what
you typed. In the dialogs for Tiny Tapeout, wafer.space and the chip planner that happens only when the same part of the file
changed. **Project settings** does not read the file again by itself: choose **Discard edits & reload** there.

## A project that does not open

The project file is a text. When another program damages it, or a comma is lost while you edit it by hand, the project does not open. NanoMuck
then shows a window with the reason, the text and the wrong line:

- Correct the text and press **Save and open**. It is checked before it is written; a text with a mistake is not saved.
- **Use good settings** puts back the settings as they were when you last saved them here or when a run last began. The damaged file is not thrown away: it
  stays in the project folder, for example as `My chip damaged.txt`. The button is there when NanoMuck has such a copy. It makes one
  when you save the settings in the window and when a run begins. A project that you only open stays as it is.
- **Cancel** changes nothing. Your other files are not touched by any of this.

## Copying or moving a project

A saved run counts only in the folder it was made in. When you open a copied or moved project:

* the Overview shows the results as not run and the guide shows those steps to do; **Run again** to get results for
  this folder;
* **Results** lists the runs that came with the folder below this folder's own, under **Earlier runs from another
  folder**. Open a row to see its files; a file opens in the usual viewer, labelled `Earlier run`. The grey mark says
  only what the record says (`Recorded as accepted there`, `Recorded as failed there`, `Outcome unknown` and so on).
  Earlier runs cannot be re-checked, reviewed or compared, their files are not handed to native tools, and
  neither **Latest gate schematic** nor cross-probing uses their netlists (except for a record that only spells
  this folder differently, see below). A run folder with no run record (`job.json`) is not listed, and those two can
  still use its netlist. The search box and the format list filter earlier runs too. History that a link or junction
  keeps outside the project folder is not listed;
* the Overview and **History** say how many there are, with **Show in Results**; Run review and the pipeline panel say
  it too, without the button.

**Block builds** that came with the folder must be built again here. Chip assembly uses only block builds made in
this folder, and none whose run folder is itself a link or that a `.wafersmith` or `runs` link keeps outside the
project. A run recorded under another spelling of this folder's path (letter case or slashes, as after a
case-only rename) was not brought from elsewhere: its block builds still count for chip assembly and its netlists
for **Latest gate schematic**, although Results lists it as earlier.

A saved waveform view belongs to the testbench and the file, so a change made while viewing an earlier run also
applies to later runs of that bench. Returning a folder to its exact old path lists its runs as before. After a
move, open the project from its new place; window layout choices and Design Suite tool bindings are kept per folder
path and need setting again. Portable bundles and ZIP exports carry no run history. See
[T-52](../TROUBLESHOOTING.md#t-52-the-runs-of-a-copied-or-moved-project-do-not-count).

## Sharing a project with another person

1. Open the project and choose **File → Share project…** (the menu button, the project menu or **Find an action**).
2. The files this project is known to need are ticked, each with what it is for: the sources and everything they
   include, constraints, netlists and the SPICE files they include, the layout and the drawings it is put together from,
   characterization files, the inference lab, the MNT files (folder `mnt`), the recorded tool versions (`nanomuck.lock.json`) and the guides. A warning names a needed file that will
   not be in the ZIP.
   NanoMuck cannot see every file a script opens, so look at **… other project files are not in the ZIP** too, or
   choose **Select all project files**.
3. Tick that you reviewed the selection, then **Create the ZIP**. Send the ZIP and its SHA-256; both have a **Copy**
   button.

To open a ZIP somebody sent you, choose **Open a shared project (ZIP)…** on the start screen or in the **File** menu.
Choose the ZIP, a name for the new folder and the folder to put it in. Importing runs nothing. The first run asks you,
because it executes the project's own code. If the project names files that were not in the ZIP, or that no shared ZIP can
hold, NanoMuck says which ones; ask the sender for them.

The same NanoMuck version does not guarantee the same tool versions: the Linux tools are installed on each PC and
can differ. When a project records its tool versions and yours are others, an ASIC build does not start and a dialog
shows what can be done ([TOOLCHAIN_PINNING.md](../TOOLCHAIN_PINNING.md#6-a-refused-run)). More on what travels and how
it is checked: [section 6 of the project format policy](../PROJECT_FORMAT_AND_UPGRADE_POLICY.md#6-sharing-a-project-so-another-user-can-reproduce-it).
