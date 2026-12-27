import { useId, useLayoutEffect, useRef, useSyncExternalStore } from "react";

/** What a form can say and do about its changes, for a question that comes before something that needs them (openSettings.ts). */
export interface OpenForm {
  /** One line for each change, with the name of the setting before the colon: "Clock period: 12 ns instead of 10 ns". */
  changes: readonly string[];
  /** The sentence about a field that is wrong: until it is right, nothing of the form can go into the project. */
  mistake?: string | null;
  /** Why it has to wait, although nothing is wrong with it: "A build is running". */
  wait?: string | null;
  /** Its save can ask something and be cancelled: it goes into the project before the others, so that nothing else is in when the person says no. */
  asks?: boolean;
  /** The build of a single block reads it, too. The others are settings of the whole chip. */
  block?: boolean;
  /** Puts the changes into the project. False: that did not work, and the window has said why. */
  apply: () => Promise<boolean | void>;
  /** Puts the cursor in the field with the mistake. */
  show: () => void;
}

/** Everything in this window that holds work which is not saved, by the name a person knows it by. The open file has its own guard
 * (App.tsx), because it can be saved from the question itself. */
const held = new Map<string, { names: readonly string[]; panel?: string; form: () => OpenForm | undefined }>();
const listeners = new Set<() => void>();
let all: readonly string[] = [];
const changed = () => {
  const next = names();
  if (next.length !== all.length || next.some((name, index) => name !== all[index])) all = next;
  listeners.forEach(listener => listener());
};
const names = (panel?: string): readonly string[] =>
  [...new Set([...held.values()].filter(entry => panel === undefined || entry.panel === panel).flatMap(entry => entry.names))];

/** What is unsaved now, for a handler that is about to throw it away. With `panel`: only what this panel holds. */
export const unsavedWork = (panel?: string): readonly string[] => panel === undefined ? all : names(panel);
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useUnsavedWork = (): readonly string[] => useSyncExternalStore(subscribe, () => all, () => all);

/** The forms of a panel with changes, as they were drawn last, also while the panel stands behind another tab. */
export const openForms = (panel: string): (OpenForm & { id: string })[] =>
  [...held].flatMap(([id, entry]) => { const form = entry.panel === panel && entry.form(); return form ? [{ id, ...form }] : []; });
/** True as soon as a form has no changes any more, which it knows when it is drawn with the saved project. False when that does not come. */
export const letGo = (id: string, wait = 3000): Promise<boolean> => new Promise(resolve => {
  const end = (gone: boolean) => { stop(); clearTimeout(timer); resolve(gone); };
  const look = () => queueMicrotask(() => { if (!held.has(id)) end(true); }); // a form with a new name is off the list for a moment
  const stop = subscribe(look), timer = setTimeout(() => end(!held.has(id)), wait);
  look();
});

/** Puts the caller on the list while `unsaved` holds and it is on the page. */
export function useUnsaved(what: string | readonly string[], unsaved: boolean, panel?: string, form?: OpenForm): void {
  const id = useId(), latest = useRef(form);
  latest.current = form;
  const text = JSON.stringify(typeof what === "string" ? [what] : what);
  useLayoutEffect(() => {
    if (!unsaved) return;
    held.set(id, { names: JSON.parse(text) as string[], panel, form: () => latest.current });
    changed();
    return () => { held.delete(id); changed(); };
  }, [id, text, unsaved, panel]);
}

/** What is typed in a form when the project gets other settings: a value that the project changed is taken, every other one stays as typed. */
export function withSaved<T extends object>(typed: T, before: T, now: T): T {
  const next = { ...typed } as Record<string, unknown>, was = before as Record<string, unknown>, is = now as Record<string, unknown>;
  for (const key of Object.keys({ ...was, ...is })) {
    if (JSON.stringify(was[key]) === JSON.stringify(is[key])) continue;
    if (key in is) next[key] = is[key]; else delete next[key];
  }
  return next as T;
}
