import { describe, expect, it } from "vitest";
import { formatWhen } from "./dates";
import { runChoices, runName, shortRunName } from "./runName";
import { filterProblems } from "../components/ProblemsDock";

it("uses saved names and readable legacy labels rather than opaque IDs", () => {
  expect(runName({ runName: "CPU timing test", kind: "asic_flow" })).toBe("CPU timing test");
  expect(runName({ projectName: "Tiny8", kind: "asic_flow", createdAt: "invalid" })).toBe("Tiny8 · ASIC build · Undated run");
  expect(runName({ kind: "analog_simulation", createdAt: "2026-10-12T07:30:00Z" })).toContain("SPICE simulation");
});

it("finds problems by readable test name and still accepts internal run IDs", () => {
  const problem = { id: "problem-1", source: "build" as const, severity: "warning" as const, message: "Slew limit", job: "asic-dgee46cb", runName: "Tiny8 timing test" };
  const all = new Set(["warning" as const]);
  expect(filterProblems([problem], all, "all", "tiny8 timing")).toEqual([problem]);
  expect(filterProblems([problem], all, "all", "dgee46cb")).toEqual([problem]);
  expect(filterProblems([problem], all, "all", "other test")).toEqual([]);
});

describe("the short form of a run's name", () => {
  it("replaces the service's long UTC stamp with the one date form and leaves other names alone", () => {
    expect(shortRunName("Counter · ASIC build / alu · 11 Oct 2026, 07:30:00 UTC")).toBe(`Counter · ASIC build / alu · ${formatWhen("2026-10-11T07:30:00Z")}`);
    for (const name of ["Toolchain install · sky130", "Counter · ASIC build · Undated run", "11 Oct report"]) expect(shortRunName(name)).toBe(name);
  });
});

it("keeps the seconds of runs that would otherwise read alike in a list, and only of those", () => {
  const named = (clock: string) => `Counter · ASIC build · 11 Oct 2026, ${clock} UTC`;
  const runs = [{ name: named("07:30:07"), status: "failed" }, { name: named("07:30:52"), status: "failed" }, { name: named("07:30:55"), status: "succeeded" }];
  const minute = formatWhen("2026-10-11T07:30:00Z");
  expect(runChoices(runs, run => run.name, run => ` · ${run.status}`)).toEqual([
    `Counter · ASIC build · ${minute}:07 · failed`,
    `Counter · ASIC build · ${minute}:52 · failed`,
    `Counter · ASIC build · ${minute} · succeeded`,
  ]);
});
