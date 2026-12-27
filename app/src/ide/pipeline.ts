import { formatWhen } from "./dates";
import { TIMING_STEP } from "./nextStep";
// Types and pure helpers for the RTL-to-GDSII pipeline record served by nanomuckd
// (daemon/nanomuckd/pipeline.py). The daemon derives the record from the job records
// and the LibreLane run directory, so it can always be rebuilt after a restart.

export type StageState =
  | "passed" | "review" | "failed" | "running" | "pending" | "unknown"
  | "cancelled" | "skipped" | "not_reached" | "not_run";

export type OutcomeState =
  | "passed" | "review" | "failed" | "running" | "not_run"
  | "cancelled" | "not_applicable" | "not_established" | "self_reported";

export interface PipelineArtifact {
  name: string;
  step: string | null;
  /** Project-relative path; fetch it through the job artifact route with `jobId`. */
  path: string;
  bytes: number | null;
  mediaType: string;
  role: string;
  jobId: string | null;
  sha256?: string | null;
}

export interface PipelineStep {
  index: number;
  id: string | null;
  name: string;
  slug: string;
  stage: string;
  flowStage: string;
  state: "completed" | "running" | "failed" | "incomplete" | "skipped" | "cancelled" | "interrupted";
  seconds: number | null;
  directory: string;
  /** What LibreLane wrote while the step failed or was stopped (the daemon joins its lines with "; "). */
  message?: string;
  /** What to try next for a step that did not finish. */
  hint?: string | null;
}

export interface PipelineCheck {
  id: string | null;
  label: string | null;
  status: "passed" | "failed" | "missing" | "review" | "not_performed" | null;
  required: boolean;
  detail: string;
  step: string | null;
  /** What to try next; present only for a check that did not pass. */
  hint: string | null;
}

export interface PipelineMetric { key: string; label: string; value: number; unit: string }

export interface PipelineStage {
  id: string;
  label: string;
  meaning: string;
  state: StageState;
  detail: string;
  jobId: string | null;
  steps: PipelineStep[];
  checks: PipelineCheck[];
  metrics: PipelineMetric[];
  artifacts: PipelineArtifact[];
  artifactsTruncated: number;
  seconds: number | null;
  startedAt: string | null;
  completedAt: string | null;
  /** Why the result no longer describes the current files ("design files changed since"). */
  stale?: string;
  /** What to try next for a failed or review stage. */
  hint?: string | null;
  /** The simulation of a project with several tests: each of them, in the order of the project file. */
  tests?: { name: string; state: StageState; detail: string; jobId: string | null }[];
}

export interface PipelineOutcome {
  id: "build" | "target" | "external";
  label: string;
  meaning: string;
  state: OutcomeState;
  detail: string;
  counts?: Record<string, number>;
  /** Accepted, and a limit was missed in a case that is only analysed. */
  missed?: boolean;
  scope?: "fabrication" | "learning";
  target?: string | null;
  stale?: string | boolean | null;
  check?: PipelineCheck;
  record?: ExternalRecord | null;
  /** What to try next when the build did not produce evidence. */
  hint?: string | null;
}

export interface ExternalRecord {
  schemaVersion: number;
  jobId: string;
  status: "submitted" | "accepted" | "rejected";
  reference: string;
  notes: string;
  recordedAt: string;
  recordedBy: string;
  gdsSha256: string | null;
  verifiedByNanoMuck: false;
}

export interface PipelineTechnology {
  pdk: string | null;
  scl: string | null;
  flow: string;
  recordedPdk: string | null;
  known: boolean;
  title?: string;
  process?: string;
  status?: string;
  fabricable?: boolean;
  pinnedRevision?: string | null;
  digital?: { status: string; detail: string } | null;
  notes?: string[];
  checksRecorded?: string[];
  foundryDeck?: string | null;
  scope?: string;
}

export interface PipelineGds {
  jobId: string;
  path: string;
  name: string;
  bytes: number;
  sha256: string | null;
  top: string | null;
}

export interface PipelineManifest {
  schemaVersion: number;
  id: string;
  projectRoot: string;
  descriptorPath: string;
  createdAt: string;
  completedAt: string | null;
  status: "running" | "succeeded" | "failed" | "cancelled" | "interrupted";
  phase: "simulation" | "build" | "done";
  options: { simulate: boolean; toStep: string | null };
  /** The tests of a project with several of them, and the run that each has in this build. */
  tests?: { name: string; jobId: string | null }[];
  simulationJobId: string | null;
  asicJobId: string | null;
  flow?: string;
  error: string | null;
  /** True when a Cancel was pressed that did not end the run (the build had already finished). */
  cancelRequested?: boolean;
}

export interface PipelineRecord {
  schemaVersion: number;
  id: string | null;
  source: "pipeline" | "build" | "simulation";
  link: "pipeline" | "fingerprint" | "none";
  projectName: string | null;
  top: string | null;
  flow: string | null;
  pdk: string | null;
  scl: string | null;
  createdAt: string | null;
  completedAt: string | null;
  status: "running" | "failed" | "cancelled" | "not_run" | "stale" | "review" | "passed" | "incomplete";
  stale: string | null;
  jobs: { simulation: string | null; build: string | null };
  /** How the build job ended as far as the daemon knows ("interrupted": it was running when the daemon stopped). */
  buildStatus?: "queued" | "running" | "succeeded" | "failed" | "cancelled" | "interrupted" | null;
  /** What a build in line waits for, as the service says it. Null: it does not wait. */
  waits?: string | null;
  /** What a build does after the last step of its tool, and since when. Null: the running stage says it. */
  now?: { text: string; since: string } | null;
  /** How long the build stood in line. */
  waitedSeconds?: number;
  /** Where the steps were read from: the saved run, the runtime's working space (a build still going, or lost), or nowhere. */
  stepsSource?: "project" | "runtime" | "none";
  manifest: PipelineManifest | null;
  stages: PipelineStage[];
  /** The tests of a project with several of them, while they run for this record. Until the first has a run, `jobs` names one from before. */
  testList?: { id: string; createdAt: string; stopping?: boolean };
  outcomes: PipelineOutcome[];
  tools: Record<string, string>;
  technology: PipelineTechnology;
  gds: PipelineGds | null;
  command: string[] | null;
}

export interface PipelineRunSummary {
  id: string;
  source: "pipeline" | "build";
  createdAt: string | null;
  status: string | null;
  buildJobId: string | null;
  simulationJobId: string | null;
  buildStatus?: PipelineRecord["buildStatus"];
  waitedSeconds?: number;
  partial: boolean;
  /** The step it was asked to stop after. */
  toStep?: string | null;
}

// --- GDS viewer API (daemon/nanomuckd/gds_view.py) ------------------------------------

export interface GdsLayerInfo {
  layer: number;
  datatype: number;
  /** "layer/datatype", the key used by the window request and by the PDK palette. */
  key: string;
  name: string;
  color: string;
  /** Flattened shape count; null when the file is too large to count. */
  shapes: number | null;
}

export interface GdsInfo {
  file: string;
  bytes: number;
  top: string;
  topCells: string[];
  dbuUm: number;
  cells: number;
  /** [x0, y0, x1, y1] in micrometres. */
  bboxUm: [number, number, number, number];
  layers: GdsLayerInfo[];
  /** "pdk" when names and colours come from the selected PDK's own layer-properties file. */
  palette: "pdk" | "generated";
  /** Where the names come from, or why there are none, as one sentence without the full stop. */
  paletteNote?: string;
}

export interface GdsWindowLayer {
  key: string;
  layer: number;
  datatype: number;
  /** [x0, y0, x1, y1] rectangles in micrometres. */
  boxes: [number, number, number, number][];
  /** Each polygon is a list of rings (hull first, then holes) of flat [x, y, x, y, ...]. */
  polygons: number[][][];
  skippedSmall: number;
  /** There are at least that many: the count of a very large array ends early. */
  skippedMore?: boolean;
}

export interface GdsWindow {
  windowUm: [number, number, number, number];
  minSizeUm: number;
  layers: GdsWindowLayer[];
  shapes: number;
  /** True when the answer was cut short: the viewer should ask the user to zoom in. */
  truncated: boolean;
  /**
   * What cut it short: "shapes" (the shape budget), "vertices" (the polygon-corner budget) or "work" (too many
   * shapes to examine in time). Null when nothing was cut; absent in an answer from an older daemon.
   */
  limit?: "shapes" | "vertices" | "work" | null;
  /** Set when the view held too much: only shapes from this size on are in the answer, in every layer alike. */
  drawnSizeUm?: number | null;
  /** Cell outlines; empty unless the request asked for them (`cells`). */
  instances: { cell: string; bbox: [number, number, number, number] }[];
  /** True when more cell instances touch the window than `instances` holds. */
  instancesTruncated?: boolean;
}

// --- helpers -----------------------------------------------------------------------------

export const STATE_LABEL: Record<StageState, string> = {
  passed: "Passed", review: "Needs review", failed: "Failed", running: "Running",
  pending: "Waiting", unknown: "Not confirmed", cancelled: "Cancelled", skipped: "Skipped", not_reached: "Not reached",
  not_run: "Not run",
};

export const OUTCOME_LABEL: Record<OutcomeState, string> = {
  passed: "Passed", review: "Accepted, needs review", failed: "Failed", running: "Running",
  cancelled: "Cancelled", not_run: "Not run", not_applicable: "Not applicable", not_established: "Not established",
  self_reported: "Self-reported",
};

/** The visual tone of a state: ok (green), warn (amber), bad (red), idle (neutral), busy. */
export function stateTone(state: StageState | OutcomeState): "ok" | "warn" | "bad" | "idle" | "busy" {
  if (state === "passed") return "ok";
  if (state === "review" || state === "self_reported") return "warn";
  if (state === "failed") return "bad";
  if (state === "running") return "busy";
  return "idle";
}

export function formatSeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "";
  if (seconds < 0.05) return "<0.1 s";
  if (seconds < 9.95) return `${seconds.toFixed(1)} s`;
  // Round once, then split: 119.7 s is "2 min 0 s", never "1 min 60 s".
  const total = Math.round(seconds);
  if (total < 60) return `${total} s`;
  const minutes = Math.floor(total / 60);
  return `${minutes} min ${total - minutes * 60} s`;
}

/** Counts of stages by state, for the header ("9 passed · 2 need review · 1 failed"). */
export function countStates(stages: PipelineStage[]): Partial<Record<StageState, number>> {
  const counts: Partial<Record<StageState, number>> = {};
  for (const stage of stages) counts[stage.state] = (counts[stage.state] ?? 0) + 1;
  return counts;
}

/** The first stage that failed, which is where to look first. */
export function firstFailure(record: PipelineRecord): PipelineStage | null {
  return record.stages.find(stage => stage.state === "failed") ?? null;
}

export function isTerminal(status: PipelineManifest["status"] | string | null | undefined): boolean {
  return status !== "running" && status !== "queued";
}

// --- presentation helpers (PipelinePanel) -------------------------------------------------
// Pure functions over the record: the panel never recomputes a verdict, it only chooses
// words, tones and order. Nothing here changes what the daemon recorded.

export type Tone = "ok" | "warn" | "bad" | "idle" | "busy";
export type StepState = PipelineStep["state"];
export type CheckStatus = NonNullable<PipelineCheck["status"]>;
export type RecordStatus = PipelineRecord["status"];
export type ExternalStatus = ExternalRecord["status"];

/** How often the panel re-reads a run that is still going. */
export const PIPELINE_POLL_MS = 1500;

/** Stage states from the most to the least urgent: the order the header counts them in. */
export const STATE_ORDER: readonly StageState[] = [
  "failed", "cancelled", "review", "running", "pending", "unknown", "passed", "skipped", "not_reached", "not_run",
];

/** A state as a count noun: "8 passed", "2 need review". */
export const STATE_COUNT_LABEL: Record<StageState, string> = {
  passed: "passed", review: "need review", failed: "failed", running: "running",
  pending: "waiting", unknown: "not confirmed", cancelled: "cancelled", skipped: "skipped", not_reached: "not reached",
  not_run: "not run",
};

/** What each stage state means; shown as the legend under the stage list. */
export const STATE_MEANING: Record<StageState, string> = {
  passed: "The stage ran and every check recorded for it passed.",
  review: "The stage ran; at least one item needs your judgement.",
  failed: "The stage ran and failed, or stopped part-way.",
  running: "The stage is running now.",
  pending: "The stage is waiting for an earlier stage to finish.",
  unknown: "Its step files cannot be read, so nothing confirms what it did.",
  cancelled: "You stopped the run during this stage.",
  skipped: "The stage was deliberately left out of this run.",
  not_reached: "An earlier stage failed or the run stopped before this one.",
  not_run: "No result is recorded for this stage.",
};

/** The stage states present in a record with their counts, most urgent first. */
export function stateCounts(stages: PipelineStage[]): { state: StageState; count: number; label: string }[] {
  const counts = countStates(stages);
  return STATE_ORDER.flatMap(state => {
    const count = counts[state] ?? 0;
    return count > 0 ? [{ state, count, label: `${count} ${STATE_COUNT_LABEL[state]}` }] : [];
  });
}

// The header names what was judged. "Passed" on its own would read as "the run passed": only the build
// checks are judged, and the daemon says review or passed only when they were (UI-03). A partial run, or a
// simulation with no build of these files, is "Incomplete": it has results for some stages and no verdict.
export const RECORD_STATUS_LABEL: Record<RecordStatus, string> = {
  running: "Running", failed: "Failed", cancelled: "Cancelled", not_run: "Not run", stale: "Out of date",
  review: "Build checks passed, needs review", passed: "Build checks passed", incomplete: "Incomplete",
};

/** The rest of a stage state's meaning, for the (i) beside it (40 words at most). */
export const STATE_MEANING_MORE: Partial<Record<StageState, string>> = {
  unknown: "The run's own record says this stage happened, but its step files cannot be read: still in the runtime's working space, lost with the daemon, or removed. Nothing confirms what it did or whether its checks passed.",
};

export const RECORD_STATUS_NOTE: Record<RecordStatus, string> = {
  running: "A run is in progress.",
  failed: "A stage failed, or a check is open.",
  cancelled: "You stopped this run. It says nothing about the design.",
  not_run: "Nothing has run yet.",
  stale: "The files or settings changed since this run.",
  review: "Build checks passed; some items need your review. Not a fabrication acceptance.",
  passed: "Every required build check passed. Not a fabrication acceptance.",
  incomplete: "No overall verdict: the build checks were not judged.",
};

/** For a timing check that runs or waits: its later stages read "Waiting" until it ends, and they never come. */
export const TIMING_RUN_NOTE = "It makes the gates and times them, then it ends. The stages of the layout do not run.";

/** What the short note leaves out, for the (i) beside it (40 words at most). */
export const RECORD_STATUS_DETAIL: Partial<Record<RecordStatus, string>> = {
  review: "The build checks were judged and every required check passed; some items need your review. That is not a target precheck result and not a fabrication acceptance.",
  passed: "Every required build check passed. That is not a target precheck result and not a fabrication acceptance.",
  incomplete: "The run stopped early on request, or only a simulation is recorded, so the build checks were not judged for it.",
};

/**
 * The status the header may show. The daemon says "review" or "passed" only for a build whose checks were judged
 * (UI-03); a record that claims one while its own build-checks outcome says nothing was judged (a partial run, a
 * simulation with no build, a record from a daemon that did not know the difference) is shown as incomplete, so
 * the header never says more than the Build checks card under it.
 */
export function effectiveStatus(record: Pick<PipelineRecord, "status" | "outcomes">): RecordStatus {
  if (record.status !== "passed" && record.status !== "review") return record.status;
  const build = record.outcomes.find(outcome => outcome.id === "build");
  return build && (build.state === "passed" || build.state === "review") ? record.status : "incomplete";
}

export function recordTone(status: RecordStatus): Tone {
  if (status === "passed") return "ok";
  if (status === "review" || status === "stale") return "warn";
  if (status === "failed") return "bad";
  if (status === "running") return "busy";
  return "idle";
}

export const CHECK_STATUS_LABEL: Record<CheckStatus, string> = {
  passed: "Passed", failed: "Failed", missing: "Missing", review: "Needs review", not_performed: "Not performed",
};

const CHECK_COUNT_LABEL: Record<CheckStatus, string> = {
  passed: "passed", failed: "failed", missing: "missing", review: "need review", not_performed: "not performed",
};

export function checkTone(status: PipelineCheck["status"] | undefined): Tone {
  if (status === "passed") return "ok";
  if (status === "review") return "warn";
  if (status === "failed" || status === "missing") return "bad";
  return "idle";
}

/** The build outcome's check counts as text: "2 need review · 13 passed". */
export function checkCountSummary(counts: Record<string, number> | undefined): string {
  if (!counts) return "";
  const order: CheckStatus[] = ["failed", "missing", "review", "passed", "not_performed"];
  return order.filter(status => (counts[status] ?? 0) > 0)
    .map(status => `${counts[status]} ${CHECK_COUNT_LABEL[status]}`).join(" · ");
}

export const STEP_STATE_LABEL: Record<StepState, string> = {
  completed: "Completed", running: "Running", failed: "Failed", incomplete: "Did not finish",
  skipped: "Skipped", cancelled: "Cancelled", interrupted: "Interrupted",
};

export function stepTone(state: StepState): Tone {
  if (state === "completed") return "ok";
  if (state === "running") return "busy";
  if (state === "failed") return "bad";
  if (state === "skipped" || state === "cancelled") return "idle";
  return "warn";
}

/** LibreLane's own lines for a step; the daemon joined them with "; ". */
export function messageLines(message: string | null | undefined): string[] {
  return (message ?? "").split(/;\s+/).map(line => line.trim()).filter(Boolean);
}

/** A sentence that ends in LibreLane's own quoted lines, split into the sentence and those lines. */
export function splitQuoted(detail: string): { head: string; lines: string[] } {
  const marker = "LibreLane says:";
  const at = detail.indexOf(marker);
  if (at < 0) return { head: detail, lines: [] };
  return { head: detail.slice(0, at).trim(), lines: messageLines(detail.slice(at + marker.length)) };
}

/** A stage's detail without LibreLane's quoted lines, which the step list shows line by line. */
/** How the service begins the detail of a simulation that is older than the build and ran on the same files. */
const SAME_FILES = "Passed with the files of this build";
type Timed = Pick<PipelineStage, "detail"> & Partial<Pick<PipelineStage, "completedAt">>;
/** The detail of a stage; for such a simulation with its time: "Passed with the files of this build, 23 Dec 17:41." */
export function timedDetail({ detail, completedAt }: Timed): string {
  const when = detail.startsWith(`${SAME_FILES}.`) && formatWhen(completedAt);
  return when ? detail.replace(SAME_FILES, `${SAME_FILES}, ${when}`) : detail;
}
export function plainDetail(stage: Timed & Pick<PipelineStage, "steps">): string {
  let detail = timedDetail(stage);
  for (const step of stage.steps) {
    if (step.message) detail = detail.replace(` LibreLane says: ${step.message}`, "");
  }
  return detail.trim();
}

/** The order the three outcomes are always shown in. They are never merged or derived from each other. */
export const OUTCOME_ORDER: readonly PipelineOutcome["id"][] = ["build", "target", "external"];

export function orderedOutcomes(record: Pick<PipelineRecord, "outcomes">): PipelineOutcome[] {
  return OUTCOME_ORDER.flatMap(id => record.outcomes.filter(outcome => outcome.id === id).slice(0, 1));
}

export const EXTERNAL_STATUS_LABEL: Record<ExternalStatus, string> = {
  submitted: "Submitted, no decision yet",
  accepted: "Accepted by the operator",
  rejected: "Rejected by the operator",
};

/** The reason a string-valued staleness gives; booleans carry no reason of their own. */
export function staleReason(stale: string | boolean | null | undefined): string | null {
  return typeof stale === "string" && stale ? stale : null;
}

/** True when no run, simulation or pipeline has ever been recorded for the project. */
export function hasNoRun(record: PipelineRecord): boolean {
  return record.status === "not_run" && !record.jobs.build && !record.jobs.simulation && !record.manifest;
}

/** True while the run behind this record is still executing. */
export function isLive(record: PipelineRecord | null | undefined): boolean {
  if (!record) return false;
  return record.manifest?.status === "running" || record.status === "running";
}

export function runningStage(stages: PipelineStage[]): PipelineStage | null {
  return stages.find(stage => stage.state === "running") ?? null;
}

/** "Stage 5 of 10: Routing · 2 min 14 s elapsed" for a live run; before a stage starts, how long it has been starting. */
export function runProgress(stages: readonly PipelineStage[], startedAt: string | null | undefined, now: number): string {
  const index = stages.findIndex(stage => stage.state === "running");
  const started = startedAt ? Date.parse(startedAt) : Number.NaN;
  const elapsed = Number.isFinite(started) ? ` · ${formatSeconds(Math.max(0, Math.round((now - started) / 1000)))} elapsed` : "";
  if (index < 0) return `Starting · ${stages.length} ${stages.length === 1 ? "stage" : "stages"}${elapsed}`;
  return `Stage ${index + 1} of ${stages.length}: ${stages[index]!.label}${elapsed}`;
}

/**
 * The stages as the panel shows them. A stage with no recorded result reads as waiting while
 * its run is live, as skipped when the run asked not to simulate, and as not reached when the
 * run stopped before the build was created; a simulation that was matched to the build by its
 * identical files says it was run separately. The record itself is never changed.
 */
export function displayStages(record: PipelineRecord): PipelineStage[] {
  const manifest = record.manifest;
  const live = manifest?.status === "running";
  const stopped = manifest !== null && manifest.status !== "running" && manifest.status !== "succeeded";
  return record.stages.map((stage): PipelineStage => {
    if (stage.id === "simulation" && record.link === "fingerprint" && stage.jobId
        && stage.state !== "not_run" && stage.state !== "skipped") {
      return {
        ...stage,
        detail: `${stage.detail} Run separately. It is matched to the build by its identical source files.`.trim(),
      };
    }
    if (!manifest || stage.state !== "not_run") return stage;
    if (stage.id === "simulation" && !manifest.options.simulate) {
      return { ...stage, state: "skipped", detail: "Simulation was turned off for this run." };
    }
    if (live) {
      return { ...stage, state: "pending", detail: "Waiting for the run to reach this stage." };
    }
    if (stopped && !record.jobs.build && stage.id !== "simulation" && stage.id !== "inputs") {
      return {
        ...stage,
        state: "not_reached",
        detail: manifest.status === "cancelled" ? "The run was cancelled before this stage."
          : manifest.error ? `The run stopped before the build started: ${manifest.error}`
          : "An earlier stage failed or the run was stopped before this one.",
      };
    }
    return stage;
  });
}

/**
 * Whether the run was asked to stop early, after which LibreLane step, and whether it did stop there.
 * `reached` is true only for a run that ended as requested (a succeeded pipeline run, or a build the run
 * list marks partial): a run that failed or was cancelled on the way to its stop step was *set* to stop
 * there but did not, and must not be described as having stopped by request (UI-06).
 */
export function partialRun(record: PipelineRecord, summary?: Pick<PipelineRunSummary, "partial"> | null):
  { partial: boolean; toStep: string | null; reached: boolean } {
  const toStep = record.manifest?.options.toStep ?? null;
  const partial = Boolean(toStep) || summary?.partial === true;
  const reached = partial && (summary?.partial === true || record.manifest?.status === "succeeded");
  return { partial, toStep, reached };
}

/**
 * One sentence on how a run ended, for the live region: the status text is cleared while nothing is
 * running, and a screen reader user who pressed Run needs to be told the run is over and how it ended (UI-11).
 */
export function describeOutcome(record: PipelineRecord): string {
  const manifest = record.manifest;
  const failed = firstFailure(record);
  if (manifest?.status === "cancelled" || record.buildStatus === "cancelled" || record.status === "cancelled")
    return `Run cancelled.${failed ? ` ${failed.label} had failed before.` : ""}`;
  if (manifest?.status === "interrupted") return "Run interrupted: the daemon stopped, so its outcome is unknown.";
  if (record.status === "failed") {
    if (failed) return `Run failed at ${failed.label}.`;
    return manifest?.error ? `Run failed: ${manifest.error}` : "Run failed.";
  }
  const late = manifest?.cancelRequested ? " The cancel arrived after the build had finished, so the build was not stopped." : "";
  const status = effectiveStatus(record);
  if (status === "incomplete" && manifest?.options.toStep === TIMING_STEP) return "The timing check is finished.";
  return `Run finished: ${RECORD_STATUS_LABEL[status] ?? status}.${late}`;
}

/** The stop-after choices: the id LibreLane knows a step by, with a plain label. */
export const STOP_AFTER_OPTIONS: readonly { value: string; label: string }[] = [
  { value: "", label: "Whole flow" },
  { value: "Yosys.Synthesis", label: "Synthesis (Yosys.Synthesis)" },
  { value: "OpenROAD.STAPrePNR", label: "Timing before layout (OpenROAD.STAPrePNR)" },
  { value: "OpenROAD.Floorplan", label: "Floorplan (OpenROAD.Floorplan)" },
  { value: "OpenROAD.GlobalPlacement", label: "Placement (OpenROAD.GlobalPlacement)" },
  { value: "OpenROAD.CTS", label: "Clock tree (OpenROAD.CTS)" },
  { value: "OpenROAD.DetailedRouting", label: "Routing (OpenROAD.DetailedRouting)" },
];

export function stopAfterLabel(step: string): string {
  return STOP_AFTER_OPTIONS.find(option => option.value === step)?.label ?? step;
}

const TOOL_LABELS: Record<string, string> = {
  librelane: "LibreLane", yosys: "Yosys", openroad: "OpenROAD", klayout: "KLayout", magic: "Magic",
  netgen: "Netgen", verilator: "Verilator", ngspice: "ngspice", pdk: "PDK",
};
const TOOL_ORDER = ["librelane", "yosys", "openroad", "klayout", "magic", "netgen", "verilator", "ngspice", "pdk"];

export function toolLabel(key: string): string {
  return TOOL_LABELS[key.toLowerCase()] ?? key;
}

/** The exact tool versions recorded with the run, flow first, the PDK last, the rest by name. */
export function orderedTools(tools: Record<string, string>): { key: string; label: string; version: string }[] {
  const rank = (key: string) => {
    const index = TOOL_ORDER.indexOf(key.toLowerCase());
    return index < 0 ? TOOL_ORDER.length : index;
  };
  return Object.entries(tools)
    .filter(([, version]) => Boolean(version))
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([key, version]) => ({ key, label: toolLabel(key), version }));
}

const ROLE_LABEL: Record<string, string> = {
  gds: "Layout (GDSII)", lef: "Abstract (LEF)", netlist: "Netlist", odb: "OpenROAD database", def: "DEF",
  sdc: "Constraints", spef: "Parasitics (SPEF)", liberty: "Timing library", spice: "SPICE", metrics: "Metrics",
  image: "Image", config: "Resolved settings", evidence: "Build evidence", log: "Log", report: "Report",
  "step-file": "Step file", source: "Source", waveform: "Waveform",
};

export function roleLabel(role: string): string {
  return ROLE_LABEL[role] ?? role;
}

function secondsBetween(start: string | null | undefined, end: string | null | undefined): number | null {
  if (!start || !end) return null;
  const seconds = (Date.parse(end) - Date.parse(start)) / 1000;
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

/** A stage's own time when the daemon summed its steps, else the span between its job's stamps. */
export function stageSeconds(stage: Pick<PipelineStage, "seconds" | "startedAt" | "completedAt">): number | null {
  if (stage.seconds !== null && stage.seconds !== undefined) return stage.seconds;
  return secondsBetween(stage.startedAt, stage.completedAt);
}

/** The time a run worked: what its build stood in line does not count. Null: it has not ended, or never began. */
export function runSeconds(record: Pick<PipelineRecord, "createdAt" | "completedAt" | "waitedSeconds">): number | null {
  const waited = record.waitedSeconds ?? 0, all = secondsBetween(record.createdAt, record.completedAt);
  return all === null || (waited > 0 && all <= waited) ? null : all - waited;
}

/** From when on the time of a run counts: later by the time its build stood in line. Null while it waits. */
export function countsFrom(run: { createdAt: string | null; buildStatus?: PipelineRecord["buildStatus"]; waitedSeconds?: number }): string | null {
  const asked = run.createdAt ? Date.parse(run.createdAt) : Number.NaN;
  return run.buildStatus === "queued" || !Number.isFinite(asked) ? null : new Date(asked + (run.waitedSeconds ?? 0) * 1000).toISOString();
}

/** The one date form (see ide/dates.ts): "12 Oct 03:14" in the viewer's time zone. */
export { formatWhen };

/** The run picker's text: "12 Oct 03:14 · pipeline · succeeded", with partial runs marked. A timing check is no part of a build. */
export function describeRun(run: PipelineRunSummary): string {
  const timing = run.toStep === TIMING_STEP;
  const parts = [formatWhen(run.createdAt) || run.id, timing ? "timing check" : run.source === "pipeline" ? "pipeline" : "build", run.status ?? "unknown"];
  if (run.partial && !timing) parts.push("partial");
  return parts.join(" · ");
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

export function shortHash(hash: string | null | undefined, length = 12): string {
  return hash ? hash.slice(0, length) : "";
}

const PREFIXED = new Set(["W", "A", "F", "s", "m"]);
/** A metric as "5.444 ns": four significant digits, exponent form for tiny values; a small power, current or time as "0.441 mW". */
export function formatMetric(metric: Pick<PipelineMetric, "value" | "unit">): string {
  const { value, unit } = metric;
  let text: string;
  const size = Math.abs(value);
  if (PREFIXED.has(unit) && size >= 1e-16 && size < 0.1) {
    const [prefix, one] = ([["m", 1e-3], ["µ", 1e-6], ["n", 1e-9], ["p", 1e-12]] as const).find(([, step]) => size >= 0.1 * step) ?? ["f", 1e-15];
    return `${Number((value / one).toPrecision(3))} ${prefix}${unit}`;
  }
  if (!Number.isFinite(value) || Number.isInteger(value)) text = String(value);
  else if (Math.abs(value) >= 0.001 && Math.abs(value) < 1e6) text = String(Number(value.toPrecision(4)));
  else text = value.toExponential(2);
  return unit ? `${text} ${unit}` : text;
}
