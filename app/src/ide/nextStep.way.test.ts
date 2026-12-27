import { describe, expect, it } from "vitest";
import type { ProjectResult, ResultState } from "../types";
import { nextStep, TIMING_STEP, type NextProject, type NextSetup } from "./nextStep";

/**
 * The way of somebody with an own CPU, from an empty project to a chip that is too slow when it is hot. The rows are what the service
 * says in each state (tests/daemon/test_timing_check.py walks the same way there), the numbers are those of a real build.
 */
const READY: NextSetup = { connected: true, simulator: true, builder: true };
const row = (kind: string, state: ResultState, extra: Partial<ProjectResult> = {}): ProjectResult => ({ kind, label: kind, state, detail: "", ...(state === "not_run" ? {} : { job: `${kind}-1`, status: state === "failed" ? "failed" : "succeeded" }), ...extra });
const way = (extra: Partial<NextProject> = {}): NextProject => ({ domain: "digital", hasBench: true, hasAsic: true, hasDesign: true, target: "none", results: [], problems: [], evidence: {}, ...extra });
const ask = (project: NextProject, setup = READY, runs: Parameters<typeof nextStep>[1] = []) => { const { label, command, args, starts, row: at, detail } = nextStep(project, runs, setup); expect(detail.split(/\s+/).length, detail).toBeLessThanOrEqual(12); return { label, command, ...(args ? { args } : {}), starts, row: at, detail }; };
const early = (extra: Partial<ProjectResult>) => row("timing_check", "review", { checked: false, periodNs: 10, ...extra });

const sim = row("simulation", "passed"), lint = row("rtl_lint", "passed"), proof = (state: ResultState, status?: string) => row("digital_verification", state, { parts: [{ mode: "formal", label: "Formal check", state, detail: "", ...(status ? { status } : {}) }] });
/** A proof that ended without an answer, for example because its file could not be read. */
const unchecked = row("digital_verification", "failed", { parts: [{ mode: "formal", label: "Formal check", state: "failed", ending: "not_checked", detail: "", status: "failed" }] });
/** The design has more than one clock, and its clock review was never run (daemon/nanomuckd/overview.py). */
const twoClocks = row("digital_verification", "not_run", { parts: [{ mode: "cdc", label: "Clock and reset review", state: "not_run", detail: "" }] });
const built = row("asic_flow", "not_run"), late = early({ worstNs: -6.95, judgedNs: 1.51 });

describe("from an own file to a chip", () => {
  it.each<[string, NextProject, ReturnType<typeof ask>["label"], string, object?]>([
    ["nothing is in the project", way({ hasDesign: false, hasBench: false, hasAsic: false }), "Add your files", "file.add-files"],
    ["the file is there", way({ hasBench: false, hasAsic: false, results: [row("rtl_lint", "not_run")] }), "Check the code", "tools.lint"],
    ["the code has a mistake", way({ hasBench: false, hasAsic: false, results: [row("rtl_lint", "failed")] }), "Open failing check", "view.problems", { source: "simulation" }],
    ["the code is right", way({ hasBench: false, hasAsic: false, results: [lint] }), "Set up a test", "project.settings", { section: "simulation" }],
    ["a test is set up", way({ hasAsic: false, results: [row("simulation", "not_run"), lint] }), "Run simulation", "run.primary"],
    ["it is simulated, and compared nothing", way({ hasAsic: false, results: [row("simulation", "passed", { checked: false }), lint] }), "Set up the chip build", "project.settings", { section: "asic" }],
    ["it is simulated", way({ hasAsic: false, results: [sim, lint] }), "Set up the chip build", "project.settings", { section: "asic" }],
    ["the chip is set up and the code changed", way({ results: [sim, row("rtl_lint", "stale"), built], timing: row("timing_check", "not_run") }), "Check the code", "tools.lint"],
    ["a proof waits", way({ results: [sim, lint, proof("not_run"), built], timing: row("timing_check", "not_run") }), "Open the proofs", "tools.characterization", { check: "formal" }],
    ["it has two clocks, and nobody looked at what goes from one to the other", way({ results: [sim, lint, twoClocks, built], timing: row("timing_check", "not_run") }), "Open the clock review", "tools.characterization", { check: "cdc" }],
    ["a proof found a fault", way({ results: [sim, lint, proof("failed"), built], timing: row("timing_check", "not_run") }), "Open failing check", "view.problems", { source: "simulation" }],
    ["a proof stopped before it checked anything", way({ results: [sim, lint, unchecked, built], timing: row("timing_check", "not_run") }), "See what stopped it", "view.problems", { source: "simulation" }],
    ["the proof was cancelled: the person decided", way({ results: [sim, lint, proof("not_run", "cancelled"), built], timing: row("timing_check", "not_run") }), "Check the timing", "run.timing"],
    ["the checks are done", way({ results: [sim, lint, proof("passed"), built], timing: row("timing_check", "not_run") }), "Check the timing", "run.timing"],
    ["the design changed since the times", way({ results: [sim, lint, built], timing: early({ state: "stale", worstNs: -1, judgedNs: -1 }) }), "Check the timing", "run.timing"],
    ["the timing check stopped with a fault", way({ results: [sim, lint, built], timing: row("timing_check", "failed") }), "Open evidence", "run.evidence", { job: "timing_check-1" }],
    ["it is too slow already", way({ results: [sim, lint, built], timing: early({ worstNs: -6.95, judgedNs: -1.2 }) }), "Look at the times", "tools.timing"],
    ["it is late only because of signals that the build makes stronger", way({ results: [sim, lint, built], timing: early({ worstNs: -2.5, judgedNs: -0.2, path: { text: "", next: "", build: true } } as Partial<ProjectResult>) }), "Build chip", "run.asic"],
    ["no path was found", way({ results: [sim, lint, built], timing: early({ worstNs: null, judgedNs: null }) }), "Look at the times", "tools.timing"],
    ["paths are late, and none of them is one that a build is judged by", way({ results: [sim, lint, built], timing: early({ worstNs: -3.802, judgedNs: null }) }), "Build chip", "run.asic"],
    ["registers without a clock were not timed", way({ results: [sim, lint, built], timing: early({ worstNs: 0.4, judgedNs: 0.4, untimed: "26 registers have no clock. A build will not pass." }) }), "Look at the times", "tools.timing"],
    ["only the slow case is late", way({ results: [sim, lint, built], timing: late }), "Build chip", "run.asic"],
    ["the timing check was cancelled", way({ results: [sim, lint, built], timing: row("timing_check", "not_run", { status: "cancelled" }) }), "Build chip", "run.asic"],
    ["another flow has no such step", way({ results: [sim, lint, built], timing: null }), "Build chip", "run.asic"],
  ])("%s", (_name, project, label, command, args) => {
    expect(ask(project)).toMatchObject({ label, command, starts: command === "tools.lint" || command.startsWith("run.") && command !== "run.evidence", ...(args ? { args } : {}) });
  });

  it.each<ResultState>(["not_run", "stale", "failed"])("leads to the drawing while the layout is empty, also after a check that has %s", state => {
    const layout = way({ domain: "layout", hasBench: false, hasDesign: false, hasAsic: false, results: [row("layout_verification", state, { empty: "layout/odd.mag" })] });
    expect(ask(layout)).toEqual({ label: "Draw in Magic", command: "tools.magic", args: { file: "layout/odd.mag" }, starts: false, row: "layout_verification", detail: "layout/odd.mag is still empty." });
  });
  it("says why the clock review is asked for", () => {
    expect(ask(way({ results: [sim, lint, twoClocks, built] })).detail).toBe("The design has several clocks. Clock and reset review: not run yet.");
  });
  it("leads from a test that printed FAIL to what the run said, although the run ended by itself", () => {
    const said = row("simulation", "failed", { status: "succeeded", checked: true, detail: "The test says that it failed: FAIL 3 of 8." });
    expect(ask(way({ results: [said, lint, built] }))).toMatchObject({ label: "Open failing check", command: "run.failure", args: { job: "simulation-1" } });
  });
  it("says before a build that an analog circuit does not get into the chip by itself", () => {
    const spice = row("analog_simulation", "passed"), said = "Builds the digital part. An analog circuit needs its own layout first.";
    expect(ask(way({ results: [sim, spice, lint, built] }))).toMatchObject({ label: "Build chip", detail: said });
    expect(ask(way({ domain: "analog", results: [sim, spice, lint, built] }))).toMatchObject({ label: "Build chip", detail: said });
    expect(ask(way({ results: [sim, spice, lint, built], timing: early({ state: "passed", worstNs: 0.4, judgedNs: 0.4 }) })).detail).toBe(said);
    // What would make the build useless stands first.
    expect(ask(way({ results: [sim, spice, lint, built], timing: late })).detail).toBe("Worst case before layout: 7 ns too slow. A build decides.");
    expect(ask(way({ results: [sim, spice, lint, row("asic_flow", "not_run", { status: "cancelled" })] })).detail).toBe("The last build was cancelled.");
    expect(ask(way({ results: [sim, lint, built] })).detail).toBe("The simulation passed. No build is recorded.");
  });
  it("never calls the estimate passed, and says what a build may still change", () => {
    expect(ask(way({ results: [sim, lint, built], timing: late })).detail).toBe("Worst case before layout: 7 ns too slow. A build decides.");
    expect(ask(way({ results: [sim, lint, built], timing: early({ worstNs: -3.802, judgedNs: null }) })).detail).toBe("Worst case before layout: 3.8 ns too slow. A build decides.");
    expect(ask(way({ results: [sim, lint, built], timing: early({ state: "passed", worstNs: 0.4, judgedNs: 0.4 }) })).detail).toBe("0.4 ns to spare, but without the wires. A build decides.");
    expect(ask(way({ results: [sim, lint, built], timing: early({ worstNs: -2.23, judgedNs: 7.5, routed: true }) })).detail).toBe("Worst case with its wires: 2.2 ns too slow. A build decides.");
    expect(ask(way({ results: [sim, lint, built], timing: early({ state: "passed", worstNs: 0.92, judgedNs: 7.5, routed: true }) })).detail).toBe("0.9 ns to spare with its wires. A build decides.");
    expect(ask(way({ results: [sim, lint, built], timing: early({ worstNs: -6.95, judgedNs: -1.2 }) })).detail).toBe("Probably too slow: 1.2 ns late at 10 ns.");
    expect(ask(way({ results: [sim, lint, built], timing: early({ worstNs: -6.95, judgedNs: 1.5, untimed: "26 registers have no clock. A build will not pass." }) })).detail).toBe("26 registers have no clock. A build will not pass.");
  });

  const slow = { corner: "nom_ss_100C_1v60", words: "hot and slow, 100 °C, 1.6 V", slackNs: -2.897, periodNs: 10, needsNs: 12.9, needsMHz: 77, strategy: "DELAY 0", clock: null };
  const chip = row("asic_flow", "review", { slow, detail: "Accepted" });
  it("says of a finished chip which case is too slow", () => {
    expect(ask(way({ results: [sim, lint, chip], timing: late }))).toMatchObject({ label: "Review findings", detail: "Too slow when hot and slow: 2.9 ns late at 10 ns.", row: "asic_flow" });
  });
  it("asks for the quick checks only before the first build", () => {
    expect(ask(way({ results: [sim, row("rtl_lint", "stale"), { ...chip, state: "stale" }], timing: late }))).toMatchObject({ label: "Re-run build" });
    expect(ask(way({ results: [sim, row("rtl_lint", "not_run"), row("asic_flow", "not_run", { status: "cancelled" })], timing: row("timing_check", "not_run") }))).toMatchObject({ label: "Build chip", detail: "The last build was cancelled." });
  });

  it("promises no time that it does not know, and says how long the last check took", () => {
    const said = (timing: ProjectResult) => ask(way({ results: [sim, lint, built], timing })).detail;
    expect(said(row("timing_check", "not_run"))).toBe("Is the circuit fast enough? A build needs much more time.");
    expect(said(early({ state: "stale" }))).toBe("The inputs changed since the last timing check.");
    expect(said(early({ state: "stale", took: "1 h 5 min" } as Partial<ProjectResult>))).toBe("The inputs changed. The last timing check took 1 h 5 min.");
  });
  it("names the case of its number, because the card says the one of the worst case", () => {
    expect(ask(way({ results: [sim, lint, built], timing: early({ worstNs: -5.6, judgedNs: -2.6, judgedCase: "typical case" } as Partial<ProjectResult>) })).detail).toBe("Probably too slow (typical case): 2.6 ns late at 10 ns.");
  });
  it("says before the build that the gates may not fit on the chip", () => {
    const size = { text: "", small: true }, spice = row("analog_simulation", "passed"), say = (extra: object, more: ProjectResult[] = []) => ask(way({ results: [sim, ...more, lint, built], timing: early({ worstNs: 0.4, judgedNs: 0.4, state: "passed", ...extra } as Partial<ProjectResult>) }));
    expect(say({ size })).toMatchObject({ label: "Build chip", detail: "The gates may not fit on this chip. See Problems." });
    expect(say({ size }, [spice]).detail).toBe("The gates may not fit on this chip. See Problems.");
    expect(say({ size: { text: "", small: false } }).detail).toBe("0.4 ns to spare, but without the wires. A build decides.");
  });
  it("does not call a check that stopped without an answer failed", () => {
    expect(ask(way({ results: [sim, lint, unchecked, built] })).detail).toBe("Formal check: not checked. Problems says why.");
  });
  it("names a timing check that goes on, and needs the tools of a build for it", () => {
    const going = (toStep?: string) => ask(way(), READY, [{ id: "a", kind: "asic_flow", status: "running", ...(toStep ? { toStep } : {}) }]);
    expect(going(TIMING_STEP)).toMatchObject({ label: "Watch timing check", command: "panel.go.pipeline", row: "timing_check" });
    expect(going()).toMatchObject({ label: "Watch build", row: "asic_flow" });
    expect(going("OpenROAD.CTS")).toMatchObject({ label: "Watch build" });
    expect(ask(way({ results: [sim, lint, built], timing: row("timing_check", "not_run") }), { ...READY, builder: false })).toMatchObject({ label: "Set up tools", command: "tools.runtime", row: "timing_check" });
  });
});
