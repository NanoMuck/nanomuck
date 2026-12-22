/**
 * A context menu at a point (the row list's and the signal tree's menus): the kit's menu surface (`.ui-menu-pop`: panel,
 * border and shadow from the theme tokens), kept inside the window. It opens right of and below the point; where it does
 * not fit it flips to the other side of the point, else it is pushed inside the edge, and it scrolls inside itself when it
 * is taller than the window. It stays where its owner renders it, so focus and keyboard events stay with the owner. Where an
 * ancestor holds fixed boxes (the dock draws a panel in a transformed, paint-contained overlay), "the window" is the part of
 * that ancestor on screen, and the offsets are counted from its corner: the menu opens at the point and is never cut off.
 */
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import "../../ui/ui.css";

export const MENU_MARGIN = 8;

export interface Size { width: number; height: number }

/** The top left corner of a menu of size `menu` opened at `point` in a window of size `view`. */
export function placeMenu(point: { x: number; y: number }, menu: Size, view: Size, margin: number = MENU_MARGIN): { left: number; top: number } {
  const along = (at: number, length: number, room: number): number => {
    if (at >= margin && at + length + margin <= room) return at;
    if (at - length >= margin && at <= room - margin) return at - length;
    return Math.max(margin, Math.min(at, room - margin - length));
  };
  return { left: along(point.x, menu.width, view.width), top: along(point.y, menu.height, view.height) };
}

/** The nearest ancestor that `position: fixed` is relative to, instead of the window; null when there is none. */
export function fixedHolder(element: Element): Element | null {
  for (let node = element.parentElement; node && node !== document.documentElement; node = node.parentElement) {
    const style = getComputedStyle(node);
    const set = (value: string | undefined) => !!value && value !== "none" && value !== "normal" && value !== "auto";
    if (set(style.transform) || set(style.filter) || set(style.perspective) || set(style.containerType) || /paint|layout|strict|content/.test(style.contain ?? "")) return node;
  }
  return null;
}

/** Puts a menu that is on screen already at the point `x`, `y`, inside the window and never larger than it. */
export function openAt(element: HTMLElement, x: number, y: number): void {
  // Measured at the corner first: near the right edge the box would be squeezed and report the wrong size.
  element.style.left = "0px";
  element.style.top = "0px";
  element.style.maxHeight = "";
  const page = document.documentElement;
  const view = { left: 0, top: 0, right: page.clientWidth || window.innerWidth, bottom: page.clientHeight || window.innerHeight };
  const holder = fixedHolder(element);
  let corner = { left: 0, top: 0 };
  if (holder) {
    corner = element.getBoundingClientRect();
    const box = holder.getBoundingClientRect();
    view.left = Math.max(view.left, box.left);
    view.top = Math.max(view.top, box.top);
    view.right = Math.min(view.right, box.right);
    view.bottom = Math.min(view.bottom, box.bottom);
    element.style.maxHeight = `${Math.max(0, view.bottom - view.top - 2 * MENU_MARGIN)}px`;
  }
  const at = placeMenu({ x: x - view.left, y: y - view.top }, { width: element.offsetWidth, height: element.offsetHeight }, { width: view.right - view.left, height: view.bottom - view.top });
  element.style.left = `${at.left + view.left - corner.left}px`;
  element.style.top = `${at.top + view.top - corner.top}px`;
}

export function ContextMenu({ x, y, className, onClose, children }: { x: number; y: number; className: string; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (box.current) openAt(box.current, x, y); });
  useEffect(() => {
    window.addEventListener("resize", onClose);
    return () => window.removeEventListener("resize", onClose);
  }, [onClose]);
  // The wheel scrolls the menu, not the rows behind it.
  return <div ref={box} className={`ui-menu-pop wave-context-menu ${className}`} onWheel={(event) => event.stopPropagation()}>{children}</div>;
}
