import { CircleCheck, CircleX, Info, TriangleAlert, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type FocusEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button, IconButton } from "./Button";
import { layerProps } from "./util";
import "./ui.css";

export type ToastKind = "info" | "success" | "warning" | "error";

export type ToastInput = {
  /** Showing a toast with the id of a live one replaces it (and restarts its timer). */
  id?: string;
  kind?: ToastKind;
  title: string;
  message?: string;
  action?: { label: string; onSelect: () => void };
  /** How long a non-error toast stays; errors stay until dismissed. */
  durationMs?: number;
};

export type ToastRecord = {
  id: string;
  kind: ToastKind;
  title: string;
  message?: string;
  action?: { label: string; onSelect: () => void };
  durationMs: number;
  createdAt: number;
};

export type ToastApi = {
  /** Show a toast and return its id. */
  show: (toast: ToastInput) => string;
  dismiss: (id: string) => void;
  clear: () => void;
};

export const MAX_VISIBLE_TOASTS = 3;
export const DEFAULT_TOAST_MS = 6000;

const ToastContext = createContext<ToastApi | null>(null);

/** `toast.show({...})`, from anywhere below a ToastProvider. */
export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error("useToast needs a ToastProvider above it");
  return api;
}

/**
 * Keep at most `max` toasts visible. A toast that is not an error never displaces an error: when the list is too
 * long the oldest non-error toast is dropped (the newcomer itself when only errors are showing). Errors that do
 * not fit wait, in order, until a visible one is dismissed.
 */
export function settleToasts(list: ToastRecord[], max: number): ToastRecord[] {
  let next = list;
  while (next.length > max) {
    const drop = next.findIndex(item => item.kind !== "error");
    if (drop === -1) break;
    next = next.filter((_, index) => index !== drop);
  }
  return next;
}

const ICONS = { info: Info, success: CircleCheck, warning: TriangleAlert, error: CircleX } as const;

export function ToastProvider({ children, max = MAX_VISIBLE_TOASTS, durationMs = DEFAULT_TOAST_MS, onError }: {
  children: ReactNode;
  max?: number;
  durationMs?: number;
  /** Called once for every error toast when it is shown, so the Problems list can mirror it. */
  onError?: (toast: ToastRecord) => void;
}) {
  const [items, setItems] = useState<ToastRecord[]>([]);
  const sequence = useRef(0);
  const report = useRef(onError);
  useEffect(() => { report.current = onError; });

  const show = useCallback((input: ToastInput) => {
    const record: ToastRecord = {
      id: input.id ?? `toast-${++sequence.current}`, kind: input.kind ?? "info", title: input.title, message: input.message,
      action: input.action, durationMs: input.durationMs ?? durationMs, createdAt: Date.now(),
    };
    setItems(list => {
      const at = list.findIndex(item => item.id === record.id);
      return settleToasts(at >= 0 ? list.map((item, index) => index === at ? record : item) : [...list, record], max);
    });
    if (record.kind === "error") report.current?.(record);
    return record.id;
  }, [max, durationMs]);
  const dismiss = useCallback((id: string) => setItems(list => list.filter(item => item.id !== id)), []);
  const clear = useCallback(() => setItems([]), []);
  const api = useMemo<ToastApi>(() => ({ show, dismiss, clear }), [show, dismiss, clear]);

  const visible = items.slice(0, max);
  const render = (toast: ToastRecord) => <ToastItem key={`${toast.id}:${toast.createdAt}`} toast={toast} onDismiss={dismiss} />;
  return <ToastContext.Provider value={api}>
    {children}
    {createPortal(
      <div className="ui-toast-viewport" role="region" aria-label="Notifications" {...layerProps}>
        <div className="ui-toast-region" role="status" aria-live="polite" aria-atomic="false">{visible.filter(toast => toast.kind !== "error").map(render)}</div>
        <div className="ui-toast-region" role="alert" aria-live="assertive" aria-atomic="false">{visible.filter(toast => toast.kind === "error").map(render)}</div>
      </div>, document.body)}
  </ToastContext.Provider>;
}

function ToastItem({ toast, onDismiss }: { toast: ToastRecord; onDismiss: (id: string) => void }) {
  const Icon = ICONS[toast.kind];
  const sticky = toast.kind === "error";
  const timing = useRef({ left: toast.durationMs, startedAt: 0, timer: 0, paused: false, hover: false, focus: false });
  const start = () => {
    const state = timing.current;
    window.clearTimeout(state.timer);
    state.paused = false;
    state.startedAt = Date.now();
    state.timer = window.setTimeout(() => onDismiss(toast.id), state.left);
  };
  const hold = () => {
    const state = timing.current;
    if (state.paused) return;
    window.clearTimeout(state.timer);
    state.paused = true;
    state.left = Math.max(1500, state.left - (Date.now() - state.startedAt));
  };
  // A toast waits while the pointer is over it or focus is inside it, so it can be read and used; then it resumes.
  const sync = () => {
    if (sticky) return;
    const state = timing.current;
    if (state.hover || state.focus) hold(); else if (state.paused) start();
  };
  useEffect(() => {
    if (sticky) return;
    start();
    return () => window.clearTimeout(timing.current.timer);
  }, []); // one timer per shown toast; a replaced toast is a new item (see the key in ToastProvider)
  return <div className="ui-toast" data-kind={toast.kind}
    onPointerEnter={() => { timing.current.hover = true; sync(); }} onPointerLeave={() => { timing.current.hover = false; sync(); }}
    onFocus={() => { timing.current.focus = true; sync(); }}
    onBlur={(event: FocusEvent<HTMLDivElement>) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) { timing.current.focus = false; sync(); } }}>
    <Icon className="ui-toast-icon" size={16} aria-hidden="true" />
    <div className="ui-toast-text">
      <p className="ui-toast-title">{toast.title}</p>
      {toast.message && <p className="ui-toast-message">{toast.message}</p>}
    </div>
    {toast.action && <Button variant="ghost" onClick={() => { toast.action?.onSelect(); onDismiss(toast.id); }}>{toast.action.label}</Button>}
    <IconButton label="Dismiss notification" icon={<X size={16} aria-hidden="true" />} onClick={() => onDismiss(toast.id)} />
  </div>;
}
