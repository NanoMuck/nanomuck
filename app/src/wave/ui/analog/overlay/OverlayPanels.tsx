/**
 * The overlay controls (AXS-09, MEA-06): the run picker, the run chips with "Colour by", the cursor readout of every run with
 * the spread, and the across-runs table with Copy and CSV. Names of files and traces are text nodes only.
 */
import { useEffect, useRef, useState } from "react";
import type { AnalogModel } from "../../../model/types";
import { DASHES } from "../../../render/analog";
import type { WaveAction } from "../../../state/actions";
import type { AnalogSliceState } from "../../../state/slices/analog";
import { ACROSS_KINDS, MAX_RUNS, measureActions, type ColourBy, type MeasureState } from "../../../state/slices/analog-measure";
import { formatSI } from "../../../view/units";
import { S, fill } from "../../strings";
import { laneOf } from "../lanes";
import { acrossValue, measureSpan } from "../measure/compute";
import type { PlotData } from "../plot";
import { atCursor, candidateKey, csvField, runLabel, runStyle, saveText, type OverlayCandidate, type OverlayDrawing } from "./runs";
import type { RunEntry } from "./useRuns";

const O = S.overlay;
/** The most traces a cursor readout of runs has columns for. */
const READOUT_TRACES = 8;
/** The most names that the note about a run's own signals lists. */
const ONLY_NAMES = 6;

export function RunPicker({ candidates, chosen, dispatch, onClose }: { candidates: readonly OverlayCandidate[]; chosen: readonly string[]; dispatch(action: WaveAction): void; onClose(): void }) {
  // The runs that are drawn already are always in the list: Overlay would take away what it does not show.
  const drawn = (candidate: OverlayCandidate) => chosen.includes(candidateKey(candidate));
  const shown = new Set([...candidates.filter(drawn), ...candidates.filter((candidate) => !drawn(candidate))].slice(0, MAX_RUNS));
  const listed = candidates.filter((candidate) => shown.has(candidate));
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(chosen));
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => { root.current?.querySelector<HTMLElement>("input")?.focus(); }, []);
  const toggle = (key: string, on: boolean) => setPicked((old) => { const next = new Set(old); if (on) next.add(key); else next.delete(key); return next; });
  return (
    <div
      ref={root} className="wave-run-picker" role="dialog" aria-label={O.pick}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); } }}
    >
      <p>{O.pickHint}</p>
      {candidates.length > MAX_RUNS ? <p role="status">{fill(O.limit, { max: MAX_RUNS, n: candidates.length })}</p> : null}
      <ul>
        {listed.map((candidate) => {
          const key = candidateKey(candidate);
          return (
            <li key={key}>
              <label><input type="checkbox" checked={picked.has(key)} onChange={(event) => toggle(key, event.target.checked)} /> {runLabel(candidate)}</label>
              <span className="wave-run-file">{candidate.src.name}</span>
            </li>
          );
        })}
      </ul>
      <div className="wave-run-actions">
        <button type="button" className="wave-tool" onClick={() => setPicked(new Set(listed.map(candidateKey)))}>{O.all}</button>
        <button type="button" className="wave-tool" onClick={() => setPicked(new Set())}>{O.none}</button>
        <button type="button" className="wave-tool" data-action="overlay" onClick={() => { dispatch(measureActions.setRuns(listed.map(candidateKey).filter((key) => picked.has(key)))); onClose(); }}>{O.apply}</button>
        <button type="button" className="wave-tool" onClick={onClose}>{O.cancel}</button>
      </div>
    </div>
  );
}

export interface RunBarProps {
  mainName: string;
  entries: readonly RunEntry[];
  measure: MeasureState;
  drawing: OverlayDrawing | null;
  worst: { label: string; trace: string } | null;
  dispatch(action: WaveAction): void;
  onExport(): void;
  /** The bar disappears with its runs: the host gives the focus back to the plot. */
  onRemoved(): void;
}

function Swatch({ color, dash }: { color: number; dash: number }) {
  return (
    <svg className={`wave-swatch wave-swatch-${color}`} width="28" height="8" aria-hidden="true" data-dash={dash} data-color={color}>
      <line x1="0" y1="4" x2="28" y2="4" strokeDasharray={DASHES[dash]!.join(" ")} />
    </svg>
  );
}

export function RunBar({ mainName, entries, measure, drawing, worst, dispatch, onExport, onRemoved }: RunBarProps) {
  const loading = entries.filter((e) => e.status === "loading").length;
  return (
    <div className="wave-runs" role="group" aria-label={O.runs}>
      <span className="wave-run-chip" data-run="main">
        {drawing ? <Swatch color={runStyle(drawing, null).color ?? 1} dash={0} /> : null}
        {fill(O.reference, { name: mainName })}
      </span>
      {entries.map((entry) => {
        const run = drawing?.runs.find((r) => r.key === entry.key);
        const style = drawing && run ? runStyle(drawing, run) : null;
        return (
          <button
            key={entry.key} type="button" className="wave-tool wave-run-chip" data-run={entry.key} data-status={entry.status} aria-pressed={entry.visible}
            title={entry.name} onClick={() => dispatch(measureActions.runVisible(entry.key, !entry.visible))}
          >
            {style ? <Swatch color={style.color ?? 1} dash={style.dash} /> : null}
            {entry.label}
          </button>
        );
      })}
      <label className="wave-measure-field">
        {O.colourBy}
        <select value={measure.colourBy} onChange={(event) => dispatch(measureActions.colourBy(event.target.value as ColourBy))}>
          <option value="auto">{drawing ? fill(O.auto, { by: drawing.colourBy === "run" ? O.byRun : O.byTrace }) : O.automatic}</option>
          <option value="run">{O.byRun}</option>
          <option value="trace">{O.byTrace}</option>
        </select>
      </label>
      <button type="button" className="wave-tool" onClick={() => dispatch(measureActions.picker(true))}>{S.measure.cmd.overlay}</button>
      <button type="button" className="wave-tool" aria-pressed={measure.across} onClick={() => dispatch(measureActions.across(!measure.across))}>{S.measure.cmd.across}</button>
      <button type="button" className="wave-tool" onClick={onExport}>{S.measure.cmd.overlayCsv}</button>
      <button type="button" className="wave-tool" onClick={() => { dispatch(measureActions.setRuns([])); onRemoved(); }}>{O.removeAll}</button>
      {loading > 0 ? <span className="wave-chip" role="status">{fill(O.loading, { n: loading })}</span> : null}
      {worst ? <span className="wave-chip" role="status" data-chip="worst">{fill(O.worst, { run: worst.label, name: worst.trace })}</span> : null}
      {entries.filter((e) => e.why !== "").map((e) => <span key={e.key} className="wave-chip" role="status" data-chip="run-refused">{fill(O.runNote, { run: e.label, note: e.why })}</span>)}
      {entries.filter((e) => e.none).map((e) => <span key={`${e.key}:none`} className="wave-chip" role="status" data-chip="run-missing">{fill(O.noneOf, { run: e.label })}</span>)}
      {entries.filter((e) => e.only.length > 0).map((e) => (
        <span key={`${e.key}:only`} className="wave-chip" role="status" data-chip="run-only" title={e.only.join(", ")}>
          {fill(e.only.length > ONLY_NAMES ? O.onlyMore : O.only, { run: e.label, names: e.only.slice(0, ONLY_NAMES).join(", "), n: e.only.length - ONLY_NAMES })}
        </span>
      ))}
      {entries.filter((e) => !e.none).flatMap((e) => e.missing.map((name) => <span key={`${e.key}:${name}`} className="wave-chip" role="status" data-chip="run-missing">{fill(O.missing, { run: e.label, name })}</span>))}
    </div>
  );
}

/** Every run's value of each shown trace at cursor A, and the spread (max minus min). */
export function RunReadout({ drawing, mainName, state, traces }: { drawing: OverlayDrawing; mainName: string; state: AnalogSliceState; traces: readonly string[] }) {
  const at = state.cursors.a;
  if (at === null || traces.length === 0) return null;
  const columns = traces.slice(0, READOUT_TRACES);
  const scale = state.edits.present.xScale;
  const rows = [{ key: "main", label: fill(O.reference, { name: mainName }), data: drawing.main.data as PlotData }, ...drawing.runs];
  const values = columns.map((name) => rows.map((row) => atCursor(row.data, name, at, scale)));
  const unit = (name: string) => drawing.main.data.trace(name)?.unit ?? "";
  const cell = (v: number, name: string) => (v === v ? formatSI(v, unit(name), 4) : S.analog.none);
  const spread = (column: number[]) => { const found = column.filter((v) => v === v); return found.length > 0 ? Math.max(...found) - Math.min(...found) : NaN; };
  return (
    <div className="wave-run-readout">
      <table aria-label={fill(O.readout, { x: formatSI(at, state.xUnit, 6) })}>
        <caption>{fill(O.readout, { x: formatSI(at, state.xUnit, 6) })}</caption>
        <thead><tr><th scope="col">{O.run}</th>{columns.map((name) => <th key={name} scope="col">{name}</th>)}</tr></thead>
        <tbody>
          {rows.map((row, r) => <tr key={row.key} data-run={row.key}><th scope="row">{row.label}</th>{columns.map((name, c) => <td key={name}>{cell(values[c]![r]!, name)}</td>)}</tr>)}
          <tr data-run="spread"><th scope="row">{O.spread}</th>{columns.map((name, c) => <td key={name}>{cell(spread(values[c]!), name)}</td>)}</tr>
        </tbody>
      </table>
    </div>
  );
}

export interface AcrossProps {
  runs: readonly { key: string; label: string; model: AnalogModel }[];
  trace: string;
  state: AnalogSliceState;
  measure: MeasureState;
  dispatch(action: WaveAction): void;
  onClose(): void;
}

/** One row per run, one column per chosen measurement, each computed on that run's own samples (MEA-06). */
export function AcrossRuns({ runs, trace, state, measure, dispatch, onClose }: AcrossProps) {
  const [note, setNote] = useState("");
  const span = measureSpan(state);
  const at = state.cursors.a;
  const kinds = ACROSS_KINDS.filter((kind) => measure.acrossKinds.includes(kind));
  const lane = laneOf(state.edits.present.lanes, trace);
  // A value at the cursor is read between two samples on the plot's own axes; a dB or log lane is straight in log y.
  const axes = { x: state.edits.present.xScale, y: lane && !lane.logic && lane.scale !== "lin" ? "log" as const : "lin" as const };
  const rows = runs.map((run) => ({ ...run, values: kinds.map((kind) => acrossValue(run.model, trace, kind, at, span, measure.params.loop, axes, measure.params.level)) }));
  const head = [O.run, ...kinds.map((kind) => O.kinds[kind])];
  const copy = () => {
    const text = [head, ...rows.map((row) => [row.label, ...row.values.map((v) => v.text)])].map((cells) => cells.join("\t")).join("\n");
    void Promise.resolve(navigator.clipboard?.writeText(text)).then(() => setNote(O.copied), () => setNote(O.copyFailed));
  };
  const csv = () => {
    const titles = kinds.map((kind, k) => { const unit = rows.find((r) => r.values[k]!.unit !== "")?.values[k]!.unit; return unit ? `${O.kinds[kind]} (${unit})` : O.kinds[kind]; });
    const lines = [[O.run, ...titles], ...rows.map((row) => [row.label, ...row.values.map((v) => (v.value === null ? v.text : String(v.value)))])];
    saveText("measure-across-runs.csv", `${lines.map((cells) => cells.map(csvField).join(",")).join("\n")}\n`);
  };
  return (
    <section
      className="wave-measure wave-across" aria-label={S.measure.cmd.across}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); dispatch(measureActions.across(false)); } }}
    >
      <div className="wave-measure-head">
        <strong>{fill(O.acrossOf, { name: trace })}</strong>
        <fieldset className="wave-across-kinds">
          <legend>{O.columns}</legend>
          {ACROSS_KINDS.map((kind) => (
            <label key={kind}><input type="checkbox" checked={measure.acrossKinds.includes(kind)} onChange={(event) => dispatch(measureActions.acrossKind(kind, event.target.checked))} /> {O.kinds[kind]}</label>
          ))}
        </fieldset>
        <button type="button" className="wave-tool" onClick={copy}>{O.copy}</button>
        <button type="button" className="wave-tool" onClick={csv}>{O.csv}</button>
        <button type="button" className="wave-tool wave-measure-close" onClick={onClose}>{O.closeTable}</button>
      </div>
      <p className="wave-measure-span">{span.text}</p>
      {at !== null ? <p className="wave-measure-definition">{fill(O.atNote, { x: formatSI(at, state.xUnit, 6) })}</p> : null}
      <div className="wave-measure-scroll">
        <table aria-label={fill(O.acrossOf, { name: trace })}>
          <thead><tr>{head.map((title) => <th key={title} scope="col">{title}</th>)}</tr></thead>
          <tbody>
            {rows.map((row) => <tr key={row.key} data-run={row.key}><th scope="row">{row.label}</th>{row.values.map((v, k) => <td key={kinds[k]} className="wave-measure-value">{v.text}</td>)}</tr>)}
          </tbody>
        </table>
      </div>
      <span role="status">{note}</span>
    </section>
  );
}
