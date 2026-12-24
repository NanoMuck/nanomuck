import { When } from "./When";
import { PanelTools } from "./PanelTools";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import { api } from "../api/client";
import { built, missedBy, missedWords } from "../ide/buildWord";
import { whenTitle } from "../ide/dates";
import { notStarted } from "../ide/startQuestion";
import { plural } from "../ide/diagnostics";
import { askToStop } from "../ide/askToStop";
import { endingOf, errorOf, resultWord, verdictOfResult } from "../ide/resultWords";
import { runChip } from "../ide/runChip";
import { checkCardShown, useCheckWish } from "../ide/checkWish";
import { CHECK_NAMES, runChoices, runName, shortRunName } from "../ide/runName";
import type { Job, JobArtifact, ProjectInfo, ProjectResult } from "../types";
import "./engineering-panels.css";
import { Chip, Modal } from "../ui";
import { CheckFindings } from "./CheckFindings";
import { ProofReport } from "./ProofReport";
import { Help } from "./FieldHelp";
import { TimingCheck } from "./TimingCheck";
import { TimingPaths, type Timing } from "./TimingPaths";
import { RunOutputs } from "./RunOutputs";

type Signoff = Awaited<ReturnType<typeof api.signoff>>;
type Submission = Awaited<ReturnType<typeof api.prepareSubmission>>;
export type CharacterizationTab = "digital" | "analog" | "signoff" | "runs";
export type SettingsSection = "design" | "digitalVerification" | "characterization" | "monteCarlo" | "signoff" | "asic";
type RunKind = "cace" | "mc" | "signoff" | "lint" | "formal" | "equivalence" | "cdc" | "constraints";

const TABS: { id: CharacterizationTab; label: string }[] = [
  { id: "digital", label: "Digital checks" }, { id: "analog", label: "Analog characterization" },
  { id: "signoff", label: "Signoff & handoff" }, { id: "runs", label: "Runs" },
];
const ACTIVE = new Set(["queued", "running"]);

/** What a check's run needs from the runtime, each asked as the daemon's own adapter probes it. The digital and
 * ngspice questions are scoped to the project, so they agree with the Overview's "The simulator is not ready". */
type ToolKind = "digital" | "yosys" | "ngspice" | "cace" | "runtime";
const TOOLS: Record<ToolKind, { notReady: string; probe: (descriptorPath: string) => Promise<boolean> }> = {
  digital: { notReady: "The digital tools are not ready.", probe: path => api.verilatorStatus(path).then(tool => tool.available) },
  yosys: { notReady: "Yosys is not ready.", probe: path => api.yosysStatus(path).then(tool => tool.available) },
  ngspice: { notReady: "ngspice is not ready.", probe: path => api.ngspiceStatus(path).then(tool => tool.available) },
  cace: { notReady: "CACE is not ready.", probe: () => api.caceStatus().then(tool => tool.available) },
  runtime: { notReady: "The runtime is not ready.", probe: () => api.health().then(health => health.runtime.status === "available") },
};

/** The row of the overview that a card belongs to; the digital checks share one, with a part for each. */
const RESULT_KIND: Partial<Record<string, string>> = { lint: "rtl_lint", cace: "characterization", mc: "monte_carlo", signoff: "tapeout_signoff",
  formal: "digital_verification", equivalence: "digital_verification", cdc: "digital_verification", constraints: "digital_verification" };

/** Which saved job a check produced: digital checks share one kind and differ by id prefix. */
export function runOf(kind: RunKind, job: Job): boolean {
  if (kind === "lint") return job.kind === "rtl_lint";
  if (kind === "cace") return job.kind === "characterization";
  if (kind === "mc") return job.kind === "monte_carlo";
  if (kind === "signoff") return job.kind === "tapeout_signoff";
  return job.kind === "digital_verification" && job.id.startsWith(`${kind}-`);
}

interface CheckCard {
  id: RunKind | "timing" | "review" | "tinytapeout";
  tab: CharacterizationTab;
  title: string;
  what: string;
  limits: string;
  /** Unmet prerequisite: what is missing and which settings section configures it. */
  needs?: { label: string; section: SettingsSection };
  /** The tool the run needs; absent for a check that only reads files and records. */
  tool?: ToolKind;
  action: string;
  run: () => void;
}

/** What a build's checks say, in one sentence; null for a run that recorded none. */
function buildVerdict(job: Job): string | null {
  const { buildEvidence } = job, missed = missedBy(job);
  if (!buildEvidence) return null;
  const open = buildEvidence.checks.filter(check => check.required && (check.status === "failed" || check.status === "missing")).map(check => check.label);
  if (open.length) return `Not passed yet: ${open.slice(0, 4).join(", ")}${open.length > 4 ? ` and ${open.length - 4} more` : ""}.`;
  if (missed) return `Build completed. Enforced checks passed. Missed in cases that are only analysed: ${missedWords(missed)}. This is not the decision of a foundry or shuttle.`;
  return buildEvidence.accepted ? "Every required check passed. This is not the decision of a foundry or shuttle." : "The build was not accepted.";
}
/** The main numbers of a build, as the ASIC flow panel writes them. */
function buildNumbers({ metrics }: Job): string {
  if (!metrics) return "";
  const { wns, areaUm2, cellCount, drcCount } = metrics;
  return [wns != null && `WNS ${wns.toFixed(3)} ns`, areaUm2 != null && `Area ${areaUm2.toFixed(1)} µm²`, cellCount != null && `Cells ${cellCount}`, drcCount != null && `DRC ${drcCount}`].filter(Boolean).join(" · ");
}

const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);

/** Verification, characterization and signoff evidence as one workbench: each check says what
 * it proves, what it does not, what it needs first, and links to its last saved run. Completed
 * runs are tool results to inspect, not passes; nothing here waives a finding. */
export function CharacterizationPanel({ project, beforeRun, onOutput, onClose, onSource, onNative, onTimingNative,
  embedded, onSettings, onClock, onResults, initialTab, results = [], timingCheck, timingBlocked, onCheckTiming, timingFix }: {
  /** What the overview says of the current run of each check: the word on a card is the same as there. */
  results?: readonly ProjectResult[];
  project: ProjectInfo; beforeRun: () => Promise<void>;
  onOutput: (job: Job, artifact: JobArtifact) => void; onClose?: () => void;
  onSource: (path: string, line: number) => void; onNative: (path: string) => void;
  onTimingNative: (path: string, pin: string, nets?: string[]) => void;
  /** Inline (docked tile) instead of a modal; never closes itself after navigating. */
  embedded?: boolean;
  /** Open Project settings at the section a missing prerequisite lives in. */
  onSettings?: (section: SettingsSection, field?: string) => void;
  /** Changes the period of the clock wherever it is written. */
  onClock?: (periodNs: number) => void;
  /** Show a run's recorded outputs (Results library). */
  onResults?: (jobId: string) => void;
  initialTab?: CharacterizationTab;
  /** The line "Timing before layout" of the overview, why such a check cannot start now, and what starts it. */
  timingCheck?: ProjectResult | null; timingBlocked?: string | null; onCheckTiming?: () => void; timingFix?: { label: string; title: string; onPress: () => void } | null;
}) {
  const descriptor = project.descriptor;
  const [tab, setTab] = useState<CharacterizationTab>(initialTab ?? (descriptor.design ? "digital" : "analog"));
  const [job, setJob] = useState<Job | null>(null);
  const [history, setHistory] = useState<Job[]>([]);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyRead, setHistoryRead] = useState<string | null>(null);
  /** Tool answers by project and tool: absent while asked, "unknown" when the question itself failed. */
  const [ready, setReady] = useState<Record<string, boolean | "unknown">>({});
  const [recheck, setRecheck] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [signoff, setSignoff] = useState<Signoff | null>(null);
  const [timing, setTiming] = useState<Timing | null>(null);
  const [submission, setSubmission] = useState<Submission | null>(null);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const loadHistory = () => {
    let disposed = false;
    setHistoryError(null);
    void api.listJobs(project.root).then(jobs => { if (disposed) return; setHistory(jobs.filter(saved => saved.projectRoot === project.root)); setHistoryRead(project.root); })
      .catch(reason => { if (!disposed) setHistoryError(message(reason)); });
    return () => { disposed = true; };
  };
  // Also on a tab change and on request: a build started elsewhere must not leave "Needs a build" behind.
  useEffect(loadHistory, [project.root, job?.id, job?.status, tab, recheck]);
  // Follow the selected run while it is active. Any answer (result or error) that arrives after
  // the selection changed, the run left its active state or the panel closed is dropped.
  useEffect(() => {
    if (!job || !ACTIVE.has(job.status)) return;
    const id = job.id;
    let live = true;
    const timer = window.setInterval(() => void api.getJob(id)
      .then(next => { if (live) setJob(current => current?.id === id ? next : current); })
      .catch(reason => { if (live) setError(message(reason)); }), 1200);
    return () => { live = false; window.clearInterval(timer); };
  }, [job?.id, job?.status]);

  const active = Boolean(busy) || Boolean(job && ACTIVE.has(job.status));
  const leave = () => { if (!embedded) onClose?.(); };
  const guard = async (label: string, work: () => Promise<void>) => {
    setBusy(label); setError(null);
    try { await work(); } catch (reason) { if (!notStarted(reason)) setError(message(reason)); } finally { setBusy(null); }
  };
  const start = (kind: RunKind) => guard(kind, async () => {
    setSignoff(null);
    await beforeRun();
    const started = ["formal", "equivalence", "cdc", "constraints"].includes(kind)
      ? await api.startDigitalCheck(project.descriptorPath, kind as "formal" | "equivalence" | "cdc" | "constraints")
      : await (kind === "lint" ? api.startRtlLint(project.descriptorPath) : kind === "cace" ? api.startCace(project.descriptorPath)
        : kind === "mc" ? api.startMonteCarlo(project.descriptorPath) : api.startSignoff(project.descriptorPath));
    setJob(started); setTab("runs");
  });

  const design = Boolean(descriptor.design);
  const cards: CheckCard[] = [
    { id: "lint", tab: "digital", title: "RTL lint", what: "Finds suspicious code: width mismatches, unused signals, latches.",
      limits: "Warnings still need review; a clean lint is not a functional check.", tool: "digital", action: "Run lint",
      needs: design ? undefined : { label: "RTL sources (design)", section: "design" }, run: () => void start("lint") },
    { id: "formal", tab: "digital", title: CHECK_NAMES.formal, what: "Proves the properties you wrote, within the reported bound or induction.",
      limits: "Does not prove rules you never wrote.", tool: "yosys", action: "Run formal checks",
      needs: descriptor.digitalVerification?.formal ? undefined : { label: "formal properties (digitalVerification.formal)", section: "digitalVerification" }, run: () => void start("formal") },
    { id: "equivalence", tab: "digital", title: CHECK_NAMES.equivalence, what: "Compares your design with a reference, including supported mapped gates.",
      limits: "Checks function, not silicon timing.", tool: "yosys", action: "Run equivalence",
      needs: descriptor.digitalVerification?.equivalence ? undefined : { label: "a reference design (digitalVerification.equivalence)", section: "digitalVerification" }, run: () => void start("equivalence") },
    { id: "cdc", tab: "digital", title: CHECK_NAMES.cdc, what: "Finds signals, memories and resets that cross from one clock to another.",
      limits: "Structural only: not CDC signoff; metastability and protocol safety still need evidence.", tool: "yosys", action: "Run review",
      needs: design ? undefined : { label: "RTL sources (design)", section: "design" }, run: () => void start("cdc") },
    { id: "constraints", tab: "digital", title: CHECK_NAMES.constraints, what: "Drafts timing constraints from the ports and clock you configured.",
      limits: "Never invents I/O budgets or false paths: review before using.", tool: "yosys", action: "Draft constraints",
      needs: design ? undefined : { label: "RTL sources (design)", section: "design" }, run: () => void start("constraints") },
    { id: "timing", tab: "digital", title: "Timing paths", what: "Names the slowest and the fastest path of the last build.",
      limits: "Reads existing reports; runs no analysis. Needs a finished ASIC build.", action: "Explore timing paths",
      needs: design ? undefined : { label: "RTL sources (design)", section: "design" },
      run: () => void guard("timing", async () => { await beforeRun(); setTiming(await api.timingPaths(project.descriptorPath)); setRecheck(count => count + 1); }) },
    { id: "cace", tab: "analog", title: "CACE characterization", what: "Runs the parameters of your CACE datasheet across their conditions.",
      limits: "Results are simulations of the models and conditions you configured.", tool: "cace", action: "Run CACE",
      needs: descriptor.characterization ? undefined : { label: "a CACE datasheet (characterization)", section: "characterization" }, run: () => void start("cace") },
    { id: "mc", tab: "analog", title: "Monte Carlo", what: descriptor.monteCarlo
        ? `Statistical variation: ${descriptor.monteCarlo.samples} samples, seed ${descriptor.monteCarlo.seed}, ${descriptor.monteCarlo.variation ?? "tolerance"}.`
        : "Statistical variation of your measurements over sampled parameters.",
      limits: "Only the variations you configured; not a full process-corner qualification.", tool: "ngspice", action: "Run Monte Carlo",
      needs: descriptor.monteCarlo ? undefined : { label: "samples, variations and measurements (monteCarlo)", section: "monteCarlo" }, run: () => void start("mc") },
    { id: "review", tab: "signoff", title: "Review signoff evidence", what: "Lists which target checks have recorded evidence, with SHA-256 fingerprints.",
      limits: "Summarises recorded runs; it does not run or waive anything.", action: "Review evidence",
      run: () => void guard("review", async () => setSignoff(await api.signoff(project.descriptorPath))) },
    { id: "signoff", tab: "signoff", title: "Target checks", what: "Runs the checks your signoff target defines.",
      limits: "Passing target checks is not foundry or shuttle acceptance.", tool: "runtime", action: "Run target checks",
      needs: descriptor.signoff?.target ? undefined : { label: "a signoff target (signoff.target)", section: "signoff" }, run: () => void start("signoff") },
    ...(descriptor.design?.top === "pwm4" ? [{ id: "tinytapeout" as const, tab: "signoff" as const, title: "Tiny Tapeout workspace",
      what: "Prepares an integration workspace from the official template and your sources.", limits: "Not tapeout-ready: follow the blockers it lists.",
      action: "Prepare workspace", run: () => void guard("tinytapeout", async () => { await beforeRun(); setSubmission(await api.prepareSubmission(project.descriptorPath)); }) }] : []),
  ];
  const lastRun = (card: CheckCard) => ["lint", "formal", "equivalence", "cdc", "constraints", "cace", "mc", "signoff"].includes(card.id)
    ? history.filter(saved => runOf(card.id as RunKind, saved)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] : undefined;
  /** The run that counts for a card and what its report says; without the overview it is the newest run and its exit status. */
  const lastOf = (item: CheckCard) => {
    const row = results.find(result => result.kind === RESULT_KIND[item.id]), part = row?.parts?.find(entry => entry.mode === item.id);
    const said = part ?? (row?.parts || !row?.job ? undefined : row.state === "stale" ? row : { ...row, ...verdictOfResult(row), detail: row.detail });
    const run = (said?.job && history.find(saved => saved.id === said.job)) || lastRun(item);
    return run && { run, word: run.id === said?.job && said ? resultWord(said) : runChip({ ...run, ending: endingOf(run) }), detail: run.id === said?.job ? said?.detail : undefined };
  };
  /** A run is called like the card that starts it, with its date: formal, equivalence and clock checks share one kind. */
  const nameOf = (run: Job) => {
    const title = cards.find(item => runOf(item.id as RunKind, run))?.title;
    return title ? `${title} · ${whenTitle(run.createdAt) ?? "undated"}` : runName(run);
  };
  /** The word of a run in the tab Runs: that of its card when the overview has read its report, else what its status and its checks say. */
  const onCards = cards.map(lastOf);
  const wordOf = (run: Job) => onCards.find(last => last?.run.id === run.id && last.run.status === run.status)?.word
    ?? runChip({ status: run.status, kind: run.kind, ...built(run), ending: endingOf(run) });
  /** The first line of the chosen run: what its checks or its report say, without the reason that stands below it anyway. */
  const read = job && (buildVerdict(job) ?? (ACTIVE.has(job.status) ? null : onCards.find(last => last?.run.id === job.id && last.detail !== errorOf(job))?.detail || null));
  const missing = (id: CharacterizationTab) => cards.filter(card => card.tab === id && card.needs).length;
  // Ask only about the configured checks on screen. Asked again on a tab change, after a run and on request,
  // so tools set up meanwhile are noticed.
  const wanted = [...new Set(cards.filter(card => card.tab === tab && !card.needs && card.tool).map(card => card.tool!))].join(" ");
  const asked = (kind: ToolKind) => `${project.descriptorPath} ${kind}`;
  useEffect(() => {
    let live = true;
    for (const kind of wanted.split(" ").filter(Boolean) as ToolKind[]) {
      const answer = (value: boolean | "unknown") => { if (live) setReady(current => ({ ...current, [asked(kind)]: value })); };
      void Promise.resolve().then(() => TOOLS[kind].probe(project.descriptorPath)).then(answer, () => answer("unknown"));
    }
    return () => { live = false; };
  }, [wanted, project.descriptorPath, job?.status, recheck]);
  // Timing paths only reads reports, so its button stays usable; without any finished build there are none to read.
  const canCheck = Boolean(timingCheck && onCheckTiming);
  const unbuilt = historyRead === project.root && !history.some(saved => saved.kind === "asic_flow" && !ACTIVE.has(saved.status));

  // Sent to one card ("Show me" of a lesson): its tab, then its button. While the tools are still asked the button is off, so the card
  // takes the focus. The panel is brought to the front in the same moment and takes the focus for itself: this comes after it.
  const wish = useCheckWish();
  const area = useRef<HTMLDivElement>(null);
  const wishedTab = wish && cards.find(item => item.id === wish.card)?.tab;
  useEffect(() => {
    if (!wish) return;
    if (!wishedTab) { checkCardShown(); return; }
    if (tab !== wishedTab) { setTab(wishedTab); return; }
    const timer = window.setTimeout(() => {
      if (wish.open && wish.card === "timing") { checkCardShown(); cards.find(item => item.id === "timing")!.run(); return; } // the answer takes the focus
      const found = area.current?.querySelector<HTMLElement>(`[data-check="${wish.card}"]`);
      const button = found?.querySelector<HTMLButtonElement>(".eng-actions > button");
      found?.scrollIntoView?.({ block: "nearest" });
      (button && !button.disabled ? button : found)?.focus({ preventScroll: true });
      checkCardShown();
    }, 60);
    return () => window.clearTimeout(timer);
  }, [wish, wishedTab, tab]);

  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const target = event.key === "Home" ? 0 : event.key === "End" ? TABS.length - 1 : step ? (index + step + TABS.length) % TABS.length : -1;
    if (target < 0) return;
    event.preventDefault(); setTab(TABS[target].id); tabRefs.current[TABS[target].id]?.focus();
  };

  const card = (item: CheckCard) => {
    const last = lastOf(item), previous = last?.run;
    const tool = item.needs ? undefined : item.tool;
    const state = tool ? ready[asked(tool)] : true;
    const noBuild = item.id === "timing" && !item.needs && unbuilt;
    const reason = active ? "Wait for the current run to finish, or stop it first." : item.needs ? `Needs ${item.needs.label}.`
      : tool && state === false ? TOOLS[tool].notReady : undefined;
    return <article className="eng-card" key={item.id} data-check={item.id} tabIndex={-1} aria-label={item.title}>
      <header className="eng-card-head"><strong>{item.title}</strong>
        {item.needs ? <Chip status="needs-review" label="Needs setup" /> : state === false ? <Chip status="needs-review" label="Needs tools" />
          : noBuild ? <Chip status="needs-review" label={canCheck ? "No times yet" : "Needs a build"} />
          : <Chip status="not-run" label={state === undefined ? "Checking tools" : state === "unknown" ? "Tools not checked" : "Ready"} />}</header>
      <p>{item.what}</p>
      <p className="eng-muted">{item.limits}</p>
      {item.needs && <p className="eng-needs">Needs {item.needs.label}.{onSettings && <> <button className="eng-link" onClick={() => onSettings(item.needs!.section)}>Set up in Project settings</button></>}</p>}
      {state === false && <p className="eng-needs">Set up the tools from the runtime status in the bottom bar. <button className="eng-link" onClick={() => setRecheck(count => count + 1)}>Check again</button></p>}
      {noBuild && <p className="eng-needs">{canCheck ? "No times are recorded yet. Check the timing, or build the chip." : "No finished ASIC build is recorded. Run Build ASIC first."} <button className="eng-link" onClick={() => setRecheck(count => count + 1)}>Check again</button></p>}
      <div className="eng-actions">
        <button disabled={Boolean(reason)} title={reason} aria-describedby={reason ? `${item.id}-why` : undefined} onClick={item.run}>{busy === item.id ? "Starting…" : item.action}</button>
        {reason && <span id={`${item.id}-why`} className="eng-muted">{reason}</span>}
      </div>
      {item.id === "timing" && !item.needs && onCheckTiming && <TimingCheck check={timingCheck} blocked={timingBlocked} onRun={onCheckTiming} fix={timingFix} />}
      {previous && <p className="eng-last">Last run: <Chip {...last!.word} />{" "}{last!.detail && <span>{last!.detail} </span>}
        <button className="eng-link" onClick={() => { setJob(previous); setTab("runs"); }}>Open run</button>
        {onResults && <> · <button className="eng-link" onClick={() => onResults(previous.id)}>Show in Results</button></>}
        <small> <When value={previous.createdAt} /></small></p>}
      {previous && <CheckFindings job={previous} onSource={(path, line) => { onSource(path, line); leave(); }} onSettings={onSettings && (() => onSettings("digitalVerification"))} />}
      {previous && <ProofReport job={previous} onSource={(path, line) => { onSource(path, line); leave(); }} />}
    </article>;
  };

  const panels: Record<CharacterizationTab, ReactElement> = {
    digital: <>
      {!design && <p className="eng-alert">This project has no RTL sources, so digital checks are unavailable. Analog and signoff tabs may still apply.</p>}
      <div className="eng-cards">{cards.filter(item => item.tab === "digital").map(card)}</div>
      {timing && <TimingPaths timing={timing} onSettings={onSettings} onClock={onClock} onSource={(path, line) => { onSource(path, line); leave(); }} onTimingNative={(...path) => { onTimingNative(...path); leave(); }} />}
    </>,
    analog: <>
      {!descriptor.characterization && !descriptor.monteCarlo && <p className="eng-muted">Add a CACE datasheet or a Monte Carlo experiment in Project settings, or start from the RC low-pass example to see one configured.</p>}
      <div className="eng-cards">{cards.filter(item => item.tab === "analog").map(card)}</div>
    </>,
    signoff: <>
      <div className="eng-cards">{cards.filter(item => item.tab === "signoff").map(card)}</div>
      {signoff && <section className="eng-card" aria-label="Signoff evidence"><header className="eng-card-head"><strong>{signoff.readyForTapeout ? "Target checks have evidence" : "Target checks still required"}</strong></header>
        <ul className="eng-list">{signoff.checks.map(check => <li key={check.name} className="eng-check"><span className={`job-status ${check.passed ? "succeeded" : "failed"}`}>{check.passed ? "evidence" : "required"}</span><div><strong>{check.name}</strong><p>{check.detail}</p></div></li>)}</ul>
        <p className="eng-muted">Recorded evidence of these checks; not foundry or shuttle acceptance.</p>
        <details><summary>{plural(signoff.evidence.length, "recorded artifact", "recorded artifacts")} with SHA-256 fingerprints</summary><pre className="job-log">{signoff.evidence.map(item => `${item.path}\n${item.sha256}`).join("\n\n")}</pre></details></section>}
      {submission && <section className="eng-card" aria-label="Tiny Tapeout workspace"><header className="eng-card-head"><strong>Tiny Tapeout integration workspace prepared</strong></header>
        <p>Not tapeout-ready. The official template and your source designs are preserved in {submission.directory}. Template revision: {submission.templateRevision}.</p>
        <div className="eng-actions"><button onClick={() => { onSource(`${submission.directory}/README.md`, 1); leave(); }}>Open integration guide</button><button onClick={() => { onNative(`${submission.directory}/layout/start.tcl`); leave(); }}>Open official floorplan in Magic</button><button onClick={() => { onSource(`${submission.directory}/submission-manifest.json`, 1); leave(); }}>Open manifest</button></div>
        <ul className="eng-list">{submission.blockers.map(blocker => <li key={blocker} className="eng-check"><span className="job-status failed">required</span><span>{blocker}</span></li>)}</ul>
        {submission.integration && <><p>{submission.integration.precheck.passed} target prechecks passed. {submission.integration.lvsScope}. This is not shuttle acceptance.</p>
          <div className="eng-actions"><button onClick={() => { onNative(`${submission.directory}/${submission.integration!.layout}`); leave(); }}>Open routed chip in KLayout</button><button onClick={() => { onSource(`${submission.directory}/evidence/precheck-results.md`, 1); leave(); }}>View target check report</button><button onClick={() => { onSource(`${submission.directory}/evidence/fullchip-lvs.log`, 1); leave(); }}>View chip LVS</button></div></>}
      </section>}
    </>,
    runs: <>
      {historyError && <div className="eng-alert" role="alert"><span>Saved runs could not be loaded: {historyError}</span><button onClick={() => loadHistory()}>Try again</button></div>}
      <Help id="characterization.run"><label className="eng-field"><span>Saved runs of this project</span>
        <select aria-label="Saved runs" disabled={active} value={job?.id ?? ""} onChange={event => setJob(history.find(saved => saved.id === event.target.value) ?? null)}>
          <option value="">{history.length ? "Select a run to inspect" : "No saved runs yet"}</option>
          {runChoices(history, nameOf, saved => ` · ${wordOf(saved).label}`).map((text, i) => <option key={history[i]!.id} value={history[i]!.id} title={history[i]!.id}>{text}</option>)}
        </select></label></Help>
      {job ? <section className="eng-card" aria-label="Selected run">
        <header className="eng-card-head"><strong title={job.id}>{shortRunName(nameOf(job))}</strong><Chip {...wordOf(job)} /></header>
        <p className={read ? undefined : "eng-muted"}>{read ?? "A finished run means the tool completed; read its report to see what was checked and whether it passed."}</p>
        {buildNumbers(job) && <p>{buildNumbers(job)}</p>}
        {job.error && <p className="eng-alert" role="alert">{errorOf(job)}</p>}
        <CheckFindings job={job} onSource={(path, line) => { onSource(path, line); leave(); }} onSettings={onSettings && (() => onSettings("digitalVerification"))} />
        <ProofReport job={job} onSource={(path, line) => { onSource(path, line); leave(); }} />
        <div className="eng-actions">
          {ACTIVE.has(job.status) && <button onClick={() => void askToStop({ label: "run", startedAt: job.startedAt }).then(async yes => { if (yes) setJob(await api.cancelJob(job.id)); }).catch(reason => setError(message(reason)))}>Stop run</button>}
          {onResults && !ACTIVE.has(job.status) && <button onClick={() => onResults(job.id)}>Show in Results</button>}
        </div>
        {job.artifacts.length > 0 && <div role="group" aria-label="Outputs"><RunOutputs key={job.id} job={job} onOpen={artifact => { onOutput(job, artifact); leave(); }} /></div>}
        <details open={job.status === "failed"}><summary>Run log</summary><pre className="job-log">{job.logs.join("\n") || "Waiting for output…"}</pre></details>
      </section> : <p className="eng-muted">Start a check from another tab, or pick a saved run above.</p>}
    </>,
  };

  const body = <div className="eng-body" ref={area}>
    <div className="eng-tabs" role="tablist" aria-label="Characterization sections">{TABS.map((item, index) =>
      <button key={item.id} ref={element => { tabRefs.current[item.id] = element; }} role="tab" id={`eng-tab-${item.id}`} aria-selected={tab === item.id}
        aria-controls={`eng-panel-${item.id}`} tabIndex={tab === item.id ? 0 : -1} onClick={() => setTab(item.id)} onKeyDown={event => onTabKey(event, index)}>
        {item.label}{item.id !== "runs" && missing(item.id) > 0 && <><Chip status="needs-review" label={String(missing(item.id))} /><span className="ui-sr-only"> need setup</span></>}
        {item.id === "runs" && job && ACTIVE.has(job.status) && <Chip compact status="running" label="a run is active" />}
      </button>)}</div>
    {busy && <p className="eng-status" role="status">Working: {cards.find(item => item.id === busy)?.title ?? busy}…</p>}
    {error && <div className="eng-alert" role="alert"><span>{error}</span><button onClick={() => setError(null)}>Dismiss</button></div>}
    <div role="tabpanel" id={`eng-panel-${tab}`} aria-labelledby={`eng-tab-${tab}`} className="eng-tabpanel">{panels[tab]}</div>
  </div>;

  if (embedded) return <section className="eng-panel eng-embedded" aria-label="Characterization and signoff"><PanelTools info="Each check says what it proves and what it does not. Completed runs are tool results to read, not passes." infoLabel="What these checks prove" infoDocs="characterization" />{body}</section>;
  return <Modal open title="Characterization and signoff" size={880} onClose={onClose ?? (() => undefined)}>
    <div className="eng-panel characterization-card"><div className="dialog-bar"><small>Each check says what it proves and what it does not.</small></div>{body}</div>
  </Modal>;
}
