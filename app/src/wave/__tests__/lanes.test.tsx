// @vitest-environment jsdom
// W5a-A2 (AXS-02, AXS-12): lanes by unit, the legend menu, a nanoamp trace readable in its own lane, the lane order.
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { FALLBACK_PALETTE } from "../render/palette";
import { analogActions } from "../state/slices/analog";
import { csv, dispatch, labels, mountAnalog, select, table, type Mounted } from "./analog-doc-support";

let m: Mounted | null = null;
afterEach(async () => { await m?.unmount(); m = null; });

const MIXED = csv("time,v(in),v(out),i(vdd)", Array.from({ length: 41 }, (_, i) => [i * 1e-6, 1.8, 0.9 + 0.005 * Math.sin(i / 3), 1e-9 + (0.8e-9 * i) / 40]));
const lanes = () => m!.store.getState().analog.edits.present.lanes;
const shape = () => lanes().map((lane) => `${lane.unit}:${lane.traces.join("+")}`);

async function menu(trace: string, entry: string): Promise<void> {
  await act(async () => { m!.host.querySelector<HTMLButtonElement>(`[aria-label="Lane menu for ${trace}"]`)!.click(); });
  await select(m!.host.querySelector('[role="menu"]'), entry);
  await m!.frame();
}

describe("W5a-A2 explicit lanes", () => {
  it("W5a-A2 v(in), v(out) and i(vdd) give a V lane and an A lane with their own axes", async () => {
    m = await mountAnalog({ source: MIXED });
    expect(shape()).toEqual(["V:v(in)+v(out)", "A:i(vdd)"]);
    const drawn = labels(await m.repaint());
    expect(drawn).toContain("V");
    expect(drawn).toContain("A");
    expect(drawn.some((label) => /^1(\.\d+)? nA$/.test(label))).toBe(true);
    expect(drawn.some((label) => / V$/.test(label))).toBe(true);
  });

  it("W5a-A2 a 1.0 to 1.8 nA trace spans more than half the height of its lane", async () => {
    m = await mountAnalog({ source: MIXED });
    const calls = await m.repaint();
    const ys = calls.filter((c) => (c.op === "moveTo" || c.op === "lineTo") && c.strokeStyle === FALLBACK_PALETTE.trace3).map((c) => Number(c.args[1]));
    const laneHeight = (360 - 28) / 2;
    expect(ys.length).toBeGreaterThan(10);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(laneHeight / 2);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThanOrEqual(laneHeight);
  });

  it("W5a-A2 Move to new lane, Move to lane N, One lane per trace and Remove lane edit explicit lane objects", async () => {
    m = await mountAnalog({ source: MIXED });
    await menu("v(out)", "Move to new lane");
    expect(shape()).toEqual(["V:v(in)", "V:v(out)", "A:i(vdd)"]);
    for (const lane of lanes()) expect(Object.keys(lane).sort()).toEqual(["id", "lock", "logic", "range", "scale", "traces", "unit"]);
    expect(new Set(lanes().map((lane) => lane.id)).size).toBe(3);
    await menu("v(out)", "Move to lane 1");
    expect(shape()).toEqual(["V:v(in)+v(out)", "A:i(vdd)"]);
    await menu("v(in)", "One lane per trace");
    expect(shape()).toEqual(["V:v(in)", "V:v(out)", "A:i(vdd)"]);
    await menu("v(out)", "Remove lane");
    expect(shape()).toEqual(["V:v(in)", "A:i(vdd)"]);
    expect(m.store.getState().analog.edits.present.hidden).toEqual(["v(out)"]);
    // Undo walks the lane edits; showing a trace of a removed lane gives it a lane again.
    await dispatch(m, { type: "history/undo" });
    expect(shape()).toEqual(["V:v(in)", "V:v(out)", "A:i(vdd)"]);
    await dispatch(m, { type: "history/redo" }, analogActions.toggle("v(out)", true));
    expect(shape()).toEqual(["V:v(in)+v(out)", "A:i(vdd)"]);
  });

  it("W5a-A2 lanes are at least 96 px high and split the height equally; more than fit scroll", async () => {
    m = await mountAnalog({ source: table(["v(a)", "v(b)", "v(c)", "v(d)", "v(e)"], 30) });
    await menu("v(a)", "One lane per trace");
    const lines = (await m.repaint()).filter((c) => c.op === "moveTo" && c.strokeStyle === FALLBACK_PALETTE.laneSep && c.args[0] === 0 && Number(c.args[1]) > 28);
    const separators = [...new Set(lines.map((c) => Number(c.args[1])))].sort((a, b) => a - b);
    expect(separators.length).toBeGreaterThanOrEqual(3);
    expect(separators[1]! - separators[0]!).toBe(96);
  });

  it("W5a-A2 phase and dB lanes are ordered V, A, dB, deg, other", async () => {
    m = await mountAnalog({ source: table(["foo", "phase_deg(v(o))", "db(v(o))", "i(v1)", "v(o)"], 12) });
    expect(lanes().map((lane) => lane.unit)).toEqual(["V", "A", "dB", "deg", ""]);
  });

  it("W5a-A2 Show as logic moves a trace to a 32 px row of the logic lane and keeps its analog value in the readout", async () => {
    m = await mountAnalog({ source: table(["v(CLK)", "v(RST)", "v(out)"], 40, (c, i) => (c === 2 ? i / 40 : (i >> c) % 2 === 0 ? 0 : 1.8)) });
    await menu("v(CLK)", "Show as logic");
    await menu("v(RST)", "Show as logic");
    expect(shape()).toEqual(["V:v(out)", "logic:v(CLK)+v(RST)"]);
    const calls = await m.repaint();
    const clips = calls.filter((c) => c.op === "rect").map((c) => Number(c.args[3]));
    expect(clips).toContain(64);
    expect(labels(calls)).toContain("v(CLK)");
    expect(m.host.querySelector('.wave-legend-row[data-trace="v(CLK)"] .wave-legend-values')!.textContent).toMatch(/A .*V/);
    await menu("v(CLK)", "Show as analog");
    expect(shape()).toEqual(["V:v(out)+v(CLK)", "logic:v(RST)"]);
  });
});
