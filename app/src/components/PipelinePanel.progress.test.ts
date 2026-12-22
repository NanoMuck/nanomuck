import { describe, expect, it } from "vitest";
import { runProgress, type PipelineStage } from "../ide/pipeline";

const stage = (label: string, state: string) => ({ id: label.toLowerCase(), label, state }) as unknown as PipelineStage;
const stages = [stage("Inputs", "passed"), stage("RTL checks", "passed"), stage("Routing", "running"), stage("GDS", "pending")];
const start = "2026-11-29T10:00:00Z";

describe("the progress line of a live run", () => {
  it("says which stage of how many and the time since the run started", () => {
    expect(runProgress(stages, start, Date.parse(start) + 134_000)).toBe("Stage 3 of 4: Routing · 2 min 14 s elapsed");
    expect(runProgress(stages, start, Date.parse(start) + 7_000)).toBe("Stage 3 of 4: Routing · 7.0 s elapsed");
  });
  it("claims no stage before one runs, and no time without a recorded start", () => {
    expect(runProgress([stage("Inputs", "pending")], start, Date.parse(start) - 5_000)).toBe("Starting · 1 stage · <0.1 s elapsed");
    expect(runProgress(stages, undefined, 0)).toBe("Stage 3 of 4: Routing");
  });
});
