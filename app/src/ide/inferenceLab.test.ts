import { describe, expect, it } from "vitest";
import labFixture from "./fixtures/lab-response.json";
import violationFixture from "./fixtures/lab-response-violation.json";
import emptySummaryFixture from "./fixtures/summary-empty.json";
import fullSummaryFixture from "./fixtures/summary-full.json";
import staleSummaryFixture from "./fixtures/summary-stale.json";
import ruleParity from "./fixtures/rule-parity.json";
import {
  LabUnavailable, TARGETS, appliedKey, applicableParameters, applyPayload, asicVerdict, changedNames, cycleRows, defaultsFor, describeSet, draftFrom,
  emptySweepRow, evaluateExpression, evaluateRule, evidenceRows, expandSweep, failureLines, formatAccuracy, formatCount, isDirty, markSimulation,
  matchingPreset, normalizeLab, normalizeSummary, parseInteger, parseValueList, referenceScript, referenceVerdict, resourceVerdict, shortHash,
  simulationRecordFromJob, simulationVerdict, stageOf, sweepRowFrom, sweepSetFrom, targetLabel, validateDraft, withStaleness,
  type AsicRecord, type Draft, type LabModel, type LabSummary,
} from "./inferenceLab";

/*
 * The fixtures in ./fixtures are real answers of the daemon's lab routes (daemon/nanomuckd/inference_api.py),
 * dumped from the daemon test project of tests/daemon/test_inference_lab.py: the front end is tested against the
 * shapes the daemon produces, not against shapes this file invents.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const clone = (value: unknown): Json => structuredClone(value);
const lab = (change: (raw: Json) => void = () => undefined, source: unknown = labFixture): LabModel => { const raw = clone(source); change(raw); return normalizeLab(raw); };
const summary = (change: (raw: Json) => void = () => undefined, source: unknown = fullSummaryFixture): LabSummary => { const raw = clone(source); change(raw); return normalizeSummary(raw); };
/** The lab with one project value changed (as `values` reports it). */
const withValue = (name: string, value: number) => lab(raw => { raw.values.find((item: Json) => item.id === name).value = value; });
/** The lab with the lanes as a free integer, so a field can break the rule that lanes divide the columns. */
const freeLanes = () => lab(raw => { delete raw.descriptor.parameters.find((item: Json) => item.id === "SB_LANES").choices; });

describe("lab descriptor", () => {
  it("reads stages, typed parameters, presets, rules, scripts and the applied state from the daemon's answer", () => {
    const model = lab();
    expect(model.title).toBe("Fixture lab");
    expect(model.labPath).toBe("ai/inference-lab.json");
    expect(model.stages.map(stage => stage.id)).toEqual(["mac", "qmac", "mv_accel"]);
    expect(model.stage).toBe("mv_accel");
    expect(model.applied).toBe(true);
    expect(model.values).toEqual({ SB_DATA_BITS: 8, SB_ACC_BITS: 20, SB_LANES: 4, SB_COLS: 36, SB_SHIFT: 6, SB_SAT: 1 });
    const byName = Object.fromEntries(model.parameters.map(parameter => [parameter.name, parameter]));
    expect(byName.SB_DATA_BITS).toMatchObject({ kind: "range", min: 4, max: 12, unit: "bits", label: "Data width" });
    expect(byName.SB_ACC_BITS.label).toBe("Acc bits");                           // no label in the descriptor: made from the id
    expect(byName.SB_LANES.kind).toBe("choice");
    expect(byName.SB_LANES.choices.map(choice => choice.value)).toEqual([1, 2, 4, 6, 12]);
    expect(byName.SB_COLS.kind).toBe("fixed");                                   // min equals max: set by the model
    expect(model.presets.map(preset => [preset.id, preset.stage])).toEqual([["wide", "mv_accel"], ["narrow", "mv_accel"]]);
    expect(model.rules.map(rule => [rule.id, rule.expression])).toEqual([["lanes-divide-cols", "SB_COLS % SB_LANES == 0"], ["product-fits", "SB_ACC_BITS >= 2 * SB_DATA_BITS"]]);
    expect(model.scripts.map(script => script.id)).toEqual(["vectors", "train"]);
    expect(model.scripts[0]).toMatchObject({ path: "ref/gen_vectors.py", args: ["--check"], stages: ["mv_accel"], timeoutSeconds: 60 });
    expect(model.referenceReport).toBe("generated/reference-report.json");
    expect(model.revision).toBe(labFixture.sha256);
    expect(model.generated.map(file => [file.path, file.script, file.exists])).toEqual([
      ["generated/vectors.svh", "vectors", true], ["generated/weights.svh", "vectors", true], ["generated/reference-report.json", "vectors", false], ["model/weights.json", "train", false]]);   // the report is not written yet in this answer
    expect(model.issues).toEqual([]);
  });

  it("shows no parameters for a stage that lists none, and the descriptor's own order and defaults for the others", () => {
    const model = lab();
    expect(applicableParameters(model, "mac")).toEqual([]);
    expect(applicableParameters(model, "qmac").map(parameter => parameter.name)).toEqual(["SB_DATA_BITS", "SB_ACC_BITS", "SB_SHIFT", "SB_SAT"]);
    expect(applicableParameters(model, "mv_accel")).toHaveLength(6);               // a stage that lists no parameters takes all of them
    expect(defaultsFor(model, "qmac").SB_ACC_BITS).toBe(24);                       // the parameter's default
    expect(defaultsFor(model, "mv_accel").SB_ACC_BITS).toBe(20);                   // the stage's own default
    expect(defaultsFor(model, "mv_accel").SB_DATA_BITS).toBe(8);
  });

  it("finds the reference script by the report it writes, never by being the only script", () => {
    const model = lab();
    expect(referenceScript(model, "mv_accel")).toMatchObject({ id: "vectors", path: "ref/gen_vectors.py" });
    expect(referenceScript(model, "qmac")).toBeNull();                              // the vectors script is for stage 3; the retraining script is not a reference script
    expect(referenceScript(model, "mac")).toBeNull();
    expect(stageOf(model, "mv_accel").reference).toBe(true);
    expect(stageOf(model, "qmac").reference).toBe(false);
    expect(stageOf(model, "mac").reference).toBe(false);
    const named = lab(raw => { delete raw.descriptor.reference; });
    expect(referenceScript(named, "mv_accel")?.id).toBe("vectors");                 // no report named: a telling id still finds it
  });

  it("falls back to the first stage when the project matches none, and keeps the project's own invalid values visible", () => {
    const none = lab(raw => { raw.stage = null; });
    expect([none.stage, none.applied]).toEqual(["mac", false]);
    const broken = lab(() => undefined, violationFixture);
    expect(broken.values.SB_LANES).toBe(5);
    expect(broken.issues.map(issue => issue.message)).toEqual([
      "SB_LANES: 5 is not one of 1, 2, 4, 6, 12", "rules.lanes-divide-cols: SB_LANES must divide SB_COLS (SB_COLS % SB_LANES == 0)"]);
    expect(broken.issues[1].rule).toBe("lanes-divide-cols");
  });

  it("refuses what it cannot show, saying why", () => {
    expect(() => normalizeLab(null)).toThrow(/unreadable/);
    expect(() => normalizeLab({ present: false, labPath: "ai/inference-lab.json" })).toThrow(LabUnavailable);
    try { normalizeLab({ present: false, labPath: "ai/inference-lab.json" }); } catch (error) {
      expect(error).toMatchObject({ kind: "missing" });
      expect((error as Error).message).toContain("no inference lab descriptor (ai/inference-lab.json)");
    }
    try { normalizeLab({ present: true, descriptor: {}, errors: [{ path: "parameters.0.default", message: "default 99 is outside 4..12" }] }); } catch (error) {
      expect(error).toMatchObject({ kind: "invalid" });
      expect((error as Error).message).toContain("parameters.0.default: default 99 is outside 4..12");
    }
    expect(() => normalizeLab({ present: true, descriptor: { parameters: [], stages: [] }, errors: [] })).toThrow(/no stages or no parameters/);
    expect(() => normalizeLab({ present: true, descriptor: null, errors: [] })).toThrow(LabUnavailable);
  });
});

describe("parameter validation", () => {
  const stage = "mv_accel";
  const draft = (model: LabModel, change: Draft = {}): Draft => ({ ...draftFrom(model, stage, {}), ...change });

  it("accepts the defaults and reports nothing", () => {
    const model = lab();
    expect(validateDraft(model, stage, draft(model))).toEqual([]);
    expect(validateDraft(model, "mac", {})).toEqual([]);
  });

  it("explains ranges with the unit and says what is wrong with non-numbers", () => {
    const model = lab();
    const issues = Object.fromEntries(validateDraft(model, stage, draft(model, { SB_DATA_BITS: "13", SB_SHIFT: "-1", SB_SAT: "abc", SB_ACC_BITS: "" })).map(issue => [issue.name, issue.message]));
    expect(issues.SB_DATA_BITS).toBe("Data width must be at most 12 bits.");
    expect(issues.SB_SHIFT).toBe("Shift must be at least 0.");
    expect(issues.SB_SAT).toBe('Sat must be a whole number, not "abc".');
    expect(issues.SB_ACC_BITS).toBe("Acc bits needs a whole number.");
    expect(validateDraft(model, stage, draft(model, { SB_SHIFT: "6.5" }))[0].message).toContain("whole number");
  });

  it("never reads a comma as nothing", () => {
    const model = lab(), said = (text: string) => validateDraft(model, stage, draft(model, { SB_ACC_BITS: text }))[0]?.message;
    expect(said("10,5")).toBe('Acc bits must be a whole number, not "10,5".');
    expect(said("1,000")).toBe('"1,000" can mean 1 or 1000. Write it with a decimal point, or without the comma.');
    expect(parseValueList("10,5")).toEqual({ values: [], error: '"10,5" can be one number or two. Only whole numbers count here: write 10; 5 for two values.' });
    expect(parseValueList("10; 5").values).toEqual([10, 5]);
    expect(parseValueList("2, 4, 6").values).toEqual([2, 4, 6]);
  });

  it("rejects values outside an enumeration", () => {
    const model = lab();
    expect(validateDraft(model, stage, draft(model, { SB_LANES: "5" })).map(issue => issue.message)).toEqual(["Lanes must be one of 1, 2, 4, 6, 12."]);
  });

  it("enforces the descriptor's rule that lanes divide columns, naming the offending field", () => {
    const model = freeLanes();
    expect(validateDraft(model, stage, draft(model, { SB_LANES: "5" }))).toEqual([
      { name: "SB_LANES", severity: "error", message: "SB_LANES must divide SB_COLS (SB_COLS % SB_LANES == 0)", rule: "lanes-divide-cols" }]);
    expect(validateDraft(model, stage, draft(model, { SB_LANES: "9" }))).toEqual([]);
    expect(validateDraft(model, "qmac", draftFrom(model, "qmac", {}))).toEqual([]);   // the rule names SB_LANES, which stage 2 does not have
  });

  it("shows a rule that involves several editable parameters on its own, not on a field", () => {
    const model = lab();
    const issues = validateDraft(model, stage, draft(model, { SB_DATA_BITS: "12" }));       // 20 >= 2 * 12 is false
    expect(issues).toEqual([{ name: null, severity: "error", message: "The accumulator must hold a full product (SB_ACC_BITS >= 2 * SB_DATA_BITS)", rule: "product-fits" }]);
    expect(validateDraft(model, "qmac", draftFrom(model, "qmac", { SB_DATA_BITS: 12 }))).toEqual([]);                      // stage 2 defaults ACC to 24: 24 >= 24 holds
    expect(validateDraft(model, "qmac", draftFrom(model, "qmac", { SB_DATA_BITS: 12, SB_ACC_BITS: 20 }))[0]).toMatchObject({ rule: "product-fits" });
  });

  it("skips a rule whose inputs are invalid: the field's own message already explains it", () => {
    const model = freeLanes();
    const issues = validateDraft(model, stage, draft(model, { SB_LANES: "x" }));
    expect(issues).toHaveLength(1);
    expect(issues[0].rule).toBeNull();
  });

  it("fills {NAME} placeholders of a rule message, and counts a rule that cannot be evaluated as broken, like the daemon", () => {
    const model = lab(raw => {
      raw.descriptor.rules.push({ id: "shift-below-data", expr: "SB_SHIFT < SB_DATA_BITS", message: "Shift ({SB_SHIFT}) must stay below the data width ({SB_DATA_BITS})." });
      raw.descriptor.rules.push({ id: "divides-by-zero", expr: "SB_COLS // (SB_SHIFT - 6) > 0", message: "Needs a shift other than 6." });
    });
    const messages = validateDraft(model, stage, draft(model, { SB_SHIFT: "9", SB_DATA_BITS: "8" })).map(issue => issue.message);
    expect(messages).toContain("Shift (9) must stay below the data width (8). (SB_SHIFT < SB_DATA_BITS)");
    expect(validateDraft(model, stage, draft(model, { SB_SHIFT: "6" })).map(issue => issue.message))
      .toContain("Needs a shift other than 6.: the rule cannot be evaluated (integer division or modulo by zero)");
  });
});

describe("expressions", () => {
  const ev = (source: string, variables: Record<string, number> = {}) => evaluateExpression(source, variables);
  it("follows Python's precedence and associativity", () => {
    expect(ev("2 + 3 * 4")).toBe(14);
    expect(ev("(2 + 3) * 4")).toBe(20);
    expect(ev("10 - 4 - 3")).toBe(3);
    expect(ev("17 % 5 + 1")).toBe(3);
    expect(ev("-3 + 5")).toBe(2);
    expect(ev("8 // 2 // 2")).toBe(2);
    expect(ev("1 << 2 + 1")).toBe(8);                                           // shifts bind looser than +
    expect(ev("1 + 1 << 2")).toBe(8);
  });
  it("floors and takes the divisor's sign like Python", () => {
    expect(ev("-7 // 2")).toBe(-4);
    expect(ev("-7 % 3")).toBe(2);
    expect(ev("7 % -3")).toBe(-2);
    expect(ev("-7 >> 1")).toBe(-4);
  });
  it("evaluates comparisons and logic to 1 or 0, chaining comparisons", () => {
    expect(ev("A < B", { A: 1, B: 2 })).toBe(1);
    expect(ev("A >= B", { A: 1, B: 2 })).toBe(0);
    expect(ev("A == 3 and B != 3", { A: 3, B: 2 })).toBe(1);
    expect(ev("A == 4 or B == 2", { A: 3, B: 2 })).toBe(1);
    expect(ev("not (A == 3)", { A: 3 })).toBe(0);
    expect(ev("not A == 3", { A: 3 })).toBe(0);                                  // `not` binds looser than ==
    expect(ev("1 < 2 < 3")).toBe(1);
    expect(ev("1 < 3 < 2")).toBe(0);
    expect(ev("True and not False")).toBe(1);
    expect(ev("SB_COLS % SB_LANES == 0", { SB_COLS: 36, SB_LANES: 12 })).toBe(1);
    expect(ev("SB_COLS % SB_LANES == 0", { SB_COLS: 36, SB_LANES: 5 })).toBe(0);
  });
  it("short-circuits like the daemon, so a guarded division never fails", () => {
    expect(ev("A != 0 and 10 // A > 1", { A: 0 })).toBe(0);
    expect(ev("A == 0 or 10 // A > 1", { A: 0 })).toBe(1);
    expect(evaluateRule("A != 0 and 10 // A > 1", { A: 0 })).toEqual({ state: "violated" });
  });
  it("tells a runtime failure from a syntax problem", () => {
    expect(evaluateRule("4 // 0 > 1", {})).toEqual({ state: "unevaluable", reason: "integer division or modulo by zero" });
    expect(evaluateRule("1 << 65", {})).toEqual({ state: "unevaluable", reason: "shift distance must be between 0 and 64" });
    expect(evaluateRule("1 << -1", {})).toEqual({ state: "unevaluable", reason: "shift distance must be between 0 and 64" });
    expect(evaluateRule("2 +", {}).state).toBe("syntax");
    expect(evaluateRule("(2", {}).state).toBe("syntax");
    expect(evaluateRule("2 3", {}).state).toBe("syntax");
    expect(evaluateRule("", {}).state).toBe("syntax");
    expect(evaluateRule("A > 1", {})).toMatchObject({ state: "unevaluable", reason: "A has no value" });
  });
  it("returns null for anything outside the grammar and never executes code", () => {
    for (const source of ["A + 1", "4 // 0", "4 % 0", "2 +", "(2", "2 3", "", "process.exit(1)", "constructor('return 1')()", "1 ? 2 : 3",
      "A && B", "A || B", "!A", "8 / 2", "A.b", "[1]", "x = 1", "1 << 65", "0x10"]) expect(ev(source), source).toBeNull();
  });
  it("gives the daemon's answer on rules the daemon itself evaluated: holds, violated and cannot be evaluated", () => {
    // fixtures/rule-parity.json: 240 random rules from the grammar (nested logic, chained comparisons, floor division and remainder of negative
    // numbers, shifts, division by zero, shifts out of range) with the result of nanomuckd.inference_lab.rule_holds; the full run of 7,815
    // cases (1,989 of them unevaluable) agreed with this evaluator in every case.
    expect(ruleParity).toHaveLength(240);
    for (const item of ruleParity) {
      const outcome = evaluateRule(item.expr, item.values);
      expect({ holds: outcome.state === "holds", cannot: outcome.state === "unevaluable" }, `${item.expr} with ${JSON.stringify(item.values)}`)
        .toEqual({ holds: item.holds, cannot: item.reason !== null });
    }
  });
});

describe("drafts and what Apply writes", () => {
  it("tracks changes against the applied state, per stage", () => {
    const model = lab();
    const draft = draftFrom(model, "mv_accel", model.values);
    expect(isDirty(model, "mv_accel", draft)).toBe(false);
    expect(isDirty(model, "mv_accel", { ...draft, SB_SHIFT: "7" })).toBe(true);
    expect(changedNames(model, "mv_accel", { ...draft, SB_SHIFT: "7", SB_SAT: "0" })).toEqual(["SB_SHIFT", "SB_SAT"]);
    expect(isDirty(model, "qmac", draftFrom(model, "qmac", {}))).toBe(true);        // another stage always needs Apply
    expect(isDirty(lab(raw => { raw.stage = null; }), "mac", {})).toBe(true);          // nothing applied yet
  });

  it("sends only the editable parameters of the stage as whole numbers", () => {
    const model = lab();
    const payload = applyPayload(model, "mv_accel", { ...draftFrom(model, "mv_accel", model.values), SB_SHIFT: "7", SB_SAT: "nope" });
    expect(payload).toEqual({ SB_DATA_BITS: 8, SB_ACC_BITS: 20, SB_LANES: 4, SB_SHIFT: 7 });
    expect(payload).not.toHaveProperty("SB_COLS");                                // fixed by the model
    expect(payload).not.toHaveProperty("SB_SAT");                                 // does not parse
    expect(applyPayload(model, "mac", {})).toEqual({});
  });

  it("keys the applied state so records for another state can be told apart", () => {
    const a = appliedKey(lab()), b = appliedKey(withValue("SB_SHIFT", 7));
    expect(a).not.toBe(b);
    expect(appliedKey(lab())).toBe(a);
    expect(appliedKey(lab(raw => { raw.stage = "qmac"; }))).not.toBe(a);
    expect(appliedKey(lab(raw => { raw.stage = null; }))).toBe("none|");
  });

  it("recognises a preset by its values", () => {
    const model = lab();
    const wide = draftFrom(model, "mv_accel", { ...defaultsFor(model, "mv_accel"), SB_LANES: 12 });
    expect(matchingPreset(model, "mv_accel", wide)?.id).toBe("wide");
    expect(matchingPreset(model, "mv_accel", draftFrom(model, "mv_accel", { SB_LANES: 12, SB_SHIFT: 3 }))).toBeNull();
    const narrow = draftFrom(model, "mv_accel", { ...defaultsFor(model, "mv_accel"), SB_DATA_BITS: 4, SB_ACC_BITS: 12 });
    expect(matchingPreset(model, "mv_accel", narrow)?.id).toBe("narrow");
  });

  it("parses whole numbers only", () => {
    expect(parseInteger(" 12 ")).toBe(12);
    expect(parseInteger("-3")).toBe(-3);
    for (const bad of ["", "1.5", "1e3", "0x10", "abc", "9007199254740993"]) expect(parseInteger(bad)).toBeNull();
  });
});

/* ------------------------------------------------------------------------------------------ evidence */

describe("recorded evidence", () => {
  it("reads the reference report, the bench result line, resource records with provenance and the build", () => {
    const s = summary();
    expect(s.stage).toBe("mv_accel");
    expect(s.values).toEqual({ SB_DATA_BITS: 8, SB_ACC_BITS: 20, SB_LANES: 4, SB_COLS: 36, SB_SHIFT: 6, SB_SAT: 1 });

    expect(s.reference).toMatchObject({ reportState: "present", reportPath: "generated/reference-report.json", paramsMatch: true, vectors: 44, images: 24, script: "ref/gen_vectors.py" });
    expect(s.reference?.dataset).toContain("on this 24-image synthetic set; no claim is made for any other data");   // the report's own statement of what the accuracy covers
    expect(s.reference?.accuracy.map(row => [row.id, row.correct, row.total])).toEqual([["float", 23, 24], ["quantised", 22, 24]]);
    expect(s.reference?.predicted).toEqual({ cyclesPerInference: 38, loadCycles: 0, totalCycles: 1672, formula: "ROWS * ceil(COLS / LANES) + 2" });
    expect(s.reference?.recorded.map(file => file.path)).toEqual(["generated/vectors.svh", "generated/weights.svh"]);
    expect(s.reference?.generated.map(file => [file.path, file.exists])).toEqual([
      ["generated/vectors.svh", true], ["generated/weights.svh", true], ["generated/reference-report.json", true], ["model/weights.json", false]]);

    expect(s.simulation).toMatchObject({ status: "succeeded", jobId: "sim-aaa", bench: "mv_accel_tb", vectors: 44, mismatches: 0, cyclesPerInference: 38, loadCycles: 0,
      totalCycles: 1672, overflows: 0, saturations: 3, paramsMatch: true, stale: false, firstMismatch: null, resultError: null });
    expect(s.simulation?.params.SB_LANES).toBe(4);

    expect(s.resources.map(record => record.target)).toEqual(["generic", "ice40", "sky130A"]);
    const [generic, ice40, sky130] = s.resources;
    expect(generic).toMatchObject({ jobId: "synth-gen", status: "succeeded", top: "mv_accel", total: 1500, areaUm2: null, stale: false });
    expect(generic.byType.map(cell => [cell.type, cell.count])).toEqual([["$_DFF_P_", 700], ["$_AND_", 400], ["$_XOR_", 400]]);   // by count, then name
    expect(generic.groups).toEqual([{ label: "logic gates", count: 800 }, { label: "flip-flops", count: 700 }]);
    expect(generic.provenance).toMatchObject({
      tool: "Yosys", version: "Yosys 0.62", command: "yosys -Q -T -s .wafersmith/runs/synth-gen/synth.ys", synthesis: "synth -flatten -top mv_accel",
      mapping: "technology-independent gate cells ($_AND_, $_DFF_*, ...)", top: "mv_accel", defines: { SB_LANES: "4", SB_SHIFT: "6" }, includeDirs: ["src", "generated"],
      sourceHashes: [{ path: "src/mv_accel.sv", sha256: "c".repeat(64) }], ranAt: "2026-11-23T10:02:00+00:00", scope: "Yosys technology mapping only: no placement.",
    });
    expect(generic.provenance.script.startsWith("read_verilog -sv -DSB_LANES=4")).toBe(true);   // the exact script, kept apart from the command line
    expect(generic.provenance.extras).toEqual([{ label: "Statistics by", value: "Yosys 0.62" }]);
    expect(ice40).toMatchObject({ total: 300, groups: [] });
    expect(ice40.provenance.scope).toBe(TARGETS.ice40.scope);                              // the record names no scope sentence: the target's own is shown
    expect(sky130).toMatchObject({ jobId: "asic-aaa", total: 26, areaUm2: 380.3648, groups: [], top: "counter" });   // LibreLane's synthesis step: the target is the PDK
    expect(sky130.provenance.extras.map(item => item.label)).toEqual(["Source", "Run", "LibreLane", "Report", "Report SHA-256"]);
    expect(sky130.provenance.scope).toContain("before floorplan, placement");

    expect(s.asic).toMatchObject({ state: "passed", jobId: "asic-aaa", areaUm2: 6761.48, wns: 5.44, cellCount: 1803 });
    expect(s.asic?.detail).toContain("instance area 6,761 µm², worst setup slack of every corner timed 5.44 ns, 1,803 cells");
    expect(s.verified.map(row => [row.target, row.status])).toEqual([
      ["simulation", "verified"], ["synthesis-generic", "estimate"], ["synthesis-ice40", "estimate"], ["synthesis-xc7", "not_performed"], ["asic", "verified"], ["fpga", "not_performed"], ["silicon", "not_performed"]]);
  });

  it("reads a project with no runs: nothing recorded, a report that is missing", () => {
    const s = summary(() => undefined, emptySummaryFixture);
    expect(s.reference).toMatchObject({ reportState: "missing", reportPath: "generated/reference-report.json", vectors: null, accuracy: [], predicted: null });
    expect(s.simulation).toBeNull();
    expect(s.resources).toEqual([]);
    expect(s.asic).toBeNull();
    expect(s.verified.every(row => row.status === "not_performed")).toBe(true);
  });

  it("reads a failing result with its first mismatch and the accuracy spelled as fractions", () => {
    const s = summary(raw => {
      raw.simulation = { jobId: "sim-bad", status: "failed", stale: false, staleReason: null, paramsMatch: true, error: "Verilator simulation failed", completedAt: "2026-11-23T10:05:00Z",
        result: { bench: "mv_accel_tb", vectors: 44, mismatches: 3, first_mismatch: { vector: 17, expected: 2, got: 1, detail: "class output" }, params: raw.params } };
      raw.reference.report.accuracy = { float: 0.9583, quantised: 0.9167 };
    });
    expect(s.simulation).toMatchObject({ status: "failed", error: "Verilator simulation failed", mismatches: 3, ranAt: "2026-11-23T10:05:00Z" });
    expect(s.simulation?.firstMismatch).toEqual({ index: 17, expected: "2", actual: "1", detail: "class output" });
    expect(s.reference?.accuracy.find(row => row.id === "float")).toMatchObject({ fraction: 0.9583, correct: 23, total: 24 });
  });

  it("takes the size of the evaluation set from the accuracy figures when the report names none", () => {
    const s = summary(raw => { delete raw.reference.report.images; delete raw.reference.report.vectorCounts; });
    expect(s.reference?.images).toBe(24);
  });

  it("keeps a malformed result line as an error, not as numbers", () => {
    const s = summary(raw => { raw.simulation.result = { error: "SB_RESULT is not valid JSON", line: "SB_RESULT {oops" }; });
    expect(s.simulation).toMatchObject({ resultError: "SB_RESULT is not valid JSON", vectors: null, mismatches: null });
    expect(simulationVerdict(s.simulation, true)).toMatchObject({ verdict: "unverified" });
  });

  it("tells an unreadable report from a missing one, and rejects an unreadable answer", () => {
    const unreadable = summary(raw => { raw.reference.report = null; });
    expect(unreadable.reference?.reportState).toBe("unreadable");                          // the file exists but is not a JSON object
    expect(referenceVerdict(unreadable.reference)).toMatchObject({ verdict: "unverified", label: "Unreadable" });
    expect(normalizeSummary({})).toMatchObject({ reference: null, simulation: null, resources: [], asic: null, verified: [] });
    expect(() => normalizeSummary("nope")).toThrow(/unreadable/);
  });

  it("reads each ASIC outcome without guessing", () => {
    const asic = (change: Json) => summary(raw => { Object.assign(raw.asic, change); }).asic!;
    expect(asic({ status: "running", accepted: null })).toMatchObject({ state: "running" });
    // Finished without a judgement, or with one that nothing backs: the word "Accepted" stands nowhere.
    for (const change of [{ accepted: null }, { accepted: true, checks: 0 }]) {
      const record = asic({ status: "succeeded", ...change });
      expect(record).toMatchObject({ state: "unjudged" });
      expect(asicVerdict(record)).toMatchObject({ verdict: "unverified", label: "Finished, not judged", tone: "warn", detail: expect.stringContaining("not shown as accepted") });
    }
    expect(asic({ status: "failed", accepted: false, error: "Build not accepted: setup" })).toMatchObject({ state: "failed", detail: "Build not accepted: setup" });
    expect(asic({ stale: true, staleReason: "design files changed since" })).toMatchObject({ state: "stale", detail: "design files changed since" });
    expect(summary(raw => { raw.asic = null; }).asic).toBeNull();
  });

  it("labels the setup slack of an accepted build by the corners it is about", () => {
    const asic = (change: Json) => summary(raw => { Object.assign(raw.asic, change); }).asic!;
    // The real accelerator run: accepted at the corners the policy judges (+9.3 ns), -4.79 ns at a slow corner it does not judge.
    const mixed = asic({ wns: -4.79, setup: { status: "passed", judgedSlackNs: 9.3, worstSlackNs: -4.79, worstCorner: "max_ss_100C_1v60", unjudgedBelowZero: 3 } });
    expect(mixed.state).toBe("passed");
    expect(mixed.detail).toContain("setup slack 9.3 ns at the judged corners, -4.79 ns at the worst corner timed, which the build policy does not judge");
    expect(mixed.detail).not.toContain("worst setup slack -4.79");
    // Every corner agrees, or the daemon sent no `setup` object (an older daemon): the one number is the worst of every corner timed.
    expect(asic({ setup: { judgedSlackNs: 5.44, worstSlackNs: 5.44 } }).detail).toContain("worst setup slack of every corner timed 5.44 ns");
    expect(asic({ wns: -2 }).detail).toContain("worst setup slack of every corner timed -2 ns");
  });

  it("names the area as the instance area, and the standard-cell area when the daemon knows it", () => {
    const asic = (change: Json) => summary(raw => { Object.assign(raw.asic, change); }).asic!;
    expect(asic({}).detail).toContain("instance area 6,761 µm²");
    expect(asic({}).detail).not.toContain("standard cells");
    const known = asic({ standardCellAreaUm2: 4980.4 });
    expect(known.detail).toContain("instance area 6,761 µm², standard cells 4,980 µm²");
    expect(known.detail).not.toMatch(/(?<!instance )area 6,761/);   // never the bare word "area" beside the instance figure
  });

  it("shows a build marked accepted with no recorded check result as not judged, never as accepted", () => {
    const asic = (change: Json) => summary(raw => { Object.assign(raw.asic, change); }).asic!;
    const empty = asic({ accepted: true, checks: 0 });
    expect(empty.state).toBe("unjudged");
    expect(empty.detail).toContain("no check result is recorded");
    expect(asic({ accepted: true, checks: 12 }).state).toBe("passed");                    // checks were recorded: accepted stands
    expect(asic({ accepted: true }).state).toBe("passed");                               // an older daemon sends no count: the flag stands
    expect(asic({ accepted: true, checks: 0, stale: true, staleReason: "design files changed since" }).state).toBe("stale");   // staleness is judged first
    expect(asic({ accepted: true, checks: 0, status: "running" }).state).toBe("running");
  });
});

describe("staleness", () => {
  it("is not stale when the records were made for the applied parameters", () => {
    const marked = withStaleness(summary(), lab());
    expect(marked.simulation?.stale).toBe(false);
    expect(marked.reference?.stale).toBe(false);
    expect(marked.resources.map(record => record.stale)).toEqual([false, false, false]);
  });

  it("marks records recorded for other parameters and says which", () => {
    const marked = withStaleness(summary(), withValue("SB_LANES", 2));
    expect(marked.simulation).toMatchObject({ stale: true, staleReason: "Parameters changed since: SB_LANES 4 → 2" });
    expect(marked.reference).toMatchObject({ stale: true, staleReason: "Parameters changed since: SB_LANES 4 → 2" });
    expect(marked.resources[0].staleReason).toContain("SB_LANES 4 → 2");
    expect(marked.resources[1].stale).toBe(false);                                       // the iCE40 record names no defines: nothing to compare
    expect(marked.resources[2].stale).toBe(false);                                       // a LibreLane synthesis record is judged by the daemon's flag only
  });

  it("marks a bench of another stage, and tolerates a bench that prints its module without _tb", () => {
    const qmac = lab(raw => { raw.stage = "qmac"; });
    expect(withStaleness(summary(), qmac).simulation?.staleReason).toContain("This run used mv_accel_tb; the project now simulates qmac_tb");
    const bare = summary(raw => { raw.simulation.result.bench = "mv_accel"; });
    expect(withStaleness(bare, lab()).simulation?.stale).toBe(false);
    expect(markSimulation(bare.simulation!, lab()).stale).toBe(false);
  });

  it("keeps the daemon's own stale flag and reason", () => {
    const marked = withStaleness(normalizeSummary(clone(staleSummaryFixture)), lab());
    expect(marked.simulation).toMatchObject({ stale: true, staleReason: "design files changed since" });
    expect(marked.resources.every(record => record.stale && record.staleReason === "design files changed since")).toBe(true);
    expect(marked.asic).toMatchObject({ state: "stale" });
  });

  it("marks the reference stale when a generated file no longer matches the hash its report recorded", () => {
    const drifted = summary(raw => { raw.reference.files[0].sha256 = "f".repeat(64); });
    expect(withStaleness(drifted, lab()).reference).toMatchObject({ stale: true, staleReason: "Generated files changed since the report was written: generated/vectors.svh" });
    const other = summary(raw => { raw.reference.paramsMatch = false; raw.reference.report.params = {}; });
    expect(withStaleness(other, lab()).reference?.staleReason).toBe("The report was written for other parameters than the ones in the project");
  });
});

describe("verdicts never show success without evidence", () => {
  const sim = (change: (raw: Json) => void = () => undefined) => summary(raw => change(raw.simulation)).simulation;
  it("verifies only a succeeded recorded run with vectors and zero mismatches", () => {
    expect(simulationVerdict(sim(), true)).toMatchObject({ verdict: "verified", tone: "ok", label: "Verified bit-exact" });
    expect(simulationVerdict(null, true)).toMatchObject({ verdict: "not-run", tone: "neutral" });
    expect(simulationVerdict(sim(raw => { raw.result.vectors = 0; }), true).verdict).toBe("unverified");
    expect(simulationVerdict(sim(raw => { raw.result = { bench: "x", ovf: 0 }; }), true).verdict).toBe("unverified");   // finished, but no vector and mismatch counts
    expect(simulationVerdict(sim(raw => { raw.result = null; }), true).verdict).toBe("unverified");
    expect(simulationVerdict(sim(raw => { raw.status = "mystery"; }), true).verdict).toBe("unverified");
  });

  it("treats any mismatch as a failure even if the job says it succeeded", () => {
    expect(simulationVerdict(sim(raw => { raw.result.mismatches = 2; }), true)).toMatchObject({ verdict: "failed", tone: "bad", detail: "2 of 44 vectors do not match the reference." });
    expect(simulationVerdict(sim(raw => { raw.status = "failed"; raw.error = "boom"; }), true)).toMatchObject({ verdict: "failed", detail: "boom" });
  });

  it("keeps running, cancelled, stale and failed distinct", () => {
    expect(simulationVerdict(sim(raw => { raw.status = "running"; }), true).verdict).toBe("running");
    expect(simulationVerdict(sim(raw => { raw.status = "cancelled"; }), true).verdict).toBe("cancelled");
    const stale = { ...sim()!, stale: true, staleReason: "changed" };
    expect(simulationVerdict(stale, true)).toMatchObject({ verdict: "stale", tone: "warn", detail: "changed" });
    expect(simulationVerdict({ ...stale, status: "failed" }, true).verdict).toBe("stale");           // stale wins: it is about another project state
  });

  it("calls a stage without vectors 'bench passed', never 'verified bit-exact'", () => {
    expect(simulationVerdict(sim(raw => { raw.result = null; }), false)).toMatchObject({ verdict: "bench-passed" });
  });

  it("labels Yosys numbers as estimates and everything else by what was recorded", () => {
    const [generic] = summary().resources;
    expect(resourceVerdict(generic)).toMatchObject({ verdict: "estimate", label: "Estimate", tone: "info" });
    expect(resourceVerdict(undefined).verdict).toBe("not-run");
    expect(resourceVerdict({ ...generic, stale: true, staleReason: "x" }).verdict).toBe("stale");
    expect(resourceVerdict({ ...generic, status: "failed", error: "yosys died" })).toMatchObject({ verdict: "failed", detail: "yosys died" });
    expect(resourceVerdict({ ...generic, total: null, areaUm2: null }).verdict).toBe("unverified");
  });

  it("verdicts the reference by its report and its generated files", () => {
    const reference = summary().reference;
    expect(referenceVerdict(reference, "vectors")).toMatchObject({ verdict: "generated", tone: "ok" });    // model/weights.json (the retraining script's file) is not part of this step
    expect(referenceVerdict(null).verdict).toBe("not-run");
    expect(referenceVerdict(summary(() => undefined, emptySummaryFixture).reference).verdict).toBe("not-run");
    expect(referenceVerdict({ ...reference!, stale: true, staleReason: "other parameters" })).toMatchObject({ verdict: "stale", detail: "other parameters" });
    const incomplete = summary(raw => { raw.reference.files[0].exists = false; raw.reference.files[0].sha256 = null; }).reference;
    expect(referenceVerdict(incomplete, "vectors")).toMatchObject({ verdict: "unverified", label: "Incomplete" });
    expect(referenceVerdict(incomplete, "vectors").detail).toContain("generated/vectors.svh");
    const unparameterised = summary(raw => { raw.reference.paramsMatch = null; raw.reference.report.params = {}; }).reference;
    expect(referenceVerdict(unparameterised, "vectors").detail).toContain("records no parameters");
  });

  it("verdicts the ASIC build", () => {
    const record = (state: AsicRecord["state"], detail = "", staleReason: string | null = null): AsicRecord => ({ state, detail, jobId: "a", staleReason, ranAt: null, areaUm2: null, wns: null, cellCount: null });
    expect(asicVerdict(record("passed")).verdict).toBe("accepted");
    expect(asicVerdict(record("passed")).detail).toContain("not signoff or tapeout readiness");
    expect(asicVerdict(record("unjudged", "No check result.")).tone).toBe("warn");
    expect(asicVerdict(record("stale", "", "files changed")).detail).toBe("files changed");
    expect(asicVerdict(record("running")).verdict).toBe("running");
    expect(asicVerdict(null).verdict).toBe("not-run");
  });
});

describe("verified, estimate, not performed", () => {
  const model = lab();
  const rowsOf = (s: LabSummary | null) => Object.fromEntries(evidenceRows(model, s).map(row => [row.id, row]));

  it("lists what was not performed even when nothing has run", () => {
    const rows = rowsOf(null);
    expect(Object.keys(rows)).toEqual(["simulation", "resource-generic", "resource-ice40", "resource-xc7", "asic", "fpga", "silicon"]);
    expect(rows.simulation.verdict.verdict).toBe("not-run");
    expect(rows["resource-generic"].verdict.verdict).toBe("not-run");
    expect(rows.asic.verdict.verdict).toBe("not-run");
    expect(rows.fpga.verdict).toMatchObject({ verdict: "not-performed", label: "Not performed" });
    expect(rows.fpga.basis).toContain("No Vivado, Quartus or nextpnr");
    expect(rows.silicon.verdict.verdict).toBe("not-applicable");
    expect(evidenceRows(model, null).every(row => row.verdict.tone !== "ok")).toBe(true);    // no green without a record
  });

  it("shows Verified, Estimate and Accepted only from records, with the daemon's sentence as the basis", () => {
    const rows = rowsOf(withStaleness(summary(), model));
    expect(rows.simulation.verdict.verdict).toBe("verified");
    expect(rows.simulation.jobId).toBe("sim-aaa");
    expect(rows.simulation.basis).toBe("Verilator: 44 vectors, 0 mismatches against the Python reference, for the recorded parameters (RTL simulation only).");
    expect(rows["resource-generic"].verdict.verdict).toBe("estimate");
    expect(rows["resource-generic"].basis).toBe("1500 cells by Yosys technology mapping (gates); an estimate: no placement, routing or timing, no vendor tool.");
    expect(rows["resource-ice40"].verdict.verdict).toBe("estimate");
    expect(rows["resource-xc7"].verdict.verdict).toBe("not-run");
    expect(rows["resource-sky130A"].verdict.verdict).toBe("estimate");                        // LibreLane's synthesis step: before placement
    expect(rows.asic.verdict.verdict).toBe("accepted");
    expect(rows.asic.basis).toContain("not a tapeout or signoff certification");
    expect(rows.fpga.verdict.verdict).toBe("not-performed");
  });

  it("never shows a stale record as a success", () => {
    const rows = rowsOf(withStaleness(normalizeSummary(clone(staleSummaryFixture)), model));
    for (const id of ["simulation", "resource-generic", "resource-ice40", "resource-sky130A", "asic"]) expect(rows[id].verdict.verdict, id).toBe("stale");
  });

  it("lets the daemon's 'not performed' overrule a success this panel would show", () => {
    const vetoed = summary(raw => { raw.verified[0] = { target: "simulation", status: "not_performed", detail: "The latest simulation ran with different parameters than the ones now in effect." }; });
    const row = rowsOf(withStaleness(vetoed, model)).simulation;
    expect(row.verdict).toMatchObject({ verdict: "unverified", label: "Not verified", tone: "warn" });
    expect(row.basis).toContain("different parameters");
  });
});

describe("cycles", () => {
  it("computes match and difference itself from predicted and measured numbers", () => {
    const s = summary();
    expect(cycleRows(s.reference, s.simulation).map(row => [row.id, row.predicted, row.measured, row.outcome, row.delta]))
      .toEqual([["perInference", 38, 38, "match", 0], ["load", 0, 0, "match", 0], ["total", 1672, 1672, "match", 0]]);
    const longer = summary(raw => { raw.simulation.result.cycles_per_inference = 40; raw.simulation.result.total_cycles = 1700; });
    expect(cycleRows(longer.reference, longer.simulation)[0]).toMatchObject({ outcome: "differs", delta: 2 });
    expect(cycleRows(s.reference, null).every(row => row.outcome === "unknown")).toBe(true);
    expect(cycleRows(null, null)).toEqual([]);
  });
});

describe("formatting", () => {
  it("formats counts, accuracy, hashes and failure lines", () => {
    expect(formatCount(1672)).toBe("1,672");
    expect(formatCount(null)).toBe("—");
    expect(formatAccuracy({ id: "q", label: "q", correct: 22, total: 24, fraction: 22 / 24 })).toBe("22 of 24 (91.7%)");
    expect(formatAccuracy({ id: "q", label: "q", correct: null, total: null, fraction: 0.5 })).toBe("50.0%");
    expect(formatAccuracy(null)).toBe("—");
    expect(shortHash("a".repeat(64))).toBe(`${"a".repeat(12)}…`);
    expect(failureLines(["ok", "%Error: tb/x.sv:9: Verilog $fatal", "note", "MISMATCH at 3"])).toEqual(["%Error: tb/x.sv:9: Verilog $fatal", "MISMATCH at 3"]);
    expect(targetLabel("sky130A")).toBe("LibreLane synthesis, SKY130A");
    expect(targetLabel("gf180mcuD")).toBe("LibreLane synthesis (gf180mcuD)");
  });

  it("builds a simulation record from a finished job and its result file", () => {
    const record = simulationRecordFromJob({ id: "sim-9", status: "failed", error: "fatal", completedAt: "2026-11-23T10:00:00Z", toolVersions: { verilator: "Verilator 5.020" } },
      { vectors: 44, mismatches: 3, first_mismatch: { index: 5, expected: 1, actual: 2 } });
    expect(record).toMatchObject({ jobId: "sim-9", status: "failed", mismatches: 3, toolVersion: "Verilator 5.020", firstMismatch: { index: 5, expected: "1", actual: "2" } });
  });
});

/* ------------------------------------------------------------------------------------------ sweep */

describe("parameter sweep", () => {
  it("reads lists and inclusive ranges of whole numbers", () => {
    expect(parseValueList("1, 2 4;6")).toEqual({ values: [1, 2, 4, 6], error: null });
    expect(parseValueList("4..8")).toEqual({ values: [4, 5, 6, 7, 8], error: null });
    expect(parseValueList("4..12:4")).toEqual({ values: [4, 8, 12], error: null });
    expect(parseValueList("2, 2, 3").values).toEqual([2, 3]);                 // no duplicates
  });
  it("explains what it cannot read and caps the number of sets", () => {
    expect(parseValueList("").error).toContain("Enter whole numbers");
    expect(parseValueList("2, x").error).toContain('"x"');
    expect(parseValueList("8..4").error).toContain("ends before");
    expect(parseValueList("1..5:0").error).toContain("at least 1");
    expect(parseValueList("1..100").error).toContain("At most 12");
    expect(parseValueList("1,2,3", 2).error).toContain("At most 2");
  });

  it("expands one parameter into complete, distinct sets with short labels", () => {
    const model = lab();
    const base = { ...defaultsFor(model, "mv_accel"), SB_SHIFT: 7 };
    const sets = expandSweep(model, "mv_accel", base, "SB_LANES", [1, 2, 4]);
    expect(sets.map(set => set.label)).toEqual(["mv_accel · LANES=1 SHIFT=7", "mv_accel · LANES=2 SHIFT=7", "mv_accel · SHIFT=7"]);   // lanes=4 is the default
    expect(new Set(sets.map(set => set.id)).size).toBe(3);
    expect(sets[0].values).toMatchObject({ SB_LANES: 1, SB_SHIFT: 7, SB_DATA_BITS: 8, SB_COLS: 36 });
    expect(describeSet(model, "mv_accel", defaultsFor(model, "mv_accel"))).toBe("stage defaults");
    expect(sweepSetFrom(model, "mv_accel", {}).id).toBe(sweepSetFrom(model, "mv_accel", defaultsFor(model, "mv_accel")).id);
  });

  it("fills a row only from the jobs that set just ran, never from an earlier set's records", () => {
    const model = lab();
    const earlier = summary();                                                // records of jobs sim-aaa / synth-gen, for the defaults
    const other = sweepRowFrom(emptySweepRow(sweepSetFrom(model, "mv_accel", { SB_LANES: 2 })), earlier, { reference: "script-2", simulation: "sim-2", synthesis: "synth-2" });
    expect(other.cycles).toBeNull();
    expect(other.cells).toBeNull();
    expect(other.mismatches).toBeNull();
    expect(other.quantised).toBeNull();                                       // the report is for 4 lanes
    expect(other.jobs).toEqual({ reference: "script-2", simulation: "sim-2", synthesis: "synth-2" });
    const own = sweepRowFrom(emptySweepRow(sweepSetFrom(model, "mv_accel", {})), earlier, { reference: "script-1", simulation: "sim-aaa", synthesis: "synth-gen" });
    expect(own).toMatchObject({ cycles: 38, predicted: 38, cells: 1500, mismatches: 0, vectors: 44, overflows: 0, saturations: 3 });
    expect(own.quantised).toMatchObject({ correct: 22, total: 24 });
    const without = sweepRowFrom(emptySweepRow(sweepSetFrom(model, "mv_accel", {})), earlier, { reference: null, simulation: null, synthesis: null });
    expect(without).toMatchObject({ cycles: null, cells: null, mismatches: null, quantised: null });
  });
});

/* ------------------------------------------------------------------------------------------ the shipped example */

// The example project's own descriptor (examples/inference-mac/ai/inference-lab.json), when it exists in this checkout.
const shipped = import.meta.glob("../../../examples/inference-mac/ai/inference-lab.json", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const shippedText = Object.values(shipped)[0];

describe("the shipped example descriptor", () => {
  it.skipIf(!shippedText)("reads through the same normaliser as a daemon answer, and every stage and preset validates", () => {
    const model = normalizeLab({ present: true, labPath: "ai/inference-lab.json", sha256: "x", descriptor: JSON.parse(shippedText), errors: [], warnings: [], stage: null, values: [], ruleViolations: [], generated: [] });
    expect(model.stages.length).toBeGreaterThanOrEqual(3);
    expect(model.stages.map(stage => stage.id)).toContain("mac");
    expect(model.presets.length).toBeGreaterThan(0);
    for (const stage of model.stages) expect(validateDraft(model, stage.id, draftFrom(model, stage.id, {})), `defaults of ${stage.id}`).toEqual([]);
    for (const preset of model.presets) {
      expect(model.stages.map(stage => stage.id)).toContain(preset.stage);
      expect(validateDraft(model, preset.stage, draftFrom(model, preset.stage, { ...defaultsFor(model, preset.stage), ...preset.values })), `preset ${preset.id}`).toEqual([]);
    }
    expect(model.stages.some(stage => stage.reference)).toBe(true);              // some stage has a reference-and-vectors script
    expect(model.referenceReport).toBeTruthy();
  });
});
