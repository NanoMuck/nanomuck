import { Fragment, useContext, useEffect, useRef, type ReactNode } from "react";
import { StripContext } from "./PanelTools";
import "./panel-strip.css";

export interface PanelView<T extends string> {
  id: T; label: string; content: ReactNode;
  /** Once shown, the view stays mounted (hidden) while another is on: for work in progress that a remount would drop. */
  keep?: boolean;
}

/**
 * One panel with sub-views behind a segmented control (specification section 1, rule 3: panels have no inner tab strip).
 * Results joins the saved outputs and the run review; Setup and health joins setup readiness and diagnostics. Only the view
 * on screen is mounted (and a `keep` view once shown), and only its tools are in the dock strip. When the view changes under the keyboard (an
 * action inside one view opens the other, and its button goes away), the focus lands on the switch for the new view.
 */
export function SwitchedPanel<T extends string>({ label, views, view, onView }: { label: string; views: readonly PanelView<T>[]; view: T; onView: (view: T) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const shown = useRef(view);
  const inside = useRef(false);
  useEffect(() => {
    if (shown.current === view) return;
    shown.current = view;
    const focused = document.activeElement;
    if (inside.current && (focused === null || focused === document.body || focused.closest(".view-kept[hidden]")))
      host.current?.querySelector<HTMLButtonElement>('.view-switch-row [aria-pressed="true"]')?.focus();
  }, [view]);
  const current = views.find(item => item.id === view) ?? views[0]!;
  const seen = useRef(new Set<T>());
  seen.current.add(current.id);
  const strip = useContext(StripContext);
  return <div ref={host} className="switched-panel" onFocus={() => { inside.current = true; }}
    onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) inside.current = false; }}>
    <div className="view-switch-row">
      <div className="dock-segmented" role="group" aria-label={label}>
        {views.map(item => <button key={item.id} type="button" aria-pressed={item.id === current.id} onClick={() => onView(item.id)}>{item.label}</button>)}
      </div>
    </div>
    <div className="view-body">{views.filter(item => item === current || (item.keep && seen.current.has(item.id))).map(item => !item.keep
      ? <Fragment key={item.id}>{item.content}</Fragment>
      : <div key={item.id} className="view-kept" hidden={item !== current}>
        <StripContext.Provider value={item === current || !strip ? strip : { ...strip, slot: null }}>{item.content}</StripContext.Provider>
      </div>)}</div>
  </div>;
}
