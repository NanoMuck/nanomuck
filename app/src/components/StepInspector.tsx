import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api/client";
import type { FlowStep, Job, JobArtifact, JobSteps, StepFile } from "../types";
import { CopyCommand, CopyText } from "./CopyCommand";
import { Modal } from "../ui";

export interface StepInspectorProps {
  job: Job;
  onOpenOutput: (job: Job, artifact: JobArtifact) => void;
  onOpenTerminal?: (cwd: string, command?: string) => void;
  onRunTo?: (stepId: string) => void;
  /** Step directory to select first, e.g. from a build-acceptance check. */
  focusStep?: string | null;
  onClose: () => void;
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const LIVE = ["queued", "running"];

export function stepFilter(steps: FlowStep[], query: string, problemsOnly: boolean): FlowStep[] {
  const needle = query.trim().toLowerCase();
  return steps.filter((step) => (!problemsOnly || ["failed", "cancelled", "incomplete"].includes(step.status))
    && (!needle || `${step.index} ${step.id ?? ""} ${step.name} ${step.slug}`.toLowerCase().includes(needle)));
}

/** The main log of a step: the file named after the step, else its first .log file. */
export function stepLog(step: FlowStep): StepFile | undefined {
  const logs = step.files.filter((file) => file.name.endsWith(".log") && !file.name.includes("/"));
  return logs.find((file) => step.slug.includes(file.name.replace(/\.log$/, ""))) ?? logs[0];
}

/** The last part of a running step's log, refreshed every two seconds. */
function LiveLog({ job, file }: { job: Job; file: StepFile }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => void fetch(`${api.artifactUrl(job.id, file.path)}?tail=12000`).then(async (response) => {
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
      const next = await response.text();
      if (alive) { setText(next); setError(null); }
    }).catch((reason) => { if (alive) setError(reason instanceof Error ? reason.message : String(reason)); });
    load();
    const timer = window.setInterval(load, 2000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [job.id, file.path]);
  return <div className="live-log"><h5>Live log · {file.name} <small>(last 12 KB, refreshes every 2 s)</small></h5>
    {error ? <p className="runtime-error">{error}</p> : <pre ref={(node) => { if (node) node.scrollTop = node.scrollHeight; }}>{text || "Waiting for output…"}</pre>}</div>;
}

export function StepInspector({ job, onOpenOutput, onOpenTerminal, onRunTo, focusStep, onClose }: StepInspectorProps) {
  const [data, setData] = useState<JobSteps | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await api.jobSteps(job.id);
      setData(next);
      setError(null);
      const focused = focusStep ? next.steps.find((step) => step.directory.split("/").at(-1) === focusStep)?.index : undefined;
      setSelected((current) => current ?? focused ?? (next.steps.find((step) => step.status === "failed")?.index ?? next.steps.at(-1)?.index ?? null));
    } catch (reason) { setError(message(reason)); }
  }, [job.id, focusStep]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!LIVE.includes(job.status) && !(data && LIVE.includes(data.status))) return;
    const timer = window.setInterval(() => void load(), 2000);
    return () => window.clearInterval(timer);
  }, [job.status, data?.status, load]);

  const steps = useMemo(() => stepFilter(data?.steps ?? [], query, problemsOnly), [data, query, problemsOnly]);
  const step = data?.steps.find((item) => item.index === selected) ?? null;
  const counts = useMemo(() => {
    const result: Record<string, number> = {};
    for (const item of data?.steps ?? []) result[item.status] = (result[item.status] ?? 0) + 1;
    return result;
  }, [data]);

  const open = (file: { name: string; path: string; mediaType: string }) => onOpenOutput(job, { name: file.name.split("/").at(-1) ?? file.name, path: file.path, mediaType: file.mediaType });
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setNotice("Copied to clipboard."); }
    catch { setNotice("Clipboard is unavailable; select the command text instead."); }
  };
  const prepareAlias = async () => {
    try {
      const result = await api.debugAlias(job.id);
      setNotice(result.created ? `Debug path ready: ${result.alias} now points at this run's copied outputs.` : "The debug path could not be created (non-WSL runtime, missing outputs, or a real directory already uses that path).");
    } catch (reason) { setNotice(message(reason)); }
  };

  return <Modal open title="Run steps" size={880} onClose={onClose}><div className="project-settings step-inspector">
    <div className="dialog-bar"><span className="experiments-subtitle"><code>{job.id}</code> · {job.status}{job.stage === "partial" ? " · partial run" : ""} · {data?.live ? "live · " : ""}{data?.steps.length ?? 0} steps{counts.completed ? ` · ${counts.completed} completed` : ""}{counts.failed ? ` · ${counts.failed} failed` : ""}</span></div>
    <div className="runtime-body step-body">
      {error && <p role="alert" className="runtime-error">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {data && !data.runDirectory && <p className="muted">No step directories yet. LibreLane writes them as each step starts.</p>}
      {data?.live && <p className="live-note">Live: read from the running build's scratch directory every 2 seconds. When the build ends, the steps are read from the copy in the project.</p>}
      {data?.command && <details><summary>Exact LibreLane command</summary><CopyCommand argv={data.command} label="Exact LibreLane command" />
        <small>Run directory: <code>{data.runDirectory}</code>. Inside the WSL runtime the original scratch path <code>{data.scratchAlias}</code> can be re-pointed at these outputs so recorded absolute paths resolve.</small>
        {data.debugAliasSupported && <div><button onClick={() => void prepareAlias()}>Prepare debug path</button></div>}
      </details>}
      <div className="step-layout">
        <aside className="step-list">
          <div className="step-filters">
            <input aria-label="Filter steps" placeholder="Filter steps (id, name, number)" value={query} onChange={(event) => setQuery(event.target.value)} />
            <label className="setting-enable"><input type="checkbox" checked={problemsOnly} onChange={(event) => setProblemsOnly(event.target.checked)} />Problems only</label>
          </div>
          {data?.flowFiles.length ? <div className="step-flow-files">{data.flowFiles.map((file) => <button key={file.path} onClick={() => open(file)}>{file.name}</button>)}</div> : null}
          <ol>{steps.map((item) => <li key={item.index}><button className={`step-row ${item.status} ${item.index === selected ? "selected" : ""}`} onClick={() => setSelected(item.index)}>
            <span className="step-index">{String(item.index).padStart(2, "0")}</span>
            <span className="step-name">{item.id ?? item.name}</span>
            <span className={`step-status ${item.status}`}>{item.status}</span>
            <small>{item.runtime ?? ""}</small>
          </button></li>)}</ol>
        </aside>
        {step ? <div className="step-detail" aria-label={`Step ${step.index}`}>
          <h3>{String(step.index).padStart(2, "0")} · {step.id ?? step.name} <span className={`step-status ${step.status}`}>{step.status}</span></h3>
          <p className="muted">{step.directory}{step.runtime ? ` · runtime ${step.runtime}` : ""}{step.id ? "" : " · step id not in the cached LibreLane catalogue"}</p>
          {step.status === "running" && stepLog(step) && <LiveLog job={job} file={stepLog(step)!} />}
          <h5>Recorded command</h5>
          {step.commands ? <CopyText text={step.commands} label="Recorded command" /> : <p className="muted">This step recorded no subprocess command (pure Python/ODB step or not started).</p>}
          <h5>Files ({step.files.length}{step.truncatedFiles ? ` of ${step.files.length + step.truncatedFiles}` : ""})</h5>
          <div className="step-files">{step.files.map((file) => <button key={file.path} title={`${file.path} · ${file.bytes.toLocaleString()} bytes`} onClick={() => open(file)}>{file.name}</button>)}</div>
          <h5>Debug manually</h5>
          <p className="muted">Run these in the integrated terminal. <code>librelane-python</code> starts Python inside the installed LibreLane environment. Eject writes the exact tool command and environment for this step without running it; re-run executes only this step into a new directory.</p>
          {(["cd", "eject", "rerun"] as const).map((key) => <div className="debug-command" key={key}>
            <code>{step.debug[key]}</code>
            <button onClick={() => void copy(step.debug[key])}>Copy</button>
            {onOpenTerminal && <button onClick={() => onOpenTerminal(step.directory, key === "cd" ? undefined : step.debug[key])}>{key === "cd" ? "Terminal here" : "Run in terminal"}</button>}
          </div>)}
          {onRunTo && step.id && <div className="candidate-actions"><button disabled={LIVE.includes(job.status)} onClick={() => onRunTo(step.id!)}>New build that stops after {step.id}</button></div>}
        </div> : <p className="muted">Select a step.</p>}
      </div>
    </div>
  </div></Modal>;
}
