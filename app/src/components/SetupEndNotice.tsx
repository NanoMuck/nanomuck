import { useEffect, useRef, useState } from "react";
import { setupEnd } from "../ide/setupSteps";
import type { RuntimeSetupState } from "../types";
import { modalOpen } from "../ui";
import { useClearPlace } from "./Notice";
import "./setup-progress.css";

/** How a setup ended whose window is closed. It stays until somebody reads it: setup takes long, and the person may be away. It waits while a dialog is open. */
export function SetupEndNotice({ state, onShown, onOpen, onClose }: { state: RuntimeSetupState; /** It is on the screen now. */ onShown: () => void; onOpen: () => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState(modalOpen);
  useClearPlace(box);
  // A dialog tells nobody that it opens or closes, so it is looked for.
  useEffect(() => { const timer = window.setInterval(() => setHeld(modalOpen()), 400); return () => window.clearInterval(timer); }, []);
  useEffect(() => { if (!held) onShown(); }, [held, onShown]);
  const end = setupEnd(state);
  if (held || !end) return null;
  return <div ref={box} className="toast setup-end" data-tone={end.tone} role={end.tone === "ok" ? "status" : "alert"}><span>{end.message}</span>
    <button className="arrival-open" onClick={onOpen}>Open Runtime setup</button>
    <button aria-label="Dismiss" onClick={onClose}>×</button></div>;
}
