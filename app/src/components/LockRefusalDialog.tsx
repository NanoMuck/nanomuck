import { useEffect, useState } from "react";
import { getProjectLock, runRecovery } from "../api/toolchainClient";
import { plainText, useTrustQuestion } from "../ide/projectTrust";
import { confirmationFor, describeLockState, refusalHeadline, type LockStatus, type RecoveryOption } from "../ide/toolchain";
import { Modal } from "../ui";
import "./engineering-panels.css";

/** A start that the service refused because the project records other tools (nanomuck.lock.json) than this PC has. */
export interface RefusedStart {
  descriptorPath: string;
  /** The service's refusal, all of it. */
  message: string;
  /** Asks for the same start again. */
  again: () => void;
}

/** What Cancel leaves on the screen, as the trust question does. */
const NOTHING_CHOSEN = "Nothing was started: you did not choose which tool versions to use.";
const footer = '[data-testid="lock-refusal"] .ui-modal-foot button';
/** Focus starts on Cancel, as in the trust question: Enter on a question that just appeared must not change or run anything. */
const cancelButton = { get current() { return document.querySelector<HTMLButtonElement>(footer); } };
const words = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);

/** What a choice is called here; the service's own label for any other one. */
const labelOf = (option: RecoveryOption) => option.kind === "open-runtime-setup" ? "Open Runtime Setup"
  : option.kind === "migrate" ? "Use this PC's tools from now on" : option.kind === "custom-run" ? "Run once with this PC's tools" : option.label;
/** What it does, before it is clicked. */
const effectOf = (option: RecoveryOption) => option.kind === "custom-run"
  ? "Starts the run now. Its result is recorded as custom and unverified: it does not reproduce the result of the person who shared the project. The recorded versions stay as they are."
  : option.effect;

/** Shown instead of the bare refusal. It offers what the service offers for this project and does nothing by itself. Never beside the trust question. */
export function LockRefusalDialog({ refused, onRuntimeSetup, onNotice, onClose }: {
  refused: RefusedStart; onRuntimeSetup: () => void; onNotice: (message: string) => void; onClose: () => void;
}) {
  const trust = useTrustQuestion();
  return trust ? null : <Choices refused={refused} onRuntimeSetup={onRuntimeSetup} onNotice={onNotice} onClose={onClose} />;
}

function Choices({ refused, onRuntimeSetup, onNotice, onClose }: Parameters<typeof LockRefusalDialog>[0]) {
  const [status, setStatus] = useState<LockStatus | null>(null), [error, setError] = useState("");
  const [asked, setAsked] = useState<RecoveryOption | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => {
    const control = new AbortController();
    getProjectLock(refused.descriptorPath, { signal: control.signal }).then(setStatus, reason => { if (!control.signal.aborted) setError(words(reason)); });
    return () => control.abort();
  }, [refused]);

  const choose = async (option: RecoveryOption) => {
    if (option.kind === "open-runtime-setup") { onClose(); onRuntimeSetup(); return; }
    setBusy(true); setError("");
    try {
      await runRecovery(option);
      onClose();
      if (option.kind === "custom-run") refused.again();
      else onNotice(option.kind === "install" ? "The recorded tools are being installed. Start the run again when that is done." : "The project now uses the tools of this PC. Start the run again.");
    } catch (reason) { setError(words(reason)); setAsked(null); setBusy(false); }
  };
  const confirmation = asked && status ? confirmationFor(asked, status) : null;
  const described = status && describeLockState(status);
  const headline = refusalHeadline(refused.message);

  return <Modal open title={headline.includes("cannot be used") ? "The recorded tool versions cannot be read" : "This project records other tool versions"} size={640} testId="lock-refusal" initialFocus={cancelButton} onClose={() => { onClose(); onNotice(NOTHING_CHOSEN); }} secondary="Cancel"
    blockedReason={busy ? "Your choice is being carried out." : undefined}
    primary={asked && confirmation ? { label: confirmation.confirmLabel, busy, onSelect: () => void choose(asked) } : undefined}>
    <div className="eng-panel">{confirmation ? <><p><strong>{confirmation.title}</strong></p><p>{confirmation.body}</p></> : <>
      <p>Nothing was started. {described ? described.headline : plainText(headline, 400)}</p>
      {described && (described.differences.length > 0
        ? <ul>{described.differences.map(row => <li key={`${row.kind}:${row.id}`}><strong>{row.label}</strong>: the project records {row.pinned}, this PC has {row.installed}</li>)}</ul>
        : <p>{described.detail}</p>)}
      {!status && !error && <p role="status">Checking what can be done…</p>}
      {status?.options.map(option => <div className="eng-card" key={option.id} style={{ marginTop: "var(--sp-2)" }}>
        {option.available
          ? <><div className="eng-actions"><button disabled={busy} onClick={() => { if (option.kind === "migrate" || option.kind === "install") setAsked(option); else void choose(option); }}>{labelOf(option)}</button></div>
            <small className="eng-muted">{effectOf(option)}</small></>
          : <><strong>{labelOf(option)}</strong><small className="eng-muted">{option.kind === "restore-lock" ? "" : "Not possible now: "}{option.reason}</small></>}
      </div>)}
    </>}
    {error && <p role="alert">{error}</p>}</div>
  </Modal>;
}
