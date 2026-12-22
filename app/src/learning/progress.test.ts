import { describe, expect, it } from "vitest";
import type { GateLesson, LearningEngine } from "./contract";
import { checkImportSize, dependenciesOf, draftsReplaced, emptyState, evaluateProgress, exportState, loadState, parseImport,
  recordPasses, saveState, STORAGE_KEY, type LearningState } from "./progress";

// A stand-in engine: a chip "passes" when its source says so. Keeps real circuit solutions out of
// the repository while exercising the progress rules exactly.
const fake: LearningEngine = {
  parseChip: source => ({ name: /CHIP (\w+)/.exec(source)?.[1] ?? "?", inputs: [], outputs: [], parts: [] }),
  evaluateChip: () => ({ chip: "?", outputs: {}, signals: {}, trace: [] }),
  verifyTruthTable: source => {
    if (source.includes("syntax error")) throw new Error("Line 3: expected ';'");
    return { passed: source.includes("// works"), cases: [] };
  },
};
const lesson = (id: string, name: string, prerequisites: string[]): GateLesson => ({
  id, title: name, goal: "", concept: "", starter: `CHIP ${name} { PARTS: }`, inputs: ["a"], outputs: ["out"],
  hints: [], prerequisites, expected: () => ({ out: 0 }),
});
const lessons = [lesson("not", "Not", []), lesson("and", "And", ["not"]), lesson("or", "Or", ["not", "and"])];
const works = (name: string) => `CHIP ${name} { PARTS: } // works`;

describe("learning progress", () => {
  it("is computed from checks of the current drafts, never from stored flags", () => {
    const state = { ...emptyState(), passes: { not: { at: "earlier", hash: "x" } } };
    const progress = evaluateProgress(fake, lessons, state);
    expect(progress.not.status).toBe("changed");          // recorded once, fails now
    expect(progress.and.status).toBe("blocked");
    expect(progress.and.waitingFor).toEqual(["not"]);
    expect(evaluateProgress(fake, lessons, emptyState()).not.status).toBe("not_started");
  });

  it("checks a chip with the learner's own earlier chips and re-checks when one of them changes", () => {
    let state: LearningState = { ...emptyState(), drafts: { not: works("Not"), and: works("And"), or: works("Or") } };
    let progress = evaluateProgress(fake, lessons, state);
    expect(Object.values(progress).map(item => item.status)).toEqual(["passed", "passed", "passed"]);
    expect(progress.or.library).toEqual({ Not: works("Not"), And: works("And") });
    state = recordPasses(state, progress, "t1");
    expect(Object.keys(state.passes)).toEqual(["not", "and", "or"]);
    // Break Not: everything built on it is blocked; Not itself is "changed".
    state = { ...state, drafts: { ...state.drafts, not: "CHIP Not { PARTS: }" } };
    progress = evaluateProgress(fake, lessons, state);
    expect(progress.not.status).toBe("changed");
    expect(progress.and.status).toBe("blocked");
    expect(progress.or.waitingFor).toEqual(["not", "and"]);
    // Fixing Not differently gives And a new fingerprint: a new pass is recorded for it.
    const fixed = { ...state, drafts: { ...state.drafts, not: `${works("Not")} again` } };
    const after = recordPasses(fixed, evaluateProgress(fake, lessons, fixed), "t2");
    expect(after.passes.and.at).toBe("t2");
  });

  it("reports engine errors and does not record passes for failing work", () => {
    const state = { ...emptyState(), drafts: { not: "CHIP Not { syntax error" } };
    const progress = evaluateProgress(fake, lessons, state);
    expect(progress.not.status).toBe("failing");
    expect(progress.not.error).toBe("Line 3: expected ';'");
    expect(recordPasses(state, progress, "t")).toBe(state);
  });

  it("finds every lesson a lesson builds on", () => {
    expect(dependenciesOf(lessons[2], lessons).map(item => item.id)).toEqual(["not", "and"]);
  });

  it("keeps damaged saved data for the learner to decide about", () => {
    expect(loadState({ getItem: () => "{not json" })).toMatchObject({ damaged: "{not json" });
    expect(loadState({ getItem: () => JSON.stringify({ schemaVersion: 9 }) }).damaged).toBeDefined();
    expect(loadState({ getItem: () => { throw new Error("denied"); } }).problem).toContain("denied");
    const saved: Record<string, string> = {};
    expect(saveState({ setItem: (key, value) => { saved[key] = value; } }, emptyState())).toBeNull();
    expect(loadState({ getItem: key => saved[key] ?? null }).state).toEqual(emptyState());
    expect(saveState({ setItem: () => { throw new Error("quota"); } }, emptyState())).toBe("quota");
    expect(STORAGE_KEY).toBe("nanomuck.learning.v1");
  });

  it("imports drafts and hints only, after checking size, kind and lesson ids", () => {
    const state = { ...emptyState(), drafts: { not: works("Not") }, passes: { not: { at: "t", hash: "h" } }, hintsShown: { not: 2 } };
    const exported = exportState(state, "2026-10-12T00:00:00Z");
    expect(JSON.parse(exported)).toMatchObject({ kind: "wafersmith-nand-learning", drafts: state.drafts });
    const incoming = parseImport(exported, ["not", "and"]);
    expect(incoming).toEqual({ drafts: { not: works("Not") }, hintsShown: { not: 2 }, ignored: [] });
    expect(incoming).not.toHaveProperty("passes");       // never trusted: every lesson is checked again
    // A file that the program wrote under its earlier name.
    expect(parseImport(exported.replace("wafersmith-nand-learning", "siliconbench-nand-learning"), ["not", "and"])).toEqual(incoming);
    const mixed = JSON.stringify({ schemaVersion: 1, kind: "wafersmith-nand-learning", drafts: { not: "x", cpu: "y", and: 5 } });
    expect(parseImport(mixed, ["not", "and"])).toMatchObject({ drafts: { not: "x" }, ignored: ["cpu", "and"] });
    expect(() => parseImport("{}", ["not"])).toThrow("not a NanoMuck learning export");
    expect(() => parseImport("nope", ["not"])).toThrow("not valid JSON");
    expect(() => checkImportSize(2_000_000)).toThrow("too large");
    expect(draftsReplaced(state, { not: "different", and: "new" })).toEqual(["not"]);
  });
});
