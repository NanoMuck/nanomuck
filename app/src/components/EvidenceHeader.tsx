import { useEffect, useRef } from "react";
import type { EvidenceSelector, RunEvidence } from "../types";
import { checkChip, clockRow, failingLine, findingSelector, lineNotice, lineWhy } from "../ide/evidence";
import { Chip } from "../ui";
import { shortRunName } from "../ide/runName";
import "./evidence.css";

/** So many characters of a message stand in about one line. */
const SHORT = 120;

/** What to try when the tool's own words do not say it: it was stopped from outside, or only counted the errors of the design. */
function whatToTry(evidence: RunEvidence): string | null {
  if (evidence.finding.kind === "step" && /\bSIGKILL\b|\bkilled\b|out of memory|\bbad_alloc\b/i.test(evidence.message)) {
    return "The system stopped this tool. The usual reason is too little free memory: close other programs and build again. If it happens again, set a lower Build thread limit under Build performance.";
  }
  if (!evidence.hint && evidence.step?.directory.endsWith("checker-linterrors")) return "The design has an error. Run a simulation or RTL lint: they name the file and the line.";
  return evidence.hint;
}

/**
 * The header above an opened report: which stage failed, what the tool said, the clock the run used, and what is
 * known about the line. It states that this is a saved run read from its files: nothing is running and nothing was
 * started. The daemon wrote every fact (daemon/nanomuckd/run_evidence.py); this only shows them.
 */
export function EvidenceHeader({ evidence, onOpenEvidence, constraintLink, onGoToLine, onOpenSource }: {
  evidence: RunEvidence;
  /** Opens the project's own constraint (never the copy saved with the run): the failing line's other end. */
  constraintLink?: { label: string; open: () => void } | null;
  /** Scrolls the report below to the highlighted line again. */
  onGoToLine?: () => void;
  /** The file of the project that the tool names in its error, at its line. */
  onOpenSource?: (file: string, line: number | null) => void;
  /** Another failed finding of the same run: ask the daemon for its evidence (it reads saved files only). */
  onOpenEvidence?: (jobId: string, selector: EvidenceSelector) => void;
}) {
  const region = useRef<HTMLElement>(null);
  const notice = lineNotice(evidence);
  const why = lineWhy(evidence);
  const clock = clockRow(evidence);
  const hint = whatToTry(evidence);
  // A finding that failed needs its next step in view; the advice of one to review may wait under the report.
  const failed = evidence.finding.status === "failed";
  const advice = hint && <div className="ev-row"><dt className="ev-key">What to try:</dt> <dd>{hint}</dd></div>;
  const quote = <pre className="ev-message" tabIndex={0} role="group" aria-label={`${evidence.tool}'s message`}>{evidence.message}</pre>;
  const exact = evidence.line.confidence === "exact" && evidence.report?.exists === true;
  // A person who asked for evidence lands on it: keyboard users start at the header, and the region's name carries
  // the one sentence about the line (a screen reader reads it on arrival).
  const identity = [evidence.runId, evidence.finding.kind, evidence.finding.id, evidence.report?.path, evidence.line.number].join("|");
  useEffect(() => {
    let frame = 0;
    let attempts = 0;
    const land = () => {
      const node = region.current;
      if (!node) return;
      node.focus({ preventScroll: true });
      // A tab that is still being shown cannot take the focus yet: try again for about a second.
      if (document.activeElement !== node && attempts++ < 60) frame = window.requestAnimationFrame(land);
    };
    land();
    return () => window.cancelAnimationFrame(frame);
  }, [identity]);

  return (
    <section ref={region} tabIndex={-1} className="ev" data-line={exact ? evidence.line.number ?? undefined : undefined}
      aria-label={`Evidence for ${evidence.finding.label}. ${notice}`}>
      <p className="ev-saved">
        <strong>Saved run</strong> {evidence.runName ? <><span title={evidence.runName}>{shortRunName(evidence.runName)}</span> (<code>{evidence.runId}</code>)</> : <code>{evidence.runId}</code>}: read from the files the build wrote. No tool is running and nothing was started.
      </p>
      <dl className="ev-facts">
        <div className="ev-row"><dt className="ev-key">Failing stage:</dt> <dd>{failingLine(evidence)} <Chip {...checkChip(evidence.finding.status)} /></dd></div>
        <div className="ev-row">
          <dt className="ev-key">{evidence.tool} says:</dt>{" "}
          <dd>{evidence.message.includes("\n") || evidence.message.length > SHORT
            // One line until the rest is asked for: the report below needs the height. A message that fits into about a line needs no fold.
            ? <details className="ev-quote"><summary><span className="ev-preview">{evidence.message.split("\n").join(" ")}</span><span className="ev-shown">Full message</span></summary>
              {quote}</details>
            : evidence.message ? quote : <span className="ev-none">{evidence.messageNote ?? "No message was recorded."}</span>}</dd>
        </div>
        {clock && (clock.recorded
          ? <div className="ev-row"><dt className="ev-key">Clock constraint:</dt> <dd><code>{clock.text}</code>{clock.where && <small className="ev-where"> ({clock.where})</small>}
            {constraintLink && <>{" "}<button type="button" className="ev-link" onClick={constraintLink.open}>{constraintLink.label}</button></>}</dd></div>
          : <div className="ev-row"><dd className="ev-none ev-wide">{clock.text}{constraintLink && <>{" "}<button type="button" className="ev-link" onClick={constraintLink.open}>{constraintLink.label}</button></>}</dd></div>)}
        {failed && advice}
      </dl>
      {evidence.report?.note && <p className="ev-row ev-none">{evidence.report.note}</p>}
      <div className="ev-line-row">
        <p role="status" className="ev-line" data-tone={exact ? "ok" : "warn"} data-confidence={evidence.line.confidence}>{notice}</p>
        {exact && onGoToLine && <button type="button" className="ev-link" onClick={onGoToLine}>Go to line {evidence.line.number}</button>}
        {evidence.source && onOpenSource && <button type="button" className="ev-link" onClick={() => onOpenSource(evidence.source!.file, evidence.source!.line)}>
          Open {evidence.source.file}{evidence.source.line === null ? "" : `, line ${evidence.source.line}`}
        </button>}
        {onOpenEvidence && evidence.alsoFailed.length > 0 && (
          <p className="ev-also"><span className="ev-key">Also failed:</span>{" "}
            {evidence.alsoFailed.map(item => (
              <button key={`${item.kind}:${item.id}`} type="button" className="ev-link" onClick={() => onOpenEvidence(evidence.runId, findingSelector(item))}>
                Open evidence for {item.label}
              </button>
            ))}
          </p>
        )}
        {((hint && !failed) || evidence.report || (exact && why)) && (
          // Open from the start when there is no report below to make room for, or when the tool's words leave the reader without a next step.
          <details className="ev-more" open={evidence.report?.exists === true && (failed || hint === evidence.hint) ? undefined : true}>
            <summary>{hint && !failed ? "What to try and the report" : "The report"}</summary>
            <dl className="ev-facts">
              {!failed && advice}
              {evidence.report && <div className="ev-row"><dt className="ev-key">Report:</dt> <dd><code>{evidence.report.inRun}</code>{evidence.report.tool ? ` (${evidence.report.tool})` : ""}</dd></div>}
            </dl>
            {exact && why && <p className="ev-why">{why}</p>}
          </details>
        )}
      </div>
      {/* Why no exact line is shown stays in view: it is the honest part of the header. */}
      {!exact && why && <p className="ev-why">{why}</p>}
    </section>
  );
}
