import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import { errorText, mntApi, type CalcAnswer, type CalcExample, type CalcInput, type Calculator, type Catalogue, type ExampleCheck } from "../../api/mntClient";
import type { ProjectInfo } from "../../types";
import type { CalcMemory, Numbers } from "./calcMemory";
import { keptPath, keptText } from "./keptResult";
import { useKept } from "./place";
import { ResultTable } from "./ResultTable";
import { SeriesChart } from "./SeriesChart";
import { Problem, useLoad, Warnings } from "./shared";
import { Help } from "../FieldHelp";
import { Answer, Button, type DisabledState } from "../../ui";

/** How the program understood a pasted table. "4,5" in a table with two columns is 4 and 5: only the person can see that it was one number. */
function TableRead({ table, columns }: { table: NonNullable<CalcAnswer["tables"]>[number]; columns: string[] }) {
  return <details open={table.heading !== null}><summary>How the table was read: {table.label}</summary>
    <p>{table.rows} {table.rows === 1 ? "row" : "rows"}. {table.heading === null ? "No line was read as a heading." : `Line ${table.headingLine} was read as a heading: ${table.heading}.`}{table.rows > table.first.length && ` These are the first ${table.first.length}:`}</p>
    <table className="ws-table"><thead><tr>{columns.map(column => <th key={column} scope="col">{column}</th>)}</tr></thead><tbody>{table.first.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody></table></details>;
}

/** An example as text, the way it stands in the fields. */
const exampleNumbers = (example: CalcExample): Numbers => Object.fromEntries(Object.entries(example.inputs).map(([k, v]) => [k, Array.isArray(v) ? v.map(r => (Array.isArray(r) ? r.join(",") : String(r))).join("\n") : String(v)]));
/** What a row of a table holds, with the first row of the first example that has one: "n, k, thickness (nm); one row per line, for example 2.3, 0, 75". */
const rowHint = (calc: Calculator, { key, columns, columnUnits }: CalcInput) => {
  const row = calc.examples.map(example => example.inputs[key]).find((rows): rows is unknown[][] => Array.isArray(rows) && Array.isArray(rows[0]))?.[0];
  return `${columns.map((column, i) => columnUnits[i] ? `${column} (${columnUnits[i]})` : column).join(", ")}; one row per line${row ? `, for example ${row.map(cell => typeof cell === "number" ? Number(cell.toPrecision(4)) : cell).join(", ")}` : ""}`;
};
/** Numbers of the person's own: something stands in the fields, and it is none of the examples. */
const isOwn = (calc: Calculator, numbers: Numbers) => Object.values(numbers).some(text => text.trim())
  && !calc.examples.map(exampleNumbers).some(example => Object.keys({ ...example, ...numbers }).every(key => (example[key] ?? "") === (numbers[key] ?? "")));

/** What "Bring back my numbers" gives after something else is put into the fields: the numbers of now when they were typed, else the ones from before. */
const toBringBack = (calc: Calculator, { values, own, films }: CalcMemory): Numbers | undefined => {
  const now = values[calc.id] ?? {}, before = own[calc.id], taken = films?.[calc.id];
  const untouched = taken && Object.entries(taken).every(([key, text]) => now[key] === text);
  return isOwn(calc, now) && !(before && untouched) ? now : before;
};

/** The table of an optical film stack: a process can fill in how thick each film is. */
const isFilms = (input: CalcInput) => input.columns.includes("n") && input.columns.includes("thickness");
/** One row of it. Only an open gap has a known n and k; those of a film stay empty instead of a guess. */
const filmRow = ({ columns }: CalcInput, { material, thicknessNm }: { material: string | null; thicknessNm: number }) =>
  columns.map(column => column === "thickness" ? String(thicknessNm) : material === null ? (column === "n" ? "1" : "0") : "").join(", ");

export function CalculatorSection({ memory, project, names = {} }: { memory?: { current: CalcMemory }; project?: ProjectInfo; names?: Record<string, string> }) {
  const [catalogue, error, reload] = useLoad<Catalogue>(() => mntApi.catalogue(), []);
  const [kept, setKept] = useState<CalcMemory>(() => memory?.current ?? { area: "film", selected: null, values: {}, own: {} });
  const [made, setMade] = useKept(project?.descriptorPath, "result", null);
  const [problem, setProblem] = useState<{ text: string; missing: string[] } | null>(null);
  const [checks, setChecks] = useState<{ id: string; results: ExampleCheck[] } | { id: string; error: string } | null>(null);
  // What became of "Keep in project" for one answer; the next answer starts afresh.
  const [keep, setKeep] = useKept(project?.descriptorPath, "kept", null);
  useEffect(() => { // the file of an earlier visit can be gone; without an answer of the service the mark stays
    const path = keep?.path;
    if (!project || !path) return;
    let live = true;
    void api.listFiles(project.root).then(files => { if (live && !files.some(file => file.path === path)) setKeep(now => now?.path === path ? null : now); }).catch(() => undefined);
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /** What the process gave. It stays while n and k are typed, as it says which row is which film. */
  const [taken, setTaken] = useState<string | null>(null);
  const asked = useRef(0), taking = useRef(0);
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
  // One from an earlier visit comes back only for the same numbers.
  const answer = made && calc && made.calculator === calc.id && made.numbers === JSON.stringify(values) ? made.answer : null;
  /** What a field shows, and so what is sent: a kept choice that is not offered any more is no choice. */
  const textOf = (input: CalcInput) => { const text = values[input.key] ?? ""; return input.kind === "choice" && !input.choices.includes(text) ? "" : text; };
  /** Why a field has no say in this calculation. Its number stays in it for when the choice changes back. */
  const unused = ({ usedWhen }: CalcInput) => {
    const choice = usedWhen && calc?.inputs.find(input => input.key === usedWhen.key), chosen = choice && textOf(choice);
    return chosen && chosen !== usedWhen!.value ? `Not used while "${choice.label}" is "${chosen}".` : null;
  };
  // A result belongs to the numbers it was made from: it goes away as soon as one of them changes.
  const dropResult = () => { asked.current += 1; setMade(null); setProblem(null); };
  const enter = (next: Numbers, ownBelow?: Numbers) => {
    if (!calc) return;
    dropResult();
    setKept(all => ({ ...all, values: { ...all.values, [calc.id]: next }, own: { ...all.own, [calc.id]: ownBelow }, films: { ...all.films, [calc.id]: undefined } }));
  };
  /** Typed over an example, the numbers are the person's own. A table from the process waits for its n and k: the way back stays. */
  const typeIn = (key: string, text: string) => {
    const next = { ...values, [key]: text };
    if (!calc || !kept.films?.[calc.id]) { enter(next); return; }
    dropResult();
    setKept(all => ({ ...all, values: { ...all.values, [calc.id]: next } }));
  };
  const forgetFilms = () => { taking.current += 1; setTaken(null); };
  const takeFilms = async (input: CalcInput) => {
    if (!calc || !project) return;
    forgetFilms(); setProblem(null);
    const ticket = taking.current;
    try {
      const { films } = await mntApi.simulate({ descriptorPath: project.descriptorPath });
      if (ticket !== taking.current || !films) return;
      const place = `at ${films.xUm} µm, the middle of the cut.`;
      if (!films.layers?.length) { setTaken(films.layers ? `The process leaves no film on the wafer ${place}` : `The process leaves no wafer ${place}`); return; }
      const rows = films.layers.map(film => filmRow(input, film)).join("\n");
      dropResult();
      setKept(all => { const now = all.values[calc.id] ?? {}; return { ...all, values: { ...all.values, [calc.id]: { ...now, [input.key]: rows } }, own: { ...all.own, [calc.id]: toBringBack(calc, all) }, films: { ...all.films, [calc.id]: { [input.key]: rows } } }; });
      setTaken(`From the top down: ${films.layers.map(film => `${film.material === null ? "open gap" : names[film.material] ?? film.material} ${film.thicknessNm} nm`).join(", ")}. Read ${place} Fill in n and k.${films.everywhere ? "" : " Elsewhere on the cut the films are different."}`);
    } catch (reason) { if (ticket === taking.current) setProblem({ text: errorText(reason), missing: [] }); }
  };
  const choose = (next: Partial<CalcMemory>) => { dropResult(); forgetFilms(); setChecks(null); setKept(all => ({ ...all, ...next })); };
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
      if (unused(input)) continue;
      const raw = textOf(input);
      if (raw.trim() === "") {
        // Everything that is left out is named as missing. An empty table is an answer where the calculator takes one.
        if (input.kind === "table" && input.minRows === 0 && !input.optional) payload[input.key] = [];
        continue;
      }
      // Text that is not a plain number (for example "1,5") goes to the daemon as typed, so its message names the problem.
      payload[input.key] = input.kind === "number" && Number.isFinite(Number(raw)) ? Number(raw) : raw;
    }
    try { const next = await mntApi.calculate(calc.id, payload); if (ticket === asked.current) setMade({ calculator: calc.id, numbers: JSON.stringify(values), answer: next }); }
    catch (reason) { if (ticket === asked.current) { setMade(null); setProblem({ text: errorText(reason), missing: (reason as { missing?: string[] }).missing ?? [] }); } }
  };
  const keepAnswer = async (kept: CalcAnswer) => {
    if (!calc || !project) return;
    const at = new Date(), path = keptPath(calc.id, at);
    setKeep({ answer: kept });
    // Written as a new file: "" is what an existing file does not hold, so none is ever replaced.
    try { await api.writeFile(project.root, path, keptText(calc, Object.fromEntries(calc.inputs.map(input => [input.key, unused(input) ? "" : textOf(input)])), kept, at), ""); setKeep({ answer: kept, path }); }
    catch (reason) { setKeep({ answer: kept, error: errorText(reason) }); }
  };
  const loadExample = (example: CalcExample) => { forgetFilms(); if (calc) enter(exampleNumbers(example), toBringBack(calc, kept)); };
  return <div className="mnt-calculators">
    <div className="micro-actions"><Help id="mnt.area" row><label>Area <select value={area} onChange={event => choose({ area: event.target.value, selected: null })}>{areas.map(a => <option key={a.id} value={a.id}>{a.title}</option>)}</select></label></Help>
      <Help id="mnt.calculator" row><label>Calculator <select value={calc?.id ?? ""} onChange={event => choose({ area, selected: event.target.value })}>{calcs.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}</select></label></Help></div>
    {calc && <>
      <p>{calc.summary}</p><p><code>{calc.formula}</code></p>
      <form onSubmit={event => { event.preventDefault(); void run(); }}>
        <div className="mnt-form">{calc.inputs.map(input => <label key={input.key} className={problem?.missing.includes(input.key) ? "mnt-missing" : ""}>{input.label}{input.unit ? ` (${input.unit})` : ""}{input.optional ? " · optional" : ""}
          {input.kind === "choice" ? <select value={textOf(input)} onChange={event => typeIn(input.key, event.target.value)}><option value="">Choose…</option>{input.choices.map(c => <option key={c}>{c}</option>)}</select>
            : input.kind === "table" ? <textarea aria-label={input.label} placeholder={rowHint(calc, input)} value={textOf(input)} onChange={event => typeIn(input.key, event.target.value)} />
              : <input inputMode="decimal" disabled={unused(input) !== null} value={textOf(input)} onChange={event => typeIn(input.key, event.target.value)} />}
          {(unused(input) ?? input.help) && <small>{unused(input) ?? input.help}</small>}</label>)}</div>
        <div className="micro-actions"><button ref={calculateButton} type="submit" className="micro-primary">Calculate</button>{calc.examples.map((ex, i) => <button type="button" key={i} onClick={() => loadExample(ex)}>Example: {ex.title}</button>)}
          {project && calc.inputs.filter(isFilms).map(input => <button key={input.key} type="button" title="Fills the table with the films of the saved process, from the top down. n and k stay empty" onClick={() => void takeFilms(input)}>Take my films</button>)}
          {own && <button type="button" onClick={() => { forgetFilms(); const now = toBringBack(calc, kept); enter(own, now === own ? undefined : now); calculateButton.current?.focus(); }}>Bring back my numbers</button>}
          {calc.examples.length > 0 && <button type="button" title="Runs every example and compares the result with its known answer" onClick={() => void checkKnownAnswers()}>Check known answers</button>}</div>
        <Answer tone="done" text={taken} />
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
