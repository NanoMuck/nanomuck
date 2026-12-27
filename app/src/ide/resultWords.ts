import type { Job, Problem, ProjectOverview, ProjectResult, ProofEnding, ResultState } from "../types";
import type { ChipStatus } from "../ui/Chip";

/** What the service says of a run after reading its report. The window shows it and judges nothing from the exit code. */
export interface Verdict { state: ResultState; checked?: boolean; short?: string; ending?: ProofEnding }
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

/** "Needs review" means that a person has to decide. The service also says "review" for runs that mean something else: their words. */
const LIMITS = "Limits not met";
const REVIEW_WORDS: Record<string, string> = { rtl_lint: "Warnings", analog_simulation: LIMITS, post_layout_simulation: LIMITS, rc_transient: LIMITS, monte_carlo: LIMITS, conditions: LIMITS };
/** The other word for "review" of this kind of run; undefined where a person has to decide. */
export const reviewWord = (kind?: string | null): string | undefined => REVIEW_WORDS[kind ?? ""];

/** A check that ended without its result. Only a broken rule is a fault; the others say nothing about the design, so they are not red, and never green. */
const ENDING_WORDS: Record<ProofEnding, ResultWord> = {
  rule_broken: { status: "failed", label: "Rule broken" },
  not_decided: { status: "needs-review", label: "Not decided" },
  not_checked: { status: "needs-review", label: "Not checked" },
};
/** How this run ended without its result, from its own record. */
export const endingOf = (job: Partial<Pick<Job, "errorDetails">> & { status: string }): ProofEnding | undefined =>
  job.status === "failed" && job.errorDetails && job.errorDetails.category in ENDING_WORDS ? job.errorDetails.category as ProofEnding : undefined;

/** What stopped a run, without the words that an earlier version put behind every digital check. */
export const errorOf = ({ error }: Pick<Job, "error">): string | null => error?.replace(/\s*\(Native \w+ failed or was unproven; see tool log\)\s*$/, "") ?? null;

/** The one table of words for results, in every view. */
export function resultWord({ state, checked, status, kind, ending }: { state: ResultState; checked?: boolean; status?: string; kind?: string; ending?: ProofEnding }): ResultWord {
  if (status === "cancelled") return { status: "not-run", label: "Cancelled" };
  if (ending && (state === "failed" || state === "review")) return ENDING_WORDS[ending];
  if (state === "review") return { ...WORDS.review, label: reviewWord(kind) ?? WORDS.review.label };
  return state === "passed" && checked === false ? FINISHED : WORDS[state];
}

/** One word for each kind of finding. "Not checked" and "Not decided" are the words for a proof too (daemon/nanomuckd/proof_reason.py). */
const FINDING_WORDS: Record<Exclude<Problem["kind"], undefined | "note">, string> = {
  broken: "Failed", undecided: "Not decided", tool: "Not checked", warning: "Warning", judge: "Needs review",
};
/** The mark of an entry of Problems: the colour says how much it holds up, the word what it is. Null: only a note. */
export function findingWord({ severity, kind, scope, source }: Pick<Problem, "severity" | "kind" | "scope" | "source">): ResultWord | null {
  if (scope === "historical" && source !== "build") return WORDS.stale; // an earlier build has a newer one: nothing is to be repeated
  if (severity === "info") return null;
  const old = severity === "error" ? "broken" : "judge"; // an older service names no kind
  return { status: severity === "error" ? "failed" : "needs-review", label: FINDING_WORDS[kind && kind !== "note" ? kind : old] };
}

/** The verdict on one run: the list of runs has the newest ones, the results the current run of each kind. Null: the service said none. */
export function verdictOf(overview: Pick<ProjectOverview, "runs" | "results"> | null | undefined, id: string | undefined): Verdict | null {
  const run = id && overview?.runs?.find(item => item.id === id);
  if (run && run.state) return { state: run.state, checked: run.checked, short: run.short };
  if (run && run.ending) return { state: "failed", ending: run.ending };
  const result = id && overview?.results.find(item => item.job === id);
  return result ? verdictOfResult(result) : null;
}

/** A result that is out of date keeps what its run said. */
export const verdictOfResult = (result: ProjectResult): Verdict => ({ state: result.underlying ?? result.state, checked: result.checked, ...(result.ending ? { ending: result.ending } : {}) });
