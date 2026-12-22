import { whenTitle } from "../ide/dates";
import { PanelTools } from "./PanelTools";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  BookOpen, Check, ChevronDown, ChevronRight, Copy, FolderOpen, LoaderCircle, RefreshCw, ShieldCheck,
  Wrench, X,
} from "lucide-react";
import { getRepairPlan, previewBundle, runRepair, saveBundle } from "../api/diagnosticsClient";
import {
  OUTCOME_LABEL, RESTART_LABEL, canRunHere, chosenBytes, consentText, defaultInclude, describeRedactions, folderProblem,
  formatBytes, formatWhen, guidedTarget, includeList, planTone, plural, saveSummary, savedSentence, shortDigest,
  type BundleEntry, type BundlePreview, type RepairItem, type RepairLogEntry, type RepairOutcome, type RepairPlan,
  type RepairRunResult, type SavedBundle,
} from "../ide/diagnostics";
import type { ConnectionState } from "../types";
import { CopyCommand, useCopy } from "./CopyCommand";
import "./diagnostics.css";
import { Clamp, Explain } from "./Prose";
import { Modal } from "../ui";

// Diagnostics and repair (checklist INS-8): what is wrong with the setup and the few fixes that are safe
// to run from here, and a local, redacted bundle to attach to a bug report. The daemon
// (daemon/nanomuckd/repair.py and diagnostics.py) decides everything: which fixes exist, which run,
// what a bundle holds and how it is redacted. This panel shows the answers, asks for the person's
// consent before a repair and for a folder before a bundle, and sends nothing anywhere.

const NETWORK_DEFAULT = "Nothing is sent anywhere. The bundle is written to a folder you choose; sharing it is up to you.";
const OUTCOME_TONE: Record<RepairOutcome, "ok" | "attention" | "blocked"> = {
  done: "ok", unchanged: "ok", skipped: "attention", failed: "blocked",
};

function messageOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

function Chip({ tone, children, state }: { tone: string; children: ReactNode; state?: string }) {
  return <span className="dg-chip" data-tone={tone} data-state={state}>{children}</span>;
}

// ------------------------------------------------------------------------------------ the plan

export interface RepairContext {
  connection: ConnectionState;
  descriptorPath?: string;
  appVersion: string;
  appRevision: string;
}

interface RepairState {
  plan: RepairPlan | null;
  error: string | null;
  loading: boolean;
  running: string | null;
  result: RepairRunResult | null;
  runError: string | null;
}

/**
 * Reads the repair plan when the service connects, on request and after a repair, and runs one repair at a
 * time. A plan is never kept past a lost connection: a stale list of fixes would offer the wrong thing.
 */
export function useRepair({ connection, descriptorPath, appVersion, appRevision }: RepairContext, onRepaired?: () => void) {
  const [state, setState] = useState<RepairState>({ plan: null, error: null, loading: false, running: null, result: null, runError: null });
  const sequence = useRef(0);
  const control = useRef<AbortController | null>(null);
  const alive = useRef(true);
  const repaired = useRef(onRepaired);
  repaired.current = onRepaired;
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; control.current?.abort(); };
  }, []);

  const load = useCallback(async (refresh = false) => {
    const id = ++sequence.current;
    control.current?.abort();
    const mine = new AbortController();
    control.current = mine;
    setState(previous => ({ ...previous, loading: true }));
    try {
      const plan = await getRepairPlan({ appVersion, appRevision, descriptorPath, refresh, signal: mine.signal });
      if (id === sequence.current && alive.current) setState(previous => ({ ...previous, plan, error: null, loading: false }));
    } catch (reason) {
      if (id !== sequence.current || !alive.current) return;
      setState(previous => ({ ...previous, plan: null, error: messageOf(reason), loading: false }));
    }
  }, [appVersion, appRevision, descriptorPath]);

  useEffect(() => {
    if (connection === "connected") { void load(false); return; }
    sequence.current += 1;
    control.current?.abort();
    setState(previous => ({ ...previous, plan: null, error: null, loading: false }));
  }, [connection, load]);

  const run = useCallback(async (ids: string[]) => {
    setState(previous => ({ ...previous, running: ids.join(","), result: null, runError: null }));
    try {
      const result = await runRepair({ actionIds: ids, acknowledged: true, appVersion, appRevision, descriptorPath });
      if (alive.current) setState(previous => ({ ...previous, result }));
    } catch (reason) {
      if (alive.current) setState(previous => ({ ...previous, runError: messageOf(reason) }));
    } finally {
      if (alive.current) setState(previous => ({ ...previous, running: null }));
    }
    repaired.current?.();
    await load(true);
  }, [appVersion, appRevision, descriptorPath, load]);

  return { ...state, refresh: load, run };
}

function EvidenceList({ item }: { item: RepairItem }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (item.evidence.length === 0) return null;
  return (
    <>
      <button type="button" className="dg-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
        {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}Evidence ({item.evidence.length})
      </button>
      <div id={id} className="dg-details" hidden={!open}>
        <dl className="dg-evidence">
          {item.evidence.map((row, index) => <div key={`${row.label}-${index}`}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
        </dl>
      </div>
    </>
  );
}

interface ItemHandlers {
  armed: string | null;
  running: string | null;
  onArm: (id: string | null) => void;
  onRun: (item: RepairItem) => void;
  onRuntimeSetup: () => void;
}

function ItemCard({ item, handlers }: { item: RepairItem; handlers: ItemHandlers }) {
  const armedHere = handlers.armed === item.id;
  const confirm = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const wasArmed = useRef(false);
  const titleId = useId();
  useEffect(() => {
    if (armedHere) confirm.current?.focus();
    else if (wasArmed.current) trigger.current?.focus();      // cancelled: back to the button that opened it
    wasArmed.current = armedHere;
  }, [armedHere]);
  const here = canRunHere(item);
  const busy = handlers.running !== null;
  const target = guidedTarget(item);
  const [guideFile, guideSection] = (item.action.target ?? "").split("#");
  return (
    <li className="dg-item" data-tone="attention" data-item={item.id} data-executable={item.executable}>
      <div className="dg-item-head">
        <h4 className="dg-item-title" id={titleId}>{item.title}</h4>
        <div className="dg-chips">
          {item.executable ? <Chip tone="info">Can run from here</Chip> : <Chip tone="idle">You start it</Chip>}
          {item.needsElevation && <Chip tone="attention">Needs administrator approval</Chip>}
          {item.needsRestart !== "none" && <Chip tone="attention">{RESTART_LABEL[item.needsRestart]}</Chip>}
        </div>
      </div>
      <p className="dg-problem"><Clamp whole text={item.problem} label="About this problem" docs="troubleshooting" /></p>
      <p className="dg-safe" data-loses={item.canLoseData}>
        <strong>{item.canLoseData ? "May lose data. " : "Loses nothing you saved. "}</strong>
        <Clamp whole text={item.dataSafety || (item.canLoseData ? "The service did not say what is kept." : "")} limit={8} label="About what is kept" docs="troubleshooting" />
      </p>
      <EvidenceList item={item} />
      {(item.steps.length > 0 || item.command) && (
        <details className="dg-more">
          <summary>{item.steps.length > 0 ? "What it does" : "Exact command"}</summary>
          {item.command && <CopyCommand argv={item.command} label="Exact command" />}
          {item.steps.length > 0 && <ol className="dg-steps" aria-label={`What ${item.title} does`}>{item.steps.map((step, index) => <li key={index}><Clamp whole text={step} label="About this step" docs="troubleshooting" /></li>)}</ol>}
        </details>
      )}
      {item.interrupts && <p className="dg-warn"><strong>Stops running programs. </strong>{item.interrupts}</p>}
      {item.needsElevation && item.elevationNote && <p className="dg-hint">{item.elevationNote}</p>}
      {item.needsRestart !== "none" && item.restartNote && <p className="dg-hint">{item.restartNote}</p>}

      {item.executable && !armedHere && (
        <div className="dg-actions">
          <button type="button" ref={trigger} className="dg-btn dg-btn-primary" disabled={!here || busy} onClick={() => handlers.onArm(item.id)} aria-describedby={titleId}>
            <Wrench size={13} aria-hidden="true" />{item.action.label}
          </button>
          {item.blockedBy.length > 0 && (
            <span className="dg-waiting" role="status">Waiting: {item.blockedBy.join(" ")}</span>
          )}
        </div>
      )}
      {item.executable && armedHere && (
        <div className="dg-confirm" role="group" aria-label={`Confirm: ${item.title}`}>
          <strong>Before it runs</strong>
          <ul className="dg-list-plain dg-bullets">{consentText(item).map((line, index) => <li key={index}>{line}</li>)}</ul>
          <div className="dg-actions">
            <button type="button" ref={confirm} className="dg-btn dg-btn-primary" disabled={busy} onClick={() => handlers.onRun(item)}>
              {handlers.running === item.id ? <><LoaderCircle size={13} aria-hidden="true" className="dg-spin" />Running…</> : "Run it"}
            </button>
            <button type="button" className="dg-btn" disabled={busy} onClick={() => handlers.onArm(null)}>Cancel</button>
          </div>
          {handlers.running === item.id && (
            <p className="dg-muted" role="status">Working. Some repairs take up to a minute and a half; keep this window open.</p>
          )}
        </div>
      )}
      {!item.executable && (
        <>
          {item.whyNotExecutable && <p className="dg-hint"><strong>Why you start it: </strong>{item.whyNotExecutable}</p>}
          {target === "runtime-setup" && (
            <div className="dg-actions">
              <button type="button" className="dg-btn dg-btn-primary" onClick={handlers.onRuntimeSetup} aria-describedby={titleId}>{item.action.label}</button>
            </div>
          )}
          {target === "guide" && guideFile && (
            <p className="dg-hint"><BookOpen size={13} aria-hidden="true" /> Read <code>{guideFile}</code>{guideSection ? <>, section “{guideSection.replaceAll("-", " ")}”</> : null}, for the steps.</p>
          )}
        </>
      )}
    </li>
  );
}

function ResultView({ result }: { result: RepairRunResult }) {
  const box = useRef<HTMLDivElement>(null);
  // The fix that ran is usually gone from the plan now, with the button that was pressed: keep the keyboard where the answer is.
  useEffect(() => { box.current?.focus(); }, []);
  return (
    <div className="dg-result" data-ok={result.ok} role="status" ref={box} tabIndex={-1}>
      <strong>{result.ok ? "Repair finished" : "Repair did not finish"}</strong>
      {result.results.map(row => (
        <div key={row.actionId} className="dg-result-row" data-state={row.outcome}>
          <span><Chip tone={OUTCOME_TONE[row.outcome]} state={row.outcome}>{OUTCOME_LABEL[row.outcome]}</Chip> <strong>{row.title}</strong></span>
          <span>{row.message}</span>
          {row.details.length > 0 && <ul className="dg-list-plain dg-bullets">{row.details.map((line, index) => <li key={index}>{line}</li>)}</ul>}
          {!row.logged && <span className="dg-hint">This could not be written to the repair log.</span>}
        </div>
      ))}
    </div>
  );
}

function LogView({ entries, problem }: { entries: RepairLogEntry[]; problem: string | null }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <button type="button" className="dg-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
        {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}What repair has done on this PC ({entries.length})
      </button>
      <div id={id} hidden={!open}>
        {problem && <p className="dg-alert" role="alert">{problem}</p>}
        {entries.length === 0 && !problem
          ? <p className="dg-muted">Nothing has been repaired from here yet. Every repair that runs is written to a log next to the setup record.</p>
          : (
            <ul className="dg-log" aria-label="Repair log, newest first">
              {entries.map(entry => (
                <li key={entry.id} data-state={entry.outcome}>
                  <span><Chip tone={OUTCOME_TONE[entry.outcome]} state={entry.outcome}>{OUTCOME_LABEL[entry.outcome]}</Chip> <strong>{entry.title}</strong></span>
                  <span className="dg-when" title={whenTitle(entry.startedAt)}>{formatWhen(entry.startedAt)}</span>
                  <span>{entry.message}</span>
                  {entry.details.map((line, index) => <span key={index} className="dg-muted">{line}</span>)}
                </li>
              ))}
            </ul>
          )}
      </div>
    </>
  );
}

function NeverList({ lines }: { lines: string[] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (lines.length === 0) return null;
  return (
    <>
      <button type="button" className="dg-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
        {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}What repair never does
      </button>
      <div id={id} hidden={!open}>
        <ul className="dg-list-plain dg-bullets">{lines.map((line, index) => <li key={index}>Repair never will {line}.</li>)}</ul>
      </div>
    </>
  );
}

interface SectionProps { heading: { ref: RefObject<HTMLHeadingElement | null>; id: string } }

export function RepairSection({ context, heading, onRuntimeSetup, onRepaired, shown = true }: SectionProps & {
  context: RepairContext; onRuntimeSetup: () => void; onRepaired?: () => void; shown?: boolean;
}) {
  const repair = useRepair(context, onRepaired);
  const [armed, setArmed] = useState<string | null>(null);
  // Kept mounted while another view is on: what was done meanwhile can change the plan, so it is read again on return.
  const wasShown = useRef(shown);
  useEffect(() => {
    if (shown && !wasShown.current && context.connection === "connected" && repair.running === null) void repair.refresh(false);
    wasShown.current = shown;
  }, [shown]); // only the return to the view reads it again
  const { plan } = repair;
  const tone = plan ? planTone(plan) : "idle";
  // The confirmation stays on screen while the fix works, so the person sees it is running; it goes when it ends.
  const run = (item: RepairItem) => { void repair.run([item.id]).then(() => setArmed(null)); };
  const handlers: ItemHandlers = { armed, running: repair.running, onArm: setArmed, onRun: run, onRuntimeSetup };
  return (
    <section className="dg-section" aria-labelledby={heading.id} data-section="repair">
      <div className="dg-item-head">
        <h3 className="dg-h" id={heading.id} ref={heading.ref} tabIndex={-1}>Repair</h3>
        <button type="button" className="dg-btn" onClick={() => { setArmed(null); void repair.refresh(true); }} disabled={repair.loading || repair.running !== null}>
          <RefreshCw size={13} aria-hidden="true" className={repair.loading ? "dg-spin" : undefined} />{repair.loading ? "Checking…" : "Check again"}
        </button>
      </div>
      <p className="dg-hint">Nothing runs until you confirm a repair. <Explain label="About repairs" docs="troubleshooting">Looks at the setup record and the tool checks and lists what could fix what it finds. It never deletes your projects, your recorded runs or the Linux environment.</Explain></p>

      {!plan && repair.loading && <p role="status" className="dg-muted">Checking the app, the service, the runtime and the tools…</p>}
      {!plan && !repair.loading && repair.error && (
        <p role="alert" className="dg-alert">The repair plan could not be read: {repair.error}</p>
      )}
      {plan && (
        <>
          <div className="dg-banner" data-tone={tone === "attention" ? "attention" : tone === "ok" ? "ok" : "idle"} role="status">
            {plan.items.length === 0
              ? <><strong>{tone === "ok" ? "Nothing to repair" : "No repair is proposed"}</strong> {plan.summary}</>
              : <strong>{plan.summary}</strong>}
          </div>
          {plan.busy.length > 0 && (
            <div className="dg-banner" data-tone="working" role="status">
              <strong>Repairs are paused while something is running.</strong>
              <ul className="dg-list-plain dg-bullets">{plan.busy.map((line, index) => <li key={index}>{line}</li>)}</ul>
            </div>
          )}
          {plan.unchecked.length > 0 && (
            <div className="dg-banner" data-tone="idle">
              <strong>Could not be checked, so nothing is assumed about it:</strong>
              <ul className="dg-list-plain dg-bullets">{plan.unchecked.map((line, index) => <li key={index}>{line}</li>)}</ul>
            </div>
          )}
          {plan.items.length > 0 && (
            <ol className="dg-items" aria-label="Proposed fixes">
              {plan.items.map(item => <ItemCard key={item.id} item={item} handlers={handlers} />)}
            </ol>
          )}
        </>
      )}
      {repair.runError && <p role="alert" className="dg-alert">The repair could not be run: {repair.runError}</p>}
      {repair.result && <ResultView result={repair.result} />}
      {plan && <LogView entries={plan.log} problem={plan.logProblem} />}
      {plan && <NeverList lines={plan.never} />}
    </section>
  );
}

// ----------------------------------------------------------------------------------- the bundle

function EntryRow({ entry, checked, onToggle }: { entry: BundleEntry; checked: boolean; onToggle: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useId();
  const body = useId();
  return (
    <li className="dg-entry" data-available={entry.available} data-entry={entry.id}>
      <div className="dg-entry-row">
        <input id={box} type="checkbox" checked={entry.available && checked} disabled={!entry.available} onChange={onToggle} aria-describedby={`${body}-meta`} />
        <label className="dg-entry-label" htmlFor={box}>
          <span className="dg-entry-name">{entry.name}</span>
          <span>{entry.title}</span>
        </label>
      </div>
      <span id={`${body}-meta`} className="dg-redacted">
        {entry.available
          ? <>{formatBytes(entry.bytes)}, {plural(entry.lines, "line", "lines")}. Replaced in this file: {describeRedactions(entry.redactions)}.</>
          : <>Not in the bundle: {entry.reason ?? "nothing to save."}</>}
      </span>
      {entry.available && (
        <>
          <button type="button" className="dg-toggle" aria-expanded={open} aria-controls={body} onClick={() => setOpen(value => !value)}>
            {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}Show the redacted text{entry.previewTruncated ? " (the start of it)" : ""}
          </button>
          <div id={body} hidden={!open}>
            {open && <pre className="dg-pre" tabIndex={0} aria-label={`Redacted text of ${entry.name}`}>{entry.preview}</pre>}
          </div>
        </>
      )}
    </li>
  );
}

function RedactionRules({ preview }: { preview: BundlePreview }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <button type="button" className="dg-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
        {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}What is replaced, and what is not
      </button>
      <div id={id} className="dg-details" hidden={!open}>
        <ul className="dg-rules" aria-label="Redaction rules">
          {preview.redactionRules.map(rule => <li key={rule.id}><span>{rule.label}</span><code>{rule.example}</code></li>)}
        </ul>
        <h5 className="dg-h-sub">Never in a bundle</h5>
        <ul className="dg-list-plain dg-bullets">{preview.never.map((line, index) => <li key={index}>{line}</li>)}</ul>
      </div>
    </>
  );
}

function SavedView({ saved }: { saved: SavedBundle }) {
  const { state, copy } = useCopy();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.focus(); }, []);          // the answer to "Save bundle…", under the button that was pressed
  return (
    <div className="dg-saved" role="status" data-saved="true" ref={box} tabIndex={-1}>
      <strong>{savedSentence(saved)}</strong>
      <div className="dg-path">
        <code>{saved.path}</code>
        <button type="button" className="dg-btn" onClick={() => void copy(saved.path)} aria-label="Copy the path of the saved bundle">
          {state === "copied" ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}{state === "copied" ? "Copied" : "Copy path"}
        </button>
      </div>
      <p><strong>Next:</strong> {saved.nextStep}</p>
      <p className="dg-muted">
        {plural(saved.entries.length, "file", "files")} inside, each with its SHA-256 in manifest.json (manifest digest <code title={saved.manifestSha256}>{shortDigest(saved.manifestSha256)}</code>).
        Open the zip and read it before you share it: redaction works by pattern and is not a guarantee.
      </p>
      {!saved.fromPreview && <p className="dg-hint">The preview had expired, so the bundle was made again from the current state; it can differ slightly from what you saw.</p>}
      {saved.skipped.length > 0 && (
        <>
          <p className="dg-hint">Left out because there was nothing to save:</p>
          <ul className="dg-list-plain dg-bullets">{saved.skipped.map(item => <li key={item.id}><code>{item.id}</code>: {item.reason}</li>)}</ul>
        </>
      )}
    </div>
  );
}

export function BundleSection({ context, heading, onChooseFolder }: SectionProps & {
  context: RepairContext; onChooseFolder: () => Promise<string | null>;
}) {
  const { connection, descriptorPath, appVersion, appRevision } = context;
  const [preview, setPreview] = useState<BundlePreview | null>(null);
  const [include, setInclude] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [folder, setFolder] = useState("");
  const [folderError, setFolderError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<SavedBundle | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const folderId = useId();
  const alive = useRef(true);
  const sequence = useRef(0);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {                                       // a lost connection ends what was shown: the preview is the service's memory
    if (connection === "connected") return;
    sequence.current += 1;
    setPreview(null); setInclude([]); setLoading(false);
  }, [connection]);

  const loadPreview = async () => {
    const id = ++sequence.current;
    setLoading(true); setPreviewError(null); setSaved(null); setSaveError(null);
    try {
      const next = await previewBundle({ descriptorPath, appVersion, appRevision, refresh: true });
      if (id !== sequence.current || !alive.current) return;
      setPreview(next);
      setInclude(defaultInclude(next));
    } catch (reason) {
      if (id === sequence.current && alive.current) { setPreview(null); setPreviewError(messageOf(reason)); }
    } finally {
      if (id === sequence.current && alive.current) setLoading(false);
    }
  };

  const chooseFolder = async () => {
    setFolderError(null);
    try {
      const chosen = await onChooseFolder();
      if (!alive.current) return null;
      if (chosen) { setFolder(chosen); return chosen; }
      setFolderError("No folder was chosen. Where there is no folder dialog (in a browser) type the folder path instead.");
    } catch (reason) {
      if (alive.current) setFolderError(messageOf(reason));
    }
    return null;
  };

  const save = async () => {
    if (!preview) return;
    setSaveError(null); setSaved(null);
    let target = folder.trim();
    if (!target) {
      const chosen = await chooseFolder();
      if (!chosen) { folderInput.current?.focus(); return; }
      target = chosen;
    }
    const problem = folderProblem(target);
    if (problem) { setFolderError(problem); folderInput.current?.focus(); return; }
    setFolderError(null);
    setSaving(true);
    try {
      const result = await saveBundle({
        destination: target, include: includeList(preview, include), previewId: preview.previewId,
        descriptorPath, appVersion, appRevision,
      });
      if (alive.current) setSaved(result);
    } catch (reason) {
      if (alive.current) setSaveError(messageOf(reason));
    } finally {
      if (alive.current) setSaving(false);
    }
  };

  const toggle = (id: string) => setInclude(current => (current.includes(id) ? current.filter(item => item !== id) : [...current, id]));
  const chosen = preview ? includeList(preview, include) : [];

  return (
    <section className="dg-section" aria-labelledby={heading.id} data-section="bundle">
      <h3 className="dg-h" id={heading.id} ref={heading.ref} tabIndex={-1}>Diagnostics bundle</h3>
      <p className="dg-hint">One zip file for a bug report. <Explain label="About the bundle" docs="troubleshooting">Versions, this PC&apos;s facts, the readiness and tool checks, the setup record and log, the toolchain state and recent run records. It never holds your project files, waveforms, layouts, passwords or keys.</Explain></p>
      <p className="dg-hint" data-network="true"><ShieldCheck size={13} aria-hidden="true" /> <Clamp whole text={preview?.network || NETWORK_DEFAULT} label="About sending the bundle" docs="troubleshooting" /></p>
      <div className="dg-actions">
        <button type="button" className="dg-btn dg-btn-primary" onClick={() => void loadPreview()} disabled={loading || connection !== "connected"}>
          {loading ? <><LoaderCircle size={13} aria-hidden="true" className="dg-spin" />Collecting…</> : preview ? "Preview again" : "Preview what would be saved"}
        </button>
      </div>
      {previewError && <p role="alert" className="dg-alert">The preview could not be made: {previewError}</p>}

      {preview && (
        <>
          <p className="dg-banner" data-tone="info" role="status">
            {plural(preview.entries.filter(entry => entry.available).length, "item", "items")} can be saved; {chosen.length} ticked, about {formatBytes(chosenBytes(preview, include))}.
            Read what is in each one before you save: this is exactly what will be written.
          </p>
          <p className="dg-hint">{preview.redactionNotice}</p>
          <ul className="dg-entries" aria-label="Bundle contents">
            {preview.entries.map(entry => (
              <EntryRow key={entry.id} entry={entry} checked={include.includes(entry.id)} onToggle={() => toggle(entry.id)} />
            ))}
          </ul>
          <p className="dg-muted">
            Always in the zip: {preview.alwaysIncluded.map(file => file.name).join(" and ") || "a README and a manifest"}. The manifest lists every file with its size and SHA-256.
          </p>
          <RedactionRules preview={preview} />

          <div className="dg-field">
            <label htmlFor={folderId}>Folder to save the bundle in</label>
            <input
              id={folderId} ref={folderInput} value={folder} spellCheck={false} placeholder="For example C:\Users\you\Documents"
              aria-invalid={folderError ? true : undefined} aria-describedby={folderError ? `${folderId}-error` : undefined}
              onChange={event => { setFolder(event.target.value); setFolderError(null); }}
            />
            {folderError && <span id={`${folderId}-error`} className="dg-hint" role="alert">{folderError}</span>}
          </div>
          <div className="dg-actions">
            <button type="button" className="dg-btn" onClick={() => void chooseFolder()} disabled={saving}>
              <FolderOpen size={13} aria-hidden="true" />Choose folder…
            </button>
            <button type="button" className="dg-btn dg-btn-primary" onClick={() => void save()} disabled={saving || chosen.length === 0}>
              {saving ? <><LoaderCircle size={13} aria-hidden="true" className="dg-spin" />Saving…</> : "Save bundle…"}
            </button>
          </div>
          <p className="dg-muted">{saveSummary(preview, include)} Not inside a project&apos;s .wafersmith folder or the NanoMuck installation: choose Documents or the Desktop.</p>
          {saveError && <p role="alert" className="dg-alert">The bundle could not be saved: {saveError}</p>}
          {saved && <SavedView saved={saved} />}
        </>
      )}
    </section>
  );
}

// ------------------------------------------------------------------------------------- panel

export interface DiagnosticsFocus { section: "repair" | "bundle"; sequence: number }

export interface DiagnosticsPanelProps extends RepairContext {
  /** The folder dialog of the desktop app. Resolves to null when it is cancelled or when there is none (a browser). */
  onChooseFolder: () => Promise<string | null>;
  /** Opens Runtime Setup: where the fixes that need setup, a download or administrator approval are started. */
  onOpenRuntimeSetup: () => void;
  /** Which part to bring forward; a new `sequence` brings it forward again. */
  focus?: DiagnosticsFocus;
  /** A repair ran: read the readiness report and the runtime again. */
  onRepaired?: () => void;
  onClose?: () => void;
  /** False while the panel is kept mounted behind another view. */
  shown?: boolean;
}

export function DiagnosticsPanel({ onChooseFolder, onOpenRuntimeSetup, focus, onRepaired, onClose, shown, ...context }: DiagnosticsPanelProps) {
  const repairHeading = useRef<HTMLHeadingElement>(null);
  const bundleHeading = useRef<HTMLHeadingElement>(null);
  const repairId = useId();
  const bundleId = useId();
  useEffect(() => {
    if (!focus) return;
    const target = focus.section === "bundle" ? bundleHeading.current : repairHeading.current;
    if (!target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: "start" });
  }, [focus?.section, focus?.sequence]);
  return (
    <section className="dg-panel" aria-label="Diagnostics and repair">
      {!onClose ? <PanelTools info="When something does not work: fix what is safe to fix here, or save a redacted bundle for a bug report." infoLabel="About diagnostics and repair" /> : <header className="dg-head">
        <div className="dg-head-text">
          <h2 className="dg-title">Diagnostics and repair</h2>
          <p className="dg-sub">When something does not work: fix what is safe to fix here, or save a redacted bundle for a bug report.</p>
        </div>
        {onClose && <button type="button" className="dg-btn dg-btn-icon" aria-label="Close diagnostics and repair" onClick={onClose}><X size={15} aria-hidden="true" /></button>}
      </header>}
      <RepairSection context={context} heading={{ ref: repairHeading, id: repairId }} onRuntimeSetup={onOpenRuntimeSetup} onRepaired={onRepaired} shown={shown} />
      <BundleSection context={context} heading={{ ref: bundleHeading, id: bundleId }} onChooseFolder={onChooseFolder} />
    </section>
  );
}

/**
 * The panel in a dialog, for when there is no project and so no workspace to dock it in. The dialog has the title and
 * the close button, so the panel is drawn without its own header; the part it was asked to bring into focus keeps
 * focus (the dialog only takes it when nothing inside did).
 */
export function DiagnosticsOverlay({ onClose, ...props }: DiagnosticsPanelProps & { onClose: () => void }) {
  return <Modal open title="Diagnostics and repair" size={880} onClose={onClose}><DiagnosticsPanel {...props} onClose={undefined} /></Modal>;
}
