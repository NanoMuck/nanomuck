import { CHECKING } from "../ide/problemFixes";
import { PanelTools } from "./PanelTools";
import { Bug, ChevronDown, ListTree, Maximize2, SlidersHorizontal, Square, X } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api/client";
import { KeyParameters } from "./KeyParameters";
import { buildLayout } from "../ide/buildOutput";
import { useUnsaved } from "../ide/unsaved";
import type { BuildCheck, FlowAdapterStatus, FlowStage, Job, JobArtifact, ProjectInfo, Waiver } from "../types";
import { Button, NumberInput, ProblemLine, useNumberProblems, type DisabledState } from "../ui";
import { Explain } from "./Prose";
import { Help } from "./FieldHelp";

const EMPTY_STAGES: FlowStage[] = [
  "RTL & lint", "Synthesis", "Floorplan", "Power network", "Placement",
  "Clock tree", "Routing", "Timing analysis", "DRC & LVS", "GDSII",
].map((label) => ({ id: label.toLowerCase().replaceAll(" ", "_"), label, status: "idle", startedAt: null, completedAt: null }));

/** The LibreLane step a running job is in, from the newest step directory in its log
 * (runs/<job>/<NN>-<step>/...). */
export function currentStep(logs: string[], jobId: string): { number: number; name: string } | null {
  const pattern = new RegExp(`runs/${jobId}/(\\d+)-([a-z0-9_-]+)`, "i");
  for (let index = logs.length - 1; index >= 0; index--) {
    const match = pattern.exec(logs[index]);
    if (match) return { number: Number(match[1]), name: match[2].replace(/-\d+$/, "") };
  }
  return null;
}

/** The word above a failed build's message. A build that no check stopped says just that: the service calls those "runtime" and "unknown". */
const stoppedBy = (category: string): string => category === "runtime" || category === "unknown" ? "Build stopped" : category.replaceAll("_", " ");

/** Human duration between two instants (now when the end is missing). */
export function duration(start: string | null, end: string | null, now = Date.now()): string {
  if (!start) return "";
  const seconds = Math.max(0, Math.round(((end ? Date.parse(end) : now) - Date.parse(start)) / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}

type Die = [number, number, number, number];
export interface PhysicalSettings {
  clockPeriodNs: number;
  dieArea: Die | null;
}

type Resources = NonNullable<NonNullable<ProjectInfo["descriptor"]["asic"]>["resources"]>;
/** The settings with their names on the screen and the largest number the project file takes. */
const CPU_FIELDS = [["threads", "Build thread limit", 256], ["staWorkers", "Parallel timing corners", 32], ["klayoutWorkers", "Parallel DRC workers", 32]] as const;
const sameResources = (a: Resources, b: Resources): boolean => CPU_FIELDS.every(([key]) => a[key] === b[key]);

interface FlowPanelProps {
  tool: FlowAdapterStatus | null;
  job: Job | null;
  asic: NonNullable<ProjectInfo["descriptor"]["asic"]>;
  busy: boolean;
  onRun: (options?: { toStep?: string }) => void;
  descriptorPath?: string;
  /** Opens what the saved files of a failed build say about the step that stopped it. */
  onOpenEvidence?: (job: string) => void;
  onInspectSteps?: (job: Job, step?: string | null) => void;
  onCancel: () => void;
  onApplyConstraints: (settings: PhysicalSettings) => Promise<void>;
  onOpenOutput: (job: Job, artifact: JobArtifact) => void;
  onOpenNative: (tool: "klayout" | "openroad", path: string) => void;
  onLocateDrc?: (job: Job) => void;
  onRecheck?: (job: Job) => void;
  /** The build that is being checked again now. */
  checking?: string | null;
  onSaveOverrides?: (overrides: Record<string, unknown>) => Promise<void>;
  onSaveResources?: (resources: Resources) => Promise<void>;
  onOpenAllVariables?: () => void;
  waivers?: Waiver[];
}

export function FlowPanel({ tool, job, asic, busy, onRun, descriptorPath, onInspectSteps, onOpenEvidence, onCancel, onApplyConstraints, onOpenOutput, onOpenNative, onLocateDrc, onRecheck, checking, onSaveOverrides, onSaveResources, onOpenAllVariables, waivers }: FlowPanelProps) {
  const savedResources = asic.resources ?? {};
  const [resources, setResources] = useState<Resources>(savedResources);
  useEffect(() => setResources(savedResources), [JSON.stringify(savedResources)]); // not with every new object of the same project: that would take away what is typed
  // The window shows the error of a save that failed and the promise ends well all the same: only the project says what is saved.
  const [sent, setSent] = useState<Resources | null>(null);
  const cpu = useNumberProblems();
  useEffect(() => { if (cpu.reason) setSent(null); }, [cpu.reason]); // a wrong text is a change too, and the form does not hear of it
  const cpuChanged = !sameResources(resources, savedResources);
  const cpuSaved = sent !== null && !cpuChanged && sameResources(sent, savedResources);
  const saveResources = async () => { await onSaveResources?.(resources); setSent(resources); };
  const [stepIds, setStepIds] = useState<string[] | null>(null);
  const [stepError, setStepError] = useState<string | null>(null);
  const [toStep, setToStep] = useState("");
  const loadSteps = () => {
    if (stepIds || !descriptorPath) return;
    void api.librelaneCatalogue(descriptorPath).then((catalogue) => {
      const ids = catalogue.flows.Classic?.steps.map((step) => step.id) ?? [];
      setStepIds(ids); setToStep((current) => current || ids.find((id) => id === "OpenROAD.Floorplan") || ids[0] || "");
    }).catch((reason) => setStepError(reason instanceof Error ? reason.message : String(reason)));
  };
  const running = job?.status === "queued" || job?.status === "running";
  // Re-render every 20 s while a build runs so elapsed times stay current.
  const [, setTick] = useState(0);
  useEffect(() => { if (!running) return; const timer = window.setInterval(() => setTick((value) => value + 1), 20_000); return () => window.clearInterval(timer); }, [running]);
  const cpuReason = running ? "A build is running" : busy ? "Wait until the window is ready" : cpu.reason ?? (cpuChanged ? null : "Nothing is changed");
  const cpuBlocked: DisabledState = cpuReason ? { disabled: true, disabledReason: cpuReason } : {};
  const step = job && running ? currentStep(job.logs, job.id) : null;
  const stages = job?.stages.length ? job.stages : EMPTY_STAGES;
  const metrics = job?.metrics;
  const preview = job?.artifacts.find((artifact) => artifact.mediaType === "image/png");
  const finalGds = job ? buildLayout(job) : undefined;
  // The layout first: it is what the build was for. The rest keeps the order the run recorded.
  const outputs = (job?.artifacts ?? []).filter((artifact) => artifact !== preview && artifact !== finalGds);
  if (finalGds) outputs.unshift(finalGds);
  const [fixedDie, setFixedDie] = useState(Boolean(asic.dieArea));
  const [clockPeriod, setClockPeriod] = useState(asic.clock.periodNs);
  const [die, setDie] = useState<Die>(asic.dieArea ?? [0, 0, 100, 100]);
  const constraints = useNumberProblems();
  const dieAreaKey = asic.dieArea?.join(",") ?? "automatic";

  useEffect(() => {
    setFixedDie(Boolean(asic.dieArea));
    setClockPeriod(asic.clock.periodNs);
    setDie(asic.dieArea ?? [0, 0, 100, 100]);
  }, [asic.clock.periodNs, dieAreaKey]);

  const constraintsChanged = constraints.reason !== null || clockPeriod !== asic.clock.periodNs || (fixedDie ? die.join(",") : "automatic") !== dieAreaKey;
  useUnsaved("ASIC flow settings", constraintsChanged || (onSaveResources !== undefined && (cpuChanged || cpu.reason !== null)), "flow");
  const constraintsProblem = constraints.reason
    ?? (fixedDie && die[2] <= die[0] ? "X max must be larger than X min." : fixedDie && die[3] <= die[1] ? "Y max must be larger than Y min." : null);

  // What stopped a build is the first thing to read, before the settings of the next one.
  const failed = job?.status === "failed";
  const said = job?.errorDetails && <div className="flow-error"><strong>{stoppedBy(job.errorDetails.category)}</strong><span>{job.errorDetails.message}</span>
    {job.errorDetails.category !== "evidence" && onOpenEvidence && <button className="flow-recheck" onClick={() => onOpenEvidence(job.id)} title="Open the report or the log line of the step that stopped">Open evidence</button>}
    {job.errorDetails.category === "evidence" && onRecheck && <button className="flow-recheck" disabled={busy || Boolean(checking)} title="Recompute the acceptance checks that a newer release can prove differently (for example tied-off pads), from this build's own reports. Nothing is rerun; the job log records it." onClick={() => onRecheck(job)}>Re-check acceptance with the current rules</button>}</div>;
  const checks = job?.buildEvidence && <BuildEvidenceList job={job} onInspect={onInspectSteps} onLocate={onLocateDrc} onRecheck={onRecheck} checking={checking} waivers={waivers} />;

  return (
    <aside className="flow-panel">
      <PanelTools info="Flow: LibreLane Classic." infoLabel="About the ASIC flow" infoDocs="asicFlow" />
      <div className={`flow-readiness ${tool?.available ? "ready" : "blocked"}`}>
        <span className="tool-dot" />
        <div><strong>{tool?.available ? "Runtime ready" : "Runtime unavailable"}</strong><p>{tool?.detail ?? "Checking LibreLane and the PDK…"}</p></div>
      </div>
      <div className="flow-target"><span>{tool?.pdk ?? "sky130A"}</span><span>{tool?.scl ?? "sky130_fd_sc_hd"}</span></div>
      {failed && said}
      {failed && checks}
      {onSaveResources && <section className="flow-constraints">
        <div className="flow-section-title"><SlidersHorizontal size={13} /><strong>Build performance · CPU</strong><Explain label="About build performance" docs="buildPerformance">Counts CPUs inside Linux/WSL, not every host core. Budget about 2 GB per DRC worker and 1 GB per timing corner: an estimate, not a limit. More workers can exhaust RAM and slow a run.</Explain></div>
        {CPU_FIELDS.map(([key, label, max]) => <Help key={key} id={`flow.${key}`} fill><label className="flow-clock">
          {label}
          <NumberInput label={label} whole min={1} max={max} optional note={false} placeholder="Default" value={resources[key]} disabled={busy || running} {...cpu.guard}
            onValue={(value) => { setSent(null); setResources(({ [key]: _, ...others }) => value === null ? others : { ...others, [key]: value }); }} />
        </label></Help>)}
        <ProblemLine text={cpu.reason} />
        <p>GPU: unavailable in this flow.</p>
        <Button {...cpuBlocked} onClick={() => void saveResources()}>Save performance settings</Button>
        <small role="status" className={cpuSaved ? "tt-ok" : undefined}>{cpuSaved ? "Saved. Used from the next build on." : "Applies to new runs. Blank fields use defaults."}</small>
      </section>}
      <section className="flow-constraints">
        <div className="flow-section-title"><SlidersHorizontal size={13} /><strong>Physical constraints</strong></div>
        <Help id="flow.clock" fill><label className="flow-clock">Clock period <span><NumberInput label="Clock period" above={0} unit="ns" note={false} value={clockPeriod} onValue={setClockPeriod} disabled={running} {...constraints.guard} /> ns</span></label></Help>
        <Help id="flow.fixedDie" row><label className="flow-sizing"><input type="checkbox" checked={fixedDie} onChange={(event) => setFixedDie(event.target.checked)} disabled={running} /><span><strong>Fixed die area</strong><small>{fixedDie ? "Editable rectangle in micrometres" : "Let LibreLane estimate the floorplan"}</small></span></label></Help>
        {fixedDie && <div className="die-grid">
          {["X min", "Y min", "X max", "Y max"].map((label, index) => <Help key={label} id="flow.coordinate"><label>{label}<NumberInput label={label} {...(index < 2 ? { min: 0 } : { above: 0 })} unit="µm" note={false} value={die[index]} disabled={running} {...constraints.guard}
            onValue={(value) => setDie((current) => current.map((entry, at) => at === index ? value : entry) as Die)} /></label></Help>)}
        </div>}
        <ProblemLine text={constraintsProblem} />
        <button className="apply-constraints" disabled={busy || running || constraintsProblem !== null} title={constraintsProblem ?? undefined} onClick={() => void onApplyConstraints({ clockPeriodNs: clockPeriod, dieArea: fixedDie ? die : null })}>Apply constraints</button>
      </section>
      {descriptorPath && onSaveOverrides && onOpenAllVariables && <KeyParameters descriptorPath={descriptorPath} overrides={(asic as { overrides?: Record<string, unknown> }).overrides ?? {}} disabled={busy || running} onSave={onSaveOverrides} onOpenAll={onOpenAllVariables} />}
      {descriptorPath && <details className="flow-debug" onToggle={(event) => { if ((event.target as HTMLDetailsElement).open) loadSteps(); }}>
        <summary><Bug size={12} /> Debug run (stop after a step)</summary>
        <p>A partial run is never reported as a finished build. <Explain label="About debug runs" docs="asicFlow">Runs the real flow only up to the selected LibreLane step, then keeps every step directory for inspection.</Explain></p>
        {stepError && <p className="runtime-error">{stepError}</p>}
        {stepIds ? <><select aria-label="Stop after step" value={toStep} onChange={(event) => setToStep(event.target.value)}>{stepIds.map((id, index) => <option key={id} value={id}>{String(index + 1).padStart(2, "0")} · {id}</option>)}</select>
          <button disabled={busy || running || !tool?.available || !toStep} onClick={() => onRun({ toStep })}>Build to step</button></> : !stepError && <p className="muted">Reading the installed LibreLane step list…</p>}
      </details>}
      {running && <button className="flow-stop" onClick={onCancel}><Square size={12} /> Stop flow</button>}
      <div className="flow-stages">
        {stages.map((stage) => <div className={`flow-stage ${stage.status}`} key={stage.id}><i /><span>{stage.label}</span><small>{stage.status}{stage.startedAt && stage.status !== "idle" ? ` · ${duration(stage.startedAt, stage.completedAt)}` : ""}</small></div>)}
      </div>
      {job && running && <div className="flow-now" aria-live="polite"><strong>{step ? `Step ${step.number} · ${step.name}` : "Starting…"}</strong><span>running for {duration(job.startedAt ?? job.createdAt, null)}</span></div>}
      {job && !running && job.startedAt && <div className="flow-now done"><span>Took {duration(job.startedAt, job.completedAt)}</span></div>}
      {job && <div className="flow-job"><span className={`job-status ${job.status}`}>{job.stage === "partial" ? "partial run" : job.status}</span><span>{Math.round(job.progress * 100)}%</span><code>{job.id}</code>{onInspectSteps && <button className="inspect-steps" onClick={() => onInspectSteps(job)}><ListTree size={12} /> Inspect steps</button>}</div>}
      {job?.stage === "partial" && <div className="flow-error"><strong>Partial run</strong><span>Stopped after {job.runOptions?.toStep ?? "the requested step"} by request. No final GDS or signoff was produced.</span></div>}
      {!failed && said}
      {preview && job && <figure className="layout-preview"><button onClick={() => finalGds ? onOpenNative("klayout", finalGds.path) : onOpenOutput(job, preview)}><img src={api.browserUrl(api.artifactUrl(job.id, preview.path))} alt="Rendered final ASIC layout" /></button><figcaption><span>{job.buildEvidence?.accepted === false ? "Layout of a build that was not accepted" : "Final routed layout"}</span><button onClick={() => finalGds ? onOpenNative("klayout", finalGds.path) : onOpenOutput(job, preview)}>{finalGds ? "Explore in KLayout" : "Open workspace"} <Maximize2 size={11} /></button></figcaption></figure>}
      {!failed && checks}
      {metrics && <div className="flow-metrics">
        <strong>Final metrics</strong>
        {metrics.wns !== null && <span>WNS <b>{metrics.wns.toFixed(3)} ns</b></span>}
        {metrics.areaUm2 !== null && <span>Area <b>{metrics.areaUm2.toFixed(1)} µm²</b></span>}
        {metrics.cellCount !== null && <span>Cells <b>{metrics.cellCount}</b></span>}
        {metrics.drcCount !== null && <span>DRC <b>{metrics.drcCount}</b></span>}
      </div>}
      {job?.artifacts.length ? <div className="flow-artifacts"><strong>Build outputs</strong>{outputs.map((artifact) => <button key={artifact.path} onClick={() => onOpenOutput(job, artifact)}>{artifact.name}</button>)}</div> : null}
      {job?.logs.length ? <details className="flow-logs"><summary><ChevronDown size={12} /> Technical log</summary><pre>{job.logs.join("\n")}</pre></details> : null}
    </aside>
  );
}

const CHECK_MARK: Record<BuildCheck["status"], string> = {
  passed: "passed", failed: "failed", missing: "missing", review: "review", not_performed: "not performed",
};

const OPEN_FIRST: BuildCheck["status"][] = ["failed", "missing", "review", "passed", "not_performed"];

/** Fail-closed build acceptance: what is required, what passed, what is missing, and where. */
const DRC_CHECKS = new Set(["magic_drc", "klayout_drc", "fill_drc", "illegal_overlap"]);
// Findings at the pad cells: the program can check these again on the real layout, without a build.
const RING_CHECKS = new Set(["magic_drc", "illegal_overlap", "pad_rails"]);

export function BuildEvidenceList({ job, onInspect, onLocate, onRecheck, checking, waivers }: { job: Job; onInspect?: (job: Job, step?: string | null) => void; onLocate?: (job: Job) => void; onRecheck?: (job: Job) => void; checking?: string | null; waivers?: Waiver[] }) {
  const evidence = job.buildEvidence;
  if (!evidence) return null;
  const chip = evidence.checks.some((check) => check.id === "pad_orientation");
  return <section className={`build-evidence ${evidence.accepted ? "accepted" : "blocked"}`} aria-label="Build acceptance">
    <strong>{evidence.scope === "learning"
      ? (evidence.accepted ? "Learning build complete (not for fabrication)" : "Learning build not complete")
      : (evidence.accepted ? "Build accepted" : "Build not accepted")}</strong>
    <small>{evidence.policy}</small>
    <ul>{[...evidence.checks].sort((one, other) => OPEN_FIRST.indexOf(one.status) - OPEN_FIRST.indexOf(other.status)).map((check) => <li key={check.id} className={`evidence-${check.status}`}>
      <span className="evidence-status">{CHECK_MARK[check.status]}</span>
      <span className="evidence-label">{check.label}{check.required ? "" : <em> advisory</em>}</span>
      <span className="evidence-detail">{check.detail}{(() => { const waiver = check.status === "review" ? waivers?.find((item) => item.job === job.id && item.check === check.id) : undefined; return waiver ? <em className="evidence-waived"> Waived by {waiver.author} ({waiver.date}): {waiver.reason}</em> : check.status === "review" ? <em className="evidence-waivable"> Review it, then waive it in the Problems panel if it is acceptable.</em> : null; })()}</span>
      {check.step && onInspect && <button title={`Open ${check.step} in the step inspector`} onClick={() => onInspect(job, check.step)}>{check.step}</button>}
      {onLocate && DRC_CHECKS.has(check.id) && (chip || check.id !== "illegal_overlap") && (check.status === "passed" ? /proven not to be faults/.test(check.detail) : check.status !== "not_performed") && <button title="List the findings with their layer, cells and reason, and open each in KLayout" onClick={() => onLocate(job)}>Show locations</button>}
      {onRecheck && chip && RING_CHECKS.has(check.id) && check.status !== "passed" && check.status !== "not_performed" && <button className="evidence-fix" disabled={Boolean(checking)} title="Checks these findings again on the real layout of this build, with Magic's full rule set, and follows every supply rail. It takes a few minutes; nothing is built again." onClick={() => onRecheck(job)}>{checking === job.id ? CHECKING : "Check the pad ring again"}</button>}
    </li>)}</ul>
    <small>Build acceptance is not foundry or shuttle signoff.</small>
  </section>;
}
