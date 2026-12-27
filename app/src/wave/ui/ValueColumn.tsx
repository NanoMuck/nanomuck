/**
 * The value column (SIG-07, MRK-01): the value of every visible row at the cursor, a DOM column beside the canvas that never
 * scrolls with time. Only the rows in view are rendered (B10). It updates in the same React commit as the cursor. Its head
 * names the cursor it reads. A value wider than the column is elided in the middle; the whole value shows while the pointer
 * is on it or while its row has the keyboard focus (Escape puts it away). Beside a curve stand the highest and the lowest value in view.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RowValue, RowView } from "../state/selectors";
import { curveEnds } from "../query/curve";
import { RULER_HEIGHT, rowSize, rowTop, visibleRows, type PaneGeometry } from "../view/layout";
import { placeMenu } from "./ContextMenu";
import { S, fill } from "./strings";

/** The characters at the end of an elided value that always show. */
export const TAIL_CHARS = 5;
/** About how many characters of the 13 px mono face a column of `width` px holds, its padding taken off. */
export const valueRoom = (width: number): number => Math.floor((width - 16) / 7.8);

/** The whole value beside its cell, kept inside the window. */
function FullValue({ cell, text }: { cell: HTMLElement; text: string }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    element.style.left = "0px";
    element.style.top = "0px";
    const rect = cell.getBoundingClientRect();
    const at = placeMenu({ x: rect.left, y: rect.bottom }, { width: element.offsetWidth, height: element.offsetHeight }, { width: window.innerWidth, height: window.innerHeight });
    element.style.left = `${at.left}px`;
    element.style.top = `${at.top}px`;
  });
  return <div ref={box} role="tooltip" className="wave-value-full wave-mono">{text}</div>;
}

export interface ValueColumnProps {
  views: readonly RowView[];
  geometry: PaneGeometry;
  width: number;
  value: (view: RowView) => RowValue;
  /** The scale of a row that is drawn as a curve; null when no known value is in view. */
  range?: (view: RowView) => { min: number; max: number } | null;
  selected: ReadonlySet<string>;
  /** Wheel over the column scrolls the rows (4.1). */
  onScroll?: (deltaPx: number) => void;
  /** The column's head: which cursor the values are read at. */
  heading?: string;
  /** The row that has the keyboard focus: its value is shown whole when the column cuts it. */
  focusKey?: string | null;
}

export function ValueColumn({ views, geometry, width, value, range, selected, onScroll, heading = "", focusKey = null }: ValueColumnProps) {
  const { first, last } = visibleRows(geometry);
  const [hover, setHover] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const elements = useRef(new Map<string, HTMLDivElement>());
  const shownKey = hover ?? focusKey;
  useEffect(() => { setDismissed(false); }, [shownKey]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setDismissed(true); };
    document.addEventListener("keydown", escape, true);
    return () => document.removeEventListener("keydown", escape, true);
  }, []);
  const room = valueRoom(width);
  let full: { key: string; text: string } | null = null;
  const cells = [];
  for (let index = first; index < last; index++) {
    const view = views[index];
    if (!view) continue;
    const top = rowTop(geometry, index) - geometry.scrollTop;
    const scale = view.curve ? range?.(view) ?? null : null;
    const cell = view.kind === "signal" ? value(view) : { text: "", unknown: false };
    const long = cell.text.length > room;
    if (long && view.key === shownKey) full = { key: view.key, text: cell.text };
    cells.push(
      <div
        key={view.key} className={`wave-value wave-mono${selected.has(view.key) ? " is-selected" : ""}${cell.unknown ? " is-unknown" : ""}${long ? " is-long" : ""}`}
        style={{ top, height: rowSize(geometry, index) }} data-row={view.key} title={scale ? fill(S.digital.curve.range, curveEnds(scale)) : undefined}
        ref={(node) => { if (node) elements.current.set(view.key, node); else elements.current.delete(view.key); }}
        onPointerEnter={long ? () => setHover(view.key) : undefined} onPointerLeave={long ? () => setHover(null) : undefined}
      >
        {long ? (
          <>
            <span className="wave-value-head">{cell.text.slice(0, -TAIL_CHARS)}</span>
            <span className="wave-value-tail">{cell.text.slice(-TAIL_CHARS)}</span>
          </>
        ) : cell.text}
        {scale ? <span className="wave-value-max">{curveEnds(scale, room).max}</span> : null}
        {scale && scale.min < scale.max ? <span className="wave-value-min">{curveEnds(scale, room).min}</span> : null}
      </div>,
    );
  }
  const anchor = full ? elements.current.get(full.key) : undefined;
  return (
    <div className="wave-values" style={{ width }} onWheel={onScroll ? (event) => { if (!event.ctrlKey) onScroll(event.deltaY); } : undefined}>
      <div className="wave-values-head" style={{ height: RULER_HEIGHT }} title={heading}><span className="wave-values-title">{heading}</span></div>
      <div className="wave-values-body" style={{ height: Math.max(0, geometry.height - RULER_HEIGHT) }}>{cells}</div>
      {full && anchor && !dismissed ? <FullValue cell={anchor} text={full.text} /> : null}
    </div>
  );
}
