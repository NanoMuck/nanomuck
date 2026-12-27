import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { plural } from "../ide/diagnostics";
import type { Job, JobArtifact } from "../types";
import { Chip, type ChipStatus } from "../ui";
import "./cace-cases.css";

/** cases.json as the service writes it (daemon/nanomuckd/adapters: cace_table.py, conditions.py). */
interface Case { /** Why it has no values. */ problem?: string; /** The conditions that differ between the cases, in words; empty when none does. */ at: string; /** The same as the data sheet has them. */ given: string; /** Beside cases.json. */ folder: string; files: string[] }
interface Measured { case: number; value: string | null; /** How far it is from the nearer limit, in words. */ room: string | null; outside: boolean }
interface Value { name: string; limit: string | null; lowest: string | null; typical: string | null; highest: string | null; verdict: "inside" | "outside" | "unchecked" | "unclear" | "unlimited" | "none";
  /** Why it is not checked or unclear. */ why?: string | null; /** What CACE made of all cases for the typical target, and whether it compared the two. */ aim?: string | null; /** So many cases gave no value. */ gone?: number; /** The worst one first; without a limit the highest. */ cases: Measured[] }
export interface CaseTable { cases: Case[]; values: Value[] }
/** "reading" while it is asked, "missing" for a run without a table, null when there is nothing to show. */
type Read = CaseTable | "reading" | "missing" | "unreadable" | null;

const FILE = "cases.json";
/** So many cases of a value stand open; the others come with a button. */
const FIRST = 8;
const WORDS: Record<Value["verdict"], { status: ChipStatus; label: string }> = { inside: { status: "passed", label: "Inside" }, outside: { status: "failed", label: "Outside" },
  unchecked: { status: "needs-review", label: "Not checked" }, unclear: { status: "needs-review", label: "Unclear" }, unlimited: { status: "not-run", label: "No limit" }, none: { status: "needs-review", label: "No result" } };
/** What a person has to look at stands first; the others keep the order of the data sheet. */
const RANK: Record<Value["verdict"], number> = { outside: 0, unchecked: 1, unclear: 1, none: 1, inside: 2, unlimited: 2 };

const ofConditions = (job: Job | null) => job?.kind === "conditions";

/** The table of a finished CACE run, or of a test in every corner, temperature and supply. */
export function useCaseTable(job: Job | null): Read {
  const every = ofConditions(job), ended = (job?.kind === "characterization" || every) && (job!.status === "succeeded" || job!.status === "failed") ? job : null;
  const path = ended?.artifacts.find(item => item.name === FILE)?.path, id = job?.id;
  const [read, setRead] = useState<{ path: string; answer: Read } | null>(null);
  useEffect(() => {
    if (!path || !id) return;
    let live = true;
    void fetch(api.artifactUrl(id, path)).then(async response => {
      const found = await response.json() as Partial<CaseTable> | null;
      if (!response.ok || !Array.isArray(found?.cases) || !Array.isArray(found.values)) throw new Error("not a table");
      const measured = every || found.values.some(value => value.verdict !== "none" || value.cases.some(one => one.value));
      if (live) setRead({ path, answer: measured ? found as CaseTable : null });
    }).catch(() => { if (live) setRead({ path, answer: "unreadable" }); });
    return () => { live = false; };
  }, [id, path, every]);
  if (!path) return ended?.artifacts.some(item => item.name === "summary.md") ? "missing" : null;
  return read?.path === path ? read.answer : "reading";
}

/** The outputs that stand beside the table: the files of a case are behind it. */
export function outputsBeside(job: Job, table: Read): JobArtifact[] {
  if (table === "reading") return job.artifacts.filter(item => !/\/parameters\/[^/]+\/run_[^/]+\//.test(item.path));
  if (!table || typeof table === "string") return job.artifacts;
  const base = baseOf(job), behind = new Set(table.cases.flatMap(one => one.files.map(name => `${base}${one.folder}/${name}`)));
  return job.artifacts.filter(item => !behind.has(item.path));
}
const baseOf = (job: Job) => job.artifacts.find(item => item.name === FILE)!.path.slice(0, -FILE.length);

/** Only a limit says which case is worst. Null when no case has a number. */
const orderOf = ({ cases }: Value) => cases.some(one => one.room) ? "the worst first" : cases.some(one => one.value !== null) ? "the highest first" : null;

function headline({ cases, values }: CaseTable): string {
  const all = values.length, count = (verdict: Value["verdict"]) => values.filter(value => value.verdict === verdict).length;
  const part = (found: number, one: string, more: string) => found > 0 && `${found} of ${plural(all, "value", "values")} ${found === 1 ? one : more}.`;
  const said = [part(count("outside"), "is outside its limits", "are outside their limits"), part(count("unchecked"), "is not checked", "are not checked"), part(count("unclear"), "is unclear", "are unclear"), part(count("none"), "has no result", "have no result")].filter(Boolean);
  const orders = new Set(values.map(orderOf)), order = orders.has("the worst first") ? `, the worst first${orders.has("the highest first") ? ", or without a limit the highest first" : ""}` : orders.has("the highest first") ? ", the highest first" : "";
  if (!said.length) said.push(count("unlimited") ? "No value is outside its limits." : all === 1 ? "The value is inside its limits." : `All ${all} values are inside their limits.`);
  return `${said.join(" ")} ${cases.length ? `The run has ${plural(cases.length, "case", "cases")}. Press a value to see its cases${order}.` : ""}`.trim();
}

const Unknown = ({ said }: { said: string }) => <><span aria-hidden="true">–</span><span className="ui-sr-only">{said}</span></>;

/** Where a value was worst and by how much. */
function Worst({ value, cases }: { value: Value; cases: Case[] }) {
  const worst = value.cases.find(one => one.room);
  if (value.verdict === "none" && value.gone) return <>{value.gone} of {plural(value.cases.length, "case", "cases")} gave no value</>;
  if (!worst) return <Unknown said={value.limit ? "not known" : "no limit"} />;
  return <>{cases[worst.case]!.at || "The only case"}<small className={worst.outside ? "cace-over" : undefined}>{worst.room}</small></>;
}

/** The cases of one value, each with its files. */
function Cases({ value, cases, every, open }: { value: Value; cases: Case[]; every: boolean; open: (one: Case, name: string) => void }) {
  const [all, setAll] = useState(false), next = useRef<HTMLLIElement>(null);
  // The pressed button is gone then: the cursor goes on where the list goes on.
  useEffect(() => { if (all) next.current?.focus(); }, [all]);
  const order = orderOf(value), known = order !== null;
  return <>
    {!known && <p className="eng-muted">{every ? "No case has a solution, so there is no value." : value.verdict === "none" ? "CACE has no result for this value." : "The files do not say in which case CACE measured this value."} Each case has its own files here.</p>}
    <ol aria-label={`Cases of ${value.name}${order ? `, ${order}` : ""}`}>{(all ? value.cases : value.cases.slice(0, FIRST)).map((one, at) => {
      const about = cases[one.case]!, name = about.at || "the only case";
      return <li key={one.case} {...(all && at === FIRST && { ref: next, tabIndex: -1 })}>
        {(known || about.problem) && <><b>{about.problem ? "Not solved" : one.value ?? "no value"}</b>{one.room && <span className={one.outside ? "cace-over" : undefined}>, {one.room}</span>}: </>}<span title={about.given || undefined}>{name}</span>{about.problem && <small>{about.problem}</small>}
        <span className="cace-files">{about.files.map(file => <button type="button" className="eng-link" key={file} aria-label={`Open ${file}, ${name}`} onClick={() => open(about, file)}>{file}</button>)}</span>
      </li>;
    })}</ol>
    {!all && value.cases.length > FIRST && <div className="eng-actions"><button type="button" onClick={() => setAll(true)}>Show all {value.cases.length} cases</button></div>}
  </>;
}

/** Every value of the data sheet of a CACE run, or every limit of a test in all conditions: its limit, what was measured, and in which case it was worst. A value opens its cases. */
export function CaceCases({ job, table, onOpen }: { job: Job; table: Read; onOpen: (artifact: JobArtifact) => void }) {
  const [chosen, setChosen] = useState<Value | null>(null);
  if (!table || table === "reading") return null;
  if (table === "missing") return <p className="eng-muted">This run has no table of its cases. The file summary.md in the outputs has the values. If the run is from before version 0.6.0, run CACE again.</p>;
  const every = ofConditions(job);
  if (table === "unreadable") return <p className="eng-needs">The table of this run cannot be read. {every ? "Run the test again." : "The file summary.md in the outputs has the values."}</p>;
  const values = [...table.values].sort((a, b) => RANK[a.verdict] - RANK[b.verdict]), base = baseOf(job);
  const open = (one: Case, name: string) => { const path = `${base}${one.folder}/${name}`; onOpen(job.artifacts.find(item => item.path === path) ?? { name, path, mediaType: "text/plain" }); };
  const cell = (label: string, text: string | null) => <td role="cell" data-label={label}>{text ?? <Unknown said="not known" />}</td>;
  const title = every ? "Limits in every case" : "Values of the data sheet";
  const tried = every ? job.runOptions?.conditions : undefined, otherSupply = Boolean(tried?.supply && tried.factors.some(factor => factor !== 1));
  return <section className="cace-cases" aria-label={title}>
    <strong>{title}</strong>
    <p>{headline(table)}</p>
    {otherSupply && values.some(value => value.verdict === "outside") && <p>An output that goes up to the supply is higher and lower with it. Its limit needs room for the lowest and the highest supply. Or choose Leave the supply as it is.</p>}
    <table role="table" aria-label={every ? "Each limit with its worst case" : "Each value of the data sheet with its worst case"}>
      <thead role="rowgroup"><tr role="row">{["Value", "Limit", "Lowest", "Typical", "Highest", "Worst case", "Result"].map(name => <th key={name} role="columnheader" scope="col">{name}</th>)}</tr></thead>
      {values.map((value, at) => { const shown = chosen === value, some = value.cases.length > 0; return <tbody role="rowgroup" key={at}>
        <tr role="row" data-opens={some || undefined} onClick={some ? () => setChosen(shown ? null : value) : undefined}>
          <th role="rowheader" scope="row">{some ? <button type="button" className="eng-link" aria-expanded={shown}>{value.name}</button> : value.name}</th>
          <td role="cell" data-label="Limit">{value.limit ?? "none"}{value.aim && <small>{value.aim}</small>}</td>
          {cell("Lowest", value.lowest)}{cell("Typical", value.typical)}{cell("Highest", value.highest)}
          <td role="cell" data-label="Worst case"><Worst value={value} cases={table.cases} /></td>
          <td role="cell" data-label="Result"><Chip {...WORDS[value.verdict]} />{value.why && <small>{value.why}</small>}</td>
        </tr>
        {shown && <tr role="row" className="cace-shown"><td role="cell" colSpan={7}><Cases value={value} cases={table.cases} every={every} open={open} /></td></tr>}
      </tbody>; })}
    </table>
    <p className="eng-muted">{every ? "Typical is the case with typical transistors, 27 °C and the supply as it is, if the run has it." : "Typical is the case with the typical conditions of the data sheet, if the run has it."}</p>
  </section>;
}
