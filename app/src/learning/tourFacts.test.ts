import { describe, expect, it } from "vitest";
import { LESSONS } from "./ideLessons";
import { aResult, aRun, plainFacts } from "./tourFacts.fixture";
import type { ProjectRun } from "../types";
import { CHECKS, follow, originOf, PROJECT_NEEDS, runSince, sameFacts, stepState, type CheckName, type ProjectNeed, type TourFacts } from "./tourFacts";

const start = plainFacts();
const descriptor = (value: object) => value as unknown as TourFacts["descriptor"];

/** The three estimates that follow the simulation in "Run steps 1 to 3" of the inference lab, newest first. */
const ESTIMATES = (last: ProjectRun["status"], count = 3) => Array.from({ length: count }, (_, index) => aRun(`synth-${count - index}`, "digital_verification", index ? "succeeded" : last, { support: true }));

/** For every check: a change of the window that makes it true, and (where the plain window already fulfils it) the window before. */
const HOLDS: Record<CheckName, Partial<TourFacts> | [before: Partial<TourFacts>, after: Partial<TourFacts>]> = {
  palette: { dialogs: ["palette"] }, shortcuts: { dialogs: ["shortcuts"] }, toolGuide: { dialogs: ["tool-guide"] }, about: { dialogs: ["about"] },
  lookChanged: { look: { ...start.look, theme: "light" } }, zoomChanged: { look: { ...start.look, zoom: 110 } },
  firstRunPage: { page: "firstRun" }, firstChipPage: { page: "firstChip" }, troubleshootingPage: { page: "troubleshootingAll" },
  stageChanged: { stage: "simulate" }, domainChanged: { domain: "analog" },
  projectChanged: { project: "C:/work/two/two.sbproj" },
  readme: [{ file: "src/counter.sv" }, { file: "README.md" }], guideFile: { file: "GUIDE.md" }, designFile: [{ file: "README.md" }, { file: "src/counter.sv" }],
  typed: { dirty: true }, saved: [{ dirty: true }, { dirty: false }], find: { dialogs: ["find"] },
  fileAdded: { files: [...start.files, { path: "notes.md" }] },
  fileTrashed: { trashed: true, files: [{ path: "README.md" }] },
  fileRestored: [{ trashed: true, files: [{ path: "README.md" }] }, { trashed: false, files: start.files }],
  testbench: { file: "tb/counter_tb.sv", descriptor: descriptor({ design: { testbenches: ["tb/counter_tb.sv"] } }) },
  drawing: { file: "schematic/rc.sch" }, magFile: { file: "layout/inverter.mag" },
  overview: { panels: ["overview"] }, results: { panels: ["results"] }, outputs: { panels: ["results"] }, review: { panels: ["results"], resultsView: "review" },
  problems: { panels: ["problems"] }, history: { panels: ["problems"], dock: "runs" }, runOutput: { panels: ["simulation"] }, characterization: { panels: ["characterization"] },
  designHealth: { panels: ["design-health"] }, flow: { panels: ["flow"] }, suite: { panels: ["suite"] }, terminal: { panels: ["terminal"] }, inference: { panels: ["inference"] },
  readiness: { dialogs: ["readiness"] }, nodes: { dialogs: ["process-nodes"] }, settings: { dialogs: ["ide-settings"] }, projectSettings: { dialogs: ["settings"] }, hierarchy: { dialogs: ["hierarchy"] },
  handoff: { dialogs: ["handoff"] }, bundleImport: { dialogs: ["bundle-import"] }, microfabrication: { dialogs: ["microfabrication"] }, chipGuide: { dialogs: ["chip-guide"] },
  steps: { dialogs: ["steps"] }, compare: { dialogs: ["compare"] }, experiments: { dialogs: ["experiments"] },
  wave: { output: "counter.vcd" }, curve: { output: "waveforms.csv" }, layoutOutput: { output: "counter.gds" }, signal: { signal: "clk" }, magic: { native: "magic" }, evidence: { evidence: true },
  acChosen: { descriptor: descriptor({ analog: { analysis: { type: "ac" } } }) }, couponSaved: { descriptor: descriptor({ microfabrication: { coupon: "coupon.json" } }) },
  targetSaved: { descriptor: descriptor({ target: { info: { author: "A. Person" } } }) }, otherNode: { descriptor: descriptor({ asic: { pdk: "ihp-sg13g2" } }) },
  simulated: { results: [aResult("simulation", "passed")] }, simulationStale: { results: [aResult("simulation", "stale")] }, simulationFailed: { results: [aResult("simulation", "failed")] },
  linted: { runs: [aRun("lint-2", "rtl_lint", "failed")] }, formal: { runs: [aRun("formal-2", "digital_verification", "succeeded")] }, resets: { runs: [aRun("cdc-2", "digital_verification", "succeeded")] },
  built: { results: [aResult("asic_flow", "review")] }, buildClean: { results: [aResult("asic_flow", "passed")] },
  spice: { results: [aResult("analog_simulation", "passed")] }, spiceStale: { results: [aResult("analog_simulation", "stale")] }, spiceFailed: { results: [aResult("analog_simulation", "failed")] }, spiceAgain: { runs: [aRun("spice-2", "analog_simulation", "succeeded")] },
  spread: { runs: [aRun("mc-1", "monte_carlo", "succeeded")] }, layoutVerified: { results: [aResult("layout_verification", "passed")] }, parasitics: { results: [aResult("post_layout_simulation", "passed")] },
  packaged: { runs: [aRun("micro-1", "microfabrication", "succeeded")] }, labRan: { runs: [...ESTIMATES("succeeded"), aRun("sim-2", "simulation", "succeeded")] },
};

describe("the checks", () => {
  it.each(Object.keys(CHECKS) as CheckName[])("%s is false before and true after", name => {
    const row = HOLDS[name], [before, after] = Array.isArray(row) ? row : [{}, row];
    const from = plainFacts(before), to = plainFacts(after);
    expect(CHECKS[name](from, from)).toBe(false);
    expect(CHECKS[name](to, from)).toBe(true);
  });
  it("a file that goes to the trash or comes back once more counts, also when it was so already as the step began", () => {
    const here = plainFacts({ timesTrashed: 1, timesRestored: 1 }), gone = plainFacts({ timesTrashed: 2, timesRestored: 1, trashed: true, files: [{ path: "README.md" }] });
    const back = plainFacts({ timesTrashed: 2, timesRestored: 2 });
    for (const now of [here, gone]) expect(CHECKS.fileRestored(now, here)).toBe(false);
    expect(CHECKS.fileRestored(back, here)).toBe(true);
    expect(CHECKS.fileTrashed(gone, here)).toBe(true);
    // In the trash one step too early: it comes back, and goes again.
    for (const now of [gone, back]) expect(CHECKS.fileTrashed(now, gone)).toBe(false);
    expect(CHECKS.fileTrashed({ ...gone, timesTrashed: 3, timesRestored: 2 }, gone)).toBe(true);
  });
  it("a run of a kind that asks for success does not count when it failed or was cancelled", () => {
    for (const status of ["failed", "cancelled", "running"] as const) {
      expect(CHECKS.spiceAgain(plainFacts({ runs: [aRun("a", "analog_simulation", status)] }), start), status).toBe(false);
      expect(CHECKS.packaged(plainFacts({ runs: [aRun("a", "microfabrication", status)] }), start), status).toBe(false);
    }
    // An answer is enough for the checks that a person reads; a cancelled one has none.
    expect(CHECKS.linted(plainFacts({ runs: [aRun("a", "rtl_lint", "cancelled")] }), start)).toBe(false);
  });
  it("a block build, a trial build, an experiment and a tool installation are not the build of the design", () => {
    for (const patch of [{ block: "alu" }, { partial: true }, { experiment: { id: "e" } as never }, { support: true }]) {
      const now = plainFacts({ runs: [aRun("b", "asic_flow", "succeeded", patch)] });
      expect(runSince(now, start, "asic_flow")).toBeNull();
    }
    // Formal checks and the reset review share a kind: the name of the run tells them apart.
    expect(CHECKS.formal(plainFacts({ runs: [aRun("cdc-1", "digital_verification", "succeeded")] }), start)).toBe(false);
    expect(CHECKS.resets(plainFacts({ runs: [aRun("formal-1", "digital_verification", "succeeded")] }), start)).toBe(false);
  });
  it("a new run is known by its name, not by how many there are: the service tells only the newest forty", () => {
    const forty = Array.from({ length: 40 }, (_, index) => aRun(`spice-${index}`, "analog_simulation", "succeeded"));
    const from = plainFacts({ runs: forty }), to = plainFacts({ runs: [aRun("spice-new", "analog_simulation", "succeeded"), ...forty.slice(0, 39)] });
    expect(CHECKS.spiceAgain(from, from)).toBe(false);
    expect(CHECKS.spiceAgain(to, from)).toBe(true);
  });
  it("a run that was going when the step began counts when it ends", () => {
    const from = plainFacts({ runs: [aRun("spice-1", "analog_simulation", "running")] });
    expect(runSince(from, from, "analog_simulation")).toBe("going");
    expect(CHECKS.spiceAgain(plainFacts({ runs: [aRun("spice-1", "analog_simulation", "succeeded")] }), from)).toBe(true);
  });
});

describe("what a step says", () => {
  const simulate = { done: "simulated", run: "simulation", tools: "simulator", project: "bench" } as const;
  const bench = descriptor({ simulation: {} });
  it("waits until the window has settled", () => {
    expect(stepState(simulate, null, null, null)).toEqual({ is: "waiting" });
    expect(stepState(simulate, null, null, "before")).toEqual({ is: "done", how: "before" });
  });
  it("names the missing project part, then the missing tools, then is open", () => {
    const at = (patch: Partial<TourFacts>) => { const now = plainFacts(patch); return stepState(simulate, now, now, null); };
    expect(at({ project: null, descriptor: null })).toEqual({ is: "project", need: "bench" });
    expect(at({})).toEqual({ is: "project", need: "bench" });
    expect(at({ descriptor: bench, simulator: false })).toEqual({ is: "tools" });
    expect(at({ descriptor: bench, simulator: null })).toEqual({ is: "checking" });
    expect(at({ descriptor: bench, simulator: null, online: false })).toEqual({ is: "offline" });
    expect(at({ descriptor: bench })).toEqual({ is: "open" });
    const zoom = plainFacts();
    expect(stepState({ tools: "desktop", done: "zoomChanged" }, zoom, zoom, null)).toEqual({ is: "browser" });
    expect(stepState({ tools: "desktop", done: "zoomChanged" }, plainFacts({ desktop: true }), plainFacts({ desktop: true }), null)).toEqual({ is: "open" });
  });
  it("says done, already, and before", () => {
    const from = plainFacts({ descriptor: bench }), passed = plainFacts({ descriptor: bench, results: [aResult("simulation", "passed")] });
    expect(stepState(simulate, passed, from, null)).toEqual({ is: "done", how: "now" });
    expect(stepState(simulate, passed, passed, null)).toEqual({ is: "done", how: "already" });
    expect(stepState(simulate, from, from, "before")).toEqual({ is: "done", how: "before" });
    // A state of a moment (a closed dialog) does not take "Done" back, and neither do tools that went away.
    expect(stepState({ done: "palette" }, start, start, "now")).toEqual({ is: "done", how: "now" });
    expect(stepState(simulate, plainFacts({ simulator: false, project: null }), from, "now")).toEqual({ is: "done", how: "now" });
  });
  it("does not call a panel open that was closed since the step began", () => {
    const open = plainFacts({ project: "p", descriptor: bench, panels: ["problems"], dock: "runs" }), closed = plainFacts({ ...open, panels: [] });
    expect(stepState({ done: "history" }, open, open, null)).toEqual({ is: "done", how: "already" });
    expect(stepState({ done: "history" }, closed, open, null)).toEqual({ is: "open" });
  });
  it("a test that did not say whether it passed does not count, and the step says why", () => {
    const from = plainFacts({ descriptor: bench });
    const at = (patch: object, state: "passed" | "failed" = "passed") => plainFacts({ ...from, runs: [aRun("sim-1", "simulation", "succeeded")], results: [aResult("simulation", state, { job: "sim-1", ...patch })] });
    expect(stepState(simulate, at({ checked: false }), from, null)).toEqual({ is: "silent" });
    expect(CHECKS.simulated(at({ checked: false }))).toBe(false);
    expect(stepState(simulate, at({ checked: true }), from, null)).toEqual({ is: "done", how: "now" });
    expect(stepState(simulate, at({}), from, null)).toEqual({ is: "done", how: "now" }); // an older service does not say it
    // The simulator ended well, and the test itself printed that it failed.
    expect(stepState(simulate, at({ checked: true }, "failed"), from, null)).toEqual({ is: "failed" });
  });
  it("shows a run that is going, one that failed, and a repaired one", () => {
    const from = plainFacts({ descriptor: bench, results: [aResult("simulation", "passed", { job: "sim-1" })], runs: [aRun("sim-1", "simulation", "succeeded")] });
    const going = plainFacts({ ...from, runs: [aRun("sim-2", "simulation", "running"), ...from.runs!], results: [aResult("simulation", "running", { job: "sim-2" })] });
    const failed = plainFacts({ ...from, runs: [aRun("sim-2", "simulation", "failed"), ...from.runs!], results: [aResult("simulation", "failed", { job: "sim-2" })] });
    const again = plainFacts({ ...from, runs: [aRun("sim-3", "simulation", "succeeded"), ...failed.runs!], results: [aResult("simulation", "passed", { job: "sim-3" })] });
    expect(stepState(simulate, from, from, null)).toEqual({ is: "done", how: "already" });
    expect(stepState(simulate, going, from, null)).toEqual({ is: "going" });
    expect(stepState(simulate, failed, from, null)).toEqual({ is: "failed" });
    expect(stepState(simulate, again, from, null)).toEqual({ is: "done", how: "now" });
  });
  it("the steps of the inference lab are done when the last estimate has ended, not with the simulation before it", () => {
    const step = LESSONS.flatMap(lesson => lesson.steps).find(item => item.id === "inference.run")!, lab = { files: [{ path: "ai/inference-lab.json" }] }, from = plainFacts(lab);
    const passed = { results: [aResult("simulation", "passed", { job: "sim-2" })] }, sim = aRun("sim-2", "simulation", "succeeded");
    const at = (runs: ProjectRun[]) => stepState(step, plainFacts({ ...lab, ...passed, runs }), from, null);
    expect(at([aRun("sim-2", "simulation", "running")])).toEqual({ is: "going" });
    expect(at([sim])).toEqual({ is: "open" });
    expect(at([...ESTIMATES("running", 1), sim])).toEqual({ is: "going" });
    expect(at([...ESTIMATES("succeeded", 2), sim])).toEqual({ is: "open" });
    expect(at([...ESTIMATES("failed", 2), sim])).toEqual({ is: "failed" });
    expect(at([...ESTIMATES("running"), sim])).toEqual({ is: "going" });
    expect(at([...ESTIMATES("succeeded"), sim])).toEqual({ is: "done", how: "now" });
    // Its test printed FAIL, or nothing about it: the three estimates after it change nothing.
    for (const [patch, is] of [[aResult("simulation", "failed", { job: "sim-2" }), "failed"], [aResult("simulation", "passed", { job: "sim-2", checked: false }), "silent"]] as const)
      expect(stepState(step, plainFacts({ ...lab, results: [patch], runs: [...ESTIMATES("succeeded"), sim] }), from, null)).toEqual({ is });
  });
  it("a build that ended well but was not accepted has failed, and a failure the step asks for is done", () => {
    const build = { done: "built", run: "asic_flow" } as const;
    const refused = plainFacts({ runs: [aRun("b-1", "asic_flow", "succeeded")], results: [aResult("asic_flow", "failed", { job: "b-1" })] });
    expect(stepState(build, refused, start, null)).toEqual({ is: "failed" });
    const broken = plainFacts({ runs: [aRun("s-1", "simulation", "failed")], results: [aResult("simulation", "failed", { job: "s-1" })] });
    expect(stepState({ done: "simulationFailed", run: "simulation" }, broken, start, null)).toEqual({ is: "done", how: "now" });
  });
});

describe("what a project must have", () => {
  const MET: Record<ProjectNeed, Partial<TourFacts>> = {
    project: {}, wave: { files: [{ path: "tiny8_cpu.vcd" }] }, bench: { descriptor: descriptor({ simulation: {} }) }, design: { descriptor: descriptor({ design: {} }) },
    formal: { descriptor: descriptor({ digitalVerification: { formal: {} } }) }, asic: { descriptor: descriptor({ asic: {} }) }, runs: { runs: [aRun("a", "simulation", "failed")] },
    analog: { descriptor: descriptor({ analog: {} }) }, spread: { descriptor: descriptor({ monteCarlo: {} }) }, layout: { descriptor: descriptor({ layout: {} }) },
    afterLayout: { descriptor: descriptor({ layout: { postLayout: {} } }) }, mixed: { descriptor: descriptor({ simulation: {}, analog: {} }) },
    micro: { files: [{ path: "mnt/process.json" }] }, target: { descriptor: descriptor({ target: {} }) }, lab: { files: [{ path: "ai/inference-lab.json" }] },
  };
  it.each(Object.keys(PROJECT_NEEDS) as ProjectNeed[])("%s", need => {
    if (need !== "project") expect(PROJECT_NEEDS[need].met(start)).toBe(false);
    expect(PROJECT_NEEDS[need].met(plainFacts(MET[need]))).toBe(true);
    expect(LESSONS.some(lesson => lesson.steps.some(step => step.project === need)), "used by a step").toBe(true);
  });
});

describe("the starting point", () => {
  it("another project brings its own runs and files; that it is another one stays visible", () => {
    const origin = originOf(start);
    const loading = plainFacts({ project: "C:/work/two/two.sbproj", runs: null, results: null, files: [{ path: "a.sv" }, { path: "b.sv" }] });
    const second = follow(origin, loading);
    expect(second.facts.project).toBe(start.project);
    expect(CHECKS.projectChanged(loading, second.facts)).toBe(true);
    expect(CHECKS.fileAdded(loading, second.facts)).toBe(false);
    // Its recorded runs arrive a moment later: they belong to the start, not to the step.
    const loaded = { ...loading, runs: [aRun("old", "analog_simulation", "succeeded")], results: [aResult("analog_simulation", "passed")] };
    const third = follow(second, loaded);
    expect(CHECKS.spiceAgain(loaded, third.facts)).toBe(false);
    expect(stepState({ done: "spice" }, loaded, third.facts, null)).toEqual({ is: "done", how: "already" });
    expect(follow(third, loaded)).toBe(third);
  });
  it("the runs of the project before, still on screen for a moment, do not count for the new one", () => {
    const other = "C:/work/two/two.sbproj", old = { runs: [aRun("one", "analog_simulation", "succeeded")], results: [aResult("analog_simulation", "failed")] };
    const origin = follow(originOf(plainFacts(old)), plainFacts({ ...old, project: other }));
    const cleared = follow(origin, plainFacts({ project: other, runs: null, results: null }));
    const loaded = plainFacts({ project: other, runs: [aRun("two", "analog_simulation", "succeeded")], results: [aResult("analog_simulation", "passed")] });
    const last = follow(cleared, loaded);
    expect(stepState({ done: "spice", run: "analog_simulation" }, loaded, last.facts, null)).toEqual({ is: "done", how: "already" });
    expect(CHECKS.spiceAgain(loaded, last.facts)).toBe(false);
  });
  it("closing a project changes nothing", () => {
    const origin = originOf(start);
    expect(follow(origin, plainFacts({ project: null, runs: null }))).toBe(origin);
  });
});

describe("the same window", () => {
  it("compares small lists by content and large parts by identity", () => {
    expect(sameFacts(start, { ...start, panels: [], dialogs: [], look: { ...start.look } })).toBe(true);
    expect(sameFacts(start, { ...start, panels: ["results"] })).toBe(false);
    expect(sameFacts(start, { ...start, files: [...start.files] })).toBe(false);
    expect(sameFacts(start, { ...start, stage: "build" })).toBe(false);
    expect(sameFacts(start, { ...start, look: { ...start.look, zoom: 125 } })).toBe(false);
    expect(sameFacts(start, { ...start, look: { ...start.look, palette: "ocean" } })).toBe(false); // other colours are another look too
  });
});
