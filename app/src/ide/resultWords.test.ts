import { describe, expect, it } from "vitest";
import type { ProjectOverview, ProjectResult, ProjectRun } from "../types";
import { resultWord, verdictOf } from "./resultWords";

describe("the words for results", () => {
  it.each([
    [{ state: "not_run" }, "not-run", "Not run"], [{ state: "failed", status: "cancelled" }, "not-run", "Cancelled"], [{ state: "running" }, "running", "Running"],
    [{ state: "passed", checked: true }, "passed", "Passed"], [{ state: "passed" }, "passed", "Passed"], [{ state: "passed", checked: false }, "not-run", "Finished"],
    [{ state: "review", checked: true }, "needs-review", "Needs review"], [{ state: "failed" }, "failed", "Failed"], [{ state: "stale" }, "out-of-date", "Out of date"],
  ] as const)("%j", (given, status, label) => expect(resultWord(given)).toEqual({ status, label }));

  it("a run outside the newest ones has no verdict unless it is a current result", () => {
    const run = (id: string, more: Partial<ProjectRun>) => ({ id, kind: "rtl_lint", status: "succeeded", createdAt: "", ...more }) as ProjectRun;
    const result = (job: string, more: Partial<ProjectResult>) => ({ kind: "simulation", label: "", detail: "", state: "passed", job, ...more }) as ProjectResult;
    const overview = { runs: [run("a", { state: "review", checked: true, short: "2 warnings" }), run("old-service", {})], results: [result("b", { checked: false }), result("c", { state: "stale", underlying: "failed" })] } as Pick<ProjectOverview, "runs" | "results">;
    expect(verdictOf(overview, "a")).toEqual({ state: "review", checked: true, short: "2 warnings" });
    expect(verdictOf(overview, "b")).toEqual({ state: "passed", checked: false });
    expect(verdictOf(overview, "c")).toMatchObject({ state: "failed" });
    for (const id of ["old-service", "older", undefined]) expect(verdictOf(overview, id)).toBeNull();
    expect(verdictOf(null, "a")).toBeNull();
  });
});
