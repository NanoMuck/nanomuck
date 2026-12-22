/**
 * The edit history of a wave document (SIG-15, docs/WAVEFORM_V2.md 5.7): 50 steps of view edits (rows, radix, names,
 * colours; later lanes and expressions). Cursor moves, zoom, scrolling and loading are never in it. Pure and immutable:
 * every function returns a new history, and the present of an unchanged edit is the same object, so a no-op costs nothing.
 */
export const HISTORY_STEPS = 50;

export interface History<T> {
  readonly past: readonly T[];
  readonly present: T;
  readonly future: readonly T[];
}

export function createHistory<T>(present: T): History<T> {
  return { past: [], present, future: [] };
}

/** Records `next` as the new present; the old present goes to the undo stack, the redo stack is dropped. */
export function commit<T>(history: History<T>, next: T, limit = HISTORY_STEPS): History<T> {
  if (Object.is(next, history.present)) return history;
  const past = [...history.past, history.present];
  return { past: past.length > limit ? past.slice(past.length - limit) : past, present: next, future: [] };
}

export function undo<T>(history: History<T>): History<T> | null {
  const previous = history.past[history.past.length - 1];
  if (previous === undefined) return null;
  return { past: history.past.slice(0, -1), present: previous, future: [history.present, ...history.future] };
}

export function redo<T>(history: History<T>): History<T> | null {
  const next = history.future[0];
  if (next === undefined) return null;
  return { past: [...history.past, history.present], present: next, future: history.future.slice(1) };
}

export const canUndo = (history: History<unknown>): boolean => history.past.length > 0;
export const canRedo = (history: History<unknown>): boolean => history.future.length > 0;
