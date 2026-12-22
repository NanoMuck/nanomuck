import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";

/** Good news goes away by itself after this time, a finished run after the longer one; a failure stays until it is closed. */
export const GOOD_NEWS_MS = 8000, ARRIVAL_MS = 20_000;
const EDGE = 40, GAP = 8;
/** What a person may have to press next: the buttons of the lesson strip and of a dialog. */
const BUTTONS = ".tour-strip, .ui-modal-foot";

/** How far above the lower edge the box must stand to cover none of `rows` (in pixels from the top of the window). */
export function clearOf(box: { left: number; right: number; height: number }, rows: readonly { left: number; right: number; top: number; bottom: number }[], windowHeight: number): number {
  let bottom = EDGE;
  for (const row of [...rows].sort((a, b) => b.top - a.top)) {
    const lower = windowHeight - bottom, upper = lower - box.height;
    if (row.left < box.right && row.right > box.left && row.top < lower + GAP && row.bottom > upper) bottom = windowHeight - row.top + GAP;
  }
  return Math.max(EDGE, Math.min(bottom, windowHeight - box.height - GAP));
}

/** Keeps a box at the lower right clear of the buttons of the lesson strip and of a dialog: it moves above them. */
export function useClearPlace(box: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const place = () => {
      const own = box.current?.getBoundingClientRect();
      if (!own || !box.current) return;
      const rows = [...document.querySelectorAll(BUTTONS)].map(item => item.getBoundingClientRect()).filter(row => row.height > 0);
      box.current.style.bottom = `${clearOf(own, rows, window.innerHeight)}px`;
    };
    place();
    // A dialog or the strip can come while the message stands. They tell nobody, so the place is looked at again while it is shown.
    const timer = window.setInterval(place, 400);
    window.addEventListener("resize", place);
    return () => { window.clearInterval(timer); window.removeEventListener("resize", place); };
  }, [box]);
}

/**
 * The one message of the window, at the lower right. It never lies on the buttons of the lesson strip or of a dialog: it moves above them.
 * `good`: something was done. It is shown in quiet colours, read politely and goes away by itself, unless the pointer or the focus is in it.
 * `arrival`: a run finished while the person was at work. It offers the result and goes in the same way, a little later.
 */
export function Notice({ good, arrival, open, onClose, children }: { good?: boolean; arrival?: boolean; open?: { label: string; run: () => void }; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useClearPlace(box);
  useEffect(() => {
    if (!good && !arrival) return;
    const timer = window.setInterval(() => { if (!box.current?.matches(":hover, :focus-within")) close.current(); }, good ? GOOD_NEWS_MS : ARRIVAL_MS);
    return () => window.clearInterval(timer);
  }, [good, arrival]);
  return <div ref={box} className={`toast${arrival ? " arrival" : good ? " good" : ""}`} role={good || arrival ? "status" : "alert"}><span>{children}</span>
    {open && <button className="arrival-open" onClick={open.run}>{open.label}</button>}
    <button aria-label="Dismiss" onClick={onClose}>×</button></div>;
}
