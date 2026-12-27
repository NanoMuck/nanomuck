/**
 * App and daemon updates (checklist UPD-1 to UPD-3, docs/UPDATES.md): the shapes of
 * daemon/nanomuckd/updates, a defensive reader for its answers, the one function that decides
 * whether an update may be applied now, and the controller that runs the checks. No React and no
 * network of its own: the controller is handed the daemon's routes and the desktop shell's commands
 * (api/updatesClient.ts), so every rule below is tested with fakes.
 *
 * The rules the whole feature rests on:
 *   - The person's setting decides. "off" means no request to the update server, ever: the check,
 *     the download and the install each stop at it before they touch the shell. "notify" never
 *     installs without a click. Only "install_when_idle" installs by itself, and only when idle.
 *   - An update is never applied while anything runs or anything is unsaved (`decideApply`). What
 *     runs comes from the daemon (`GET /api/v1/activity`), asked again for every attempt; what is
 *     unsaved comes from the editor, read live right before the shell is asked. An answer that
 *     cannot be read counts as busy, not as idle. The desktop shell asks the daemon once more
 *     just before it starts the installer and refuses if work started in between.
 *   - A release that is not newer than the installed one is never applied.
 *   - Unknown stays unknown: a state this window does not recognise is shown as not checked.
 */
import { CHANNELS, type Channel } from "./toolchain";

// ------------------------------------------------------------------------------------ versions

const IDENTIFIER = "(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)";
const SEMVER = new RegExp(
  `^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-(${IDENTIFIER}(?:\\.${IDENTIFIER})*))?(?:\\+([0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*))?$`);

export interface ParsedVersion { major: number; minor: number; patch: number; pre: (number | string)[] }

/** A version as NanoMuck writes it (`0.4.0-alpha.5`), or null. Semantic Versioning 2.0.0. */
export function parseVersion(value: string | null | undefined): ParsedVersion | null {
  const match = SEMVER.exec((value ?? "").trim());
  if (!match) return null;
  const pre = match[4] ? match[4].split(".").map(part => /^\d+$/.test(part) ? Number(part) : part) : [];
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), pre };
}

/** -1, 0 or 1 by SemVer precedence (a release is above its pre-releases; build metadata is ignored); null when either is not a version. */
export function compareVersions(first: string | null | undefined, second: string | null | undefined): -1 | 0 | 1 | null {
  const a = parseVersion(first), b = parseVersion(second);
  if (!a || !b) return null;
  for (const key of ["major", "minor", "patch"] as const) if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  if (a.pre.length === 0 || b.pre.length === 0) return a.pre.length === b.pre.length ? 0 : a.pre.length === 0 ? 1 : -1;
  for (let index = 0; index < Math.min(a.pre.length, b.pre.length); index += 1) {
    const x = a.pre[index], y = b.pre[index];
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return x < y ? -1 : 1;
    if (typeof x === "number") return -1;                       // numeric identifiers sort below alphanumeric ones
    if (typeof y === "number") return 1;
    return x < y ? -1 : 1;
  }
  return a.pre.length === b.pre.length ? 0 : a.pre.length < b.pre.length ? -1 : 1;
}

/** True only when `candidate` is a version above `current`; anything unreadable is not an upgrade. */
export function isNewerVersion(candidate: string | null | undefined, current: string | null | undefined): boolean {
  return compareVersions(candidate, current) === 1;
}

/** What a pre-release calls itself, from its own version; "" for any other version, which says nothing about itself here. */
export function releaseWords(version: string): string {
  const label = parseVersion(version)?.pre[0];
  return label === "rc" ? "a release candidate" : label === "beta" ? "a beta version" : label === "alpha" ? "an alpha version" : "";
}

export interface ShellRange { min: string; max: string; policy: "exact" | "minor" }

/** Whether a window release is inside the range a service works with (daemon/nanomuckd/updates/compat.py); null when it cannot be compared. */
export function versionInRange(version: string | null | undefined, range: ShellRange): boolean | null {
  const candidate = parseVersion(version), base = parseVersion(range.min);
  if (!candidate || !base) return null;
  if (range.policy === "minor") return candidate.major === base.major && candidate.minor === base.minor;
  return compareVersions(version, range.min) === 0;
}

// -------------------------------------------------------------------------------- settings

export type UpdateMode = "notify" | "install_when_idle" | "off";
export const UPDATE_MODES: readonly UpdateMode[] = ["notify", "install_when_idle", "off"];
export const DEFAULT_MODE: UpdateMode = "notify";

/**
 * Plain-language words for each choice: what happens, and what never does. `caution` is a limit the
 * person should know before choosing it (checklist UPD-4, going back after a failed installation, is
 * built, but was not tried with a real update yet).
 */
export const MODE_INFO: Record<UpdateMode, { label: string; sentence: string; caution?: string }> = {
  notify: {
    label: "Tell me when an update is available",
    sentence: "NanoMuck looks for updates by itself and tells you here. Nothing is downloaded or installed until you choose Install.",
  },
  install_when_idle: {
    label: "Install updates when NanoMuck is idle",
    sentence: "NanoMuck looks for updates, downloads one and installs it by itself, but only while no build, simulation, terminal or tool session is running and nothing is unsaved. It restarts to finish.",
    caution: "If an update does not finish or does not work, NanoMuck asks at the next start what to do. This was not tried with a real update yet: if it does not help, install NanoMuck again by hand. Your projects are kept.",
  },
  off: {
    label: "Never check for updates",
    sentence: "NanoMuck makes no request to look for updates, not even when you ask. You update by installing a newer build yourself.",
  },
};

export interface UpdateSettings { mode: UpdateMode; channel: Channel; automaticChecks: boolean }
export type CheckOutcome = "up_to_date" | "available" | "failed" | "skipped";
export interface LastCheck { at: string; outcome: CheckOutcome; trigger: "automatic" | "manual"; version: string | null; message: string }
export interface StoredUpdates {
  settings: UpdateSettings;
  lastCheck: LastCheck | null;
  /** The update the app last started installing (it lets the pair check say "restart"). */
  applying: { version: string; at: string } | null;
  /** Set when the saved file could not be read or held a value this version does not know. */
  problem: string | null;
  /** Where the settings are kept: the person's own folder, never a project. */
  location: string;
}

export const OUTCOME_LABEL: Record<CheckOutcome, string> = {
  up_to_date: "Up to date", available: "An update is available", failed: "The check failed", skipped: "Not checked",
};

// ---------------------------------------------------------------------------- reading answers

function text(value: unknown, fallback = ""): string { return typeof value === "string" ? value : fallback; }
function object(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? value as T : fallback;
}
const CHANNEL_IDS = Object.keys(CHANNELS) as Channel[];

function normalizeLastCheck(raw: unknown): LastCheck | null {
  const item = object(raw);
  if (!item || typeof item.at !== "string") return null;
  return {
    at: item.at,
    outcome: oneOf<CheckOutcome>(item.outcome, ["up_to_date", "available", "failed", "skipped"], "skipped"),
    trigger: item.trigger === "manual" ? "manual" : "automatic",
    version: typeof item.version === "string" ? item.version : null,
    message: text(item.message),
  };
}

/** The saved settings as the daemon sent them, or null when the answer is not recognisable. */
export function normalizeStored(raw: unknown): StoredUpdates | null {
  const root = object(raw), settings = object(root?.settings);
  if (!root || !settings) return null;
  const mode = oneOf(settings.mode, UPDATE_MODES, DEFAULT_MODE);
  const applying = object(root.applying);
  return {
    settings: { mode, channel: oneOf(settings.channel, CHANNEL_IDS, "lts"), automaticChecks: mode !== "off" },
    lastCheck: normalizeLastCheck(root.lastCheck),
    applying: applying && typeof applying.version === "string" && typeof applying.at === "string" ? { version: applying.version, at: applying.at } : null,
    problem: typeof root.problem === "string" && root.problem ? root.problem : null,
    location: text(root.location),
  };
}

// ------------------------------------------------------------------------------- activity

export type ReasonKind = "job" | "pipeline" | "terminal" | "native_tool" | "toolchain_install" | "runtime_setup" | "unknown";
const REASON_KINDS: readonly ReasonKind[] = ["job", "pipeline", "terminal", "native_tool", "toolchain_install", "runtime_setup", "unknown"];
export const REASON_LABEL: Record<ReasonKind, string> = {
  job: "Running job", pipeline: "RTL-to-GDS run", terminal: "Open terminal", native_tool: "Open tool session",
  toolchain_install: "Tool installation", runtime_setup: "Linux runtime setup", unknown: "Could not be checked",
};
/** What runs. The fields after `summary` are there when the service knows them; `includes` names other entries that are a part of this one. */
export interface ActivityReason {
  kind: ReasonKind; id: string; summary: string;
  projectRoot?: string; projectName?: string; descriptorPath?: string; startedAt?: string; jobKind?: string; tool?: string; path?: string; includes?: string[];
}
const REASON_TEXTS = ["projectRoot", "projectName", "descriptorPath", "startedAt", "jobKind", "tool", "path"] as const;
export interface Activity { idle: boolean; reasons: ActivityReason[]; checkedAt: string | null }

/**
 * What the daemon says is running. `idle` is true only when the daemon said so and listed nothing; a
 * list with entries and `idle: true` is read as busy. An answer without a boolean `idle` is not an
 * answer (null): callers treat it as "cannot tell", never as idle.
 */
export function normalizeActivity(raw: unknown): Activity | null {
  const root = object(raw);
  if (!root || typeof root.idle !== "boolean") return null;
  const reasons = (Array.isArray(root.reasons) ? root.reasons : []).flatMap(item => {
    const reason = object(item);
    if (!reason) return [];
    const found: ActivityReason = { kind: oneOf(reason.kind, REASON_KINDS, "unknown"), id: text(reason.id), summary: text(reason.summary, "Something is running") };
    for (const name of REASON_TEXTS) if (typeof reason[name] === "string" && reason[name]) found[name] = reason[name];
    const parts = Array.isArray(reason.includes) ? reason.includes.filter((part): part is string => typeof part === "string") : [];
    if (parts.length) found.includes = parts;
    return [found];
  });
  return { idle: root.idle && reasons.length === 0, reasons, checkedAt: typeof root.checkedAt === "string" ? root.checkedAt : null };
}

// ---------------------------------------------------------------------------- release pair

export type PairState = "match" | "compatible" | "restart" | "repair" | "unknown";
export interface PairReport {
  state: PairState;
  title: string;
  message: string;
  nextStep: string;
  app: { version: string | null; revision: string | null; reported: boolean };
  daemon: { version: string; revision: string; apiVersion: number; startedAt: string | null };
  compatibleShell: ShellRange;
  inRange: boolean | null;
}
const PAIR_STATES: readonly PairState[] = ["match", "compatible", "restart", "repair", "unknown"];

export function normalizePair(raw: unknown): PairReport | null {
  const root = object(raw), app = object(root?.app), daemon = object(root?.daemon), range = object(root?.compatibleShell);
  if (!root || !app || !daemon || !range) return null;
  return {
    state: oneOf(root.state, PAIR_STATES, "unknown"),
    title: text(root.title), message: text(root.message), nextStep: text(root.nextStep),
    app: { version: typeof app.version === "string" ? app.version : null, revision: typeof app.revision === "string" ? app.revision : null, reported: app.reported === true },
    daemon: { version: text(daemon.version), revision: text(daemon.revision), apiVersion: typeof daemon.apiVersion === "number" ? daemon.apiVersion : 0, startedAt: typeof daemon.startedAt === "string" ? daemon.startedAt : null },
    compatibleShell: { min: text(range.min), max: text(range.max), policy: range.policy === "minor" ? "minor" : "exact" },
    inRange: typeof root.inRange === "boolean" ? root.inRange : null,
  };
}

export interface PairNotice { tone: "attention" | "info"; title: string; message: string; nextStep: string }

/**
 * The notice for a window and a service that are not the same release, or null when there is none
 * to show: "Restart to finish the update" when an update was applied after the service started,
 * "Repair the installation" when the two do not match and nothing explains it. `shellPair` is the
 * shell's own comparison of its version with the service on the port; it only matters when the
 * service could not be asked.
 */
export function pairNotice(report: PairReport | null, shellPair: ShellSupport["pair"] | null = null): PairNotice | null {
  if (report) {
    if (report.state === "restart" || report.state === "repair") return { tone: "attention", title: report.title, message: report.message, nextStep: report.nextStep };
    if (report.state === "compatible") return { tone: "info", title: report.title, message: report.message, nextStep: report.nextStep };
    return null;
  }
  if (shellPair === "different") {
    return {
      tone: "attention", title: "Repair the installation",
      message: "The NanoMuck window and the background service on this computer are different releases.",
      nextStep: "Quit NanoMuck completely and start it again. If this message comes back, restart the computer, and if it still does, install the newest build again; your projects, results and Linux runtime are kept.",
    };
  }
  return null;
}

// ------------------------------------------------------------------------------- the shell

export interface ShellSupport {
  /** False when this window is not the desktop app (a browser tab): there is no updater at all. */
  desktop: boolean;
  /** The build holds a real signing key and update address. */
  configured: boolean;
  /** The plain reason when it does not. */
  reason: string;
  shellVersion: string | null;
  daemonVersion: string | null;
  /** The shell's own comparison of its version with the service on the port. */
  pair: "same" | "different" | "unreachable" | "unknown";
}
export interface Offer {
  version: string;
  currentVersion: string;
  date: string | null;
  /** Release notes, as plain text. Never rendered as HTML or Markdown: the manifest is not signed. */
  notes: string;
  /** Where the installer would be downloaded from (host name only). */
  host: string | null;
  downloaded: boolean;
}
export type CheckResult = { state: "up_to_date"; currentVersion: string } | ({ state: "available" } & Offer);
export type InstallResult =
  | { state: "installing"; message: string }
  | { state: "refused"; why: "busy" | "unknown"; message: string; activity: Activity | null }
  | { state: "missing" | "changed"; message: string };

export const NOTES_DISPLAY_LIMIT = 4000;

/** Release notes for display: control characters removed, a very long text cut short and said so. */
export function displayNotes(notes: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = notes.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").replace(/\r\n/g, "\n").trim();
  return clean.length > NOTES_DISPLAY_LIMIT ? `${clean.slice(0, NOTES_DISPLAY_LIMIT)}\n\n[The notes were cut short here.]` : clean;
}

// -------------------------------------------------------------- may it be applied now?

export interface UnsavedState { files: string[] }
export interface DeferReason { source: "service" | "editor"; kind: ReasonKind | "unsaved" | "unreadable"; text: string }
export interface ApplyInput {
  /** "user": the person chose Install now. "automatic": the idle watch of "install when idle". */
  trigger: "user" | "automatic";
  mode: UpdateMode | null;
  shell: Pick<ShellSupport, "desktop" | "configured" | "reason"> | null;
  currentVersion: string;
  offered: { version: string } | null;
  downloaded: boolean;
  /** Null: the daemon could not be asked or its answer could not be read. */
  activity: Activity | null;
  unsaved: UnsavedState;
}
export type ApplyDecision =
  | { action: "apply"; version: string }
  /** Notify mode: an update found by itself waits for the person's go-ahead. */
  | { action: "ask"; version: string; message: string }
  /** Something runs or is unsaved: wait, and say what. */
  | { action: "defer"; reasons: DeferReason[]; message: string }
  /** Nothing can be applied: updates are off, none is offered, it is not newer, or this build cannot verify updates. */
  | { action: "unavailable"; message: string };

const MAX_FILES_LISTED = 3;
/** The daemon's side of a decision that only the editor can hold back (the daemon was asked a moment ago). */
const NOTHING_RUNNING: Activity = { idle: true, reasons: [], checkedAt: null };

/** One line for one thing: the build inside a pipeline run, the tests of a list and the runs of an experiment are not listed again. */
export function wholeWork(reasons: readonly ActivityReason[]): ActivityReason[] {
  const parts = new Set(reasons.flatMap(item => item.includes ?? []));
  return reasons.filter(item => !parts.has(item.id));
}

export function describeReason(reason: DeferReason): string { return reason.text; }

function deferReasons(activity: Activity | null, unsaved: UnsavedState): DeferReason[] {
  const reasons: DeferReason[] = [];
  if (activity === null) {
    reasons.push({ source: "service", kind: "unreadable", text: "NanoMuck could not ask the background service whether anything is running, so it assumes something is." });
  } else if (!activity.idle) {
    if (activity.reasons.length === 0) reasons.push({ source: "service", kind: "unknown", text: "The background service says it is busy." });
    const whole = wholeWork(activity.reasons);
    // An answer in which each one is part of another names them all: something runs, so it is never read as idle.
    for (const item of whole.length ? whole : activity.reasons) reasons.push({ source: "service", kind: item.kind, text: `${REASON_LABEL[item.kind]}: ${item.summary}` });
  }
  const files = unsaved.files;
  if (files.length > 0) {
    const names = files.slice(0, MAX_FILES_LISTED).join(", ");
    const more = files.length > MAX_FILES_LISTED ? ` and ${files.length - MAX_FILES_LISTED} more` : "";
    reasons.push({ source: "editor", kind: "unsaved", text: `Unsaved changes in ${names}${more}` });
  }
  return reasons;
}

/** The sentence shown when an update waits: the first reason and how many more there are. */
export function deferMessage(reasons: DeferReason[]): string {
  if (reasons.length === 0) return "";
  const [first, ...rest] = reasons;
  return `Not now. ${first.text}${rest.length ? ` (and ${rest.length} more)` : ""}. The update waits until nothing is running and everything is saved.`;
}

/**
 * The one place that decides whether an update may be applied now. Pure: the same input gives the
 * same answer, and every input that matters is in `input`. It applies only when the person's setting
 * allows it, the build can verify updates, a newer version is offered and downloaded, the daemon
 * says nothing runs and nothing is unsaved.
 */
export function decideApply(input: ApplyInput): ApplyDecision {
  if (input.mode === null) return { action: "unavailable", message: "Your update settings have not been read yet, so nothing is installed." };
  if (input.mode === "off") return { action: "unavailable", message: "Updates are turned off, so nothing is installed. Change the setting to update." };
  if (!input.shell || !input.shell.desktop || !input.shell.configured) {
    return { action: "unavailable", message: input.shell?.reason || "This build cannot install updates." };
  }
  if (!input.offered) return { action: "unavailable", message: "No update is available." };
  if (!isNewerVersion(input.offered.version, input.currentVersion)) {
    return { action: "unavailable", message: `Version ${input.offered.version} is not newer than the installed ${input.currentVersion}, so it is not installed.` };
  }
  if (!input.downloaded) return { action: "unavailable", message: `Version ${input.offered.version} is not downloaded yet.` };
  if (input.trigger === "automatic" && input.mode === "notify") {
    return { action: "ask", version: input.offered.version, message: `Version ${input.offered.version} is ready. Choose Install to apply it; nothing is installed until you do.` };
  }
  const reasons = deferReasons(input.activity, input.unsaved);
  if (reasons.length > 0) return { action: "defer", reasons, message: deferMessage(reasons) };
  return { action: "apply", version: input.offered.version };
}

// -------------------------------------------------------------------------------- timing

export const STARTUP_DELAY_MS = 20_000;
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const RETRY_AFTER_FAILURE_MS = 30 * 60 * 1000;
export const IDLE_POLL_MS = 15_000;

/**
 * How long until the next automatic check, or null when none is due ever (updates are off). A check
 * that was made recently is not repeated at start: the last check's time is kept by the daemon.
 * The first check waits a little so it never slows the window's start.
 */
export function nextCheckDelayMs(input: { mode: UpdateMode; lastCheck: LastCheck | null; now: number; afterCheck?: boolean }): number | null {
  if (input.mode === "off") return null;
  // A "skipped" record says no request was made (updates were off, or this build cannot check): it is
  // not a check, so it never postpones the first real one.
  const made = input.lastCheck && input.lastCheck.outcome !== "skipped" ? input.lastCheck : null;
  const last = made ? Date.parse(made.at) : NaN;
  const interval = made?.outcome === "failed" ? RETRY_AFTER_FAILURE_MS : CHECK_INTERVAL_MS;
  if (input.afterCheck) return interval;
  if (!Number.isFinite(last)) return STARTUP_DELAY_MS;
  return Math.max(STARTUP_DELAY_MS, last + interval - input.now);
}

/** The date an update was published, for a sentence: "November 24, 2026" in the person's language; what the server wrote when it is not a date. */
export function publishedOn(value: string | null | undefined, locale?: string): string {
  if (!value) return "";
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return value;
  try { return new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" }).format(time); }
  catch { return value; }
}

/** "3 hours ago", "just now", for the last-check line. */
export function ago(iso: string, now: number = Date.now()): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "at an unknown time";
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

// ------------------------------------------------------------------------------ controller

/** The daemon's routes (api/updatesClient.ts implements them; tests pass fakes). */
export interface DaemonUpdates {
  getSettings(): Promise<StoredUpdates>;
  saveSettings(patch: { mode?: UpdateMode; channel?: Channel }): Promise<StoredUpdates>;
  /** `limitMs`: how long to wait for the answer; closing the window waits less than an update does. */
  getActivity(limitMs?: number): Promise<Activity | null>;
  getPair(appVersion: string, appRevision: string): Promise<PairReport | null>;
  recordCheck(record: { outcome: CheckOutcome; trigger: "automatic" | "manual"; version?: string | null; message?: string }): Promise<unknown>;
  recordApplying(version: string): Promise<unknown>;
  clearApplying(): Promise<unknown>;
}
/** The desktop shell's commands (src-tauri/src/updates.rs). The only code that touches the update server. */
export interface ShellUpdates {
  support(): Promise<ShellSupport>;
  check(): Promise<CheckResult>;
  download(version: string, onProgress: (received: number, total: number | null) => void): Promise<void>;
  install(version: string): Promise<InstallResult>;
}

export type Phase = "idle" | "checking" | "downloading" | "ready" | "installing";
export interface Deferral { reasons: DeferReason[]; message: string; at: string }
export interface UpdateState {
  /** The first load of the settings and the shell's facts finished (whatever it found). */
  loaded: boolean;
  settings: UpdateSettings | null;
  /** Why the settings could not be read or saved. */
  settingsError: string | null;
  /** What the saved file said was wrong with it (an unknown value, a damaged file). */
  settingsProblem: string | null;
  /** The choice the person just made while the service is still saving it (display only: no rule reads it). */
  pendingMode: UpdateMode | null;
  location: string | null;
  support: ShellSupport | null;
  lastCheck: LastCheck | null;
  offer: Offer | null;
  phase: Phase;
  progress: { received: number; total: number | null } | null;
  /** Why the last attempt to apply an update waited. */
  deferral: Deferral | null;
  /** A sentence about the last thing that happened (not an error). */
  notice: string | null;
  error: string | null;
  pair: PairReport | null;
}

export const INITIAL_STATE: UpdateState = {
  loaded: false, settings: null, settingsError: null, settingsProblem: null, pendingMode: null, location: null, support: null,
  lastCheck: null, offer: null, phase: "idle", progress: null, deferral: null, notice: null, error: null, pair: null,
};

export interface UpdateDeps {
  daemon: DaemonUpdates;
  shell: ShellUpdates;
  /** What is unsaved in the editor right now (read live, never cached). */
  getUnsaved: () => UnsavedState;
  /** This window's own release and build. */
  currentVersion: string;
  appRevision: string;
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

function messageOf(reason: unknown): string { return reason instanceof Error ? reason.message : String(reason); }

export class UpdateController {
  private state: UpdateState = INITIAL_STATE;
  private readonly listeners = new Set<() => void>();
  private checkTimer: unknown = null;
  private idleTimer: unknown = null;
  private started = false;
  private working = false;
  private idleBusy = false;
  private readonly now: () => number;
  private readonly setTimer: (callback: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  constructor(private readonly deps: UpdateDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.setTimer = deps.setTimer ?? ((callback, ms) => globalThis.setTimeout(callback, ms));
    this.clearTimer = deps.clearTimer ?? (handle => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  /** For `useSyncExternalStore`: the same object until something changes. */
  getState = (): UpdateState => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private set(patch: Partial<UpdateState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of [...this.listeners]) listener();
  }

  // ----------------------------------------------------------------------------- lifecycle

  /** Reads the settings and the shell's facts, then schedules the automatic checks. */
  async start(): Promise<void> {
    this.started = true;
    await this.load();
    if (this.started) this.scheduleCheck(false);
  }

  stop(): void {
    this.started = false;
    this.cancelTimers();
  }

  private cancelTimers(): void {
    if (this.checkTimer !== null) this.clearTimer(this.checkTimer);
    if (this.idleTimer !== null) this.clearTimer(this.idleTimer);
    this.checkTimer = this.idleTimer = null;
  }

  async load(): Promise<void> {
    const [stored, support, pair] = await Promise.allSettled([
      this.deps.daemon.getSettings(), this.deps.shell.support(),
      this.deps.daemon.getPair(this.deps.currentVersion, this.deps.appRevision),
    ]);
    const patch: Partial<UpdateState> = { loaded: true };
    if (stored.status === "fulfilled") {
      Object.assign(patch, { settings: stored.value.settings, lastCheck: stored.value.lastCheck, settingsProblem: stored.value.problem, location: stored.value.location, settingsError: null });
    } else {
      patch.settingsError = `Your update settings could not be read: ${messageOf(stored.reason)}`;
    }
    patch.support = support.status === "fulfilled" ? support.value : {
      desktop: false, configured: false, reason: `The update support of this window could not be read: ${messageOf(support.reason)}`,
      shellVersion: null, daemonVersion: null, pair: "unknown",
    };
    patch.pair = pair.status === "fulfilled" ? pair.value : null;
    this.set(patch);
  }

  /** Looks again at the release pair (after a restart prompt, or when the window is shown again). */
  async refreshPair(): Promise<void> {
    try { this.set({ pair: await this.deps.daemon.getPair(this.deps.currentVersion, this.deps.appRevision) }); }
    catch { this.set({ pair: null }); }
  }

  private scheduleCheck(afterCheck: boolean): void {
    if (this.checkTimer !== null) this.clearTimer(this.checkTimer);
    this.checkTimer = null;
    const { settings, support, lastCheck } = this.state;
    if (!this.started || !settings || !support?.desktop || !support.configured) return;
    const delay = nextCheckDelayMs({ mode: settings.mode, lastCheck, now: this.now(), afterCheck });
    if (delay === null) return;
    this.checkTimer = this.setTimer(() => { this.checkTimer = null; void this.check("automatic"); }, delay);
  }

  // -------------------------------------------------------------------------- the setting

  /**
   * Whether updates are off, for every rule that decides to contact anything. A choice to turn them off
   * counts from the moment the person makes it (a restriction does not wait for the save); every other
   * choice counts only once the service has kept it.
   */
  private isOff(): boolean {
    return this.state.pendingMode === "off" || this.state.settings?.mode === "off";
  }

  /**
   * Saves the person's choice. The screen shows it at once (`pendingMode`). Turning updates off acts at
   * once; any other choice acts only after the service has kept it: those rules read `settings`, which
   * only changes after the save.
   */
  async setMode(mode: UpdateMode): Promise<void> {
    this.set({ pendingMode: mode, settingsError: null });
    try {
      const stored = await this.deps.daemon.saveSettings({ mode });
      this.set({ pendingMode: null, settings: stored.settings, settingsProblem: stored.problem, settingsError: null, location: stored.location, notice: null });
    } catch (reason) {
      this.set({ pendingMode: null, settingsError: `Your choice could not be saved: ${messageOf(reason)}` });
      return;
    }
    if (mode === "off") {
      this.cancelTimers();
      this.set({ deferral: null, notice: "Updates are off. NanoMuck will not contact the update server." });
      return;
    }
    if (mode !== "install_when_idle" && this.idleTimer !== null) { this.clearTimer(this.idleTimer); this.idleTimer = null; }
    if (this.state.offer && mode === "install_when_idle") { void this.afterOffer(); return; }
    this.scheduleCheck(false);
  }

  // ------------------------------------------------------------------------------- checks

  private async record(outcome: CheckOutcome, trigger: "automatic" | "manual", version: string | null, message: string): Promise<void> {
    const entry: LastCheck = { at: new Date(this.now()).toISOString(), outcome, trigger, version, message };
    this.set({ lastCheck: entry });
    try { await this.deps.daemon.recordCheck({ outcome, trigger, version, message }); }
    catch { /* the record is a convenience; the screen already shows it */ }
  }

  /**
   * Looks for an update. With updates off, or in a build that cannot verify updates, no request is
   * made: the shell is not even asked. `manual` is the "Check now" button; `automatic` the timer.
   */
  async check(trigger: "automatic" | "manual" = "manual"): Promise<void> {
    if (this.state.phase === "checking" || this.state.phase === "downloading" || this.state.phase === "installing") return;
    const { settings, support } = this.state;
    if (!settings) { this.set({ error: "Your update settings have not been read yet." }); return; }
    if (this.isOff()) { await this.record("skipped", trigger, null, "Updates are off: no request was made."); return; }
    if (!support?.desktop || !support.configured) {
      await this.record("skipped", trigger, null, support?.reason || "This build cannot check for updates.");
      return;
    }
    this.set({ phase: "checking", error: null, notice: null, deferral: null });
    try {
      const result = await this.deps.shell.check();
      if (this.isOff()) { this.set({ phase: "idle" }); return; }                                  // switched off while asking
      if (result.state === "up_to_date") {
        this.set({ phase: "idle", offer: null });
        await this.record("up_to_date", trigger, null, `This is the newest release (${result.currentVersion}).`);
      } else if (!isNewerVersion(result.version, this.deps.currentVersion)) {
        this.set({ phase: "idle", offer: null });
        await this.record("failed", trigger, result.version, `The update server offered ${result.version}, which is not newer than ${this.deps.currentVersion}. It was ignored.`);
      } else {
        const offer: Offer = { version: result.version, currentVersion: result.currentVersion, date: result.date, notes: result.notes, host: result.host, downloaded: result.downloaded };
        this.set({ phase: offer.downloaded ? "ready" : "idle", offer });
        await this.record("available", trigger, offer.version, `Version ${offer.version} is available.`);
      }
    } catch (reason) {
      const message = messageOf(reason);
      this.set({ phase: this.state.offer?.downloaded ? "ready" : "idle", error: message });
      await this.record("failed", trigger, null, message);
    }
    this.scheduleCheck(true);
    await this.afterOffer();
  }

  /** In "install when idle": an offered update is downloaded and then applied when idle. In "notify" nothing happens. */
  private async afterOffer(): Promise<void> {
    const { settings, offer } = this.state;
    if (settings?.mode !== "install_when_idle" || !offer) return;
    if (!offer.downloaded) await this.download();
    if (this.state.phase === "ready" && this.state.settings?.mode === "install_when_idle") this.watchIdle();
  }

  async download(): Promise<void> {
    const { offer, support } = this.state;
    if (!offer || this.state.phase === "downloading" || this.state.phase === "installing") return;
    if (this.isOff()) { this.set({ notice: "Updates are off, so nothing is downloaded." }); return; }
    if (!support?.desktop || !support.configured) return;
    this.set({ phase: "downloading", progress: null, error: null });
    try {
      await this.deps.shell.download(offer.version, (received, total) => this.set({ progress: { received, total } }));
      this.set({ phase: "ready", progress: null, offer: { ...offer, downloaded: true } });
    } catch (reason) {
      this.set({ phase: "idle", progress: null, error: messageOf(reason) });
    }
  }

  // -------------------------------------------------------------------------- applying

  /** The "Install" button: download the offered update if it is not downloaded yet, then apply it if it may be applied now. */
  async installNow(): Promise<void> {
    if (!this.state.offer) return;
    if (!this.state.offer.downloaded) await this.download();
    if (this.state.phase === "ready") await this.apply("user");
  }

  /**
   * "Install when idle": try now, and again every `IDLE_POLL_MS` for as long as the update waits. Each
   * try asks the daemon and the editor afresh (`apply`), so a build that started a second ago or an
   * unsaved edit holds the update back, with the reason shown.
   */
  private watchIdle(): void {
    if (this.idleTimer !== null || this.idleBusy) return;
    void this.idleTick();
  }

  private async idleTick(): Promise<void> {
    this.idleTimer = null;
    const { settings, phase } = this.state;
    if (!this.started || settings?.mode !== "install_when_idle" || phase !== "ready") return;
    this.idleBusy = true;
    try { await this.apply("automatic"); }
    finally { this.idleBusy = false; }
    if (this.started && this.state.settings?.mode === "install_when_idle" && this.state.phase === "ready") {
      this.idleTimer = this.setTimer(() => { void this.idleTick(); }, IDLE_POLL_MS);
    }
  }

  private async evaluate(trigger: "user" | "automatic"): Promise<ApplyDecision> {
    const facts = () => {
      const { settings, support, offer } = this.state;
      return {
        trigger, mode: this.isOff() ? "off" as const : settings?.mode ?? null, shell: support, currentVersion: this.deps.currentVersion,
        offered: offer ? { version: offer.version } : null, downloaded: Boolean(offer?.downloaded),
      };
    };
    // What runs and what is unsaved can only turn "yes" into "wait", never "no" into "yes": when the
    // setting, the build, the offer or the download already say no (or ask), nobody is asked anything.
    const early = decideApply({ ...facts(), activity: NOTHING_RUNNING, unsaved: { files: [] } });
    if (early.action !== "apply") return early;
    let activity: Activity | null = null;
    try { activity = await this.deps.daemon.getActivity(); } catch { activity = null; }
    return decideApply({ ...facts(), activity, unsaved: this.deps.getUnsaved() });
  }

  private defer(reasons: DeferReason[], message: string): void {
    this.set({ phase: "ready", deferral: { reasons, message, at: new Date(this.now()).toISOString() }, notice: null });
  }

  /**
   * Applies the downloaded update if (and only if) `decideApply` says so, with the daemon asked
   * and the editor read afresh for this attempt. The shell then asks the daemon once more and
   * refuses if work has started since. Returns the decision, so the screen can say why not.
   */
  async apply(trigger: "user" | "automatic" = "user"): Promise<ApplyDecision> {
    if (this.working) return { action: "unavailable", message: "An update step is already running." };
    this.working = true;
    try {
      const decision = await this.evaluate(trigger);
      if (decision.action === "defer") { this.defer(decision.reasons, decision.message); return decision; }
      if (decision.action === "ask") { this.set({ notice: decision.message, deferral: null }); return decision; }
      if (decision.action === "unavailable") { this.set({ notice: decision.message, deferral: null }); return decision; }
      return await this.install(decision);
    } finally {
      this.working = false;
    }
  }

  private async install(decision: Extract<ApplyDecision, { action: "apply" }>): Promise<ApplyDecision> {
    try {
      await this.deps.daemon.recordApplying(decision.version);   // lets the pair check say "restart" afterwards
      // The setting and the editor may have changed while that request was out: look once more, right before the shell.
      if (this.isOff()) { await this.clearApplying(); return { action: "unavailable", message: "Updates were turned off, so nothing is installed." }; }
      const unsaved = this.deps.getUnsaved();
      if (unsaved.files.length > 0) {
        await this.clearApplying();
        const reasons = deferReasons(NOTHING_RUNNING, unsaved);
        const deferred: ApplyDecision = { action: "defer", reasons, message: deferMessage(reasons) };
        this.defer(reasons, deferred.message);
        return deferred;
      }
      this.set({ phase: "installing", deferral: null, error: null, notice: "Starting the installer. NanoMuck closes and reopens by itself." });
      const result = await this.deps.shell.install(decision.version);
      if (result.state === "installing") { this.set({ notice: result.message }); return decision; }
      await this.clearApplying();
      if (result.state === "refused") {
        const reasons = result.why === "busy" && result.activity
          ? deferReasons(result.activity, { files: [] })
          : [{ source: "service" as const, kind: "unreadable" as const, text: result.message }];
        const message = deferMessage(reasons);
        this.defer(reasons, message);
        return { action: "defer", reasons, message };
      }
      this.set({ phase: "idle", offer: this.state.offer ? { ...this.state.offer, downloaded: false } : null, notice: result.message });
      return { action: "unavailable", message: result.message };
    } catch (reason) {
      await this.clearApplying();
      const message = messageOf(reason);
      this.set({ phase: this.state.offer?.downloaded ? "ready" : "idle", error: message });
      return { action: "unavailable", message };
    }
  }

  private async clearApplying(): Promise<void> {
    try { await this.deps.daemon.clearApplying(); } catch { /* a stale marker only ever explains a mismatch the person can see */ }
  }
}
