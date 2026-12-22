import { whenTitle } from "../ide/dates";
import { useEffect, useId, useMemo, useRef, useSyncExternalStore } from "react";
import { CircleCheck, CircleDashed, Download, LoaderCircle, RefreshCw, TriangleAlert } from "lucide-react";
import { createShell, daemonUpdates } from "../api/updatesClient";
import { CHANNELS } from "../ide/toolchain";
import {
  MODE_INFO, OUTCOME_LABEL, UPDATE_MODES, UpdateController, ago, displayNotes, pairNotice, publishedOn, releaseWords,
  type UpdateMode, type UpdateState,
} from "../ide/updates";
import type { ConnectionState } from "../types";
import "./updates.css";

// Updates (checklist UPD-1 to UPD-3, docs/UPDATES.md): the person's choice, what happened at the
// last check, the release notes of an available update, and why an update is waiting. Everything
// is decided in ide/updates.ts; this file shows it. Nothing here talks to the update server: the
// desktop shell does, and only when the setting allows it.

export interface UpdatesHandle { state: UpdateState; controller: UpdateController }

export interface UseUpdatesOptions {
  connection: ConnectionState;
  /** Files with unsaved edits, read live: the controller asks again right before it applies. */
  unsaved: string[];
  /** For tests: a controller made with fakes. */
  controller?: UpdateController;
}

/**
 * The window's one update controller: it reads the settings when the service connects, checks by
 * itself as the setting says, and is stopped when the connection goes or the window closes.
 */
export function useUpdates({ connection, unsaved, controller: injected }: UseUpdatesOptions): UpdatesHandle {
  const unsavedRef = useRef(unsaved);
  unsavedRef.current = unsaved;
  const controller = useMemo(() => injected ?? new UpdateController({
    daemon: daemonUpdates, shell: createShell(),
    getUnsaved: () => ({ files: unsavedRef.current }),
    currentVersion: __APP_VERSION__, appRevision: __APP_REVISION__,
  }), [injected]);
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  useEffect(() => {
    if (connection !== "connected") { controller.stop(); return; }
    void controller.start();
    return () => controller.stop();
  }, [connection, controller]);
  return { state, controller };
}

/** The build itself, in the words of its own version; the name of a channel says nothing about it. */
const BUILD_WORDS = releaseWords(__APP_VERSION__);
/** No set of tools was promoted yet: the LTS description of the tool channel ("promoted") would be untrue here. */
const LTS_NOTE = "That is the name of the channel, not of this build: no set of tools has been promoted to it yet.";

function Spinner() { return <LoaderCircle size={13} aria-hidden="true" className="upd-spin" />; }

function megabytes(bytes: number): string { return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`; }

/** The last check as one line: when, and how it went. */
export function lastCheckLine(state: UpdateState, now: number = Date.now()): string {
  const last = state.lastCheck;
  if (!last) return "Not checked yet.";
  const when = `${last.trigger === "manual" ? "You checked" : "Checked"} ${ago(last.at, now)}`;
  const version = last.outcome === "available" && last.version ? ` (version ${last.version})` : "";
  return `${when}: ${OUTCOME_LABEL[last.outcome]}${version}.${last.message && last.outcome !== "available" ? ` ${last.message}` : ""}`;
}

/** The "Updates" section of the IDE settings: the three choices, the last check, Check now, the offer. */
export function UpdateSettings({ updates, now = Date.now() }: { updates: UpdatesHandle; now?: number }) {
  const { state, controller } = updates;
  const { settings, support, offer, phase, deferral, error, notice, progress } = state;
  const legendId = useId();
  const mode = settings?.mode ?? null;
  const shown = state.pendingMode ?? mode;          // the choice just made is shown while it is being saved
  const busy = phase === "checking" || phase === "downloading" || phase === "installing";
  const canCheck = mode !== null && shown !== "off" && Boolean(support?.desktop && support.configured) && !busy;
  const pair = pairNotice(state.pair, state.support?.pair ?? null);
  const channel = settings ? CHANNELS[settings.channel] : null;
  const notes = offer ? displayNotes(offer.notes) : "";
  const off = shown === "off";
  return (
    <fieldset className="upd" aria-describedby={`${legendId}-where`}>
      <legend>Updates</legend>
      <p id={`${legendId}-where`}>Version {__APP_VERSION__}.{off && " Updates are off."}</p>
      {state.settingsError && <p role="alert" className="upd-alert">{state.settingsError}</p>}
      {state.settingsProblem && <p role="status" className="upd-warn">{state.settingsProblem}</p>}
      <div role="radiogroup" aria-label="How NanoMuck updates itself" className="upd-modes">
        {UPDATE_MODES.map(id => (
          <label key={id} className="upd-mode" data-selected={shown === id}>
            <input type="radio" name="update-mode" value={id} checked={shown === id} disabled={settings === null}
              onChange={() => void controller.setMode(id as UpdateMode)} />
            <span className="upd-mode-text">
              <strong>{MODE_INFO[id].label}</strong>
              <span>{MODE_INFO[id].sentence}</span>
              {MODE_INFO[id].caution && <span className="upd-caution">{MODE_INFO[id].caution}</span>}
            </span>
          </label>
        ))}
      </div>
      {!off && <div className="upd-row" aria-live="polite">
        <span className="upd-status" title={state.lastCheck && Number.isFinite(Date.parse(state.lastCheck.at)) ? whenTitle(state.lastCheck.at) : undefined}>
          {state.loaded ? lastCheckLine(state, now) : "Reading your update settings…"}
        </span>
        <button type="button" className="upd-btn" disabled={!canCheck} onClick={() => void controller.check("manual")}>
          {phase === "checking" ? <><Spinner />Checking…</> : <><RefreshCw size={13} aria-hidden="true" />Check now</>}
        </button>
      </div>}
      {!off && support && (!support.desktop || !support.configured) && (
        <p role="status" className="upd-warn"><CircleDashed size={13} aria-hidden="true" /> {support.reason}</p>
      )}
      {notice && <p role="status" className="upd-note">{notice}</p>}
      {error && <p role="alert" className="upd-alert">{error}</p>}
      {pair && (
        <div className="upd-card" data-tone={pair.tone} role="status">
          <TriangleAlert size={16} aria-hidden="true" />
          <div><strong>{pair.title}</strong><p>{pair.message}</p><p>{pair.nextStep}</p></div>
        </div>
      )}
      {offer && mode !== "off" && (
        <section className="upd-card upd-offer" aria-label="Available update" data-tone="info">
          <Download size={16} aria-hidden="true" />
          <div className="upd-offer-body">
            <strong>Version {offer.version} is available</strong>
            <span className="upd-muted">
              You have {offer.currentVersion || "an older version"}.
              {offer.date ? ` Published ${publishedOn(offer.date)}.` : ""}
              {offer.host ? ` It downloads from ${offer.host}.` : ""}
            </span>
            <div className="upd-notes-title">Release notes</div>
            {notes
              ? <pre className="upd-notes" tabIndex={0}>{notes}</pre>
              : <p className="upd-muted">No release notes were published with this update.</p>}
            {phase === "downloading" && (
              <p role="status"><Spinner /> Downloading{progress ? ` ${megabytes(progress.received)}${progress.total ? ` of ${megabytes(progress.total)}` : ""}` : ""}. Nothing is installed yet.</p>
            )}
            <div className="upd-actions">
              <button type="button" className="upd-btn upd-btn-primary" disabled={busy || mode === null}
                onClick={() => void controller.installNow()}>
                {offer.downloaded ? "Install now" : "Download and install"}
              </button>
              <span className="upd-muted">
                {mode === "install_when_idle"
                  ? "It also installs by itself once nothing is running and everything is saved."
                  : "Nothing is installed unless you choose this."}
              </span>
            </div>
            {phase === "ready" && offer.downloaded && !deferral && (
              <p className="upd-muted"><CircleCheck size={13} aria-hidden="true" /> Downloaded and verified. Installing needs nothing to be running and everything saved.</p>
            )}
          </div>
        </section>
      )}
      {deferral && (
        <div className="upd-card" data-tone="attention" role="status" aria-label="Why the update is waiting">
          <TriangleAlert size={16} aria-hidden="true" />
          <div>
            <strong>The update is waiting</strong>
            <ul>{deferral.reasons.map((reason, index) => <li key={`${reason.kind}-${index}`}>{reason.text}</li>)}</ul>
            <p className="upd-muted">{mode === "install_when_idle" ? "NanoMuck tries again every few seconds." : "Choose Install now again when this is done."}</p>
          </div>
        </div>
      )}
      <details className="upd-more"><summary>More</summary>
        <p className="upd-muted">
          These choices are yours, not a project&apos;s, and are saved as soon as you change them.
          {state.location ? <> They are kept in <code>{state.location}</code>.</> : null}
        </p>
        {channel && settings && (
          <p className="upd-muted">
            This is NanoMuck {__APP_VERSION__}{BUILD_WORDS && `, ${BUILD_WORDS}`}. Update channel: <strong>{channel.label}</strong>. {settings.channel === "lts" ? LTS_NOTE : channel.meaning} The channel is shown for information; today every update comes from the same place.
          </p>
        )}
      </details>
    </fieldset>
  );
}

/**
 * A small status-bar button: an update is available or waiting, or the window and the service are
 * not the same release. Nothing when there is nothing to say. Opens the settings.
 */
export function UpdateStatusChip({ updates, onOpen }: { updates: UpdatesHandle; onOpen: () => void }) {
  const { state } = updates;
  const pair = pairNotice(state.pair, state.support?.pair ?? null);
  const mode = state.settings?.mode;
  let label: string | null = null;
  let title = "";
  if (pair && pair.tone === "attention") { label = pair.title; title = `${pair.message} ${pair.nextStep}`; }
  else if (state.phase === "installing") { label = "Installing update…"; title = "The installer is starting."; }
  else if (state.offer && mode !== "off") {
    label = state.deferral ? `Update ${state.offer.version} waiting` : `Update ${state.offer.version} available`;
    title = state.deferral ? state.deferral.message : MODE_INFO[mode ?? "notify"].sentence;
  }
  if (!label) return null;
  return <button type="button" className="upd-chip" title={title} onClick={onOpen}>{label}</button>;
}
