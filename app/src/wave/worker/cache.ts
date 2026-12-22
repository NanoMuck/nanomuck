/**
 * One memory budget and one model cache for every waveform document (docs/WAVEFORM_V2.md 5.4, PRF-05).
 *
 * The budget is 12.5 % of the memory the service reports as available (`GET /api/v1/system/memory`), clamped to
 * 512 MiB to 2 GiB; without the route it is the same share of `navigator.deviceMemory`, and without that the beta
 * default of 1 GiB (the spec's "else 4 GiB" is read as the memory assumed when nothing is known, 12.5 % of it is 0.5 GiB,
 * which the beta default of 1 GiB replaces until WebView2 is measured in W8).
 *
 * `ModelCache` keeps the finished models, keyed by (url, size, etag), refcounted by documents:
 *   - a second view of the same trace (Split right) and a replaced preview `acquire` the model instead of parsing again;
 *   - a hidden document (INT-03) marks its handle hidden: it keeps its model while nothing needs the room, and its model
 *     is evicted before any model a visible document holds; models nobody holds go first of all, least recently used first;
 *   - an evicted handle reads `model === null` and `evicted === true`: the document reloads when it is shown again;
 *   - a reload builds the new model before the old one is dropped (peak: both), unless the old one is over 25 % of the
 *     budget, in which case it is dropped first and the document shows `Reloading` (`beginReload`).
 */
import type { WaveModel } from "../model/types";

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;
export const BUDGET = {
  /** Share of the available memory. */
  share: 0.125,
  min: 512 * MIB,
  max: 2 * GIB,
  /** Beta default: used until the service answers and when nothing is known. */
  fallback: 1 * GIB,
  /** A reload drops the old model first when it holds more than this share of the budget. */
  reloadShare: 0.25,
} as const;

function clampBudget(bytes: number): number {
  return Math.min(BUDGET.max, Math.max(BUDGET.min, Math.round(bytes)));
}

/** The budget from what is known: the service's available bytes, else the browser's device memory in GiB, else the default. */
export function resolveBudget(known: { availableBytes?: number | null; deviceMemoryGiB?: number | null } = {}): number {
  const { availableBytes, deviceMemoryGiB } = known;
  if (typeof availableBytes === "number" && Number.isFinite(availableBytes) && availableBytes > 0) return clampBudget(availableBytes * BUDGET.share);
  if (typeof deviceMemoryGiB === "number" && Number.isFinite(deviceMemoryGiB) && deviceMemoryGiB > 0) return clampBudget(deviceMemoryGiB * GIB * BUDGET.share);
  return BUDGET.fallback;
}

/** Asks the service for the memory figures; any failure falls back to `deviceMemoryGiB`, then to the default. */
export async function loadBudget(fetchImpl: typeof fetch, url: string, deviceMemoryGiB?: number | null): Promise<number> {
  try {
    const response = await fetchImpl(url);
    if (response.ok) {
      const body = (await response.json()) as { availableBytes?: unknown };
      if (typeof body.availableBytes === "number") return resolveBudget({ availableBytes: body.availableBytes, deviceMemoryGiB });
    }
  } catch { /* no route, no network: the browser's figure or the default */ }
  return resolveBudget({ deviceMemoryGiB });
}

let current: number = BUDGET.fallback;
let shared: ModelCache | null = null;

/** The budget a session without an explicit `maxModelBytes` uses. */
export function currentBudget(): number {
  return current;
}

export function setCurrentBudget(bytes: number): void {
  current = bytes;
  shared?.setBudget(bytes);
}

/** What a parse may use at least, however much the open documents hold: a small trace always opens. */
export const PARSE_FLOOR = 128 * MIB;

/** Per live session: the bytes its model holds or, while it is parsed, is expected to take. */
const held = new Map<number, number>();

export function holdBytes(session: number, bytes: number): void {
  held.set(session, Math.max(0, bytes));
}

export function releaseBytes(session: number): void {
  held.delete(session);
}

/**
 * The budget of a new parse (PRF-05): the shared budget less what the other open documents and overlay runs hold, but not
 * the session the parse replaces (a reload or Load more signals builds the new model before the old one is dropped).
 */
export function openBudget(replaces?: number): number {
  let taken = 0;
  for (const [session, bytes] of held) if (session !== replaces) taken += bytes;
  return Math.max(Math.min(current, PARSE_FLOOR), current - taken);
}

/** The process-wide cache the documents share. */
export function sharedCache(): ModelCache {
  return (shared ??= new ModelCache(current));
}

// ---------------------------------------------------------------------------------------------------------------------

/** The identity of a trace: what changes when the file changes. */
export interface CacheKey {
  url: string;
  size: number | null;
  /** The ETag, or the Last-Modified text where a cross-origin page cannot read the ETag. */
  tag: string | null;
}

export function keyText(key: CacheKey): string {
  return `${key.url}\n${key.size ?? ""}\n${key.tag ?? ""}`;
}

export interface ModelHandle {
  readonly key: string;
  /** Bytes the model holds (`stats.modelBytes`). */
  readonly bytes: number;
  /** The model, or null after the cache evicted it. */
  readonly model: WaveModel | null;
  readonly evicted: boolean;
  readonly hidden: boolean;
}

class Handle implements ModelHandle {
  entry: Entry | null;
  hidden = false;
  readonly bytes: number;
  readonly key: string;
  constructor(entry: Entry) {
    this.entry = entry;
    this.bytes = entry.bytes;
    this.key = entry.key;
  }
  get model(): WaveModel | null { return this.entry?.model ?? null; }
  get evicted(): boolean { return this.entry === null; }
}

interface Entry {
  key: string;
  model: WaveModel;
  bytes: number;
  handles: Set<Handle>;
  used: number;
}

export type ReloadOrder = "parse-first" | "drop-first";

export class ModelCache {
  private readonly entries = new Map<string, Entry>();
  private clock = 0;

  constructor(private budgetBytes: number, private readonly onEvict?: (handle: ModelHandle) => void) {}

  get budget(): number { return this.budgetBytes; }

  setBudget(bytes: number): void {
    this.budgetBytes = bytes;
    this.enforce();
  }

  /** Bytes of every model the cache holds. */
  get bytes(): number {
    let total = 0;
    for (const entry of this.entries.values()) total += entry.bytes;
    return total;
  }

  get size(): number { return this.entries.size; }

  has(key: string): boolean { return this.entries.has(key); }

  /** A second view of a model the cache holds: a new handle on the same model (refcount + 1), or null. */
  acquire(key: string): ModelHandle | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    return this.attach(entry);
  }

  /** Registers a finished model (a model of the same key is shared, not replaced) and returns the document's handle. */
  add(key: string, model: WaveModel, bytes: number = model.stats.modelBytes): ModelHandle {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { key, model, bytes, handles: new Set(), used: 0 };
      this.entries.set(key, entry);
    }
    const handle = this.attach(entry);
    this.enforce();
    return handle;
  }

  /** The document closed: the model stays as a least-recently-used entry until the room is needed. */
  release(handle: ModelHandle): void {
    const h = handle as Handle;
    const entry = h.entry;
    if (!entry) return;
    entry.handles.delete(h);
    h.entry = null;
    entry.used = ++this.clock;
  }

  /** A hidden document stops drawing; its model becomes evictable (after the models nobody holds). */
  setHidden(handle: ModelHandle, hidden: boolean): void {
    const h = handle as Handle;
    h.hidden = hidden;
    if (h.entry) h.entry.used = ++this.clock;
    if (hidden) this.enforce();
  }

  /** The document used the model: it is the most recently used. */
  touch(handle: ModelHandle): void {
    const entry = (handle as Handle).entry;
    if (entry) entry.used = ++this.clock;
  }

  /**
   * How to reload a document: parse the new model first (the old one stays until it is ready; the peak holds both) unless
   * the old one is over 25 % of the budget; then the old one is dropped first and the document shows `Reloading`.
   */
  planReload(handle: ModelHandle): ReloadOrder {
    return handle.bytes > this.budgetBytes * BUDGET.reloadShare ? "drop-first" : "parse-first";
  }

  /** What a new parse may use: the budget less what visible documents hold (the old model too, when it is kept). */
  parseBudget(dropping?: ModelHandle): number {
    let held = 0;
    for (const entry of this.entries.values()) {
      const visible = [...entry.handles].some((h) => !h.hidden && h !== dropping);
      if (visible) held += entry.bytes;
    }
    return Math.max(0, this.budgetBytes - held);
  }

  /** Starts a reload: drops the old model now when the plan says so. Returns the order and the budget of the new parse. */
  beginReload(handle: ModelHandle): { order: ReloadOrder; maxModelBytes: number } {
    const order = this.planReload(handle);
    if (order === "drop-first") {
      const entry = (handle as Handle).entry;
      this.release(handle);
      if (entry && entry.handles.size === 0) this.entries.delete(entry.key);
      return { order, maxModelBytes: this.parseBudget() };
    }
    return { order, maxModelBytes: this.parseBudget() };
  }

  /** The reload finished: the document's handle moves to the new model and the old one is released. */
  replace(handle: ModelHandle, key: string, model: WaveModel, bytes: number = model.stats.modelBytes): ModelHandle {
    const fresh = this.add(key, model, bytes);
    if (handle.hidden) this.setHidden(fresh, true);
    this.release(handle);
    this.enforce();
    return fresh;
  }

  // -------------------------------------------------------------------------------------------------------------------

  private attach(entry: Entry): Handle {
    const handle = new Handle(entry);
    entry.handles.add(handle);
    entry.used = ++this.clock;
    return handle;
  }

  /** Evicts until the models fit the budget: nobody's first, then hidden documents', least recently used first; never a visible one. */
  private enforce(): void {
    while (this.bytes > this.budgetBytes) {
      let victim: Entry | null = null;
      let rank = Infinity;
      for (const entry of this.entries.values()) {
        const handles = [...entry.handles];
        if (handles.some((h) => !h.hidden)) continue;
        const score = (handles.length === 0 ? 0 : 1) * 1e15 + entry.used;
        if (score < rank) { rank = score; victim = entry; }
      }
      if (!victim) return;
      this.entries.delete(victim.key);
      for (const handle of victim.handles) {
        handle.entry = null;
        this.onEvict?.(handle);
      }
      victim.handles.clear();
    }
  }
}
