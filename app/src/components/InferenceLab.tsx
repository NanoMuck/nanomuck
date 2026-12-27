import { PanelTools } from "./PanelTools";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CircleCheck, CircleDashed, CircleX, Info, LoaderCircle, Play, Plus, RefreshCw, Square, Trash2, TriangleAlert, X } from "lucide-react";
import type { Health, Job, JobArtifact, ProjectInfo } from "../types";
import {
  InferenceRequestError, abortError, applyInferenceLab, cancelJob, exportHandoff, getInferenceLab, getInferenceSummary,
  getJob, getRuntime, isAbortError, readJobArtifact, runProjectScript, startAsicBuild, startSimulation,
  startSynthStats, waitForJob, type SynthTarget,
} from "../api/inferenceClient";
import { whenWritten } from "../api/written";
import { openDoc } from "../ide/docs";
import {
  LabUnavailable, MAX_SWEEP_SETS, TARGETS, appliedKey, appliedValues, applicableParameters, applyPayload, asicVerdict, changedNames, cycleRows,
  defaultOf, defaultsFor, draftFrom, draftValues, emptySweepRow, evidenceRows, exportedVerdict, expandSweep, failureLines, formatAccuracy, formatCount,
  formatTime, isDirty, markSimulation, matchingPreset, parseInteger, parseValueList, payloadFromValues, presetsForStage, referenceScript,
  referenceVerdict, resourceVerdict, shortHash, simulationRecordFromJob, simulationVerdict, stageOf, sweepRowFrom, sweepSetFrom,
  targetLabel, toolText, validateDraft, withStaleness,
  type Draft, type HandoffRecord, type LabModel, type LabParameter, type LabScript, type LabSummary, type ResourceRecord, type SimulationRecord,
  type SweepRow, type SweepSet, type VerdictInfo,
} from "../ide/inferenceLab";
import { useUnsaved } from "../ide/unsaved";
import { rememberAnswers } from "../ide/startQuestion";
import "./inferenceLab.css";
import { Help } from "./FieldHelp";

/** What stands in the fields of a stage before anybody types. */
const startOf = (lab: LabModel, stage: string): Draft => draftFrom(lab, stage, stage === lab.stage ? appliedValues(lab) : {});

export interface Props {
  /** The project to work on. The lab reads and writes only through the daemon; `descriptor` (the full project descriptor) lets Apply refuse a change when the file on disk no longer matches the host's copy. */
  project: { descriptorPath: string; root: string; descriptor?: { name?: string } } | null;
  /** Change it (for example after the project was reopened or a run ended elsewhere) to reload the lab and its evidence. */
  revision?: string | number;
  /** Called before anything that reads the project from disk (apply, run, export): save open editors here. May reject to veto. */
  beforeAction?: () => Promise<void>;
  /** Called after the lab changed the project file (with the project the daemon returned, or null when it only knows the file changed), so the host can reopen the descriptor. */
  onProjectChanged?: (project: ProjectInfo | null) => void | Promise<void>;
  onOpenArtifact?: (jobId: string, artifact: JobArtifact) => void;
  onOpenResults?: (jobId: string) => void;
  /** Shows the list of samples, for a project without a lab. */
  onExamples?: () => void;
  /** Start the ASIC build in the host's own flow panel. Without it the lab starts the build and follows the job itself. */
  onBuild?: () => void;
  /** Job polling interval in milliseconds (default 1000). */
  pollMs?: number;
  /** At most one reload per this many milliseconds when `revision` changes (default 2000): every log line of every job changes it. */
  revisionThrottleMs?: number;
}

type StepKey = "reference" | "simulate" | SynthTarget | "asic" | "handoff";
interface StepRun {
  state: "running" | "succeeded" | "failed" | "cancelled";
  jobId: string | null;
  job: Job | null;
  message: string | null;
  errors: string[];
  /** The applied state the run was started for: a run for another state says nothing about the current one. */
  appliedKey: string;
  /** What the job itself recorded (sb-result.json), used when the summary does not hold this run yet. */
  result: SimulationRecord | null;
}
type Notice = { tone: "ok" | "bad" | "info"; text: string } | null;

const TITLES: Record<StepKey, string> = {
  reference: "Generate reference and vectors",
  simulate: "Simulate (Verilator)",
  generic: "Yosys generic estimate",
  ice40: "Yosys iCE40 estimate",
  xc7: "Yosys xc7 estimate",
  asic: "ASIC build (LibreLane, SKY130A)",
  handoff: "FPGA handoff export",
};
const ESTIMATES: SynthTarget[] = ["generic", "ice40", "xc7"];
const SHORT: Record<SynthTarget, string> = { generic: "Generic", ice40: "iCE40", xc7: "xc7" };
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);
const progressText = (job: Job): string => `${job.status}${job.stage && job.stage !== job.status ? ` · ${job.stage}` : ""}`;
const verdict = (verdictName: VerdictInfo["verdict"], label: string, tone: VerdictInfo["tone"], detail = ""): VerdictInfo => ({ verdict: verdictName, label, tone, detail });
const NOT_APPLICABLE_STAGE = "This stage's bench checks its own constants; there is no reference or vector file to generate.";

/** What the test itself said against a run that ended well: the word FAIL that it printed. */
const refusedBy = (job: Job | null, summary: LabSummary | null): string | null =>
  job?.status === "succeeded" && summary?.simulation?.jobId === job.id && summary.simulation.status === "failed" ? summary.simulation.error : null;

/**
 * Whether the summary already holds the run that just ended. The reference script's evidence is the files it wrote (there when
 * it exits); a simulation and an ASIC build show up as the newest record; an estimate shows up once it succeeded (a failed one
 * may be hidden behind an earlier success, so nothing is waited for).
 */
function recordHolds(key: StepKey, job: Job, summary: LabSummary | null): boolean {
  if (key === "reference" || key === "handoff" || job.status === "cancelled") return true;
  if (!summary) return false;
  const ended = (status: string) => status !== "running" && status !== "queued";
  if (key === "simulate") return summary.simulation?.jobId === job.id && ended(summary.simulation.status);
  if (key === "asic") return summary.asic?.jobId === job.id && summary.asic.state !== "running";
  if (job.status !== "succeeded") return true;
  const record = summary.resources.find(item => item.target === key);
  return record?.jobId === job.id && ended(record.status);
}

function StatusBadge({ state }: { state: VerdictInfo }) {
  const Icon = state.verdict === "running" ? LoaderCircle : state.tone === "ok" ? CircleCheck : state.tone === "bad" ? CircleX : state.tone === "warn" ? TriangleAlert : state.tone === "info" ? Info : CircleDashed;
  return <span className={`il-badge il-tone-${state.tone}`} data-verdict={state.verdict} title={state.detail || undefined}>
    <Icon size={12} aria-hidden="true" className={state.verdict === "running" ? "il-spin" : undefined} />{state.label}
  </span>;
}

/** A small popover: a button that shows or hides a labelled panel; Escape and a click outside close it. */
function Popover({ id, label, title, children }: { id: string; label: string; title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!wrapper.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  return <span className="il-pop" ref={wrapper} onKeyDown={event => { if (event.key === "Escape" && open) { event.stopPropagation(); setOpen(false); trigger.current?.focus(); } }}>
    <button type="button" ref={trigger} className="il-pop-trigger" aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>{label}</button>
    {open && <div id={id} role="dialog" aria-label={title} className="il-pop-panel">{children}</div>}
  </span>;
}

function ProvenancePanel({ record, onOpenResults }: { record: ResourceRecord; onOpenResults?: (jobId: string) => void }) {
  const provenance = record.provenance;
  const defines = Object.entries(provenance.defines);
  return <dl className="il-prov">
    <dt>Tool</dt><dd>{toolText(provenance.tool, provenance.version) || "not recorded"}</dd>
    <dt>Command</dt><dd>{provenance.command ? <code>{provenance.command}</code> : "not recorded"}</dd>
    {provenance.script && <><dt>Script</dt><dd><pre className="il-script" aria-label="The exact script that ran">{provenance.script}</pre></dd></>}
    {provenance.synthesis && <><dt>Synthesis</dt><dd><code>{provenance.synthesis}</code></dd></>}
    {provenance.mapping && <><dt>Maps to</dt><dd>{provenance.mapping}</dd></>}
    {provenance.top && <><dt>Top module</dt><dd><code>{provenance.top}</code></dd></>}
    <dt>Defines</dt><dd>{defines.length > 0 ? defines.map(([name, value]) => `${name}=${value}`).join(" ") : "none recorded"}</dd>
    {provenance.includeDirs.length > 0 && <><dt>Include directories</dt><dd>{provenance.includeDirs.join(", ")}</dd></>}
    <dt>Source hashes</dt>
    <dd>{provenance.sourceHashes.length > 0
      ? <ul className="il-hashes">{provenance.sourceHashes.map(item => <li key={item.path}><code>{item.path}</code> <span title={item.sha256}>{shortHash(item.sha256)}</span></li>)}</ul>
      : "none recorded"}</dd>
    <dt>Ran at</dt><dd>{formatTime(provenance.ranAt ?? record.ranAt)}</dd>
    <dt>Scope</dt><dd>{provenance.scope || "not recorded"}</dd>
    {provenance.extras.map(item => <Fragment key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd></Fragment>)}
    {record.jobId && <><dt>Job</dt><dd><code>{record.jobId}</code>{onOpenResults && <> <button type="button" className="il-link" onClick={() => onOpenResults(record.jobId!)}>Show in Results</button></>}</dd></>}
  </dl>;
}

function ParameterField({ parameter, stageId, value, applied, issue, disabled, onChange }: {
  parameter: LabParameter; stageId: string; value: string; applied: number | null; issue: string | null; disabled: boolean; onChange: (value: string) => void;
}) {
  const id = `il-param-${parameter.name}`;
  const fallback = defaultOf(parameter, stageId);
  const unit = parameter.unit ? ` ${parameter.unit}` : "";
  const hint = parameter.kind === "choice" ? `One of ${parameter.choices.map(choice => choice.value).join(", ")}`
    : parameter.kind === "fixed" ? "Fixed by the model"
    : `Range ${parameter.min} to ${parameter.max}${unit}`;
  const changed = applied !== null && parseInteger(value) !== applied;
  const describedBy = [`${id}-hint`, issue ? `${id}-error` : ""].filter(Boolean).join(" ");
  return <div className={`il-param${issue ? " invalid" : ""}`} data-changed={changed || undefined}>
    <label htmlFor={id}>{parameter.label} <code>{parameter.name}</code></label>
    <div className="il-control">
      {parameter.kind === "choice"
        ? <select id={id} data-param={parameter.name} value={value} disabled={disabled} aria-invalid={Boolean(issue)} aria-describedby={describedBy} onChange={event => onChange(event.target.value)}>
          {!parameter.choices.some(choice => String(choice.value) === value) && <option value={value}>{value === "" ? "Choose…" : `${value} (not allowed)`}</option>}
          {parameter.choices.map(choice => <option key={choice.value} value={String(choice.value)}>{choice.label === String(choice.value) ? choice.label : `${choice.value} · ${choice.label}`}</option>)}
        </select>
        : parameter.kind === "fixed"
          ? <output id={id} data-param={parameter.name} aria-describedby={describedBy}>{value}</output>
          : <input id={id} data-param={parameter.name} inputMode="numeric" autoComplete="off" spellCheck={false}
            value={value} disabled={disabled} aria-invalid={Boolean(issue)} aria-describedby={describedBy} onChange={event => onChange(event.target.value)} />}
      {parameter.unit && <span className="il-unit">{parameter.unit}</span>}
    </div>
    <small id={`${id}-hint`} className="il-hint">
      {parameter.description && <>{parameter.description} </>}{hint}{parameter.kind !== "fixed" ? ` · default ${fallback}` : ""}
      {changed && applied !== null && <span className="il-changed"> · applied value {applied}</span>}
    </small>
    {issue && <small id={`${id}-error`} className="il-error" role="alert">{issue}</small>}
  </div>;
}

export function InferenceLab({ project, revision, beforeAction, onProjectChanged, onOpenArtifact, onOpenResults, onExamples, onBuild, pollMs = 1000, revisionThrottleMs = 2000 }: Props) {
  const descriptorPath = project?.descriptorPath ?? null;
  const [lab, setLab] = useState<LabModel | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<{ message: string; missing: boolean } | null>(null);
  const [rawSummary, setRawSummary] = useState<LabSummary | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  /** Whether the results on screen were read after the last thing that was saved in this window: a save can make them stale. */
  const [sinceSave, setSinceSave] = useState<"read" | "reading" | "unread">("read");
  const [simulationJob, setSimulationJob] = useState<{ id: string; version: string } | null>(null);
  const [runtime, setRuntime] = useState<Health["runtime"] | null>(null);
  const [stage, setStage] = useState("");
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [runs, setRuns] = useState<Partial<Record<StepKey, StepRun>>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [handoff, setHandoff] = useState<HandoffRecord | null>(null);
  const [sweepSets, setSweepSets] = useState<SweepSet[]>([]);
  const [sweepRows, setSweepRows] = useState<SweepRow[]>([]);
  const [sweepRestore, setSweepRestore] = useState(true);
  const [sweepParameter, setSweepParameter] = useState("");
  const [sweepValues, setSweepValues] = useState("");
  const [sweepError, setSweepError] = useState<string | null>(null);
  /** Scripts the user already agreed to run in this panel, and the action waiting for an answer about the others. */
  const [trusted, setTrusted] = useState<string[]>([]);
  const [pending, setPending] = useState<{ scripts: LabScript[]; action: () => void; origin: HTMLElement | null } | null>(null);

  const mounted = useRef(true);
  const fetchedAt = useRef(0);
  const loadSeq = useRef(0);
  const summarySeq = useRef(0);
  const saves = useRef(0);
  const lastApplied = useRef("");
  const busyRef = useRef<string | null>(null);
  const appliedKeyRef = useRef("");
  const operation = useRef<{ controller: AbortController; jobId: string | null } | null>(null);

  /* ------------------------------------------------------------------ loading */

  /** An answer counts for the project as it is now only when nothing was saved after it was asked for. */
  const answered = useCallback((atSave: number, how: "read" | "unread") => { if (mounted.current && atSave === saves.current) setSinceSave(how); }, []);

  const refreshSummary = useCallback(async (): Promise<LabSummary | null> => {
    if (!descriptorPath) return null;
    const atSave = saves.current, sequence = ++summarySeq.current;
    try {
      const next = await getInferenceSummary(descriptorPath);
      if (!mounted.current) return null;
      if (sequence === summarySeq.current) { setRawSummary(next); setSummaryError(null); answered(atSave, "read"); }
      return next;
    } catch (error) {
      if (mounted.current && sequence === summarySeq.current) { setSummaryError(messageOf(error)); answered(atSave, "unread"); }
      return null;
    }
  }, [descriptorPath, answered]);

  const loadAll = useCallback(async () => {
    if (!descriptorPath) return;
    fetchedAt.current = Date.now();
    const atSave = saves.current, sequence = ++loadSeq.current;
    setLoading(true);
    try {
      const next = await getInferenceLab(descriptorPath);
      if (!mounted.current || sequence !== loadSeq.current) return;
      const key = appliedKey(next);
      setLab(next); setLoadError(null);
      // Keep what the user is typing unless the project's own applied state changed.
      if (key !== lastApplied.current) {
        lastApplied.current = key;
        setStage(next.stage);
        setDrafts({ [next.stage]: draftFrom(next, next.stage, appliedValues(next)) });
      }
      appliedKeyRef.current = key;
      await Promise.all([refreshSummary(), getRuntime().then(value => { if (mounted.current) setRuntime(value); }).catch(() => undefined)]);
    } catch (error) {
      if (!mounted.current || sequence !== loadSeq.current) return;
      answered(atSave, "unread");
      // A project without a lab descriptor is an ordinary 200 answer (present: false). A 404 means the running service has no such route (an older build).
      const routeMissing = error instanceof InferenceRequestError && error.status === 404;
      setLoadError({
        message: routeMissing ? `The running NanoMuck service does not offer the inference lab (${messageOf(error)}). Update or restart it.` : messageOf(error),
        missing: error instanceof LabUnavailable && error.kind === "missing",
      });
    } finally {
      if (mounted.current && sequence === loadSeq.current) setLoading(false);
    }
  }, [descriptorPath, refreshSummary, answered]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; loadSeq.current++; operation.current?.controller.abort(); };
  }, []);
  useEffect(() => {
    setLab(null); setRawSummary(null); setSummaryError(null); setRuntime(null); setRuns({}); setNotice(null); setSimulationJob(null);
    setHandoff(null); setLoadError(null); setStage(""); setDrafts({}); setSweepSets([]); setSweepRows([]); setTrusted([]); setPending(null);
    lastApplied.current = ""; appliedKeyRef.current = "";
    if (descriptorPath) void loadAll();
  }, [descriptorPath, loadAll]);
  const firstRevision = useRef(true);
  // The host's revision changes with every event the service sends, log lines included: reload at most once per throttle period, after the last change.
  useEffect(() => {
    if (firstRevision.current) { firstRevision.current = false; return; }
    if (!descriptorPath) return;
    const wait = Math.max(0, revisionThrottleMs - (Date.now() - fetchedAt.current));
    const timer = setTimeout(() => { if (!busyRef.current) void loadAll(); }, wait);
    return () => clearTimeout(timer);
  }, [revision]); // eslint-disable-line react-hooks/exhaustive-deps
  // A save sends no such event. The lab looks at once, also while it runs something; a save during a look is followed by one more look.
  useEffect(() => {
    if (!descriptorPath) return;
    let looking = false, again = false, open = true;
    const look = async () => {
      looking = true;
      do { again = false; await (busyRef.current ? refreshSummary() : loadAll()); } while (again && open);
      looking = false;
    };
    const quiet = whenWritten(() => { saves.current++; setSinceSave("reading"); if (looking) again = true; else void look(); });
    return () => { open = false; quiet(); };
  }, [descriptorPath, loadAll, refreshSummary]);

  /* ------------------------------------------------------------------ derived state */

  const summary = useMemo(() => lab && rawSummary ? withStaleness(rawSummary, lab) : null, [lab, rawSummary]);
  const stageInfo = lab && stage ? stageOf(lab, stage) : null;
  const appliedStage = lab ? stageOf(lab, lab.stage) : null;
  const parameters = lab && stage ? applicableParameters(lab, stage) : [];
  const draft = drafts[stage] ?? {};
  const issues = lab && stage ? validateDraft(lab, stage, draft) : [];
  const dirty = lab && stage ? isDirty(lab, stage, draft) : false;
  // Typed in any stage, or another stage chosen. Not `dirty`: that also holds in a project that is set to no stage yet, where nothing would be lost.
  const typed = lab !== null && stage !== "" && (stage !== lab.stage || Object.entries(drafts).some(([id, values]) => JSON.stringify(values) !== JSON.stringify(startOf(lab, id))));
  useUnsaved("Inference lab settings", typed, "inference");
  const invalid = issues.some(issue => issue.severity === "error");
  const applied = lab ? appliedValues(lab) : {};
  const currentKey = lab ? appliedKey(lab) : "";
  const script = lab ? referenceScript(lab, lab.stage) : null;
  const compared = Boolean(appliedStage?.reference && script);
  const liveRun = (key: StepKey): StepRun | null => { const run = runs[key]; return run && run.appliedKey === currentKey ? run : null; };

  const simulation = useMemo((): SimulationRecord | null => {
    const recorded = summary?.simulation ?? null;
    const live = runs.simulate && runs.simulate.appliedKey === currentKey ? runs.simulate : null;
    // The job's own result file stands in when the summary does not hold the run that just ended yet.
    if (lab && live?.result && live.state !== "running" && recorded?.jobId !== live.jobId) return markSimulation(live.result, lab);
    return recorded;
  }, [summary, runs.simulate, currentKey, lab]);
  const asic = summary?.asic ?? null;
  const handoffRecord = handoff;
  const resourceOf = (target: string) => summary?.resources.find(record => record.target === target);
  const referenceState = referenceVerdict(summary?.reference ?? null, script?.id);

  // The summary does not carry the simulator's version: read it from the job that produced the result.
  const simulationJobId = simulation?.jobId ?? null;
  const simulationHasVersion = Boolean(simulation?.toolVersion);
  useEffect(() => {
    if (!simulationJobId || simulationHasVersion) return;
    let current = true;
    getJob(simulationJobId).then(found => { if (current) setSimulationJob({ id: found.id, version: Object.values(found.toolVersions ?? {}).join(", ") }); }).catch(() => undefined);
    return () => { current = false; };
  }, [simulationJobId, simulationHasVersion]);
  const simulationVersion = simulation?.toolVersion || (simulationJob && simulationJob.id === simulationJobId ? simulationJob.version : "");

  /** A good result is shown as such only when it was read after the last save. */
  const asRead = (state: VerdictInfo): VerdictInfo => sinceSave === "read" || state.tone !== "ok" ? state
    : sinceSave === "reading" ? verdict("running", "Checking…", "info", "Something was saved. The lab looks whether this result still belongs to the project.")
    : verdict("unverified", "Not checked", "warn", "Something was saved, and the results could not be read again. Press Refresh.");

  const stepVerdict = (key: StepKey): VerdictInfo => {
    const run = liveRun(key);
    if (run?.state === "running") return verdict("running", "Running", "info", run.message ?? "");
    if (run?.state === "failed") return verdict("failed", "Failed", "bad", run.message ?? "The run failed.");
    if (run?.state === "cancelled") return verdict("cancelled", "Cancelled", "neutral", "The run was cancelled.");
    switch (key) {
      case "reference": return asRead(referenceState);
      case "simulate": return asRead(simulationVerdict(simulation, compared));
      case "asic": return asRead(asicVerdict(asic));
      case "handoff": return exportedVerdict(handoffRecord);
      default: return resourceVerdict(resourceOf(key));
    }
  };

  const runtimeBlock = runtime && runtime.status !== "available" ? `The EDA runtime is not available (${runtime.detail}). Open Runtime setup.` : null;
  const savedBlock = lab && dirty ? "Apply the parameter changes first: runs use the project as saved." : null;
  const vectorsBlock = compared && referenceState.verdict !== "generated" ? "Step 1 first: the reference and vectors must be current for the applied parameters." : null;
  /** Why a step cannot start right now, to show next to its button. While another operation runs the buttons are simply disabled. */
  const blockedReason = (key: StepKey): string | null => {
    if (!lab) return "The lab is not loaded.";
    if (key === "handoff") return savedBlock;
    if (key === "reference") return runtimeBlock ?? savedBlock;
    return runtimeBlock ?? savedBlock ?? vectorsBlock;
  };

  /* ------------------------------------------------------------------ running */

  const patchRun = (key: StepKey, patch: Partial<StepRun>) => setRuns(current => ({
    ...current,
    [key]: { state: "running", jobId: null, job: null, message: null, errors: [], appliedKey: appliedKeyRef.current, result: null, ...current[key], ...patch },
  }));

  /** Exclusive operation with its own abort controller; Cancel aborts it and cancels the running job. */
  const run = async (name: string, work: (signal: AbortSignal) => Promise<void>) => {
    if (busyRef.current) return;
    const controller = new AbortController();
    operation.current = { controller, jobId: null };
    busyRef.current = name; setBusy(name); setNotice(null);
    try { await work(controller.signal); }
    catch (error) { if (!isAbortError(error) && mounted.current) setNotice({ tone: "bad", text: messageOf(error) }); }
    finally { operation.current = null; busyRef.current = null; if (mounted.current) setBusy(null); }
  };
  const cancel = async () => {
    const current = operation.current;
    if (!current) return;
    current.controller.abort();
    if (current.jobId) await cancelJob(current.jobId).catch(() => undefined);
  };

  /** Starts a job and follows it to its end. Throws only AbortError; any other problem comes back as `failure`. */
  const runJob = async (start: (signal: AbortSignal) => Promise<Job>, signal: AbortSignal, report: (patch: Partial<StepRun>) => void): Promise<{ job: Job | null; failure: string | null }> => {
    let started: Job;
    try { started = await start(signal); }
    catch (error) { if (isAbortError(error)) throw error; return { job: null, failure: messageOf(error) }; }
    if (operation.current) operation.current.jobId = started.id;
    if (signal.aborted) { await cancelJob(started.id).catch(() => undefined); throw abortError(); }
    let shown = progressText(started);
    report({ jobId: started.id, job: started, message: shown });
    try {
      // Report only when the job's status or stage changed: polling must not re-render the panel once a second.
      const job = await waitForJob(started.id, { initial: started, intervalMs: pollMs, signal, onUpdate: update => {
        const text = progressText(update);
        if (text !== shown) { shown = text; report({ job: update, message: text }); }
      } });
      return { job, failure: null };
    } catch (error) {
      if (isAbortError(error)) throw error;
      return { job: null, failure: messageOf(error) };
    }
  };

  const readSimulationResult = async (job: Job): Promise<SimulationRecord | null> => {
    const file = job.artifacts.find(artifact => /(^|\/)sb-result\.json$/.test(artifact.path));
    if (!file) return null;
    try { return simulationRecordFromJob(job, JSON.parse(await readJobArtifact(job.id, file.path))); }
    catch { return null; }
  };

  const executeStep = async (key: StepKey, start: (signal: AbortSignal) => Promise<Job>, signal: AbortSignal): Promise<Job | null> => {
    setRuns(current => ({ ...current, [key]: { state: "running", jobId: null, job: null, message: "Starting…", errors: [], appliedKey: appliedKeyRef.current, result: null } }));
    let outcome: { job: Job | null; failure: string | null };
    try { outcome = await runJob(start, signal, patch => patchRun(key, patch)); }
    catch (error) { patchRun(key, { state: "cancelled", message: "Cancelled." }); throw error; }
    if (!outcome.job) { patchRun(key, { state: "failed", message: outcome.failure ?? "The run did not finish." }); return null; }
    let job = outcome.job;
    const result = key === "simulate" ? await readSimulationResult(job) : null;
    // The daemon announces a finished job a moment before its record is on disk, and the summary is built from the records: ask again until it holds this job.
    let next = await refreshSummary();
    for (let attempt = 0; attempt < 8 && mounted.current && !recordHolds(key, job, next); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 150));
      next = await refreshSummary();
    }
    const refused = refusedBy(job, next);
    if (refused) job = { ...job, status: "failed", error: refused };
    patchRun(key, { state: job.status === "succeeded" ? "succeeded" : job.status === "cancelled" ? "cancelled" : "failed", jobId: job.id, job, message: job.error, errors: failureLines(job.logs), result });
    return job;
  };

  const stepJob = (key: StepKey, signal: AbortSignal): Promise<Job | null> => {
    if (!descriptorPath || !lab) return Promise.resolve(null);
    switch (key) {
      case "reference": return script ? executeStep(key, s => runProjectScript(descriptorPath, script, s), signal) : Promise.resolve(null);
      case "simulate": return executeStep(key, () => startSimulation(descriptorPath), signal);
      case "asic": return executeStep(key, () => startAsicBuild(descriptorPath), signal);
      case "handoff": return Promise.resolve(null);
      default: return executeStep(key, s => startSynthStats(descriptorPath, key, s), signal);
    }
  };

  const runStep = (key: StepKey) => run(key, async signal => {
    await beforeAction?.();
    if (key === "asic" && onBuild) { onBuild(); setNotice({ tone: "info", text: "The build is started from the ASIC flow panel. If a question is open, answer it first. Refresh here when the build has ended." }); return; }
    await stepJob(key, signal);
  });
  /** Runs the steps in order and stops at the first one that does not succeed. */
  const runInOrder = (name: string, keys: StepKey[]) => run(name, async signal => {
    await beforeAction?.();
    for (const key of keys) {
      const job = await stepJob(key, signal);
      if (!job || job.status !== "succeeded") { setNotice({ tone: "bad", text: `${TITLES[key]} did not succeed, so the steps after it were not run.` }); return; }
    }
    setNotice({ tone: "info", text: "Steps finished. The results below come from the daemon's recorded evidence." });
  });
  const runSequence = () => runInOrder("sequence", [...(compared ? ["reference" as const] : []), "simulate", ...ESTIMATES]);
  const runEstimates = () => runInOrder("estimates", ESTIMATES);

  /**
   * A project script is project code that runs with the user's permissions in the managed runtime: the lab asks first (once per
   * script in this panel) and only then calls the daemon. The daemon's route expects exactly that of its caller.
   */
  const scriptKey = (item: LabScript) => `${descriptorPath}::${item.path}::${item.args.join(" ")}`;
  const askBeforeScripts = (scripts: LabScript[], action: () => void) => {
    const unknown = scripts.filter((item, index) => scripts.findIndex(other => other.path === item.path) === index && !trusted.includes(scriptKey(item)));
    if (unknown.length === 0) action(); else setPending({ scripts: unknown, action, origin: document.activeElement instanceof HTMLElement ? document.activeElement : null });
  };
  /** Closes the question and puts the focus back on the control that raised it. */
  const dismissPending = () => { const origin = pending?.origin; setPending(null); origin?.focus(); };
  const confirmScripts = () => {
    if (!pending) return;
    const { scripts, action } = pending;
    setTrusted(current => [...current, ...scripts.map(scriptKey)]);
    dismissPending();
    action();
  };
  const requestStep = (key: StepKey) => askBeforeScripts(key === "reference" && script ? [script] : [], () => void runStep(key));
  const requestSequence = () => askBeforeScripts(compared && script ? [script] : [], () => void runSequence());
  const exportZip = () => run("handoff", async () => {
    if (!descriptorPath || !project) return;
    await beforeAction?.();
    const result = await exportHandoff(descriptorPath);
    setHandoff({ path: `${project.root}/${result.path}`, files: result.files, sha256: result.sha256, exportedAt: new Date().toISOString() });
    setNotice({ tone: "info", text: "Handoff ZIP written. It snapshots the selected sources and hashes for a collaborator's own flow; it is not a foundry or shuttle package." });
  });

  /* ------------------------------------------------------------------ design: stage, parameters, apply */

  const setValue = (name: string, value: string) => setDrafts(current => ({ ...current, [stage]: { ...(current[stage] ?? {}), [name]: value } }));
  const chooseStage = (id: string) => {
    if (!lab) return;
    setStage(id);
    setDrafts(current => current[id] ? current : { ...current, [id]: startOf(lab, id) });
  };
  const choosePreset = (id: string) => {
    const preset = lab?.presets.find(item => item.id === id);
    if (!lab || !preset) return;
    setDrafts(current => ({ ...current, [stage]: draftFrom(lab, stage, { ...defaultsFor(lab, stage), ...preset.values }) }));
  };
  const discard = () => {
    if (!lab) return;
    setStage(lab.stage);
    setDrafts({ [lab.stage]: draftFrom(lab, lab.stage, appliedValues(lab)) });
  };
  /** The host's copy of the project descriptor, when it passed one: the daemon refuses a change to a file that no longer matches it. */
  const hostDescriptor = project?.descriptor as Record<string, unknown> | undefined;
  const apply = () => run("apply", async signal => {
    if (!lab || !descriptorPath || invalid) return;
    await beforeAction?.();
    const changed = changedNames(lab, stage, draft);
    let info: ProjectInfo | null;
    try { info = await applyInferenceLab(descriptorPath, stage, applyPayload(lab, stage, draft), { signal, expectedDescriptor: hostDescriptor }); }
    catch (error) {
      if (!/changed on disk/i.test(messageOf(error))) throw error;
      await onProjectChanged?.(null);                                                // the host reopens the file; the lab reads it again
      await loadAll();
      throw new Error(`${messageOf(error)} The lab reloaded the project from disk: check the values and apply again.`);
    }
    await loadAll();
    // Say so before the host reopens the project (that can take seconds: it probes the tools); a failure of the host's step replaces this notice.
    setNotice({ tone: "ok", text: `Applied ${stageOf(lab, stage).label} to the project${changed.length > 0 && stage === lab.stage ? ` (${changed.join(", ")})` : ""}. Results recorded before this change are marked stale until you run the steps again.` });
    await onProjectChanged?.(info);
  });

  /* ------------------------------------------------------------------ sweep */

  const sweepIssues = (set: SweepSet) => lab ? validateDraft(lab, set.stage, draftFrom(lab, set.stage, set.values)).filter(issue => issue.severity === "error") : [];
  const addSets = (sets: SweepSet[]) => setSweepSets(current => {
    const known = new Set(current.map(item => item.id));
    return [...current, ...sets.filter(item => !known.has(item.id))].slice(0, MAX_SWEEP_SETS);
  });
  const varyName = parameters.some(item => item.kind !== "fixed" && item.name === sweepParameter) ? sweepParameter : parameters.find(item => item.kind !== "fixed")?.name ?? "";
  const addVariation = () => {
    if (!lab) return;
    const parsed = parseValueList(sweepValues);
    if (!varyName) { setSweepError("Choose a parameter to vary."); return; }
    if (parsed.error) { setSweepError(parsed.error); return; }
    setSweepError(null);
    addSets(expandSweep(lab, stage, { ...defaultsFor(lab, stage), ...draftValues(lab, stage, draft) }, varyName, parsed.values));
    setSweepValues("");
  };

  const runSweep = () => run("sweep", async signal => {
    if (!lab || !descriptorPath) return;
    const sets = sweepSets;
    await beforeAction?.();
    const original = { stage: lab.stage, values: payloadFromValues(lab, lab.stage, appliedValues(lab)) };
    let expected = hostDescriptor;                                                     // each apply answers with the file it wrote: the next one must match that
    let rows = sets.map(emptySweepRow);
    setSweepRows(rows);
    const update = (index: number, patch: Partial<SweepRow>) => { rows = rows.map((row, position) => position === index ? { ...row, ...patch } : row); setSweepRows(rows); };
    let finished = 0;
    let interrupted = false;
    const forget = rememberAnswers();                                                  // what the service asks before a start is asked once for the series
    try {
      for (let index = 0; index < sets.length; index++) {
        const set = sets[index];
        const ran = { reference: null as string | null, simulation: null as string | null, synthesis: null as string | null };
        update(index, { state: "running", phase: "Applying parameters", error: null });
        try {
          const written = await applyInferenceLab(descriptorPath, set.stage, payloadFromValues(lab, set.stage, set.values), { signal, expectedDescriptor: expected });
          if (written) expected = written.descriptor as unknown as Record<string, unknown>;
        } catch (error) {
          if (isAbortError(error)) throw error;
          update(index, { state: "failed", phase: null, error: `Apply failed: ${messageOf(error)}` });
          continue;
        }
        let failure: string | null = null;
        const failed = (what: string, outcome: { job: Job | null; failure: string | null }) => `${what} failed${outcome.job?.error ? `: ${outcome.job.error}` : outcome.failure ? `: ${outcome.failure}` : outcome.job ? ` (${outcome.job.status})` : ""}`;
        const reference = referenceScript(lab, set.stage);
        if (reference) {
          update(index, { phase: "Generating reference and vectors" });
          const outcome = await runJob(s => runProjectScript(descriptorPath, reference, s), signal, patch => { if (patch.jobId) ran.reference = patch.jobId; });
          if (outcome.job) ran.reference = outcome.job.id;
          if (outcome.job?.status !== "succeeded") { update(index, { state: "failed", phase: null, error: failed("Reference script", outcome), jobs: { reference: ran.reference, simulation: null, synthesis: null } }); continue; }
        }
        update(index, { phase: "Simulating" });
        const simulated = await runJob(() => startSimulation(descriptorPath), signal, patch => { if (patch.jobId) ran.simulation = patch.jobId; });
        if (simulated.job) ran.simulation = simulated.job.id;
        if (simulated.job?.status !== "succeeded") failure = failed("Simulation", simulated);
        update(index, { phase: "Yosys generic synthesis" });
        const synthesized = await runJob(s => startSynthStats(descriptorPath, "generic", s), signal, patch => { if (patch.jobId) ran.synthesis = patch.jobId; });
        if (synthesized.job) ran.synthesis = synthesized.job.id;
        if (synthesized.job?.status !== "succeeded") failure = failure ?? failed("Yosys generic estimate", synthesized);
        let recorded = await getInferenceSummary(descriptorPath, signal);
        const waiting = () => (simulated.job ? !recordHolds("simulate", simulated.job, recorded) : false) || (synthesized.job ? !recordHolds("generic", synthesized.job, recorded) : false);
        for (let attempt = 0; attempt < 8 && waiting(); attempt++) {           // the records follow the finished jobs by a moment
          await new Promise(resolve => setTimeout(resolve, 150));
          recorded = await getInferenceSummary(descriptorPath, signal);
        }
        const refused = refusedBy(simulated.job, recorded);
        if (refused) failure = `Simulation failed: ${refused}`;
        update(index, { ...sweepRowFrom(rows[index], recorded, ran), state: failure ? "failed" : "done", phase: null, error: failure });
        finished++;
      }
    } catch (error) {
      if (!isAbortError(error)) throw error;
      interrupted = true;
      rows = rows.map((row): SweepRow => row.state === "running" || row.state === "pending" ? { ...row, state: "cancelled", phase: null } : row);
      setSweepRows(rows);
    } finally {
      forget();
      let restored = false;
      if (sweepRestore) {
        try { await applyInferenceLab(descriptorPath, original.stage, original.values); restored = true; }    // no expectedDescriptor: this undoes the sweep's own writes
        catch (error) { if (mounted.current) setNotice({ tone: "bad", text: `The sweep ended but the applied parameters could not be restored: ${messageOf(error)}` }); }
      }
      if (mounted.current) {
        await loadAll();
        setNotice(current => current?.tone === "bad" ? current : { tone: interrupted ? "info" : "ok", text: `Sweep ${interrupted ? "cancelled" : "finished"}: ${finished} of ${sets.length} sets ran${restored ? "; the applied parameters were restored" : sweepRestore ? "" : "; the project keeps the last set's parameters"}.` });
        setBusy("reloading");                                                                  // the sweep's own work is over: there is nothing left to cancel
        try { await onProjectChanged?.(null); }                                                // the host reopens the project file the sweep changed
        catch (error) { if (mounted.current) setNotice({ tone: "bad", text: `The project could not be reloaded after the sweep: ${messageOf(error)}` }); }
      }
    }
  });
  const requestSweep = () => askBeforeScripts(
    lab ? sweepSets.map(set => referenceScript(lab, set.stage)).filter((item): item is LabScript => item !== null) : [],
    () => void runSweep());

  /* ------------------------------------------------------------------ render */

  if (!project) return <section className="il-panel" aria-label="Inference lab"><div className="il-body"><p className="il-empty">Open or create a project from the Portable inference MAC template to use the inference lab.</p></div></section>;

  const header = <PanelTools info={<>{project.descriptor?.name ?? "Project"} · {lab?.title ?? "quantised MAC to matrix-vector accelerator"}</>} infoLabel="About the inference lab">
    <button type="button" onClick={() => { setNotice(null); void loadAll(); }} disabled={loading || Boolean(busy)}><RefreshCw size={13} aria-hidden="true" /> Refresh</button>
  </PanelTools>;

  if (!lab) {
    return <section className="il-panel" aria-label="Inference lab">{header}<div className="il-body">
      {loadError?.missing
        ? <div className="il-empty">
          <p><strong>This project has no inference lab yet.</strong></p>
          <p>A lab compares your circuit with a calculation in Python.</p>
          <p>It needs a circuit, its test bench, <code>ai/inference-lab.json</code> and a Python model.</p>
          <p>The sample Portable inference MAC has all four.</p>
          <div className="il-actions">
            {onExamples && <button type="button" className="il-primary" onClick={onExamples}>Show the samples</button>}
            <button type="button" onClick={() => openDoc("inferenceLab")}>Read how to add one</button>
          </div>
        </div>
        : loadError
        ? <div className="il-empty" role="alert">
          <p><strong>The inference lab could not be loaded.</strong></p>
          <p className="il-muted">{loadError.message}</p>
          <button type="button" onClick={() => void loadAll()}>Try again</button>
        </div>
        : <p className="il-empty" role="status">Loading the inference lab…</p>}
    </div></section>;
  }

  const noParameters = parameters.length === 0;
  const live = busy !== null;
  const canCancel = busy !== null && busy !== "apply" && busy !== "handoff" && busy !== "sweep" && busy !== "reloading";
  const presets = presetsForStage(lab, stage);
  const preset = matchingPreset(lab, stage, draft);
  const cycleList = cycleRows(summary?.reference ?? null, simulation);
  const simulationState = asRead(simulationVerdict(simulation, compared));
  const simulationRun = liveRun("simulate");
  const failureReason = simulationRun?.state === "failed" ? simulationRun.message : simulation?.error ?? null;
  const failureErrors = simulationRun?.state === "failed" ? simulationRun.errors : [];
  const accuracyRows = summary?.reference?.accuracy ?? [];
  const rtlAccuracy = simulation?.rtlAccuracy ?? accuracyRows.find(row => row.id === "rtl") ?? null;
  /** A lab of one's own may count no accuracy at all: then nothing here speaks of it. */
  const counted = accuracyRows.length > 0 || rtlAccuracy !== null;
  const images = summary?.reference?.images ?? rtlAccuracy?.total ?? null;
  const referenceStale = summary?.reference?.stale ?? false;
  const generatedFiles = (summary?.reference?.generated ?? []).filter(file => file.exists && file.sha256 !== null && file.script === (script?.id ?? null));
  const editable = parameters.filter(parameter => parameter.kind !== "fixed");
  const sweepBlock = runtimeBlock ?? (sweepSets.length === 0 ? "Add at least one set." : sweepSets.some(set => sweepIssues(set).length > 0) ? "Remove or fix the sets that break a parameter rule." : busy ? "Another operation is running." : null);

  const artifactButtons = (run: StepRun | null) => run?.job && run.state !== "running" && run.job.artifacts.length > 0 && onOpenArtifact
    ? <div className="il-outputs" aria-label="Outputs"><span className="il-muted">Outputs:</span>
      {run.job.artifacts.slice(0, 8).map(artifact => <button key={artifact.path} type="button" className="il-link" onClick={() => onOpenArtifact(run.job!.id, artifact)}>{artifact.name}</button>)}</div>
    : null;
  const evidenceLine = (key: StepKey, recordedJob: string | null, recordedAt: string | null) => {
    const run = liveRun(key);
    const jobId = run?.jobId ?? recordedJob;
    return <>
      {run?.state === "running" && <p className="il-muted" aria-live="polite">{run.message ?? "Running…"}</p>}
      {run?.state === "failed" && <div className="il-failure" role="alert"><strong>Failed:</strong> {run.message ?? "the run did not finish."}{run.errors.length > 0 && <pre aria-label="First error lines">{run.errors.join("\n")}</pre>}</div>}
      {jobId && run?.state !== "running" && <p className="il-muted">Job <code>{jobId}</code>{recordedAt && !run ? ` · ${formatTime(recordedAt)}` : ""}{onOpenResults && <> <button type="button" className="il-link" onClick={() => onOpenResults(jobId)}>Show in Results</button></>}</p>}
      {artifactButtons(run)}
    </>;
  };
  const runButton = (label: string, aria: string, action: () => void, reason: string | null, primary = false) =>
    <button type="button" className={primary ? "il-primary" : undefined} aria-label={aria} disabled={Boolean(reason) || live} onClick={action}><Play size={12} aria-hidden="true" /> {label}</button>;

  const liveText = busy === null || busy === "apply" ? "" : busy === "reloading" ? "Reloading the project…" : `Running: ${busy === "sequence" ? "the steps in order" : busy === "estimates" ? "all three estimates" : busy === "sweep" ? "the parameter sweep" : TITLES[busy as StepKey] ?? busy}…`;

  return <section className="il-panel" aria-label="Inference lab" aria-busy={live}>
    {header}
    <div className="il-body">
      {/* ----------------------------------------------------------------- design */}
      <section className="il-section" aria-labelledby="il-design-h">
        <h3 id="il-design-h">Design</h3>
        <div role="radiogroup" aria-labelledby="il-stage-label" className="il-stages">
          <span id="il-stage-label" className="il-label">Stage</span>
          {lab.stages.map((item, index) => <label key={item.id} className={`il-stage${stage === item.id ? " selected" : ""}`}>
            <input type="radio" name="il-stage" value={item.id} checked={stage === item.id} disabled={live} aria-label={item.label} aria-describedby={`il-stage-${item.id}-note`} onChange={() => chooseStage(item.id)} />
            <span className="il-stage-title">{index + 1} · {item.label}</span>
            <small id={`il-stage-${item.id}-note`}>{item.description}{lab.stage === item.id ? " In the project now." : ""}</small>
          </label>)}
        </div>
        {presets.length > 0 && <div className="il-field il-presets">
          <label htmlFor="il-preset">Preset</label>
          <select id="il-preset" value={preset?.id ?? ""} disabled={live} onChange={event => choosePreset(event.target.value)} aria-describedby="il-preset-note">
            <option value="">Custom values</option>
            {presets.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
          <small id="il-preset-note" className="il-hint">{preset?.description || "Choosing a preset fills the fields below; nothing changes in the project until you apply."}</small>
        </div>}
        {noParameters
          ? <p className="il-note">{stageInfo?.label} has no editable parameters: it is the unchanged lesson with its own directed bench.</p>
          : <div className="il-params" role="group" aria-label={`${stageInfo?.label ?? "Stage"} parameters`}>
            {parameters.map(parameter => <ParameterField key={`${stage}-${parameter.name}`} parameter={parameter} stageId={stage} value={draft[parameter.name] ?? ""}
              applied={stage === lab.stage ? applied[parameter.name] ?? null : null} disabled={live}
              issue={issues.find(item => item.name === parameter.name)?.message ?? null} onChange={value => setValue(parameter.name, value)} />)}
          </div>}
        {issues.filter(item => item.name === null).map((item, index) => <p key={index} className="il-error" role="alert">{item.message}</p>)}
        {lab.issues.length > 0 && <ul className="il-error-list" aria-label="Problems in the project file">{lab.issues.map((item, index) => <li key={index}>{item.message}</li>)}</ul>}
        {lab.warnings.length > 0 && <ul className="il-warning-list" aria-label="Notes on the lab descriptor">{lab.warnings.map((item, index) => <li key={index}>{item}</li>)}</ul>}
        <div className="il-actions">
          <button type="button" className="il-primary" onClick={() => void apply()} disabled={!dirty || invalid || live} aria-describedby="il-apply-note">Apply to project</button>
          <button type="button" onClick={discard} disabled={!dirty || live}>Discard changes</button>
          <span id="il-apply-note" className="il-muted">{invalid ? "Fix the marked parameters to apply." : dirty ? "Not applied yet. Runs use the project as saved." : "The project matches these values."}</span>
        </div>
      </section>

      {/* ----------------------------------------------------------------- run */}
      <section className="il-section" aria-labelledby="il-run-h">
        <div className="il-section-head">
          <h3 id="il-run-h">Run</h3>
          <div className="il-actions">
            {runButton(compared ? "Run steps 1 to 3" : "Run steps 2 and 3", compared ? "Run steps 1 to 3 in order" : "Run steps 2 and 3 in order", requestSequence, blockedReason(compared ? "reference" : "simulate"), true)}
            {canCancel && <button type="button" onClick={() => void cancel()}><Square size={12} aria-hidden="true" /> Cancel</button>}
          </div>
        </div>
        <p className="il-note">Steps run one at a time on the saved project. Running steps 1 to 3 stops at the first step that fails. Every result is recorded by the daemon with its tool version, command and input hashes.</p>
        {pending && <div className="il-confirm" role="alertdialog" aria-labelledby="il-confirm-title" aria-describedby="il-confirm-text"
          onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); dismissPending(); } }}>
          <strong id="il-confirm-title">Run {pending.scripts.length === 1 ? "a Python script" : "Python scripts"} from this project?</strong>
          <p id="il-confirm-text">
            {pending.scripts.map(item => <span key={item.path}><code>{item.path}</code>{item.args.length > 0 ? ` with ${item.args.join(" ")}` : ""} (at most {item.timeoutSeconds ?? 60} s). </span>)}
            {pending.scripts.length === 1 ? "It runs" : "They run"} as <code>python3 -I -B</code> in the managed runtime with your permissions and can read and write files in this project and, because this is not a sandbox, your other Windows files. The time limit is not a sandbox: run it only if you trust this project.
          </p>
          <div className="il-actions">
            <button type="button" className="il-primary" onClick={confirmScripts}>{pending.scripts.length === 1 ? "Run the script" : "Run the scripts"}</button>
            <button type="button" autoFocus onClick={dismissPending}>Cancel</button>
          </div>
        </div>}
        <p className="il-live" role="status">{liveText}</p>
        {notice && <p className={`il-notice il-notice-${notice.tone}`} role={notice.tone === "bad" ? "alert" : "status"}>{notice.text}</p>}
        <ol className="il-steps" aria-label="Run steps">
          <li className="il-step" data-step="reference">
            <span className="il-step-number" aria-hidden="true">1</span>
            <div className="il-step-main">
              <div className="il-step-head"><strong>{TITLES.reference}</strong>{compared ? <StatusBadge state={stepVerdict("reference")} /> : <StatusBadge state={verdict("not-applicable", "Not used", "neutral")} />}</div>
              {compared
                ? <>
                  <p className="il-muted">Runs <code>{script!.path}</code> from this project (python3, standard library only, time-limited) in the managed runtime. It writes the bit-exact reference, the vectors and the weights for the applied parameters. This runs a Python script from your project; it never starts by itself.</p>
                  {summary?.reference && referenceState.verdict !== "not-run" && <p className="il-muted">{referenceState.detail}{generatedFiles.length > 0 && <> Files: {generatedFiles.map(file => `${file.path.split("/").pop()} ${shortHash(file.sha256 ?? "")}`).join(", ")}.</>}</p>}
                  {evidenceLine("reference", summary?.reference?.jobId ?? null, summary?.reference?.ranAt ?? null)}
                </>
                : <p className="il-muted">{NOT_APPLICABLE_STAGE}</p>}
            </div>
            <div className="il-step-actions">
              {compared && runButton("Generate", "Run step 1: Generate reference and vectors", () => requestStep("reference"), blockedReason("reference"))}
              {compared && blockedReason("reference") && <small className="il-blocked">{blockedReason("reference")}</small>}
            </div>
          </li>
          <li className="il-step" data-step="simulate">
            <span className="il-step-number" aria-hidden="true">2</span>
            <div className="il-step-main">
              <div className="il-step-head"><strong>{TITLES.simulate}</strong><StatusBadge state={stepVerdict("simulate")} /></div>
              <p className="il-muted">Compiles the RTL and its bench and compares every output with the reference. The bench prints one result line with the vector, mismatch, cycle, overflow and saturation counts.</p>
              <p className="il-muted">{stepVerdict("simulate").detail}</p>
              {evidenceLine("simulate", simulation?.jobId ?? null, simulation?.ranAt ?? null)}
            </div>
            <div className="il-step-actions">
              {runButton("Simulate", "Run step 2: Simulate (Verilator)", () => requestStep("simulate"), blockedReason("simulate"))}
              {blockedReason("simulate") && <small className="il-blocked">{blockedReason("simulate")}</small>}
            </div>
          </li>
          <li className="il-step" data-step="estimates">
            <span className="il-step-number" aria-hidden="true">3</span>
            <div className="il-step-main">
              <div className="il-step-head"><strong>Resource estimates (Yosys)</strong></div>
              <p className="il-muted">Generic cells, iCE40 and Xilinx 7-series LUT counts from Yosys. These are estimates: nothing is placed, routed or timed, and no FPGA tool runs.</p>
              <ul className="il-targets" aria-label="Estimate targets">
                {ESTIMATES.map(target => {
                  const record = resourceOf(target);
                  const state = stepVerdict(target);
                  const run = liveRun(target);
                  return <li key={target} data-target={target}>
                    <span className="il-target-name">{SHORT[target]}</span>
                    <StatusBadge state={state} />
                    <span className="il-muted">{record && state.verdict !== "not-run" && record.total !== null ? `${formatCount(record.total)} cells` : ""}</span>
                    {runButton("Run", `Run step 3: ${TITLES[target]}`, () => requestStep(target), blockedReason(target))}
                    {run?.state === "failed" && <div className="il-failure" role="alert"><strong>Failed:</strong> {run.message ?? "the run did not finish."}{run.errors.length > 0 && <pre aria-label="First error lines">{run.errors.join("\n")}</pre>}</div>}
                  </li>;
                })}
              </ul>
            </div>
            <div className="il-step-actions">
              {runButton("All three", "Run step 3: all three estimates", () => void runEstimates(), blockedReason("generic"))}
              {blockedReason("generic") && <small className="il-blocked">{blockedReason("generic")}</small>}
            </div>
          </li>
          <li className="il-step" data-step="asic">
            <span className="il-step-number" aria-hidden="true">4</span>
            <div className="il-step-main">
              <div className="il-step-head"><strong>{TITLES.asic}</strong><StatusBadge state={stepVerdict("asic")} /></div>
              <p className="il-muted">The full LibreLane flow. It takes minutes and several GB of memory, so it never starts by itself; run one build at a time.</p>
              <p className="il-muted">{stepVerdict("asic").detail}</p>
              {evidenceLine("asic", asic?.jobId ?? null, asic?.ranAt ?? null)}
            </div>
            <div className="il-step-actions">
              {runButton("Build ASIC", "Run step 4: ASIC build", () => requestStep("asic"), blockedReason("asic"))}
              {blockedReason("asic") && <small className="il-blocked">{blockedReason("asic")}</small>}
            </div>
          </li>
          <li className="il-step" data-step="handoff">
            <span className="il-step-number" aria-hidden="true">5</span>
            <div className="il-step-main">
              <div className="il-step-head"><strong>{TITLES.handoff}</strong><StatusBadge state={stepVerdict("handoff")} /></div>
              <p className="il-muted">Writes the RTL handoff ZIP (selected sources, descriptor and hashes) for a collaborator's own FPGA flow. It is not a place-and-route result, not a foundry package and not tapeout readiness.</p>
              {handoffRecord && <p className="il-muted">Written to <code>{handoffRecord.path}</code>{handoffRecord.files !== null ? `, ${handoffRecord.files} files` : ""}{handoffRecord.sha256 ? `, SHA-256 ${shortHash(handoffRecord.sha256)}` : ""}.</p>}
            </div>
            <div className="il-step-actions">
              {runButton("Export ZIP", "Run step 5: Export FPGA handoff ZIP", () => void exportZip(), blockedReason("handoff"))}
              {blockedReason("handoff") && <small className="il-blocked">{blockedReason("handoff")}</small>}
            </div>
          </li>
        </ol>
      </section>

      {/* ----------------------------------------------------------------- results */}
      <section className="il-section" aria-labelledby="il-results-h">
        <div className="il-section-head"><h3 id="il-results-h">Results</h3></div>
        {summaryError && <p className="il-error" role="alert">The recorded results could not be read: {summaryError} <button type="button" className="il-link" onClick={() => void refreshSummary()}>Try again</button></p>}
        {!summary && !summaryError && <p className="il-muted" role="status">Reading the recorded results…</p>}
        {summary && <>
          <article className={`il-card il-card-${simulationState.tone}`} aria-label="Bit-exact result">
            <header><h4>Bit-exact against the Python reference</h4><StatusBadge state={simulationState} /></header>
            {simulation ? <div className={simulationState.verdict === "stale" ? "il-dim" : undefined}>
              <dl className="il-facts">
                <div><dt>Vectors</dt><dd>{formatCount(simulation.vectors)}</dd></div>
                <div><dt>Mismatches</dt><dd className={simulation.mismatches ? "il-bad" : undefined}>{formatCount(simulation.mismatches)}</dd></div>
                <div><dt>Overflows</dt><dd>{formatCount(simulation.overflows)}</dd></div>
                <div><dt>Saturations</dt><dd>{formatCount(simulation.saturations)}</dd></div>
              </dl>
              {simulation.firstMismatch && <p className="il-mismatch">First mismatch{simulation.firstMismatch.index !== null ? `: vector ${simulation.firstMismatch.index}` : ""}
                {simulation.firstMismatch.expected !== "" || simulation.firstMismatch.actual !== "" ? `, reference ${simulation.firstMismatch.expected || "?"}, RTL ${simulation.firstMismatch.actual || "?"}` : ""}
                {simulation.firstMismatch.detail ? ` (${simulation.firstMismatch.detail})` : ""}</p>}
              <p className="il-muted">{simulationState.detail}</p>
              {failureReason && <p className="il-reason"><strong>Failure reason:</strong> {failureReason}</p>}
              {failureErrors.length > 0 && <pre className="il-log" aria-label="First error lines">{failureErrors.join("\n")}</pre>}
              <p className="il-muted">{toolText(simulation.tool, simulationVersion)}{simulation.jobId ? <> · job <code>{simulation.jobId}</code></> : ""}{simulation.ranAt ? ` · ${formatTime(simulation.ranAt)}` : ""}
                {simulation.jobId && onOpenResults && <> <button type="button" className="il-link" onClick={() => onOpenResults(simulation.jobId!)}>Show in Results</button></>}</p>
            </div> : <p className="il-muted">No simulation result yet. Run step 2{compared ? " after step 1" : ""}.</p>}
          </article>

          {(counted || (compared && summary.reference?.reportState !== "present")) && <article className="il-card" aria-label="Accuracy">
            <header><h4>Accuracy{counted && images !== null ? ` on ${images} images` : ""}</h4>{summary.reference && referenceStale && <StatusBadge state={verdict("stale", "Stale", "warn", summary.reference.staleReason ?? "")} />}</header>
            {counted ? <div className={referenceStale ? "il-dim" : undefined}><table className="il-table">
              <caption>Float baseline against the quantised model against the RTL{images !== null ? `, on these ${images} images only` : ""}. This is not an accuracy claim for any other data.{summary.reference?.dataset ? ` The report says: ${summary.reference.dataset}` : ""}</caption>
              <thead><tr><th scope="col">Model</th><th scope="col">Correct</th><th scope="col">Source</th></tr></thead>
              <tbody>
                {accuracyRows.filter(row => row.id !== "rtl").map(row => <tr key={row.id}><th scope="row">{row.label}</th><td>{formatAccuracy(row)}</td><td>Python reference ({summary.reference?.script || "reference script"})</td></tr>)}
                <tr><th scope="row">RTL (Verilator)</th><td>{formatAccuracy(rtlAccuracy)}</td><td>{rtlAccuracy ? "Verilator bench" : "Not reported by the bench"}</td></tr>
              </tbody>
            </table></div> : <p className="il-muted">{summary.reference?.reportState === "unreadable" ? "The reference report exists but could not be read." : "No reference report yet. Run step 1."}</p>}
          </article>}

          <article className="il-card" aria-label="Cycles">
            <header><h4>Cycles: predicted against measured</h4></header>
            {cycleList.length > 0 ? <div className={simulationState.verdict === "stale" ? "il-dim" : undefined}><table className="il-table">
              <caption>Predicted by the reference report's formula; measured by the Verilator bench.{summary.reference?.predicted?.formula ? ` Formula: ${summary.reference.predicted.formula}` : ""}</caption>
              <thead><tr><th scope="col">Quantity</th><th scope="col">Predicted</th><th scope="col">Measured</th><th scope="col">Comparison</th></tr></thead>
              <tbody>{cycleList.map(row => <tr key={row.id}><th scope="row">{row.label}</th><td>{formatCount(row.predicted)}</td><td>{formatCount(row.measured)}</td>
                <td className={row.outcome === "differs" ? "il-bad" : undefined}>{row.outcome === "match" ? "Match" : row.outcome === "differs" ? `Differs by ${row.delta! > 0 ? "+" : ""}${row.delta}` : row.predicted === null ? "No prediction" : "Not measured"}</td></tr>)}</tbody>
            </table></div> : <p className="il-muted">No cycle numbers yet. They come from steps 1 and 2.</p>}
          </article>

          <article className="il-card" aria-label="Resource estimates">
            <header><h4>Resource estimates</h4><span className="il-pill">Estimates</span></header>
            <table className="il-table">
              <caption>Yosys counts before any placement or routing. Open Provenance for the tool, command, inputs and what each number does and does not cover.</caption>
              <thead><tr><th scope="col">Target and provenance</th><th scope="col">Cells</th><th scope="col">Breakdown</th><th scope="col">Status</th></tr></thead>
              <tbody>
                {[...ESTIMATES.map(target => ({ target, record: resourceOf(target) })), ...(summary.resources.filter(record => !ESTIMATES.includes(record.target as SynthTarget)).map(record => ({ target: record.target, record })))].map(({ target, record }) => {
                  const state = resourceVerdict(record);
                  // Earlier numbers are dimmed per cell: an opacity on the row would put the provenance popover under the rows below it.
                  const dim = state.verdict === "stale" ? "il-dim" : undefined;
                  return <tr key={target} data-target={target}>
                    <th scope="row">{targetLabel(target)}
                      {record && <span className="il-block"><Popover id={`il-prov-${target}`} label="Provenance" title={`Provenance of the ${targetLabel(target)} estimate`}><ProvenancePanel record={record} onOpenResults={onOpenResults} /></Popover></span>}</th>
                    <td className={dim}>{record ? formatCount(record.total) : "—"}{record?.areaUm2 != null && <small className="il-block">{formatCount(Math.round(record.areaUm2))} µm²</small>}</td>
                    <td className={dim}>{record ? <>{record.groups.map(group => `${formatCount(group.count)} ${group.label}`).join(", ")}
                      {record.byType.length > 0 && <details className="il-cells"><summary>{record.byType.length} cell types</summary><ul>{record.byType.map(cell => <li key={cell.type}><code>{cell.type}</code> {formatCount(cell.count)}</li>)}</ul></details>}</> : "—"}</td>
                    <td><StatusBadge state={state} />{state.verdict === "stale" && <small className="il-block">{state.detail}</small>}</td>
                  </tr>;
                })}
              </tbody>
            </table>
            <p className="il-muted">{TARGETS.generic.scope}</p>
          </article>

          <article className="il-card" aria-label="Verified, estimated and not performed">
            <header><h4>What is verified, what is an estimate, what was not performed</h4></header>
            <table className="il-table il-claims">
              <caption>Each row shows only what a recorded run supports for the project as it is now.</caption>
              <thead><tr><th scope="col">Item</th><th scope="col">Status</th><th scope="col">Basis</th></tr></thead>
              <tbody>{evidenceRows(lab, summary).map(row => <tr key={row.id} data-row={row.id}>
                <th scope="row">{row.label}</th><td><StatusBadge state={asRead(row.verdict)} />{row.verdict.verdict === "stale" && <small className="il-block">{row.verdict.detail}</small>}</td>
                <td>{row.basis}{row.jobId && onOpenResults && <> <button type="button" className="il-link" onClick={() => onOpenResults(row.jobId!)}>Show in Results</button></>}</td>
              </tr>)}</tbody>
            </table>
          </article>
        </>}
      </section>

      {/* ----------------------------------------------------------------- sweep */}
      <section className="il-section" aria-labelledby="il-sweep-h">
        <h3 id="il-sweep-h">Parameter sweep</h3>
        <p className="il-note">Runs the sets below one after another. Each set is applied to the project, then the reference script runs, the RTL is simulated and Yosys generic synthesis runs: {sweepSets.length > 0 ? `${sweepSets.length} sets are ${sweepSets.length * 3} jobs.` : "three jobs per set."} The project's reference script runs for every set, and the project is changed while the sweep runs.</p>
        <div className="il-sweep-add">
          <button type="button" disabled={live || invalid || parameters.length === 0} onClick={() => addSets([sweepSetFrom(lab, stage, draftValues(lab, stage, draft))])}><Plus size={12} aria-hidden="true" /> Add the current values</button>
          {presets.length > 0 && <Help id="lab.addPreset"><label className="il-field"><span>Add a preset</span>
            <select value="" disabled={live} onChange={event => { const chosen = lab.presets.find(item => item.id === event.target.value); if (chosen) addSets([sweepSetFrom(lab, stage, { ...defaultsFor(lab, stage), ...chosen.values }, `${stage} · ${chosen.label}`)]); }}>
              <option value="">Choose…</option>{presets.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select></label></Help>}
        </div>
        {editable.length > 0 && <div className="il-vary" role="group" aria-label="Vary one parameter">
          <Help id="lab.vary"><label className="il-field"><span>Vary</span>
            <select value={varyName} onChange={event => setSweepParameter(event.target.value)} disabled={live}>
              {editable.map(item => <option key={item.name} value={item.name}>{item.label} ({item.name})</option>)}</select></label></Help>
          <Help id="lab.values"><label className="il-field"><span>Values</span>
            <input value={sweepValues} onChange={event => setSweepValues(event.target.value)} disabled={live} placeholder="2, 4, 6 or 4..8 or 4..12:2" aria-describedby="il-vary-note" aria-invalid={Boolean(sweepError)} /></label></Help>
          <button type="button" disabled={live || invalid} onClick={addVariation}><Plus size={12} aria-hidden="true" /> Add sets</button>
          <small id="il-vary-note" className={sweepError ? "il-error" : "il-hint"} role={sweepError ? "alert" : undefined}>{sweepError ?? `Other parameters keep the values in the fields above. At most ${MAX_SWEEP_SETS} sets.`}</small>
        </div>}
        {sweepSets.length > 0 && <ul className="il-sets" aria-label="Sweep sets">
          {sweepSets.map(set => {
            const problems = sweepIssues(set);
            return <li key={set.id}><span>{set.label}</span>{problems.length > 0 && <small className="il-error">{problems[0].message}</small>}
              <button type="button" className="il-icon" aria-label={`Remove set ${set.label}`} disabled={live} onClick={() => setSweepSets(current => current.filter(item => item.id !== set.id))}><Trash2 size={12} aria-hidden="true" /></button></li>;
          })}
        </ul>}
        <div className="il-actions">
          <button type="button" className="il-primary" disabled={Boolean(sweepBlock)} onClick={requestSweep}><Play size={12} aria-hidden="true" /> Run sweep ({sweepSets.length} {sweepSets.length === 1 ? "set" : "sets"})</button>
          {busy === "sweep" && <button type="button" onClick={() => void cancel()}><Square size={12} aria-hidden="true" /> Cancel sweep</button>}
          <Help id="lab.restore" row><label className="il-check"><input type="checkbox" checked={sweepRestore} disabled={live} onChange={event => setSweepRestore(event.target.checked)} /> Restore the applied parameters afterwards</label></Help>
          {sweepBlock && sweepSets.length > 0 && <small className="il-blocked">{sweepBlock}</small>}
        </div>
        {sweepRows.length > 0 && <p id="il-sweep-note" className="il-muted">Cycles are measured by Verilator, cells are Yosys generic estimates{sweepRows.some(row => row.quantised || row.rtl) ? ", accuracy counts only for the images of the reference report" : ""}.</p>}
        {sweepRows.length > 0 && <div className="il-scroll" role="region" aria-label="Sweep comparison, scrollable" tabIndex={0}><table className="il-table il-sweep-table" aria-label="Sweep comparison" aria-describedby="il-sweep-note">
          <thead><tr><th scope="col">Set</th><th scope="col">Status</th><th scope="col">Cycles / inference</th><th scope="col">Generic cells</th><th scope="col">Mismatches</th><th scope="col">Accuracy (quantised · RTL)</th><th scope="col">Overflow · saturation</th></tr></thead>
          <tbody>{sweepRows.map(row => <tr key={row.set.id} data-state={row.state}>
            <th scope="row">{row.set.label}</th>
            <td>{row.state === "running" ? <><StatusBadge state={verdict("running", "Running", "info")} /><small className="il-block">{row.phase}</small></>
              : <StatusBadge state={row.state === "done" ? verdict("generated", "Done", "ok") : row.state === "failed" ? verdict("failed", "Failed", "bad") : row.state === "cancelled" ? verdict("cancelled", "Cancelled", "neutral") : verdict("not-run", "Waiting", "neutral")} />}
              {row.error && <small className="il-block il-bad">{row.error}</small>}</td>
            <td>{row.cycles !== null ? `${formatCount(row.cycles)}${row.predicted !== null && row.predicted !== row.cycles ? ` (predicted ${formatCount(row.predicted)})` : ""}` : "—"}</td>
            <td>{formatCount(row.cells)}</td>
            <td className={row.mismatches ? "il-bad" : undefined}>{row.mismatches !== null ? `${formatCount(row.mismatches)}${row.vectors !== null ? ` of ${formatCount(row.vectors)}` : ""}` : "—"}</td>
            <td>{row.quantised ? formatAccuracy(row.quantised) : "—"} · {row.rtl ? formatAccuracy(row.rtl) : "—"}</td>
            <td>{formatCount(row.overflows)} · {formatCount(row.saturations)}</td>
          </tr>)}</tbody>
        </table></div>}
      </section>

      <p className="il-foot">Results come from the tools named in each record. Estimates are not place-and-route, timing or silicon results.{counted && " Accuracy counts only for the images of the reference report."} Nothing here is tapeout-readiness certification.</p>
    </div>
  </section>;
}
