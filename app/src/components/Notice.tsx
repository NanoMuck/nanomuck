import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

/** Good news goes away by itself after this time, a finished run after the longer one; a failure stays until it is closed. */
export const GOOD_NEWS_MS = 8000, ARRIVAL_MS = 20_000;
const EDGE = 40, GAP = 8, SIDE = 16;
/** What a person may have to press next: the buttons of the lesson strip, of a dialog and at the foot of a form. */
const BUTTONS = ".tour-strip, .ui-modal-foot, .candidate-actions";
/** Everything else that can be pressed or filled in. The text of the editor is not: there the message would never find a place. */
const CONTROLS = "button, input, select, textarea, a[href], summary, [role=button], [role=tab], [role=slider], [contenteditable=true]";
interface Row { left: number; right: number; top: number; bottom: number }

/** How far above the lower edge the box must stand to cover none of `rows` (in pixels from the top of the window). */
export function clearOf(box: { left: number; right: number; height: number }, rows: readonly Row[], windowHeight: number): number {
  let bottom = EDGE;
  for (const row of [...rows].sort((a, b) => b.top - a.top)) {
    const lower = windowHeight - bottom, upper = lower - box.height;
    if (row.left < box.right && row.right > box.left && row.top < lower + GAP && row.bottom > upper) bottom = windowHeight - row.top + GAP;
  }
  return Math.max(EDGE, Math.min(bottom, windowHeight - box.height - GAP));
}

/** Where the box covers nothing: at the lower right as low as it can, else at the lower left. In a window that is full of fields the buttons
 * that a person needs next (`foot`) count alone. */
export function freePlace(box: { left: number; right: number; height: number }, foot: readonly Row[], controls: readonly Row[], pane: { width: number; height: number }): { side: "right" | "left"; bottom: number } {
  const rows = [...foot, ...controls], left = { left: SIDE, right: SIDE + box.right - box.left, height: box.height };
  for (const [side, at] of [["right", box], ["left", left]] as const) {
    const bottom = clearOf(at, rows, pane.height), lower = pane.height - bottom;
    if (at.right <= pane.width && !rows.some(row => row.left < at.right && row.right > at.left && row.top < lower && row.bottom > lower - at.height)) return { side, bottom };
  }
  return { side: "right", bottom: clearOf(box, foot, pane.height) };
}

/** Whether a press at this place reaches the element: what lies behind a dialog or is scrolled away does not count. `box`: the message itself. */
function reached(element: Element, row: Row, box: Element): boolean {
  if (typeof document.elementsFromPoint !== "function") return true;
  const top = document.elementsFromPoint((row.left + row.right) / 2, (row.top + row.bottom) / 2).find(item => !box.contains(item));
  return top !== undefined && (element.contains(top) || top.contains(element) && top.matches("label, button, a, summary"));
}

/** Keeps a box at the lower right clear of what a person can press or fill in: it moves above it, else to the other side. */
export function useClearPlace(box: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    let placed = false;
    const place = () => {
      const own = box.current?.getBoundingClientRect();
      if (!own || !box.current) return;
      const node = box.current, width = own.width || own.right - own.left, right = window.innerWidth - SIDE, at = { left: right - width, right, height: own.height };
      const rows = (query: string, counts: (item: Element, row: DOMRect) => boolean) => [...document.querySelectorAll(query)].flatMap(item => { const row = item.getBoundingClientRect(); return row.height > 0 && counts(item, row) ? [row] : []; });
      const foot = rows(BUTTONS, () => true);
      // It does not run away from the pointer or the focus that is in it, unless it lies on the buttons that are needed next.
      if (placed && node.matches(":hover, :focus-within") && !foot.some(row => row.left < own.right && row.right > own.left && row.top < own.bottom && row.bottom > own.top)) return;
      const near = (row: DOMRect) => row.width > 0 && (row.right > at.left || row.left < SIDE + width);
      const { side, bottom } = freePlace(at, foot, rows(CONTROLS, (item, row) => near(row) && !item.closest(".toast, .monaco-editor") && reached(item, row, node)), { width: window.innerWidth, height: window.innerHeight });
      node.style.bottom = `${bottom}px`; node.style.left = side === "left" ? `${SIDE}px` : ""; node.style.right = side === "left" ? "auto" : "";
      placed = true;
    };
    place();
    // A dialog or the strip can come while the message stands. They tell nobody, so the place is looked at again while it is shown.
    const timer = window.setInterval(place, 400);
    window.addEventListener("resize", place);
    return () => { window.clearInterval(timer); window.removeEventListener("resize", place); };
  }, [box]);
}

/** The dialogs on the screen. One that keeps its fields stays in the page when it is closed (Modal, keepMounted). */
export const dialogs = (which = '[role="dialog"][aria-modal="true"]') => [...document.querySelectorAll(which)].filter(item => !item.closest("[hidden]"));

/** Whether a dialog that was opened after the failure stands before it. The dialogs of the first moment belong to it: they can be where it comes from. */
function useBehindDialog(failure: boolean): boolean {
  const [behind, setBehind] = useState(false), own = useRef<Element[] | null>(null);
  useEffect(() => {
    if (!failure) return;
    own.current ??= dialogs();
    const timer = window.setInterval(() => {
      const shown = dialogs();
      own.current = own.current!.filter(item => shown.includes(item)); // opened again later, it is a new one
      setBehind(shown.some(item => !own.current!.includes(item)));
    }, 400);
    return () => window.clearInterval(timer);
  }, [failure]);
  return failure && behind;
}

/**
 * The one message of the window, at the lower right. It lies on nothing that a person can press or fill in, as long as there is room elsewhere.
 * A failure waits while a dialog that was opened after it is on the screen: it speaks of something else than the fields there.
 * `good`: something was done. It is shown in quiet colours, read politely and goes away by itself, unless the pointer or the focus is in it.
 * `arrival`: a run finished while the person was at work. It offers the result and goes in the same way, a little later.
 */
export function Notice(props: { good?: boolean; arrival?: boolean; open?: { label: string; run: () => void }; onClose: () => void; children: ReactNode }) {
  return useBehindDialog(!props.good && !props.arrival) ? null : <NoticeBox {...props} />;
}

function NoticeBox({ good, arrival, open, onClose, children }: Parameters<typeof Notice>[0]) {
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
