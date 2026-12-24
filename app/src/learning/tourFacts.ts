/**
 * What "Learn the IDE" knows about the window, and the named checks that say whether a step was done.
 *
 * The window (App.tsx) hands over one plain object of things it already has: nothing here asks the service, measures or stores
 * anything. A check looks at a state of the window, never at "a button was pressed": a state is the same whichever way a person took
 * (menu, palette, key, button) and a refused command does not count. Pure functions, no React.
 */
import type { PanelId } from "../ide/commands";
import type { DocPage } from "../ide/docs";
import type { StageId } from "../ide/stages";
import type { ProjectInfo, ProjectResult, ProjectRun } from "../types";

type Descriptor = ProjectInfo["descriptor"];

export type TourDialog =
  | "palette" | "ide-settings" | "find" | "shortcuts" | "about" | "tool-guide" | "hierarchy" | "process-nodes" | "chip-guide" | "chip"
  | "tiny-tapeout" | "wafer-space" | "microfabrication" | "handoff" | "bundle-import" | "readiness" | "runtime" | "diagnostics"
  | "settings" | "experiments" | "steps" | "compare";

export interface TourLook { theme: string; palette?: string; density: string; zoom: number; editorFontSize: number }

export interface TourFacts {
  /** The window has finished starting: it is connected, and the last project is back or there was none. Before that nothing is a starting point. */
  settled: boolean;
  /** Whether the service answers. */
  online: boolean;
  /** The project file of the open project. */
  project: string | null;
  descriptor: Descriptor | null;
  files: readonly { path: string }[];
  /** The file in front, as a path in the project. */
  file: string | null;
  dirty: boolean;
  /** An item was moved to the project trash and can be restored. */
  trashed: boolean;
  /** How often an item went to the project trash, and how often one came back, since the window was opened. */
  timesTrashed?: number;
  timesRestored?: number;
  domain: "digital" | "analog" | "layout";
  stage: StageId;
  look: TourLook;
  /** The panels that are open. */
  panels: readonly PanelId[];
  dialogs: readonly TourDialog[];
  /** The help page on screen. */
  page: DocPage | null;
  dock: "problems" | "runs";
  resultsView: "outputs" | "review";
  setupView: "setup" | "health";
  /** The name of the output document in front. */
  output: string | null;
  /** The signal chosen for cross-probe. */
  signal: string | null;
  /** The Linux program shown in the window. */
  native: string | null;
  /** The recorded runs, newest first, and the newest result of each kind; null until the service has told them. */
  runs: readonly ProjectRun[] | null;
  results: readonly ProjectResult[] | null;
  /** The document in front is the report of a finding (Open evidence). */
  evidence: boolean;
  /** Whether the simulator of the chosen view, the chip builder and the Linux programs can work; null while unknown. */
  simulator: boolean | null;
  builder: boolean | null;
  runtime: boolean | null;
  /** The installed app, not a browser. */
  desktop: boolean;
}

// ------------------------------------------------------------------------------------------------- runs

export type RunKind = ProjectRun["kind"];
const GOING = ["queued", "running"];
/** A run that says something about the whole design: no trial build, no single block, and no tool installation or lab run unless it is asked for by name. */
const counts = (run: ProjectRun, named: boolean) => !run.partial && !run.block && !run.experiment && (named || !run.support);
const ofKind = (facts: TourFacts, kind: RunKind, prefix = "") => (facts.runs ?? []).filter(run => run.kind === kind && counts(run, prefix !== "") && run.id.startsWith(prefix));
/** The runs that had already ended when the step began. One that was still going counts for the step when it ends. */
const endedBefore = (start: TourFacts) => new Set((start.runs ?? []).filter(run => !GOING.includes(run.status)).map(run => run.id));

/** Runs of this kind that ended since the step began. Compared by name and not counted: the service lists only the newest forty. */
function ended(now: TourFacts, start: TourFacts, kind: RunKind, prefix = ""): ProjectRun[] {
  const before = endedBefore(start);
  return ofKind(now, kind, prefix).filter(run => !GOING.includes(run.status) && !before.has(run.id));
}
const succeeded = (now: TourFacts, start: TourFacts, kind: RunKind) => ended(now, start, kind).some(run => run.status === "succeeded");
/** The run came to an answer, also when the answer is a list of faults. A cancelled run has none. */
const answered = (now: TourFacts, start: TourFacts, kind: RunKind, prefix = "") => ended(now, start, kind, prefix).some(run => run.status !== "cancelled");
/** "Run steps 1 to 3" of the inference lab: its simulation passed, and the three estimates that follow it ended well. Newest first, so they stand before it. */
const LAB_ESTIMATES = 3;
const labRan = (now: TourFacts, start: TourFacts) => {
  const simulation = ended(now, start, "simulation")[0];
  // The simulator ends well too when the test itself says that it failed: the result knows that.
  const refused = result(now, "simulation")?.job === simulation?.id && !testPassed(now);
  return simulation?.status === "succeeded" && !refused
    && now.runs!.slice(0, now.runs!.indexOf(simulation)).filter(run => run.id.startsWith("synth-") && run.status === "succeeded").length >= LAB_ESTIMATES;
};
const result = (facts: TourFacts, kind: RunKind) => facts.results?.find(item => item.kind === kind);
const state = (facts: TourFacts, kind: RunKind, ...wanted: ProjectResult["state"][]) => wanted.includes(result(facts, kind)?.state ?? "not_run");

/** A test that did not say whether it passed ended well and shows nothing: it does not count as passed. */
const testPassed = (facts: TourFacts) => state(facts, "simulation", "passed") && result(facts, "simulation")?.checked !== false;

/** What became of the run a step asks for: the newest one of its kind, when it is still going or ended since the step began. `silent`: a simulation whose test did not say whether it passed. */
export function runSince(now: TourFacts, start: TourFacts, kind: RunKind, prefix = ""): "going" | "failed" | "passed" | "silent" | null {
  const newest = ofKind(now, kind, prefix)[0];
  if (!newest) return null;
  if (GOING.includes(newest.status)) return "going";
  if (endedBefore(start).has(newest.id)) return null;
  // A build can end well and still not be accepted: the result knows that, the run alone does not.
  const found = result(now, kind);
  const refused = found?.job === newest.id && (found.state === "failed" || found.underlying === "failed");
  if (newest.status !== "succeeded" || refused) return "failed";
  return kind === "simulation" && found?.job === newest.id && found.checked === false ? "silent" : "passed";
}

// ------------------------------------------------------------------------------------------------- checks

const shows = (id: PanelId) => (now: TourFacts) => now.panels.includes(id);
const dialog = (...ids: TourDialog[]) => (now: TourFacts) => ids.some(id => now.dialogs.includes(id));
const endsWith = (path: string | null, ...ends: string[]) => Boolean(path && ends.some(end => path.toLowerCase().endsWith(end)));
const paths = (facts: TourFacts) => new Set(facts.files.map(file => file.path));
/** Whether `full` holds a path that `less` does not. */
const extra = (full: TourFacts, less: TourFacts) => { const known = paths(less); return full.files.some(file => !known.has(file.path)); };
/** It happened once more since the step began. Null when the window does not count it: then the files have to tell. */
const more = (now: number | undefined, start: number | undefined) => now === undefined ? null : now > (start ?? 0);
const changed = (a: unknown, b: unknown) => JSON.stringify(a ?? null) !== JSON.stringify(b ?? null);
/** The author field of a tile: the first detail every tile asks for. */
const author = (facts: TourFacts) => {
  const info = facts.descriptor?.target?.info as { author?: unknown } | undefined;
  return typeof info?.author === "string" && info.author.trim().length > 0;
};
export const WAVE_ENDS = [".vcd", ".fst"];

/** Every check is asked after each change of the window. `start` is the window as it was when the step began. */
export const CHECKS = {
  // the window
  palette: dialog("palette"),
  lookChanged: (now, start) => changed(now.look, start.look),
  zoomChanged: (now, start) => now.look.zoom !== start.look.zoom,
  shortcuts: dialog("shortcuts"),
  toolGuide: dialog("tool-guide"),
  about: dialog("about"),
  firstRunPage: now => now.page === "firstRun",
  firstChipPage: now => now.page === "firstChip",
  troubleshootingPage: now => now.page === "troubleshootingAll",
  stageChanged: (now, start) => now.stage !== start.stage,
  domainChanged: (now, start) => now.domain !== start.domain,
  // a project and its files
  projectChanged: (now, start) => now.project !== null && now.project !== start.project,
  readme: now => endsWith(now.file, "readme.md"),
  guideFile: now => endsWith(now.file, "guide.md"),
  designFile: now => endsWith(now.file, ".v", ".sv", ".vh", ".svh", ".vhd", ".vhdl", ".sch", ".mag", ".spice", ".cir"),
  typed: now => now.dirty,
  saved: now => now.project !== null && !now.dirty,
  find: dialog("find"),
  fileAdded: (now, start) => extra(now, start),
  fileTrashed: (now, start) => more(now.timesTrashed, start.timesTrashed) ?? (now.trashed && extra(start, now)),
  fileRestored: (now, start) => more(now.timesRestored, start.timesRestored) ?? (!now.trashed && extra(now, start)),
  testbench: now => now.file !== null && (now.descriptor?.design?.testbenches ?? []).includes(now.file),
  drawing: now => endsWith(now.file, ".sch"),
  magFile: now => endsWith(now.file, ".mag"),
  // panels
  overview: shows("overview"),
  results: shows("results"),
  outputs: now => now.panels.includes("results") && now.resultsView === "outputs",
  review: now => now.panels.includes("results") && now.resultsView === "review",
  problems: now => now.panels.includes("problems") && now.dock === "problems",
  history: now => now.panels.includes("problems") && now.dock === "runs",
  runOutput: shows("simulation"),
  characterization: shows("characterization"),
  designHealth: shows("design-health"),
  flow: shows("flow"),
  suite: shows("suite"),
  terminal: shows("terminal"),
  inference: shows("inference"),
  readiness: now => now.dialogs.includes("readiness") || (now.panels.includes("setup") && now.setupView === "setup"),
  // dialogs
  nodes: dialog("process-nodes"),
  settings: dialog("ide-settings"),
  projectSettings: dialog("settings"),
  hierarchy: dialog("hierarchy"),
  handoff: dialog("handoff"),
  bundleImport: dialog("bundle-import"),
  microfabrication: dialog("microfabrication"),
  chipGuide: dialog("chip-guide"),
  steps: dialog("steps"),
  compare: dialog("compare"),
  experiments: dialog("experiments"),
  // documents
  wave: now => endsWith(now.output, ...WAVE_ENDS) || endsWith(now.file, ...WAVE_ENDS),
  curve: now => endsWith(now.output, ".csv"),
  layoutOutput: now => endsWith(now.output, ".gds"),
  signal: (now, start) => Boolean(now.signal) && now.signal !== start.signal,
  magic: now => now.native === "magic",
  evidence: now => now.evidence,
  // saved settings
  acChosen: now => now.descriptor?.analog?.analysis.type === "ac",
  couponSaved: now => Boolean(now.descriptor?.microfabrication?.coupon),
  targetSaved: (now, start) => author(now)
    || changed(now.descriptor?.target, start.descriptor?.target) || changed((now.descriptor as { chip?: unknown } | null)?.chip, (start.descriptor as { chip?: unknown } | null)?.chip),
  otherNode: now => { const pdk = now.descriptor?.asic?.pdk ?? now.descriptor?.analog?.pdk; return Boolean(pdk) && pdk !== "sky130A"; },
  // runs
  simulated: testPassed,
  simulationStale: now => state(now, "simulation", "stale"),
  simulationFailed: now => state(now, "simulation", "failed"),
  linted: (now, start) => answered(now, start, "rtl_lint"),
  formal: (now, start) => answered(now, start, "digital_verification", "formal-"),
  resets: (now, start) => answered(now, start, "digital_verification", "cdc-"),
  built: now => state(now, "asic_flow", "passed", "review"),
  buildClean: now => state(now, "asic_flow", "passed"),
  spice: now => state(now, "analog_simulation", "passed"),
  spiceFailed: now => state(now, "analog_simulation", "failed"),
  spiceStale: now => state(now, "analog_simulation", "stale"),
  spiceAgain: (now, start) => succeeded(now, start, "analog_simulation"),
  spread: (now, start) => succeeded(now, start, "monte_carlo"),
  layoutVerified: now => state(now, "layout_verification", "passed"),
  parasitics: now => state(now, "post_layout_simulation", "passed"),
  packaged: (now, start) => succeeded(now, start, "microfabrication"),
  labRan,
} satisfies Record<string, (now: TourFacts, start: TourFacts) => boolean>;
export type CheckName = keyof typeof CHECKS;

// ------------------------------------------------------------------------------------------------- needs

/** What the open project must have, and how a sentence names it: "This step needs …". */
export const PROJECT_NEEDS = {
  project: { words: "an open project", met: () => true },
  wave: { words: "a project with a recorded waveform", met: now => now.files.some(file => endsWith(file.path, ...WAVE_ENDS)) || Boolean(result(now, "simulation")?.waveform) },
  bench: { words: "a project with a testbench", met: now => Boolean(now.descriptor?.simulation) },
  design: { words: "a project with RTL code", met: now => Boolean(now.descriptor?.design) },
  formal: { words: "a project with formal properties", met: now => Boolean(now.descriptor?.digitalVerification?.formal) },
  asic: { words: "a project with an ASIC section", met: now => Boolean(now.descriptor?.asic) },
  runs: { words: "a project with a finished run", first: "Run a simulation or a build in this project first. The lesson **Run a simulation, break it, repair it** shows how.", met: now => (now.runs ?? []).some(run => !GOING.includes(run.status)) },
  analog: { words: "a project with an analog circuit", met: now => Boolean(now.descriptor?.analog) },
  spread: { words: "a project with a Monte Carlo section", met: now => Boolean(now.descriptor?.monteCarlo) },
  layout: { words: "a project with a drawn layout", met: now => Boolean(now.descriptor?.layout) },
  afterLayout: { words: "a layout with a bench for after the layout", met: now => Boolean(now.descriptor?.layout?.postLayout) },
  mixed: { words: "a project with RTL and an analog circuit", met: now => Boolean(now.descriptor?.simulation && now.descriptor.analog) },
  micro: { words: "a micro or nano project", met: now => Boolean(now.descriptor?.microfabrication) || now.files.some(file => file.path === "mnt/process.json") },
  target: { words: "a project with a chip target", met: now => Boolean(now.descriptor?.target || (now.descriptor as { chip?: unknown } | null)?.chip) },
  lab: { words: "a project with an inference lab", met: now => now.files.some(file => file.path.replace(/\\/g, "/") === "ai/inference-lab.json") },
} satisfies Record<string, { words: string; first?: string; met: (now: TourFacts) => boolean }>;
/** What to do in the open project itself, where a new sample would not help either: no new project has a finished run. A project with nothing to run cannot do it. */
export const needsFirst = (need: ProjectNeed, facts: TourFacts | null): string | null => { const found = PROJECT_NEEDS[need]; const has = facts?.descriptor; return facts?.project && "first" in found && (has?.simulation || has?.analog || has?.layout || has?.asic) ? found.first : null; };
export type ProjectNeed = keyof typeof PROJECT_NEEDS;

/** What this PC must have. `desktop` is the installed app; the others are the chip tools. */
export type ToolNeed = "simulator" | "builder" | "runtime" | "desktop";

// ------------------------------------------------------------------------------------------------- the state of one step

export type StepState =
  /** Not started yet: the window itself is still starting. */
  | { is: "waiting" }
  /** `before`: recognised in an earlier visit; `already`: it was so when the step began. */
  | { is: "done"; how: "now" | "already" | "before" }
  | { is: "open" }
  | { is: "going" }
  | { is: "failed" }
  | { is: "silent" }
  | { is: "project"; need: ProjectNeed }
  | { is: "offline" }
  | { is: "checking" }
  | { is: "tools" }
  | { is: "browser" };

export interface Checkable {
  done?: CheckName; run?: RunKind; prefix?: string; project?: ProjectNeed; tools?: ToolNeed;
  /** More runs that belong to the step and follow `run`, by the beginning of their name: while one of them is going, the step is going. */
  after?: string;
}

/**
 * The state of a step now. `seen` says that its check already held once since it began (a state that lasts only a moment, such as an
 * opened and closed dialog, must not take "Done" back) or in an earlier visit.
 *
 * What the person did comes first: a step that was done is done, whatever the tools or the project say afterwards.
 */
export function stepState(step: Checkable, now: TourFacts | null, start: TourFacts | null, seen: "now" | "before" | null): StepState {
  if (!now || !start) return seen ? { is: "done", how: "before" } : { is: "waiting" };
  if (seen === "now") return { is: "done", how: "now" };
  const check = step.done && CHECKS[step.done];
  if (check?.(now, start)) {
    const since = step.run && runSince(now, start, step.run, step.prefix);
    if (since === "passed" || since === "failed" || !check(start, start)) return { is: "done", how: "now" };
  }
  const run = step.run && runSince(now, start, step.run, step.prefix);
  const after = step.after && runSince(now, start, "digital_verification", step.after);
  if (run === "going" || after === "going") return { is: "going" };
  if (run === "failed" || after === "failed") return { is: "failed" };
  if (run === "silent") return { is: "silent" };
  // Still so: a panel that was open when the step began and was closed since is not "already" open.
  if (check?.(start, start) && check(now, start)) return { is: "done", how: "already" };
  if (seen === "before") return { is: "done", how: "before" };
  if (step.project && (now.project === null || !PROJECT_NEEDS[step.project].met(now))) return { is: "project", need: step.project };
  if (step.tools === "desktop") return now.desktop ? { is: "open" } : { is: "browser" };
  if (step.tools) {
    const ready = now[step.tools];
    if (ready === false) return { is: "tools" };
    if (!now.online) return { is: "offline" };
    if (ready === null) return { is: "checking" };
  }
  return { is: "open" };
}

// ------------------------------------------------------------------------------------------------- the starting point

/** The window as it was when a step began. `base` is the project that everything but `facts.project` was taken from. */
export interface Origin { facts: TourFacts; base: string | null }
export const originOf = (now: TourFacts): Origin => ({ facts: now, base: now.project });

/**
 * Keeps the starting point right while the window changes. Another project makes a new one of everything that belongs to a project, so
 * that its older runs and files do not count as done; `project` itself stays, because "another project was opened" is what some steps
 * wait for. And the service tells the runs a moment after the project: the first list is the starting point, not something that happened.
 */
export function follow(origin: Origin, now: TourFacts): Origin {
  if (now.project === null) return origin;
  if (now.project !== origin.base) return { facts: { ...now, project: origin.facts.project }, base: now.project };
  // Right after a change of project the window may still hold the runs of the one before; it forgets them, then asks again.
  if ((origin.facts.runs === null) !== (now.runs === null)) return { ...origin, facts: { ...origin.facts, runs: now.runs, results: now.results } };
  return origin;
}

/** Whether two descriptions of the window say the same. The large parts are compared by identity: the window keeps them until they change. */
export function sameFacts(a: TourFacts, b: TourFacts): boolean {
  return (Object.keys(b) as (keyof TourFacts)[]).every(key => {
    const left = a[key], right = b[key];
    if (Object.is(left, right)) return true;
    if (key === "look") return !changed(left, right);
    if (key === "panels" || key === "dialogs") return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((item, index) => item === right[index]);
    return false;
  });
}
