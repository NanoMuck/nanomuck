import { useLayoutEffect } from "react";

/**
 * A button that turns grey after its press loses the focus to the page, and the next key reaches nobody. `next` says who gets it instead.
 * A browser takes the focus away before an effect runs, so the button that has it is read while the component is drawn.
 */
export function useGreyFocus(next: (button: HTMLButtonElement) => HTMLElement | SVGElement | null) {
  const held = document.activeElement;
  useLayoutEffect(() => {
    const now = document.activeElement;
    if (held instanceof HTMLButtonElement && held.disabled && (now === held || now === document.body)) next(held)?.focus({ preventScroll: true });
  });
}
