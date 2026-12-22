/**
 * Helpers of the W2 tests (not a test file): a worker stand-in over a real `MessageChannel`, so buffers are really
 * transferred and events really arrive asynchronously, and a `fetch` that serves bytes in pieces and counts its reads.
 */
import { ParseHost } from "../worker/host";
import type { EngineEnv, Request, SessionEvent, WaveEvent, WaveSession, WorkerLike } from "../worker/protocol";

export interface ChannelWorker extends WorkerLike {
  terminated: boolean;
  /** Bytes of chunks posted to the worker and not yet acknowledged, as seen on the channel. */
  unacked: number;
  maxUnacked: number;
  posted: Request[];
  events: WaveEvent[];
  /** `byteLength` of every transferred chunk buffer right after it was posted. */
  chunkLengthsAfterPost: number[];
  /** `byteLength` of every slab the worker sent in a `done`, right after it posted it (worker side). */
  slabLengthsAfterDone: number[];
}

export interface ChannelOptions {
  /** The worker handles each request this many milliseconds after it arrived (a slow consumer). */
  delayMs?: number;
  /** Never answers (a hung worker). */
  silent?: boolean;
}

export function channelWorker(options: ChannelOptions = {}): ChannelWorker {
  const { port1, port2 } = new MessageChannel();
  const slabLengths: number[] = [];
  const host = new ParseHost({
    coalesce: true,
    post: (event, transfer) => {
      port2.postMessage(event, transfer ?? []);
      if (event.type === "done") for (const slab of event.model.slabs) slabLengths.push(slab.byteLength);
    },
  });
  const worker: ChannelWorker = {
    terminated: false, unacked: 0, maxUnacked: 0, posted: [], events: [], chunkLengthsAfterPost: [], slabLengthsAfterDone: slabLengths,
    onmessage: null, onerror: null,
    postMessage(message: unknown, transfer?: Transferable[]) {
      const request = message as Request;
      worker.posted.push(request);
      if (request.type === "chunk") {
        worker.unacked += request.buffer.byteLength;
        worker.maxUnacked = Math.max(worker.maxUnacked, worker.unacked);
      }
      port1.postMessage(message, transfer ?? []);
      if (request.type === "chunk") worker.chunkLengthsAfterPost.push(request.buffer.byteLength);
    },
    terminate() {
      worker.terminated = true;
      port1.close();
      port2.close();
    },
  };
  port2.onmessage = (event: MessageEvent) => {
    if (options.silent) return;
    const request = event.data as Request;
    if (options.delayMs) setTimeout(() => { if (!worker.terminated) host.handle(request); }, options.delayMs);
    else host.handle(request);
  };
  port1.onmessage = (event: MessageEvent) => {
    const data = event.data as WaveEvent;
    worker.events.push(data);
    if (data.type === "ack") worker.unacked -= data.bytes;
    worker.onmessage?.({ data });
  };
  return worker;
}

export interface FakeFetch {
  fetch: typeof fetch;
  /** Number of `read()` calls the client made on the body. */
  reads: number;
  /** Called at the start of every read (the stream's `pull`). */
  onRead: (() => void) | null;
  calls: string[];
}

export interface FakeFetchOptions {
  pieceBytes?: number;
  status?: number;
  headers?: Record<string, string>;
  /** Fail the body with a network error after this many bytes. */
  failAfter?: number;
  /** Never deliver anything after the headers (a stalled server). */
  stall?: boolean;
}

export function fakeFetch(bytes: Uint8Array, options: FakeFetchOptions = {}): FakeFetch {
  const piece = options.pieceBytes ?? 65536;
  const state: FakeFetch = { fetch: undefined as unknown as typeof fetch, reads: 0, onRead: null, calls: [] };
  state.fetch = (async (input: RequestInfo | URL) => {
    state.calls.push(String(input));
    let at = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        state.reads++;
        state.onRead?.();
        if (options.stall) return new Promise<void>(() => { /* never */ });
        if (options.failAfter !== undefined && at >= options.failAfter) { controller.error(new TypeError("network error")); return; }
        if (at >= bytes.length) { controller.close(); return; }
        const next = Math.min(bytes.length, at + piece);
        controller.enqueue(bytes.slice(at, next));
        at = next;
      },
    }, { highWaterMark: 0 });
    return new Response(stream, { status: options.status ?? 200, headers: { "content-length": String(bytes.length), etag: '"w2-test"', ...(options.headers ?? {}) } });
  }) as typeof fetch;
  return state;
}

/** Collects every event of a session; `types()` lists them in order. */
export function record(session: WaveSession): { events: SessionEvent[]; types: () => string[] } {
  const events: SessionEvent[] = [];
  session.subscribe((event) => events.push(event));
  return { events, types: () => events.map((event) => event.type) };
}

export const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(condition: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error("timed out waiting for a condition");
    await wait(2);
  }
}

export function inlineEnv(extra: Partial<EngineEnv> = {}): EngineEnv {
  return { inline: true, ...extra };
}
