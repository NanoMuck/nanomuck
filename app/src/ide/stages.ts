/**
 * The stage bar (docs/UI_DESIGN_V2.md section 2): Write, Simulate, Build, Review. A stage is a preset of the layout
 * (`layout/regions.ts`) and a mark that says where the project is in the flow. This module is plain TypeScript: the marks
 * are a pure function of the saved run records, so nothing is "Passed" without a run that finished and was recorded.
 */
import type { PresetId } from "../layout/regions";
import type { ProjectResult, ProjectRun } from "../types";
import type { ChipStatus } from "../ui/Chip";
import { FINISHED, resultWord, reviewWord } from "./resultWords";
import { testsOf } from "./testList";

export type StageId = PresetId;
export interface StageDef { id: StageId; label: string; shortcut: string; /** One short sentence for the tooltip. */ about: string }
export const STAGES: readonly StageDef[] = [
  { id: "write", label: "Write", shortcut: "Alt+1", about: "Show the editor for the design, the testbench and the constraints." },
  { id: "simulate", label: "Simulate", shortcut: "Alt+2", about: "Show the panels for running the testbench and reading the waveform." },
  { id: "build", label: "Build", shortcut: "Alt+3", about: "Show the panels for turning the design into a chip layout." },
  { id: "review", label: "Review", shortcut: "Alt+4", about: "Show what the finished runs found." },
];
export const DEFAULT_STAGE: StageId = "write";
export const stageDef = (id: StageId): StageDef => STAGES.find(stage => stage.id === id)!;

/** A mark is one of the product's fixed status words, or nothing when the stage has no evidence to show. */
export type StageMarkStatus = ChipStatus | "none";
export interface StageMark {
  status: StageMarkStatus;
  /** One sentence: the run the mark rests on, or why there is none. It is the tooltip and part of the accessible name. */
  detail: string;
  /** Another word than the status has: a run that compared nothing is Finished. */
  label?: string;
}
export type StageMarks = Readonly<Record<StageId, StageMark>>;

export interface StageEvidence {
  runs: readonly Pick<ProjectRun, "id" | "kind" | "status" | "stage" | "accepted" | "missed" | "partial" | "createdAt" | "block" | "experiment" | "support">[];
  /**
   * The overview's results, one per kind, each of the project's own latest run: one reads "stale" when the files or the run's
   * settings digest differ from the project's, "review" when an accepted build has items nobody has waived.
   */
  results?: readonly (Pick<ProjectResult, "job" | "state" | "staleReason"> & Partial<Pick<ProjectResult, "kind" | "status" | "stage" | "createdAt" | "underlying" | "checked" | "detail" | "ending" | "parts">>)[];
  /** Errors and warnings the project's Problems list holds now. */
  findings: number;
  hasBench: boolean;
  hasAsic: boolean;
  /** The project is open and its saved results are not read yet: no stage has an answer. */
  reading?: boolean;
}

const LINT_KINDS: readonly string[] = ["rtl_lint"];
const SIMULATE_KINDS: readonly string[] = ["simulation", "analog_simulation", "layout_verification", "post_layout_simulation", "rc_transient", "digital_verification", "monte_carlo"];
const BUILD_KINDS: readonly string[] = ["asic_flow"];
/** The testbench of each domain: while it is out of date so is the stage, whatever else has passed since. */
const BENCH_KINDS: readonly string[] = ["simulation", "analog_simulation", "layout_verification"];
/** What a mark's sentence calls a run of each kind; the other kinds of the Simulate stage are named, so a failure says which. */
const NOUNS: Readonly<Record<string, string>> = { rtl_lint: "RTL lint", asic_flow: "build", digital_verification: "verification run", monte_carlo: "Monte Carlo run", layout_verification: "layout check",
  post_layout_simulation: "post-layout simulation", rc_transient: "extracted RC simulation" };

const stamp = (run: StageEvidence["runs"][number]) => { const time = run.createdAt ? Date.parse(run.createdAt) : NaN; return Number.isFinite(time) ? time : 0; };
/** The newest run of these kinds; on equal times the earlier entry of the list wins (the daemon lists runs newest first). */
export function latestRun(runs: StageEvidence["runs"], kinds: readonly string[]) {
  let best: StageEvidence["runs"][number] | undefined;
  for (const run of runs) if (kinds.includes(run.kind) && (!best || stamp(run) > stamp(best))) best = run;
  return best;
}

type Run = StageEvidence["runs"][number];
const active = (run: Run) => run.status === "running" || run.status === "queued";
/** Left over from a service that stopped (jobs/manager.py): nobody is running it and nobody knows how it ended. */
const interrupted = (run: Run) => run.stage === "owner_unavailable";
const sentenceStart = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

const NOT_ACCEPTED: StageMark = { status: "needs-review", label: "Not accepted", detail: "The build finished, but its checks did not accept it." };

function fromRun(noun: string, run: Run, build: boolean): StageMark {
  switch (run.status) {
    case "queued": return { status: "running", detail: `${sentenceStart(noun)} waits for its turn.` };
    case "running": return { status: "running", detail: `${sentenceStart(noun)} is running.` };
    case "failed": return interrupted(run) ? { status: "not-run", detail: `The last ${noun} was interrupted: its outcome is unknown.` }
      : { status: "failed", detail: `The last ${noun} failed.` };
    case "cancelled": return { status: "not-run", detail: `The last ${noun} was cancelled before it finished.` };
    case "succeeded":
      if (build && run.accepted === false) return NOT_ACCEPTED;
      if (build && run.partial) return { status: "needs-review", label: "Only in part", detail: "Only part of the flow ran." };
      if (build && run.missed) return { status: "passed", detail: "The last build completed: its enforced checks passed. A case that is only analysed missed a limit." };
      return { status: "passed", detail: `The last ${noun} passed.` };
    default: return { status: "not-run", detail: `How the last ${noun} ended is unknown.` }; // a damaged record, or one of a newer version
  }
}

/**
 * The runs that speak for the project itself, as the overview's results do: an experiment's candidate tries other settings, a
 * block build hardens one macro, and a tool install or lab run (`support`) checks nothing, so none says whether the project
 * passes. A saved result counts even when its run is older than the runs the service lists.
 */
function ownRuns({ runs, results }: StageEvidence): Run[] {
  const unlisted = (results ?? []).flatMap((result): Run[] => !result.kind || !result.job || !result.status || runs.some(run => run.id === result.job) ? []
    : [{ id: result.job, kind: result.kind, status: result.status as Run["status"], stage: result.stage, createdAt: result.createdAt }]);
  return [...runs.filter(run => !run.experiment && !run.block && !run.support), ...unlisted];
}

interface KindMark { run: Run; mark: StageMark; /** Out of date, and it had failed. */ failedThen: boolean; /** It ended well and compared nothing with anything. */ unchecked?: boolean; /** It stands for several tests. */ tests?: boolean }

/**
 * The mark of one kind. The overview says which run counts (a cancelled one hides no finished one) and what it is worth. Without a
 * result of this kind it is the newest full run that ended, else a run of part of the flow, else a cancelled one.
 */
function kindMark(kind: string, own: readonly Run[], results: StageEvidence["results"], build: boolean): KindMark | null {
  const mine = own.filter(run => run.kind === kind), row = results?.find(result => result.kind === kind && testsOf({ kind, parts: result.parts }));
  // The row speaks for several tests. No run does: the newest one can have passed while another test has not run at all.
  if (row) {
    const word = resultWord({ state: row.state, checked: row.checked, kind }), unchecked = row.state === "passed" && row.checked === false;
    return { run: mine.find(run => run.id === row.job) ?? latestRun(mine, [kind]) ?? { id: "", kind: "simulation", status: "cancelled", createdAt: "" }, tests: true, unchecked,
      failedThen: row.state === "stale" && row.underlying === "failed", mark: { status: word.status, detail: row.detail ?? "", ...(unchecked && { label: word.label }) } };
  }
  const counted = results?.find(result => result.kind === kind && result.job)?.job, ended = mine.filter(item => item.status !== "cancelled");
  const run = mine.find(item => item.id === counted) ?? latestRun(ended.filter(item => !item.partial), [kind]) ?? latestRun(ended, [kind]) ?? latestRun(mine, [kind]);
  if (!run) return null;
  const noun = NOUNS[kind] ?? "simulation";
  const saved = results?.find(result => result.job === run.id);
  let mark = fromRun(noun, run, build);
  // A proof that ended without its answer says nothing against the design. Only a broken rule does.
  if (mark.status === "failed" && saved?.ending && saved.ending !== "rule_broken") mark = { ...resultWord({ state: "failed", ending: saved.ending }), detail: saved.detail || mark.detail };
  const word = reviewWord(kind);
  if (mark.status === "passed" && saved?.state === "review") mark = { status: "needs-review", ...(word && { label: word }), detail: saved.detail || "The build has items to review." };
  const unchecked = mark.status === "passed" && saved?.state === "passed" && saved.checked === false;
  if (unchecked) mark = { ...FINISHED, detail: saved.detail || `The last ${noun} finished. Nothing was checked.` };
  if (mark.status === "passed" && saved?.state === "failed") mark = build ? NOT_ACCEPTED : { status: "failed", detail: saved.detail || `The last ${noun} failed.` };
  // The mark of a finished run whose inputs have changed since is "out of date", whatever it said then.
  if (saved?.state === "stale" && mark.status !== "not-run") {
    return { run, failedThen: saved.underlying === "failed", mark: { status: "out-of-date", detail: `The last ${noun} is out of date${saved.staleReason ? `: ${saved.staleReason}` : ""}.` } };
  }
  return { run, mark, failedThen: false, unchecked };
}

/** The two halves of a mixed project, each with a test of its own. */
const HALVES: Readonly<Record<string, string>> = { simulation: "digital simulation", analog_simulation: "SPICE simulation" };
/** In a project with both halves: the mark of the one that a pass of the other says nothing about, because it was not run or not finished. */
function silentHalf(marks: readonly KindMark[], declared: ReadonlySet<string>): StageMark | null {
  if (!Object.keys(HALVES).every(kind => declared.has(kind))) return null;
  const of = (kind: string) => marks.find(item => item.run.kind === kind), said = Object.keys(HALVES).filter(kind => (of(kind)?.mark.status ?? "not-run") !== "not-run");
  const kind = said.length === 1 && Object.keys(HALVES).find(name => name !== said[0]);
  if (!kind) return null;
  const mine = of(kind);
  return mine ? { ...mine.mark, detail: mine.mark.detail.replace("The last simulation", `The last ${HALVES[kind]}`) } : { status: "not-run", detail: `The ${HALVES[kind]} has not run yet.` };
}

/**
 * The mark of a stage, or null when the project has no run of its kinds. Anything running reads Running. A failure is never hidden
 * by a pass of another kind, nor is an out-of-date testbench or an out-of-date failure, a testbench that missed a limit or compared
 * nothing, or a half of a mixed project or one of several tests that was not run; otherwise the newest finished run decides.
 * The overview has a result for every kind the project declares: a failure of a kind whose section was removed is history, which
 * decides only while it is the newest outcome. A cancelled or interrupted run has no outcome and hides no other kind's.
 */
function stageOf(evidence: StageEvidence, own: readonly Run[], kinds: readonly string[], build = false): StageMark | null {
  const marks = kinds.flatMap(kind => kindMark(kind, own, evidence.results, build) ?? []);
  // Between two tests of a project no run is there, and the row still says which test it is.
  const testing = marks.find(item => item.tests && item.mark.status === "running");
  if (testing) return testing.mark;
  const going = evidence.runs.find(run => !run.experiment && !run.support && kinds.includes(run.kind) && active(run));
  if (going) return fromRun(NOUNS[going.kind] ?? "simulation", going, build);
  const declared = new Set((evidence.results ?? []).flatMap(result => result.kind ?? []));
  const held = marks.filter(item => declared.size === 0 || declared.has(item.run.kind));
  const bench = held.filter(item => BENCH_KINDS.includes(item.run.kind));
  const hidden = bench.filter(item => item.unchecked).map(item => bench.length < 2 || item.tests ? item : { ...item, mark: { ...item.mark, detail: `The last ${HALVES[item.run.kind] ?? NOUNS[item.run.kind]} finished, but nothing in it was checked.` } });
  const wrong = [
    held.filter(item => item.mark.status === "failed"),
    held.filter(item => item.mark.status === "out-of-date" && (item.failedThen || BENCH_KINDS.includes(item.run.kind))),
    bench.filter(item => item.mark.status === "needs-review"),
    hidden,
    held.filter(item => item.tests && item.mark.status === "not-run"),
  ].find(list => list.length > 0);
  const silent = wrong || build ? null : silentHalf(held, declared);
  if (silent) return silent;
  const first = wrong ?? [
    marks.filter(item => item.mark.status !== "not-run"),
    marks,
  ].find(list => list.length > 0);
  return first ? first.reduce((best, item) => stamp(item.run) > stamp(best.run) ? item : best).mark : null;
}

/** One mark per stage, from the saved run records only. */
export function stageMarks(evidence: StageEvidence): StageMarks {
  if (evidence.reading) return Object.fromEntries(STAGES.map(stage => [stage.id, { status: "none", detail: "Reading the saved results." }])) as unknown as StageMarks;
  const own = ownRuns(evidence);
  const write: StageMark = stageOf(evidence, own, LINT_KINDS) ?? { status: "none", detail: "No lint result is recorded." };
  const simulate: StageMark = !evidence.hasBench ? { status: "none", detail: "This project defines no simulation." }
    : stageOf(evidence, own, SIMULATE_KINDS) ?? { status: "not-run", detail: "No simulation is recorded yet." };
  const chip = stageOf(evidence, own, BUILD_KINDS, true);
  const blocks = evidence.runs.some(run => run.block && !run.experiment);
  const build: StageMark = chip ?? (!evidence.hasAsic ? { status: "none", detail: "This project has no chip build yet." }
    : { status: "not-run", detail: blocks ? "No build of the whole chip is recorded yet." : "No build is recorded yet." });
  let review: StageMark;
  if (!chip) review = { status: "none", detail: "There is no build to review yet." };
  else if (build.status === "running") review = { status: "none", detail: "A build is running." };
  else if (build.status === "not-run") review = { status: "none", detail: "There is no finished build to review yet." };
  else if (build.status === "out-of-date") review = { status: "out-of-date", detail: "The build to review is out of date." };
  else if (build.status === "failed") review = { status: "needs-review", detail: "The build failed: its evidence shows where." };
  else if (build.status === "needs-review" || evidence.findings > 0) review = { status: "needs-review", detail: evidence.findings > 0 ? `${evidence.findings} finding${evidence.findings === 1 ? "" : "s"} to review.` : build.detail, ...(!evidence.findings && build.label && { label: build.label }) };
  else review = { status: "passed", detail: "The last build has no findings." };
  return { write, simulate, build, review };
}

/** The accessible name of a stage button: the stage, then its mark in words. */
export function stageLabel(stage: StageDef, mark: StageMark): string {
  const word = mark.status === "none" ? "" : mark.label?.toLowerCase() ?? ({ passed: "passed", "needs-review": "needs review", failed: "failed", running: "running", "not-run": "not run", "out-of-date": "out of date" } satisfies Record<ChipStatus, string>)[mark.status];
  return word ? `${stage.label}, ${word}` : stage.label;
}

/* ---- the stage a project was left in (per project; the layouts themselves are per project and stage) ---- */
export const stageKey = (project: string) => `nanomuck.stage.v1:${project}`;
export const isStage = (value: unknown): value is StageId => typeof value === "string" && STAGES.some(stage => stage.id === value);
export function loadStage(project: string, storage: Pick<Storage, "getItem"> | undefined = safeStorage()): StageId {
  try { const value = storage?.getItem(stageKey(project)); return isStage(value) ? value : DEFAULT_STAGE; } catch { return DEFAULT_STAGE; }
}
export function saveStage(project: string, stage: StageId, storage: Pick<Storage, "setItem"> | undefined = safeStorage()): void {
  try { storage?.setItem(stageKey(project), stage); } catch { /* storage unavailable: the project opens in Write next time */ }
}
function safeStorage(): Storage | undefined { try { return globalThis.localStorage; } catch { return undefined; } }
