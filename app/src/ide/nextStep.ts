/**
 * The one next action (docs/UI_DESIGN_V2.md section 2). `nextStep(project, runs, setup)` is a pure function: from the saved results
 * the service reports (a result is "stale" when its files or its run's settings digest differ from the project's), the runs in
 * progress, the findings and the state of the tools, it returns one answer. The top bar draws it as the split primary button and
 * the Overview as the highlighted Next row of its Journey list. Nothing here starts a run: the answer names a registry command, and
 * only a click on one of those two buttons executes it.
 */
import type { LayoutRun } from "./layoutRuns";
import type { Problem, ProjectResult, ProjectRun, ResultState, RunEvidence } from "../types";

export type NextState =
  | "no-project" | "reading" | "unread" | "set-up-tools" | "reconnecting" | "offline" | "watching"
  | "not-simulated" | "simulation-failed" | "simulated-no-build" | "build-failed" | "edit-constraint" | "inputs-changed"
  | "review-findings" | "choose-target" | "prepare-target" | "check-open" | "all-passed" | "up-to-date" | "nothing-to-run";

/** The Journey row an answer belongs to: a result kind, the fabrication target, or none (setting up, nothing to point at). */
export type NextRow = string | null;
export const TARGET_ROW = "target";

export interface NextArgs {
  job?: string; check?: string | null; file?: string | null; line?: number | null; source?: Problem["source"];
  /** The run of the layout page that is opened. */ layoutRun?: LayoutRun;
  /** The list of problems shows `openFindings` of this `job` only: as many as the button said. */ open?: boolean;
}

export interface NextStep {
  state: NextState;
  /** The button: verb and object. */
  label: string;
  /** Why this is next, in at most twelve words. */
  detail: string;
  /** The registry command (app/src/ide/commands.ts) a click executes. */
  command: string;
  args?: NextArgs;
  /** True when the click starts a tool run; every other answer only opens something. */
  starts: boolean;
  row: NextRow;
  /** Nothing can be pressed yet, and why. */
  waits?: string;
}

/** What "Open evidence" showed for a failed build: whether the finding is a timing one, which check it is, and where its clock constraint is. */
export interface EvidenceNote { relevant: boolean; check?: string | null; constraint: RunEvidence["constraint"] }
/** Another clock can repair these. A hold fault (too early) and a slow edge do not depend on it. */
const CLOCK_CHECKS: ReadonlySet<string> = new Set(["setup", "constraints"]);
export const clockFits = (note: Pick<EvidenceNote, "relevant" | "check">) => note.relevant && CLOCK_CHECKS.has(note.check ?? "");
export type EvidenceSeen = Readonly<Record<string, EvidenceNote>>;

export interface NextProject {
  domain: "digital" | "analog" | "layout";
  /** The project defines a simulation (digital, analog or layout bench). */
  hasBench: boolean;
  hasAsic: boolean;
  /** The project's own constraint file (project-relative), if it declares one. */
  sdc?: string | null;
  /** The fabrication target the project chose ("none" when it chose none) and the action the project guide suggests for it. */
  target: string;
  targetAction?: string | null;
  /** The saved results of the overview, or null while it is not read. */
  results: readonly ProjectResult[] | null;
  /** Why the saved results could not be read, when that failed. */
  unread?: string | null;
  problems: readonly Problem[];
  /** The failed builds whose evidence has been opened, by job id. */
  evidence: EvidenceSeen;
  /** The recorded runs of the project, newest first. */
  runs?: readonly Pick<ProjectRun, "id" | "kind" | "status" | "experiment" | "block" | "partial">[];
}

export interface NextSetup {
  /** The NanoMuck service answers. */
  connected: boolean;
  /** The connection was given up: it is retried only when asked. */
  offline?: boolean;
  /** Whether the tool each kind of run needs is ready; null while that is not known. */
  simulator: boolean | null;
  /** Why the simulator is not ready, in the service's words: one that is there in another version needs no installation. */
  simulatorIssue?: { state?: string | null; detail: string } | null;
  builder: boolean | null;
}

type Runs = readonly Pick<ProjectRun, "id" | "kind" | "status" | "experiment">[];

/** The run of the project's domain that the primary button starts, and the result kind it records. */
export const DOMAIN_RUN: Record<NextProject["domain"], { kind: string; label: string; noun: string }> = {
  digital: { kind: "simulation", label: "Run simulation", noun: "simulation" },
  analog: { kind: "analog_simulation", label: "Run SPICE", noun: "SPICE simulation" },
  layout: { kind: "layout_verification", label: "Verify layout", noun: "layout check" },
};
const TARGET_COMMANDS: Record<string, { command: string; label: string }> = {
  tinytapeout: { command: "tools.tinytapeout", label: "Open Tiny Tapeout" },
  waferspace: { command: "tools.waferspace", label: "Open wafer.space" },
  chip: { command: "tools.chip", label: "Open chip planner" },
  microfabrication: { command: "tools.microfabrication", label: "Open microfabrication" },
};
/** The runs the Run output panel shows; any other run in progress is watched in the run history. */
const SIMULATION_KINDS: readonly string[] = ["simulation", "analog_simulation", "layout_verification", "post_layout_simulation", "rc_transient"];

/** What a run of the Run output panel is called: a layout check simulates nothing. */
const simulationNoun = (kind: string) => kind === "layout_verification" ? "layout check" : "simulation";

type Effective = ProjectResult["state"];
/** A cancelled run proves nothing either way: it counts as not run. */
export const effectiveState = (result: ProjectResult | undefined): Effective =>
  !result || result.status === "cancelled" ? "not_run" : result.state;

/** The checks of the tile Characterization & signoff, which stand beside the simulation and the build. */
const REPEATED = ["digital_verification", "rtl_lint", "characterization", "monte_carlo"];
const current = (problem: Problem) => problem.scope !== "historical" && !problem.waiver;
/** The findings that stand between a finished build and a fabrication target: current errors, and the build's unwaived review items. */
export function openFindings(problems: readonly Problem[], buildJob: string | undefined): Problem[] {
  return problems.filter(problem => current(problem) && problem.source !== "runtime"
    && (problem.severity === "error" || (problem.severity === "warning" && problem.source === "build" && Boolean(buildJob) && problem.job === buildJob)));
}

function watch(runs: Runs): NextStep | null {
  const active = runs.filter(run => run.status === "running" || run.status === "queued");
  if (!active.length) return null;
  const base = { state: "watching" as const, starts: false };
  // Neither panel shows an experiment's candidate runs: those are watched in the run history.
  const own = active.filter(run => !run.experiment);
  if (own.some(run => run.kind === "asic_flow")) return { ...base, label: "Watch build", detail: "A build is running.", command: "panel.go.pipeline", row: "asic_flow" };
  const simulation = own.find(run => SIMULATION_KINDS.includes(run.kind));
  if (simulation) return { ...base, label: simulation.kind === "layout_verification" ? "Watch layout check" : "Watch simulation", detail: `A ${simulationNoun(simulation.kind)} is running.`, command: "panel.go.simulation", row: simulation.kind };
  return { ...base, label: "Watch run", detail: "A run is in progress.", command: "view.runs", row: (own[0] ?? active[0]).kind };
}

const baseName = (path: string) => path.replace(/\\/g, "/").split("/").at(-1);
/**
 * Where the clock is edited. The evidence names the file staged inside the saved run, which is a record and is never opened for
 * editing: the project's own constraint file is (at the evidence's line when it is the same file), else the ASIC settings.
 */
export function clockEdit(sdc: string | null | undefined, constraint: EvidenceNote["constraint"], job: string | undefined): Pick<NextStep, "command" | "args"> {
  if (!sdc || constraint?.source === "config") return { command: "panel.go.flow", args: { job } };
  const line = constraint && baseName(constraint.file) === baseName(sdc) ? constraint.line ?? 1 : 1;
  return { command: "open.file", args: { file: sdc, line, job } };
}

type OpenCheck = { kind: string; label: string; detail: string; command: string; args?: NextArgs };
const LINT: OpenCheck = { kind: "rtl_lint", label: "Check the code", detail: "The code was not checked for mistakes yet (lint).", command: "tools.lint" };
const DRAWN: readonly OpenCheck[] = [
  { kind: "layout_verification", label: "Check the layout", detail: "The drawing was not checked yet.", command: "tools.layout", args: { layoutRun: "verification" } },
  { kind: "post_layout_simulation", label: "Open C transient", detail: "The drawing was not simulated yet.", command: "tools.layout", args: { layoutRun: "transient" } },
  { kind: "rc_transient", label: "Open RC transient", detail: "The resistance of the wires was not simulated yet.", command: "tools.layout", args: { layoutRun: "rc" } },
];
const OPEN_CHECKS: Record<NextProject["domain"], readonly OpenCheck[]> = { digital: [LINT], analog: DRAWN, layout: DRAWN };

/** The flow's answer from the saved evidence, before asking whether the tools it needs are there. */
function fromEvidence(project: NextProject, results: readonly ProjectResult[]): NextStep {
  const run = DOMAIN_RUN[project.domain];
  const simulation = results.find(result => result.kind === run.kind);
  const build = project.hasAsic ? results.find(result => result.kind === "asic_flow") : undefined;
  const simulated = effectiveState(simulation);
  const built = effectiveState(build);

  // No run is in progress any more, but its result still reads so: it has just ended, or nobody knows how it ended.
  const open = simulated === "running" ? simulation : built === "running" ? build : undefined;
  if (open) return { ...watch([{ id: open.job ?? "", kind: open.kind, status: "running" }])!, detail: `The last ${open === build ? "build" : simulationNoun(open.kind)} has not reported its result yet.` };
  if (simulated === "failed" && simulation) {
    // A cause in the settings has no file. A failed circuit run is shown in Run output (failurePlace.ts).
    const cause = project.problems.find(problem => problem.source === "simulation" && problem.severity === "error" && problem.job === simulation.job && (problem.file || problem.action?.startsWith("settings.")));
    const located = cause?.file ? cause : undefined, setting = run.kind !== "analog_simulation" && cause?.action?.startsWith("settings.");
    // The command opens the waveform at the failure time when the run has one, else the located line, else the run's output.
    return { state: "simulation-failed", label: "Open failing check", detail: `The last ${run.noun} failed.`, ...(!setting ? {} : cause!.action === "settings.design" ? { label: "Open the list of files", detail: "A listed file is missing." } : { label: "Open these settings" }), starts: false, row: run.kind, command: "run.failure",
      args: { job: simulation.job, ...(located ? { file: located.file, line: located.line ?? 1 } : {}) } };
  }
  if (built === "failed" && build) {
    const note = build.job ? project.evidence[build.job] : undefined;
    if (note && clockFits(note)) {
      return { state: "edit-constraint", label: "Edit clock constraint", detail: "Timing failed and nothing has changed since.", starts: false, row: "asic_flow",
        ...clockEdit(project.sdc, note.constraint, build.job) };
    }
    const failed = project.problems.find(problem => current(problem) && problem.source === "build" && problem.job === build.job && problem.severity === "error" && problem.check);
    const setting = project.problems.find(problem => current(problem) && problem.source === "build" && problem.job === build.job && problem.severity === "error" && problem.action?.startsWith("settings."));
    if (setting) return { state: "build-failed", label: "Open these settings", detail: setting.message.replace(/^Step [^:]+ failed: /, "").replace(/ \([^()]*\)$/, ""), command: "run.failure", args: { job: build.job }, starts: false, row: "asic_flow" };
    const newest = project.runs?.find(run => run.kind === "asic_flow" && !run.experiment && !run.block && !run.partial);
    const cancelled = newest?.status === "cancelled" && newest.id !== build.job;
    const detail = cancelled ? `The last build was cancelled. The one before failed${build.failedCheck ? `: ${build.failedCheck.replace(/^[A-Z](?=[a-z])/, letter => letter.toLowerCase())}` : ""}.`
      : build.failedCheck ? `${build.failedCheck} failed in the last build.` : "The last build failed.";
    // A build of an earlier version has no list of checks to ask for one by name.
    const held = project.problems.some(problem => current(problem) && problem.job === build.job && problem.check === "hold");
    if (note?.check === "hold") return { state: "build-failed", label: "Show the early pins", detail: "Signals arrive too early. A slower clock does not help.", command: "run.evidence", args: { job: build.job, ...(held ? { check: "hold" } : {}) }, starts: false, row: "asic_flow" };
    return { state: "build-failed", label: "Open evidence", detail, command: "run.evidence", args: { job: build.job, check: failed?.check }, starts: false, row: "asic_flow" };
  }
  if (simulation?.empty && (simulated === "not_run" || simulated === "stale")) {
    return { state: "not-simulated", label: "Draw in Magic", detail: `${simulation.empty} is still empty.`, command: "tools.magic", args: { file: simulation.empty }, starts: false, row: run.kind };
  }
  if (project.hasBench && (simulated === "not_run" || simulated === "stale")) {
    return { state: "not-simulated", label: run.label, detail: simulated === "stale" ? `The inputs changed since the last ${run.noun}.` : `No ${run.noun} is recorded yet.`,
      command: "run.primary", starts: true, row: run.kind };
  }
  // The chip is built from the RTL. In the Analog or Layout view the run that passed was another one, so the RTL is asked for by itself.
  const rtl = project.domain === "digital" ? undefined : results.find(result => result.kind === DOMAIN_RUN.digital.kind);
  const digital = effectiveState(rtl);
  if (project.hasAsic && (built === "not_run" || built === "stale") && rtl && (digital === "not_run" || digital === "stale")) {
    return { state: "not-simulated", label: "Simulate RTL", detail: digital === "stale" ? "The RTL changed since its last simulation." : "The chip is built from the RTL. Simulate it first.",
      command: "run.simulate", starts: true, row: DOMAIN_RUN.digital.kind };
  }
  // The build comes after the simulation: ten seconds can say that the change was wrong, before the build takes half an hour.
  if (built === "stale") {
    return { state: "inputs-changed", label: "Re-run build", detail: "The inputs changed since the last build.", command: "run.asic", starts: true, row: "asic_flow" };
  }
  if (project.hasAsic && built === "not_run") {
    return { state: "simulated-no-build", label: "Build chip", detail: build?.status === "cancelled" ? "The last build was cancelled." : project.hasBench ? `The ${simulationNoun(run.kind)} ${simulation?.checked === false ? "finished" : "passed"}. No build is recorded.` : "No build is recorded yet.",
      command: "run.asic", starts: true, row: "asic_flow" };
  }
  const findings = openFindings(project.problems, build?.job);
  if (findings.length > 0 || built === "review" || simulated === "review") {
    const source = findings.some(problem => problem.source === "build") ? "build" : findings[0]?.source ?? "build";
    const count = findings.length;
    return { state: "review-findings", label: count === 0 ? "Review findings" : `Review ${count} finding${count === 1 ? "" : "s"}`,
      detail: count === 0 ? (built === "review" ? build : simulation)?.detail || "The build has items to review." : "Nothing else is next until these are reviewed.",
      command: "view.problems", args: count === 0 ? { source } : { open: true, job: build?.job }, starts: false, row: source === "build" && build ? "asic_flow" : run.kind };
  }
  // A check beside the simulation that failed and was not run again: a change of the files alone repairs nothing.
  const failedBefore = (item: { state: ResultState; underlying?: ResultState }) => item.state === "stale" && item.underlying === "failed";
  const owed = results.find(result => REPEATED.includes(result.kind) && (failedBefore(result) || result.parts?.some(failedBefore)));
  if (owed) return { state: "review-findings", label: "Repeat failed check", detail: `${owed.parts?.find(failedBefore)?.label ?? owed.label} failed before the last change. Run it again.`,
    command: "tools.characterization", starts: false, row: owed.kind };
  // The last state. A fabrication target is offered only here: nothing failed, is out of date or waits for review.
  if (built === "passed" && (!project.hasBench || simulated === "passed")) {
    const chosen = TARGET_COMMANDS[project.target];
    if (chosen) return { state: "prepare-target", label: chosen.label, detail: "The build passed. Continue with the chosen target.", command: chosen.command, starts: false, row: TARGET_ROW };
    return { state: "choose-target", label: "Choose a fabrication target", detail: "The build passed and nothing waits for review.",
      command: project.targetAction || "tools.tinytapeout", starts: false, row: TARGET_ROW };
  }
  // No testbench and no ASIC flow: no run exists that could have passed.
  if (!project.hasBench && !project.hasAsic) {
    return project.target === "microfabrication"
      ? { state: "up-to-date", ...TARGET_COMMANDS.microfabrication, detail: "Continue with the process design.", starts: false, row: null }
      : { state: "nothing-to-run", label: "Open project settings", detail: "No simulation or chip build is set up yet.", command: "project.settings", starts: false, row: null };
  }
  if (simulation?.checked === false) return { state: "up-to-date", label: run.label, detail: "The last run finished. Nothing was checked.", command: "run.primary", starts: true, row: run.kind };
  // The checks beside the simulation that have a row here, the quickest first.
  for (const check of OPEN_CHECKS[project.domain]) {
    const state = effectiveState(results.find(result => result.kind === check.kind));
    if (results.some(result => result.kind === check.kind) && (state === "not_run" || state === "stale"))
      return { state: "check-open", label: check.label, detail: state === "stale" ? "The inputs changed since this check." : check.detail, command: check.command, ...(check.args ? { args: check.args } : {}), starts: false, row: check.kind };
  }
  if (results.every(result => effectiveState(result) === "passed")) return { state: "all-passed", label: "Share project", detail: "Every check passed.", command: "file.share", starts: false, row: null };
  return { state: "up-to-date", label: run.label, detail: "The last run passed on the current inputs.", command: "run.primary", starts: true, row: null };
}

export function nextStep(project: NextProject | null, runs: Runs, setup: NextSetup): NextStep {
  if (!project) return { state: "no-project", label: DOMAIN_RUN.digital.label, detail: "Open a project first.", command: "run.primary", starts: true, row: null };
  const setUp = (detail: string, row: NextRow): NextStep => ({ state: "set-up-tools", label: "Set up tools", detail, command: "tools.runtime", starts: false, row });
  // A lost connection is not a missing tool: nothing to press while it is retried, and a retry once it was given up.
  if (!setup.connected) {
    const lost = { command: "service.retry", starts: false, row: null };
    return setup.offline ? { ...lost, state: "offline", label: "Retry connection", detail: "The NanoMuck service does not answer." }
      : { ...lost, state: "reconnecting", label: "Reconnecting", detail: "The connection to the NanoMuck service dropped." };
  }
  const watching = watch(runs);
  if (watching) return watching;
  if (!project.results) {
    if (project.unread) return { state: "unread", label: "Read again", detail: `The saved results could not be read: ${project.unread}`, command: "view.design-health", starts: false, row: null };
    return { state: "reading", label: "Reading the project", detail: "Reading the saved results.", command: "run.primary", starts: false, row: null, waits: "The project is still being read." };
  }
  const answer = fromEvidence(project, project.results);
  if (answer.starts && answer.command === "run.asic" && setup.builder === false) return setUp("The build tools are not ready.", answer.row);
  if (answer.starts && answer.command === "run.primary" && setup.simulator === false) {
    const issue = setup.simulatorIssue, missing = setUp("The simulator is not ready.", answer.row);
    if (issue?.state === "other_version" || issue?.state === "off") return { ...missing, label: "Choose the tools", detail: issue.detail, command: "tools.suite" };
    return issue?.state === "no_answer" ? { ...missing, label: "Ask again", detail: issue.detail, command: "tools.recheck" } : missing;
  }
  return answer;
}

/* ---- which failed builds had their evidence opened (per project, newest 20); a build's note is never reused for another run ---- */
export const evidenceKey = (project: string) => `nanomuck.evidence.v1:${project}`;
const KEPT = 20;
export function loadEvidence(project: string, storage: Pick<Storage, "getItem"> | undefined = safeStorage()): EvidenceSeen {
  try {
    const value: unknown = JSON.parse(storage?.getItem(evidenceKey(project)) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value as Record<string, EvidenceNote>).filter(([, note]) => typeof note?.relevant === "boolean"));
  } catch { return {}; }
}
export function noteEvidence(project: string, seen: EvidenceSeen, job: string, note: EvidenceNote, storage: Pick<Storage, "setItem"> | undefined = safeStorage()): EvidenceSeen {
  const kept = Object.entries(seen).filter(([id]) => id !== job).slice(-(KEPT - 1));
  const next = Object.fromEntries([...kept, [job, note]]);
  try { storage?.setItem(evidenceKey(project), JSON.stringify(next)); } catch { /* storage unavailable: the answer returns to Open evidence next time */ }
  return next;
}
function safeStorage(): Storage | undefined { try { return globalThis.localStorage; } catch { return undefined; } }
