import { useEffect, useRef, type ReactNode } from "react";
import { cx } from "./util";
import "./ui.css";

/** Where a person types. The code editor takes the keys in a div with the role of a text box, or in one of its other parts. */
const typing = (place: Element | null) => Boolean(place?.matches("input:not([type=checkbox], [type=radio]), select, textarea, [contenteditable=true]") || place?.closest("[role=textbox], .monaco-editor"));

/**
 * What came of a press, directly under the button that was pressed. It stands in the page all the time and is empty without `text`:
 * a new text comes into view and takes the focus; one that was there when the page opened does not. While somebody types, it takes nothing.
 * `still`: this message is not the answer to a press here, so nothing moves for it.
 */
export function Answer({ text, tone, still = false, className, children = text }: { text: string | null; tone: "done" | "error"; still?: boolean; className?: string; children?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const last = useRef(text);
  useEffect(() => {
    const isNew = text !== null && text !== last.current;
    last.current = text;
    if (!isNew || still || typing(document.activeElement)) return;
    box.current?.scrollIntoView?.({ block: "nearest" });
    box.current?.focus({ preventScroll: true });
  }, [text, still]);
  return text === null ? null : <div ref={box} tabIndex={-1} role={tone === "error" ? "alert" : "status"} className={cx("ui-answer", className)}>{children}</div>;
}
