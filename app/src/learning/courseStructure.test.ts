import { describe, expect, it } from "vitest";
import { COURSE_BRIEFS, courseBrief, courseSupport } from "./courseStructure";
import { ROADMAP } from "./roadmap";

describe("structured course briefs", () => {
  it("covers all twelve projects once with observable evidence and prerequisites", () => {
    expect(COURSE_BRIEFS.map(item => item.number)).toEqual(ROADMAP.map(item => item.number));
    for (const item of COURSE_BRIEFS) {
      expect(item.prerequisites.length).toBeGreaterThan(20);
      expect(item.deliverable.length).toBeGreaterThan(20);
      expect(item.checkpoints).toHaveLength(3);
      expect(item.reflection.endsWith("?")).toBe(true);
    }
  });
  it("does not claim later sequential/software modules run in the scalar engine", () => {
    expect(courseSupport(1)).toContain("Partial local support");
    for (let number = 3; number <= 12; number++) expect(courseSupport(number)).toContain("not implemented");
    expect(() => courseBrief(13)).toThrow("Unknown course module");
  });
});
