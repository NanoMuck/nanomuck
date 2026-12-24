import { PanelTools } from "./PanelTools";
import { useState } from "react";
import type { ConnectionState, Health, Problem, ProjectOverview } from "../types";
import type { ProblemFix } from "../ide/problemFixes";
import { findingScope, headingOf, repairSteps, type RepairStep } from "../ide/repairAdvice";
import { shortRunName } from "../ide/runName";
import { findingWord } from "../ide/resultWords";
import { LoopSteps } from "./LoopSteps";
import "./design-health.css";

/** What a card is: the words of the Problems list, and for what is wrong what it means here. */
const cardWord = (problem: Problem, old: boolean) => old ? (problem.source === "build" ? "Earlier build" : "Earlier run")
  : problem.severity === "error" && (problem.kind ?? "broken") === "broken" ? "Stops the chip" : findingWord({ ...problem, scope: "current" })?.label ?? "Note";
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function DesignHealthPanel({ overview, error, connection, health, http, events, fixes, onFix, onOpenEvidence, onBuild, onInspect, onSource, onRuntime, onRefresh }: {
  overview: ProjectOverview | null; connection: ConnectionState; health: Health | null;
  error?: string | null;
  http: string; events: string;
  /** The buttons of the Problems list for a finding, and their press; the report of a finding; a new build. */
  fixes?: (problem: Problem) => ProblemFix[]; onFix: (problem: Problem, fix: ProblemFix) => void; onOpenEvidence: (problem: Problem) => void; onBuild: () => void;
  onInspect: (job: string) => void; onSource: (problem: Problem) => void;
  onRuntime: () => void; onRefresh: () => void;
}) {
  const [scope, setScope] = useState<"current" | "historical">("current");
  const [query, setQuery] = useState("");
  const issues = overview?.problems ?? [];
  const current = issues.filter(item => findingScope(item, overview?.runs ?? []) === "current");
  const historical = issues.filter(item => findingScope(item, overview?.runs ?? []) === "historical");
  const button = (problem: Problem, step: RepairStep) => step.fix === "evidence" ? <button onClick={() => onOpenEvidence(problem)}>Open evidence</button> : step.fix === "build" ? <button onClick={onBuild}>Build again</button>
    : step.fix ? <button title={step.fix.title} onClick={() => onFix(problem, step.fix as ProblemFix)}>{step.fix.label}</button> : null;
  const visible = (scope === "current" ? current : historical).filter(item => `${item.message} ${item.check ?? ""} ${item.job ?? ""} ${item.runName ?? ""} ${shortRunName(item.runName ?? "")}`.toLowerCase().includes(query.toLowerCase()));
  return <section className="design-health" aria-label="Design improvement workbench">
    <PanelTools info="Every finding with what to do about it, step by step." infoLabel="About this page"><button type="button" onClick={onRefresh}>Refresh evidence</button></PanelTools>
    <p>What the checks found, and what to do about it. Nothing happens until you press a button.</p>
    {overview?.results.some(item => item.state === "stale") && <p className="repair-stale" role="note">Some results are from before your last change. They show where to look, not that the design passes now.</p>}
    {overview && <div className="health-summary"><span>{count(current.filter(item => item.severity === "error").length, "finding stops", "findings stop")} the chip</span><span>{current.filter(item => item.severity === "warning").length} to look at</span><span>{historical.length} from earlier runs</span></div>}
    <nav aria-label="Finding scope"><button aria-pressed={scope === "current"} onClick={() => setScope("current")}>Current design</button><button aria-pressed={scope === "historical"} onClick={() => setScope("historical")}>Previous runs</button></nav>
    <input aria-label="Search repair findings" placeholder="Find a net, check or run…" value={query} onChange={event => setQuery(event.target.value)} />
    {error && <p role="alert">Could not refresh evidence: {error}. Use Refresh evidence to retry. {overview ? "Displayed findings are from the last successful refresh." : "No findings are available yet."}</p>}
    {!overview && !error && <p role="status">Loading project evidence…</p>}
    {overview && !visible.length && <p>{query ? "No matching findings." : scope === "historical" ? "Earlier runs left no findings." : "No findings. That does not prove that every check has run: Results says which ones did."}</p>}
    {visible.map(problem => { const said = headingOf(problem.message), steps = scope === "current" ? repairSteps(problem, fixes?.(problem) ?? []) : []; return <article key={problem.id} className={`repair-card severity-${problem.severity}`}>
      <small title={[problem.runName, problem.job].filter(Boolean).join(". ") || undefined}>{cardWord(problem, scope === "historical")} · {problem.runName ? shortRunName(problem.runName) : problem.job ?? "the settings now"}</small>
      <h3>{said.heading}</h3>{said.rest && <p>{said.rest}</p>}
      {scope === "historical" && <p>Kept to compare with. The design may have changed since.</p>}
      {steps.length > 0 && <ol className="repair-steps">{steps.map((step, i) => <li key={i}><span>{step.text}</span>{button(problem, step)}</li>)}</ol>}
      {problem.loop && scope === "current" && <LoopSteps steps={problem.loop} onOpen={(file, line) => onSource({ ...problem, action: "open.file", file, line })} />}
      <div className="repair-actions">{problem.job && <button onClick={() => onInspect(problem.job!)}>Inspect this run</button>}{problem.file && <button onClick={() => onSource(problem)}>Open source location</button>}</div>
    </article>; })}
    <details className="connection-identity"><summary>Connection & runtime identity · {connection}</summary>
      <dl><dt>Service</dt><dd>{http}</dd><dt>Events</dt><dd>{events}</dd><dt>Daemon build</dt><dd>{health?.revision ?? "not reported"} · {health?.version ?? "unknown"}</dd><dt>Execution runtime</dt><dd>{health ? `${health.runtime.type} · ${health.runtime.status} · ${health.runtime.detail}` : "Service unavailable"}</dd></dl>
      <p>Browser connectivity and Linux/WSL tool readiness are different checks. Matching addresses does not provide remote authentication or make Windows paths portable to another host.</p>
      <button onClick={onRuntime}>Inspect runtime setup</button>
    </details>
  </section>;
}
