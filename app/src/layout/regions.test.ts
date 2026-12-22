import { describe, expect, it } from "vitest";
import {
  MAX_DOCUMENTS, MINIMUM, PRESETS, PRESET_IDS, RAIL, SIDE_REGIONS, canSplit, isDropAllowed, layoutKey, legacyLayoutKey, paneCap, parseSnapshot,
  planBudget, planDocuments, presetActive, reconcilePlacement, serializeSnapshot, touch,
  type BudgetInput, type DocumentEntry, type LayoutSnapshot, type RegionMode, type SideRegion,
} from "./regions";

const everything = (width: number, extra: Partial<BudgetInput> = {}): BudgetInput => ({
  width, height: 700, columns: 1,
  mode: { left: "open", right: "open", bottom: "open" },
  present: { left: true, right: true, bottom: true },
  preferred: { left: 280, right: 380, bottom: 240 },
  recent: [],
  ...extra,
});
const open = (plan: ReturnType<typeof planBudget>) => SIDE_REGIONS.filter(region => plan.regions[region].mode === "open");
const sizeOf = (plan: ReturnType<typeof planBudget>, region: SideRegion) => { const entry = plan.regions[region]; return entry.mode === "open" ? entry.size : 0; };
const invariants = (input: BudgetInput) => {
  const plan = planBudget(input);
  for (const region of ["left", "right"] as const) { const entry = plan.regions[region]; if (entry.mode === "open") expect(entry.size).toBeGreaterThanOrEqual(MINIMUM[region]); }
  expect(plan.panes).toBeLessThanOrEqual(paneCap(input.width));
  return plan;
};

describe("the pane cap of section 1, rule 2", () => {
  it("is 5 from 1252 px, 4 from 892, 3 from 608 and 1 below", () => {
    expect([1252, 1251, 892, 891, 608, 607, 2000, 300].map(paneCap)).toEqual([5, 4, 4, 3, 3, 1, 5, 1]);
  });
});

describe("planBudget", () => {
  it("gives every pane its minimum and the preferred sizes where there is room (1500 px, two columns)", () => {
    const plan = invariants(everything(1500, { columns: 2 }));
    expect(plan).toMatchObject({ columns: 2, panes: 5, squeezed: [] });
    expect(sizeOf(plan, "left")).toBe(280);
    expect(sizeOf(plan, "right")).toBe(380);
    expect(sizeOf(plan, "bottom")).toBe(240);
  });

  it("keeps five panes at 1252 px with the exact minimums, and collapses one region a pixel below", () => {
    const exact = invariants(everything(1252, { columns: 2 }));
    expect(exact.panes).toBe(5);
    expect([sizeOf(exact, "left"), sizeOf(exact, "right")]).toEqual([200, 320]);
    const below = invariants(everything(1251, { columns: 2, recent: ["bottom", "right", "left"] }));
    expect(below.regions.left.mode).toBe("rail"); // the least recently used side region
    expect(below.squeezed).toEqual(["left"]);
    expect(below.panes).toBe(4);
  });

  it("collapses the least recently used side region first, then the next one when a rail is opened", () => {
    const first = invariants(everything(1100, { columns: 2, recent: ["right", "left"] }));
    expect(first.regions.left.mode).toBe("rail");
    expect(sizeOf(first, "right")).toBeGreaterThanOrEqual(320);
    // The user opens the left rail: left is now the most recent, so the next least recently used region (right) collapses.
    const second = invariants(everything(1100, { columns: 2, recent: touch(["right", "left"], "left") }));
    expect(second.regions.right.mode).toBe("rail");
    expect(sizeOf(second, "left")).toBeGreaterThanOrEqual(200);
    expect(open(second)).toContain("left");
  });

  it("shows four panes from 892 px with one column, three below it, three from 608 and one below 608", () => {
    expect(invariants(everything(892)).panes).toBe(4);
    expect(invariants(everything(891)).panes).toBe(3);
    expect(invariants(everything(608)).panes).toBe(3);
    const narrow = invariants(everything(607));
    expect(narrow.panes).toBe(1);
    expect(open(narrow)).toEqual([]);
  });

  it("merges the second column into the first only when two columns cannot fit even with both side regions as rails", () => {
    const rails = 2 * MINIMUM.column + 2 * RAIL + 3 * 4; // 804
    expect(planBudget(everything(rails, { columns: 2 })).columns).toBe(2);
    expect(planBudget(everything(rails - 1, { columns: 2 })).columns).toBe(1);
    expect(canSplit(rails)).toBe(true);
    expect(canSplit(rails - 1)).toBe(false);
  });

  it("opens a region the user just opened even when the centre has to give up its minimum, and keeps what is left for the documents", () => {
    const plain = planBudget(everything(684, { recent: ["right"] }));
    expect(plain.regions.right.mode).toBe("rail"); // 36 + 360 + 320 + 8 = 724 px are needed
    const focused = planBudget(everything(684, { recent: ["right"], focus: "right" }));
    expect(focused.regions.right).toEqual({ mode: "open", size: MINIMUM.right });
    expect(focused.regions.left.mode).toBe("rail");
    expect(focused.centreMinimum).toBe(0);
    expect(684 - MINIMUM.right - RAIL - 2 * 4).toBeGreaterThan(0); // the documents keep a column of what is left
    expect(focused.squeezed).toEqual(["left"]);
    // Where the window can hold it, the focus changes nothing.
    expect(planBudget(everything(1100, { recent: ["right"], focus: "right" }))).toEqual(planBudget(everything(1100, { recent: ["right"] })));
    expect(planBudget(everything(1100, { focus: "left" })).centreMinimum).toBe(MINIMUM.column);
  });

  it("restores the preferred sizes when the window grows again", () => {
    const small = planBudget(everything(1100, { columns: 2 }));
    const large = planBudget(everything(1500, { columns: 2 }));
    expect(small.squeezed.length).toBeGreaterThan(0);
    expect(large.squeezed).toEqual([]);
    expect([sizeOf(large, "left"), sizeOf(large, "right")]).toEqual([280, 380]);
  });

  it("never draws an empty or hidden region, and keeps a rail for a region closed on purpose", () => {
    const mode = { left: "rail", right: "hidden", bottom: "open" } as Record<SideRegion, RegionMode>;
    const plan = planBudget(everything(1500, { mode, present: { left: true, right: true, bottom: false } }));
    expect(plan.regions).toEqual({ left: { mode: "rail" }, right: { mode: "hidden" }, bottom: { mode: "hidden" } });
    expect(plan.squeezed).toEqual([]);
  });

  it("opens the bottom region only when the centre keeps 240 px", () => {
    expect(planBudget(everything(1500, { height: 520 })).regions.bottom).toEqual({ mode: "open", size: 240 });
    expect(planBudget(everything(1500, { height: 380 })).regions.bottom).toEqual({ mode: "open", size: 136 });
    expect(planBudget(everything(1500, { height: 360 })).regions.bottom.mode).toBe("rail");
  });

  it("holds at every width from 300 to 2600 px: no region under its minimum, never more than the cap", () => {
    for (let width = 300; width <= 2600; width += 7) for (const columns of [1, 2]) {
      const plan = planBudget(everything(width, { columns, recent: ["left", "bottom"] }));
      expect(plan.panes).toBeLessThanOrEqual(paneCap(width));
      for (const region of ["left", "right"] as const) { const entry = plan.regions[region]; if (entry.mode === "open") expect(entry.size).toBeGreaterThanOrEqual(MINIMUM[region]); }
      if (width >= 2 * MINIMUM.column + 2 * RAIL + 12) { // the centre never goes under its minimum while a window can hold it
        const left = plan.regions.left; const right = plan.regions.right;
        const used = (left.mode === "open" ? left.size : RAIL) + (right.mode === "open" ? right.size : RAIL) + plan.columns * MINIMUM.column + 4 * (plan.columns + 1);
        expect(used).toBeLessThanOrEqual(width);
      }
    }
  });
});

describe("isDropAllowed (rule 1 and the home region)", () => {
  it("refuses every split and every move to another region, and allows reordering and the two centre columns", () => {
    expect(isDropAllowed({ kind: "edge" })).toBe(false);
    expect(isDropAllowed({ kind: "content", position: "right", from: "centre", to: "centre" })).toBe(false);
    expect(isDropAllowed({ kind: "content", position: "top", from: "left", to: "left" })).toBe(false);
    expect(isDropAllowed({ kind: "content", position: "center", from: "centre", to: "right" })).toBe(false);
    expect(isDropAllowed({ kind: "tab", from: "bottom", to: "left" })).toBe(false);
    expect(isDropAllowed({ kind: "tab", from: "right", to: "right" })).toBe(true);
    expect(isDropAllowed({ kind: "header_space", from: "centre", to: "centre" })).toBe(true);
    expect(isDropAllowed({ kind: "content", position: "center", from: "centre", to: "centre" })).toBe(true);
  });
});

describe("planDocuments (rule 3)", () => {
  const doc = (id: string, extra: Partial<DocumentEntry> = {}): DocumentEntry => ({ id, pinned: false, dirty: false, lastUsed: 0, ...extra });
  it("replaces the previous preview with the next one, and keeps pinned and unsaved tabs", () => {
    expect(planDocuments([doc("a"), doc("b", { pinned: true }), doc("c", { dirty: true })], { id: "d", pin: false })).toEqual(["a"]);
    expect(planDocuments([doc("a")], { id: "d", pin: true })).toEqual([]);
  });
  it("closes nothing when the preview is already open", () => {
    expect(planDocuments([doc("a"), doc("b")], { id: "b", pin: false })).toEqual([]);
  });
  it(`holds at most ${MAX_DOCUMENTS} documents by closing the least recently used one that has no unsaved changes`, () => {
    const pinned = Array.from({ length: MAX_DOCUMENTS }, (_, index) => doc(`p${index}`, { pinned: true, lastUsed: index + 10, dirty: index === 0 }));
    expect(planDocuments(pinned, { id: "new", pin: true })).toEqual(["p1"]);
    expect(planDocuments(pinned.slice(0, 5), { id: "new", pin: true })).toEqual([]);
  });
});

describe("presets (rule 5)", () => {
  it("sets only region modes and active tabs; the four presets follow the table of section 1", () => {
    expect(PRESET_IDS.map(id => Object.keys(PRESETS[id]).sort())).toEqual(PRESET_IDS.map(() => ["active", "id", "label", "modes"]));
    expect(PRESETS.write.modes).toEqual({ left: "open", right: "open", bottom: "hidden" });
    expect(PRESETS.simulate.modes).toEqual({ left: "open", right: "rail", bottom: "open" });
    expect(PRESETS.build.modes).toEqual({ left: "open", right: "open", bottom: "open" });
    expect(PRESETS.review.modes).toEqual({ left: "rail", right: "open", bottom: "open" });
  });
  it("picks the first preferred tab that is open, and matches a prefix with *", () => {
    expect(presetActive("build", "right", ["overview", "pipeline", "flow"])).toBe("flow");
    expect(presetActive("build", "right", ["overview", "pipeline"])).toBe("pipeline");
    expect(presetActive("build", "right", ["overview", "pipeline", "flow"], { run: true })).toBe("pipeline"); // once a run exists the pipeline leads
    expect(presetActive("build", "right", ["overview", "pipeline", "flow"], { run: false })).toBe("flow");
    expect(presetActive("build", "right", ["overview", "flow"], { run: true })).toBe("flow");
    expect(presetActive("simulate", "centre", ["design", "output:job1:wave.vcd"])).toBe("output:job1:wave.vcd");
    expect(presetActive("review", "bottom", ["simulation"])).toBeUndefined();
  });
});

describe("the saved layout, version 2", () => {
  const saved: LayoutSnapshot = {
    v: 2, recent: ["right"], pinned: ["output:a"],
    regions: {
      left: { tabs: ["explorer", "gone"], active: "explorer", mode: "open", size: 300 },
      right: { tabs: ["overview", "flow"], active: "flow", mode: "rail", size: 400 },
      bottom: { tabs: ["problems"], mode: "hidden", size: 200 },
    },
    centre: [{ tabs: ["design", "output:a"], active: "output:a" }, { tabs: ["output:b"] }],
  };
  it("uses the key of the project and the preset, and leaves the key of the old tiling alone", () => {
    expect(layoutKey("E:/p/x.sbproj", "write")).toBe("nanomuck.layout.v2:E:/p/x.sbproj:write");
    expect(legacyLayoutKey("E:/p/x.sbproj")).toBe("nanomuck.tiles.v1:E:/p/x.sbproj");
  });
  it("round-trips, and reads anything else as no layout", () => {
    expect(parseSnapshot(serializeSnapshot(saved))).toEqual(saved);
    for (const text of [null, "", "not json", "{}", JSON.stringify({ v: 1 }), JSON.stringify({ v: 2, regions: {}, centre: [] }), JSON.stringify({ ...saved, regions: { ...saved.regions, left: 7 } })]) expect(parseSnapshot(text)).toBeNull();
    const odd = parseSnapshot(JSON.stringify({ ...saved, regions: { ...saved.regions, left: { tabs: ["explorer"], mode: "weird", size: "wide" } }, centre: [{ tabs: [] }, { tabs: [] }, { tabs: ["x"] }] }));
    expect(odd?.regions.left).toMatchObject({ mode: "open", size: 280 });
    expect(odd?.centre).toHaveLength(2);
  });
  it("drops panels that no longer exist and puts new ones at the end of their home region", () => {
    const placement = reconcilePlacement(saved, [
      { id: "explorer", home: "left" }, { id: "overview", home: "right" }, { id: "flow", home: "right" }, { id: "problems", home: "bottom" },
      { id: "design", home: "centre" }, { id: "output:a", home: "centre" }, { id: "terminal", home: "bottom" }, { id: "results", home: "right" }, { id: "output:c", home: "centre" },
    ]);
    expect(placement.regions.left).toEqual({ tabs: ["explorer"], active: "explorer" });
    expect(placement.regions.right.tabs).toEqual(["overview", "flow", "results"]);
    expect(placement.regions.bottom.tabs).toEqual(["problems", "terminal"]);
    expect(placement.centre).toEqual([{ tabs: ["design", "output:a", "output:c"], active: "output:a" }]); // column 2 held only a closed panel
  });
  it("keeps a panel where the user moved it and never places one twice", () => {
    const moved = { ...saved, regions: { ...saved.regions, left: { tabs: ["explorer", "overview"], mode: "open" as const, size: 280 } } };
    const placement = reconcilePlacement(moved, [{ id: "explorer", home: "left" }, { id: "overview", home: "right" }, { id: "flow", home: "right" }]);
    expect(placement.regions.left.tabs).toEqual(["explorer", "overview"]);
    expect(placement.regions.right.tabs).toEqual(["flow"]);
  });
  it("puts a comparison that the layout does not know in the second column, next to the documents", () => {
    const placement = reconcilePlacement(saved, [{ id: "design", home: "centre" }, { id: "output:a", home: "centre" }, { id: "pinned", home: "centre", beside: true }]);
    expect(placement.centre.map(column => column.tabs)).toEqual([["design", "output:a"], ["pinned"]]);
    const alone = reconcilePlacement(null, [{ id: "design", home: "centre" }, { id: "pinned", home: "centre", beside: true }]);
    expect(alone.centre.map(column => column.tabs)).toEqual([["design"], ["pinned"]]);
  });
  it("builds a first layout from the home regions when nothing was saved", () => {
    const placement = reconcilePlacement(null, [{ id: "design", home: "centre" }, { id: "explorer", home: "left" }, { id: "overview", home: "right" }, { id: "simulation", home: "bottom" }]);
    expect(placement.centre).toEqual([{ tabs: ["design"] }]);
    expect([placement.regions.left.tabs, placement.regions.right.tabs, placement.regions.bottom.tabs]).toEqual([["explorer"], ["overview"], ["simulation"]]);
  });
});
