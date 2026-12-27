import { describe, expect, it } from "vitest";
import type { Job, ProofEnding, ProjectOverview, ProjectResult, ProjectRun } from "../types";
import { endingOf, errorOf, resultWord, verdictOf } from "./resultWords";

describe("the words for results", () => {
  it.each([
    [{ state: "not_run" }, "not-run", "Not run"], [{ state: "failed", status: "cancelled" }, "not-run", "Cancelled"], [{ state: "running" }, "running", "Running"],
    [{ state: "passed", checked: true }, "passed", "Passed"], [{ state: "passed" }, "passed", "Passed"], [{ state: "passed", checked: false }, "not-run", "Finished"],
    [{ state: "review", checked: true }, "needs-review", "Needs review"], [{ state: "review", kind: "digital_verification" }, "needs-review", "Needs review"],
    [{ state: "review", kind: "rtl_lint" }, "needs-review", "Warnings"], [{ state: "passed", kind: "rtl_lint" }, "passed", "Passed"],
    [{ state: "review", kind: "analog_simulation" }, "needs-review", "Limits not met"], [{ state: "review", kind: "monte_carlo" }, "needs-review", "Limits not met"], [{ state: "failed" }, "failed", "Failed"], [{ state: "stale" }, "out-of-date", "Out of date"],
  ] as const)("%j", (given, status, label) => expect(resultWord(given)).toEqual({ status, label }));

  it("tells the endings of a proof apart: only a broken rule is a fault, and none of them is green", () => {
    const word = (ending: ProofEnding) => resultWord({ state: "failed", ending });
    expect([word("rule_broken"), word("not_decided"), word("not_checked")]).toEqual([
      { status: "failed", label: "Rule broken" }, { status: "needs-review", label: "Not decided" }, { status: "needs-review", label: "Not checked" }]);
    expect(errorOf({ error: "src/a.v, line 3: The rule is broken. (Native formal failed or was unproven; see tool log)" })).toBe("src/a.v, line 3: The rule is broken.");
    expect([errorOf({ error: null }), errorOf({ error: "Nothing was started (see above)" })]).toEqual([null, "Nothing was started (see above)"]);
    expect(resultWord({ state: "review", kind: "digital_verification", ending: "not_decided" })).toEqual({ status: "needs-review", label: "Not decided" });
    // A run that is out of date or was cancelled keeps its own word.
    expect(resultWord({ state: "stale", ending: "rule_broken" }).label).toBe("Out of date");
    expect(resultWord({ state: "failed", status: "cancelled", ending: "not_decided" }).label).toBe("Cancelled");
    const job = (category: string, status = "failed") => endingOf({ status, errorDetails: { category } as Job["errorDetails"] });
    expect([job("not_decided"), job("runtime"), job("not_checked", "succeeded"), endingOf({ status: "failed", errorDetails: null })]).toEqual(["not_decided", undefined, undefined, undefined]);
    const overview = { runs: [{ id: "f", kind: "digital_verification", status: "failed", ending: "not_decided" }], results: [] } as unknown as Pick<ProjectOverview, "runs" | "results">;
    expect(verdictOf(overview, "f")).toEqual({ state: "failed", ending: "not_decided" });
  });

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
