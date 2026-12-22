// @vitest-environment jsdom
/** W5b-A2: run and corner overlay (AXS-09) in the analog document, and its long-form CSV. */
import { afterEach, describe, expect, it } from "vitest";
import { DASHES } from "../render/analog";
import { FALLBACK_PALETTE } from "../render/palette";
import { analogActions } from "../state/slices/analog";
import { measureActions } from "../state/slices/analog-measure";
import { csvField, rampOf, runLabel, type OverlayCandidate } from "../ui/analog/overlay/runs";
import { click, csv, cursors, dispatch, mountAnalog, until, type Mounted } from "./analog-doc-support";

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; });

/** A corner: three traces scaled by `gain`, on its own time grid of `n` samples over 1 ms. */
const corner = (gain: number, n = 101, names: readonly string[] = ["v(a)", "v(b)", "v(c)"]) =>
  csv(["time", ...names].join(","), Array.from({ length: n }, (_, i) => { const t = (i / (n - 1)) * 1e-3; return [t, ...names.map((_name, k) => gain * (k + 1) * (t / 1e-3))]; }));
const candidate = (name: string, text: string): OverlayCandidate => ({ label: name, src: { text, name, key: name } });
const MAIN = corner(1);
const THREE = [candidate("ss-125C-1.6V.csv", corner(0.8, 51)), candidate("ff--40C-1.95V.csv", corner(1.3, 201))];
const TRACE_COLORS = [FALLBACK_PALETTE.trace1, FALLBACK_PALETTE.trace2, FALLBACK_PALETTE.trace3, FALLBACK_PALETTE.trace4, FALLBACK_PALETTE.trace5, FALLBACK_PALETTE.trace6, FALLBACK_PALETTE.trace7, FALLBACK_PALETTE.trace8];

async function open(candidates: readonly OverlayCandidate[]): Promise<Mounted> {
  const m = await mountAnalog({ source: MAIN, sourceName: "tt-27C-1.8V.csv", overlayCandidates: candidates });
  await dispatch(m, measureActions.setRuns(candidates.map((c) => c.src.key)));
  await until(() => m.host.querySelectorAll('.wave-runs [data-status="loading"]').length === 0);
  await m.frame();
  return m;
}

/** For every line style (run), the trace colours it was stroked in. */
async function strokes(m: Mounted) {
  // Trace strokes only: the grid and the sample markers are one pixel wide.
  const calls = (await m.repaint()).filter((c) => c.op === "stroke" && c.lineWidth !== 1 && TRACE_COLORS.includes(c.strokeStyle));
  const byDash = new Map<string, Set<string>>();
  for (const c of calls) { const key = c.dash.join(" "); byDash.set(key, (byDash.get(key) ?? new Set()).add(c.strokeStyle)); }
  return { calls, byDash };
}
const dashKey = (i: number) => DASHES[i]!.join(" ");
const chip = (m: Mounted, kind: string) => [...m.host.querySelectorAll(`[data-chip="${kind}"]`)].map((e) => e.textContent);

describe("W5b-A2 run overlay", () => {
  it("W5b-A2: Overlay run... picks files; colour by trace above two traces, by run with two or fewer; the line style names the run", async () => {
    const m = (mounted = await mountAnalog({ source: MAIN, sourceName: "tt-27C-1.8V.csv", overlayCandidates: [...THREE, candidate("tt-27C-1.8V.csv", MAIN)] }));
    await dispatch(m, measureActions.picker(true));
    const picker = m.host.querySelector('[role="dialog"].wave-run-picker')!;
    const boxes = [...picker.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    // The open file is the reference run and cannot be chosen again.
    expect(boxes).toHaveLength(2);
    expect(document.activeElement).toBe(boxes[0]);
    expect(picker.textContent).toContain("ss · 125 °C · 1.6 V");
    for (const box of boxes) await click(box);
    await click(picker.querySelector('[data-action="overlay"]')!);
    await until(() => m.host.querySelectorAll('.wave-runs [data-status="ready"]').length === 2);
    await m.frame();
    const chips = [...m.host.querySelectorAll(".wave-run-chip")].map((e) => e.textContent);
    expect(chips).toEqual(["tt-27C-1.8V.csv (reference)", "ss · 125 °C · 1.6 V", "ff · -40 °C · 1.95 V"]);
    // Three traces: the colour keeps the trace, each run has its own line style.
    expect(m.host.querySelector<HTMLSelectElement>(".wave-runs select")!.selectedOptions[0]!.textContent).toBe("Automatic: trace");
    let drawn = await strokes(m);
    for (const i of [0, 1, 2]) expect(drawn.byDash.get(dashKey(i))!.size, `run ${i}`).toBe(3);
    // Two traces: the colour names the run, the style still does.
    await dispatch(m, analogActions.toggle("v(c)", false));
    expect(m.host.querySelector<HTMLSelectElement>(".wave-runs select")!.selectedOptions[0]!.textContent).toBe("Automatic: run");
    drawn = await strokes(m);
    const colours = [0, 1, 2].map((i) => [...drawn.byDash.get(dashKey(i))!]);
    for (const set of colours) expect(set).toHaveLength(1);
    expect(new Set(colours.flat()).size).toBe(3);
    expect([...m.host.querySelectorAll(".wave-runs svg")].map((s) => s.getAttribute("data-dash"))).toEqual(["0", "1", "2"]);
    // Colour by is a choice.
    await dispatch(m, measureActions.colourBy("trace"));
    expect((await strokes(m)).byDash.get(dashKey(1))!.size).toBe(2);
    // A run's chip hides and shows it; no band below seven runs.
    await click(m.host.querySelector('[data-run="ss-125C-1.6V.csv"]')!);
    await m.frame();
    expect(m.host.querySelector('[data-run="ss-125C-1.6V.csv"]')!.getAttribute("aria-pressed")).toBe("false");
    drawn = await strokes(m);
    expect(drawn.byDash.has(dashKey(1))).toBe(false);
    expect(drawn.byDash.has(dashKey(2))).toBe(true);
    expect((await m.repaint()).filter((c) => c.op === "fill" && c.globalAlpha < 0.5)).toHaveLength(0);
  });

  it("W5b-A2: seven or more runs draw thin lines, the min-max band and the worst-case run", async () => {
    const eight = Array.from({ length: 7 }, (_, i) => candidate(`run${i + 1}.csv`, corner(i === 4 ? 2 : 1 + (i + 1) / 100, 80 + i)));
    const m = (mounted = await open(eight.slice(0, 5)));
    expect(chip(m, "worst")).toEqual([]);
    expect((await m.repaint()).filter((c) => c.op === "fill" && c.globalAlpha < 0.5)).toHaveLength(0);
    await dispatch(m, measureActions.setRuns(eight.map((c) => c.src.key)));
    // Only the offered runs can be chosen: offer all seven.
    await m.rerender({ source: MAIN, sourceName: "tt-27C-1.8V.csv", overlayCandidates: eight });
    await dispatch(m, measureActions.setRuns([]));
    await dispatch(m, measureActions.setRuns(eight.map((c) => c.src.key)));
    await until(() => m.host.querySelectorAll('.wave-runs [data-status="ready"]').length === 7);
    await m.frame();
    expect(chip(m, "worst")).toEqual(["Worst case: run5.csv. Largest difference from the reference on v(a)."]);
    const calls = await m.repaint();
    const bands = calls.filter((c) => c.op === "fill" && c.globalAlpha < 0.5 && TRACE_COLORS.includes(c.fillStyle));
    expect(bands).toHaveLength(3);
    const lines = calls.filter((c) => c.op === "stroke" && TRACE_COLORS.includes(c.strokeStyle));
    expect(lines.some((c) => c.lineWidth === 0.75 && c.globalAlpha < 1)).toBe(true);
    const worst = lines.filter((c) => c.lineWidth === 2.5);
    expect(worst).toHaveLength(3);
    expect(worst.every((c) => c.globalAlpha === 1 && c.dash.join(" ") === dashKey(5))).toBe(true);
    // Line styles cycle through the six.
    expect(new Set(lines.map((c) => c.dash.join(" "))).size).toBe(6);
  });

  it("W5b-A2: the readout shows every run's value and the spread; other x axes are refused and a missing trace is listed", async () => {
    const ac = candidate("ac.csv", csv("frequency_hz,mag(v(a))", [[1, 1], [10, 0.5], [100, 0.1]]));
    const short = candidate("two.csv", corner(1.5, 11, ["v(a)", "v(b)"]));
    const m = (mounted = await open([...THREE, ac, short]));
    await cursors(m, 5e-4);
    const table = m.host.querySelector(".wave-run-readout table")!;
    const rows = [...table.querySelectorAll("tbody tr")].map((r) => [...r.querySelectorAll("th, td")].map((c) => c.textContent));
    expect(rows).toEqual([
      ["tt-27C-1.8V.csv (reference)", "500 mV", "1 V", "1.5 V"],
      ["ss · 125 °C · 1.6 V", "400 mV", "800 mV", "1.2 V"],
      ["ff · -40 °C · 1.95 V", "650 mV", "1.3 V", "1.95 V"],
      ["two.csv", "750 mV", "1.5 V", "-"],
      ["Spread (max - min)", "350 mV", "700 mV", "750 mV"],
    ]);
    expect(chip(m, "run-refused")).toEqual(["ac.csv: These runs use different x axes"]);
    expect(chip(m, "run-missing")).toEqual(["two.csv: v(c) is missing"]);
    expect(m.host.querySelector('[data-run="ac.csv"]')!.getAttribute("data-status")).toBe("refused");
  });

  it("W5b-A2: the picker lists 64 runs at most and says 'Showing 64 of {n} runs'", async () => {
    const many = Array.from({ length: 70 }, (_, i) => candidate(`mc${i}.csv`, corner(1, 3)));
    const m = (mounted = await mountAnalog({ source: MAIN, sourceName: "tt.csv", overlayCandidates: many }));
    await dispatch(m, measureActions.picker(true));
    const picker = m.host.querySelector(".wave-run-picker")!;
    expect(picker.textContent).toContain("Showing 64 of 70 runs");
    expect(picker.querySelectorAll('input[type="checkbox"]')).toHaveLength(64);
    await dispatch(m, measureActions.setRuns(many.map((c) => c.src.key)));
    expect(m.store.getState().measure.runs).toHaveLength(64);
  });

  it("W5b-A2: corner names label the runs, ordered corners get a ramp, and the overlay CSV keeps every run's own samples", async () => {
    expect(runLabel(candidate("pvt/ff--40C-1.95V.csv", ""))).toBe("ff · -40 °C · 1.95 V");
    expect(rampOf(["tt--40C-1.8V.csv", "tt-27C-1.8V.csv", "tt-125C-1.8V.csv"])!.map((a) => a.toFixed(3))).toEqual(["0.450", "0.725", "1.000"]);
    expect(rampOf(["tt-27C-1.8V.csv", "ss-125C-1.6V.csv", "ff--40C-1.95V.csv"])).toBeNull();
    expect(csvField("=cmd()")).toBe("'=cmd()");
    expect(csvField("a,\"b\"")).toBe('"a,""b"""');
    const saved: Blob[] = [];
    const original = URL.createObjectURL, revoke = URL.revokeObjectURL, press = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = ((blob: Blob) => { saved.push(blob); return "blob:x"; }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = () => {};
    HTMLAnchorElement.prototype.click = () => {};
    try {
      const m = (mounted = await open(THREE));
      await dispatch(m, measureActions.addExpr({ name: "v(b)-v(a)", expr: "v(b)-v(a)" }), analogActions.toggle("v(c)", false));
      await until(() => m.store.getState().analog.traces.length === 4);
      await click([...m.host.querySelectorAll(".wave-runs button")].find((b) => b.textContent === "Export overlay CSV")!);
      const text = await new Promise<string>((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.readAsText(saved[0]!); });
      const lines = text.trim().split("\n");
      expect(lines[0]).toBe("run,x,trace,value");
      // Three shown traces (the computed one is flagged), 101 + 51 + 201 samples: nothing is resampled.
      expect(lines.length - 1).toBe(3 * (101 + 51 + 201));
      expect(lines.filter((l) => l.startsWith("ss · 125 °C · 1.6 V,") && l.includes(",v(a),"))).toHaveLength(51);
      expect(lines.some((l) => l.includes(",ƒ v(b)-v(a),"))).toBe(true);
      expect(lines).toContain("ff · -40 °C · 1.95 V,0.001,v(a),1.3");
    } finally {
      URL.createObjectURL = original; URL.revokeObjectURL = revoke; HTMLAnchorElement.prototype.click = press;
    }
  });
});
