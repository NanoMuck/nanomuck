import { PanelTools } from "./PanelTools";
import { useEffect, useId, useRef, useState } from "react";
import { api } from "../api/client";
import type { Job, JobArtifact, ProjectOverview } from "../types";
import { duration } from "./FlowPanel";
import { RunRecordDetails } from "./CopyCommand";
import { EarlierRuns, type EarlierFound } from "./EarlierRuns";
import { RunOutputs, artifactCategory } from "./RunOutputs";
import { built } from "../ide/buildWord";
import { formatBytes } from "../ide/diagnostics";
import { runHeadings, runName, shortRunName } from "../ide/runName";
import { runChip } from "../ide/runChip";
import { endingOf, errorOf, verdictOf } from "../ide/resultWords";
import { Chip, EmptyState, ErrorState, Loading } from "../ui";

export { artifactCategory };

/** So many lines of the log of a failed run are shown, and asked for. */
const SHOWN_LINES = 100;
/** What the service writes into the record of a run that a person stopped. */
const STOPPED = "Cancelled by user";
/** In the unit of the log of the run: a waveform that never ended is many GB. */
const sizeOf = (bytes: number) => bytes >= 2 ** 30 ? `${(bytes / 2 ** 30).toFixed(1)} GB` : formatBytes(bytes);
const outputs = (count: number) => count === 1 ? "output" : "outputs";

export function ResultsBrowser({ root, descriptorPath, revision, overview, filter, onOpen, onPin, onReview }: {
  /** What the service says of the newest runs; the records here have only the exit status. */
  overview?: Pick<ProjectOverview, "runs" | "results"> | null;
  root: string; /** The open project's file, for the runs that came with its folder. */ descriptorPath: string; revision?: string; filter?: { text: string; nonce: number; runId?: string }; onOpen: (job: Job, artifact: JobArtifact) => void;
  onReview?: (job: Job) => void;
  onPin: (job: Job, artifact: JobArtifact) => void;
}) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [query, setQuery] = useState(""), field = useId();
  const [category, setCategory] = useState("All");
  const [runId, setRunId] = useState("all");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [folds, setFolds] = useState<{ view: string; runs: Record<string, boolean> }>({ view: "", runs: {} });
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
  const wordOf = (job: Job) => runChip({ status: job.status, kind: job.kind, ...built(job), ending: endingOf(job), ...verdictOf(overview, job.id) });
  const unknown = (job: Job) => job.status === "succeeded" && job.kind !== "asic_flow" && !verdictOf(overview, job.id) ? "Only the 40 newest runs show their result here. Open Review findings for this one." : undefined;
  const needle = query.trim().toLowerCase();
  const projectJobs = jobs.filter(job => job.projectRoot === root);
  const headings = runHeadings(projectJobs);
  /** One card for each run that has a hit: its name, its error or a file. A name that fits shows all files of the run. */
  const cards = projectJobs.map((job, at) => {
    const heading = headings[at]!, named = `${runName(job)} ${shortRunName(runName(job))} ${heading.title} ${heading.when} ${job.id} ${job.kind}`.toLowerCase().includes(needle);
    const artifacts = job.artifacts.filter(item => (category === "All" || category === artifactCategory(item)) && (named || `${item.name} ${item.path}`.toLowerCase().includes(needle)));
    return { job, heading, artifacts, hit: artifacts.length > 0 || (category === "All" && (named || (job.error ?? "").toLowerCase().includes(needle))) };
  });
  const shown = cards.filter(card => card.hit && (runId === "all" || card.job.id === runId)), files = shown.reduce((sum, card) => sum + card.artifacts.length, 0);
  // The search and format filters apply to the earlier runs too; the run list does not.
  const searching = needle !== "" || category !== "All";
  const filtered = searching || runId !== "all";
  // The newest run is open, and the newest one with files; with a filter every run that it found. What the person opens or folds stays, until the filter changes.
  const view = JSON.stringify([root, needle, category, runId]), newest = [projectJobs[0], projectJobs.find(job => job.artifacts.length > 0)];
  const isOpen = (job: Job) => (folds.view === view ? folds.runs[job.id] : undefined) ?? (filtered || newest.includes(job));
  const fold = (job: Job, open: boolean) => setFolds(last => ({ view, runs: { ...(last.view === view ? last.runs : {}), [job.id]: open } }));
  /** The chosen run, when it has no files at all: no filter hides any. */
  const empty = searching ? undefined : projectJobs.find(job => job.id === runId && job.artifacts.length === 0);
  const nothing = empty ? { title: "This run has no files to show.", line: empty.status === "cancelled" ? `It was stopped. What it had written until then is in the project folder, in .wafersmith/runs/${empty.id}.`
      : empty.status === "failed" ? "Its log is above: open Last lines of the log." : "Review findings shows what it recorded." }
    : !filtered
    ? { title: "No outputs recorded in this folder.", line: earlier.total ? "The earlier runs that came with this folder are listed below." : "Run a configured workflow." }
    : searching && earlier.runs
      ? { title: runId === "all" ? "No matching outputs in this folder." : "No matching outputs in the chosen run.", line: earlier.files === 0 ? "An earlier run listed below matches."
        : `${earlier.files} matching ${earlier.files === 1 ? "file is" : "files are"} in the earlier runs below.` }
      : { title: "No matching outputs.", line: "Run a configured workflow or clear the filters." };
  return <aside className="results-browser" aria-label="Project results">
    <PanelTools info="Recorded outputs from all project runs. Historical outputs may be out of date; check Overview before relying on them." infoLabel="About results" infoDocs="runReview"><button type="button" onClick={() => setRefresh(value => value + 1)}>Refresh</button></PanelTools>
    <label htmlFor={field}>Search results</label>
    <input id={field} aria-label="Search results" placeholder="Find a waveform, netlist, report…" value={query} onChange={event => setQuery(event.target.value)} />
    <select aria-label="Results run" value={runId} onChange={event => setRunId(event.target.value)}><option value="all">All recorded runs</option>{cards.map(({ job, heading }) => <option key={job.id} value={job.id} title={runName(job)}>{[heading.title, heading.when, wordOf(job).label, duration(job.startedAt, job.completedAt)].filter(Boolean).join(" · ")}</option>)}</select>
    <select aria-label="Result format" value={category} onChange={event => setCategory(event.target.value)}>{["All", "Waveforms", "Layouts", "Netlists", "Reports"].map(item => <option key={item}>{item}</option>)}</select>
    {!loading && <small>{files === 0 && !filtered ? "0 outputs" : `${files} matching ${outputs(files)}`}{earlier.total > 0 && (runId === "all" ? " in this folder" : " in the chosen run")}</small>}
    {!loading && (query || category !== "All" || runId !== "all") && <button onClick={() => { setQuery(""); setCategory("All"); setRunId("all"); }}>Clear filters</button>}
    {error && <ErrorState what="Run history could not be read." impact={jobs.length ? "The list below may be old." : "Saved outputs are not listed."} next="Retry; nothing on disk changed." raw={error} onRetry={() => setRefresh(value => value + 1)} />}
    {loading ? <Loading label="Loading the outputs…" /> : <div aria-busy={asking || undefined}>{shown.map(({ job, heading, artifacts }) => { const ended = job.status === "failed" || job.status === "cancelled"; return <details key={job.id} className="result-run" open={isOpen(job)}
      onToggle={event => { if (event.target === event.currentTarget && event.currentTarget.open !== isOpen(job)) fold(job, event.currentTarget.open); }}>
      <summary title={runName(job)}><strong>{heading.title}</strong><small><span title={unknown(job)}><Chip {...wordOf(job)} /></span> {[heading.when, duration(job.startedAt, job.completedAt),
        `${artifacts.length < job.artifacts.length ? `${artifacts.length} of ` : ""}${job.artifacts.length} recorded ${outputs(job.artifacts.length)}`].filter(Boolean).join(" · ")}</small></summary>
      {ended && <p>{job.status === "cancelled" && (errorOf(job) ?? STOPPED) === STOPPED ? job.artifacts.length ? "It was stopped. These files are from before the stop: they can be incomplete." : "It was stopped." : errorOf(job) ?? "No failure description recorded."}</p>}
      <RunOutputs job={job} artifacts={artifacts} open={searching} onOpen={artifact => { fold(job, true); onOpen(job, artifact); }}
        beside={artifact => <>{artifact.bytes ? <small>{sizeOf(artifact.bytes)}</small> : null}<button onClick={() => onPin(job, artifact)} title="Show beside the current design">Split →</button></>} />
      {onReview && <div className="result-run-navigation"><article><button onClick={() => onReview(job)}>Review findings</button><RunRecordDetails job={job} onOpen={onOpen} /></article></div>}
      {ended && <details className="result-run-log"><summary>Last lines of the log</summary><code>{job.id}</code><pre>{job.logs.slice(-SHOWN_LINES).join("\n") || "No technical log recorded."}</pre></details>}
    </details>; })}</div>}
    {!loading && files === 0 && !(error && !jobs.length) && <EmptyState title={nothing.title} line={nothing.line} />}
    <EarlierRuns descriptorPath={descriptorPath} refresh={refresh} needle={needle} category={category} categoryOf={artifactCategory} onOpen={onOpen} onFound={setEarlier} />
  </aside>;
}
