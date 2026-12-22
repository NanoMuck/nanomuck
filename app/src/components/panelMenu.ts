/**
 * One overflow menu per viewer header: the content of a dock panel may add its own entries to that panel's menu instead of
 * drawing a second `...` button beside it. The entries are kept per panel id; the group's header reads those of its active
 * panel. Only a host that says it draws the panel menu (`StripBinding.menu`) takes them: elsewhere the content keeps its own.
 */
import { useContext, useEffect, useRef, useSyncExternalStore } from "react";
import type { MenuEntry } from "../ui/Menu";
import { StripContext } from "./PanelTools";

const sources = new Map<string, () => MenuEntry[]>();
const listeners = new Set<() => void>();
let version = 0;
const changed = () => { version += 1; for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** What of an entry is on screen: the menu is told again only when one of these changes. */
const shown = (entry: MenuEntry): string =>
  [entry.id, "label" in entry ? entry.label : "", "disabled" in entry && entry.disabled ? 1 : 0, entry.kind === "check" && entry.checked ? 1 : 0].join("\u0001");

/** Puts `entries` into the panel menu of the surrounding dock panel. False where there is none: draw your own menu then. */
export function usePanelMenuEntries(entries: MenuEntry[]): boolean {
  const binding = useContext(StripContext);
  const panelId = binding?.menu ? binding.panelId : null;
  const latest = useRef(entries);
  latest.current = entries;
  const signature = entries.map(shown).join("\u0002");
  useEffect(() => {
    if (panelId === null || signature === "") return undefined;
    // An entry always runs the newest action of its id, also when the header last drew an older list.
    const source = () => latest.current.map((entry): MenuEntry => ("onSelect" in entry
      ? { ...entry, onSelect: () => { const now = latest.current.find((other) => other.id === entry.id); if (now && "onSelect" in now) now.onSelect(); } }
      : entry));
    sources.set(panelId, source);
    changed();
    return () => { if (sources.get(panelId) === source) { sources.delete(panelId); changed(); } };
  }, [panelId, signature]);
  return panelId !== null;
}

/** The entries the content of the panel `panelId` adds to its menu. */
export function usePanelContributions(panelId: string): MenuEntry[] {
  useSyncExternalStore(subscribe, () => version);
  return sources.get(panelId)?.() ?? [];
}
