/**
 * The client of the parse worker: `openWave(input, options)` returns a `WaveSession` (docs/WAVEFORM_V2.md 5.4, PRF-01).
 *
 * The main thread fetches with the app's own `fetch` (the token header and the production CSP already work there), reads
 * the response through a credit window and posts chunks to the worker; the worker returns credit with `ack` after parsing a
 * chunk, and the main thread does not read the response while the credit is spent, so TCP back-pressure reaches the
 * service. The first read is posted at once, then every 20 ms at the latest, in chunks of at most 1 MiB. A user cancel
 * terminates the worker and aborts the fetch in the same call (budget B8); a worker that stays silent for 10 s with a
 * chunk unanswered ends the session with error R5 (`worker`). Without `Worker` (jsdom, a blocked CSP) the same host runs
 * on the main thread in slices (inline.ts). The model arrives as transferred slabs (pack.ts); `dispose()` detaches them.
 */
import type { LimitReason, WaveInput, WaveModel } from "../model/types";
import { LIMITS } from "../parse/limits";
import { sniffFormat } from "../parse/sniff";
import { currentBudget, holdBytes, openBudget, releaseBytes } from "./cache";
import { InlineTransport } from "./inline";
import { detachModel, unpackModel } from "./pack";
import ParseWorker from "./parse.worker?worker";
import {
  PROTOCOL,
  type EngineEnv, type LoadSource, type OpenOptions, type PartialInfo, type Request, type SessionError, type SessionEvent, type SessionHeader,
  type SessionState, type SessionStats, type SourceIdentity, type Transport, type WaveEvent, type WaveSession, type WorkerLike,
} from "./protocol";

type Listener = (event: SessionEvent) => void;
const EMPTY = new Uint8Array(0);
const TERMINAL: ReadonlySet<SessionState> = new Set<SessionState>(["done", "error", "cancelled", "disposed"]);
let nextId = 1;

const clock = (): number => performance.now();

/** The transport of a real (or stand-in) worker. */
class WorkerTransport implements Transport {
  onEvent: ((event: WaveEvent) => void) | null = null;
  onFail: ((message: string) => void) | null = null;
  private dead = false;
  /** The worker reported an error: it is not given to another session. */
  failed = false;

  constructor(private readonly worker: WorkerLike) {
    worker.onmessage = (event) => { if (!this.dead) this.onEvent?.(event.data as WaveEvent); };
    worker.onerror = (event) => {
      this.failed = true;
      if (!this.dead) this.onFail?.((event as { message?: string } | null)?.message || "The waveform reader stopped");
    };
  }

  post(request: Request, transfer?: ArrayBuffer[]): void {
    this.worker.postMessage(request, transfer ?? []);
  }

  terminate(): void {
    this.dead = true;
    this.onEvent = null;
    this.onFail = null;
    this.worker.terminate();
  }
}

function browserWorker(): WorkerLike | null {
  return typeof Worker === "undefined" ? null : (new ParseWorker() as unknown as WorkerLike);
}

/** Owns the idle worker, so the next file starts without paying for a new one. */
export class WaveEngine {
  private idle: WorkerTransport | null = null;

  constructor(readonly env: EngineEnv = {}) {}

  open(input: WaveInput, options: Partial<OpenOptions> = {}): WaveSession {
    return new Session(this, input, options);
  }

  /** Starts a worker now, so the first file does not wait for it. */
  warm(): void {
    if (this.idle || this.env.inline) return;
    const transport = this.spawn();
    if (transport instanceof WorkerTransport) this.idle = transport;
    else transport.terminate();
  }

  /** The idle worker, a new one, or the main-thread fallback. */
  take(): Transport {
    if (this.env.inline) return new InlineTransport();
    const idle = this.idle;
    this.idle = null;
    if (idle?.failed) { idle.terminate(); return this.spawn(); }
    return idle ?? this.spawn();
  }

  /** A finished session gives its transport back: the worker waits for the next file, anything else is dropped. */
  release(transport: Transport): void {
    if (transport instanceof WorkerTransport && !transport.failed && !this.idle) {
      transport.onEvent = null;
      transport.onFail = null;
      this.idle = transport;
    } else {
      transport.terminate();
    }
  }

  /** Ends the idle worker. */
  close(): void {
    this.idle?.terminate();
    this.idle = null;
  }

  private spawn(): Transport {
    try {
      const worker = (this.env.createWorker ?? browserWorker)();
      if (worker) return new WorkerTransport(worker);
    } catch { /* a blocked CSP or a missing Worker: the fallback below */ }
    return new InlineTransport();
  }
}

let shared: WaveEngine | null = null;

/** The engine the app uses; tests pass their own `EngineEnv` to `openWave`. */
export function defaultEngine(): WaveEngine {
  return (shared ??= new WaveEngine());
}

export function warmEngine(): void {
  defaultEngine().warm();
}

/** One call, one session. The third argument is for tests and diagnostics (a stand-in worker, a fake `fetch`). */
export function openWave(input: WaveInput, options?: Partial<OpenOptions>, env?: EngineEnv): WaveSession {
  return (env ? new WaveEngine(env) : defaultEngine()).open(input, options);
}

// ---------------------------------------------------------------------------------------------------------------------

class Session implements WaveSession {
  readonly id = nextId++;
  state: SessionState = "opening";
  identity: SourceIdentity | null = null;
  limitInfo: WaveSession["limitInfo"] = null;
  partial: PartialInfo | null = null;
  readonly subset: readonly string[] | null;
  readonly stats: SessionStats = {
    inflightBytes: 0, maxInflightBytes: 0, readsWhileSpent: 0, chunksPosted: 0, bytesPosted: 0, firstByteAt: null, headerAt: null,
    doneAt: null, cancelMs: null,
  };

  private readonly listeners = new Set<Listener>();
  private header: SessionHeader | null = null;
  private model: WaveModel | null = null;
  private failure: SessionError | null = null;
  private transport: Transport | null = null;
  private readonly abort = new AbortController();
  private options: OpenOptions;
  /** A budget the caller (or a test) stated; without one the parse gets what the shared budget leaves when it starts. */
  private readonly statedBudget: number | undefined;
  private readonly window: number;
  private readonly watchdogMs: number;
  private inflight = 0;
  private parts: Uint8Array[] = [];
  private held = 0;
  private sourceEnded = false;
  private lastPosted = false;
  private flushDue = true;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdog: ReturnType<typeof setTimeout> | null = null;
  private waiters: (() => void)[] = [];
  private readonly promise: Promise<WaveModel>;
  private resolve!: (model: WaveModel) => void;
  private reject!: (error: SessionError) => void;

  constructor(private readonly engine: WaveEngine, private readonly input: WaveInput, request: Partial<OpenOptions>) {
    const env = engine.env;
    this.statedBudget = request.maxModelBytes ?? env.budgetBytes?.();
    this.options = {
      maxModelBytes: this.statedBudget ?? currentBudget(),
      limits: request.limits ?? LIMITS,
      windowBytes: request.windowBytes ?? PROTOCOL.windowBytes,
      ...(request.subset ? { subset: [...request.subset] } : {}),
      ...(request.keepSubset ? { keepSubset: true } : {}),
      ...(request.totalBytes !== undefined ? { totalBytes: request.totalBytes } : {}),
      ...(request.replaces !== undefined ? { replaces: request.replaces } : {}),
    };
    this.subset = this.options.subset ?? null;
    this.window = Math.max(1, this.options.windowBytes);
    this.watchdogMs = env.watchdogMs ?? PROTOCOL.watchdogMs;
    this.promise = new Promise<WaveModel>((resolve, reject) => { this.resolve = resolve; this.reject = reject; });
    this.promise.catch(() => { /* a caller that never asks for done() must not see an unhandled rejection */ });
    void this.run();
  }

  // -------------------------------------------------------------------------------------------------------------------
  // The session interface

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener({ type: "state", state: this.state });
    if (this.header) listener({ type: "header", header: this.header });
    if (this.state === "limit" && this.limitInfo) listener({ type: "limit", ...this.limitInfo });
    if (this.state === "done" && this.model) listener(this.partial ? { type: "done", model: this.model, partial: this.partial } : { type: "done", model: this.model });
    if (this.state === "error" && this.failure) listener({ type: "error", ...this.failure } as SessionEvent);
    return () => { this.listeners.delete(listener); };
  }

  done(): Promise<WaveModel> {
    return this.promise;
  }

  cancel(): void {
    if (this.stopped()) return;
    const started = clock();
    releaseBytes(this.id);
    this.setState("cancelled");
    this.release(false);
    this.reject({ code: "cancelled", message: "Loading was cancelled" });
    this.stats.cancelMs = clock() - started;
  }

  keepPartial(): void {
    if (this.state !== "limit" || !this.transport) return;
    this.send({ type: "cancel", id: this.id });
  }

  loadMore(paths: string[]): WaveSession {
    const merged = [...new Set([...(this.subset ?? []), ...paths])];
    const { totalBytes: _total, maxModelBytes: _budget, ...rest } = this.options;
    return new Session(this.engine, this.input, {
      ...rest, subset: merged, keepSubset: true, replaces: this.id,
      ...(this.statedBudget === undefined ? {} : { maxModelBytes: this.statedBudget }),
    });
  }

  dispose(): void {
    if (this.state === "disposed") return;
    const pending = !this.stopped();
    this.release(false);
    releaseBytes(this.id);
    if (this.model) detachModel(this.model);
    this.model = null;
    this.header = null;
    this.setState("disposed");
    if (pending) this.reject({ code: "cancelled", message: "The document was closed" });
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Reading the source

  private stopped(): boolean {
    return TERMINAL.has(this.state);
  }

  /** Ended, or paused by a limit: nothing more is read or posted. */
  private halted(): boolean {
    return this.stopped() || this.state === "limit";
  }

  private fetchFn(): typeof fetch {
    return this.engine.env.fetch ?? ((input, init) => globalThis.fetch(input, init));
  }

  private async run(): Promise<void> {
    const input = this.input;
    try {
      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
      let whole: Uint8Array | null = null;
      let total = this.options.totalBytes;
      if ("url" in input) {
        const early = sniffFormat(EMPTY, input.name);
        if (early.format === "fst" || early.format === "binary") {
          this.fail({ code: "not-a-vcd", message: `${input.name} is a binary waveform file`, format: early.format });
          return;
        }
        if (this.engine.env.route === "fetch") { this.startWorkerFetch(input.url, input.format ?? "auto"); return; }
        const response = await this.fetchFn()(input.url, { signal: this.abort.signal });
        if (this.stopped()) return;
        if (!response.ok) {
          this.fail({ code: "http", message: `The service answered ${response.status}`, status: response.status });
          return;
        }
        const length = Number(response.headers.get("content-length"));
        if (Number.isFinite(length) && length > 0) total = length;
        this.identity = {
          url: input.url, size: total ?? null, etag: response.headers.get("etag"), lastModified: response.headers.get("last-modified"),
        };
        if (response.body) reader = response.body.getReader();
        else whole = new Uint8Array(await response.arrayBuffer());
      } else {
        whole = new TextEncoder().encode(input.text);
        total = whole.length;
      }
      if (this.stopped()) return;
      if (total !== undefined) this.options = { ...this.options, totalBytes: total };
      if (total !== undefined && total > this.options.limits.maxFileBytes) {
        this.enterLimit("file-too-large", total, this.options.limits.maxFileBytes);
        return;
      }
      this.start({ kind: "chunks" }, input.format ?? "auto");
      if (whole) {
        if (this.stats.firstByteAt === null) this.stats.firstByteAt = clock();
        this.parts.push(whole);
        this.held = whole.length;
        this.sourceEnded = true;
        this.tryPost();
        return;
      }
      await this.readLoop(reader!);
    } catch (error) {
      if (this.stopped() || this.state === "limit" || this.abort.signal.aborted) return;
      this.fail({ code: "network", message: error instanceof Error ? error.message : "The service stopped sending the file" });
    }
  }

  /** Opens the transport and sends the open request. */
  private start(source: LoadSource, format: "auto" | "vcd" | "csv"): void {
    if (this.statedBudget === undefined) this.options = { ...this.options, maxModelBytes: openBudget(this.options.replaces) };
    // Until the parser projects the model, a dense file's share of its size is set aside for it.
    holdBytes(this.id, Math.min(this.options.maxModelBytes, (this.options.totalBytes ?? 0) * PROTOCOL.denseModelPerByte));
    const transport = this.engine.take();
    this.transport = transport;
    transport.onEvent = (event) => this.onEvent(event);
    transport.onFail = (message) => this.fail({ code: "worker", message });
    this.send({ type: "open", id: this.id, format, options: this.options, source });
  }

  /** The W2 spike's other route: the worker fetches by itself (no credit window, no queue). */
  private startWorkerFetch(url: string, format: "auto" | "vcd" | "csv"): void {
    const absolute = new URL(url, (globalThis as { location?: { href: string } }).location?.href).href;
    this.start({ kind: "fetch", url: absolute, headers: { ...(this.engine.env.headers ?? {}) } }, format);
  }

  private async readLoop(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
    for (;;) {
      while (this.inflight + this.held >= this.window && !this.halted()) {
        await new Promise<void>((resolve) => { this.waiters.push(resolve); });
      }
      if (this.halted()) return;
      const { done, value } = await reader.read();
      if (this.halted()) return;
      if (done) {
        this.sourceEnded = true;
        this.tryPost();
        return;
      }
      if (this.stats.firstByteAt === null) this.stats.firstByteAt = clock();
      this.parts.push(value);
      this.held += value.length;
      this.tryPost();
    }
  }

  /** Posts what is ready and fits the credit: a full chunk, the first read, a read the 20 ms timer asked for, or the end. */
  private tryPost(): void {
    if (this.stopped() || this.state === "limit" || !this.transport) return;
    const chunkMax = Math.min(PROTOCOL.maxChunkBytes, this.window);
    for (;;) {
      if (this.lastPosted) return;
      if (this.held === 0 && !this.sourceEnded) return;
      const size = Math.min(this.held, chunkMax);
      if (!(this.held >= chunkMax || this.sourceEnded || this.flushDue)) {
        if (this.flushTimer === null) {
          this.flushTimer = setTimeout(() => { this.flushTimer = null; this.flushDue = true; this.tryPost(); }, PROTOCOL.flushIntervalMs);
        }
        return;
      }
      if (this.window - this.inflight < size) return;      // credit spent: the next ack comes back here
      const last = this.sourceEnded && size === this.held;
      this.postChunk(size, last);
    }
  }

  private take(size: number): ArrayBuffer {
    const first = this.parts[0];
    if (first && first.length === size && first.byteOffset === 0 && first.buffer instanceof ArrayBuffer && first.buffer.byteLength === size) {
      this.parts.shift();
      this.held -= size;
      return first.buffer;
    }
    const out = new Uint8Array(size);
    let at = 0;
    while (at < size) {
      const part = this.parts[0]!;
      const need = size - at;
      if (part.length <= need) { out.set(part, at); at += part.length; this.parts.shift(); }
      else { out.set(part.subarray(0, need), at); this.parts[0] = part.subarray(need); at += need; }
    }
    this.held -= size;
    return out.buffer;
  }

  private postChunk(size: number, last: boolean): void {
    const buffer = this.take(size);
    this.inflight += size;
    this.flushDue = false;
    const { stats } = this;
    stats.inflightBytes = this.inflight;
    stats.maxInflightBytes = Math.max(stats.maxInflightBytes, this.inflight);
    stats.chunksPosted++;
    stats.bytesPosted += size;
    if (last) this.lastPosted = true;
    this.send({ type: "chunk", id: this.id, buffer, last }, [buffer]);
    this.armWatchdog();
  }

  private send(request: Request, transfer?: ArrayBuffer[]): void {
    try {
      this.transport?.post(request, transfer);
    } catch (error) {
      this.fail({ code: "worker", message: error instanceof Error ? error.message : "The waveform reader could not be reached" });
    }
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Events from the worker

  private onEvent(event: WaveEvent): void {
    if (this.stopped() || event.id !== this.id) return;
    this.armWatchdog();
    switch (event.type) {
      case "ack": {
        this.inflight = Math.max(0, this.inflight - event.bytes);
        this.stats.inflightBytes = this.inflight;
        const waiting = this.waiters;
        this.waiters = [];
        for (const wake of waiting) wake();
        this.tryPost();
        this.armWatchdog();
        break;
      }
      case "header": {
        const header: SessionHeader = {
          format: event.format, timescale: event.timescale, packed: event.packed, declared: event.declared, aliases: event.aliases,
          ...(event.producer !== undefined ? { producer: event.producer } : {}),
        };
        this.header = header;
        this.stats.headerAt = clock();
        this.setState("header");
        this.emit({ type: "header", header });
        break;
      }
      case "progress":
        if (this.state === "opening" || this.state === "header") this.setState("loading");
        if (event.projectedModelBytes > 0) holdBytes(this.id, Math.min(this.options.maxModelBytes, event.projectedModelBytes));
        this.emit({
          type: "progress",
          progress: {
            bytes: event.bytes, total: event.total, changes: event.changes, endTime: event.endTime,
            projectedModelBytes: event.projectedModelBytes, inflightBytes: this.inflight,
          },
        });
        break;
      case "issues":
        this.emit({ type: "issues", issues: event.issues, counted: event.counted });
        break;
      case "limit":
        this.enterLimit(event.reason, event.projected, event.budget);
        break;
      case "done": {
        const model = unpackModel(event.model);
        this.model = model;
        holdBytes(this.id, model.stats.modelBytes);
        this.partial = event.partial ?? null;
        if (model.kind === "digital" && this.header) this.header = { ...this.header, packed: model.header };
        this.stats.doneAt = clock();
        this.setState("done");
        this.emit(this.partial ? { type: "done", model, partial: this.partial } : { type: "done", model });
        this.resolve(model);
        this.release(true);
        break;
      }
      case "error":
        this.fail({ code: event.code, message: event.message, ...(event.format ? { format: event.format } : {}) });
        break;
    }
  }

  /** The parse is paused: stop reading and drop what was read but not posted; the worker keeps what it parsed. */
  private enterLimit(reason: LimitReason, projected: number, budget: number): void {
    if (this.stopped() || this.state === "limit") return;
    this.limitInfo = { reason, projected, budget };
    this.parts = [];
    this.held = 0;
    this.clearFlushTimer();
    this.abort.abort();
    for (const wake of this.waiters.splice(0)) wake();
    this.setState("limit");
    this.emit({ type: "limit", reason, projected, budget });
  }

  private fail(error: SessionError): void {
    if (this.stopped()) return;
    this.failure = error;
    releaseBytes(this.id);
    this.setState("error");
    this.emit({
      type: "error", code: error.code as Exclude<SessionError["code"], "cancelled">, message: error.message,
      ...(error.status !== undefined ? { status: error.status } : {}), ...(error.format ? { format: error.format } : {}),
    });
    this.release(false);
    this.reject(error);
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Plumbing

  private setState(state: SessionState): void {
    if (this.state === state) return;
    this.state = state;
    this.emit({ type: "state", state });
  }

  private emit(event: SessionEvent): void {
    for (const listener of [...this.listeners]) {
      try { listener(event); } catch { /* a faulty listener must not stop the session */ }
    }
  }

  private clearFlushTimer(): void {
    if (this.flushTimer !== null) { clearTimeout(this.flushTimer); this.flushTimer = null; }
  }

  /** The watchdog runs only while the worker owes an answer: a chunk is unacknowledged or the last one waits for `done`. */
  private armWatchdog(): void {
    if (this.watchdog !== null) { clearTimeout(this.watchdog); this.watchdog = null; }
    if (this.stopped() || this.state === "limit") return;
    if (this.inflight <= 0 && !(this.lastPosted && this.state !== "done")) return;
    this.watchdog = setTimeout(() => {
      this.watchdog = null;
      this.fail({ code: "worker", message: "The waveform reader did not answer for 10 seconds" });
    }, this.watchdogMs);
  }

  /** Ends the work: stops the timers and the fetch and gives the transport back (a clean finish) or terminates it. */
  private release(reuse: boolean): void {
    this.clearFlushTimer();
    if (this.watchdog !== null) { clearTimeout(this.watchdog); this.watchdog = null; }
    this.abort.abort();
    this.parts = [];
    this.held = 0;
    for (const wake of this.waiters.splice(0)) wake();
    const transport = this.transport;
    this.transport = null;
    if (!transport) return;
    if (reuse) this.engine.release(transport);
    else transport.terminate();
  }
}
