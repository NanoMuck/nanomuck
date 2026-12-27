import { expect, it } from "vitest";
import type { Problem, ProjectRun } from "../types";
import { CHECK_FIXES, fixesFor } from "./problemFixes";
import { findingScope, headingOf, repairSteps } from "./repairAdvice";
const problem: Problem = { id: "p", source: "build", severity: "error", job: "old", message: "SRAM x is outside the core area" };
const run = (id: string, createdAt: string): ProjectRun => ({ id, createdAt, kind: "asic_flow", label: "ASIC", status: "succeeded" });
it("retains earlier failures as historical without claiming current geometry is repaired", () => {
  const runs = [run("old", "2026-10-01"), run("new", "2026-10-02")];
  expect(findingScope(problem, runs)).toBe("historical");
  expect(findingScope({ ...problem, scope: "current" }, runs)).toBe("current");
  expect(findingScope(problem, [])).toBe("current");
  expect(findingScope(problem, [runs[0], { ...runs[1], partial: true }])).toBe("current");
});
it("gives each finding its own steps with buttons, in the order see, change, build again", () => {
  const steps = (check: string) => { const item = { ...problem, check, scope: "current" as const, severity: "warning" as const, message: "x", hint: "Do this." }; return repairSteps(item, fixesFor(item, true)); };
  expect(steps("max_slew").map(step => typeof step.fix === "object" ? step.fix.label : step.fix)).toEqual(["evidence", "Open repair switch", "build"]);
  expect(steps("fill_drc").map(step => typeof step.fix === "object" ? step.fix.label : step.fix)).toEqual(["Show locations", "Open chip finishing", "build"]);
  expect(steps("lvs").map(step => [step.text, step.fix])).toEqual([["See the place in the report of the tool.", "evidence"], ["Do this.", undefined]]); // nothing to switch: no build that would find the same again
  const clocks = { ...problem, source: "design" as const, job: undefined, check: "cdc", message: "No clock is named for button." };
  expect(repairSteps(clocks, [])[0]!.fix).toMatchObject({ label: "Open clock settings", section: "digitalVerification", field: "digitalVerification.cdc.inputDomains" });
  for (const check of Object.keys(CHECK_FIXES)) for (const step of steps(check)) expect(step.text).not.toMatch(/→|Advanced LibreLane|Inspect the reported/);
});
it("knows the place of a memory block without a check, and says no general sentence when it knows nothing", () => {
  expect(repairSteps({ ...problem, scope: "current" }, []).map(step => (step.fix as { section?: string }).section ?? step.fix)).toEqual(["evidence", "target", "build"]);
  expect(repairSteps({ ...problem, source: "design", job: undefined, message: "new tool finding" }, [])).toEqual([]);
  expect(repairSteps({ ...problem, source: "design", job: undefined, message: "new tool finding", hint: "Inspect this report" }, [])).toEqual([{ text: "Inspect this report" }]);
});
it("takes the first sentence of a finding as its heading and keeps the rest", () => {
  expect(headingOf("88 signals change too slowly. The slowest is u1/A.")).toEqual({ heading: "88 signals change too slowly", rest: "The slowest is u1/A." });
  expect(headingOf("Top module missing")).toEqual({ heading: "Top module missing", rest: "" });
  expect(headingOf("at 1.8 V the output of the block is too low for the next stage. Raise it.").heading).toBe("at 1.8 V the output of the block is too low for the next stage");
  const long = "word ".repeat(60).trim(); expect(headingOf(long).rest).toBe(long); expect(headingOf(long).heading.length).toBeLessThan(125);
});
