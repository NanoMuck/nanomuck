import { expect, it } from "vitest";
import type { Problem, ProjectRun } from "../types";
import { findingScope, repairAdvice } from "./repairAdvice";
const problem: Problem = { id: "p", source: "build", severity: "error", job: "old", message: "SRAM x is outside the core area" };
const run = (id: string, createdAt: string): ProjectRun => ({ id, createdAt, kind: "asic_flow", label: "ASIC", status: "succeeded" });
it("retains earlier failures as historical without claiming current geometry is repaired", () => {
  const runs = [run("old", "2026-10-01"), run("new", "2026-10-02")];
  expect(findingScope(problem, runs)).toBe("historical");
  expect(findingScope({ ...problem, scope: "current" }, runs)).toBe("current");
  expect(findingScope(problem, [])).toBe("current");
  expect(findingScope(problem, [runs[0], { ...runs[1], partial: true }])).toBe("current");
  expect(repairAdvice(problem).section).toBe("target");
  expect(repairAdvice(problem).verify).toContain("not routed DRC/LVS");
});
it("offers diagnostic repair steps without weakening checks or starting runs", () => {
  expect(repairAdvice({ ...problem, check: "max_slew" }).parameters).toContain("Do not loosen");
  expect(repairAdvice({ ...problem, check: "cdc" }).verify).toContain("not qualified CDC");
  expect(repairAdvice({ ...problem, message: "new tool finding", hint: "Inspect this report" }).investigate).toBe("Inspect this report");
});
