import { describe, expect, it } from "vitest";
import type { ProjectResult } from "../types";
import { isFurtherTest, laterList, listSaid, runOfList, severalTests, testsOf, type TestListRecord } from "./testList";

type State = TestListRecord["tests"][number]["state"];
const list = (states: State[], status: TestListRecord["status"] = "running"): TestListRecord => ({ id: "tl-1", projectRoot: "/p", createdAt: "2026-12-26T10:00:00Z", completedAt: null, status, pipeline: null,
  tests: states.map((state, at) => ({ name: ["Counts up", "Reset", "Random steps"][at]!, state, jobId: ["ended", "running"].includes(state) ? `sim-${at + 1}` : null, error: null })) });

describe("the tests of a project", () => {
  it("knows a project with several tests from its file, and their results from the row of the simulation only", () => {
    const one = { engine: "verilator", top: "tb", trace: true };
    expect([{ simulation: { ...one, moreTests: [{ name: "Reset", top: "reset_tb" }] } }, { simulation: { ...one, moreTests: [] } }, { simulation: one }, {}, null].map(severalTests)).toEqual([true, false, false, false, false]);
    const parts = [{ mode: "Reset", label: "Reset", state: "passed" as const, detail: "" }];
    expect(testsOf({ kind: "simulation", parts })).toBe(parts);
    // The digital checks are one row with parts, too.
    for (const other of [{ kind: "digital_verification", parts }, { kind: "simulation" }, { kind: "simulation", parts: [] as ProjectResult["parts"] }, null]) expect(testsOf(other)).toBeNull();
  });
  it("says which test runs in the words of the service, also between two of them", () => {
    expect(listSaid(list(["ended", "running", "waiting"]))).toBe("Test 2 of 3 is running: Reset.");
    expect(listSaid(list(["ended", "ended", "waiting"]))).toBe("Test 3 of 3 is running: Random steps.");
    expect(listSaid(list(["ended", "ended", "ended"]))).toBe("Test 3 of 3 is running: Random steps.");
  });
  it("knows the run that began last, only while the list goes on", () => {
    expect(runOfList(list(["ended", "running", "waiting"]))).toBe("sim-2");
    expect(runOfList(list(["ended", "waiting", "waiting"]))).toBe("sim-1");
    for (const none of [list(["running", "waiting"].reverse() as State[], "done"), list(["waiting", "waiting"]), null]) expect(runOfList(none)).toBeUndefined();
  });
  it("takes the later one of what a message and an answer say", () => {
    const now = list(["running", "waiting"]), over = list(["ended", "ended"], "done"), next = { ...now, id: "tl-2", createdAt: "2026-12-26T11:00:00Z" };
    expect(laterList(over, now)).toBe(over); // the answer was on its way when the list ended
    expect(laterList(now, over)).toBe(over);
    expect([laterList(next, over), laterList(over, next)]).toEqual([next, next]);
    // Of the same list at work the one that is further on, whichever comes first.
    const states: State[][] = [["running", "waiting"], ["ended", "waiting"], ["ended", "running"], ["ended", "ended"], ["ended", "not_started"]];
    const steps = [...states.slice(0, 4).map(state => list(state)), { ...list(["ended", "running"]), stopping: true }];
    for (const [at, older] of steps.slice(0, 3).entries()) for (const newer of steps.slice(at + 1, 4)) expect([laterList(newer, older), laterList(older, newer)]).toEqual([newer, newer]);
    expect([laterList(steps[4]!, steps[2]!), laterList(steps[2]!, steps[4]!), laterList(steps[4]!, over)]).toEqual([steps[4], steps[4], over]);
    const missing = list(states[4]!), starting = { ...missing, tests: missing.tests.map((test, number) => number ? { ...test, state: "running" as const } : test) };
    expect([laterList(missing, starting), laterList(starting, missing)]).toEqual([missing, missing]);
    expect(laterList(now, null)).toBeNull(); // the service was started again
    expect(laterList({ ...over, projectRoot: "/other" }, now)).toBe(now);
  });
  it("knows the settings of a further test", () => {
    expect(["simulation.moreTests.0.top", "simulation.moreTests.12.files", "simulation.top", "simulation.moreTests.x.top", "design.top"].map(isFurtherTest)).toEqual([true, true, false, false, false]);
  });
});
