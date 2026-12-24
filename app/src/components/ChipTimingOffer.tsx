import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { ChipPlanResult, ClockSource, ProjectInfo } from "../types";
import { Button } from "../ui";
import "./one-clock.css";

/**
 * In Chip & pads, below the message that the timing file names the ports of the design inside: the same file with the names of the pads.
 * The text is shown first. The button writes it as a new file and makes it the timing file of the project; the old one stays. Then it says
 * which clock the chip has.
 */
export function ChipTimingOffer({ project, made, clock, blocked, beforeSave, save, onEqual }: {
  project: ProjectInfo; made: ChipPlanResult["timingFile"]; /** Why it cannot be written now. */ blocked?: string;
  /** Refuses while the editor holds text that is not saved. */ beforeSave: () => Promise<void>;
  /** Saves the project with this timing file. */ save: (sdc: string) => Promise<void>;
  /** The clock of the next chip build, once it was looked at with the timing file of now. */ clock?: ClockSource | null; /** Asks which of two clocks the chip shall have. */ onEqual?: () => Promise<void> | void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null), said = useRef<HTMLParagraphElement>(null);
  const { asic } = project.descriptor, period = asic?.clock?.periodNs, inUse = done !== null && asic?.sdc === done;
  const two = clock?.source === "sdc" && Boolean(clock.periodNs) && period !== undefined && clock.periodNs !== period;
  // The pressed button is gone then, with what it was about: the cursor goes to what happened.
  useEffect(() => { if (inUse && document.activeElement === document.body) said.current?.focus(); }, [inUse, two]);
  if (inUse && made?.from !== done) return <div className="chip-timing-done">
    <p role="status" tabIndex={-1} ref={said}>{done} is the timing file now.{!clock ? "" : clock.source === "settings" ? ` The chip gets the clock of the settings: ${clock.periodNs} ns.`
      : clock.clocks ? " The chip gets its clocks from this file." : ` The chip gets the clock of this file${clock.periodNs ? `: ${clock.periodNs} ns` : ""}.`}</p>
    {two && <p className="clock-note-warn">The settings say {period} ns. That number counts only for making the gates. {onEqual && <Button size={28} variant="secondary" onClick={() => void onEqual()}>Make the clocks equal</Button>}</p>}
  </div>;
  if (!made) return null;
  const write = async () => {
    setBusy(true); setProblem(null);
    let written = false;
    try {
      await beforeSave();
      await api.fileOperation(project.descriptorPath, "create_file", made.path); // refuses a file that is there
      written = true;
      await api.writeFile(project.root, made.path, made.text, "");
      await save(made.path);
      setDone(made.path);
    } catch (reason) { setProblem(`${reason instanceof Error ? reason.message : String(reason)}${written ? ` The file ${made.path} was made, but the project does not use it yet.` : ""}`); } finally { setBusy(false); }
  };
  return <details className="chip-timing-offer">
    <summary>Make a timing file for the pads</summary>
    <p>NanoMuck can write {made.from} again with the names of the pads. Read the text, then use it. {made.from} stays as it is.</p>
    {made.outside && <p>What drives the pads and what they drive comes from this window (I/O timing assumptions): the lines for that in {made.from} are for ports inside the chip.</p>}
    {made.periodNs && period !== undefined && made.periodNs !== period && <p>With this file the chip gets a clock of {made.periodNs} ns. The settings say {period} ns.{onEqual && " You can make them equal afterwards."}</p>}
    {made.left.length > 0 && <><p>Left out, because these ports have no pad:</p><ul>{made.left.map(line => <li key={line}><code>{line}</code></li>)}</ul></>}
    <pre aria-label={`Text of ${made.path}`} tabIndex={0}>{made.text}</pre>
    {problem && <p role="alert" className="runtime-error">{problem}</p>}
    <button disabled={busy || blocked !== undefined} title={blocked} onClick={() => void write()}>{busy ? "Writing…" : `Write ${made.path} and use it`}</button>
    {blocked && <small>{blocked}</small>}
  </details>;
}
