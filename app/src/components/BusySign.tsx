import { useEffect, useRef, useState } from "react";
import { useClearPlace } from "./Notice";

/** Something quick shows nothing; the seconds come when a person starts to wonder. */
export const SIGN_AFTER_MS = 400;
export const SECONDS_AFTER = 5;
const TICK_MS = 200;

/** The program has a question open. Then it waits for the person and not the other way round. */
const asking = () => document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"]') !== null;

function Sign({ text, runs }: { text: string; runs: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [waited, setWaited] = useState(0);
  const [held, setHeld] = useState(false);
  useClearPlace(box);
  useEffect(() => {
    // Timed with the clock: a window in the background gets fewer ticks.
    let last = Date.now();
    const timer = window.setInterval(() => {
      const now = Date.now(), passed = now - last, open = asking();
      last = now;
      if (!open) setWaited(before => before + passed);
      setHeld(open);
    }, TICK_MS);
    return () => window.clearInterval(timer);
  }, []);
  if (held || waited < SIGN_AFTER_MS) return null;
  const seconds = Math.floor(waited / 1000);
  return <div ref={box} className="toast busy" role="status" aria-busy="true"><span className="busy-dot" aria-hidden="true" />
    <span>{text}{seconds >= SECONDS_AFTER && <span aria-hidden="true"> {seconds} s</span>}
      {seconds >= SECONDS_AFTER && runs > 0 && <small>{runs === 1 ? "Another run is going on at the same time." : `${runs} other runs are going on at the same time.`}</small>}</span></div>;
}

/** What the window waits for now, at the lower right: nothing at first, then the words, then the seconds. `sign.id` starts the clock again. */
export function BusySign({ sign, runs = 0 }: { sign: { id: number; text: string } | null; runs?: number }) {
  return sign && <Sign key={sign.id} text={sign.text} runs={runs} />;
}
