/**
 * Limits on the curves of a circuit simulation, and the measurements of a Monte Carlo run, as rows of fields. Both read one value from
 * a curve and hold it against its limits. What a row has beside the fields shown here stays in it.
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { type CircuitNames, inCircuit } from "../ide/circuitNodes";
import { formatEngineering, parseSpiceNumber, spiceProblem, spiceText } from "../ide/engineering";
import { NumberInput, readNumber, useNumberProblems } from "../ui";
import "./curve-limits.css";

/** One entry as the project file has it. */
export type CurveLimit = Record<string, unknown>;
/** What the simulation records: its kind, its range and its signals. */
export interface Recorded { type?: string; start?: string; stop?: string; source?: string; signals?: string[] }
/** `limits` stop a simulation that leaves them; `samples` are read from every run of a Monte Carlo experiment. */
export type LimitUse = "limits" | "samples";

const KINDS = { transient: "Transient", dc: "DC sweep", ac: "AC sweep" } as Record<string, string>;
const TAKEN: Record<LimitUse, [string, string][]> = {
  limits: [["at", "Value at one point"], ["mean", "Mean"], ["minimum", "Lowest value"], ["maximum", "Highest value"], ["peakToPeak", "Peak to peak"], ["frequency", "Frequency"]],
  samples: [["at", "Value at one point"], ["final", "Last value"], ["mean", "Mean"], ["minimum", "Lowest value"], ["maximum", "Highest value"], ["frequency", "Frequency"]],
};
const MOST: Record<LimitUse, number> = { limits: 64, samples: 32 };
const WORD: Record<LimitUse, string> = { limits: "Limit", samples: "Measurement" };
const text = (value: unknown) => typeof value === "string" ? value : "";
const spice = (value: unknown) => parseSpiceNumber(text(value));
const axisUnit = (type: string, source?: string) => type === "ac" ? "Hz" : type !== "dc" ? "s" : /^i/i.test(source ?? "") ? "A" : "V";
/** The analysis that a row belongs to, when it names none. */
const kindOf = (row: CurveLimit) => text(row.analysis) || "transient";
/** A size as the curves of an AC sweep show it. */
const inDb = (size: number) => `${Number((20 * Math.log10(size)).toFixed(2)) || 0} dB`;
/** What a row reads: a point (`at`), or the word of the file for a value over a range. */
const taken = (row: CurveLimit) => row.at !== undefined ? "at" : text(row.statistic) || "final";

/** What a row that is still being filled in lacks. It holds the button of the window back like every problem, but nothing is wrong yet: it is shown as a plain line and not in red. */
const LACKS = {
  name: "Give it a name. The result shows it.",
  signal: "Say which signal, as v(node) or i(source), for example v(out).",
  what: "Choose what is read.",
  point: "Say at which point, for example 5m.",
  range: "Say where the range begins and ends.",
  part: "Fill in From and To, or leave both empty for the whole run.",
  edge: "Fill in At least or At most. One of them is enough.",
};
const lacks = (problem: string) => Object.values(LACKS).includes(problem);

/** Why the project file cannot take this row, or a run would only fail with it; null when it is right. */
export function limitProblem(row: CurveLimit, all: CurveLimit[], use: LimitUse, kind = kindOf(row)): string | null {
  const name = text(row.name), low = row.minimum, high = row.maximum;
  if (!name.trim()) return LACKS.name;
  if (use === "limits" && name.length > 80) return "Use a shorter name, at most 80 characters.";
  if (use === "samples" && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return "Use only letters, digits and _ in the name, and begin with a letter: highest_output.";
  if (use === "samples" && all.filter(other => other.name === name).length > 1) return `Another measurement is called ${name} too. Give each its own name.`;
  if (!text(row.signal).trim()) return LACKS.signal;
  if (!/^[vViI]\([A-Za-z0-9_.:+-]+\)$/.test(text(row.signal))) return "Write the signal as v(node) or i(source), for example v(out).";
  if (use === "limits" && row.at === undefined && !TAKEN.limits.some(([key]) => key === row.statistic)) return LACKS.what;
  if (kind !== "transient" && taken(row) === "frequency") return `Only a curve over time has a frequency. Set ${use === "limits" ? "Analysis" : "the analysis"} to Transient.`;
  if (row.at !== undefined) { if (!text(row.at)) return LACKS.point; }
  else if (row.from !== undefined || row.to !== undefined || use === "limits") {
    if (!text(row.from) || !text(row.to)) return use === "limits" ? LACKS.range : LACKS.part;
    if (spice(row.to)! <= spice(row.from)!) return "The range must end after its beginning.";
  }
  if (use === "limits" && low === undefined && high === undefined) return LACKS.edge;
  // The curve of an AC sweep is shown in dB, the limit is held against the size: -3 would pass always, or never.
  const negative = kind === "ac" ? [low, high].find((value): value is number => typeof value === "number" && value < 0) : undefined;
  if (negative !== undefined) return `A size is never negative. Write ${negative} dB as ${Number((10 ** (negative / 20)).toPrecision(3))}.`;
  if (typeof low === "number" && typeof high === "number" && (use === "limits" ? low > high : low >= high)) return "At most must be larger than At least.";
  return null;
}

/** The signal of a row, when the simulation does not record it. */
function notRecorded(row: CurveLimit, recorded: Recorded): string | null {
  const signal = text(row.signal);
  return recorded.signals?.length && signal && !recorded.signals.some(known => known.toLowerCase() === signal.toLowerCase()) ? signal : null;
}
/** What to do about it. A signal that the circuit does not have stops the run when it is recorded: only what the circuit has for certain is offered. */
function missingHint(signal: string, circuit?: CircuitNames | null): string {
  const { has, instead } = inCircuit(signal, circuit), what = /^i/i.test(signal) ? "voltage source" : "node";
  if (has === "no") return `The circuit has no ${what} ${signal.slice(2, -1)}.${instead ? ` Did you mean ${instead}?` : ""}`;
  return `The simulation does not record ${signal}.${has === "yes" ? "" : ` If the circuit has this ${what}, add it to the signals of the analysis.`}`;
}
/** What is allowed but will surprise: the row is saved all the same. `circuit`: the names in the circuit file, when its text could be read. */
export function limitHint(row: CurveLimit, recorded: Recorded, circuit?: CircuitNames | null): string | null {
  const type = text(row.analysis) || (row.analysis === undefined ? "transient" : ""), missing = notRecorded(row, recorded);
  if (recorded.type && type !== recorded.type) return `It counts only for ${KINDS[type]}. The analysis is set to ${KINDS[recorded.type]}.`;
  if (missing) return missingHint(missing, circuit);
  const sweep = type !== "transient", begin = sweep ? spice(recorded.start) : 0, stop = spice(recorded.stop);
  if (begin === null || stop === null) return null;
  const points = [row.at, row.from, row.to].map(spice).filter(point => point !== null);
  const under = (point: number, end: number) => point < end - 1e-6 * Math.abs(end), over = (point: number, end: number) => point > end + 1e-6 * Math.abs(end);
  if (!sweep && points.some(point => over(point, stop))) return `The simulation ends before that, at ${formatEngineering(stop, "s")}.`;
  const unit = axisUnit(type, recorded.source), outside = points.some(point => under(point, Math.min(begin, stop)) || over(point, Math.max(begin, stop)));
  return outside ? `The ${sweep ? "sweep" : "simulation"} goes from ${formatEngineering(begin, unit)} to ${formatEngineering(stop, unit)}. A point outside it has no value.` : null;
}

/** Hears what holds the button of the window back. `typed`: a field holds something that the value does not have yet. */
export type OnFormProblem = (problem: string | null, typed: boolean) => void;
/** Tells the settings window what holds its button back, and takes it back when the form goes. */
export function useSaid(problem: string | null, typed: boolean, onProblem: OnFormProblem) {
  const tell = useRef(onProblem);
  useEffect(() => { tell.current = onProblem; });
  useEffect(() => { tell.current(problem, typed); }, [problem, typed]);
  useEffect(() => () => tell.current(null, false), []);
}

const EMPTY = readNumber("", {}).problem;
/** The problems of the fields, and whether one of them holds something that the value does not have. A field that is only empty has nothing to lose. */
export function useFieldProblems() {
  const { reason, guard } = useNumberProblems(), [unread, setUnread] = useState<string[]>([]);
  const onProblem = useCallback((id: string, label: string, problem: string | null, lost = problem !== null && problem !== EMPTY) => {
    guard.onProblem(id, label, problem);
    setUnread(all => all.includes(id) === lost ? all : lost ? [...all, id] : all.filter(other => other !== id));
  }, [guard]);
  return { reason, typed: unread.length > 0, guard: { ...guard, onProblem } };
}

/** A point on the x axis: typed as ngspice reads it (5m, 1meg, 2e-9), kept in the form of the project file. */
function PointField({ caption, label, unit, value, onValue, onProblem }: { caption: string; label: string; unit: string; value: unknown; onValue: (value: string) => void; onProblem: (id: string, label: string, problem: string | null, lost?: boolean) => void }) {
  const [typed, setTyped] = useState(text(value)), id = useId();
  const problem = typed.trim() ? spiceProblem(typed) : null, lost = problem !== null && typed !== text(value);
  useEffect(() => { onProblem(id, label, problem, lost); return () => onProblem(id, label, null); }, [onProblem, id, label, problem, lost]);
  return <label>{caption}<input aria-label={label} aria-invalid={problem ? true : undefined} aria-describedby={`${id}-note`} spellCheck={false} autoComplete="off" value={typed} onChange={event => {
    const next = event.target.value;
    setTyped(next);
    if (!next.trim()) onValue(""); else { const kept = spiceText(next); if (kept !== null) onValue(kept); }
  }} /><small id={`${id}-note`} className={problem ? "runtime-error" : undefined}>{problem ?? (typed.trim() ? `= ${formatEngineering(parseSpiceNumber(typed)!, unit)}` : "")}</small></label>;
}

export function CurveLimits({ use, value, recorded, circuit, change, onProblem, record }: { use: LimitUse; value: unknown; recorded: Recorded; circuit?: CircuitNames | null; change: (value: CurveLimit[] | undefined) => void; onProblem: OnFormProblem; /** Adds a signal to those that the simulation records. Not given when there is no room for one more. */ record?: (signal: string) => void }) {
  const rows = Array.isArray(value) ? value as CurveLimit[] : [];
  const numbers = useFieldProblems(), list = useId();
  // The row in which a field is being typed: "1" on the way to "14u" is no mistake, so its message turns red when the field is left. Not for a list: it
  // reports "input" before "change", and a new drawing between the two would put the old choice back.
  const [typing, setTyping] = useState(-1);
  // A row keeps its fields, with what is typed in them, when one above it is removed.
  const made = useRef(0), keys = useRef<number[]>([]);
  while (keys.current.length < rows.length) keys.current.push(made.current++);
  const word = WORD[use], strange = rows.findIndex(row => !row || typeof row !== "object" || Array.isArray(row));
  const typeOf = (row: CurveLimit) => use === "samples" ? recorded.type ?? "transient" : kindOf(row);
  const problems = strange < 0 ? rows.map(row => limitProblem(row, rows, use, typeOf(row))) : [];
  const first = problems.findIndex(Boolean);
  useSaid(!Array.isArray(value) || strange >= 0 ? "This is no list of entries. Correct it under Edit as text."
    : !rows.length ? `Add a ${word.toLowerCase()}${use === "limits" ? ", or take the tick away" : ": what is read from every run"}.`
    : numbers.reason ?? (first < 0 ? null : `${word} ${first + 1}: ${problems[first]}`), numbers.typed, onProblem);
  if (strange >= 0) return null;
  const put = (index: number, next: CurveLimit) => change(rows.map((row, at) => at === index ? next : row));
  const without = (row: CurveLimit, ...names: string[]) => Object.fromEntries(Object.entries(row).filter(([name]) => !names.includes(name)));
  const freeName = () => {
    for (let n = rows.length + 1; ; n++) { const name = use === "limits" ? `${word} ${n}` : `measurement_${n}`; if (!rows.some(row => row.name === name)) return name; }
  };
  const add = () => change([...rows, {
    name: freeName(), signal: recorded.signals?.at(-1) ?? "",
    ...(use === "limits" && recorded.type && recorded.type !== "transient" ? { analysis: recorded.type } : {}),
    ...(use === "limits" ? { at: "" } : { statistic: "final" }),
  }]);
  const take = (row: CurveLimit, what: string): CurveLimit => what === "at" ? { ...without(row, "from", "to", "statistic"), at: text(row.to) }
    : { ...without(row, "at"), statistic: what, ...(row.at !== undefined && use === "limits" ? { from: recorded.start || "0", to: recorded.stop ?? "" } : {}) };

  return <div className="curve-limits">
    <datalist id={list}>{recorded.signals?.map(signal => <option key={signal} value={signal} />)}</datalist>
    {rows.map((row, index) => {
      const what = taken(row), who = `${word.toLowerCase()} ${index + 1}`, missing = notRecorded(row, recorded), hint = problems[index] ? null : limitHint(use === "samples" ? { ...row, analysis: recorded.type } : row, recorded, circuit);
      const offered = missing && hint?.includes(missing) && inCircuit(missing, circuit).has === "yes" ? missing : null;
      const type = typeOf(row), unit = what === "frequency" ? " (Hz)" : type === "ac" ? " (size, not dB)" : /^i/i.test(text(row.signal)) ? " (A)" : " (V)";
      const point = (field: "at" | "from" | "to", caption: string) => <PointField key={field} caption={caption} label={`${caption}, ${who}`} unit={axisUnit(type, recorded.type === "dc" ? recorded.source : undefined)} value={row[field]} onProblem={numbers.guard.onProblem}
        onValue={next => put(index, next || field === "at" || use === "limits" ? { ...row, [field]: next } : without(row, field))} />;
      const edge = (field: "minimum" | "maximum", caption: string) => <label>{caption}{unit}<NumberInput label={`${caption}, ${who}`} optional value={typeof row[field] === "number" ? row[field] : null}
        onValue={next => put(index, next === null ? without(row, field) : { ...row, [field]: next })} {...numbers.guard} />
        {type === "ac" && what !== "peakToPeak" && typeof row[field] === "number" && row[field] > 0 && <small>= {inDb(row[field])}</small>}</label>;
      return <div key={keys.current[index]} role="group" aria-label={`${word} ${index + 1}`} className="curve-limit" onInput={event => { if (event.target instanceof HTMLInputElement) setTyping(index); }} onBlur={() => setTyping(-1)}>
        <label className="wide">Name<input aria-label={`Name, ${who}`} value={text(row.name)} onChange={event => put(index, { ...row, name: event.target.value })} /></label>
        <label>Signal<input aria-label={`Signal, ${who}`} list={list} spellCheck={false} value={text(row.signal)} onChange={event => put(index, { ...row, signal: event.target.value.trim() })} /></label>
        {use === "limits" && <label>Analysis<select aria-label={`Analysis, ${who}`} value={type} onChange={event => put(index, event.target.value === "transient" ? without(row, "analysis") : { ...row, analysis: event.target.value })}>
          {Object.entries(KINDS).map(([key, shown]) => <option key={key} value={key}>{shown}</option>)}</select></label>}
        <label>What is read<select aria-label={`What is read, ${who}`} value={TAKEN[use].some(([key]) => key === what) ? what : ""} onChange={event => put(index, take(row, event.target.value))}>
          <option value="" hidden />
          {TAKEN[use].map(([key, shown]) => <option key={key} value={key}>{shown}</option>)}</select></label>
        {what === "at" ? point("at", "At") : <>{point("from", "From")}{point("to", "To")}</>}
        {edge("minimum", "At least")}{edge("maximum", "At most")}
        <button type="button" aria-label={`Remove ${who}`} onClick={() => { keys.current.splice(index, 1); const next = rows.filter((_, at) => at !== index); change(next.length || use === "samples" ? next : undefined); }}>Remove</button>
        {problems[index] ? <p className={lacks(problems[index]) || typing === index ? undefined : "runtime-error"}>{problems[index]}</p> : hint && <p role="status" className="settings-warning">{hint}{offered && (record ? <> <button type="button" onClick={() => record(offered)}>Record {offered}</button></> : ` Its list of signals is full (${recorded.signals!.length}): take one out first.`)}</p>}
      </div>;
    })}
    {use === "samples" && rows.some(row => taken(row) !== "at" && row.from === undefined) && <p>Leave From and To empty to read the whole run.</p>}
    <button type="button" disabled={rows.length >= MOST[use]} title={rows.length >= MOST[use] ? `At most ${MOST[use]}` : undefined} onClick={add}>Add a {word.toLowerCase()}</button>
  </div>;
}

type Spread = { distribution?: string; mean?: number; sigma?: number; minimum?: number; maximum?: number };
const short = (value: number) => Number(value.toPrecision(6));
/** The other way to say the same spread, as near as it can be: nearly every value of the first lies within three spreads of the middle. */
export function otherSpread(spread: Spread, distribution: string): Spread {
  if (distribution === (spread.distribution ?? "normal")) return spread;
  const { mean, sigma, minimum, maximum } = spread;
  if (distribution === "uniform") return { distribution, ...(mean === undefined || sigma === undefined ? {} : { minimum: short(mean - 3 * sigma), maximum: short(mean + 3 * sigma) }) };
  return { distribution, ...(minimum === undefined || maximum === undefined ? {} : { mean: short((minimum + maximum) / 2), sigma: short((maximum - minimum) / 6) }) };
}

/** The values of the circuit that differ from run to run, by the name of their .param line. */
export function VaryingParts({ value, change, onProblem }: { value: unknown; change: (value: Record<string, unknown>) => void; onProblem: OnFormProblem }) {
  const made = useRef(0);
  const [rows, setRows] = useState(() => Object.entries((value ?? {}) as Record<string, Spread>).map(([name, spread]) => ({ id: made.current++, name, spread: spread && typeof spread === "object" ? spread : {} })));
  const numbers = useFieldProblems();
  const said = (row: { name: string; spread: Spread }): string | null => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(row.name)) return "Write the name as in the .param line, for example rval.";
    if (rows.filter(other => other.name === row.name).length > 1) return `${row.name} is there twice. Remove one.`;
    const { minimum, maximum } = row.spread;
    return minimum !== undefined && maximum !== undefined && maximum <= minimum ? "To must be larger than From." : null;
  };
  const wrong = rows.map(said), first = wrong.findIndex(Boolean);
  // Two parts of one name would become one in the file: the names stay here until they differ.
  const differ = (all: typeof rows) => new Set(all.map(row => row.name)).size === all.length;
  useSaid(first >= 0 ? `Part ${first + 1}: ${wrong[first]}` : numbers.reason, numbers.typed || !differ(rows), onProblem);
  const write = (next: typeof rows) => { setRows(next); if (differ(next)) change(Object.fromEntries(next.map(row => [row.name, row.spread]))); };
  const put = (id: number, patch: Partial<(typeof rows)[number]>) => write(rows.map(row => row.id === id ? { ...row, ...patch } : row));
  return <div className="curve-limits">
    <p>Each name needs its own line in the circuit, such as <code>.param rval=1k</code>, and <code>{"{rval}"}</code> where the value stands.</p>
    {rows.map((row, index) => {
      const { spread } = row, around = spread.distribution !== "uniform";
      const number = (field: "mean" | "sigma" | "minimum" | "maximum", caption: string, above?: number) => <label key={field}>{caption}<NumberInput label={`${caption}, part ${index + 1}`} above={above} value={spread[field]}
        onValue={next => put(row.id, { spread: { ...spread, [field]: next } })} {...numbers.guard} /></label>;
      return <div key={row.id} role="group" aria-label={`Part ${index + 1}`} className="curve-limit">
        <label>Name<input aria-label={`Name, part ${index + 1}`} spellCheck={false} value={row.name} onChange={event => put(row.id, { name: event.target.value.trim() })} /></label>
        <label>Values<select aria-label={`Values, part ${index + 1}`} value={around ? "normal" : "uniform"} onChange={event => put(row.id, { spread: otherSpread(spread, event.target.value) })}>
          <option value="normal">Around a value</option><option value="uniform">Between two values</option></select></label>
        {around ? <>{number("mean", "Middle")}{number("sigma", "Spread (sigma)", 0)}</> : <>{number("minimum", "From")}{number("maximum", "To")}</>}
        <button type="button" aria-label={`Remove part ${index + 1}`} onClick={() => write(rows.filter(other => other.id !== row.id))}>Remove</button>
        {wrong[index] && <p className="runtime-error">{wrong[index]}</p>}
      </div>;
    })}
    <button type="button" disabled={rows.length >= 32} title={rows.length >= 32 ? "At most 32" : undefined} onClick={() => write([...rows, { id: made.current++, name: "", spread: { distribution: "normal" } }])}>Add a part</button>
  </div>;
}
