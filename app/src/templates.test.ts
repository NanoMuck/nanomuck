import { describe, expect, it } from "vitest";
import { projectNameProblem } from "./ide/projectName";
import { AREAS, PROJECT_EXAMPLES } from "./templates";

describe("the samples of New project", () => {
  it("are two in every area, beside the empty project, and stand in the order of the areas", () => {
    expect(AREAS.map(area => PROJECT_EXAMPLES.filter(example => example.area === area).length)).toEqual([1, ...AREAS.slice(1).map(() => 2)]);
    const places = PROJECT_EXAMPLES.map(example => AREAS.indexOf(example.area));
    expect(places).toEqual([...places].sort((a, b) => a - b));
  });
  it("have an id and a name of their own, and one line of text", () => {
    for (const all of [PROJECT_EXAMPLES.map(example => example.id), PROJECT_EXAMPLES.map(example => example.name)])
      expect(new Set(all).size).toBe(PROJECT_EXAMPLES.length);
    for (const example of PROJECT_EXAMPLES) expect(example.type, example.id).toMatch(/^[^\n]+[^.\s]$/);
  });
  it("have a name that the create card accepts as a project name", () => {
    for (const example of PROJECT_EXAMPLES) expect(projectNameProblem(example.name), example.id).toBeNull();
  });
  it("promise nothing about a finished chip", () => {
    for (const example of PROJECT_EXAMPLES) expect(`${example.name} ${example.type}`, example.id).not.toMatch(/\b(approved|guaranteed?|LTS|certified|ready for)\b/i);
  });
});
