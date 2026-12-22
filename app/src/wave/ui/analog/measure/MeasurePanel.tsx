/**
 * The Measure panel (MEA-01 to MEA-05; key K): one measurement at a time with its levels and thresholds, the definitions it
 * uses, a table of window statistics, the crossing list (N and Shift+N step it) and the loop-sign toggle of the margins.
 * It only shows what measure/compute.ts returned; every name is a text node.
 */
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { WaveAction } from "../../../state/actions";
import { MEASURE_KINDS, kindFits, measureActions, type MeasureKind, type MeasureState } from "../../../state/slices/analog-measure";
import { formatSI } from "../../../view/units";
import { S, fill } from "../../strings";
import { LISTED_CROSSINGS, otherTrace, parseLevel, type Measurement } from "./compute";
import type { AnalogSliceState } from "../../../state/slices/analog";

const M = S.measure;

export interface MeasurePanelProps {
  measurement: Measurement;
  measure: MeasureState;
  state: AnalogSliceState;
  dispatch(action: WaveAction): void;
  onSelect(trace: string): void;
  /** Moves cursor A to a crossing. */
  onCursor(x: number): void;
  onClose(): void;
}

function LevelField({ value, onChange }: { value: number | null; onChange(next: number | null): void }) {
  const [text, setText] = useState(value === null ? "" : String(value));
  const bad = text.trim() !== "" && parseLevel(text) === null;
  useEffect(() => { setText((old) => (parseLevel(old) === value ? old : value === null ? "" : String(value))); }, [value]);
  const apply = () => { if (!bad) onChange(text.trim() === "" ? null : parseLevel(text)); };
  return (
    <label className="wave-measure-field">
      {M.levelInput}
      <input
        type="text" inputMode="decimal" value={text} aria-invalid={bad || undefined} onChange={(event) => setText(event.target.value)} onBlur={apply}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); apply(); } }}
      />
      {bad ? <span role="alert">{M.badLevel}</span> : null}
    </label>
  );
}

function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange(next: T): void }) {
  return (
    <label className="wave-measure-field">
      {label}
      <select value={value} onChange={(event) => onChange(event.target.value as T)}>
        {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
      </select>
    </label>
  );
}

export function MeasurePanel({ measurement, measure, state, dispatch, onSelect, onCursor, onClose }: MeasurePanelProps) {
  const { params, focus } = measure;
  const kind = measurement.kind;
  const set = (patch: Partial<MeasureState["params"]>) => dispatch(measureActions.params(patch));
  const second = otherTrace(state, measurement.trace, params.other);
  // The answer to a question can lie below the edge of a short panel: it comes into view, and it is said.
  const answer = useRef<HTMLTableRowElement>(null);
  const [said, setSaid] = useState({ question: 0, text: "" });
  const { trace } = measurement;
  useEffect(() => {
    answer.current?.scrollIntoView?.({ block: "nearest" });
    const found = measurement.readings.find((r) => r.id === focus);
    setSaid({ question: measure.asked, text: found ? fill(M.said, { trace: trace ?? "", label: found.label, value: found.value }) : "" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each question, not for each step of a cursor
  }, [measure.asked, trace]);
  return (
    <section
      className="wave-measure" aria-label={M.title} data-kind={kind}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); } }}
    >
      <div className="wave-measure-head">
        <div className="wave-measure-fields">
        <Choice<MeasureKind> label={M.kindLabel} value={kind} options={MEASURE_KINDS.filter((k) => k === kind || kindFits(k, state.xUnit)).map((k) => [k, M.kinds[k]] as const)} onChange={(next) => dispatch(measureActions.open(next))} />
        {kind !== "window" && measurement.trace !== null ? (
          <Choice<string> label={M.traceLabel} value={measurement.trace} options={state.traces.map((t) => [t.name, t.name] as const)} onChange={onSelect} />
        ) : null}
        {kind === "crossings" || kind === "pulse" ? <LevelField value={params.level} onChange={(level) => set({ level })} /> : null}
        {kind === "crossings" ? (
          <Choice label={M.edgeLabel} value={params.edge} options={[["either", M.either], ["rising", M.rising], ["falling", M.falling]] as const} onChange={(edge) => set({ edge })} />
        ) : null}
        {kind === "edge" ? (
          <>
            <Choice label={M.thresholds} value={params.thresholds} options={[["10-90", M.t1090], ["20-80", M.t2080]] as const} onChange={(thresholds) => set({ thresholds })} />
            <Choice label={M.settleLabel} value={String(params.settle)} options={[["1", "1 %"], ["2", "2 %"], ["5", "5 %"]]} onChange={(settle) => set({ settle: Number(settle) })} />
            <Choice label={M.methodLabel} value={params.method} options={[["tail", M.tail], ["histogram", M.histogram]] as const} onChange={(method) => set({ method })} />
          </>
        ) : null}
        {kind === "delay" && second !== null ? (
          <Choice<string> label={M.secondTrace} value={second} options={state.traces.filter((t) => t.name !== measurement.trace).map((t) => [t.name, t.name] as const)} onChange={(other) => set({ other })} />
        ) : null}
        {kind === "response" && measurement.phi0 ? (
          <button
            type="button" className="wave-tool" aria-pressed={params.loop !== "auto"} data-action="loop-sign"
            title={measurement.phi0.used === 0 ? M.noninverting : M.inverting}
            onClick={() => set({ loop: measurement.phi0!.used === 0 ? "inverting" : "noninverting" })}
          >
            {fill(M.loopSign, { sign: measurement.phi0.used === 0 ? M.noninverting : M.inverting })}
          </button>
        ) : null}
        {kind === "response" && params.loop !== "auto" ? <button type="button" className="wave-tool" onClick={() => set({ loop: "auto" })}>{M.loopAuto}</button> : null}
        </div>
        <button type="button" className="wave-tool wave-measure-close" aria-label={M.close} title={M.close} onClick={onClose}><X size={14} aria-hidden="true" /></button>
      </div>
      {measurement.stats ? (
        <div className="wave-measure-scroll">
          <table className="wave-measure-stats" aria-label={M.kinds.window}>
            <thead>
              <tr><th scope="col">{S.analog.traceHeader}</th>{measurement.stats.headers.map((h) => <th key={h} scope="col">{h}</th>)}</tr>
            </thead>
            <tbody>
              {measurement.stats.rows.map((r) => (
                <tr key={r.trace} data-trace={r.trace} data-selected={state.selected === r.trace || undefined}>
                  <th scope="row">{r.trace}</th>{r.cells.map((cell, i) => <td key={measurement.stats!.headers[i]}>{cell}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {measurement.readings.length > 0 ? (
        <table className="wave-measure-readings" aria-label={M.readings}>
          <tbody>
            {measurement.readings.map((r) => (
              <tr key={r.id} ref={focus === r.id ? answer : undefined} data-reading={r.id} data-ok={r.ok} aria-current={focus === r.id ? "true" : undefined}>
                <th scope="row">{r.label}</th>
                <td className="wave-measure-value">{r.value}</td>
                <td className="wave-measure-note">{r.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {/* A screen reader speaks what changes in the region: each question puts its answer there anew, also the same one. */}
      <span className="wave-sr-only" role="status"><span key={said.question}>{said.text}</span></span>
      {/* What was measured and how, under the numbers: a short panel (above an open console) shows the numbers first. */}
      <div className="wave-measure-about">
        <p className="wave-measure-span">{measurement.span}</p>
        {measurement.definitions.map((text) => <p key={text} className="wave-measure-definition">{text}</p>)}
      </div>
      {measurement.crossings && measurement.crossings.length > 0 ? (
        <>
          <p className="wave-measure-definition">
            {measurement.crossings.length > LISTED_CROSSINGS ? fill(M.crossingsFirst, { n: LISTED_CROSSINGS, total: measurement.crossings.length }) : fill(M.crossingsCount, { n: measurement.crossings.length })}
          </p>
          <ol className="wave-measure-crossings" aria-label={M.crossingList}>
            {measurement.crossings.slice(0, LISTED_CROSSINGS).map((c) => (
              <li key={`${c.x}:${c.index}`}>
                <button type="button" className="wave-tool" onClick={() => onCursor(c.x)}>{fill(M.crossingAt, { edge: c.rising ? M.rising : M.falling, x: formatSI(c.x, state.xUnit, 6) })}</button>
              </li>
            ))}
          </ol>
        </>
      ) : null}
    </section>
  );
}
