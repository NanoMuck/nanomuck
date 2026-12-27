import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api } from "../api/client";
import { whenWritten } from "../api/written";
import type { ProjectInfo } from "../types";

/** What the service made (daemon/nanomuckd/layout_start.py). `missing`: Magic has no maker for them; `ideal`: they have only a value; `simulation`: sources and the like; `notice`: another Magic than the chosen one was used, or a part lies where only Magic can look or outside the project, where the check does not read it. */
export interface LayoutBegun { source: string; placed: number; missing: string[]; ideal: string[]; simulation: string[]; kept: string[]; notice?: string }

/** The result in words, with what is left to do by hand. */
export function begunText({ source, placed, missing, ideal, simulation, kept, notice }: LayoutBegun, drawing: string): string {
  const say = (names: string[], one: string, more: string) => names.length && `${names.join(", ")} ${names.length === 1 ? one : more}`;
  return [
    `${placed} ${placed === 1 ? "part" : "parts"} of ${drawing} ${placed === 1 ? "stands" : "stand"} in ${source}, with the sizes of the drawing. Open it in Magic, put the parts in place and draw the wires.`,
    missing.length && `Magic cannot make ${missing.join(", ")}. Add ${missing.length === 1 ? "it" : "them"} by hand.`,
    say(ideal, "is an ideal part and has no layout. Put a part of the process kit in its place in the drawing, and add the same part in Magic.", "are ideal parts and have no layout. Put parts of the process kit in their place in the drawing, and add the same parts in Magic."),
    say(simulation, "is only for the simulation. Move it from this drawing to the test circuit.", "are only for the simulation. Move them from this drawing to the test circuit."),
    say(kept, "was there already. It stands in the layout as you drew it.", "were there already. They stand in the layout as you drew them."),
    notice,
  ].filter(Boolean).join(" ");
}

/** What goes on in each project, for its layout settings at that time. It takes a minute, and the person may look at another project meanwhile. `why`: the words are the reason that the service gives now against a start. */
type State = { layout: string; working?: boolean; text?: string; bad?: boolean; why?: boolean };
const states = new Map<string, State>();
const watching = new Set<() => void>();
const watch = (changed: () => void) => { watching.add(changed); return () => { watching.delete(changed); }; };
const tell = (path: string, state: State | null) => { if (state) states.set(path, state); else states.delete(path); watching.forEach(changed => changed()); };

const words = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);

/** Puts the words away. The button that was pressed goes with them, so the keyboard moves on to the one before it. */
const putAway = (path: string, dismiss: HTMLButtonElement) => {
  const buttons = [...document.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  for (let at = buttons.indexOf(dismiss) - 1; at >= 0; at--) { buttons[at].focus({ preventScroll: true }); if (document.activeElement === buttons[at]) break; }
  tell(path, null);
};

/** The button that puts the parts of the drawing into a layout that is still empty. Without a drawing, or with a layout, it is not there. `strip`: it stands alone above the view.
 * `beforeStart` saves the open file: the parts get the sizes that the file on the disk has. When it fails, nothing starts. */
export function LayoutStart({ project, busy, strip = false, onStarted, beforeStart }: { project: ProjectInfo; busy: boolean; strip?: boolean; onStarted?: () => void; beforeStart?: () => Promise<void> }) {
  const [possible, setPossible] = useState(false);
  const path = project.descriptorPath;
  const layout = JSON.stringify(project.descriptor.layout ?? null);
  const kept = useSyncExternalStore(watch, () => states.get(path));
  const working = Boolean(kept?.working);
  const said = kept?.layout === layout ? kept : undefined; // a message about another layout file is no longer true
  const current = useRef(path);
  current.current = path;
  const result = useRef<HTMLParagraphElement>(null);
  const look = useCallback(() => {
    const before = states.get(path);
    void api.canStartLayout(path).then(({ possible: can, reason }) => {
      if (current.current === path) setPossible(can);
      if (!before || before.working || before !== states.get(path)) return; // something was said since this was asked
      // Words that are no longer true go. After a refusal a start may be impossible for another reason, such as a layout that was drawn meanwhile: this one is said then.
      if (can ? before.why || !before.bad : before.bad && !(before.why && before.text === reason)) tell(path, can || !reason || before.layout !== layout ? null : { layout, text: reason, bad: true, why: true });
    }, () => { if (current.current === path) setPossible(false); });
  }, [path, layout]);
  useEffect(() => { setPossible(false); }, [path]);
  useEffect(() => {
    look();
    // Another program may have saved the drawing or a layout.
    window.addEventListener("focus", look);
    const stop = whenWritten(look);
    return () => { window.removeEventListener("focus", look); stop(); };
  }, [look, layout, working]);
  const start = async () => {
    const drawing = project.descriptor.layout?.reference?.spice ?? "the drawing";
    result.current?.focus(); // the button is off while Magic works, and gone afterwards
    if (beforeStart) {
      tell(path, { layout, working: true, text: "Saving the open file first." });
      try { await beforeStart(); } catch (reason) { tell(path, { layout, text: `The layout was not started. ${words(reason)}`, bad: true }); return; }
    }
    tell(path, { layout, working: true, text: "Magic makes the parts of the drawing. This takes about a minute." });
    try {
      tell(path, { layout, text: begunText(await api.startLayoutFromDrawing(path), drawing) });
      onStarted?.();
    } catch (reason) {
      tell(path, { layout, text: words(reason), bad: true });
    }
  };
  if (!possible && !working && !said?.text) return null;
  const parts = <>
    {(possible || working) && <button type="button" disabled={busy || working} title="Magic makes every part of the drawing in its size. Placing the parts and drawing the wires stays with you." onClick={() => void start()}>{working ? "Placing the parts…" : "Start the layout from the drawing"}</button>}
    <p ref={result} tabIndex={-1} className={said?.bad ? "aw-bad" : "aw-hint"} role="status">{(working ? kept : said)?.text}</p>
    {said?.text && !working && <button type="button" onClick={event => putAway(path, event.currentTarget)}>Dismiss</button>}
  </>;
  return strip ? <div className="aw-actions">{parts}</div> : parts;
}
