import { CHECKING, type ProblemFix } from "../ide/problemFixes";
import { When } from "./When";
import { EarlierRunsNote } from "./EarlierRuns";
import { useMemo, useState } from "react";
import type { Job, JobArtifact, Problem, ProjectRun } from "../types";
import { duration } from "./FlowPanel";
import { runName, shortRunName } from "../ide/runName";
import { hasEvidence } from "../ide/evidence";
import { openFindings } from "../ide/nextStep";
import { RunFailureAction } from "../wave/integration/FailureAction";
import type { WaveFocusRequest } from "../wave/model/types";
import { runChip } from "../ide/runChip";
import { Info } from "lucide-react";
import { Chip, EmptyState } from "../ui";
import "./problems.css";

export type DockTab = "problems" | "runs";
const SEVERITY_FILTERS: [Problem["severity"], string][] = [["error", "Errors"], ["warning", "Review"], ["info", "Info"]];
/** The finding's state in the fixed status words: icon, colour and word. A note is not a status, so it is not a status chip. */
function SeverityMark({ severity }: { severity: Problem["severity"] }) {
  if (severity === "error") return <Chip status="failed" />;
  if (severity === "warning") return <Chip status="needs-review" />;
  return <span className="problem-note"><Info size={12} aria-hidden="true" />Info</span>;
}
const SOURCES: Problem["source"][] = ["design", "target", "simulation", "build", "results", "runtime"];
const sourceWord = (source: Problem["source"]) => source === "build" ? "Chip build" : source;

/** Problems visible under the given filters, most severe first. */
export function filterProblems(problems: Problem[], severities: Set<Problem["severity"]>, source: Problem["source"] | "all", query: string): Problem[] {
  const needle = query.trim().toLowerCase();
  return problems.filter((item) => severities.has(item.severity) && (source === "all" || item.source === source)
    && (!needle || `${item.message} ${item.file ?? ""} ${item.instance ?? ""} ${item.runName ?? ""} ${shortRunName(item.runName ?? "")} ${item.job ?? ""}`.toLowerCase().includes(needle)));
}

function location(problem: Problem): string {
  if (problem.file) return `${problem.file}${problem.line ? `:${problem.line}` : ""}`;
  if (problem.step) return problem.step;
  if (problem.job) return problem.runName ? shortRunName(problem.runName) : problem.job;
  return problem.source;
}

/** The place column already says the run's name: the row does not say it a second time. */
const namesRun = (problem: Problem) => Boolean(problem.runName) && location(problem) === shortRunName(problem.runName!);
/** The tooltip of a shortened run name: the full name when the row cut its date short, and always the run's ID. */
const runTitle = (name: string, id: string | undefined) => `${shortRunName(name) === name ? "" : `${name}. `}Internal run ID: ${id}`;

function WaiverForm({ problem, onWaive, onCancel }: { problem: Problem; onWaive: (reason: string, author: string) => Promise<void>; onCancel: () => void }) {
  const [reason, setReason] = useState("");
  const [author, setAuthor] = useState(() => { try { return window.localStorage.getItem("nanomuck.waiver.author") ?? ""; } catch { return ""; } });
  const [busy, setBusy] = useState(false);
  const valid = reason.trim().length >= 10 && author.trim().length > 0;
  return <div className="waiver-form" role="group" aria-label="Waive finding">
    <p>Accept <b>{problem.message.split(":")[0]}</b> for build <code>{problem.job}</code>. Say why it is acceptable; the waiver is stored in the project file with your name and the date, and covers this build only.</p>
    <textarea aria-label="Waiver reason" placeholder="Why this finding is acceptable (at least 10 characters)" value={reason} onChange={(event) => setReason(event.target.value)} />
    <input aria-label="Waiver author" placeholder="Your name" value={author} onChange={(event) => setAuthor(event.target.value)} />
    <div className="ws-actions"><button disabled={!valid || busy} onClick={() => {
      setBusy(true);
      try { window.localStorage.setItem("nanomuck.waiver.author", author.trim()); } catch { /* storage unavailable */ }
      void onWaive(reason.trim(), author.trim()).finally(() => setBusy(false));
    }}>Record waiver</button><button onClick={onCancel}>Cancel</button></div>
  </div>;
}

/** The bottom dock: every problem of the project with where it lives, and every run. */
export function ProblemsDock({ tab, problems, runs, height, initialSource, initialOpen, onTab, onAction, onOpenEvidence, fixes, onFix, checking, onOpenFailure, onWaive, onRemoveWaiver, onOpenRun, onCancelRun, onCompareRuns, onRunOutputs, earlierRuns, onShowEarlier, onResizeStart, reading, unread }: {
  /** The saved results are not read yet, or why they could not be: then nobody knows whether there are problems. */ reading?: boolean; unread?: string | null;
  /** Only the open findings of this build, as many as the button said that led here. */ initialOpen?: { job?: string } | null;
  /** Runs that came with a copied or moved folder (counted nowhere), and the way to them in Results. */ earlierRuns?: number; onShowEarlier?: () => void;
  tab: DockTab; problems: Problem[]; runs: ProjectRun[]; height: number; initialSource?: Problem["source"] | "all";
  onTab: (tab: DockTab) => void; onAction: (problem: Problem) => void;
  /** Open the report of this build finding from its saved run, with the line the tool's output names (reads files; runs nothing). */
  onOpenEvidence?: (problem: Problem) => void;
  /** What one press can do about a problem (ide/problemFixes.ts), and the press itself. */
  fixes?: (problem: Problem) => ProblemFix[]; onFix?: (problem: Problem, fix: ProblemFix) => void;
  /** The build that is being checked again now. */ checking?: string | null;
  /** INT-02: open a failed run's waveform at its first failure. */
  onOpenFailure?: (job: Job, artifact: JobArtifact, focus: WaveFocusRequest) => void;
  onWaive: (problem: Problem, reason: string, author: string) => Promise<void>;
  onRemoveWaiver: (problem: Problem) => Promise<void>;
  onOpenRun: (run: ProjectRun) => void; onCancelRun: (run: ProjectRun) => void;
  onCompareRuns?: (newer: ProjectRun, older: ProjectRun) => void;
  onRunOutputs?: (run: ProjectRun) => void;
  onClose: () => void; onResizeStart: () => void;
}) {
  const [severities, setSeverities] = useState<Set<Problem["severity"]>>(new Set(["error", "warning", "info"]));
  const [source, setSource] = useState<Problem["source"] | "all">(initialSource ?? "all");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(initialOpen ?? null);
  const listed = useMemo(() => open ? openFindings(problems, open.job) : problems, [problems, open]);
  const [waiving, setWaiving] = useState<string | null>(null);
  const visible = useMemo(() => filterProblems(listed.map(problem => {
    const run = runs.find(item => item.id === problem.job);
    return run && !problem.runName ? { ...problem, runName: runName(run) } : problem;
  }), severities, source, query), [listed, runs, severities, source, query]);
  // The failure action belongs to a run: it stands once, beside the run's first listed finding.
  const firstOfRun = useMemo(() => new Map([...visible].reverse().map((problem) => [problem.job, problem.id])), [visible]);
  const counts = { error: problems.filter((p) => p.severity === "error").length, warning: problems.filter((p) => p.severity === "warning").length, info: problems.filter((p) => p.severity === "info").length };
  const clearFilters = () => { setSeverities(new Set(["error", "warning", "info"])); setSource("all"); setQuery(""); setOpen(null); };
  // A list that opened with a part of the findings says so: what is left out is one press away.
  const shown = open ? (listed.length === 1 ? "the 1 open finding" : `the ${listed.length} open findings`) : initialSource && initialSource !== "all" && source === initialSource ? `only ${sourceWord(source).toLowerCase()}` : null;
  const toggle = (severity: Problem["severity"]) => setSeverities((current) => { const next = new Set(current); if (next.has(severity)) next.delete(severity); else next.add(severity); return next; });
  const running = runs.filter((run) => run.status === "running" || run.status === "queued").length;

  return <section className="problems-dock" style={{ height }} aria-label="Problems and runs">
    <div className="dock-resize" role="separator" aria-label="Resize the Problems panel" onPointerDown={onResizeStart} />
    <div className="dock-tabs">
      <div className="dock-segmented" role="group" aria-label="Problems view">
        <button type="button" aria-pressed={tab === "problems"} onClick={() => onTab("problems")}>Current <span className="dock-count">{counts.error > 0 && <b className="sev-error">{counts.error}</b>}{counts.warning > 0 && <b className="sev-warning">{counts.warning}</b>}{counts.error + counts.warning === 0 && "0"}</span></button>
        <button type="button" aria-pressed={tab === "runs"} onClick={() => onTab("runs")}>History {running > 0 && <span className="dock-count"><b className="sev-running">{running} running</b></span>}</button>
      </div>
      {tab === "problems" && <>
        <div className="severity-filters" role="group" aria-label="Show findings">
          {SEVERITY_FILTERS.map(([severity, word]) => <button type="button" key={severity} data-severity={severity} aria-pressed={severities.has(severity)} onClick={() => toggle(severity)}>{word} <b>{counts[severity]}</b></button>)}
        </div>
        <select aria-label="Problem source" value={source} onChange={(event) => setSource(event.target.value as Problem["source"] | "all")}><option value="all">All sources</option>{SOURCES.map((item) => <option key={item} value={item}>{sourceWord(item)}</option>)}</select>
        <span className="dock-spacer" />
        <input className="dock-search" aria-label="Filter problems" placeholder="Filter findings" value={query} onChange={(event) => setQuery(event.target.value)} />
      </>}
    </div>
    <div className="dock-body">
      {tab === "runs" && <EarlierRunsNote count={earlierRuns ?? 0} onShow={onShowEarlier} />}
      {tab === "problems" && shown && <p className="dock-shown">Shown: {shown} <button type="button" className="link" onClick={clearFilters}>Show all</button></p>}
      {tab === "problems" ? (visible.length === 0 ? (problems.length
          ? <EmptyState icon={Info} title="No problems match the filters." action={<button type="button" className="link" onClick={clearFilters}>Clear filters</button>} />
          : reading ? <EmptyState title="Reading the project" line="Its saved results are not read yet." /> : unread ? <EmptyState title="The saved results could not be read." line={unread} />
          : <EmptyState title="No known problems." line="Findings of runs and checks appear here." />) :
        <ul className="problem-list">{visible.map((problem) => <li key={problem.id} className={`problem sev-${problem.severity}`}>
          <span className="problem-status"><SeverityMark severity={problem.severity} /></span>
          <div className="problem-text">
            <button className="problem-main" onClick={() => onAction(problem)} title="Go to where this comes from">
              <span className="problem-message">{problem.message}</span>
              <span className="problem-where" title={namesRun(problem) ? runTitle(problem.runName!, problem.job) : undefined}>{location(problem)}</span>
              <span className="problem-source">{problem.source}</span>
            </button>
            {problem.runName && !namesRun(problem) && <span className="problem-hint" title={runTitle(problem.runName, problem.job)}>Run: {shortRunName(problem.runName)}</span>}
            {problem.hint && problem.severity !== "info" && <span className="problem-hint">Next: {problem.hint}</span>}
            {problem.waiver && <span className="problem-waived">waived by {problem.waiver.author}: {problem.waiver.reason}</span>}
          </div>
          <div className="problem-actions">
            {onFix && !problem.waiver && fixes?.(problem).map(fix => <button key={fix.label} className="problem-waive problem-fix" disabled={fix.kind === "recheck" && Boolean(checking)} title={fix.title} aria-label={`${fix.label}: ${problem.message}`} onClick={() => onFix(problem, fix)}>{fix.kind === "recheck" && checking === problem.job ? CHECKING : fix.label}</button>)}
            {onOpenEvidence && hasEvidence(problem) && <button className="problem-waive problem-evidence" title="Open the report of this finding from its saved run. Nothing is rerun." aria-label={`Open evidence for: ${problem.message}`} onClick={() => onOpenEvidence(problem)}>Open evidence</button>}
            {onOpenFailure && problem.job && firstOfRun.get(problem.job) === problem.id && <RunFailureAction run={runs.find((item) => item.id === problem.job)} onOpen={onOpenFailure} />}
            {problem.waiver ? <button className="problem-waive problem-secondary" aria-label={`Remove the waiver of: ${problem.message}`} onClick={() => void onRemoveWaiver(problem)}>Remove waiver</button>
              : problem.waivable && <button className="problem-waive problem-secondary" aria-expanded={waiving === problem.id} onClick={() => setWaiving(waiving === problem.id ? null : problem.id)}>Waive…</button>}
          </div>
          {waiving === problem.id && <WaiverForm problem={problem} onCancel={() => setWaiving(null)} onWaive={async (reason, author) => { await onWaive(problem, reason, author); setWaiving(null); }} />}
        </li>)}</ul>)
        : (runs.length === 0 ? <EmptyState title="No runs yet." line="Runs you start appear here. The top bar shows the next step." /> :
          <table className="run-table"><thead><tr><th>Run</th><th>Kind</th><th>State</th><th>Started</th><th>Took</th><th /></tr></thead><tbody>
            {runs.map((run, index) => { const previous = run.kind === "asic_flow" && !run.block ? runs.slice(index + 1).find((item) => item.kind === "asic_flow" && !item.block && !item.partial) : undefined; return <tr key={run.id}>
              <td title={runTitle(runName(run), run.id)}>{shortRunName(runName(run))}<details><summary>ID</summary><code>{run.id}</code></details></td>
              <td>{run.label}{run.partial ? " (partial)" : ""}{run.block ? ` · block ${run.block}` : ""}</td>
              <td><Chip {...runChip(run)} /></td>
              <td><When value={run.createdAt} /></td>
              <td>{run.startedAt ? duration(run.startedAt, run.completedAt ?? null) : ""}</td>
              <td className="run-actions"><button onClick={() => onOpenRun(run)}>{run.kind === "asic_flow" ? "Steps" : "Open"}</button>{onRunOutputs && run.status !== "running" && run.status !== "queued" && <button title="Every output this run recorded, in the Results library" onClick={() => onRunOutputs(run)}>Outputs</button>}{(run.status === "running" || run.status === "queued") && <button onClick={() => onCancelRun(run)}>Cancel</button>}{previous && onCompareRuns && <button title={`Parameters and files that differ from ${previous.id}`} onClick={() => onCompareRuns(run, previous)}>vs previous</button>}</td>
            </tr>; })}
          </tbody></table>)}
    </div>
  </section>;
}
