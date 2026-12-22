// Learner drafts and progress. A lesson's status is never read from storage: it is the result of
// running the engine's truth-table check on the current draft, with the learner's own earlier
// chips as its library. Stored passes are history (when it last passed, on which source), used
// only to say "changed since it passed".
import { errorMessage, type ChipLibrary, type GateLesson, type LearningEngine, type Verification } from "./contract";

export const STORAGE_KEY = "nanomuck.learning.v1";
export const EXPORT_KIND = "wafersmith-nand-learning";
/** The kind that the program wrote under its earlier name, until 0.5.0-rc.3. Read, never written. */
const EARLIER_EXPORT_KIND = "siliconbench-nand-learning";
const MAX_IMPORT_BYTES = 1_000_000;
const MAX_DRAFT_CHARS = 64_000;

export interface PassRecord { at: string; hash: string }
export interface LearningState {
  schemaVersion: 1;
  drafts: Record<string, string>;
  passes: Record<string, PassRecord>;
  hintsShown: Record<string, number>;
  selected?: string;
}
export type LessonStatus = "explore" | "not_started" | "failing" | "changed" | "passed" | "blocked";
export interface LessonProgress {
  status: LessonStatus;
  draft: string;
  library: ChipLibrary;
  /** Prerequisite lessons that do not pass yet (status "blocked"). */
  waitingFor: string[];
  verification?: Verification;
  error?: string;
  /** Fingerprint of the draft and every library chip it was checked with. */
  hash: string;
}

export function emptyState(): LearningState {
  return { schemaVersion: 1, drafts: {}, passes: {}, hintsShown: {} };
}

/** FNV-1a: detects that a source changed; not a security measure. */
export function hashText(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function strings(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] =>
    typeof entry[1] === "string" && entry[1].length <= MAX_DRAFT_CHARS));
}

function counts(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] =>
    Number.isInteger(entry[1]) && (entry[1] as number) >= 0 && (entry[1] as number) <= 20));
}

function passRecords(value: unknown): Record<string, PassRecord> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, PassRecord] =>
    isRecord(entry[1]) && typeof entry[1].at === "string" && typeof entry[1].hash === "string"));
}

/** Saved work, or an empty state with the reason when storage is unavailable or damaged. When the
 * saved data exists but cannot be used, `damaged` holds it so nothing overwrites it before the
 * learner decides (download it, or start fresh). */
export function loadState(storage: Pick<Storage, "getItem"> | undefined): { state: LearningState; problem?: string; damaged?: string } {
  let raw: string | null | undefined;
  try { raw = storage?.getItem(STORAGE_KEY); } catch (error) {
    return { state: emptyState(), problem: `Browser storage could not be read (${errorMessage(error)}).` };
  }
  if (!raw) return { state: emptyState() };
  try {
    const data: unknown = JSON.parse(raw);
    if (!isRecord(data) || data.schemaVersion !== 1) return { state: emptyState(), damaged: raw, problem: "Saved learning work has an unknown format and was not loaded." };
    return { state: { schemaVersion: 1, drafts: strings(data.drafts), passes: passRecords(data.passes),
      hintsShown: counts(data.hintsShown), selected: typeof data.selected === "string" ? data.selected : undefined } };
  } catch (error) {
    return { state: emptyState(), damaged: raw, problem: `Saved learning work could not be read (${errorMessage(error)}).` };
  }
}

/** Saves; returns the problem when this browser storage refuses (private mode, quota, cleared). */
export function saveState(storage: Pick<Storage, "setItem"> | undefined, state: LearningState): string | null {
  try {
    if (!storage) return "Browser storage is not available.";
    storage.setItem(STORAGE_KEY, JSON.stringify(state));
    return null;
  } catch (error) {
    return errorMessage(error);
  }
}

/** Every lesson a lesson builds on, directly or through another lesson, in lesson order. */
export function dependenciesOf(lesson: GateLesson, lessons: GateLesson[]): GateLesson[] {
  const byId = new Map(lessons.map(item => [item.id, item]));
  const found = new Set<string>();
  const visit = (id: string) => {
    for (const prerequisite of byId.get(id)?.prerequisites ?? []) {
      if (!found.has(prerequisite) && byId.has(prerequisite)) { found.add(prerequisite); visit(prerequisite); }
    }
  };
  visit(lesson.id);
  return lessons.filter(item => found.has(item.id));
}

/** Check every lesson against the learner's current drafts. `intro` is explored, not graded. */
export function evaluateProgress(engine: LearningEngine, lessons: GateLesson[], state: LearningState,
                                 intro?: GateLesson): Record<string, LessonProgress> {
  const result: Record<string, LessonProgress> = {};
  if (intro) {
    const draft = state.drafts[intro.id] ?? intro.starter;
    result[intro.id] = { status: "explore", draft, library: {}, waitingFor: [], hash: hashText(draft) };
  }
  for (const lesson of lessons) {
    const draft = state.drafts[lesson.id] ?? lesson.starter;
    const dependencies = dependenciesOf(lesson, lessons);
    const waitingFor = dependencies.filter(item => result[item.id]?.status !== "passed").map(item => item.id);
    const library: ChipLibrary = {};
    for (const dependency of dependencies) {
      const source = result[dependency.id]?.draft ?? state.drafts[dependency.id] ?? dependency.starter;
      try { library[engine.parseChip(source).name] = source; } catch { /* reported on its own lesson */ }
    }
    const hash = hashText([draft, ...Object.keys(library).sort().map(name => `${name}\n${library[name]}`)].join("\n--\n"));
    const base = { draft, library, waitingFor, hash };
    if (waitingFor.length) { result[lesson.id] = { ...base, status: "blocked" }; continue; }
    let verification: Verification | undefined;
    let error: string | undefined;
    try { verification = engine.verifyTruthTable(draft, lesson, library); } catch (reason) { error = errorMessage(reason); }
    const status: LessonStatus = verification?.passed ? "passed"
      : state.passes[lesson.id] ? "changed"
      : draft === lesson.starter ? "not_started" : "failing";
    result[lesson.id] = { ...base, status, verification, error };
  }
  return result;
}

/** The state with a pass recorded for every lesson whose current check passes on new source. */
export function recordPasses(state: LearningState, progress: Record<string, LessonProgress>, now: string): LearningState {
  let passes = state.passes;
  for (const [id, item] of Object.entries(progress)) {
    if (item.status === "passed" && passes[id]?.hash !== item.hash) passes = { ...passes, [id]: { at: now, hash: item.hash } };
  }
  return passes === state.passes ? state : { ...state, passes };
}

export function exportState(state: LearningState, now: string): string {
  return JSON.stringify({
    schemaVersion: 1, kind: EXPORT_KIND, exportedAt: now,
    note: "Drafts and hints are restored on import. Recorded passes are history only: every lesson is checked again.",
    drafts: state.drafts, hintsShown: state.hintsShown, passes: state.passes,
  }, null, 2) + "\n";
}

/** Drafts and hint counts from an exported file, for known lessons only. Passes are never imported. */
/** Refuse a file that cannot be an export before reading it into memory. */
export function checkImportSize(bytes: number): void {
  if (bytes > MAX_IMPORT_BYTES) throw new Error("This file is too large to be a learning export (limit 1 MB).");
}

export function parseImport(text: string, lessonIds: string[]): { drafts: Record<string, string>; hintsShown: Record<string, number>; ignored: string[] } {
  if (text.length > MAX_IMPORT_BYTES) throw new Error("This file is too large to be a learning export (limit 1 MB).");
  let data: unknown;
  try { data = JSON.parse(text); } catch { throw new Error("This file is not valid JSON."); }
  if (!isRecord(data) || (data.kind !== EXPORT_KIND && data.kind !== EARLIER_EXPORT_KIND) || data.schemaVersion !== 1) {
    throw new Error("This is not a NanoMuck learning export.");
  }
  const known = new Set(lessonIds);
  const drafts = strings(data.drafts);
  const ignored = Object.keys(isRecord(data.drafts) ? data.drafts : {}).filter(id => !known.has(id) || !(id in drafts));
  return {
    drafts: Object.fromEntries(Object.entries(drafts).filter(([id]) => known.has(id))),
    hintsShown: Object.fromEntries(Object.entries(counts(data.hintsShown)).filter(([id]) => known.has(id))),
    ignored,
  };
}

/** Lessons whose current draft an import would replace (asked before replacing). */
export function draftsReplaced(state: LearningState, incoming: Record<string, string>): string[] {
  return Object.keys(incoming).filter(id => state.drafts[id] !== undefined && state.drafts[id] !== incoming[id]);
}
