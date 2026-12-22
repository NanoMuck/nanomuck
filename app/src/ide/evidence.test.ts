import { describe, expect, it } from "vitest";
import setupJson from "./fixtures/runEvidenceSetup.json";
import holdJson from "./fixtures/runEvidenceHold.json";
import timingJson from "./fixtures/pipelineTimingFailure.json";
import counterJson from "./fixtures/pipelineCounter.json";
import type { RunEvidence } from "../types";
import type { PipelineRecord } from "./pipeline";
import {
  CLOCK_NOT_RECORDED, EVIDENCE_ONLY, LINE_NOT_IDENTIFIED, clockRow, evidenceArtifact, failingLine, findingSelector, hasEvidence,
  lineNotice, lineWhy, problemSelector, stageSelector,
} from "./evidence";

// The daemon's own answers for the recorded Counter build with a 1 ns clock (a trimmed copy of a real LibreLane run).
const setup = () => structuredClone(setupJson) as unknown as RunEvidence;
const hold = () => structuredClone(holdJson) as unknown as RunEvidence;

describe("which finding to ask for", () => {
  it("asks for the check of a Problems row, else for the first finding of its run", () => {
    expect(problemSelector({ check: "setup" })).toEqual({ check: "setup" });
    expect(problemSelector({})).toEqual({});
    expect(problemSelector({ check: null as unknown as undefined })).toEqual({});
  });

  it("offers evidence for a build finding of a run and for nothing else", () => {
    expect(hasEvidence({ source: "build", job: "asic-1" })).toBe(true);
    expect(hasEvidence({ source: "build" })).toBe(false);          // no run to read
    expect(hasEvidence({ source: "build", job: "asic-1", id: "early-asic-1-hold" })).toBe(false); // it still runs
    for (const source of ["design", "target", "simulation", "results", "runtime"] as const) {
      expect(hasEvidence({ source, job: "asic-1" })).toBe(false);
    }
  });

  it("turns a listed finding into a selector", () => {
    expect(findingSelector({ kind: "check", id: "setup" })).toEqual({ check: "setup" });
    expect(findingSelector({ kind: "step", id: "72-checker-setupviolations" })).toEqual({ step: "72-checker-setupviolations" });
    expect(findingSelector({ kind: "job", id: "job" })).toEqual({});
  });

  it("names a failed stage's blocking check, else its step that did not finish", () => {
    const record = structuredClone(timingJson) as unknown as PipelineRecord;
    const timing = record.stages.find(item => item.id === "timing")!;
    expect(stageSelector(timing)).toEqual({ step: "72-checker-setupviolations" });
    const withCheck = { ...timing, checks: [{ id: "setup", label: "Setup timing", status: "failed" as const, required: true, detail: "", step: null, hint: null }] };
    expect(stageSelector(withCheck)).toEqual({ check: "setup" });
    const advisory = { ...timing, checks: [{ id: "max_slew", label: "Max slew", status: "failed" as const, required: false, detail: "", step: null, hint: null }] };
    expect(stageSelector(advisory)).toEqual({ step: "72-checker-setupviolations" });   // an advisory check did not block the build
    const counter = structuredClone(counterJson) as unknown as PipelineRecord;
    expect(stageSelector(counter.stages.find(item => item.id === "routing")!)).toEqual({});
  });
});

describe("what the header says", () => {
  it("names the failing stage, the finding and LibreLane's own step", () => {
    expect(failingLine(setup())).toBe("Timing & power analysis · Setup timing (step Checker.SetupViolations)");
    const bare = { ...setup(), stageLabel: null, step: null };
    expect(failingLine(bare)).toBe("Stage not recorded · Setup timing");
  });

  it("highlights only a line the tool's output names, and otherwise says it could not be identified", () => {
    expect(lineNotice(setup())).toBe("Highlighted line 43 of max.rpt.");
    expect(lineWhy(setup())).toContain("equals the worst setup slack the STA step recorded");
    const none = { ...setup(), line: { number: null, text: null, confidence: "none" as const, how: null, reason: "No 'slack (VIOLATED)' line matches." } };
    expect(lineNotice(none)).toBe(LINE_NOT_IDENTIFIED);
    expect(LINE_NOT_IDENTIFIED).toBe("Opened the report; the exact line could not be identified reliably.");
    expect(lineWhy(none)).toBe("No 'slack (VIOLATED)' line matches.");
    // a number without exact confidence is never shown as a line
    const doubtful = { ...setup(), line: { ...setup().line, confidence: "none" as const } };
    expect(lineNotice(doubtful)).toBe(LINE_NOT_IDENTIFIED);
    const noReport = { ...setup(), report: null };
    expect(lineNotice(noReport)).toBe("No saved report belongs to this finding.");
    expect(lineNotice({ ...setup(), report: { ...setup().report!, exists: false } })).toBe("No saved report belongs to this finding.");
  });

  it("shows the clock constraint the run used, from its constraints file or its configuration", () => {
    const sdc = clockRow(setup())!;
    expect(sdc.recorded).toBe(true);
    expect(sdc.text).toBe("create_clock -name clk -period 1 [get_ports clk]");
    expect(sdc.where).toBe("1 ns clock, from the constraints file counter.sdc, line 7, as this run was built");
    const config = clockRow({ ...setup(), constraint: { kind: "clock", source: "config", file: ".wafersmith/runs/a/design/config.json", line: null, text: "CLOCK_PERIOD = 25 ns on port clk", periodNs: 25 } })!;
    expect(config.where).toBe("25 ns clock, from the clock setting this run was built with (no constraints file was recorded)");
    const variable = clockRow({ ...setup(), constraint: { ...setup().constraint!, periodNs: null } })!;
    expect(variable.where).toContain("clock period not a plain number");
  });

  it("says the clock constraint was not recorded, and shows no clock row for a finding that is not about timing", () => {
    expect(clockRow({ ...setup(), constraint: null })).toEqual({ recorded: false, text: CLOCK_NOT_RECORDED, where: null });
    expect(CLOCK_NOT_RECORDED).toBe("Clock constraint: not recorded");
    expect(clockRow({ ...setup(), constraintRelevant: false })).toBeNull();
  });

  it("opens the report in the viewer, or a header-only tab when the run kept no report", () => {
    expect(evidenceArtifact(setup())).toEqual({
      name: "max.rpt", mediaType: "text/plain",
      path: ".wafersmith/runs/asic-c1ns00000001/design/runs/asic-c1ns00000001/55-openroad-stapostpnr/max_ss_100C_1v60/max.rpt" });
    const missing = { ...hold(), report: null };
    expect(evidenceArtifact(missing)).toEqual({ name: "Evidence · Hold timing", path: "evidence:step:73-checker-holdviolations", mediaType: EVIDENCE_ONLY });
    expect(evidenceArtifact({ ...hold(), report: { ...hold().report!, exists: false } }).mediaType).toBe(EVIDENCE_ONLY);
  });

  it("carries the daemon's guarantees: read only, a saved run", () => {
    expect(setup().readOnly).toBe(true);
    expect(setup().runId).toBe("asic-c1ns00000001");
  });
});
