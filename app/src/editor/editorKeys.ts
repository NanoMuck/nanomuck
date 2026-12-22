import type * as Monaco from "monaco-editor";
import { useEffect, useSyncExternalStore } from "react";
import { languageForPath } from "../project/tree";

/**
 * The keys that mean one thing in the text and another in the window around it.
 * - F1 and "Command Palette" of the text's right-click menu open the search of the window, not Monaco's own list of commands.
 * - Ctrl+M switches whether Tab leaves the text: without a mouse there is no other way out. Monaco keeps that switch to itself
 *   and shows nothing, so it is kept here, and the status bar says it (TabSign).
 */
let leaves = false, texts = 0;
const listeners = new Set<() => void>();
const tell = () => { for (const listener of listeners) listener(); };
const watch = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** Tab moves on to the next control instead of indenting. */
export const useTabLeaves = () => useSyncExternalStore(watch, () => leaves);
/** The same, while a text is on the screen. */
export const useTabSign = () => useSyncExternalStore(watch, () => leaves && texts > 0);
/** A text that one can type in is on the screen as long as its component is. */
export const useTextOnScreen = () => useEffect(() => { texts += 1; tell(); return () => { texts -= 1; tell(); }; }, []);

/** Monaco takes the command that was registered last. Call it once, for all editors. */
export function installEditorKeys(monaco: Pick<typeof Monaco, "editor">) {
  // The window decides what F1 does (SHORTCUTS in ide/commands.ts).
  monaco.editor.addCommand({ id: "editor.action.quickCommand", run: () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "F1" })); } });
  monaco.editor.addCommand({ id: "editor.action.toggleTabFocusMode", run: () => { leaves = !leaves; tell(); } });
}

const NAMES: Record<string, string> = { v: "Verilog", vh: "Verilog", sv: "Verilog", svh: "Verilog", md: "Markdown", py: "Python" };
/** Whether "Format document" can do anything with this file, else why not. Of the languages of project/tree.ts Monaco formats JSON. */
export function canFormat(path: string | null): true | string {
  if (path === null || languageForPath(path) === "json") return true;
  const name = path.split(/[\\/]/).at(-1)!, ending = name.includes(".") ? name.split(".").at(-1)!.toLowerCase() : "";
  return `There is no formatter for ${NAMES[ending] ?? (ending ? `.${ending}` : "these")} files yet.`;
}
