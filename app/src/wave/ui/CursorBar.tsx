/**
 * The cursor readout of the status line, fitted to its width by priority (MRK-01, MRK-02): the cursor times and Δ first,
 * then the frequency and the edge count, then the values (selected rows first). An item that does not fit moves to a
 * second line that is out of view, so no value is ever cut in half; "+N more" counts the values out of view as well, and
 * the clock selector (`children`) always stays.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ReadoutPair } from "../state/selectors";
import { S, fill } from "./strings";

/** The height of the one visible line in CSS px (`.wave-fit` in wave.css). */
export const FIT_LINE_PX = 20;

/** The cursor line in the parts that may be left out one by one, from the end: B, Δ, the frequency, the edges. */
export const cursorSegments = (line: string): string[] => line.split(/(?= {2}[BΔ] )|(?= · )/);

export function CursorBar({ line, pairs, more, children }: { line: string; pairs: readonly ReadoutPair[]; more: number; children?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = useState(0);
  const measure = useCallback(() => {
    const items = Array.from(box.current?.querySelectorAll<HTMLElement>("[data-pair]") ?? []);
    setHidden(items.filter((item) => item.offsetTop >= FIT_LINE_PX).length);
  }, []);
  useLayoutEffect(measure);
  useEffect(() => {
    if (!box.current || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [measure]);
  const out = more + hidden;
  return (
    <div className="wave-cursor-bar wave-cursor-fitted">
      <div ref={box} className="wave-fit">
        <b className="wave-cursor-text">{cursorSegments(line).map((part, index) => <span key={index} className="wave-cursor-part">{part}</span>)}</b>
        {pairs.map((pair) => <span key={pair.label} data-pair="" className="wave-pair">{pair.label} = {pair.value}</span>)}
      </div>
      {out > 0 ? <span className="wave-pair wave-more">{fill(S.moreValues, { n: out })}</span> : null}
      {children}
    </div>
  );
}
