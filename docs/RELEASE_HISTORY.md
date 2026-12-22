# Release history: the versions before 0.5.0-rc.4

None of these versions was public; they went to a few testers or stayed in the project. The program had the name SiliconBench then. These notes were written when each
version was made, and only the name of the program was changed in them afterwards. What is in the current version is in the [release notes](RELEASE_NOTES.md).

## 0.5.0-rc.3 — 19 December 2026

**Windows 11 x64 release candidate. The installer is UNSIGNED.** It replaces 0.5.0-rc.1. **It is not an LTS release**: there is no support
period, no clean PC and no outside tester has tried it, and only the owner decides when a release gets that name. 0.5.0-rc.2 was never handed
out; its points are part of this list. The real chip tools ran from source on one PC, not from this installer ([what ran](#what-was-run-with-the-real-tools)).
This note was written before the installer was built. What is checked on the installer itself is recorded beside the release, not here.

### Read this first if you use 0.5.0-rc.1

* **Your projects, settings and Linux environment stay as they are.** Choose **Do not uninstall** if the installer asks.
* **Some results read "out of date" once,** because more is compared now. These are all Monte Carlo results; CACE results of projects with a process in `analog.pdk`; lint and
  formal results of projects with finished blocks; and all results of projects whose circuit files include other files of the project, or whose drawing uses symbols of the project. Nothing is
  lost; run them again.
* **A layout that passed before can fail now,** because more is checked. The old result does not change by itself, so run
  **DRC + Extract + LVS** again.
* **Draw layouts of GF180MCU and IHP projects again if you drew them in Magic from NanoMuck.** Magic had opened them with the layers of SKY130.
* **The New project list is shorter.** 17 samples are not offered any more. Projects that you made from them still open ([the list](#changed)).

### New

Samples and learning

* **18 samples in nine areas, two in each:** digital, analog, mixed signal, thin film, MEMS and nano, processors, AI hardware, process nodes and tape-out. Each has a guide
  with steps. Eight are new since 0.5.0-rc.1: PWM to Analog Lab, Sine DAC Lab, Optical Filter Lab, Pressure Sensor Lab, Nanowire Sensor Lab, Tiny RISC-V
  Microcontroller, Tiny Tapeout IHP Tile Lab and Tiny Tapeout IHP UART Lab.
* **A small microcontroller, from the program to the chip layout.** Tiny RISC-V Microcontroller is a 32-bit processor with 15 registers (RV32E), inputs and outputs, a serial port
  and a timer, as a tile for Tiny Tapeout on IHP. It comes with an assembler, example programs and 14 lessons. It is a teaching design: it is not a certified RISC-V processor,
  and no chip of it was made.
* **18 lessons inside the window** replace the nine stops of the old tool journey. Open **Learn the IDE**. A strip below your work says what to do next, and for most steps it sees by itself when you have done it. For the
  others you press **I did this** ([Learning](user-guide/LEARNING.md)).

Micro- and nanotechnology

* **The MNT workbench** (**Microfabrication → 04 · MNT workbench**) helps to plan small devices that are made in a cleanroom. It has 60 calculators, a picture of the wafer cut open after each step, material
  values with their sources, mask patterns with distance checks and GDS export, run cards for the lab, and the evaluation of measurements. Ten example projects and a course come with it
  ([the workbench](mnt/README.md)). The formulas are from textbooks, with their limits beside them. **No lab and no expert has checked them, and nothing in it approves a fabrication step.**

Circuits, layouts and process nodes

* **Four processes for circuits:** SKY130, GF180MCU, IHP SG13G2 and IHP SG13CMOS5L, each with its own transistor models, slow, typical and fast corners, random variation as far as its kit has
  it, layout checks, and simulation of the extracted layout. [PDKS.md](PDKS.md) says for each one what it can do and what was really run.
* **Limits on curves.** A project can say what its circuit must do: the highest and lowest value of a voltage or a current at one moment, or over a stretch of time. A simulation that misses a limit fails, and Run review
  shows the measured value beside the limit. If the limits belong to another kind of analysis, the result says that they were not checked ([Limits on curves](characterization-and-signoff.md#limits-on-curves)).
* **RTL → SPICE for several signals.** Up to 32 signals of a digital run can drive one circuit, not only one PWM signal.
* **Choose the chip process** in the wizard of **Empty project**. **Process nodes** has a **How to install** button for a process that is not there.
* **Corner sweeps** in the analog experiments work on every process that has transistor models, not on SKY130 only.

Chip builds and tape-out

* **Tiny Tapeout on IHP (shuttle TTIHP27a, deadline 8 March 2027).** A tile is built on IHP's 130 nm SG13CMOS5L process, checked with Tiny Tapeout's own precheck and exported as a repository.
  **The first build downloads about 1.7 GB** (6.5 GB on disk), because this process needs a newer LibreLane. The tools you already have are not changed. A 1x1 and a 2x2 tile were built
  on 17 December; Tiny Tapeout's own checks on GitHub passed for the 1x1 tile. The 3x2 tile of the microcontroller
  was built on 19 December. Nothing was submitted
  ([the profile and its limits](TINYTAPEOUT.md#ihp-sg13cmos5l-profile-ttihp27a)).
* **Known messages of the tools stand apart.** The chip tools print some lines in every run, whatever the design is. Run review now counts them in a group of their own and gives the reason for each one. A line
  is in the group only if its text, its step and the tool version are the same as in a run that was recorded and looked at. No check of a build uses this group.

### Changed

* **DRC + Extract + LVS checks more.** It uses all design rules of Magic (before: the quick part of them) and the foundry's own rules in KLayout. The comparison with the circuit also looks at the sizes of the devices.
  A layer that Magic does not know stops the check, because Magic would leave its shapes out.
* **A Monte Carlo run fails when a sample misses its limits.** Before, it read as passed. The report stays in the results and says how many samples missed.
* **A simulation fails when its curve is not complete:** when the simulator gave no number at a point, found no solution, or stopped before the end.
* **More changes make a result out of date:** a SPICE file that another one includes, a symbol that a drawing uses, the settings of Monte Carlo, the finished blocks of a project for lint and formal checks, and the process and the masks of the MNT workbench. **RTL → SPICE** refuses a waveform
  that is out of date.
* **Magic, Xschem and KLayout start with the files of the project's own process.** Magic refuses a layout that was drawn for another process.
* **New digital projects start with a reset that follows the clock** and with a fuller timing file. The digital samples were rewritten in the same way. Your own projects stay as they are.
* **17 samples left the New project list:** Digital Verification Lab, Registered Mux Lab, ALU Lab, Digital PWM Lab, Traffic FSM Lab, UART Transmitter Lab, SKY130 CMOS Inverter, SKY130 Inverter Layout, PWM Analog Chip Lab,
  Counter Chip Lab, Multi-block Lab, Chip Blocks Lab, Tiny Tapeout Tile Lab, Tiny Tapeout GF180 Tile Lab, wafer.space Chip Lab, RISC-V Out-of-Order Chip and ASAP7 Counter (learning). They stay in the source, in the folder `examples`.
  What they used is still in the app, for example the pad ring, chips from several blocks, wafer.space and ASAP7. The deadlines of the Tiny Tapeout shuttles ttsky26d and ttgf26c have passed.
* **A shuttle deadline that is over reads "passed".**

### Fixed

* **Magic opens GF180MCU and IHP projects with their own layers.** Before, it opened every project as SKY130 and did not say so.
* **The last output of a program is read.** When a chip tool ended quickly, its last lines could be missing from the log.
* **A slow Windows is not read as a missing Linux environment.** On a PC that was short of memory the app could say that the environment was not installed, and offer to install it. Now it says that the state is not known yet.
* **Lint, the clock check and the draft of the timing file read the finished blocks of a project.** Before, they stopped at the first block.
* **A new tile project opens without an error.** The missing name is a reminder until there is a build. The export still refuses without it.
* **The exported tile can name the hardware it needs** (`target.info.externalHardware` in the project file).
* **The guide names the repository checks that failed and the ones that did not run.**
* **The starting files of an empty project build a chip without an error and without a warning of the design,** on all four processes, when you tick the ASIC build in the dialog. Before, the example was too small for the power lines of the chip,
  and the build failed. The circuit files now have the name of their module.
* **A refusal of the project settings is shown where you press Validate & apply.** Before, it could lie outside the visible part of the window.
* **Ctrl+M always brings the other panels back,** and the keys of the waveform viewer work after a click in the waves.
* **A message no longer covers the buttons of a lesson or of a dialog.** Good news goes away by itself.
* Smaller ones: the option `-Wno-fatal` in a command line was counted as an error, and a table in the help pages broke at a `|` inside a cell.
* **The exported Tiny Tapeout repository builds the same tile as your PC.** Before, some settings were left out of the
  export without a word: synthesis strategy, defines, your own constraints file, the settings under Key parameters, and
  headers and memory images that your sources read. Now they are in it, or the export stops and says which one cannot be
  carried. **Export again if you use any of these.**
* **A tile that needs a define is stopped before the build.** Tiny Tapeout's tool reads your sources without the project's
  defines, so such a tile failed on GitHub only. The message says how to give the define a default.
* **A define with a Verilog number, such as `8'd3`, works in chip and tile projects.** The check before the build
  stopped with `File ... not found`.
* **The check of the GitHub results no longer says that your files differ** when only the line ends do. The app's own
  tile examples were affected.
* **A tile is no longer built on the wrong process.** When the shuttle and the process kit in the project settings do not
  belong together, the build stops and says what to change.
* **A design that is too big for its tile is said in plain words.** Before, the run only said
  `LibreLane exited with code 2`. Now it says how much of the room the design needs and what to do.
* **A failed placement is reported under Placement.** Before, the run said it failed in routing, because an early
  check with "antenna" in its name moved the progress there.
* **The file you click last is the one you see.** When two files were opened within a moment, the first one could take the
  place of the second.
* **Run repository checks works a second time.** On Windows the second run on the same export stopped with
  `Internal Server Error`, because the first one leaves read-only files behind. A first run without internet also no
  longer makes every later run fail.

### What was run with the real tools

On 19 December 2026, on one developer PC, from source and without the window. The numbers for each process are in [PDKS.md](PDKS.md#evidence).

* **Chip builds, each accepted with every check passed:** Counter Lab, FIFO Lab, Tiny8 Processor, Build Experiment Lab and Portable inference MAC on SKY130; the three Tiny Tapeout samples on IHP SG13CMOS5L. The microcontroller also passed Tiny Tapeout's precheck, 10 of 10.
  The build of the Counter has 47 messages from the tools, all of them known ones. Before the sample was rewritten it had 494.
* **Circuits:** RC low-pass, SKY130 Op-Amp, PWM to Analog Lab and Sine DAC Lab met all their limits. The data sheet checks (CACE) of the first two passed.
* **Layouts:** the op-amp, the amplifier of the PWM lab, the DAC, and an inverter on GF180MCU and on SG13G2 passed both rule sets and the comparison. Their extracted circuits met the limits.
* **Devices and random variation:** one device of each kind on GF180MCU, SG13G2 and SG13CMOS5L, and a pair of transistors with random mismatch on each.
* **The two Process node samples:** both chip builds were accepted, and both inverters met their limits at five corners. Mistakes put in on purpose (a wire that is too thin, a wrong width, swapped connections) were all found.
* **Experiments:** three chip builds of the Build Experiment Lab, one after the other, and a sweep over five corners on GF180MCU and on SG13G2. A Monte Carlo run with a limit that was too narrow failed, as it should.
* **Proofs:** the checks of FIFO Lab passed, found the mistake that its guide puts in, and passed again after the repair.
* **A layout on IHP SG13CMOS5L:** an inverter passed both rule sets, the comparison and the curves from the layout.
* **The exported Tiny Tapeout repositories** of the three samples on SG13CMOS5L passed the checks that the repository runs itself. Nothing was sent to Tiny Tapeout.

Only with stand-ins for the tools, or only as a test of the source:

* Magic, Xschem and KLayout with the files of GF180MCU and the IHP kits. The files were found in the kits; the programs were not opened with them.
* A process download that breaks off or has a wrong checksum.
* The lessons, the MNT workbench and the other new pages. They were not looked at in the window of an installed app before this note was written.

### Known limits

* **All limits of [0.5.0-rc.1](#known-limits-1) still apply**, except where a point above says otherwise.
* **The resistor `rhigh` of IHP SG13G2 reads 11 % too high** in the kit that LibreLane uses. The kit takes 0.04 µm off its width twice. NanoMuck does not change the kit ([details](PDKS.md#ihp-sg13g2-the-resistor-rhigh-reads-11--too-high)).
* **On the two IHP processes the kit's random variation works in one way only,** as the difference between neighbours (mismatch). The spread that moves all transistors together is refused, with the reason.
* **On GF180MCU and IHP a corner changes the transistors only.** Resistors, capacitors, bipolars and diodes stay typical.
* **Circuits and layouts on IHP SG13CMOS5L are experimental,** and there is no sample for them. Its models are compiled with one command after the first chip build ([how](PDKS.md#ihp-sg13cmos5l-its-own-librelane)).
* **GF180MCU (583 MB) and IHP SG13G2 (407 MB) are optional downloads** with one command, not part of setup ([how](PDKS.md#installing-gf180mcu-and-ihp-sg13g2)).
* **ASAP7 is for learning only.** No factory makes it.
* **The values in the four samples for films, MEMS and nano are for teaching,** and the measurements in three of them are made up.
* An accepted build means that the checks on this PC passed. It does not mean that a foundry or a shuttle takes the design.

## 0.5.0-rc.1 — 16 December 2026

**Windows 11 x64 release candidate. The installer is UNSIGNED.** It replaces 0.5.0-beta.5. It is a candidate for a first
long-term release (LTS) for Windows. **It is not an LTS release**: there is no support period, no clean PC and no outside
tester has tried it, and only the owner decides when a release gets that name. **What is new here was checked from source,
with stand-ins for Windows, WSL and the chip tools.** The real chip tools ran once, with a trial build made before the last
fixes. This note was written before this release's installer was built. What is checked on the installer itself is
recorded beside the release ([the review of this candidate](RELEASE_CANDIDATE_REVIEW.md#4-checks-on-the-built-candidate)),
not here.

### Read this first if you use 0.5.0-beta.5

* **Beta.5 can lose project settings, and it can call a failed run passed.** Both are fixed here; the first two points under
  [Fixed](#fixed-1) say when it happens.
* **Every project you already have asks once before its code runs.** The question is **Run code from this project?** It is
  there for projects from other people, and NanoMuck cannot tell which older ones are yours. For your own projects
  choose **Trust this project**. It asks again when the folder is copied, moved or renamed.
* **Your Linux environment stays where it is.** Only a new one goes into the new suggested folder.
* **The installer may recommend to uninstall beta.5 first. That is not needed:** choose **Do not uninstall**
  ([Install, section 5](user-guide/INSTALL.md#5-upgrade)).

### Security

* **A project from somebody else no longer runs its code without a question.** Simulating, building, checking, opening it
  in a chip tool and other actions wait for your yes. The question is your consent, **not a sandbox**: after the yes the code
  has your rights and can change your Windows files, and the yes also covers files that are added or changed later. A
  terminal that you open yourself does not ask ([Trusting a project](user-guide/WORKSPACE.md#trusting-a-project)).
* **The background service uses only the files that came with it.** Up to and including 0.5.0-beta.5 it preferred files in the
  folder for temporary files. A program of your account could have put a changed setup script there, and that script can run
  as administrator.

### New since 0.5.0-beta.5

Your projects

* **A folder for your projects is filled in** on the start screen: `NanoMuck` in your home folder, or the projects folder
  of the settings. It is made with your first project. A name or a folder that cannot be used is explained at the field.
* **Share a project** (**File → Share project…**). The files it needs are ticked for you, the recorded tool versions among
  them, and a missing or unticked one is named. You get the path of the ZIP and its SHA-256 to copy. **Open a shared project
  (ZIP)…** is on the start screen too, and a ZIP that cannot be used is explained in plain words. The readme inside says what
  to do when you opened the ZIP in NanoMuck, and when you only have the file.
* **A file that another program changed is not replaced without a question.** When you save it, choose **Keep my text**,
  **Load the file** or **Cancel** ([details](user-guide/PROJECTS.md#a-file-that-changes-outside-the-window)).
* **Other tool versions than the project records:** an ASIC build that is refused for this reason opens a dialog. You can open
  **Runtime Setup**, use this PC's tools from now on, or run once with them. That one run is recorded as custom and
  unverified.

Your results

* **The layout opens when a chip build is finished**, no longer the netlist. While you type, a notice offers it instead. The
  Overview has a **Layout** button.
* **A failed run says more.** Its card shows the first error, not only an exit code. After a lint error, or when a tool was
  killed, you read what to try. A failing testbench shows its own message among the first errors.
* A saved run record that is damaged no longer stops a project from opening. It is left out, **Problems** names it, and
  nothing is deleted.
* Links in a project's README open its files.

Setting up the Linux tools

* **A folder is filled in** (`%LOCALAPPDATA%\NanoMuck-Linux`), and the checks of your PC stand under it. If a check is
  wrong, tick **Install anyway**.
* While setup works you see the step, the time and the last line of the log. A failure names the step and, when it can, a
  probable cause.
* **After the restart that setup asked for, open NanoMuck again:** Runtime Setup opens by itself, or a message offers it
  when you are typing or have a dialog open. It waits for **Resume setup**. If WSL still does not work then, setup says why,
  for example that virtualization is off. It no longer asks for the same restart again and again.
* If Xschem, ngspice or CACE cannot be installed, setup warns and goes on: digital design works without them.
* Setup stops when LibreLane is not the version that this release was checked with. It no longer changes the default WSL
  version of your PC. It works with account names such as *O'Brien* and *Jürgen* (tested with stand-ins).

When something goes wrong

* **If the background service does not start, one dialog says why.** The window keeps trying, also when the service comes late.
* **The service writes a log file**: `%LOCALAPPDATA%\NanoMuck\logs\nanomuckd.log` and one older file, at most 5 MB
  each. The diagnostics bundle holds the end of it.
* **A fault in the window no longer leaves an empty page.** You see the unsaved text of the open file with a **Copy** button,
  and you can reload, or open NanoMuck without the project.
* **Help** in the menu has the first run guide, your first chip, Troubleshooting, **Setup and health** and **Create a
  diagnostic report**.

### Fixed

* **Project settings were overwritten (also in 0.5.0-beta.5).** **Apply constraints**, **Save analysis settings** and the
  resistance threshold of the RC simulation wrote the whole project file as it was when you opened the project. What you had
  saved in the `.sbproj` in the editor since then, or what another program had written, was lost. Now they change only their own
  values, and when another program has changed the file, the save is refused once and the file is read again. If you worked
  like that in beta.5, check the settings of your project.
* **A failed run could read as passed (also in 0.5.0-beta.5).** The window could miss the end of a run. A first simulation that
  had failed then went on reading as running, and the next step said that it had passed. Found and tested with a stand-in for
  the simulator.
* **Run target checks** and **Prepare workspace** in **Characterization & signoff** could not work from the window.
* A request that the service refuses now gives a readable reason.
* The installer asks you to close an open NanoMuck window before it replaces anything, if you chose **Do not uninstall**.
  The uninstaller of beta.5 does not ask about unsaved text, so save your files first. In an account with an apostrophe in its
  name the installer no longer believes that the service is running.
* A simulation whose Linux environment disappears ends as failed, not as running for ever.
* Smaller ones: **Open log** for a simulation without a waveform, the next step beside the readme of a new project, the cursor
  after a file is read again, code blocks in **Help**, reasons on greyed buttons of Runtime Setup, more forms of account names
  blanked in the diagnostics bundle, and one harmless trace less in the log of the service.

### What behaves differently

* Until a project has a simulation or a build, the stages **Simulate** and **Build** bring the panel with the run button to the
  front each time, also over an open Terminal.
* Earlier 0.5.0 versions suggested a folder for the Linux environment inside the folder of the app. An environment there goes
  on working. Look at [INSTALL.md](user-guide/INSTALL.md#7-remove-everything) before you delete that folder.
* **Privacy:** the developer's account name and an e-mail address are gone from the examples and the documents. A check looks
  for such data in the source, and the tool that makes the release folder looks in the folder and inside the installer. The
  hosted release workflow does not use it yet.
* The release folder also holds `INSTALL.md`: installing, upgrading and removing, for somebody who has never seen NanoMuck.

### Install and upgrade

* **Windows will warn you** (unknown publisher). Compare the installer's SHA-256 with `SHA256SUMS.txt` of the **same release**.
  Never turn off Windows security. On some new Windows 11 PCs Smart App Control blocks unsigned programs; then this version
  cannot be used on that PC.
* Save your files, let builds finish, close NanoMuck and run the installer. Your projects, their runs and the Linux
  environment are not part of the app and stay. The format of projects and run records did not change.
* To go back to beta.5, read [Rollback and recovery](ROLLBACK_AND_RECOVERY.md). It runs the code of every project without a
  question.

### What was checked

* **From source, on one developer PC, on 15 and 16 December 2026:** the Python tests, the interface tests, the browser tests in a
  headless browser and the tests of the desktop shell. The numbers in
  [the review](RELEASE_CANDIDATE_REVIEW.md#3-what-was-checked-and-how) are of an earlier commit. Those of the final one are kept
  beside the release.
* **With the real chip tools, once, on the same PC:** the background service of a trial build took the Counter example from
  Verilog to a SKY130 layout, showed the results again after a restart of the service, and failed at a 1 ns clock as it
  should ([record](evidence/rtl-to-gds-counter-0.5.0-rc.1-trial.json)). A script did this, without the window.
* Sharing was tried with every template, from one folder to another **on the same PC**.

### Not checked

* **No clean PC, no second PC and no outside tester.**
* The changed setup scripts ran only against stand-ins. A setup from zero, a real restart, virtualization that is off, a
  proxy and a full disk were not tried.
* When this note was written, the new dialogs, the questions of the installer and the log of an installed app had not been seen
  on a real desktop. The final build had run no real chip tool, and the trial build had not run the Counter again with a
  corrected clock.
* A PC without Microsoft's WebView2: the installer downloads it from Microsoft then. That was never tried.

### Known limits

* **Unsigned**, no automatic updates, Windows 11 x64 only.
* **NanoMuck uses the internet after setup too, and does not ask first.** A chip build, an analog simulation and the check
  of the tools start them through the Nix package manager. It renews its package index when its copy is older than about an
  hour, and it can download small helper programs. The trial run, the first one in three weeks, added about 30 MB. What a run
  does without internet was not measured
  ([the internet after setup](user-guide/RUNTIME_SETUP.md#the-internet-after-setup)).
* The list of needed files of a shared project cannot be complete: a script can open a file whose name it puts together while
  it runs. A shared project can still give other results on another PC; that was never tried. Simulations use the tools of
  the PC they run on, also when the project records others.
* The pipeline panel and the build experiments show a refused start as text, without the dialog.
* After a lint error in a chip build you get the line of the log. It does not open the source file.
* Two PCs that install this version on different days can get different versions of some tools, because setup downloads them on
  that day.
* The background service keeps running after the window closes. Any program on this PC can use it, also one of another user
  ([local trust](LOCAL_TRUST.md)).
* **Licences: no lawyer has read this** ([third-party components](THIRD_PARTY.md), section 8). Pass on the whole release
  folder, never the installer alone.
* **Do not pass on 0.5.0-beta.1 to 0.5.0-beta.5.** Their installers and source archives still hold the developer's personal
  data, and the history of the repository does too.
* The limits of the waveform viewer and of drawings in the notes of 0.5.0-beta.5 and 0.5.0-beta.4 still apply.
* Not tapeout certification, foundry or shuttle acceptance, or a fabrication service ([support matrix](SUPPORT_MATRIX.md)).

**Reporting a problem:** tell the person who gave you this installer. Say the version (menu button, **Help**, **About
NanoMuck & tool versions**), your Windows version, what you did, what you expected and what happened. Attach the report
from **Help**, **Create a diagnostic report**; you see what is in it before it is saved, and nothing is sent anywhere.
Security problems: see [SECURITY.md](../SECURITY.md).

## 0.5.0-beta.5 — 9 December 2026

**Windows x64 beta. The installer is UNSIGNED.** This beta replaces 0.5.0-beta.4. It fixes the typing problem of the
source editor and the small screen items that a check of the installed 0.5.0-beta.4 window found. **Nothing in it was seen
in a real window, and the typing fix was not tried with a real keyboard or an input method (IME)**: it was checked from
source, with unit tests and headless Chromium with simulated keys. This note was written before this release's installer
was built: what is checked on that installer is recorded in the candidate review, not here. (Correction of 15 December 2026: no
review was filled for this build. The [LTS checklist](LTS_RELEASE_CHECKLIST.md#5-done-in-this-pass) names the window check that was made.)

### Important if you use 0.5.0-beta.4: typing fast could lose characters

In the source editor of 0.5.0-beta.4, typing quickly (or on a slow computer) could drop characters and send the cursor to
the end of the file. Text you had discarded could also come back (after **Discard** and opening the file again, or with
`Ctrl+Z`). There is no security problem. **While you still use beta.4, check what you typed before you save.**

### What you asked for

* **Fast typing in the source editor no longer drops characters or moves the cursor to the end.**
* **Seven small screen items:**
  * The **Run** buttons of the Overview, and the two native buttons of a mapped netlist, are disabled only when the tools
    are definitely not set up; they say so and offer **Check again**.
  * The tabs of **Characterization** stay on one row, also in a narrow panel.
  * The **RTL to GDS** text says where to start a run (**Run options**, then **Run RTL to GDS**).
  * The gate schematic of **Browser overview** opens fitted to the view, with the whole drawing in sight; **Fit** does the
    same, and the smallest zoom is 2 %.
  * The percentage beside a picture means the same in both picture viewers (see below).
  * The Overview writes a full stop before **Out of date**.
  * **1 recorded output** and **1 matching output**, not "1 outputs".

### Beyond what you asked for

* **Discarded text no longer comes back.** After **Discard** and opening the file again, after a picture was shown in
  between, after reopening the project, with `Ctrl+Z`, and in **Peek Definition**, the editor shows the saved text.
* **The source views of layout (`.mag`) files no longer share one undo history.** `Ctrl+Z` in one could show, and save,
  another file's text. The same held for two files whose names read alike to the editor, such as `aA.txt` and `a%41.txt`
  (or `a b.txt` and `a%20b.txt`).
* **A key pressed while another file is opening can no longer put one file's text into the other.**
* **Typing a waveform header such as `time,v` at the top of a `.csv` no longer blanks the window.**
* **The editor library's own question about unusual line terminators is gone.** Answering it removed those characters
  from the file.
* **Simulate, F5 and the top bar's Run are no longer stuck** when the question about the simulator never got an answer
  (it failed or hung): they are blocked only by a definite "not ready", as in the Overview, and closing **Runtime Setup**
  asks again.
* **A save that finishes after you went on to another file** no longer marks the new file as unsaved.
* Singular counts ("1 cell", "1 register", "1 visible connection", "1 standard-cell instance", "1 recorded artifact",
  "1 run"); the schematic's zoom buttons are disabled at their ends.

### What behaves differently

* Reopening the **same project** puts the cursor of the open file at the top.
* A `.csv` whose **saved** text starts with a waveform header (`time,`, `frequency_hz,`, `sweep_V,` and so on) becomes
  view-only when you save it, or when auto save does; while you type, the editor stays. Before, it changed while you typed.
* The percentage beside a picture is its width on screen against the picture's own width; **Actual size** is 100 %.
  Project pictures gain **Fit to window**. A zoom step is x1.25, and the smallest fit is 2 %. A picture that is fitted
  shows its real figure (for example 48 %), not 100 %.
* Typing costs about 1 to 2.5 ms more per key (more on a 3 MB file).
* Buttons that need tools are disabled only when the tools are definitely not set up. While the question is open, after
  it failed, or when the answer has no verdict, they stay usable, and the service refuses with its reason if a tool is
  missing. This covers the Overview's Run buttons, **Simulate** (and **Run SPICE**, **DRC + Extract + LVS**) in the editor
  bar and in the run panel, `F5`, the top bar's Run and the native netlist buttons. **C transient** and **RC transient**
  in the editor bar of a layout project are not changed: they stay off until their own question is answered "ready", and
  that question is asked only when the project opens, one after the other. If an earlier one failed, they stay off until
  you open the project again (**Check again** does not ask them).

### Install and upgrade

* **Windows will warn you** (unknown publisher). Compare the installer's SHA-256 with `SHA256SUMS.txt` and the build
  manifest of the **same release**; never turn off Windows security. It installs for the current user without
  administrator rights; Windows 11 x64.
* Over 0.5.0-beta.4: **save every file first**, let builds finish, close NanoMuck and run the new installer; it asks
  before it stops the background service. Your projects, their run history and the `NanoMuck` Linux environment are
  not part of the app and are not removed. The format of saved run records did not change. This upgrade was not run
  before this note was written.
* Security: no new security fix. Coming from 0.5.0-beta.2 or earlier, read the security fixes below.

### Still open, or not checked

* **Not seen in a real window.** The typing fix and every change to the desktop window were proven only in browser
  tests (headless Chromium with simulated keys). Nothing was seen in a real window, with a real keyboard or with an IME.
  Keys sent faster than a person types can still lose an automatic indent or cancel a paste; Monaco does this by itself
  too.
* **Unsaved text, small gaps.**
  * `Ctrl+S` pressed in the moment after **Discard**, while the next file is still being read, can save the text you just
    discarded. On a normal PC that moment lasts a few milliseconds.
  * If the file you wanted to open then cannot be opened (for example **Latest gate schematic** with no netlist), the
    discarded text stays on screen as unsaved.
  * With auto save and a short delay, typing a `.csv` waveform header more slowly than the delay saves it, the waveform
    view replaces the editor and the keys typed after that go nowhere.
  * A file with Windows line endings is saved with plain ones after you type in it (seen in browser tests).
  * A recheck of the tools that starts while a project is still opening can drop the first answer: nothing is blocked then.
* **Drawings.** A very large netlist can fit at 2 % at the smallest and is then still larger than the view; a tall one can
  open at 4 to 6 %, whole but unreadable until you zoom in.
* Dragging inside the window; a saved waveform view still replaces a change made while it was being read; the background
  service keeps running after the window closes; an earlier run opens only the files its records list; the
  **Characterization** panel still has no **Set up tools** button; the error box of the command palette (`F1`) still uses
  `window.confirm`, whose answer changes nothing.
* **Do not pass this build on yet: it holds the developer's personal data**, as the earlier betas do: the Windows account
  name in the example logs inside the installer, and an e-mail address in a working paper of the developers in the source
  archive. The owner has not approved removing it, so the installer, the release folder and the source archive are not
  for sharing ([candidate review](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.3.md#blocker-personal-data-in-the-package)).
  (Added 15 December 2026: the owner has decided to remove it, and it is gone from the files of 0.5.0-rc.1's source. This
  build and the earlier betas still hold it and are not for sharing.)
* **Unsigned.** The other known limits are those of 0.5.0-beta.4, below; the ones about earlier runs, the waveform viewer,
  local trust and licences apply unchanged.

**Reporting a bug:** as in the notes of 0.5.0-beta.4, below.

## 0.5.0-beta.4 — 8 December 2026

**Windows x64 beta. The installer is UNSIGNED.** This beta replaces 0.5.0-beta.3. It fixes what an automated check of the
installed 0.5.0-beta.3 window, and a review of its screenshots and code, found. **None of the fixes for the desktop
window has been seen in a real window**: they were checked from source, with unit tests and headless browsers. This note
was written before this release's installer was built: what is checked on that installer is recorded in
the candidate review, not here. (Correction of 15 December 2026: no review was filled for this build. The
[LTS checklist](LTS_RELEASE_CHECKLIST.md#5-done-in-this-pass) names the window checks that were made.)

### Important if you use 0.5.0-beta.3: it can give up unsaved text without asking

In the desktop window of 0.5.0-beta.3 the questions **Discard unsaved changes?** and the one before **Move to trash**
never appeared: the app went ahead as if you had said yes. Opening another file, another or a new project, the latest
gate schematic or new constraints could drop unsaved text, and files moved to the project trash at once. Found by reading
the code, not reproduced in a window; earlier releases have the same code and were not checked. **While you still use
beta.3, save before you switch.** Trashed files are in `.wafersmith/trash` inside the project.

### Fixed since 0.5.0-beta.3

Unsaved work and dialogs

* The app now asks itself (**Save**, **Discard changes**, **Cancel**) before it gives up unsaved text, and asks before
  moving a file to the trash. Saving something that reloads the project keeps your unsaved text. A folder is not renamed
  while the open file inside it is unsaved; a saved one moves with it.
* A double-click can no longer press a button in the dialog that its first click opened, for example **Discard changes**
  after a double-click on a **Find in files** result. So in a dialog, a very quick second click that lands on another
  button (a list that moved up under the pointer) does nothing: click again.

The desktop window

* Pictures from runs and projects were blocked and showed as broken; they are now allowed. A picture that cannot be read
  says so, with its path.
* Dragging inside the window (panel tabs, waveform signals) was blocked. A file dragged onto the window from Explorer can
  no longer replace the app's page.
* Links in Learn and in the Design suite did nothing: they now show the address with **Copy link**.

Results, runs and checks

* Output lists and viewers name the step and corner of a file, so reports with the same name can be told apart.
* Run names use one date form in local time (the exact name is in the tooltip); two runs of the same minute that would
  read alike in a run list show the seconds.
* In a copied or moved project, **Review** and **Pipeline** now also say how many earlier runs came with the folder, and
  no longer read as if there were no history. A search shows "N of M files match". Their tabs come back after a restart.
* The netlist view of an earlier run opens on **Mapped Verilog** and no longer offers a view it cannot make.
* The layout viewer counted only part of the shapes it skips at a zoom level; it now counts them all and says how many
  layers are blank because of it.
* **Characterization** no longer says **Ready** when the tool is not there: it says **Needs tools**, **Needs a build** or
  **Tools not checked**.
* Opening a terminal without the Linux environment gives the reason instead of a server error. When the tool check after
  opening a project fails, the message says the project is open. JSON files in the editor no longer raise errors.
* Layout: the netlist toolbar, the results list, the problems list, the top bar's search box, the status bar, the export
  checkbox and message popups no longer overlap or clip; "whole processor" now says "whole design".
* Dragging a divider between panels was sometimes undone, when the window redrew just before you let go. Found while
  testing this release; probably what made a browser test of dragging a panel border fail before.

Beyond the findings

* **A new readiness question for Yosys**: the formal, equivalence, CDC and constraints checks ask whether Yosys, the tool
  they run, answers.
* **Waveform views.** A change made while the view file was still being read was not remembered. It now is, when the file
  had no saved or remembered view yet.

### Install and upgrade

* **Windows will warn you** (unknown publisher). Compare the installer's SHA-256 with `SHA256SUMS.txt` and the build
  manifest of the **same release**; never turn off Windows security. It installs for the current user without
  administrator rights; Windows 11 x64.
* Over 0.5.0-beta.3: **save every file first**, let builds finish, close NanoMuck and run the new installer; it asks
  before it stops the background service. Your projects, their run history and the `NanoMuck` Linux environment are
  not part of the app and are not removed. The format of saved run records did not change. This upgrade was not run
  before this note was written.
* A first installation needs the Linux tools and the SKY130A kit, set up with your approval: about 20 GB, internet,
  administrator approval once if WSL is off, sometimes a restart ([first run](user-guide/FIRST_RUN.md)). Then follow
  [the tester guide](ALPHA_TESTER_GUIDE.md).
* Security: no new security fix. Coming from 0.5.0-beta.2 or earlier, read the security fixes below.

### Known limits

* **Do not pass this build on yet: it holds the developer's personal data**, as the earlier betas do. Three log and result
  files of the PWM analog chip example (in `examples/pwm-analog-chip/layout/combined`), which are inside the installer and
  are copied into projects made from that template, hold the developer's Windows account name in local paths; the source
  archive also holds a document with an e-mail address (a working paper of the developers). The installer, the release folder and
  the source archive stay with the owner until that is dealt with
  ([candidate review](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.3.md#blocker-personal-data-in-the-package)).
* **Not seen in a real window, and not run with real tools.** Please try the questions before unsaved text and the trash,
  pictures, dragging tabs and signals, dropping a file from Explorer and **Copy link**. **Pop out** (experimental), zoom,
  picture export and the question on closing with unsaved changes have no recorded check either. No real block build or
  chip assembly ran. These changes since 0.5.0-beta.1 still have no recorded check on a real managed runtime: **Setup and
  health** finding every tool, the LibreLane variables, the chip planner, the Xschem preview, the setup step that keeps
  tool environments from Nix garbage collection, and what the earlier security fix changed in the terminal (`sb-help`,
  `sb-ps`, `sb-where`) and in the Step Inspector's eject and re-run commands. The new Yosys question has not been asked
  of a real runtime.
* **Characterization** has no button that sets tools up (use the runtime item of the status bar) and does not ask again by
  itself after setup: change tabs or choose **Check again**. While it cannot ask, the run buttons stay usable.
* **Waveform views.** If a saved or remembered view exists, it still replaces a change made while it was being read. An
  AC view nobody touched can still be remembered when its phase file arrives after the view opened.
* **Earlier runs are for viewing.** No pipeline grouping, run review, comparison, experiments or waivers for them, and no
  later step uses them. The note in **Review** and **Pipeline** has no button; the runs are in **Results**. A waveform view
  saved on an earlier run also applies to later runs of that bench.
* **A netlist from a run folder with no record can still be taken.** If a run folder has no `job.json` (a build saves
  one before it starts), **Latest gate schematic** and cross-probing can still use its netlist, in a copied project too,
  and show it as the project's own. Results does not list that folder.
* **The folder check is not proof.** A record edited to name the folder, or a folder put at the path its records name,
  counts. After a case-only rename (or another spelling of the same path) the folder's own runs show as earlier
  runs and do not count in the job lists, Overview, guide, sign-off or exports, although chip assembly and **Latest gate
  schematic** use them ([T-52](TROUBLESHOOTING.md#t-52-the-runs-of-a-copied-or-moved-project-do-not-count)).
* For a block build that came with a folder, the top build says only that the block has not been built, not why. A
  project holding a run record that is a JSON list, or nested extremely deeply, still fails to open, as before.
* **Not qualified.** Unsigned; no clean-machine run and no independent tester. WebView2 is not installed or checked by
  the installer; setup after a restart, behind a proxy or on a full disk was not tested. No automatic update; Windows
  only. (Correction of 15 December 2026: the installer does look for WebView2 and downloads it from Microsoft when it is
  missing. Nobody has tried that.)
* **Waveform viewer.** Its loading speed was **not measured on this build**. On an earlier commit of the viewer
  (`92c5735`), loading 5 % of the signals of a generated 2.33 GB trace took 16 s in Edge against a target of 10 s; the
  viewer changed afterwards, and no real trace of that size was used. Open traces can exceed the memory budget (each
  gets at least 128 MB). Failure times are read from simulator log formats not yet confirmed with real runs, and a time a
  message gives for an earlier event can still be taken. The FFT takes the largest peak as the fundamental (use the Hann
  window for spans that are not whole periods). Digital runs cannot be compared; FST files open in GTKWave; screen
  readers were not tried; a very short waveform panel is clipped (under 160 px high it should say so and does not).
* **Window.** In the desktop app a link cannot open a file or a web page: the app shows the path or address to copy. A
  few texts and guides still name menus of the old window (use `Ctrl+Shift+P`). Some drawing colours (layout viewer,
  schematic, terminal) do not follow the theme, and density changes only controls and rows. The desktop window runs its
  own build of the interface (for WebView2) beside the one the browser checks use.
* **Reads that only look can still download or build.** Version checks, the LibreLane variables and the chip planner's
  port read run Nix as 0.5.0-beta.1 did unless `NANOMUCK_NIX_OFFLINE_READS=1`, which is off by default and not
  checked on a real runtime ([what to check](BETA_VERIFICATION.md#12-050-beta2-the-offline-nix-reads-are-an-opt-in)).
* **Local trust.** Any process of any local user can use the service (the access token is built but off), and jobs run
  with passwordless sudo in the Linux environment and can read your Windows files ([local trust](LOCAL_TRUST.md)).
* **Licences: no lawyer has read this.** The installer bundles the GPL-3.0-or-later KLayout Python package inside the
  service; whether the terms and the offer of source are met is pending. Pass on the whole release folder, never the
  installer alone ([third-party components](THIRD_PARTY.md), section 8).
* **Carried over from 0.5.0-beta.1:** the app writes no service log file (use the diagnostics bundle; added 15 December 2026:
  0.5.0-rc.1 writes one); the uninstaller
  fix that moves a leftover `uninstall.exe` has not run in a real uninstall; one transient read error and one reset
  connection were each seen once; not in this build: the NAND course engines, the neuromorphic examples and the
  microheater solver.
* Not tapeout certification, foundry or shuttle acceptance, or a fabrication service ([support matrix](SUPPORT_MATRIX.md)).

**Reporting a bug:** open an issue on the project's repository (private: access is needed) with the release and revision
(**Help → About**), your Windows version, the steps, what you expected and what happened, and the run name. Attach the
**diagnostics bundle** (command palette, *Diagnostics bundle for a bug report*); you see its contents before it is saved.
Security problems: see [SECURITY.md](../SECURITY.md).

## 0.5.0-beta.3 — 30 November 2026

**Windows x64 beta. The installer is UNSIGNED.** This beta replaces 0.5.0-beta.2. A copied or moved project now shows
its history, read-only, and chip builds no longer take block builds that came with a folder. This note was written
before this release's installer was built: what is checked on that installer is recorded in
[the candidate review](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.3.md), not here. Three limits were added on 30 November 2026 after the
build (a netlist from a run folder with no record, the netlist view of an earlier run, JSON files in the editor); the
copy of these notes in the release folder of installer `4b3269a6…4376` does not have them.

### Security fix: a saved block build could point outside its project

* **What could happen.** For a chip with hardened blocks, the top build (**Build ASIC**) took each block's files from a
  saved block build named by the project's records, without checking where that record pointed. A record written or
  edited by someone else could point to another folder, through its id or through a link, and the build would copy block
  files found there (layout, LEF, netlists, timing libraries, parasitics) into your chip. It also used block builds
  that came with a copied or shared project as if they had been built in it.
* **Who is affected.** Anyone who built a chip with blocks from a project someone else wrote, or one copied from another
  folder or computer, with **0.5.0-beta.2**, **0.5.0-beta.1** or a **0.4.0 alpha**. A project that only you wrote, with
  every block built in the folder where you built the chip, is not affected.
* **Now.** A block build is used only when its record names the opened folder (letter case, slashes and a `\\?\` prefix
  do not matter) and its own run folder, neither that folder nor the record is a link, and every file taken stays inside
  it. Checked from source with fixture records, not with a real block build or chip assembly. Building a project still
  runs its own scripts: build only projects you trust.
* **Still on 0.5.0-beta.1 or a 0.4.0 alpha?** There, opening someone else's project could run its code: see the security
  fix of 0.5.0-beta.2 below, which this release includes.

### New since 0.5.0-beta.2

* **Earlier runs of a copied or moved project.** **Results** lists them under **Earlier runs from another folder**,
  read-only: their reports, images, layouts and waveforms open in the viewers. They count nowhere (Overview, guide,
  sign-off, exports, pipelines); the Overview and the **Runs** tab say how many there are. No run record is rewritten or
  adopted, and portable bundles and ZIP exports still carry no history
  ([copying or moving a project](user-guide/PROJECTS.md#copying-or-moving-a-project)).
* **Changed: block builds that came with a copied or moved folder must be built again there** (**Build block …** for
  each, then **Build ASIC**); until then the top build says the block has not been built. 0.5.0-beta.2 reused them. A
  block built in this folder still counts when its record only spells the folder differently, for example after a
  case-only rename.
* **Changed:** a block build reached through a `.wafersmith` or `runs` link that leads **out of** the project is no
  longer used; a link to a place inside the project works as before.

### Fixed since 0.5.0-beta.2

* A re-check asked from a copy could rewrite the original folder's build record and evidence, and change its verdict.
* Opening a second project that held a run with the same id as one already opened listed no such run, and requests for
  that id were answered from the first folder.
* In a copied or moved project, **Latest gate schematic** and cross-probing could show the old folder's netlist as the
  project's own. This covers netlists whose run folder holds its run record; see the limit below.
* A saved run without a name, dated at the very edge of the calendar, stopped its project from opening.

### Install and upgrade

* **Windows will warn you** (unknown publisher). Compare the installer's SHA-256 with `SHA256SUMS.txt` and the build
  manifest of the **same release**; never turn off Windows security. It installs for the current user without
  administrator rights; Windows 11 x64.
* Over 0.5.0-beta.2: save your work, let builds finish, close NanoMuck and run the new installer; it asks before it
  stops the background service. Your projects, their run history and the `NanoMuck` Linux environment are not part
  of the app and are not removed. The format of saved run records did not change. This upgrade was not run before this
  note was written.
* A first installation needs the Linux tools and the SKY130A kit, set up with your approval: about 20 GB, internet,
  administrator approval once if WSL is off, sometimes a restart ([first run](user-guide/FIRST_RUN.md)). Then follow
  [the tester guide](ALPHA_TESTER_GUIDE.md).

### Known limits

* **Do not pass this build on yet: it holds the developer's personal data**, as 0.5.0-beta.1 and 0.5.0-beta.2 do. Three
  log and result files of the PWM analog chip example (in `examples/pwm-analog-chip/layout/combined`), which are inside
  the installer and are copied into projects made from that template, hold the developer's Windows account name in local
  paths; the source archive also holds a document with an e-mail address (a working paper of the developers). The installer, the
  release folder and the source archive stay with the owner until that is dealt with
  ([candidate review](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.3.md#blocker-personal-data-in-the-package)).
* **Not tried in an installed app, in the desktop window or with real tools.** What is new here was checked from source
  with fixture records, a copy of a sample project and headless browsers; no real block build or chip assembly ran. These
  changes since 0.5.0-beta.1 still have no recorded check on a real managed runtime: **Setup and health** finding every
  tool, the LibreLane variables, the chip planner, the Xschem preview, the setup step that keeps tool environments from
  Nix garbage collection, and what the earlier security fix changed in the terminal (`sb-help`, `sb-ps`, `sb-where`) and
  in the Step Inspector's eject and re-run commands. In the desktop window, tab dragging, **Pop out** (experimental),
  zoom, picture export and the question on closing with unsaved changes have no recorded check either.
* **Earlier runs are for viewing.** No pipeline grouping, run review, comparison, experiments or waivers for them, and no
  later step uses them. Their open tabs are not restored after a restart; after the service restarts, their files open
  again once Results has listed them. A waveform view saved on an earlier run also applies to later runs of that bench.
* **A netlist from a run folder with no record can still be taken.** If a run folder has no `job.json` (a build saves
  one before it starts), **Latest gate schematic** and cross-probing can still use its netlist, in a copied project too,
  and show it as the project's own. Results does not list that folder.
* **The netlist view of an earlier run** opens on **Native gate view**, which asks you to choose a cell in
  **Native focus** and open a Yosys view. Earlier runs have neither control. Use **Browser overview** or **Mapped
  Verilog**.
* **JSON files in the editor** (seen with an earlier run's `config.json`) raise errors in the browser console, because
  the editor does not start its JSON helper; the text still shows. The editor's setup is the same as in 0.5.0-beta.2,
  which was not tried for this.
* **The folder check is not proof.** A record edited to name the folder, or a folder put at the path its records name,
  counts. After a case-only rename (or another spelling of the same path) the folder's own runs show as earlier
  runs and do not count in the job lists, Overview, guide, sign-off or exports, although chip assembly and **Latest gate
  schematic** use them ([T-52](TROUBLESHOOTING.md#t-52-the-runs-of-a-copied-or-moved-project-do-not-count)).
* For a block build that came with a folder, the top build says only that the block has not been built, not why. A
  project holding a run record that is a JSON list, or nested extremely deeply, still fails to open, as before.
* **Not qualified.** Unsigned; no clean-machine run and no independent tester. WebView2 is not installed or checked by
  the installer; setup after a restart, behind a proxy or on a full disk was not tested. No automatic update; Windows
  only. (Correction of 15 December 2026: the installer does look for WebView2 and downloads it from Microsoft when it is
  missing. Nobody has tried that.)
* **Waveform viewer.** Its loading speed was **not measured on this build**. On an earlier commit of the viewer
  (`92c5735`), loading 5 % of the signals of a generated 2.33 GB trace took 16 s in Edge against a target of 10 s; the
  viewer changed afterwards, and no real trace of that size was used. Open traces can exceed the memory budget (each
  gets at least 128 MB). Failure times are read from simulator log formats not yet confirmed with real runs, and a time a
  message gives for an earlier event can still be taken. The FFT takes the largest peak as the fundamental (use the Hann
  window for spans that are not whole periods). Digital runs cannot be compared; FST files open in GTKWave; screen
  readers were not tried; a very short waveform panel is clipped (under 160 px high it should say so and does not).
* **Window.** In the desktop app **Open the file** does not work (use **Copy path**), and the install links of the Design
  suite and the course links in Learn do nothing. A few texts and guides still name menus of the old window (use
  `Ctrl+Shift+P`). Some drawing colours (layout viewer, schematic, terminal) do not follow the theme, and density changes
  only controls and rows. The desktop window runs its own build of the interface (for WebView2) beside the one the
  browser checks use; one browser test of dragging a panel border failed once before 0.5.0-beta.2 and was not
  reproduced.
* **Reads that only look can still download or build.** Version checks, the LibreLane variables and the chip planner's
  port read run Nix as 0.5.0-beta.1 did unless `NANOMUCK_NIX_OFFLINE_READS=1`, which is off by default and not
  checked on a real runtime ([what to check](BETA_VERIFICATION.md#12-050-beta2-the-offline-nix-reads-are-an-opt-in)).
* **Local trust.** Any process of any local user can use the service (the access token is built but off), and jobs run
  with passwordless sudo in the Linux environment and can read your Windows files ([local trust](LOCAL_TRUST.md)).
* **Licences: no lawyer has read this.** The installer bundles the GPL-3.0-or-later KLayout Python package inside the
  service; whether the terms and the offer of source are met is pending. Pass on the whole release folder, never the
  installer alone ([third-party components](THIRD_PARTY.md), section 8).
* **Carried over from 0.5.0-beta.1:** the app writes no service log file (use the diagnostics bundle; added 15 December 2026:
  0.5.0-rc.1 writes one); the uninstaller
  fix that moves a leftover `uninstall.exe` has not run in a real uninstall; one transient read error and one reset
  connection were each seen once; not in this build: the NAND course engines, the neuromorphic examples and the
  microheater solver.
* Not tapeout certification, foundry or shuttle acceptance, or a fabrication service ([support matrix](SUPPORT_MATRIX.md)).

**Reporting a bug:** open an issue on the project's repository (private: access is needed) with the release and revision
(**Help → About**), your Windows version, the steps, what you expected and what happened, and the run name. Attach the
**diagnostics bundle** (command palette, *Diagnostics bundle for a bug report*); you see its contents before it is saved.
Security problems: see [SECURITY.md](../SECURITY.md).

## 0.5.0-beta.2 — 30 November 2026

**Windows x64 beta. The installer is UNSIGNED.** This beta replaces 0.5.0-beta.1, which has the security problem below.
It was written before this release's installer was built: what was built and checked on that installer is recorded in
[the candidate review](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.2.md), not here. Its known limits were corrected on 30 November 2026 after
the build (the terminal and Step Inspector, the waveform timing, personal data); the copy in the release folder of
installer `628bf68d…49a3` is the earlier text.

### Security fix: opening someone else's project could run its code

* **What could happen.** Opening a downloaded or shared project and then using the ASIC flow panel or the LibreLane
  variables, a terminal, or the chip planner could run code that the project shipped. The **Xschem preview** of a
  schematic also started Xschem in the project, where it runs the project's own Tcl, without saying so. The code ran in
  the managed Linux environment, whose user has passwordless sudo and can read your Windows files.
* **Who is affected.** Anyone who opened a project written by someone else with **0.5.0-beta.1** or a **0.4.0 alpha**.
  A project that only you wrote and changed carried no one else's code. If you opened a project you do not trust with
  one of those versions, assume its code may have run, with that access.
* **Now.** Those views run nothing a project ships, and the Xschem preview runs only after you choose **Run Xschem and
  render**. What you start yourself (simulations, builds, repository checks, native tools) still runs project code: open
  only projects you trust. Checked from source with planted files and test doubles, not with the real tools
  ([security policy](../SECURITY.md)).

### New since 0.5.0-beta.1

* **A redesigned window** ([workspace](user-guide/WORKSPACE.md)): one top bar (menu button, project switcher, the stages
  **Write**, **Simulate**, **Build** and **Review** marked from recorded runs, **Find an action** with `Ctrl+Shift+P`, and
  one next-step button), four regions that hold panels as tabs, viewers as documents, **Results** with the run review,
  **Setup and health**, and new density and zoom settings. Your old tile arrangement is not carried over: each project
  starts from the new default once.
* **A new waveform viewer** ([waveforms](user-guide/WAVEFORMS.md)) for VCD and analog CSV: large files read piece by
  piece, a signal tree, groups and buses, two cursors, markers and measurements, saved views, PNG and CSV export, and
  **Open waveform at failure**; analog results add log and Bode axes, computed traces, an FFT and overlaid runs.
* **Documentation opens inside the app**, and a failed simulation now lists the waveform it wrote.
* **Fixed from 0.5.0-beta.1:** closing the window with an unsaved file asks first; a slow or failed project switch can no
  longer save the old file into the new project; reopening the terminal no longer runs the last **Run in terminal**
  command again; the window's security policy now allows the app's own internal call, which was refused at every launch
  (`ipc.localhost`).

### Changed: the views that only read, and Nix

Version checks, the LibreLane variables and the chip planner's port read run Nix **as 0.5.0-beta.1 did**: they may
download or build a missing tool environment, with no time limit. A setting that forbids that and adds time limits,
`NANOMUCK_NIX_OFFLINE_READS=1`, is **off by default** because it has not been checked on a real runtime and could
report the tools of a healthy installation as missing. To try it, run `setx NANOMUCK_NIX_OFFLINE_READS 1`, then sign
out of Windows and in again; to go back, delete the variable and sign in again
([what to check](BETA_VERIFICATION.md#12-050-beta2-the-offline-nix-reads-are-an-opt-in)).

### Install and upgrade

* **Windows will warn you** (unknown publisher). Compare the installer's SHA-256 with `SHA256SUMS.txt` and the build
  manifest of the **same release**; never turn off Windows security. It installs for the current user without
  administrator rights; Windows 11 x64.
* Over 0.5.0-beta.1: save your work, let builds finish, close NanoMuck and run the new installer; it asks before it
  stops the background service. Your projects, their run history and the `NanoMuck` Linux environment are not part of
  the app and are not removed. This upgrade was not run before this note was written.
* A first installation needs the Linux tools and the SKY130A kit, set up with your approval: about 20 GB, internet,
  administrator approval once if WSL is off, sometimes a restart ([first run](user-guide/FIRST_RUN.md)). Then follow
  [the tester guide](ALPHA_TESTER_GUIDE.md).

### Known limits

* **Do not pass this build on yet: it holds the developer's personal data.** Three log and result files of the PWM analog
  chip example (in `examples/pwm-analog-chip/layout/combined`), which are inside the installer and are copied into
  projects made from that template, hold the developer's Windows account name in local paths. The source archive also
  holds a document with an e-mail address (a working paper of the developers). 0.5.0-beta.1 holds the same. The installer, the
  release folder and the source archive stay with the owner until that is dealt with
  ([candidate review](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.2.md#blocker-personal-data-in-the-package)).
* **Not tried in the desktop window and not verified on a real managed runtime.** The changes since 0.5.0-beta.1 were
  checked from source with test doubles, recorded or synthetic data and headless browsers. In the desktop window that
  includes tab dragging, **Pop out** (experimental), zoom, the question on closing with unsaved changes, picture export
  and display scaling; on a real runtime, Setup and health finding every tool, the LibreLane variables, the chip planner,
  the Xschem preview, the new setup step that keeps tool environments from Nix garbage collection, and what the security
  fix changed in the terminal (`sb-help`, `sb-ps`, `sb-where`) and in the Step Inspector's eject and re-run commands:
  none of those has run on Linux for this build.
* **Not qualified.** Unsigned; no clean-machine run and no independent tester. WebView2 is not installed or checked by the
  installer; setup after a restart, behind a proxy or on a full disk was not tested. No automatic update; Windows only.
  (Correction of 15 December 2026: the installer does look for WebView2 and downloads it from Microsoft when it is
  missing. Nobody has tried that.)
* **Waveform viewer.** Its loading speed was **not measured on this build**. On an earlier commit of the viewer
  (`92c5735`), loading 5 % of the signals of a generated 2.33 GB trace took 16 s in Edge against a target of 10 s; the
  viewer changed after that measurement, including how open traces share memory, and no real trace of that size was used.
  Each open trace gets at least 128 MB, so many open traces can exceed the memory budget. Failure times are read from
  simulator log formats not yet confirmed with real runs, and a time a message gives for an earlier event can still be
  taken. The FFT takes the largest peak as the fundamental (a narrow pulse train can show its second harmonic there);
  use the Hann window for spans that are not whole periods. Digital runs cannot be compared; FST files open in GTKWave;
  screen readers were not tried.
* **Window.** In the desktop app **Open the file** does not work (use **Copy path**), and the install links of the Design
  suite and the course links in Learn do nothing. A few texts and guides still name menus of the old window (use
  `Ctrl+Shift+P`). Some drawing colours (layout viewer, schematic, terminal) do not follow the theme, and density changes
  only controls and rows.
* **Local trust.** Any process of any local user can use the service (the access token is built but off), and jobs run
  with passwordless sudo in the Linux environment and can read your Windows files ([local trust](LOCAL_TRUST.md)).
* **Licences: no lawyer has read this.** The installer bundles the GPL-3.0-or-later KLayout Python package inside the
  service; whether the terms and the offer of source are met is pending. Pass on the whole release folder, never the
  installer alone ([third-party components](THIRD_PARTY.md), section 8).
* **Carried over from 0.5.0-beta.1:** the app writes no service log file (use the diagnostics bundle; added 15 December 2026:
  0.5.0-rc.1 writes one); a project moved
  or copied to another folder shows no saved runs; the uninstaller fix that moves a leftover `uninstall.exe` has not run
  in a real uninstall; one transient read error and one reset connection were each seen once; not in this build: the NAND
  course engines, the neuromorphic examples and the microheater solver.
* Not tapeout certification, foundry or shuttle acceptance, or a fabrication service ([support matrix](SUPPORT_MATRIX.md)).

**Reporting a bug:** open an issue on the project's repository (private: access is needed) with the release and revision
(**Help → About**), your Windows version, the steps, what you expected and what happened, and the run name. Attach the
**diagnostics bundle** (command palette, *Diagnostics bundle for a bug report*); you see its contents before it is saved.
Security problems: see [SECURITY.md](../SECURITY.md).

## 0.5.0-beta.1 — 24 November 2026

**Windows x64 beta. The installer is UNSIGNED.** NanoMuck is a Windows IDE that takes a digital design
from RTL to a GDSII layout with open tools (Verilator, Yosys, OpenROAD, LibreLane, KLayout, Magic, Netgen,
on the SKY130A process) and shows every step. This beta exists so that people can start using it and
tell us what breaks. It is **not** signed, **not** qualified on clean machines and **not** tested by
independent testers: the notes below say exactly what was checked, on which day, and what was not.

### Install

* **Windows will warn you** (SmartScreen: unknown publisher) because the installer is not code-signed. Check
  the installer's SHA-256 against `SHA256SUMS.txt`, and against the build manifest, from the **same
  release** before you run it. A matching hash shows that the file is the one the build produced, not who
  published it. **Never turn off Windows security** (SmartScreen, Defender) to install.
* It installs **for the current user, without administrator rights** (`%LOCALAPPDATA%\NanoMuck`). It is
  built for Windows 11 on x64; nothing else was tried.
* On first run the app sets up what it needs, **with your approval, and shows every elevated command first**:
  WSL2, a private Ubuntu distribution named `NanoMuck`, the EDA tools and the SKY130A design kit. That
  needs about **20 GB of free disk** (40 GB recommended), a working internet connection, administrator
  approval once if WSL is not turned on yet, and sometimes a restart of Windows. If setup stops (for example
  for that restart), open Runtime setup again and resume it: it does not resume by itself. The installer
  itself does not contain the Linux tools or the process kit.
  See [first run](user-guide/FIRST_RUN.md).
* Keep projects in a short folder such as `C:\chips` (Windows paths of 260 characters or more are not
  supported).
* Closing the window leaves the background service, and a running build, running. The installer and the
  uninstaller ask before they stop it. Uninstalling removes the app only: your projects, their run history,
  and the `NanoMuck` WSL distribution with its tools stay.
* Start with [the tester guide](ALPHA_TESTER_GUIDE.md): Counter, Save, Simulate, open the result, then
  RTL to GDS.

### What you can do, and what was checked

Every result below comes from **source on one developer PC** (Windows 11 build 26300, managed WSL2
runtime, real tools: Verilator 5.020, Yosys 0.62, OpenROAD `dcf36133a`, LibreLane 3.0.14, KLayout 0.30.7, Magic
8.3.623, Netgen 1.5.316, sky130A `open_pdks` `8afc8346a57f`). **None of it was run from an installed copy of
this beta on a clean machine.** A green build is build acceptance, never foundry or shuttle acceptance.

| What | Result | Date |
| --- | --- | --- |
| Counter, RTL to GDSII (simulate, build, check, open the layout) | The build takes about a minute. `scripts/verify_rtl_to_gds.py`: 24 of 24 checks ([evidence](evidence/rtl-to-gds-counter.json)); a second run after the review fixes passed 25 of 25 (its record was not kept in the repository) | 2026-11-23 and 24 |
| Inference accelerator (`examples/inference-mac`, a matrix-vector accelerator) through LibreLane | About 16 minutes. Accepted with four review items; **setup timing is met at the corners the build policy judges and not at the slow corners at the shipped 25 ns clock**. `scripts/verify_inference_lab.py`: 229 of 230 checks ([evidence](evidence/inference-lab-accelerator.json)); the one failing check (wording of the FPGA hand-off) was fixed afterwards and has its own test, the whole script was not run again | 2026-11-23 |
| A real GDS opened in the IDE | The layout viewer read the Counter's layout back: 31 layers with the process's own names, about 60,000 shapes | 2026-11-23 |
| A failure, navigated and fixed | The Counter with a 1 ns clock fails timing: the record names the step (`Checker.SetupViolations`), quotes LibreLane's own message and offers the fix; it passes after the fix | 2026-11-23 |
| Runs reopen after a restart | After stopping and starting the service, the Counter's and the accelerator's runs showed the same stages, outcomes, tool versions and GDS checksum | 2026-11-23 |
| Three separate answers | *Build checks* (this tool's own acceptance), the shuttle's own *precheck* and *external acceptance* are shown separately; external acceptance reads "not established" until you record an operator's answer, and is never inferred | 2026-11-23 |

The installer is built and tested by the `windows-installer` workflow on a fresh hosted Windows runner (install,
service health, an API smoke test, uninstall that keeps projects). This note does not state that run's result:
read the log of the run for this tag.

An earlier build of this beta (the same app before the changes listed in
[the candidate review](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.1.md)) was installed on the development PC by its owner, who ran the
Counter through RTL to GDS once; the installed files and the saved state were compared afterwards
([verification record](BETA_VERIFICATION.md)). The installer of this release was unpacked and its service and
web interface tested without installing it: [the candidate review](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.1.md) lists those
checks and what was not run.

### New since 0.4.0-alpha.4 (everything listed is in this build)

* **Open evidence.** A build finding in *Problems*, *Run review* and the RTL to GDS panel has an *Open evidence*
  action: it opens the report of that exact saved run, at the line the tool's output names (for a failed timing
  check, the worst corner's report at its `slack (VIOLATED)` line), under a header with the failing stage, LibreLane's
  message and the clock constraint the run was built with; when no line can be tied to the finding it opens the
  report and says so. It only reads the run's saved files and runs no tool.
  See [Open evidence](user-guide/OPEN_EVIDENCE.md). Checked from source on a trimmed copy of a real failed
  Counter build; not yet from an installed copy.
* **RTL to GDS as one record, and a layout viewer.** *Implement → RTL to GDS pipeline* runs the simulation and
  then the build as one reopenable run: eleven stages with distinct states, the artifacts of each stage, the
  exact tool and process-kit versions saved with the run, and what the record cannot confirm said plainly
  ("Not confirmed", "Incomplete", a cancel that came too late). Any `.gds` result opens in the in-IDE viewer.
* **A quantised inference lab** (`examples/inference-mac`, template *Portable inference MAC*): parameters and
  presets, a bit-exact Python reference, Verilator simulation, Yosys resource estimates, a LibreLane build, and
  a summary that says what each number is (which corners, which area, estimate or measurement).
* **Truthful setup readiness.** Five parts (app, service, runtime, tools, process kit) are shown separately and
  *Ready* needs a passing verification (a defect that showed Ready before the tools were checked is fixed). A
  **repair plan** (four safe, idempotent fixes, each shown and run only with your consent; nothing is deleted)
  and a **redacted diagnostics bundle** you can attach to a bug report (shown to you before it is saved;
  nothing is sent anywhere). Every run offers its exact command to copy.
* **Local security.** Every HTTP and WebSocket request of the service is checked for a loopback `Host` and an
  IDE `Origin`, so a web page you have open cannot drive it. It is **not** a defence against another local user:
  a per-launch access token and a check of what is listening on the port are built but **off** unless
  `NANOMUCK_REQUIRE_TOKEN=1`, and were not proven in the packaged app ([local trust](LOCAL_TRUST.md)).
* **Pinned toolchain and project lock.** Runs record the exact tool versions; a project can pin a toolchain
  bundle and says which version it needs when it is missing. A staged install engine and a channels API exist
  without a screen and **without a working install**: the real runtime backend refuses to install.
* **Update settings, no updates.** *Settings → Updates* (notify, install when idle, off) and a check that the
  app and its service belong together. **This build carries no update key and no update address, so it cannot
  look for or install an update**: to upgrade, install the next installer by hand.
* **Licences and source.** NOTICE says what the installer contains: among other things the KLayout Python package
  (GPL-3.0-or-later) inside the service, the networking and cryptography crates of the updater, and the notices
  of the crates that carry more than one. NOTICE, LICENSE, the reviewed licence texts and the offer of corresponding
  source are installed next to the application (`NOTICE.txt`, `LICENSE.txt`, `THIRD_PARTY\SOURCE_OFFER.txt`,
  `THIRD_PARTY\licenses`). The offer names the files that travel with each installer: the source of the exact
  commit, KLayout's source, the licence files that the packages carry, four SBOMs (service, shell, web interface,
  provisioned tools) and checksums. They are release files **next to the installer, not inside it**
  ([third-party components](THIRD_PARTY.md)).
* **Support documents.** Support matrix, project format and upgrade policy, rollback and recovery,
  troubleshooting (53 entries), and an evidence ledger.
* **Workspace.** Design, Verify, Implement and Inspect navigation, a compact project status view, docked tiles
  with saved layouts, results and run review that reopen saved outputs without running again.
* **Services without a screen.** Material property facts, measurement import and comparison, and
  deterministic review packages for the microfabrication lab (the Measurements screen is not in this build).
  A gate-level HDL engine and a Hack machine for the NAND course (474 and 659 tests) and a spike-raster viewer
  are in the source, tested, and **not connected to any screen**.

### Known limits

* **Unsigned.** SmartScreen warns. Hash integrity is not publisher signing.
* **No automatic update yet**: reinstall by hand (see above). Windows only: Ubuntu is planned.
* **Not qualified.** No clean-machine run and no independent tester has used this build; WebView2 is not
  installed or checked by the installer; setup after a Windows restart, behind a proxy and on a full disk was
  not tested. The first-run path was checked on one PC that already had the runtime. (Correction of 15 December
  2026: the installer does look for WebView2 and downloads it from Microsoft when it is missing. Nobody has tried
  that.)
* **Licences: no lawyer has read this.** The installer bundles the GPL-3.0-or-later KLayout Python package inside
  the service executable. Whether that is allowed on these terms, and whether the offer of source is enough, is
  counsel's question and is **pending**: nothing in this release says the licences are met. The offer relies on the
  release files being handed out together with the installer, so do not pass the installer on alone. The owner has
  further steps to take before the files go to anyone outside the tester group
  ([third-party components](THIRD_PARTY.md), section 8).
* **Not in this build** (roadmap, not finished): the NAND course engines are not connected to the app, the
  neuromorphic examples, and the microheater solver with its screens.
* **No service log file in the installed app.** The app starts the background service with its output
  discarded, so `%LOCALAPPDATA%\NanoMuck\logs\nanomuckd.log` is normally not written. Build and run logs
  are saved with each run and are unaffected; for anything else, save the diagnostics bundle (see below).
  (Added 15 December 2026: 0.5.0-rc.1 writes this file.)
* **A project copied or moved to another folder shows no saved runs**: a run record names the folder of the
  project it was made in. Keep a project where it was made, or rerun it.
* **Start Menu and uninstall, not exercised in a real install of this build.** The installer no longer makes a
  Start Menu folder of its own (the Windows WSL integration manages `Programs\NanoMuck` and removed a
  shortcut placed there in a test on the development PC), and its uninstaller moves a leftover `uninstall.exe`
  out of the install folder (compiled, and the Windows behaviour it relies on was measured, but never run in a
  real uninstall). If NanoMuck is missing from the Start menu, tick the Desktop shortcut on the installer's
  last page or start `%LOCALAPPDATA%\NanoMuck\nanomuck.exe`; if an `uninstall.exe` is left in that folder
  after you uninstall, delete it by hand.
* **One transient read error** was seen once, in about 300 polls, while a build record was read at the very
  moment the build ended; reading again works.
* Not tapeout certification, foundry or shuttle acceptance, or a fabrication service. See the
  [support matrix](SUPPORT_MATRIX.md) for what is supported where, and
  [what is in this release](RELEASE_SET_0.5.0-beta.1.md).

### Reporting a bug

Open an issue on the project's repository (it is private: access is needed). Say the **release and revision**
(*Help → About*, or the title and status bars), your **Windows version**, the **example or workflow**, the
**steps** you took, what you expected and what happened, whether it happens again after reopening, and the
**run name**. Attach the **diagnostics bundle** (*Tools → Diagnostics bundle for a bug report*), which shows you
what it contains before it is saved, or the relevant logs, after removing private project contents, personal
paths and tokens. Security problems: see [SECURITY.md](../SECURITY.md), which also says what is not yet set up
for private reports.

## 0.4.0-alpha.4 — 13 October 2026

Windows x64 learning/testing preview. Unsigned installer: verify SHA256SUMS.txt and
the build manifest from the same release. Never disable Windows security to install.
The Windows installer does not bundle the Linux EDA tools or PDKs. Runtime setup is
separate, requires user approval and can require substantial downloads/storage.

The first alpha.1 tag failed a Windows CRLF recovery-test assumption and was not
released. Alpha.2 tests both LF and CRLF byte-exact recovery, but its final source
audit failed after packaging. Alpha.3 retains failed artifacts and names dirty paths
for diagnosis. Alpha.4 makes Tauri build-file checkout line endings explicit and
patches DOMPurify/source-map-js advisories; no prior tag was moved and failed
candidates were not published.

### Integrated workflows

- Dockable workspace with focus, hide, split, float and saved project layouts;
  Results library and Run review reopen saved outputs without rerunning builds.
- New-project setup provides source, testbench and constraints starters. Examples
  have linked step-by-step GUIDE.md lessons, grouped by learning level/domain.
- Digital simulation with Verilator/Icarus, configured verification/synthesis/ASIC
  workflows and standalone OpenSTA input/report handling. OpenSTA needs trusted SDC
  and an available compatible runtime binary; this is not qualified verification.
- Analog/native inspection, characterization and recorded scalar VCD-to-SPICE
  handoff. Native GTKWave opens project VCD/FST in the IDE; signal cross-probing into
  GTKWave is not supported. Other native viewers retain their documented limits.
- Exact-version discovery/preview/approval for eight supported apt package mappings,
  portable project bundles with declared tool settings, and explicitly approved
  single-file AI text proposals with diffs and recovery evidence.
- NAND learning journey and exploratory microfabrication lessons. Neither promises
  a complete Nand2Tetris execution environment or an approved fabrication process.

### Known limits

Not tapeout certification, foundry/shuttle acceptance or a fabrication service.
No general live bidirectional mixed-signal co-simulation, universal tool-version
compatibility, full SVA/qualified CDC, autonomous AI commands or native GTKWave
cross-probing. AI endpoints must match the supported protocol, not merely supply a
key. Floating tiles stay inside the app, with one editable source view at a time.
Clean-machine native runtime onboarding and manual desktop checks remain distinct
from automated API/browser tests. Large frontend bundle warnings remain.

Begin with Counter → Save → Simulate → Results; then RC transient. Use the
[tester guide](ALPHA_TESTER_GUIDE.md), [examples](user-guide/EXAMPLES.md),
[design suite guide](user-guide/DESIGN_SUITE.md) and
[implementation evidence](ALPHA_COMPLETION_STATUS.md). Preserve projects/history
and WSL when uninstalling for a fresh app-install test.

## Unreleased (after 0.4.0-alpha.1)

### Learn: build a computer from NAND

* Beginner logic labs that run in the app without a project, runtime or WSL: a NAND explorer and
  six original exercises (NOT, AND, OR, XOR, a selector, a half adder) built from NAND and the
  learner's own earlier chips. Editable HDL, live input toggles, a per-gate trace with real wire
  connections, expected-versus-actual truth tables, progressive hints and a next step. Engine
  and exercises by Codex; workbench by Claude. See docs/user-guide/LEARNING.md.
* Progress is the engine's check of the current HDL and current earlier chips, re-run on every
  edit, load and import; it shows when a chip changed since passing or waits for an earlier chip.
  Drafts autosave; damaged saved data is kept until the learner decides; JSON export/import
  (passes never imported); "Download HDL" for the official tools.
* The 12-project course roadmap in NanoMuck's words, with the official Nand2Tetris Web IDE
  linked for everything the local engine does not run (buses, sequential logic, test scripts,
  CPU, assembler, VM, compiler, OS). It can be opened inside NanoMuck on request: the
  desktop security policy now allows framing exactly https://nand2tetris.github.io (sandboxed,
  no referrer). It is a third-party site with its own storage and privacy settings.
* **Limits:** single-bit combinational circuits only; this is learning, not synthesis or
  fabrication; the embedded official site and opening links from the desktop window still need
  checking in the packaged app.

## 0.4.0-alpha.1 (2026-10-11)

An experimental Windows preview for supervised learning and early feedback, not a public
release and not a tapeout, signoff or fabrication product. It includes everything in the
0.3.0 pre-alpha builds. The title bar shows the version; the status bar and
**Help → About** show the build revision (a build from uncommitted sources says `-dirty`).

### Installing

* **The installer is not code-signed.** Check its SHA-256 against `SHA256SUMS.txt` (from
  the same CI run) before running it; Windows may show an unknown-publisher warning. A
  matching hash shows the file is the one CI built, not who published it. (Correction of
  15 December 2026: it shows only that the file is the one in the list.)
* Keep projects in short folders (for example `C:\chips`): Windows paths of 260 or more
  characters are not supported, and project creation refuses such a location.
* Run `NanoMuck_0.4.0-alpha.1_x64-setup.exe`.
* Closing the NanoMuck window leaves its background service (`nanomuckd.exe`)
  running, and a running build with it. Installing, upgrading or uninstalling first asks
  to stop that service: a build that is still running stops, results already saved in the
  project stay. Let builds finish before installing or uninstalling.
* On first start, **Runtime setup** installs or verifies the managed WSL runtime and EDA
  tools; an existing runtime, its PDKs and your projects are reused.
* Uninstalling the app (Windows Settings → Apps → NanoMuck) removes the Windows
  application only: project folders (with their `.wafersmith` run history), the
  `NanoMuck` WSL distribution and its PDKs and tools stay. The uninstaller's
  **Delete the application data** box (unticked by default) would also remove the IDE's own
  preferences (projects folder, theme, recent project, saved layouts); leave it unticked to
  keep them, tick it to test first-run onboarding. Removing the WSL runtime is a separate,
  manual decision. (Correction of 15 December 2026: the box also deletes your work in the
  **Learn** course, which is kept nowhere else. Leave the box
  unticked.)

### Workspace tiles

* Explorer, editor, overview, outputs, native-tool view, Results library, Run review, ASIC
  flow, Problems and terminal are dockable tiles (`dockview-react`, MIT): drag a tab to
  another group or an edge to split, resize with dividers; the **Windows** menu and toolbar
  focus, float (inside the IDE), maximize, restore or reset. Layouts are saved per project.
* **Limits:** floating is inside the IDE window, not separate OS windows; one editable
  source file at a time; configuration dialogs stay modal.

### Review completed runs

* **Run review · violations & reports** (Tools menu or toolbar) for any recorded run: saved
  checks, KLayout marker-database violations (rule, cell, geometry), warning and error
  messages grouped per step with links to their logs, per-step metric snapshots, and every
  saved report including the target precheck's. Read-only; nothing is rerun.
* Scan limits are stated in the view: up to 1,500 files, 2 MB per log, 64 MB per marker
  database, 5,000 distinct events or markers; skipped or truncated files are listed. Zero
  parsed events or markers does not mean a clean chip.
* **Export findings JSON / CSV** from Run review: every indexed finding of the selected run
  (not only visible rows) with run provenance, tool versions and scan coverage. Optional
  redaction of the project path, home folders and common token patterns is best effort:
  review the file before sharing. CSV fields are quoted and formula-like text neutralised.
* The **Results library** has a run selector (status, duration, date). Findings of earlier
  ASIC builds stay in Problems, marked "Earlier build", as info rather than blockers.

### Build performance · CPU

* The ASIC flow panel sets the build thread limit (`--jobs`, and the wafer.space precheck's
  threads), parallel timing corners (`STA_THREADS`) and parallel DRC workers (KLayout and
  the precheck), saved in the project as `asic.resources` for new runs. Decks, corners and
  acceptance criteria do not change. More workers need more memory (roughly 2 GB per DRC
  worker and 1 GB per timing corner on the RISC-V tutorial) and can make a run slower.
  No GPU acceleration.

### Installer

* Install and uninstall stop a still-running NanoMuck service first (after asking),
  so an upgrade replaces it and an uninstall removes it.
* CI installs every candidate on a clean Windows runner and runs
  `scripts/smoke-installed.ps1` against the installed app: exact version and revision, the
  bundled UI, a project from every template, pinned target assets, process nodes, and
  microfabrication device and coupon exports. Its log ships with the installer.

### Find and reopen results without running again

* **Results library** (button above the editor): every output recorded by every run of the
  project, including runs from earlier sessions (loaded from `.wafersmith/runs/*/job.json`
  when the project opens). Search by name, path, run ID or workflow; filter waveforms,
  layouts, netlists and reports. Failed and cancelled runs show their error and their last
  100 log lines.
* **Overview → Results**: each result with a recorded run has **Outputs** (the library
  showing only that run) and, for a simulation, **Waveform**. **Run again** / **Inspect** are
  separate buttons.
* **Runs** (Problems/Runs dock): **Steps** for an ASIC build (its LibreLane steps, logs and
  reports, live while it runs), **Open**, **Outputs**, **Cancel**, **vs previous**.
* **Split →** keeps one output beside the design; up to twelve output tabs, the pinned output
  and the split width are restored when the project reopens; the last project reopens at
  start-up.
* Outputs open in the existing viewers (waveform, netlist, reports, images) or a native tool
  (KLayout, Magic, OpenROAD, xschem, Yosys) where the viewer offers one.

### Know whether something is right

* Six result states on the Overview and in Problems: running, passed, review required,
  failed, out of date, not run. A file existing is not a passing check.
* **wafer.space panel** checks unsaved edits as you make them: slots the SRAM placements do
  not fit are marked, macros that do not fit are drawn red, **Save** stays off with the
  reason, and saving while a build runs warns that the build will be out of date.
* A build stopped by a target setting is listed as a *target* problem that opens the target
  panel (it used to appear under "RTL & lint").
* The build's progress label follows only what LibreLane states (its step directory or the
  step it starts), not keywords in log lines.
* Problems also collect failed or cancelled analog, verification, CACE, Monte Carlo,
  extraction and target-check jobs, and failed native-tool sessions (with **Start a new
  session**; unsaved native edits cannot be recovered).

### Which tool when

* **Help → Which tool when…** (also on the Overview and in the command palette): every tool
  by stage of the work, with when to use it, how and where it is, and an **Open** button that
  runs the same command as the palette.
* The Overview has a workflow navigator (configure → verify → implement or verify layout →
  inspect → review and export; steps appear only for configured workflows) and a
  launchpad; the activity bar has labels.
* **Project build settings** show a rerun notice for modified sections, units for
  unit-named fields and LibreLane's catalogue defaults; applying never starts a run.
* **Runs → vs previous** compares ASIC parameters, files, timing, area, cell count,
  utilisation, wirelength, DRC count and check states. Missing measurements stay missing.

### Terminal

* Each tab is a Linux bash shell in the NanoMuck runtime; its first lines show the project
  as a Linux and a Windows path.
* `sb-help` (where things are), `sb-ps` (every process grouped by the run it belongs to, with
  what it does, memory and run time), `sb-where PATH` (Windows ↔ Linux path).
  **Where am I?** and **What's running?** buttons in the terminal header run them.

### Microfabrication (exploratory)

* New template **Thin-film Resistor Lab** and **Tools → Microfabrication process**:
  versioned process profile whose facts are marked unknown, assumed or confirmed (with
  source); parametric serpentine resistor; KLayout polygon generation with width/spacing
  checks; exact geometry preview with highlighted checks; hash-checked saves; GDS and review
  exports recorded in the run history and Results library.
* **Limits:** exploratory review only. `fabricationApproved` is always false; no lab rules or
  materials are invented; no qualified FEM, electrothermal or MEMS model. "Confirmed" is
  user-recorded provenance, not independent verification or lab authorisation.

### Resistor test coupons (exploratory)

* **Microfabrication → 03 · Test coupon array**: an array of resistor variants (starts with
  nine teaching width/leg variants) on one mask; live preview with device IDs; the
  profile's width/gap rules checked on the whole array, including between devices;
  measurement map with pad A/B centres in µm and first-order estimates.
* The GDS layer/datatype comes from the process profile's mask assignment. Saving writes
  `process/coupon.json`; **Export review package** creates a new recorded run with the coupon
  GDS (named device cells, IDs as annotation text), measurement CSV, review JSON, geometry
  checks and SHA-256 fingerprints, shown in Runs, Results and the Overview.
* **Limits:** two-terminal, single-layer structures; no Kelvin, van der Pauw or straight
  variants; estimates exclude contacts, pad spreading, corners, heating and TCR; labels are
  not patterned lettering; not lab-qualified, `fabricationApproved` is false.

### Not in this build

* No signoff, certification or tapeout approval: a passing check means that check passed on
  the recorded inputs.
* Docked tiles float inside the IDE window only, not as separate OS windows; one editable
  source file at a time.
* Cross-probing does not do universal synchronised selection or exact STA-path highlighting.
* The ASIC comparison does not compare arbitrary analog measurements (experiments keep
  their own comparison).
* Plot canvases (waveforms, chip planner) stay dark in every theme.
* The packaged desktop app needs visual checking after install; automated tests cover the
  web UI against a real daemon, not the native window.
