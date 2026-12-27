import { describe, expect, it } from "vitest";
import { DEFAULT_STAGE, STAGES, loadStage, saveStage, stageDef, stageKey, stageLabel, stageMarks, type StageEvidence } from "./stages";

const run = (kind: string, status: string, extra: Record<string, unknown> = {}, createdAt = "2026-11-20T12:00:00Z") =>
  ({ id: `${kind}-${createdAt}-${status}`, kind, status, createdAt, ...extra }) as StageEvidence["runs"][number];
const evidence = (patch: Partial<StageEvidence> = {}): StageEvidence => ({ runs: [], findings: 0, hasBench: true, hasAsic: true, ...patch });
const statuses = (patch: Partial<StageEvidence>) => Object.fromEntries(Object.entries(stageMarks(evidence(patch))).map(([id, mark]) => [id, mark.status]));

describe("the four stages", () => {
  it("are Write, Simulate, Build and Review, on Alt+1 to Alt+4", () => {
    expect(STAGES.map(stage => [stage.id, stage.label, stage.shortcut])).toEqual([["write", "Write", "Alt+1"], ["simulate", "Simulate", "Alt+2"], ["build", "Build", "Alt+3"], ["review", "Review", "Alt+4"]]);
    expect(stageDef("build").label).toBe("Build");
    expect(DEFAULT_STAGE).toBe("write");
  });
});

describe("the marks come from saved run records only", () => {
  it("a project with no run shows Simulate and Build as not run, and nothing for Write and Review", () => {
    expect(statuses({})).toEqual({ write: "none", simulate: "not-run", build: "not-run", review: "none" });
  });
  it("a finished simulation is Passed, a failed one Failed, one still going Running, a cancelled one Not run", () => {
    expect(statuses({ runs: [run("simulation", "succeeded")] }).simulate).toBe("passed");
    expect(statuses({ runs: [run("simulation", "failed")] }).simulate).toBe("failed");
    expect(statuses({ runs: [run("simulation", "running")] }).simulate).toBe("running");
    expect(statuses({ runs: [run("simulation", "queued")] }).simulate).toBe("running");
    expect(stageMarks(evidence({ runs: [run("asic_flow", "queued")] })).build.detail).toBe("Build waits for its turn.");
    expect(statuses({ runs: [run("simulation", "cancelled")] }).simulate).toBe("not-run");
  });
  it("a status it does not know proves nothing, and does not take the window down", () => {
    for (const status of [null, undefined, 7, "paused"]) expect(stageMarks(evidence({ runs: [run("asic_flow", status as never)] })).build)
      .toEqual({ status: "not-run", detail: "How the last build ended is unknown." });
  });
  it("the newest run of a kind decides, and runs of other kinds do not count", () => {
    const older = run("simulation", "failed", {}, "2026-11-19T09:00:00Z");
    const newer = run("simulation", "succeeded", {}, "2026-11-20T09:00:00Z");
    expect(statuses({ runs: [older, newer] }).simulate).toBe("passed");
    expect(statuses({ runs: [newer, older] }).simulate).toBe("passed");
    expect(statuses({ runs: [run("asic_flow", "succeeded")] }).simulate).toBe("not-run");
    expect(statuses({ runs: [run("rtl_lint", "failed")] }).write).toBe("failed");
    expect(statuses({ runs: [run("rtl_lint", "succeeded")] }).write).toBe("passed");
  });
  it("analog, layout and post-layout runs count as simulation", () => {
    for (const kind of ["analog_simulation", "layout_verification", "post_layout_simulation", "rc_transient", "digital_verification"]) expect(statuses({ runs: [run(kind, "succeeded")] }).simulate, kind).toBe("passed");
  });
  it("a build the checks did not accept, or that ran only in part, needs review instead of passing", () => {
    expect(statuses({ runs: [run("asic_flow", "succeeded", { accepted: true })] }).build).toBe("passed");
    expect(statuses({ runs: [run("asic_flow", "succeeded", { accepted: null })] }).build).toBe("passed");
    expect(statuses({ runs: [run("asic_flow", "succeeded", { accepted: false })] }).build).toBe("needs-review");
    expect(statuses({ runs: [run("asic_flow", "succeeded", { partial: true })] }).build).toBe("needs-review");
  });
  it("a build that missed a limit where it is only analysed is completed, and its state is not changed", () => {
    const build = run("asic_flow", "succeeded", { accepted: true, missed: true });
    const mark = stageMarks(evidence({ runs: [build], results: [{ kind: "asic_flow", job: build.id, state: "passed" }] })).build; // the findings were accepted
    expect(mark).toEqual({ status: "passed", detail: "The last build completed: its enforced checks passed. A case that is only analysed missed a limit." });
  });
  it("the word beside the stage says which of these it is", () => {
    const word = (stage: "write" | "build" | "review", given: Partial<StageEvidence>) => stageLabel(stageDef(stage), stageMarks(evidence(given))[stage]);
    const lint = run("rtl_lint", "succeeded"), held = { runs: [run("asic_flow", "succeeded", { accepted: false })] };
    expect(word("write", { runs: [lint], results: [{ kind: "rtl_lint", job: lint.id, state: "review", detail: "RTL lint found 13 warnings." }] })).toBe("Write, warnings");
    expect(word("build", held)).toBe("Build, not accepted");
    expect(word("review", held)).toBe("Review, not accepted");
    expect(word("review", { ...held, findings: 2 })).toBe("Review, needs review");
    expect(word("build", { runs: [run("asic_flow", "succeeded", { partial: true })] })).toBe("Build, only in part");
  });
  it("Review follows the latest build: nothing before one, needs review after a failure or a finding, Passed when it has none", () => {
    expect(statuses({ runs: [run("asic_flow", "running")] }).review).toBe("none");
    expect(statuses({ runs: [run("asic_flow", "cancelled")] }).review).toBe("none");
    expect(statuses({ runs: [run("asic_flow", "failed")] }).review).toBe("needs-review");
    expect(statuses({ runs: [run("asic_flow", "succeeded")], findings: 3 }).review).toBe("needs-review");
    expect(statuses({ runs: [run("asic_flow", "succeeded")], findings: 0 }).review).toBe("passed");
    expect(stageMarks(evidence({ runs: [run("asic_flow", "succeeded")], findings: 1 })).review.detail).toBe("1 finding to review.");
    expect(stageMarks(evidence({ runs: [run("asic_flow", "succeeded")], findings: 4 })).review.detail).toBe("4 findings to review.");
  });
  it("calls the chip build what the rest of the window calls it", () => {
    expect(stageMarks({ runs: [], findings: 0, hasBench: true, hasAsic: false }).build.detail).toBe("This project has no chip build yet.");
  });
  it("a project without a bench or an ASIC flow has no mark there, unless a run of that kind is recorded", () => {
    expect(statuses({ hasBench: false, hasAsic: false })).toEqual({ write: "none", simulate: "none", build: "none", review: "none" });
    expect(statuses({ hasAsic: false, runs: [run("asic_flow", "failed")] }).build).toBe("failed");
  });
  it("every mark says in one sentence what it rests on", () => {
    for (const mark of Object.values(stageMarks(evidence({ runs: [run("simulation", "succeeded")] })))) expect(mark.detail.length).toBeGreaterThan(10);
  });
});

describe("the overview says which run counts and what it is worth", () => {
  const good = run("asic_flow", "succeeded", { accepted: true }, "2026-11-20T10:00:00Z"), stopped = run("asic_flow", "cancelled", {}, "2026-11-20T11:00:00Z");
  it("a cancelled run after a finished one keeps the finished mark", () => {
    expect(stageMarks(evidence({ runs: [stopped, good], results: [{ kind: "asic_flow", job: good.id, state: "passed" }] })).build).toEqual({ status: "passed", detail: "The last build passed." });
    expect(statuses({ runs: [stopped, good] }).build).toBe("passed");
  });
  it("a digital test that ended by itself and printed FAIL failed, and one that said nothing did not pass", () => {
    const sim = run("simulation", "succeeded"), said = (state: "passed" | "failed", checked: boolean, detail: string) => stageMarks(evidence({ runs: [sim], results: [{ kind: sim.kind, job: sim.id, state, checked, detail }] })).simulate;
    expect(said("failed", true, "The test says that it failed: FAIL 3 of 8.")).toEqual({ status: "failed", detail: "The test says that it failed: FAIL 3 of 8." });
    expect(said("passed", false, "Finished. The test did not say whether it passed.")).toEqual({ status: "not-run", label: "Finished", detail: "Finished. The test did not say whether it passed." });
  });
  it("a proof without its answer is not a failed stage, and a broken rule is", () => {
    const proof = run("digital_verification", "failed"), said = (state: "failed" | "review", ending: "rule_broken" | "not_decided" | "not_checked", detail: string) => stageMarks(evidence({ runs: [proof], results: [{ kind: proof.kind, job: proof.id, state, ending, detail }] })).simulate;
    expect(said("review", "not_decided", "Not decided for 20 steps.")).toEqual({ status: "needs-review", label: "Not decided", detail: "Not decided for 20 steps." });
    expect(said("failed", "not_checked", "The file was not found.")).toEqual({ status: "needs-review", label: "Not checked", detail: "The file was not found." });
    expect(said("failed", "rule_broken", "src/a.v, line 3").status).toBe("failed");
  });
  it("a run that compared nothing is Finished, and one that broke a limit failed", () => {
    const spice = run("analog_simulation", "succeeded"), said = (state: "passed" | "failed" | "review", checked: boolean, detail: string) => stageMarks(evidence({ runs: [spice], results: [{ kind: spice.kind, job: spice.id, state, checked, detail }] })).simulate;
    const free = said("passed", false, "Finished. The project has no limits, so nothing was checked.");
    expect(free).toEqual({ status: "not-run", label: "Finished", detail: "Finished. The project has no limits, so nothing was checked." });
    expect(stageLabel(stageDef("simulate"), free)).toBe("Simulate, finished");
    expect(said("failed", true, "1 of 2 limits failed.")).toEqual({ status: "failed", detail: "1 of 2 limits failed." });
    expect(said("review", true, "1 of 2 limits passed.")).toEqual({ status: "needs-review", label: "Limits not met", detail: "1 of 2 limits passed." });
  });
});

describe("honest status: a run recorded on other inputs reads Out of date", () => {
  const sim = run("simulation", "succeeded");
  const build = run("asic_flow", "succeeded", { accepted: true });
  const stale = (job: string, staleReason: string) => ({ job, state: "stale" as const, staleReason });
  it("marks the stage of a stale run, whatever the run said, and its review", () => {
    const marks = stageMarks(evidence({ runs: [sim, build], results: [stale(sim.id, "design files changed since"), stale(build.id, "settings changed since")] }));
    expect(marks.simulate).toEqual({ status: "out-of-date", detail: "The last simulation is out of date: design files changed since." });
    expect(marks.build).toEqual({ status: "out-of-date", detail: "The last build is out of date: settings changed since." });
    expect(marks.review.status).toBe("out-of-date");
    expect(stageLabel(stageDef("build"), marks.build)).toBe("Build, out of date");
  });
  it("keeps Passed for runs the overview calls current, and ignores the staleness of other runs", () => {
    const marks = stageMarks(evidence({ runs: [sim, build], results: [{ job: sim.id, state: "passed" }, stale("some-older-run", "design files changed since")] }));
    expect(marks.simulate.status).toBe("passed");
    expect(marks.build.status).toBe("passed");
  });
});

describe("a project with several tests", () => {
  const part = (label: string, state: string) => ({ label, state, detail: "" });
  const row = (state: string, detail: string, extra: Record<string, unknown> = {}) =>
    ({ kind: "simulation", job: "simulation-1", state, detail, parts: [part("Main", "passed"), part("Reset", state)], ...extra }) as unknown as NonNullable<StageEvidence["results"]>[number];
  const passedRun = run("simulation", "succeeded", { id: "simulation-1" });
  const simulate = (found: ReturnType<typeof row>, patch: Partial<StageEvidence> = {}) => stageMarks(evidence({ runs: [passedRun], ...patch, results: [found, ...(patch.results ?? [])] })).simulate;
  it("a test that was not run is no pass, although the last run passed", () => {
    expect(simulate(row("not_run", "1 of 2 tests was not run: Reset.", { job: undefined }))).toEqual({ status: "not-run", detail: "1 of 2 tests was not run: Reset." });
    expect(simulate({ ...row("passed", ""), parts: undefined }).status).toBe("passed"); // one test, as before
  });
  it("nor beside a passed SPICE run", () => {
    const spice = run("analog_simulation", "succeeded", { id: "spice-1" }), said = { kind: "analog_simulation", job: "spice-1", state: "passed", detail: "" } as unknown as NonNullable<StageEvidence["results"]>[number];
    expect(simulate(row("not_run", "1 of 2 tests was not run: Reset."), { runs: [passedRun, spice], results: [said] }).status).toBe("not-run");
  });
  it("runs also between two of them, where no run is at work", () => {
    expect(simulate(row("running", "Test 2 of 2 is running: Reset."))).toEqual({ status: "running", detail: "Test 2 of 2 is running: Reset." });
  });
  it("says the sentence of the row when one failed, is out of date or checked nothing", () => {
    expect(simulate(row("failed", "1 of 2 tests failed: Reset."))).toMatchObject({ status: "failed", detail: "1 of 2 tests failed: Reset." });
    expect(simulate(row("stale", "1 of 2 tests is out of date: Reset."))).toMatchObject({ status: "out-of-date", detail: "1 of 2 tests is out of date: Reset." });
    const said = simulate(row("passed", "2 tests ran. Nothing was checked in Reset.", { checked: false }));
    expect([said.status === "passed", said.detail]).toEqual([false, "2 tests ran. Nothing was checked in Reset."]);
    expect(simulate(row("passed", "All 2 tests passed."))).toMatchObject({ status: "passed", detail: "All 2 tests passed." });
  });
});

describe("the accessible name of a stage", () => {
  it("is the stage, then its mark in words; a stage without a mark is just its name", () => {
    const marks = stageMarks(evidence({ runs: [run("simulation", "failed")] }));
    expect(stageLabel(stageDef("simulate"), marks.simulate)).toBe("Simulate, failed");
    expect(stageLabel(stageDef("build"), marks.build)).toBe("Build, not run");
    expect(stageLabel(stageDef("write"), marks.write)).toBe("Write");
  });
});

describe("the stage a project was left in", () => {
  const memory = () => { const data = new Map<string, string>(); return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); }, data }; };
  it("is saved per project and read back", () => {
    const storage = memory();
    saveStage("a.sbproj", "review", storage);
    saveStage("b.sbproj", "build", storage);
    expect(loadStage("a.sbproj", storage)).toBe("review");
    expect(loadStage("b.sbproj", storage)).toBe("build");
    expect(loadStage("c.sbproj", storage)).toBe("write");
    expect(storage.data.get(stageKey("a.sbproj"))).toBe("review");
  });
  it("falls back to Write for a value it does not know and for storage that throws", () => {
    const storage = memory(); storage.setItem(stageKey("a"), "deploy");
    expect(loadStage("a", storage)).toBe("write");
    expect(loadStage("a", { getItem: () => { throw new Error("blocked"); } })).toBe("write");
    expect(() => saveStage("a", "build", { setItem: () => { throw new Error("blocked"); } })).not.toThrow();
  });
});

describe("only the project's own runs decide Build and Simulate (ux-1)", () => {
  const at = (hour: string) => `2026-11-20T${hour}:00:00Z`;
  const experiment = { experimentId: "exp-1", candidateId: "c1" };
  const result = (kind: string, job: string, state: "passed" | "review" | "failed" | "stale", extra: Record<string, unknown> = {}) =>
    ({ kind, job, state, status: state === "failed" ? "failed" : "succeeded", ...extra });
  it("a macro block build or an experiment candidate that passed never hides a failed chip build", () => {
    const chip = run("asic_flow", "failed", {}, at("09"));
    const block = run("asic_flow", "succeeded", { block: "alu", accepted: true }, at("10"));
    const candidate = run("asic_flow", "succeeded", { experiment, accepted: true }, at("11"));
    const marks = stageMarks(evidence({ runs: [candidate, block, chip], results: [result("asic_flow", chip.id, "failed")] }));
    expect(marks.build.status).toBe("failed");
    expect(marks.review.status).toBe("needs-review");
    expect(statuses({ runs: [candidate, block, chip] }).build).toBe("failed");
  });
  it("only blocks and experiment candidates built: the chip itself is not run; a block that is building reads Running", () => {
    const block = run("asic_flow", "succeeded", { block: "alu", accepted: true });
    const candidate = run("asic_flow", "succeeded", { experiment, accepted: true });
    const marks = stageMarks(evidence({ runs: [block, candidate] }));
    expect(marks.build).toEqual({ status: "not-run", detail: "No build of the whole chip is recorded yet." });
    expect(marks.review.status).toBe("none");
    expect(statuses({ runs: [run("asic_flow", "running", { block: "alu" })] }).build).toBe("running");
    expect(statuses({ runs: [run("asic_flow", "running", { experiment })] }).build).toBe("not-run");
  });
  it("a pass of another kind of run does not hide a failed testbench", () => {
    const bench = run("simulation", "failed", {}, at("09"));
    const monte = run("monte_carlo", "succeeded", {}, at("10"));
    const variant = run("simulation", "succeeded", { experiment }, at("11"));
    const marks = stageMarks(evidence({ runs: [variant, monte, bench], results: [result("simulation", bench.id, "failed"), result("monte_carlo", monte.id, "passed")] }));
    expect(marks.simulate).toEqual({ status: "failed", detail: "The last simulation failed." });
    expect(stageMarks(evidence({ runs: [run("layout_verification", "failed")] })).simulate.detail).toBe("The last layout check failed.");
    expect(statuses({ runs: [run("digital_verification", "succeeded", {}, at("12")), bench] }).simulate).toBe("failed");
    expect(stageMarks(evidence({ runs: [run("monte_carlo", "failed", {}, at("12")), run("simulation", "succeeded")] })).simulate.detail).toBe("The last Monte Carlo run failed.");
  });
  it("an out-of-date testbench is not hidden by a newer pass of another kind; an old extra run does not outdate a current testbench", () => {
    const bench = run("simulation", "succeeded", {}, at("09"));
    const monte = run("monte_carlo", "succeeded", {}, at("10"));
    const stale = (kind: string, job: string) => result(kind, job, "stale", { staleReason: "design files changed since" });
    expect(statuses({ runs: [monte, bench], results: [stale("simulation", bench.id), result("monte_carlo", monte.id, "passed")] }).simulate).toBe("out-of-date");
    const newer = run("simulation", "succeeded", {}, at("11"));
    expect(statuses({ runs: [newer, monte], results: [result("simulation", newer.id, "passed"), stale("monte_carlo", monte.id)] }).simulate).toBe("passed");
  });
  describe("a project with a digital and an analog half", () => {
    const digital = run("simulation", "succeeded", {}, at("11")), spice = (status = "succeeded") => run("analog_simulation", status, {}, at("10"));
    const both = (runs: StageEvidence["runs"], ...results: ReturnType<typeof result>[]) => stageMarks(evidence({ runs, results: [result("simulation", digital.id, "passed"), ...results] })).simulate;
    it("a SPICE run that checked nothing is not covered by the passed digital test", () => {
      const free = spice(), mark = both([digital, free], result("analog_simulation", free.id, "passed", { checked: false, detail: "The simulation finished. The project has no limits, so nothing was checked." }));
      expect(mark).toEqual({ status: "not-run", label: "Finished", detail: "The last SPICE simulation finished, but nothing in it was checked." });
      expect(stageLabel(stageDef("simulate"), mark)).toBe("Simulate, finished");
    });
    it("nor is one that missed a limit, failed, was stopped or was never started", () => {
      const missed = spice();
      expect(both([digital, missed], result("analog_simulation", missed.id, "review", { detail: "1 of 2 limits passed." }))).toEqual({ status: "needs-review", label: "Limits not met", detail: "1 of 2 limits passed." });
      const failed = spice("failed");
      expect(both([digital, failed], result("analog_simulation", failed.id, "failed")).status).toBe("failed");
      const none = { kind: "analog_simulation", state: "not_run" as const };
      expect(both([digital], none as never)).toEqual({ status: "not-run", detail: "The SPICE simulation has not run yet." });
      expect(both([digital, spice("cancelled")], none as never)).toEqual({ status: "not-run", detail: "The last SPICE simulation was cancelled before it finished." });
    });
    it("the same holds for a digital test that is missing beside a passed SPICE run", () => {
      const good = spice();
      expect(stageMarks(evidence({ runs: [good], results: [result("analog_simulation", good.id, "passed"), { kind: "simulation", state: "not_run" } as never] })).simulate).toEqual({ status: "not-run", detail: "The digital simulation has not run yet." });
    });
    it("both passed is passed, and a half that nobody has started leaves the first sentence as it was", () => {
      const good = spice();
      expect(both([digital, good], result("analog_simulation", good.id, "passed")).status).toBe("passed");
      const waits = [{ kind: "simulation", state: "not_run" }, { kind: "analog_simulation", state: "not_run" }] as never;
      expect(stageMarks(evidence({ results: waits })).simulate).toEqual({ status: "not-run", detail: "No simulation is recorded yet." });
    });
  });
  it("a draft that a tool wrote beside a passed test checks nothing and takes nothing away", () => {
    const bench = run("simulation", "succeeded", {}, at("09")), draft = run("digital_verification", "succeeded", {}, at("10"));
    expect(statuses({ runs: [draft, bench], results: [result("simulation", bench.id, "passed"), result("digital_verification", draft.id, "passed", { checked: false })] }).simulate).toBe("passed");
  });
  it("a cancelled extra run proves nothing and hides no pass", () => {
    expect(statuses({ runs: [run("monte_carlo", "cancelled", {}, at("12")), run("simulation", "succeeded")] }).simulate).toBe("passed");
  });
  it("an accepted build with review items left needs review, as the Journey says", () => {
    const chip = run("asic_flow", "succeeded", { accepted: true });
    const marks = stageMarks(evidence({ runs: [chip], results: [result("asic_flow", chip.id, "review")] }));
    expect(marks.build).toEqual({ status: "needs-review", detail: "The build has items to review." });
    expect(marks.review.status).toBe("needs-review");
  });
  it("the project's result counts when its run is older than the listed ones", () => {
    const candidates = Array.from({ length: 40 }, (_, index) => run("asic_flow", "failed", { experiment, id: `c${index}` }, at("11")));
    expect(statuses({ runs: candidates, results: [result("asic_flow", "asic-old", "passed", { createdAt: at("08") })] }).build).toBe("passed");
  });
  const interrupted = (kind: string, hour: string) => run(kind, "failed", { stage: "owner_unavailable" }, at(hour));
  it("a run left over from a stopped service pins nothing: a finished run decides, and alone it reads Not run", () => {
    const build = run("asic_flow", "succeeded", { accepted: true }, at("12"));
    expect(statuses({ runs: [build, interrupted("asic_flow", "09")] }).build).toBe("passed");
    expect(statuses({ runs: [run("simulation", "succeeded", {}, at("12")), interrupted("monte_carlo", "09")] }).simulate).toBe("passed");
    expect(statuses({ runs: [run("simulation", "succeeded", {}, at("09")), interrupted("monte_carlo", "12")] }).simulate).toBe("passed");
    const last = interrupted("asic_flow", "13");
    const marks = stageMarks(evidence({ runs: [last, build], results: [result("asic_flow", last.id, "failed")] }));
    expect(marks.build).toEqual({ status: "not-run", detail: "The last build was interrupted: its outcome is unknown." });
    expect(marks.review.status).toBe("none");
  });
  it("a run the service is executing still reads Running beside a newer finished one", () => {
    expect(statuses({ runs: [run("simulation", "succeeded", {}, at("12")), run("monte_carlo", "running", {}, at("09"))] }).simulate).toBe("running");
  });
  it("a tool install or a lab run shares the verification kind but neither decides nor runs the stage", () => {
    const bench = run("simulation", "succeeded", {}, at("09"));
    for (const status of ["failed", "running", "queued"]) {
      expect(statuses({ runs: [run("digital_verification", status, { support: true }, at("12")), bench] }).simulate).toBe("passed");
    }
    expect(statuses({ runs: [run("digital_verification", "succeeded", { support: true })] }).simulate).toBe("not-run");
  });
  it("an old failure of a check the project no longer declares does not override a newer pass", () => {
    const monte = run("monte_carlo", "failed", {}, at("09"));
    const bench = run("simulation", "succeeded", {}, at("12"));
    const current = result("simulation", bench.id, "passed");
    expect(statuses({ runs: [bench, monte], results: [current] }).simulate).toBe("passed");
    // While the project declares it, the failure stays; and as the newest run it is still what the stage says.
    expect(statuses({ runs: [bench, monte], results: [current, result("monte_carlo", monte.id, "failed")] }).simulate).toBe("failed");
    expect(statuses({ runs: [run("monte_carlo", "failed", {}, at("13")), bench], results: [current] }).simulate).toBe("failed");
  });
});
