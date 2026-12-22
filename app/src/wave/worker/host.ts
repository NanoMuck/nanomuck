/**
 * The worker side of the protocol: one parse at a time, driven by `Request`s, answering with `WaveEvent`s.
 *
 * `ParseHost` knows nothing about `self` or `postMessage`: `parse.worker.ts` wires it to the worker's port, `inline.ts`
 * runs the same class on the main thread (the fallback and the node tests), and the protocol tests drive it through a
 * `MessageChannel`. That is what keeps "same interface, same results" true.
 *
 * What it does (docs/WAVEFORM_V2.md 5.4, PRF-01, PRF-05):
 *   - sniffs the first bytes, picks the VCD or the CSV parser, or answers `not-a-vcd` with the sniffed kind (state M4);
 *   - returns the credit of every chunk with `ack` after parsing it, so the client's window drains at the pace of the parser;
 *   - sends `header` (a copy of the packed columns) as soon as the parser has read `$enddefinitions`, then `progress`
 *     at most every 100 ms;
 *   - holds the memory budget: the parser gets `maxModelBytes - windowBytes`, and the projection of the parser (at 5 %
 *     and 10 % of the bytes) is checked here against `projection x (1 + slack) + window`; a file over 1 GiB whose
 *     preflight guess does not fit stops at the header (Limit state M1). Over the budget it sends `limit` and waits;
 *   - answers the cooperative `cancel` of the memory-limit path with the partial model (`done` with `partial`);
 *   - sends `done` with the model packed into slabs (pack.ts), or `error` with a typed code. Nothing is thrown.
 */
import type {
  AnalogParseOutcome, ErrorCode, LimitReason, ParsedHeader, ParseError, ParseOutcome, ParseProgress, ParserStatus, WaveFormat,
  WaveModel,
} from "../model/types";
import { RELEASES_AT_ONCE } from "../model/store";
import { createCsvParser } from "../parse/csv";
import { resolveFormat, sniffFormat } from "../parse/sniff";
import { createVcdParser } from "../parse/vcd";
import { copyHeader, packModel } from "./pack";
import { PROTOCOL, type LoadSource, type OpenOptions, type PartialInfo, type Request, type SniffedKind, type WaveEvent } from "./protocol";

export interface HostConfig {
  post(event: WaveEvent, transfer?: ArrayBuffer[]): void;
  /** Pack small columns into shared slabs (a worker, where everything is transferred) or reference the buffers (inline). */
  coalesce: boolean;
  now?: () => number;
  /** The worker's `fetch` for the `fetch` route; default the global one. */
  fetch?: typeof fetch;
}

interface Parser {
  push(chunk: Uint8Array): ParserStatus;
  finish(): ParseOutcome | AnalogParseOutcome;
}

interface Run {
  id: number;
  options: OpenOptions;
  format: WaveFormat;
  source: LoadSource;
  parser: Parser | null;
  head: Uint8Array[];
  headBytes: number;
  bytes: number;
  changes: number;
  endTime: number;
  projected: number;
  lastProgress: number;
  checkpoint: number;
  limit: { reason: LimitReason; projected: number; budget: number } | null;
  closed: boolean;
  abort: AbortController | null;
}

const HEAD_BYTES = 4096;
const SNIFF_MIN = 24;
const MEMORY_MESSAGE = "The memory limit was reached while loading";

function join(parts: Uint8Array[], total: number): Uint8Array {
  if (parts.length === 1) return parts[0]!;
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

/**
 * The share of the model the builders' growth adds at the peak (PRF-05, B6b): small where the column builders free what they
 * replace at once, the older measured figure where they leave it to the collector.
 */
export function slackFactor(): number {
  return RELEASES_AT_ONCE ? PROTOCOL.slackFactorReleasing : PROTOCOL.slackFactor;
}

export class ParseHost {
  private run: Run | null = null;
  private readonly now: () => number;

  constructor(private readonly config: HostConfig) {
    this.now = config.now ?? (() => performance.now());
  }

  /** The request of the protocol. Never throws: a failure becomes an `error` event. */
  handle(request: Request): void {
    try {
      switch (request.type) {
        case "open": this.open(request.id, request.format, request.options, request.source); break;
        case "chunk":
          if (this.run && this.run.id === request.id) this.feedBytes(request.id, new Uint8Array(request.buffer), request.last);
          break;
        case "cancel": if (this.run && this.run.id === request.id) this.cooperativeCancel(this.run); break;
        case "dispose": if (this.run && this.run.id === request.id) this.close(this.run); break;
      }
    } catch (error) {
      this.config.post({ type: "error", id: request.id, code: "internal", message: error instanceof Error ? error.message : "The reader failed" });
    }
  }

  /** The chunk entry point without a copy: the inline transport feeds slices of a chunk through it. */
  feedBytes(id: number, bytes: Uint8Array, last: boolean): void {
    const run = this.run;
    if (!run || run.id !== id) return;
    const size = bytes.length;
    run.bytes += size;
    try {
      if (!run.closed && !run.limit) this.consume(run, bytes, last);
    } catch (error) {
      this.error(run, error instanceof RangeError ? "alloc" : "internal", error instanceof Error ? error.message : "The reader failed");
    }
    if (size > 0 && run.source.kind === "chunks") this.config.post({ type: "ack", id, bytes: size });
    if (run.closed) return;
    this.progress(run, false);
    if (last && !run.limit) this.finishRun(run);
  }

  /** Stops the current run at once (terminate on the main thread's side of the inline transport). */
  dispose(): void {
    if (this.run) this.close(this.run);
  }

  // -------------------------------------------------------------------------------------------------------------------

  private open(id: number, format: WaveFormat, options: OpenOptions, source: LoadSource): void {
    if (this.run) this.close(this.run);
    const run: Run = {
      id, options, format, source, parser: null, head: [], headBytes: 0, bytes: 0, changes: 0, endTime: 0, projected: 0,
      lastProgress: -Infinity, checkpoint: 0, limit: null, closed: false, abort: null,
    };
    this.run = run;
    if (source.kind === "fetch") void this.pump(run, source);
    else if (source.kind === "file") this.error(run, "internal", "Reading a file object is not supported yet");
  }

  private close(run: Run): void {
    run.closed = true;
    run.parser = null;
    run.head = [];
    run.abort?.abort();
    if (this.run === run) this.run = null;
  }

  private error(run: Run, code: ErrorCode, message: string, format?: SniffedKind): void {
    if (run.closed) return;
    this.config.post(format ? { type: "error", id: run.id, code, message, format } : { type: "error", id: run.id, code, message });
    this.close(run);
  }

  /** Pauses the run with a limit; the client answers with a subset, a cancel or a cooperative cancel. */
  private raise(run: Run, reason: LimitReason, projected: number, budget: number): void {
    if (run.limit || run.closed) return;
    run.limit = { reason, projected, budget };
    this.progress(run, true);
    this.config.post({ type: "limit", id: run.id, reason, projected, budget });
  }

  private progress(run: Run, force: boolean): void {
    const t = this.now();
    if (!force && t - run.lastProgress < PROTOCOL.progressIntervalMs) return;
    run.lastProgress = t;
    this.config.post({
      type: "progress", id: run.id, bytes: run.bytes, total: run.options.totalBytes ?? null, changes: run.changes,
      endTime: run.endTime, projectedModelBytes: run.projected,
    });
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Input

  private consume(run: Run, bytes: Uint8Array, last: boolean): void {
    let data = bytes;
    if (!run.parser) {
      run.head.push(bytes);
      run.headBytes += bytes.length;
      const text = run.headBytes >= SNIFF_MIN && bytes.indexOf(10) >= 0;
      if (!last && run.headBytes < HEAD_BYTES && !text) return;
      data = join(run.head, run.headBytes);
      run.head = [];
      run.headBytes = 0;
      if (!this.start(run, data)) return;
    }
    this.afterPush(run, run.parser!.push(data));
  }

  /** Picks the parser from the first bytes; false when the source is no VCD or CSV at all (the error is sent). */
  private start(run: Run, head: Uint8Array): boolean {
    const sniff = sniffFormat(head.subarray(0, HEAD_BYTES));
    const kind = resolveFormat(run.format, sniff);
    if (kind === "fst" || kind === "binary") {
      this.error(run, "not-a-vcd", "The file is binary, not a VCD or CSV text file", kind);
      return false;
    }
    const { options } = run;
    const budget = Math.max(0, options.maxModelBytes - options.windowBytes);
    const onProgress = (p: ParseProgress): void => this.onProgress(run, p);
    if (kind === "csv") {
      run.parser = createCsvParser({ maxModelBytes: budget, limits: options.limits, ...(options.totalBytes !== undefined ? { totalBytes: options.totalBytes } : {}), onProgress });
    } else {
      run.parser = createVcdParser({
        maxModelBytes: budget, limits: options.limits, ...(options.subset ? { subset: options.subset } : {}),
        ...(options.totalBytes !== undefined ? { totalBytes: options.totalBytes } : {}),
        onHeader: (header) => this.onHeader(run, header), onProgress,
      });
    }
    return true;
  }

  private afterPush(run: Run, status: ParserStatus): void {
    if (status.state === "limit") {
      const { reason, projected, budget } = status.limit;
      const memory = reason === "model-budget";
      this.raise(run, reason, memory ? projected + run.options.windowBytes : projected, memory ? run.options.maxModelBytes : budget);
    } else if (status.state === "error") {
      this.error(run, status.error.code, status.error.message);
    }
  }

  /** What the model needs at its peak: the projection, the builders' slack and the window (PRF-05). */
  private need(run: Run, model: number): number {
    return Math.round(model * (1 + slackFactor())) + run.options.windowBytes;
  }

  private onHeader(run: Run, header: ParsedHeader): void {
    const copy = copyHeader(header.packed);
    const event: Extract<WaveEvent, { type: "header" }> = {
      type: "header", id: run.id, format: "vcd", timescale: header.timescale, packed: copy.header, declared: header.declared,
      aliases: header.aliases,
    };
    if (header.producer !== undefined) event.producer = header.producer;
    this.config.post(event, copy.buffers);
    // Preflight: a file over 1 GiB asks before it reads on, unless the budget covers the dense-file guess (Limit state M1).
    const total = run.options.totalBytes;
    if (!run.options.subset && total !== undefined && total > PROTOCOL.largeFileBytes) {
      const need = this.need(run, total * PROTOCOL.denseModelPerByte);
      if (need > run.options.maxModelBytes) this.raise(run, "model-budget", need, run.options.maxModelBytes);
    }
  }

  private onProgress(run: Run, p: ParseProgress): void {
    run.changes = p.changes;
    run.endTime = p.endTime;
    run.projected = p.projectedModelBytes;
    const total = run.options.totalBytes;
    if (total === undefined || run.limit || run.checkpoint >= PROTOCOL.checkpoints.length) return;
    if (p.bytes < total * PROTOCOL.checkpoints[run.checkpoint]!) return;
    run.checkpoint++;
    if (p.projectedModelBytes > 0) {
      const need = this.need(run, p.projectedModelBytes);
      if (need > run.options.maxModelBytes) this.raise(run, "model-budget", need, run.options.maxModelBytes);
    }
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Output

  private finishRun(run: Run): void {
    if (run.closed) return;
    if (!run.parser) return;      // not reachable: the last chunk always creates the parser (or ends the run with an error)
    const outcome = run.parser.finish();
    this.progress(run, true);
    if (outcome.ok) this.done(run, outcome.model);
    else this.error(run, outcome.error.code, outcome.error.message, outcome.error.code === "not-a-vcd" ? "unknown" : undefined);
  }

  private done(run: Run, model: WaveModel, partial?: PartialInfo): void {
    if (model.issuesCounted > 0) this.config.post({ type: "issues", id: run.id, issues: model.issues, counted: model.issuesCounted });
    const { packed, transfer } = packModel(model, this.config.coalesce);
    this.config.post(partial ? { type: "done", id: run.id, model: packed, partial } : { type: "done", id: run.id, model: packed }, transfer);
    this.close(run);
  }

  /** The cooperative cancel of the memory-limit path: what was parsed so far, with the reason it is partial. */
  private cooperativeCancel(run: Run): void {
    if (run.closed) return;
    const limit = run.limit;
    if (!limit || !run.parser) { this.close(run); return; }
    const outcome = run.parser.finish();
    const model = outcome.ok ? outcome.model : outcome.partial;
    if (limit.reason === "model-budget" && model) {
      this.done(run, model, { code: "memory-budget", message: MEMORY_MESSAGE });
      return;
    }
    const error: ParseError = limit.reason === "model-budget"
      ? { code: "memory-budget", message: MEMORY_MESSAGE }
      : { code: "too-large", message: "The file is too large for this viewer" };
    this.error(run, error.code, error.message);
  }

  // -------------------------------------------------------------------------------------------------------------------
  // The worker-side fetch route (the W2 spike): no queue, no credit; the parse paces the read.

  private async pump(run: Run, source: Extract<LoadSource, { kind: "fetch" }>): Promise<void> {
    const controller = new AbortController();
    run.abort = controller;
    try {
      const response = await (this.config.fetch ?? fetch)(source.url, { headers: source.headers, signal: controller.signal });
      if (run.closed) return;
      if (!response.ok) { this.error(run, "http", `HTTP ${response.status}`); return; }
      const length = Number(response.headers.get("content-length"));
      if (run.options.totalBytes === undefined && Number.isFinite(length) && length > 0) run.options = { ...run.options, totalBytes: length };
      const reader = response.body!.getReader();
      let parts: Uint8Array[] = [];
      let held = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (run.closed) { controller.abort(); return; }
        if (done) break;
        parts.push(value);
        held += value.length;
        if (held >= PROTOCOL.maxChunkBytes) {
          const chunk = join(parts, held);
          parts = [];
          held = 0;
          this.feedBytes(run.id, chunk, false);
          if (run.closed || run.limit) { controller.abort(); return; }
        }
      }
      this.feedBytes(run.id, join(parts, held), true);
    } catch (error) {
      if (!run.closed) this.error(run, "network", error instanceof Error ? error.message : "The service stopped sending the file");
    }
  }
}
