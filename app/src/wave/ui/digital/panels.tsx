/**
 * The panels of the digital features (W4): the find box (SRC-01, SRC-05), go to time (NAV-04), the marker table (MRK-06), the
 * measure panel (MEA-01), the value-names editor (FMT-05) and the clock chip of the status line (MRK-02). Each is plain DOM
 * driven by the state store; every string is in `ui/strings.ts` and every name or value is a React text node, never markup.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Menu, type MenuEntry } from "../../../ui/Menu";
import { Modal } from "../../../ui/Modal";
import { formatFrequency, formatNumber, formatTime } from "../../model/time";
import { STATE_CHARS, type DigitalModel, type StateCode } from "../../model/types";
import { measurePulse } from "../../query/measure-digital";
import { MAX_NAMES, parseNamesJson, parseNamesTable } from "../../query/radix";
import { buildRuler } from "../../render/ruler";
import { applyFind } from "../../state/commands/digital";
import type { CommandHost } from "../../state/commands/types";
import type { RowView } from "../../state/selectors";
import { digitalActions } from "../../state/slices/digital";
import { useWaveSelector, type WaveStore } from "../../state/store";
import { renameMarker } from "../../view/markers";
import { Popover } from "../../../ui/Popover";
import { S, fill, plural } from "../strings";
import { exampleValue, markerRows, markersText, parseTimeInput, type MarkerRow } from "./inputs";
import { clockCandidates } from "./readout";
import { MAX_NAME } from "./rowsOps";

const flip = (direction: "forward" | "backward"): "forward" | "backward" => (direction === "forward" ? "backward" : "forward");

// ---------------------------------------------------------------------------------------------------------------------
// Find value

export function FindBox(props: { store: WaveStore; host: CommandHost; focusToken: number; onClose(): void }) {
  const { store, host } = props;
  const D = S.digital.find;
  const find = useWaveSelector(store, (s) => s.digital.find);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, [props.focusToken]);
  const run = (direction: "forward" | "backward") => applyFind(host, direction);
  const status = find.status;
  const selection = useWaveSelector(store, (s) => s.selection);
  const chosen = find.scope === "row" ? [...selection].reverse().map((key) => host.views.find((view) => view.key === key && view.kind === "signal")).find((view) => view !== undefined) : undefined;
  return (
    <div className="wave-find wave-dock-row" role="search" aria-label={D.label}>
      <input
        ref={input} type="text" className="wave-input wave-mono" value={find.pattern} aria-label={D.input} placeholder={fill(D.placeholder, { value: exampleValue(chosen) })} spellCheck={false} autoComplete="off"
        onChange={(event) => store.dispatch(digitalActions.setFind({ pattern: event.target.value, status: null }))}
        onKeyDown={(event) => {
          if (event.key === "Enter") { event.preventDefault(); run(event.shiftKey ? flip(find.direction) : find.direction); }
          else if (event.key === "F3") { event.preventDefault(); run(event.shiftKey ? "backward" : "forward"); }
          else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); props.onClose(); }
        }}
      />
      <button
        type="button" className="wave-tool" data-find="direction" aria-label={`${D.direction}: ${find.direction === "forward" ? D.forward : D.backward}`}
        onClick={() => store.dispatch(digitalActions.setFind({ direction: flip(find.direction) }))}
      >
        {find.direction === "forward" ? D.forward : D.backward}
      </button>
      <button
        type="button" className="wave-tool" data-find="scope" aria-pressed={find.scope === "all"}
        onClick={() => store.dispatch(digitalActions.setFind({ scope: find.scope === "all" ? "row" : "all", status: null }))}
      >
        {D.allRows}
      </button>
      <button type="button" className="wave-tool" data-find="go" onClick={() => run(find.direction)}>{D.go}</button>
      <span className="wave-find-status" role="status">
        {status?.miss ? <span className="wave-find-miss">{status.miss}</span> : null}
        {status?.count ? <span className="wave-find-count">{status.count}</span> : null}
        {status?.note ? <span className="wave-find-note">{status.note}</span> : null}
        {status?.row ? <span className="wave-find-row">{fill(D.inRow, { row: status.row })}</span> : null}
      </span>
      <button type="button" className="wave-tool wave-dock-close" aria-label={D.close} onClick={props.onClose}>{D.closeMark}</button>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Go to time

export function GoToBox(props: { store: WaveStore; model: DigitalModel; onClose(): void }) {
  const D = S.digital.goto;
  const [text, setText] = useState("");
  const [problem, setProblem] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  const view = useWaveSelector(props.store, (s) => s.view);
  const pane = useWaveSelector(props.store, (s) => s.pane);
  const scale = props.model.timescale;
  const unit = useMemo(() => buildRuler({ range: view, widthPx: Math.max(1, pane.width), timescale: scale }).unit, [view, pane.width, scale]);
  const apply = () => {
    const state = props.store.getState();
    const parsed = parseTimeInput(text, scale, state.markers, unit);
    if (!parsed.ok) { setProblem(D.invalid); return; }
    const end = Math.max(0, props.model.endTime);
    // The end as it is written elsewhere may be rounded up: that text still leads to the end.
    if (parsed.ticks > end && formatTime(parsed.ticks, scale) !== formatTime(end, scale)) { setProblem(fill(D.afterEnd, { time: formatTime(end, scale) })); return; }
    const time = Math.min(Math.max(parsed.ticks, 0), end);
    props.store.dispatch({ type: "cursor/set", time, which: state.cursors.active, reveal: true });
    props.onClose();
  };
  return (
    <div className="wave-goto wave-dock-row" role="group" aria-label={D.label}>
      <input
        ref={input} type="text" className="wave-input wave-mono" value={text} size={32} aria-label={D.input} placeholder={D.placeholder} spellCheck={false} autoComplete="off"
        aria-invalid={problem ? true : undefined} aria-describedby={problem ? "wave-goto-error" : "wave-goto-unit"}
        onChange={(event) => { setText(event.target.value); setProblem(""); }}
        onKeyDown={(event) => {
          if (event.key === "Enter") { event.preventDefault(); apply(); }
          else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); props.onClose(); }
        }}
      />
      <button type="button" className="wave-tool" onClick={apply}>{D.go}</button>
      {problem ? <span id="wave-goto-error" className="wave-find-miss" role="alert">{problem}</span> : <span id="wave-goto-unit" className="wave-goto-unit">{fill(D.plain, { unit })}</span>}
      <button type="button" className="wave-tool wave-dock-close" aria-label={D.close} onClick={props.onClose}>{S.digital.find.closeMark}</button>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// The marker table

/** MRK-06: the table shows this many rows and a `Show more` row below them (B10). */
export const MARKER_PAGE = 100;

export function MarkerTable(props: {
  store: WaveStore; model: DigitalModel; renaming: number | null; onRenaming(index: number | null): void; announce(text: string): void; onClose(): void;
}) {
  const { store, model } = props;
  const D = S.digital.marker;
  const markers = useWaveSelector(store, (s) => s.markers);
  const cursors = useWaveSelector(store, (s) => s.cursors);
  const selected = useWaveSelector(store, (s) => s.digital.markerSel);
  const [shown, setShown] = useState(MARKER_PAGE);
  const cursor = cursors[cursors.active] ?? cursors.a ?? cursors.b;
  const width = useWaveSelector(store, (s) => s.view.to - s.view.from);
  const rows = useMemo(() => markerRows(markers, cursor, model.timescale, width), [markers, cursor, model.timescale, width]);
  const seek = (row: MarkerRow) => {
    const marker = markers[row.index];
    if (!marker) return;
    store.dispatch({ type: "cursor/set", time: marker.time, which: cursors.active, reveal: true });
    store.dispatch({ type: "select", keys: [], anchor: null });
    store.dispatch(digitalActions.selectMarker(row.index));
  };
  const commit = (index: number, text: string) => {
    const name = text.trim().slice(0, MAX_NAME);
    if (name !== "" && markers[index] && markers[index]!.name !== name) {
      store.dispatch({ type: "markers/set", markers: renameMarker(markers, index, name) });
      props.announce(fill(S.digital.say.markerRenamed, { name }));
    }
    props.onRenaming(null);
  };
  const copy = () => {
    try { void navigator.clipboard?.writeText(markersText(rows)).catch(() => undefined); } catch { /* no clipboard in this frame */ }
    props.announce(fill(D.copied, { n: rows.length }));
  };
  return (
    <div className="wave-marker-table wave-dock-panel" role="region" aria-label={D.title}>
      <div className="wave-dock-head">
        <h3 className="wave-dock-title">{D.title}</h3>
        <button type="button" className="wave-tool" data-marker-action="copy" onClick={copy}>{D.copy}</button>
        <button type="button" className="wave-tool wave-dock-close" aria-label={D.close} onClick={props.onClose}>{S.digital.find.closeMark}</button>
      </div>
      {rows.length === 0 ? <p className="wave-dock-empty">{D.empty}</p> : (
        <div className="wave-dock-scroll">
          <table className="wave-table">
            <caption className="wave-sr-only">{D.caption}</caption>
            <thead><tr><th scope="col">{D.name}</th><th scope="col">{D.time}</th><th scope="col">{D.dPrev}</th><th scope="col">{D.dCursor}</th></tr></thead>
            <tbody>
              {rows.slice(0, shown).map((row) => (
                <tr key={row.index} data-marker={row.index} data-selected={selected === row.index ? true : undefined}>
                  <td className="wave-marker-name" onDoubleClick={() => props.onRenaming(row.index)}>
                    {props.renaming === row.index ? (
                      <RenameField initial={row.name} label={D.renameField} onCommit={(text) => commit(row.index, text)} onCancel={() => props.onRenaming(null)} />
                    ) : row.name}
                  </td>
                  <td>
                    <button type="button" className="wave-link" aria-current={selected === row.index ? "true" : undefined} aria-label={fill(D.seek, { name: row.name })} onClick={() => seek(row)}>{row.time}</button>
                  </td>
                  <td className="wave-mono">{row.dPrev}</td>
                  <td className="wave-mono">{row.dCursor}</td>
                </tr>
              ))}
              {rows.length > shown ? (
                <tr><td colSpan={4}><button type="button" className="wave-link" data-marker-action="more" onClick={() => setShown((n) => n + MARKER_PAGE)}>{S.table.showMore}</button></td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** A text field that edits a name in place: Enter or leaving it keeps the text, Esc drops it. */
export function RenameField(props: { initial: string; label: string; onCommit(text: string): void; onCancel(): void }) {
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  const finish = (keep: boolean, text: string) => {
    if (done.current) return;
    done.current = true;
    if (keep) props.onCommit(text); else props.onCancel();
  };
  return (
    <input
      ref={input} type="text" className="wave-input wave-rename" defaultValue={props.initial} aria-label={props.label} maxLength={MAX_NAME} spellCheck={false}
      onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") { event.preventDefault(); finish(true, event.currentTarget.value); }
        else if (event.key === "Escape") { event.preventDefault(); finish(false, ""); }
      }}
      onBlur={(event) => finish(true, event.currentTarget.value)}
    />
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// The measure panel (MEA-01)

const levelWord = (level: StateCode): string => (level === 1 || level === 7 ? S.digital.measure.high : level === 0 || level === 6 ? S.digital.measure.low : STATE_CHARS[level] ?? "x");

export function MeasurePanel(props: { store: WaveStore; model: DigitalModel; views: readonly RowView[]; onClose(): void }) {
  const { store, model } = props;
  const D = S.digital.measure;
  const selection = useWaveSelector(store, (s) => s.selection);
  const cursors = useWaveSelector(store, (s) => s.cursors);
  const view = useWaveSelector(store, (s) => s.view);
  const row = useMemo(() => {
    const picked = [...selection].reverse().map((key) => props.views.find((v) => v.key === key && v.kind === "signal")).find((v) => v !== undefined);
    return picked && picked.width === 1 && !picked.missing ? picked : null;
  }, [selection, props.views]);
  const store1 = row?.store ?? null;
  const metrics = useMemo(
    () => (store1 && store1.kind === "bit" ? measurePulse(model, store1, { a: cursors.a, b: cursors.b, from: view.from, to: view.to }) : null),
    [model, store1, cursors.a, cursors.b, view.from, view.to],
  );
  const t = (ticks: number) => formatTime(ticks, model.timescale);
  const items: { id: string; label: string; value: string }[] = [];
  let note = "";
  if (metrics && metrics.mode === "pair") {
    if (metrics.cycles === undefined) note = D.noEdges;
    else {
      items.push({ id: "period", label: D.period, value: t(metrics.period!) });
      if (metrics.frequency !== undefined) items.push({ id: "frequency", label: D.frequency, value: formatFrequency(metrics.frequency) });
      items.push({ id: "duty", label: D.duty, value: `${formatNumber(metrics.duty! * 100, 3)} %` });
      items.push({ id: "high", label: D.highTime, value: t(metrics.high!) });
      items.push({ id: "low", label: D.lowTime, value: t(metrics.low!) });
      items.push({ id: "cycles", label: D.cycles, value: String(metrics.cycles) });
    }
  } else if (metrics && metrics.mode === "single" && metrics.pulse) {
    items.push({ id: "pulse", label: D.pulse, value: fill(metrics.pulse.open ? D.pulseOpen : D.pulseOf, { width: t(metrics.pulse.width), level: levelWord(metrics.pulse.level) }) });
  } else if (metrics && metrics.mode === "window") {
    if (metrics.periodMin === undefined) note = D.fewEdges;
    else {
      items.push({ id: "min", label: D.periodMin, value: t(metrics.periodMin) });
      items.push({ id: "mean", label: D.periodMean, value: t(metrics.periodMean!) });
      items.push({ id: "max", label: D.periodMax, value: t(metrics.periodMax!) });
      items.push({ id: "cycles", label: D.cycles, value: String(metrics.cycles ?? 0) });
    }
  }
  const unknown = metrics?.unknownTransitions ?? 0;
  return (
    <div className="wave-measure wave-dock-panel" role="region" aria-label={D.title}>
      <div className="wave-dock-head">
        <h3 className="wave-dock-title">{row ? fill(D.titleOf, { name: row.label }) : D.title}</h3>
        {!row ? <p className="wave-dock-empty">{D.pick}</p> : (
          <>
            {note ? <p className="wave-dock-empty">{note}</p> : null}
            {items.length > 0 ? (
              <dl className="wave-measure-list">
                {items.map((item) => (<div key={item.id} className="wave-measure-row" data-metric={item.id}><dt>{item.label}</dt><dd className="wave-mono">{item.value}</dd></div>))}
              </dl>
            ) : null}
            {unknown > 0 ? <p className="wave-measure-unknown" role="status">{unknown === 1 ? D.unknownOne : fill(D.unknownN, { n: unknown })}</p> : null}
            <Popover label={D.about}><p>{D.definitions}</p>{metrics?.mode === "pair" ? <p>{D.pairDefinition}</p> : null}</Popover>
          </>
        )}
        <button type="button" className="wave-tool wave-dock-close" aria-label={D.close} onClick={props.onClose}>{S.digital.find.closeMark}</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// The value-names editor (FMT-05)

/** A file's text: `text()` where the browser has it, a `FileReader` where it does not. */
function readText(file: File): Promise<string> {
  if (typeof file.text === "function") return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

const namesToText = (names: Record<string, string> | null): string =>
  Object.entries(names ?? {}).sort((a, b) => (BigInt(a[0]) < BigInt(b[0]) ? -1 : BigInt(a[0]) > BigInt(b[0]) ? 1 : 0)).map(([value, name]) => `${value} ${name}`).join("\n");

export function NamesDialog(props: { store: WaveStore; row: RowView; onClose(): void; announce(text: string): void }) {
  const D = S.digital.names;
  const { row } = props;
  const [text, setText] = useState(() => namesToText(row.names));
  const [problem, setProblem] = useState("");
  /** The line that is being typed, 0 for none: that it is not finished is no mistake yet. */
  const [typing, setTyping] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const parsed = useMemo(() => parseNamesTable(text, row.width), [text, row.width]);
  const wrong = parsed.errors.find((error) => error.kind !== "form" || error.line !== typing);
  const told = problem || (wrong ? fill(wrong.kind === "wide" ? D.tooWide : wrong.kind === "many" ? D.tooMany : D.badLine, { line: wrong.line, value: wrong.value ?? "", n: row.width, max: MAX_NAMES }) : "");
  const apply = () => {
    if (parsed.errors.length > 0) { setProblem(""); setTyping(0); return; }
    const names = Object.keys(parsed.names).length > 0 ? parsed.names : undefined;
    props.store.dispatch({ type: "rows/names", key: row.key, names });
    props.announce(names ? fill(D.applied, { n: Object.keys(names).length, name: row.label }) : fill(D.cleared, { name: row.label }));
    props.onClose();
  };
  const importFile = async (file: File | undefined) => {
    if (!file) return;
    let content = "";
    try { content = await readText(file); } catch { setProblem(D.importFailed); return; }
    const parsed = parseNamesJson(content, row.path);
    if (!parsed || Object.keys(parsed.names).length === 0) { setProblem(fill(D.noneFor, { path: row.path })); return; }
    setText(namesToText(parsed.names));
    setProblem("");
    setTyping(0);
    props.announce(fill(D.imported, { n: Object.keys(parsed.names).length }));
  };
  return (
    <Modal
      open title={fill(D.title, { name: row.label })} size={640} onClose={props.onClose} secondary={D.cancel} initialFocus={area}
      primary={{ label: D.apply, onSelect: apply }}
    >
      <p className="wave-names-hint">{D.hint}</p>
      <textarea
        ref={area} className="wave-input wave-mono wave-names-text" rows={8} value={text} aria-label={D.field} placeholder={D.placeholder} spellCheck={false}
        onChange={(event) => { setText(event.target.value); setProblem(""); setTyping(event.target.value.slice(0, event.target.selectionStart).split("\n").length); }}
        onBlur={() => setTyping(0)}
      />
      <div className="wave-names-actions">
        <label className="wave-tool wave-file">
          {D.import}
          <input type="file" accept=".json,application/json" className="wave-sr-only" aria-label={D.import} onChange={(event) => { void importFile(event.target.files?.[0]); event.target.value = ""; }} />
        </label>
        <button type="button" className="wave-tool" onClick={() => { setText(""); setProblem(""); }}>{D.clear}</button>
        <span className="wave-names-count">{plural(Object.keys(parsed.names).length, D.nameOne, D.nameMany)}</span>
      </div>
      {told ? <p className="wave-find-miss" role="alert">{told}</p> : null}
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// The clock chip (MRK-02)

/** `clock: clk` in the status line; a menu changes the row the second cursor counts edges of. */
export function ClockChip(props: { views: readonly RowView[]; clock: RowView | null; onPick(key: string): void }) {
  const { clock } = props;
  if (!clock) return null;
  const entries: MenuEntry[] = clockCandidates(props.views).map((view) => ({
    kind: "check", id: view.key, label: view.label, checked: view.key === clock.key, onSelect: () => props.onPick(view.key),
  }));
  return <Menu label={S.digital.clockMenu} trigger={fill(S.clock, { name: clock.label })} entries={entries} align="start" triggerClassName="wave-chip wave-clock" />;
}
