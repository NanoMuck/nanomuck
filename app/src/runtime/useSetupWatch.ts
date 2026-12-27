import { useEffect, useRef, useState } from "react";
import { setupEnd, setupIsActive } from "../ide/setupSteps";
import type { RuntimeSetupState } from "../types";

/** Kept from the moment a setup is seen at work until its end was shown, also while NanoMuck is closed: the service finishes a setup without it. */
const SEEN = "nanomuck.setupSeen";
const wasSeen = () => { try { return localStorage.getItem(SEEN) !== null; } catch { return false; } };
const keepSeen = (seen: boolean) => { try { if (seen) localStorage.setItem(SEEN, "1"); else localStorage.removeItem(SEEN); } catch { /* then only this window knows */ } };
const OPEN_MS = 2000, CLOSED_MS = 5000;

export interface SetupWatch {
  connected: boolean;
  /** The service says that a setup works. This window may not have its record yet: another window started it, or NanoMuck was closed meanwhile. */
  working: boolean;
  state: RuntimeSetupState | null;
  /** The setup window is open: it shows the steps and the end itself. */
  open: boolean;
  ask: () => Promise<RuntimeSetupState>;
  onState: (state: RuntimeSetupState) => void;
  /** It has just ended: what was asked before it is old. */
  onEnd: () => void;
}

/** Follows a setup that works, with its window open or closed: its record, one question at a time. `ended` is the end that no window has shown yet;
 * `shown` says that it is on the screen now, so the next start does not say it again. */
export function useSetupWatch(watch: SetupWatch): { ended: RuntimeSetupState | null; shown: () => void; dismiss: () => void } {
  const { connected, working, state, open } = watch;
  const [ended, setEnded] = useState<RuntimeSetupState | null>(null);
  const [seenBefore] = useState(wasSeen);
  const seen = useRef(seenBefore), latest = useRef(watch);
  latest.current = watch;
  const active = setupIsActive(state);
  const follow = connected && (active || working || (seenBefore && !state));
  useEffect(() => {
    if (!follow) return;
    let alive = true, timer = 0;
    const wait = () => { timer = window.setTimeout(() => void look(), latest.current.open ? OPEN_MS : CLOSED_MS); };
    const look = async () => {
      const next = await latest.current.ask().catch(() => null);
      if (!alive) return;
      if (next) latest.current.onState(next);
      wait();
    };
    if (setupIsActive(latest.current.state)) wait(); else void look();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [follow, open]);
  useEffect(() => {
    if (!state) return;
    if (active) { seen.current = true; keepSeen(true); setEnded(null); return; }
    if (!seen.current) return;
    seen.current = false;
    latest.current.onEnd();
    if (!latest.current.open && setupEnd(state)) setEnded(state); else keepSeen(false);
  }, [state, active]);
  const [actions] = useState(() => ({ shown: () => keepSeen(false), dismiss: () => { keepSeen(false); setEnded(null); } }));
  useEffect(() => { if (open && ended) actions.dismiss(); }, [open, ended, actions]);
  return { ended, ...actions };
}
