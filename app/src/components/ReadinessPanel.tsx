import { PanelTools } from "./PanelTools";
import { ErrorState, Loading } from "../ui";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type Ref } from "react";
import {
  BookOpen, ChevronDown, ChevronRight, CircleCheck, CircleX, LoaderCircle, RefreshCw,
  TriangleAlert, X, type LucideIcon,
} from "lucide-react";
import { getPreflight, getReadiness, verifyRuntime } from "../api/readinessClient";
import {
  CHECK_LABEL, GUIDE, GUIDE_FILE, STATE_LABEL, STATE_MEANING, ago, bannerFor, guideFor, guideKey, offlineReport,
  primaryAction, unanswered,
  type Banner, type CheckState, type ComponentState, type OverallState, type Preflight, type ReadinessAction,
  type ReadinessComponent, type ReadinessReport, type VerifyOutcome,
} from "../ide/readiness";
import type { ConnectionState } from "../types";
import "./readiness.css";
import { Clamp, Explain } from "./Prose";
import { Chip, Modal, type ChipStatus } from "../ui";

// Setup readiness (checklist INS-1): the five parts a first build depends on, each with its own
// state, one plain sentence, the evidence behind it and the actions that fix it. The report is made
// by the daemon (daemon/nanomuckd/readiness.py) by probing; this panel only shows it and asks
// for a check, a verification or the Runtime Setup panel. A state is never colour alone: each one
// has an icon and a word.

const OVERALL_ICON: Record<OverallState, LucideIcon> = {
  ready: CircleCheck, attention: TriangleAlert, blocked: CircleX, working: LoaderCircle,
};

/** A silent Linux is asked again after 15 s, 30 s, 1 min, and then every 5 min: a tool can also be broken for good. */
const PAUSES = [1, 2, 4, 20];

function messageOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

// ------------------------------------------------------------------------------------------ hook

export interface PreflightState { status: "idle" | "loading" | "done" | "error"; value: Preflight | null; error: string | null }

export interface ReadinessOptions {
  connection: ConnectionState;
  /** The open project: its PDK is the one checked. */
  descriptorPath?: string;
  /** This window's own build, so the service can match it with its own. */
  appVersion: string;
  appRevision: string;
  /** How often to look again while a setup run is working. */
  pollMs?: number;
}

export interface ReadinessController {
  /** Null until the first answer, and again whenever the service cannot be reached or does not answer. */
  report: ReadinessReport | null;
  error: string | null;
  loading: boolean;
  refresh: (force?: boolean) => Promise<void>;
  /** Linux may have time again, a run has just ended: the pauses between the window's own questions begin anew. */
  askSoon: () => void;
  verify: () => Promise<VerifyOutcome | null>;
  verifying: boolean;
  verifyResult: VerifyOutcome | null;
  preflight: PreflightState;
  runPreflight: (location: string) => Promise<void>;
}

/**
 * Reads readiness when the service connects, whenever the project changes, on request, and every
 * few seconds while a setup run is working. A report is never kept past a failed or lost
 * connection: a stale "ready" would be the one answer worth nothing.
 */
export function useReadiness({ connection, descriptorPath, appVersion, appRevision, pollMs = 3000 }: ReadinessOptions): ReadinessController {
  const [report, setReport] = useState<ReadinessReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<VerifyOutcome | null>(null);
  const [preflight, setPreflight] = useState<PreflightState>({ status: "idle", value: null, error: null });
  const sequence = useRef(0);
  const control = useRef<AbortController | null>(null);
  const asking = useRef(false);
  const [round, setRound] = useState(0);
  const askSoon = useCallback(() => setRound(value => value + 1), []);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; control.current?.abort(); };
  }, []);

  /** `quiet`: the window asks by itself. Nothing on the screen is switched off for it, and no answer leaves the last one standing. */
  const refresh = useCallback(async (force = false, quiet = false) => {
    const id = ++sequence.current;
    control.current?.abort();
    const mine = new AbortController();
    control.current = mine;
    asking.current = true;
    if (!quiet) { setLoading(true); askSoon(); }
    try {
      const next = await getReadiness({ appVersion, appRevision, descriptorPath, refresh: force, byItself: quiet, signal: mine.signal });
      if (id === sequence.current && alive.current) { setReport(next); setError(null); }
    } catch (reason) {
      if (id !== sequence.current || !alive.current || quiet) return;      // superseded or gone: not this request's news
      setReport(null);
      setError(messageOf(reason));
    } finally {
      if (id === sequence.current) { asking.current = false; if (alive.current) setLoading(false); }
    }
  }, [appVersion, appRevision, descriptorPath, askSoon]);

  useEffect(() => {
    if (connection === "connected") { void refresh(); return; }
    asking.current = false; sequence.current += 1;                  // an answer still on its way is stale now
    control.current?.abort();
    setReport(null); setError(null); setLoading(false);
  }, [connection, refresh]);

  const working = report?.overall === "working";
  useEffect(() => {
    if (!working || connection !== "connected") return;
    const timer = window.setInterval(() => void refresh(), pollMs);
    return () => window.clearInterval(timer);
  }, [working, connection, refresh, pollMs]);
  // One slow answer must not stand until somebody looks for it. The wait is longer than the service's own limit of 8 s.
  const slow = unanswered(report);
  useEffect(() => {
    if (!slow || connection !== "connected") return;
    let asked = 0, timer = 0;
    const wait = () => {
      timer = window.setTimeout(() => {
        // Never into a question that is still open: the whole report can take longer than this wait on a slow PC.
        if (!asking.current) { asked += 1; void refresh(true, true); }
        wait();
      }, pollMs * 5 * PAUSES[Math.min(asked, PAUSES.length - 1)]);
    };
    wait();
    return () => window.clearTimeout(timer);
  }, [slow, connection, refresh, pollMs, round]);

  const verify = useCallback(async () => {
    setVerifying(true);
    setVerifyResult(null);
    let outcome: VerifyOutcome | null = null;
    try {
      outcome = await verifyRuntime();
      if (alive.current) setVerifyResult(outcome);
    } catch (reason) {
      if (alive.current) setVerifyResult({ passed: false, message: messageOf(reason), checkedAt: new Date().toISOString(), state: null, evidence: [], missing: [] });
    } finally {
      if (alive.current) setVerifying(false);
    }
    await refresh(true);
    return outcome;
  }, [refresh]);

  const runPreflight = useCallback(async (location: string) => {
    setPreflight(previous => ({ status: "loading", value: previous.value, error: null }));
    try {
      const value = await getPreflight(location);
      if (alive.current) setPreflight({ status: "done", value, error: null });
    } catch (reason) {
      if (alive.current) setPreflight({ status: "error", value: null, error: messageOf(reason) });
    }
  }, []);

  const offline = useMemo(() => connection === "offline" ? offlineReport("The window lost its connection to the service.") : null, [connection]);
  return { report: offline ?? report, error, loading, refresh, askSoon, verify, verifying, verifyResult, preflight, runPreflight };
}

// ------------------------------------------------------------------------------------ pieces

/** The kit chip: the readiness word, and the status that gives it its icon and colour. */
const STATE_STATUS: Record<ComponentState, ChipStatus> = { ready: "passed", attention: "needs-review", blocked: "failed", working: "running", unknown: "not-run" };
const CHECK_STATUS: Record<CheckState, ChipStatus> = { ok: "passed", attention: "needs-review", blocked: "failed", unknown: "not-run" };

function StateChip({ state }: { state: ComponentState }) {
  return <Chip status={STATE_STATUS[state]} label={STATE_LABEL[state]} />;
}

function CheckChip({ state }: { state: CheckState }) {
  return <Chip status={CHECK_STATUS[state]} label={CHECK_LABEL[state]} />;
}

interface ActionHandlers {
  verifying: boolean;
  onAction: (action: ReadinessAction, component: ReadinessComponent) => void;
  onGuide: (component: ReadinessComponent, action: ReadinessAction) => void;
}

function ActionButton({ action, component, primary, handlers }: { action: ReadinessAction; component: ReadinessComponent; primary: boolean; handlers: ActionHandlers }) {
  const busy = action.kind === "verify" && handlers.verifying;
  const guide = action.kind === "open_guide";
  return (
    <button
      type="button"
      className={`rd-btn${primary ? " rd-btn-primary" : ""}`}
      disabled={busy}
      onClick={() => (guide ? handlers.onGuide(component, action) : handlers.onAction(action, component))}
    >
      {busy ? <><LoaderCircle size={13} aria-hidden="true" className="rd-spin" />Verifying…</> : <>{guide && <BookOpen size={13} aria-hidden="true" />}{action.label}</>}
    </button>
  );
}

function GuideRegion({ component, action }: { component: ReadinessComponent; action: ReadinessAction }) {
  // A guide link into this guide opens its section here; one into another document names it.
  const section = guideFor(action.target) ?? (action.target ? null : GUIDE[guideKey(component.id)]);
  return (
    <div className="rd-guide" role="region" aria-label={`About ${component.label}`}>
      {section ? (
        <>
          <h4>{section.title}</h4>
          {section.paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}
          <ul>{section.fixes.map(fix => <li key={fix.when}><strong>{fix.when}.</strong> {fix.what}</li>)}</ul>
          <p className="rd-muted">The same text is in {GUIDE_FILE}.</p>
        </>
      ) : (
        <p>Read <code>{action.target?.split("#")[0]}</code>{action.target?.includes("#") ? <>, section “{action.target.split("#")[1].replaceAll("-", " ")}”</> : null}, for the steps.</p>
      )}
    </div>
  );
}

function ComponentCard({ component, handlers }: { component: ReadinessComponent; handlers: ActionHandlers }) {
  const [open, setOpen] = useState(false);
  const [guide, setGuide] = useState<ReadinessAction | null>(null);
  const detailsId = useId();
  const primary = primaryAction(component);
  const wired: ActionHandlers = { ...handlers, onGuide: (_, action) => setGuide(current => current?.id === action.id ? null : action) };
  return (
    <li className="rd-card" data-state={component.state} data-component={component.id}>
      <div className="rd-card-head">
        <h3 className="rd-card-title">{component.label}</h3>
        <StateChip state={component.state} />
      </div>
      <p className="rd-summary"><Clamp whole text={component.summary} label="About this check" docs="runtimeSetup" /></p>
      {component.actions.length > 0 && (
        <div className="rd-actions">
          {component.actions.map(action => <ActionButton key={action.id} action={action} component={component} primary={action === primary} handlers={wired} />)}
        </div>
      )}
      <button type="button" className="rd-toggle" aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen(value => !value)}>
        {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
        Details{component.evidence.length > 0 ? ` (${component.evidence.length})` : ""}
      </button>
      <div id={detailsId} className="rd-details" hidden={!open}>
        {component.detail && <p>{component.detail}</p>}
        {component.evidence.length > 0
          ? <dl className="rd-evidence">{component.evidence.map((row, index) => <div key={`${row.label}-${index}`}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}</dl>
          : <p className="rd-muted">No evidence was recorded for this part.</p>}
      </div>
      {guide && <GuideRegion component={component} action={guide} />}
    </li>
  );
}

/** `folded`: this is not the time before a setup. The check is then folded, and nothing in it speaks of a setup that could start. */
function PreflightSection({ state, folded, location, setLocation, onRun, onUse }: { state: PreflightState; folded: boolean; location: string; setLocation: (location: string) => void; onRun: (location: string) => void; onUse?: (location: string) => void }) {
  const [why, setWhy] = useState(false);
  const inputId = useId();
  const value = state.value;
  const body = (
    <>
      <p className="rd-muted">Reads facts only: nothing is installed or changed. <Explain label="About the PC check" docs="runtimeSetup">Looks at Windows, WSL, virtualization, the folder, free disk space, memory and proxy settings.</Explain></p>
      <div className="rd-field">
        <label htmlFor={inputId}>Folder for the Linux disk</label>
        <input id={inputId} value={location} onChange={event => setLocation(event.target.value)} placeholder={value?.suggestedLocation || "Leave empty to use the suggested folder"} spellCheck={false} />
      </div>
      <div className="rd-actions">
        <button type="button" className="rd-btn" onClick={() => onRun(location)} disabled={state.status === "loading"}>
          {state.status === "loading" ? <><LoaderCircle size={13} aria-hidden="true" className="rd-spin" />Checking this PC…</> : "Check this PC"}
        </button>
        {value && value.suggestedLocation && location !== value.suggestedLocation && (
          <button type="button" className="rd-btn" onClick={() => setLocation(value.suggestedLocation)}>Use the suggested folder</button>
        )}
        {value?.alternativeLocation && location !== value.alternativeLocation && (
          <button type="button" className="rd-btn" onClick={() => setLocation(value.alternativeLocation!)}>Use {value.alternativeLocation} (more room)</button>
        )}
      </div>
      {state.status === "error" && <p role="alert" className="rd-alert">{state.error}</p>}
      {value && (
        <>
          {!folded && <p className="rd-pre-summary" role="status" data-can-start={value.canStart}>{value.summary}</p>}
          {!folded && onUse && value.canStart && value.location && (
            <div className="rd-actions">
              <button type="button" className="rd-btn rd-btn-primary" title={value.location} onClick={() => onUse(value.location)}>Continue to Runtime Setup with this folder</button>
            </div>
          )}
          <ul className="rd-checks" aria-label="PC checks">
            {value.checks.map(check => (
              <li key={check.id} className="rd-check" data-state={check.state}>
                <div className="rd-card-head"><strong>{check.label}</strong><CheckChip state={check.state} /></div>
                <p className="rd-value">{check.value}</p>
                <p>{check.message}</p>
                <p className="rd-next"><strong>Next:</strong> {check.nextStep}</p>
              </li>
            ))}
          </ul>
          <button type="button" className="rd-toggle" aria-expanded={why} onClick={() => setWhy(open => !open)}>
            {why ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}How the disk minimum was worked out
          </button>
          {why && <p className="rd-muted">{value.minimumDerivation}</p>}
        </>
      )}
    </>
  );
  return folded ? <details className="rd-section"><summary className="rd-fold">Check this PC again</summary>{body}</details>
    : <section className="rd-section" aria-labelledby={`${inputId}-title`}><h3 id={`${inputId}-title`} className="rd-h">Check this PC before installing</h3>{body}</section>;
}

function Legend() {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <section className="rd-section">
      <button type="button" className="rd-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
        {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}What the states mean
      </button>
      <dl id={id} className="rd-legend" hidden={!open}>
        {(Object.keys(STATE_LABEL) as ComponentState[]).map(state => <div key={state}><dt><StateChip state={state} /></dt><dd>{STATE_MEANING[state]}</dd></div>)}
      </dl>
    </section>
  );
}

// ------------------------------------------------------------------------------------- panel

export interface ReadinessPanelProps {
  report: ReadinessReport | null;
  error?: string | null;
  loading?: boolean;
  verifying?: boolean;
  verifyResult?: VerifyOutcome | null;
  preflight?: PreflightState;
  onRefresh: () => void;
  /** Run an action that is not a guide link: open Runtime Setup, repair, or verify. */
  onAction: (action: ReadinessAction, component: ReadinessComponent) => void;
  onPreflight?: (location: string) => void;
  /** The folder a passing PC check was made for, carried into Runtime Setup (it only opens it: nothing is installed). */
  onUseLocation?: (location: string) => void;
  onClose?: () => void;
  /** The panel's own element, for the dialog that starts there. */
  panelRef?: Ref<HTMLElement>;
}

function OverallBanner({ banner, handlers }: { banner: Banner; handlers: ActionHandlers }) {
  const Icon = OVERALL_ICON[banner.tone];
  return (
    <div className="rd-overall" data-tone={banner.tone} role="status">
      <Icon size={20} aria-hidden="true" className={banner.tone === "working" ? "rd-spin" : undefined} />
      <div className="rd-overall-text">
        <h3>{banner.title}</h3>
        <p>{banner.message}</p>
      </div>
      {banner.action && banner.component && banner.action.kind !== "open_guide" && (
        <ActionButton action={banner.action} component={banner.component} primary handlers={handlers} />
      )}
    </div>
  );
}

export function ReadinessPanel({ report, error = null, loading = false, verifying = false, verifyResult = null, preflight, onRefresh, onAction, onPreflight, onUseLocation, onClose, panelRef }: ReadinessPanelProps) {
  const handlers: ActionHandlers = { verifying, onAction, onGuide: () => undefined };
  const banner = report ? bannerFor(report) : null;
  // Only "blocked" says that the Linux part is not there. "Unknown" is mostly an installed one that answers late, "working" a setup that runs.
  const linux = report?.components.find(component => component.id === "runtime")?.state, folded = linux !== undefined && linux !== "blocked";
  const [location, setLocation] = useState(""); // here, so that a typed folder stays when the check is folded or opened
  // Until the first answer nobody knows whether the Linux part is there: nothing is shown that would go away again.
  const check = onPreflight && preflight && (report || error || !loading) && <PreflightSection state={preflight} folded={folded} location={location} setLocation={setLocation} onRun={onPreflight} onUse={onUseLocation} />;
  return (
    <section className="rd-panel" aria-label="Setup readiness" ref={panelRef} tabIndex={panelRef ? -1 : undefined}>
      {!onClose ? <PanelTools>
        <span className="strip-status">{report ? `Checked ${ago(report.checkedAt)}` : loading ? "Checking…" : "Not checked yet"}</span>
        <button type="button" className="rd-btn" onClick={onRefresh} disabled={loading}>
          <RefreshCw size={13} aria-hidden="true" className={loading ? "rd-spin" : undefined} />{loading ? "Checking…" : "Check again"}
        </button>
      </PanelTools> : <header className="rd-head">
        <div className="rd-head-text">
          <h2 className="rd-title">Setup readiness</h2>
          <p className="rd-sub">{report ? `Checked ${ago(report.checkedAt)}` : loading ? "Checking…" : "Not checked yet"}</p>
        </div>
        <div className="rd-head-actions">
          <button type="button" className="rd-btn" onClick={onRefresh} disabled={loading}>
            <RefreshCw size={13} aria-hidden="true" className={loading ? "rd-spin" : undefined} />{loading ? "Checking…" : "Check again"}
          </button>
          {onClose && <button type="button" className="rd-btn rd-btn-icon" aria-label="Close setup readiness" onClick={onClose}><X size={15} aria-hidden="true" /></button>}
        </div>
      </header>}
      {banner && <OverallBanner banner={banner} handlers={handlers} />}
      {!report && loading && <Loading label="Checking the app, the service, the runtime, the tools and the PDK…" rows={5} />}
      {!report && !loading && error && <ErrorState what={`Setup readiness could not be read: ${error}`} impact="Nothing about this PC is shown as ready." next="Check that the service is running, then retry." onRetry={onRefresh} />}
      {verifyResult && <p role="status" className="rd-verify" data-passed={verifyResult.passed}>{verifyResult.passed ? "Verified. " : "Not verified. "}{verifyResult.message}</p>}
      {report && (
        <ol className="rd-list" aria-label="Setup components">
          {report.components.map(component => <ComponentCard key={component.id} component={component} handlers={handlers} />)}
        </ol>
      )}
      {!folded && check}
      <Legend />
      {folded && check}
    </section>
  );
}

/** The panel in a dialog, for when there is no project and so no workspace to dock it in. The dialog has the title and the close button. */
export function ReadinessOverlay({ onClose, ...props }: ReadinessPanelProps & { onClose: () => void }) {
  // It opens at its headline: the first field of the panel is far down, and focus there would scroll the headline away.
  const panel = useRef<HTMLElement>(null);
  return <Modal open title="Setup readiness" size={640} initialFocus={panel} onClose={onClose}><ReadinessPanel {...props} panelRef={panel} onClose={undefined} /></Modal>;
}

// ------------------------------------------------------------------------------------ banner

export interface SetupBannerProps {
  report: ReadinessReport | null;
  /** Set when the service answered but the readiness check could not be read. */
  error?: string | null;
  /** Show the full panel. */
  onOpen: () => void;
  onAction: (action: ReadinessAction, component: ReadinessComponent) => void;
  onRefresh: () => void;
}

/**
 * The compact "Setup" banner for the welcome screen and the dashboard: shown only while the
 * overall state is not ready, with the one next step. It says nothing before the first answer
 * rather than guess.
 */
export function SetupBanner({ report, error = null, onOpen, onAction, onRefresh }: SetupBannerProps) {
  if (!report && !error) return null;
  const banner: Banner = report ? bannerFor(report) : {
    tone: "attention", title: "Could not read the setup status", message: error ?? "", component: null, action: null,
  };
  if (banner.tone === "ready") return null;
  const Icon = OVERALL_ICON[banner.tone];
  const action = banner.action && banner.component && banner.action.kind !== "open_guide" ? banner.action : null;
  return (
    <section className="rd-banner" aria-label="Setup" data-tone={banner.tone}>
      <Icon size={18} aria-hidden="true" className={banner.tone === "working" ? "rd-spin" : undefined} />
      <div className="rd-banner-text" aria-live="polite">
        <strong><span className="rd-eyebrow">Setup</span> {banner.title}</strong>
        <span>{banner.message}</span>
      </div>
      <div className="rd-banner-actions">
        {action && banner.component
          ? <button type="button" className="rd-btn rd-btn-primary" onClick={() => onAction(action, banner.component!)}>{action.label}</button>
          : <button type="button" className="rd-btn rd-btn-primary" onClick={onRefresh}>Check again</button>}
        <button type="button" className="rd-btn" onClick={onOpen}>Details</button>
      </div>
    </section>
  );
}
