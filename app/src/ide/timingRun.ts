/**
 * The words of a timing check: a build that ends after the gates are made and timed (daemon/nanomuckd/timing_check.py). It is no chip
 * build that stayed incomplete, and it is not called one.
 */
import { TIMING_STEP } from "./nextStep";
import { partialRun, type PipelineRecord, type PipelineRunSummary } from "./pipeline";

/** The name of a timing check on the page of a run and, when it ended well, its status and its note. Null for every other run. */
export function timingRunWords(record: PipelineRecord | null | undefined, summary?: Pick<PipelineRunSummary, "partial"> | null): { kind: string; finished: { status: string; note: string } | null } | null {
  if (!record) return null;
  const { toStep, reached } = partialRun(record, summary);
  if (toStep !== TIMING_STEP) return null;
  return { kind: "Timing check", finished: reached ? { status: "Finished", note: "The gates were made and timed. It is an estimate, not a chip." } : null };
}
