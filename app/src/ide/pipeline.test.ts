import { describe, expect, it } from "vitest";
import counterJson from "./fixtures/pipelineCounter.json";
import timingJson from "./fixtures/pipelineTimingFailure.json";
import {
  CHECK_STATUS_LABEL, EXTERNAL_STATUS_LABEL, OUTCOME_LABEL, OUTCOME_ORDER, RECORD_STATUS_LABEL, RECORD_STATUS_DETAIL, RECORD_STATUS_NOTE,
  STATE_COUNT_LABEL, STATE_LABEL, STATE_MEANING, STATE_ORDER, STEP_STATE_LABEL, STOP_AFTER_OPTIONS,
  checkCountSummary, checkTone, countStates, describeOutcome, describeRun, displayStages, effectiveStatus, firstFailure,
  formatBytes, formatMetric, formatSeconds, formatWhen, hasNoRun, isLive, isTerminal, messageLines, orderedOutcomes,
  orderedTools, partialRun, plainDetail, recordTone, roleLabel, runSeconds, runningStage, shortHash, splitQuoted,
  stageSeconds, staleReason, stateCounts, stateTone, stepTone, stopAfterLabel, toolLabel,
  type PipelineManifest, type PipelineRecord, type PipelineRunSummary, type StageState,
} from "./pipeline";

// Real records of a real SKY130A LibreLane run of the Counter example: one accepted build with
// items for review, and one with a 1 ns clock whose timing stage failed.
const counter = counterJson as unknown as PipelineRecord;
const timing = timingJson as unknown as PipelineRecord;

const STAGE_IDS = ["inputs", "simulation", "rtl_checks", "synthesis", "floorplan", "placement", "cts",
  "routing", "timing", "physical", "gds"];

const manifest = (over: Partial<PipelineManifest> = {}): PipelineManifest => ({
  schemaVersion: 1, id: "pl-0123456789ab", projectRoot: "/p", descriptorPath: "/p/m1.sbproj",
  createdAt: "2026-11-23T02:00:00Z", completedAt: null, status: "running", phase: "build",
  options: { simulate: true, toStep: null }, simulationJobId: null, asicJobId: null, error: null, ...over,
});
const withManifest = (record: PipelineRecord, over: Partial<PipelineManifest>, patch: Partial<PipelineRecord> = {}):
  PipelineRecord => ({ ...record, manifest: manifest(over), ...patch });
const stateOf = (stages: { id: string; state: string }[], id: string) => stages.find(stage => stage.id === id)?.state;
// The record of a run that has just been started: its inputs are known, nothing else has a result.
const fresh = (record: PipelineRecord): PipelineRecord => ({
  ...record, status: "not_run", jobs: { simulation: null, build: null },
  stages: record.stages.map(stage => stage.id === "inputs" ? stage
    : { ...stage, state: "not_run" as const, detail: "No build has run yet." }),
});

describe("the recorded fixtures", () => {
  it("keep the eleven stages of the contract, in flow order, with known states", () => {
    for (const record of [counter, timing]) {
      expect(record.stages.map(stage => stage.id)).toEqual(STAGE_IDS);
      for (const stage of record.stages) expect(Object.keys(STATE_LABEL)).toContain(stage.state);
      expect(record.outcomes.map(outcome => outcome.id)).toEqual([...OUTCOME_ORDER]);
      for (const outcome of record.outcomes) expect(Object.keys(OUTCOME_LABEL)).toContain(outcome.state);
    }
  });
});

describe("labels and tones", () => {
  it("give every stage state its own words, meaning and a count position", () => {
    const states = Object.keys(STATE_LABEL) as StageState[];
    expect(new Set(Object.values(STATE_LABEL)).size).toBe(states.length);
    expect(new Set(Object.values(STATE_MEANING)).size).toBe(states.length);
    expect([...STATE_ORDER].sort()).toEqual([...states].sort());
  });

  it("keep waiting, skipped, not reached and not run apart from passed and failed", () => {
    expect(stateTone("passed")).toBe("ok");
    expect(stateTone("failed")).toBe("bad");
    expect(stateTone("review")).toBe("warn");
    expect(stateTone("self_reported")).toBe("warn");
    expect(stateTone("running")).toBe("busy");
    for (const state of ["pending", "cancelled", "skipped", "not_reached", "not_run", "not_applicable", "not_established"] as const) {
      expect(stateTone(state)).toBe("idle");
    }
    expect(STATE_LABEL.not_reached).not.toBe(STATE_LABEL.not_run);
    expect(OUTCOME_LABEL.not_established).not.toBe(OUTCOME_LABEL.not_applicable);
    expect(OUTCOME_LABEL.self_reported).toBe("Self-reported");
  });

  it("label every record, check, step and external status", () => {
    for (const status of ["running", "failed", "cancelled", "not_run", "stale", "review", "passed", "incomplete"] as const) {
      expect(RECORD_STATUS_LABEL[status]).toBeTruthy();
    }
    expect(RECORD_STATUS_LABEL.passed).toBe("Build checks passed");
    expect(recordTone("passed")).toBe("ok");
    expect(recordTone("failed")).toBe("bad");
    expect(recordTone("stale")).toBe("warn");
    expect(recordTone("running")).toBe("busy");
    expect(recordTone("not_run")).toBe("idle");
    expect(CHECK_STATUS_LABEL.review).toBe("Needs review");
    expect(checkTone("passed")).toBe("ok");
    expect(checkTone("missing")).toBe("bad");
    expect(checkTone("review")).toBe("warn");
    expect(checkTone(null)).toBe("idle");
    expect(checkTone("not_performed")).toBe("idle");
    expect(STEP_STATE_LABEL.incomplete).toBe("Did not finish");
    expect(stepTone("failed")).toBe("bad");
    expect(stepTone("completed")).toBe("ok");
    expect(stepTone("skipped")).toBe("idle");
    expect(stepTone("interrupted")).toBe("warn");
    expect(stepTone("cancelled")).toBe("idle");
    expect(EXTERNAL_STATUS_LABEL.accepted).toContain("operator");
    expect(roleLabel("gds")).toBe("Layout (GDSII)");
    expect(roleLabel("something-new")).toBe("something-new");
  });
});

describe("counting and finding stages", () => {
  it("counts the counter run: eight passed, two to review, one not run", () => {
    expect(stateCounts(counter.stages).map(item => item.label)).toEqual(["2 need review", "8 passed", "1 not run"]);
    expect(countStates(counter.stages)).toEqual({ review: 2, not_run: 1, passed: 8 });
  });

  it("puts a failure first and finds it", () => {
    expect(stateCounts(timing.stages).map(item => item.label)).toEqual(["1 failed", "1 need review", "8 passed", "1 not run"]);
    expect(firstFailure(timing)?.id).toBe("timing");
    expect(firstFailure(counter)).toBeNull();
    expect(runningStage(counter.stages)).toBeNull();
    expect(runningStage([{ ...counter.stages[3], state: "running" as const }])?.id).toBe("synthesis");
  });

  it("treats only queued and running as not terminal", () => {
    expect(isTerminal("running")).toBe(false);
    expect(isTerminal("queued")).toBe(false);
    for (const status of ["succeeded", "failed", "cancelled", "interrupted", null, undefined]) expect(isTerminal(status)).toBe(true);
  });
});

describe("the three outcomes", () => {
  it("come back in the fixed order and are never merged", () => {
    const shuffled = { outcomes: [counter.outcomes[2], counter.outcomes[0], counter.outcomes[1]] };
    expect(orderedOutcomes(shuffled).map(outcome => outcome.id)).toEqual(["build", "target", "external"]);
    expect(orderedOutcomes({ outcomes: [counter.outcomes[0]] }).map(outcome => outcome.id)).toEqual(["build"]);
    expect(counter.outcomes.map(outcome => outcome.state)).toEqual(["review", "not_applicable", "self_reported"]);
    expect(timing.outcomes.map(outcome => outcome.state)).toEqual(["failed", "not_applicable", "not_established"]);
  });

  it("summarise the build's check counts, worst first", () => {
    expect(checkCountSummary(counter.outcomes[0].counts)).toBe("2 need review · 13 passed");
    expect(checkCountSummary({ failed: 1, missing: 2, passed: 3 })).toBe("1 failed · 2 missing · 3 passed");
    expect(checkCountSummary(undefined)).toBe("");
    expect(checkCountSummary({})).toBe("");
  });

  it("report only a stale reason that is text", () => {
    expect(staleReason("design files changed since")).toBe("design files changed since");
    expect(staleReason(true)).toBeNull();
    expect(staleReason(false)).toBeNull();
    expect(staleReason(null)).toBeNull();
    expect(staleReason("")).toBeNull();
  });
});

describe("displayStages", () => {
  it("leaves a record that no pipeline run owns exactly as recorded", () => {
    expect(displayStages(counter)).toEqual(counter.stages);
    expect(displayStages(timing)).toEqual(timing.stages);
  });

  it("shows stages with no result as waiting while the run is live", () => {
    const live = withManifest(fresh(counter), { status: "running" });
    const shown = displayStages(live);
    expect(stateOf(shown, "synthesis")).toBe("pending");
    expect(stateOf(shown, "gds")).toBe("pending");
    expect(stateOf(shown, "simulation")).toBe("pending");
    expect(shown.find(stage => stage.id === "synthesis")?.detail).toMatch(/waiting/i);
    // a stage that has a result keeps it, and the record itself is not rewritten
    expect(stateOf(shown, "inputs")).toBe("review");
    expect(stateOf(live.stages, "synthesis")).toBe("not_run");
  });

  it("says the simulation was turned off instead of calling it not run", () => {
    const record = withManifest(counter, { status: "succeeded", options: { simulate: false, toStep: null } });
    const sim = displayStages(record).find(stage => stage.id === "simulation");
    expect(sim?.state).toBe("skipped");
    expect(sim?.detail).toBe("Simulation was turned off for this run.");
  });

  it("shows the build as not reached when the run stopped before it was created", () => {
    const base = fresh(counter);
    const failedSimulation = { ...base, jobs: { simulation: "sim-1", build: null },
      stages: base.stages.map(stage => stage.id === "simulation"
        ? { ...stage, state: "failed" as const, jobId: "sim-1", detail: "Assertion failed in counter_tb." } : stage) };
    const stopped = withManifest(failedSimulation,
      { status: "failed", error: "The simulation did not pass, so the build was not started." });
    const shown = displayStages(stopped);
    const synthesis = shown.find(stage => stage.id === "synthesis");
    expect(synthesis?.state).toBe("not_reached");
    expect(synthesis?.detail).toContain("The simulation did not pass, so the build was not started.");
    expect(stateOf(shown, "simulation")).toBe("failed");
    expect(stateOf(shown, "inputs")).toBe("review");
    expect(stateOf(stopped.stages, "synthesis")).toBe("not_run");
  });

  it("marks a simulation matched to the build by its files as run separately", () => {
    const sim = { ...counter.stages[1], state: "passed" as const, jobId: "sim-1", detail: "The testbench finished without a failure." };
    const matched = { ...counter, link: "fingerprint" as const, stages: counter.stages.map(stage => stage.id === "simulation" ? sim : stage) };
    const shown = displayStages(matched).find(stage => stage.id === "simulation");
    expect(shown?.state).toBe("passed");
    expect(shown?.detail).toMatch(/run separately/i);
    expect(matched.stages[1].detail).toBe("The testbench finished without a failure.");
  });
});

describe("live and partial runs", () => {
  it("is live when the pipeline manifest or the record says running", () => {
    expect(isLive(null)).toBe(false);
    expect(isLive(undefined)).toBe(false);
    expect(isLive(counter)).toBe(false);
    expect(isLive(withManifest(counter, { status: "running" }))).toBe(true);
    expect(isLive(withManifest(counter, { status: "succeeded" }))).toBe(false);
    expect(isLive({ ...counter, status: "running" })).toBe(true);
  });

  it("finds the stop-after request in the pipeline manifest or the run list", () => {
    expect(partialRun(counter)).toEqual({ partial: false, toStep: null, reached: false });
    expect(partialRun(withManifest(counter, { options: { simulate: true, toStep: "OpenROAD.CTS" } })))
      .toEqual({ partial: true, toStep: "OpenROAD.CTS", reached: false }); // still running: asked, not reached
    expect(partialRun(counter, { partial: true })).toEqual({ partial: true, toStep: null, reached: true });
    expect(stopAfterLabel("OpenROAD.CTS")).toBe("Clock tree (OpenROAD.CTS)");
    expect(stopAfterLabel("Odb.Something")).toBe("Odb.Something");
    expect(STOP_AFTER_OPTIONS[0]).toEqual({ value: "", label: "Whole flow" });
    expect(STOP_AFTER_OPTIONS.map(option => option.value)).toEqual([
      "", "Yosys.Synthesis", "OpenROAD.STAPrePNR", "OpenROAD.Floorplan", "OpenROAD.GlobalPlacement", "OpenROAD.CTS", "OpenROAD.DetailedRouting"]);
  });

  it("knows when nothing has ever run", () => {
    const empty = { ...counter, status: "not_run" as const, jobs: { simulation: null, build: null }, manifest: null };
    expect(hasNoRun(empty)).toBe(true);
    expect(hasNoRun(counter)).toBe(false);
    expect(hasNoRun({ ...empty, jobs: { simulation: "sim-1", build: null } })).toBe(false);
    expect(hasNoRun(withManifest(empty, { status: "running" }))).toBe(false);
  });
});

describe("tools", () => {
  it("lists the exact recorded versions, flow first and the PDK last", () => {
    const tools = orderedTools(timing.tools);
    expect(tools.map(tool => tool.label)).toEqual(["LibreLane", "Yosys", "OpenROAD", "KLayout", "Magic", "Netgen", "PDK"]);
    expect(tools[0].version).toBe("LibreLane v3.0.14");
    expect(tools.at(-1)?.version).toContain("open_pdks 8afc8346a57f");
    expect(orderedTools({ zeta: "1", alpha: "2", pdk: "x", empty: "" }).map(tool => tool.key)).toEqual(["pdk", "alpha", "zeta"]);
    expect(toolLabel("OpenROAD")).toBe("OpenROAD");
    expect(toolLabel("somethingnew")).toBe("somethingnew");
  });
});

describe("failure text", () => {
  it("splits LibreLane's message back into its lines", () => {
    const step = timing.stages.find(stage => stage.id === "timing")?.steps.find(item => item.state === "failed");
    const lines = messageLines(step?.message);
    expect(lines[0]).toBe("Setup violations found in the following corners:");
    expect(lines).toContain("* max_ss_100C_1v60");
    expect(lines).toHaveLength(7);
    expect(messageLines(undefined)).toEqual([]);
    expect(messageLines("one; two; three")).toEqual(["one", "two", "three"]);
    expect(messageLines("a single line")).toEqual(["a single line"]);
    expect(messageLines("")).toEqual([]);
  });

  it("splits a sentence that ends in LibreLane's own words from those words", () => {
    const build = timing.outcomes[0];
    const { head, lines } = splitQuoted(build.detail);
    expect(head).toBe("LibreLane exited with code 2 The step that did not finish: checker setupviolations (stage timing).");
    expect(lines).toHaveLength(7);
    expect(lines.at(-1)).toBe("* nom_ss_100C_1v60");
    expect(splitQuoted("Accepted: every required check recorded a passing result.")).toEqual(
      { head: "Accepted: every required check recorded a passing result.", lines: [] });
    expect(splitQuoted("")).toEqual({ head: "", lines: [] });
  });

  it("drops the quoted lines from a stage's sentence when the step list shows them", () => {
    const failed = timing.stages.find(stage => stage.id === "timing")!;
    expect(failed.detail).toContain("LibreLane says: Setup violations found");
    expect(plainDetail(failed)).toBe("Step checker setupviolations did not finish.");
    // a detail that does not carry a step's message is left alone
    const other = timing.stages.find(stage => stage.id === "synthesis")!;
    expect(plainDetail(other)).toBe(other.detail);
    expect(plainDetail({ detail: "Cell area too big. LibreLane says: x; y", steps: [] })).toBe("Cell area too big. LibreLane says: x; y");
    expect(plainDetail({ detail: "", steps: failed.steps })).toBe("");
  });
});

describe("numbers, sizes and times", () => {
  it("formats seconds, bytes, hashes and metrics", () => {
    expect(formatSeconds(null)).toBe("");
    expect(formatSeconds(0.001)).toBe("<0.1 s");
    expect(formatSeconds(0.909)).toBe("0.9 s");
    expect(formatSeconds(65)).toBe("1 min 5 s");
    expect(formatBytes(null)).toBe("");
    expect(formatBytes(12)).toBe("12 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(339734)).toBe("332 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(shortHash("d8005e390d9ef25d04e4bbb23557f0ca105e1516a8d062daf386dc8b4f2c3224")).toBe("d8005e390d9e");
    expect(shortHash(null)).toBe("");
    expect(formatMetric({ value: 5.443869509266976, unit: "ns" })).toBe("5.444 ns");
    expect(formatMetric({ value: 963, unit: "µm" })).toBe("963 µm");
    expect(formatMetric({ value: 26, unit: "" })).toBe("26");
    expect(formatMetric({ value: 0.0003071673563681543, unit: "W" })).toBe("0.307 mW");
    expect(([[0.000441, "W"], [1.2e-6, "A"], [-3.456e-9, "A"], [2.5e-13, "F"], [1e-16, "F"], [0.25, "W"], [0, "W"], [4.41e-4, ""], [0.01, "ns"]] as const).map(([value, unit]) => formatMetric({ value, unit })))
      .toEqual(["0.441 mW", "1.2 µA", "-3.46 nA", "0.25 pF", "0.1 fF", "0.25 W", "0 W", "4.41e-4", "0.01 ns"]);
    expect(formatMetric({ value: -1.776665531648629, unit: "ns" })).toBe("-1.777 ns");
  });

  it("formats a stamp in the viewer's time zone and describes runs for the picker", () => {
    const when = new Date(2026, 9, 12, 3, 14, 5).toISOString();
    expect(formatWhen(when)).toBe("12 Oct 03:14");
    expect(formatWhen(null)).toBe("");
    expect(formatWhen("not a date")).toBe("");
    const run: PipelineRunSummary = { id: "pl-0123456789ab", source: "pipeline", createdAt: when, status: "succeeded",
      buildJobId: "asic-1", simulationJobId: "sim-1", partial: false };
    expect(describeRun(run)).toBe("12 Oct 03:14 · pipeline · succeeded");
    expect(describeRun({ ...run, partial: true })).toBe("12 Oct 03:14 · pipeline · succeeded · partial");
    expect(describeRun({ ...run, partial: true, toStep: "OpenROAD.CTS" })).toBe("12 Oct 03:14 · pipeline · succeeded · partial");
    for (const source of ["pipeline", "build"] as const)
      expect(describeRun({ ...run, source, partial: true, toStep: "OpenROAD.STAPrePNR" })).toBe("12 Oct 03:14 · timing check · succeeded");
    expect(describeRun({ ...run, source: "build", createdAt: null, status: null })).toBe("pl-0123456789ab · build · unknown");
  });

  it("times a stage from its steps, else from its job's stamps", () => {
    expect(stageSeconds({ seconds: 2.5, startedAt: null, completedAt: null })).toBe(2.5);
    expect(stageSeconds({ seconds: null, startedAt: "2026-11-23T02:00:00Z", completedAt: "2026-11-23T02:00:04Z" })).toBe(4);
    expect(stageSeconds({ seconds: null, startedAt: null, completedAt: "2026-11-23T02:00:04Z" })).toBeNull();
    expect(stageSeconds({ seconds: null, startedAt: "2026-11-23T02:00:04Z", completedAt: "2026-11-23T02:00:00Z" })).toBeNull();
    expect(runSeconds(counter)).toBeCloseTo(56.1, 1);
    expect(runSeconds({ createdAt: "2026-11-23T02:00:00Z", completedAt: null })).toBeNull();
  });
});

// --- the review of the milestone 1 interface (UI-03, UI-06, UI-11, R2) ----------------------------------

describe("what the header claims (UI-03)", () => {
  const STATUSES = ["running", "failed", "cancelled", "not_run", "stale", "review", "passed", "incomplete"] as const;

  it("says 'Build checks passed' only for the two statuses the daemon gives when the build was judged", () => {
    const claimsPass = STATUSES.filter(status => /passed/i.test(RECORD_STATUS_LABEL[status]));
    expect(claimsPass).toEqual(["review", "passed"]);
    for (const status of claimsPass) {
      expect(RECORD_STATUS_LABEL[status]).toContain("Build checks passed"); // what was judged, not "the run"
      expect(RECORD_STATUS_DETAIL[status]).toMatch(/required (build )?check/);
    }
    for (const status of STATUSES.filter(item => !claimsPass.includes(item as never))) {
      expect(RECORD_STATUS_NOTE[status]).not.toMatch(/every required (build )?check passed/i);
      expect(recordTone(status)).not.toBe("ok");
    }
    expect(recordTone("review")).toBe("warn");
  });

  it("calls a run whose build was never judged incomplete, in plain words, without a pass in them", () => {
    expect(RECORD_STATUS_LABEL.incomplete).toBe("Incomplete");
    expect(RECORD_STATUS_NOTE.incomplete).toMatch(/not judged/);
    expect(RECORD_STATUS_NOTE.incomplete).not.toMatch(/passed/i);
    expect(recordTone("incomplete")).toBe("idle");
    expect(new Set(STATUSES.map(status => RECORD_STATUS_LABEL[status])).size).toBe(STATUSES.length);
  });

  it("never shows a pass above a Build checks card that says nothing was judged, whatever the record claims", () => {
    // Real records of the daemon before it knew the difference: a run stopped after Floorplan and a simulation
    // with no build were headed "review" while their Build checks card said "Not run".
    const build = (state: PipelineRecord["outcomes"][number]["state"]) =>
      ({ ...counter, status: "review", outcomes: counter.outcomes.map(outcome => outcome.id === "build" ? { ...outcome, state } : outcome) }) as PipelineRecord;
    for (const status of STATUSES) {
      for (const state of ["passed", "review", "failed", "running", "not_run"] as const) {
        const judged = state === "passed" || state === "review";
        const record = { ...build(state), status };
        const expected = (status === "passed" || status === "review") && !judged ? "incomplete" : status;
        expect(effectiveStatus(record), `${status} over a build that is ${state}`).toBe(expected);
      }
    }
    // a record with no build outcome at all cannot back a pass either
    expect(effectiveStatus({ status: "passed", outcomes: [] })).toBe("incomplete");
    expect(effectiveStatus({ status: "failed", outcomes: [] })).toBe("failed");
    // the real Counter record keeps its verdict
    expect(effectiveStatus(counter)).toBe(counter.status);
    expect(describeOutcome({ ...build("not_run"), status: "review" } as PipelineRecord)).toBe("Run finished: Incomplete.");
  });
});

describe("a stage that cannot be confirmed (R2)", () => {
  it("has its own words, meaning, count noun and a neutral tone: it is neither a pass nor a wait", () => {
    expect(STATE_LABEL.unknown).toBe("Not confirmed");
    expect(STATE_COUNT_LABEL.unknown).toBe("not confirmed");
    expect(STATE_MEANING.unknown).toMatch(/cannot be read/);
    expect(stateTone("unknown")).toBe("idle");
    expect(STATE_ORDER).toContain("unknown");
    expect(STATE_ORDER.indexOf("unknown")).toBeLessThan(STATE_ORDER.indexOf("passed")); // listed before the passes
    const stages = [{ ...counter.stages[3], state: "unknown" as const }, { ...counter.stages[4], state: "passed" as const }];
    expect(stateCounts(stages).map(item => item.label)).toEqual(["1 not confirmed", "1 passed"]);
  });
});

describe("a run that the person cancelled", () => {
  const cancelled: PipelineRecord = { ...counter, status: "cancelled", buildStatus: "cancelled",
    stages: counter.stages.map((stage, index) => index < 7 ? stage
      : { ...stage, state: index === 7 ? "cancelled" as const : "not_reached" as const, checks: [] }) };

  it("is called cancelled everywhere, in grey, and is no failure", () => {
    expect([STATE_LABEL.cancelled, OUTCOME_LABEL.cancelled, RECORD_STATUS_LABEL.cancelled]).toEqual(["Cancelled", "Cancelled", "Cancelled"]);
    expect(RECORD_STATUS_NOTE.cancelled).toBe("You stopped this run. It says nothing about the design.");
    expect(recordTone("cancelled")).toBe("idle");
    expect(effectiveStatus(cancelled)).toBe("cancelled");
    expect(firstFailure(cancelled)).toBeNull();
    expect(stateCounts(cancelled.stages).map(item => item.label)[0]).toBe("1 cancelled");
  });

  it("is told as cancelled for a build that no pipeline run started", () => {
    expect(cancelled.manifest).toBeNull();
    expect(describeOutcome(cancelled)).toBe("Run cancelled.");
  });

  it("does not hide what had failed before the cancel", () => {
    const record = { ...timing, buildStatus: "cancelled" as const };
    expect(describeOutcome(record)).toBe("Run cancelled. Timing & power analysis had failed before.");
  });

  it("says for the stages it never came to that the run was cancelled", () => {
    const stopped = withManifest({ ...fresh(counter), status: "cancelled" }, { status: "cancelled", error: "Cancelled before the build started." });
    const synthesis = displayStages(stopped).find(stage => stage.id === "synthesis");
    expect(synthesis?.state).toBe("not_reached");
    expect(synthesis?.detail).toBe("The run was cancelled before this stage.");
  });
});

describe("a run that was set to stop early (UI-06)", () => {
  const asked = { simulate: true, toStep: "OpenROAD.DetailedRouting" };

  it("has stopped as requested only when it ended well", () => {
    expect(partialRun(withManifest(counter, { status: "succeeded", options: asked })))
      .toEqual({ partial: true, toStep: "OpenROAD.DetailedRouting", reached: true });
    for (const status of ["failed", "cancelled", "interrupted", "running"] as const) {
      expect(partialRun(withManifest(counter, { status, options: asked })))
        .toEqual({ partial: true, toStep: "OpenROAD.DetailedRouting", reached: false });
    }
    // a build the run list marks partial did stop where it was asked to
    expect(partialRun(counter, { partial: true }).reached).toBe(true);
    expect(partialRun(counter).reached).toBe(false);
  });
});

describe("saying how a run ended (UI-11)", () => {
  it("names the failing stage, the cancel, the interruption and the verdict", () => {
    expect(describeOutcome(timing)).toBe("Run failed at Timing & power analysis.");
    expect(describeOutcome({ ...counter, status: "passed" })).toBe("Run finished: Build checks passed.");
    expect(describeOutcome(counter)).toBe("Run finished: Build checks passed, needs review.");
    expect(describeOutcome({ ...counter, status: "incomplete" })).toBe("Run finished: Incomplete.");
    expect(describeOutcome({ ...withManifest(counter, { options: { toStep: "OpenROAD.STAPrePNR" } as PipelineManifest["options"] }), status: "incomplete" })).toBe("The timing check is finished.");
    expect(describeOutcome(withManifest(counter, { status: "cancelled", error: "Cancelled." }))).toBe("Run cancelled.");
    expect(describeOutcome(withManifest(counter, { status: "interrupted" }))).toMatch(/^Run interrupted: .*unknown\.$/);
    expect(describeOutcome({ ...withManifest(fresh(counter), { status: "failed", error: "The simulation did not pass." }),
      status: "failed" })).toBe("Run failed: The simulation did not pass.");
    expect(describeOutcome({ ...fresh(counter), status: "failed" })).toBe("Run failed.");
  });

  it("owns up to a cancel that came too late", () => {
    const late = withManifest({ ...counter, status: "passed" }, { status: "succeeded", cancelRequested: true });
    expect(describeOutcome(late)).toContain("The cancel arrived after the build had finished");
  });
});

describe("durations", () => {
  it("never print 60 seconds after a minute", () => {
    expect(formatSeconds(119.7)).toBe("2 min 0 s");
    expect(formatSeconds(59.96)).toBe("1 min 0 s");
    expect(formatSeconds(59.4)).toBe("59 s");
    expect(formatSeconds(9.96)).toBe("10 s");
    expect(formatSeconds(9.94)).toBe("9.9 s");
    expect(formatSeconds(3599.6)).toBe("60 min 0 s");
  });
});
