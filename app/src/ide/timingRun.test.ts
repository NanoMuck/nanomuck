import { describe, expect, it } from "vitest";
import { TIMING_STEP } from "./nextStep";
import type { PipelineRecord } from "./pipeline";
import { timingRunWords } from "./timingRun";

const run = (toStep: string | null, status = "succeeded") => ({ manifest: { status, options: { toStep } } }) as unknown as PipelineRecord;

describe("the page of a run that was a timing check", () => {
  it("calls it so, and finished at its good end", () => {
    expect(timingRunWords(run(TIMING_STEP))).toEqual({ kind: "Timing check", finished: { status: "Finished", note: "The gates were made and timed. It is an estimate, not a chip." } });
  });
  it.each(["running", "failed", "cancelled"])("says nothing of an end for one that is %s", status => {
    expect(timingRunWords(run(TIMING_STEP, status))).toEqual({ kind: "Timing check", finished: null });
  });
  it("leaves every other run alone", () => {
    for (const record of [run(null), run("OpenROAD.CTS"), null, undefined]) expect(timingRunWords(record)).toBeNull();
  });
});
