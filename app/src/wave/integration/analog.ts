/**
 * What an analog document saves and how a saved view goes back into it (docs/WAVEFORM_V2.md PER-01, S-ANA step 6): the
 * view key with its analysis kind, the identity a view is matched against, and the lanes, hidden traces, window, cursors,
 * computed traces and overlaid runs of the state, as text. Pure functions.
 */
import { VIEW_FORMAT, VIEW_VERSION, type WaveViewState } from "../model/types";
import { viewFingerprint, viewKey, type DataIdentity } from "../state/persist";
import type { AnalogRestore, AnalogSliceState } from "../state/slices/analog";
import type { WaveState } from "../state/store";

/** The analysis an x column belongs to: results of one project share `waveforms.csv` and must not share a view. */
export function analysisOfX(xName: string): string {
  if (/^time/i.test(xName)) return "tran";
  if (/^freq/i.test(xName)) return "ac";
  return /^sweep/i.test(xName) ? "dc" : xName.toLowerCase();
}

/**
 * The key of an analog view. A run output adds its analysis kind: the run's own (`postlayout`, `mc`) or, for `"auto"`, the
 * kind of its x column; and the testbench the run recorded. A project file (`null`) is its path alone.
 */
export const analogKey = (path: string, analysis: string | null, xName: string, bench?: string | null): string =>
  viewKey(path, analysis === "auto" ? analysisOfX(xName) : analysis, bench);

/** Computed traces are the view's own: a view is matched against the traces of the file. */
export function analogIdentity(slice: AnalogSliceState, computed: ReadonlySet<string>): DataIdentity & { fingerprint: string } {
  const names = new Set(slice.traces.map((trace) => trace.name).filter((name) => !computed.has(name)));
  const timescale = slice.xUnit ? `${slice.xName} ${slice.xUnit}` : slice.xName;
  return { kind: "analog", timescale, names, fingerprint: viewFingerprint(names, slice.xName, timescale) };
}

const decimal = (value: number | null): string | null => (value === null ? null : String(value));

export function analogSnapshot(state: WaveState, key: string, identity: { timescale: string; fingerprint: string }): WaveViewState {
  const { analog, measure, layout } = state;
  const { lanes, hidden, xScale } = analog.edits.present;
  const { x } = analog.zoom.present;
  return {
    format: VIEW_FORMAT, version: VIEW_VERSION, kind: "analog", key, timescale: identity.timescale, fingerprint: identity.fingerprint,
    rows: [], viewport: { from: String(x.from), to: String(x.to) },
    cursors: { a: decimal(analog.cursors.a), b: decimal(analog.cursors.b), active: analog.cursors.active, snap: false },
    markers: [], layout: { nameWidth: layout.nameWidth, valueWidth: layout.valueWidth },
    lanes: lanes.map((lane) => ({ ...lane, traces: [...lane.traces] })), hidden: [...hidden], xScale,
    ...(measure.runs.length > 0 || measure.colourBy !== "auto"
      ? { runs: { files: measure.runs.map((run) => ({ key: run.key, visible: run.visible })), colourBy: measure.colourBy } }
      : {}),
    ...(measure.exprs.length > 0 ? { exprs: measure.exprs.map((e) => ({ name: e.name, expr: e.expr })) } : {}),
  };
}

export function analogRestoreOf(view: WaveViewState): AnalogRestore {
  const number = (text: string | null): number | null => (text === null ? null : Number(text));
  const from = Number(view.viewport.from), to = Number(view.viewport.to);
  return {
    lanes: view.lanes ?? [], hidden: view.hidden ?? [], xScale: view.xScale ?? "lin", x: to > from ? { from, to } : null,
    cursors: { a: number(view.cursors.a), b: number(view.cursors.b), active: view.cursors.active },
  };
}
