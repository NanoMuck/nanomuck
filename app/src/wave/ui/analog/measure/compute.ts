/**
 * The measurements of the analog viewer (MEA-01 to MEA-06; docs/WAVEFORM_V2.md 3.2) as the panel prints them: every number
 * with the levels and thresholds it was taken at, the guide lines the plot draws, and "not reached" where the data does not
 * hold the answer. Pure: the arithmetic is query/measure-analog.ts, this module words it.
 */
import type { AnalogModel, AnalogTrace } from "../../../model/types";
import { interpolate } from "../../../query/analog";
import {
  buildStatsIndex, crossings, defaultLevel, delay, edgeMetrics, pulseMetrics, responseMetrics, shownValues, toResponseInput, windowStats,
  type Crossing, type Fail, type Reading as Reached, type ResponseMetrics, type StatsIndex,
} from "../../../query/measure-analog";
import { kindFits, type AcrossKind, type LoopSign, type MeasureKind, type MeasureParams } from "../../../state/slices/analog-measure";
import { shownTraces, type AnalogSliceState } from "../../../state/slices/analog";
import { formatSI } from "../../../view/units";
import { S, fill } from "../../strings";
import type { PlotData } from "../plot";

const M = S.measure;
/** How many crossings the panel lists; N and Shift+N reach all of them. */
export const LISTED_CROSSINGS = 50;

export interface Reading { id: string; label: string; value: string; note: string; ok: boolean }
/** A horizontal level drawn on the lane of `trace`, in the trace's own unit. */
export interface Guide { trace: string; value: number; label: string }

export interface Measurement {
  kind: MeasureKind;
  trace: string | null;
  span: string;
  definitions: string[];
  readings: Reading[];
  guides: Guide[];
  stats?: { headers: string[]; rows: { trace: string; cells: string[] }[] };
  crossings?: Crossing[];
  /** The DC phase used for the margins, and the one the rule chose. */
  phi0?: { used: number; auto: number };
}

export interface Span { from: number; to: number; text: string }

/** The span between the cursors, or the visible window with fewer than two (MEA-02). */
export function measureSpan(state: AnalogSliceState): Span {
  const { a, b } = state.cursors;
  const x = (v: number) => formatSI(v, state.xUnit, 6);
  if (a !== null && b !== null && a !== b) {
    const from = Math.min(a, b), to = Math.max(a, b);
    return { from, to, text: fill(M.spanCursors, { a: x(from), b: x(to) }) };
  }
  const view = state.zoom.present.x;
  return { from: view.from, to: view.to, text: fill(M.spanWindow, { a: x(view.from), b: x(view.to) }) };
}

const SUFFIX: Readonly<Record<string, number>> = { f: 1e-15, p: 1e-12, n: 1e-9, u: 1e-6, "µ": 1e-6, m: 1e-3, "": 1, k: 1e3, K: 1e3, M: 1e6, meg: 1e6, G: 1e9 };

/** A typed level with an optional SI prefix (`1.5m`, `-2`, `3.3k`); null when it is not a finite number. */
export function parseLevel(text: string): number | null {
  const found = /^\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*(meg|[fpnuµmkKMG])?\s*$/.exec(text);
  if (!found) return null;
  const value = Number(found[1]) * SUFFIX[found[2] ?? ""]!;
  return Number.isFinite(value) ? value : null;
}

const num = (value: number, unit: string) => formatSI(value, unit, 4);
const percent = (fraction: number) => `${(fraction * 100).toFixed(1)} %`;
const dB = (value: number) => `${value.toFixed(2)} dB`;
const degrees = (value: number) => `${value.toFixed(1)}°`;
const hertz = (value: number) => formatSI(value, "Hz", 4);
const reason = (fail: Fail): string => M.reasons[fail.reason];

const row = (id: string, label: string, value: string | null, note = "", why: string = M.reasons["level-not-reached"]): Reading =>
  ({ id, label, value: value ?? why, note, ok: value !== null });

const indexes = new WeakMap<Float64Array, { x: Float64Array; index: StatsIndex }>();
function statsIndex(x: Float64Array, y: Float64Array): StatsIndex {
  const kept = indexes.get(y);
  if (kept && kept.x === x) return kept.index;
  const index = buildStatsIndex(x, y);
  indexes.set(y, { x, index });
  return index;
}

function windowMeasure(data: PlotData, state: AnalogSliceState, span: Span, out: Measurement): void {
  const xUnit = state.xUnit;
  out.definitions.push(M.windowDefinition);
  const headers = [M.metrics.min, M.metrics.max, M.metrics.pp, M.metrics.mean, M.metrics.rms, M.metrics.integral, M.metrics.atMin, M.metrics.atMax];
  const rows = shownTraces(state).flatMap((info) => {
    const trace = data.trace(info.name);
    if (!trace) return [];
    const s = windowStats(statsIndex(data.x, trace.y), span.from, span.to);
    if (!s) return [{ trace: info.name, cells: headers.map((): string => M.reasons["no-data"]) }];
    const unit = trace.unit;
    // The integral takes its SI prefix on the product unit (4.388 µV·s); dB, degrees and unitless traces keep the number.
    const product = `${unit}·${xUnit === "" ? "x" : xUnit}`;
    const area = unit === "" ? num(s.integral, "") : /^(dB|deg|°)/.test(unit) ? `${num(s.integral, "")} ${product}` : num(s.integral, product);
    return [{ trace: info.name, cells: [num(s.min, unit), num(s.max, unit), num(s.peakToPeak, unit), num(s.mean, unit), num(s.rms, unit), area, formatSI(s.tMin, xUnit, 6), formatSI(s.tMax, xUnit, 6)] }];
  });
  out.stats = { headers, rows };
}

/** The crossings of the panel's level (typed, or 50 % between base and top) and the level with its note. */
export function crossingsOf(data: PlotData, name: string, span: Span, params: MeasureParams): { level: number | null; note: string; list: Crossing[]; why: string } {
  const trace = data.trace(name);
  if (!trace) return { level: null, note: "", list: [], why: M.reasons["no-data"] };
  let level = params.level;
  let note: string = M.levelTyped;
  if (level === null) {
    const found = defaultLevel(data.x, trace.y, span.from, span.to);
    if (!found) return { level: null, note: "", list: [], why: M.reasons["no-data"] };
    level = found.level;
    note = found.method === "tail" ? M.levelTail : found.method === "histogram" ? M.levelHistogram : M.levelRange;
  }
  const hits = crossings(data.x, trace.y, level, { edge: params.edge, from: span.from, to: span.to });
  const list = hits.ok ? hits.crossings : [];
  return { level, note: fill(note, { value: num(level, trace.unit) }), list, why: hits.ok ? M.reasons["level-not-reached"] : reason(hits) };
}

function crossingsMeasure(data: PlotData, span: Span, params: MeasureParams, out: Measurement): void {
  const name = out.trace!;
  const found = crossingsOf(data, name, span, params);
  out.definitions.push(M.crossingDefinition, M.stepHint);
  out.readings.push(row("level", M.level, found.level === null ? null : num(found.level, data.trace(name)!.unit), found.note, found.why));
  out.readings.push(row("count", M.count, found.list.length > 0 ? String(found.list.length) : null, found.note, found.why));
  out.crossings = found.list;
  if (found.level !== null) out.guides.push({ trace: name, value: found.level, label: M.guideLevel });
}

function edgeMeasure(data: PlotData, state: AnalogSliceState, span: Span, params: MeasureParams, out: Measurement): void {
  const name = out.trace!, trace = data.trace(name)!, unit = trace.unit, xUnit = state.xUnit;
  const [low, high] = params.thresholds === "20-80" ? [0.2, 0.8] : [0.1, 0.9];
  out.definitions.push(params.method === "histogram" ? M.histogramDefinition : fill(M.edgeDefinition, { pct: params.settle }));
  const m = edgeMetrics(data.x, trace.y, { from: span.from, to: span.to, method: params.method, low, high, settlePercent: params.settle });
  const labels: [string, string][] = [["base", M.base], ["top", M.top], ["amplitude", M.amplitude], ["rise", M.rise], ["overshoot", M.overshoot], ["undershoot", M.undershoot], ["settling", M.settling], ["slew", M.slew]];
  if (!m.ok) {
    // No number is printed without its levels: every reading says why.
    const asked = fill(M.noteAsked, { low: low * 100, high: high * 100, pct: params.settle });
    const note = m.reason === "no-settled-level" ? `${asked}. ${fill(M.noteUnsettled, { pct: params.settle })}` : asked;
    out.readings.push(...labels.map(([id, label]) => row(id, label, null, note, reason(m))));
    return;
  }
  const base = num(m.base, unit), top = num(m.top, unit), amp = num(Math.abs(m.amplitude), unit);
  const levelsNote = fill(M.noteTransition, { low: low * 100, lowValue: num(m.lowLevel, unit), high: high * 100, highValue: num(m.highLevel, unit), base, top });
  const falling = m.direction < 0;
  const time = falling ? m.fallTime : m.riseTime;
  out.readings.push(
    row("base", M.base, base, params.method === "histogram" ? M.noteHistogram : M.noteBase),
    row("top", M.top, top, params.method === "histogram" ? M.noteHistogram : M.noteTop),
    row("amplitude", M.amplitude, amp, fill(M.noteAmplitude, { base, top })),
    row("rise", falling ? M.fall : M.rise, time === null ? null : formatSI(time, xUnit, 4), levelsNote),
    row("overshoot", M.overshoot, percent(m.overshoot), fill(M.noteOvershoot, { top, amp })),
    row("undershoot", M.undershoot, percent(m.undershoot), fill(M.noteUndershoot, { base, amp })),
    row("settling", M.settling, m.settling === null ? null : formatSI(m.settling, xUnit, 4), fill(M.noteSettling, { top, pct: params.settle, amp }), M.notSettled),
    row("slew", M.slew, m.slew === null ? null : `${num(m.slew.max, "")} ${unit}/${xUnit === "" ? "x" : xUnit}`, m.slew === null ? "" : fill(M.noteAt, { x: formatSI(m.slew.at, xUnit, 6) })),
  );
  out.guides.push(
    { trace: name, value: m.base, label: M.guideBase }, { trace: name, value: m.top, label: M.guideTop },
    { trace: name, value: m.lowLevel, label: fill(M.guidePercent, { n: low * 100 }) }, { trace: name, value: m.highLevel, label: fill(M.guidePercent, { n: high * 100 }) },
  );
}

function pulseMeasure(data: PlotData, state: AnalogSliceState, span: Span, params: MeasureParams, out: Measurement): void {
  const name = out.trace!, trace = data.trace(name)!, xUnit = state.xUnit;
  out.definitions.push(M.pulseDefinition);
  const m = pulseMetrics(data.x, trace.y, { from: span.from, to: span.to, ...(params.level === null ? {} : { level: params.level }) });
  if (!m.ok) {
    out.readings.push(...([["period", M.period], ["frequency", M.frequency], ["duty", M.duty], ["width", M.width]] as const).map(([id, label]) => row(id, label, null, "", reason(m))));
    return;
  }
  const how = m.levelMethod === "typed" ? M.levelTyped : m.levelMethod === "tail" ? M.levelTail : m.levelMethod === "histogram" ? M.levelHistogram : M.levelRange;
  const note = fill(how, { value: num(m.level, trace.unit) });
  out.readings.push(
    row("period", M.period, m.period === null ? null : formatSI(m.period, xUnit, 4), note),
    row("frequency", M.frequency, m.frequency === null ? null : formatSI(m.frequency, xUnit === "s" ? "Hz" : "", 4), note),
    row("duty", M.duty, m.duty === null ? null : percent(m.duty), note),
    row("width", M.width, m.pulseWidth === null ? null : formatSI(m.pulseWidth, xUnit, 4), note),
    row("cycles", M.cycles, String(m.cycles), note),
  );
  out.guides.push({ trace: name, value: m.level, label: M.guideLevel });
}

/** The second trace of a delay: the chosen one, else the first other shown trace. */
export function otherTrace(state: AnalogSliceState, selected: string | null, wanted: string | null): string | null {
  if (wanted !== null && wanted !== selected && state.traces.some((t) => t.name === wanted)) return wanted;
  return shownTraces(state).map((t) => t.name).find((name) => name !== selected) ?? null;
}

function delayMeasure(data: PlotData, state: AnalogSliceState, span: Span, params: MeasureParams, out: Measurement): void {
  const name = out.trace!, second = otherTrace(state, name, params.other);
  out.definitions.push(M.delayDefinition);
  const a = data.trace(name)!, b = second === null ? undefined : data.trace(second);
  if (!b) { out.readings.push(row("delay", M.delay, null, "", M.needOther)); return; }
  const label = fill(M.delayTo, { name: b.name });
  const m = delay(data.x, a.y, data.x, b.y, { from: span.from, to: span.to });
  if (!m.ok) { out.readings.push(row("delay", label, null, M.delayDefinition, reason(m))); return; }
  const at = (x: number) => formatSI(x, state.xUnit, 6);
  const note = fill(M.noteDelay, { a: a.name, la: num(m.levelA, a.unit), ta: at(m.tA), b: b.name, lb: num(m.levelB, b.unit), tb: at(m.tB) });
  out.readings.push(row("delay", label, formatSI(m.delay, state.xUnit, 4), note));
  out.guides.push({ trace: a.name, value: m.levelA, label: M.guideHalf }, { trace: b.name, value: m.levelB, label: M.guideHalf });
}

export const isGain = (trace: AnalogTrace): boolean => trace.role === "mag" || trace.role === "db" || (trace.role === "derived" && trace.unit.startsWith("dB"));
/** The inside of `f(...)` when the whole name is that one call (`mag(v(out))`, not `mag(a)/mag(b)`); null otherwise. */
function unwrapped(name: string): string | null {
  const call = /^(?:mag|db|phase|phase_deg|ph)\(/i.exec(name);
  if (!call || !name.endsWith(")")) return null;
  let depth = 0;
  for (let i = call[0].length - 1; i < name.length; i++) {
    if (name[i] === "(") depth++;
    else if (name[i] === ")" && --depth === 0) return i === name.length - 1 ? name.slice(call[0].length, -1) : null;
  }
  return null;
}

/** The signal a trace name is about: `db(mag(v(out)))` and `phase_deg(v(out))` are both about `v(out)`. */
function signalOf(name: string): string {
  let signal = name.trim();
  for (let next = unwrapped(signal); next !== null; next = unwrapped(signal)) signal = next.trim();
  return signal.toLowerCase();
}

/** The gain trace a response reading uses (the selected one, else the first) and the phase that belongs to it. */
export function responseTraces(model: AnalogModel, selected: string | null): { gain: AnalogTrace | null; phase: AnalogTrace | null } {
  const chosen = model.traces.find((t) => t.name === selected);
  const own = chosen?.role === "phase" ? model.traces.find((t) => isGain(t) && signalOf(t.name) === signalOf(chosen.name)) : undefined;
  const gain = (chosen && isGain(chosen) ? chosen : own) ?? model.traces.find(isGain) ?? null;
  if (!gain) return { gain: null, phase: null };
  const phases = model.traces.filter((t) => t.role === "phase");
  const key = signalOf(gain.name);
  // Another signal's phase would give a wrong margin. A file with one phase and the gain of one signal has only that pair.
  const single = phases.length === 1 && new Set(model.traces.filter((t) => t.role === "mag" || t.role === "db").map((t) => signalOf(t.name))).size <= 1;
  return { gain, phase: phases.find((t) => signalOf(t.name) === key) ?? (single ? phases[0]! : null) };
}

/** Why there is no margin: the data has no phase at all, or none that belongs to this gain. */
const noPhase = (model: AnalogModel, gain: AnalogTrace): string => (model.traces.some((t) => t.role === "phase") ? fill(M.noPhaseFor, { name: gain.name }) : M.noPhase);

function respond(model: AnalogModel, selected: string | null, at: number | null, loop: LoopSign): { metrics: ResponseMetrics; gain: AnalogTrace; phase: AnalogTrace | null } | { why: string } {
  const { gain, phase } = responseTraces(model, selected);
  if (!gain || model.xAxis.unit !== "Hz") return { why: M.noGain };
  const input = toResponseInput(model.x, { role: gain.role === "mag" ? "mag" : "db", y: gain.y }, phase ?? undefined);
  const metrics = responseMetrics(input, { loop, ...(at === null ? {} : { at }) });
  return metrics.ok ? { metrics, gain, phase } : { why: reason(metrics) };
}

const reached = (r: Reached<number>, format: (v: number) => string): string | null => (r.ok ? format(r.value) : null);

function responseMeasure(model: AnalogModel, state: AnalogSliceState, params: MeasureParams, out: Measurement): void {
  const at = state.cursors.a;
  const found = respond(model, out.trace, at, params.loop);
  out.definitions.push(M.responseDefinition);
  out.span = M.spanSweep;
  if ("why" in found) { out.readings.push(row("dc", M.dcGain, null, "", found.why)); return; }
  const { metrics: m, gain, phase } = found;
  const missing: string = M.reasons["not-reached"];
  const add = (id: string, label: string, value: string | null, note: string) => out.readings.push(row(id, label, value, note, missing));
  add("dc", M.dcGain, dB(m.dcGainDb), fill(M.noteDc, { f: hertz(model.x[0]!), name: gain.name }));
  if (at !== null) add("gain", fill(M.gainAt, { f: hertz(at) }), m.gainAt === null ? null : dB(m.gainAt), fill(M.noteGainAt, { name: gain.name }));
  add("bandwidth", M.bandwidth, reached(m.bandwidth, hertz), fill(M.noteBandwidth, { dc: dB(m.dcGainDb) }));
  add("unity", M.unity, reached(m.unityGain, hertz), M.noteUnity);
  add("crossings", M.zeroDb, m.zeroDb.length === 0 ? null : m.zeroDb.map((c) => `${hertz(c.freq)} ${c.falling ? M.falling : M.rising}`).join(", "), M.noteZeroDb);
  add("peak", m.peak.refined ? M.peak : M.sampledPeak, `${dB(m.peak.gainDb)} · ${hertz(m.peak.freq)}`, m.peak.refined ? M.notePeak : M.noteSampledPeak);
  if (!m.phase || !phase) { out.readings.push(row("margins", M.phaseMargin, null, "", noPhase(model, gain))); return; }
  const p = m.phase;
  out.phi0 = { used: p.phi0, auto: p.phi0Auto };
  add("phi0", M.phi0, degrees(p.phi0), fill(params.loop === "auto" ? M.notePhi0Auto : M.notePhi0Set, { name: phase.name }));
  add("margins", M.phaseMargin, reached(p.phaseMargin, degrees),
    fill(M.notePhaseMargin, { phi0: degrees(p.phi0), at: p.phaseAtUnity.ok ? degrees(p.phaseAtUnity.value) : missing, fu: m.unityGain.ok ? hertz(m.unityGain.value) : missing }));
  add("gainMargin", M.gainMargin, reached(p.gainMargin, dB), p.f180.ok ? fill(M.noteGainMargin, { f: hertz(p.f180.value) }) : M.noteNoF180);
}

/** What the open panel shows for the selected trace. */
export function computeMeasurement(data: PlotData, state: AnalogSliceState, kind: MeasureKind, params: MeasureParams): Measurement {
  const span = measureSpan(state);
  const selected = state.selected !== null && data.trace(state.selected) ? state.selected : shownTraces(state)[0]?.name ?? null;
  const out: Measurement = { kind, trace: selected, span: span.text, definitions: [], readings: [], guides: [] };
  if (kind === "window") windowMeasure(data, state, span, out);
  else if (selected === null) out.readings.push(row("none", M.title, null, "", M.noTrace));
  else if (kind === "crossings") crossingsMeasure(data, span, params, out);
  else if (kind === "edge") edgeMeasure(data, state, span, params, out);
  else if (kind === "pulse") pulseMeasure(data, state, span, params, out);
  else if (kind === "delay") delayMeasure(data, state, span, params, out);
  else responseMeasure(data.model, state, params, out);
  return out;
}

export interface AcrossValue { value: number | null; text: string; unit: string }

/** The axes a value between two samples is interpolated on: those of the plot and its readouts. */
export interface AcrossAxes { x: "lin" | "log"; y: "lin" | "log" }

/** One measurement of one run (MEA-06), with the definitions of the panel: the same functions on that run's own samples. */
export function acrossValue(model: AnalogModel, name: string, kind: AcrossKind, at: number | null, span: { from: number; to: number }, loop: LoopSign, axes: AcrossAxes = { x: "lin", y: "lin" }, level: number | null = null): AcrossValue {
  const trace = model.traces.find((t) => t.name === name);
  const none = (why: string): AcrossValue => ({ value: null, text: why, unit: "" });
  if (!trace) return none(M.missingTrace);
  const give = (value: number, unit: string, format: (v: number) => string): AcrossValue => ({ value, text: format(value), unit });
  const y = shownValues(model.analysis, trace);
  if (kind === "atCursor") {
    const v = at === null ? NaN : interpolate(model.x, y, at, { descending: model.xDescending === true, xScale: axes.x, yScale: axes.y });
    return v === v ? give(v, trace.unit, (x) => num(x, trace.unit)) : none(M.reasons["no-data"]);
  }
  if (kind === "min" || kind === "max" || kind === "mean") {
    const s = windowStats(statsIndex(model.x, y), span.from, span.to);
    return s ? give(s[kind], trace.unit, (x) => num(x, trace.unit)) : none(M.reasons["no-data"]);
  }
  if (kind === "frequency") {
    if (!kindFits("pulse", model.xAxis.unit)) return none(M.cmd.notTime);
    const pulses = pulseMetrics(model.x, y, { from: span.from, to: span.to, ...(level === null ? {} : { level }) });
    if (!pulses.ok) return none(reason(pulses));
    return pulses.frequency === null ? none(M.reasons["level-not-reached"]) : give(pulses.frequency, "Hz", hertz);
  }
  const found = respond(model, name, at, loop);
  if ("why" in found) return none(found.why);
  const m = found.metrics;
  const missing: string = M.reasons["not-reached"];
  if (kind === "gainAt") return m.gainAt === null ? none(missing) : give(m.gainAt, "dB", dB);
  if (kind === "bandwidth") return m.bandwidth.ok ? give(m.bandwidth.value, "Hz", hertz) : none(missing);
  if (kind === "unity") return m.unityGain.ok ? give(m.unityGain.value, "Hz", hertz) : none(missing);
  if (!m.phase) return none(noPhase(model, found.gain));
  return m.phase.phaseMargin.ok ? give(m.phase.phaseMargin.value, "deg", degrees) : none(missing);
}
