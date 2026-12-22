import { useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { canRedo, canUndo, commit, createHistory, redo, undo, type History } from "../wave/state/history";
import { ignoresKey } from "../wave/state/keymap";

export interface TextHistory {
  /** The newest text, also before the window has drawn it. */
  latest(): string;
  /** A new text. Changes with the same `step` one after the other (a drag, the typing in a field) are taken back at once. */
  change(next: string, step?: string): void;
  /** The next change begins a new step: the pointer is up, the field is left. */
  endStep(): void;
  undo(): void;
  redo(): void;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** Ctrl+Z, Ctrl+Y and Ctrl+Shift+Z for the element around the whole editor; a field keeps its own Undo. */
  onKeyDown(event: KeyboardEvent): void;
}

interface Source {
  /** The file. */
  id: string;
  text: string;
  /** `back` when the text came from Undo or Redo. */
  onChange: (text: string, back: boolean) => void;
  /** Undo, Redo or another text: line numbers have moved, so what is chosen or dragged by its line must be let go. Runs while
   *  drawing too, so it may only set the state of the component that calls the hook. */
  onJump: () => void;
  /** The Undo and Redo of the menu go to this editor while it is on the screen. */
  front?: boolean;
}
interface State { id: string; history: History<string>; step?: string }

/**
 * Undo and Redo for an editor that draws in a text file. Only texts that went through `change` are in it. A text from anywhere
 * else (another file, a newer one from the disk, Discard, typing in the source) empties it: Undo would bring back an older text
 * over that one, or a text that was discarded.
 */
export function useTextHistory({ id, text, onChange, onJump, front = false }: Source): TextHistory {
  const state = useRef<State>(null!);
  state.current ??= { id, history: createHistory(text) };
  if (state.current.id !== id || state.current.history.present !== text) { state.current = { id, history: createHistory(text) }; onJump(); }
  const tell = useRef({ onChange, onJump });
  tell.current = { onChange, onJump };
  const [acts] = useState(() => {
    const go = (way: typeof undo) => {
      const history = way(state.current.history);
      if (!history) return;
      state.current = { id: state.current.id, history };
      tell.current.onJump();
      tell.current.onChange(history.present, true);
    };
    return {
      latest: () => state.current.history.present,
      change: (next: string, step?: string) => {
        const { id: file, history, step: open } = state.current;
        if (next === history.present) return;
        if (step === undefined || step !== open) state.current = { id: file, step, history: commit(history, next) };
        else if (next === history.past.at(-1)) state.current = { id: file, history: { ...history, past: history.past.slice(0, -1), present: next } };
        else state.current = { id: file, step, history: { ...history, present: next } };
        tell.current.onChange(next, false);
      },
      endStep: () => { state.current = { ...state.current, step: undefined }; },
      undo: () => go(undo), redo: () => go(redo),
    };
  });
  const onKeyDown = (event: KeyboardEvent) => {
    const key = event.key.toLowerCase();
    if (!(event.ctrlKey || event.metaKey) || event.altKey || key !== "z" && key !== "y" || ignoresKey(event.nativeEvent)) return;
    event.preventDefault(); event.stopPropagation();
    if (key === "y" || event.shiftKey) acts.redo(); else acts.undo();
  };
  useLayoutEffect(() => {
    if (!front) return;
    put(acts);
    return () => { if (inFront === acts) put(null); };
  }, [front, acts]);
  return { ...acts, canUndo: canUndo(state.current.history), canRedo: canRedo(state.current.history), onKeyDown };
}

/** The drawing that is on the screen, for the Undo and Redo of the menu. One at most, so that they never act on two editors. */
let inFront: Pick<TextHistory, "undo" | "redo"> | null = null;
const heard = new Set<() => void>();
function put(next: typeof inFront) { inFront = next; heard.forEach(listener => listener()); }
const listen = (listener: () => void) => { heard.add(listener); return () => { heard.delete(listener); }; };
export const visualUndo = () => inFront;
export const useVisualUndo = (): boolean => useSyncExternalStore(listen, () => inFront !== null);
