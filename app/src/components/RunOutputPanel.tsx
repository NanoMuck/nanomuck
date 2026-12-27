import { runChip } from "../ide/runChip";
import { verdictOfResult } from "../ide/resultWords";
import { LAYOUT_RUNS, type LayoutRun } from "../ide/layoutRuns";
import { formatWhen } from "../ide/dates";
import { formatBytes } from "../ide/diagnostics";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Activity, AlertTriangle, CheckCircle2, Play, Square } from "lucide-react";
import { PanelTools } from "./PanelTools";
import { api } from "../api/client";
import type { Job, JobArtifact, Problem, ProjectResult, ProjectTest, ToolStatus } from "../types";
import { foundBy, useFileFix, useTopFixes, type FileOffer } from "../ide/problemFixes";
import { circuitOfRun } from "../ide/simulatedCircuit";
import { listRuns, runOfList, testsOf, type TestListRecord, type TestPart } from "../ide/testList";
import { useReached } from "../ide/reachedLines";
import { RecordedCommands } from "./CopyCommand";
import { BlockFiles, type BlockFilesAnswer } from "./BlockFiles";
import { MeasureBox, ReachedLines } from "./ReachedLines";
import { RunNumber } from "./RunNumber";
import { TestList } from "./TestList";
import { AskAgain } from "./UnaskedTool";
import "./workbench.css";

export type RunDomain = "digital" | "analog" | "layout";
export type { LayoutRun };

/** The first lines a tool reported as errors, to show without opening the log; without one its warnings: in older records a
 * warning could end the run, and the only error line said how many there were. */
export function errorLines(logs: string[], limit = 8): string[] {
  const errors = logs.filter(line => /(^|\s)(%?Error|%Fatal|ERROR|Error:|error:|FATAL|fatal error)/.test(line) && !/^%Error: Exiting due to /.test(line));
  const found = errors.length ? errors : logs.filter(line => /^(\[[^\]]*\]\s*)?%Warning|^WARNING: |:\d+: warning: /.test(line));
  return found.filter((line, index) => line !== found[index - 1]).slice(0, limit);
}

/** Whether the service's sentence already holds what this line of the tool says. */
const says = (message: string, line = "") => {
  const words = line.replace(/^(\[[^\]]*\]\s*)?%?(Error|Fatal)[\w-]*:\s*/i, "").trim();
  return words !== "" && message.includes(words);
};

/** Where a failure is repaired: the settings that hold the cause, else the line the tool named. No button without the way there. */
function repair(details: Job["errorDetails"], onPlace?: (file: string, line: number) => void, onSettings?: (section: string) => void): { label: string; go: () => void } | null {
  if (details?.action?.startsWith("settings.") && onSettings) {
    const section = details.action.slice("settings.".length);
    return { label: section === "design" ? "Open the list of files" : "Open these settings", go: () => onSettings(section) };
  }
  const file = details?.file;
  if (!file || !onPlace || (details.action && details.action !== "open.file")) return null;
  return { label: details.line ? `Open ${file}, line ${details.line}` : `Open ${file}`, go: () => onPlace(file, details.line ?? 1) };
}

const isWave = (artifact: JobArtifact) => /\.(vcd|fst|csv)$/i.test(artifact.name);

/** Verilator records signals only when it is built with --trace; the run keeps its own command, whatever the settings say now. */
const untraced = (job: Job) => job.commands.some(command => command.includes("--binary") && !command.includes("--trace"));

/** Waveforms first: the output a user most often opens after a simulation. */
export function orderOutputs(artifacts: JobArtifact[]): JobArtifact[] {
  const rank = (artifact: JobArtifact) => isWave(artifact) ? 0 : /\.(gds|png|svg)$/i.test(artifact.name) ? 1 : 2;
  return [...artifacts].sort((a, b) => rank(a) - rank(b));
}

const atWork = (job: Job) => job.status === "running" || job.status === "queued";
/** When the newest recorded run of that moment had begun, for each finished run that came to the screen: a person can open an older run, and it
 * stays until another one begins. 0 for a run that ended on the screen. The run itself is the key, so a closed panel forgets nothing. */
const newestThen = new WeakMap<Job, { at: number; opened?: boolean }>();
/** The end of a run is told twice, and an answer that was on its way brings it once more: until then (ms) it is not the person who opens it. */
const SAME_END = 3000;

function duration(job: Job): string | null {
  if (!job.startedAt || !job.completedAt) return null;
  const seconds = (Date.parse(job.completedAt) - Date.parse(job.startedAt)) / 1000;
  return Number.isFinite(seconds) && seconds >= 0 ? (seconds < 60 ? `${seconds.toFixed(1)} s` : `${Math.round(seconds / 60)} min`) : null;
}

const SIMULATORS: Record<string, string> = { verilator: "Verilator", iverilog: "Icarus Verilog" };

/** The program of the run and its version. The button above may start another simulator, so the name of this one is said. */
function toolOfRun(job: Job): string {
  const [tool, version = ""] = Object.entries(job.toolVersions ?? {})[0] ?? [];
  const name = SIMULATORS[tool ?? ""];
  if (!name) return version;
  return `with ${version.toLowerCase().includes(name.toLowerCase()) ? version : version && version !== "unknown" ? `${name} ${version}` : name}`;
}

/** From here on a running simulation is called large, as in its log (daemon run_output.py). */
const LARGE = 1024 ** 3;
function titles(domain: RunDomain, layoutRun: LayoutRun, job: Job, refused: boolean): [string, string] {
  const layout = domain === "layout", wave = job.artifacts.some(isWave);
  if (refused && domain === "digital" && job.status === "succeeded") return ["The test failed", "The simulator itself ended without an error. Read in the log below what the test printed."];
  if (job.status === "succeeded") {
    if (layout && layoutRun === "rc") return ["RC transient finished", "Magic extracted distributed resistors and capacitors; ngspice produced a waveform."];
    if (layout && layoutRun === "transient") return ["C transient finished", "The capacitance-aware circuit produced a waveform."];
    if (layout) return ["Physical verification passed", "Magic DRC is clean and Netgen LVS matches the reference."];
    return ["Simulation finished", domain === "analog"
      ? wave ? "ngspice completed the saved analysis. Open the waveform and compare it with what the circuit should do; a finished run is not a pass."
        : "ngspice completed the saved analysis. It wrote no waveform. A finished run is not a pass."
      : !wave ? `The run completed. ${untraced(job) ? "It recorded no waveform: trace was off in the simulation settings." : "The testbench wrote no waveform file: $dumpfile and $dumpvars write one."} A finished run is not a passing testbench unless the testbench checks it.`
      : "The run completed. Open the waveform to check the behaviour; a finished run is not a passing testbench unless the testbench checks it."];
  }
  if (job.status === "failed") return ["Run needs attention", job.errorDetails?.message || job.error || "The tool reported an error; see the lines below and the log."];
  if (job.status === "cancelled") return ["Run stopped", `The run was cancelled before it finished.${job.artifacts.length ? ` What it wrote until then is kept in .wafersmith/runs/${job.id}.` : ""}`];
  if (layout && layoutRun === "rc") return ["RC transient running", "Extracting distributed RC and simulating the resulting network…"];
  if (layout && layoutRun === "transient") return ["C transient running", "Simulating the capacitance-aware extraction…"];
  if (layout) return ["Layout run in progress", "Running DRC, extracting devices, rendering GDS, and comparing LVS…"];
  return ["Simulation running", domain === "analog" ? "Solving the saved analysis…" : job.runOptions?.measure ? "Compiling RTL, running the testbench and counting the lines that it reaches…" : "Compiling RTL and running the testbench…"];
}

/** The run output of the digital, analog or layout workbench: whether its tool is ready, the
 * run of this session or else the last recorded one (marked when it is out of date), its outputs
 * and errors, and the run action with the reason it is unavailable. */
export function RunOutputPanel({ domain, layoutRun = "verification", toolName, tool, unchecked, job, recorded: row, runLabel, runHint, busy, waitsFor,
  opened, layoutTabs, onRun, onStop, onOpen, onRuntimeSetup, onAskAgain, onProjectTools, onResults, onPlace, onSettings, findings, onUseFile, onUseTop, onBlockFiles, testList, testsNow, onRunFailed, onRunTest, onChangeTest, measure, reachedIn }: {
  domain: RunDomain; layoutRun?: LayoutRun; toolName: string;
  /** null while the tool check is still running. */
  tool: ToolStatus | null;
  /** The question about the tool had no answer, and nobody asks at this moment. */
  unchecked?: boolean;
  /** The run started in this session, if any. */
  job: Job | null;
  /** Whether the person opened `job`, an older run. Without it the panel asks whether the run ended here, and one that ended while the panel was closed counts as opened. */
  opened?: boolean;
  /** The project's latest recorded result of this kind (from the overview), used when no run is live. With several tests it speaks for all, and its parts for each. */
  recorded?: ProjectResult | null;
  /** Several tests that run one after the other: `onRun` starts them all and `onStop` ends them. */
  testList?: TestListRecord | null; onRunFailed?: () => void;
  /** The tests as the project file has them now, the first one first. */ testsNow?: ProjectTest[];
  /** Runs one test alone. No name: the first one of the project. `again`: with the random number and the simulator of an earlier run. */ onRunTest?: (name?: string, again?: { seed: number; engine?: "verilator" | "iverilog" }) => void;
  /** Opens the window of one test, by its name and its place in the list. */ onChangeTest?: (name: string, place: number) => void;
  /** The box that measures which lines the tests reach, or the reason why this project has none. */ measure?: { on: boolean; set: (on: boolean) => void } | string;
  /** The project whose reached lines are shown. They are asked for again with another `stamp`. */ reachedIn?: { project: string; stamp: unknown };
  runLabel: string; runHint?: string; busy: boolean;
  /** What the window waits for while it is busy: a run that is being started, a project that is read. */
  waitsFor?: string;
  layoutTabs?: ReactNode;
  onRun: () => void; onStop: () => void;
  onOpen: (job: Job, artifact: JobArtifact) => void;
  onRuntimeSetup: () => void;
  /** Asks the tools of the project again: the way out when Linux gave no answer. */
  onAskAgain?: () => void;
  /** The project's own tool choices: the way out when the tool is there but the project asks for another version. */
  onProjectTools?: () => void;
  onResults?: (jobId: string) => void;
  /** Opens a source file at a line. */
  onPlace?: (file: string, line: number) => void;
  /** Opens a section of the project settings. */
  onSettings?: (section: string) => void;
  /** Makes the files that a chip needs to place this layout as a block. */
  onBlockFiles?: (job: Job, overwrite: boolean) => Promise<BlockFilesAnswer>;
  /** What Problems says about the runs now: `useFile` is a file of the project that holds what the run did not find, `useTop` the modules that can stand at the top. */
  findings?: (Pick<Problem, "job" | "hint" | "seen"> & Partial<Pick<Problem, "severity" | "file" | "line">> & FileOffer)[]; /** `useFor`: what needs the file, the design or only a test. */ onUseFile?: (file: string, useFor?: FileOffer["useFor"]) => void;
  /** Writes the top module of the settings (`at`). */
  onUseTop?: (at: string, name: string) => void;
}) {
  const [recordedJob, setRecordedJob] = useState<Job | null>(null);
  /** The answer that the person was not content with: the panel shows it until the next one is there. */
  const [askedAfter, setAskedAfter] = useState<ToolStatus | null>(null);
  const [recordedError, setRecordedError] = useState<string | null>(null);
  const latest = useRef(0);
  const tests = domain === "digital" ? testsOf(row) : null, listed = Boolean(tests) && listRuns(testList);
  /** The run of a test that the person chose in the list. The next run that begins or is opened from another place takes its place. */
  const [chosen, setChosen] = useState<string | null>(null), [waveError, setWaveError] = useState<string | null>(null);
  const begun = job && atWork(job) ? job.id : null;
  const inList = runOfList(testList); // it can have ended before it is here
  useEffect(() => { if (begun || inList) setChosen(null); }, [begun, inList]);
  useEffect(() => { if (opened && job && !atWork(job)) setChosen(null); }, [job, opened]);
  const own = (id: string | null | undefined) => id ? tests?.find(part => part.job === id) : undefined;
  const wanted = own(chosen)?.job !== job?.id ? own(chosen)?.job : undefined;
  /** The newest run that the overview knows, of whichever test. */
  const newest = tests ? tests.filter(part => part.job).sort((a, b) => (Date.parse(b.createdAt ?? "") || 0) - (Date.parse(a.createdAt ?? "") || 0))[0] : row;
  const last = useRef<Job | null>(null), end = useRef({ id: "", at: 0 }), began = Date.parse(newest?.createdAt ?? "") || 0;
  if (job && !atWork(job) && (!newestThen.has(job) || (opened && !newestThen.get(job)!.opened))) {
    if (last.current?.id === job.id && atWork(last.current)) end.current = { id: job.id, at: Date.now() };
    const here = opened === undefined ? end.current.id === job.id && Date.now() - end.current.at < SAME_END : !opened;
    if (here || newest?.job) newestThen.set(job, { at: here ? 0 : began, opened });
  }
  useEffect(() => { last.current = job; }, [job]);
  // A run that began since then, with the other simulator or in another window, is the one to show.
  const later = Boolean(job && !atWork(job) && newest?.job && newest.job !== job.id && began > Math.max(Date.parse(job.createdAt), newestThen.get(job)?.at ?? 0));
  // What is said of the shown run is what the overview says of its test, not of all of them.
  const speaks = own(wanted ?? (later ? newest?.job : job?.id)) ?? own(row?.job) ?? tests?.find(part => part.job);
  const recorded = tests ? speaks && ({ ...speaks, kind: "simulation" } as ProjectResult) : row;
  const recordedId = wanted ?? (job && !later ? undefined : recorded?.job);
  useEffect(() => {
    const request = ++latest.current;
    setRecordedJob(known => known?.id === recordedId ? known : null); setRecordedError(null);
    if (recordedId) void api.getJob(recordedId)
      .then(found => { if (request === latest.current) setRecordedJob(found); })
      .catch(reason => { if (request === latest.current) setRecordedError(reason instanceof Error ? reason.message : String(reason)); });
  }, [recordedId, recorded?.status]);
  useEffect(() => () => { latest.current++; }, []);

  const shown = wanted ? recordedJob?.id === wanted ? recordedJob : null : later ? recordedJob ?? job : job ?? recordedJob;
  // In a low panel the reason of a failed run must not end below the edge. Only this panel scrolls, never the window around it.
  const body = useRef<HTMLDivElement>(null), failed = shown?.status === "failed" ? shown.id : null;
  useEffect(() => {
    const view = body.current?.getBoundingClientRect(), card = body.current?.querySelector(".simulation-result")?.getBoundingClientRect();
    if (failed && view && card && card.bottom > view.bottom) body.current!.scrollTop += Math.min(card.bottom - view.bottom, card.top - view.top);
  }, [failed]);
  // "Run again with this number" goes away with its press: the head of the run gets the keyboard then, not the page.
  const card = useRef<HTMLElement>(null), head = useRef<HTMLDivElement>(null), held = card.current?.contains(document.activeElement);
  useLayoutEffect(() => {
    const now = document.activeElement;
    if (held && (now === document.body || (now instanceof HTMLButtonElement && now.disabled))) head.current?.focus({ preventScroll: true });
  });
  const historical = Boolean(shown) && shown === recordedJob;
  const running = Boolean(shown && atWork(shown)), measured = domain === "digital" && reachedIn ? tests ? tests.some(part => part.measured) ? { project: reachedIn.project } : null : shown?.runOptions?.measure && !running ? { job: shown.id } : null : null;
  const reached = useReached(measured, reachedIn?.stamp), going = listed || running || Boolean(begun);
  // Only a definite "not available" blocks the run: a check that is still open, failed or came without the field says nothing.
  const missing = tool?.available === false;
  // No answer is not "not there". The first sentence of the service says who was silent, the others what to do.
  const silent = missing && tool.state === "no_answer", [gaveNone, ...whatNow] = silent ? tool.detail.split(". ") : [""];
  const asking = silent && askedAfter === tool;
  const unavailable = going ? "A run is in progress." : busy ? waitsFor ?? "One moment…" : missing ? silent ? tool.detail : `${toolName} is not available: ${tool.detail}` : "";
  const errors = shown?.status === "failed" ? errorLines(shown.logs) : [];
  // What the report says, when the overview has read this very run; an exit code alone is no verdict.
  const verdict = shown && recorded?.job === shown.id && !running ? verdictOfResult(recorded) : null;
  const word = shown && (running ? { status: "running", label: shown.status === "queued" ? "Queued" : "Running" } : runChip({ status: shown.status, kind: shown.kind, ...verdict }));
  const look = { passed: "succeeded", failed: "failed" }[word?.status ?? ""] ?? (running ? shown!.status : shown?.status === "cancelled" ? "cancelled" : "finished");
  /** The sentence of the service: how many limits passed, the last line of the test. */
  const said = verdict && shown?.status === "succeeded" ? recorded!.detail.split(" Out of date:")[0] : null;
  const refused = look === "failed" && shown?.status === "succeeded";
  const [title, detail] = shown ? titles(domain, layoutRun, shown, refused) : ["", ""];
  const remarks = shown?.remarks?.filter(({ text }) => !said?.includes(text)) ?? [];
  const details = shown?.status === "failed" ? shown.errorDetails : null;
  const known = Boolean(details?.file || details?.hint || details?.action) || says(detail, errors[0]);
  const place = repair(details, onPlace, onSettings)
    ?? (domain === "digital" && shown?.status === "succeeded" && onSettings && !shown.artifacts.some(isWave) && untraced(shown) ? { label: "Open the simulation settings", go: () => onSettings("simulation") } : null);
  const unused = details && onUseFile ? findings?.find(item => foundBy(item, shown?.id) && item.useFile) : undefined;
  const wrongTop = details && onUseTop ? findings?.find(item => foundBy(item, shown?.id) && item.useTop)?.useTop : undefined;
  // Problems has read the whole log: which message comes first, and which warnings can be the cause.
  const told = details?.file ? findings?.find(item => foundBy(item, shown?.id) && item.severity === "error" && item.file === details.file && item.line === details.line) : undefined;
  const hint = unused?.hint ?? told?.hint ?? details?.hint;
  /** The tool's own lines. With an explanation above they are only for the one who wants to know more. */
  const lines = errors.length > (known && says(detail, errors[0]) ? 1 : 0) && <pre className="ro-errors" aria-label="First errors">{errors.join("\n")}</pre>;
  const outputs = shown ? orderOutputs(shown.artifacts) : [];
  const circuit = shown && circuitOfRun(shown), test = tests && shown && (own(shown.id)?.label ?? shown.test?.name);
  // The number of a run stands in its line of the list, and with the run itself when it has none there.
  const number = domain === "digital" && !own(shown?.id) ? shown?.test?.seed : undefined;
  const placeOf = (name?: string | null, top?: string | null) => testsNow?.findIndex(one => name ? one.name.toLowerCase() === name.toLowerCase() : testsNow.length === 1 || one.top === top) ?? -1;
  const at = placeOf(shown?.test?.name, shown?.benchId), asked = (place: number) => place < 0 ? undefined : testsNow![place]!.seed ?? null;
  const again = (place: number, name: string | undefined, seed: number, tool?: string | null) => onRunTest?.(place ? name : undefined, { seed, engine: tool === "verilator" || tool === "iverilog" ? tool : undefined });
  const openWave = (part: TestPart) => {
    setWaveError(null);
    void api.getJob(part.job!).then(found => { const wave = found.artifacts.find(item => item.path === part.waveform) ?? found.artifacts.find(isWave); if (wave) onOpen(found, wave); else setWaveError(`The run of ${part.label} has no waveform any more.`); })
      .catch(reason => setWaveError(`The waveform of ${part.label} could not be opened. ${reason instanceof Error ? reason.message : String(reason)}`));
  };

  const box = domain === "digital" && measure !== undefined && <MeasureBox measure={measure} />;
  const reachedList = measured && <ReachedLines key={tests ? "all" : shown?.id} {...reached} several={Boolean(tests)} onPlace={onPlace} />;

  return <section className={`simulation-panel ro-panel ${domain === "layout" ? "layout-run-panel" : ""}`} aria-label={`${domain === "layout" ? "Layout" : domain === "analog" ? "Analog" : "Digital"} run output`}>
    {/* The dock tab is this panel's title and its close button; the run's Stop is a tool of the strip. */}
    {(listed || (job && !historical && running)) && <PanelTools><button type="button" onClick={onStop}><Square size={12} aria-hidden="true" /> Stop</button></PanelTools>}
    {layoutTabs}
    <div className="ro-body" ref={body}>
      {/* First of all: in a low panel the card of the run is below the edge. */}
      {job && !historical && running && (job.writtenBytes ?? 0) >= LARGE && <div className="ro-actions" role="alert"><strong>This run is large: {formatBytes(job.writtenBytes!)}. Look if the test reaches <code>$finish</code>.</strong><button type="button" onClick={onStop}>Stop</button></div>}
      <div className="ro-tool" role="status">
        <span className={`ro-dot ${missing ? "missing" : tool?.available ? "ready" : unchecked ? "" : "checking"}`} aria-hidden="true" />
        <div><strong>{silent ? gaveNone : missing ? `${toolName} unavailable` : tool?.available ? `${toolName} ready` : unchecked ? `${toolName} not checked` : `Checking ${toolName}…`}</strong>
          <p>{asking ? "Asking again…" : silent ? whatNow.join(". ") : missing ? tool.detail : tool?.available ? tool.version ?? tool.detail : unchecked ? "The question had no answer." : "Asking the runtime which tool version is installed."}</p></div>
        {silent ? onAskAgain && <AskAgain waits={asking} onAsk={() => { setAskedAfter(tool); onAskAgain(); }} /> : missing && (onProjectTools && (tool.state === "other_version" || tool.state === "off")
          ? <button onClick={onProjectTools}>Open the project's tools</button>
          : <button onClick={onRuntimeSetup}>Open Runtime setup</button>)}
      </div>
      {tests ? <TestList beside={box} parts={tests} list={testList} detail={row!.detail} shown={shown?.id} why={unavailable} hint={runHint} going={going} onRunAll={onRun} onRunFailed={onRunFailed} onStop={onStop} onShow={setChosen} onWave={openWave}
        onRun={onRunTest && (part => onRunTest(part === tests[0] ? undefined : part.label))} asked={part => asked(placeOf(part.label))} onRunAgain={onRunTest && (part => again(tests.indexOf(part), part.label, part.seed!, part.engine))} onChange={onChangeTest && (part => onChangeTest(part.label, tests.indexOf(part)))} />
        : <div className="ro-actions">
          <button className="ro-primary" disabled={Boolean(unavailable)} title={unavailable || undefined} onClick={onRun}><Play size={13} /> {runLabel}</button>
          {box}
          <span className="ro-muted">{unavailable || runHint}</span>
        </div>}
      {waveError && <p className="ro-reason" role="alert">{waveError}</p>}
      {shown ? <article className="ro-run" ref={card} aria-label={historical ? "Last recorded run" : "Current run"}>
        <div className="ro-run-head" tabIndex={-1} ref={head}>
          <span className={`job-status ${look}`}>{word!.label}</span>
          <strong>{test && `${test}: `}{historical ? test ? "last recorded run" : "Last recorded run" : test ? "this session" : "This session"}</strong>
          {historical && recorded?.state === "stale" && <span className="ro-stale" title={recorded.staleReason}>Out of date{recorded.staleReason ? `: ${recorded.staleReason}` : ""}</span>}
          {circuit && <span className="ro-muted" title="The circuit that this run simulated">{circuit}</span>}
          <small>{formatWhen(shown.createdAt)}{duration(shown) ? ` · ${duration(shown)}` : ""}{shown.writtenBytes ? `${duration(shown) ? "," : " ·"} ${formatBytes(shown.writtenBytes)} written` : ""}{toolOfRun(shown) && ` · ${toolOfRun(shown)}`}</small>
        </div>
        <div className={`simulation-result ${look}`}>
          {look === "succeeded" ? <CheckCircle2 size={22} /> : look === "failed" ? <AlertTriangle size={22} /> : <Activity size={22} />}
          {/* What went wrong comes before the exit code: the list below the card can be out of sight. */}
          <div><strong>{title}</strong>{errors.length > 0 && !known && <p className="ro-first-error">{errors[0]}</p>}{said && <p className="ro-reason">{said}</p>}<p className={known ? "ro-reason" : undefined}>{detail}</p>
            {remarks.map(({ text }) => <p key={text} className="ro-reason">{text}</p>)}
            {hint && <p>{hint}</p>}
            {number !== undefined && <RunNumber number={number} failed={look === "failed"} asked={asked(at)} why={unavailable}
              onAgain={onRunTest && at >= 0 ? () => again(at, testsNow![at]!.name, number, Object.keys(shown.toolVersions ?? {})[0]) : undefined} />}
            {(unused || wrongTop || place) && <div className="ro-actions">{unused && <button type="button" title={useFileFix(unused.useFile!, unused.useFor).title} onClick={() => onUseFile!(unused.useFile!, unused.useFor)}>{useFileFix(unused.useFile!).label}</button>}
              {wrongTop && useTopFixes(wrongTop).map(fix => fix.kind === "use-top" && <button key={fix.name} type="button" title={fix.title} onClick={() => onUseTop!(fix.at, fix.name)}>{fix.label}</button>)}
              {place && <button type="button" onClick={place.go}>{place.label}</button>}</div>}</div>
        </div>
        {running && <p className="ro-muted">Stage: {shown.stage}</p>}
        {lines && (known ? <details className="ro-own-words"><summary>Details: the tool&apos;s own words</summary>{lines}</details> : lines)}
        {outputs.length > 0 && <div className="ro-outputs" aria-label="Outputs"><span className="ro-muted">Outputs:</span>
          {outputs.map((artifact, index) => <button key={artifact.path} className={index === 0 ? "ro-primary" : ""} onClick={() => onOpen(shown, artifact)}>
            {index === 0 && isWave(artifact) ? `Open waveform (${[artifact.name, artifact.bytes ? formatBytes(artifact.bytes) : ""].filter(Boolean).join(", ")})` : artifact.name}</button>)}
          {onResults && !running && <button onClick={() => onResults(shown.id)}>Show in Results</button>}</div>}
        {reachedList}
        {onBlockFiles && domain === "layout" && layoutRun === "verification" && shown.status === "succeeded" && !(historical && recorded?.state === "stale")
          && <BlockFiles key={shown.id} make={overwrite => onBlockFiles(shown, overwrite)} />}
        <details key={refused ? "refused" : "log"} className="simulation-technical" open={refused || undefined}>
          <summary>Technical command and log</summary>
          {/* UX-7: every recorded command exactly as run, quoted for PowerShell or bash, with a copy button */}
          <RecordedCommands commands={shown.commands} />
          {shown.commands.length === 0 && <p className="ro-muted">No command has been recorded for this run.</p>}
          <pre className="job-log">{shown.logs.length ? shown.logs.join("\n") : "Waiting for output…"}</pre>
        </details>
      </article>
        : <>{reachedList}{recordedError ? <div className="ro-run" role="alert"><strong>The last recorded run ({recorded?.job}) could not be loaded.</strong>
            <p className="ro-muted">{recordedError}</p>{onResults && recorded?.job && <div className="ro-actions"><button onClick={() => onResults(recorded.job!)}>Look for it in Results</button></div>}</div>
        : <p className="ro-muted">{recorded?.job ? "Loading the last recorded run…" : `No ${domain === "layout" ? "layout" : "simulation"} run yet. ${runLabel} starts one; its outputs then open here.`}</p>}</>}
    </div>
  </section>;
}
