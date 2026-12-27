/**
 * The one next action (docs/UI_DESIGN_V2.md section 2). `nextStep(project, runs, setup)` is a pure function: from the saved results
 * the service reports (a result is "stale" when its files or its run's settings digest differ from the project's), the runs in
 * progress, the findings and the state of the tools, it returns one answer. The top bar draws it as the split primary button and
 * the Overview as the highlighted Next row of its Journey list. Nothing here starts a run: the answer names a registry command, and
 * only a click on one of those two buttons executes it.
 */
import type { LayoutRun } from "./layoutRuns";
import type { Problem, ProjectResult, ProjectRun, ResultState, RunEvidence } from "../types";
import { slackSize } from "./clockPeriod";
import { foundBy } from "./problemFixes";
import { testsOf } from "./testList";

export type NextState =
  | "no-project" | "reading" | "unread" | "set-up-tools" | "reconnecting" | "offline" | "watching"
  | "not-simulated" | "simulation-failed" | "simulated-no-build" | "build-failed" | "edit-constraint" | "inputs-changed"
  | "set-up-part" | "add-files" | "check-timing" | "timing-late"
  | "review-findings" | "choose-target" | "prepare-target" | "check-open" | "all-passed" | "up-to-date" | "nothing-to-run";

/** The Journey row an answer belongs to: a result kind, the fabrication target, or none (setting up, nothing to point at). */
export type NextRow = string | null;
export const TARGET_ROW = "target";

export interface NextArgs {
  job?: string; check?: string | null; file?: string | null; line?: number | null; source?: Problem["source"];
  /** The run of the layout page that is opened. */ layoutRun?: LayoutRun;
  /** The part of the project settings that is opened. */ section?: "simulation" | "asic" | "layout";
  /** The check starts too (Check the code), and is not only shown. */ start?: boolean;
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
  /** The project names a circuit in Verilog. False: there is nothing yet that could be simulated or built. */
  hasDesign?: boolean;
  /** A Magic layout of the project while no layout check is set up. Empty: there are several, and nothing says which one it is. */
  uncheckedLayout?: string;
  /** The line "Timing before layout" of the overview; none for a flow without that step and from an older service. */
  timing?: ProjectResult | null;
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

/** The line of the Journey for the times before the layout (daemon/nanomuckd/timing_check.py), and the step that a run for it ends with. */
export const TIMING_ROW = "timing_check";
export const TIMING_STEP = "OpenROAD.STAPrePNR";
/** What the service says beside the times. An older service says none of it. */
export const timingSaid = (check: ProjectResult | null | undefined): Pick<ProjectResult, "path" | "size" | "took" | "judgedCase"> => check ?? {};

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
  /** The same for the build tools. */
  builderIssue?: NextSetup["simulatorIssue"];
}

type Runs = readonly Pick<ProjectRun, "id" | "kind" | "status" | "experiment" | "toStep">[];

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

/** The sentence of the overview about a project with several tests, such as "2 of 6 tests failed: Reset and Overflow.". Nothing for one test. */
const ofTests = (result: ProjectResult | undefined): string | undefined => testsOf(result) ? result!.detail : undefined;
const ALL_TESTS = "Run all tests";

type Effective = ProjectResult["state"];
/** A cancelled run proves nothing either way: it counts as not run. */
export const effectiveState = (result: ProjectResult | undefined): Effective =>
  !result || result.status === "cancelled" ? "not_run" : result.state;

/** The checks of the tile Characterization & signoff, which stand beside the simulation and the build. */
const REPEATED = ["digital_verification", "rtl_lint", "characterization", "monte_carlo", "conditions"];
const current = (problem: Problem) => problem.scope !== "historical" && !problem.waiver;
/** The findings that stand between a finished build and a fabrication target: current errors, the build's unwaived review items, and a check without an answer. */
export function openFindings(problems: readonly Problem[], buildJob: string | undefined): Problem[] {
  return problems.filter(problem => current(problem) && problem.source !== "runtime"
    && (problem.severity === "error" || (Boolean(buildJob) && (problem.kind === "undecided" || (problem.severity === "warning" && problem.source === "build" && problem.job === buildJob)))));
}

function watch(runs: Runs, results?: readonly ProjectResult[] | null): NextStep | null {
  const active = runs.filter(run => run.status === "running" || run.status === "queued");
  if (!active.length) return null;
  const base = { state: "watching" as const, starts: false };
  // Neither panel shows an experiment's candidate runs: those are watched in the run history.
  const own = active.filter(run => !run.experiment);
  const builds = own.filter(run => run.kind === "asic_flow");
  if (builds.length && builds.every(run => run.toStep === TIMING_STEP)) return { ...base, label: "Watch timing check", detail: "The times before the layout are being worked out.", command: "panel.go.pipeline", row: TIMING_ROW };
  if (builds.length) return { ...base, label: "Watch build", detail: "A build is running.", command: "panel.go.pipeline", row: "asic_flow" };
  const simulation = own.find(run => SIMULATION_KINDS.includes(run.kind));
  if (simulation) return { ...base, label: simulation.kind === "layout_verification" ? "Watch layout check" : "Watch simulation", detail: ofTests(results?.find(result => result.kind === simulation.kind && result.state === "running")) ?? `A ${simulationNoun(simulation.kind)} is running.`, command: "panel.go.simulation", row: simulation.kind };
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

type OpenCheck = { kind: string; label: string; detail: string; command: string; args?: NextArgs; starts?: boolean };
const LINT: OpenCheck = { kind: "rtl_lint", label: "Check the code", detail: "The code was not checked for mistakes yet (lint).", command: "tools.lint", args: { start: true }, starts: true };
const DRAWN: readonly OpenCheck[] = [
  { kind: "layout_verification", label: "Check the layout", detail: "The drawing was not checked yet.", command: "tools.layout", args: { layoutRun: "verification" } },
  { kind: "post_layout_simulation", label: "Open C transient", detail: "The drawing was not simulated yet.", command: "tools.layout", args: { layoutRun: "transient" } },
  { kind: "rc_transient", label: "Open RC transient", detail: "The resistance of the wires was not simulated yet.", command: "tools.layout", args: { layoutRun: "rc" } },
];
const OPEN_CHECKS: Record<NextProject["domain"], readonly OpenCheck[]> = { digital: [LINT], analog: DRAWN, layout: DRAWN };

/** "hot and slow" of "hot and slow, 100 °C, 1.6 V". */
const caseName = (words: string | undefined) => words?.split(",")[0];

/**
 * What comes between the simulation and the first build of a digital chip, the quickest first: the code, the proofs that the project
 * asks for, and the times before the layout. A step that was cancelled is left out: the person decided. After the first build none of
 * them stands in the way of a change; the build itself says more than they do.
 */
function beforeFirstBuild(project: NextProject, results: readonly ProjectResult[]): NextStep | null {
  const lint = results.find(result => result.kind === LINT.kind), open = (state: ResultState, status?: string) => status !== "cancelled" && (state === "not_run" || state === "stale");
  const failing = (label: string, row: string): NextStep => ({ state: "review-findings", label: "Open failing check", detail: `${label} failed.`, command: "view.problems", args: { source: "simulation" }, starts: false, row });
  if (lint && open(lint.state, lint.status)) return { state: "check-open", label: LINT.label, detail: lint.state === "stale" ? "The inputs changed since this check." : LINT.detail, command: LINT.command, args: LINT.args, starts: true, row: LINT.kind };
  if (lint && effectiveState(lint) === "failed") return failing("The check of the code", LINT.kind);
  if (!project.hasBench && project.hasDesign) return { state: "set-up-part", label: "Set up a test", detail: "No test yet. Name the file that tests your design.", command: "project.settings", args: { section: "simulation" }, starts: false, row: DOMAIN_RUN.digital.kind };
  const proofs = results.find(result => result.kind === "digital_verification");
  for (const part of proofs?.parts ?? (proofs ? [{ ...proofs, mode: undefined }] : [])) {
    if (part.state === "failed" && part.status !== "cancelled") return part.ending === "not_checked"
      ? { ...failing(part.label, proofs!.kind), label: "See what stopped it", detail: `${part.label}: not checked. Problems says why.` } : failing(part.label, proofs!.kind);
    if (open(part.state, part.status)) return { state: "check-open", label: part.mode === "cdc" ? "Open the clock review" : "Open the proofs", detail: part.state === "stale" ? `${part.label}: the inputs changed since then.` : `${part.mode === "cdc" ? "The design has several clocks. " : ""}${part.label}: not run yet.`, command: "tools.characterization", args: { check: part.mode }, starts: false, row: proofs!.kind };
  }
  return null;
}

/** The times before the layout: a part of the time of a build, which can save all of it. */
function beforeLayout(timing: ProjectResult | null | undefined): NextStep | null {
  if (!timing || timing.status === "cancelled") return null;
  const row = { starts: false, row: TIMING_ROW }, { took, judgedCase, path } = timingSaid(timing);
  if (timing.state === "not_run" || timing.state === "stale") return { ...row, state: "check-timing", label: "Check the timing", starts: true, command: "run.timing",
    detail: timing.state === "not_run" ? "Is the circuit fast enough? A build needs much more time." : took ? `The inputs changed. The last timing check took ${took}.` : "The inputs changed since the last timing check." };
  if (timing.state === "failed") return { ...row, state: "build-failed", label: "Open evidence", detail: "The timing check failed.", command: "run.evidence", args: { job: timing.job } };
  const look = { ...row, state: "timing-late" as const, label: "Look at the times", command: "tools.timing" };
  if (timing.state === "review" && timing.untimed) return { ...look, detail: timing.untimed };
  // Times without a judged one: the setting names a case that comes only after the layout. The build says it.
  if (timing.state !== "review" || (timing.judgedNs ?? (typeof timing.worstNs === "number" ? 0 : -1)) >= 0) return null;
  // The build repairs what is slow there: signals with many inputs, without amplifiers so far.
  if (path?.build) return null;
  return { ...look, detail: typeof timing.judgedNs === "number" ? `Probably too slow${judgedCase ? ` (${judgedCase})` : ""}: ${slackSize(timing.judgedNs)} late${timing.periodNs ? ` at ${timing.periodNs} ns` : ""}.` : "No path was found: does the clock have the right name?" };
}
/** A chip build reads the digital files only. True as well for a project whose analog block has a layout and a place in the chip. */
const DIGITAL_ONLY = "Builds the digital part. An analog circuit needs its own layout first.";
/** What the button for the first build may say about the estimate. It never calls it passed. */
function estimate(timing: ProjectResult | null | undefined): string | null {
  if (!timing || timing.status === "cancelled" || typeof timing.worstNs !== "number") return null;
  if (timing.state !== "stale" && timingSaid(timing).size?.small) return "The gates may not fit on this chip. See Problems.";
  const much = slackSize(timing.worstNs);
  return timing.worstNs < 0 ? `Worst case ${timing.routed ? "with its wires" : "before layout"}: ${much} too slow. A build decides.` : `${much} to spare${timing.routed ? " with its wires" : ", but without the wires"}. A build decides.`;
}

/** That the last run failed, and the first reason for it in at most twelve words. */
function failedFor(run: { noun: string }, cause: Problem | undefined): string {
  const reason = cause?.message.replace(/^(?:SPICE simulation|RTL simulation|Layout check \(DRC, LVS\)): /, "").replace(/ \([^()]* code -?\d+\)\.?$/, "").split(/(?<=[.!?])\s+(?=[A-Z])/)[0]?.trim();
  if (!reason) return `The last ${run.noun} failed.`;
  const words = reason.split(/\s+/), room = 12 - run.noun.split(" ").length - 2;
  return `The ${run.noun} failed: ${words.length > room ? `${words.slice(0, room).join(" ").replace(/[,;:]$/, "")}\u2026` : /[.!?]$/.test(reason) ? reason : `${reason}.`}`;
}

/** The flow's answer from the saved evidence, before asking whether the tools it needs are there. */
function fromEvidence(project: NextProject, results: readonly ProjectResult[]): NextStep {
  const simulation = results.find(result => result.kind === DOMAIN_RUN[project.domain].kind), tests = ofTests(simulation);
  const run = { ...DOMAIN_RUN[project.domain], ...(tests !== undefined && { label: ALL_TESTS }) };
  const build = project.hasAsic ? results.find(result => result.kind === "asic_flow") : undefined;
  const simulated = effectiveState(simulation);
  const built = effectiveState(build);

  // No run is in progress any more, but its result still reads so: it has just ended, or nobody knows how it ended.
  const open = simulated === "running" ? simulation : built === "running" ? build : undefined;
  if (open) return { ...watch([{ id: open.job ?? "", kind: open.kind, status: "running" }])!, detail: ofTests(open) ?? `The last ${open === build ? "build" : simulationNoun(open.kind)} has not reported its result yet.` };
  // Nothing is drawn yet: no check can pass, so a failed one has nothing to open.
  const draw: NextStep | undefined = simulation?.empty ? { state: "not-simulated", label: "Draw in Magic", detail: `${simulation.empty} is still empty.`, command: "tools.magic", args: { file: simulation.empty }, starts: false, row: run.kind } : undefined;
  if (draw && simulated === "failed") return draw;
  if (simulated === "failed" && simulation) {
    // A cause in the settings has no file. A failed circuit run is shown in Run output (failurePlace.ts).
    const cause = project.problems.find(problem => problem.source === "simulation" && problem.severity === "error" && foundBy(problem, simulation.job) && (problem.file || problem.action?.startsWith("settings.")));
    const any = project.problems.find(problem => problem.source === "simulation" && problem.severity === "error" && current(problem) && foundBy(problem, simulation.job));
    const located = cause?.file ? cause : undefined, setting = run.kind !== "analog_simulation" && cause?.action?.startsWith("settings.");
    // The command opens the waveform at the failure time when the run has one, else the located line, else the run's output.
    return { state: "simulation-failed", label: "Open failing check", detail: tests ?? (cause?.cause || setting && cause!.action!.startsWith("settings.design") ? cause!.message : failedFor(run, cause ?? any)), ...(!setting ? {} : { label: cause!.action === "settings.design" ? "Open the list of files" : "Open these settings" }), starts: false, row: run.kind, command: "run.failure",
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
  if (draw && (simulated === "not_run" || simulated === "stale")) return draw;
  if (project.hasBench && (simulated === "not_run" || simulated === "stale")) {
    return { state: "not-simulated", label: run.label, detail: tests ?? (simulated === "stale" ? `The inputs changed since the last ${run.noun}.` : `No ${run.noun} is recorded yet.`),
      command: "run.primary", starts: true, row: run.kind };
  }
  const digitalFirst = project.domain === "digital" && built === "not_run" && build?.status !== "cancelled";
  const first = digitalFirst ? beforeFirstBuild(project, results) : null;
  if (first && (project.hasAsic || project.hasDesign)) return first;
  // The chip is built from the RTL. In the Analog or Layout view the run that passed was another one, so the RTL is asked for by itself.
  const rtl = project.domain === "digital" ? undefined : results.find(result => result.kind === DOMAIN_RUN.digital.kind);
  const digital = effectiveState(rtl);
  if (project.hasAsic && (built === "not_run" || built === "stale") && rtl && (digital === "not_run" || digital === "stale")) {
    return { state: "not-simulated", label: testsOf(rtl) ? ALL_TESTS : "Simulate RTL", detail: ofTests(rtl) ?? (digital === "stale" ? "The RTL changed since its last simulation." : "The chip is built from the RTL. Simulate it first."),
      command: "run.simulate", starts: true, row: DOMAIN_RUN.digital.kind };
  }
  // The build comes after the simulation: ten seconds can say that the change was wrong, before the build takes half an hour.
  if (built === "stale") {
    return { state: "inputs-changed", label: "Re-run build", detail: "The inputs changed since the last build.", command: "run.asic", starts: true, row: "asic_flow" };
  }
  const timed = digitalFirst && project.hasAsic ? beforeLayout(project.timing) : null;
  if (timed) return timed;
  if (project.hasAsic && built === "not_run") {
    const guess = digitalFirst ? estimate(project.timing) : null, late = guess !== null && ((project.timing?.worstNs ?? 0) < 0 || timingSaid(project.timing).size?.small);
    return { state: "simulated-no-build", label: "Build chip", detail: build?.status === "cancelled" ? "The last build was cancelled." : !late && results.some(result => result.kind === DOMAIN_RUN.analog.kind) ? DIGITAL_ONLY : guess ? guess : project.hasBench ? `${tests ?? `The ${simulationNoun(run.kind)} ${simulation?.checked === false || simulated === "review" ? "finished" : "passed"}.`} No build is recorded.` : "No build is recorded yet.",
      command: "run.asic", starts: true, row: "asic_flow" };
  }
  const findings = openFindings(project.problems, build?.job);
  if (findings.length > 0 || built === "review" || simulated === "review") {
    const source = findings.some(problem => problem.source === "build") ? "build" : findings[0]?.source ?? (built === "review" ? "build" : "simulation");
    const count = findings.length;
    return { state: "review-findings", label: count === 0 ? "Review findings" : `Review ${count} finding${count === 1 ? "" : "s"}`,
      detail: built === "review" && build?.slow && !project.problems.some(problem => problem.job === build.job && problem.check === "setup" && problem.waiver) ? `Too slow when ${caseName(build.slow.words)}: ${slackSize(build.slow.slackNs)} late${build.slow.periodNs ? ` at ${build.slow.periodNs} ns` : ""}.`
        : count === 0 ? (built === "review" ? build : simulation)?.detail || `The ${built === "review" ? "build" : simulationNoun(run.kind)} has items to review.` : "Nothing else is next until these are reviewed.",
      // The warnings of a simulation are no finding of the build, and a module that stands in two files is one of the design: then the whole list opens.
      command: "view.problems", ...(count > 0 ? { args: { open: true, job: build?.job } } : simulated !== "review" ? { args: { source } } : {}), starts: false, row: source === "build" && build ? "asic_flow" : run.kind };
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
  if (project.domain === "digital" && project.hasDesign && !project.hasAsic) return { state: "set-up-part", label: "Set up the chip build", detail: "Choose the process and the clock of your chip.", command: "project.settings", args: { section: "asic" }, starts: false, row: "asic_flow" };
  // No testbench and no ASIC flow: no run exists that could have passed.
  if (!project.hasBench && !project.hasAsic) {
    if (project.hasDesign === false && project.target !== "microfabrication") return { state: "add-files", label: "Add your files", detail: "The project has no circuit yet.", command: "file.add-files", starts: false, row: null };
    return project.target === "microfabrication"
      ? { state: "up-to-date", ...TARGET_COMMANDS.microfabrication, detail: "Continue with the process design.", starts: false, row: null }
      : { state: "nothing-to-run", label: "Open project settings", detail: "No simulation or chip build is set up yet.", command: "project.settings", starts: false, row: null };
  }
  if (simulation?.checked === false) return { state: "up-to-date", label: run.label, detail: tests ?? "The last run finished. Nothing was checked.", command: "run.primary", starts: true, row: run.kind };
  // The checks beside the simulation that have a row here, the quickest first.
  for (const check of OPEN_CHECKS[project.domain]) {
    const state = effectiveState(results.find(result => result.kind === check.kind));
    if (results.some(result => result.kind === check.kind) && (state === "not_run" || state === "stale"))
      return { state: "check-open", label: check.label, detail: state === "stale" ? "The inputs changed since this check." : check.detail, command: check.command, ...(check.args ? { args: check.args } : {}), starts: check.starts === true, row: check.kind };
  }
  if (project.domain === "analog" && typeof project.uncheckedLayout === "string") return { state: "set-up-part", label: "Open project settings", detail: `Set up the layout check: nothing compares ${project.uncheckedLayout || "the layout"} with the circuit yet.`, command: "project.settings", args: { section: "layout" }, starts: false, row: null };
  if (results.every(result => effectiveState(result) === "passed")) return { state: "all-passed", label: "Share project", detail: "Every check passed.", command: "file.share", starts: false, row: null };
  return { state: "up-to-date", label: run.label, detail: tests ?? "The last run passed on the current inputs.", command: "run.primary", starts: true, row: null };
}

export function nextStep(project: NextProject | null, runs: Runs, setup: NextSetup): NextStep {
  if (!project) return { state: "no-project", label: DOMAIN_RUN.digital.label, detail: "Open a project first.", command: "run.primary", starts: true, row: null };
  const setUp = (detail: string, row: NextRow): NextStep => ({ state: "set-up-tools", label: "Set up tools", detail, command: "tools.runtime", starts: false, row });
  const notReady = (detail: string, issue: NextSetup["simulatorIssue"], row: NextRow): NextStep => {
    if (issue?.state === "other_version" || issue?.state === "off") return { ...setUp(issue.detail, row), label: "Choose the tools", command: "tools.suite" };
    return issue?.state === "no_answer" ? { ...setUp(issue.detail, row), label: "Ask again", command: "tools.recheck" } : setUp(detail, row);
  };
  // A lost connection is not a missing tool: nothing to press while it is retried, and a retry once it was given up.
  if (!setup.connected) {
    const lost = { command: "service.retry", starts: false, row: null };
    return setup.offline ? { ...lost, state: "offline", label: "Retry connection", detail: "The NanoMuck service does not answer." }
      : { ...lost, state: "reconnecting", label: "Reconnecting", detail: "The connection to the NanoMuck service dropped." };
  }
  const watching = watch(runs, project.results);
  if (watching) return watching;
  if (!project.results) {
    if (project.unread) return { state: "unread", label: "Read again", detail: `The saved results could not be read: ${project.unread}`, command: "view.design-health", starts: false, row: null };
    return { state: "reading", label: "Reading the project", detail: "Reading the saved results.", command: "run.primary", starts: false, row: null, waits: "The project is still being read." };
  }
  const answer = fromEvidence(project, project.results);
  if (answer.starts && (answer.command === "run.asic" || answer.command === "run.timing") && setup.builder === false) return notReady("The build tools are not ready.", setup.builderIssue, answer.row);
  if (answer.starts && answer.command === "run.primary" && setup.simulator === false) return notReady("The simulator is not ready.", setup.simulatorIssue, answer.row);
  // The other simulator can be the one that is missing, so the button still leads to the check, which says it.
  if (answer.command === LINT.command && setup.simulator === false) { const { args: _start, ...leads } = answer; return { ...leads, starts: false }; }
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
