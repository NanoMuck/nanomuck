/**
 * INT-03 in the dock shell (docs/WAVEFORM_V2.md 4.1): inside a viewer document of the workspace the tools of a wave document
 * go into the tab strip of that document (the shell's `ViewerTools`), not into a toolbar in the body. The document keeps one
 * element for its whole life and the strip adopts it while the strip is shown, so a background tab draws nothing in the body
 * and an open menu or a toggle keeps its state. `room` is the width the dock header leaves for these tools: the document is
 * often much wider, because the tabs, Cross-probe, Raw output, the (i) and the panel menu share the same row. A host that
 * passes its own `toolsHost` wins; outside the dock (a stub host, a dialog) the document draws its own toolbar, and so it does
 * where the dock header has hardly any room (`ROOM_MIN`), so the tools never crowd the tabs out or hide behind a scroll.
 */
import { useContext, useLayoutEffect, useState, type ReactNode } from "react";
import { StripContext } from "../../components/PanelTools";
import { ViewerTools } from "../../components/ViewerDocument";
import type { StripLayout } from "../ui/Strip";

export interface ShellStrip {
  /** Where the toolbar renders: the host's own element, the element for the shell strip, or null (the document draws it). */
  host: HTMLElement | null;
  /** Render this inside the document: it places the strip element in the tab strip (and measures the room). Null outside the shell. */
  slot: ReactNode;
  /** The tools are in the shell strip: compact tools that never wrap. */
  compact: boolean;
  /** The width the dock header leaves for the tools, in CSS px; null while unknown. */
  room: number | null;
}

/** Room the strip keeps free beside the tools, so the last tool never touches the edge of the group. */
const RESERVE = 16;

/** The width the dock header leaves for `tools`: the header less the natural width of the tabs and the other strip items. */
export function stripRoom(slot: HTMLElement, tools: Element | null): number | null {
  const header = slot.closest<HTMLElement>(".dv-tabs-and-actions-container");
  if (!header || header.clientWidth <= 0) return null;
  let tabs = 0;
  for (const tab of header.querySelectorAll<HTMLElement>(".dv-tab")) tabs += tab.scrollWidth;
  const actions = slot.closest<HTMLElement>(".strip-actions");
  const others = actions ? actions.scrollWidth - (tools?.getBoundingClientRect().width ?? 0) : 0;
  return Math.max(0, Math.floor(header.clientWidth - tabs - others - RESERVE));
}

/** The room a compact toolbar needs for every tool, and for the tools of the middle layout (measured in the app, see the e2e). */
export const ROOM_WIDE = 760;
export const ROOM_MEDIUM = 560;
/**
 * Below this the strip does not take the tools: the document keeps its own toolbar. Above it the tight set (about 250 px) may
 * take what it lacks from the tabs of the group, which scroll.
 */
export const ROOM_MIN = 150;

/**
 * Which tools stay in the strip: never more than the width of the document asks for, never more than the strip can hold.
 * Under the middle width the strip shows the tight set (Fit, zoom, Signals, Export, (i), `...`).
 */
export function compactLayout(room: number | null, document: StripLayout): StripLayout {
  if (room === null) return document;
  if (room < ROOM_MEDIUM || document === "narrow" || document === "tight") return "tight";
  return room >= ROOM_WIDE && document === "wide" ? "wide" : "medium";
}

export function useShellStrip(given: HTMLElement | null | undefined): ShellStrip {
  const dock = useContext(StripContext) !== null && !given;
  const [element] = useState(() => {
    const node = document.createElement("span");
    node.className = "wave-strip-host";
    return node;
  });
  const [slot, setSlot] = useState<HTMLSpanElement | null>(null);
  const [room, setRoom] = useState<number | null>(null);

  useLayoutEffect(() => {
    if (!slot) return undefined;
    slot.appendChild(element);
    const read = () => {
      const next = stripRoom(slot, element.firstElementChild);
      if (next === null) return;
      setRoom(next);
      element.style.setProperty("--strip-room", `${next}px`);
    };
    read();
    const header = slot.closest(".dv-tabs-and-actions-container");
    if (!header || typeof ResizeObserver === "undefined") return undefined;
    // The header changes with the group's width; the other two change when tabs or strip items come and go.
    const observer = new ResizeObserver(read);
    for (const target of [header, header.querySelector(".dv-tabs-container"), slot.closest(".strip-actions")]) {
      if (target) observer.observe(target);
    }
    return () => observer.disconnect();
  }, [slot, element]);

  // The slot stays in the strip also while the document draws its own toolbar: the room is measured there.
  const compact = dock && (room === null || room >= ROOM_MIN);
  return {
    host: given ?? (compact ? element : null),
    slot: dock ? <ViewerTools><span className="wave-strip-slot" ref={setSlot} /></ViewerTools> : null,
    compact,
    room: compact ? room : null,
  };
}
