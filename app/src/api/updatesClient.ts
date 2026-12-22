/**
 * Typed access to the update routes of the daemon and the update commands of the desktop shell
 * (checklist UPD-1 to UPD-3; docs/UPDATES.md has the shapes).
 *
 * The daemon (daemon/nanomuckd/updates/api.py) stores the person's settings and answers questions;
 * it never contacts an update server:
 *
 *   GET  /api/v1/updates/settings        {settings: {mode, channel, automaticChecks}, lastCheck, applying, problem, location}
 *   PUT  /api/v1/updates/settings        {mode?, channel?}: the person's choice, kept beside the other per-user settings
 *   POST /api/v1/updates/last-check      {outcome, trigger, version?, message?}: how the last check went
 *   POST /api/v1/updates/applying        {version}: the update the app is about to install
 *   POST /api/v1/updates/applying/clear  ... and that it did not
 *   GET  /api/v1/updates/pair            ?appVersion&appRevision: match, compatible, restart, repair or unknown
 *   GET  /api/v1/activity                {idle, reasons: [{kind, id, summary}]}: what is running now
 *
 * The desktop shell (src-tauri/src/updates.rs) is the only code that reaches the update server. The
 * window has no updater permission; it calls four commands, and this file is the one place that knows
 * their answers (strings only):
 *
 *   update_support   {shellVersion, configured, reason, pair, daemonVersion}
 *   update_check     {state: up_to_date | available, currentVersion, version?, date?, notes?, host?, downloaded?}
 *   update_download  {state: downloaded | missing | changed, version?, message?}; progress arrives as the event
 *                    "nanomuck://update-progress" with [received, total]
 *   update_install   {state: installing | refused | missing, why?, message, activity?}; refused when work runs
 *
 * Outside the desktop app (a browser tab) there is no shell: `support()` says so and no command is called.
 */
import { HTTP_BASE } from "./client";
import { connectionFailure } from "./endpoints";
import {
  normalizeActivity, normalizePair, normalizeStored,
  type Activity, type CheckResult, type DaemonUpdates, type InstallResult, type PairReport, type ShellSupport,
  type ShellUpdates, type StoredUpdates,
} from "../ide/updates";

export class UpdatesRequestError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null, options?: ErrorOptions) {
    super(message, options);
    this.name = "UpdatesRequestError";
    this.status = status;
  }
}

export const UPDATES_TIMEOUT_MS = 15_000;
export const PROGRESS_EVENT = "nanomuck://update-progress";

function detailMessage(body: unknown, fallback: string): string {
  const detail = typeof body === "object" && body !== null ? (body as { detail?: unknown }).detail : undefined;
  if (typeof detail === "string" && detail) return detail;
  if (Array.isArray(detail)) {
    const messages = detail.map(item => typeof item === "object" && item !== null && typeof (item as { msg?: unknown }).msg === "string" ? (item as { msg: string }).msg : "").filter(Boolean);
    if (messages.length > 0) return messages.join("; ");
  }
  return fallback;
}

async function request(path: string, init: RequestInit = {}, limitMs = UPDATES_TIMEOUT_MS): Promise<unknown> {
  const control = new AbortController();
  const timer = setTimeout(() => control.abort(new DOMException("The service did not answer in time.", "TimeoutError")), limitMs);
  const mutation = !["GET", "HEAD"].includes((init.method ?? "GET").toUpperCase());
  let response: Response;
  try { response = await fetch(`${HTTP_BASE}${path}`, { ...init, signal: control.signal }); }
  catch (error) {
    if (control.signal.aborted) throw new UpdatesRequestError("The background service did not answer in time.", null, { cause: error });
    throw new UpdatesRequestError(connectionFailure(HTTP_BASE, mutation), null, { cause: error });
  } finally { clearTimeout(timer); }
  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`.trim();
    try { message = detailMessage(await response.json(), message); } catch { /* keep the HTTP status when the body is not JSON */ }
    throw new UpdatesRequestError(message, response.status);
  }
  return response.json() as Promise<unknown>;
}

const JSON_HEADERS = { "Content-Type": "application/json" };

export function activityPath(): string { return "/api/v1/activity"; }
export function pairPath(appVersion: string, appRevision: string): string {
  const params = new URLSearchParams();
  if (appVersion) params.set("appVersion", appVersion);
  if (appRevision) params.set("appRevision", appRevision);
  const query = params.toString();
  return `/api/v1/updates/pair${query ? `?${query}` : ""}`;
}

function stored(raw: unknown): StoredUpdates {
  const value = normalizeStored(raw);
  if (!value) throw new UpdatesRequestError("The service sent an answer that is not update settings.", null);
  return value;
}

/** The daemon's update routes. The window never sends a project path: these settings are the person's own. */
export const daemonUpdates: DaemonUpdates = {
  getSettings: async () => stored(await request("/api/v1/updates/settings")),
  saveSettings: async patch => stored(await request("/api/v1/updates/settings", { method: "PUT", headers: JSON_HEADERS, body: JSON.stringify(patch) })),
  getActivity: async (limitMs): Promise<Activity | null> => normalizeActivity(await request(activityPath(), {}, limitMs)),
  getPair: async (appVersion, appRevision): Promise<PairReport | null> => normalizePair(await request(pairPath(appVersion, appRevision))),
  recordCheck: record => request("/api/v1/updates/last-check", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({
    outcome: record.outcome, trigger: record.trigger, version: record.version ?? null, message: (record.message ?? "").slice(0, 600) }) }),
  recordApplying: version => request("/api/v1/updates/applying", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ version }) }),
  clearApplying: () => request("/api/v1/updates/applying/clear", { method: "POST" }),
};

// ------------------------------------------------------------------------------------ the shell

/** What the desktop shell offers: command calls and events. Injected in tests; the real one loads Tauri lazily. */
export interface TauriBridge {
  isDesktop(): boolean;
  invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
  listen(event: string, handler: (payload: unknown) => void): Promise<() => void>;
}

export function tauriBridge(): TauriBridge {
  return {
    isDesktop: () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window,
    invoke: async (command, args) => {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke(command, args);
    },
    listen: async (event, handler) => {
      const { listen } = await import("@tauri-apps/api/event");
      const unlisten = await listen(event, message => handler(message.payload));
      // Stopping to listen is housekeeping: whether it works or not must not touch the update itself.
      return () => {
        try { void Promise.resolve(unlisten()).catch(() => undefined); } catch { /* the window is closing */ }
      };
    },
  };
}

export const NOT_DESKTOP = "Updates are made by the NanoMuck desktop app. This window is running in a browser, which has no updater, so nothing is checked here.";

function strings(raw: unknown): Record<string, string> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const answer: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) if (typeof value === "string") answer[key] = value;
  return answer;
}

/** A command that fails rejects with the shell's plain message (a string); an Error keeps its own. */
function failure(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error(typeof reason === "string" ? reason : String(reason));
}

export function normalizeShellSupport(raw: unknown): ShellSupport {
  const answer = strings(raw);
  if (!answer) return { desktop: true, configured: false, reason: "The shell sent an answer this window cannot read, so updates are not used.", shellVersion: null, daemonVersion: null, pair: "unknown" };
  const pair = ["same", "different", "unreachable"].includes(answer.pair) ? answer.pair as ShellSupport["pair"] : "unknown";
  return {
    desktop: true, configured: answer.configured === "true", reason: answer.reason ?? "",
    shellVersion: answer.shellVersion || null, daemonVersion: answer.daemonVersion || null, pair,
  };
}

export function normalizeCheckAnswer(raw: unknown): CheckResult {
  const answer = strings(raw);
  if (answer?.state === "up_to_date") return { state: "up_to_date", currentVersion: answer.currentVersion ?? "" };
  if (answer?.state === "available" && answer.version) {
    return {
      state: "available", version: answer.version, currentVersion: answer.currentVersion ?? "", date: answer.date || null,
      notes: answer.notes ?? "", host: answer.host || null, downloaded: answer.downloaded === "true",
    };
  }
  throw new Error("The shell sent an answer to the update check that this window cannot read.");
}

export function normalizeInstallAnswer(raw: unknown): InstallResult {
  const answer = strings(raw);
  const message = answer?.message ?? "";
  if (answer?.state === "installing") return { state: "installing", message: message || "The installer started." };
  if (answer?.state === "refused") {
    let activity: Activity | null = null;
    try { activity = answer.activity ? normalizeActivity(JSON.parse(answer.activity)) : null; } catch { activity = null; }
    return { state: "refused", why: answer.why === "busy" ? "busy" : "unknown", message: message || "The update was not installed.", activity };
  }
  if (answer?.state === "missing" || answer?.state === "changed") return { state: answer.state, message: message || "The update is not ready." };
  throw new Error("The shell sent an answer to the install request that this window cannot read.");
}

export function createShell(bridge: TauriBridge = tauriBridge()): ShellUpdates {
  // A browser tab has no shell: no command is ever sent, whatever the caller asks.
  const desktopOnly = () => { if (!bridge.isDesktop()) throw new Error(NOT_DESKTOP); };
  return {
    async support() {
      if (!bridge.isDesktop()) return { desktop: false, configured: false, reason: NOT_DESKTOP, shellVersion: null, daemonVersion: null, pair: "unknown" };
      try { return normalizeShellSupport(await bridge.invoke("update_support")); }
      catch (reason) { throw failure(reason); }
    },
    async check() {
      desktopOnly();
      try { return normalizeCheckAnswer(await bridge.invoke("update_check")); }
      catch (reason) { throw failure(reason); }
    },
    async download(version, onProgress) {
      desktopOnly();
      let stop: (() => void) | null = null;
      try {
        try {
          stop = await bridge.listen(PROGRESS_EVENT, payload => {
            if (Array.isArray(payload) && typeof payload[0] === "number") onProgress(payload[0], typeof payload[1] === "number" ? payload[1] : null);
          });
        } catch { /* progress is a nicety; the download does not need it */ }
        const answer = strings(await bridge.invoke("update_download", { expectedVersion: version }));
        if (answer?.state !== "downloaded") throw new Error(answer?.message || "The update could not be downloaded.");
      } catch (reason) { throw failure(reason); }
      finally { stop?.(); }
    },
    async install(version) {
      desktopOnly();
      try { return normalizeInstallAnswer(await bridge.invoke("update_install", { expectedVersion: version })); }
      catch (reason) { throw failure(reason); }
    },
  };
}
