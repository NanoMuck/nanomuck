/**
 * Waveform viewer v2: the worker protocol and the session interface.
 *
 * Frozen by milestone W0 (docs/WAVEFORM_V2.md 5.4), owned since W2. Types and constants only: the worker host
 * (`host.ts`), the client (`engine.ts`) and the main-thread fallback (`inline.ts`) implement it, the node tests run it
 * through the inline transport and through a `MessageChannel` standing in for the worker.
 *
 * Flow control in one paragraph: the main thread fetches with the app's own token-wrapped `fetch`, coalesces reads to
 * chunks of at most 1 MiB and transfers each chunk; a chunk spends credit from a window (default 8 MiB), the worker
 * returns it with `ack` after parsing the chunk, and the main thread does not read the response while the credit is
 * spent, so TCP back-pressure reaches the service. A user cancel terminates the worker at once.
 *
 * Changes W2 made to the W0 text (additive, no consumer of the W0 interface breaks): `maxSlabs` became the packing
 * thresholds below (a model of 1,800 signals hands over its large columns as they are and packs the small ones);
 * `header` is part of `TransferredDigital`; `done` may carry `partial`; `error` may carry `format`; the session gained
 * `identity`, `subset`, `limitInfo`, `partial` and `keepPartial()`; `Transport` and `EngineEnv` are new.
 */

import type {
  AnalogTrace, DigitalModel, ErrorCode, Issue, LimitInfo, LimitReason, ModelStats, PackedHeader, StoreKind, TimeScale,
  WaveFormat, WaveInput, WaveLimits, WaveModel,
} from "../model/types";

/** The numbers of the protocol, so the client, the worker and the tests agree. */
export const PROTOCOL = {
  /** Credit window: bytes allowed in flight (budget B7, PRF-01). */
  windowBytes: 8 * 1024 * 1024,
  /** Largest chunk the client posts. */
  maxChunkBytes: 1024 * 1024,
  /** The first read is flushed at once, then every 20 ms at the latest, so a slow source never waits for a full chunk. */
  flushIntervalMs: 20,
  /** `progress` events are sent every 100 ms. */
  progressIntervalMs: 100,
  /** The client terminates and respawns the worker if no event arrives for 10 s while a chunk is unanswered (error R5). */
  watchdogMs: 10_000,
  /** A user cancel reaches the stopped state within 100 ms even with a full window (B8). */
  cancelBudgetMs: 100,
  /** A column of at least this many bytes that owns its buffer is transferred as its own slab, never copied. */
  ownSlabBytes: 64 * 1024,
  /** Smaller columns are copied into shared slabs of this size, so a 500,000-signal file does not hand over 500,000 buffers. */
  sharedSlabBytes: 16 * 1024 * 1024,
  /** Largest slice of main-thread parsing in the inline fallback. */
  inlineSliceMs: 8,
  /** Inline slices are cut from a chunk in pieces of this size (about 1 ms of parsing). */
  inlinePieceBytes: 128 * 1024,
  /**
   * The doubling arrays of the column builders hold up to twice the final model while the file is read and `finish()` copies
   * every store to its exact size, so the budget is checked against `projection x (1 + slack) + window` (PRF-05: model,
   * builder growth and the in-flight window). Where the builders free what they replace at once (`ArrayBuffer.prototype.transfer`,
   * Chromium 114, Node 21: `slackFactorReleasing`) the renderer peaked at 1.25 x a 1.5 GiB model; without it the old arrays
   * wait for the collector and the peak was 2.25 x the model (docs/evidence/wave-w2-2026-11-25.md, B6b). `slackFactor` is
   * that older figure; `slackFactor()` in worker/host.ts picks the one that matches the engine.
   */
  slackFactor: 1.5,
  /** The same slack where the builders release the buffers they replace at once (measured peak 1.25 x the model, B6b). */
  slackFactorReleasing: 0.25,
  /** Preflight guess of the model per byte of a dense Verilator-like file (sparse files need 0.006; the guess is an upper bound). */
  denseModelPerByte: 0.44,
  /** A file over this size opens with the Limit state `large` unless the budget covers the preflight guess (PRF-05). */
  largeFileBytes: 1024 * 1024 * 1024,
  /** Share of the bytes at which the projection is made (5 % and 10 %, parse/vcd.ts). */
  checkpoints: [0.05, 0.1],
} as const;

export interface OpenOptions {
  /** Ceiling for model, builder growth and the in-flight window (PRF-05). */
  maxModelBytes: number;
  /** Paths (or keys) of the signals to keep; a new `open` with a subset answers a `limit` only if the subset is still too big. */
  subset?: string[];
  /** "Load more signals": another pass that keeps the previous subset too (the client merges, the parser sees one list). */
  keepSubset?: boolean;
  limits: WaveLimits;
  /** From `Content-Length` when known, for the projection and the progress bar. */
  totalBytes?: number;
  /** The session whose model this one takes the place of: the shared budget does not count that model against it. */
  replaces?: number;
  /** Credit window in bytes (default PROTOCOL.windowBytes). */
  windowBytes: number;
}

/** Where the bytes come from. */
export type LoadSource =
  /** Default: the main thread fetches and posts chunks. */
  | { kind: "chunks" }
  /** Only if the W2 spike adopts a worker-side fetch; the token header comes from here, never a global or the URL. */
  | { kind: "fetch"; url: string; headers: Record<string, string> }
  /** Reserved for OPN-01 (T2). */
  | { kind: "file"; file: File };

// ---------------------------------------------------------------------------------------------------------------------
// main -> worker

export type Request =
  | { type: "open"; id: number; format: WaveFormat; options: OpenOptions; source: LoadSource }
  /** Transferred; spends credit. */
  | { type: "chunk"; id: number; buffer: ArrayBuffer; last: boolean }
  /** Cooperative; only the memory-limit path (a user cancel terminates the worker): answered by `done` with `partial`. */
  | { type: "cancel"; id: number }
  | { type: "dispose"; id: number };

// ---------------------------------------------------------------------------------------------------------------------
// The transferred model: slabs, never clones

/** A typed array inside a slab: the client builds the views, so a 1,800-signal file hands over a handful of buffers. */
export interface SlabView {
  /** Index into `slabs`; -1 for an empty column (no buffer). */
  slab: number;
  byteOffset: number;
  /** Element count. */
  length: number;
  type: "u8" | "u16" | "u32" | "i32" | "f64";
}

export interface TransferredStore {
  kind: StoreKind;
  n: number;
  ts: SlabView;
  state?: SlabView;
  words?: SlabView;
  stride?: number;
  unknown?: SlabView;
  zplane?: SlabView;
  f64?: SlabView;
  strings?: string[];
  ext?: Map<number, string>;
}

/** Every column of `PackedHeader` as a slab view (same keys). */
export type TransferredHeader = { [K in keyof PackedHeader]: SlabView };

export interface TransferredDigital {
  kind: "digital";
  /** The large columns as they are, the small ones packed into shared slabs; all transferred. */
  slabs: ArrayBuffer[];
  times: SlabView;
  gaps: SlabView;
  endTime: number;
  timescale: TimeScale;
  header: TransferredHeader;
  stores: TransferredStore[];
  issues: Issue[];
  issuesCounted: number;
  producer?: string;
  exact?: DigitalModel["exact"];
  stats: ModelStats;
}

export interface TransferredAnalogTrace extends Omit<AnalogTrace, "y"> {
  y: SlabView;
}

export interface TransferredAnalog {
  kind: "analog";
  slabs: ArrayBuffer[];
  x: SlabView;
  xAxis: { name: string; unit: string };
  traces: TransferredAnalogTrace[];
  issues: Issue[];
  issuesCounted: number;
  run?: { label: string; corner?: { process: string; tempC: number; volt: number } };
  stats: ModelStats;
  analysis?: "tran" | "ac" | "dc" | "other";
  stimulus?: "voltage" | "current" | "unknown";
  xDescending?: boolean;
}

export type TransferredModel = TransferredDigital | TransferredAnalog;

// ---------------------------------------------------------------------------------------------------------------------
// worker -> main

/** What stopped a partial model short, when `done` carries one (the memory limit: Limit state M2). */
export interface PartialInfo {
  code: ErrorCode;
  message: string;
}

/** What the first bytes of a source looked like when they were not a VCD or a CSV (state M4 for `fst` and `binary`). */
export type SniffedKind = "fst" | "binary" | "unknown";

export type WaveEvent =
  /** Credit returned after a chunk was parsed. */
  | { type: "ack"; id: number; bytes: number }
  /** As soon as `$enddefinitions` is read (10 to 85 ms measured even for 2.39 GB); typed arrays, transferred. */
  | {
      type: "header"; id: number; format: string; producer?: string; timescale: TimeScale; packed: PackedHeader;
      declared: number; aliases: number;
    }
  /** Every 100 ms. */
  | {
      type: "progress"; id: number; bytes: number; total: number | null; changes: number; endTime: number;
      projectedModelBytes: number;
    }
  | { type: "issues"; id: number; issues: Issue[]; counted: number }
  /** Slabs transferred, never cloned. `partial` is set when the model is what was parsed before the memory limit. */
  | { type: "done"; id: number; model: TransferredModel; partial?: PartialInfo }
  /**
   * Paused by the projection or a ceiling; the client answers with a subset (a new `open`), `cancel`, or `cancel` to keep
   * the partial model. `projected` is the peak the budget is compared with: model, builder growth and the window.
   */
  | { type: "limit"; id: number; reason: LimitReason; projected: number; budget: number }
  | { type: "error"; id: number; code: ErrorCode; message: string; format?: SniffedKind };

// ---------------------------------------------------------------------------------------------------------------------
// The session the UI holds (worker/engine.ts and worker/inline.ts implement it; same interface, same results)

export type SessionState =
  | "opening" | "header" | "loading" | "done" | "limit" | "error" | "cancelled" | "disposed";

/** What a session exposes after `header`: the signal tree can show before any value is read. */
export interface SessionHeader {
  format: string;
  producer?: string;
  timescale: TimeScale;
  packed: PackedHeader;
  declared: number;
  aliases: number;
}

export interface SessionProgress {
  bytes: number;
  total: number | null;
  changes: number;
  endTime: number;
  projectedModelBytes: number;
  /** Bytes posted and not yet acknowledged (data-wave-stats `inflightBytes`). */
  inflightBytes: number;
}

/** What `done()` rejects with, and what an `error` event says: `cancelled` is a user cancel, `status` an HTTP answer. */
export interface SessionError {
  code: ErrorCode | "cancelled";
  message: string;
  status?: number;
  format?: SniffedKind;
}

export type SessionEvent =
  | { type: "state"; state: SessionState }
  | { type: "header"; header: SessionHeader }
  | { type: "progress"; progress: SessionProgress }
  | { type: "issues"; issues: Issue[]; counted: number }
  | { type: "limit"; reason: LimitReason; projected: number; budget: number }
  | { type: "done"; model: WaveModel; partial?: PartialInfo }
  | { type: "error"; code: ErrorCode; message: string; status?: number; format?: SniffedKind };

/** Who a model belongs to: the cache key of a trace (url, size, etag); `lastModified` stands in where a cross-origin page cannot read the etag. */
export interface SourceIdentity {
  url: string;
  size: number | null;
  etag: string | null;
  lastModified: string | null;
}

/** Counters of one session: what the protocol tests and `data-wave-stats` read (PRF-04). */
export interface SessionStats {
  /** Bytes posted and not yet acknowledged, now and at the most (never above the window). */
  inflightBytes: number;
  maxInflightBytes: number;
  /** Times the response was asked for more while the credit was spent: must stay 0. */
  readsWhileSpent: number;
  chunksPosted: number;
  bytesPosted: number;
  /** `performance.now()` readings: the first byte of the response, the `header` event, the `done` event. */
  firstByteAt: number | null;
  headerAt: number | null;
  doneAt: number | null;
  /** Milliseconds from `cancel()` to the cancelled state. */
  cancelMs: number | null;
}

export interface WaveSession {
  readonly id: number;
  readonly state: SessionState;
  readonly stats: SessionStats;
  /** Known once the response headers arrived (never for a text source). */
  readonly identity: SourceIdentity | null;
  /** The signals this session keeps, when it was opened with a subset. */
  readonly subset: readonly string[] | null;
  /** Set while the state is `limit`. */
  readonly limitInfo: (LimitInfo & { budget: number }) | null;
  /** Set when the model is a partial one (the memory limit was reached and the user kept what was loaded). */
  readonly partial: PartialInfo | null;
  /** Subscribe to events; the returned function unsubscribes. Events already emitted are replayed (state and header). */
  subscribe(listener: (event: SessionEvent) => void): () => void;
  /** Resolves with the finished model, or rejects with a `SessionError`. A paused (`limit`) session stays pending. */
  done(): Promise<WaveModel>;
  /** User cancel: terminates the worker at once and stops within PROTOCOL.cancelBudgetMs. No partial model. */
  cancel(): void;
  /** In the state `limit` after a memory limit: stop reading and finish with what was parsed (`done` with `partial`). */
  keepPartial(): void;
  /** "Load more signals": a new session that keeps the previous subset and adds `paths`. */
  loadMore(paths: string[]): WaveSession;
  /** Releases the model; transferred buffers report `byteLength` 0 afterwards. */
  dispose(): void;
}

/** `openWave(input, options)` of worker/engine.ts (and the inline engine): one call, one session. */
export type OpenWave = (input: WaveInput, options?: Partial<OpenOptions>) => WaveSession;

// ---------------------------------------------------------------------------------------------------------------------
// Seams for the engine: a worker (or its stand-in) and the browser functions it uses

/** The part of `Worker` the client uses; a `MessageChannel` end in the tests, a real `Worker` in the browser. */
export interface WorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

/** What a session talks to: the worker in the browser, the host on the main thread in the fallback. */
export interface Transport {
  post(request: Request, transfer?: ArrayBuffer[]): void;
  /** Stops at once; events that arrive afterwards are not delivered. */
  terminate(): void;
  /** Set by the session. */
  onEvent: ((event: WaveEvent) => void) | null;
  /** The worker crashed or could not be built: `message` says why (error R5). */
  onFail: ((message: string) => void) | null;
}

export interface EngineEnv {
  /** Default: the global `fetch` at call time (the app's token-wrapped one). */
  fetch?: typeof fetch;
  /** Returns a worker, or null / throws when there is none (jsdom, a blocked CSP): the inline fallback takes over. */
  createWorker?: () => WorkerLike | null;
  /** Never use a worker: tests and diagnostics. */
  inline?: boolean;
  /** `chunks` (default): the main thread fetches. `fetch`: the worker fetches (the W2 spike); needs `headers`. */
  route?: "chunks" | "fetch";
  /** Headers for the worker-side fetch (the token header), from the open request, never from a global. */
  headers?: Record<string, string>;
  /** The memory budget of a session that passes no `maxModelBytes` (default: the process-wide budget of `cache.ts`). */
  budgetBytes?: () => number;
  /** Silence from the worker that ends a session with error R5 (default PROTOCOL.watchdogMs; tests shorten it). */
  watchdogMs?: number;
}

/** The finished digital model type, re-exported so protocol users need one import. */
export type { DigitalModel };
