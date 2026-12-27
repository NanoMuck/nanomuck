import { afterEach, describe, expect, it, vi } from "vitest";
import { answer, openQuestion, withdraw } from "./ask";
import { asOneRun, askToStop, lasted, ofList, stopName, stopping, stopRows } from "./askToStop";
import { TIMING_STEP } from "./nextStep";
import type { TestListRecord } from "./testList";

const now = Date.parse("2026-12-22T12:00:00Z"), ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
afterEach(() => withdraw());

describe("stopping a run", () => {
  it("asks nothing for a run that has just begun, waits or has no time", async () => {
    for (const startedAt of [ago(0.5), null, undefined, "soon"]) expect(await askToStop({ label: "chip build", startedAt }, now)).toBe(true);
    expect(openQuestion()).toBeNull();
  });
  it("asks once for a long one and says how long it has run", async () => {
    const first = askToStop({ label: "chip build", startedAt: ago(20) }, now);
    expect(openQuestion()).toMatchObject({ title: "Stop the chip build?", message: "It has run for 20 minutes. Its finished steps are kept to look at, but it cannot go on from there: the next build starts from the beginning.", yes: "Stop it", no: "Keep it running" });
    answer("no");
    expect(await first).toBe(false);
    const second = askToStop({ label: "run", startedAt: ago(20) }, now);
    expect(openQuestion()?.message).toBe("It has run for 20 minutes. Its result is lost and it cannot go on from here.");
    answer("yes");
    expect(await second).toBe(true);
  });
  it("says for each kind what is lost: a build and a timing check keep their finished steps", async () => {
    for (const [label, message] of [
      ["timing check", "Its finished steps are kept to look at, but it cannot go on from there: the next timing check starts from the beginning."],
      ["build of the block core", "Its finished steps are kept to look at, but it cannot go on from there: the next build starts from the beginning."],
      ["simulation", "Its result is lost and it cannot go on from here."]] as const) {
      const asked = askToStop({ label, startedAt: ago(20) }, now);
      expect(openQuestion()).toMatchObject({ title: `Stop the ${label}?`, message: `It has run for 20 minutes. ${message}` });
      answer("no"); await asked;
    }
    const more = askToStop({ label: "simulation", startedAt: ago(20), also: "The chip build after it does not start." }, now);
    expect(openQuestion()?.message).toMatch(/cannot go on from here\. The chip build after it does not start\.$/);
    answer("no"); await more;
  });
  it("names what runs: every kind that can be stopped has its own words", () => {
    const names = (["simulation", "analog_simulation", "monte_carlo", "rtl_lint", "layout_verification", "post_layout_simulation", "rc_transient", "characterization", "tapeout_signoff", "asic_flow", "something_new"] as const)
      .map(kind => stopName({ id: "x-1", kind }));
    expect(names).toEqual(["simulation", "SPICE simulation", "Monte Carlo simulation", "code check", "layout check", "simulation with the wires", "simulation with the wires", "characterization", "checks for the target", "chip build", "run"]);
    expect(["formal-1", "equivalence-1", "cdc-1", "constraints-1", "sta-1"].map(id => stopName({ id, kind: "digital_verification" }))).toEqual(["proof", "comparison with the reference", "clock and reset review", "draft of the timing file", "run"]);
    expect(stopName({ id: "asic-1", kind: "asic_flow", toStep: TIMING_STEP })).toBe("timing check");
    expect(stopName({ id: "asic-1", kind: "asic_flow", runOptions: { toStep: TIMING_STEP } })).toBe("timing check");
    expect(stopName({ id: "asic-1", kind: "asic_flow", toStep: "OpenROAD.Floorplan" })).toBe("chip build");
    expect(stopName({ id: "asic-1", kind: "asic_flow", block: "core" })).toBe("build of the block core");
    expect(stopName({ id: "asic-1", kind: "asic_flow", runOptions: { block: "core" } })).toBe("build of the block core"); // the job itself has it there
  });
  it("gives the menu one row for each run that goes on or waits, and none when nothing does", () => {
    const stop = vi.fn(), run = (id: string, more: object) => ({ id, kind: "simulation", status: "running" as const, ...more });
    const rows = stopRows([run("sim-1", {}), run("asic-1", { kind: "asic_flow", status: "queued" }), run("asic-2", { kind: "asic_flow", stopping: true }), run("asic-3", { kind: "asic_flow", experiment: { id: "e" } }),
      run("sim-2", { status: "succeeded" })], stop);
    expect(rows.map(row => "label" in row ? row.label : row.kind)).toEqual(["Stop the simulation", "Stop the chip build", "separator"]);
    (rows[1] as { onSelect: () => void }).onSelect();
    expect(stop.mock.calls.map(([target]) => target.id)).toEqual(["asic-1"]);
    expect(stopRows([run("sim-2", { status: "cancelled" })], stop)).toEqual([]);
  });
  it("asks once for the tests of a project and says that the results so far stay", async () => {
    const asked = askToStop({ label: stopName({ id: "tl-1", kind: "tests" }), startedAt: ago(5), also: "The chip build after it does not start." }, now);
    expect(openQuestion()).toMatchObject({ title: "Stop the tests?",
      message: "They have run for 5 minutes. The tests that have ended keep their results. The others can be run later. The chip build after it does not start.", yes: "Stop them", no: "Keep them running" });
    answer("yes");
    expect(await asked).toBe(true);
    expect(await askToStop({ label: "tests", startedAt: ago(0.5) }, now)).toBe(true);
  });
  it("gives the tests one row, also between two of them, and leaves other runs alone", () => {
    const stop = vi.fn(), sim = (id: string) => ({ id, kind: "simulation", status: "running" as const }), build = { id: "asic-1", kind: "asic_flow", status: "running" as const };
    const list = (status: TestListRecord["status"], second: string | null): TestListRecord => ({ id: "tl-1", projectRoot: "/p", createdAt: ago(5), completedAt: null, status, pipeline: null,
      tests: [{ name: "Counts up", jobId: "sim-1", state: "ended", error: null }, { name: "Reset", jobId: second, state: second ? "running" : "waiting", error: null }] });
    const labels = (runs: Parameters<typeof asOneRun>[0], tests: TestListRecord | null) => stopRows(asOneRun(runs, tests), stop).flatMap(row => "label" in row ? [row.label] : []);
    expect(labels([sim("sim-2"), build], list("running", "sim-2"))).toEqual(["Stop the chip build", "Stop the tests"]);
    expect(labels([], list("running", null))).toEqual(["Stop the tests"]);
    expect(labels([sim("sim-2"), build], { ...list("running", "sim-2"), stopping: true })).toEqual(["Stop the chip build"]); // told already
    expect(labels([sim("sim-2")], list("done", "sim-2"))).toEqual(["Stop the simulation"]);
    expect(labels([sim("sim-2")], null)).toEqual(["Stop the simulation"]);
    expect(asOneRun([], list("running", null))[0]).toMatchObject({ id: "tl-1", startedAt: ago(5) });
    expect(["tl-1", "sim-1", "sim-2", "sim-3"].map(id => ofList(list("running", "sim-2"), id))).toEqual([true, true, true, false]);
    expect([ofList(list("cancelled", "sim-2"), "sim-2"), ofList(null, "sim-2")]).toEqual([false, false]);
  });
  it("knows from the log that a build was told to stop, until it has ended", () => {
    const told = ["x", "[nanomuck] Cancellation requested"], copies = [...told, "[nanomuck] Stopping. The finished steps are being copied to the project."];
    expect(stopping({ status: "running", logs: copies })).toBe("The finished steps are being copied into the project. This can take some minutes.");
    expect(stopping({ status: "running", logs: told })).toBe("The build is told to end.");
    expect(stopping({ status: "running", logs: ["x"] })).toBeNull();
    for (const status of ["cancelled", "queued"] as const) expect(stopping({ status, logs: copies })).toBeNull();
    expect(stopping(null)).toBeNull();
  });
  it("says the time in words that are read at once", () => {
    expect([1, 59, 60, 125].map(minutes => lasted(minutes * 60_000))).toEqual(["1 minute", "59 minutes", "1 h", "2 h 5 min"]);
  });
});
