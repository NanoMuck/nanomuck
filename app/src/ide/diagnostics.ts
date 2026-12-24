import { formatWhen as shortWhen } from "./dates";
/**
 * Recovery and the local diagnostics bundle (checklist INS-8): the shapes of
 * daemon/nanomuckd/repair.py and diagnostics.py, a defensive reader for their answers, and the
 * plain-language rules the screen shares. No React and no network here.
 *
 * What the feature rests on:
 *   - The daemon decides what repair may do. A window only asks for ids the plan listed, never
 *     builds a command itself, and offers a "Run" button for an item only when the plan says it is
 *     executable, runs from here and is not waiting for something that is running.
 *   - An answer never claims more than it says: a plan item whose `canLoseData` is anything but the
 *     boolean `false` is shown as able to lose data, an action kind this window does not know is a
 *     manual step, and a value that is missing is shown as not reported.
 *   - A bundle is exactly what the preview listed. This file only chooses which listed items are
 *     saved; the redacted text itself is made, shown and written by the daemon.
 *   - Nothing here is sent anywhere. The bundle is written to a folder the person chose.
 */

export type RepairActionKind = "run" | "open_runtime_setup" | "open_guide" | "manual";
export type RestartKind = "none" | "app" | "wsl" | "windows";
export type RepairOutcome = "done" | "unchanged" | "failed" | "skipped";
export type EntryKind = "facts" | "record" | "log";

export interface RepairEvidence { label: string; value: string }
export interface RepairAction { kind: RepairActionKind; label: string; target: string | null }

export interface RepairItem {
  id: string;
  order: number;
  title: string;
  /** What is wrong, in plain words. */
  problem: string;
  evidence: RepairEvidence[];
  /** The exact command when the fix is one command (argv); `steps` says everything the fix does. */
  command: string[] | null;
  steps: string[];
  action: RepairAction;
  /** True only for an item the daemon runs from this window when asked. */
  executable: boolean;
  whyNotExecutable: string | null;
  needsElevation: boolean;
  elevationNote: string;
  needsRestart: RestartKind;
  restartNote: string;
  /** True unless the daemon said exactly `false`: a missing answer is not "safe". */
  canLoseData: boolean;
  dataSafety: string;
  /** What running programs the fix stops, when it stops any. */
  interrupts: string | null;
  /** What is running now and keeps the fix from running (empty: nothing). */
  blockedBy: string[];
}

export interface RepairLogEntry {
  id: string;
  actionId: string;
  title: string;
  startedAt: string;
  finishedAt: string;
  outcome: RepairOutcome;
  message: string;
  command: string[] | null;
  details: string[];
}

export interface RepairPlan {
  generatedAt: string;
  overall: string;
  summary: string;
  items: RepairItem[];
  busy: string[];
  unchecked: string[];
  log: RepairLogEntry[];
  logProblem: string | null;
  never: string[];
}

export interface RepairActionResult {
  actionId: string;
  title: string;
  outcome: RepairOutcome;
  message: string;
  details: string[];
  startedAt: string;
  finishedAt: string;
  /** False when the repair log could not be written (the result is still true). */
  logged: boolean;
}

export interface RepairRunResult { ok: boolean; results: RepairActionResult[]; log: RepairLogEntry[] }

export interface BundleEntry {
  id: string;
  name: string;
  title: string;
  source: string;
  kind: EntryKind;
  available: boolean;
  reason: string | null;
  bytes: number;
  lines: number;
  sha256: string | null;
  /** The redacted text, cut to the start: what will be saved, not what was found. */
  preview: string;
  previewTruncated: boolean;
  /** Replacements made in this entry, by rule id. */
  redactions: Record<string, number>;
}

export interface RedactionRule { id: string; label: string; example: string }
export interface AlwaysIncluded { name: string; title: string; bytes: number | null }

export interface BundlePreview {
  previewId: string;
  generatedAt: string;
  expiresInSeconds: number;
  entries: BundleEntry[];
  totalBytes: number;
  alwaysIncluded: AlwaysIncluded[];
  redactionNotice: string;
  redactionRules: RedactionRule[];
  never: string[];
  network: string;
}

export interface SavedBundle {
  path: string;
  fileName: string;
  bytes: number;
  sha256: string;
  manifestSha256: string;
  createdAt: string;
  entries: { name: string; bytes: number; sha256: string }[];
  skipped: { id: string; reason: string }[];
  fromPreview: boolean;
  nextStep: string;
}

// ---------------------------------------------------------------------------- reading answers

const ACTION_KINDS: readonly RepairActionKind[] = ["run", "open_runtime_setup", "open_guide", "manual"];
const RESTARTS: readonly RestartKind[] = ["none", "app", "wsl", "windows"];
const OUTCOMES: readonly RepairOutcome[] = ["done", "unchanged", "failed", "skipped"];
const ENTRY_KINDS: readonly EntryKind[] = ["facts", "record", "log"];

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}
function optionalText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}
function count(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}
function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
    : [];
}
function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}
function argv(value: unknown): string[] | null {
  const list = strings(value);
  return Array.isArray(value) && list.length > 0 && list.length === value.length ? list : null;
}
function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? value as T : fallback;
}
function object(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function readItem(raw: Record<string, unknown>): RepairItem | null {
  const id = text(raw.id);
  if (!id) return null;
  const action = object(raw.action);
  const kind = oneOf(action.kind, ACTION_KINDS, "manual");
  return {
    id,
    order: count(raw.order),
    title: text(raw.title, id),
    problem: text(raw.problem, "The service did not say what is wrong."),
    evidence: records(raw.evidence).map(row => ({ label: text(row.label), value: text(row.value) })),
    command: argv(raw.command),
    steps: strings(raw.steps),
    action: { kind, label: text(action.label, "Do this yourself"), target: optionalText(action.target) },
    // Running needs everything to agree: the flag, the kind and a plan that is not paused.
    executable: raw.executable === true && kind === "run",
    whyNotExecutable: optionalText(raw.whyNotExecutable),
    needsElevation: raw.needsElevation === true,
    elevationNote: text(raw.elevationNote),
    needsRestart: oneOf(raw.needsRestart, RESTARTS, "none"),
    restartNote: text(raw.restartNote),
    canLoseData: raw.canLoseData !== false,
    dataSafety: text(raw.dataSafety),
    interrupts: optionalText(raw.interrupts),
    blockedBy: strings(raw.blockedBy),
  };
}

function readLog(raw: unknown): RepairLogEntry[] {
  return records(raw).flatMap(entry => {
    const id = text(entry.id);
    if (!id) return [];
    return [{
      id, actionId: text(entry.actionId), title: text(entry.title, text(entry.actionId)),
      startedAt: text(entry.startedAt), finishedAt: text(entry.finishedAt),
      outcome: oneOf(entry.outcome, OUTCOMES, "failed"), message: text(entry.message),
      command: argv(entry.command), details: strings(entry.details),
    }];
  });
}

export function normalizeRepairPlan(raw: unknown): RepairPlan {
  if (typeof raw !== "object" || raw === null) throw new Error("The service sent an answer that is not a repair plan.");
  const item = raw as Record<string, unknown>;
  const items = records(item.items).flatMap(row => { const read = readItem(row); return read ? [read] : []; })
    .sort((a, b) => a.order - b.order);
  return {
    generatedAt: text(item.generatedAt), overall: text(item.overall, "unknown"),
    summary: text(item.summary), items, busy: strings(item.busy), unchecked: strings(item.unchecked),
    log: readLog(item.log), logProblem: optionalText(item.logProblem), never: strings(item.never),
  };
}

export function normalizeRepairRun(raw: unknown): RepairRunResult {
  if (typeof raw !== "object" || raw === null) throw new Error("The service sent an answer that is not a repair result.");
  const item = raw as Record<string, unknown>;
  const results = records(item.results).map(row => ({
    actionId: text(row.actionId), title: text(row.title, text(row.actionId)),
    outcome: oneOf(row.outcome, OUTCOMES, "failed"), message: text(row.message),
    details: strings(row.details), startedAt: text(row.startedAt), finishedAt: text(row.finishedAt),
    logged: row.logged !== false,
  }));
  // "ok" needs the daemon's word and every result to agree.
  const allFine = results.length > 0 && results.every(row => row.outcome === "done" || row.outcome === "unchanged");
  return { ok: item.ok === true && allFine, results, log: readLog(item.log) };
}

function readCounts(value: unknown): Record<string, number> {
  const result: Record<string, number> = {};
  for (const [rule, number] of Object.entries(object(value))) if (typeof number === "number" && number > 0) result[rule] = number;
  return result;
}

export function normalizePreview(raw: unknown): BundlePreview {
  if (typeof raw !== "object" || raw === null) throw new Error("The service sent an answer that is not a bundle preview.");
  const item = raw as Record<string, unknown>;
  const entries = records(item.entries).flatMap((row): BundleEntry[] => {
    const id = text(row.id);
    if (!id) return [];
    const available = row.available === true;
    return [{
      id, name: text(row.name, id), title: text(row.title, id), source: text(row.source),
      kind: oneOf(row.kind, ENTRY_KINDS, "record"), available,
      reason: optionalText(row.reason), bytes: available ? count(row.bytes) : 0, lines: available ? count(row.lines) : 0,
      sha256: available ? optionalText(row.sha256) : null, preview: available ? text(row.preview) : "",
      previewTruncated: row.previewTruncated === true, redactions: readCounts(row.redactions),
    }];
  });
  const redaction = object(item.redaction);
  return {
    previewId: text(item.previewId), generatedAt: text(item.generatedAt), expiresInSeconds: count(item.expiresInSeconds),
    entries, totalBytes: entries.reduce((sum, entry) => sum + entry.bytes, 0),
    alwaysIncluded: records(item.alwaysIncluded).map(row => ({
      name: text(row.name), title: text(row.title), bytes: typeof row.bytes === "number" ? count(row.bytes) : null,
    })),
    redactionNotice: text(redaction.notice),
    redactionRules: records(redaction.rules).map(row => ({ id: text(row.id), label: text(row.label), example: text(row.example) })),
    never: strings(item.never), network: text(item.network),
  };
}

export function normalizeSaved(raw: unknown): SavedBundle {
  if (typeof raw !== "object" || raw === null) throw new Error("The service sent an answer that is not a saved bundle.");
  const item = raw as Record<string, unknown>;
  return {
    path: text(item.path), fileName: text(item.fileName), bytes: count(item.bytes), sha256: text(item.sha256),
    manifestSha256: text(item.manifestSha256), createdAt: text(item.createdAt),
    entries: records(item.entries).map(row => ({ name: text(row.name), bytes: count(row.bytes), sha256: text(row.sha256) })),
    skipped: records(item.skipped).map(row => ({ id: text(row.id), reason: text(row.reason) })),
    fromPreview: item.fromPreview === true,
    nextStep: text(item.nextStep, "Attach this file to your bug report."),
  };
}

// ---------------------------------------------------------------------------- wording

export const OUTCOME_LABEL: Record<RepairOutcome, string> = {
  done: "Done", unchanged: "Nothing to change", failed: "Did not work", skipped: "Not run",
};
export const RESTART_LABEL: Record<RestartKind, string> = {
  none: "No restart", app: "Restart NanoMuck", wsl: "Restarts the Linux environment", windows: "Restart Windows",
};
/** How the daemon's redaction rules are named in a count ("2 e-mail addresses"). */
export const REDACTION_NOUN: Record<string, [string, string]> = {
  "user-path": ["user name in a path", "user names in paths"],
  home: ["home folder", "home folders"],
  "user-name": ["user name", "user names"],
  "machine-name": ["computer name", "computer names"],
  "wsl-location": ["Linux disk folder", "Linux disk folders"],
  email: ["e-mail address", "e-mail addresses"],
  ip: ["IP address", "IP addresses"],
  mac: ["hardware address", "hardware addresses"],
  proxy: ["proxy setting", "proxy settings"],
  secret: ["secret", "secrets"],
  "private-key": ["private key", "private keys"],
  onedrive: ["OneDrive organisation", "OneDrive organisations"],
  sid: ["Windows account id", "Windows account ids"],
};

export function plural(number: number, one: string, many: string): string {
  return `${number} ${number === 1 ? one : many}`;
}

/** "3 e-mail addresses, 1 secret" or "nothing replaced". */
export function describeRedactions(counts: Record<string, number>): string {
  const parts = Object.entries(counts).filter(([, number]) => number > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([rule, number]) => { const [one, many] = REDACTION_NOUN[rule] ?? [rule, `${rule} items`]; return plural(number, one, many); });
  return parts.length > 0 ? parts.join(", ") : "nothing needed replacing";
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "unknown size";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** "10 Nov 2026, 14:03" in the viewer's own locale and time zone; the raw text when it is not a date. */
export function formatWhen(iso: string): string {
  return shortWhen(iso) || iso;
}

// ---------------------------------------------------------------------------- the plan

export type PlanTone = "ok" | "attention" | "idle";

/** Whether a repair button may be offered now: the daemon says it runs from here and nothing blocks it. */
export function canRunHere(item: RepairItem): boolean {
  return item.executable && item.action.kind === "run" && item.blockedBy.length === 0;
}

export function planTone(plan: RepairPlan): PlanTone {
  if (plan.items.length > 0) return "attention";
  return plan.overall === "ready" && plan.unchecked.length === 0 ? "ok" : "idle";
}

/** The ids of the items that can run, in plan order: what "Run every safe repair" would ask for. */
export function runnableIds(plan: RepairPlan): string[] {
  return plan.items.filter(canRunHere).map(item => item.id);
}

/** What the person is agreeing to, in one place: the steps, what stops, what restarts. */
export function consentText(item: RepairItem): string[] {
  const lines = [...item.steps];
  if (item.interrupts) lines.push(item.interrupts);
  if (item.needsRestart !== "none" && item.restartNote) lines.push(item.restartNote);
  if (item.needsElevation && item.elevationNote) lines.push(item.elevationNote);
  return lines;
}

/** What a guided item does when its button is pressed. */
export function guidedTarget(item: RepairItem): "runtime-setup" | "guide" | "none" {
  if (item.action.kind === "open_runtime_setup") return "runtime-setup";
  if (item.action.kind === "open_guide") return "guide";
  return "none";
}

// ---------------------------------------------------------------------------- the bundle

/** The entries a first look includes: every one that has something to save. */
export function defaultInclude(preview: BundlePreview): string[] {
  return preview.entries.filter(entry => entry.available).map(entry => entry.id);
}

/** Size of what is ticked (the README and the manifest, always in the zip, are small and counted apart). */
export function chosenBytes(preview: BundlePreview, include: readonly string[]): number {
  const chosen = new Set(include);
  return preview.entries.filter(entry => entry.available && chosen.has(entry.id)).reduce((sum, entry) => sum + entry.bytes, 0);
}

/** Only ids the preview lists as available: a stale tick never reaches the request. */
export function includeList(preview: BundlePreview, include: readonly string[]): string[] {
  const chosen = new Set(include);
  return preview.entries.filter(entry => entry.available && chosen.has(entry.id)).map(entry => entry.id);
}

/** A first check of the folder text, so an obvious slip does not cost a round trip. The service checks again. */
export function folderProblem(folder: string): string | null {
  const value = folder.trim();
  if (!value) return "Choose a folder to save the bundle in.";
  if (value.includes("\0")) return "That path is not a folder.";
  const absolute = /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\") || value.startsWith("/");
  if (!absolute) return "Type the whole folder path, starting with a drive letter such as C:\\.";
  return null;
}

/** The total the person sees before saving: only what is ticked, plus what every bundle holds. */
export function saveSummary(preview: BundlePreview, include: readonly string[]): string {
  const chosen = includeList(preview, include);
  if (chosen.length === 0) return "Nothing is ticked, so there is nothing to save.";
  return `${plural(chosen.length, "item", "items")}, about ${formatBytes(chosenBytes(preview, chosen))} before compression, plus a README and a manifest.`;
}

/** The sentence under a saved bundle: what it is, where, and what to do with it. */
export function savedSentence(saved: SavedBundle): string {
  return `Saved ${saved.fileName} (${formatBytes(saved.bytes)}).`;
}

/** Short form of a digest for display; the full value stays in the title and the copy action. */
export function shortDigest(digest: string, length = 12): string {
  return digest.length > length ? digest.slice(0, length) : digest;
}
