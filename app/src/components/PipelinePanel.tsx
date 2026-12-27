import { askToStop, lasted, stopName, type StopRun } from "../ide/askToStop";
import { whenTitle } from "../ide/dates";
import { notStarted } from "../ide/startQuestion";
import { timingRunWords } from "../ide/timingRun";
import { severalTests } from "../ide/testList";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleDashed, CircleHelp, CircleMinus, CircleSlash, CircleStop, CircleX,
  Clock, History, Info, LoaderCircle, Play, RefreshCw, SkipForward, Square, TriangleAlert, X,
  type LucideIcon,
} from "lucide-react";
import { api } from "../api/client";
import { RequestError } from "../api/requestError";
import type { EvidenceSelector, ProjectInfo } from "../types";
import { stageSelector } from "../ide/evidence";
import {
  CHECK_STATUS_LABEL, EXTERNAL_STATUS_LABEL, OUTCOME_LABEL, PIPELINE_POLL_MS, RECORD_STATUS_LABEL,
  RECORD_STATUS_DETAIL, RECORD_STATUS_NOTE, TIMING_RUN_NOTE, STATE_LABEL, STATE_MEANING, STATE_MEANING_MORE, STATE_ORDER, STEP_STATE_LABEL, STOP_AFTER_OPTIONS,
  checkCountSummary, checkTone, countsFrom, describeOutcome, describeRun, displayStages, effectiveStatus, firstFailure, formatBytes, formatMetric, runProgress,
  formatSeconds, formatWhen, hasNoRun, isLive, messageLines, orderedOutcomes, orderedTools, partialRun, plainDetail, timedDetail,
  recordTone, roleLabel, runSeconds, runningStage, shortHash, stageSeconds, staleReason, stateCounts,
  splitQuoted, stateTone, stepTone, stopAfterLabel,
  type ExternalRecord, type OutcomeState, type PipelineManifest, type PipelineOutcome, type PipelineRecord,
  type PipelineRunSummary, type PipelineStage, type RecordStatus, type StageState, type Tone,
} from "../ide/pipeline";
import { Chip as KitChip, type ChipStatus } from "../ui";
import { CopyCommand, SettingsDigest } from "./CopyCommand";
import "./pipeline.css";
import { EarlierRunsNote, useEarlierRunCount } from "./EarlierRuns";
import { Clamp, Explain } from "./Prose";
import { clampWords } from "../ide/prose";
import { Help } from "./FieldHelp";

// The RTL-to-GDS pipeline panel: run controls, what every stage did, the files that belong to the
// run, the three separate outcomes, the exact tools and technology, and the layout. The record
// is built by the daemon (daemon/nanomuckd/pipeline.py) from the run's own files, so a past
// run reopens without running anything. This panel only reads it and starts or cancels a run.

export interface PipelineArtifactRef { name: string; path: string; mediaType: string }

export interface PipelinePanelProps {
  /** Bumped by the Run options command: the options open and take the focus, once (then onOptionsShown). */
  optionsRequest?: number;
  onOptionsShown?: () => void;
  /** Bumped when a build starts and by "Watch build": the running build is shown, whatever was chosen before, once (then onFollowed). */
  followRequest?: number;
  onFollowed?: () => void;
  project: Pick<ProjectInfo, "descriptorPath" | "descriptor">;
  /** Changes when the daemon reports an event; the panel then re-reads the record. */
  revision?: string;
  /** The newest runs of the project, also those that have ended: what each is, the step it was asked to stop after, and whether it was told to stop. */
  runs?: readonly StopRun[];
  /** Open a file of a run in the output viewer (the in-IDE GDS viewer for a .gds file). */
  onOpenArtifact: (jobId: string, artifact: PipelineArtifactRef) => void;
  onInspectSteps?: (jobId: string) => void;
  /** Open the report of a failed stage's finding from the saved run, at the line the tool's output names (reads files; runs nothing). */
  onOpenEvidence?: (jobId: string, selector: EvidenceSelector) => void;
  onOpenNative?: (path: string) => void;
  /** Open a project source file: the inputs stage lists the files a run was built from. */
  onOpenSource?: (path: string) => void;
  /**
   * Runs before a run starts, like every other run action of the IDE: the app saves the open editor buffer here
   * so the run builds what is on screen, not the file on disk (UI-02). A rejection stops the run and is shown.
   */
  beforeAction?: () => Promise<void>;
}

/** Revision-triggered re-reads are spaced out: a running build reports many events a second. */
const REVISION_THROTTLE_MS = 2000;

const STATE_ICON: Record<StageState | OutcomeState, LucideIcon> = {
  passed: CircleCheck, review: TriangleAlert, failed: CircleX, running: LoaderCircle, pending: Clock,
  unknown: CircleHelp, cancelled: CircleStop, skipped: SkipForward, not_reached: CircleSlash, not_run: CircleDashed,
  not_applicable: CircleMinus, not_established: CircleSlash, self_reported: CircleAlert,
};

function messageOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

/** Pipeline states on the kit chip: the tone picks one of its six statuses (icon and colour), the words stay the pipeline's own. */
const CHIP_STATUS: Record<Tone, ChipStatus> = { ok: "passed", warn: "needs-review", bad: "failed", busy: "running", idle: "not-run" };

function Chip({ tone, state, big, children }: { tone: Tone; state?: string; big?: boolean; children: string }) {
  return <KitChip status={state === "stale" ? "out-of-date" : CHIP_STATUS[tone]} label={children} className={`pl-chip${big ? " pl-chip-big" : ""}`} />;
}

function TryNext({ hint }: { hint: string | null | undefined }) {
  return hint ? <p className="pl-try"><strong>What to try:</strong> <Clamp text={hint} limit={9} label="More about what to try" docs="troubleshooting" /></p> : null;
}

/** LibreLane's own words, one of its lines per row. */
function Quote({ lines }: { lines: string[] }) {
  return (
    <blockquote className="pl-quote">
      <span className="pl-quote-by">LibreLane says:</span>
      {lines.map((line, index) => <span key={index} className="pl-quote-line">{line}</span>)}
    </blockquote>
  );
}

// --- stages ---------------------------------------------------------------------------------

function StageBody({ id, stage, onOpenArtifact, onOpenSource, onInspectSteps, onOpenEvidence }: {
  id: string; stage: PipelineStage;
  onOpenArtifact: PipelinePanelProps["onOpenArtifact"];
  onOpenSource?: PipelinePanelProps["onOpenSource"];
  onInspectSteps?: PipelinePanelProps["onInspectSteps"];
  onOpenEvidence?: PipelinePanelProps["onOpenEvidence"];
}) {
  const projectFiles = stage.id === "inputs"; // these live in the project, not in a run folder
  const detail = plainDetail(stage);
  return (
    <div className="pl-stage-body" id={id}>
      <p className="pl-meaning"><Clamp text={stage.meaning} label="More about this stage" docs="rtlToGds" /></p>
      {detail && <p className="pl-detail" data-tone={stateTone(stage.state)}><Clamp text={detail} label="More about this result" docs="rtlToGds" /></p>}
      {stage.stale && (
        <p className="pl-note" data-tone="warn">
          Out of date ({stage.stale}): this result describes an earlier state of the project.
        </p>
      )}
      <TryNext hint={stage.hint} />

      {stage.tests && (
        <>
          <h4 className="pl-sub">Tests</h4>
          <ul className="pl-checks">
            {stage.tests.map(test => (
              <li key={test.name} data-tone={stateTone(test.state)}>
                <span className="pl-check-head">
                  <Chip tone={stateTone(test.state)} state={test.state}>{STATE_LABEL[test.state] ?? test.state}</Chip>
                  <strong>{test.name}</strong>
                </span>
                {test.detail && <span className="pl-check-detail"><Clamp text={test.detail} label={`What ${test.name} said`} docs="rtlToGds" /></span>}
              </li>
            ))}
          </ul>
        </>
      )}

      {stage.metrics.length > 0 && (
        <>
          <h4 className="pl-sub">Metrics</h4>
          <dl className="pl-metrics">
            {stage.metrics.map(metric => (
              <div key={metric.key}><dt>{metric.label}</dt><dd>{formatMetric(metric)}</dd></div>
            ))}
          </dl>
        </>
      )}

      {stage.checks.length > 0 && (
        <>
          <h4 className="pl-sub">Checks</h4>
          <ul className="pl-checks">
            {stage.checks.map((check, index) => (
              <li key={`${check.id ?? "check"}:${index}`} data-tone={checkTone(check.status)}>
                <span className="pl-check-head">
                  <Chip tone={checkTone(check.status)} state={check.status ?? "none"}>
                    {check.status ? CHECK_STATUS_LABEL[check.status] : "No result"}
                  </Chip>
                  <strong>{check.label ?? check.id}</strong>
                  {!check.required && <span className="pl-tag" title="Not required for the build to be accepted">Advisory</span>}
                </span>
                {check.detail && <span className="pl-check-detail">{check.detail}</span>}
                <TryNext hint={check.hint} />
              </li>
            ))}
          </ul>
        </>
      )}

      {stage.steps.length > 0 && (
        <>
          <h4 className="pl-sub">Steps</h4>
          <ol className="pl-steps">
            {stage.steps.map(step => (
              <li key={step.index} data-state={step.state} data-tone={stepTone(step.state)}>
                <span className="pl-step-row">
                  <span className="pl-step-name">{step.name}</span>
                  <span className="pl-step-state">{STEP_STATE_LABEL[step.state]}</span>
                  {step.seconds !== null && <span className="pl-step-time">{formatSeconds(step.seconds)}</span>}
                </span>
                {step.message && <Quote lines={messageLines(step.message)} />}
                {step.hint && step.hint !== stage.hint && <TryNext hint={step.hint} />}
              </li>
            ))}
          </ol>
        </>
      )}

      {stage.artifacts.length > 0 && (
        <>
          <h4 className="pl-sub">{projectFiles ? "Files this run was built from" : "Files from this run"}</h4>
          <ul className="pl-artifacts">
            {stage.artifacts.map((artifact, index) => {
              const jobId = artifact.jobId ?? stage.jobId;
              const openable = projectFiles ? Boolean(onOpenSource) : Boolean(jobId);
              const where = artifact.step ? `${artifact.step} / ` : "";
              const meta = [roleLabel(artifact.role), artifact.step, formatBytes(artifact.bytes),
                projectFiles && artifact.sha256 ? `sha256 ${shortHash(artifact.sha256)}` : ""].filter(Boolean).join(" · ");
              return (
                <li key={`${artifact.path}:${index}`}>
                  <span className="pl-art-main">
                    <span className="pl-art-name" title={artifact.path}>{artifact.name}</span>
                    <span className="pl-art-meta">{meta}</span>
                  </span>
                  {openable && (
                    <button type="button" className="pl-btn pl-btn-small" aria-label={`Open ${where}${artifact.name}`}
                      onClick={() => {
                        if (projectFiles) onOpenSource?.(artifact.path);
                        else if (jobId) onOpenArtifact(jobId, { name: artifact.name, path: artifact.path, mediaType: artifact.mediaType });
                      }}>Open</button>
                  )}
                </li>
              );
            })}
          </ul>
          {stage.artifactsTruncated > 0 && <p className="pl-more">+{stage.artifactsTruncated} more not listed here</p>}
        </>
      )}

      {stage.jobId && ((onOpenEvidence && stage.state === "failed") || (onInspectSteps && stage.steps.length > 0)) && (
        <div className="pl-actions">
          {onOpenEvidence && stage.state === "failed" && (
            <button type="button" className="pl-btn pl-btn-primary" aria-label={`Open evidence for ${stage.label}`}
              title="Open the report of this failure from the saved run. Nothing is rerun."
              onClick={() => onOpenEvidence(stage.jobId as string, stageSelector(stage))}>Open evidence</button>
          )}
          {onInspectSteps && stage.steps.length > 0 && (
            <button type="button" className="pl-btn" aria-label={`Inspect steps of ${stage.label}`}
              onClick={() => onInspectSteps(stage.jobId as string)}>Inspect steps</button>
          )}
        </div>
      )}
    </div>
  );
}

function StageItem({ stage, open, onToggle, toggleRef, ...handlers }: {
  stage: PipelineStage; open: boolean; onToggle: () => void;
  toggleRef: (element: HTMLButtonElement | null) => void;
  onOpenArtifact: PipelinePanelProps["onOpenArtifact"];
  onOpenSource?: PipelinePanelProps["onOpenSource"];
  onInspectSteps?: PipelinePanelProps["onInspectSteps"];
  onOpenEvidence?: PipelinePanelProps["onOpenEvidence"];
}) {
  const bodyId = useId();
  const Glyph = STATE_ICON[stage.state] ?? CircleDashed; // a state this build does not know still renders
  const seconds = stageSeconds(stage);
  return (
    <li className="pl-stage" data-stage={stage.id} data-state={stage.state} data-tone={stateTone(stage.state)}>
      <button type="button" className="pl-stage-toggle" ref={toggleRef} aria-expanded={open}
        aria-controls={open ? bodyId : undefined} onClick={onToggle}>
        <span className="pl-stage-glyph">
          <Glyph size={18} aria-hidden="true" className={stage.state === "running" ? "pl-spin" : undefined} />
        </span>
        <span className="pl-stage-label">{stage.label}</span>
        <span className="pl-stage-state">
          <Chip tone={stateTone(stage.state)} state={stage.state}>{STATE_LABEL[stage.state] ?? stage.state}</Chip>
          {seconds !== null && <span className="pl-stage-time">{formatSeconds(seconds)}</span>}
        </span>
        {!open && stage.detail && <span className="pl-stage-detail">{clampWords(timedDetail(stage)).line}</span>}
        <span className="pl-stage-chev" aria-hidden="true">{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>
      </button>
      {open && <StageBody id={bodyId} stage={stage} {...handlers} />}
    </li>
  );
}

// --- outcomes -------------------------------------------------------------------------------

function OutcomeCard({ outcome, children }: { outcome: PipelineOutcome; children?: ReactNode }) {
  const headingId = useId();
  const detail = splitQuoted(outcome.detail); // LibreLane's lines are shown as a quote, not run together
  return (
    <article className="pl-outcome" data-outcome={outcome.id} data-state={outcome.state}
      data-tone={stateTone(outcome.state)} aria-labelledby={headingId}>
      <header className="pl-outcome-head">
        <h4 id={headingId}>{outcome.label}</h4>
        <Chip tone={stateTone(outcome.state)} state={outcome.state}>
          {outcome.missed && outcome.state === "review" ? "Completed, needs review" : OUTCOME_LABEL[outcome.state] ?? outcome.state}
        </Chip>
      </header>
      <p className="pl-outcome-detail"><Clamp text={detail.head} label="More about this result" docs="rtlToGds" /></p>
      {detail.lines.length > 0 && <Quote lines={detail.lines} />}
      {children}
      <p className="pl-outcome-meaning"><Clamp text={outcome.meaning} label="More about this question" docs="rtlToGds" /></p>
    </article>
  );
}

function ExternalOutcome({ outcome, record, descriptorPath, onSaved }: {
  outcome: PipelineOutcome; record: PipelineRecord; descriptorPath: string; onSaved: () => void;
}) {
  const saved: ExternalRecord | null = outcome.record ?? null;
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<ExternalRecord["status"]>(saved?.status ?? "submitted");
  const [reference, setReference] = useState(saved?.reference ?? "");
  const [notes, setNotes] = useState(saved?.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const jobId = record.jobs.build;
  // The daemon refuses an outcome for a build that did not finish (HTTP 400): say so up front, with the reason.
  const unfinished = record.buildStatus === "cancelled" ? "was cancelled"
    : record.buildStatus === "interrupted" ? "was interrupted when the daemon stopped" : null;
  const blocked = !jobId ? "This run has no build to attach an outcome to."
    : record.buildStatus === "queued" ? "The build waits in line."
    : isLive(record) || record.buildStatus === "running" ? "The build is still running."
      : unfinished ? `The build ${unfinished}, so it never finished: only a finished build can carry an outcome from an operator.`
        : null;
  const layoutChanged = outcome.stale === true;
  const designChanged = record.stale;

  const submit = async () => {
    if (!jobId) return;
    setBusy(true); setError(null); setDone(false);
    try {
      await api.recordExternalOutcome(descriptorPath, jobId, status, reference, notes);
      setDone(true); setOpen(false);
      onSaved();
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <OutcomeCard outcome={outcome}>
      <p className="pl-warning"><TriangleAlert size={14} aria-hidden="true" /> Self-reported: NanoMuck cannot verify this.</p>
      {saved && (
        <dl className="pl-dl pl-recorded">
          <div><dt>Status</dt><dd>{EXTERNAL_STATUS_LABEL[saved.status]}</dd></div>
          <div><dt>Reference</dt><dd>{saved.reference || "None given"}</dd></div>
          {saved.notes && <div><dt>Notes</dt><dd>{saved.notes}</dd></div>}
          <div><dt>Recorded</dt><dd title={whenTitle(saved.recordedAt)}>{formatWhen(saved.recordedAt)} by you, not verified by NanoMuck</dd></div>
          {saved.gdsSha256 && <div><dt>Layout it was recorded for</dt><dd><code title={saved.gdsSha256}>{shortHash(saved.gdsSha256)}</code></dd></div>}
        </dl>
      )}
      {layoutChanged && (
        <p className="pl-note" data-tone="warn">
          The layout changed after this was recorded: the decision describes an older GDS, not the one in this run.
        </p>
      )}
      {designChanged && (
        <p className="pl-note" data-tone="warn">
          Your design changed since this run ({designChanged}), so a recorded decision may not describe the files you have now.
        </p>
      )}
      {done && <p className="pl-note" data-tone="idle" role="status">Recorded as self-reported.</p>}
      <div className="pl-actions">
        <button type="button" className="pl-btn" aria-expanded={open} aria-controls={open ? formId : undefined}
          onClick={() => setOpen(value => !value)}>
          {saved ? "Update the recorded outcome" : "Record an outcome from the operator"}
        </button>
      </div>
      {open && (
        <form id={formId} className="pl-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
          <Help id="record.status"><label className="pl-field"><span>Status</span>
            <select value={status} onChange={event => setStatus(event.target.value as ExternalRecord["status"])}>
              {(Object.keys(EXTERNAL_STATUS_LABEL) as ExternalRecord["status"][]).map(value => (
                <option key={value} value={value}>{EXTERNAL_STATUS_LABEL[value]}</option>
              ))}
            </select>
          </label></Help>
          <Help id="record.reference"><label className="pl-field"><span>Reference (submission, ticket or shuttle id)</span>
            <input type="text" maxLength={300} value={reference} onChange={event => setReference(event.target.value)} />
          </label></Help>
          <Help id="record.notes"><label className="pl-field"><span>Notes</span>
            <textarea rows={3} maxLength={2000} value={notes} onChange={event => setNotes(event.target.value)} />
          </label></Help>
          {blocked && <p className="pl-note" data-tone="idle">{blocked}</p>}
          {error && <p className="pl-alert" role="alert"><CircleAlert size={14} aria-hidden="true" /> <span>{error}</span></p>}
          <div className="pl-actions">
            <button type="submit" className="pl-btn pl-btn-primary" disabled={busy || blocked !== null}>Save self-reported outcome</button>
          </div>
        </form>
      )}
    </OutcomeCard>
  );
}

function Outcomes({ record, descriptorPath, onSaved }: {
  record: PipelineRecord; descriptorPath: string; onSaved: () => void;
}) {
  const headingId = useId();
  return (
    <section className="pl-section" aria-labelledby={headingId}>
      <h3 id={headingId} className="pl-h">Outcomes</h3>
      <p className="pl-lead">
        Three questions, three answers. <Explain label="About the three outcomes" docs="rtlToGds">A passing build is not a passing target
        precheck, and neither one means that a foundry or shuttle operator has accepted the chip.</Explain>
      </p>
      <div className="pl-outcomes">
        {orderedOutcomes(record).map(outcome => {
          if (outcome.id === "external") {
            return <ExternalOutcome key={`${outcome.id}:${record.jobs.build ?? ""}`} outcome={outcome} record={record}
              descriptorPath={descriptorPath} onSaved={onSaved} />;
          }
          const counts = checkCountSummary(outcome.counts);
          const stale = staleReason(outcome.stale);
          return (
            <OutcomeCard key={outcome.id} outcome={outcome}>
              {outcome.id === "build" && counts && <p className="pl-outcome-extra">Checks recorded: {counts}</p>}
              {outcome.id === "target" && outcome.target && <p className="pl-outcome-extra">Shuttle: <strong>{outcome.target}</strong></p>}
              <TryNext hint={outcome.hint ?? outcome.check?.hint} />
              {stale && <p className="pl-note" data-tone="warn">Out of date ({stale}): this result describes an earlier state of the project.</p>}
            </OutcomeCard>
          );
        })}
      </div>
    </section>
  );
}

// --- tools, technology and layout -----------------------------------------------------------

function ToolsAndTechnology({ record, onOpenArtifact }: { record: PipelineRecord; onOpenArtifact?: PipelinePanelProps["onOpenArtifact"] }) {
  const headingId = useId();
  // UX-7: the resolved configuration the build ran with is among the stage files, role "config".
  const config = record.stages.flatMap(stage => stage.artifacts).find(artifact => artifact.role === "config");
  const owner = config?.jobId ?? record.jobs.build;
  const onShowSettings = config && owner && onOpenArtifact
    ? () => onOpenArtifact(owner, { name: config.name, path: config.path, mediaType: config.mediaType })
    : undefined;
  const tools = orderedTools(record.tools ?? {});
  const tech = record.technology;
  return (
    <section className="pl-section" aria-labelledby={headingId}>
      <h3 id={headingId} className="pl-h">Tools and technology</h3>
      <h4 className="pl-sub">Tools (exact versions recorded with this run)</h4>
      {tools.length === 0
        ? <p className="pl-muted">No tool versions were recorded with this run.</p>
        : <dl className="pl-dl pl-tools">{tools.map(tool => <div key={tool.key}><dt>{tool.label}</dt><dd>{tool.version}</dd></div>)}</dl>}
      <h4 className="pl-sub">Technology</h4>
      <dl className="pl-dl">
        <div><dt>PDK and cell library</dt><dd>{[tech.pdk, tech.scl].filter(Boolean).join(" / ") || "Not set"}</dd></div>
        <div><dt>Flow</dt><dd>{tech.flow}</dd></div>
        {tech.known && tech.title && <div><dt>Technology</dt><dd>{tech.title}{tech.process ? ` (${tech.process})` : ""}</dd></div>}
        {tech.known && tech.status && <div><dt>Node status</dt><dd>{tech.status}{tech.fabricable === false ? ", not for fabrication" : ""}</dd></div>}
        {tech.digital && <div><dt>Digital flow</dt><dd>{tech.digital.status}: {tech.digital.detail}</dd></div>}
        <div><dt>Pinned PDK revision</dt><dd>{tech.pinnedRevision ? <code title={tech.pinnedRevision}>{shortHash(tech.pinnedRevision)}</code> : "Not pinned"}</dd></div>
        <div><dt>PDK recorded with this run</dt><dd>{tech.recordedPdk ?? "Not recorded"}</dd></div>
        {tech.foundryDeck && <div><dt>Foundry DRC deck</dt><dd>{tech.foundryDeck}</dd></div>}
      </dl>
      {!tech.known && <p className="pl-note" data-tone="idle">This PDK is not in NanoMuck's table of process nodes, so no node details are shown.</p>}
      {tech.scope && <p className="pl-note" data-tone="warn">{tech.scope}</p>}
      {tech.notes && tech.notes.length > 0 && <ul className="pl-notes">{tech.notes.map(note => <li key={note}>{note}</li>)}</ul>}
      {tech.checksRecorded && tech.checksRecorded.length > 0 && (
        <details className="pl-details">
          <summary>Checks recorded with this run ({tech.checksRecorded.length})</summary>
          <p className="pl-code">{tech.checksRecorded.join(", ")}</p>
        </details>
      )}
      {record.command && record.command.length > 0 && (
        <details className="pl-details">
          <summary>Command line used</summary>
          {/* UX-7: the exact argument list, quoted for PowerShell or bash, with a copy button, and the exact settings it ran with */}
          <CopyCommand argv={record.command} label="Command as run" />
          <SettingsDigest onShow={onShowSettings} showLabel="Show exact settings (the resolved configuration)" />
        </details>
      )}
    </section>
  );
}

function LayoutSection({ record, onOpenArtifact, onOpenNative }: {
  record: PipelineRecord; onOpenArtifact: PipelinePanelProps["onOpenArtifact"]; onOpenNative?: (path: string) => void;
}) {
  const headingId = useId();
  const gds = record.gds;
  if (!gds) return null;
  const mediaType = record.stages.flatMap(stage => stage.artifacts).find(artifact => artifact.path === gds.path)?.mediaType
    ?? "application/octet-stream";
  const build = record.outcomes.find(outcome => outcome.id === "build");
  const accepted = build?.state === "passed" || build?.state === "review";
  return (
    <section className="pl-section" aria-labelledby={headingId}>
      <h3 id={headingId} className="pl-h">Layout</h3>
      <dl className="pl-dl">
        <div><dt>File</dt><dd>{gds.name}</dd></div>
        <div><dt>Size</dt><dd>{formatBytes(gds.bytes)}</dd></div>
        <div><dt>SHA-256</dt><dd>{gds.sha256 ? <code title={gds.sha256}>{shortHash(gds.sha256)}</code> : "Not computed (the file is very large)"}</dd></div>
        {gds.top && <div><dt>Top cell</dt><dd>{gds.top}</dd></div>}
      </dl>
      {!accepted && (
        <p className="pl-note" data-tone="warn">
          The build checks did not pass; this layout is not accepted. <Explain label="About this layout" docs="rtlToGds">The layout is shown as the flow produced it, not as accepted.</Explain>
        </p>
      )}
      <div className="pl-actions">
        <button type="button" className="pl-btn pl-btn-primary"
          onClick={() => onOpenArtifact(gds.jobId, { name: gds.name, path: gds.path, mediaType })}>View layout</button>
        {onOpenNative && <button type="button" className="pl-btn" onClick={() => onOpenNative(gds.path)}>Open in native KLayout</button>}
      </div>
      <p className="pl-muted">The in-IDE viewer draws the shapes of exactly this file.</p>
    </section>
  );
}

// --- the panel ------------------------------------------------------------------------------

/** A build of the big button has no manifest. The step it was asked to stop after stands in the window's list of runs, and in the summary, which also knows older runs. */
const asAsked = (record: PipelineRecord, known: readonly StopRun[] | undefined, summary: PipelineRunSummary | undefined): PipelineRecord => {
  const toStep = record.manifest ? null : known?.find(run => run.id === record.jobs.build)?.toStep ?? summary?.toStep;
  return toStep ? { ...record, manifest: { options: { simulate: false, toStep } } as PipelineManifest } : record;
};

export function PipelinePanel({ project, revision, runs: known, optionsRequest = 0, onOptionsShown, followRequest = 0, onFollowed, onOpenArtifact, onInspectSteps, onOpenEvidence, onOpenNative, onOpenSource, beforeAction }:
  PipelinePanelProps) {
  const descriptorPath = project.descriptorPath;
  const descriptor = project.descriptor;
  const hasSimulation = Boolean(descriptor.simulation), several = severalTests(descriptor);
  const canStopEarly = descriptor.asic?.flow === "librelane";
  const uid = useId();

  const [selected, setSelected] = useState("latest");
  const [runs, setRuns] = useState<PipelineRunSummary[]>([]);
  const [record, setRecord] = useState<PipelineRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ what: string; message: string } | null>(null);
  const [starting, setStarting] = useState(false);
  // The run Stop was pressed for. Whether the panel says "Stopping" is derived from it and from the run that
  // can be stopped now, so the end of one run never greys out the Stop button of the next (UI-05).
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const starter = useRef<HTMLButtonElement>(null), [notBegun, setNotBegun] = useState(0);
  // The run this panel started, from the daemon's answer until a read shows how it stands: the record and the run
  // list that were read before the start do not know it, and Run must stay off and Stop on in that gap (UI-01).
  const [launched, setLaunched] = useState<PipelineManifest | null>(null);
  const [simulate, setSimulate] = useState(true);
  const [stopAfter, setStopAfter] = useState("");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  // How the last run ended, said in the live region until the next run (UI-11).
  const [outcomeText, setOutcomeText] = useState("");
  const [nudge, setNudge] = useState(0);

  const selectedRef = useRef("latest");
  const recordRef = useRef<PipelineRecord | null>(null);
  const requests = useRef(0);
  const shownFor = useRef<string | null>(null);
  const fetchedAt = useRef(0);
  // The read in flight. Events and polls never start a second one on top of it: a build logs many lines a second,
  // and every restart threw away the answer that was about to arrive, so the record never appeared (UI-01), and a
  // read slower than the poll interval was superseded by the next tick again and again (R7).
  const reading = useRef<{ runId: string; quiet: boolean } | null>(null);
  const again = useRef(false);
  /** The running build is to be shown with the next list: because the page was opened, or because somebody asked for it. */
  const follow = useRef<"opened" | "asked" | null>("opened");
  const autoOpened = useRef("");
  const sawLive = useRef<string | null>(null);
  const mounted = useRef(true);
  const toggles = useRef(new Map<string, HTMLButtonElement>());

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; requests.current += 1; reading.current = null; };
  }, []);

  // The record of one run (and the run list). `quiet` keeps what is on screen while it refreshes.
  const load = useCallback(async (runId: string, quiet: boolean) => {
    const request = ++requests.current;
    reading.current = { runId, quiet };
    again.current = false;
    fetchedAt.current = Date.now();
    if (!quiet) { setLoading(true); setRecord(null); recordRef.current = null; }
    const [listed, fetched] = await Promise.allSettled([
      api.listPipelines(descriptorPath), api.getPipeline(descriptorPath, runId)]);
    if (request !== requests.current) return;
    reading.current = null;
    const list = listed.status === "fulfilled" ? listed.value?.runs ?? null : null;
    if (list) setRuns(list);
    shownFor.current = runId; // what is on screen (the record or its error) belongs to this choice
    if (fetched.status === "fulfilled" && fetched.value) {
      recordRef.current = fetched.value;
      setRecord(fetched.value);
      setLoadError(null);
    } else {
      setLoadError(fetched.status === "rejected" ? messageOf(fetched.reason) : "The daemon returned no record.");
    }
    setLoading(false);
    // Opening the panel while a build is going follows that build, once. Asked for, it takes the place of an earlier run, too.
    if (follow.current && list) {
      const asked = follow.current === "asked";
      follow.current = null;
      const going = list.find(run => run.status === "running"), next = going?.id ?? "latest";
      const showing = fetched.status === "fulfilled" ? fetched.value?.id : null;
      if (going ? (asked || runId === "latest") && going.id !== showing : asked && runId !== "latest") {
        selectedRef.current = next;
        setSelected(next);
      }
    }
    // An event or a poll arrived while this read was on its way: read once more (throttled), never in parallel.
    if (again.current && mounted.current) { again.current = false; setNudge(value => value + 1); }
  }, [descriptorPath]);

  const refreshRuns = useCallback(async () => {
    try {
      const listed = await api.listPipelines(descriptorPath);
      if (mounted.current && listed?.runs) setRuns(listed.runs);
    } catch { /* keep the list already shown */ }
  }, [descriptorPath]);

  // A different project: forget the previous one's runs and selection.
  useEffect(() => {
    selectedRef.current = "latest"; setSelected("latest");
    recordRef.current = null; setRecord(null); setRuns([]);
    shownFor.current = null; follow.current = "opened"; autoOpened.current = ""; sawLive.current = null;
    reading.current = null; again.current = false;
    setExpanded(new Set()); setLoadError(null); setActionError(null);
    setLaunched(null); setStoppingId(null); setOutcomeText("");
  }, [descriptorPath]);

  useEffect(() => {
    if (shownFor.current !== selected) {
      // The first read of this run is already on its way: more events must not restart it (UI-01).
      if (reading.current?.runId === selected && !reading.current.quiet) return;
      void load(selected, false);
      return;
    }
    const refresh = () => {
      if (reading.current) { again.current = true; return; } // one read at a time
      void load(selected, true);
    };
    const wait = Math.max(0, REVISION_THROTTLE_MS - (Date.now() - fetchedAt.current));
    if (wait === 0) { refresh(); return; }
    const timer = setTimeout(refresh, wait);
    return () => clearTimeout(timer);
  }, [load, selected, revision, nudge]);

  const live = isLive(record);
  const liveRun = runs.find(run => run.status === "running") ?? null;
  const polling = live || liveRun !== null || launched !== null;
  useEffect(() => {
    if (!polling) return;
    const timer = setInterval(() => {
      if (reading.current) { again.current = true; return; } // the read in flight answers for this tick too
      if (isLive(recordRef.current)) void load(selectedRef.current, true);
      else void refreshRuns();
    }, PIPELINE_POLL_MS);
    return () => clearInterval(timer);
  }, [polling, load, refreshRuns]);

  // The run this panel started is no longer "starting" once a read shows how it stands.
  useEffect(() => {
    if (!launched) return;
    const shown = record?.manifest?.id === launched.id ? record.manifest : null;
    const listed = runs.find(run => run.id === launched.id);
    if ((shown && shown.status !== "running") || (listed && listed.status !== "running")) setLaunched(null);
  }, [launched, record, runs]);

  // Say how a run ended, once, when the record that was live turns terminal (UI-11): the status line above is
  // empty while nothing runs, and the verdict sits outside any live region.
  useEffect(() => {
    if (!record) return;
    const id = record.manifest?.id ?? record.id;
    if (live) {
      if (sawLive.current !== id) setOutcomeText("");
      sawLive.current = id;
    } else if (sawLive.current !== null && sawLive.current === id) {
      sawLive.current = null;
      setOutcomeText(describeOutcome(asAsked(record, known, summary)));
    }
  }, [record, live]);

  // The first failed stage opens by itself, once per run, so the reason is on screen.
  useEffect(() => {
    if (!record) return;
    const failed = firstFailure(record);
    if (!failed) return;
    const key = `${record.id ?? ""}:${failed.id}`;
    if (autoOpened.current === key) return;
    autoOpened.current = key;
    setExpanded(previous => new Set(previous).add(failed.id));
  }, [record]);

  const selectRun = (runId: string) => {
    if (runId === selectedRef.current) return;
    selectedRef.current = runId;
    autoOpened.current = "";
    setExpanded(new Set());
    setOutcomeText(""); // what was said about the run before is not about this one
    setSelected(runId);
  };

  // Run options (the primary's menu) opens the options and moves the focus there; nothing starts.
  const [optionsOpen, setOptionsOpen] = useState(optionsRequest > 0);
  const optionsSummary = useRef<HTMLElement>(null);
  const shownRef = useRef(onOptionsShown);
  shownRef.current = onOptionsShown;
  useEffect(() => { if (optionsRequest > 0) { setOptionsOpen(true); optionsSummary.current?.focus(); shownRef.current?.(); } }, [optionsRequest]);

  const followedRef = useRef(onFollowed);
  followedRef.current = onFollowed;
  useEffect(() => { if (followRequest > 0) { follow.current = "asked"; fetchedAt.current = 0; setNudge(value => value + 1); followedRef.current?.(); } }, [followRequest]);

  const start = async () => {
    setActionError(null); setStarting(true);
    try {
      // Like every other run action: the editor buffer is saved first, so the run builds what is on screen.
      // A failed save stops the run here and is shown like any other reason a run could not start (UI-02).
      await beforeAction?.();
      const manifest = await api.startPipeline(descriptorPath, {
        simulate: simulate && hasSimulation,
        toStep: canStopEarly && stopAfter ? stopAfter : undefined,
      });
      const previous = selectedRef.current;
      selectedRef.current = manifest.id;
      shownFor.current = null;
      autoOpened.current = "";
      setExpanded(new Set());
      setOutcomeText("");
      setLaunched(manifest);
      if (previous === manifest.id) void load(manifest.id, false);
      else setSelected(manifest.id);
    } catch (reason) {
      if (!notStarted(reason)) setActionError({ what: "Could not start the run.", message: messageOf(reason) });
      setNotBegun(count => count + 1);
    } finally {
      setStarting(false);
    }
  };
  // The button was switched off while the question stood there, so the question could not give the keyboard back to it.
  useEffect(() => { if (notBegun && (!document.activeElement || document.activeElement === document.body)) starter.current?.focus(); }, [notBegun]);

  // What Stop ends: the run on screen while it goes on, else the one that does. A run of this page is told to end as a whole, a build of the big button as the job that it is.
  const going = ((): { key: string; job: string | null; list?: string; name: string; since: string | null; also?: string; told: boolean } | null => {
    const it = record && live ? { id: record.manifest?.id ?? record.id, whole: record.manifest?.status === "running", build: record.jobs.build, simulation: record.jobs.simulation, building: record.manifest?.phase === "build", since: countsFrom(record) }
      : liveRun ? { id: liveRun.id, whole: liveRun.source === "pipeline", build: liveRun.buildJobId, simulation: liveRun.simulationJobId, building: false, since: countsFrom(liveRun) }
      : launched ? { id: launched.id, whole: true, build: null, simulation: null, building: false, since: null } : null;
    const list = it && !it.whole && record && live && !it.build ? record.testList : undefined; // a person began them, without a build behind them
    const job = it && (it.build ?? it.simulation), key = it && (it.whole ? it.id : list?.id ?? job);
    if (!it || !key) return null;
    const run = known?.find(item => item.id === job), before = it.whole && !it.build && !it.building && Boolean(it.simulation);
    const tests = !it.build && !it.building && (record && live ? Boolean(record.stages.find(stage => stage.id === "simulation")?.tests) : several && Boolean(it.simulation));
    return { key, job: it.whole ? null : job, list: list?.id, since: list?.createdAt ?? it.since, told: list ? list.stopping === true : run?.stopping === true, name: it.build && run ? stopName(run) : it.build || it.building ? "chip build" : tests ? "tests" : it.simulation ? "simulation" : "run",
      ...(before || (tests && it.whole) ? { also: "The chip build after it does not start." } : {}) };
  })();
  const stopping = going !== null && (going.told || stoppingId === going.key);
  const stop = async () => {
    if (!going || !await askToStop({ label: going.name, startedAt: going.since, also: going.also })) return;
    setActionError(null); setStoppingId(going.key);
    try {
      if (going.list) await api.cancelTests(going.list).catch((reason: unknown) => { if (!(reason instanceof RequestError && reason.status === 404)) throw reason; }); // they can end while the question is open
      else await (going.job ? api.cancelJob(going.job) : api.cancelPipeline(going.key));
      await load(selectedRef.current, true);
    } catch (reason) {
      setStoppingId(null);
      setActionError({ what: `Could not stop the ${going.name}.`, message: messageOf(reason) });
    }
  };

  const startNow = async (jobId: string) => {
    setActionError(null);
    try {
      await api.startJobNow(jobId);
      await load(selectedRef.current, true);
    } catch (reason) {
      setActionError({ what: "Could not start the build.", message: messageOf(reason) });
    }
  };

  const toggleStage = (id: string) => setExpanded(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const jumpTo = (id: string) => {
    setExpanded(previous => new Set(previous).add(id));
    const toggle = toggles.current.get(id);
    toggle?.scrollIntoView?.({ block: "center" });
    toggle?.focus();
  };

  const shown = record ? displayStages(record) : [];
  const failed = record ? firstFailure(record) : null;
  const current = runningStage(shown);
  // The first-failure banner repeats the failing card, so it shows only while that card is off screen. Without an
  // observer (nothing can tell what is on screen) it shows.
  const [failureOnScreen, setFailureOnScreen] = useState(false);
  const failedId = failed?.id ?? null;
  const recordKey = record?.id ?? null;
  useEffect(() => {
    setFailureOnScreen(false);
    const card = failedId ? toggles.current.get(failedId) : undefined;
    if (!card || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(entries => {
      const latest = entries.at(-1);
      if (latest) setFailureOnScreen(latest.isIntersecting);
    });
    observer.observe(card);
    return () => observer.disconnect();
  }, [failedId, recordKey]);
  const summary = record ? runs.find(run => run.id === record.id
    || (record.jobs.build !== null && run.buildJobId === record.jobs.build)) : undefined;
  const asked = record && asAsked(record, known, summary), partial = asked ? partialRun(asked, summary) : { partial: false, toStep: null, reached: false };
  const empty = record !== null && hasNoRun(record) && runs.length === 0;
  // Not read again per service event (one per log line): earlier runs come with the folder, no run here adds one.
  const earlier = useEarlierRunCount(empty, descriptorPath);
  const noRunTitle = earlier ? "No run recorded in this folder yet" : "No run recorded yet";
  const took = record ? runSeconds(record) : null;
  const [now, setNow] = useState(() => Date.now());
  const ticking = Boolean(record && isLive(record));
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [ticking]);
  const inLine = record?.buildStatus === "queued" ? record.jobs.build : null;
  const waited = record?.waitedSeconds ?? 0;
  const progress = record && ticking && !inLine ? runProgress(shown, countsFrom(record), now) : null;
  const manifest = record?.manifest ?? null;
  // What the header says never exceeds what the Build checks card under it says was judged (UI-03).
  const headline: RecordStatus = record ? effectiveStatus(record) : "not_run";
  const stopped = manifest !== null && manifest.status !== "running" && manifest.status !== "succeeded" && manifest.error;
  const subtitle = [record?.projectName ?? descriptor.name,
    (record?.top ?? descriptor.design?.top) ? `top ${record?.top ?? descriptor.design?.top}` : "",
    [record?.pdk ?? descriptor.asic?.pdk, record?.scl ?? descriptor.asic?.scl].filter(Boolean).join(" / "),
    record?.flow ?? descriptor.asic?.flow].filter(Boolean).join(" · ");
  // The one live region: progress while a run goes, and how it ended once it has (UI-11).
  const statusText = stopping ? `Stopping the ${going!.name}…`
    : starting ? "Starting the run…"
    : loading && !record ? "Reading the recorded run…"
    : live && inLine ? "The build waits in line."
    : live ? (current ? `Running: ${current.label}.${record?.now ? ` Now: ${record.now.text}` : ""}` : record?.now ? `Running. Now: ${record.now.text}` : "Running: waiting for the first stage to start.")
    : outcomeText;
  const busy = starting || live || liveRun !== null || launched !== null;
  const pickerValue = runs.some(run => run.id === selected) ? selected : "latest";
  // A timing check is no chip build that stayed incomplete.
  const timingRun = timingRunWords(asked, summary), timed = headline === "incomplete" ? timingRun?.finished : null;
  const kind = timingRun?.kind ?? (record?.source === "pipeline" ? "RTL to GDS run" : record?.source === "build" ? "ASIC build" : "Simulation only");

  return (
    <section className="pl-panel" aria-label="RTL to GDS pipeline" aria-busy={loading}>
      {subtitle && <p className="pl-subtitle">{subtitle}</p>}

      <div className="pl-controls" role="group" aria-label="Run controls">
        {going && (
          <div className="pl-run-row">
            <button type="button" className="pl-btn" title={`Stop the ${going.name}`} disabled={stopping} onClick={() => void stop()}>
              <Square size={13} aria-hidden="true" /> {stopping ? "Stopping…" : "Stop"}
            </button>
          </div>
        )}
        {/* This panel shows runs; the top bar's primary button starts them. The RTL to GDS run with its options is here (Run options). */}
        <details className="pl-run-options" open={optionsOpen} onToggle={event => setOptionsOpen((event.currentTarget as HTMLDetailsElement).open)}>
          <summary ref={optionsSummary}>Run options</summary>
          <div className="pl-options">
            <label className="pl-check">
              <input type="checkbox" checked={simulate && hasSimulation} disabled={!hasSimulation || busy}
                onChange={event => setSimulate(event.target.checked)} />
              <span>{several ? "Run all tests first" : "Simulate the RTL first"}</span>
            </label>
            <label className="pl-field pl-stop">
              <span>Stop after</span>
              <select value={canStopEarly ? stopAfter : ""} disabled={!canStopEarly || busy}
                onChange={event => setStopAfter(event.target.value)}>
                {STOP_AFTER_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
          </div>
          <p className="pl-muted">
            {busy && !starting ? "A run is in progress; Run is available again when it finishes."
              : !hasSimulation ? "No simulation declared: only the ASIC flow runs."
              : `Runs ${several ? "all tests" : "the simulation"}, then the ${canStopEarly ? "" : "whole "}ASIC flow.`}
            {!(busy && !starting) && <> <Explain label="About Run" docs="rtlToGds">It starts the real tools and can take minutes. The result is recorded here, so you can reopen it.{canStopEarly ? "" : " Stopping early is a LibreLane feature."}</Explain></>}
          </p>
          <button ref={starter} type="button" className="pl-btn pl-run" disabled={busy} onClick={() => void start()}>
            <Play size={14} aria-hidden="true" /> Run RTL to GDS
          </button>
        </details>
      </div>

      {actionError && (
        <div className="pl-alert" role="alert">
          <CircleAlert size={15} aria-hidden="true" />
          <p><strong>{actionError.what}</strong> {actionError.message}</p>
          <button type="button" className="pl-btn pl-btn-small" onClick={() => setActionError(null)}>Dismiss</button>
        </div>
      )}
      {loadError && (
        <div className="pl-alert" role="alert">
          <CircleAlert size={15} aria-hidden="true" />
          <p><strong>Could not read the run record.</strong> {loadError}</p>
          <button type="button" className="pl-btn pl-btn-small" onClick={() => void load(selectedRef.current, false)}>Retry</button>
        </div>
      )}
      <p className="pl-live" role="status">{statusText}</p>

      {runs.length > 0 && (
        <div className="pl-runbar">
          <Help id="record.run"><label className="pl-field pl-grow"><span>Run</span>
            <select value={pickerValue} onChange={event => selectRun(event.target.value)}>
              <option value="latest">Latest run</option>
              {runs.map(run => <option key={run.id} value={run.id}>{describeRun({ ...run, toStep: run.toStep ?? known?.find(job => job.id === run.buildJobId)?.toStep })}</option>)}
            </select>
          </label></Help>
          <button type="button" className="pl-btn pl-btn-icon" aria-label="Refresh the run record" title="Refresh"
            onClick={() => void load(selectedRef.current, true)}><RefreshCw size={14} aria-hidden="true" /></button>
        </div>
      )}
      {liveRun && record && !live && (
        <p className="pl-note" data-tone="busy">
          Another run is in progress. <button type="button" className="pl-link" onClick={() => selectRun(liveRun.id)}>Show the running run</button>
        </p>
      )}

      {empty && record && (
        <section className="pl-empty" aria-label={noRunTitle}>
          <h3 className="pl-h">{noRunTitle}</h3>
          <EarlierRunsNote count={earlier} listed="They are listed in Results." />
          <p>
            RTL to GDS runs the project's simulation (if it has one) and then the whole ASIC flow, and records what
            every stage did: which ran, which failed, which were skipped, the files each one produced and the exact
            tool versions. You can reopen that record here later without running anything again.
          </p>
          <p>Nothing runs until you start it: Run RTL to GDS is under Run options. A finished build is not a foundry acceptance; the record keeps
            the build checks, the target's own precheck and the operator's decision apart.</p>
          <ol className="pl-preview" aria-label="What a run does">
            {record.stages.map(stage => <li key={stage.id}><strong>{stage.label}</strong> <span>{stage.meaning}</span></li>)}
          </ol>
        </section>
      )}

      {record && !empty && (
        <>
          <section className="pl-summary" aria-label="Run summary" data-tone={recordTone(headline)} aria-busy={ticking}>
            <div className="pl-summary-top">
              <Chip big tone={recordTone(headline)} state={headline}>
                {inLine ? "Waits in line" : timed?.status ?? RECORD_STATUS_LABEL[headline]}
              </Chip>
              <span className="pl-meta">
                {kind}{formatWhen(record.createdAt) ? ` · ${inLine || waited >= 60 ? "asked for" : "started"} ${formatWhen(record.createdAt)}` : ""}
                {waited >= 60 ? ` · waited ${lasted(waited * 1000)}` : ""}
                {took !== null && !live ? ` · took ${formatSeconds(took)}` : ""}
                {record.id ? <> · <code title="Run id">{record.id}</code></> : null}
              </span>
            </div>
            {progress && <p className="pl-progress" data-testid="run-progress">{progress}</p>}
            {progress && record.now && <p data-testid="run-now">Now: {record.now.text} {formatSeconds(Math.max(0, (now - Date.parse(record.now.since)) / 1000))} so far.</p>}
            {inLine && <div className="pl-run-row">
              <button type="button" className="pl-btn" title="Starts this build beside the one that runs" onClick={() => void startNow(inLine)}><Play size={13} aria-hidden="true" /> Start now</button>
              <span className="pl-muted">Two builds at once can need more memory than Linux has. Then both get slow.</span>
            </div>}
            <p className="pl-muted">{[inLine && (record.waits ?? "It starts by itself when the build before it has ended."), live && timingRun ? TIMING_RUN_NOTE : !inLine && (timed?.note ?? RECORD_STATUS_NOTE[headline])].filter(Boolean).join(" ")}{RECORD_STATUS_DETAIL[headline] && <> <Explain label="About this status" docs="rtlToGds">{RECORD_STATUS_DETAIL[headline]}</Explain></>}</p>
            <ul className="pl-counts" aria-label="Stages by result">
              {stateCounts(shown).map(item => (
                <li key={item.state}><Chip tone={stateTone(item.state)} state={item.state}>{item.label}</Chip></li>
              ))}
            </ul>
            {failed && !failureOnScreen && (
              <p className="pl-failure" data-tone="bad">
                <CircleX size={14} aria-hidden="true" /> First failure: <strong>{failed.label}</strong>.{" "}
                <button type="button" className="pl-link" onClick={() => jumpTo(failed.id)}>Jump to {failed.label}</button>
              </p>
            )}
            {record.stale && (
              <div className="pl-banner" data-tone="warn">
                <History size={15} aria-hidden="true" />
                {record.status === "running" ? <p>You changed the {/settings/.test(record.stale) ? "settings" : "files"} after this build began.</p>
                  : <p><strong>Out of date ({record.stale}).</strong> This record describes an earlier state of the project, not
                    the files and settings you have now. Run again to refresh it.</p>}
              </div>
            )}
            {partial.partial && !timingRun && (
              <div className="pl-banner" data-tone="idle">
                <Info size={15} aria-hidden="true" />
                {live
                  ? <p><strong>Partial run.</strong> It will stop after {partial.toStep ? stopAfterLabel(partial.toStep) : "the requested step"} by
                    request; the stages after it will not run, so it will not be a complete build.</p>
                  : partial.reached
                    ? <p><strong>Partial run.</strong> {partial.toStep ? `Stopped after ${stopAfterLabel(partial.toStep)}` : "Stopped early"} by
                      request; the stages after it did not run, so this is not a complete build.</p>
                    // A run that failed or was cancelled on the way did not stop where it was asked to (UI-06).
                    : <p><strong>Partial run requested.</strong> It was set to stop after {partial.toStep ? stopAfterLabel(partial.toStep) : "an early step"},
                      but it ended before that point (see why below), so it is not a complete build either.</p>}
              </div>
            )}
            {stopped && (
              <div className="pl-banner" data-tone={manifest?.status === "failed" ? "bad" : manifest?.status === "cancelled" ? "idle" : "warn"}>
                <Info size={15} aria-hidden="true" />
                <p><strong>Why the run ended.</strong> {manifest?.error}</p>
              </div>
            )}
          </section>

          <section className="pl-section" aria-labelledby={`${uid}-stages`}>
            <h3 id={`${uid}-stages`} className="pl-h">Stages</h3>
            <details className="pl-details pl-legend">
              <summary>What do the states mean?</summary>
              <dl className="pl-legend-list">
                {STATE_ORDER.map(state => (
                  <div key={state}>
                    <dt><Chip tone={stateTone(state)} state={state}>{STATE_LABEL[state]}</Chip></dt>
                    <dd>{STATE_MEANING[state]}{STATE_MEANING_MORE[state] && <> <Explain label="About this state" docs="rtlToGds">{STATE_MEANING_MORE[state]}</Explain></>}</dd>
                  </div>
                ))}
              </dl>
            </details>
            <ol className="pl-stages" aria-label="Pipeline stages">
              {shown.map(stage => (
                <StageItem key={stage.id} stage={stage} open={expanded.has(stage.id)} onToggle={() => toggleStage(stage.id)}
                  toggleRef={element => { if (element) toggles.current.set(stage.id, element); else toggles.current.delete(stage.id); }}
                  onOpenArtifact={onOpenArtifact} onOpenSource={onOpenSource} onInspectSteps={onInspectSteps} onOpenEvidence={record.buildStatus === "running" ? undefined : onOpenEvidence} />
              ))}
            </ol>
          </section>

          <Outcomes record={record} descriptorPath={descriptorPath} onSaved={() => void load(selectedRef.current, true)} />
          <ToolsAndTechnology record={record} onOpenArtifact={onOpenArtifact} />
          <LayoutSection record={record} onOpenArtifact={onOpenArtifact} onOpenNative={onOpenNative} />
        </>
      )}
    </section>
  );
}
