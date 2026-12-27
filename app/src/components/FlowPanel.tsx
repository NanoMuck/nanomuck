import { stopName, stopping } from "../ide/askToStop";
import { TIMING_STEP } from "../ide/nextStep";
import { CHECKING, sizeFix } from "../ide/problemFixes";
import { PanelTools } from "./PanelTools";
import { Bug, ChevronDown, ListTree, Maximize2, SlidersHorizontal, Square, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { failedAlready } from "./EarlyFinding";
import { KeyParameters } from "./KeyParameters";
import { memoryWarning } from "./MemoryWarning";
import { RunOutputs } from "./RunOutputs";
import { buildLayout } from "../ide/buildOutput";
import { missedBy, missedWords } from "../ide/buildWord";
import { fieldOf, leadTo } from "../ide/openSettings";
import { useUnsaved, withSaved } from "../ide/unsaved";
import { stopAfterLabel } from "../ide/pipeline";
import type { BuildCheck, ClockSource, FlowAdapterStatus, FlowStage, Job, JobArtifact, Problem, ProjectInfo, ProjectResult, SlowCase, Waiver } from "../types";
import { Button, NumberInput, ProblemLine, useNumberProblems, type DisabledState } from "../ui";
import { Explain } from "./Prose";
import { Help } from "./FieldHelp";
import { ClockNote } from "./ClockNote";
import { SlowCorner } from "./SlowCorner";
import "./corner-table.css";
import { TimingCheck } from "./TimingCheck";

const EMPTY_STAGES: FlowStage[] = [
  "RTL & lint", "Synthesis", "Floorplan", "Power network", "Placement",
  "Clock tree", "Routing", "Timing analysis", "DRC & LVS", "GDSII",
].map((label) => ({ id: label.toLowerCase().replaceAll(" ", "_"), label, status: "idle", startedAt: null, completedAt: null }));

/** The LibreLane step a running job is in: the highest step directory (runs/<job>/<NN>-<step>/...) since LibreLane last said that
 * it starts one. Not simply the newest: a step also names the directories of the steps before it. The log cuts long names. */
export function currentStep(logs: string[], jobId: string): { number: number; name: string } | null {
  const directory = new RegExp(`runs/${jobId}/(\\d+)-([a-z0-9_-]+)`, "i");
  let found: { number: number; name: string } | null = null;
  for (let index = logs.length - 1; index >= 0; index--) {
    const match = directory.exec(logs[index]);
    if (match && Number(match[1]) > (found?.number ?? 0)) found = { number: Number(match[1]), name: match[2].replace(/-\d+$/, "") };
    const started = found && /Running '([a-z0-9]+)\.([a-z0-9]+)'/i.exec(logs[index]);
    if (!found || !started) continue;
    const whole = `${started[1]}-${started[2]}`.toLowerCase();
    return whole.startsWith(found.name) ? { ...found, name: whole } : found;
  }
  return found;
}

/** What a build in line waits for, as the service says it in the log (jobs/flow_manager.py). */
export function waitsFor(job: Pick<Job, "status" | "logs"> | null): string | null {
  const line = job?.status === "queued" ? job.logs.filter(item => item.startsWith("[nanomuck] Waits ")).at(-1) : undefined;
  return line?.slice("[nanomuck] ".length) ?? null;
}

/** What a build does after the last step of its tool, and since when, as the service says it in the log (flows/base.py). */
export function doingNow(job: Pick<Job, "status" | "logs"> | null): { text: string; since: string } | null {
  for (let index = job?.status === "running" ? job.logs.length - 1 : -1; index >= 0; index--) {
    const found = job!.logs[index].startsWith("[nanomuck] Now: ") && /^\[nanomuck\] Now: (.+) Since (\S+Z)\.$/.exec(job!.logs[index]);
    if (found) return { text: found[1], since: found[2] };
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
/** No size is offered: none fits every circuit. The two far edges stand empty until they are typed. */
const NO_DIE: Die = [0, 0, 0, 0];
export interface PhysicalSettings {
  clockPeriodNs: number;
  /** Left out when the round decides the size: what the project file says stays. */
  dieArea?: Die | null;
}

type Resources = NonNullable<NonNullable<ProjectInfo["descriptor"]["asic"]>["resources"]>;
/** The settings with their names on the screen and the largest number the project file takes. */
const CPU_FIELDS = [["threads", "Build thread limit", 256], ["staWorkers", "Parallel timing corners", 32], ["klayoutWorkers", "Parallel DRC workers", 32]] as const;
const sameResources = (a: Resources, b: Resources): boolean => CPU_FIELDS.every(([key]) => a[key] === b[key]);

interface FlowPanelProps {
  tool: FlowAdapterStatus | null;
  /** The question about the build tools had no answer, and nobody asks at this moment. */ unchecked?: boolean;
  job: Job | null;
  asic: NonNullable<ProjectInfo["descriptor"]["asic"]>;
  busy: boolean;
  onRun: (options?: { toStep?: string }) => void;
  descriptorPath?: string;
  /** The round the chip is made in; its slot or tile decides the size. */
  target?: { [key: string]: unknown };
  /** Opens what the saved files of a failed build say about the step that stopped it. */
  onOpenEvidence?: (job: string) => void;
  onInspectSteps?: (job: Job, step?: string | null) => void;
  onCancel: () => void;
  /** Starts a build that waits in line beside the one that runs. */ onStartNow?: (jobId: string) => void;
  /** False, here and for the two below: not saved, and the window has said why. */
  onApplyConstraints: (settings: PhysicalSettings) => Promise<boolean | void>;
  onOpenOutput: (job: Job, artifact: JobArtifact) => void;
  onOpenNative: (tool: "klayout" | "openroad", path: string) => void;
  onLocateDrc?: (job: Job) => void;
  onRecheck?: (job: Job) => void;
  /** The build that is being checked again now. */
  checking?: string | null;
  onSaveOverrides?: (overrides: Record<string, unknown>) => Promise<boolean | void>;
  onSaveResources?: (resources: Resources) => Promise<boolean | void>;
  onOpenAllVariables?: () => void;
  /** The setting that a finding in Problems is about. */ focusParameter?: string | null; onParameterShown?: () => void;
  waivers?: Waiver[];
  /** The rows of Problems: they know what the running build has failed already. */ problems?: readonly Problem[];
  /** The times before the layout (the line of the overview), what starts such a check and what shows its paths. */
  timingCheck?: ProjectResult | null; onCheckTiming?: () => void; onShowTimes?: () => void; timingFix?: { label: string; title: string; onPress: () => void } | null;
  /** An accepted chip that is slower than its clock in one case, and where the clock of the next build is written. */
  slow?: SlowCase | null; clock?: ClockSource | null; /** Changes the period of the clock wherever it is written. */ onClock?: (periodNs: number) => void;
  onOpenSettings?: (section: "asic", field?: string) => void; onOpenSource?: (file: string, line: number) => void;
  /** Opens Chip & pads, for a build that the plan or the size of the chip has stopped. */ onOpenChip?: () => void;
}

export function FlowPanel({ tool, unchecked, job, asic, busy, onRun, descriptorPath, target, onInspectSteps, onOpenEvidence, onCancel, onStartNow, onApplyConstraints, onOpenOutput, onOpenNative, onLocateDrc, onRecheck, checking, onSaveOverrides, onSaveResources, onOpenAllVariables, focusParameter, onParameterShown, waivers, timingCheck, onCheckTiming, onShowTimes, timingFix, slow, clock, onClock, onOpenSettings, onOpenSource, onOpenChip, problems = [] }: FlowPanelProps) {
  const savedResources = asic.resources ?? {};
  const [resources, setResources] = useState<Resources>(savedResources);
  const projectResources = useRef(savedResources);
  useEffect(() => { const before = projectResources.current; projectResources.current = savedResources; setResources(typed => withSaved(typed, before, savedResources)); }, [JSON.stringify(savedResources)]);
  // The window shows the error of a save that failed and the promise ends well all the same: only the project says what is saved.
  const [sent, setSent] = useState<Resources | null>(null);
  const cpu = useNumberProblems();
  useEffect(() => { if (cpu.reason) setSent(null); }, [cpu.reason]); // a wrong text is a change too, and the form does not hear of it
  const cpuChanged = !sameResources(resources, savedResources);
  const cpuSaved = sent !== null && !cpuChanged && sameResources(sent, savedResources);
  const saveResources = async () => { const saved = await onSaveResources?.(resources); setSent(resources); return saved; };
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
  const memory = memoryWarning(job);
  const waits = waitsFor(job), now = doingNow(job);
  const ends = stopping(job);
  const already = failedAlready(problems, job);
  // The step of the timing analysis has ended, which the log calls a success. Its result is not one.
  const stages = (job?.stages.length ? job.stages : EMPTY_STAGES).map(stage => already && stage.id === "sta" ? { ...stage, status: "failed" as const } : stage);
  const metrics = job?.metrics, cut = job?.status === "cancelled";
  /** The card of the timing check says what came out of it. */
  const timed = job?.runOptions?.toStep === TIMING_STEP;
  const preview = job?.artifacts.find((artifact) => artifact.mediaType === "image/png");
  const finalGds = job ? buildLayout(job) : undefined;
  // The layout first: it is what the build was for. The rest keeps the order the run recorded.
  const outputs = (job?.artifacts ?? []).filter((artifact) => artifact !== preview && artifact !== finalGds);
  if (finalGds) outputs.unshift(finalGds);
  // With a wafer.space slot or a Tiny Tapeout tile the round decides the size. Numbers in the file stay there, and no build reads them.
  const slot = typeof target?.slot === "string" ? target.slot : null, tile = typeof target?.tiles === "string" ? target.tiles : null;
  const sized = target ? slot ? `The slot ${slot} decides the size` : `${tile ? `The tile ${tile}` : "The round"} decides the size` : null;
  const [slotSize, setSlotSize] = useState<{ slot: string; text: string } | null>(null);
  useEffect(() => {
    if (!slot || !descriptorPath) return;
    let wanted = true;
    const read = async () => {
      const found = (await api.waferSpaceStatus(descriptorPath)).slots.find(item => item.name === slot);
      if (wanted && found) setSlotSize({ slot, text: `${((found.dieArea[2] - found.dieArea[0]) / 1000).toFixed(2)} × ${((found.dieArea[3] - found.dieArea[1]) / 1000).toFixed(2)} mm` });
    };
    void read().catch(() => undefined); // without an answer the slot's name alone stands there
    return () => { wanted = false; };
  }, [slot, descriptorPath]);
  const [dieTicked, setFixedDie] = useState(Boolean(asic.dieArea));
  const fixedDie = dieTicked && !sized;
  const [clockPeriod, setClockPeriod] = useState(asic.clock.periodNs);
  const [die, setDie] = useState<Die>(asic.dieArea ?? NO_DIE);
  const clockText = useNumberProblems(), dieText = useNumberProblems();
  const dieAreaKey = asic.dieArea?.join(",") ?? "automatic";

  /** What this form is saving. The project then holds it, and what was typed meanwhile is newer. */
  const sentClock = useRef<number | null>(null), sentDie = useRef<string | null>(null);
  // Each for itself: a clock from somewhere else does not take away the size that is typed, nor the size the clock.
  useEffect(() => { const own = sentClock.current === asic.clock.periodNs; sentClock.current = null; if (!own) setClockPeriod(asic.clock.periodNs); }, [asic.clock.periodNs]);
  useEffect(() => { const own = sentDie.current === dieAreaKey; sentDie.current = null; if (!own) { setFixedDie(Boolean(asic.dieArea)); setDie(asic.dieArea ?? NO_DIE); } }, [dieAreaKey]);

  const dieProblem = dieText.reason ?? (fixedDie && die[2] <= die[0] ? "X max must be larger than X min." : fixedDie && die[3] <= die[1] ? "Y max must be larger than Y min." : null);
  const constraintsProblem = clockText.reason ?? dieProblem;
  const page = useRef<HTMLElement>(null), wait = running ? "A build is running" : null, clockChanged = clockPeriod !== asic.clock.periodNs, dieHere = fixedDie ? die.join(",") : "automatic", dieChanged = !sized && dieHere !== dieAreaKey;
  const applyConstraints = async () => {
    sentClock.current = clockPeriod; sentDie.current = sized ? null : dieHere;
    const saved = await onApplyConstraints({ clockPeriodNs: clockPeriod, ...(sized ? {} : { dieArea: fixedDie ? die : null }) });
    if (saved === false) sentClock.current = sentDie.current = null;
    return saved;
  };
  const dieWords = (area: Die | null | undefined) => area ? `${area.join(", ")} µm` : "off", cpuWords = (value: number | undefined) => value ?? "the default";
  // While a field of the size is wrong the form has no size that anybody typed: only the mistake is said.
  const dieLine = dieProblem ? clockText.reason && dieProblem : dieChanged && `Fixed die area: ${dieWords(fixedDie ? die : null)} instead of ${dieWords(asic.dieArea)}`;
  useUnsaved("ASIC flow settings", clockText.reason !== null || dieText.reason !== null || clockChanged || dieChanged, "flow", {
    changes: [...(clockChanged ? [`Clock period: ${clockPeriod} ns instead of ${asic.clock.periodNs} ns`] : []), ...(dieLine ? [dieLine] : [])],
    mistake: constraintsProblem, wait, asks: true /* the timing file can set the clock, too */, apply: applyConstraints, show: () => leadTo(fieldOf(page.current, constraintsProblem)) });
  useUnsaved("ASIC flow settings", onSaveResources !== undefined && (cpuChanged || cpu.reason !== null), "flow", {
    changes: CPU_FIELDS.filter(([key]) => resources[key] !== savedResources[key]).map(([key, label]) => `${label}: ${cpuWords(resources[key])} instead of ${cpuWords(savedResources[key])}`),
    mistake: cpu.reason, wait, block: true, apply: saveResources, show: () => leadTo(fieldOf(page.current, cpu.reason)) });

  // What stopped a build is the first thing to read, before the settings of the next one.
  const failed = job?.status === "failed";
  const recheckWaits = checking ? "The check is running." : busy ? "Wait until the window is ready." : null, recheckBlocked: DisabledState = recheckWaits ? { disabled: true, disabledReason: recheckWaits } : {};
  const room = job?.errorDetails?.action === "settings.asic" && onOpenSettings ? sizeFix(job.errorDetails.hint) : null;
  const said = job?.errorDetails && <div className="flow-error"><strong>{stoppedBy(job.errorDetails.category)}</strong><span>{job.errorDetails.message}</span>{job.errorDetails.hint && <span>{job.errorDetails.hint}</span>}
    {room && <Button size={28} variant="secondary" onClick={() => onOpenSettings!("asic", room.field)} title={room.title}>{room.label}</Button>}
    {job.errorDetails.action === "tools.chip" && onOpenChip && <Button size={28} variant="secondary" onClick={onOpenChip} title="Opens the pads and the size of the chip. Change them there, press Save chip plan and build again.">Open Chip & pads</Button>}
    {job.errorDetails.category !== "evidence" && onOpenEvidence && <Button size={28} variant="secondary" onClick={() => onOpenEvidence(job.id)} title="Open the report or the log line of the step that stopped">Open evidence</Button>}
    {job.errorDetails.category === "evidence" && onRecheck && <Button size={28} variant="secondary" {...recheckBlocked} title="Recompute the acceptance checks that a newer release can prove differently (for example tied-off pads), from this build's own reports. Nothing is rerun; the job log records it." onClick={() => onRecheck(job)}>Check again</Button>}</div>;
  const checks = job?.buildEvidence && <BuildEvidenceList job={job} onInspect={onInspectSteps} onLocate={onLocateDrc} onRecheck={onRecheck} checking={checking} waivers={waivers} onShowTimes={onShowTimes} />;

  return (
    <aside className="flow-panel" ref={page}>
      <PanelTools info="Flow: LibreLane Classic." infoLabel="About the ASIC flow" infoDocs="asicFlow" />
      <div className={`flow-readiness ${tool?.available ? "ready" : tool || unchecked ? "blocked" : "checking"}`}>
        <span className="tool-dot" />
        <div><strong>{tool?.available ? "Runtime ready" : tool?.state === "no_answer" ? "No answer from Linux" : tool ? "Runtime unavailable" : unchecked ? "Runtime not checked" : "Checking the runtime…"}</strong><p>{tool?.detail ?? (unchecked ? "The question had no answer." : "Looking for LibreLane and the PDK.")}</p></div>
      </div>
      <div className="flow-target"><span>{tool?.pdk ?? "sky130A"}</span><span>{tool?.scl ?? "sky130_fd_sc_hd"}</span></div>
      {failed && said}
      {job?.remarks?.map(({ text }) => <p key={text} className="flow-debug">{text}</p>)}
      {failed && checks}
      {slow && !running && <SlowCorner slow={slow} onClock={onClock} onSettings={onOpenSettings} onSource={onOpenSource} onShowPath={onShowTimes} />}
      {onCheckTiming && <TimingCheck check={timingCheck} onRun={onCheckTiming} onShow={onShowTimes} fix={timingFix}
        blocked={running ? "A build is running." : busy ? "Wait until the window is ready." : tool && !tool.available ? "The build tools are not ready." : null} />}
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
        <Help id="flow.clock" fill><label className="flow-clock">Clock period <span><NumberInput label="Clock period" above={0} unit="ns" clock note={false} value={clockPeriod} onValue={setClockPeriod} disabled={running} {...clockText.guard} /> ns</span></label></Help>
        <ClockNote kit={asic.pdk} ns={clockText.reason ? null : clockPeriod} clock={clock} sdc={clock ? undefined : asic.sdc} />
        {sized && <p className="flow-sized">{sized}{slotSize && slotSize.slot === slot ? `: ${slotSize.text}` : ""}.</p>}
        {!sized && <Help id="flow.fixedDie" row><label className="flow-sizing"><input type="checkbox" checked={fixedDie} onChange={(event) => setFixedDie(event.target.checked)} disabled={running} /><span><strong>Fixed die area</strong><small>{fixedDie ? "Editable rectangle in micrometres" : "The build chooses the size from your circuit"}</small></span></label></Help>}
        {fixedDie && <div className="die-grid">
          {["X min", "Y min", "X max", "Y max"].map((label, index) => <Help key={label} id="flow.coordinate"><label>{label}<NumberInput label={label} {...(index < 2 ? { min: 0 } : { above: 0 })} unit="µm" note={false} value={index > 1 && !die[index] ? null : die[index]} disabled={running} {...dieText.guard}
            onValue={(value) => setDie((current) => current.map((entry, at) => at === index ? value : entry) as Die)} /></label></Help>)}
        </div>}
        <ProblemLine text={constraintsProblem} />
        <button className="apply-constraints" disabled={busy || running || constraintsProblem !== null} title={constraintsProblem ?? undefined} onClick={() => void applyConstraints()}>Apply constraints</button>
      </section>
      {descriptorPath && onSaveOverrides && onOpenAllVariables && <KeyParameters descriptorPath={descriptorPath} overrides={(asic as { overrides?: Record<string, unknown> }).overrides ?? {}} disabled={busy || running} running={running} focus={focusParameter} onFocused={onParameterShown} onSave={onSaveOverrides} onOpenAll={onOpenAllVariables} />}
      {descriptorPath && <details className="flow-debug" onToggle={(event) => { if ((event.target as HTMLDetailsElement).open) loadSteps(); }}>
        <summary><Bug size={12} /> Debug run (stop after a step)</summary>
        <p>A partial run is never reported as a finished build. <Explain label="About debug runs" docs="asicFlow">Runs the real flow only up to the selected LibreLane step, then keeps every step directory for inspection.</Explain></p>
        {stepError && <p className="runtime-error">{stepError}</p>}
        {stepIds ? <><select aria-label="Stop after step" value={toStep} onChange={(event) => setToStep(event.target.value)}>{stepIds.map((id, index) => <option key={id} value={id}>{String(index + 1).padStart(2, "0")} · {id}</option>)}</select>
          <button disabled={busy || running || !tool?.available || !toStep} onClick={() => onRun({ toStep })}>Build to step</button></> : !stepError && <p className="muted">Reading the installed LibreLane step list…</p>}
      </details>}
      {already && <div className="flow-error"><strong>{running ? "This build cannot pass any more" : "This build could not have passed"}</strong><span>{already}</span></div>}
      {memory && <div className="flow-error"><strong>Memory is {memory.state}</strong><span>{memory.build && `The build of ${memory.build} runs. `}{memory.text}</span></div>}
      {job && waits && <><div className="flow-now" aria-live="polite"><strong>Waits in line</strong><span>{waits}</span></div>
        {onStartNow && <><button className="flow-run" title="Starts this build beside the one that runs" onClick={() => onStartNow(job.id)}>Start now</button>
          <p className="muted">Two builds at once can need more memory than Linux has. Then both get slow.</p></>}</>}
      {running && <button className="flow-stop" title={job ? `Stop the ${stopName(job)}` : undefined} disabled={ends !== null} onClick={onCancel}><Square size={12} /> {ends ? "Stopping…" : waits ? "Take it out of the line" : "Stop"}</button>}
      <div className="flow-stages">
        {stages.map((stage) => <div className={`flow-stage ${stage.status}`} key={stage.id}><i /><span>{stage.label}</span><small>{stage.status}{stage.startedAt && stage.status !== "idle" ? ` · ${duration(stage.startedAt, stage.completedAt)}` : ""}</small></div>)}
      </div>
      {ends && <div className="flow-now" aria-live="polite"><strong>Stopping</strong><span>{ends}</span></div>}
      {now && !ends && <div className="flow-now" aria-live="polite"><strong>Now: {now.text}</strong><span>for {duration(now.since, null)}</span></div>}
      {job && running && !waits && !ends && <div className="flow-now" aria-live="polite"><strong>{now ? "Last checks" : step ? `Step ${step.number} · ${step.name}` : "Starting…"}</strong><span>running for {duration(job.startedAt ?? job.createdAt, null)}</span></div>}
      {job && !running && job.startedAt && <div className="flow-now done"><span>Took {duration(job.startedAt, job.completedAt)}</span></div>}
      {job && <div className="flow-job"><span className={`job-status ${job.status}`}>{job.stage === "partial" ? timed ? "timing check" : "partial run" : job.status}</span><span>{Math.round(job.progress * 100)}%</span><code>{job.id}</code>{onInspectSteps && <button className="inspect-steps" onClick={() => onInspectSteps(job)}><ListTree size={12} /> Inspect steps</button>}</div>}
      {job?.stage === "partial" && !timed && <div className="flow-error"><strong>Only a part was built</strong><span>It stopped after {job.runOptions?.toStep ? stopAfterLabel(job.runOptions.toStep) : "the step you chose"}, as you asked. There is no layout and no signoff: a chip needs a whole build.</span></div>}
      {!failed && said}
      {preview && job && <figure className="layout-preview"><button onClick={() => finalGds ? onOpenNative("klayout", finalGds.path) : onOpenOutput(job, preview)}><img src={api.browserUrl(api.artifactUrl(job.id, preview.path))} alt="Rendered final ASIC layout" /></button><figcaption><span>{cut ? "Layout of a stopped build, not checked" : job.buildEvidence?.accepted === false ? "Layout of a build that was not accepted" : "Final routed layout"}</span><button onClick={() => finalGds ? onOpenNative("klayout", finalGds.path) : onOpenOutput(job, preview)}>{finalGds ? "Explore in KLayout" : "Open workspace"} <Maximize2 size={11} /></button></figcaption></figure>}
      {!failed && checks}
      {metrics && <div className="flow-metrics">
        <strong>{cut ? "Numbers of a stopped build, not checked" : "Final metrics"}</strong>
        {metrics.wns !== null && <span>WNS <b>{metrics.wns.toFixed(3)} ns</b></span>}
        {metrics.areaUm2 !== null && <span>Area <b>{metrics.areaUm2.toFixed(1)} µm²</b></span>}
        {metrics.cellCount !== null && <span>Cells <b>{metrics.cellCount}</b></span>}
        {metrics.drcCount !== null && <span>DRC <b>{metrics.drcCount}</b></span>}
      </div>}
      {job?.artifacts.length ? <div className="flow-artifacts"><strong>Build outputs</strong><RunOutputs key={job.id} job={job} artifacts={outputs} onOpen={(artifact) => onOpenOutput(job, artifact)} /></div> : null}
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
/** How the service begins the detail of a check that Stop cut off (NOT_ENDED in adapters/librelane.py): only such a check can be done later. */
const CUT_OFF = "The build was stopped before this check had ended.";

export function BuildEvidenceList({ job, onInspect, onLocate, onRecheck, checking, waivers, onShowTimes }: { /** Opens the timing page, which has every case in one table. */ onShowTimes?: () => void; job: Job; onInspect?: (job: Job, step?: string | null) => void; onLocate?: (job: Job) => void; onRecheck?: (job: Job) => void; checking?: string | null; waivers?: Waiver[] }) {
  const evidence = job.buildEvidence;
  if (!evidence) return null;
  const chip = evidence.checks.some((check) => check.id === "pad_orientation"), missed = missedBy(job);
  return <section className={`build-evidence ${missed ? "completed" : evidence.accepted ? "accepted" : "blocked"}`} aria-label="Build acceptance">
    <strong>{evidence.scope === "learning"
      ? (evidence.accepted ? "Learning build complete (not for fabrication)" : "Learning build not complete")
      : missed ? "Build completed" : (evidence.accepted ? "Build accepted" : "Build not accepted")}</strong>
    {missed && <p>Enforced checks passed. Missed in cases that are only analysed: {missedWords(missed)}.</p>}
    {onShowTimes && evidence.checks.some(check => check.id === "setup" && check.status !== "not_performed") && <button className="evidence-table" title="Opens the timing page: setup, hold, slew and capacitance of every case, and which of them can make a build fail" onClick={onShowTimes}>All cases in one table</button>}
    <small>{evidence.policy}</small>
    <ul>{[...evidence.checks].sort((one, other) => OPEN_FIRST.indexOf(one.status) - OPEN_FIRST.indexOf(other.status)).map((check) => <li key={check.id} className={`evidence-${check.status}`}>
      <span className="evidence-status">{CHECK_MARK[check.status]}</span>
      <span className="evidence-label">{check.label}{check.required ? "" : <em> advisory</em>}</span>
      <span className="evidence-detail">{check.detail}{(() => { const waiver = check.status === "review" || check.status === "not_performed" ? waivers?.find((item) => item.job === job.id && item.check === check.id) : undefined; return waiver ? <em className="evidence-waived"> Accepted by {waiver.author} ({waiver.date}): {waiver.reason}</em> : check.status === "review" ? <em className="evidence-waivable"> Review it, then waive it in the Problems panel if it is acceptable.</em> : null; })()}</span>
      {check.step && onInspect && <button title={`Open ${check.step} in the step inspector`} onClick={() => onInspect(job, check.step)}>{check.step}</button>}
      {onLocate && DRC_CHECKS.has(check.id) && (chip || check.id !== "illegal_overlap") && (check.status === "passed" ? /proven not to be faults/.test(check.detail) : check.status !== "not_performed") && <button title="List the findings with their layer, cells and reason, and open each in KLayout" onClick={() => onLocate(job)}>Show locations</button>}
      {onRecheck && chip && RING_CHECKS.has(check.id) && check.status !== "passed" && (check.status !== "not_performed" || check.detail.startsWith(CUT_OFF)) && <button className="evidence-fix" disabled={Boolean(checking)} title="Checks these findings again on the real layout of this build, with Magic's full rule set, and follows every supply rail. It takes a few minutes; nothing is built again." onClick={() => onRecheck(job)}>{checking === job.id ? CHECKING : "Check the pad ring again"}</button>}
    </li>)}</ul>
    <small>Build acceptance is not foundry or shuttle signoff.</small>
  </section>;
}
