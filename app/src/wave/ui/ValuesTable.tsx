/**
 * The values table and the change list (ACC-03, docs/WAVEFORM_V2.md 3.3): `T` or the Table button swaps the canvas for real
 * tables, the primary screen-reader path. The first lists every shown row with its value at the cursor, when it last changed
 * and when it changes next; the second lists the changes of one row inside the view, each time a button that moves the cursor.
 * Both show at most 100 rows and a `Show more` button, and neither exists in the DOM while the canvas is shown (B10). The
 * live region of the document is here too: it announces the cursor time and the values that changed, debounced at 300 ms.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { formatTime, timeDigits } from "../model/time";
import type { DigitalModel } from "../model/types";
import { changeAt, changeTime, lowerBound, nextChange, upperBound } from "../query/digital";
import { formatValue } from "../query/radix";
import { rowValue, type RowView } from "../state/selectors";
import { S, fill } from "./strings";

export const TABLE_PAGE = 100;
export const ANNOUNCE_DELAY_MS = 300;
/** The most rows the live region compares at a cursor move. */
export const ANNOUNCE_ROWS = 500;

export interface ValuesTableProps {
  model: DigitalModel;
  views: readonly RowView[];
  /** One display label per view (the shortest unique suffix). */
  labels: readonly string[];
  cursor: number | null;
  /** The time window the change list covers: the view. */
  view: { from: number; to: number };
  selected: ReadonlySet<string>;
  /** The row whose changes the second table lists; the first signal row when none. */
  focusKey: string | null;
  onSelect(key: string): void;
  /** A change time was chosen: the cursor moves there. */
  onSeek(time: number): void;
  /** The cursor slider, which stays the one focusable control of the pane. */
  slider?: ReactNode;
}

export function ValuesTable(props: ValuesTableProps) {
  const { model, views, labels, cursor, view } = props;
  const [limit, setLimit] = useState(TABLE_PAGE);
  const [changeLimit, setChangeLimit] = useState(TABLE_PAGE);
  const rows = useMemo(() => views.map((v, i) => ({ v, label: labels[i] ?? v.label })).filter(({ v }) => v.kind === "signal" && !v.missing), [views, labels]);
  const focus = rows.find(({ v }) => v.key === props.focusKey) ?? rows.find(({ v }) => props.selected.has(v.key)) ?? rows[0] ?? null;
  const at = cursor ?? 0;
  const timeText = (ticks: number) => formatTime(ticks, model.timescale, { significant: timeDigits(ticks, view.to - view.from) });

  // The change list: the changes of one row inside the view, found by two binary searches.
  useEffect(() => { setChangeLimit(TABLE_PAGE); }, [focus?.v.key]);
  const changes = useMemo(() => {
    const store = focus?.v.store;
    if (!store || store.n === 0) return { lo: 0, hi: 0 };
    return { lo: lowerBound(model.times, store, view.from), hi: upperBound(model.times, store, view.to) };
  }, [focus, model, view.from, view.to]);
  const changeCount = changes.hi - changes.lo;

  return (
    <section className="wave-table-pane" aria-label={S.table.pane} data-table="true">
      {props.slider}
      <table className="wave-table" data-table="values">
        <caption>{fill(S.table.valuesAt, { time: cursor === null ? S.noCursor : timeText(cursor) })}</caption>
        <thead>
          <tr>
            <th scope="col">{S.table.signal}</th>
            <th scope="col">{S.table.value}</th>
            <th scope="col">{S.table.changed}</th>
            <th scope="col">{S.table.nextChange}</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, limit).map(({ v, label }) => {
            const store = v.store;
            const last = store && store.n > 0 ? changeAt(model.times, store, at) : -1;
            const next = store && store.n > 0 ? nextChange(model.times, store, at) : -1;
            return (
              <tr key={v.key} data-row={v.key} className={props.selected.has(v.key) ? "is-selected" : undefined}>
                <th scope="row">
                  <button type="button" className="wave-link" aria-current={focus?.v.key === v.key ? "true" : undefined} onClick={() => props.onSelect(v.key)}>{label}</button>
                </th>
                <td className="wave-mono">{rowValue(model, v, at).text}</td>
                <td>{store && last >= 0 ? timeText(changeTime(model.times, store, last)) : S.table.none}</td>
                <td>{store && next >= 0 ? timeText(changeTime(model.times, store, next)) : S.table.none}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.length > limit ? (
        <button type="button" className="wave-button" data-action="more-values" onClick={() => setLimit((n) => n + TABLE_PAGE)}>
          {S.table.showMore}
        </button>
      ) : null}
      {focus ? (
        <table className="wave-table" data-table="changes">
          <caption>{fill(S.table.changesOf, { name: focus.label })}</caption>
          <thead>
            <tr>
              <th scope="col">{S.table.time}</th>
              <th scope="col">{S.table.value}</th>
            </tr>
          </thead>
          <tbody>
            {changeCount === 0 ? (
              <tr><td colSpan={2}>{S.table.noChanges}</td></tr>
            ) : Array.from({ length: Math.min(changeCount, changeLimit) }, (_, k) => {
              const store = focus.v.store!;
              const i = changes.lo + k;
              const when = changeTime(model.times, store, i);
              return (
                <tr key={i}>
                  <td>
                    <button type="button" className="wave-link wave-mono" aria-label={fill(S.table.goTo, { time: timeText(when) })} onClick={() => props.onSeek(when)}>{timeText(when)}</button>
                  </td>
                  <td className="wave-mono">{formatValue(store, focus.v.width, i, focus.v.radix, focus.v.names)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : null}
      {focus && changeCount > changeLimit ? (
        <button type="button" className="wave-button" data-action="more-changes" onClick={() => setChangeLimit((n) => n + TABLE_PAGE)}>
          {S.table.showMore}
        </button>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// The live region (ACC-03)

export interface AnnouncedValue { label: string; value: string }

/** `20 ns: clk = 0, count [3:0] = 0x4`: the time, then up to four values that changed, then how many more. */
export function announcementText(time: string, changed: readonly AnnouncedValue[], limit = 4): string {
  if (changed.length === 0) return time;
  const shown = changed.slice(0, limit).map((pair) => `${pair.label} = ${pair.value}`);
  if (changed.length > limit) shown.push(fill(S.moreValues, { n: changed.length - limit }));
  return `${time}: ${shown.join(", ")}`;
}

/**
 * What the polite live region says: once the cursor time or the values have been quiet for 300 ms, the time and the values
 * that differ from the ones announced last. The first reading is only remembered, so opening a document says nothing.
 */
export function useAnnouncement(time: string, values: readonly AnnouncedValue[], delay = ANNOUNCE_DELAY_MS): string {
  const [text, setText] = useState("");
  const announced = useRef<Map<string, string> | null>(null);
  const latest = useRef({ time, values });
  latest.current = { time, values };
  useEffect(() => {
    const timer = setTimeout(() => {
      const now = latest.current;
      const before = announced.current;
      announced.current = new Map(now.values.map((pair) => [pair.label, pair.value]));
      if (before === null) return;
      setText(announcementText(now.time, now.values.filter((pair) => before.get(pair.label) !== pair.value)));
    }, delay);
    return () => clearTimeout(timer);
  }, [time, values, delay]);
  return text;
}

export function LiveRegion({ time, values }: { time: string; values: readonly AnnouncedValue[] }) {
  const text = useAnnouncement(time, values);
  return <div className="wave-sr-only wave-live" role="status" aria-live="polite" aria-atomic="true" data-live="true">{text}</div>;
}
