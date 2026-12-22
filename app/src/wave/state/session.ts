/**
 * Session memory (docs/WAVEFORM_V2.md PER-01): the last state of up to 30 views and 2 MB in `localStorage`, least
 * recently used first, each with the hash of the view file it started from; and the precedence between it, the saved
 * view file and the default view. Every storage access is in try/catch: a private window or a full quota only costs the
 * memory, never the viewer.
 */
import type { WaveViewState } from "../model/types";
import { matchView, sha256Hex, validateViewState, type DataIdentity, type ValidatedView } from "./persist";

export const MEMORY_PREFIX = "nanomuck.wave.view.v1:";
export const MEMORY_MAX_VIEWS = 30;
/** In UTF-16 units of keys and values together. */
export const MEMORY_MAX_BYTES = 2 * 1024 * 1024;
export const MEMORY_DEBOUNCE_MS = 1000;

export interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function browserStorage(): StorageLike | null {
  try { return window.localStorage; } catch { return null; }
}

export interface MemoryEntry {
  state: WaveViewState;
  /** The hash of the view file the state was based on, or null when there was none. */
  base: string | null;
}

/** The hash of a view file's text that session memory remembers. */
export const viewHash = (text: string): string => sha256Hex(text).slice(0, 16);

export interface ViewMemory {
  read(key: string): MemoryEntry | null;
  /** False when the entry could not be stored. */
  write(key: string, entry: MemoryEntry): boolean;
  clear(key: string): void;
}

interface Stored { name: string; at: number; size: number }

export function createViewMemory(storage: StorageLike | null, project: string, clock: () => number = Date.now): ViewMemory {
  const full = (key: string): string => `${MEMORY_PREFIX}${project}:${key}`;
  let last = 0;
  /** Strictly increasing, so two writes in one millisecond keep their order. */
  const now = (): number => (last = Math.max(clock(), last + 1));
  const remove = (name: string): void => { try { storage?.removeItem(name); } catch { /* not remembered */ } };
  const stored = (): Stored[] => {
    const out: Stored[] = [];
    try {
      for (let i = 0; i < (storage?.length ?? 0); i++) {
        const name = storage!.key(i);
        if (!name?.startsWith(MEMORY_PREFIX)) continue;
        const value = storage!.getItem(name) ?? "";
        const at = Number(/^\{"at":(\d+),/.exec(value)?.[1] ?? 0);
        out.push({ name, at, size: name.length + value.length });
      }
    } catch { return []; }
    return out.sort((a, b) => a.at - b.at);
  };
  const put = (name: string, value: string): boolean => {
    try { storage!.setItem(name, value); return true; } catch { return false; }
  };
  const write = (key: string, entry: MemoryEntry): boolean => {
    if (!storage) return false;
    const name = full(key);
    const value = JSON.stringify({ at: now(), base: entry.base, view: entry.state });
    const size = name.length + value.length;
    if (size > MEMORY_MAX_BYTES) { remove(name); return false; }
    const others = stored().filter((item) => item.name !== name);
    let total = others.reduce((sum, item) => sum + item.size, 0);
    while (others.length > 0 && (others.length >= MEMORY_MAX_VIEWS || total + size > MEMORY_MAX_BYTES)) {
      const oldest = others.shift()!;
      remove(oldest.name);
      total -= oldest.size;
    }
    if (put(name, value)) return true;
    // The quota is full although the memory is within its own limits: drop the least recently used view and try once more.
    const oldest = others.shift();
    if (!oldest) return false;
    remove(oldest.name);
    return put(name, value);
  };
  return {
    write,
    read(key) {
      const name = full(key);
      let value: string | null = null;
      try { value = storage?.getItem(name) ?? null; } catch { return null; }
      if (value === null) return null;
      try {
        const parsed = JSON.parse(value) as { base?: unknown; view?: unknown };
        const { state } = validateViewState(parsed.view);
        if (state) {
          const entry = { state, base: typeof parsed.base === "string" ? parsed.base : null };
          put(name, JSON.stringify({ at: now(), base: entry.base, view: state }));
          return entry;
        }
      } catch { /* damaged: dropped below */ }
      remove(name);
      return null;
    },
    clear: (key) => remove(full(key)),
  };
}

/** What the chip beside the viewer says after opening (the words are in ui/strings.ts). */
export type ViewChip = "updated" | "rejected" | "mismatch";

export interface ChosenView {
  source: "file" | "memory" | "default";
  state: WaveViewState | null;
  chip: ViewChip | null;
  /** What the view shows that the data does not have: they become ghost rows. */
  missing: string[];
}

export interface ViewCandidates {
  /** The saved view file, when there is one. */
  file: { hash: string; result: ValidatedView } | null;
  memory: MemoryEntry | null;
}

/**
 * Precedence on open (a focus request is applied on top, temporarily): the saved view file when its hash differs from the
 * one the memory started from (a teammate's `git pull`), else the session memory, else the saved view, else the default.
 * A candidate that does not fit the data is passed over.
 */
export function chooseView({ file, memory }: ViewCandidates, data: DataIdentity): ChosenView {
  const saved = file?.result.state ? { source: "file" as const, state: file.result.state } : null;
  const remembered = memory ? { source: "memory" as const, state: memory.state } : null;
  const changed = saved !== null && memory !== null && memory.base !== file!.hash;
  const order = changed ? [{ ...saved, chip: "updated" as ViewChip }, remembered] : [remembered, saved];
  const rejected: ViewChip | null = file && !file.result.state ? "rejected" : null;
  let mismatched = false;
  for (const candidate of order) {
    if (!candidate) continue;
    const match = matchView(candidate.state, data);
    if (!match.ok) { mismatched = true; continue; }
    const chip = ("chip" in candidate ? candidate.chip : null) ?? (mismatched ? "mismatch" : rejected);
    return { source: candidate.source, state: candidate.state, chip, missing: match.missing };
  }
  return { source: "default", state: null, chip: mismatched ? "mismatch" : rejected, missing: [] };
}
