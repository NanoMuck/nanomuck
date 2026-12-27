import type { Job } from "../types";
import type { MenuEntry } from "../ui/Menu";
import { ask } from "./ask";
import { TIMING_STEP } from "./nextStep";
import { listRuns, type TestListRecord } from "./testList";

/** How long a run may have gone on so that stopping it needs no question. */
const SHORT_MS = 60_000;

/** A run that can be stopped, as the overview, a job or the list of builds knows it. */
export type StopRun = { id: string; kind: string; status?: string; startedAt?: string | null; toStep?: string | null; block?: string | null; runOptions?: Job["runOptions"];
  stopping?: boolean; experiment?: unknown; support?: boolean };
const CHIP_BUILD = "chip build", TIMING_CHECK = "timing check", BLOCK = "build of the block ", TESTS = "tests";
const NAMES: Record<string, string> = { tests: TESTS, simulation: "simulation", analog_simulation: "SPICE simulation", monte_carlo: "Monte Carlo simulation", conditions: "test hot, cold, slow, fast", rtl_lint: "code check", layout_verification: "layout check",
  post_layout_simulation: "simulation with the wires", rc_transient: "simulation with the wires", characterization: "characterization", tapeout_signoff: "checks for the target" };
/** The digital checks share a kind: the id of a run begins with its name. */
const CHECKS: Record<string, string> = { formal: "proof", equivalence: "comparison with the reference", cdc: "clock and reset review", constraints: "draft of the timing file" };

/** What runs, in the question before it is stopped and on what stops it: "timing check". */
export function stopName(run: StopRun): string {
  const block = run.block ?? run.runOptions?.block; // the overview has it on the run, the job in its options
  if (run.kind === "asic_flow") return (run.toStep ?? run.runOptions?.toStep) === TIMING_STEP ? TIMING_CHECK : block ? `${BLOCK}${block}` : CHIP_BUILD;
  return (run.kind === "digital_verification" ? CHECKS[run.id.split("-")[0]!] : NAMES[run.kind]) ?? "run";
}

/** Whether this is a list of tests at work or one of its runs: to stop one stops the list. */
export const ofList = (list: TestListRecord | null | undefined, id: string): list is TestListRecord => listRuns(list) && (list.id === id || list.tests.some(test => test.jobId === id));

/** What can be stopped, with a list of tests as one thing in the place of its runs. It stands there between two tests, too. */
export function asOneRun(runs: readonly StopRun[], list: TestListRecord | null | undefined): StopRun[] {
  return listRuns(list) ? [...runs.filter(run => !ofList(list, run.id)), { id: list.id, kind: "tests", status: "running", startedAt: list.createdAt, stopping: list.stopping }] : [...runs];
}

/** The first rows in the menu of the big button: Stop for each run that goes on or waits. The runs of an experiment stand on its own page. */
export function stopRows<T extends StopRun>(runs: readonly T[], stop: (run: T) => void): MenuEntry[] {
  const going = runs.filter(run => (run.status === "running" || run.status === "queued") && !run.stopping && !run.experiment && !run.support);
  return going.length ? [...going.map((run): MenuEntry => ({ id: `stop-${run.id}`, label: `Stop the ${stopName(run)}`, onSelect: () => stop(run), gone: "This run has ended, or it is stopping already." })), { kind: "separator", id: "stop-rows" }] : [];
}

/** "20 minutes", "2 h 5 min": what is lost with the run. */
export function lasted(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return minutes < 60 ? `${minutes} minute${minutes === 1 ? "" : "s"}` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
}

/** What still happens with a build that was told to stop, from its log: its finished steps are copied first. Null: nobody stopped it, or it has ended. */
export function stopping(job: Pick<Job, "status" | "logs"> | null | undefined): string | null {
  if (job?.status !== "running" || !job.logs.includes("[nanomuck] Cancellation requested")) return null;
  return job.logs.some(line => line.startsWith("[nanomuck] Stopping. ")) ? "The finished steps are being copied into the project. This can take some minutes." : "The build is told to end.";
}

/** Stopping cannot be taken back: a run that has gone on for more than a minute asks once. True when it may be stopped. `label`: stopName. `also`: what else ends with it. */
export async function askToStop(run: { label: string; startedAt?: string | null; also?: string }, now = Date.now()): Promise<boolean> {
  const age = run.startedAt ? now - Date.parse(run.startedAt) : 0;
  if (!(age >= SHORT_MS)) return true; // not started, just started, or without a time
  const question = { title: `Stop the ${run.label}?`, yes: "Stop it", no: "Keep it running", danger: "yes" } as const;
  if (run.label === TESTS) return await ask({ ...question, yes: "Stop them", no: "Keep them running",
    message: [`They have run for ${lasted(age)}. The tests that have ended keep their results. The others can be run later.`, run.also].filter(Boolean).join(" ") }) === "yes";
  // A build and a timing check keep their finished steps in the project; other runs have nothing to keep.
  const keeps = run.label === CHIP_BUILD || run.label === TIMING_CHECK || run.label.startsWith(BLOCK);
  const after = [keeps ? `Its finished steps are kept to look at, but it cannot go on from there: the next ${run.label === TIMING_CHECK ? TIMING_CHECK : "build"} starts from the beginning.`
    : "Its result is lost and it cannot go on from here.", run.also].filter(Boolean).join(" ");
  return await ask({ ...question, message: `It has run for ${lasted(age)}. ${after}` }) === "yes";
}
