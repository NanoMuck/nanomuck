// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { calcMemory } from "./calcMemory";

const PROJECT = "lab/design.sbproj", KEY = `nanomuck.calculators.${PROJECT}`;
const NOTHING = { area: "film", selected: null, values: {}, own: {}, films: {} };
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

describe("calcMemory: what was typed into the calculators of a project", () => {
  it("is there again for the next window, and only in its own project", () => {
    calcMemory(PROJECT).current = { area: "optics", selected: "film-stack", values: { "film-stack": { layers: "2.3, 0, 75" } }, own: {} };
    expect(calcMemory(PROJECT).current).toEqual({ area: "optics", selected: "film-stack", values: { "film-stack": { layers: "2.3, 0, 75" } }, own: {}, films: {} });
    expect(calcMemory("other/design.sbproj").current).toEqual(NOTHING);
  });

  it("knows after a restart which numbers came from the process", () => {
    calcMemory(PROJECT).current = { ...NOTHING, films: { "film-stack": { layers: ", , 80" } } };
    expect(calcMemory(PROJECT).current.films).toEqual({ "film-stack": { layers: ", , 80" } });
  });

  it("counts a damaged entry as empty and keeps what can be read of a partly damaged one", () => {
    for (const text of ["", "{", "null", "[]", "7", '"film"', "{}"]) {
      localStorage.setItem(KEY, text);
      expect(calcMemory(PROJECT).current, text).toEqual(NOTHING);
    }
    localStorage.setItem(KEY, JSON.stringify({ area: 3, selected: ["a"], values: { good: { x: "1" }, number: { x: 1 }, list: ["1"], none: null }, own: "no" }));
    expect(calcMemory(PROJECT).current).toEqual({ area: "film", selected: null, values: { good: { x: "1" } }, own: {}, films: {} });
  });

  it("still remembers while the workbench is open when the browser stores nothing", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("denied"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    const memory = calcMemory(PROJECT);
    expect(memory.current).toEqual(NOTHING);
    memory.current = { ...NOTHING, values: { a: { x: "1" } } };
    expect(memory.current.values).toEqual({ a: { x: "1" } });
  });
});
