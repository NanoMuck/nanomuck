import { CircleCheck, CircleX, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useUnsaved } from "../ide/unsaved";
import { Button, IconButton } from "./Button";
import { LAYER_ATTRIBUTE, focusableIn, layerProps, warnDev } from "./util";
import "./ui.css";

export type ModalSize = 480 | 640 | 880 | 1200; // the last one only for wide tables

export type ModalAction = {
  label: string;
  onSelect: () => void;
  busy?: boolean;
  /** The action cannot run yet: says why (it is the tooltip and the accessible description). */
  disabledReason?: string;
  /** A destructive action is drawn as a danger button instead of the accent one. */
  danger?: boolean;
};

export type ModalProps = {
  open: boolean;
  title: string;
  /** Called when the dialog asks to close (Escape, the close button, the scrim, the secondary button). */
  onClose: () => void;
  /** Width in px: 480 for a question, 640 for a form, 880 for a table or a preview. */
  size?: ModalSize;
  children: ReactNode;
  /** The one primary action of the dialog. */
  primary?: ModalAction;
  /** The label of the secondary button that closes the dialog, for example "Cancel". */
  secondary?: string;
  /** A second answer of a question that has two, drawn before the primary one, for example "Discard changes" beside "Save". */
  alternate?: ModalAction;
  /** What came of the last press, in plain words. It stands beside the buttons, where nothing scrolls it out of sight. */
  message?: { tone: "error" | "done"; text: string } | null;
  /** Unsaved changes: closing first asks "Discard unsaved changes?" and only then calls onClose. */
  dirty?: boolean;
  /** What closing with unsaved changes asks; say what is lost when that is more than the default. */
  discardQuestion?: string;
  closeLabel?: string;
  /**
   * The dialog cannot be dismissed right now (an import is running): says why. Escape, the scrim, the close button
   * and the secondary button do nothing and the buttons say the reason.
   */
  blockedReason?: string;
  /** Closed, the dialog and its contents stay mounted but hidden, so what is typed or loaded in it survives reopening. */
  keepMounted?: boolean;
  /** Where focus starts. By default the first control of the body, else the dialog itself. */
  initialFocus?: RefObject<HTMLElement | null>;
  testId?: string;
};

/** The open modals, bottom first. Only the top one handles keys and focus; only the bottom one dims the window. */
const stack: string[] = [];
/** Whether a dialog of this shell is open, so the window behind it is out of reach. */
export const modalOpen = (): boolean => stack.length > 0;

/**
 * The one dialog shell: a scrim, four widths, Escape closes, focus is trapped inside and returned to the opener,
 * one primary action in the footer and a named close button. It is a modal dialog (aria-modal).
 */
export function Modal({ open, title, onClose, size = 640, children, primary, secondary, alternate, message, dirty = false, discardQuestion = "Discard unsaved changes?", closeLabel = "Close dialog", blockedReason, keepMounted = false, initialFocus, testId }: ModalProps) {
  const id = useId();
  const titleId = `${id}-title`;
  const dialog = useRef<HTMLDivElement>(null);
  const scrim = useRef<HTMLDivElement>(null);
  const keepEditing = useRef<HTMLButtonElement>(null);
  const lastFocus = useRef<HTMLElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  const pressedScrim = useRef(false);
  const wasConfirming = useRef(false);
  const [confirming, setConfirming] = useState(false);
  const [stacked, setStacked] = useState(false);
  useUnsaved(title, open && dirty);

  // The opener is read while rendering: an autoFocus control of the body takes focus before any effect of the dialog runs.
  if (open && !wasOpen.current) openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  useLayoutEffect(() => { wasOpen.current = open; });

  const requestClose = () => {
    if (blockedReason) return;
    if (!dirty) { onClose(); return; }
    lastFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setConfirming(true);
  };

  useLayoutEffect(() => {
    if (!open) return;
    setStacked(stack.length > 0);
    stack.push(id);
    return () => { stack.splice(stack.indexOf(id), 1); };
  }, [open, id]);

  // A later click of a double-click counts only where its first press landed: in this dialog, and for a button or a link on that same
  // one. Otherwise the first click is what put the control under the pointer (it opened this dialog, or swapped its footer), and the
  // person has not seen what they would be answering ("Discard changes"). Heard on the window first, so a dropped click reaches nothing.
  useLayoutEffect(() => {
    if (!open) return;
    let first: { control: Element | null } | null = null; // null: the press was elsewhere, or before this dialog was open
    const controlOf = (target: Element) => target.closest("button, a[href]");
    const within = (event: Event): Element | null => (event.target instanceof Element && scrim.current?.contains(event.target) ? event.target : null);
    const press = (event: MouseEvent) => {
      if (event.detail !== 1) return;
      const target = within(event);
      first = target && { control: controlOf(target) };
    };
    const click = (event: MouseEvent) => {
      const target = event.detail >= 2 ? within(event) : null; // a key press has detail 0
      if (!target) return;
      const control = controlOf(target);
      if (first && (!control || control === first.control)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("mousedown", press, true);
    window.addEventListener("click", click, true);
    return () => { window.removeEventListener("mousedown", press, true); window.removeEventListener("click", click, true); };
  }, [open]);

  // Focus goes into the dialog when it opens and back to the opener when it closes.
  useEffect(() => {
    if (!open) return;
    const opener = openerRef.current;
    const root = dialog.current;
    // Something inside already took focus (an autofocus field, a panel that brings a section into view): keep it.
    if (root && !root.contains(document.activeElement)) {
      // A form dialog starts in its first field (not in an (i) button before it); else the first control; else the dialog.
      const body = root.querySelector<HTMLElement>(".ui-modal-body") ?? root;
      const field = body.querySelector<HTMLElement>('input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])');
      (initialFocus?.current ?? field ?? focusableIn(body)[0] ?? root).focus();
    }
    return () => { if (opener?.isConnected) opener.focus(); };
  }, [open]); // the opener is captured when the dialog opens, so the effect depends on `open` only

  useEffect(() => { if (!open) setConfirming(false); }, [open]);
  useEffect(() => {
    if (confirming) keepEditing.current?.focus();
    else if (wasConfirming.current) (lastFocus.current?.isConnected ? lastFocus.current : dialog.current)?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);

  // Focus cannot leave the dialog (a click on the page behind, a script) except into a floating layer of the kit. It goes back to the
  // control that had it: dropped on the first control, the close button, the next Enter would close the dialog.
  useEffect(() => {
    if (!open) return;
    let held = dialog.current?.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    const guard = (event: FocusEvent) => {
      const root = dialog.current;
      const target = event.target instanceof Element ? event.target : null;
      if (!root || !target || stack.at(-1) !== id) return;
      if (root.contains(target)) { held = target as HTMLElement; return; }
      if (target.closest(`[${LAYER_ATTRIBUTE}]`)) return;
      if (held && root.contains(held)) held.focus();
      if (!root.contains(document.activeElement)) (focusableIn(root)[0] ?? root).focus(); // it is gone, hidden or disabled
    };
    document.addEventListener("focusin", guard);
    return () => document.removeEventListener("focusin", guard);
  }, [open, id]);

  // Escape when focus is not inside (it fell to the page, the control that had it was removed): the top dialog still closes.
  const escapeOutside = useRef<(event: KeyboardEvent) => void>(() => undefined);
  escapeOutside.current = (event: KeyboardEvent) => {
    const root = dialog.current;
    const target = event.target instanceof Element ? event.target : null;
    if (event.key !== "Escape" || event.defaultPrevented || stack.at(-1) !== id || !root || root.contains(target)) return;
    if (target?.closest(`[${LAYER_ATTRIBUTE}]`)) return;
    event.preventDefault();
    event.stopPropagation(); // heard first and kept: a dialog underneath, a menu or a panel behind it never sees this Escape
    if (confirming) setConfirming(false); else requestClose();
  };
  useEffect(() => {
    if (!open) return;
    const listener = (event: KeyboardEvent) => escapeOutside.current(event);
    document.addEventListener("keydown", listener, true);
    return () => document.removeEventListener("keydown", listener, true);
  }, [open]);

  useEffect(() => {
    if (open && dialog.current?.querySelector('.ui-modal-body [data-variant="primary"]')) {
      warnDev(`The dialog "${title}" has a primary button in its body: the one primary action belongs in the footer (the primary prop).`);
    }
  }, [open, title]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (stack.at(-1) !== id) return;
    const root = dialog.current;
    if (event.key === "Escape" && !event.defaultPrevented) {
      event.preventDefault();
      event.stopPropagation();
      if (confirming) setConfirming(false); else requestClose();
      return;
    }
    if (event.key !== "Tab" || !root || !root.contains(event.target as Node)) return;
    const items = focusableIn(root);
    if (items.length === 0) { event.preventDefault(); root.focus(); return; }
    const active = document.activeElement;
    if (event.shiftKey && (active === items[0] || active === root)) { event.preventDefault(); items.at(-1)?.focus(); }
    else if (!event.shiftKey && active === items.at(-1)) { event.preventDefault(); items[0]?.focus(); }
  };

  if (!open && !keepMounted) return null;
  const variant = primary?.danger ? "danger" : "primary";
  const primaryButton = primary && (primary.disabledReason
    ? <Button variant={variant} disabled disabledReason={primary.disabledReason}>{primary.label}</Button>
    : <Button variant={variant} busy={primary.busy} onClick={primary.onSelect}>{primary.label}</Button>);
  const alternateButton = alternate && (alternate.disabledReason
    ? <Button variant={alternate.danger ? "danger" : "secondary"} disabled disabledReason={alternate.disabledReason}>{alternate.label}</Button>
    : <Button variant={alternate.danger ? "danger" : "secondary"} busy={alternate.busy} onClick={alternate.onSelect}>{alternate.label}</Button>);
  const secondaryButton = secondary && (blockedReason
    ? <Button disabled disabledReason={blockedReason}>{secondary}</Button>
    : <Button onClick={requestClose}>{secondary}</Button>);
  const footer = confirming
    ? <div key="confirm" className="ui-modal-foot" data-confirm="" role="group" aria-label="Unsaved changes">
        <p className="ui-modal-confirm">{discardQuestion}</p>
        <Button ref={keepEditing} onClick={() => setConfirming(false)}>Keep editing</Button>
        <Button variant="danger" onClick={onClose}>Discard changes</Button>
      </div>
    : (primary || secondary || alternate) && <div key="actions" className="ui-modal-foot">
        {secondaryButton}
        {alternateButton}
        {primaryButton}
      </div>;
  return createPortal(
    <div ref={scrim} className="ui-scrim" hidden={!open} data-clear={stacked ? "" : undefined} {...layerProps}
      onPointerDown={event => { pressedScrim.current = event.target === event.currentTarget; }}
      // Not the second click of a double-click (detail 2): its first click may be what opened this dialog.
      onClick={event => { if (pressedScrim.current && event.target === event.currentTarget && event.detail < 2) requestClose(); pressedScrim.current = false; }}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="ui-modal" data-size={size}
        data-testid={testId} style={{ width: size }} onKeyDown={onKeyDown}>
        <div className="ui-modal-head">
          <h2 id={titleId} className="ui-modal-title">{title}</h2>
          {blockedReason
            ? <IconButton label={closeLabel} icon={<X size={16} aria-hidden="true" />} disabled disabledReason={blockedReason} />
            : <IconButton label={closeLabel} icon={<X size={16} aria-hidden="true" />} onClick={requestClose} />}
        </div>
        <div className="ui-modal-body">{children}</div>
        {message && <div className="ui-modal-message" data-tone={message.tone} role={message.tone === "error" ? "alert" : "status"}>
          {message.tone === "error" ? <CircleX size={16} aria-hidden="true" /> : <CircleCheck size={16} aria-hidden="true" />}<span>{message.text}</span></div>}
        {footer}
      </div>
    </div>, document.body);
}
