import { useEffect, useState } from "react";
import { api } from "../api/client";
import { clockWords } from "../ide/clockPeriod";
import type { TimingFile } from "../ide/clockChange";
import { Button } from "../ui";
import "./one-clock.css";

const listed = (items: TimingFile["limits"]) => items.map(item => `${item.words}${item.usual ? ` (${item.usual})` : ""}`).join(", ");

/**
 * Above the text of the project's own timing file: the clock that the next build takes from it, whether the settings say another one, and
 * which of the limits of the tools' own file it has. The last is for information: nothing is wrong when one is missing.
 */
export function TimingFileNote({ descriptorPath, periodNs, text, chip, onEqual, onOpenChip }: {
  descriptorPath: string; /** The period in the settings: another one asks again. */ periodNs?: number; /** The text on screen. */ text: string;
  /** The project has a pad ring of its own. */ chip: boolean; onEqual: () => void; onOpenChip: () => void;
}) {
  const [found, setFound] = useState<TimingFile | null>(null);
  useEffect(() => {
    let wanted = true;
    const timer = window.setTimeout(() => void api.timingFile(descriptorPath, undefined, text).then(next => { if (wanted) setFound(next); }).catch(() => undefined), 400);
    return () => { wanted = false; window.clearTimeout(timer); };
  }, [descriptorPath, periodNs, text]);
  if (!found) return null;
  if (!found.used) return <div className="timing-file-note" role="note" aria-label="About this timing file">
    <p>{chip ? "The chip build does not use this file: it names the ports of the design inside, and the pins of the chip have other names." : "The chip build does not use this file. The process or the round of this project brings its own."}
      {chip && <> <Button size={28} variant="secondary" onClick={onOpenChip}>Open Chip & pads</Button></>}</p>
  </div>;
  const { clock, two, limits } = found, has = limits.filter(item => item.has), not = limits.filter(item => item.has === false), unknown = limits.filter(item => item.has === null);
  return <div className="timing-file-note" role="note" aria-label="About this timing file">
    <p>The layout and the timing checks take the clock from this file{clock?.source === "settings" ? `, and this file takes it from the settings: ${clock.periodNs} ns (${clockWords(clock.periodNs)}).`
      : clock?.clocks ? `. It has ${clock.clocks} clocks; the one of the clock port in the settings is in line ${clock.line}${clock.periodNs ? `: ${clock.periodNs} ns (${clockWords(clock.periodNs)})` : ""}.`
      : clock?.periodNs ? `: ${clock.periodNs} ns (${clockWords(clock.periodNs)}), line ${clock.line}.` : clock?.line ? `, line ${clock.line}. NanoMuck cannot read the period there.` : ". No clock was found in it."}</p>
    {two && <p className="clock-note-warn">The settings say {two.settingsNs} ns. That number counts only for making the gates. <Button size={28} variant="secondary" onClick={onEqual}>Make the clocks equal</Button></p>}
    {limits.length > 0 && <details>
      <summary>{not.length ? `${not.length} of ${limits.length} usual limits are not set here` : unknown.length ? "Some usual limits may not be set here" : "The usual limits are set here"}</summary>
      <p>This file takes the place of the timing file of the tools, with its limits.</p>
      <ul>
        {has.length > 0 && <li>This file sets: {has.map(item => item.words).join(", ")}.</li>}
        {not.length > 0 && <li>This file does not set: {listed(not)}.</li>}
        {unknown.length > 0 && <li>Not known, because this file has more commands than NanoMuck reads: {listed(unknown)}.</li>}
      </ul>
      {not.length > 0 && <p>The numbers are those of the timing file of the tools. Without such a limit the check is less strict, so a result can look better than it is. That is no error, and a limit makes no chip faster.</p>}
    </details>}
  </div>;
}
