import { describe, expect, it } from "vitest";
import { gateLessons, nandIntroduction } from "./gateLessons";
import { parseChip, verifyTruthTable } from "./nandCore";
describe("original beginner exercise content", () => {
  it("offers a working primitive explorer and six unsolved exercises", () => {
    expect(verifyTruthTable(nandIntroduction.starter, nandIntroduction).passed).toBe(true);
    expect(gateLessons).toHaveLength(6);
    for (const lesson of gateLessons) {
      const parsed = parseChip(lesson.starter);
      expect(parsed.parts).toEqual([]);
      expect(parsed.inputs).toEqual(lesson.inputs);
      expect(parsed.outputs).toEqual(lesson.outputs);
      expect(() => verifyTruthTable(lesson.starter, lesson)).toThrow(/^Nothing drives \w+ yet/);
      expect(lesson.hints.length).toBeGreaterThanOrEqual(2);
    }
  });
  it("keeps prerequisites acyclic and earlier in the learning journey", () => {
    const known = new Set<string>();
    for (const lesson of gateLessons) {
      expect(known.has(lesson.id)).toBe(false);
      for (const id of lesson.prerequisites) expect(known.has(id)).toBe(true);
      known.add(lesson.id);
    }
  });
  it("specifies arithmetic and selector corner cases", () => {
    expect(gateLessons.find(item => item.id === "half-adder")!.expected({ a: 1, b: 1 })).toEqual({ sum: 0, carry: 1 });
    const mux = gateLessons.find(item => item.id === "mux")!;
    expect(mux.expected({ a: 0, b: 1, sel: 0 })).toEqual({ out: 0 });
    expect(mux.expected({ a: 0, b: 1, sel: 1 })).toEqual({ out: 1 });
  });
});
