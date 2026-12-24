import { useSyncExternalStore } from "react";

/**
 * The card of "Characterization & signoff" that somewhere else in the window sends one to ("Show me" of a lesson). The panel goes to
 * the tab of the card and to its button; it never starts anything. `open` is for the card with the timing paths: it only reads reports,
 * so the panel shows them at once. Asked for before the panel is open, the wish waits for it.
 */
export type CheckCardId = "lint" | "formal" | "equivalence" | "cdc" | "constraints" | "timing" | "cace" | "mc" | "review" | "signoff";

let wish: { card: CheckCardId; open?: boolean } | null = null;
const listeners = new Set<() => void>();
const set = (next: typeof wish) => { wish = next; for (const listener of [...listeners]) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export const showCheckCard = (card: CheckCardId, open = false): void => set({ card, open });
/** The panel stands at the card: the next opening of the panel is a plain one again. */
export const checkCardShown = (): void => set(null);
export const useCheckWish = () => useSyncExternalStore(subscribe, () => wish, () => null);
