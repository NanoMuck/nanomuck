import { PanelTools } from "./PanelTools";
import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { Job, JobArtifact, ProjectOverview } from "../types";
import { duration } from "./FlowPanel";
import { RunRecordDetails } from "./CopyCommand";
import { EarlierRuns, type EarlierFound } from "./EarlierRuns";
import { outputFolder, runChoices, runName, shortRunName } from "../ide/runName";
import { runChip } from "../ide/runChip";
import { verdictOf } from "../ide/resultWords";
import { Chip, EmptyState, ErrorState, Loading } from "../ui";

export function artifactCategory(artifact: JobArtifact): string {
  if (/\.(vcd|fst)$/i.test(artifact.name) || artifact.mediaType.includes("profile=waveform")) return "Waveforms";
  if (/\.(gds|odb|def|mag)$/i.test(artifact.name) || artifact.mediaType.startsWith("image/")) return "Layouts";
  if (/\.(v|sv|spice|cir|lef)$/i.test(artifact.name)) return "Netlists";
  return "Reports";
}

/** So many lines of the log of a failed run are shown, and asked for. */
const SHOWN_LINES = 100;
const outputs = (count: number) => count === 1 ? "output" : "outputs";

export function ResultsBrowser({ root, descriptorPath, revision, overview, filter, onOpen, onPin, onReview }: {
  /** What the service says of the newest runs; the records here have only the exit status. */
  overview?: Pick<ProjectOverview, "runs" | "results"> | null;
  root: string; /** The open project's file, for the runs that came with its folder. */ descriptorPath: string; revision?: string; filter?: { text: string; nonce: number; runId?: string }; onOpen: (job: Job, artifact: JobArtifact) => void;
  onReview?: (job: Job) => void;
  onPin: (job: Job, artifact: JobArtifact) => void;
}) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All");
  const [runId, setRunId] = useState("all");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [earlier, setEarlier] = useState<EarlierFound>({ total: 0, runs: 0, files: 0 });
  // "Outputs" on the Overview or in Runs opens the library on one run.
  useEffect(() => { setQuery(""); setCategory("All"); setRunId("all"); }, [root]);
  useEffect(() => { if (filter) { setQuery(filter.text); setCategory("All"); setRunId(filter.runId ?? "all"); } }, [filter]);
  /** Reading the list again while the old one stays on the screen. */
  const [asking, setAsking] = useState(false);
  /** Asks for the list; set for the folder that is open. One question at a time: what changes meanwhile is asked for once more at the end. */
  const read = useRef<() => void>(() => {});
  useEffect(() => {
    const stop = new AbortController();
    let open = false, again = false;
    const ask = async () => {
      if (open) { again = true; return; }
      open = true; setAsking(true);
      do {
        again = false;
        try {
          const items = await api.listJobs(root, { logs: SHOWN_LINES, signal: stop.signal });
          if (stop.signal.aborted) return;
          setJobs(items.filter(job => job.projectRoot === root)); setError(null);
        } catch (reason) {
          if (stop.signal.aborted) return;
          setError(String(reason));
        }
        setLoading(false);
      } while (again);
      open = false; setAsking(false);
    };
    setJobs([]); setLoading(true); setError(null);
    read.current = () => void ask();
    return () => { stop.abort(); read.current = () => {}; };
  }, [root]);
  useEffect(() => { read.current(); }, [root, revision, refresh]);
  /** The same word as on the overview and in Runs. */
  const wordOf = (job: Job) => runChip({ status: job.status, kind: job.kind, accepted: job.buildEvidence?.accepted, ...verdictOf(overview, job.id) });
  const unknown = (job: Job) => job.status === "succeeded" && job.kind !== "asic_flow" && !verdictOf(overview, job.id) ? "Only the 40 newest runs show their result here. Open Review findings for this one." : undefined;
  const needle = query.trim().toLowerCase();
  const projectJobs = jobs.filter(job => job.projectRoot === root);
  const visibleJobs = projectJobs.filter(job => (runId === "all" || job.id === runId) && (!needle || `${runName(job)} ${shortRunName(runName(job))} ${job.id} ${job.kind} ${job.error ?? ""}`.toLowerCase().includes(needle) || job.artifacts.some(item => `${item.name} ${item.path}`.toLowerCase().includes(needle))));
  const rows = projectJobs.flatMap(job => job.artifacts.map(artifact => ({ job, artifact, category: artifactCategory(artifact) })))
    .filter(row => (runId === "all" || row.job.id === runId) && (category === "All" || category === row.category) && `${row.artifact.name} ${row.artifact.path} ${row.job.id} ${row.job.kind} ${runName(row.job)} ${shortRunName(runName(row.job))}`.toLowerCase().includes(needle));
  // The search and format filters apply to the earlier runs too; the run list does not.
  const searching = needle !== "" || category !== "All";
  const filtered = searching || runId !== "all";
  /** The chosen run, when it has no files at all: no filter hides any. */
  const empty = searching ? undefined : projectJobs.find(job => job.id === runId && job.artifacts.length === 0);
  const nothing = empty ? { title: "This run wrote no files.", line: ["failed", "cancelled"].includes(empty.status) ? "Its log is above: open the line with its name." : "Review findings shows what it recorded." }
    : !filtered
    ? { title: "No outputs recorded in this folder.", line: earlier.total ? "The earlier runs that came with this folder are listed below." : "Run a configured workflow." }
    : searching && earlier.runs
      ? { title: runId === "all" ? "No matching outputs in this folder." : "No matching outputs in the chosen run.", line: earlier.files === 0 ? "An earlier run listed below matches."
        : `${earlier.files} matching ${earlier.files === 1 ? "file is" : "files are"} in the earlier runs below.` }
      : { title: "No matching outputs.", line: "Run a configured workflow or clear the filters." };
  return <aside className="results-browser" aria-label="Project results">
    <PanelTools info="Recorded outputs from all project runs. Historical outputs may be out of date; check Overview before relying on them." infoLabel="About results" infoDocs="runReview"><button type="button" onClick={() => setRefresh(value => value + 1)}>Refresh</button></PanelTools>
    <input aria-label="Search results" placeholder="Find a waveform, netlist, report…" value={query} onChange={event => setQuery(event.target.value)} />
    <select aria-label="Results run" value={runId} onChange={event => setRunId(event.target.value)}><option value="all">All recorded runs</option>{runChoices(jobs, runName, job => ` · ${wordOf(job).label} · ${duration(job.startedAt, job.completedAt)}`).map((text, i) => <option key={jobs[i]!.id} value={jobs[i]!.id} title={runName(jobs[i]!)}>{text}</option>)}</select>
    <select aria-label="Result format" value={category} onChange={event => setCategory(event.target.value)}>{["All", "Waveforms", "Layouts", "Netlists", "Reports"].map(item => <option key={item}>{item}</option>)}</select>
    {!loading && <small>{rows.length === 0 && !filtered ? "0 outputs" : `${rows.length} matching ${outputs(rows.length)}`}{earlier.total > 0 && (runId === "all" ? " in this folder" : " in the chosen run")}</small>}
    {!loading && (query || category !== "All" || runId !== "all") && <button onClick={() => { setQuery(""); setCategory("All"); setRunId("all"); }}>Clear filters</button>}
    {error && <ErrorState what="Run history could not be read." impact={jobs.length ? "The list below may be old." : "Saved outputs are not listed."} next="Retry; nothing on disk changed." raw={error} onRetry={() => setRefresh(value => value + 1)} />}
    {!loading && onReview && <div className="result-run-navigation">{visibleJobs.map(job => <article key={job.id}><strong title={runName(job)}>{shortRunName(runName(job))}</strong><small><span title={unknown(job)}><Chip {...wordOf(job)} /></span> {job.artifacts.length} recorded {outputs(job.artifacts.length)}</small><button onClick={() => onReview(job)}>Review findings</button><RunRecordDetails job={job} onOpen={onOpen} /></article>)}</div>}
    {!loading && visibleJobs.filter(job => job.status === "failed" || job.status === "cancelled").map(job => <details key={job.id}><summary title={runName(job)}>{shortRunName(runName(job))} · {job.status}</summary><p>{job.error ?? "No failure description recorded."}</p><code>{job.id}</code><pre>{job.logs.slice(-SHOWN_LINES).join("\n") || "No technical log recorded."}</pre></details>)}
    {loading ? <Loading label="Loading the outputs…" /> : error && !jobs.length ? null : rows.length === 0 ? <EmptyState title={nothing.title} line={nothing.line} /> : <div className="result-library-list" aria-busy={asking || undefined}>{rows.map(({ job, artifact, category: group }) => <article key={`${job.id}:${artifact.path}`}>
      <button onClick={() => onOpen(job, artifact)} title={`${artifact.path}\n${runName(job)}\nInternal run ID: ${job.id}`}><strong>{artifact.name}</strong>{outputFolder(artifact.path) && <small>{outputFolder(artifact.path)}</small>}<small>{group} · {wordOf(job).label}</small><small>{shortRunName(runName(job))}</small></button>
      <button onClick={() => onPin(job, artifact)} title="Show beside the current design">Split →</button>
    </article>)}</div>}
    <EarlierRuns descriptorPath={descriptorPath} refresh={refresh} needle={needle} category={category} categoryOf={artifactCategory} onOpen={onOpen} onFound={setEarlier} />
  </aside>;
}
