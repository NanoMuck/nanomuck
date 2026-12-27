import { LAYOUT_RUNS, type LayoutRun } from "./layoutRuns";
import type { Problem } from "../types";
/**
 * The command registry (docs/UI_DESIGN_V2.md sections 1 and 2; phase 2.1).
 *
 * One place for every open, close and run command. The menu button, the stage bar, the split primary button, the command palette and the
 * keyboard shortcuts hold no behaviour of their own: they list command ids from here and call `executeCommand`. This module is plain
 * TypeScript with no React in it. `App` supplies a `CommandState` (a snapshot of what is true now) and a `CommandContext` (the verbs
 * that change it); the tests drive the same two objects with fakes.
 *
 * Opening a panel is `openPanel`: it mounts that one panel and activates its tab in its home region. It never closes, hides or
 * resizes another panel (the old openers did: running a simulation closed the Run output it had just opened, opening a file closed
 * the Overview). Closing is `closePanel`, and a command that closes things on purpose says so in its title (Focus editor).
 */
import { openDoc } from "./docs";
import type { CheckCardId } from "./checkWish";
import { TIMING_STEP, type NextStep } from "./nextStep";
import { ZOOM_STEPS, type Density } from "./preferences";
import { STAGES, type StageId } from "./stages";
import { PALETTE_LABELS, type PaletteName, type ThemeName } from "./theme";
import { wishWires } from "./wiresWish";

/** The four regions of layout A (section 1). */
export type Region = "left" | "centre" | "right" | "bottom";

/** What a panel needs before it can be opened; the reason is what menus and the palette show when it cannot. */
export type PanelNeed = "none" | "project" | "file" | "asic" | "design" | "embedded";

export interface PanelMeta { readonly id: string; readonly title: string; readonly home: Region; readonly needs: PanelNeed }

/**
 * Every panel of the workspace with its one home region. The table of section 1 names Explorer (left), Overview, Pipeline, ASIC
 * settings and Results (right), Problems, Run output and Terminal (bottom), and the documents (centre). The rest follow section 6,
 * "Tiles that stop being peers": Setup readiness and Diagnostics are one panel, Setup and health, and Run review is a view of
 * Results (both right); the tools opened on demand are documents (centre), as are Compare (Split right) and Cross-probe (a viewer toggle).
 * Today's dock still places tiles by `TileProps.side`; step 2.2 replaces `side` and `group` by `region` read from here.
 */
export const PANELS = [
  { id: "explorer", title: "Explorer", home: "left", needs: "project" },
  { id: "design", title: "Editor", home: "centre", needs: "file" },
  { id: "overview", title: "Project overview", home: "right", needs: "project" },
  { id: "results", title: "Results", home: "right", needs: "project" },
  { id: "problems", title: "Problems & run history", home: "bottom", needs: "project" },
  { id: "simulation", title: "Run output", home: "bottom", needs: "project" },
  { id: "terminal", title: "Terminal", home: "bottom", needs: "project" },
  { id: "flow", title: "ASIC flow", home: "right", needs: "asic" },
  { id: "pipeline", title: "RTL to GDS pipeline", home: "right", needs: "asic" },
  { id: "inference", title: "Quantised inference lab", home: "centre", needs: "design" },
  { id: "setup", title: "Setup and health", home: "right", needs: "project" },
  { id: "suite", title: "Design suite", home: "centre", needs: "project" },
  { id: "characterization", title: "Characterization & signoff", home: "centre", needs: "project" },
  { id: "design-health", title: "Improve design", home: "centre", needs: "project" },
  { id: "learning", title: "Learn: first gates from NAND", home: "centre", needs: "none" },
  { id: "native", title: "Native tool", home: "centre", needs: "embedded" },
] as const satisfies readonly PanelMeta[];
export type PanelId = (typeof PANELS)[number]["id"];

/** A saved output (waveform, layout, report) is a document tab with this id prefix; its home is the centre. */
export const OUTPUT_PANEL_PREFIX = "output:";
export const outputPanelId = (key: string) => `${OUTPUT_PANEL_PREFIX}${key}`;
export function panelMeta(id: PanelId): PanelMeta { return PANELS.find(panel => panel.id === id)!; }
export function homeOf(id: string): Region {
  if (id.startsWith(OUTPUT_PANEL_PREFIX)) return "centre";
  return (PANELS as readonly PanelMeta[]).find(panel => panel.id === id)?.home ?? "centre";
}

/** `true` when a command can run, otherwise the reason it cannot (shown as the tooltip and by `executeCommand`). */
export type Enabled = true | string;
export type Domain = "digital" | "analog" | "layout";

/** A snapshot of what is true now. `enabled`, titles and the surfaces read this and nothing else. */
export interface CommandState {
  project: boolean;
  /** A file is open in the editor. */
  file: boolean;
  /** A project is open: the workspace of panels is on screen. */
  workspace: boolean;
  dirty: boolean;
  busy: boolean;
  /** The service connection dropped and is being retried. */
  reconnecting?: boolean;
  domain: Domain;
  /** The project defines a digital, analog or layout bench. */
  hasBench: boolean;
  /** The layout has a test circuit for the simulations with its wires. */
  postLayout?: boolean;
  /** The project has several digital tests, which run one after the other; one of them has failed and not run again since. */
  tests?: boolean; failedTests?: boolean;
  /** It has at least one digital test: another one can stand beside it. */
  hasTest?: boolean;
  /** The simulator of the current domain is not known to be missing: only a definite "not ready" blocks, never a question still open or failed. */
  benchTool: boolean;
  asic: boolean;
  /** False when the chip flow has no step for the times before the layout. */
  timing?: boolean;
  design: boolean;
  chip: boolean;
  sdc: boolean;
  blocks: readonly string[];
  flowJob: "none" | "asic" | "other";
  /** The text editor is mounted. */
  editor: boolean;
  /** Whether the open file can be formatted, else why not (editor/editorKeys.ts). */
  format?: Enabled;
  /** A drawing with its own Undo is on the screen: the layout view or the drawing editor. */
  drawing?: boolean;
  /** An output (waveform, report) is the active document. */
  outputActive: boolean;
  nativeVisible: boolean;
  trashed: boolean;
  /** The projects that were open last, without the open one, newest first. */
  recent?: readonly { path: string; name: string; folder: string }[];
  selection: string;
  expanded: boolean;
  /** The strip's Cross-probe toggle of the viewer documents is on. */
  crossProbe: boolean;
  embedded: boolean;
  /** The stage (a layout preset) the project is in. */
  stage: StageId;
  theme: ThemeName;
  palette: PaletteName;
  density: Density;
  /** The interface zoom in percent, and whether this window can change it (the desktop app can; a browser has its own zoom). */
  zoom: number;
  canZoom: boolean;
  open: Readonly<Record<PanelId, boolean>>;
}

export const REASON = {
  project: "Open a project first.",
  file: "Open a file first.",
  asic: "This project has no chip build yet. Set it up in Project settings, part Digital ASIC build.",
  design: "This project has no digital design.",
  embedded: "No native tool session is running.",
  terminal: "Open a project to start a terminal.",
  bench: "This project defines no simulation, analog or layout bench.",
  tool: "The simulator for this project is not ready.",
  timing: "This chip flow has no timing check before the layout.",
  busy: "Another action is still running.",
  editor: "Open a text file in the editor first.",
  dirty: "No unsaved changes.",
  output: "Open an output first to compare it beside the design",
  selection: "No signal is selected.",
  steps: "Build the ASIC first; there are no run steps yet.",
  trash: "Nothing was moved to the trash in this session. Project trash… lists older files.",
  sdc: "This project already has timing constraints.",
  zoom: "Zoom works in the desktop app. In a browser, use the browser zoom.",
} as const;
/** Why there is no chip build: without Verilog there is nothing to build, and with it the settings are the way. */
const noChipBuild = (state: CommandState): string => !state.project ? REASON.project : state.design ? REASON.asic : REASON.design;

export function panelAvailable(panel: PanelMeta, state: CommandState): Enabled {
  switch (panel.needs) {
    case "none": return true;
    case "project": return state.project || REASON.project;
    case "file": return state.file || REASON.file;
    case "asic": return state.asic || noChipBuild(state);
    case "design": return state.design || (state.project ? REASON.design : REASON.project);
    case "embedded": return state.embedded || REASON.embedded;
  }
}

/** What the workspace offers the registry for panels. Each call touches the one panel it names. */
export interface PanelHost {
  isOpen(id: PanelId): boolean;
  /** Open, and not behind another tab, in a closed side or under an enlarged panel. A host that cannot tell leaves it out. */
  isShown?(id: PanelId): boolean;
  /** Sets the panel's own flag (and loads what it shows). Never touches another panel. */
  mount(id: PanelId): void;
  unmount(id: PanelId): void;
  /** Brings the tab to the front of its group, in the home region; the dock decides where the group is. */
  activate(id: string, home: Region): void;
}
export function openPanel(host: PanelHost, id: PanelId): void { host.mount(id); host.activate(id, homeOf(id)); }
export function closePanel(host: PanelHost, id: PanelId): void { host.unmount(id); }
/** Closes the panel only when it is on screen: a panel behind another tab comes to the front. */
export function togglePanel(host: PanelHost, id: PanelId): void { if (host.isOpen(id) && host.isShown?.(id) !== false) closePanel(host, id); else openPanel(host, id); }

export type DialogId =
  | "palette" | "ide-settings" | "updates" | "find" | "hierarchy" | "chip" | "tiny-tapeout" | "wafer-space" | "microfabrication"
  | "process-nodes" | "chip-guide" | "tool-guide" | "shortcuts" | "about" | "handoff" | "bundle-import" | "trash" | "learn" | "learn-nand" | "learn-step" | "signal-to-analog";
export type EmbeddedTool = "xschem" | "magic" | "klayout" | "openroad";
export type TerminalPlace = "root" | "file-folder" | "latest-run";
export type FileOperation = "add-files" | "new-file" | "new-folder" | "rename" | "trash";
export type WindowAction = "expand" | "close" | "close-others" | "pop-out" | "reset";
/** The data a "go there" action carries (a dashboard row, a Problems row): which run, step, file and line. */
export interface CommandArgs { job?: string; step?: string | null; file?: string | null; line?: number | null; check?: string | null; source?: Problem["source"]; layoutRun?: LayoutRun; /** Only the open findings of `job`. */ open?: boolean; /** The check starts too, and is not only shown. */ start?: boolean; /** A part of the project settings. */ section?: string }

/** The verbs `App` implements. A command is a short sequence of these; none of them is a panel's private state. */
export interface CommandContext {
  panels: PanelHost;
  /** A project of the list of recent ones, and back to the start page. */
  openRecent(path: string): void;
  closeProject(): void;
  openDialog(dialog: DialogId): void;
  notify(message: string): void;
  /** The start page: a new project of one's own, or (`examples`) the list of examples. */
  newProject(examples?: boolean): void;
  openProject(): void;
  save(): void;
  fileOperation(operation: FileOperation, target: "root" | "open-file"): void;
  restoreTrashed(): void;
  /** Reads the project folder now, for a person who does not want to wait. */
  refreshFiles(): void;
  editorAction(handler: string): void;
  openSource(file: string, line: number): void;
  primaryRun(): void;
  /** `engine`: the second simulator, for one run; the project keeps its own. */
  simulate(engine?: "iverilog"): void;
  /** The tests of the project that have failed, one after the other. */
  runFailedTests(): void;
  /** The window of one test: a new one, or one that the project has. */
  addTest(): void; editTest(): void;
  buildAsic(options?: { block?: string; toStep?: string }): void;
  inspectSteps(): void;
  inspectJob(job: string, step: string | null): void;
  locateDrc(job: string): void;
  openExperiments(): void;
  /** The Design suite on its share tab. */
  shareProject(): void;
  /** The Design suite on the page with the tool choice. */
  chooseTools(): void;
  createConstraints(): void;
  /** `file`: the file it opens; without it the one in front, when the tool can read it. */
  launchTool(tool: EmbeddedTool, file?: string): void;
  /** `section` can also be the name of one setting, such as asic.macros: its part opens, with the cursor in the field. */
  openProjectSettings(section?: string): void;
  /** Sends Characterization & signoff to one of its cards; `open` shows the timing paths at once. */
  showCheck(card: CheckCardId, open?: boolean): void;
  openRuntimeSetup(): void;
  openDiagnostics(section: "repair" | "bundle"): void;
  /** Setup and health on its setup view (the app, the service, the runtime, the tools, the PDK). */
  openSetup(): void;
  /** Results on one of its views: the saved outputs, or the review of one run. */
  showResults(view: "outputs" | "review"): void;
  openLatestGates(): void;
  openTerminal(place: TerminalPlace): void;
  /** Sets the Problems panel's tab and source filter and opens it. */
  /** `open`: only the open findings of this build, as many as the button said. */
  showDock(tab: "problems" | "runs", source?: Problem["source"], open?: { job?: string }): void;
  /** The report of one finding of a saved run, at the line the tool names; nothing runs. */
  openEvidence(job: string, check?: string): void;
  /** The run options: those of the RTL to GDS run for an ASIC project, else the project settings. */
  openRunOptions(): void;
  showResultsFor(job: string): void;
  openRunOutput(job: string): void;
  /** A failed run: the waveform at its failure time, else the given source line, else its output. */
  openFailure(job: string, file?: string, line?: number): void;
  /** Run output in the RTL view: what the simulator said. */
  showSimulationLog(): void;
  /** Tries the service connection again after it was given up. */
  retryConnection(): void;
  /** Asks again which tools are ready: a busy Linux may not have answered. */
  recheckTools(): void;
  showLayoutLab(run?: LayoutRun): void;
  showAnalogLab(): void;
  /** One of the three runs of a layout project. */
  runLayout(run: LayoutRun): void;
  cycleTheme(): void;
  setTheme(theme: ThemeName): void;
  setPalette(palette: PaletteName): void;
  setDensity(density: Density): void;
  /** One zoom step up (1) or down (-1), or back to 100% (0). */
  zoomBy(direction: -1 | 0 | 1): void;
  /** A stage is a layout preset: it sets only active tabs, sizes and collapsed regions of the workspace. */
  selectStage(stage: StageId): void;
  changeEditorFont(delta: 1 | -1): void;
  window(action: WindowAction): void;
  /** Forgets which output is the active document (the output tabs stay open). */
  clearActiveOutput(): void;
  /** Split right on the active output document: Compare is a second centre column, not a separate panel. */
  splitOutput(): void;
  /** The Cross-probe toggle of the viewer documents (the strip button); there is no cross-probe panel any more. */
  toggleCrossProbe(): void;
  clearSelection(): void;
  refreshOverview(): void;
}

export interface CommandRuntime { state: CommandState; context: CommandContext }
type EnabledFn = (state: CommandState, args?: CommandArgs) => Enabled;
type RunFn = (context: CommandContext, args?: CommandArgs) => void;

export interface CommandDescriptor {
  readonly id: string;
  readonly title: string | ((state: CommandState) => string);
  /** The palette group. */
  readonly group: string;
  readonly keywords: readonly string[];
  readonly shortcut?: string;
  /** False, also as the answer for a state: addressable by id (a dashboard action) but not listed in the palette. */
  readonly palette?: false | ((state: CommandState) => boolean);
  /** Other ids the same command answers to (the older dashboard action names). */
  readonly aliases?: readonly string[];
  /** One line the palette shows under the title (the descriptions the workflow menus carried). */
  readonly describe?: string | ((state: CommandState) => string);
  readonly enabled: EnabledFn;
  readonly run: RunFn;
}

const words = (text: string) => text.split(/\s+/).filter(Boolean);
const ok: EnabledFn = () => true;
/** The checks of an analog circuit: each command only leads to its card, which says what is missing and starts with its own button. */
const ANALOG_CHECKS: readonly { card: CheckCardId; id: string; title: string; words: string; describe: string }[] = [
  { card: "conditions", id: "tools.conditions", title: "Test hot, cold, slow, fast…", words: "corners temperature supply voltage pvt worst case limits analog", describe: "One circuit in every corner, temperature and supply; opens Characterization & signoff" },
  { card: "mc", id: "tools.monte-carlo", title: "Monte Carlo (random differences)…", words: "mismatch statistics variation samples spread sigma offset analog", describe: "One circuit many times with small random changes; opens Characterization & signoff" },
  { card: "cace", id: "tools.cace", title: "CACE characterization…", words: "datasheet data sheet parameters specification analog", describe: "Measures a circuit against its data sheet; opens Characterization & signoff" },
];
const needsProject: EnabledFn = state => state.project || REASON.project;
const needsAsic: EnabledFn = state => state.project && state.asic || noChipBuild(state);
const needsDesign: EnabledFn = state => !state.project ? REASON.project : state.design || REASON.design;
const needsDesignAndAsic: EnabledFn = state => !state.project ? REASON.project : !state.design ? REASON.design : state.asic || REASON.asic;
const needsWorkspace: EnabledFn = state => state.workspace || (state.project ? REASON.file : REASON.project);
const needsEditor: EnabledFn = state => state.editor && !state.outputActive && !state.nativeVisible || REASON.editor;
const needsFormatter: EnabledFn = state => { const editor = needsEditor(state); return editor === true ? state.format ?? true : editor; };
const needsSteps: EnabledFn = state => state.drawing && !state.outputActive && !state.nativeVisible || needsEditor(state);
const idle: EnabledFn = state => state.busy ? REASON.busy : true;

interface Extra { shortcut?: string; palette?: CommandDescriptor["palette"]; aliases?: readonly string[]; describe?: CommandDescriptor["describe"] }
function cmd(id: string, group: string, title: CommandDescriptor["title"], keywords: string, enabled: EnabledFn, run: RunFn, extra: Extra = {}): CommandDescriptor {
  return { id, group, title, keywords: words(keywords), enabled, run, ...extra };
}

export const EDIT_ACTIONS: readonly { title: string; handler: string; shortcut: string }[] = [
  { title: "Undo", handler: "undo", shortcut: "Ctrl+Z" }, { title: "Redo", handler: "redo", shortcut: "Ctrl+Y" },
  { title: "Find", handler: "actions.find", shortcut: "Ctrl+F" }, { title: "Replace", handler: "editor.action.startFindReplaceAction", shortcut: "Ctrl+H" },
  { title: "Go to line…", handler: "editor.action.gotoLine", shortcut: "Ctrl+G" }, { title: "Toggle comment", handler: "editor.action.commentLine", shortcut: "Ctrl+/" },
  { title: "Format document", handler: "editor.action.formatDocument", shortcut: "Shift+Alt+F" }, { title: "Select all", handler: "editor.action.selectAll", shortcut: "Ctrl+A" },
];

const PANEL_KEYWORDS: Record<PanelId, string> = {
  explorer: "files tree sources folder", design: "editor source code file", overview: "dashboard next step journey summary",
  results: "waveform outputs library reports history findings violations review", problems: "errors warnings runs history findings",
  simulation: "simulate log console testbench output", terminal: "shell console command line", flow: "asic build openlane librelane settings",
  pipeline: "rtl gds stages synthesis place route", inference: "quantised neural int8 lab", setup: "setup health readiness diagnostics runtime tools installed check repair",
  suite: "tools sharing portable ai bundle", characterization: "signoff measurements corners variation",
  "design-health": "blockers repair guidance improve", learning: "nand course beginner logic labs build a computer nand2tetris",
  native: "xschem magic klayout openroad embedded",
};

const panelCommands: CommandDescriptor[] = PANELS.flatMap((panel): CommandDescriptor[] => [
  cmd(`panel.go.${panel.id}`, "View", `Go to ${panel.title}`, `go open show focus ${PANEL_KEYWORDS[panel.id]}`, state => panelAvailable(panel, state), context => openPanel(context.panels, panel.id)),
  // View > Panels: a check per panel. An open panel can always be closed, even when it could not be opened now.
  cmd(`panel.toggle.${panel.id}`, "View", panel.title, `toggle ${PANEL_KEYWORDS[panel.id]}`, state => state.open[panel.id] ? true : panelAvailable(panel, state), context => togglePanel(context.panels, panel.id), { palette: false }),
]);
// Interleave so the palette lists "Go to" first, as it always has; the toggles are not listed.
const windowCommands: CommandDescriptor[] = [
  cmd("panel.expand", "View", "Expand panel, or restore it", "maximize fill restore full", needsWorkspace, context => context.window("expand"), { shortcut: "Alt+M" }),
  cmd("panel.close", "View", "Close panel", "hide tab", needsWorkspace, context => context.window("close")),
  cmd("panel.popout", "View", "Float panel inside the window", "pop out detach box undock", needsWorkspace, context => context.window("pop-out")),
  cmd("panel.close-others", "View", "Close the other panels", "tidy clean hide side panels tabs", needsWorkspace, context => context.window("close-others")),
  cmd("layout.reset", "View", "Reset this layout", "default arrangement panels", needsWorkspace, context => context.window("reset")),
];

/** The palette groups of the commands the workflow menus used to hold. */
const GROUP_LABEL = { design: "Design", verify: "Verify", implement: "Implement", inspect: "Inspect" } as const;

const workflowCommands: CommandDescriptor[] = [
  cmd("project.settings", GROUP_LABEL.design, "Project settings", "build parameters sources constraints configure", needsProject, (context, args) => args?.section ? context.openProjectSettings(args.section) : context.openProjectSettings(),
    { aliases: ["tools.settings"], describe: "Sources, constraints and build parameters" }),
  // Listed while it is the next thing to do: every command that needs a chip build says so in its reason.
  cmd("project.chip-build", GROUP_LABEL.design, "Set up the chip build…", "asic flow layout gds pads process clock librelane add", needsDesign, context => context.openProjectSettings("asic"),
    { palette: state => state.project && state.design && !state.asic, describe: "Choose the process and the clock in the project settings" }),
  cmd("tools.suite", GROUP_LABEL.design, "Design suite", "tools sharing portable ai runtime bindings", needsProject, context => context.chooseTools(),
    { describe: "Tool choices, runtime bindings and portable projects" }),
  cmd("tools.signal-to-analog", GROUP_LABEL.design, "Use a digital signal in an analog circuit…", "digital analog mixed pulse source pwl stimulus voltage spice", needsDesign, context => context.openDialog("signal-to-analog"),
    { describe: "A recorded signal becomes a voltage source" }),
  cmd("view.inference-open", GROUP_LABEL.design, "Quantised inference lab", "neural precision rounding lanes python reference", needsDesign, context => openPanel(context.panels, "inference"),
    { describe: "Tune precision, rounding and lanes, then check the RTL against its Python reference with recorded results" }),
  cmd("view.design-health", GROUP_LABEL.verify, "Improve design", "blockers repair guidance health", needsProject, context => { openPanel(context.panels, "design-health"); context.refreshOverview(); },
    { aliases: ["tools.design-health"], describe: "Review blockers and corrective guidance" }),
  cmd("tools.lint", GROUP_LABEL.verify, "Check the code for mistakes (lint)…", "rtl lint warnings verilog syntax typing errors", needsDesign, (context, args) => { if (args?.start) context.showCheck("lint", true); else context.showCheck("lint"); openPanel(context.panels, "characterization"); },
    { describe: "Opens Characterization & signoff; press Run lint under Digital checks" }),
  cmd("tools.characterization", GROUP_LABEL.verify, "Characterization & signoff", "measurements variation corners signoff evidence", needsProject, (context, args) => { if (args?.check) context.showCheck(args.check as CheckCardId); openPanel(context.panels, "characterization"); },
    { describe: "Measurements, variation and available signoff evidence" }),
  ...ANALOG_CHECKS.map(({ card, id, title, words, describe }) => cmd(id, GROUP_LABEL.verify, title, words, needsProject, context => { context.showCheck(card); openPanel(context.panels, "characterization"); }, { describe })),
  cmd("view.problems", GROUP_LABEL.verify, "Problems & run history", "errors warnings findings runs panel", needsProject, (context, args) => { if (args?.open) context.showDock("problems", undefined, { job: args.job }); else if (args?.source) context.showDock("problems", args.source); else context.showDock("problems"); },
    { shortcut: "Ctrl+Shift+M", describe: "Current findings and previous runs" }),
  cmd("view.flow-open", GROUP_LABEL.implement, "ASIC flow", "build openlane librelane physical implementation settings", needsAsic, context => openPanel(context.panels, "flow"),
    { describe: "Configure and inspect the physical implementation flow" }),
  cmd("view.pipeline-open", GROUP_LABEL.implement, "RTL to GDS pipeline", "stages synthesis placement routing gdsii gds build steps export chip file", needsAsic, context => openPanel(context.panels, "pipeline"),
    { describe: "Run RTL to GDSII and reopen what every stage did, with the layout it produced" }),
  cmd("tools.chip", GROUP_LABEL.implement, "Chip & pads", "pinout esd pads pad ring assembly interface pins floorplan", needsDesignAndAsic, context => context.openDialog("chip"),
    { describe: "Physical assembly and interface planning" }),
  cmd("tools.results", GROUP_LABEL.inspect, "Results library", "outputs waveform layout reports rerun history", needsProject, context => context.showResults("outputs"),
    { describe: "Reopen waveforms, layouts and reports without rerunning" }),
  cmd("tools.run-review", GROUP_LABEL.inspect, "Run review · violations & reports", "historical checks warnings metrics findings power area timing slack speed utilisation", needsProject, context => context.showResults("review"),
    { describe: "Browse recorded findings across completed build steps" }),
  cmd("tools.cross-probe", GROUP_LABEL.inspect, "Cross-probe", "signal net follow shared toggle", needsProject, context => context.toggleCrossProbe(),
    { describe: state => state.selection ? `Inspect selected signal: ${state.selection}` : "Follow a signal across supported views" }),
  cmd("view.split-output", GROUP_LABEL.inspect, "Split current output", "compare beside pin", state => !state.project ? REASON.project : state.outputActive || REASON.output, context => context.splitOutput(),
    { describe: state => state.outputActive ? "Keep this output beside the design" : REASON.output }),
  cmd("view.review-workspace", GROUP_LABEL.inspect, "Review workspace", "results problems together", needsProject, context => { openPanel(context.panels, "results"); context.showDock("problems"); },
    { describe: "Open results alongside the Problems dock" }),
  cmd("view.clear-selection", GROUP_LABEL.inspect, "Clear selection", "signal deselect", state => !state.project ? REASON.project : state.selection ? true : REASON.selection, context => context.clearSelection(),
    { describe: state => `Clear the selected signal: ${state.selection}` }),
];

/** The four stages: each selects a layout preset (the stage bar, View > Layout, the palette and Alt+1 to Alt+4 all call these). */
const stageCommands: CommandDescriptor[] = STAGES.map(stage => cmd(`stage.${stage.id}`, "Stage", stage.label, `${stage.id} stage preset layout panels arrangement workflow`, needsWorkspace, context => context.selectStage(stage.id), { shortcut: stage.shortcut, describe: stage.about }));

const THEME_ROWS = [["dark", "Dark theme"], ["soft", "Soft light theme"], ["light", "Light theme"], ["contrast", "High contrast theme"], ["system", "Match Windows theme"]] as const;
/** The colour families with the other words people look for them by. */
const PALETTE_ROWS: readonly (readonly [PaletteName, string])[] = [
  ["mint", "green default"], ["ocean", "blue"], ["violet", "purple lilac"], ["paper", "sepia brown beige warm"], ["rose", "pink red"], ["graphite", "grey gray neutral"], ["christmas", "xmas festive gold green"],
];
const palettesApply = (state: CommandState): Enabled => state.theme === "contrast" ? "High contrast has its own colours. Choose another theme first." : true;
const zoomBlocked = (state: CommandState, limit: number, side: string): Enabled => !state.canZoom ? REASON.zoom : state.zoom === limit ? `Already at the ${side} size (${state.zoom}%).` : true;
const appearanceCommands: CommandDescriptor[] = [
  ...THEME_ROWS.map(([name, title]) => cmd(`view.theme.${name}`, "View", title, "appearance colour color theme dark soft light contrast", ok, context => context.setTheme(name))),
  ...PALETTE_ROWS.map(([name, words]) => cmd(`view.colours.${name}`, "View", `${PALETTE_LABELS[name]} colours`, `${words} appearance colour color theme`, palettesApply, context => context.setPalette(name))),
  cmd("view.density.comfortable", "View", "Comfortable density", "spacing rows controls roomy", ok, context => context.setDensity("comfortable")),
  cmd("view.density.compact", "View", "Compact density", "spacing rows controls tight small", ok, context => context.setDensity("compact")),
  cmd("view.zoom-in", "View", "Zoom in", "bigger scale text interface", state => zoomBlocked(state, ZOOM_STEPS[ZOOM_STEPS.length - 1]!, "largest"), context => context.zoomBy(1), { shortcut: "Ctrl+=" }),
  cmd("view.zoom-out", "View", "Zoom out", "smaller scale text interface", state => zoomBlocked(state, ZOOM_STEPS[0]!, "smallest"), context => context.zoomBy(-1), { shortcut: "Ctrl+-" }),
  cmd("view.zoom-reset", "View", "Reset zoom", "scale 100 percent interface", state => !state.canZoom ? REASON.zoom : state.zoom === 100 ? "Already at 100%." : true, context => context.zoomBy(0), { shortcut: "Ctrl+0" }),
];

const fileCommands: CommandDescriptor[] = [
  cmd("file.open", "File", "Open project…", "load nanomuck sbproj existing", ok, context => context.openProject()),
  cmd("file.close-project", "File", "Close project", "leave start page back", needsProject, context => context.closeProject()),
  cmd("file.new-project", "File", "New project", "create empty own start", ok, context => context.newProject()),
  cmd("file.examples", "File", "Examples", "sample template lab demo finished design", ok, context => context.newProject(true)),
  cmd("file.save", "File", "Save file", "write store", state => state.dirty || REASON.dirty, context => context.save(), { shortcut: "Ctrl+S" }),
  cmd("file.add-files", "File", "Add files…", "create new import plus existing testbench verilog", needsProject, context => context.fileOperation("add-files", "root")),
  cmd("file.new-file", "File", "New file…", "create add", needsProject, context => context.fileOperation("new-file", "root")),
  cmd("file.new-folder", "File", "New folder…", "create add directory", needsProject, context => context.fileOperation("new-folder", "root")),
  cmd("file.rename", "File", "Rename / move the open file…", "move path", state => !state.project ? REASON.project : state.file || REASON.file, context => context.fileOperation("rename", "open-file")),
  cmd("file.trash", "File", "Move the open file to project trash", "delete remove", state => !state.project ? REASON.project : state.file || REASON.file, context => context.fileOperation("trash", "open-file")),
  cmd("file.restore", "File", "Restore last trashed item", "undelete recover", state => !state.project ? REASON.project : state.trashed || REASON.trash, context => context.restoreTrashed()),
  cmd("file.refresh", "File", "Refresh the file list", "reload rescan folder explorer", needsProject, context => context.refreshFiles()),
  cmd("file.trash-list", "File", "Project trash…", "undelete recover deleted removed bring back older", needsProject, context => context.openDialog("trash")),
  cmd("file.import", "File", "Import RTL / FPGA → ASIC…", "handoff fpga verilog existing design", ok, context => context.openDialog("handoff")),
  cmd("file.import-bundle", "File", "Open a shared project (ZIP)…", "import portable bundle colleague receive", ok, context => context.openDialog("bundle-import")),
  cmd("file.share", "File", "Share project…", "export portable zip bundle colleague send usb", needsProject, context => context.shareProject()),
];

const editCommands: CommandDescriptor[] = [
  ...EDIT_ACTIONS.map(action => cmd(`edit.${action.handler}`, "Edit", action.title, `editor text ${action.title.toLowerCase()}`, action.handler === "undo" || action.handler === "redo" ? needsSteps : action.handler === "editor.action.formatDocument" ? needsFormatter : needsEditor, context => context.editorAction(action.handler), { shortcut: action.shortcut })),
  cmd("edit.find-files", "Edit", "Find in files…", "search grep project", needsProject, context => context.openDialog("find"), { shortcut: "Ctrl+Shift+F" }),
];

const viewCommands: CommandDescriptor[] = [
  cmd("view.explorer", "View", "Toggle explorer", "files sources tree sidebar", ok, context => togglePanel(context.panels, "explorer"), { shortcut: "Ctrl+B" }),
  cmd("view.output", "View", "Toggle run output", "simulation log console", needsProject, context => togglePanel(context.panels, "simulation")),
  cmd("view.flow", "View", "Toggle ASIC flow panel", "build openlane settings", needsAsic, context => togglePanel(context.panels, "flow")),
  cmd("view.pipeline", "View", "Toggle RTL to GDS pipeline panel", "stages synthesis gdsii", needsAsic, context => togglePanel(context.panels, "pipeline")),
  cmd("view.inference", "View", "Toggle quantised inference lab panel", "neural int8", needsDesign, context => togglePanel(context.panels, "inference")),
  cmd("view.theme", "View", "Switch colour theme (dark → soft light → light → high contrast)", "appearance color colour dark soft light contrast mode night", ok, context => context.cycleTheme()),
  cmd("view.overview", "View", "Project overview (dashboard)", "summary next step journey", needsProject, context => openPanel(context.panels, "overview")),
  cmd("view.runs", "View", "Runs (all jobs of this project)", "history jobs compare", needsProject, context => context.showDock("runs")),
  cmd("view.font-up", "View", "Increase editor font size", "zoom bigger text", ok, context => context.changeEditorFont(1)),
  cmd("view.font-down", "View", "Decrease editor font size", "zoom smaller text", ok, context => context.changeEditorFont(-1)),
  cmd("view.gates", "View", "Latest gate schematic", "netlist synthesis gates yosys", needsAsic, context => context.openLatestGates()),
];

const ALL_TESTS = "Run all tests";
const runCommands: CommandDescriptor[] = [
  ...(["transient", "rc"] as const).map(run => cmd(LAYOUT_RUNS[run].command, "Run", LAYOUT_RUNS[run].name, `${LAYOUT_RUNS[run].tab} post-layout parasitic`,
    state => !state.project ? REASON.project : !state.postLayout ? "This project has no test circuit for the drawing." : state.busy ? REASON.busy : true, context => context.runLayout(run))),
  cmd("run.primary", "Run", state => state.domain === "layout" ? "Verify layout" : state.domain === "analog" ? "Run SPICE" : state.tests ? ALL_TESTS : "Simulate RTL", "simulate verify spice drc lvs testbench start play go",
    state => !state.project ? REASON.project : state.busy ? REASON.busy : state.benchTool || REASON.tool, context => context.primaryRun(), { shortcut: "F5" }),
  cmd("run.asic", "Run", "Build ASIC", "synthesis place route gds librelane openlane flow", state => !state.project || !state.asic ? noChipBuild(state) : state.busy ? REASON.busy : true, context => context.buildAsic()),
  // Seconds instead of a whole build: the gates are made and timed, and the build stops there.
  cmd("run.timing", "Run", "Check the timing before layout", "sta setup clock frequency mhz fast enough estimate synthesis", state => !state.project || !state.asic ? noChipBuild(state) : !state.design ? REASON.design : state.timing === false ? REASON.timing : state.busy ? REASON.busy : true,
    context => context.buildAsic({ toStep: TIMING_STEP })),
  cmd("tools.timing", GROUP_LABEL.verify, "Show the timing paths", "slowest critical path slack setup hold sta late", needsDesign, (context, args) => { if (args?.check === "max_slew" || args?.check === "max_cap") wishWires(); context.showCheck("timing", true); openPanel(context.panels, "characterization"); }),
  cmd("run.steps", "Run", "Inspect ASIC run steps…", "stages log tool step", (state, args) => args?.job ? true : state.flowJob === "asic" || REASON.steps,
    (context, args) => { if (args?.job) context.inspectJob(args.job, args.step ?? null); else context.inspectSteps(); }),
  cmd("run.experiments", "Run", "Build experiments…", "variants sweep compare settings", needsProject, context => context.openExperiments()),
  cmd("run.options", "Run", "Run options…", "simulate first stop after pipeline settings", needsProject, context => context.openRunOptions()),
];
const RECENT = 5;
const recentCommand = (item: { path: string; name: string; folder: string }, index: number): CommandDescriptor =>
  cmd(`file.recent.${index}`, "File", `Open ${item.name}, ${item.folder}`, "recent project last back switch", ok, context => context.openRecent(item.path));
const recentCommands = (state: CommandState) => (state.recent ?? []).slice(0, RECENT).map(recentCommand);
const blockCommand = (block: string): CommandDescriptor =>
  cmd(`run.block.${block}`, "Run", `Build block ${block}`, "macro harden hardened block", idle, context => context.buildAsic({ block }));

const toolCommands: CommandDescriptor[] = [
  cmd("tools.guide", "Tools", "Chip project guide (7 stages)…", "stages checklist wizard", needsProject, context => context.openDialog("chip-guide")),
  cmd("tools.nodes", "Tools", "Process nodes (PDKs)…", "pdk technology sky130 gf180 ihp sg13g2 sg13cmos5l asap7", ok, context => context.openDialog("process-nodes")),
  cmd("tools.sdc", "Tools", "Create timing constraints (SDC) from ports", "clock sdc constraints template frequency speed period",
    state => !state.project || !state.asic ? noChipBuild(state) : state.sdc || state.chip ? REASON.sdc : true, context => context.createConstraints()),
  cmd("tools.tinytapeout", "Tools", "Tiny Tapeout target (build, check, export)…", "shuttle tt precheck sky130 gf180 ihp submit hand in tape out tapeout fabricate manufacture", needsDesign, context => context.openDialog("tiny-tapeout")),
  // For a wafer.space chip the form there leads to the lists of that target.
  cmd("tools.blocks", "Tools", "Memory, SRAM, macro or finished block: place it…", "ram rams sram srams memory memories macro macros block blocks hard ip own layout lef gds place", needsAsic, context => context.openProjectSettings("asic.macros")),
  cmd("tools.hierarchy", "Tools", "Design hierarchy (instances, ports, connections, macros)…", "modules instances ports sram", needsDesign, context => context.openDialog("hierarchy"), { shortcut: "Ctrl+Shift+H" }),
  cmd("tools.waferspace", "Tools", "wafer.space target (slot, SRAMs, timing, precheck, GDS)…", "gf180 slot shuttle precheck submit hand in tape out tapeout fabricate manufacture", needsDesignAndAsic, context => context.openDialog("wafer-space")),
  cmd("ide.settings", "Tools", "IDE settings…", "preferences options theme font", ok, context => context.openDialog("ide-settings"), { shortcut: "Ctrl+," }),
  cmd("tools.runtime", "Tools", "Runtime setup…", "install wsl tools toolchain", ok, context => context.openRuntimeSetup()),
  cmd("tools.recheck", "Tools", "Ask the tools again", "slow busy linux not answering", needsProject, context => context.recheckTools()),
  cmd("tools.readiness", "Tools", "Setup readiness (app, service, runtime, tools, PDK)…", "check ready health", ok, context => context.openSetup()),
  cmd("tools.diagnostics", "Tools", "Diagnostics and repair (what is wrong, what is safe to fix)…", "repair fix problems", ok, context => context.openDiagnostics("repair")),
  cmd("tools.diagnostics-bundle", "Tools", "Diagnostics bundle for a bug report (redacted, saved locally)…", "report support zip", ok, context => context.openDiagnostics("bundle")),
  cmd("tools.updates", "Tools", "Updates (check for updates, choose how NanoMuck updates)…", "upgrade version release", ok, context => context.openDialog("updates")),
  cmd("tools.microfabrication", "Tools", "Microfabrication process (exploratory)…", "thin film resistor coupon lab mnt workbench cleanroom mems nano litho lithography etch masks calculators cantilever beam sensor nanowires electron e-beam ebeam coating anti reflection spin resist run cards materials", needsProject, context => context.openDialog("microfabrication")),
  ...(["xschem", "magic", "klayout", "openroad"] as const).map(name => cmd(`tools.${name}`, "Tools", `Open ${name} (embedded)`, "native gui viewer editor", needsProject, (context, args) => { if (args?.file) context.launchTool(name, args.file); else context.launchTool(name); })),
  cmd("tools.learning", "Tools", "Learn: first gates from NAND (6 labs)…", "course beginner logic labs build a computer nand2tetris", ok, context => context.openDialog("learn-nand")),
];

const terminalCommands: CommandDescriptor[] = [
  cmd("terminal.new", "Terminal", "New terminal", "shell console", state => state.project || REASON.terminal, context => context.openTerminal("root"), { shortcut: "Ctrl+Shift+`" }),
  cmd("terminal.toggle", "Terminal", "Toggle terminal panel", "shell console show hide", state => state.project || REASON.terminal, context => togglePanel(context.panels, "terminal"), { shortcut: "Ctrl+`" }),
  cmd("terminal.new-here", "Terminal", "New terminal in the open file's folder", "shell console cwd", state => !state.project ? REASON.terminal : state.file || REASON.file, context => context.openTerminal("file-folder")),
  cmd("terminal.new-run", "Terminal", "New terminal in the latest ASIC run", "shell console cwd run folder", state => !state.project ? REASON.terminal : state.flowJob !== "none" || REASON.steps, context => context.openTerminal("latest-run")),
];

const helpCommands: CommandDescriptor[] = [
  cmd("help.learn", "Help", "Learn the IDE", "tour lessons guided beginner start tutorial course how to", ok, context => context.openDialog("learn"),
    { describe: "Short lessons that show what each part of the window does" }),
  cmd("help.learn-step", "Help", "Go to the current lesson step", "tour lesson continue focus strip learn", ok, context => context.openDialog("learn-step")),
  cmd("help.first-run", "Help", "First run guide", "start setup install getting started documentation", ok, () => openDoc("firstRun")),
  cmd("help.first-chip", "Help", "Build your first chip", "start tiny tapeout guide documentation", ok, () => openDoc("firstChip")),
  cmd("help.mnt-course", "Help", "Course: micro and nano", "mnt cleanroom mems lessons learn documentation", ok, () => openDoc("mntCourse")),
  cmd("help.troubleshooting", "Help", "Troubleshooting", "error message problem fix documentation", ok, () => openDoc("troubleshootingAll")),
  cmd("help.tools", "Help", "Which tool when (what each tool is for, how, where)…", "guide tutorial what to use", ok, context => context.openDialog("tool-guide")),
  cmd("help.shortcuts", "Help", "Keyboard shortcuts", "keys hotkeys bindings", ok, context => context.openDialog("shortcuts")),
  cmd("help.about", "Help", "About NanoMuck & tool versions", "version build revision license licence credits", ok, context => context.openDialog("about")),
  cmd("palette.open", "Help", "Command palette", "find action search", ok, context => context.openDialog("palette"), { shortcut: "Ctrl+Shift+P", palette: false }),
];

/** "Go there" actions carried by the dashboard and the Problems rows (`runAction`). Not listed in the palette; same registry. */
const needsTest: EnabledFn = state => !state.project ? REASON.project : state.hasTest || "This project has no test yet. Press + in the Explorer and choose Testbench.";
const actionCommands: CommandDescriptor[] = [
  cmd("open.file", "Actions", "Open a source file at a line", "problem finding", needsProject, (context, args) => { if (args?.file) context.openSource(args.file, args.line ?? 1); }, { palette: false }),
  // In the Digital view Simulate RTL is run.primary; beside a circuit or a layout it is a run of its own.
  cmd("run.simulate", "Run", state => state.tests ? ALL_TESTS : "Simulate RTL (digital testbench)", "simulation verilog", state => !state.project ? REASON.project : idle(state), context => context.simulate(), { palette: state => state.domain !== "digital" && state.design }),
  cmd("run.failedTests", "Run", "Run failed tests again", "simulation testbench repeat red", state => !state.project ? REASON.project : !state.failedTests ? "No test has failed." : idle(state), context => context.runFailedTests(), { palette: state => state.tests === true }),
  cmd("run.addTest", "Run", "Add another test…", "testbench second more several simulation new", needsTest, context => context.addTest(), { palette: state => state.hasTest === true }),
  cmd("run.editTest", "Run", "Change the test…", "testbench rename remove delete files top simulator icarus several", needsTest, context => context.editTest(), { palette: state => state.hasTest === true }),
  cmd("run.simulate.icarus", "Run", "Simulate with Icarus Verilog", "second simulator iverilog compare rtl simulation testbench", state => !state.project ? REASON.project : idle(state), context => context.simulate("iverilog"), { palette: state => state.hasBench && state.design }),
  cmd("run.build", "Actions", "Build ASIC (dashboard action)", "dashboard", needsProject, context => context.buildAsic(), { palette: false }),
  cmd("drc.locations", "Actions", "Locate DRC findings", "dashboard", needsProject, (context, args) => { if (args?.job) context.locateDrc(args.job); }, { palette: false }),
  cmd("tools.layout", "Tools", "Layout checks and simulations of a drawing…", "drc lvs layout lab transient wires capacitance resistance parasitic", needsProject, (context, args) => context.showLayoutLab(args?.layoutRun)),
  cmd("tools.analog", "Actions", "Open the SPICE run", "dashboard", needsProject, context => context.showAnalogLab(), { palette: false }),
  cmd("tools.native", "Actions", "Show the native tool", "dashboard", needsProject, context => openPanel(context.panels, "native"), { palette: false }),
  cmd("run.outputs", "Actions", "Show a run's outputs in Results", "dashboard", needsProject, (context, args) => { if (args?.job) context.showResultsFor(args.job); }, { palette: false }),
  cmd("run.open", "Actions", "Open a run's waveform", "dashboard", needsProject, (context, args) => { if (args?.job) context.openRunOutput(args.job); }, { palette: false }),
  cmd("run.failure", "Actions", "Open a run's failing check", "failure waveform time source line", needsProject, (context, args) => { if (args?.job) context.openFailure(args.job, args.file ?? undefined, args.line ?? undefined); }, { palette: false }),
  cmd("service.retry", "Actions", "Retry the service connection", "reconnect offline daemon", state => !state.reconnecting || "Reconnecting to the NanoMuck service…", context => context.retryConnection(), { palette: false }),
  cmd("run.log", "Actions", "Open what the RTL simulator said", "dashboard", needsProject, context => context.showSimulationLog(), { palette: false }),
  cmd("run.evidence", "Actions", "Open a run's evidence", "report failure line", needsProject, (context, args) => { if (args?.job) context.openEvidence(args.job, args.check ?? undefined); }, { palette: false }),
];

/** Every command, in the order the palette lists them. Per-block builds are added by `commandList`. */
export const COMMANDS: readonly CommandDescriptor[] = [
  ...panelCommands.filter(command => command.id.startsWith("panel.go.")), ...windowCommands, ...stageCommands, ...workflowCommands,
  ...fileCommands, ...editCommands, ...viewCommands, ...appearanceCommands, ...runCommands, ...toolCommands, ...terminalCommands, ...helpCommands, ...actionCommands,
  ...panelCommands.filter(command => command.id.startsWith("panel.toggle.")),
];

export function commandList(state: CommandState): CommandDescriptor[] {
  return COMMANDS.flatMap(command => command.id === "run.asic" ? [command, ...state.blocks.map(blockCommand)] : command.id === "file.open" ? [command, ...recentCommands(state)] : [command]);
}
export function findCommand(id: string, state: CommandState): CommandDescriptor | undefined {
  if (id.startsWith("run.block.")) { const block = id.slice("run.block.".length); return state.blocks.includes(block) ? blockCommand(block) : undefined; }
  if (id.startsWith("file.recent.")) return recentCommands(state).find(command => command.id === id);
  return COMMANDS.find(command => command.id === id || command.aliases?.includes(id));
}
export const commandTitle = (command: CommandDescriptor, state: CommandState) => typeof command.title === "function" ? command.title(state) : command.title;

/** Runs a command if it is enabled; otherwise returns the reason and changes nothing. */
export function executeCommand(id: string, runtime: CommandRuntime, args?: CommandArgs): Enabled {
  const command = findCommand(id, runtime.state);
  if (!command) return `Unknown command: ${id}`;
  const reason = command.enabled(runtime.state, args);
  if (reason !== true) return reason;
  command.run(runtime.context, args);
  return true;
}

/** The shape the command palette lists (`IdeCommand` in components/CommandPalette). */
export interface PaletteEntry {
  id: string; label: string; group: string; shortcut?: string; keywords: readonly string[];
  /** The one line under the title. */
  description?: string;
  enabled: boolean; reason?: string; run: () => void;
}
export function paletteEntries(runtime: CommandRuntime): PaletteEntry[] {
  return commandList(runtime.state).filter(command => typeof command.palette === "function" ? command.palette(runtime.state) : command.palette !== false).map(command => {
    const reason = command.enabled(runtime.state);
    const description = typeof command.describe === "function" ? command.describe(runtime.state) : command.describe;
    return { id: command.id, label: commandTitle(command, runtime.state), group: command.group, shortcut: command.shortcut, keywords: command.keywords, ...(description ? { description } : {}),
      enabled: reason === true, reason: reason === true ? undefined : reason, run: () => { const outcome = executeCommand(command.id, runtime); if (outcome !== true) runtime.context.notify(outcome); } };
  });
}

// ---- The surfaces: they name commands; they do not decide what a command does ----------------------------------------------------

/** One node of the menu button's tree (and of the split primary's menu): a submenu, a row for a command, a heading or a separator. */
export type AppMenuNode =
  | { kind: "submenu"; id: string; label: string; items: AppMenuNode[] }
  | { kind: "item"; id: string; command: string; label: string; shortcut?: string; reason: Enabled; checked?: boolean }
  | { kind: "heading"; id: string; label: string }
  | { kind: "separator"; id: string };

const row = (state: CommandState, command: string, label?: string, checked?: boolean): AppMenuNode => {
  const found = findCommand(command, state)!;
  return { kind: "item", id: `menu-${command}`, command: found.id, label: label ?? commandTitle(found, state), ...(found.shortcut ? { shortcut: found.shortcut } : {}), reason: found.enabled(state), ...(checked === undefined ? {} : { checked }) };
};
const heading = (id: string, label: string): AppMenuNode => ({ kind: "heading", id: `menu-${id}`, label });
const separator = (id: string): AppMenuNode => ({ kind: "separator", id: `menu-${id}` });

/** The rows of the menu's submenus by command; null is a line between two groups. */
const FILE_ROWS = ["file.new-project", "file.examples", "file.open", null, "file.save", "file.add-files", "file.new-file", "file.new-folder", "file.rename", "file.restore", null, "file.import", "file.import-bundle", "file.share", "file.close-project"];
const EDIT_ROWS = [...EDIT_ACTIONS.map(action => `edit.${action.handler}`), "edit.find-files"];
const TERMINAL_ROWS = ["terminal.new", "terminal.toggle", "terminal.new-here", "terminal.new-run"];
const TOOL_ROWS = ["tools.guide", "tools.chip", "tools.tinytapeout", "tools.waferspace", "tools.microfabrication", null, "tools.suite", "tools.nodes", "tools.sdc", "tools.hierarchy", null, "tools.runtime", "tools.updates"];
/** The runs of this project, also for a project that offers another next step: the menu names them always. */
const RUN_ROWS = ["run.primary", "run.timing", "run.asic", null, "view.runs", "run.steps", "run.experiments", "run.options"];
/** Only for a project with several tests. With one test the search has them. */
const TEST_ROWS = [null, "run.addTest", "run.editTest"];

/**
 * The menu button: File, Edit, Run, Tools and Terminal, then View (Panels, Layout, Theme, Colours, Density, Zoom), then Help. Layout lists the four
 * stages with a check on the current one, as the kit sheet draws it. Every row is a command of this registry, so it is also found with
 * the search; the menu holds what people look for in a menu, not all commands. A row that cannot run is disabled and says why.
 */
export function appMenu(state: CommandState): AppMenuNode[] {
  const panels = PANELS.map((panel): AppMenuNode => {
    const open = state.open[panel.id];
    return { kind: "item", id: `menu-panel-${panel.id}`, command: `panel.toggle.${panel.id}`, label: panel.title, reason: open ? true : panelAvailable(panel, state), checked: open };
  });
  const submenu = (label: string, commands: readonly (string | null)[]): AppMenuNode =>
    ({ kind: "submenu", id: `menu-${label.toLowerCase()}`, label, items: commands.map((command, index) => command === null ? separator(`${label.toLowerCase()}-${index}`) : row(state, command)) });
  const recent = (state.recent ?? []).slice(0, RECENT).map((item, index) => row(state, `file.recent.${index}`, `${item.name}, ${item.folder}`));
  const file = submenu("File", FILE_ROWS) as Extract<AppMenuNode, { kind: "submenu" }>;
  if (recent.length) file.items.splice(3, 0, { kind: "submenu", id: "menu-recent", label: "Recent projects", items: recent });
  return [
    file, submenu("Edit", EDIT_ROWS), submenu("Run", state.tests ? [...RUN_ROWS, ...TEST_ROWS] : RUN_ROWS), submenu("Tools", TOOL_ROWS), submenu("Terminal", TERMINAL_ROWS),
    separator("view-top"), heading("view", "View"),
    { kind: "submenu", id: "menu-panels", label: "Panels", items: panels },
    heading("layout", "Layout"),
    ...STAGES.map(stage => row(state, `stage.${stage.id}`, undefined, state.stage === stage.id)),
    row(state, "panel.expand", state.expanded ? "Restore panel size" : "Expand panel"),
    row(state, "layout.reset"), row(state, "view.gates"),
    heading("theme", "Theme"),
    row(state, "view.theme.dark", "Dark", state.theme === "dark"), row(state, "view.theme.soft", "Soft light", state.theme === "soft"), row(state, "view.theme.light", "Light", state.theme === "light"),
    row(state, "view.theme.contrast", "High contrast", state.theme === "contrast"), row(state, "view.theme.system", "Match Windows", state.theme === "system"),
    { kind: "submenu", id: "menu-colours", label: "Colours", items: PALETTE_ROWS.map(([name]) => row(state, `view.colours.${name}`, PALETTE_LABELS[name], state.palette === name)) },
    heading("density", "Density"),
    row(state, "view.density.comfortable", "Comfortable", state.density === "comfortable"), row(state, "view.density.compact", "Compact", state.density === "compact"),
    heading("zoom", `Zoom ${state.zoom}%`),
    row(state, "view.zoom-in"), row(state, "view.zoom-out"), row(state, "view.zoom-reset"),
    separator("help-top"),
    { kind: "submenu", id: "menu-help", label: "Help", items: [
      row(state, "help.learn"), row(state, "help.first-run"), row(state, "help.first-chip"), row(state, "help.troubleshooting"), row(state, "tools.readiness", "Setup and health"), row(state, "tools.diagnostics-bundle", "Create a diagnostic report"),
      row(state, "help.tools", "Which tool when…"), row(state, "palette.open"), row(state, "help.shortcuts"), row(state, "help.about")] },
  ];
}

export interface PrimaryAction { command: string; label: string; reason: Enabled; args?: CommandArgs }
/**
 * The split primary button: the one next action (`ide/nextStep.ts`), or, without one, the run F5 names. Its reason is the
 * command's own; every answer is a command of this registry.
 */
export function primaryAction(state: CommandState, next?: Pick<NextStep, "command" | "label" | "args" | "waits">): PrimaryAction {
  if (next) {
    const command = findCommand(next.command, state);
    return { command: next.command, label: next.label, reason: next.waits ? next.waits : command ? command.enabled(state, next.args) : `Unknown command: ${next.command}`, ...(next.args ? { args: next.args } : {}) };
  }
  const command = findCommand("run.primary", state)!;
  return { command: command.id, label: state.domain === "layout" ? "Verify layout" : state.domain === "analog" ? "Run SPICE" : state.tests ? ALL_TESTS : "Run simulation", reason: command.enabled(state) };
}
/** The primary's menu: the other runs (the one the button names is left out), then Run options. A row that cannot run says why. */
export function primaryMenu(state: CommandState, next?: Pick<NextStep, "command">): AppMenuNode[] {
  const lead = next?.command ?? "run.primary";
  return [
    ...(lead !== "run.primary" ? [row(state, "run.primary")] : []), ...(lead !== "run.timing" ? [row(state, "run.timing")] : []), ...(lead !== "run.asic" ? [row(state, "run.asic")] : []),
    ...(state.domain === "layout" && state.postLayout ? [row(state, "run.layout-c"), row(state, "run.layout-rc")] : []),
    ...state.blocks.map(block => row(state, `run.block.${block}`, `Build block ${block}`)),
    row(state, "run.steps"), row(state, "run.experiments"),
    separator("run-options"), row(state, "run.options"),
  ];
}

/** The project switcher: starting, opening and importing a project, and this project's settings. */
export function projectMenu(state: CommandState): AppMenuNode[] {
  const recent = (state.recent ?? []).slice(0, RECENT).map((item, index) => row(state, `file.recent.${index}`, `${item.name}, ${item.folder}`));
  return [
    ...(recent.length ? [heading("recent", "Recent projects"), ...recent, separator("recent-end")] : []),
    row(state, "file.new-project"), row(state, "file.examples"), row(state, "file.open"), row(state, "file.import"), row(state, "file.import-bundle"), row(state, "file.share"),
    separator("project-settings"), row(state, "project.settings", "Project settings…"), row(state, "file.close-project"),
  ];
}

export interface KeyEventLike { key: string; code?: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey?: boolean }
export interface Shortcut {
  keys: string; command: string; matches(event: KeyEventLike): boolean; explain?: boolean;
  /** When the command cannot run, the key is left to the browser (zoom in a window that has no zoom of its own). */
  native?: boolean;
  /** Acts while a dialog is open too: it only changes how the window looks. Every other shortcut waits for the dialog. */
  overDialog?: boolean;
}
const mod = (event: KeyEventLike) => event.ctrlKey || event.metaKey;
const letter = (event: KeyEventLike) => event.key.toLowerCase();
/**
 * The global shortcuts, first match wins (the order the old handler tested them in). `explain`: when the command is disabled, say why
 * instead of staying silent (the terminal shortcuts have always told you to open a project). Alt+M (Expand) is the workspace's own,
 * handled where the focus is, so it is not in this table; the palette shows it on its command and Help lists it.
 */
export const SHORTCUTS: readonly Shortcut[] = [
  { keys: "Ctrl+S", command: "file.save", matches: event => mod(event) && letter(event) === "s" },
  { keys: "Ctrl+Shift+P", command: "palette.open", matches: event => mod(event) && event.shiftKey && letter(event) === "p" },
  { keys: "F1", command: "palette.open", matches: event => event.key === "F1" },
  { keys: "Ctrl+,", command: "ide.settings", matches: event => mod(event) && event.key === "," },
  { keys: "Ctrl+Shift+`", command: "terminal.new", explain: true, matches: event => mod(event) && event.shiftKey && (event.code === "Backquote" || letter(event) === "`") },
  { keys: "Ctrl+`", command: "terminal.toggle", explain: true, matches: event => mod(event) && !event.shiftKey && (event.code === "Backquote" || letter(event) === "`") },
  { keys: "Ctrl+Shift+F", command: "edit.find-files", matches: event => mod(event) && event.shiftKey && letter(event) === "f" },
  { keys: "Ctrl+Shift+M", command: "panel.toggle.problems", matches: event => mod(event) && event.shiftKey && letter(event) === "m" },
  { keys: "Ctrl+Shift+H", command: "tools.hierarchy", matches: event => mod(event) && event.shiftKey && letter(event) === "h" },
  { keys: "Ctrl+B", command: "view.explorer", matches: event => mod(event) && !event.shiftKey && letter(event) === "b" },
  { keys: "F5", command: "run.primary", explain: true, matches: event => event.key === "F5" },
  // The text editor keeps this key when it has a formatter for the file, so it comes here to say that there is none.
  { keys: "Shift+Alt+F", command: "edit.editor.action.formatDocument", explain: true, matches: event => !!event.altKey && event.shiftKey && !mod(event) && letter(event) === "f" },
  // Alt+1 to Alt+4: the stage bar. Ctrl+Alt (AltGr on some layouts) types characters, so it is left alone.
  ...STAGES.map((stage, index): Shortcut => ({ keys: stage.shortcut, command: `stage.${stage.id}`, matches: event => !!event.altKey && !mod(event) && !event.shiftKey && (event.code === `Digit${index + 1}` || event.key === String(index + 1)) })),
  { keys: "Ctrl+=", command: "view.zoom-in", native: true, overDialog: true, matches: event => mod(event) && !event.altKey && (event.key === "=" || event.key === "+") },
  { keys: "Ctrl+-", command: "view.zoom-out", native: true, overDialog: true, matches: event => mod(event) && !event.altKey && (event.key === "-" || event.key === "_") },
  { keys: "Ctrl+0", command: "view.zoom-reset", native: true, overDialog: true, matches: event => mod(event) && !event.shiftKey && !event.altKey && event.key === "0" },
];
export function matchShortcut(event: KeyEventLike): Shortcut | undefined { return SHORTCUTS.find(shortcut => shortcut.matches(event)); }
