/**
 * Analog model helpers (docs/WAVEFORM_V2.md 3.2, 5.3): unit, role and stimulus inference from the column names the
 * ngspice adapter writes, the dB label of an AC run, the join with `phase.csv` and the corner of a PVT file name.
 *
 * Pure functions on the public model types; no DOM, no state. Units are plain strings (`V`, `A`, `s`, `Hz`, `deg`,
 * `dB`, `` for unitless) because they travel in the model and in saved views.
 */
import type { AnalogModel, AnalogTrace, Analysis, Issue, Stimulus, TraceRole } from "./types";

export interface TraceInfo {
  unit: string;
  role: TraceRole;
}

export interface AxisInfo {
  unit: string;
  analysis: Analysis;
}

const AXES = new Map<string, AxisInfo>([
  ["time", { unit: "s", analysis: "tran" }],
  ["frequency_hz", { unit: "Hz", analysis: "ac" }],
  ["sweep_v", { unit: "V", analysis: "dc" }],
  ["sweep_a", { unit: "A", analysis: "dc" }],
]);

/** The unit of the x column from its header: `time` s, `frequency_hz` Hz, `sweep_V` V, `sweep_A` A, else unitless. */
export function inferAxis(name: string): AxisInfo {
  return AXES.get(name.trim().toLowerCase()) ?? { unit: "", analysis: "other" };
}

/**
 * The unit and role of a trace from its name: `v(` V, `i(` A, `mag(v(` V, `mag(i(` A, `phase_deg(` and `ph(` degrees,
 * `db(` dB, anything else a unitless lane. The match is on the function part and ignores case (`V(CLK)` is a voltage).
 */
export function inferTrace(name: string): TraceInfo {
  const n = name.trim().toLowerCase();
  if (n.startsWith("mag(")) {
    const inner = n.slice(4).trimStart();
    return { unit: inner.startsWith("i(") ? "A" : inner.startsWith("v(") ? "V" : "", role: "mag" };
  }
  if (n.startsWith("phase_deg(") || n.startsWith("ph(")) return { unit: "deg", role: "phase" };
  if (n.startsWith("db(")) return { unit: "dB", role: "db" };
  if (n.startsWith("v(")) return { unit: "V", role: "v" };
  if (n.startsWith("i(")) return { unit: "A", role: "i" };
  return { unit: "", role: "other" };
}

/** The unit of a trace name (`inferTrace(name).unit`). */
export function inferUnit(name: string): string {
  return inferTrace(name).unit;
}

/** The stimulus kind from the name of the AC source of the analysis record: `vin` and `V1` voltage, `i1` current. */
export function stimulusOf(source: string | null | undefined): Stimulus {
  const first = (source ?? "").trim().toLowerCase().charAt(0);
  return first === "v" ? "voltage" : first === "i" ? "current" : "unknown";
}

/** The label of the dB lane: `dB re 1 V/V` for a voltage stimulus, `dB ohm` for a current stimulus, `dB` when unknown. */
export function dbUnit(stimulus: Stimulus | undefined): string {
  return stimulus === "voltage" ? "dB re 1 V/V" : stimulus === "current" ? "dB ohm" : "dB";
}

/** Magnitudes at or below this many dB are clipped to it: a zero magnitude is -infinity and cannot be drawn. */
export const DB_FLOOR = -200;

/** 20 log10 |m| of a magnitude trace: zero (and anything below -200 dB) is clipped to -200 dB and counted; NaN stays NaN. */
export function magToDb(mag: Float64Array): { db: Float64Array; clipped: number } {
  const db = new Float64Array(mag.length);
  let clipped = 0;
  for (let i = 0; i < mag.length; i++) {
    const m = Math.abs(mag[i]!);
    if (m !== m) { db[i] = NaN; continue; }
    const value = m > 0 ? 20 * Math.log10(m) : -Infinity;
    if (value <= DB_FLOOR) { db[i] = DB_FLOOR; clipped++; } else db[i] = value;
  }
  return { db, clipped };
}

export interface PhaseJoin {
  /** The model to show: the main model with the phase traces appended, or the main model alone on a mismatch. */
  model: AnalogModel;
  joined: boolean;
  /** Set on a mismatch (kind `phase-mismatch`); the same issue is appended to `model.issues`. */
  issue?: Issue;
}

/**
 * Joins `phase.csv` into the model of `waveforms.csv` (AXS-05): both must have the same x axis name and the same
 * frequencies row by row within `relTol` (default 1e-9). A mismatch leaves the main model as it is, plus the issue
 * `phase-mismatch` ("Phase file does not match"): the viewer works without the phase.
 */
export function joinPhase(main: AnalogModel, phase: AnalogModel, relTol = 1e-9): PhaseJoin {
  let match = main.xAxis.name.trim().toLowerCase() === phase.xAxis.name.trim().toLowerCase() && main.x.length === phase.x.length && phase.traces.length > 0;
  for (let i = 0; match && i < main.x.length; i++) {
    const a = main.x[i]!;
    const b = phase.x[i]!;
    if (Math.abs(a - b) > relTol * Math.max(Math.abs(a), Math.abs(b))) match = false;
  }
  if (!match) {
    const issue: Issue = { kind: "phase-mismatch", line: null, message: "Phase file does not match" };
    return { model: { ...main, issues: [...main.issues, issue], issuesCounted: main.issuesCounted + 1 }, joined: false, issue };
  }
  const names = new Set(main.traces.map((trace) => trace.name));
  const added: AnalogTrace[] = [];
  for (const trace of phase.traces) if (!names.has(trace.name)) added.push(trace);
  const extra = added.reduce((sum, trace) => sum + trace.y.byteLength, 0);
  return {
    model: { ...main, traces: [...main.traces, ...added], stats: { ...main.stats, modelBytes: main.stats.modelBytes + extra } },
    joined: true,
  };
}

export interface Corner {
  process: string;
  tempC: number;
  volt: number;
}

const CORNER = /^([a-z]{2,4})-(-?\d+(?:\.\d+)?)C-(\d+(?:\.\d+)?)V$/i;

/** The corner of a PVT file stem: `ss-125C-1.6V` and `ff--40C-1.95V` (a negative temperature has two hyphens). */
export function cornerFromName(stem: string): Corner | null {
  const match = CORNER.exec(stem.trim());
  if (!match) return null;
  return { process: match[1]!.toLowerCase(), tempC: Number(match[2]), volt: Number(match[3]) };
}

/** `ff · -40 °C · 1.95 V`, the label of a run chip when the stem matches the corner pattern (AXS-09). */
export function cornerLabel(corner: Corner): string {
  return `${corner.process} · ${corner.tempC} °C · ${corner.volt} V`;
}
