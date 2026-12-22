import { describe, expect, it } from "vitest";
import {
  KEY_PAN_PX, MAX_SCALE, UM, skippedNotice, allLayers, applyPreset, canvasToWorld, coordinateDigits, drawWindow, fallbackColor, filterLayers,
  fitView, formatCount, formatDie, formatUm, formatUmPerPixel, hitTest, isMetalLayer, keyAction,
  layerColor, layersAt, metalLayers, minSizeUm, needsLayerFilter, noLayers, normalizeBbox, normalizeWindow, orderedLayers,
  paletteOf, panBy, pdkTitle, placeView, planLayers, requestBbox, resizeView, scaleBar, toggleLayer, truncationNotice, visibleBbox, windowCovers,
  worldToCanvas, zoomAt, zoomLimits,
} from "./gdsView";
import type { GdsDrawContext, View } from "./gdsView";
import type { GdsLayerInfo, GdsWindow } from "./pipeline";

const view: View = { cx: 50, cy: 50, scale: 4, width: 400, height: 400 };

const layer = (number: number, datatype: number, name: string, color: string, shapes: number | null): GdsLayerInfo =>
  ({ layer: number, datatype, key: `${number}/${datatype}`, name, color, shapes });
const LAYERS: GdsLayerInfo[] = [
  layer(64, 20, "nwell.drawing", "#00cc66", 10),
  layer(66, 20, "poly.drawing", "#ff0000", 20),
  layer(67, 20, "li1.drawing", "#ffe6bf", 30),
  layer(67, 44, "mcon.drawing", "#ccccd9", 40),
  layer(68, 16, "met1.pin", "#5e00e6", 5),
  layer(68, 20, "met1.drawing", "#0000ff", 50),
  layer(68, 44, "via.drawing", "#5e00e6", 6),
  layer(69, 20, "met2.drawing", "#ff00ff", null),
  layer(236, 0, "boundary", "#cccccc", 1),
];

// The daemon lists layers in file order, not sorted: 68 before 65 on purpose.
const WIN: GdsWindow = {
  windowUm: [0, 0, 100, 100], minSizeUm: 0.1, shapes: 5, truncated: false,
  layers: [
    { key: "68/20", layer: 68, datatype: 20, boxes: [[10, 10, 20, 12], [30, 30, 40, 32]], polygons: [], skippedSmall: 0 },
    { key: "65/20", layer: 65, datatype: 20, boxes: [[5, 5, 50, 50]],
      polygons: [[[10, 10, 30, 10, 30, 30, 10, 30], [15, 15, 25, 15, 25, 25, 15, 25]]], skippedSmall: 2 },
    { key: "66/20", layer: 66, datatype: 20, boxes: [], polygons: [[[60, 60, 70, 60, 70, 70]]], skippedSmall: 0 },
  ],
  instances: [{ cell: "inv_1", bbox: [10, 10, 30, 30] }, { cell: "far_away", bbox: [500, 500, 600, 600] }],
};
const PALETTE = { "68/20": "#0000ff", "65/20": "#00ff00", "66/20": "#ff0000", "236/0": "#cccccc" };
const ALL = new Set(["68/20", "65/20", "66/20"]);

// Three small layers, again out of file order: none covers enough of the picture to be backdrop.
const SPARSE: GdsWindow = {
  windowUm: [0, 0, 100, 100], minSizeUm: 0.1, shapes: 3, truncated: false, instances: [],
  layers: [
    { key: "68/20", layer: 68, datatype: 20, boxes: [[70, 70, 80, 80]], polygons: [], skippedSmall: 0 },
    { key: "65/20", layer: 65, datatype: 20, boxes: [[10, 10, 20, 20]], polygons: [], skippedSmall: 0 },
    { key: "66/20", layer: 66, datatype: 20, boxes: [[40, 40, 50, 50]], polygons: [], skippedSmall: 0 },
  ],
};

// A cell boundary on a high layer number covers the whole die, as in SKY130 (235/4, 236/0).
const BOUNDARY: GdsWindow = {
  ...SPARSE, shapes: 3,
  layers: [
    { key: "68/20", layer: 68, datatype: 20, boxes: [[10, 10, 20, 12]], polygons: [], skippedSmall: 0 },
    { key: "236/0", layer: 236, datatype: 0, boxes: [[0, 0, 100, 100]], polygons: [], skippedSmall: 0 },
    { key: "65/20", layer: 65, datatype: 20, boxes: [[30, 30, 40, 32]], polygons: [], skippedSmall: 0 },
  ],
};

interface Call { fn: string; args: unknown[]; fill: unknown; stroke: unknown; alpha: number }
/** A 2D context that records every call with the style in force at that moment. */
function recorder() {
  const calls: Call[] = [];
  const state = { fillStyle: "#000000", strokeStyle: "#000000", globalAlpha: 1, lineWidth: 1, font: "", textBaseline: "alphabetic" };
  const record = (fn: string) => (...args: unknown[]) => { calls.push({ fn, args, fill: state.fillStyle, stroke: state.strokeStyle, alpha: state.globalAlpha }); };
  const ctx = Object.assign(state, {
    save: record("save"), restore: record("restore"), clearRect: record("clearRect"), fillRect: record("fillRect"),
    strokeRect: record("strokeRect"), beginPath: record("beginPath"), moveTo: record("moveTo"), lineTo: record("lineTo"),
    closePath: record("closePath"), fill: record("fill"), stroke: record("stroke"), setLineDash: record("setLineDash"),
    fillText: record("fillText"),
  });
  return { ctx: ctx as unknown as GdsDrawContext, calls, named: (fn: string) => calls.filter((call) => call.fn === fn) };
}

describe("view transform", () => {
  it("maps micrometres to canvas pixels with y pointing up, and back", () => {
    expect(worldToCanvas(view, 50, 50)).toEqual([200, 200]);
    expect(worldToCanvas(view, 10, 10)).toEqual([40, 360]);
    const [x, y] = worldToCanvas(view, 70, 90);
    expect(y).toBeLessThan(worldToCanvas(view, 70, 10)[1]); // a larger y is higher on screen
    for (const point of [[0, 0], [12.5, 99], [-30, 140.25]]) {
      const [px, py] = worldToCanvas(view, point[0], point[1]);
      const [wx, wy] = canvasToWorld(view, px, py);
      expect(wx).toBeCloseTo(point[0], 9);
      expect(wy).toBeCloseTo(point[1], 9);
    }
    expect(canvasToWorld(view, x, y)[0]).toBeCloseTo(70, 9);
  });

  it("fits a bbox centred with the margin on every side", () => {
    const fitted = fitView([0, 0, 100, 50], 800, 400, 24);
    expect(fitted).toMatchObject({ cx: 50, cy: 25, width: 800, height: 400 });
    expect(fitted.scale).toBeCloseTo(7.04, 9); // the height limits: (400 - 48) / 50
    const [left, bottom] = worldToCanvas(fitted, 0, 0);
    const [right, top] = worldToCanvas(fitted, 100, 50);
    expect(top).toBeCloseTo(24, 9);
    expect(bottom).toBeCloseTo(376, 9);
    expect(left).toBeGreaterThanOrEqual(24);
    expect(right).toBeLessThanOrEqual(800 - 24);
    // a tall bbox is limited by the width instead
    expect(fitView([0, 0, 10, 100], 800, 400, 24).scale).toBeCloseTo(3.52, 9);
  });

  it("survives an empty bbox and a canvas that has no size yet", () => {
    expect(normalizeBbox([1, 1, -1, -1])).toBeNull();
    expect(normalizeBbox([0, 0, Number.NaN, 5])).toBeNull();
    expect(normalizeBbox([0, 0, 5, 5])).toEqual([0, 0, 5, 5]);
    expect(fitView([5, 5, 5, 5], 100, 100).scale).toBe(MAX_SCALE);
    const blank = fitView([0, 0, 10, 10], 0, 0);
    expect(blank.width).toBe(1);
    expect(blank.scale).toBeGreaterThan(0);
  });

  it("zooms about a point so the layout under it stays put", () => {
    const [wx, wy] = canvasToWorld(view, 100, 300);
    const zoomed = zoomAt(view, 100, 300, 2);
    expect(zoomed.scale).toBe(8);
    const [px, py] = worldToCanvas(zoomed, wx, wy);
    expect(px).toBeCloseTo(100, 9);
    expect(py).toBeCloseTo(300, 9);
    const out = zoomAt(zoomed, 123, 45, 0.25);
    const [qx, qy] = canvasToWorld(zoomed, 123, 45);
    expect(worldToCanvas(out, qx, qy)[0]).toBeCloseTo(123, 9);
    expect(worldToCanvas(out, qx, qy)[1]).toBeCloseTo(45, 9);
  });

  it("stops at the zoom limits but lets a view past one move back", () => {
    expect(zoomAt(view, 0, 0, 2, { min: 1, max: 6 }).scale).toBe(6);
    const atMax = zoomAt(view, 0, 0, 2, { min: 1, max: 6 });
    expect(zoomAt(atMax, 0, 0, 2, { min: 1, max: 6 })).toBe(atMax);
    expect(zoomAt(view, 0, 0, 0.5, { min: 3, max: 100 }).scale).toBe(3);
    const below = { ...view, scale: 2 };
    expect(zoomAt(below, 0, 0, 0.5, { min: 3, max: 100 })).toBe(below);
    expect(zoomAt(below, 0, 0, 2, { min: 3, max: 100 }).scale).toBe(4);
    expect(zoomAt(view, 0, 0, Number.NaN)).toBe(view);
    const limits = zoomLimits(fitView([0, 0, 100, 100], 400, 400));
    expect(limits.min).toBeLessThan(fitView([0, 0, 100, 100], 400, 400).scale);
    expect(limits.max).toBeGreaterThanOrEqual(MAX_SCALE);
  });

  it("pans so the drawing follows the drag", () => {
    const moved = panBy(view, 40, -20);
    expect(worldToCanvas(moved, 10, 10)).toEqual([80, 340]); // was [40, 360]
    expect(visibleBbox(view)).toEqual([0, 0, 100, 100]);
    expect(resizeView(view, 800, 200)).toMatchObject({ cx: 50, cy: 50, scale: 4, width: 800, height: 200 });
  });
});

describe("what to request", () => {
  it("asks for about 0.8 px worth of feature, more when zoomed out", () => {
    expect(minSizeUm(4)).toBe(0.2);
    expect(minSizeUm(0.5)).toBe(1.6);
    expect(minSizeUm(1000)).toBe(0.0008);
    expect(minSizeUm(1)).toBeGreaterThan(minSizeUm(10));
    expect(minSizeUm(0)).toBe(0);
    expect(minSizeUm(Number.NaN)).toBe(0);
  });

  it("requests the visible area plus a margin, rounded", () => {
    expect(requestBbox(view)).toEqual([-25, -25, 125, 125]);
    expect(requestBbox({ ...view, scale: 3 }).every((value) => Number.isFinite(value) && value === Math.round(value * 1e4) / 1e4)).toBe(true);
  });

  it("knows when a received window still describes the view", () => {
    const fetched = { windowUm: [-25, -25, 125, 125], minSizeUm: 0.2, truncated: false };
    expect(windowCovers(fetched, view)).toBe(true);
    expect(windowCovers(fetched, panBy(view, 20, 20))).toBe(true); // a small pan stays inside the padding
    expect(windowCovers(fetched, panBy(view, 150, 0))).toBe(false); // panned out of it
    expect(windowCovers(fetched, zoomAt(view, 200, 200, 0.5))).toBe(false); // wider than the window
    expect(windowCovers(fetched, zoomAt(view, 200, 200, 2))).toBe(false); // finer features are needed
    expect(windowCovers(fetched, zoomAt(view, 200, 200, 1.1))).toBe(true); // a small step needs nothing new
    expect(windowCovers({ ...fetched, truncated: true }, view)).toBe(false); // a dropped shape is never covered
    expect(windowCovers(null, view)).toBe(false);
  });

  it("maps the documented keys to view actions", () => {
    expect(keyAction("+")).toEqual({ kind: "zoom", factor: 1.5 });
    expect(keyAction("=")).toEqual({ kind: "zoom", factor: 1.5 });
    expect(keyAction("-")).toEqual({ kind: "zoom", factor: 1 / 1.5 });
    expect(keyAction("0")).toEqual({ kind: "fit" });
    expect(keyAction("Home")).toEqual({ kind: "fit" });
    expect(keyAction("a")).toBeNull();
    expect(keyAction("Tab")).toBeNull();
    // The view moves the way the arrow points, so the drawing moves the other way.
    const right = keyAction("ArrowRight");
    expect(right).toEqual({ kind: "pan", dx: -KEY_PAN_PX, dy: 0 });
    const moved = panBy(view, (right as { dx: number }).dx, 0);
    expect(moved.cx).toBeGreaterThan(view.cx);
    const up = keyAction("ArrowUp") as { dy: number };
    expect(panBy(view, 0, up.dy).cy).toBeGreaterThan(view.cy);
    expect(keyAction("ArrowLeft")).toEqual({ kind: "pan", dx: KEY_PAN_PX, dy: 0 });
    expect(keyAction("ArrowDown")).toEqual({ kind: "pan", dx: 0, dy: -KEY_PAN_PX });
  });

  it("normalises a partial window response", () => {
    const empty = normalizeWindow({});
    expect(empty).toMatchObject({ layers: [], instances: [], truncated: false, shapes: 0, windowUm: [0, 0, 0, 0] });
    const partial = normalizeWindow({ layers: [{ layer: 68, datatype: 20 } as GdsWindow["layers"][number]], truncated: true });
    expect(partial.layers[0]).toMatchObject({ key: "68/20", boxes: [], polygons: [], skippedSmall: 0 });
    expect(partial.truncated).toBe(true);
    expect(normalizeWindow(WIN).shapes).toBe(5);
  });

  it("keeps what cut a window short, and reads an answer that does not say as 'not said'", () => {
    expect(normalizeWindow({ truncated: true, limit: "work" }).limit).toBe("work");
    expect(normalizeWindow({ truncated: true, limit: "vertices" }).limit).toBe("vertices");
    expect(normalizeWindow({ truncated: true, limit: "shapes" }).limit).toBe("shapes");
    expect(normalizeWindow({ truncated: false }).limit).toBeNull();
    expect(normalizeWindow({ truncated: true, limit: "nonsense" as never }).limit).toBeNull();
  });

  it("says nothing for a whole window and a different thing for each reason a window was cut short", () => {
    expect(truncationNotice({ truncated: false, limit: null })).toBeNull();
    const shapes = truncationNotice({ truncated: true, limit: "shapes" })!;
    expect(shapes).toContain("more than 120,000 shapes");
    expect(truncationNotice({ truncated: true, limit: null })).toBe(shapes); // an older daemon: the budget
    expect(truncationNotice({ truncated: true, limit: undefined })).toBe(shapes);
    const work = truncationNotice({ truncated: true, limit: "work" })!;
    expect(work).toContain("too many shapes to scan in time");
    expect(work).not.toContain("120,000"); // it does not blame a budget that was not reached
    const vertices = truncationNotice({ truncated: true, limit: "vertices" })!;
    expect(vertices).toContain("polygon detail");
    expect(new Set([shapes, work, vertices]).size).toBe(3);
    for (const text of [shapes, work, vertices]) expect(text).toMatch(/Zoom in/);
    // A whole chip: every layer is there, only the small shapes are not.
    const small = truncationNotice({ truncated: false, limit: null, drawnSizeUm: 37.696 })!;
    expect(small).toContain("only those of 38 µm and more are drawn");
    expect(small).toMatch(/Zoom in/);
    expect(truncationNotice({ truncated: false, limit: null, drawnSizeUm: 0.8432 })).toContain("of 0.84 µm and more");
    expect(normalizeWindow({ drawnSizeUm: 9.44 }).drawnSizeUm).toBe(9.44);
    expect(normalizeWindow({}).drawnSizeUm).toBeNull();
  });
});

describe("layer visibility", () => {
  it("recognises metal layers by the names PDK layer files use", () => {
    expect(LAYERS.filter(isMetalLayer).map((item) => item.name)).toEqual(["li1.drawing", "met1.pin", "met1.drawing", "met2.drawing"]);
    for (const name of ["Metal1", "TopMetal1", "M2", "met5.pin", "li1.pin", "Metal2_Fill"]) expect(isMetalLayer({ key: "1/0", name })).toBe(true);
    for (const name of ["mcon.drawing", "via.drawing", "poly.drawing", "metfuse", "licon1.drawing", "1/0", "boundary"]) expect(isMetalLayer({ key: "1/0", name })).toBe(false);
  });

  it("offers all, none and metals-only presets", () => {
    expect([...applyPreset("all", LAYERS)]).toEqual(LAYERS.map((item) => item.key));
    expect(applyPreset("none", LAYERS).size).toBe(0);
    expect([...applyPreset("metals", LAYERS)].sort()).toEqual(["67/20", "68/16", "68/20", "69/20"]);
    expect(allLayers(LAYERS).size).toBe(LAYERS.length);
    expect(noLayers().size).toBe(0);
    expect(metalLayers([{ key: "1/0", name: "1/0" }]).size).toBe(0);
  });

  it("toggles one layer without touching the set it was given", () => {
    const start = new Set(["68/20"]);
    const on = toggleLayer(start, "65/20", true);
    expect([...on].sort()).toEqual(["65/20", "68/20"]);
    expect([...start]).toEqual(["68/20"]);
    expect(toggleLayer(on, "68/20", false).has("68/20")).toBe(false);
    expect(toggleLayer(on, "68/20", true).size).toBe(2);
  });

  it("filters the list by every word of a name or a layer/datatype", () => {
    expect(filterLayers(LAYERS, "met1").map((item) => item.key)).toEqual(["68/16", "68/20"]);
    expect(filterLayers(LAYERS, "MET2").map((item) => item.key)).toEqual(["69/20"]);
    expect(filterLayers(LAYERS, "68/20").map((item) => item.name)).toEqual(["met1.drawing"]);
    expect(filterLayers(LAYERS, "met1 pin").map((item) => item.key)).toEqual(["68/16"]);
    expect(filterLayers(LAYERS, "  ")).toHaveLength(LAYERS.length);
    expect(filterLayers(LAYERS, "nothing like this")).toEqual([]);
  });

  it("asks only for visible layers when the file is huge or its counts are unknown", () => {
    expect(needsLayerFilter({ layers: [layer(1, 0, "a", "#ffffff", 100)] })).toBe(false);
    expect(needsLayerFilter({ layers: [layer(1, 0, "a", "#ffffff", 300_000), layer(2, 0, "b", "#ffffff", 150_000)] })).toBe(true);
    expect(needsLayerFilter({ layers: [layer(1, 0, "a", "#ffffff", 5), layer(2, 0, "b", "#ffffff", null)] })).toBe(true);
    expect(needsLayerFilter({ layers: LAYERS.filter((item) => item.shapes !== null) })).toBe(false);
  });
});

describe("colours", () => {
  it("builds the same fallback colours as the daemon", () => {
    // Values computed with daemon/nanomuckd/gds_view.py fallback_color.
    expect(fallbackColor(1, 0)).toBe("#d6b641");
    expect(fallbackColor(64, 20)).toBe("#d68741");
    expect(fallbackColor(68, 20)).toBe("#417dd6");
    expect(fallbackColor(235, 4)).toBe("#cf41d6");
    expect(fallbackColor(0, 0)).toBe("#d64141");
    expect(fallbackColor(300, 255)).toBe("#41d666");
    expect(fallbackColor(7, 3)).toBe("#d65541");
  });

  it("uses the palette colour, and a generated one when it is missing or not a hex colour", () => {
    const palette = paletteOf([{ key: "68/20", color: "#0000ff" }, { key: "69/20", color: "red" }]);
    expect(palette).toEqual({ "68/20": "#0000ff", "69/20": "red" });
    expect(layerColor(palette, "68/20")).toBe("#0000ff");
    expect(layerColor(palette, "69/20")).toBe(fallbackColor(69, 20));
    expect(layerColor(palette, "70/44")).toBe(fallbackColor(70, 44));
    expect(layerColor(palette, "nonsense")).toBe(fallbackColor(0, 0));
    expect(layerColor(palette, "70/44", 1, 2)).toBe(fallbackColor(1, 2));
  });
});

describe("paint order", () => {
  it("paints lower layers first even when the daemon lists them in file order", () => {
    expect(orderedLayers(WIN.layers).map((item) => item.key)).toEqual(["65/20", "66/20", "68/20"]);
    expect(WIN.layers[0].key).toBe("68/20"); // the input is not reordered
    const plans = planLayers(SPARSE.layers, new Set(["68/20", "65/20", "66/20"]), view);
    expect(plans.map((plan) => plan.layer.key)).toEqual(["65/20", "66/20", "68/20"]);
    expect(plans.map((plan) => plan.backdrop)).toEqual([false, false, false]);
    expect(plans.map((plan) => plan.alpha)).toEqual([0.55, 0.55, 0.55]);
    expect(plans[0].coverage).toBeCloseTo(1600 / 78400, 6); // 40 x 40 px of a 280 x 280 px picture
    const { ctx, calls } = recorder();
    drawWindow(ctx, SPARSE, view, PALETTE, ALL);
    expect(calls.filter((call) => call.fn === "fillRect").map((call) => call.fill)).toEqual(["#00ff00", "#ff0000", "#0000ff"]);
  });

  it("puts a layer that covers most of the picture underneath and fainter, whatever its layer number", () => {
    const keys = new Set(["68/20", "65/20", "236/0"]);
    const plans = planLayers(BOUNDARY.layers, keys, view);
    expect(plans.map((plan) => plan.layer.key)).toEqual(["236/0", "65/20", "68/20"]); // 236 first, then by layer number
    expect(plans[0]).toMatchObject({ backdrop: true, coverage: 1 });
    expect(plans[0].alpha).toBeCloseTo(0.55 * 0.3, 9); // fully faded: 70 % off
    expect(plans.slice(1).map((plan) => [plan.backdrop, plan.alpha])).toEqual([[false, 0.55], [false, 0.55]]);
    const { ctx, calls } = recorder();
    drawWindow(ctx, BOUNDARY, view, PALETTE, keys);
    const rects = calls.filter((call) => call.fn === "fillRect");
    expect(rects[0].fill).toBe("#cccccc");
    expect(rects[0].alpha).toBeCloseTo(0.165, 9);
    expect(rects.slice(1).map((call) => [call.fill, call.alpha])).toEqual([["#00ff00", 0.55], ["#0000ff", 0.55]]);
  });

  it("fades smoothly between a quarter and the full coverage, and never fades a lone layer", () => {
    const half: GdsWindow["layers"] = [
      { key: "1/0", layer: 1, datatype: 0, boxes: [[0, 0, 100, 40]], polygons: [], skippedSmall: 0 }, // 40 % of the die
      { key: "2/0", layer: 2, datatype: 0, boxes: [[0, 0, 100, 100]], polygons: [], skippedSmall: 0 },
    ];
    const both = planLayers(half, new Set(["1/0", "2/0"]), view);
    const forty = both.find((plan) => plan.layer.key === "1/0")!;
    expect(forty.coverage).toBeCloseTo(0.4, 9);
    expect(forty.backdrop).toBe(true);
    expect(forty.alpha).toBeCloseTo(0.55 * (1 - 0.7 * ((0.4 - 0.15) / 0.45)), 9); // part way down
    expect(forty.alpha).toBeLessThan(0.55);
    expect(forty.alpha).toBeGreaterThan(both.find((plan) => plan.layer.key === "2/0")!.alpha);
    const lone = planLayers(half, new Set(["2/0"]), view);
    expect(lone).toHaveLength(1);
    expect(lone[0]).toMatchObject({ backdrop: false, alpha: 0.55, coverage: 1 });
    expect(planLayers(half, new Set(), view)).toEqual([]);
    expect(planLayers([], ALL, view)).toEqual([]);
  });

  it("measures coverage inside the canvas only, from boxes and polygons alike", () => {
    // The second layer is entirely off screen, so the first is alone and keeps its full opacity.
    const away: GdsWindow["layers"] = [
      { key: "1/0", layer: 1, datatype: 0, boxes: [[0, 0, 100, 100]], polygons: [], skippedSmall: 0 },
      { key: "2/0", layer: 2, datatype: 0, boxes: [[500, 500, 600, 600]], polygons: [], skippedSmall: 0 },
    ];
    const plans = planLayers(away, new Set(["1/0", "2/0"]), view);
    expect(plans.map((plan) => [plan.layer.key, plan.backdrop, plan.alpha])).toEqual([["1/0", false, 0.55], ["2/0", false, 0.55]]);
    expect(plans[1].coverage).toBe(0);
    // A square ring (hole cut out) covers 3/4 of its box: the hole is not counted.
    const ring: GdsWindow["layers"] = [
      { key: "1/0", layer: 1, datatype: 0, boxes: [], polygons: [[[0, 0, 100, 0, 100, 100, 0, 100], [25, 25, 75, 25, 75, 75, 25, 75]]], skippedSmall: 0 },
      { key: "2/0", layer: 2, datatype: 0, boxes: [[0, 0, 1, 1]], polygons: [], skippedSmall: 0 },
    ];
    expect(planLayers(ring, new Set(["1/0", "2/0"]), view)[0].coverage).toBeCloseTo(0.75, 2);
  });
});

describe("drawing a window", () => {

  it("fills boxes with fillRect and each polygon with one evenodd fill, holes as extra rings of that path", () => {
    const { ctx, calls, named } = recorder();
    const stats = drawWindow(ctx, WIN, view, PALETTE, ALL);
    expect(named("fillRect").filter((call) => call.fill === "#00ff00")).toHaveLength(1);
    expect(named("fillRect").filter((call) => call.fill === "#0000ff")).toHaveLength(2);
    expect(named("fillRect").filter((call) => call.fill === "#ff0000")).toHaveLength(0);
    expect(named("fill").map((call) => [call.fill, call.args])).toEqual([["#00ff00", ["evenodd"]], ["#ff0000", ["evenodd"]]]);
    // the green polygon has a hull and a hole in one path; the red one only a hull
    const sequence = calls.map((call) => call.fn).filter((fn) => ["beginPath", "moveTo", "closePath", "fill"].includes(fn));
    expect(sequence).toEqual(["beginPath", "moveTo", "closePath", "moveTo", "closePath", "fill", "beginPath", "moveTo", "closePath", "fill"]);
    expect(named("lineTo")).toHaveLength(3 + 3 + 2);
    expect(stats).toEqual({ shapes: 5, boxes: 3, polygons: 2, layers: 3, instances: 0, skippedSmall: 2, skippedLayers: 0 });
    expect(named("save")).toHaveLength(named("restore").length);
  });

  it("draws in world coordinates with y up", () => {
    const { ctx, named } = recorder();
    drawWindow(ctx, WIN, view, PALETTE, new Set(["68/20"]));
    // box [10,10,20,12] -> x (10-50)*4+200 = 40, top y 200-(12-50)*4 = 352, 40 x 8 px
    expect(named("fillRect")[0].args).toEqual([40, 352, 40, 8]);
  });

  it("draws nothing for a hidden layer", () => {
    const { ctx, named } = recorder();
    const stats = drawWindow(ctx, WIN, view, PALETTE, new Set(["68/20"]));
    expect(named("fillRect").every((call) => call.fill === "#0000ff")).toBe(true);
    expect(named("fill")).toHaveLength(0);
    expect(stats).toMatchObject({ shapes: 2, boxes: 2, polygons: 0, layers: 1, skippedSmall: 0 });
    const none = recorder();
    expect(drawWindow(none.ctx, WIN, view, PALETTE, new Set())).toEqual({ shapes: 0, boxes: 0, polygons: 0, layers: 0, instances: 0, skippedSmall: 0, skippedLayers: 0 });
    expect(none.named("fillRect")).toHaveLength(0);
    expect(none.named("fill")).toHaveLength(0);
    expect(none.named("stroke")).toHaveLength(0);
    expect(none.named("clearRect")).toHaveLength(1);
  });

  it("clears first, unless told not to, and handles no window at all", () => {
    const first = recorder();
    drawWindow(first.ctx, null, view, PALETTE, ALL);
    expect(first.calls.map((call) => call.fn)).toEqual(["clearRect"]);
    expect(first.calls[0].args).toEqual([0, 0, 400, 400]);
    const second = recorder();
    drawWindow(second.ctx, WIN, view, PALETTE, ALL, { clear: false });
    expect(second.named("clearRect")).toHaveLength(0);
  });

  it("skips shapes wholly outside the canvas", () => {
    const { ctx, named } = recorder();
    // shows x 0..20, y 0..20 only
    const stats = drawWindow(ctx, WIN, { cx: 10, cy: 10, scale: 4, width: 80, height: 80 }, PALETTE, ALL);
    expect(named("fillRect").filter((call) => call.fill === "#0000ff")).toHaveLength(1); // [30,30,40,32] is off canvas
    expect(named("fill").filter((call) => call.fill === "#ff0000")).toHaveLength(0); // the triangle at 60..70 too
    expect(stats.boxes).toBe(2); // the blue box and the big green one
    expect(stats.polygons).toBe(1);
  });

  it("uses the requested opacity and keeps thin wires at least a pixel wide", () => {
    const fat = recorder();
    drawWindow(fat.ctx, SPARSE, view, PALETTE, ALL);
    expect(fat.named("fillRect").map((call) => call.alpha)).toEqual([0.55, 0.55, 0.55]);
    const faint = recorder();
    drawWindow(faint.ctx, SPARSE, view, PALETTE, ALL, { alpha: 0.3 });
    expect(faint.named("fillRect").map((call) => call.alpha)).toEqual([0.3, 0.3, 0.3]);
    const clamped = recorder();
    drawWindow(clamped.ctx, SPARSE, view, PALETTE, ALL, { alpha: 7 });
    expect(clamped.named("fillRect")[0].alpha).toBe(1);
    const wire: GdsWindow = { ...WIN, layers: [{ key: "68/20", layer: 68, datatype: 20, boxes: [[10, 10, 20, 10.05]], polygons: [], skippedSmall: 0 }] };
    const thin = recorder();
    drawWindow(thin.ctx, wire, view, PALETTE, ALL);
    const [, y, w, h] = thin.named("fillRect")[0].args as number[];
    expect(w).toBe(40);
    expect(h).toBe(1); // 0.2 px of wire is drawn one pixel thick, centred where the wire is
    expect(y).toBeCloseTo(359.4, 9); // the wire spans y 359.8..360, so its centre is 359.9
    const exact = recorder();
    drawWindow(exact.ctx, wire, view, PALETTE, ALL, { minPixels: 0 });
    expect((exact.named("fillRect")[0].args as number[])[3]).toBeCloseTo(0.2, 9);
  });

  it("frames shapes big enough to show a frame, and only those", () => {
    const framed = recorder();
    drawWindow(framed.ctx, WIN, view, PALETTE, ALL);
    expect(framed.named("strokeRect")).toHaveLength(3); // every box is wider than 3 px
    expect(framed.named("stroke")).toHaveLength(2); // both polygons
    const bare = recorder();
    drawWindow(bare.ctx, WIN, view, PALETTE, ALL, { frame: false });
    expect(bare.named("strokeRect")).toHaveLength(0);
    expect(bare.named("stroke")).toHaveLength(0);
    const small = recorder();
    drawWindow(small.ctx, WIN, { ...view, scale: 0.05 }, PALETTE, ALL);
    expect(small.named("strokeRect")).toHaveLength(0); // everything is under 3 px
  });

  it("outlines and labels the cell instances that are on the canvas, when asked", () => {
    const off = recorder();
    expect(drawWindow(off.ctx, WIN, view, PALETTE, ALL).instances).toBe(0);
    expect(off.named("setLineDash")).toHaveLength(0);
    const { ctx, named } = recorder();
    const stats = drawWindow(ctx, WIN, view, PALETTE, ALL, { cellOutlines: true });
    const outlines = named("strokeRect").filter((call) => call.stroke === "currentColor");
    expect(outlines).toHaveLength(1); // inv_1; far_away is off canvas
    expect(outlines[0].args).toEqual([40.5, 280.5, 79, 79]); // 80 x 80 px at (40, 280), drawn on the half pixel
    expect(stats.instances).toBe(1);
    expect(named("setLineDash").map((call) => call.args[0])).toEqual([[4, 3], []]);
    expect(named("fillText").map((call) => call.args[0])).toEqual(["inv_1"]); // 80 x 80 px: room for the name
    const bare = recorder();
    drawWindow(bare.ctx, WIN, view, PALETTE, ALL, { cellOutlines: true, cellLabels: false, outlineColor: "#123456" });
    expect(bare.named("fillText")).toHaveLength(0);
    expect(bare.named("strokeRect").some((call) => call.stroke === "#123456")).toBe(true);
    // outlines show even when every layer is hidden
    const hidden = recorder();
    expect(drawWindow(hidden.ctx, WIN, view, PALETTE, new Set(), { cellOutlines: true }).instances).toBe(1);
  });
});

describe("hit testing", () => {
  it("lists the visible layers under a point, highest layer first", () => {
    expect(layersAt(WIN, 12, 11)).toEqual(["68/20", "65/20"]);
    expect(layersAt(WIN, 12, 11, new Set(["65/20"]))).toEqual(["65/20"]);
    expect(layersAt(WIN, 12, 11, new Set())).toEqual([]);
    expect(layersAt(WIN, 90, 90)).toEqual([]);
    expect(layersAt(null, 12, 11)).toEqual([]);
  });

  it("lets a point in a polygon's hole fall through, and tests the triangle exactly", () => {
    const ring: GdsWindow = { ...WIN, layers: [{ key: "66/20", layer: 66, datatype: 20, boxes: [],
      polygons: [[[0, 0, 10, 0, 10, 10, 0, 10], [3, 3, 7, 3, 7, 7, 3, 7]]], skippedSmall: 0 }] };
    expect(layersAt(ring, 1, 1)).toEqual(["66/20"]);
    expect(layersAt(ring, 5, 5)).toEqual([]); // in the hole
    expect(layersAt(ring, 11, 5)).toEqual([]);
    expect(layersAt(WIN, 68, 62)).toContain("66/20"); // below the triangle's diagonal
    expect(layersAt(WIN, 62, 68)).not.toContain("66/20"); // above it
  });

  it("widens boxes by the slop so a thin wire can be hit", () => {
    expect(layersAt(WIN, 20.1, 11)).not.toContain("68/20");
    expect(layersAt(WIN, 20.1, 11, undefined, 0.2)).toContain("68/20");
  });

  it("turns a pointer position into the layout coordinate and what is there", () => {
    const hit = hitTest(view, WIN, 48, 356);
    expect(hit.x).toBeCloseTo(12, 9);
    expect(hit.y).toBeCloseTo(11, 9);
    expect(hit.layers).toEqual(["68/20", "65/20"]);
    expect(hitTest(view, null, 200, 200)).toMatchObject({ x: 50, y: 50, layers: [] });
    // two pixels of slop at 4 px/um reach half a micrometre past the box edge
    expect(hitTest(view, WIN, (20.3 - 50) * 4 + 200, 200 - (11 - 50) * 4).layers).toContain("68/20");
  });
});

describe("text", () => {
  it("formats shape counts, with a dash when unknown", () => {
    expect(formatCount(null)).toBe("-");
    expect(formatCount(undefined)).toBe("-");
    expect(formatCount(0)).toBe("0");
    expect(formatCount(1234567)).toBe("1,234,567");
  });

  it("shows pointer coordinates a digit finer than a pixel and never finer than the grid", () => {
    expect(coordinateDigits(5)).toBe(2);
    expect(coordinateDigits(0.5)).toBe(1);
    expect(coordinateDigits(500)).toBe(3);
    expect(coordinateDigits(500, 0.01)).toBe(2);
    expect(coordinateDigits(0)).toBe(2);
    expect(formatUm(12.3456, 2)).toBe("12.35");
    expect(formatUm(-0.0001, 2)).toBe("0.00");
    expect(formatUm(-1.5, 1)).toBe("-1.5");
  });

  it("writes the die size and the scale in micrometres", () => {
    expect(UM).toBe("µm");
    expect(formatDie([0, 0, 100, 100])).toBe("100 × 100 µm");
    expect(formatDie([0, 0, 12.3456, 8.5])).toBe("12.346 × 8.5 µm");
    expect(formatDie([10, 10, 1210, 810])).toBe("1,200 × 800 µm");
    expect(formatUmPerPixel(4)).toBe("0.25");
    expect(formatUmPerPixel(480)).toBe("0.0021");
    expect(formatUmPerPixel(0.5)).toBe("2.00");
    expect(formatUmPerPixel(0.05)).toBe("20.0");
    expect(formatUmPerPixel(0.005)).toBe("200");
    expect(formatUmPerPixel(0)).toBe("-");
  });

});

describe("the scale bar", () => {
  it.each([
    [1, "100 µm", 100, 100], [3.52, "20 µm", 20, 70.4], [2.5, "50 µm", 50, 125], [0.5, "200 µm", 200, 100], [100, "1 µm", 1, 100],
    [150, "1 µm", 1, 150], [151, "500 nm", 0.5, 75.5], [1000, "100 nm", 0.1, 100], [4000, "20 nm", 0.02, 80], [16000, "5 nm", 0.005, 80],
    [0.1, "1 mm", 1000, 100], [0.0151, "5 mm", 5000, 75.5], [0.001, "100 mm", 100000, 100],
  ])("at %s px per µm is %s long", (scale, text, um, px) => {
    expect(scaleBar(scale)).toEqual({ text, um, px: expect.closeTo(px, 6) });
  });
  it("is a 1, 2 or 5 and between 60 and 150 px long at every zoom", () => {
    for (let scale = 1e-4; scale < 1e5; scale *= 1.013) {
      const bar = scaleBar(scale)!;
      expect(bar.px).toBeCloseTo(bar.um * scale, 6);
      expect(bar.px, bar.text).toBeGreaterThanOrEqual(60 - 1e-6);
      expect(bar.px, bar.text).toBeLessThanOrEqual(150 + 1e-6);
      expect(bar.text).toMatch(/^[125]0{0,2} (nm|µm|mm)$|^\d+ mm$/);
      const [length, unit] = bar.text.split(" ");
      expect(Number(length) * { nm: 0.001, "µm": 1, mm: 1000 }[unit]!).toBeCloseTo(bar.um, 9);
    }
  });
  it("has no length before there is a view", () => {
    for (const scale of [0, -1, NaN, Infinity]) expect(scaleBar(scale)).toBeNull();
  });
});

describe("the view of a place", () => {
  const whole: [number, number, number, number] = [0, 0, 1000, 500];
  it("stands in the middle with as much room around it as it is large", () => {
    const at = placeView([10, 20, 14, 22], whole, 600, 400)!;
    expect([at.cx, at.cy]).toEqual([12, 21]);
    const [x0, , x1] = visibleBbox(at);
    expect(x1 - x0).toBeGreaterThan(12); // three times 4 um, and the margin of every fitted view
    expect(x1 - x0).toBeLessThan(18);
    expect(placeView([14, 22, 10, 20], whole, 600, 400)).toEqual(at); // corners in any order
  });
  it("shows a line by its length, and a point with a thousandth of the layout around it", () => {
    const line = placeView([10, 20, 14, 20], whole, 600, 400)!;
    expect(line).toMatchObject({ cx: 12, cy: 20 });
    expect(line.scale).toBeCloseTo((400 - 2 * 24) / 8, 6);
    const point = placeView([10, 20, 10, 20], whole, 600, 400)!;
    expect(point).toMatchObject({ cx: 10, cy: 20 });
    expect(point.scale).toBeCloseTo((400 - 2 * 24) / 2, 6);
  });
  it("is none for a place without numbers", () => {
    expect(placeView([NaN, 0, 1, 1], whole, 600, 400)).toBeNull();
    expect(placeView([0, 0, Infinity, 1], whole, 600, 400)).toBeNull();
  });
});

describe("shapes too small to draw", () => {
  const blank: GdsWindow = { ...WIN, layers: [
    { key: "68/20", layer: 68, datatype: 20, boxes: [[10, 10, 20, 12]], polygons: [], skippedSmall: 3 },
    { key: "66/20", layer: 66, datatype: 20, boxes: [], polygons: [], skippedSmall: 29540 },
  ] };

  it("counts them on every visible layer and says which layers are left blank", () => {
    const both = drawWindow(recorder().ctx, blank, view, PALETTE, ALL);
    expect(both).toMatchObject({ shapes: 1, layers: 1, skippedSmall: 29543, skippedLayers: 1 });
    expect(skippedNotice(both)).toBe(
      "29,543 shapes under a pixel are skipped at this zoom; 1 shown layer has nothing larger and is blank. Zoom in to see them.");
    expect(skippedNotice({ skippedSmall: 40, skippedLayers: 8 })).toBe(
      "40 shapes under a pixel are skipped at this zoom; 8 shown layers have nothing larger and are blank. Zoom in to see them.");
    const metal = drawWindow(recorder().ctx, blank, view, PALETTE, new Set(["68/20"]));
    expect(skippedNotice(metal)).toBe("3 shapes under a pixel are skipped at this zoom. Zoom in to see them.");
    expect(skippedNotice({ skippedSmall: 1, skippedLayers: 0 })).toBe("1 shape under a pixel is skipped at this zoom. Zoom in to see it.");
    expect(skippedNotice({ skippedSmall: 0, skippedLayers: 0 })).toBeNull();
  });

  it("says so when a shown layer has more of them than were counted", () => {
    const large: GdsWindow = { ...blank, layers: [blank.layers[0], { ...blank.layers[1], skippedSmall: 2_000_000, skippedMore: true }] };
    expect(skippedNotice(drawWindow(recorder().ctx, normalizeWindow(large), view, PALETTE, new Set(["66/20"])))).toBe(
      "At least 2,000,000 shapes under a pixel are skipped at this zoom; 1 shown layer has nothing larger and is blank. Zoom in to see them.");
    expect(skippedNotice(drawWindow(recorder().ctx, large, view, PALETTE, new Set(["68/20"])))).toBe("3 shapes under a pixel are skipped at this zoom. Zoom in to see them.");
    expect(skippedNotice({ skippedSmall: 1, skippedMore: true, skippedLayers: 0 })).toBe("At least 1 shape under a pixel is skipped at this zoom. Zoom in to see it.");
  });

  it("does not call a layer blank for its size when the daemon stopped the scan early", () => {
    const stats = drawWindow(recorder().ctx, { ...blank, truncated: true, limit: "shapes" }, view, PALETTE, ALL);
    expect(stats).toMatchObject({ skippedSmall: 29543, skippedLayers: 0 });
  });
  it("names the PDK for the reader", () => {
    expect(pdkTitle("sky130A")).toBe("SKY130A");
    expect(pdkTitle("gf180mcuD")).toBe("GF180MCU");
    expect(pdkTitle("some-pdk")).toBe("some-pdk");
    expect(pdkTitle(undefined)).toBeNull();
  });
});
