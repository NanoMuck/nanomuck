/**
 * The two settings with one row for each port of the top module: "Times outside the chip" and "Clock of each input". The ports and the
 * clocks come from the source (POST /api/v1/projects/port-timing). When they cannot be read, the names are typed.
 */
import { createContext, Fragment, type ReactNode, useContext, useEffect, useId, useState } from "react";
import { api } from "../api/client";
import { type DesignPort, type PortTimes, type PortTiming, readPortName, timesHint, timesProblem, underPortNames, usualTimes, USUAL_PERCENT } from "../ide/portTimes";
import type { ProjectInfo } from "../types";
import { NumberInput } from "../ui";
import { useCopy } from "./CopyCommand";
import { HelpMark } from "./FieldHelp";
import { type OnFormProblem, useFieldProblems, useSaid } from "./CurveLimits";
import "./port-tables.css";

interface Known {
  seen: PortTiming | null;
  failed: string | null;
  periodNs?: number;
  /** Why the settings cannot be saved now, in one sentence. */ blocked: string | null;
  /** Saves the settings of the window and makes the table the timing file of the chip build. */
  use: (replace: boolean) => void;
}
const Ports = createContext<Known>({ seen: null, failed: null, blocked: null, use: () => {} });
/** For the window around the tables: what the source says about the draft. Asked only while one of the two settings is there. */
export function usePortTiming(snapshot: ProjectInfo, draft: Record<string, unknown>): Pick<Known, "seen" | "failed"> {
  const [state, setState] = useState<Pick<Known, "seen" | "failed">>({ seen: null, failed: null });
  const { constraints, cdc } = (draft.digitalVerification ?? {}) as { constraints?: { ioDelays?: object }; cdc?: { inputDomains?: object } };
  const wanted = constraints?.ioDelays !== undefined || cdc?.inputDomains !== undefined;
  useEffect(() => {
    if (!wanted) return undefined;
    let alive = true;
    const timer = window.setTimeout(() => {
      api.portTiming(snapshot.descriptorPath, draft).then(seen => { if (alive) setState({ seen, failed: null }); },
        (error: unknown) => { if (alive) setState({ seen: null, failed: error instanceof Error ? error.message : String(error) }); });
    }, 250);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [wanted, snapshot, draft]);
  return state;
}
/** Puts entries for "din[*]" under the name of the port, also those that were written as text. */
export function usePortNames(): (value: unknown) => unknown {
  const { seen } = useContext(Ports);
  return value => isGroup(value) ? underPortNames(value, seen?.ports ?? []) : value;
}
export function PortTimingProvider({ children, ...known }: Known & { children: ReactNode }) { return <Ports.Provider value={known}>{children}</Ports.Provider>; }

const isGroup = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const WAYS = { input: "Input", output: "Output", inout: "Both" };
const wires = (port: DesignPort) => port.width === null ? port.range : String(port.width);
/** An entry that was written as text and has no two numbers. */
const broken = (entry: unknown) => !isGroup(entry) || [entry.minNs, entry.maxNs].some(time => typeof time !== "number");
const without = <T,>(all: Record<string, T>, name: string) => { const { [name]: _gone, ...rest } = all; return rest; };

/** Why there is no table of ports, and a field to type a name. */
function TypedPort({ label, taken, add }: { label: string; taken: string[]; add: (name: string) => void }) {
  const { seen, failed } = useContext(Ports), [typed, setTyped] = useState(""), [said, setSaid] = useState<string | null>(null), id = useId();
  if (!seen && !failed) return <p role="status">Reading the ports of the design…</p>;
  if (seen && !seen.unread) return null;
  const enter = () => {
    const { name, problem } = readPortName(typed, []);
    const wrong = problem ?? (taken.includes(name!) ? `${name} is in the table already.` : null);
    setSaid(wrong);
    if (!wrong) { add(name!); setTyped(""); }
  };
  return <div className="port-typed"><p role="status" className="settings-warning">{seen?.unread ?? `The ports could not be read. ${failed}`} You can type the names.</p>
    <label>Port<input aria-label={label} aria-invalid={said ? true : undefined} aria-describedby={said ? id : undefined} spellCheck={false} autoComplete="off" value={typed} onChange={event => { setTyped(event.target.value); setSaid(null); }}
      onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); enter(); } }} /></label><button type="button" onClick={enter}>Add the port</button>
    {said && <small id={id} role="alert" className="runtime-error">{said}</small>}</div>;
}
/** An entry whose name is no port of the design: what to do with it. `right`: the port that was meant. */
function strangeName(name: string, seen: PortTiming | null, taken: string[], what: "times" | "clock"): { said: string; right?: string; wrong: boolean } | null {
  const ports = seen?.ports ?? [], port = ports.find(item => item.name === name);
  if (port) return seen!.clocks.includes(name) ? { said: `${name} is a clock and needs no ${what === "times" ? "times" : "entry"} here.`, wrong: false }
    : what === "clock" && port.direction !== "input" ? { said: `${name} is no input. The check takes only inputs here.`, wrong: false } : null;
  const read = readPortName(name, ports);
  if (read.name !== name) return { said: read.problem ?? `Write ${read.name} in place of ${name}.`, right: read.name && !taken.includes(read.name) ? read.name : undefined, wrong: true };
  return seen && !seen.unread ? { said: `${seen.top} has no port ${name}.`, wrong: false } : null;
}

export function PortTimesTable({ value, change, onProblem }: { value: unknown; change: (value: Record<string, unknown>) => void; onProblem: OnFormProblem }) {
  const { seen, periodNs } = useContext(Ports), numbers = useFieldProblems();
  const saved = isGroup(value) ? value as Record<string, PortTimes> : {}, usual = usualTimes(periodNs);
  // Two times that do not fit together stay here: the settings have only pairs that are right.
  const [open, setOpen] = useState<Record<string, PortTimes>>({});
  const [same, setSame] = useState<Record<string, PortTimes>>({});
  const names = [...new Set([...Object.keys(saved), ...Object.keys(open)])];
  const rows = (seen?.ports ?? []).filter(port => port.direction !== "inout" && !seen!.clocks.includes(port.name));
  const strange = names.filter(name => !rows.some(port => port.name === name));
  const timesOf = (name: string): PortTimes => Object.hasOwn(open, name) ? open[name] : Object.hasOwn(saved, name) && !broken(saved[name]) ? saved[name] : {};
  const problems = names.map(name => [name, (!Object.hasOwn(open, name) && broken(saved[name]) ? "Its two times are no numbers. Fill them in, or remove the entry." : null) ?? timesProblem(timesOf(name)) ?? (strange.includes(name) ? strangeName(name, seen, names, "times") : null)] as const)
    .flatMap(([name, said]) => typeof said === "string" ? [[name, said] as const] : said?.wrong ? [[name, said.said] as const] : []);
  useSaid(isGroup(value) ? numbers.reason ?? (problems.length ? `${problems[0][0]}: ${problems[0][1]}` : null) : "This is no list of ports. Correct it under Edit as text.",
    numbers.typed || Object.keys(open).length > 0, onProblem);
  if (!isGroup(value)) return null;
  const put = (name: string, times: PortTimes) => {
    if (timesProblem(times)) { setOpen(all => ({ ...all, [name]: times })); return; }
    setOpen(all => without(all, name));
    change(times.minNs === undefined ? without(saved, name) : { ...saved, [name]: times });
  };
  const remove = (name: string) => { setOpen(all => without(all, name)); change(without(saved, name)); };
  const cells = (who: string, times: PortTimes, write: (next: PortTimes) => void) => (["minNs", "maxNs"] as const).map(field => <td key={field}>
    <NumberInput label={`${field === "minNs" ? "Min" : "Max"} in ns, ${who}`} optional value={times[field] ?? null} onValue={next => write({ ...times, [field]: next ?? undefined })} {...numbers.guard} /></td>);
  const note = (said: ReactNode, wrong: boolean) => said && <tr className="port-note"><td colSpan={6}><p role="status" className={wrong ? "runtime-error" : "settings-warning"}>{said}</p></td></tr>;
  const group = (way: "input" | "output") => {
    const mine = rows.filter(port => port.direction === way), times = same[way] ?? usual, word = way === "input" ? "all inputs" : "all outputs";
    if (!mine.length) return null;
    const wrong = timesProblem(times) ?? (times.minNs === undefined ? "Fill in Min and Max first." : null);
    return <tbody key={way}>
      {mine.length > 1 && <tr className="port-all"><th scope="row" colSpan={3}>The same for {word}</th>{cells(word, times, next => setSame({ ...same, [way]: next }))}
        <td><button type="button" disabled={Boolean(wrong)} title={wrong ?? undefined} onClick={() => { setOpen(all => mine.reduce((rest, port) => without(rest, port.name), all)); change({ ...saved, ...Object.fromEntries(mine.map(port => [port.name, times])) }); }}>Fill in {word}</button></td></tr>}
      {mine.map(port => row(port.name, <><td>{wires(port)}</td><td>{WAYS[port.direction]}</td></>))}
    </tbody>;
  };
  const row = (name: string, about: ReactNode) => {
    const times = timesOf(name), odd = strange.includes(name) ? strangeName(name, seen, names, "times") : null, wrong = problems.find(([other]) => other === name && !odd?.wrong)?.[1], empty = !names.includes(name);
    return <Fragment key={name}><tr><th scope="row"><code>{name}</code></th>{about}{cells(name, times, next => put(name, next))}
      <td>{!empty && <button type="button" aria-label={`Remove the times of ${name}`} onClick={() => remove(name)}>Remove</button>}</td></tr>
      {note(wrong ?? (odd && <>{odd.said}{odd.right && <> <button type="button" onClick={() => change({ ...without(saved, name), [odd.right!]: saved[name] })}>Use {odd.right}</button></>}</>) ?? timesHint(times, periodNs), Boolean(wrong || odd?.wrong))}</Fragment>;
  };
  return <div className="port-tables">
    <p>Min and Max say when a signal changes outside the chip, counted from the clock edge. <HelpMark name="Min and Max" text="Inputs: a new value arrives Min to Max after the edge. Outputs: the next chip needs the value Max before the edge; with Min 0 it may change right after it." />{periodNs ? ` Usual start values: 0 and ${USUAL_PERCENT} % of the clock period, here ${usual.maxNs} ns.` : ""}</p>
    <TypedPort label="Name of a port with times" taken={names} add={name => put(name, usual.maxNs === undefined ? { minNs: 0 } : usual)} />
    <div className="port-side">
      {(rows.length > 0 || strange.length > 0) && <div className="port-scroll"><table aria-label="Times outside the chip">
        <thead><tr><th scope="col">Port</th><th scope="col">Wires</th><th scope="col">Direction</th><th scope="col">Min (ns)</th><th scope="col">Max (ns)</th><th scope="col"><span className="port-hidden">Change</span></th></tr></thead>
        {group("input")}{group("output")}
        {strange.length > 0 && <tbody>{strange.map(name => row(name, <><td /><td /></>))}</tbody>}</table></div>}
      <TimingFile />
    </div>
  </div>;
}

/** The timing file from the table, which times the chip build uses, and the way to use these. */
function TimingFile() {
  const { seen, blocked, use } = useContext(Ports), { state, copy } = useCopy(), [asking, setAsking] = useState(false);
  const build = seen?.build, file = build?.file;
  useEffect(() => setAsking(false), [file, build?.asks]);
  if (!seen) return null;
  const held = blocked ?? (seen.wrong ? `The settings cannot be saved yet. ${seen.wrong}` : seen.held);
  return <><section className="port-file" aria-label="Timing file from this table">
    {build && <p role="status" className={build.uses === "table" || build.uses === "none" ? undefined : "settings-warning"}><strong>{build.text}</strong></p>}
    {file && build.uses !== "table" && !asking && <><button type="button" disabled={Boolean(held)} onClick={() => build.asks ? setAsking(true) : use(false)}>Use these times in the chip build</button>
      <small>{held ?? `Saves the settings and writes ${file}.`}</small></>}
    {file && asking && <div role="group" aria-label="Replace the timing file?" className="round-note"><p>{file} has another text, perhaps your own. Replace it? The old file goes to the trash of the project.</p>
      <button type="button" autoFocus disabled={Boolean(held)} onClick={() => { setAsking(false); use(true); }}>Replace the file</button><button type="button" onClick={() => setAsking(false)}>Keep the file</button></div>}
    {seen.notes.map(note => <p key={note} className="settings-warning">{note}</p>)}
  </section>
    {seen.sdc ? <details open className="port-sdc"><summary>The timing file (SDC) from this table</summary><button type="button" onClick={() => void copy(seen.sdc!)}>{state === "copied" ? "Copied" : state === "failed" ? "Could not copy" : "Copy the text"}</button><pre tabIndex={0}>{seen.sdc}</pre></details>
      : <small className="port-sdc">{seen.wrong ? "The text of the timing file comes back when every field of this window is right." : !seen.unread && seen.held}</small>}</>;
}

const NO_CLOCK = "async";
export function PortClocksTable({ value, change, onProblem }: { value: unknown; change: (value: Record<string, unknown>) => void; onProblem: OnFormProblem }) {
  const { seen } = useContext(Ports), group = isGroup(value), chosen = group ? value as Record<string, string> : {}, names = Object.keys(chosen);
  const clocks = seen?.clocks ?? [], rows = (seen?.ports ?? []).filter(port => port.direction === "input" && !clocks.includes(port.name));
  const strange = names.filter(name => !rows.some(port => port.name === name));
  const odd = strange.map(name => [name, strangeName(name, seen, names, "clock")] as const), bad = odd.find(([, said]) => said?.wrong), empty = names.find(name => typeof chosen[name] !== "string" || !chosen[name]);
  useSaid(!group ? "This is no list of ports. Correct it under Edit as text." : bad ? `${bad[0]}: ${bad[1]!.said}` : empty !== undefined ? `${empty}: Choose a clock.` : null, false, onProblem);
  if (!group) return null;
  const put = (name: string, clock: string) => change(clock ? { ...chosen, [name]: clock } : without(chosen, name));
  const row = (name: string, about: ReactNode) => {
    const clock = typeof chosen[name] === "string" ? chosen[name] : "", said = odd.find(([other]) => other === name)?.[1];
    const lost = clock && clock !== NO_CLOCK && seen && !seen.unread && !clocks.includes(clock) ? `NanoMuck found no clock input ${clock} in the design.` : null;
    return <tr key={name}><th scope="row"><code>{name}</code></th>{about}
      <td><select aria-label={`Clock of ${name}`} value={clock} onChange={event => put(name, event.target.value)}>
        <option value="">Not chosen</option>{[...new Set([...clocks, ...(clock && clock !== NO_CLOCK ? [clock] : [])])].map(item => <option key={item} value={item}>{item}</option>)}<option value={NO_CLOCK}>No clock (asynchronous)</option></select>
      {(said || lost) && <p role="status" className={said?.wrong ? "runtime-error" : "settings-warning"}>{said?.said ?? lost}{said?.right && <> <button type="button" onClick={() => change({ ...without(chosen, name), [said.right!]: chosen[name] })}>Use {said.right}</button></>}</p>}</td>
      <td>{said && <button type="button" aria-label={`Remove the clock of ${name}`} onClick={() => change(without(chosen, name))}>Remove</button>}</td></tr>;
  };
  return <div className="port-tables">
    <p>Choose the clock whose edges the input follows. <HelpMark name="an input without a clock" text={'"No clock" is for a signal that changes at any time, for example a button: the check then looks for a synchronizer behind it.'} /></p>
    <TypedPort label="Name of an input with a clock" taken={names} add={name => put(name, clocks[0] ?? NO_CLOCK)} />
    {rows.length > 0 && clocks.map(clock => <button key={clock} type="button" onClick={() => change({ ...chosen, ...Object.fromEntries(rows.map(port => [port.name, clock])) })}>All inputs follow {clock}</button>)}
    {(rows.length > 0 || strange.length > 0) && <div className="port-scroll"><table aria-label="Clock of each input">
      <thead><tr><th scope="col">Input</th><th scope="col">Wires</th><th scope="col">Clock</th><th scope="col"><span className="port-hidden">Change</span></th></tr></thead>
      <tbody>{rows.map(port => row(port.name, <td>{wires(port)}</td>))}{strange.map(name => row(name, <td />))}</tbody></table></div>}
  </div>;
}
