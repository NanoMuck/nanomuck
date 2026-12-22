/**
 * The measurement slot of the wave store (W5b: MEA-01 to MEA-06, MTH-01 to MTH-03, AXS-09; docs/WAVEFORM_V2.md 3.2): which
 * measurement is open and its levels, the computed traces (their text only, `WaveViewState.exprs`), the overlaid runs
 * (`WaveViewState.runs`), the FFT lane and the across-runs table. Only `ext/measure.*` actions are handled here.
 */
import type { ViewExpr } from "../../model/types";
import type { WaveAction } from "../actions";

export type MeasureKind = "window" | "crossings" | "edge" | "pulse" | "delay" | "response";
export const MEASURE_KINDS: readonly MeasureKind[] = ["window", "crossings", "edge", "pulse", "delay", "response"];
/** Edges, pulses and delays are read over time, bandwidths and margins over frequency. An x axis without a unit can be time. */
export const kindFits = (kind: MeasureKind, xUnit: string): boolean =>
  kind === "window" || kind === "crossings" || (kind === "response" ? xUnit === "Hz" : xUnit === "s" || xUnit === "");
export type LoopSign = "auto" | "inverting" | "noninverting";
export type ColourBy = "auto" | "run" | "trace";
export type AcrossKind = "atCursor" | "min" | "max" | "mean" | "frequency" | "gainAt" | "bandwidth" | "unity" | "phaseMargin";
export const ACROSS_KINDS: readonly AcrossKind[] = ["atCursor", "min", "max", "mean", "frequency", "gainAt", "bandwidth", "unity", "phaseMargin"];
export const MAX_RUNS = 64;
export const MAX_EXPRS = 32;

export interface MeasureParams {
  /** A typed level for crossings and pulse metrics; null = 50 % between base and top. */
  level: number | null;
  edge: "either" | "rising" | "falling";
  thresholds: "10-90" | "20-80";
  /** The settling band, percent of the amplitude. */
  settle: number;
  /** How base and top are found: the settled tail or the histogram. */
  method: "tail" | "histogram";
  /** The second trace of a delay. */
  other: string | null;
  loop: LoopSign;
}

export interface MeasureState {
  panel: MeasureKind | null;
  /** The reading a menu entry asked for; the panel marks it. */
  focus: string | null;
  /** Counts the questions: the panel brings the marked reading into view for each of them, also when it is the same one again. */
  asked: number;
  params: MeasureParams;
  exprOpen: boolean;
  exprs: readonly ViewExpr[];
  /** The overlaid runs by candidate key, in the order chosen; the main run is not listed. */
  runs: readonly { key: string; visible: boolean }[];
  colourBy: ColourBy;
  picker: boolean;
  across: boolean;
  acrossKinds: readonly AcrossKind[];
  fft: { trace: string; window: "hann" | "rect" } | null;
}

export const DEFAULT_PARAMS: MeasureParams = { level: null, edge: "either", thresholds: "10-90", settle: 2, method: "tail", other: null, loop: "auto" };

export function initialMeasure(): MeasureState {
  return {
    panel: null, focus: null, asked: 0, params: DEFAULT_PARAMS, exprOpen: false, exprs: [], runs: [], colourBy: "auto", picker: false,
    across: false, acrossKinds: ["atCursor", "min", "max"], fft: null,
  };
}

const act = (name: string, payload?: unknown): WaveAction => ({ type: `ext/measure.${name}`, ...(payload === undefined ? {} : { payload }) });

export const measureActions = {
  open: (kind: MeasureKind, focus: string | null = null) => act("open", { kind, focus }),
  close: () => act("close"),
  toggle: () => act("toggle"),
  params: (patch: Partial<MeasureParams>) => act("params", patch),
  exprOpen: (on: boolean) => act("exprOpen", on),
  addExpr: (expr: ViewExpr) => act("addExpr", expr),
  removeExpr: (name: string) => act("removeExpr", name),
  picker: (on: boolean) => act("picker", on),
  setRuns: (keys: readonly string[]) => act("setRuns", keys),
  runVisible: (key: string, visible: boolean) => act("runVisible", { key, visible }),
  colourBy: (by: ColourBy) => act("colourBy", by),
  across: (on: boolean) => act("across", on),
  acrossKind: (kind: AcrossKind, on: boolean) => act("acrossKind", { kind, on }),
  fft: (fft: MeasureState["fft"]) => act("fft", fft),
};

export function reduceMeasure(state: MeasureState, action: WaveAction): MeasureState {
  if (!action.type.startsWith("ext/measure.")) return state;
  const name = action.type.slice("ext/measure.".length);
  const payload = (action as { payload?: unknown }).payload;
  switch (name) {
    case "open": { const p = payload as { kind: MeasureKind; focus: string | null }; return { ...state, panel: p.kind, focus: p.focus, asked: state.asked + 1 }; }
    case "close": return state.panel === null ? state : { ...state, panel: null, focus: null };
    case "toggle": return { ...state, panel: state.panel === null ? "window" : null, focus: null };
    case "params": return { ...state, params: { ...state.params, ...(payload as Partial<MeasureParams>) } };
    case "exprOpen": return state.exprOpen === payload ? state : { ...state, exprOpen: payload === true };
    case "addExpr": {
      const expr = payload as ViewExpr;
      if (state.exprs.length >= MAX_EXPRS || state.exprs.some((e) => e.name === expr.name)) return state;
      return { ...state, exprs: [...state.exprs, { name: expr.name, expr: expr.expr }] };
    }
    case "removeExpr": {
      const exprs = state.exprs.filter((e) => e.name !== payload);
      return exprs.length === state.exprs.length ? state : { ...state, exprs, fft: state.fft?.trace === payload ? null : state.fft };
    }
    case "picker": return state.picker === payload ? state : { ...state, picker: payload === true };
    case "setRuns": {
      const keys = [...new Set(payload as readonly string[])].slice(0, MAX_RUNS);
      const runs = keys.map((key) => state.runs.find((run) => run.key === key) ?? { key, visible: true });
      return { ...state, runs, picker: false, across: runs.length > 0 && state.across };
    }
    case "runVisible": {
      const p = payload as { key: string; visible: boolean };
      return { ...state, runs: state.runs.map((run) => (run.key === p.key ? { ...run, visible: p.visible } : run)) };
    }
    case "colourBy": return { ...state, colourBy: payload as ColourBy };
    case "across": return { ...state, across: payload === true };
    case "acrossKind": {
      const p = payload as { kind: AcrossKind; on: boolean };
      return { ...state, acrossKinds: ACROSS_KINDS.filter((kind) => (kind === p.kind ? p.on : state.acrossKinds.includes(kind))) };
    }
    case "fft": return { ...state, fft: (payload as MeasureState["fft"] | undefined) ?? null };
    default: return state;
  }
}
