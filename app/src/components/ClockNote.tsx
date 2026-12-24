import { clockNote, clockWords } from "../ide/clockPeriod";
import type { ClockSource } from "../types";
import "./clock-note.css";

const SHOWN = "When you save another number here, NanoMuck shows you the line of the file first.";

/**
 * Below the field of a clock period: the same as a frequency, a word of warning when it is far beyond the process, and the file that
 * counts more than the field. It is text only, because the field's label can hold it.
 */
export function ClockNote({ kit, ns, clock, sdc }: { kit?: string | null; ns: number | null; /** What the next build takes. */ clock?: ClockSource | null; /** The timing file of the project, when nobody has looked into it. */ sdc?: string | null }) {
  const words = clockWords(ns), fast = clockNote(kit, ns), file = clock?.source === "sdc" ? clock : null;
  if (!words && !file && !sdc) return null;
  return <small className="clock-note" role="status">
    {words && <span>= {words}</span>}
    {fast && <> <span className="clock-note-warn">{fast}</span></>}
    {file ? <> <span className="clock-note-warn" title={file.line ? `The layout and the timing checks take the clock from this file. ${SHOWN}` : "The build takes all its times from this file."}>{file.line
      ? `The timing file counts${file.periodNs ? `: ${file.periodNs} ns (${clockWords(file.periodNs)})` : ""}, ${file.file}, line ${file.line}${file.clocks ? `, one of ${file.clocks} clocks` : ""}.`
      : `No clock was found in the timing file ${file.file}.`}</span></>
      : sdc && <> <span title={SHOWN}>The timing file {sdc} can set the clock, too.</span></>}
  </small>;
}
