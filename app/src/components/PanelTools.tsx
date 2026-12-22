import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { DocPage } from "../ide/docs";
import { Explain } from "./Prose";
import "./panel-strip.css";

/**
 * Where a panel's own tools go: the right side of the tab strip of the dock group that holds it. `slot` is null while the
 * panel is a background tab. A panel rendered outside the workspace (a dialog, a unit test) has no binding.
 */
export interface StripBinding {
  slot: HTMLElement | null;
  panelId: string;
  /** The host draws a menu for this panel and takes entries from its content (panelMenu.ts). */
  menu?: boolean;
}
export const StripContext = createContext<StripBinding | null>(null);

/**
 * The tools of a panel (refresh, export, status) and its (i), shown on the right side of the dock tab strip.
 * Outside the dock there is no strip, so the same controls render as a slim toolbar in the panel itself.
 * The (i) is the kit's popover: what the panel is for in 40 words at most, and `infoDocs` for the page that says the rest.
 */
export function PanelTools({ children, info, infoLabel = "About this panel", infoDocs }: { children?: ReactNode; info?: ReactNode; infoLabel?: string; infoDocs?: DocPage }) {
  const binding = useContext(StripContext);
  const body = <>{children}{info ? <Explain label={infoLabel} docs={infoDocs} strip>{info}</Explain> : null}</>;
  if (!binding) return <div className="panel-tools" role="toolbar" aria-label="Panel tools">{body}</div>;
  return binding.slot ? createPortal(body, binding.slot) : null;
}
