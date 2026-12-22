/**
 * The saved view of one document (PER-01): open (file and memory, by the stated precedence), remember (debounced 1 s),
 * Save view and Revert. The project file is read and written through the host's `ViewFileStore`; without one the view
 * lives in session memory only. Unsaved edits never reach the project.
 */
import type { WaveViewState } from "../model/types";
import { parseViewText, serializeView, viewFilePath, type DataIdentity } from "../state/persist";
import { MEMORY_DEBOUNCE_MS, browserStorage, chooseView, createViewMemory, viewHash, type ChosenView, type ViewMemory } from "../state/session";
import { S, fill } from "../ui/strings";

/** The project file API as the viewer needs it. */
export interface ViewFileStore {
  /** The text of a project file, or null when there is no such file. */
  read(path: string): Promise<string | null>;
  /** Writes the file; throws an Error whose message says why (read-only folder, conflict, disk full). */
  write(path: string, text: string): Promise<void>;
}

export interface PersistOptions {
  key: string;
  /** The keys this document's view had before, the last one first: their files are read while there is none under `key`; Save writes `key` only. */
  formerKey?: string | readonly string[];
  /** Distinguishes projects in session memory. */
  project?: string;
  files?: ViewFileStore | null;
  memory?: ViewMemory;
  debounceMs?: number;
  /** Told when the unsaved mark changes. */
  onDirty?(dirty: boolean): void;
}

export interface ViewPersistence {
  readonly path: string;
  readonly canSave: boolean;
  open(data: DataIdentity): Promise<ChosenView>;
  /** Sets what "unchanged" means, normally the view as applied after opening. */
  baseline(state: WaveViewState): void;
  /** A change of the view: stored in session memory after the debounce. `snapshot` is only called when it is stored. */
  changed(snapshot: () => WaveViewState): void;
  /** Stores a pending change now (the document closes). */
  flush(): void;
  /** Drops a pending change: a temporary override (a focus request) is not remembered. */
  forget(): void;
  save(state: WaveViewState): Promise<{ ok: true } | { ok: false; message: string }>;
  /** Back to the saved view (or the default): clears the memory and reads the file again. */
  revert(data: DataIdentity): Promise<ChosenView>;
  dirty(): boolean;
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error)).replace(/[.\s]+$/, "").slice(0, 300);

export function createViewPersistence(options: PersistOptions): ViewPersistence {
  const { key, formerKey, files = null, onDirty } = options;
  const memory = options.memory ?? createViewMemory(browserStorage(), options.project ?? "-");
  const delay = options.debounceMs ?? MEMORY_DEBOUNCE_MS;
  const path = viewFilePath(key);
  let base: string | null = null;
  let clean: string | null = null;
  let isDirty = false;
  let pending: (() => WaveViewState) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const mark = (next: boolean): void => { if (next !== isDirty) { isDirty = next; onDirty?.(next); } };
  const stop = (): void => { if (timer !== null) clearTimeout(timer); timer = null; pending = null; };
  const store = (): void => {
    const snapshot = pending;
    stop();
    if (!snapshot) return;
    const state = snapshot();
    const differs = serializeView(state) !== clean;
    mark(differs);
    if (differs) memory.write(key, { state, base }); else memory.clear(key);
  };
  const readAt = async (at: string): Promise<{ hash: string; result: ReturnType<typeof parseViewText> } | null> => {
    if (!files) return null;
    let source: string | null = null;
    try { source = await files.read(at); } catch { return null; }
    return source === null ? null : { hash: viewHash(source), result: parseViewText(source) };
  };
  const readFile = async () => {
    for (const at of [path, ...[formerKey ?? []].flat().map(viewFilePath)]) { const found = await readAt(at); if (found) return found; }
    return null;
  };

  return {
    path,
    canSave: files !== null,
    async open(data) {
      stop();
      const file = await readFile();
      base = file?.hash ?? null;
      const chosen = chooseView({ file, memory: memory.read(key) }, data);
      clean = file?.result.state ? serializeView(file.result.state) : null;
      mark(chosen.source === "memory");
      return chosen;
    },
    baseline(state) {
      if (clean === null && !isDirty) clean = serializeView(state);
    },
    changed(snapshot) {
      pending = snapshot;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(store, delay);
    },
    flush: store,
    forget: stop,
    async save(state) {
      if (!files) return { ok: false, message: fill(S.view.saveFailed, { reason: S.view.noProject }) };
      // A file a newer version wrote is never replaced (PER-01), also one that arrived after the view was opened.
      if ((await readAt(path))?.result.newer) return { ok: false, message: fill(S.view.saveFailed, { reason: S.view.newer }) };
      const source = serializeView(state);
      try { await files.write(path, source); } catch (error) {
        return { ok: false, message: fill(S.view.saveFailed, { reason: reasonOf(error) }) };
      }
      stop();
      base = viewHash(source);
      clean = source;
      memory.clear(key);
      mark(false);
      return { ok: true };
    },
    async revert(data) {
      stop();
      memory.clear(key);
      const file = await readFile();
      base = file?.hash ?? null;
      const chosen = chooseView({ file, memory: null }, data);
      clean = file?.result.state ? serializeView(file.result.state) : null;
      mark(false);
      return chosen;
    },
    dirty: () => isDirty,
  };
}
