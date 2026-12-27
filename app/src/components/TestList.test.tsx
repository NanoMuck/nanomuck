// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TestListRecord, TestPart } from "../ide/testList";
import { TestList } from "./TestList";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const part = (label: string, state: TestPart["state"], more: Partial<TestPart> = {}): TestPart => ({ mode: label, label, state, detail: "", failed: state === "failed", ...more });
const PARTS = [
  part("Counts up", "passed", { job: "sim-1", status: "succeeded", seconds: 3.24, waveform: "runs/sim-1/a.vcd", detail: "The test said: all good." }),
  part("Reset", "failed", { job: "sim-2", status: "succeeded", seconds: 72, detail: "The test said: count is 3, expected 0." }),
  part("Old", "stale", { job: "sim-3", status: "succeeded", seconds: 1, detail: "Passed. Out of date: design files changed since.", staleReason: "design files changed since", underlying: "passed" }),
  part("Quiet", "passed", { job: "sim-4", status: "succeeded", checked: false, detail: "It ended without a word." }),
  part("Stopped", "not_run", { job: "sim-5", status: "cancelled", detail: "It was stopped. Run it again." }),
  part("New", "not_run", { detail: "Not run yet." }),
];
const list = (tests: [string, TestListRecord["tests"][number]["state"], (string | null)?, (string | null)?][], more: Partial<TestListRecord> = {}): TestListRecord => ({ id: "tl-1", projectRoot: "/p",
  createdAt: "2026-12-26T10:00:00Z", completedAt: null, status: "running", pipeline: null, tests: tests.map(([name, state, jobId = null, error = null]) => ({ name, state, jobId, error })), ...more });

let root: Root | null = null;
const host = () => document.body.firstElementChild as HTMLElement;
async function render(props: Partial<Parameters<typeof TestList>[0]> = {}) {
  if (!root) { const node = document.createElement("div"); document.body.append(node); root = createRoot(node); }
  const all = { parts: PARTS, detail: "1 of 6 tests failed: Reset.", why: "", going: false, onRunAll: vi.fn(), onRunFailed: vi.fn(), onRun: vi.fn(), onStop: vi.fn(), onShow: vi.fn(), onWave: vi.fn(), onChange: vi.fn(), ...props };
  await act(async () => { root!.render(<TestList {...all} />); });
  return all;
}
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; document.body.innerHTML = ""; });
const lines = () => [...host().querySelectorAll("tbody tr")].map(line => [...line.querySelectorAll("td")].slice(0, 4).map(cell => cell.textContent));
const named = (name: string) => [...host().querySelectorAll("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent!.trim()) === name)!;
const said = () => host().querySelector('[role="status"]')!.textContent;
const press = (name: string) => act(async () => named(name).click());

describe("the list of the tests", () => {
  it("says for each test its state in a word, its time and what it said", async () => {
    await render();
    expect(said()).toBe("1 of 6 tests failed: Reset.");
    expect(lines()).toEqual([
      ["Passed", "Counts up", "3.2 s", ""], ["Failed", "Reset", "1 min 12 s", "The test said: count is 3, expected 0."], ["Out of date", "Old", "1.0 s", "Design files changed since."],
      ["Finished", "Quiet", "", "It ended without a word."], ["Cancelled", "Stopped", "", "It was stopped. Run it again."], ["Not run", "New", "", "Not run yet."]]);
  });
  it("is a table with names for a screen reader, and each button says its test", async () => {
    await render();
    expect([...host().querySelectorAll('[role="columnheader"]')].map(cell => cell.textContent)).toEqual(["Result", "Test", "Time", "What it said", "Actions"]);
    expect([host().querySelectorAll('[role="row"]').length, host().querySelectorAll('[role="cell"]').length]).toEqual([7, 30]);
    const names = [...host().querySelectorAll("tbody button")].map(item => item.getAttribute("aria-label") ?? item.textContent);
    expect(names.slice(0, 5)).toEqual(["Counts up", "Open waveform of Counts up", "Run Counts up", "Change Counts up…", "Reset"]);
    expect(names).not.toContain("New"); // no run, so there is nothing to show
    expect(names).toContain("Run New");
  });
  it("each button does its own thing", async () => {
    const { onRunAll, onRunFailed, onRun, onShow, onWave, onChange } = await render();
    for (const name of ["Run all tests", "Run failed tests again", "Run Reset", "Reset", "Open waveform of Counts up", "Change New…"]) await press(name);
    for (const once of [onRunAll, onRunFailed]) expect(once).toHaveBeenCalledTimes(1);
    for (const [made, what] of [[onRun, PARTS[1]], [onShow, "sim-2"], [onWave, PARTS[0]], [onChange, PARTS[5]]] as const) { expect(made).toHaveBeenCalledTimes(1); expect(made).toHaveBeenCalledWith(what); }
  });
  it("shows the random number of a run where one was recorded, and offers a failed one again", async () => {
    const numbered = [part("A", "passed", { job: "sim-1", seed: 11, engine: "verilator" }), part("B", "failed", { job: "sim-2", seed: 48213, engine: "iverilog", detail: "It said FAIL." }), part("C", "stale", { job: "sim-3", seed: 7, failed: true, underlying: "failed", detail: "It said FAIL." }), part("D", "failed", { job: "sim-4", detail: "It said FAIL." })];
    const onRunAgain = vi.fn(), again = () => [...host().querySelectorAll("tbody button")].map(item => item.getAttribute("aria-label")).filter(name => name?.startsWith("Run again with"));
    await render({ parts: numbered, onRunAgain, asked: () => "new" });
    expect(lines().map(line => line[3])).toEqual(["Random number 11", "It said FAIL.Random number 48213Run again with this number", "It said FAIL.Random number 7Run again with this number", "It said FAIL."]);
    expect(again()).toEqual(["Run again with this number: B", "Run again with this number: C"]);
    await press("Run again with this number: B");
    expect(onRunAgain.mock.calls).toEqual([[numbered[1]]]);
    // With other settings such a run would say nothing about the test.
    await render({ parts: numbered, onRunAgain, asked: ({ label }) => label === "B" ? 5 : null });
    expect([again(), lines()[1]![3], lines()[2]![3]]).toEqual([[], "It said FAIL.Random number 48213The test uses the number 5 now. To try 48213 again, write it under Change the test…, More, The number.", "It said FAIL.Random number 7The test has no random number now. To try 7 again, choose The same each time under Change the test…, More, and write it there."]);
    await render({ parts: numbered, onRunAgain, asked: ({ label }) => label === "B" ? 48213 : "new", why: "Verilator is not available." });
    expect([again().length, named("Run again with this number: B").disabled, named("Run again with this number: B").title]).toEqual([2, true, "Verilator is not available."]);
    // A test that waits in the list says nothing of the run before, one that runs has a number already.
    await render({ parts: [numbered[1]!, part("C", "running", { job: "sim-9", seed: 8 })], onRunAgain, asked: () => "new", going: true, list: list([["B", "waiting"], ["C", "running", "sim-9"]]) });
    expect(lines().map(line => line[3])).toEqual(["", "Random number 8"]);
    await render({ parts: numbered });
    expect(again()).toEqual([]); // nobody can start it from here
  });
  it("offers the failed tests only when one has failed, also after a correction", async () => {
    await render({ parts: [part("A", "passed", { job: "sim-1" }), part("B", "stale", { job: "sim-2", failed: true, underlying: "failed", detail: "It said FAIL." })] });
    expect(named("Run failed tests again")).toBeDefined();
    expect(lines()[1]).toEqual(["Out of date", "B", "", "It said FAIL."]);
    await render({ parts: [part("A", "passed", { job: "sim-1" })] });
    expect(named("Run failed tests again")).toBeUndefined();
    await render({ onRunFailed: undefined });
    expect(named("Run failed tests again")).toBeUndefined();
  });
  it("a list at work speaks first: what runs, what waits and what could not start", async () => {
    const { onStop } = await render({ going: true, why: "A run is in progress.", detail: "Test 1 of 6 is running: Counts up.", list: list([["Counts up", "ended", "sim-1"], ["Reset", "ended", "sim-20"], ["Old", "not_started", null, "Icarus is not ready."], ["Quiet", "running", "sim-21"], ["Stopped", "waiting"], ["New", "waiting"]]) });
    expect(said()).toBe("Test 4 of 6 is running: Quiet.");
    expect(lines().map(([word, name, , words]) => [word, name, words])).toEqual([["Passed", "Counts up", ""], ["Ended", "Reset", "Reading the result…"], ["Not run", "Old", "Icarus is not ready."], ["Running", "Quiet", ""], ["Waiting", "Stopped", ""], ["Waiting", "New", ""]]);
    expect([named("Run all tests"), named("Run failed tests again")]).toEqual([undefined, undefined]);
    expect([named("Run Reset").disabled, named("Run Reset").title]).toEqual([true, "A run is in progress."]);
    await press("Stop");
    expect(onStop).toHaveBeenCalledTimes(1);
  });
  it("says after the end why a test did not start, until it has run", async () => {
    const ended = list([["New", "not_started", null, "Icarus is not ready."]], { status: "done" });
    await render({ list: ended });
    expect(lines()[5]).toEqual(["Not run", "New", "", "It could not be started. Icarus is not ready."]);
    await render({ list: ended, parts: [part("New", "failed", { job: "sim-9", createdAt: "2026-12-26T11:00:00Z", detail: "The test said: no." })] });
    expect(lines()[0]).toEqual(["Failed", "New", "", "The test said: no."]);
  });
  it("marks the test whose output stands below, not by its colour alone", async () => {
    await render({ shown: "sim-2" });
    expect([...host().querySelectorAll('[aria-current="true"]')].map(item => item.textContent)).toEqual(["Reset"]);
    expect(host().querySelectorAll(".tl-open")).toHaveLength(1);
  });
  it("says why nothing can start", async () => {
    await render({ why: "Verilator is not available." });
    expect([named("Run all tests").disabled, named("Run Reset").disabled, host().querySelector(".ro-actions")!.textContent!.endsWith("Verilator is not available.")]).toEqual([true, true, true]);
  });
  it("the keyboard stays in the list when a press takes its button away", async () => {
    await render();
    named("Run all tests").focus();
    await render({ why: "Starting…" });
    expect(document.activeElement).toBe(host().querySelector('[role="status"]'));
    await render({ going: true, why: "A run is in progress." });
    named("Stop").focus();
    await render();
    expect(document.activeElement).toBe(host().querySelector('[role="status"]'));
    (document.activeElement as HTMLElement).blur();
    await render({ why: "x" });
    expect(document.activeElement).toBe(document.body); // nobody was in the list
  });
});
