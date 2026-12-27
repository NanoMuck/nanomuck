import { When } from "./When";
import { formatWhen } from "../ide/dates";
import { plural } from "../ide/diagnostics";
import { minutesSince } from "../ide/closing";
import { notStarted } from "../ide/startQuestion";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client";
import { Button, EmptyState, Modal, NumberInput, useNumberProblems } from "../ui";
import {
  EVIDENCE_LABELS, LIVE_STATUSES, STATUS_LABELS, artifactSummary, baselineCandidate, candidateProblem, clockSaid, formatDelta, formatMetric, formatSetting,
  groupArtifacts, measurement, splitColumns, metricDelta, parseCandidateValues, shortHash, statusCounts, valueKind,
} from "../experiments/format";
import type {
  AnalogMeasurementSpec, Experiment, ExperimentCandidate, ExperimentCatalogue, ExperimentPlan, ExperimentRequest,
  ExperimentScalar, ExperimentWorkflow, Job, JobArtifact, ProjectInfo, PromotionPreview,
} from "../types";
import { Help } from "./FieldHelp";

export interface ExperimentsPanelProps {
  project: ProjectInfo;
  hidden?: boolean;
  /** Before the runs start: saves the open file and asks about settings that are not applied. NotStarted: the person did not start them. */
  beforeRun: (workflow: ExperimentWorkflow) => Promise<void>;
  beforePromote: () => Promise<void>;
  onPromoted: (project: ProjectInfo) => Promise<void>;
  onOpenOutput: (job: Job, artifact: JobArtifact) => void;
  onOpenNative: (tool: "klayout" | "openroad", path: string) => void;
  onOpenFile: (path: string) => void;
  onInspectSteps?: (job: Job) => void;
  /** Closes this window and opens Project settings. */
  onSettings?: () => void;
  onClose: () => void;
}

/** The value of the project, else the one its round brings; missing when only the tools know it. */
const inUse = (parameter: ExperimentCatalogue["workflows"][number]["parameters"][number]) => parameter.baseline ?? (parameter as { inUse?: ExperimentScalar | null }).inUse ?? null;

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export function ExperimentsPanel(props: ExperimentsPanelProps) {
  const { project, hidden } = props;
  const [tab, setTab] = useState<"setup" | "results">("setup");
  const [catalogue, setCatalogue] = useState<ExperimentCatalogue | null>(null);
  const [experiments, setExperiments] = useState<Experiment[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const next = await api.listExperiments(project.descriptorPath);
    setExperiments(next);
    return next;
  }, [project.descriptorPath]);

  useEffect(() => {
    let alive = true;
    setCatalogue(null);
    void Promise.all([api.experimentCatalogue(project.descriptorPath), api.listExperiments(project.descriptorPath)])
      .then(([nextCatalogue, nextExperiments]) => {
        if (!alive) return;
        setCatalogue((newer) => newer ?? nextCatalogue);
        setExperiments(nextExperiments);
        if (nextExperiments.length) { setSelectedId((current) => current ?? nextExperiments[0].id); setTab("results"); }
      })
      .catch((reason) => { if (alive) setError(message(reason)); });
    return () => { alive = false; };
  }, [project.descriptorPath]);

  const blocked = Boolean(catalogue && !catalogue.workflows.some((workflow) => workflow.supported));
  // What can start and the values in use come from the project: look again when it changes or the window comes back.
  const opened = useRef(false);
  useEffect(() => {
    if (!opened.current) { opened.current = true; return; }
    if (hidden) return;
    let alive = true;
    void api.experimentCatalogue(project.descriptorPath).then((next) => { if (alive) setCatalogue(next); }).catch(() => undefined);
    return () => { alive = false; };
  }, [project, hidden]);

  const anyLive = experiments.some((experiment) => LIVE_STATUSES.includes(experiment.status));
  useEffect(() => {
    if (!anyLive) return;
    const timer = window.setInterval(() => void refresh().catch(() => undefined), 1500);
    return () => window.clearInterval(timer);
  }, [anyLive, refresh]);

  const selected = experiments.find((experiment) => experiment.id === selectedId) ?? null;

  return <Modal open={!hidden} keepMounted title="Build experiments" size={1200} onClose={props.onClose}>
    <div className="project-settings experiments">
      <div className="dialog-bar"><span className="experiments-subtitle">{project.descriptor.name} · controlled candidate runs with the project's existing tools</span>
        <nav className="experiments-tabs" aria-label="Experiment views">
          <button className={tab === "setup" ? "active" : ""} onClick={() => setTab("setup")}>New experiment</button>
          <button className={tab === "results" ? "active" : ""} onClick={() => setTab("results")}>Runs & comparison ({experiments.length})</button>
        </nav></div>
      <div className="runtime-body experiments-body">
        {error && <p role="alert" className="runtime-error">{error}</p>}
        {tab === "setup" && (catalogue && blocked ? <NoExperiments project={project} catalogue={catalogue} onSettings={props.onSettings} /> : catalogue
          ? <ExperimentSetup project={project} catalogue={catalogue} beforeRun={props.beforeRun} onCreated={async (created) => {
            await refresh(); setSelectedId(created.id); setTab("results");
          }} />
          : !error && <p>Loading supported workflows…</p>)}
        {tab === "results" && <div className="experiments-results">
          <aside className="experiment-list" aria-label="Experiments">
            {experiments.length === 0 && <p className="muted">No experiments yet. Create one in New experiment.</p>}
            {experiments.map((experiment) => {
              const counts = statusCounts(experiment);
              return <button key={experiment.id} className={experiment.id === selectedId ? "selected" : ""} onClick={() => setSelectedId(experiment.id)}>
                <strong>{experiment.name}</strong>
                <span className={`experiment-status ${experiment.status}`}>{STATUS_LABELS[experiment.status]}</span>
                <small>{experiment.workflowLabel} · {plural(experiment.candidates.length, "run", "runs")} · {counts.succeeded ?? 0} ok{counts.failed ? ` · ${counts.failed} failed` : ""}</small>
                <small><When value={experiment.createdAt} /></small>
              </button>;
            })}
          </aside>
          {selected
            ? <ExperimentResults key={selected.id} experiment={selected} {...props} onChanged={async (next) => {
              if (next) setExperiments((current) => current.map((item) => item.id === next.id ? next : item));
              else await refresh();
            }} />
            : experiments.length > 0 && <p className="muted">Select an experiment.</p>}
        </div>}
      </div>
    </div>
  </Modal>;
}

/** In place of the form when no workflow can run: what is missing, and the way there. */
function NoExperiments({ project, catalogue, onSettings }: { project: ProjectInfo; catalogue: ExperimentCatalogue; onSettings?: () => void }) {
  const ring = Boolean(project.descriptor.asic && "chip" in project.descriptor);   // the settings do not help here
  return <div className="experiments-none">
    <EmptyState title="No experiment can run here yet" line={ring ? "Experiments cannot run on a chip with a pad ring yet. Use a copy of the project without the pad ring."
      : "Build experiments need a chip build or an analog circuit in this project."}
      action={!ring && onSettings && <Button variant="primary" onClick={onSettings}>Open Project settings</Button>} />
    <ul className="experiment-reasons">{catalogue.workflows.map((workflow) => <li key={workflow.id}><strong>{workflow.label}:</strong> {workflow.reason}</li>)}</ul>
  </div>;
}

/** A plan without the hashes of its settings: they change with every setting, also with one that the person has just applied. */
const shownPlan = (plan: ExperimentPlan) => JSON.stringify(plan, (key, value: unknown) => key === "descriptorSha256" ? undefined : value);

function ExperimentSetup({ project, catalogue, beforeRun, onCreated }: { project: ProjectInfo; catalogue: ExperimentCatalogue; beforeRun: ExperimentsPanelProps["beforeRun"]; onCreated: (experiment: Experiment) => Promise<void> }) {
  const firstSupported = catalogue.workflows.find((workflow) => workflow.supported)?.id as ExperimentWorkflow | undefined;
  const [workflowId, setWorkflowId] = useState<ExperimentWorkflow | undefined>(firstSupported);
  const [name, setName] = useState("Experiment 1");
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [choices, setChoices] = useState<Record<string, string[]>>({});
  const [enabled, setEnabled] = useState<Record<string, boolean>>({});
  const [includeBaseline, setIncludeBaseline] = useState(true);
  const [maxRuns, setMaxRuns] = useState(catalogue.defaultMaxRuns);
  const numbers = useNumberProblems();
  const [measurements, setMeasurements] = useState<AnalogMeasurementSpec[]>([]);
  const [plan, setPlan] = useState<ExperimentPlan | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const workflow = catalogue.workflows.find((item) => item.id === workflowId);

  const request = useMemo<ExperimentRequest | null>(() => {
    if (!workflow || !workflowId) return null;
    const parameters = workflow.parameters.filter((parameter) => enabled[parameter.id] && parameter.applicable).map((parameter) => ({
      id: parameter.id,
      values: parameter.kind === "enum" ? (choices[parameter.id] ?? []) : parseCandidateValues(texts[parameter.id] ?? "", valueKind(parameter)),
    }));
    return { descriptorPath: project.descriptorPath, name: name.trim(), workflow: workflowId, parameters, includeBaseline, maxRuns, measurements: workflowId === "analog" ? measurements : [] };
  }, [workflow, workflowId, enabled, choices, texts, project.descriptorPath, name, includeBaseline, maxRuns, measurements]);

  // Nothing is sent while a number is wrong or can mean two things.
  const doubtful = workflow?.parameters.filter((parameter) => enabled[parameter.id] && parameter.applicable && parameter.kind !== "enum").map((parameter) => {
    const said = candidateProblem(texts[parameter.id] ?? "", valueKind(parameter));
    return said && `${parameter.label}: ${said}`;
  }).find(Boolean) ?? null;
  const problem = doubtful ?? numbers.reason;
  const requestKey = JSON.stringify(request);
  useEffect(() => {
    setPlan(null); setPlanError(null);
    if (problem || !request || request.parameters.length === 0 || request.parameters.some((parameter) => parameter.values.length === 0)) return;
    if (!request.name) { setPlanError("Name the experiment."); return; }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void api.previewExperiment(request, controller.signal).then(setPlan).catch((reason) => {
        if ((reason as { name?: string }).name !== "AbortError") setPlanError(message(reason));
      });
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
    // requestKey captures every field of the request; a new catalogue means that the project can have changed.
  }, [requestKey, problem, catalogue]);

  const starter = useRef<HTMLButtonElement>(null), [asked, setAsked] = useState(0);
  // The button was off while the question stood there, so the question could not give the focus back to it.
  useEffect(() => { if (asked && (!document.activeElement || document.activeElement === document.body)) starter.current?.focus(); }, [asked]);
  const start = async () => {
    if (!request || !plan || plan.errors.length) return;
    setBusy(true); setError(null);
    try {
      await beforeRun(request.workflow);
      // The project can have other settings now, and the plan on the screen is from before: it is made again, and another one is looked at first.
      const now = await api.previewExperiment(request);
      if (shownPlan(now) !== shownPlan(plan)) {
        setPlan(now);
        throw new Error("The project has changed, and the plan of the runs with it. Nothing was started. Look at the new plan, then start again.");
      }
      await onCreated(await api.createExperiment(request));
    } catch (reason) { if (notStarted(reason)) setAsked(count => count + 1); else setError(message(reason)); } finally { setBusy(false); }
  };

  const selectedCount = request?.parameters.length ?? 0;
  const canStart = Boolean(plan && plan.errors.length === 0 && plan.runCount > 0 && !busy);
  return <div className="experiment-setup">
    <div className="experiment-form">
      <Help id="experiment.name"><label>Experiment name<input aria-label="Experiment name" value={name} maxLength={80} onChange={(event) => setName(event.target.value)} /></label></Help>
      <Help id="experiment.baseline"><label>Baseline project<input aria-label="Baseline project" readOnly value={`${project.descriptor.name} — ${project.descriptorPath}`} /><small>The baseline is the saved descriptor at start. Candidates never edit it.</small></label></Help>
      <fieldset className="experiment-workflows"><legend>Workflow</legend>
        {catalogue.workflows.map((item) => <label key={item.id} className={`workflow-option ${item.supported ? "" : "unsupported"}`}>
          <input type="radio" name="experiment-workflow" disabled={!item.supported} checked={item.id === workflowId} onChange={() => { setWorkflowId(item.id as ExperimentWorkflow); setEnabled({}); }} />
          <span><strong>{item.label}</strong>{!item.supported && <em> · unavailable</em>}<small>{item.reason}</small></span>
        </label>)}
      </fieldset>
      {workflow && <fieldset><legend>Parameters ({selectedCount} selected)</legend>
        <p>Only fields that the {workflow.label} adapter actually reads are listed. Values are explicit; nothing is interpolated.</p>
        {workflow.parameters.map((parameter) => <div key={parameter.id} className={`experiment-parameter ${parameter.applicable ? "" : "inapplicable"}`}>
          <Help id="experiment.vary" row><label className="setting-enable">
            <input type="checkbox" aria-label={`Vary ${parameter.label}`} disabled={!parameter.applicable} checked={Boolean(enabled[parameter.id]) && parameter.applicable} onChange={(event) => setEnabled({ ...enabled, [parameter.id]: event.target.checked })} />
            <span><strong>{parameter.label}</strong>{parameter.unit && !parameter.unit.includes("|") && <em> ({parameter.unit})</em>} · {inUse(parameter) === null ? `current ${formatSetting(null)}` : `${formatSetting(inUse(parameter), parameter.unit)} is what the project uses now`}</span>
          </label></Help>
          <small>{parameter.description} <code>{parameter.consumedBy}</code>{rangeText(parameter)}</small>
          {parameter.note && <small className="experiment-note">{parameter.note}</small>}
          {parameter.caution && <small className="experiment-caution">{parameter.caution}</small>}
          {enabled[parameter.id] && parameter.applicable && (parameter.kind === "enum"
            ? <div className="experiment-options" role="group" aria-label={`${parameter.label} candidates`}>{parameter.options?.map((option) => <label key={option}><input type="checkbox" checked={(choices[parameter.id] ?? []).includes(option)} onChange={(event) => {
              const current = choices[parameter.id] ?? [];
              setChoices({ ...choices, [parameter.id]: event.target.checked ? [...current, option] : current.filter((item) => item !== option) });
            }} />{option}</label>)}</div>
            : <><input aria-label={`${parameter.label} candidates`} placeholder={valueKind(parameter) === "clock" ? "e.g. 20 ns, 25 MHz" : parameter.kind === "number" ? "e.g. 35, 45, 55" : "e.g. 5m, 10m"} value={texts[parameter.id] ?? ""} onChange={(event) => setTexts({ ...texts, [parameter.id]: event.target.value })} />
              {valueKind(parameter) === "clock" && <span aria-live="polite" className="ui-field-said">{clockSaid(texts[parameter.id] ?? "")}</span>}</>)}
        </div>)}
      </fieldset>}
      {workflow?.id === "analog" && <fieldset><legend>Measurements</legend>
        <p>Statistics over exported waveform samples ({workflow.analysisType ?? "analysis"}). They are reported, never ranked.</p>
        {measurements.map((item, index) => <div className="experiment-measurement" key={index}>
          <input aria-label="Measurement name" value={item.name} onChange={(event) => setMeasurements(measurements.map((m, i) => i === index ? { ...m, name: event.target.value } : m))} />
          <select aria-label="Measurement statistic" value={item.statistic} onChange={(event) => setMeasurements(measurements.map((m, i) => i === index ? { ...m, statistic: event.target.value as AnalogMeasurementSpec["statistic"] } : m))}>{["final", "minimum", "maximum", "mean"].map((statistic) => <option key={statistic}>{statistic}</option>)}</select>
          <select aria-label="Measurement signal" value={item.signal} onChange={(event) => setMeasurements(measurements.map((m, i) => i === index ? { ...m, signal: event.target.value } : m))}>{workflow.measurementSignals.map((signal) => <option key={signal}>{signal}</option>)}</select>
          <button onClick={() => setMeasurements(measurements.filter((_, i) => i !== index))}>Remove</button>
        </div>)}
        <button disabled={!workflow.measurementSignals.length || measurements.length >= 16} onClick={() => setMeasurements([...measurements, { name: `m${measurements.length + 1}`, signal: workflow.measurementSignals.at(-1) ?? "", statistic: "final" }])}>Add measurement</button>
      </fieldset>}
      <div className="experiment-limits">
        <Help id="experiment.includeBaseline" row><label className="setting-enable"><input type="checkbox" checked={includeBaseline} onChange={(event) => setIncludeBaseline(event.target.checked)} />Include a baseline run with current settings (needed for deltas)</label></Help>
        <Help id="experiment.maxRuns"><label>Run limit<NumberInput label="Run limit" whole min={1} max={catalogue.hardMaxRuns} note={false} value={maxRuns} onValue={setMaxRuns} {...numbers.guard} /><small>Maximum {catalogue.hardMaxRuns}. Runs are sequential (one at a time) to protect runtime memory.</small></label></Help>
      </div>
    </div>
    <div className="experiment-preview" aria-live="polite">
      <div className="run-count"><span>{plan ? plan.runCount : "—"}</span><small>{plan ? `run${plan.runCount === 1 ? "" : "s"} of ${plan.maxRuns} allowed` : "runs"}</small></div>
      <p className="muted">Sequential · 1 at a time. No duration estimate is shown: physical-design run time depends on the design and machine.</p>
      {!plan && !planError && !problem && <p className="muted">Select a parameter and enter candidate values to preview every configuration.</p>}
      {problem && <p className="runtime-error">{problem}</p>}
      {planError && <p role="alert" className="runtime-error">{planError}</p>}
      {plan?.errors.map((item) => <p role="alert" className="runtime-error" key={item}>{item}</p>)}
      {plan?.warnings.map((item) => <p className="experiment-caution" key={item}>{item}</p>)}
      {plan && plan.candidates.length > 0 && <div className="table-scroll"><table className="experiment-table compact">
        <thead><tr><th>Run</th><th>Configuration</th><th>Differs from baseline</th><th>Config hash</th></tr></thead>
        <tbody>{plan.candidates.map((candidate) => <tr key={candidate.id}>
          <td>{candidate.id}{candidate.isBaseline && <span className="baseline-tag">baseline</span>}</td>
          <td>{candidate.label}</td>
          <td>{candidate.changes.length ? candidate.changes.map((change) => `${change.label}: ${formatSetting(change.baseline, change.unit)} → ${formatSetting(change.value, change.unit)}`).join("; ") : "—"}</td>
          <td><code title={candidate.descriptorSha256}>{shortHash(candidate.descriptorSha256)}</code></td>
        </tr>)}</tbody>
      </table></div>}
      {plan && plan.inputs.length > 0 && <details><summary>Inputs ({plan.inputs.length}) {workflowId === "asic" ? "snapshotted at start" : "hash-verified before each run"}</summary><ul>{plan.inputs.map((path) => <li key={path}><code>{path}</code></li>)}</ul><small>{workflowId === "asic" ? "The PDK and LibreLane are referenced from the runtime and recorded, not copied." : "Local symbols and .include files beyond the declared inputs are not covered by verification."}</small></details>}
      {error && <p role="alert" className="runtime-error">{error}</p>}
      <button ref={starter} className="primary" disabled={!canStart} onClick={() => void start()}>{busy ? "Starting…" : plan ? `Start ${plan.runCount} run${plan.runCount === 1 ? "" : "s"}` : "Start experiment"}</button>
    </div>
  </div>;
}

function rangeText(parameter: ExperimentCatalogue["workflows"][number]["parameters"][number]): string {
  const low = parameter.minimum ?? parameter.exclusiveMinimum;
  const high = parameter.maximum ?? parameter.exclusiveMaximum;
  if (low === undefined && high === undefined) return "";
  const left = parameter.minimum !== undefined ? "≥" : ">";
  const right = parameter.maximum !== undefined ? "≤" : "<";
  return ` Range: ${low !== undefined ? `${left} ${low}` : ""}${low !== undefined && high !== undefined ? ", " : ""}${high !== undefined ? `${right} ${high}` : ""}${parameter.unit && !parameter.unit.includes("|") ? ` ${parameter.unit}` : ""}.`;
}

type ResultsProps = ExperimentsPanelProps & { experiment: Experiment; onChanged: (next?: Experiment) => Promise<void> };

function ExperimentResults({ experiment, project, onChanged, beforePromote, onPromoted, onOpenOutput, onOpenNative, onOpenFile, onInspectSteps }: ResultsProps) {
  const [candidateId, setCandidateId] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "succeeded" | "problems">("all");
  const [showDeltas, setShowDeltas] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [exported, setExported] = useState<{ directory: string; files: Record<string, string> } | null>(null);
  const { differ, same } = useMemo(() => splitColumns(experiment), [experiment]);
  const [showSame, setShowSame] = useState(false);
  const columns = showSame ? [...differ, ...same] : differ;
  const baseline = baselineCandidate(experiment);
  const live = LIVE_STATUSES.includes(experiment.status);
  const counts = statusCounts(experiment);
  const done = experiment.candidates.filter((candidate) => !["pending", "running"].includes(candidate.status)).length;
  const rows = experiment.candidates.filter((candidate) => filter === "all" || (filter === "succeeded" ? candidate.status === "succeeded" : candidate.status !== "succeeded"));
  const selected = experiment.candidates.find((candidate) => candidate.id === candidateId) ?? null;
  const readOnly = experiment.ownedElsewhere;
  const lastNote = experiment.notes.at(-1), waiting = live && lastNote?.waitsFor && !experiment.candidates.some(candidate => candidate.status === "running") ? lastNote : null;
  const waitedTime = waiting && minutesSince(waiting.since);

  const act = async (operation: () => Promise<void>) => {
    setBusy(true); setError(null); setNotice(null);
    try { await operation(); } catch (reason) { setError(message(reason)); } finally { setBusy(false); }
  };

  return <section className="experiment-detail" aria-label={`Experiment ${experiment.name}`}>
    <div className="experiment-heading">
      <div>
        <h3>{experiment.name} <span className={`experiment-status ${experiment.status}`}>{STATUS_LABELS[experiment.status]}</span></h3>
        {waiting && <p className="experiment-caution" role="status">Queued: waits for {waiting.waitsFor!.replace(/\)$/, "")}{waiting.waitsFor!.endsWith(")") ? `${waitedTime ? `, ${waitedTime} so far` : ""})` : ""}</p>}
        <small>{experiment.workflowLabel} · {done}/{experiment.candidates.length} finished · {counts.succeeded ?? 0} succeeded{counts.failed ? ` · ${counts.failed} failed` : ""}{counts.cancelled ? ` · ${counts.cancelled} cancelled` : ""}{counts.interrupted ? ` · ${counts.interrupted} interrupted` : ""} · sequential</small>
        <div className="experiment-progress" role="progressbar" aria-valuemin={0} aria-valuemax={experiment.candidates.length} aria-valuenow={done}><span style={{ width: `${(done / Math.max(1, experiment.candidates.length)) * 100}%` }} /></div>
      </div>
      <div className="experiment-actions">
        {live && <button disabled={busy || readOnly} onClick={() => void act(async () => onChanged(await api.experimentAction(project.descriptorPath, experiment.id, "cancel")))}>Stop the experiment</button>}
        {!live && counts.pending ? <button disabled={busy || readOnly} onClick={() => void act(async () => onChanged(await api.experimentAction(project.descriptorPath, experiment.id, "resume")))}>Resume {counts.pending} pending</button> : null}
        <button disabled={busy} onClick={() => void act(async () => { const result = await api.exportExperiment(project.descriptorPath, experiment.id); setExported(result); setNotice(`Exported to ${result.directory}/ (JSON + CSV). Not a tapeout certificate.`); })}>Export JSON + CSV</button>
      </div>
    </div>
    {readOnly && <p className="experiment-caution">Another running NanoMuck daemon owns this experiment. This view is read-only.</p>}
    {experiment.status === "interrupted" && <p className="experiment-caution">Interrupted: the owning daemon stopped. Unknown outcomes are marked interrupted, never successful. Nothing reruns until you choose Resume or Retry.</p>}
    {error && <p role="alert" className="runtime-error">{error}</p>}
    {notice && <p role="status">{notice}{exported && <> {Object.keys(exported.files).map((path) => <button key={path} className="link" onClick={() => onOpenFile(path)}>Open {path.split("/").at(-1)}</button>)}</>}</p>}

    <div className="experiment-toolbar">
      <Help id="experiment.show" row><label>Show<select aria-label="Filter candidates" value={filter} onChange={(event) => setFilter(event.target.value as typeof filter)}><option value="all">All runs</option><option value="succeeded">Succeeded</option><option value="problems">Failed / cancelled / interrupted / pending</option></select></label></Help>
      <label className="setting-enable"><input type="checkbox" checked={showDeltas} onChange={(event) => setShowDeltas(event.target.checked)} />Deltas vs baseline{!baseline && " (no baseline run)"}</label>
      {same.length > 0 && <label className="setting-enable"><input type="checkbox" checked={showSame} onChange={(event) => setShowSame(event.target.checked)} />{same.length === 1 ? "Also the value that is equal in all runs" : `Also the ${same.length} values that are equal in all runs`}</label>}
      <span className="muted">No winner is inferred. Hover a column for its source.</span>
    </div>
    <div className="table-scroll"><table className="experiment-table" aria-label="Comparison">
      <thead><tr>
        <th>Run</th><th>Status</th>
        {columns.map((column) => <th key={column.id} title={column.origin}>{column.label}{column.unit && <small>{column.unit}</small>}</th>)}
        {experiment.workflow === "asic" && <><th title="Setup/hold slack sign at the flow's STA corners">Timing</th><th title="Flow-reported DRC/LVS counts; not foundry signoff">Verification evidence</th></>}
        <th title="Did the tool process complete?">Process</th><th title="Key outputs written by the run">Artifacts</th>
      </tr></thead>
      <tbody>{rows.map((candidate) => <tr key={candidate.id} className={candidate.id === candidateId ? "selected" : ""} onClick={() => setCandidateId(candidate.id)}>
        <td><button className="link" onClick={() => setCandidateId(candidate.id)}>{candidate.id}</button>{candidate.isBaseline && <span className="baseline-tag">baseline</span>}{sameNumbers(candidate, baseline) && <span className="baseline-tag">same as baseline</span>}<small>{candidate.label}</small></td>
        <td><span className={`candidate-status ${candidate.status}`}>{STATUS_LABELS[candidate.status]}</span>{candidate.error && <small className="candidate-error" title={candidate.error}>{candidate.error}</small>}</td>
        {columns.map((column) => <MetricCell key={column.id} candidate={candidate} baseline={baseline} columnId={column.id} unit={column.unit} showDelta={showDeltas} />)}
        {experiment.workflow === "asic" && <>
          <td className={`evidence ${candidate.evidence?.timing ?? "unavailable"}`} title={candidate.evidence?.timingDetail}>{candidate.evidence ? EVIDENCE_LABELS.timing[candidate.evidence.timing] : "—"}</td>
          <td className={`evidence ${candidate.evidence?.verification ?? "unavailable"}`} title={candidate.evidence?.verificationDetail}>{candidate.evidence ? EVIDENCE_LABELS.verification[candidate.evidence.verification] : "—"}</td>
        </>}
        <td>{candidate.evidence ? EVIDENCE_LABELS.processCompleted[candidate.evidence.processCompleted] : "—"}</td>
        <td title={candidate.evidence?.artifactsGenerated.join(", ")}>{artifactSummary(candidate.artifacts)}</td>
      </tr>)}</tbody>
    </table></div>
    {selected && <CandidateDetail key={selected.id} experiment={experiment} candidate={selected} project={project} readOnly={readOnly} onChanged={onChanged} beforePromote={beforePromote} onPromoted={onPromoted} onOpenOutput={onOpenOutput} onOpenNative={onOpenNative} onInspectSteps={experiment.workflow === "asic" ? onInspectSteps : undefined} />}
    <details><summary>Provenance</summary><dl className="experiment-provenance">
      <dt>Baseline descriptor</dt><dd><code>{experiment.baseline.descriptorSha256}</code> ({experiment.descriptorPath})</dd>
      <dt>Inputs</dt><dd>{experiment.inputs.mode === "snapshot" ? `Snapshot of ${Object.keys(experiment.inputs.files).length} file(s) in ${experiment.inputs.directory}` : `${Object.keys(experiment.inputs.files).length} file(s) verified in place before each run`} · combined <code>{shortHash(experiment.inputs.combinedSha256)}</code></dd>
      {experiment.inputs.referenced.map((item) => <Fragment key={`${item.kind}-${item.name}`}><dt>Referenced {item.kind}</dt><dd>{item.name} · {item.location || "unknown"} — {item.note}</dd></Fragment>)}
      <dt>Tools</dt><dd>{Object.entries(experiment.environment.toolVersions ?? {}).map(([tool, version]) => `${tool} ${version}`).join(", ") || "unavailable"}</dd>
      <dt>PDK revision</dt><dd>{experiment.environment.pdkNodeInfo ? <code>{JSON.stringify(experiment.environment.pdkNodeInfo)}</code> : experiment.environment.pdk ? "unavailable (no nodeinfo.json)" : "n/a"}</dd>
      <dt>Parameters</dt><dd>{experiment.parameters.map((parameter) => `${parameter.label} [${parameter.values.join(", ")}]${parameter.unit && !parameter.unit.includes("|") ? ` ${parameter.unit}` : ""} → ${parameter.consumedBy}`).join("; ")}</dd>
      <dt>Experiment ID</dt><dd><code>{experiment.id}</code> · .wafersmith/experiments/{experiment.id}/experiment.json</dd>
    </dl></details>
    <details><summary>Notes ({experiment.notes.length}) & limitations</summary>
      <ul>{experiment.notes.map((note, index) => <li key={index}><small><When value={note.at} /></small> {note.message}</li>)}</ul>
      <ul className="limitations">{experiment.limitations.map((item) => <li key={item}>{item}</li>)}</ul>
    </details>
  </section>;
}

/** A value that the project uses already without naming it builds the same chip: every number is the same. */
export function sameNumbers(candidate: ExperimentCandidate, baseline?: ExperimentCandidate): boolean {
  if (!baseline || candidate.isBaseline || candidate.measurements.filter(item => typeof item.value === "number").length < 3) return false;
  return candidate.measurements.length === baseline.measurements.length && candidate.measurements.every(item => (measurement(baseline, item.id)?.value ?? null) === (item.value ?? null));
}

function MetricCell({ candidate, baseline, columnId, unit, showDelta }: { candidate: ExperimentCandidate; baseline?: ExperimentCandidate; columnId: string; unit: string; showDelta: boolean }) {
  const item = measurement(candidate, columnId);
  const value = item?.value ?? null;
  const delta = showDelta && baseline && !candidate.isBaseline ? formatDelta(metricDelta(value, measurement(baseline, columnId)?.value), unit) : null;
  if (["pending", "running"].includes(candidate.status)) return <td className="metric pending" title="This run has not finished.">—</td>;
  const text = formatMetric(value, unit);
  return <td className={value === null ? "metric unavailable" : "metric"} title={item ? `${item.origin}${item.note ? ` — ${item.note}` : ""}` : "Not measured for this run"}>
    {text}{delta && <small className="delta">{delta}</small>}
  </td>;
}

function CandidateDetail({ experiment, candidate, project, readOnly, onChanged, beforePromote, onPromoted, onOpenOutput, onOpenNative, onInspectSteps }: {
  experiment: Experiment; candidate: ExperimentCandidate; project: ProjectInfo; readOnly: boolean; onChanged: (next?: Experiment) => Promise<void>;
  beforePromote: () => Promise<void>; onPromoted: (project: ProjectInfo) => Promise<void>; onOpenOutput: (job: Job, artifact: JobArtifact) => void; onOpenNative: (tool: "klayout" | "openroad", path: string) => void;
  onInspectSteps?: (job: Job) => void;
}) {
  const [logs, setLogs] = useState<string[] | null>(null);
  const [preview, setPreview] = useState<PromotionPreview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const act = async (operation: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await operation(); } catch (reason) { setError(message(reason)); } finally { setBusy(false); }
  };
  const openArtifact = (artifact: JobArtifact) => void act(async () => {
    if (!candidate.jobId) throw new Error("This candidate has no job record.");
    onOpenOutput(await api.getJob(candidate.jobId), artifact);
  });
  const evidence = candidate.evidence;
  const grouped = useMemo(() => groupArtifacts(candidate.artifacts), [candidate.artifacts]);
  return <div className="candidate-detail" aria-label={`Candidate ${candidate.id}`}>
    <header><h4>{candidate.id} · {candidate.label}</h4><span className={`candidate-status ${candidate.status}`}>{STATUS_LABELS[candidate.status]}</span></header>
    {candidate.error && <p className="runtime-error">{candidate.error}</p>}
    <div className="candidate-actions">
      {candidate.status === "succeeded" && <button title="Puts the settings of this run into your project. You see the old and the new values first." disabled={busy || readOnly} onClick={() => void act(async () => { setConfirmed(false); setNotice(null); setPreview(await api.promotionPreview(project.descriptorPath, experiment.id, candidate.id)); })}>Use in project…</button>}
      {candidate.jobId && <button disabled={busy} onClick={() => void act(async () => { const job = await api.getJob(candidate.jobId!); setLogs(job.logs.slice(-400)); })}>{logs ? "Refresh log" : "Show log"}</button>}
      {candidate.jobId && onInspectSteps && <button disabled={busy} onClick={() => void act(async () => onInspectSteps(await api.getJob(candidate.jobId!)))}>Inspect steps</button>}
      {["pending", "running"].includes(candidate.status) && <button disabled={busy || readOnly} onClick={() => void act(async () => onChanged(await api.candidateAction(project.descriptorPath, experiment.id, candidate.id, "cancel")))}>Stop</button>}
      {["failed", "cancelled", "interrupted"].includes(candidate.status) && <button disabled={busy || readOnly} onClick={() => void act(async () => onChanged(await api.candidateAction(project.descriptorPath, experiment.id, candidate.id, "retry")))}>Retry (new job)</button>}
    </div>
    {error && <p role="alert" className="runtime-error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {logs && <pre className="candidate-log" aria-label="Candidate log">{logs.length ? logs.join("\n") : "No log lines were recorded."}</pre>}
    {preview && <div className="promotion-review" role="region" aria-label="Promotion review">
      <h5>Use the settings of {preview.candidateId} in your project</h5>
      <p>Only the experiment parameters change. Sources, native schematics/layouts and unrelated settings are preserved. Earlier outputs stay historical.</p>
      {preview.changes.length > 0 && <table className="experiment-table compact"><thead><tr><th>Setting</th><th>Current</th><th>Proposed</th></tr></thead><tbody>
        {preview.changes.map((change) => <tr key={change.parameter}><td>{change.label} <code>{change.parameter}</code></td><td>{formatSetting(change.current, change.unit)}</td><td><strong>{formatSetting(change.proposed, change.unit)}</strong></td></tr>)}
      </tbody></table>}
      {preview.warnings.map((item) => <p className="experiment-caution" key={item}>{item}</p>)}
      {preview.blockers.map((item) => <p role="alert" className="runtime-error" key={item}>{item}</p>)}
      <label className="setting-enable"><input type="checkbox" aria-label="Confirm promotion" disabled={preview.blockers.length > 0} checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />I reviewed these changes and want to write them to {experiment.descriptorPath}.</label>
      <div className="candidate-actions">
        <button className="primary" disabled={!confirmed || busy || preview.blockers.length > 0} onClick={() => void act(async () => {
          await beforePromote();
          const result = await api.promoteCandidate(project.descriptorPath, experiment.id, candidate.id, preview.currentDescriptor);
          await onPromoted(result.project);
          setPreview(null);
          setNotice(`Applied ${result.changes.length} setting(s). Rerun the build to obtain current evidence.`);
          await onChanged();
        })}>Apply to working project</button>
        <button disabled={busy} onClick={() => setPreview(null)}>Cancel</button>
      </div>
    </div>}
    <div className="candidate-grid">
      <div><h5>Configuration</h5><ul>
        {experiment.parameters.map((parameter) => <li key={parameter.id}>{parameter.label}: <strong>{formatSetting(candidate.settings[parameter.id], parameter.unit)}</strong> <small>(baseline {formatSetting(experiment.baseline.settings[parameter.id], parameter.unit)})</small></li>)}
        <li>Descriptor hash <code title={candidate.descriptorSha256}>{shortHash(candidate.descriptorSha256)}</code></li>
        <li>Generated config {candidate.generatedConfig ? <code title={candidate.configSha256 ?? ""}>{shortHash(candidate.configSha256)}</code> : "not written"}</li>
        <li>Job {candidate.jobId ? <code>{candidate.jobId}</code> : "none"}{candidate.attempts.length > 1 && ` · ${candidate.attempts.length} attempts (${candidate.attempts.map((attempt) => attempt.status).join(", ")})`}</li>
        <li>Tools {Object.entries(candidate.toolVersions).map(([tool, version]) => `${tool} ${version}`).join(", ") || "unavailable"}</li>
        {candidate.startedAt && <li>Started {formatWhen(candidate.startedAt)}{candidate.completedAt && ` · finished ${formatWhen(candidate.completedAt)}`}</li>}
      </ul></div>
      {evidence && <div><h5>Evidence (kept separate on purpose)</h5><dl>
        <dt>Process completed</dt><dd>{EVIDENCE_LABELS.processCompleted[evidence.processCompleted]} — {evidence.processDetail}</dd>
        <dt>Artifacts generated</dt><dd>{evidence.artifactsGenerated.length ? `${evidence.artifactsGenerated.slice(0, 12).join(", ")}${evidence.artifactsGenerated.length > 12 ? ` … (+${evidence.artifactsGenerated.length - 12})` : ""}` : "none"}</dd>
        <dt>Timing constraints</dt><dd>{EVIDENCE_LABELS.timing[evidence.timing]} — {evidence.timingDetail}</dd>
        <dt>Verification evidence</dt><dd>{EVIDENCE_LABELS.verification[evidence.verification]} — {evidence.verificationDetail}</dd>
      </dl></div>}
    </div>
    {candidate.measurements.length > 0 && <details><summary>Measurement sources</summary><ul>{candidate.measurements.map((item) => <li key={item.id}><strong>{item.label}</strong>: {formatMetric(item.value, item.unit)} — <code>{item.origin}</code>{item.note && <small> {item.note}</small>}</li>)}</ul></details>}
    {candidate.artifacts.length > 0 && <div className="candidate-artifacts"><h5>Open in IDE</h5>
      {grouped.primary.map((artifact) => <span key={artifact.path} className="artifact-chip">
        <button onClick={() => openArtifact(artifact)} title={artifact.path}>{artifact.name}</button>
        {(artifact.name.endsWith(".gds") || artifact.name.endsWith(".odb")) && <button onClick={() => onOpenNative(artifact.name.endsWith(".gds") ? "klayout" : "openroad", artifact.path)}>native {artifact.name.endsWith(".gds") ? "KLayout" : "OpenROAD"}</button>}
      </span>)}
      {grouped.reports.length > 0 && <details className="report-groups"><summary>Timing reports ({grouped.reports.reduce((total, group) => total + group.items.length, 0)}) by STA step / corner</summary>
        {grouped.reports.map((group) => <div key={group.group} className="report-group"><small>{group.group}</small>{group.items.map((artifact) => <button key={artifact.path} onClick={() => openArtifact(artifact)} title={artifact.path}>{artifact.name}</button>)}</div>)}
      </details>}
    </div>}
  </div>;
}
