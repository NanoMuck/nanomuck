// @vitest-environment jsdom
// W5a-A5 (MRK-08, AXS-04, AXS-05, ACC-03, NAV-06): two cursors, the readout grid, interpolation dots, log and dB readouts.
import { afterEach, describe, expect, it } from "vitest";
import { FALLBACK_PALETTE } from "../render/palette";
import { analogActions } from "../state/slices/analog";
import { GUTTER, plotWidth } from "../ui/analog/plot";
import { F3DB, RC_AC, RC_PHASE, RC_TRAN, click, cursors, dispatch, mountAnalog, pointer, press, table, type Mounted } from "./analog-doc-support";

let m: Mounted | null = null;
afterEach(async () => { await m?.unmount(); m = null; });

const state = () => m!.store.getState().analog;
const grid = () => [...m!.host.querySelectorAll(".wave-readout-grid tr")].map((tr) => [...tr.children].map((cell) => cell.textContent));
const delta = () => [...m!.host.querySelectorAll(".wave-delta span")].map((span) => span.textContent);
const pxOf = (x: number) => GUTTER + ((x - state().zoom.present.x.from) / (state().zoom.present.x.to - state().zoom.present.x.from)) * plotWidth(572);
async function clickPlot(x: number, init: MouseEventInit = {}): Promise<void> {
  await pointer(m!.plot(), "pointerdown", { clientX: pxOf(x), clientY: 200, ...init });
  await pointer(m!.plot(), "pointerup", { clientX: pxOf(x), clientY: 200, ...init });
  await m!.frame();
}
/** The dots the last overlay frame painted: the fill colour of each (the background when hollow). */
async function dots(): Promise<string[]> {
  const from = m!.canvas(1).calls.length;
  await dispatch(m!, analogActions.cursor("a", state().cursors.a! + 1e-12), analogActions.cursor("a", state().cursors.a! - 1e-12));
  const calls = m!.canvas(1).calls.slice(from);
  return calls.flatMap((call, i) => (call.op === "arc" ? [calls.slice(i).find((c) => c.op === "fill")!.fillStyle] : []));
}

describe("W5a-A5 cursors and readouts", () => {
  it("the values stand in the readout table and not a second time in the status line", async () => {
    m = await mountAnalog({ source: RC_TRAN });
    await cursors(m, 1e-4);
    expect(grid()[2]).toEqual(["v(out)", "632.1 mV"]);
    expect(m.host.querySelector(".wave-cursor-bar")!.textContent).toBe("Cursor 100 µs");
    expect(m.host.querySelector("[data-live]")).not.toBeNull();
  });

  it("a low document keeps the values in one line and opens the table on a click", async () => {
    m = await mountAnalog({ source: RC_TRAN }, { sizes: { doc: { w: 760, h: 400 }, pane: { w: 572, h: 240 } } });
    await cursors(m, 1e-4);
    const line = () => [...m!.host.querySelectorAll(".wave-readout .wave-pair")].map((item) => item.textContent);
    expect(grid()).toEqual([]);
    expect(line()).toEqual(["v(in) = 2 V", "v(out) = 632.1 mV"]);
    await cursors(m, 1e-4, 3e-4);
    await dispatch(m, analogActions.select("v(out)"));
    // The differences first, then the selected curve: what has no room goes from the end.
    expect(line()).toEqual(["Δx 200 µs", "1/Δx 5 kHz", "slope 1.59 kV/s (v(out))", "v(out) Δ 318.1 mV", "v(in) Δ 0 V"]);
    const button = () => m!.host.querySelector<HTMLButtonElement>(".wave-readout button")!;
    expect(button().getAttribute("aria-expanded")).toBe("false");
    await click(button());
    expect(grid()).toHaveLength(3);
    expect(delta()[0]).toBe("Δx 200 µs");
    expect(button().getAttribute("aria-expanded")).toBe("true");
    await click(button());
    expect(grid()).toEqual([]);
  });

  it("W5a-A5 a click places A, Shift+click places B and the grid shows A, B, delta y, delta x, 1/delta x and the slope", async () => {
    m = await mountAnalog({ source: RC_TRAN });
    await clickPlot(1e-4);
    await clickPlot(3e-4, { shiftKey: true });
    expect(state().cursors.a).toBeCloseTo(1e-4, 10);
    expect(state().cursors.b).toBeCloseTo(3e-4, 10);
    await cursors(m, 1e-4, 3e-4);
    await dispatch(m, analogActions.select("v(out)"));
    expect(grid()).toEqual([
      ["Trace", "A", "B", "Δy"],
      ["v(in)", "2 V", "2 V", "0 V"],
      ["v(out)", "632.1 mV", "950.2 mV", "318.1 mV"],
    ]);
    expect(delta()).toEqual(["Δx 200 µs", "1/Δx 5 kHz", "slope 1.59 kV/s (v(out))"]);
    expect(m.host.querySelector(".wave-cursor-bar")!.textContent).toContain("A 100 µs · B 300 µs");
  });

  it("W5a-A5 a value between samples says interpolated and gets a hollow dot; on a sample a filled dot", async () => {
    m = await mountAnalog({ source: RC_TRAN });
    await cursors(m, 1.05e-4);
    expect(grid()[2]![1]).toMatch(/mV interpolated$/);
    const hollow = await dots();
    expect(hollow.length).toBeGreaterThanOrEqual(2);
    for (const fill of hollow) expect(fill).toBe(FALLBACK_PALETTE.bg);
    await cursors(m, 10 * 1e-5);
    expect(grid()[2]![1]).toBe("632.1 mV");
    const from = m.canvas(1).calls.length;
    await dispatch(m, analogActions.cursor("b", 20 * 1e-5));
    const painted = m.canvas(1).calls.slice(from);
    const filled = painted.flatMap((call, i) => (call.op === "arc" ? [painted.slice(i).find((c) => c.op === "fill")!.fillStyle] : []));
    expect(filled).toContain(FALLBACK_PALETTE.trace2);
    expect(filled).not.toContain(FALLBACK_PALETTE.bg);
  });

  it("W5a-A5 cursors drag, the arrows step one sample, C adds and swaps, Shift+C and Esc remove", async () => {
    m = await mountAnalog({ source: RC_TRAN });
    await cursors(m, 2e-4);
    await pointer(m.plot(), "pointerdown", { clientX: pxOf(2e-4) + 2, clientY: 120 });
    await pointer(m.plot(), "pointermove", { clientX: pxOf(4e-4), clientY: 120 });
    await pointer(m.plot(), "pointerup", { clientX: pxOf(4e-4), clientY: 120 });
    expect(state().cursors.a).toBeCloseTo(4e-4, 10);
    await cursors(m, 4.05e-4);
    const slider = m.host.querySelector<HTMLElement>('[role="slider"]')!;
    await press(slider, "ArrowRight");
    expect(state().cursors.a).toBeCloseTo(41e-5, 12);
    await press(slider, "ArrowLeft");
    expect(state().cursors.a).toBeCloseTo(40e-5, 12);
    expect(slider.getAttribute("aria-valuetext")).toBe("400 µs");
    await press(slider, "c");
    expect(state().cursors.active).toBe("b");
    expect(state().cursors.b).toBeGreaterThan(state().cursors.a!);
    await press(slider, "c");
    expect(state().cursors.active).toBe("a");
    await press(slider, "C", { shiftKey: true });
    expect(state().cursors.b).toBeNull();
    await press(slider, "c");
    expect(state().selected).toBe("v(in)");
    expect((await press(slider, "Escape")).defaultPrevented).toBe(true);
    expect(state().cursors.b).toBeNull();
    await press(slider, "Escape");
    expect(state().selected).toBeNull();
    // With nothing to cancel, Esc reaches the shell.
    expect((await press(slider, "Escape")).defaultPrevented).toBe(false);
  });

  it("the trace that is chosen when a file opens does not use up Escape; one that somebody chose does", async () => {
    m = await mountAnalog({ source: RC_TRAN });
    const state = () => m!.store.getState().analog;
    const slider = m.host.querySelector<HTMLElement>('[role="slider"]')!;
    expect(state().selected).toBe("v(in)");
    expect((await press(slider, "Escape")).defaultPrevented).toBe(false);
    await press(slider, "ArrowDown");
    expect(state().selected).not.toBeNull();
    expect((await press(slider, "Escape")).defaultPrevented).toBe(true);
    expect(state().selected).toBeNull();
    expect((await press(slider, "Escape")).defaultPrevented).toBe(false);
  });

  it("W5a-A5 arrows choose the trace, Space toggles it, but a focused button keeps its Space", async () => {
    m = await mountAnalog({ source: RC_TRAN });
    await press(m.plot(), "ArrowDown");
    expect(state().selected).toBe("v(out)");
    await press(m.plot(), " ");
    expect(state().edits.present.hidden).toEqual(["v(out)"]);
    await press(m.host.querySelector('[data-command="analog.fit"]')!, " ");
    expect(state().edits.present.hidden).toEqual(["v(out)"]);
    await press(m.plot(), "z", { ctrlKey: true });
    expect(state().edits.present.hidden).toEqual([]);
  });

  it("W5a-A5 on a log x axis delta reads as ratio, decades, octaves and dB per decade; Bode reads -3.01 dB and -45 degrees", async () => {
    m = await mountAnalog({ source: RC_AC, companions: [{ name: "phase.csv", source: RC_PHASE }] }, { wait: () => true });
    const { until } = await import("./analog-doc-support");
    await until(() => state().traces.length === 2);
    await m.frame();
    await click(m.host.querySelector('[data-command="analog.bode"]')!);
    await m.frame();
    expect(state().edits.present.xScale).toBe("log");
    expect(state().edits.present.lanes.map((lane) => [lane.unit, lane.scale])).toEqual([["dB", "db"], ["deg", "lin"]]);
    await cursors(m, F3DB);
    const [, mag, phase] = grid();
    expect(Number.parseFloat(mag![1]!)).toBeCloseTo(-3.01, 1);
    expect(mag![1]).toMatch(/ dB$/);
    expect(Number.parseFloat(phase![1]!)).toBeCloseTo(-45, 0);
    await cursors(m, 1e4, 1e5);
    await dispatch(m, analogActions.select("mag(v(out))"));
    expect(delta().slice(0, 3)).toEqual(["ratio 10", "1 decades", "3.322 octaves"]);
    expect(delta().some((text) => text!.startsWith("1/Δx"))).toBe(false);
    const slope = delta()[3]!;
    expect(slope).toMatch(/^-(19\.9\d*|20(\.0\d*)?) dB per decade \(mag\(v\(out\)\)\)$/);
    // D switches the magnitude back to linear.
    await press(m.plot(), "d");
    expect(state().edits.present.lanes[0]!.scale).toBe("lin");
  });

  it("W5a-A5 a phase file with other frequencies is refused with the chip and the viewer works without it", async () => {
    m = await mountAnalog({ source: RC_AC, companions: [{ name: "phase.csv", source: "frequency_hz,phase_deg(v(out))\n1,0\n2,-1\n" }] }, { wait: () => document.body.textContent!.includes("Phase file does not match") });
    expect(m.store.getState().analog.traces.map((t) => t.name)).toEqual(["mag(v(out))"]);
  });

  it("W5a-A5 T swaps the plot for the values table and the shortcut sheet lists the analog keys and pointer map", async () => {
    m = await mountAnalog({ source: table(["v(a)", "i(b)"], 10, (c, i) => c + i) });
    expect(m.host.querySelector(".wave-table")).toBeNull();
    await cursors(m, 2e-6, 5e-6);
    await press(m.plot(), "t");
    const cells = [...m.host.querySelectorAll(".wave-table tr")].map((tr) => [...tr.children].map((cell) => cell.textContent));
    expect(cells[0]).toEqual(["Trace", "Unit", "A", "B", "Δ", "Min", "Max"]);
    expect(cells[1]).toEqual(["v(a)", "V", "2 V", "5 V", "3 V", "0 V", "9 V"]);
    expect(m.host.querySelector("canvas")).toBeNull();
    expect(m.host.querySelector(".wave-table caption")!.textContent).toBe("Values at A 2 µs");
    await press(m.host.querySelector('[role="slider"]')!, "?");
    const sheet = document.body.querySelector('[data-list="pointer"]')!.closest("section")!.parentElement!;
    for (const text of ["Log X axis", "Autoscale", "Pan or zoom mode", "Ctrl+drag", "Zoom the y axis of that lane"]) expect(sheet.textContent).toContain(text);
    expect(sheet.textContent).not.toContain("Next radix");
  });
});
