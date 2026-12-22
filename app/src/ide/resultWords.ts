import type { ProjectOverview, ProjectResult, ResultState } from "../types";
import type { ChipStatus } from "../ui/Chip";

/** What the service says of a run after reading its report. The window shows it and judges nothing from the exit code. */
export interface Verdict { state: ResultState; checked?: boolean; short?: string }
export interface ResultWord { status: ChipStatus; label: string }

const WORDS: Record<ResultState, ResultWord> = {
  not_run: { status: "not-run", label: "Not run" },
  running: { status: "running", label: "Running" },
  passed: { status: "passed", label: "Passed" },
  review: { status: "needs-review", label: "Needs review" },
  failed: { status: "failed", label: "Failed" },
  stale: { status: "out-of-date", label: "Out of date" },
};
/** The run ended well, but nothing was compared with anything: neither green nor a fault. */
export const FINISHED: ResultWord = { status: "not-run", label: "Finished" };

/** The one table of words for results, in every view. */
export function resultWord({ state, checked, status }: { state: ResultState; checked?: boolean; status?: string }): ResultWord {
  if (status === "cancelled") return { status: "not-run", label: "Cancelled" };
  return state === "passed" && checked === false ? FINISHED : WORDS[state];
}

/** The verdict on one run: the list of runs has the newest ones, the results the current run of each kind. Null: the service said none. */
export function verdictOf(overview: Pick<ProjectOverview, "runs" | "results"> | null | undefined, id: string | undefined): Verdict | null {
  const run = id && overview?.runs?.find(item => item.id === id);
  if (run && run.state) return { state: run.state, checked: run.checked, short: run.short };
  const result = id && overview?.results.find(item => item.job === id);
  return result ? verdictOfResult(result) : null;
}

/** A result that is out of date keeps what its run said. */
export const verdictOfResult = (result: ProjectResult): Verdict => ({ state: result.underlying ?? result.state, checked: result.checked });
