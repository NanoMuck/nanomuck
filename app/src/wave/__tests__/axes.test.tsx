// @vitest-environment jsdom
// W5a-A3 (AXS-04, AXS-06): log axes, hidden points and Plot |y|, autoscale, the typed and locked range, SI ticks.
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { inferAxis, inferTrace } from "../model/analog";
import type { AnalogModel } from "../model/types";
import { buildRuler, layoutRuler } from "../render/ruler";
import { initialAnalog, reduceAnalog, analogActions } from "../state/slices/analog";
import { initialCommon } from "../state/slices/common";
import { PlotData, buildPlotFrame, layoutPlot } from "../ui/analog/plot";
import { axisOf } from "../ui/analog/viewport";
import { RC_AC, click, csv, dispatch, labels, mountAnalog, press, table, type, type Mounted } from "./analog-doc-support";

let m: Mounted | null = null;
afterEach(async () => { await m?.unmount(); m = null; });

/** A model of a CSV of this test (numbers only). */
function modelOf(text: string): AnalogModel {
  const [header, ...lines] = text.trim().split("\n");
  const [axis, ...names] = header!.split(",");
  const rows = lines.map((line) => line.split(",").map(Number));
  const column = (c: number) => Float64Array.from(rows, (row) => row[c]!);
  const info = inferAxis(axis!);
  return {
    kind: "analog", x: column(0), xAxis: { name: axis!, unit: info.unit }, analysis: info.analysis, issues: [], issuesCounted: 0,
    traces: names.map((name, i) => ({ name, ...inferTrace(name), y: column(i + 1) })), stats: { bytes: text.length, changes: rows.length, modelBytes: 0, loadMs: 0 },
  };
}

/** The frame the plot draws for a CSV at a canvas width and height, without a DOM. */
function frameOf(text: string, width = 600, height = 360) {
  const data = new PlotData(modelOf(text));
  const state = reduceAnalog(initialAnalog(), analogActions.ready({
    traces: data.traces.map((t) => ({ name: t.name, unit: t.unit, role: t.role })), axis: axisOf(data.x), xName: data.model.xAxis.name, xUnit: data.model.xAxis.unit,
  }), initialCommon("analog"));
  const frame = buildPlotFrame(data, layoutPlot(data, state, height - 28), {
    x: state.zoom.present.x, xScale: "lin", zoomY: {}, width, top: 28, bottom: height, selected: null,
  });
  return { data, state, frame };
}

const status = () => m!.host.querySelector('[data-chip="log-hidden"]')?.textContent ?? "";

describe("W5a-A3 axes", () => {
  it("a frequency response opens with decades on x and dB, and L makes the axis linear and back; decade ticks and minor ticks at 2 to 9", async () => {
    m = await mountAnalog({ source: RC_AC });
    const start = m.store.getState().analog;
    expect(start.edits.present.xScale).toBe("log");
    expect(start.edits.present.lanes.map((lane) => [lane.unit, lane.scale])).toEqual([["dB", "db"]]);
    expect(start.edits.past).toHaveLength(0); // nothing to undo: this is how it opens
    expect(start.cursors.a).toBeCloseTo(Math.sqrt(start.zoom.present.x.from * start.zoom.present.x.to), 6);
    await press(m.plot(), "l");
    expect(m.store.getState().analog.edits.present.xScale).toBe("lin");
    await press(m.plot(), "l");
    expect(m.store.getState().analog.edits.present.xScale).toBe("log");
    const drawn = labels(await m.repaint());
    // A label at the very edge that would touch its neighbour is left to the ruler layout.
    for (const label of ["1 Hz", "10 Hz", "100 Hz", "1 kHz", "10 kHz", "100 kHz"]) expect(drawn).toContain(label);
    const ruler = buildRuler({ range: { from: 10, to: 100 }, widthPx: 600, unit: "Hz", scale: "log" });
    const minor = ruler.ticks.filter((tick) => !tick.major).map((tick) => tick.x);
    for (let k = 2; k <= 9; k++) expect(minor.some((x) => Math.abs(x - 600 * Math.log10(k)) < 0.5), `minor ${k}`).toBe(true);
    await press(m.plot(), "l");
    expect(m.store.getState().analog.edits.present.xScale).toBe("lin");
  });

  it("W5a-A3 points that a log axis cannot show are counted in the status text and Plot |y| is offered", async () => {
    // A supply current that is negative everywhere, and one zero sample.
    m = await mountAnalog({ source: csv("time,i(vdd)", Array.from({ length: 21 }, (_, i) => [i * 1e-6, i === 3 ? 0 : -1e-3 * (1 + i)])) });
    expect(status()).toBe("");
    await press(m.plot(), "L", { shiftKey: true });
    expect(status()).toBe("21 points are not shown on a log axis");
    await click(m.host.querySelector('[data-chip="plot-abs"]')!);
    await m.frame();
    expect(status()).toBe("1 points are not shown on a log axis");
    expect(m.store.getState().analog.edits.present.lanes[0]!.abs).toBe(true);
    expect(labels(await m.repaint())).toContain("|A|");
    expect(m.host.querySelector('[data-chip="plot-abs"]')).toBeNull();
    // The readout keeps the sign.
    expect(m.host.querySelector(".wave-cursor-bar")!.textContent).toContain("i(vdd) = -11 mA");
  });

  it("W5a-A3 a log x axis hides the non-positive x samples and says how many", async () => {
    m = await mountAnalog({ source: csv("sweep_V,v(out)", Array.from({ length: 21 }, (_, i) => [(i - 10) / 10, i])) });
    await press(m.plot(), "l");
    expect(status()).toBe("11 points are not shown on a log axis");
    const view = m.store.getState().analog.zoom.present.x;
    expect(view.from).toBeGreaterThan(0);
  });

  it("W5a-A3 autoscale pads the data by 5 % and never forces 0 into the range; a constant trace gets 5 %", () => {
    const range = (text: string) => frameOf(text).frame.drawn[0]!.range;
    const [lo, hi] = range(table(["v(a)"], 11, (_c, i) => 1.5 + 0.03 * i));
    expect(lo).toBeCloseTo(1.485, 9);
    expect(hi).toBeCloseTo(1.815, 9);
    expect(range(table(["v(a)"], 8, () => 2))).toEqual([1.9, 2.1]);
    expect(range(table(["v(a)"], 8, () => -40))).toEqual([-42, -38]);
    expect(range(table(["v(a)"], 8, () => 0))).toEqual([-1, 1]);
  });

  it("W5a-A3 a typed range locks the lane: zoom, autoscale and hidden traces keep it", async () => {
    m = await mountAnalog({ source: table(["v(a)", "v(b)"], 50) });
    await click(m.host.querySelector('[data-command="analog.zoomIn"]')!);
    // A click on the axis column opens the range of that lane.
    await act(async () => { for (const kind of ["pointerdown", "pointerup"]) m!.plot().dispatchEvent(new MouseEvent(kind, { bubbles: true, button: 0, clientX: 20, clientY: 100 })); });
    const dialog = () => m!.host.querySelector<HTMLElement>('[role="dialog"][aria-label="Axis range of lane 1"]');
    expect(dialog()).not.toBeNull();
    const [min, max] = [...dialog()!.querySelectorAll("input")];
    expect(dialog()!.querySelector('[data-tool="lock"]')!.getAttribute("aria-pressed")).toBe("true");
    await type(min!, "2");
    await type(max!, "1");
    await click(dialog()!.querySelector('[data-tool="apply"]')!);
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe("Type a minimum below the maximum.");
    await type(min!, "-500 mV");
    await type(max!, "2500m");
    await click(dialog()!.querySelector('[data-tool="apply"]')!);
    expect(dialog()).toBeNull();
    const lane = () => m!.store.getState().analog.edits.present.lanes[0]!;
    expect(lane().range).toEqual([-0.5, 2.5]);
    expect(lane().lock).toBe(true);
    await press(m.plot(), "a");
    await press(m.plot(), "+");
    await dispatch(m, analogActions.toggle("v(b)", false));
    expect(lane().range).toEqual([-0.5, 2.5]);
    expect(labels(await m.repaint())).toContain("2.5 V");
  });

  it("W5a-A3 SI tick labels sit 80 px apart on x and 40 px on y and never overlap", () => {
    const files = [table(["i(a)"], 200, (_c, i) => 1e-9 + 4e-12 * i), table(["v(a)"], 200, (_c, i) => 0.5 * Math.sin(i / 9)), RC_AC];
    for (const text of files) for (const [width, height] of [[360, 130], [600, 360], [1400, 900]] as const) {
      const { frame } = frameOf(text, width, height);
      for (const lane of frame.lanes) {
        const ys = lane.ticks.filter((tick) => tick.label !== undefined).map((tick) => tick.x).sort((a, b) => a - b);
        for (let i = 1; i < ys.length; i++) expect(ys[i]! - ys[i - 1]!).toBeGreaterThanOrEqual(39.9);
      }
      const placed = layoutRuler(frame.ruler, frame.rulerUnit, width, (label) => label.length * 7).labels;
      expect(placed.length).toBeGreaterThan(1);
      for (let i = 1; i < placed.length; i++) expect(placed[i]!.left).toBeGreaterThanOrEqual(placed[i - 1]!.right);
    }
    const amps = frameOf(files[0]!).frame.lanes[0]!.ticks.map((tick) => tick.label);
    expect(amps.some((label) => /^1\.\d+ nA$/.test(label ?? ""))).toBe(true);
  });
});
