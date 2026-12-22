import { useId, useLayoutEffect, useSyncExternalStore } from "react";

/** Everything in this window that holds work which is not saved, by the name a person knows it by. The open file has its own guard
 * (App.tsx), because it can be saved from the question itself. */
const held = new Map<string, { names: readonly string[]; panel?: string }>();
const listeners = new Set<() => void>();
let all: readonly string[] = [];
const changed = () => {
  const next = names();
  if (next.length === all.length && next.every((name, index) => name === all[index])) return;
  all = next;
  listeners.forEach(listener => listener());
};
const names = (panel?: string): readonly string[] =>
  [...new Set([...held.values()].filter(entry => panel === undefined || entry.panel === panel).flatMap(entry => entry.names))];

/** What is unsaved now, for a handler that is about to throw it away. With `panel`: only what this panel holds. */
export const unsavedWork = (panel?: string): readonly string[] => panel === undefined ? all : names(panel);
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useUnsavedWork = (): readonly string[] => useSyncExternalStore(subscribe, () => all, () => all);

/** Puts the caller on the list while `unsaved` holds and it is on the page. */
export function useUnsaved(what: string | readonly string[], unsaved: boolean, panel?: string): void {
  const id = useId();
  const text = JSON.stringify(typeof what === "string" ? [what] : what);
  useLayoutEffect(() => {
    if (!unsaved) return;
    held.set(id, { names: JSON.parse(text) as string[], panel });
    changed();
    return () => { held.delete(id); changed(); };
  }, [id, text, unsaved, panel]);
}
