/**
 * Run and corner overlay (AXS-09; docs/WAVEFORM_V2.md 3.2): labels from corner file names, which runs fit the main run, how
 * colour and line style name a run, the band and the worst-case run from seven runs on, what the plot draws, and the long-form
 * CSV (`run,x,trace,value`, every sample as the file holds it). Pure; the loading is useRuns.ts.
 */
import { cornerFromName, cornerLabel, type Corner } from "../../../model/analog";
import type { AnalogModel, WaveInput } from "../../../model/types";
import { indexRange, interpolate } from "../../../query/analog";
import type { AnalogTraceDraw } from "../../../render/contract";
import type { ColourBy } from "../../../state/slices/analog-measure";
import { S, fill } from "../../strings";
import { GUTTER, coordinate, plotWidth, yOf, type FrameView, type LaneBox, type PlotData, type PlotExtension, type PlotTrace } from "../plot";

/** A run the host offers (`overlayCandidates`); `phase` is the phase file of an AC run. */
export interface OverlayCandidate {
  label: string;
  src: WaveInput;
  phase?: WaveInput;
  /** Set for a file of another run: its label names that run, and a corner in the file name does not replace it. */
  other?: true;
  /** The newest run of the other side: the drawing of this circuit, or the circuit of this drawing. */
  counterpart?: true;
}

/** From this many runs on screen (the main one included) lines turn thin and translucent, with a band and a worst case. */
export const BAND_FROM = 7;
const PALETTE = 8;
const DASHES = 6;
/** The most main-run samples the worst-case search reads per run. */
const WORST_SAMPLES = 4000;

export const candidateKey = (candidate: OverlayCandidate): string => candidate.src.key;

const stem = (name: string): string => name.replace(/^.*[\\/]/, "").replace(/\.csv$/i, "");

export const cornerOf = (name: string): Corner | null => cornerFromName(stem(name));

/** `ff · -40 °C · 1.95 V` for a corner file name, else the file name. */
export function runLabel(candidate: OverlayCandidate): string {
  const corner = candidate.other ? null : cornerOf(candidate.src.name);
  return corner ? cornerLabel(corner) : candidate.label || candidate.src.name;
}

/** Why a run cannot share the plot of the main run, or null. */
export function refusal(main: AnalogModel, run: AnalogModel): string | null {
  const kind = (m: AnalogModel) => m.analysis ?? "other";
  return main.xAxis.unit !== run.xAxis.unit || kind(main) !== kind(run) ? S.overlay.otherAxis : null;
}

/** The run with the main run's spelling of its traces: to SPICE v(OUT) and v(out) are one signal. */
export function spelled(run: AnalogModel, main: AnalogModel): AnalogModel {
  const own = new Set(run.traces.map((t) => t.name)), wanted = new Map(main.traces.map((t) => [t.name.toLowerCase(), t.name]));
  const name = (of: string) => { const other = wanted.get(of.toLowerCase()); return other === undefined || own.has(other) ? of : other; };
  return run.traces.some((t) => name(t.name) !== t.name) ? { ...run, traces: run.traces.map((t) => ({ ...t, name: name(t.name) })) } : run;
}

export interface ShownRun {
  key: string;
  label: string;
  name: string;
  data: PlotData;
  /** Position in the chosen list, from 1; the main run is 0. It fixes the line style. */
  index: number;
}

export interface RunStyle { color: number | null; dash: number; alpha: number; width: number }

export const effectiveColourBy = (by: ColourBy, shownTraces: number): "run" | "trace" => (by !== "auto" ? by : shownTraces <= 2 ? "run" : "trace");

/** Corners that differ in one ordered parameter only (temperature or voltage) get a ramp from faint to full, in that order. */
export function rampOf(names: readonly string[]): number[] | null {
  const corners = names.map(cornerOf);
  if (corners.length < 3 || corners.some((c) => c === null)) return null;
  const all = corners as Corner[];
  const varies = (pick: (c: Corner) => unknown) => new Set(all.map(pick)).size > 1;
  const temp = varies((c) => c.tempC), volt = varies((c) => c.volt);
  if (varies((c) => c.process) || temp === volt) return null;
  const values = all.map((c) => (temp ? c.tempC : c.volt));
  const order = [...new Set(values)].sort((a, b) => a - b);
  return values.map((v) => 0.45 + (0.55 * order.indexOf(v)) / Math.max(1, order.length - 1));
}

/** The largest difference from the main run over [from, to], per run; the run with the largest of those is the worst case. */
export function worstRun(main: PlotData, runs: readonly ShownRun[], trace: string, from: number, to: number): { key: string; label: string; difference: number } | null {
  const reference = main.trace(trace);
  if (!reference) return null;
  const [lo, hi] = indexRange(main.x, from, to, main.descending);
  const step = Math.max(1, Math.floor((hi - lo) / WORST_SAMPLES));
  let worst: { key: string; label: string; difference: number } | null = null;
  for (const run of runs) {
    const y = run.data.trace(trace)?.y;
    if (!y) continue;
    let most = -1;
    for (let i = lo; i < hi; i += step) {
      const d = Math.abs(interpolate(run.data.x, y, main.x[i]!, { descending: run.data.descending }) - reference.y[i]!);
      if (d > most) most = d;
    }
    if (most >= 0 && (worst === null || most > worst.difference)) worst = { key: run.key, label: run.label, difference: most };
  }
  return worst;
}

export interface OverlayDrawing {
  main: { name: string; data: PlotData };
  runs: readonly ShownRun[];
  colourBy: "run" | "trace";
  worst: string | null;
}

/** The style of run `run` (null: the main run). */
export function runStyle(drawing: OverlayDrawing, run: ShownRun | null): RunStyle {
  const dense = drawing.runs.length + 1 >= BAND_FROM;
  const index = run?.index ?? 0;
  const ramp = drawing.colourBy === "run" ? rampOf([drawing.main.name, ...drawing.runs.map((r) => r.name)]) : null;
  const at = run ? drawing.runs.indexOf(run) + 1 : 0;
  const worst = run !== null && dense && drawing.worst === run.key;
  return {
    color: drawing.colourBy === "run" ? (ramp ? 1 : (index % PALETTE) + 1) : null,
    dash: index % DASHES,
    alpha: run === null || worst ? 1 : ramp ? ramp[at]! : dense ? 0.55 : 1,
    width: worst ? 2.5 : run !== null && dense ? 0.75 : 1.25,
  };
}

interface Columns { env: ReturnType<PlotData["envelope"]> | null; from: number; to: number; xc: Float64Array; d: Float64Array }

function columnsOf(data: PlotData, box: LaneBox, trace: string, view: FrameView, key: string): Columns {
  const xc = data.xCoords(view.xScale);
  const d = data.values(trace, box.scale);
  const [from, to] = indexRange(xc, view.a, view.b, data.descending);
  const env = to - from > 2 * view.columns ? data.envelope(xc, d, view.a, view.b, view.columns, to - from, key) : null;
  return { env, from, to, xc, d };
}

/** What the plot adds for the overlay: the runs under the main traces, the band behind them, the main run restyled. */
export function overlayExtension(drawing: OverlayDrawing): PlotExtension {
  const runsWith = (trace: string) => drawing.runs.filter((run) => run.data.trace(trace));
  const dense = drawing.runs.length + 1 >= BAND_FROM;
  return {
    range(box, view, seen) {
      for (const trace of box.traces) for (const run of runsWith(trace.name)) {
        const c = columnsOf(run.data, box, trace.name, view, `${box.id}|${trace.name}`);
        if (c.env) { for (let k = 0; k < view.columns; k++) if (c.env.count[k]! > 0) { seen(c.env.min[k]!); seen(c.env.max[k]!); } }
        else for (let i = c.from; i < c.to; i++) seen(c.d[i]!);
      }
    },
    under(box, view, at) {
      const out: AnalogTraceDraw[] = [];
      const pw = plotWidth(view.width), step = pw / view.columns;
      const px = (x: number) => GUTTER + ((x - view.a) / (view.b - view.a)) * pw;
      for (const trace of box.traces) {
        const present = runsWith(trace.name);
        const lo = new Float64Array(dense ? view.columns : 0).fill(Infinity), hi = new Float64Array(lo.length).fill(-Infinity);
        const widen = (data: PlotData, key: string) => {
          const c = columnsOf(data, box, trace.name, view, key);
          for (let k = 0; k < lo.length; k++) {
            let min = NaN, max = NaN;
            if (c.env && c.env.count[k]! > 0) { min = c.env.min[k]!; max = c.env.max[k]!; }
            else min = max = interpolate(c.xc, c.d, view.a + ((k + 0.5) / view.columns) * (view.b - view.a), { descending: data.descending });
            if (min < lo[k]!) lo[k] = min;
            if (max > hi[k]!) hi[k] = max;
          }
        };
        const lines: AnalogTraceDraw[] = [];
        for (const run of present) {
          const c = columnsOf(run.data, box, trace.name, view, `${box.id}|${trace.name}`);
          const points: number[] = [];
          if (c.env) for (let k = 0; k < view.columns; k++) { if (c.env.count[k]! > 0) points.push(GUTTER + (k + 0.5) * step, yOf(at, c.env.min[k]!), yOf(at, c.env.max[k]!)); }
          else for (let i = Math.max(0, c.from - 1), last = Math.min(c.xc.length, c.to + 1); i < last; i++) { if (c.xc[i]! !== -Infinity) points.push(px(c.xc[i]!), yOf(at, c.d[i]!)); }
          const style = runStyle(drawing, run);
          lines.push({ points, line: !c.env, color: style.color ?? trace.color, dash: style.dash, marker: -1, alpha: style.alpha, width: style.width });
          if (dense) widen(run.data, `${box.id}|${trace.name}|band`);
        }
        if (dense && present.length > 0) {
          widen(drawing.main.data, `${box.id}|${trace.name}|band`);
          const band: number[] = [];
          for (let k = 0; k < lo.length; k++) if (lo[k]! <= hi[k]!) band.push(GUTTER + (k + 0.5) * step, yOf(at, lo[k]!), yOf(at, hi[k]!));
          out.push({ points: band, line: false, fill: true, color: trace.color, dash: 0, marker: -1, alpha: 0.18 });
        }
        // The worst case is drawn last of the runs, over the others.
        const worst = present.findIndex((run) => run.key === drawing.worst);
        if (dense && worst >= 0) lines.push(...lines.splice(worst, 1));
        out.push(...lines);
      }
      return out;
    },
    style(trace: PlotTrace, draw: AnalogTraceDraw): AnalogTraceDraw {
      const style = runStyle(drawing, null);
      return { ...draw, color: style.color ?? trace.color, dash: style.dash };
    },
  };
}

/** Both extensions, in order: the measurement lines go over the overlaid runs. */
export function combineExtensions(first: PlotExtension | undefined, second: PlotExtension | undefined): PlotExtension | undefined {
  if (!first || !second) return first ?? second;
  return {
    range: (box, view, seen) => { first.range?.(box, view, seen); second.range?.(box, view, seen); },
    under: (box, view, at) => [...(first.under?.(box, view, at) ?? []), ...(second.under?.(box, view, at) ?? [])],
    style: (trace, draw) => { const once = first.style?.(trace, draw) ?? draw; return second.style?.(trace, once) ?? once; },
    over: (box, view, at) => [...(first.over?.(box, view, at) ?? []), ...(second.over?.(box, view, at) ?? [])],
  };
}

/** `coordinate` of the x axis, for readers of a run at a cursor. */
export const atCursor = (run: PlotData, trace: string, x: number, scale: "lin" | "log"): number => {
  const y = run.trace(trace)?.y;
  return y ? interpolate(run.xCoords(scale), y, coordinate(scale, x), { descending: run.descending }) : NaN;
};

/** A CSV field: quoted when it must be; a name a spreadsheet would run as a formula is prefixed with an apostrophe. */
export function csvField(text: string): string {
  const safe = /^[=+\-@\t\r]/.test(text) && !Number.isFinite(Number(text)) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export interface ExportRun { label: string; model: AnalogModel }

/** `run,x,trace,value`, one line per sample of each run's own grid; computed traces are flagged with the f mark. */
export function overlayCsv(runs: readonly ExportRun[], traces: readonly string[]): string {
  const lines = ["run,x,trace,value"];
  for (const run of runs) for (const name of traces) {
    const trace = run.model.traces.find((t) => t.name === name);
    if (!trace) continue;
    const head = csvField(run.label), label = csvField(trace.role === "derived" ? fill(S.overlay.computedName, { name }) : name);
    for (let i = 0; i < run.model.x.length; i++) {
      const v = trace.y[i]!;
      lines.push(`${head},${run.model.x[i]},${label},${Number.isFinite(v) ? v : ""}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

/** Hands a text to the person as a file. */
export function saveText(name: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
