import { useLayoutEffect, useRef } from "react";

/** Asks once more about a tool. While that is under way (`waits`) the button stays at its place, so that the keyboard keeps its own. When the
 * answer is there the panel takes the keyboard over. */
export function AskAgain({ waits, onAsk }: { waits: boolean; onAsk: () => void }) {
  const ask = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = ask.current!, panel = button.closest<HTMLElement>("[data-workspace-panel]");
    return () => { if (document.activeElement === button) panel?.focus({ preventScroll: true }); };
  }, []);
  return <button ref={ask} type="button" aria-disabled={waits} onClick={waits ? undefined : onAsk}>Ask again</button>;
}

/** Above the panel of a tool that gave no answer: why, and the way to ask again. Without `why` it is asked at this moment. */
export function UnaskedTool({ name, why, onAsk }: { name: string; why: string; onAsk: () => void }) {
  return <p className="tool-unasked" role="status">{why ? `${name} could not be checked: ${why.replace(/\.$/, "")}.` : `Asking about ${name} again.`} <AskAgain waits={!why} onAsk={onAsk} /></p>;
}
