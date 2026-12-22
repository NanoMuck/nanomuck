import { useSyncExternalStore } from "react";

export type Answer = "yes" | "other" | "no";
export interface Question {
  title: string;
  /** What is at stake, and what would happen to it. */
  message: string;
  /** The things it is about, one line each. */
  list?: readonly string[];
  yes: string;
  /** A second way on, for a question that has two. */
  other?: string;
  /** Changes nothing. "Cancel" when it is left out. */
  no?: string;
  /** The answer that loses something. It is drawn in red, and focus starts on the button that changes nothing: Enter destroys nothing. */
  danger?: "yes" | "other";
}

/** `id`: two questions one after the other are two boxes, so focus starts anew. */
type OpenQuestion = Question & { id: number };
let asked = 0;
let open: { question: OpenQuestion; close: (answer: Answer) => void } | null = null;
const listeners = new Set<() => void>();
const show = (next: typeof open) => { open = next; listeners.forEach(listener => listener()); };

/** Asks in the one question box of the window (`AskDialog`). A newer question answers the open one with "no". `answered` runs at the
 * moment of the answer, before anything is drawn again: what the page does by itself while no question is open must know it by then. */
export function ask(question: Question, answered?: (answer: Answer) => void): Promise<Answer> {
  withdraw();
  return new Promise(resolve => show({ question: { ...question, id: ++asked }, close: value => { answered?.(value); show(null); resolve(value); } }));
}
export function answer(value: Answer): void { open?.close(value); }
/** What the question was about is gone. */
export function withdraw(): void { answer("no"); }

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const openQuestion = (): OpenQuestion | null => open?.question ?? null;
export const useQuestion = (): OpenQuestion | null => useSyncExternalStore(subscribe, openQuestion, () => null);
