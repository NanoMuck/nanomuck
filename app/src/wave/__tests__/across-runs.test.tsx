// @vitest-environment jsdom
/** W5b-A3: Measure across runs (MEA-06) equals the same measurement computed directly on each file; Copy and CSV. */
// @ts-ignore Node built-ins have no types in this app's tsconfig; the tests run in Node.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { interpolate } from "../query/analog";
import { buildStatsIndex, responseMetrics, toResponseInput, windowStats } from "../query/measure-analog";
import { analogActions } from "../state/slices/analog";
import { measureActions } from "../state/slices/analog-measure";
import type { OverlayCandidate } from "../ui/analog/overlay/runs";
import { formatSI } from "../view/units";
import { click, csv, cursors, dispatch, mountAnalog, until, type Mounted } from "./analog-doc-support";
import { fft } from "../query/fft";

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; });

// @ts-ignore
const fixture = (name: string): string => readFileSync(`${process.cwd()}/e2e/fixtures/wave/analog/${name}`, "utf8") as string;
const FILES = ["tt-27C-1.8V.csv", "ss-125C-1.6V.csv", "ff--40C-1.95V.csv"];
const LABELS = ["tt · 27 °C · 1.8 V", "ss · 125 °C · 1.6 V", "ff · -40 °C · 1.95 V"];

function columns(text: string): { names: string[]; x: Float64Array; y: Float64Array[] } {
  const [header, ...rows] = text.trim().split(/\r?\n/);
  const cells = rows.map((row) => row.split(",").map(Number));
  const names = header!.split(",").map((n) => n.trim());
  return { names: names.slice(1), x: Float64Array.from(cells, (r) => r[0]!), y: names.slice(1).map((_n, k) => Float64Array.from(cells, (r) => r[k + 1]!)) };
}

const candidate = (name: string, text: string, phase?: string): OverlayCandidate =>
  ({ label: name, src: { text, name, key: name }, ...(phase === undefined ? {} : { phase: { text: phase, name: "phase.csv", key: `${name}/phase.csv` } }) });

const rows = (m: Mounted) => [...m.host.querySelectorAll(".wave-across tbody tr")].map((r) => [...r.querySelectorAll("th, td")].map((c) => c.textContent!));

async function capture(run: (saved: Blob[], copied: string[]) => Promise<void>): Promise<void> {
  const saved: Blob[] = [], copied: string[] = [];
  const original = URL.createObjectURL, revoke = URL.revokeObjectURL, press = HTMLAnchorElement.prototype.click;
  URL.createObjectURL = ((blob: Blob) => { saved.push(blob); return "blob:x"; }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = () => {};
  HTMLAnchorElement.prototype.click = () => {};
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
  try { await run(saved, copied); }
  finally { URL.createObjectURL = original; URL.revokeObjectURL = revoke; HTMLAnchorElement.prototype.click = press; Reflect.deleteProperty(navigator, "clipboard"); }
}
const read = (blob: Blob) => new Promise<string>((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.readAsText(blob); });
const button = (m: Mounted, label: string) => [...m.host.querySelectorAll<HTMLButtonElement>(".wave-across button")].find((b) => b.textContent === label)!;

describe("W5b-A3 measure across runs", () => {
  it("W5b-A3: the table of the three corner files holds the values computed directly on each file; Copy and CSV", async () => {
    await capture(async (saved, copied) => {
      const texts = FILES.map(fixture);
      const parsed = texts.map(columns);
      const m = (mounted = await mountAnalog({ source: texts[0]!, sourceName: FILES[0]!, overlayCandidates: [candidate(FILES[1]!, texts[1]!), candidate(FILES[2]!, texts[2]!)] }));
      await dispatch(m, measureActions.setRuns(FILES.slice(1)));
      await until(() => m.host.querySelectorAll('.wave-runs [data-status="ready"]').length === 2);
      const name = m.store.getState().analog.selected!;
      const x = parsed[0]!.x;
      const from = x[0]! + (x[x.length - 1]! - x[0]!) * 0.25, to = x[0]! + (x[x.length - 1]! - x[0]!) * 0.75;
      await cursors(m, from, to);
      await dispatch(m, measureActions.across(true), measureActions.acrossKind("mean", true));
      expect(m.host.querySelector(".wave-across strong")!.textContent).toBe(`Across runs: ${name}`);
      expect([...m.host.querySelectorAll(".wave-across thead th")].map((c) => c.textContent)).toEqual(["Run", "Value at A", "Minimum", "Maximum", "Mean"]);
      const direct = parsed.map((file) => {
        const y = file.y[file.names.indexOf(name)]!;
        const s = windowStats(buildStatsIndex(file.x, y), from, to)!;
        return [interpolate(file.x, y, from), s.min, s.max, s.mean];
      });
      const expected = direct.map((values, i) => [LABELS[i]!, ...values.map((v) => formatSI(v, "V", 4))]);
      expect(rows(m)).toEqual(expected);
      // The runs differ, so the table is not one file three times.
      expect(new Set(direct.map((v) => v[2])).size).toBe(3);
      await click(button(m, "Copy"));
      await until(() => copied.length === 1);
      expect(copied[0]!.split("\n").map((line) => line.split("\t"))).toEqual([["Run", "Value at A", "Minimum", "Maximum", "Mean"], ...expected]);
      await click(button(m, "CSV"));
      const lines = (await read(saved[0]!)).trim().split("\n");
      expect(lines[0]).toBe("Run,Value at A (V),Minimum (V),Maximum (V),Mean (V)");
      expect(lines.slice(1)).toEqual(direct.map((values, i) => [LABELS[i]!, ...values.map(String)].join(",")));
    });
  });

  it("W5b-A3: bandwidth, unity-gain frequency, gain and phase margin of every AC run equal the direct computation", async () => {
    const f = Float64Array.from({ length: 281 }, (_, i) => Math.pow(10, i / 40));
    const make = (a0: number, p1: number) => {
      const mag = Float64Array.from(f, (v) => a0 / (Math.hypot(1, v / p1) * Math.hypot(1, v / 1e6)));
      const phase = Float64Array.from(f, (v) => -((Math.atan(v / p1) + Math.atan(v / 1e6)) * 180) / Math.PI);
      return { mag, phase, text: csv("frequency_hz,mag(v(out))", [...f].map((v, i) => [v, mag[i]!])), phaseText: csv("frequency_hz,phase_deg(v(out))", [...f].map((v, i) => [v, phase[i]!])) };
    };
    const runs = [make(1000, 1e3), make(500, 2e3), make(0.5, 1e3)];
    const m = (mounted = await mountAnalog({
      source: runs[0]!.text, sourceName: "ac.csv", companions: [{ name: "phase.csv", source: runs[0]!.phaseText }],
      overlayCandidates: [candidate("b.csv", runs[1]!.text, runs[1]!.phaseText), candidate("c.csv", runs[2]!.text, runs[2]!.phaseText)],
    }, { wait: false }));
    await until(() => m.store.getState().analog.traces.length === 2);
    await dispatch(m, measureActions.setRuns(["b.csv", "c.csv"]), analogActions.select("mag(v(out))"));
    await until(() => m.host.querySelectorAll('.wave-runs [data-status="ready"]').length === 2);
    await cursors(m, 1000);
    await dispatch(m, measureActions.across(true));
    for (const kind of ["atCursor", "min", "max"] as const) await dispatch(m, measureActions.acrossKind(kind, false));
    for (const kind of ["gainAt", "bandwidth", "unity", "phaseMargin"] as const) await dispatch(m, measureActions.acrossKind(kind, true));
    const expected = runs.map((run, i) => {
      const r = responseMetrics(toResponseInput(f, { role: "mag", y: run.mag }, { y: run.phase }), { at: 1000 });
      if (!r.ok) throw new Error("no response");
      const missing = "Not reached in this sweep";
      return [
        i === 0 ? "ac.csv" : i === 1 ? "b.csv" : "c.csv", `${r.gainAt!.toFixed(2)} dB`, r.bandwidth.ok ? formatSI(r.bandwidth.value, "Hz", 4) : missing,
        r.unityGain.ok ? formatSI(r.unityGain.value, "Hz", 4) : missing, r.phase!.phaseMargin.ok ? `${r.phase!.phaseMargin.value.toFixed(1)}°` : missing,
      ];
    });
    expect(rows(m)).toEqual(expected);
    // The third run never reaches 0 dB: it says so and invents nothing.
    expect(rows(m)[2]!.slice(3)).toEqual(["Not reached in this sweep", "Not reached in this sweep"]);
  });

  it("W5b-A3: the FFT lane prints the resolution, the fundamental and the THD of a sine with a 5 % third harmonic", async () => {
    expect(typeof fft).toBe("function");
    const t = Array.from({ length: 2001 }, (_, i) => i * 5e-6 + (i % 2) * 1e-6);
    const m = (mounted = await mountAnalog({ source: csv("time,v(a)", t.map((s) => [s, Math.sin(2 * Math.PI * 1000 * s) + 0.05 * Math.sin(2 * Math.PI * 3000 * s)])), sourceName: "s.csv" }));
    await cursors(m, 0, 1e-2);
    await dispatch(m, measureActions.fft({ trace: "v(a)", window: "hann" }));
    const text = (id: string) => m.host.querySelector(`.wave-fft [data-reading="${id}"]`)!.textContent!;
    expect(text("resolution")).toContain("Resolution 1/T: 100 Hz");
    expect(parseFloat(text("fundamental").replace("Fundamental ", ""))).toBeCloseTo(1, 1);
    expect(text("fundamental")).toContain("kHz");
    expect(Math.abs(parseFloat(text("thd").replace("THD ", "")) - 5)).toBeLessThan(0.5);
    expect(m.host.querySelector(".wave-fft svg")!.getAttribute("aria-label")).toContain("Spectrum of v(a)");
    expect(m.host.querySelector(".wave-fft polyline")!.getAttribute("points")!.split(" ").length).toBeGreaterThan(100);
  });
});
