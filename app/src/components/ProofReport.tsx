import { useEffect, useState } from "react";
import { api } from "../api/client";
import { endingOf, type ResultWord } from "../ide/resultWords";
import { CHECK_NAMES } from "../ide/runName";
import type { Job } from "../types";
import { Chip } from "../ui";
import { HelpMark } from "./FieldHelp";

interface Line { name: string | null; file: string | null; line: number | null; text: string | null }
interface Rule extends Line { result: "proven" | "broken" | "not_decided" | "not_checked"; /** Whether the if around the rule was ever true; null: not known. */ tried: boolean | null }
interface Cover extends Line { result: "reached" | "not_reached" | "not_decided" | "not_checked"; withinSteps: number | null }
/** formal-report.json as the service writes it (daemon/nanomuckd/adapters/formal.py). */
interface Report { mode: "bounded" | "induction"; depth: number; holdsForSteps: number; rules: Rule[]; assumed: Line[]; covers: Cover[]; memories?: { name: string }[]; /** What begins with a value from the text or a file. */ startValues?: { name: string }[]; severalClocks?: boolean; clocks?: string[]; /** What the proof chose or left out by itself. */ notes?: string[] }

const REPORT = "formal-report.json";
/** So many lines stand open; a longer list is opened by hand. */
const SHORT = 8;
/** So many names stand in a sentence. */
const NAMES = 6;
const steps = (count: number) => `${count} step${count === 1 ? "" : "s"}`;

/** Only a rule that was tried is green: the others hold because nothing happened. */
export function ruleWord(rule: Rule, { mode, depth, holdsForSteps }: Pick<Report, "mode" | "depth" | "holdsForSteps">): ResultWord {
  if (rule.result === "broken") return { status: "failed", label: "Broken" };
  if (rule.result === "not_checked") return { status: "not-run", label: "Not checked" };
  if (rule.result === "not_decided") return { status: "needs-review", label: !holdsForSteps ? "Not decided" : `Holds for ${steps(holdsForSteps)}${rule.tried === false ? ", not tested" : ""}` };
  if (rule.tried) return { status: "passed", label: mode === "induction" ? "Proven for all time" : `Proven for ${steps(depth)}` };
  return { status: "needs-review", label: rule.tried === false ? "Holds, not tested" : "Holds, not known if tested" };
}

export function coverWord({ result, withinSteps }: Cover): ResultWord {
  if (result === "reached") return { status: "passed", label: "Reached" };
  if (result === "not_reached") return { status: "needs-review", label: `Not reached within ${steps(withinSteps ?? 0)}` };
  return result === "not_decided" ? { status: "needs-review", label: "Not decided" } : { status: "not-run", label: "Not checked" };
}

/** The setting that the service speaks of after a proof without its result (daemon/nanomuckd/proof_reason.py and proof_files.py). */
const SETTINGS = "settings.digitalVerification", NOT_LISTED = /not on the list of the proof\b/;
/** What to do after a proof without its result, and the way to the setting. Nothing for a broken rule, whose line and waveform say more, and for other runs. */
export function ProofAdvice({ job, onSettings }: { job: Job; onSettings?: (section: "digitalVerification", field?: string) => void }) {
  const { hint, action } = job.errorDetails ?? {};
  if (!job.id.startsWith("formal-") || job.status !== "failed" || !hint && action !== SETTINGS) return null;
  const [field, label] = endingOf(job) === "not_decided" ? ["depth", "Open the number of clock steps"] : NOT_LISTED.test(job.error ?? "") ? ["sources", "Open the files of the proof"] : [null, "Open the settings of the proof"];
  return <p>{hint}{onSettings && action === SETTINGS && <>{hint && " "}<button className="eng-link" onClick={() => onSettings("digitalVerification", `digitalVerification.formal${field ? `.${field}` : ""}`)}>{label}</button></>}</p>;
}

/** Every line that a proof was about: the rules, what it took as true, and the states it looked for. Nothing for other runs. */
export function ProofReport({ job, onSource }: { job: Job; onSource: (path: string, line: number) => void }) {
  const path = job.status === "succeeded" || job.status === "failed" ? job.artifacts.find(item => item.name === REPORT)?.path : undefined;
  const [report, setReport] = useState<Report | "old" | "unreadable" | null>(null);
  useEffect(() => {
    let live = true;
    setReport(null);
    if (path) void fetch(api.artifactUrl(job.id, path)).then(async response => {
      const read = await response.json() as Partial<Report> | null;
      if (!response.ok || !read || typeof read !== "object") throw new Error("not a report");
      if (live) setReport([read.rules, read.assumed, read.covers].every(Array.isArray) ? read as Report : "old");
    }).catch(() => { if (live) setReport("unreadable"); });
    return () => { live = false; };
  }, [job.id, path]);
  if (!path || !report) return null;
  if (report === "unreadable") return <p className="eng-needs">The report of this proof cannot be read. Run it again.</p>;
  if (report === "old") return <p className="eng-muted">This proof is from an earlier version. Run it again to see each rule here.</p>;
  const { rules, assumed, covers, memories = [], startValues = [], severalClocks, clocks, notes = [] } = report;
  const words = rules.map(rule => ({ line: rule, word: ruleWord(rule, report) }));
  const rank = (status: string) => ["failed", "needs-review", "not-run", "passed"].indexOf(status);
  words.sort((a, b) => rank(a.word.status) - rank(b.word.status));
  return <>
    {notes.map(note => <p key={note}>{note}</p>)}
    {rules.length > 0 && <Lines title="Rules" rows={words} onSource={onSource} note={words.some(({ word }) => word.label.includes("not tested"))
      ? "Not tested: the rule holds, but the if around it never became true, so there was nothing to break. Allow more clock steps." : undefined} />}
    {assumed.length > 0 && <Lines title="Assumed" rows={assumed.map(line => ({ line }))} onSource={onSource}
      note="The proof takes these lines as true and does not check them. A wrong one can hide a fault." />}
    {covers.length > 0 && <Lines title="Cover lines" rows={covers.map(line => ({ line, word: coverWord(line) }))} onSource={onSource}
      note={covers.every(cover => cover.result === "not_checked") ? "They are looked for only after the rules hold." : "A cover line asks if the design can get to a state at all."} />}
    {startValues.length > 0 && <p className="eng-muted">The proof begins with the start values that your files give to {startValues.slice(0, NAMES).map(item => item.name).join(", ")}{startValues.length > NAMES ? ` and ${startValues.length - NAMES} more` : ""}. A chip does not have them. <HelpMark name="start values" text="In a chip they can have any value when the power comes: a register needs a reset, and a memory has to be written first." /></p>}
    {severalClocks && (clocks?.length ?? 2) > 1 && <p className="eng-muted">This proof has more than one clock. It does not show that a crossing from one clock to another is safe. Look at "{CHECK_NAMES.cdc}" for that, and take more steps than with one clock. <HelpMark name="a proof with several clocks" text="A step is one clock edge, and each clock ticks at its own time. Edges at the same moment are one step. In the proof all bits of a crossing arrive together; in a chip they do not." /></p>}
    {memories.length > 0 && <p className="eng-muted">For the proof each word of {memories.map(item => item.name).join(", ")} became a register.</p>}
  </>;
}

function Lines({ title, rows, note, onSource }: { title: string; rows: { line: Line; word?: ResultWord }[]; note?: string; onSource: (path: string, line: number) => void }) {
  return <details open={rows.length <= SHORT || rows.some(row => row.word?.status === "failed")}><summary>{title} ({rows.length})</summary>
    {note && <p className="eng-muted">{note}</p>}
    <ul className="eng-list" aria-label={title}>{rows.map(({ line, word }, index) => <li key={index}>
      {word && <><Chip {...word} />{" "}</>}<code>{line.text ?? line.name ?? "A line without a text"}</code>
      {line.file && line.line && <> <button className="eng-link" onClick={() => onSource(line.file!, line.line!)}>Open {line.file}, line {line.line}</button></>}
    </li>)}</ul>
  </details>;
}
