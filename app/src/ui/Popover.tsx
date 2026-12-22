import { Info } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Tooltip } from "./Tooltip";
import { anchorStyle, cx, fitAnchor, focusableIn, layerProps, warnDev, wordCount } from "./util";
import "./ui.css";

/** An explanation is short: more than this and a development warning asks to cut it and link the rest. */
export const POPOVER_MAX_WORDS = 40;

export type PopoverProps = {
  /** Accessible name of the trigger and of the popup, for example "About clock period". */
  label: string;
  /** The explanation: at most 40 words. */
  children: ReactNode;
  /** Shows the documentation page that says the rest, inside the app: a link would open nothing in the desktop window. */
  onDocs?: () => void;
  docsLabel?: string;
  /** A custom face for the trigger; the default is the (i) mark, named by `label`. */
  trigger?: ReactNode;
  /** Start open (for tests and screenshots). Focus is only moved when the user opens it. */
  defaultOpen?: boolean;
  /** Name the (i) by hidden text and not by aria-label: for a mark beside a field, so that only the field is labelled with the field's name. */
  nameAsText?: boolean;
  className?: string;
  /** A list or a form in a popup (the layers of a layout viewer) rather than an explanation: wider, scrolls, and has no word limit. */
  panel?: boolean;
};

/**
 * A small non-modal popup opened from a button (click, Enter or Space). Focus moves into it; Escape closes it and
 * returns focus to the button; Tab out of it, a press outside, a scroll or a resize close it too. Closed by a scroll or a
 * resize, it gives focus back as well when it had it: else the focus falls to the page behind.
 */
export function Popover({ label, children, onDocs, docsLabel = "Read more", trigger, defaultOpen = false, nameAsText = false, className, panel = false }: PopoverProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const userOpened = useRef(false);
  const popupId = useId();

  const close = (restoreFocus: boolean) => { setOpen(false); if (restoreFocus) button.current?.focus(); };
  const toggle = () => { userOpened.current = !open; setOpen(!open); };

  useLayoutEffect(() => { setAnchor(open ? button.current?.getBoundingClientRect() ?? null : null); }, [open]);

  useEffect(() => { if (open && anchor && userOpened.current) popup.current?.focus(); }, [open, anchor]);

  useEffect(() => {
    if (!panel && typeof children === "string" && wordCount(children) > POPOVER_MAX_WORDS) {
      warnDev(`The "${label}" popover has ${wordCount(children)} words; the limit is ${POPOVER_MAX_WORDS}. Say it shorter and link the rest.`);
    }
  }, [children, label, panel]);
  useEffect(() => {
    if (panel || !open || !anchor || typeof children === "string") return;
    const body = popup.current?.querySelector<HTMLElement>(".ui-pop-body");
    const words = wordCount(body ? body.innerText ?? body.textContent ?? "" : ""); // innerText separates blocks (jsdom has none)
    if (words > POPOVER_MAX_WORDS) warnDev(`The "${label}" popover has ${words} words; the limit is ${POPOVER_MAX_WORDS}. Say it shorter and link the rest.`);
  }, [open, anchor, children, label, panel]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      const target = event.target as Node | null;
      if (target && (popup.current?.contains(target) || button.current?.contains(target))) return;
      setOpen(false);
    };
    const away = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && popup.current?.contains(target)) return;
      // A scroll that does not move the trigger (a console that keeps streaming) must not close it; one that does, or a resize, does.
      if (event.type === "scroll" && target instanceof Element && !target.contains(button.current)) return;
      if (popup.current?.contains(document.activeElement)) button.current?.focus({ preventScroll: true });
      setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", away);
    window.addEventListener("scroll", away, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", away);
      window.removeEventListener("scroll", away, true);
    };
  }, [open]);

  const onTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); close(true); }
  };
  const onPopupKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); return; }
    if (event.key !== "Tab" || !popup.current) return;
    const items = focusableIn(popup.current);
    const active = document.activeElement;
    if (event.shiftKey ? active === popup.current || active === items[0] : items.length === 0 || active === items.at(-1)) {
      // Leaving the popup: land on the trigger, so the browser continues from there (forward) or stays on it (back).
      button.current?.focus();
      if (event.shiftKey) event.preventDefault();
      setOpen(false);
    }
  };

  const place = anchor ? fitAnchor(anchor, panel ? 340 : 300, panel ? 360 : 160) : null;
  return <>
    <Tooltip text={trigger ? undefined : label}>
      <button ref={button} type="button" className={cx("ui-info", className)} data-custom={trigger ? "" : undefined}
        aria-label={trigger || nameAsText ? undefined : label} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? popupId : undefined}
        onClick={toggle} onKeyDown={onTriggerKeyDown}>
        {trigger ?? <><Info size={16} aria-hidden="true" />{nameAsText && <span className="ui-sr-only">{label}</span>}</>}
      </button>
    </Tooltip>
    {open && anchor && place && createPortal(
      <div ref={popup} id={popupId} role="dialog" aria-label={label} tabIndex={-1} className={cx("ui-pop", panel && "ui-pop-panel")} {...layerProps}
        style={anchorStyle(anchor, place.align, place.side)} onKeyDown={onPopupKeyDown}>
        <div className="ui-pop-body">{children}</div>
        {/* Focus goes back to the trigger before the page opens, so whatever shows it can return focus there. */}
        {onDocs && <button type="button" className="ui-pop-docs" onClick={() => { close(true); onDocs(); }}>{docsLabel}</button>}
      </div>, document.body)}
  </>;
}
