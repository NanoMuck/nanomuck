/**
 * "Learn the IDE": the lessons. Data only; how a step is recognised is in tourFacts.ts, where a person is in tourStore.ts.
 *
 * Every step asks for one action. `say` is the line of the strip (12 words at most), `more` and `stuck` are behind buttons (40 at
 * most). `**Name**` is a name that the window shows: ideLessons.test.ts looks each one up in the source, so a renamed button fails
 * a test instead of sending a beginner to a button that is not there.
 *
 * A lesson never starts a run and never grades a design. It says what to press and shows what the window then knows.
 */
import { PROJECT_EXAMPLES } from "../templates";
import type { CheckCardId } from "../ide/checkWish";
import type { DocPage } from "../ide/docs";
import type { Checkable, ProjectNeed } from "./tourFacts";

export interface Reference { label: string; url: string }
export interface TourStep extends Checkable {
  id: string;
  say: string;
  /** Why, and what there is to see: behind "About this step". */
  more: string;
  /** The command behind "Show me". Only commands that open something (SAFE_GO). */
  go?: string;
  /** With `go` to Characterization & signoff: the card whose button the step names. */
  card?: CheckCardId;
  stuck: string;
  /** The help page with the rest. */
  page?: DocPage;
}
export interface TourLesson {
  id: string;
  title: string;
  about: string;
  group: (typeof GROUPS)[number];
  /** What most steps ask of the open project. */
  need?: ProjectNeed;
  /** Templates this lesson fits, best first. One that New project does not offer is left out of the window (`samplesOf`). */
  samples: string[];
  /** The lesson goes on inside this dialog, so the strip stands there too. */
  inside?: "microfabrication";
  concept: string;
  question: string;
  /** What one could answer, to compare with one's own words: behind "Show the answer". 40 words at most. */
  answer: string;
  caution: string;
  references: Reference[];
  steps: TourStep[];
}
export const GROUPS = ["Start here", "Digital", "Analog and layout", "Micro and nano", "Finish and share"] as const;

const REF = {
  course: { label: "Nand2Tetris authors · Full course scope", url: "https://www.nand2tetris.org/course" },
  logic: { label: "Nand2Tetris authors · Project 1: Boolean Logic", url: "https://www.nand2tetris.org/project01" },
  arithmetic: { label: "Nand2Tetris authors · Project 2: Boolean Arithmetic", url: "https://www.nand2tetris.org/project02" },
  unitTests: { label: "Nand2Tetris authors · Project 5: unit tests before system integration", url: "https://www.nand2tetris.org/project05" },
  verilator: { label: "Verilator · Overview", url: "https://verilator.org/guide/latest/overview.html" },
  yosys: { label: "Yosys · Introduction", url: "https://yosyshq.readthedocs.io/projects/yosys/en/latest/introduction.html" },
  formal: { label: "Yosys · Model checking", url: "https://github.com/YosysHQ/yosys/blob/main/docs/source/using_yosys/more_scripting/model_checking.rst" },
  librelane: { label: "LibreLane · Configuration of a build", url: "https://librelane.readthedocs.io/en/latest/reference/configuration.html" },
  gds: { label: "KLayout · Layout database and formats", url: "https://www.klayout.de/doc-qt5/code/class_Layout.html" },
  drc: { label: "KLayout · DRC checks and reporting", url: "https://www.klayout.de/doc-qt5/manual/drc_basic.html" },
  ngspice: { label: "ngspice authors · Documentation and analysis manuals", url: "https://ngspice.sourceforge.io/docs.html" },
  sky130: { label: "SkyWater SKY130 · Device details", url: "https://github.com/google/skywater-pdk/blob/main/docs/rules/device-details.rst" },
  gf180: { label: "wafer.space · GF180MCU process files", url: "https://github.com/wafer-space/gf180mcu" },
  tinyTapeout: { label: "Tiny Tapeout · Questions and answers", url: "https://tinytapeout.com/faq/" },
  tinyAnalog: { label: "Tiny Tapeout · Analog tiles", url: "https://tinytapeout.com/specs/analog/" },
} satisfies Record<string, Reference>;

/** A step as it is written below: `project: "none"` for a step that works without one, else the need of the lesson. */
type Draft = Omit<TourStep, "project"> & { project?: ProjectNeed | "none" };
function lesson(text: Omit<TourLesson, "steps" | "need">, need: ProjectNeed | null, steps: Draft[]): TourLesson {
  return { ...text, ...(need ? { need } : {}), steps: steps.map(({ project, ...step }) => {
    const wanted = project === "none" ? undefined : project ?? need ?? undefined;
    return wanted ? { ...step, project: wanted } : step;
  }) };
}

export const LESSONS: readonly TourLesson[] = [
  lesson({
    id: "window", title: "Find your way", about: "The search box, the menu, the keys and the help pages.", group: "Start here", samples: [],
    concept: "This window collects many separate tools for chips, circuits and layouts. You do not need to know them by name: the search box finds a command by what it does, and every command that cannot run says why.",
    question: "You want to look at a waveform and do not know which tool shows it. Which two places in the window tell you?",
    answer: "The search box (Ctrl+Shift+P): type waveform, and it lists the commands for it. And **Which tool when** in the main menu under Help: it says what each tool is for and where it is.",
    caution: "Nothing in this lesson starts a run or changes a project. No chip tools are needed.",
    references: [REF.course],
  }, null, [
    { id: "window.palette", say: "Press Ctrl+Shift+P to open the search box.", go: "palette.open", done: "palette", page: "workspace",
      more: "This search box lists everything the window can do, also in your own words: try clock or save. A grey line says why it cannot run now. Escape closes it.",
      stuck: "A dialog in front keeps the keys: close it first. **Find an action** in the top bar opens the same list." },
    { id: "window.menu", say: "Open **Main menu** at the top left and read Help.", page: "workspace",
      more: "The menu holds the same commands in groups, with their keys. Help holds these lessons, the guides and the list of keys.",
      stuck: "It is the first button of the top bar. With the keyboard: press Tab until it has the frame, then Enter." },
    { id: "window.look", say: "Open **IDE settings**, choose another theme, then press **Save settings**.", go: "ide.settings", done: "lookChanged", page: "workspace",
      more: "Theme, density, zoom and the size of the editor text belong to you, not to a project. Every project opens with them.",
      stuck: "The choice counts after **Save settings**. The theme button in the bar at the bottom switches at once, without a dialog." },
    { id: "window.zoom", say: "Press Ctrl+= once to make everything larger.", done: "zoomChanged", tools: "desktop", page: "workspace",
      more: "This works in the installed app. In a browser these keys belong to the browser, so the step can be skipped there.",
      stuck: "Ctrl+0 sets the size back. If nothing changes, the largest size is reached already." },
    { id: "window.keys", say: "Open **Keyboard shortcuts** and read a few of them.", go: "help.shortcuts", done: "shortcuts", page: "workspace",
      more: "The list is made from the keys the window really uses. Look for F5: it runs the project. Which run that is depends on the view you work in.",
      stuck: "Search (Ctrl+Shift+P) for **Keyboard shortcuts**. It is also in the main menu under Help." },
    { id: "window.which", say: "Open **Which tool when**, the list of all tools.", go: "help.tools", done: "toolGuide", page: "workspace",
      more: "It says what each tool is for, when to take it and where it is. Try its search with waveform. Use it whenever you do not know the name of a thing.",
      stuck: "It is in the main menu under Help. Type one word only: the search looks for parts of words." },
    { id: "window.page", say: "Open **First run guide** and read its first part.", go: "help.first-run", done: "firstRunPage", page: "firstRun",
      more: "All help pages came with the app and need no internet. Many (i) buttons in the window end with **Read more**, which opens the right page.",
      stuck: "If the page stays empty, close it and open it again. It is in the main menu under Help." },
  ]),

  lesson({
    id: "project", title: "Make a project and edit a file", about: "Examples, files, saving, searching and the project trash.", group: "Start here", samples: ["counter", "digital-fifo", "rc-transient"],
    concept: "A project is a normal folder on your disk with design files and one project file, which names the sources and the settings. An example gives you your own copy; the example itself never changes.",
    question: "You move a file to the trash. Is it gone, and where do the files of your project lie?",
    answer: "It is not gone. The trash is a folder inside the project, and **Restore last trashed item** brings the file back. All files lie in the project folder on your disk: you chose its place when you made the project.",
    caution: "Nand2Tetris .hdl is a teaching language, not SystemVerilog. Downloading HDL does not make it synthesizable or import it into the ASIC flow.",
    references: [REF.logic, REF.arithmetic],
  }, "project", [
    { id: "project.create", say: "Choose an example or **Create new project**, name it, press **Create project**.", go: "file.examples", done: "projectChanged", project: "none", page: "projects",
      more: "Counter Lab is a good first one. You get your own copy in a folder of your choice. For your own design press **Create new project** there. A project that you created is trusted by itself.",
      stuck: "Read the line under the field: it names the reason. If the button stays grey, look at the left end of the bar at the bottom: is the service there?" },
    { id: "project.readme", say: "Read the README that opened. It says what this project is.", go: "panel.go.design", done: "readme", page: "projects",
      more: "Each sample also has a GUIDE.md: it leads through the design itself. These lessons lead through the window.",
      stuck: "Open README.md from the Explorer on the left. If you closed the Explorer, Ctrl+B brings it back." },
    { id: "project.open-file", say: "Open a design file from the Explorer on the left.", go: "panel.go.explorer", done: "designFile", page: "projects",
      more: "Design files are usually in src, test files in tb, circuit drawings in schematic. The project file (its name ends in .nanomuck, in older projects in .sbproj) holds the settings of the project.",
      stuck: "Press Ctrl+B if the Explorer is hidden. Click a folder to unfold it; with the keyboard use the arrow keys and Enter." },
    { id: "project.edit", say: "Click into the text and type a comment.", go: "panel.go.design", done: "typed", page: "projects",
      more: "In SystemVerilog a comment begins with two slashes. It changes nothing in the circuit, but the file is another one, so older results become out of date.",
      stuck: "A README opens as a page: press **Edit Markdown** first, or take a source file." },
    { id: "project.save", say: "Press Ctrl+S to save it.", done: "saved", page: "projects",
      more: "A dot at the file name means unsaved text. A run saves the open file first, so it never works on older text.",
      stuck: "If a message says that the file changed on disk, choose which text stays. Nothing is overwritten without your answer." },
    { id: "project.find", say: "Press Ctrl+Shift+F to open **Find in files**.", go: "edit.find-files", done: "find", page: "projects",
      more: "It searches all text files of this project and opens a hit at its line. Try the name of a signal, in the Counter rst_n.",
      stuck: "It searches saved text of this project only. Save first, then press **Search**." },
    { id: "project.new-file", say: "Add a file notes.md with the plus button (+) of the Explorer.", go: "panel.go.explorer", done: "fileAdded", page: "projects",
      more: "Notes beside the design help you later: what you changed, and what you saw. The (i) beside each kind of file says what it is for.",
      stuck: "Choose the kind Notes, type the name, then press Enter. With the keyboard: search (Ctrl+Shift+P) for **Add files…**." },
    { id: "project.trash", say: "Open notes.md, then search for **Move the open file to project trash**.", go: "panel.go.explorer", done: "fileTrashed", page: "projects",
      more: "The trash is a folder inside the project. The Explorer's menu has the same action as **Move to project trash**.",
      stuck: "The file must be open and in front. Files that the project needs give a warning: take only your notes file." },
    { id: "project.restore", say: "Search for **Restore last trashed item** and run it.", done: "fileRestored", page: "projects",
      more: "So a wrong click costs nothing. The file comes back to its old place.",
      stuck: "Only the last item that was moved to the trash in this session comes back this way." },
  ]),

  lesson({
    id: "panels", title: "Panels, stages and the next step", about: "Arrange the window, and find what to do next.", group: "Start here", samples: ["counter", "digital-fifo", "rc-transient"],
    concept: "A panel is one part of the window. The four stages Write, Simulate, Build and Review arrange the panels for a kind of work. They start nothing and close no document, so you can switch at any time.",
    question: "Which button in the window names the next useful step of your project, and where does it say why when it is grey?",
    answer: "The button at the top right. Point at it, or move to it with Tab: a note says why it is grey. The arrow beside it lists **More runs**.",
    caution: "A tidy window says nothing about the design. Only recorded runs and their findings do.",
    references: [REF.yosys],
  }, "project", [
    { id: "panels.stage", say: "Press Alt+2, then Alt+1, and watch the panels change.", go: "stage.simulate", done: "stageChanged", page: "workspace",
      more: "The four names in the top bar do the same. Each project remembers its own stage and its own arrangement.",
      stuck: "The keys work only while a project is open and no dialog is in front. Or press **Simulate** in the top bar." },
    { id: "panels.overview", say: "Open **Project overview** and read the **Journey** list.", go: "view.overview", done: "overview", page: "workspace",
      more: "It shows for each kind of run: never run, passed, failed, to review or out of date. Out of date means that a file changed after the run.",
      stuck: "If it says that it cannot be read, press **Refresh**. The service may still be starting." },
    { id: "panels.next", say: "Find the button at the top right that names the next step.", page: "workspace",
      more: "It changes with the state of the project: first simulate, then repair or build, then review. The arrow beside it lists **More runs**.",
      stuck: "If it is grey, point at it or move to it with Tab: it says why. Without a project there is no such button." },
    { id: "panels.open", say: "Open **Results** from the main menu, under Panels.", go: "panel.go.results", done: "results", page: "workspace",
      more: "All panels are listed there, with a tick at the open ones. Opening a panel that is open already brings it to the front.",
      stuck: "A panel that cannot open here says why, for example that the project has no chip section." },
    { id: "panels.expand", say: "Press Alt+M to enlarge a panel, then Alt+M again.", page: "workspace",
      more: "It is useful for waveforms and layouts. The command is called **Expand panel, or restore it**. Escape works too, but a viewer first uses it to take back its own cursors and selection.",
      stuck: "Click into the panel first, or double-click its tab. In a terminal the key belongs to the terminal: take the tab there." },
    { id: "panels.problems", say: "Is Problems not in front? Press Ctrl+Shift+M. Then choose **History**.", go: "view.runs", done: "history", page: "workspace",
      more: "**Current** lists open findings, **History** lists every run of this project. A run stays there with its files until you delete it.",
      stuck: "In front already? Then the same keys close it: press them once more. **No runs yet.** is a normal answer in a new project." },
    { id: "panels.reset", say: "Search for **Reset this layout** and run it.", page: "workspace",
      more: "It brings the panels of this stage back to their first places. Use it when you lost something on the way.",
      stuck: "It changes places and sizes only. No file and no run is touched." },
  ]),

  lesson({
    id: "setup", title: "What is ready on this PC", about: "Service, chip tools, process files and updates.", group: "Start here", samples: [],
    concept: "The window organizes tools and results. The simulator computes behavior; synthesis makes a netlist; other programs draw and check the layout. They run in a Linux part of Windows, which NanoMuck sets up only when you ask for it.",
    question: "Which tool evaluates RTL behavior, and which tool creates its synthesized netlist?",
    answer: "The simulator, here Verilator, computes how the RTL behaves over time. The synthesis tool, here Yosys, turns the RTL into a netlist: a list of cells and the wires between them.",
    caution: "Setting up the tools can download several gigabytes and needs WSL, the Linux part of Windows. Writing, reading and the NAND labs need neither.",
    references: [REF.verilator, REF.yosys],
  }, null, [
    { id: "setup.status", say: "Read the left end of the bar at the bottom.", page: "firstRun",
      more: "It names the local service, nanomuckd, and its version. The service reads and writes the project and starts the tools. It runs on this PC.",
      stuck: "Unavailable means that the window cannot reach it. Wait a moment, then close NanoMuck and open it again." },
    { id: "setup.readiness", say: "Open **Setup readiness** and read which parts are ready.", go: "tools.readiness", done: "readiness", page: "runtimeSetup",
      more: "Each part has its own line: app, service, Linux tools, process files. A part that is missing only blocks the runs that need it.",
      stuck: "A part that was not checked yet is not an error. Press **Check again** and wait." },
    { id: "setup.runtime", say: "Open **Runtime setup**, press **Review plan** and read it. Install nothing.", go: "tools.runtime", page: "runtimeSetup",
      more: "**Transparent installation plan** lists every command before it runs. Nothing is installed until you agree to that plan.",
      stuck: "If it cannot read the state, close it and open it again. Installing needs space and time: the help page says how much." },
    { id: "setup.nodes", say: "Open **Process nodes** and read **Which one do I take?**", go: "tools.nodes", done: "nodes", page: "pdks",
      more: "A process node is the set of rules, devices and cells of one factory process. The files are called a PDK. Each needs its own download. **All details** shows which are on this PC.",
      stuck: "A node that is not installed is listed with what is missing. You can use the rest of the app without it." },
    { id: "setup.updates", say: "Open **IDE settings**. The part **Updates** stands further down.", go: "ide.settings", done: "settings", tools: "desktop", page: "updates",
      more: "You choose whether the app looks for a new version by itself. It never replaces itself without asking you.",
      stuck: "This part exists only in the installed app. Scroll down in the dialog to see it." },
    { id: "setup.about", say: "Open **About NanoMuck** and read the version of the app.", go: "help.about", done: "about", page: "troubleshootingAll",
      more: "It shows the version of the app and of the tools it found. Two people who compare results should compare these lines first.",
      stuck: "Versions of tools appear only when the tools are there. Copy these lines into every problem report." },
  ]),

  lesson({
    id: "simulate", title: "Run a simulation, break it, repair it", about: "Testbench, waveform, a failure on purpose, and the repair.", group: "Digital", samples: ["counter", "ttihp-counter", "digital-fifo"],
    concept: "A truth table checks every input combination of a small circuit. A testbench checks chosen behavior over time: it drives the inputs, compares the outputs, and stops with an error when one is wrong.",
    question: "Find reset in the testbench. Which comparison checks the value after reset?",
    answer: "In the Counter it is the first one: count must be 0 while rst_n is still 0, or the bench stops with $fatal. The last comparison checks a second reset, after counting.",
    caution: "A simulation that passes proves only what the testbench compares. It does not prove all sequential behavior.",
    references: [REF.unitTests, REF.verilator],
  }, "bench", [
    { id: "simulate.bench", say: "Open the testbench and read what it checks.", go: "panel.go.explorer", done: "testbench", project: "design", page: "simulation",
      more: "Look for lines with $fatal or $error: they are the comparisons. A bench without them only plays signals and can never fail.",
      stuck: "It is usually in the folder tb. GUIDE.md of the project names it." },
    { id: "simulate.run", say: "Press F5 to run the simulation.", go: "stage.simulate", done: "simulated", run: "simulation", tools: "simulator", page: "simulation",
      more: "The simulator translates the design into a program and runs it. Files you opened are saved first. The run is kept with its files.",
      stuck: "A question about trust appears only for projects that you did not create. Failed? Open **Run output** and read the first error." },
    { id: "simulate.output", say: "Open **Run output** and read the last lines.", go: "panel.go.simulation", done: "runOutput", page: "simulation",
      more: "The line with PASS comes from the testbench, not from the simulator. Without such a line you only know that the run ended.",
      stuck: "Open **Technical command and log** in it for every line the tool printed." },
    { id: "simulate.wave", say: "Look at the waveform of this run.", go: "tools.results", done: "wave", page: "waveforms",
      more: "It is added as a tab when the run ends. The lesson Read a waveform shows how to measure in it.",
      stuck: "No tab? Open **Results**, choose the newest run, then the .vcd file." },
    { id: "simulate.change", say: "Change one line of the design, then press Ctrl+S.", go: "stage.write", done: "simulationStale", page: "simulation",
      more: "In the Counter: change count + 1'b1 to count - 1'b1 in src/counter.sv. The last result now reads out of date, because the file is another one.",
      stuck: "Only a project that was simulated has a result that can become out of date. Skip this step if you have no simulator." },
    { id: "simulate.break", say: "Press F5 and watch it fail.", go: "stage.simulate", done: "simulationFailed", run: "simulation", tools: "simulator", page: "simulation",
      more: "A bench that never fails is worth nothing. Breaking the design on purpose shows that the bench looks at this behavior.",
      stuck: "It still passes? Then the bench does not check what you changed. That is worth knowing: change another line, or skip." },
    { id: "simulate.problem", say: "Open Problems and read the newest error.", go: "view.problems", done: "problems", page: "workspace",
      more: "Every finding names its run and, when the tool told it, the file and the line. Choosing it opens that place.",
      stuck: "No error listed? Wait for the run to end. A filter may hide it: press **Clear filters**." },
    { id: "simulate.failing", say: "Press **Open failing check** to see the moment it failed.", go: "view.problems", page: "openEvidence",
      more: "It opens the waveform at the time of the error, or the source line of the check. So you start at the fault and not at time zero.",
      stuck: "The button is there only when the run recorded a time or a line. Else read the last lines of **Run output**." },
    { id: "simulate.undo", say: "Take your change back with Ctrl+Z, then press Ctrl+S.", go: "stage.write", done: "simulationStale", page: "simulation",
      more: "The failed result stays in History. It reads out of date now, because the file changed again.",
      stuck: "Ctrl+Z works as long as the file stayed open. Else type the old line again; GUIDE.md of the sample shows it." },
    { id: "simulate.repair", say: "Press F5 once more. Now it should pass again.", go: "stage.simulate", done: "simulated", run: "simulation", tools: "simulator", page: "simulation",
      more: "This circle of change, run and look is most of the work on a chip. Small changes make it short.",
      stuck: "Still failing? Compare your file with the line in GUIDE.md. Do not leave the project with a design that fails." },
  ]),

  lesson({
    id: "waves", title: "Read a waveform", about: "Cursors, changes, periods and the way back to the source.", group: "Digital", samples: ["tiny8-processor", "counter"],
    concept: "A VCD file stores every change of a signal with its time. The viewer draws these changes; it computes nothing new. A waveform is something to inspect, not a proof that the behavior is right.",
    question: "How long is one clock period in your waveform, and which signal changes first after reset?",
    answer: "**Measure** shows the time between two rising edges of the clock: that is one period. After reset the registers change first, at a clock edge. In the Counter that is count.",
    caution: "A waveform shows one run with one set of inputs. Another input can still find a fault.",
    references: [REF.verilator, REF.unitTests],
  }, "wave", [
    { id: "waves.open", say: "Open the .vcd file from the Explorer.", go: "panel.go.explorer", done: "wave", page: "waveforms",
      more: "The Tiny8 Processor sample brings a recorded file, so you need no tools for this lesson. Waveforms of your own runs are in **Results**.",
      stuck: "No such file? Create the sample named in this lesson, or run a simulation first." },
    { id: "waves.fit", say: "Click into the waves and press F to see everything.", page: "waveforms",
      more: "The whole run fits into the window then. Turn the wheel with Ctrl to zoom at the pointer.",
      stuck: "The keys work only while the viewer has the focus. Click into the waves once, then press F." },
    { id: "waves.cursor", say: "Click a wave and read the values in the column beside it.", page: "waveforms",
      more: "The click places the first cursor. The column shows the value of every signal at that time.",
      stuck: "A value that is too long is shown whole when you point at it. With the keyboard move the cursor with Left and Right." },
    { id: "waves.edges", say: "Press Right and Left to jump between changes.", page: "waveforms",
      more: "The jump follows the selected row. So you find the next change of one signal without searching for it.",
      stuck: "Select a row first: click its name. Nothing happens after the last change of that signal." },
    { id: "waves.clock", say: "Select the clock, press Shift+Right, C and K. Read its period.", page: "waveforms",
      more: "Shift+Right goes to the next rising edge. C sets a second cursor one period later. K shows what lies between them: period, frequency and how long the signal is high.",
      stuck: "Only a pulse width? Then there is one cursor: press C. Between the two cursors the signal must rise at least twice: press F, then move them apart." },
    { id: "waves.probe", say: "Close **Measure**, turn on **Cross-probe**, then click a signal name.", done: "signal", page: "waveforms",
      more: "The window then shows the same signal in the source and in the hierarchy, where it finds it. Measure and Cross-probe together leave little room for the waves: K closes and opens Measure.",
      stuck: "With the keyboard: select the row and press Enter. It finds exact names in saved sources, not signals that a tool renamed." },
    { id: "waves.keys", say: "Press ? in the viewer to see every key.", page: "waveforms",
      more: "Two cursors, markers, groups, search for a value: everything is there. The help page Waveforms lists the same keys.",
      stuck: "Click into the waves first, then press the question mark. Escape closes the list." },
  ]),

  lesson({
    id: "check", title: "Check more than one run can", about: "Hierarchy, lint, formal properties and resets.", group: "Digital", samples: ["digital-fifo", "digital-verification", "counter"],
    concept: "A simulation shows chosen cases. Lint reads the code for usual mistakes. A formal check searches for any input that breaks a written property, up to a chosen depth. A reset review reads how clocks and resets are connected.",
    question: "Name one mistake that lint can find and a simulation may miss, and one that only a property can exclude.",
    answer: "Lint finds two sides of unequal width, also when the values of your test happen to fit. A property can exclude that a full FIFO is ever written, for all inputs up to the checked depth.",
    caution: "A passing truth table or simulation does not prove all sequential behavior, CDC safety or complete SVA coverage.",
    references: [REF.formal, REF.verilator],
  }, "design", [
    { id: "check.hierarchy", say: "Press Ctrl+Shift+H to open **Design hierarchy**.", go: "tools.hierarchy", done: "hierarchy", page: "projects",
      more: "It shows which module contains which, with ports and connections. Open the source of one block from it. It is made from your saved files and starts no tool.",
      stuck: "Is a block missing? Save your files, then press **Refresh**." },
    { id: "check.panel", say: "Open **Characterization & signoff** and read **Digital checks**.", go: "tools.characterization", done: "characterization", page: "characterization",
      more: "Each card says what it checks, what it needs and what it does not say. Nothing starts until you press a button.",
      stuck: "A card with **Set up in Project settings** needs a section in the project first. The button leads there." },
    { id: "check.lint", say: "Press **Run lint** and read its answer.", go: "tools.characterization", card: "lint", done: "linted", run: "rtl_lint", tools: "simulator", page: "characterization",
      more: "Lint finds unequal widths, unused signals and missing cases without running the design. It also counts when it finds something: you read its answer.",
      stuck: "A warning is a question, not an error. Its line opens from the list of problems." },
    { id: "check.formal", say: "In **Digital checks**, press **Run formal checks** if the project has properties.", go: "tools.characterization", card: "formal", done: "formal", run: "digital_verification", prefix: "formal-", project: "formal", tools: "runtime", page: "characterization",
      more: "The tool tries all inputs up to the depth that the project sets. A broken property comes with a waveform of the shortest way to it.",
      stuck: "This needs a project with a formal section. The FIFO Lab has one. Else skip the step." },
    { id: "check.reset", say: "In **Digital checks**, press **Run review** under **Clock / reset review**.", go: "tools.characterization", card: "cdc", done: "resets", run: "digital_verification", prefix: "cdc-", tools: "runtime", page: "characterization",
      more: "It lists where signals pass from one clock to another and which registers have a reset. It looks at the structure only.",
      stuck: "It is a list for a person to read, so it ends as a review. That is not an error." },
    { id: "check.import", say: "Open **Import RTL / FPGA → ASIC**: here your own code comes in.", go: "file.import", done: "handoff", project: "none", page: "fpgaToAsic",
      more: "You choose the files and the top module. **Check portability** names parts that belong to one FPGA and cannot become a chip.",
      stuck: "Close it without importing if you only want to look. Nothing is copied before you choose files and confirm." },
  ]),

  lesson({
    id: "build", title: "From RTL to a layout", about: "Clock, chip build, acceptance, findings and the picture.", group: "Digital", samples: ["counter", "ttihp-counter", "ws-chip", "mcu-chip"],
    concept: "The top module and source list select the circuit. The clock period tells the tools how fast it must be. The build then makes a netlist from standard cells, places them, connects them and checks the drawn result.",
    question: "Can you locate the top module, the source list and the clock period, and name the run that used them?",
    answer: "All three stand in **Project settings**: the sources and the top module under RTL inputs, the clock period under **Digital ASIC build**. **History** names the run. Its result reads out of date when one of them changed later.",
    caution: "NAND truth tables have no clock delay, area or power. Real timing depends on constraints and libraries; extra cores are not a guaranteed speedup.",
    references: [REF.librelane, REF.yosys, REF.gds],
  }, "asic", [
    { id: "build.settings", say: "Open **Project settings**. The clock period is set there.", go: "project.settings", done: "projectSettings", page: "buildSettings",
      more: "It stands in the section **Digital ASIC build**. 10 ns means 100 MHz. A shorter period is harder to reach.",
      stuck: "No **Digital ASIC build** in the list? Open **Add another part** at the end and press its button **Configure Digital ASIC build**." },
    { id: "build.flow", say: "Open **ASIC flow** and read what it will build.", go: "view.flow-open", done: "flow", page: "asicFlow",
      more: "It shows the process, the clock and the state of the tools, and later what the build found.",
      stuck: "If the panel cannot open, the project has no ASIC section. Take the sample named in this lesson." },
    { id: "build.start", say: "Press **Build ASIC** in the top bar and let it run.", go: "stage.build", done: "built", run: "asic_flow", tools: "builder", page: "asicFlow",
      more: "A small design takes some minutes, a large one hours. You can go on working or close this lesson: the build goes on.",
      stuck: "It is among **More runs** when another step is suggested first. If the build fails, the next steps show you why." },
    { id: "build.steps", say: "Open the run steps and read the log of one step.", go: "run.steps", done: "steps", page: "asicFlow",
      more: "A build has many steps, from synthesis to the last checks. **Inspect steps** in the ASIC flow panel opens the same list, also while the build runs.",
      stuck: "It needs at least one build of this project. After a failure read the first step with an error, not the last one." },
    { id: "build.accept", say: "Read **Build acceptance** in the ASIC flow panel line by line.", go: "view.flow-open", page: "asicFlow",
      more: "NanoMuck accepts a build only when every required check gave an answer and passed. Review means that a person must look: neither an error nor a pass.",
      stuck: "It appears after a full build. A build that stopped earlier on purpose is never accepted." },
    { id: "build.findings", say: "Open Problems and read the findings of the build.", go: "view.problems", done: "problems", page: "workspace",
      more: "Errors stand first. Tools also print many messages that are normal; repeated ones are counted on one line.",
      stuck: "An empty list after a finished build is a good answer. Look whether a filter is set: **Clear filters**." },
    { id: "build.evidence", say: "Press **Open evidence** on one finding, if there is one.", go: "view.problems", done: "evidence", page: "openEvidence",
      more: "It opens the saved report or the place in the layout that the finding came from. Nothing runs again.",
      stuck: "No findings, or none with a report? Then skip this step." },
    { id: "build.layout", say: "Open **Layout** from the project overview and look at the chip.", go: "view.overview", done: "layoutOutput", page: "rtlToGds",
      more: "The .gds file is the drawing a factory would get: many layers, one on top of the other. **Fit** shows all of it.",
      stuck: "The button is there when a build has written a .gds file. A failed build may have none." },
    { id: "build.layers", say: "Choose **Metals only**, then **All**, in the layer list.", page: "rtlToGds",
      more: "Metal layers are the wires, the layers below them are the transistors. Zoom in until you see single cells.",
      stuck: "If the picture stays empty, press **Fit**. To measure, press **Open KLayout**." },
  ]),

  lesson({
    id: "results", title: "Find, compare and review results", about: "Old runs, reports, comparisons and experiments.", group: "Digital", samples: ["build-experiment", "counter"],
    concept: "A VCD stores signal changes, a netlist stores connectivity, and GDS stores physical geometry. Every run keeps its own files, so you can look at an old result without running anything again.",
    question: "Which stage produced a finding, and what does the recorded scan coverage not check?",
    answer: "The finding names its stage, for example synthesis or routing. The scan reads only what the tools wrote down. A check that did not run, or a file that could not be read, is not covered by it.",
    caution: "Zero indexed findings is not proof of zero violations. Waiving a finding does not fix the design.",
    references: [REF.drc, REF.gds],
  }, "runs", [
    { id: "results.library", say: "Open **Results library** and read what the newest run made.", go: "tools.results", done: "outputs", page: "runReview",
      more: "The newest run is chosen first. An older run is marked as earlier, so you do not mix it up with the current one.",
      stuck: "No run in the list? Do the lesson Run a simulation, or Simulate a circuit, first." },
    { id: "results.search", say: "Type part of a file name into **Search results**.", go: "tools.results", page: "runReview",
      more: "The list also filters by format. Try vcd, gds, log or report.",
      stuck: "An empty list with a filter is not an empty run. Press **Clear filters**." },
    { id: "results.split", say: "Open a file, then press **Split →** to put it beside another.", go: "tools.results", page: "workspace",
      more: "Two waveforms or two layouts side by side show a difference at once. The command **Split current output** does the same.",
      stuck: "The window may be too narrow for two columns: the message says so. Make it wider or close a side panel." },
    { id: "results.review", say: "Open **Run review** and read what was not checked.", go: "tools.run-review", done: "review", page: "runReview",
      more: "It collects checks, violations, measured values and reports of one run. It also says which reports it could not read.",
      stuck: "No findings does not mean no errors. Read the line about the scan first." },
    { id: "results.export", say: "Press **Export findings CSV** and look at the file.", go: "tools.run-review", page: "runReview",
      more: "The table opens in any spreadsheet. It holds the recorded findings of this run only, with stage and severity.",
      stuck: "The button needs a run with a review. Choose a run in **Review run** first." },
    { id: "results.compare", say: "In History, press **vs previous** beside the newest build.", go: "view.runs", done: "compare", project: "asic", page: "experiments",
      more: "**Compare builds** shows settings, area, timing and findings of two builds side by side. Change one thing at a time, or you cannot tell what helped.",
      stuck: "It needs two full builds of this project. With one build: skip this step." },
    { id: "results.improve", say: "Open **Improve design** and read **Current design**.", go: "view.design-health", done: "designHealth", page: "designRepair",
      more: "It sorts the recorded findings by what to repair first and says what usually helps. It changes no file and no setting.",
      stuck: "Is it empty? It only knows recorded runs. Press **Refresh evidence** after a run." },
    { id: "results.experiments", say: "Open **Build experiments** and read the preview. Start nothing.", go: "run.experiments", done: "experiments", project: "asic", page: "experiments",
      more: "An experiment builds the same design with several settings and puts the results in one table. The preview says how many runs would start.",
      stuck: "Close the dialog to leave without a run. A grey start button says what is missing." },
    { id: "results.terminal", say: "Press Ctrl+` to open a terminal.", done: "terminal", project: "project", tools: "runtime", page: "workspace",
      more: "It is a Linux shell inside this project. Type sb-help: it says where you are and where your runs lie.",
      stuck: "It needs the chip tools. It can change and delete files, so type only what you understand." },
  ]),

  lesson({
    id: "inference", title: "A circuit for neural networks", about: "Quantised numbers, a reference in Python and the hardware.", group: "Digital", samples: ["inference-mac"],
    concept: "A neural network mostly multiplies and adds. Hardware uses small whole numbers instead of real ones; this is called quantising. The lab computes the same example in Python and in the circuit and compares them bit by bit.",
    question: "What does bit-exact mean here, and what does it not say about the accuracy of the network?",
    answer: "Every bit of the result of the circuit is the same as in the Python reference, for the tested inputs. It does not say that the network answers right: the reference can be wrong too.",
    caution: "Cycle counts come from this simulation. Area, speed and energy are estimates until a chip build has run.",
    references: [REF.verilator, REF.course],
  }, "lab", [
    { id: "inference.open", say: "Open **Quantised inference lab** and read its five steps.", go: "panel.go.inference", done: "inference", page: "inferenceLab",
      more: "Step 1 computes the right answer in Python, step 2 simulates the circuit and compares both. Step 3 estimates the size, step 4 builds the chip and step 5 exports it.",
      stuck: "The panel says that the project has no lab? Create the sample named in this lesson." },
    { id: "inference.preset", say: "Choose the stage 3 card, a **Preset**, then **Apply to project**.", go: "panel.go.inference", page: "inferenceLab",
      more: "A preset sets how many bits a number has and how many multipliers work at the same time. The values are written into the project.",
      stuck: "Your own lab has other cards: take any one. There is no Preset in stages 1 and 2. The button is grey when nothing changed. **Discard changes** takes your choice back." },
    { id: "inference.run", say: "Press **Run steps 1 to 3** and wait for the answer.", go: "panel.go.inference", done: "labRan", run: "simulation", after: "synth-", tools: "simulator", page: "inferenceLab",
      more: "It asks before it runs Python files of this project: they are programs like any other. Your own copy of the sample is safe to run.",
      stuck: "Failed? The step that failed is marked and names its log." },
    { id: "inference.exact", say: "Read **Bit-exact against the Python reference**.", go: "panel.go.inference", page: "inferenceLab",
      more: "One different bit is a fault in the circuit or in the reference. The table shows both numbers side by side.",
      stuck: "No table? It appears after steps 1 and 2 have run with the applied values." },
    { id: "inference.cycles", say: "Read **Cycles: predicted against measured**.", go: "panel.go.inference", page: "inferenceLab",
      more: "The prediction comes from a formula, the measurement from the simulation. If they agree, you understood how the circuit waits and works.",
      stuck: "After another preset both numbers change. Apply it and run the steps again." },
    { id: "inference.limits", say: "Read which numbers are verified and which are estimates.", go: "panel.go.inference", page: "inferenceLab",
      more: "The part is called **What is verified, what is an estimate, what was not performed**. Read it before you quote a number.",
      stuck: "It stands at the end of the panel." },
  ]),

  lesson({
    id: "analog", title: "Simulate a circuit", about: "Transient, a changed part, the spread of parts, and AC.", group: "Analog and layout", samples: ["rc-transient", "sky130-ota"],
    concept: "Transient analysis follows time; AC linearizes around a bias point; DC sweeps a source. Extracted parasitics and variation can change performance without changing the intended schematic.",
    question: "For a low-pass of 1 kΩ and 1 µF, which frequency does 1 / (2πRC) give, and what did your curve say?",
    answer: "About 159 Hz. The curve of the AC run falls to about 71 percent there, so **-3 dB bandwidth** should show nearly the same number. A large difference means that a part has another value.",
    caution: "Characterization actions depend on the project's configuration. Analog layout and mixed-signal assembly are not part of the Nand2Tetris course.",
    references: [REF.ngspice],
  }, "analog", [
    { id: "analog.run", say: "Press F5 to run SPICE.", go: "stage.simulate", done: "spice", run: "analog_simulation", tools: "simulator", page: "analogWorkbench",
      more: "The netlist is made from the drawing for every run, so drawing and result belong together. Step and end time stand in **Analysis settings**: the end must be long enough for the circuit to settle.",
      stuck: "Choose the **Analog** view above the editor first. **Run output** names the first error line. Often a node name or a unit is wrong." },
    { id: "analog.curve", say: "Open the curves of this run.", go: "tools.results", done: "curve", page: "waveforms",
      more: "To measure, click once, then press C at another place. The click sets the first cursor, C the second one. The table shows both values and their difference.",
      stuck: "No curves? Open **Results**, choose the newest run, then waveforms.csv." },
    { id: "analog.drawing", say: "Open the .sch drawing from the Explorer.", go: "panel.go.explorer", done: "drawing", page: "analogWorkbench",
      more: "The file is an Xschem drawing. The window shows it as a picture: look for a resistor in it. **Open schematic in Xschem** starts the real program for larger changes.",
      stuck: "It is usually in the folder schematic. No resistor in it? The sample RC low-pass fits these steps." },
    { id: "analog.part", say: "Press **Source**, change one resistor value, then press Ctrl+S.", go: "stage.write", done: "spiceStale", page: "analogWorkbench",
      more: "In the RC low-pass: write value=2k in the line of R1. The last result then reads out of date.",
      stuck: "Write the number with its unit letter, for example 2k. Only a circuit that was simulated has a result that can become out of date." },
    { id: "analog.part-run", say: "Press F5 and watch a limit of this sample fail.", go: "stage.simulate", done: "spiceFailed", run: "analog_simulation", tools: "simulator", page: "analogWorkbench",
      more: "Twice the resistance makes the low-pass twice as slow, so the voltage is too low at the checked time. **Run output** names the limit. The curves are kept: compare them with **Split →**.",
      stuck: "It still passes? Then no limit looks at this part, or the drawing was not saved. That is worth knowing: skip this step." },
    { id: "analog.repair", say: "Undo the change, save, and press F5: it must pass again.", go: "stage.simulate", done: "spice", run: "analog_simulation", tools: "simulator", page: "analogWorkbench",
      more: "A circuit without limits never fails, so it also never tells you that something broke. The limits of a sample stand in its project file under checks.",
      stuck: "Still failing? Compare the line of the part with GUIDE.md: in the RC low-pass it reads value=1k." },
    { id: "analog.spread", say: "Press **Run Monte Carlo** in **Characterization & signoff**.", go: "tools.characterization", card: "mc", done: "spread", run: "monte_carlo", project: "spread", tools: "simulator", page: "characterization",
      more: "It repeats the circuit with small random changes of its parts and counts how many stay inside the limits. This can take several minutes.",
      stuck: "It needs a project with such a section; the RC low-pass has one. The spread of a sample is not a promise for real parts." },
    { id: "analog.ac", say: "Choose **AC frequency response**, then press **Save analysis settings**.", go: "panel.go.design", done: "acChosen", page: "analogWorkbench",
      more: "AC asks how strongly the circuit passes each frequency. For the RC low-pass: source Vin, start 1, stop 100k, 40 points per decade.",
      stuck: "Open **Analysis settings** above the editor first. A choice that is not saved is not used by the run." },
    { id: "analog.ac-run", say: "Press F5 to run the new analysis.", go: "stage.simulate", done: "spiceAgain", run: "analog_simulation", tools: "simulator", page: "analogWorkbench",
      more: "The chosen source gets the size 1, so the curve shows the gain directly. The limits belong to the first kind of run: the output says **Not checked** for each.",
      stuck: "Does it say that the source is missing? Write the name of the source as it stands in the drawing." },
    { id: "analog.corner", say: "Press **Measure** above the curve and choose **-3 dB bandwidth**.", page: "waveforms",
      more: "There the output has fallen to about 71 percent. Compare with 1 / (2πRC). Then choose **Transient** again and save, so that the limits count again.",
      stuck: "It needs the curves of the AC run. In a narrow view the entry stands in the ... menu. **Not reached in this sweep** means: choose a higher end frequency and run again." },
  ]),

  lesson({
    id: "layout", title: "Draw and verify a layout", about: "Shapes, design rules, comparison with the circuit, parasitics.", group: "Analog and layout", samples: ["sky130-ota", "sky130-inverter"],
    concept: "A layout is the circuit as shapes on layers. Design rules say what can be made. Extraction reads the circuit back from the shapes, and LVS compares it with the circuit that was meant.",
    question: "Why can a layout pass its design rules and still be the wrong circuit?",
    answer: "Design rules look only at shapes: widths, gaps and overlaps. They do not know which circuit you wanted. A wire to the wrong place can keep every rule. LVS finds it, because it compares the connections.",
    caution: "Passing DRC and LVS with these open rule files is evidence for review. It is not acceptance by a factory.",
    references: [REF.drc, REF.sky130],
  }, "layout", [
    { id: "layout.open", say: "Open the .mag file from the Explorer.", go: "panel.go.explorer", done: "magFile", page: "analogWorkbench",
      more: "It is a Magic layout: a text file that lists rectangles for each layer. The window draws it and lets you change it.",
      stuck: "It is usually in the folder layout. Choose the **Layout** view above the editor if you see only text." },
    { id: "layout.draw", say: "Choose **Rectangle**, draw one, then delete it. Do not save.", go: "panel.go.design", page: "analogWorkbench",
      more: "Every shape belongs to one layer. Where two of them cross, a device or a contact can arise, so one shape can change the circuit.",
      stuck: "Drawing needs a pointer. Without one, press **Source** and read how a rectangle is written." },
    { id: "layout.verify", say: "Choose **Layout** above the editor, then press F5.", go: "stage.simulate", done: "layoutVerified", run: "layout_verification", tools: "simulator", page: "analogWorkbench",
      more: "It checks the design rules of Magic, then those of the factory, then compares the shapes with the circuit (LVS). One message names all faults. When the circuit cannot be read back from the shapes, the run stops there.",
      stuck: "F5 follows the view: in **Analog** it runs the circuit. Did you save the test rectangle? Undo it, save and run again. **Run output** names the rule that was broken." },
    { id: "layout.read", say: "Read in **Run output** what was compared with what.", go: "panel.go.simulation", done: "runOutput", page: "analogWorkbench",
      more: "LVS compares devices and connections of the drawn circuit with the reference. It does not say whether the circuit is a good one.",
      stuck: "Open **Technical command and log** for the full answer of Magic, KLayout and Netgen." },
    { id: "layout.parasitic", say: "Press **C transient** above the editor and look at the curve.", go: "panel.go.design", done: "parasitics", run: "post_layout_simulation", project: "afterLayout", tools: "simulator", page: "analogWorkbench",
      more: "Real wires have capacitance. This run adds it to the circuit, so the result is slower than the drawing alone.",
      stuck: "It stands there only in the view **Layout**. It is grey until the saved layout has passed the step before." },
    { id: "layout.native", say: "Press **Open in native Magic** and look at the drawing.", go: "panel.go.design", done: "magic", tools: "runtime", page: "analogWorkbench",
      more: "This is the real Linux program, shown in a tab. It has more drawing tools than the window, and its own commands. Press **Stop session** when you have seen enough.",
      stuck: "The button stands above the editor while the .mag file is open. Save in Magic only if you want to keep the change." },
  ]),

  lesson({
    id: "mixed", title: "Digital and analog together", about: "One project with RTL, a circuit and the way between.", group: "Analog and layout", samples: ["pwm-analog-lab", "sine-dac", "pwm-analog-chip"],
    concept: "The digital part switches between 0 and 1; a filter or an amplifier turns the switching into a voltage. NanoMuck records the digital signal first and then feeds it into the circuit simulation.",
    question: "Which side of this project sees the other one, and which does not?",
    answer: "The analog side sees the digital one: the recorded signal drives the circuit. The digital side does not see the analog one, so it cannot react to a voltage.",
    caution: "The recorded signal goes one way, from digital to analog. It is not a simulation of both sides at the same time.",
    references: [REF.ngspice, REF.tinyAnalog],
  }, "mixed", [
    { id: "mixed.views", say: "Switch between **RTL** and **Analog** above the editor.", go: "panel.go.design", done: "domainChanged", page: "designSuite",
      more: "F5 runs the view that is chosen. Some projects have a third view, **Layout**.",
      stuck: "Only projects with more than one kind of design have these buttons." },
    { id: "mixed.rtl", say: "Choose **RTL** and press F5.", go: "panel.go.design", done: "simulated", run: "simulation", tools: "simulator", page: "simulation",
      more: "This records the digital signal as a waveform. The next step reads it from there.",
      stuck: "Look which view is marked: in the Analog view the same key runs SPICE." },
    { id: "mixed.bridge", say: "Press **RTL → SPICE** to hand the digital signal over.", go: "panel.go.design", page: "designSuite",
      more: "It writes the edges of the recorded signal as a voltage source for the circuit. The message says how many edges were taken.",
      stuck: "It is grey until the digital simulation has passed in this session. Did a design file change since then? Simulate again first." },
    { id: "mixed.spice", say: "Choose **Analog**, press F5 and look at the curve.", go: "panel.go.design", done: "spice", run: "analog_simulation", tools: "simulator", page: "analogWorkbench",
      more: "Compare the digital input with the output of the circuit. A slow filter turns the share of time at 1 into a voltage.",
      stuck: "The circuit run must be at least as long as the recorded signal: look at the end time in **Analysis settings**." },
    { id: "mixed.signal", say: "Open **Design suite**. It can hand over any recorded signal.", go: "tools.suite", done: "suite", page: "designSuite",
      more: "The part is called **Recorded digital → analog handoff**: you choose the signal and name the node of the circuit. A right click on a signal in its waveform leads to the same dialog.",
      stuck: "It stands in the part **Tools & workflow**, under the other engineering actions." },
    { id: "mixed.limits", say: "Open GUIDE.md and read what this project does not prove.", go: "panel.go.explorer", done: "guideFile", page: "examples",
      more: "The guide of a sample ends with its limits. Read them before you use a number from it.",
      stuck: "GUIDE.md lies beside README.md in the project folder." },
  ]),

  lesson({
    id: "nodes", title: "Another process node", about: "The same work on GF180MCU or IHP SG13G2.", group: "Analog and layout", samples: ["gf180-node", "ihp-node"],
    concept: "A process node is one factory process with its own transistors, cells and rules. The RTL stays the same. Cells, voltages, timing files and device names change, so a circuit has to be adapted and checked again.",
    question: "Which lines of the project name the process, and which results must be made again when you change it?",
    answer: "The lines called pdk: one for the chip build, one for the circuit simulation. Make the build, the circuit runs and the layout checks again. The RTL simulation does not depend on the process.",
    caution: "A result from one process says nothing about another. Area and speed of two nodes are comparable only with the same constraints.",
    references: [REF.gf180, REF.librelane],
  }, "asic", [
    { id: "nodes.project", say: "Create a project from an example made for another node.", go: "file.examples", done: "otherNode", project: "none", page: "pdks",
      more: "The samples named in this lesson hold a counter and an inverter for their node. Most other samples use SKY130.",
      stuck: "Open projects count too: the window reads which process the project names. Changing only that name breaks the circuit part." },
    { id: "nodes.installed", say: "Open **Process nodes**. **All details** shows whether its files are there.", go: "tools.nodes", done: "nodes", project: "none", page: "pdks",
      more: "Each node has its own download. The list says what each one can do here: cells, circuit models, rule checks.",
      stuck: "Not installed? Then simulate only. The digital simulation needs no process files." },
    { id: "nodes.settings", say: "Open **Project settings**. It names the process of the build.", go: "project.settings", done: "projectSettings", page: "buildSettings",
      more: "The field is called pdk. The digital build and the circuit simulation each have their own one.",
      stuck: "It stands in the sections **Digital ASIC build** and **Analog simulation**. Close the dialog without saving." },
    { id: "nodes.simulate", say: "Choose **RTL** and press F5.", go: "panel.go.design", done: "simulated", run: "simulation", tools: "simulator", page: "simulation",
      more: "RTL does not know the process yet, so this run is the same for every node.",
      stuck: "If the project has no **RTL** button, its only view is chosen already." },
    { id: "nodes.spice", say: "Choose **Analog** and press F5: an inverter with this node's transistors.", go: "panel.go.design", done: "spice", run: "analog_simulation", project: "analog", tools: "simulator", page: "pdks",
      more: "Transistor models and the supply voltage come from the node. That is why a circuit cannot simply be moved.",
      stuck: "A missing model file means that this node is not installed. **Run output** names the file." },
    { id: "nodes.build", say: "Press **Build ASIC** in the top bar and let it run.", go: "stage.build", done: "built", run: "asic_flow", tools: "builder", page: "pdks",
      more: "The same counter now gets cells of this node. It can take longer or shorter than with SKY130.",
      stuck: "Without the process files the build stops at the start and says so." },
    { id: "nodes.checks", say: "Read in **Build acceptance** which checks this node has.", go: "view.flow-open", page: "pdks",
      more: "The open rule files of the nodes differ. A check that does not exist for a node is named as not done, never as passed.",
      stuck: "It appears in the ASIC flow panel after a full build." },
  ]),

  lesson({
    id: "film", title: "Thin film: process, device, coupon", about: "From process values to a drawing for a talk with a lab.", group: "Micro and nano", samples: ["microfabrication-process"], inside: "microfabrication",
    concept: "A process profile links geometry to materials, mask assignments and rule provenance. A lab must approve the actual process; teaching values are not equipment capabilities.",
    question: "Which width and spacing rules are checked, where do their values come from, and why can an exported package still need review?",
    answer: "The smallest track width and the smallest gap. Their values come from the rules in tab 01, each with its source or only assumed. A lab must still look: assumed values prove nothing, and only these rules are checked.",
    caution: "Only implemented rules are checked, and fabricationApproved=false stays in every package. Export may succeed with failing checks; it is not lab permission, a MEMS process simulation or a mask-writer recipe.",
    references: [REF.drc],
  }, "project", [
    { id: "film.process", say: "Open **Microfabrication process** and read how sure each value is.", go: "tools.microfabrication", done: "microfabrication", page: "microfabrication",
      more: "Every value is unknown, assumed or confirmed. Look for one that is assumed. Confirmed needs a source: a document or a person of the lab.",
      stuck: "If it offers **Create exploratory profile**, do it: the profile is made of example values, and none of them is confirmed." },
    { id: "film.device", say: "In tab 02 change **Track width** and **Device revision**, then **Save device**.", page: "microfabrication",
      more: "The device is a resistor drawn as a winding track. Its width, length and film decide the resistance you can expect.",
      stuck: "**02 · Device & mask review** is grey while process values are unsaved. A changed device needs a new revision, so that an older package still fits its own." },
    { id: "film.rules", say: "Make **Track gap** very small and read **Geometry checks**.", page: "microfabrication",
      more: "A rule without a value cannot pass: it says unknown. That is right, not an error. Set a good gap again afterwards.",
      stuck: "The answer comes a moment after you type. Values that are not numbers are refused at the field." },
    { id: "film.coupon", say: "In **03 · Test coupon array**, read the preview, then press **Save coupon**.", done: "couponSaved", project: "micro", page: "coupons",
      more: "A coupon repeats the device with several widths on one piece. Measuring all of them shows how far the process is from the drawing.",
      stuck: "The tab is closed until the changes in 02 are saved. The button is grey when the saved coupon is the same." },
    { id: "film.export", say: "Press **Export review package** and wait for the answer.", done: "packaged", run: "microfabrication", project: "micro", tools: "runtime", page: "coupons",
      more: "It writes the drawing, the checks and a table for measured values into a run of this project.",
      stuck: "The drawing is written by KLayout, which belongs to the chip tools. Without them: skip." },
    { id: "film.results", say: "Close the dialog and open **Results**.", go: "tools.results", done: "outputs", page: "microfabrication",
      more: "Look for two files of the run: the .gds file is the drawing, review.json says what was checked and what is unknown. Both are for a talk with a lab.",
      stuck: "Choose the newest run in **Results**. It is no permission to make anything." },
  ]),

  lesson({
    id: "mnt", title: "Micro and nano workbench", about: "Process steps, calculators, materials and a run card.", group: "Micro and nano", samples: ["optical-filter", "pressure-sensor", "nanowire-sensor", "microfabrication-process"], inside: "microfabrication",
    concept: "Small devices are made layer by layer: put a film on, print a pattern, remove a part. The workbench draws the cross-section after each step and calculates with formulas it names, so you can check them by hand.",
    question: "Which step of your process made the structure you wanted, and which number in it is only assumed?",
    answer: "Go through the steps with **Next step**: the picture changes at the step that made it, often an etch after a mask. Assumed is every number that no document or person of your lab has confirmed.",
    caution: "The drawing is simplified and the formulas have limits, which are written beside them. Nothing here is a recipe or a permission to use a machine.",
    references: [REF.gds, REF.drc],
  }, "project", [
    { id: "mnt.start", say: "Open **Microfabrication process** and choose **04 · MNT workbench**.", go: "tools.microfabrication", page: "mnt",
      more: "Its sections follow the work: projects, process, design, materials, masks, make. You can use each one alone.",
      stuck: "Is tab 04 grey? Save or discard the changes in 01 or 02 first. A project without a process offers **Start with this process**." },
    { id: "mnt.section", say: "In Process, press **Bare wafer**, then **Next step** several times.", page: "mntCourse",
      more: "Watch the cross-section: each press adds one step, film, mask or etch. Films are drawn thicker than they are, or you could not see them.",
      stuck: "The picture opens at the last step, so **Next step** is grey there. Nothing to see? Choose another side in **Show**: some steps work on the back." },
    { id: "mnt.change", say: "Open **Edit the process as text**, change one thickness, **Draw without saving**.", page: "mntCourse",
      more: "So you can try a process without losing the saved one. **Save as a new revision** keeps it, and the old one stays readable.",
      stuck: "A message names the place when a value is not valid. **Discard changes** takes the saved process back." },
    { id: "mnt.calculate", say: "In Design, press one **Example** button, then **Calculate**.", page: "mnt",
      more: "Start with **Film resistor: sheet resistance and resistance** and its aluminium example. Other examples may answer with a note: it says which limit of the formula was passed.",
      stuck: "A missing number stops the calculation and is named. Nothing is filled in silently." },
    { id: "mnt.known", say: "Press **Check known answers** and compare with the textbook values.", page: "mnt",
      more: "Every calculator carries cases with a published answer. The check computes them again on your PC.",
      stuck: "If one line does not agree, do not use that calculator, and report it." },
    { id: "mnt.material", say: "In Materials, find silicon dioxide and read its source.", page: "mnt",
      more: "Each value names where it comes from. **Adopt as assumed** writes it into your process, marked as assumed until your lab confirms it.",
      stuck: "Thin films differ from the block of the same material. Use the list to estimate, and measure your own film." },
    { id: "mnt.card", say: "In Make, press **New run card from the process**.", page: "mntCourse",
      more: "The card lists the steps with space for what you really did: times, settings, names. **Print** gives you a paper copy.",
      stuck: "It needs a saved process. It is a list to write on, not a permission to use a machine." },
  ]),

  lesson({
    id: "share", title: "Keep, share, get help", about: "ZIP files, support files, the AI helper and problem lists.", group: "Finish and share", samples: ["counter", "rc-transient"],
    concept: "A reproducible design package preserves inputs, configuration, tool identity and results. With these four another person can repeat your work, and you can repeat it next year.",
    question: "Which files of your project would another person need to get the same result, and which are only your own copies?",
    answer: "The project file, the sources, the tests, the constraints and the guide: **Share project** ticks them for you. Finished runs are your own copies. The other person makes them again with the same tools.",
    caution: "NanoMuck sends nothing by itself. Every file you make here stays on this PC until you send it.",
    references: [REF.course],
  }, "project", [
    { id: "share.list", say: "Open **Share project** and read which files go in.", go: "file.share", done: "suite", page: "designSuite",
      more: "The list ticks what the project names: sources, tests, constraints and guides. Finished runs stay out.",
      stuck: "A warning names a needed file that would be missing. A file that only a script opens is not noticed: look at the other files too." },
    { id: "share.zip", say: "Tick that you read the list, then press **Create the ZIP**.", go: "file.share", page: "designSuite",
      more: "The file is written into the project folder. Sending it to somebody is your own step.",
      stuck: "The button is grey until the box is ticked. Passwords and licence files do not belong into a ZIP." },
    { id: "share.open", say: "Look at **Open a shared project (ZIP)**.", go: "file.import-bundle", done: "bundleImport", project: "none", page: "projects",
      more: "A project from somebody else can contain programs. Opening it runs nothing; before the first run NanoMuck asks you once whether you trust it.",
      stuck: "It is in the main menu under File. Close it with Escape." },
    { id: "share.support", say: "Open **Diagnostics bundle**, press **Preview what would be saved** and read.", go: "tools.diagnostics-bundle", project: "none", page: "troubleshootingAll",
      more: "This is the file for a problem report. It leaves out your names and design files; the preview shows each line before anything is saved.",
      stuck: "It is saved on this PC and sent nowhere. Read it before you give it to anybody." },
    { id: "share.ai", say: "In **Design suite**, open **AI assistant** and read what is sent.", go: "tools.suite", page: "designSuite",
      more: "It is optional and needs your own provider. It can suggest a change; you see the difference and decide.",
      stuck: "Nothing is sent until you choose files and press the button. Never send a design that is not yours to show." },
    { id: "share.help", say: "Open **Troubleshooting** and read its first part.", go: "help.troubleshooting", done: "troubleshootingPage", project: "none", page: "troubleshootingAll",
      more: "It is sorted by what you see in the window. Look for a message you have seen before. Most entries need one change.",
      stuck: "Not there? Make a diagnostics bundle, and write down what you pressed last." },
  ]),

  lesson({
    id: "chip", title: "From a finished design to a hand-in", about: "Target, details, build, findings and export.", group: "Finish and share", samples: ["ttihp-counter", "ttihp-uart", "ttihp-mcu"],
    concept: "A reproducible design package preserves inputs, configuration, tool identity and results. Submission acceptance additionally depends on the actual manufacturing target, its rules and its dates.",
    question: "List one verification result you have, one missing check and the source of the target's acceptance rules.",
    answer: "For example: the simulation passed, nobody has measured the finished chip, and the rules come from the page of the shuttle. **Build acceptance** shows what passed. **Chip project guide** shows what is missing.",
    caution: "This journey is an IDE learning benchmark, not fabrication certification. Pads, power, reliability and shuttle acceptance require target-specific evidence.",
    references: [REF.tinyTapeout, REF.gf180, REF.course],
  }, "target", [
    { id: "chip.guide", say: "Open **Chip project guide** and read the seven stages.", go: "tools.guide", done: "chipGuide", project: "asic", page: "firstChip",
      more: "It shows what is done, what is missing, and a button that leads to the right place.",
      stuck: "It needs a project with an ASIC section. Create the sample named in this lesson." },
    { id: "chip.target", say: "Open your target, fill in **Datasheet (info.yaml)**, press **Save details**.", go: "tools.guide", done: "targetSaved", page: "tinyTapeout",
      more: "The shuttle prints these details: who made it, what it does, what each pin is for. Without an author Problems shows a reminder, and the export refuses.",
      stuck: "No target? Create a sample made for one. The guide leads to the target with a button." },
    { id: "chip.simulate", say: "Press F5 until the guide marks this stage as done.", go: "stage.simulate", done: "simulated", run: "simulation", tools: "simulator", page: "firstChip",
      more: "The bench should use the design through the same pins as the board later.",
      stuck: "Out of date means that a file changed after the run: run it again." },
    { id: "chip.build", say: "Press the build button in the top bar and let it run.", go: "stage.build", done: "built", run: "asic_flow", tools: "builder", page: "tinyTapeout",
      more: "A tile takes some minutes, a whole chip can take hours. You may close this lesson; the build goes on.",
      stuck: "The first error in Problems is the one to read. A design that is too large for its tile fails in placement." },
    { id: "chip.findings", say: "Repair every finding, or press **Accept with reason…** and write why.", go: "view.problems", done: "buildClean", page: "workspace",
      more: "This is a written decision of a person. It stays in the report with its reason and does not repair anything.",
      stuck: "A broken design rule or a wrong connection cannot be accepted. Repair it and build again." },
    { id: "chip.export", say: "In your target, press **Export repository**.", go: "tools.guide", page: "tinyTapeout",
      more: "It writes the files in the form the shuttle expects into a folder on this PC. It sends nothing.",
      stuck: "It is allowed only for the newest accepted build of the saved files. Did a file change since? Build again." },
    { id: "chip.stage", say: "Open **Chip project guide** again: which stage comes next?", go: "tools.guide", done: "chipGuide", project: "asic", page: "firstChip",
      more: "After an export it names the checks of the exported files.",
      stuck: "If it still names the build, a file changed since the build: build and export again." },
    { id: "chip.checks", say: "Open your target and press **Run repository checks**.", go: "tools.guide", page: "tinyTapeout",
      more: "They check the exported files with the rules of the version that this app knows. Rules of a shuttle can change: read its page before you hand in.",
      stuck: "They need the exported folder, and the first time an internet connection. Handing in is your own step." },
    { id: "chip.after", say: "Read in **Build your first chip** what this path does not cover.", go: "help.first-chip", done: "firstChipPage", project: "none", page: "firstChip",
      more: "Checks that passed are evidence for a review. They are not a promise that the chip works.",
      stuck: "It is in the main menu under Help." },
  ]),
];

export const lessonOf = (id: string): TourLesson | undefined => LESSONS.find(item => item.id === id);
export const stepOf = (lesson: TourLesson, id: string): TourStep | undefined => lesson.steps.find(item => item.id === id);

/**
 * The commands "Show me" may run: they open or bring to the front, and change nothing. A run, a save or a program of the chip tools
 * is never among them, so a person who presses the button without reading loses nothing.
 */
export const SAFE_GO: readonly string[] = [
  "palette.open", "ide.settings", "project.settings", "file.examples", "file.share", "file.import", "file.import-bundle", "edit.find-files",
  "panel.go.explorer", "panel.go.design", "panel.go.results", "panel.go.simulation", "panel.go.inference",
  "stage.write", "stage.simulate", "stage.build", "view.overview", "view.runs", "view.problems", "view.flow-open", "view.design-health",
  "run.steps", "run.experiments",
  "tools.readiness", "tools.runtime", "tools.nodes", "tools.hierarchy", "tools.characterization", "tools.results", "tools.run-review", "tools.suite",
  "tools.microfabrication", "tools.diagnostics-bundle", "tools.guide",
  "help.shortcuts", "help.tools", "help.first-run", "help.first-chip", "help.troubleshooting", "help.about",
];

// ------------------------------------------------------------------------------------------------- samples

export interface Sample { id: string; name: string; offered: boolean }
/** The name of a sample and whether New project offers it in this version. templates.ts is the list. */
export function sampleOf(id: string): Sample {
  const listed = PROJECT_EXAMPLES.find(example => example.id === id)?.name;
  return { id, name: listed ?? id, offered: listed !== undefined };
}
/**
 * The samples of a lesson as the window names them. One without a name is an example that New project does not offer (it is in the
 * source only): nobody can choose it there, so it is left out.
 */
export const samplesOf = (lesson: TourLesson): Sample[] => lesson.samples.map(sampleOf).filter(sample => sample.name !== sample.id);
