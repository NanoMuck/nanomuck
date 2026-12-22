import { describe, expect, it } from "vitest";
import { COMMANDS, PANELS, SHORTCUTS } from "../ide/commands";
import { DOC_PAGES } from "../ide/docs";
import { countWords, MAX_LINE_WORDS } from "../ide/prose";
import { STAGES } from "../ide/stages";
import { PROJECT_EXAMPLES } from "../templates";
import { GROUPS, LESSONS, SAFE_GO, sampleOf, samplesOf, stepOf, lessonOf, type TourStep } from "./ideLessons";
import { CHECKS, PROJECT_NEEDS, type CheckName } from "./tourFacts";

const sources = import.meta.glob(["../**/*.{ts,tsx}", "!../**/*.test.{ts,tsx}", "../../../daemon/nanomuckd/mnt/calculators.py", "../../../daemon/nanomuckd/adapters/waveform_checks.py"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
/** A source file by its path below app/src; "daemon/…" for the two texts that come from the service. */
const read = (path: string) => {
  const found = sources[path.startsWith("daemon/") ? `../../../${path}` : path.startsWith("learning/") ? `./${path.slice(9)}` : `../${path}`];
  if (found === undefined) throw new Error(`No source file ${path}`);
  return found;
};
const STEPS = LESSONS.flatMap(lesson => lesson.steps.map(step => ({ lesson, step })));
const textsOf = (step: TourStep) => [step.say, step.more, step.stuck];
const plain = (text: string) => text.replace(/\*\*/g, "");
const named = (text: string) => [...text.matchAll(/\*\*([^*]+)\*\*/g)].map(match => match[1]);

/**
 * The names in the lessons that are not the title of a command, a panel or a stage: the files that show them on screen, with the piece of
 * source that does it. A button that gets another label fails here, and not in front of a beginner.
 */
const WHERE: Record<string, [file: string, source: string][]> = {
  "Create new project": [["components/StartCard.tsx", "<b>Create new project</b>"]],
  "Find an action": [["components/TopBar.tsx", 'aria-label="Find an action"']],
  "Main menu": [["components/TopBar.tsx", 'label="Main menu"']],
  "More runs": [["components/TopBar.tsx", 'label="More runs"']],
  "Save settings": [["components/SettingsDialog.tsx", 'label: "Save settings"']],
  "Read more": [["ui/Popover.tsx", 'docsLabel = "Read more"']],
  "Updates": [["components/UpdateSettings.tsx", "<legend>Updates</legend>"]],
  "Review plan": [["components/RuntimeSetupPanel.tsx", ">Review plan</button>"]],
  "Bare wafer": [["components/mnt/MntWorkbench.tsx", '"Bare wafer"']],
  "Edit the process as text": [["components/mnt/MntWorkbench.tsx", "<summary>Edit the process as text</summary>"]],
  "About NanoMuck": [["components/HelpDialog.tsx", '"About NanoMuck"']],
  "Create project": [["App.tsx", ">Create project</button>"]],
  "Edit Markdown": [["App.tsx", '"Edit Markdown"']],
  "Search": [["components/FindInFiles.tsx", '"Search"']],
  "Move to project trash": [["components/FileTree.tsx", '"Move to project trash"']],
  "Journey": [["components/Dashboard.tsx", "<h2>Journey</h2>"]],
  "Refresh": [["components/Dashboard.tsx", ">Refresh</"], ["components/DesignHierarchyPanel.tsx", ">Refresh</"]],
  "Current": [["components/ProblemsDock.tsx", ">Current <"]],
  "History": [["components/ProblemsDock.tsx", ">History {"]],
  "No runs yet.": [["components/ProblemsDock.tsx", 'title="No runs yet."']],
  "Clear filters": [["components/ProblemsDock.tsx", ">Clear filters</button>"], ["components/ResultsBrowser.tsx", ">Clear filters</button>"]],
  "vs previous": [["components/ProblemsDock.tsx", ">vs previous</button>"]],
  "Accept with reason…": [["components/ProblemsDock.tsx", ">Accept with reason…</button>"]],
  "Check again": [["components/ReadinessPanel.tsx", ">Check again</button>"]],
  "Transparent installation plan": [["components/RuntimeSetupPanel.tsx", "<summary>Transparent installation plan</summary>"]],
  "Diagnostics bundle": [["components/DiagnosticsPanel.tsx", ">Diagnostics bundle</h3>"]],
  "Preview what would be saved": [["components/DiagnosticsPanel.tsx", '"Preview what would be saved"']],
  "Technical command and log": [["components/RunOutputPanel.tsx", "<summary>Technical command and log</summary>"]],
  "Open failing check": [["ide/nextStep.ts", 'label: "Open failing check"']],
  "Digital checks": [["components/CharacterizationPanel.tsx", 'label: "Digital checks"']],
  "Set up in Project settings": [["components/CharacterizationPanel.tsx", ">Set up in Project settings</button>"]],
  "Run lint": [["components/CharacterizationPanel.tsx", 'action: "Run lint"']],
  "Run formal checks": [["components/CharacterizationPanel.tsx", 'action: "Run formal checks"']],
  "Run review": [["components/CharacterizationPanel.tsx", 'action: "Run review"']],
  "Clock / reset review": [["ide/runName.ts", 'cdc: "Clock / reset review"']],
  "Run Monte Carlo": [["components/CharacterizationPanel.tsx", 'action: "Run Monte Carlo"']],
  "Check portability": [["components/RtlHandoffPanel.tsx", ">Check portability</button>"]],
  "Digital ASIC build": [["components/ProjectSettingsPanel.tsx", '["Digital ASIC build"']],
  "Analog simulation": [["components/ProjectSettingsPanel.tsx", '["Analog simulation"']],
  "Add another part": [["components/ProjectSettingsPanel.tsx", "<summary>Add another part <"]],
  "Configure Digital ASIC build": [["components/ProjectSettingsPanel.tsx", ">Configure {title}</button>"]],
  "Inspect steps": [["components/FlowPanel.tsx", "Inspect steps</button>"]],
  "Build acceptance": [["components/FlowPanel.tsx", 'aria-label="Build acceptance"']],
  "Open evidence": [["components/ProblemsDock.tsx", ">Open evidence</button>"]],
  "Layout": [["components/Dashboard.tsx", ">Layout</button>"], ["App.tsx", ">Layout</button>"], ["components/LayoutEditor.tsx", "Layout</button>"]],
  "RTL": [["App.tsx", ">RTL</button>"]],
  "Analog": [["App.tsx", ">Analog</button>"]],
  "RTL → SPICE": [["App.tsx", ">RTL → SPICE</button>"]],
  "C transient": [["App.tsx", "/> C transient</button>"]],
  "Fit": [["components/GdsViewer.tsx", '" Fit"']],
  "All": [["components/GdsViewer.tsx", ">All</button>"]],
  "Metals only": [["components/GdsViewer.tsx", ">Metals only</button>"]],
  "Open KLayout": [["components/GdsViewer.tsx", '" Open KLayout"']],
  "Search results": [["components/ResultsBrowser.tsx", 'aria-label="Search results"']],
  "Split →": [["components/ResultsBrowser.tsx", ">Split →</button>"]],
  "Review run": [["components/RunReview.tsx", 'aria-label="Review run"']],
  "Export findings CSV": [["components/RunReviewExport.tsx", ">Export findings CSV</button>"]],
  "Compare builds": [["components/RunCompare.tsx", 'title="Compare builds"']],
  "Current design": [["components/DesignHealthPanel.tsx", ">Current design</button>"]],
  "Refresh evidence": [["components/DesignHealthPanel.tsx", ">Refresh evidence</button>"]],
  "Analysis settings": [["components/AnalogWorkbench.tsx", "<b>Analysis settings</b>"]],
  "Open schematic in Xschem": [["components/AnalogWorkbench.tsx", ">Open schematic in Xschem</button>"]],
  "AC frequency response": [["components/AnalogWorkbench.tsx", ">AC frequency response</option>"]],
  "Transient": [["components/AnalogWorkbench.tsx", ">Transient</option>"]],
  "Not checked": [["daemon/nanomuckd/adapters/waveform_checks.py", "] Not checked: "]],
  "Save analysis settings": [["components/AnalogWorkbench.tsx", ">Save analysis settings</button>"]],
  "Discard changes": [["components/AnalogWorkbench.tsx", ">Discard changes</button>"], ["components/InferenceLab.tsx", ">Discard changes</button>"], ["components/mnt/MntWorkbench.tsx", ">Discard changes</button>"]],
  "Source": [["components/SchematicViewer.tsx", "> Source</button>"], ["components/LayoutEditor.tsx", "/>Source</button>"]],
  "-3 dB bandwidth": [["wave/ui/strings.ts", 'bandwidth: "-3 dB bandwidth"']],
  "Not reached in this sweep": [["wave/ui/strings.ts", '"Not reached in this sweep"']],
  "Rectangle": [["components/LayoutEditor.tsx", "/>Rectangle</button>"]],
  "Open in native Magic": [["App.tsx", 'Open in native {activePath.endsWith(".mag") ? "Magic"']],
  "Stop session": [["components/EmbeddedToolViewer.tsx", '"Stop session"']],
  "Recorded digital → analog handoff": [["components/SuiteAdvanced.tsx", "<h3>Recorded digital → analog handoff</h3>"]],
  "Tools & workflow": [["components/DesignSuitePanel.tsx", '"Tools & workflow"']],
  "AI assistant": [["components/DesignSuitePanel.tsx", '"AI assistant"']],
  "Create the ZIP": [["components/SharePanel.tsx", ">Create the ZIP</button>"]],
  "Measure": [["wave/ui/strings.ts", 'menu: "Measure", title: "Measure"']],
  "Preset": [["components/InferenceLab.tsx", ">Preset</label>"]],
  "Apply to project": [["components/InferenceLab.tsx", ">Apply to project</button>"]],
  "Run steps 1 to 3": [["components/InferenceLab.tsx", '"Run steps 1 to 3"']],
  "Bit-exact against the Python reference": [["components/InferenceLab.tsx", "<h4>Bit-exact against the Python reference</h4>"]],
  "Cycles: predicted against measured": [["components/InferenceLab.tsx", "<h4>Cycles: predicted against measured</h4>"]],
  "What is verified, what is an estimate, what was not performed": [["components/InferenceLab.tsx", "<h4>What is verified, what is an estimate, what was not performed</h4>"]],
  "Create exploratory profile": [["components/MicrofabricationPanel.tsx", ">Create exploratory profile</button>"]],
  "02 · Device & mask review": [["components/MicrofabricationPanel.tsx", ">02 · Device & mask review</button>"]],
  "03 · Test coupon array": [["components/MicrofabricationPanel.tsx", ">03 · Test coupon array</button>"]],
  "04 · MNT workbench": [["components/MicrofabricationPanel.tsx", ">04 · MNT workbench</button>"]],
  "Track width": [["components/MicrofabricationDesigner.tsx", '"Track width"']],
  "Track gap": [["components/MicrofabricationDesigner.tsx", '"Track gap"']],
  "Save device": [["components/MicrofabricationDesigner.tsx", ">Save device</button>"]],
  "Device revision": [["components/MicrofabricationDesigner.tsx", "<label>Device revision<"]],
  "Geometry checks": [["components/MicrofabricationDesigner.tsx", "<h3>Geometry checks <"]],
  "Save coupon": [["components/CouponDesigner.tsx", ">Save coupon</button>"]],
  "Export review package": [["components/CouponDesigner.tsx", ">Export review package</button>"]],
  "Start with this process": [["components/mnt/MntWorkbench.tsx", ">Start with this process</button>"]],
  "Next step": [["components/mnt/MntWorkbench.tsx", ">Next step</button>"]],
  "Which one do I take?": [["components/ProcessNodesPanel.tsx", "<h3>Which one do I take?</h3>"]],
  "All details": [["components/ProcessNodesPanel.tsx", "<summary>All details and"]],
  "Show": [["components/mnt/MntWorkbench.tsx", '<label>Show <select aria-label="Part of the wafer"']],
  "Draw without saving": [["components/mnt/MntWorkbench.tsx", ">Draw without saving</button>"]],
  "Save as a new revision": [["components/mnt/MntWorkbench.tsx", ">Save as a new revision</button>"]],
  "Example": [["components/mnt/CalculatorSection.tsx", ">Example: {"]],
  "Calculate": [["components/mnt/CalculatorSection.tsx", ">Calculate</button>"]],
  "Check known answers": [["components/mnt/CalculatorSection.tsx", ">Check known answers</button>"]],
  "Film resistor: sheet resistance and resistance": [["daemon/nanomuckd/mnt/calculators.py", 'title="Film resistor: sheet resistance and resistance"']],
  "Adopt as assumed": [["components/mnt/MaterialsSection.tsx", ">Adopt as assumed</button>"]],
  "New run card from the process": [["components/mnt/RunSection.tsx", ">New run card from the process</button>"]],
  "Print": [["components/mnt/RunSection.tsx", ">Print</button>"]],
  "Datasheet (info.yaml)": [["components/TinyTapeoutPanel.tsx", "<strong>Datasheet (info.yaml)</strong>"]],
  "Save details": [["components/TinyTapeoutPanel.tsx", ">Save details</button>"]],
  "Export repository": [["components/TinyTapeoutPanel.tsx", ">Export repository</button>"]],
  "Run repository checks": [["components/TinyTapeoutPanel.tsx", '"Run repository checks"']],
};

const commandNames = new Set(COMMANDS.flatMap(command => typeof command.title === "string" ? [command.title] : [])
  .flatMap(title => [title, title.replace(/…$/, ""), title.replace(/ \([^)]*\)…?$/, "")]));
const otherNames = new Set<string>([...PANELS.map(panel => panel.title), ...STAGES.map(stage => stage.label)]);

describe("the lessons name what is on screen", () => {
  it("every name in bold is a command, a panel, a stage, or stands in the source of the file that shows it", () => {
    const wrong: string[] = [];
    for (const { step } of STEPS) for (const text of textsOf(step)) for (const name of named(text)) {
      if (commandNames.has(name) || otherNames.has(name)) continue;
      const places = WHERE[name];
      if (!places) wrong.push(`${step.id}: "${name}" is named nowhere`);
      else for (const [file, source] of places) if (!read(file).includes(source)) wrong.push(`${step.id}: "${name}" is not in ${file} as ${source}`);
    }
    expect(wrong).toEqual([]);
  });
  it("the table above has no name that no lesson uses", () => {
    const used = new Set(STEPS.flatMap(({ step }) => textsOf(step).flatMap(named)));
    expect(Object.keys(WHERE).filter(name => !used.has(name))).toEqual([]);
  });
  it("names the key that always makes a panel small again: a viewer may keep Escape for itself", () => {
    const step = lessonOf("panels")!.steps.find(one => one.id === "panels.expand")!;
    expect(step.say).toBe("Press Alt+M to enlarge a panel, then Alt+M again.");
    expect(step.more).toMatch(/Escape/);
  });
  it("the answers name only what is on screen too, are short, and answer a question that the lesson can answer", () => {
    for (const lesson of LESSONS) {
      for (const name of named(lesson.answer)) if (!commandNames.has(name) && !otherNames.has(name)) {
        expect(WHERE, lesson.id).toHaveProperty([name]);
        for (const [file, source] of WHERE[name]) expect(read(file), `${lesson.id}: ${name}`).toContain(source);
      }
      expect(lesson.answer.split("**").length % 2, lesson.id).toBe(1);
      expect(countWords(plain(lesson.answer)), lesson.answer).toBeLessThanOrEqual(40);
      expect(countWords(plain(lesson.answer)), lesson.answer).toBeGreaterThan(20);
      expect(lesson.answer, lesson.id).not.toMatch(/\u2014|\b(guarantee|approved|certified|always works)/i);
    }
    const files = lessonOf("project")!;
    expect(files.question).toMatch(/trash/);
    expect(`${files.question} ${files.answer}`).not.toMatch(/NAND|\.hdl/);
  });
  it("bold marks are complete", () => {
    for (const { step } of STEPS) for (const text of textsOf(step)) expect(text.split("**").length % 2, `${step.id}: ${text}`).toBe(1);
  });
  it("every key is one the window, the editor, the waveform viewer or the panel header really uses", () => {
    const keys = new Set([...SHORTCUTS.map(shortcut => shortcut.keys),
      "Ctrl+Z", // the text editor's own undo
      "Alt+M", // Expand: the workspace's own key (its command names it, checked below)
    ]);
    expect(COMMANDS.find(command => command.id === "panel.expand")?.shortcut).toBe("Alt+M");
    for (const { step } of STEPS) for (const text of textsOf(step)) {
      for (const [key] of text.matchAll(/(?:Ctrl|Alt)\+(?:Shift\+)?[^\s.,:;)]+|\bF\d{1,2}\b/g)) expect(keys, `${step.id}: ${key}`).toContain(key);
    }
    // The viewer's keys, for both kinds of waveform: F fits, C sets the second cursor, K measures, ? lists the keys.
    const keymap = read("wave/state/keymap.ts");
    for (const row of ['"time.fit": [{ key: "f" }', '"analog.fit": [{ key: "f" }', '"cursor.second": [{ key: "c" }', '"analog.second": [{ key: "c" }', '"view.measure": [{ key: "k" }', '"analog.measure": [{ key: "k" }', '"view.shortcuts": [{ key: "?" }']) expect(keymap, row).toContain(row);
  });
});

describe("the shape of a lesson", () => {
  it("has names of its own, a group, and every text a person needs", () => {
    const ids = [...LESSONS.map(lesson => lesson.id), ...STEPS.map(({ step }) => step.id)];
    expect(new Set(ids).size).toBe(ids.length);
    for (const lesson of LESSONS) {
      expect(GROUPS, lesson.id).toContain(lesson.group);
      expect(lesson.steps.length, lesson.id).toBeGreaterThan(4);
      for (const text of [lesson.concept, lesson.caution]) expect(text.length, lesson.id).toBeGreaterThan(30);
      expect(lesson.question, lesson.id).toMatch(/[?.]$/);
      expect(lesson.references.length, lesson.id).toBeGreaterThan(0);
      for (const reference of lesson.references) expect(reference.url, lesson.id).toMatch(/^https:\/\//);
      for (const step of lesson.steps) expect(step.id.startsWith(`${lesson.id}.`), step.id).toBe(true);
    }
    // The list is drawn group by group: lessons of one group stand together, in the order of GROUPS.
    const order = LESSONS.map(lesson => GROUPS.indexOf(lesson.group));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });
  it("keeps the short lines short: 12 words for the strip, 40 behind a button", () => {
    for (const lesson of LESSONS) {
      expect(countWords(lesson.about), lesson.about).toBeLessThanOrEqual(MAX_LINE_WORDS);
      expect(countWords(lesson.title), lesson.title).toBeLessThanOrEqual(7);
    }
    for (const { step } of STEPS) {
      expect(countWords(plain(step.say)), step.say).toBeLessThanOrEqual(MAX_LINE_WORDS);
      for (const text of [step.more, step.stuck]) { expect(countWords(plain(text)), text).toBeLessThanOrEqual(40); expect(text.length, step.id).toBeGreaterThan(20); }
    }
  });
  it("promises nothing: no word of approval, and the two cautions of the old tour stay word for word", () => {
    for (const { step } of STEPS) for (const text of textsOf(step)) expect(text, step.id).not.toMatch(/\b(guarantee|approved|certified|LTS|always works)/i);
    expect(lessonOf("film")!.caution).toContain("fabricationApproved=false");
    expect(lessonOf("chip")!.caution).toContain("not fabrication certification");
  });
  it("a step that is done when a place opens asks for no more than to open it and read", () => {
    // These checks see a box, a panel, a page or a file that is open, and nothing that a person does in it: the rest belongs behind "About this step".
    const OPENED: CheckName[] = ["palette", "shortcuts", "toolGuide", "about", "find", "readiness", "diagnostics", "nodes", "settings", "projectSettings", "hierarchy", "handoff", "bundleImport",
      "microfabrication", "chipGuide", "steps", "experiments", "firstRunPage", "firstChipPage", "troubleshootingPage", "overview", "results", "outputs", "review", "problems", "runOutput",
      "characterization", "designHealth", "flow", "suite", "terminal", "inference", "testbench", "drawing", "magFile", "curve", "layoutOutput", "magic", "evidence"].filter(name => name in CHECKS) as CheckName[];
    const asks = STEPS.filter(({ step }) => step.done && OPENED.includes(step.done) && /\b(find|look for|search for|type|choose|click)\b|(,|and) (then )?press\b|, then\b/i.test(plain(step.say).replace("Find in files", "")));
    expect(asks.map(({ step }) => `${step.id}: ${step.say}`)).toEqual([]);
    // What the window cannot see at all, the person says.
    for (const id of ["setup.runtime", "share.support", "mnt.start"]) expect(STEPS.find(({ step }) => step.id === id)!.step.done, id).toBeUndefined();
  });
  it("names only checks, needs and help pages that exist, and a run step knows its run", () => {
    for (const { step } of STEPS) {
      if (step.done) expect(CHECKS, step.id).toHaveProperty(step.done);
      if (step.project) expect(PROJECT_NEEDS, step.id).toHaveProperty(step.project);
      if (step.page) expect(DOC_PAGES, step.id).toHaveProperty(step.page);
      // A step that waits for a run says which one (to show "The run is going" and "The run failed") and what it needs.
      if (step.run) { expect(step.done, step.id).toBeTruthy(); expect(step.tools, step.id).toBeTruthy(); }
    }
    const used = new Set(STEPS.flatMap(({ step }) => step.done ? [step.done] : []));
    expect(Object.keys(CHECKS).filter(name => !used.has(name as keyof typeof CHECKS))).toEqual([]);
  });
});

describe("Show me", () => {
  it("runs only commands that open something, and each of them is in the palette's list", () => {
    for (const { step } of STEPS) if (step.go) expect(SAFE_GO, step.id).toContain(step.go);
    for (const id of SAFE_GO) expect(COMMANDS.some(command => command.id === id), id).toBe(true);
    expect(SAFE_GO.filter(id => !STEPS.some(({ step }) => step.go === id))).toEqual([]);
  });
  it("never starts a run, saves, or starts a program", () => {
    const never = /^(run\.(primary|asic|simulate|build|block)|file\.(save|trash|restore|new-file|new-folder|rename)|tools\.(sdc|xschem|magic|klayout|openroad|layout|native)|terminal\.|view\.gates|layout\.reset)/;
    expect(SAFE_GO.filter(id => never.test(id))).toEqual([]);
  });
});

describe("the samples", () => {
  const OFFERED = PROJECT_EXAMPLES.map(example => example.id).filter(id => id !== "empty");
  it("every sample of New project belongs to a lesson", () => {
    const used = new Set(LESSONS.flatMap(lesson => lesson.samples));
    expect(OFFERED).toHaveLength(20);
    expect(OFFERED.filter(id => !used.has(id))).toEqual([]);
  });
  it("a lesson with samples has at least one that this version offers", () => {
    for (const lesson of LESSONS) if (lesson.samples.length) expect(samplesOf(lesson).some(sample => sample.offered), lesson.id).toBe(true);
  });
  it("a template that was dropped from the offer is not shown at all", () => {
    expect(samplesOf({ ...LESSONS[0], samples: ["counter", "no-such-sample"] })).toEqual([{ id: "counter", name: "Counter Lab", offered: true }]);
  });
  it("offered means: in templates.ts, and the create card writes no sample beside that list", () => {
    for (const { id, name } of PROJECT_EXAMPLES) expect(sampleOf(id)).toEqual({ id, name, offered: true });
    expect(sampleOf("no-such-sample")).toEqual({ id: "no-such-sample", name: "no-such-sample", offered: false });
    const card = read("components/StartCard.tsx");
    expect(card).toContain("SAMPLES = PROJECT_EXAMPLES.filter");
    expect([...card.matchAll(/<input\b[^>]*value=[^ ]*/g)].map(match => match[0])).toEqual(['<input type="radio" name="example" value={example.id}']);
  });
  it("a lesson or a step that does not exist is undefined, not an error", () => {
    expect(lessonOf("nothing")).toBeUndefined();
    expect(stepOf(LESSONS[0], "nothing")).toBeUndefined();
  });
});
