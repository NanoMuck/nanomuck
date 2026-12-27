import { useId, useRef, useState, type ChangeEvent } from "react";
import "./pad-picker.css";

const GROUPS = [["Reset", /^rst/], ["Inputs", /^input_/], ["Both ways", /^bidir_/], ["Other", /^/]] as const;
/** The pads of a slot by what they are for; each pad stands in the first group that takes it. */
export function padGroups(pads: string[]): Array<{ name: string; pads: string[] }> {
  return GROUPS.map(([name, takes], at) => ({ name, pads: pads.filter((pad) => takes.test(pad) && !GROUPS.slice(0, at).some(([, earlier]) => earlier.test(pad))) })).filter((group) => group.pads.length);
}

/** The pads as a short text: neighbours become one range, "bidir_PAD[0] to [20]". */
export function padRanges(pads: string[]): string[] {
  const runs: Array<{ name: string; from: number; to: number } | string> = [];
  for (const pad of pads) {
    const [, name, digits] = /^(.*)\[(\d+)\]$/.exec(pad) ?? [], last = runs.at(-1), index = Number(digits);
    if (name === undefined) runs.push(pad);
    else if (last && typeof last === "object" && last.name === name && last.to + 1 === index) last.to = index;
    else runs.push({ name, from: index, to: index });
  }
  return runs.map((run) => typeof run === "string" ? run : `${run.name}[${run.from}]${run.to > run.from ? ` to [${run.to}]` : ""}`);
}

/** What takes the value of a pad, in one line. */
export const readBy = (signals: string[] | undefined): string => !signals ? "" : !signals.length ? "nothing reads it" : signals.length > 2 ? `${signals.slice(0, 2).join(", ")} and ${signals.length - 2} more` : signals.join(", ");

/** Tick boxes for many pads: the chosen ones stand on top, a long group is folded, and a range is ticked at once. */
export function PadPicker({ pads, signals = {}, chosen, onChange }: { pads: string[]; /** What reads a pad in the design. A pad that is missing: not known. */ signals?: Record<string, string[]>; chosen: string[]; onChange: (chosen: string[]) => void }) {
  const ticked = new Set(chosen), groups = padGroups(pads), ids = useId();
  /** The pad of the last click, from which a click with Shift counts. */
  const last = useRef<string | null>(null);
  // Only at the start: a group must not close under the hand of the person who takes its last tick away.
  const [open] = useState(() => new Set(groups.filter((group) => group.pads.length < 3 || group.pads.some((pad) => ticked.has(pad))).map((group) => group.name)));
  const set = (some: string[], on: boolean) => { const next = new Set(chosen); for (const pad of some) if (on) next.add(pad); else next.delete(pad); onChange(pads.filter((pad) => next.has(pad))); };
  const click = (event: ChangeEvent<HTMLInputElement>, pad: string, group: string[]) => {
    const from = (event.nativeEvent as MouseEvent).shiftKey && last.current !== null ? group.indexOf(last.current) : -1, to = group.indexOf(pad);
    set(from < 0 ? [pad] : group.slice(Math.min(from, to), Math.max(from, to) + 1), event.target.checked);
    last.current = pad;
  };
  return <div className="pad-picker">
    <p role="status">{chosen.length ? <>Chosen: <b>{padRanges(chosen).join(", ")}</b></> : "No pad is chosen."}</p>
    {groups.map((group) => { const count = group.pads.filter((pad) => ticked.has(pad)).length; return <details key={group.name} open={open.has(group.name)}>
      <summary>{group.name} ({group.pads.length === 1 ? "1 pad" : `${group.pads.length} pads`}, {count || "none"} chosen)</summary>
      {group.pads.length > 2 && <Range name={group.name} pads={group.pads} set={set} />}
      <div className={group.pads.some((pad) => signals[pad]) ? "ws-pads with-signals" : "ws-pads"}>{group.pads.map((pad) => { const said = readBy(signals[pad]), id = `${ids}-${pad}`; return <div key={pad}><label className="ws-check"><input type="checkbox" aria-describedby={said ? id : undefined} checked={ticked.has(pad)} onChange={(event) => click(event, pad, group.pads)} />{pad}</label>{said && <small id={id}>{said}</small>}</div>; })}</div>
    </details>; })}
  </div>;
}

function Range({ name, pads, set }: { name: string; pads: string[]; set: (pads: string[], on: boolean) => void }) {
  const [from, setFrom] = useState(0), [to, setTo] = useState(pads.length - 1);
  // Another slot can have fewer pads than the one the range was chosen for.
  const ends = [from, to].map((end) => Math.min(end, pads.length - 1)), range = pads.slice(Math.min(...ends), Math.max(...ends) + 1);
  const end = (label: string, value: number, change: (value: number) => void) => <label>{label}<select aria-label={`${name}: ${label}`} value={value} onChange={(event) => change(Number(event.target.value))}>{pads.map((pad, index) => <option key={pad} value={index}>{pad}</option>)}</select></label>;
  return <div className="pad-range">{end("From", ends[0]!, setFrom)}{end("to", ends[1]!, setTo)}<button onClick={() => set(range, true)}>Tick these</button><button onClick={() => set(range, false)}>Untick these</button></div>;
}
