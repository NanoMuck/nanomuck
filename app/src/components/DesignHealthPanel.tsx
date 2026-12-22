import { PanelTools } from "./PanelTools";
import { useState } from "react";
import type { ConnectionState, Health, Problem, ProjectOverview } from "../types";
import { findingScope, repairAdvice } from "../ide/repairAdvice";
import { shortRunName } from "../ide/runName";
import "./design-health.css";

export function DesignHealthPanel({ overview, error, connection, health, http, events, onSettings, onInspect, onSource, onRuntime, onRefresh }: {
  overview: ProjectOverview | null; connection: ConnectionState; health: Health | null;
  error?: string | null;
  http: string; events: string; onSettings: (section: string) => void;
  onInspect: (job: string) => void; onSource: (problem: Problem) => void;
  onRuntime: () => void; onRefresh: () => void;
}) {
  const [scope, setScope] = useState<"current" | "historical">("current");
  const [query, setQuery] = useState("");
  const issues = overview?.problems ?? [];
  const current = issues.filter(item => findingScope(item, overview?.runs ?? []) === "current");
  const historical = issues.filter(item => findingScope(item, overview?.runs ?? []) === "historical");
  const visible = (scope === "current" ? current : historical).filter(item => `${item.message} ${item.check ?? ""} ${item.job ?? ""} ${item.runName ?? ""} ${shortRunName(item.runName ?? "")}`.toLowerCase().includes(query.toLowerCase()));
  return <section className="design-health" aria-label="Design improvement workbench">
    <PanelTools info="The path: review, investigate, configure, verify." infoLabel="About this workbench"><button type="button" onClick={onRefresh}>Refresh evidence</button></PanelTools>
    <p>Use real findings to choose the next repair. Nothing here changes constraints, waives a warning or starts a build automatically.</p>
    {overview?.results.some(item => item.state === "stale") && <p className="repair-stale" role="note">Some recorded results are out of date for the current inputs/settings. Treat them as diagnostic evidence, not proof that your current design passes.</p>}
    {overview && <div className="health-summary"><span>{current.filter(item => item.severity === "error").length} current blockers</span><span>{current.filter(item => item.severity === "warning").length} current review items</span><span>{historical.length} historical findings</span></div>}
    <nav aria-label="Finding scope"><button aria-pressed={scope === "current"} onClick={() => setScope("current")}>Current design</button><button aria-pressed={scope === "historical"} onClick={() => setScope("historical")}>Previous runs</button></nav>
    <input aria-label="Search repair findings" placeholder="Find a net, check or run…" value={query} onChange={event => setQuery(event.target.value)} />
    {error && <p role="alert">Could not refresh evidence: {error}. Use Refresh evidence to retry. {overview ? "Displayed findings are from the last successful refresh." : "No findings are available yet."}</p>}
    {!overview && !error && <p role="status">Loading project evidence…</p>}
    {overview && !visible.length && <p>{query ? "No matching findings." : scope === "historical" ? "No historical findings recorded." : "No current findings indexed. This is not proof that every engineering check passed; inspect coverage and missing checks in Run review."}</p>}
    {visible.map(problem => { const advice = repairAdvice(problem); return <article key={problem.id} className={`repair-card severity-${problem.severity}`}>
      <small title={[problem.runName, problem.job].filter(Boolean).join(". ") || undefined}>{scope === "historical" ? "HISTORICAL EVIDENCE" : problem.severity.toUpperCase()} · {problem.runName ? shortRunName(problem.runName) : problem.job ?? "current configuration"} · {problem.check ?? problem.source}</small>
      <h3>{advice.title}</h3><details><summary>Finding and recorded details</summary><p>{problem.message}</p></details>
      {scope === "historical" ? <p>Preserved for comparison. Inspect current configuration before treating an earlier failure as today's blocker.</p> : <>
        <p><b>1 · Investigate.</b> {advice.investigate}</p><p><b>2 · Parameters and source.</b> {advice.parameters}</p><p><b>3 · Verify the repair.</b> {advice.verify}</p>
      </>}
      <div className="repair-actions">{problem.job && <button onClick={() => onInspect(problem.job!)}>Inspect this run</button>}{problem.file && <button onClick={() => onSource(problem)}>Open source location</button>}{scope === "current" && <button onClick={() => onSettings(advice.section)}>Review relevant settings</button>}</div>
    </article>; })}
    <details className="connection-identity"><summary>Connection & runtime identity · {connection}</summary>
      <dl><dt>Service</dt><dd>{http}</dd><dt>Events</dt><dd>{events}</dd><dt>Daemon build</dt><dd>{health?.revision ?? "not reported"} · {health?.version ?? "unknown"}</dd><dt>Execution runtime</dt><dd>{health ? `${health.runtime.type} · ${health.runtime.status} · ${health.runtime.detail}` : "Service unavailable"}</dd></dl>
      <p>Browser connectivity and Linux/WSL tool readiness are different checks. Matching addresses does not provide remote authentication or make Windows paths portable to another host.</p>
      <button onClick={onRuntime}>Inspect runtime setup</button>
    </details>
  </section>;
}
