import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import { errorText, mntApi, type CalcAnswer, type CalcExample, type CalcInput, type Calculator, type Catalogue, type ExampleCheck, type Series } from "../../api/mntClient";
import type { ProjectInfo } from "../../types";
import type { CalcMemory, Numbers } from "./calcMemory";
import { keptPath, keptText } from "./keptResult";
import { ResultTable } from "./ResultTable";
import { FALLBACK_COLORS, Problem, useLoad, Warnings } from "./shared";
import { Help } from "../FieldHelp";
import { Button, type DisabledState } from "../../ui";

const traceColor = (index: number) => `var(--wave-trace-${(index % 8) + 1}, ${FALLBACK_COLORS[(index * 3 + 1) % FALLBACK_COLORS.length]})`;
const short = (value: number) => String(Number(value.toPrecision(3)));

/** One chart for each pair of axes: a current in ampere and its logarithm cannot share a scale. */
export function SeriesChart({ series }: { series: Series[] }) {
  const groups = new Map<string, Series[]>();
  for (const s of series) {
    const axes = JSON.stringify([s.xLabel, s.xUnit, s.yLabel, s.yUnit]);
    groups.set(axes, [...(groups.get(axes) ?? []), s]);
  }
  return <>{[...groups].map(([axes, members]) => <Chart key={axes} series={members} />)}</>;
}

function Chart({ series }: { series: Series[] }) {
  const width = 520, height = 220, pad = 36;
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const s of series) for (const [x, y] of s.points) if (y !== null) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (!(x0 <= x1) || !(y0 <= y1)) return null; // nothing to draw
  // Doping falls over many powers of ten: on a straight axis everything but the first point lies at zero.
  const log = y0 > 0 && y1 / y0 > 1000;
  const bottom = log ? Math.max(y0, y1 * 1e-9) : y0;
  const part = (y: number) => log ? Math.log(Math.max(y, bottom) / bottom) / Math.log(y1 / bottom) : y1 > y0 ? (y - y0) / (y1 - y0) : 0.5;
  const sx = (x: number) => pad + (x1 > x0 ? (x - x0) / (x1 - x0) : 0.5) * (width - 2 * pad);
  const sy = (y: number) => height - pad - part(y) * (height - 2 * pad);
  // A missing value is a gap in the line, not a straight bridge over it.
  const pieces = (points: Series["points"]) => points.reduce<[number, number][][]>((all, [x, y]) => { if (y === null) all.push([]); else all[all.length - 1].push([x, y]); return all; }, [[]]).filter(piece => piece.length);
  return <figure className="mnt-chart"><svg viewBox={`0 0 ${width} ${height}`} width="100%" role="img" aria-label={series.map(s => s.name).join(", ")}>
    <line x1={pad} y1={height - pad} x2={width - pad} y2={height - pad} stroke="currentColor" opacity={0.5} /><line x1={pad} y1={pad} x2={pad} y2={height - pad} stroke="currentColor" opacity={0.5} />
    {series.map((s, i) => pieces(s.points).map((piece, j) => piece.length === 1 ? <circle key={`${i}-${j}`} cx={sx(piece[0][0])} cy={sy(piece[0][1])} r={2} style={{ fill: traceColor(i) }} />
      : <polyline key={`${i}-${j}`} fill="none" style={{ stroke: traceColor(i) }} strokeWidth={1.6} points={piece.map(p => `${sx(p[0])},${sy(p[1])}`).join(" ")} />))}
    <g fill="currentColor" fontSize="11"><text x={pad} y={height - 20}>{short(x0)}</text><text x={width - pad} y={height - 20} textAnchor="end">{short(x1)}</text>
      <text x={width / 2} y={height - 6} textAnchor="middle">{series[0].xLabel}{series[0].xUnit ? ` (${series[0].xUnit})` : ""}</text>
      <text x={4} y={pad - 14}>{series[0].yLabel}{series[0].yUnit ? ` (${series[0].yUnit})` : ""}, from {short(bottom)} to {short(y1)}{log ? " (logarithmic axis: equal steps are equal factors)" : ""}</text></g>
  </svg><figcaption>{series.map((s, i) => <span key={i} className="mnt-legend"><i style={{ background: traceColor(i) }} />{s.name}</span>)}</figcaption></figure>;
}

/** How the program understood a pasted table. "4,5" in a table with two columns is 4 and 5: only the person can see that it was one number. */
function TableRead({ table, columns }: { table: NonNullable<CalcAnswer["tables"]>[number]; columns: string[] }) {
  return <details open={table.heading !== null}><summary>How the table was read: {table.label}</summary>
    <p>{table.rows} {table.rows === 1 ? "row" : "rows"}. {table.heading === null ? "No line was read as a heading." : `Line ${table.headingLine} was read as a heading: ${table.heading}.`}{table.rows > table.first.length && ` These are the first ${table.first.length}:`}</p>
    <table className="ws-table"><thead><tr>{columns.map(column => <th key={column} scope="col">{column}</th>)}</tr></thead><tbody>{table.first.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody></table></details>;
}

/** An example as text, the way it stands in the fields. */
const exampleNumbers = (example: CalcExample): Numbers => Object.fromEntries(Object.entries(example.inputs).map(([k, v]) => [k, Array.isArray(v) ? v.map(r => (Array.isArray(r) ? r.join(",") : String(r))).join("\n") : String(v)]));
/** Numbers of the person's own: something stands in the fields, and it is none of the examples. */
const isOwn = (calc: Calculator, numbers: Numbers) => Object.values(numbers).some(text => text.trim())
  && !calc.examples.map(exampleNumbers).some(example => Object.keys({ ...example, ...numbers }).every(key => (example[key] ?? "") === (numbers[key] ?? "")));

export function CalculatorSection({ memory, project }: { memory?: { current: CalcMemory }; project?: ProjectInfo }) {
  const [catalogue, error, reload] = useLoad<Catalogue>(() => mntApi.catalogue(), []);
  const [kept, setKept] = useState<CalcMemory>(() => memory?.current ?? { area: "film", selected: null, values: {}, own: {} });
  const [answer, setAnswer] = useState<CalcAnswer | null>(null);
  const [problem, setProblem] = useState<{ text: string; missing: string[] } | null>(null);
  const [checks, setChecks] = useState<{ id: string; results: ExampleCheck[] } | { id: string; error: string } | null>(null);
  // What became of "Keep in project" for one answer; the next answer starts afresh.
  const [keep, setKeep] = useState<{ answer: CalcAnswer; path?: string; error?: string } | null>(null);
  const asked = useRef(0);
  const calculateButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (memory) memory.current = kept; }, [memory, kept]);
  if (error) return <Problem text={error}><button onClick={reload}>Read again</button></Problem>;
  if (!catalogue) return <p>Reading the calculators…</p>;
  const areas = catalogue.areas.filter(a => catalogue.calculators.some(c => c.area === a.id));
  // What was kept can be from another version: an area or a calculator that is gone gives way to the first one.
  const area = areas.some(a => a.id === kept.area) ? kept.area : areas[0]?.id;
  const calcs = catalogue.calculators.filter(c => c.area === area);
  const calc: Calculator | undefined = calcs.find(c => c.id === kept.selected) ?? calcs[0];
  const values = (calc && kept.values[calc.id]) ?? {}, own = calc && kept.own[calc.id];
  /** What a field shows, and so what is sent: a kept choice that is not offered any more is no choice. */
  const textOf = (input: CalcInput) => { const text = values[input.key] ?? ""; return input.kind === "choice" && !input.choices.includes(text) ? "" : text; };
  // A result belongs to the numbers it was made from: it goes away as soon as one of them changes.
  const dropResult = () => { asked.current += 1; setAnswer(null); setProblem(null); };
  const enter = (next: Numbers, ownBelow?: Numbers) => {
    if (!calc) return;
    dropResult();
    setKept(all => ({ ...all, values: { ...all.values, [calc.id]: next }, own: { ...all.own, [calc.id]: ownBelow } }));
  };
  const choose = (next: Partial<CalcMemory>) => { dropResult(); setChecks(null); setKept(all => ({ ...all, ...next })); };
  const checkKnownAnswers = async () => {
    if (!calc) return;
    try { setChecks({ id: calc.id, ...(await mntApi.checkExamples(calc.id)) }); }
    catch (reason) { setChecks({ id: calc.id, error: errorText(reason) }); }
  };
  const file = keep && keep.answer === answer ? keep : null;
  const keepState: DisabledState = file && !file.error ? { disabled: true, disabledReason: "This result is kept already." } : {};
  const shownChecks = checks && checks.id === calc?.id ? checks : null;
  const run = async () => {
    if (!calc) return;
    const ticket = ++asked.current;
    setProblem(null);
    const payload: Record<string, unknown> = {};
    for (const input of calc.inputs) {
      const raw = textOf(input);
      if (raw.trim() === "") {
        // Everything that is left out is named as missing. An empty table is an answer where the calculator takes one.
        if (input.kind === "table" && input.minRows === 0 && !input.optional) payload[input.key] = [];
        continue;
      }
      // Text that is not a plain number (for example "1,5") goes to the daemon as typed, so its message names the problem.
      payload[input.key] = input.kind === "number" && Number.isFinite(Number(raw)) ? Number(raw) : raw;
    }
    try { const next = await mntApi.calculate(calc.id, payload); if (ticket === asked.current) setAnswer(next); }
    catch (reason) { if (ticket === asked.current) { setAnswer(null); setProblem({ text: errorText(reason), missing: (reason as { missing?: string[] }).missing ?? [] }); } }
  };
  const keepAnswer = async (kept: CalcAnswer) => {
    if (!calc || !project) return;
    const at = new Date(), path = keptPath(calc.id, at);
    setKeep({ answer: kept });
    // Written as a new file: "" is what an existing file does not hold, so none is ever replaced.
    try { await api.writeFile(project.root, path, keptText(calc, Object.fromEntries(calc.inputs.map(input => [input.key, textOf(input)])), kept, at), ""); setKeep({ answer: kept, path }); }
    catch (reason) { setKeep({ answer: kept, error: errorText(reason) }); }
  };
  const loadExample = (example: CalcExample) => { if (calc) enter(exampleNumbers(example), own ?? (isOwn(calc, values) ? values : undefined)); };
  return <div className="mnt-calculators">
    <div className="micro-actions"><Help id="mnt.area" row><label>Area <select value={area} onChange={event => choose({ area: event.target.value, selected: null })}>{areas.map(a => <option key={a.id} value={a.id}>{a.title}</option>)}</select></label></Help>
      <Help id="mnt.calculator" row><label>Calculator <select value={calc?.id ?? ""} onChange={event => choose({ area, selected: event.target.value })}>{calcs.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}</select></label></Help></div>
    {calc && <>
      <p>{calc.summary}</p><p><code>{calc.formula}</code></p>
      <form onSubmit={event => { event.preventDefault(); void run(); }}>
        <div className="mnt-form">{calc.inputs.map(input => <label key={input.key} className={problem?.missing.includes(input.key) ? "mnt-missing" : ""}>{input.label}{input.unit ? ` (${input.unit})` : ""}{input.optional ? " · optional" : ""}
          {input.kind === "choice" ? <select value={textOf(input)} onChange={event => enter({ ...values, [input.key]: event.target.value })}><option value="">Choose…</option>{input.choices.map(c => <option key={c}>{c}</option>)}</select>
            : input.kind === "table" ? <textarea aria-label={input.label} placeholder={`${input.columns.join(", ")} (${input.columnUnits.join(", ")}); one row per line`} value={textOf(input)} onChange={event => enter({ ...values, [input.key]: event.target.value })} />
              : <input inputMode="decimal" value={textOf(input)} onChange={event => enter({ ...values, [input.key]: event.target.value })} />}
          {input.help && <small>{input.help}</small>}</label>)}</div>
        <div className="micro-actions"><button ref={calculateButton} type="submit" className="micro-primary">Calculate</button>{calc.examples.map((ex, i) => <button type="button" key={i} onClick={() => loadExample(ex)}>Example: {ex.title}</button>)}
          {own && <button type="button" onClick={() => { enter(own); calculateButton.current?.focus(); }}>Bring back my numbers</button>}
          {calc.examples.length > 0 && <button type="button" title="Runs every example and compares the result with its known answer" onClick={() => void checkKnownAnswers()}>Check known answers</button>}</div>
      </form>
      {shownChecks && ("error" in shownChecks ? <Problem text={shownChecks.error} />
        : <ul className="mnt-checks" aria-label="Known-answer checks">{shownChecks.results.map((result, i) => <li key={i}>
          <span className={`state-badge state-${result.passed ? "passed" : "failed"}`}>{result.passed ? "matches" : "differs"}</span> {result.title}
          {result.problems.map(p => <small key={p.output}> {p.output}: expected {p.expected}, got {p.got === null ? "nothing" : Number(p.got.toPrecision(6))}</small>)}
          <small> · {result.reference}</small></li>)}</ul>)}
      <Problem text={problem?.text ?? null} />
      {answer && <div role="status"><table className="ws-table"><thead><tr><th scope="col">Result</th><th scope="col">Value</th><th scope="col">Comes from</th></tr></thead><tbody>{answer.outputs.map(o => <tr key={o.key}><td>{o.label}{o.help && <small>{o.help}</small>}</td><td>{o.value === null ? <small>{o.note}</small> : `${Number(o.value.toPrecision(6))} ${o.unit}`}</td><td><span className="state-badge">{o.valueLabel}</span></td></tr>)}</tbody></table>
        <Warnings items={answer.warnings} />
        {(answer.tables ?? []).filter(table => table.rows > 0).map(table => <TableRead key={table.key} table={table} columns={calc.inputs.find(input => input.key === table.key)?.columns ?? []} />)}
        <SeriesChart series={answer.series} />
        {answer.table && <ResultTable table={answer.table} />}
        {project && <div className="micro-actions">
          <Button title="Writes the inputs, the results and the whole table into a file of the project" {...keepState} onClick={() => void keepAnswer(answer)}>Keep in project</Button>
          {file?.path && <span>Kept in <code>{file.path}</code>. You find it in the Explorer.</span>}
        </div>}
        <Problem text={file?.error ? `Nothing was kept. ${file.error}` : null} /></div>}
      <details><summary>Limits and sources</summary><ul>{calc.limits.map((l, i) => <li key={i}>{l}</li>)}</ul><ul>{calc.sources.map((s, i) => <li key={i}>{s}</li>)}</ul></details>
    </>}
  </div>;
}
