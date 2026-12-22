import { cloneElement, useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactElement } from "react";
import { createPortal } from "react-dom";
import { anchorStyle, fitAnchor, focusIsVisible, layerProps } from "./util";
import "./ui.css";

type Target = {
  onPointerEnter?: (event: PointerEvent<HTMLElement>) => void;
  onPointerLeave?: (event: PointerEvent<HTMLElement>) => void;
  onFocus?: (event: FocusEvent<HTMLElement>) => void;
  onBlur?: (event: FocusEvent<HTMLElement>) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
};

/**
 * A visual tooltip for one element: it shows after a short hover (never for touch) and at once on keyboard focus,
 * and Escape hides it. It stands at a fixed place: a scroll that moves its element away, or a resize, hides it too.
 * It repeats what the element already says through its name or description (aria-label, aria-describedby), so it is
 * hidden from assistive technology: nothing is announced twice.
 */
export function Tooltip({ text, children, delay = 500 }: { text: string | undefined; children: ReactElement<Target>; delay?: number }) {
  const [at, setAt] = useState<DOMRect | null>(null);
  const timer = useRef(0);
  const element = useRef<HTMLElement>(null);
  const schedule = (target: HTMLElement, wait: number) => {
    window.clearTimeout(timer.current);
    element.current = target;
    timer.current = window.setTimeout(() => setAt(target.getBoundingClientRect()), wait);
  };
  const hide = () => { window.clearTimeout(timer.current); setAt(null); };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!at) return;
    // Only when the element moved: Tab scrolls a button into view first, and its tooltip then stands in the right place.
    const away = (event: Event) => {
      const now = element.current?.getBoundingClientRect();
      if (event.type === "resize" || now?.top !== at.top || now.left !== at.left) setAt(null);
    };
    window.addEventListener("resize", away);
    window.addEventListener("scroll", away, true);
    return () => { window.removeEventListener("resize", away); window.removeEventListener("scroll", away, true); };
  }, [at]);
  if (!text) return children;
  const own = children.props;
  const place = at ? fitAnchor(at, 240, 40) : null;
  return <>
    {cloneElement(children, {
      onPointerEnter: event => { own.onPointerEnter?.(event); if (event.pointerType !== "touch") schedule(event.currentTarget, delay); },
      onPointerLeave: event => { own.onPointerLeave?.(event); hide(); },
      onFocus: event => { own.onFocus?.(event); if (focusIsVisible(event.currentTarget)) schedule(event.currentTarget, 0); },
      onBlur: event => { own.onBlur?.(event); hide(); },
      onKeyDown: event => { own.onKeyDown?.(event); if (event.key === "Escape") hide(); },
    })}
    {at && place && createPortal(
      <div className="ui-tip" aria-hidden="true" {...layerProps} style={anchorStyle(at, place.align, place.side)}>{text}</div>, document.body)}
  </>;
}
