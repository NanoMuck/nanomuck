import type { CSSProperties } from "react";

/** Join class names and skip the falsy parts. */
export const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

/** Join element ids for aria-describedby and friends; undefined when there is none. */
export const joinIds = (...ids: Array<string | false | null | undefined>): string | undefined => ids.filter(Boolean).join(" ") || undefined;

/** Development-time guidance (word limits, label length, a second primary action). Silent in a production build. */
export function warnDev(message: string): void {
  if (import.meta.env.DEV) console.warn(`[ui] ${message}`);
}

export const wordCount = (text: string): number => (text.trim().match(/\S+/g) ?? []).length;

/**
 * Floating layers (popover, menu, tooltip, toasts) carry this attribute so a modal dialog's focus guard lets
 * focus move into them while the dialog is open.
 */
export const LAYER_ATTRIBUTE = "data-ui-layer";
export const layerProps = { [LAYER_ATTRIBUTE]: "" } as const;

const FOCUSABLE = [
  "a[href]", "button:not([disabled])", "input:not([disabled]):not([type=\"hidden\"])", "select:not([disabled])",
  "textarea:not([disabled])", "summary", "[tabindex]:not([tabindex=\"-1\"])",
].join(",");

/** Whether the element is drawn (not display:none, not inside a closed <details>); true where the engine cannot tell (jsdom). */
function isRendered(element: HTMLElement): boolean {
  const probe = element as HTMLElement & { checkVisibility?: () => boolean };
  return typeof probe.checkVisibility === "function" ? probe.checkVisibility() : true;
}

/** The elements inside `root` that Tab can reach, in DOM order. */
export function focusableIn(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(element => !element.hidden && !element.closest("[inert]") && isRendered(element));
}

/** Whether a focus event came from the keyboard (or script), as :focus-visible says; true where the engine cannot tell. */
export function focusIsVisible(element: Element): boolean {
  try { return element.matches(":focus-visible"); } catch { return true; }
}

/**
 * Position a fixed floating layer next to a trigger rectangle. `side` is where the layer goes relative to the
 * trigger, `align` which edge it lines up with; the layer is kept 8 px away from the window edges.
 */
export function anchorStyle(rect: DOMRect, align: "start" | "end", side: "bottom" | "top", gap = 6): CSSProperties {
  const style: CSSProperties = {};
  if (side === "bottom") style.top = rect.bottom + gap; else style.bottom = Math.max(8, window.innerHeight - rect.top + gap);
  if (align === "start") style.left = Math.max(8, rect.left); else style.right = Math.max(8, window.innerWidth - rect.right);
  return style;
}

/** Choose the side and alignment that keep a layer of about `width` x `height` inside the window. */
export function fitAnchor(rect: DOMRect, width: number, height: number): { align: "start" | "end"; side: "bottom" | "top" } {
  const side = rect.bottom + height + 8 > window.innerHeight && rect.top > window.innerHeight - rect.bottom ? "top" : "bottom";
  const align = rect.left + width + 8 > window.innerWidth && rect.right - width >= 8 ? "end" : "start";
  return { align, side };
}
