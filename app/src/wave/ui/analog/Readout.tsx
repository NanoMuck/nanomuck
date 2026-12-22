/**
 * The readouts of the analog plot (MRK-08, ACC-03, AXS-06): the cursor grid (A, B and Δy per shown trace, with `interpolated`
 * between samples), the x line below it (Δx, 1/Δx and slope; on a log axis the ratio, decades, octaves and unit per decade),
 * the values table that replaces the canvas, and the axis popover with the typed, lockable range of a lane.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { indexRange } from "../../query/analog";
import { analogActions, analogView, shownTraces, type AnalogSliceState } from "../../state/slices/analog";
import type { WaveAction } from "../../state/actions";
import { formatSI } from "../../view/units";
import { S, fill } from "../strings";
import { laneOf } from "./lanes";
import { cursorDelta, laneUnit, readAt, type PlotData, type PlotTrace, type Reading } from "./plot";
import { rangeFromDisplay, type YScale } from "./scale";

/** `900 mV`, `-3.01 dB`, `-45 deg`; a dash outside the data. */
export function formatValue(value: number, unit: string): string {
  if (value !== value || !Number.isFinite(value)) return S.analog.none;
  const base = unit.startsWith("dB") ? "dB" : unit.replace(/\|/g, "");
  return formatSI(value, base, 4);
}

interface RowReading { trace: PlotTrace; unit: string; scale: YScale; a: Reading | null; b: Reading | null }

function readRows(data: PlotData, state: AnalogSliceState): RowReading[] {
  const { lanes, xScale } = state.edits.present;
  return shownTraces(state).flatMap((info) => {
    const trace = data.trace(info.name);
    if (!trace) return [];
    const lane = laneOf(lanes, trace.name);
    const scale: YScale = { mode: lane && !lane.logic ? lane.scale : "lin", abs: lane?.abs === true };
    const unit = lane && !lane.logic ? laneUnit(lane, data.model.stimulus) : trace.unit;
    const read = (x: number | null) => (x === null ? null : readAt(data, trace.name, scale, xScale, x));
    return [{ trace, unit, scale, a: read(state.cursors.a), b: read(state.cursors.b) }];
  });
}

function Cell({ reading, unit }: { reading: Reading | null; unit: string }) {
  if (!reading) return <td>{S.analog.none}</td>;
  const between = !reading.exact && reading.value === reading.value;
  return (
    <td data-exact={reading.exact}>
      {formatValue(reading.value, unit)}
      {between ? <span className="wave-interpolated"> {S.analog.interpolated}</span> : null}
    </td>
  );
}

/** The x differences and the slope of the selected trace (the first shown one when none is selected). */
export function deltaText(data: PlotData, state: AnalogSliceState): string[] {
  const { a, b } = state.cursors;
  if (a === null || b === null) return [];
  const xScale = state.edits.present.xScale;
  const delta = cursorDelta(a, b, xScale, state.xUnit);
  const rows = readRows(data, state);
  const row = rows.find((r) => r.trace.name === state.selected) ?? rows[0];
  const dy = row ? row.b!.value - row.a!.value : NaN;
  const unit = row ? (row.unit.startsWith("dB") ? "dB" : row.unit.replace(/\|/g, "")) : "";
  const text: string[] = [];
  if (delta.log) {
    const n = (v: number) => String(Number(v.toPrecision(4)));
    text.push(fill(S.analog.ratio, { value: n(delta.log.ratio) }), fill(S.analog.decades, { value: n(delta.log.decades) }), fill(S.analog.octaves, { value: n(delta.log.octaves) }));
  } else text.push(fill(S.analog.dx, { value: formatSI(delta.dx, state.xUnit, 6) }));
  if (delta.inverse !== null) text.push(fill(S.analog.inverse, { value: formatSI(delta.inverse, state.xUnit === "s" ? "Hz" : state.xUnit === "" ? "" : `1/${state.xUnit}`, 4) }));
  if (row && dy === dy) {
    if (delta.log) {
      if (delta.log.decades !== 0) text.push(fill(S.analog.perDecade, { value: formatValue(dy / delta.log.decades, unit), name: row.trace.name }));
    } else if (delta.dx !== 0) {
      const per = state.xUnit === "" ? unit : `${unit}/${state.xUnit}`;
      text.push(fill(S.analog.slope, { value: formatSI(dy / delta.dx, per, 4), name: row.trace.name }));
    }
  }
  return text;
}

/** `low`: the document has no height to spare, so the values stand in one line until the person asks for the table. */
export function ReadoutGrid({ data, state, low = false }: { data: PlotData; state: AnalogSliceState; low?: boolean }) {
  const [asked, setAsked] = useState(false);
  const rows = readRows(data, state);
  const two = state.cursors.b !== null;
  if (state.cursors.a === null || rows.length === 0) return null;
  const toggle = low ? <button type="button" className="wave-tool" aria-expanded={asked} onClick={() => setAsked(!asked)}>{asked ? S.analog.lessValues : S.analog.allValues}</button> : null;
  if (low && !asked) {
    // What has no room goes from the end: the differences stay, then the selected curve.
    const ordered = [...rows.filter((row) => row.trace.name === state.selected), ...rows.filter((row) => row.trace.name !== state.selected)];
    const words = [...(two ? deltaText(data, state) : []), ...ordered.map((row) => two
      ? `${row.trace.name} ${fill(S.analog.valueDelta, { value: formatValue(row.b!.value - row.a!.value, row.unit) })}` : `${row.trace.name} = ${formatValue(row.a!.value, row.unit)}`)];
    return <div className="wave-readout wave-readout-line">{toggle}<div className="wave-fit">{words.map((text) => <span key={text} className="wave-pair">{text}</span>)}</div></div>;
  }
  return (
    <div className="wave-readout">
      {toggle}
      <div className="wave-readout-scroll" tabIndex={0} role="region" aria-label={S.analog.readout}>
        <table className="wave-readout-grid">
          <thead>
            <tr><th scope="col">{S.analog.traceHeader}</th><th scope="col">{S.analog.columnA}</th>{two ? <><th scope="col">{S.analog.columnB}</th><th scope="col">{S.analog.columnDy}</th></> : null}</tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.trace.name} data-trace={row.trace.name} data-selected={row.trace.name === state.selected || undefined}>
                <th scope="row">{row.trace.name}</th>
                <Cell reading={row.a} unit={row.unit} />
                {two ? <><Cell reading={row.b} unit={row.unit} /><td>{formatValue(row.b!.value - row.a!.value, row.unit)}</td></> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {two ? <p className="wave-delta">{deltaText(data, state).map((text) => <span key={text}>{text}</span>)}</p> : null}
    </div>
  );
}

/** ACC-03: the table that replaces the canvas: Trace, Unit, A, B, Δ and the minimum and maximum in view. */
export function AnalogTable({ data, state, slider }: { data: PlotData; state: AnalogSliceState; slider?: ReactNode }) {
  const rows = readRows(data, state);
  const view = analogView(state);
  const [lo, hi] = indexRange(data.x, view.from, view.to, data.descending);
  const extremes = (y: Float64Array) => {
    let min = Infinity, max = -Infinity;
    for (let i = lo; i < hi; i++) { const v = y[i]!; if (v < min) min = v; if (v > max) max = v; }
    return min <= max ? [min, max] : [NaN, NaN];
  };
  const at = state.cursors.a === null ? S.noCursor : fill(S.analog.valueA, { value: formatSI(state.cursors.a, state.xUnit) });
  return (
    <div className="wave-table-pane" role="region" aria-label={S.table.pane}>
      {slider}
      <table className="wave-table">
        <caption>{fill(S.table.valuesAt, { time: at })}</caption>
        <thead>
          <tr>{[S.analog.traceHeader, S.analog.unitHeader, S.analog.columnA, S.analog.columnB, S.analog.columnDelta, S.analog.columnMin, S.analog.columnMax].map((h) => <th key={h} scope="col">{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const [min, max] = extremes(row.scale.mode === "db" ? data.values(row.trace.name, row.scale) : row.trace.y);
            return (
              <tr key={row.trace.name}>
                <th scope="row">{row.trace.name}</th><td>{row.unit === "" ? S.analog.unitless : row.unit}</td>
                <Cell reading={row.a} unit={row.unit} /><Cell reading={row.b} unit={row.unit} />
                <td>{row.a && row.b ? formatValue(row.b.value - row.a.value, row.unit) : S.analog.none}</td>
                <td>{formatValue(min!, row.unit)}</td><td>{formatValue(max!, row.unit)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** A typed number with an SI suffix and an optional unit: `1.8`, `500m`, `-2.5 uA`, `1.5kHz`, `3meg`. */
export function parseSI(text: string): number {
  const match = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(meg|[afpnuµμmkKMGT])?\s*(?:v|a|hz|s|deg|db|ohm)?\s*$/i.exec(text);
  if (!match) return NaN;
  const suffix = match[2] ?? "";
  const scales: Record<string, number> = { a: 1e-18, f: 1e-15, p: 1e-12, n: 1e-9, u: 1e-6, "µ": 1e-6, "μ": 1e-6, m: 1e-3, k: 1e3, K: 1e3, M: 1e6, G: 1e9, T: 1e12 };
  const scale = suffix === "" ? 1 : suffix.toLowerCase() === "meg" ? 1e6 : scales[suffix] ?? NaN;
  // `1 A` is one ampere, not 1e-18.
  if (suffix === "a" || suffix === "A") return Number(match[1]);
  return Number(match[1]) * scale;
}

export interface AxisPopoverProps {
  state: AnalogSliceState;
  laneId: string;
  number: number;
  /** The range on screen, in the display domain. */
  range: readonly [number, number];
  scale: YScale;
  hasMag: boolean;
  dispatch(action: WaveAction): void;
  onClose(): void;
}

export function AxisPopover({ state, laneId, number, range, scale, hasMag, dispatch, onClose }: AxisPopoverProps) {
  const lane = state.edits.present.lanes.find((l) => l.id === laneId)!;
  const shown = lane.range ?? rangeFromDisplay(scale, range);
  const text = (v: number) => String(Number(v.toPrecision(4)));
  const [min, setMin] = useState(() => text(shown[0]));
  const [max, setMax] = useState(() => text(shown[1]));
  const [lock, setLock] = useState(true);
  const [error, setError] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { first.current?.focus(); first.current?.select(); }, []);
  const apply = () => {
    const lo = parseSI(min), hi = parseSI(max);
    if (!(hi > lo) || (scale.mode === "log" && !(lo > 0))) { setError(true); return; }
    dispatch(analogActions.laneRange(laneId, [lo, hi], lock));
    onClose();
  };
  const title = fill(S.analog.axisTitle, { n: number });
  return (
    <div
      className="wave-axis-popover" role="dialog" aria-label={title}
      onKeyDown={(event) => {
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
        if (event.key === "Enter" && (event.target as HTMLElement).tagName === "INPUT") { event.preventDefault(); apply(); }
        event.stopPropagation();
      }}
    >
      <strong>{title}</strong>
      <label>{S.analog.minimum}<input ref={first} value={min} aria-invalid={error || undefined} onChange={(event) => { setMin(event.target.value); setError(false); }} /></label>
      <label>{S.analog.maximum}<input value={max} aria-invalid={error || undefined} onChange={(event) => { setMax(event.target.value); setError(false); }} /></label>
      <button type="button" className="wave-tool" data-tool="lock" aria-pressed={lock} onClick={() => setLock((on) => !on)}>{S.analog.lockRange}</button>
      <label>
        {S.analog.scale}
        <select value={lane.scale} onChange={(event) => { dispatch(analogActions.laneScale(laneId, event.target.value as "lin" | "log" | "db")); onClose(); }}>
          <option value="lin">{S.analog.linear}</option>
          <option value="log">{S.analog.logarithmic}</option>
          {hasMag ? <option value="db">{S.analog.decibel}</option> : null}
        </select>
      </label>
      {error ? <p className="wave-axis-error" role="alert">{S.analog.badRange}</p> : null}
      <div className="wave-axis-actions">
        <button type="button" className="wave-tool" data-tool="apply" onClick={apply}>{S.analog.apply}</button>
        <button type="button" className="wave-tool" data-tool="autoscale" onClick={() => { dispatch(analogActions.laneRange(laneId, null, false)); dispatch(analogActions.autoscale()); onClose(); }}>{S.analog.cmd.autoscale}</button>
        <button type="button" className="wave-tool" data-tool="close" onClick={onClose}>{S.analog.closeAxis}</button>
      </div>
    </div>
  );
}
