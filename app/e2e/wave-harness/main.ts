// The browser side of the W2 end-to-end tests and measurements: the engine (worker/engine.ts) with no viewer around it,
// served by the test under the production Content-Security-Policy. It exposes `window.waveHarness`; every function
// answers plain data. Built by the spec itself with Vite (the same worker pipeline and the same `safari13` target as the
// app), so nothing here ships in app/dist.
import { WaveEngine } from "../../src/wave/worker/engine";
import { declCount, filterDecls, keyAt } from "../../src/wave/model/packed";
import type { EngineEnv, OpenOptions, SessionStats } from "../../src/wave/worker/protocol";
import type { DigitalModel } from "../../src/wave/model/types";

const TOKEN_HEADER = "X-NanoMuck-Token";
const longTasks: { start: number; duration: number }[] = [];
try {
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) longTasks.push({ start: entry.startTime, duration: entry.duration });
  }).observe({ entryTypes: ["longtask"] });
} catch { /* no long-task support: the counts stay empty and the spec says so */ }

export interface RunSpec {
  url: string;
  name?: string;
  options?: Partial<OpenOptions>;
  route?: "chunks" | "fetch";
  token?: string;
  /** Cancel as soon as this many bytes are in flight (a full window), and measure the cancel. */
  cancelAtInflight?: number;
  /** Run `filterDecls` with this text when the header arrives. */
  filter?: string;
  /** Stop and report at the first `limit` event instead of waiting for `done`. */
  stopAtLimit?: boolean;
  /** Return the keys of the first `wantKeys` declarations (what a Choose signals dialog would list). */
  wantKeys?: number;
}

export interface RunResult {
  state: string;
  error: { code: string; message: string; status?: number } | null;
  events: string[];
  stats: SessionStats;
  /** Milliseconds from the first byte to the header event, and from the start to done. */
  headerMs: number | null;
  doneMs: number | null;
  firstByteMs: number | null;
  longTasks: number[];
  declared: number | null;
  changes: number | null;
  modelBytes: number | null;
  bytes: number | null;
  stores: number | null;
  limit: { reason: string; projected: number; budget: number } | null;
  partial: { code: string } | null;
  filterMs: number | null;
  filterHits: number | null;
  cancelMs: number | null;
  identity: { size: number | null; etag: string | null; lastModified: string | null } | null;
  heapBytes: number | null;
  /** Milliseconds from the start to the first `header`, `progress`, `limit` and `done` event. */
  times: Record<string, number>;
  keys: string[];
}

function makeEnv(spec: RunSpec): EngineEnv {
  const env: EngineEnv = {};
  if (spec.route) env.route = spec.route;
  if (spec.token) {
    const real = window.fetch.bind(window);
    const token = spec.token;
    // What api/token.ts does for the app: the header on every request to the service, on the main thread only.
    env.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
      real(input, { ...init, headers: { ...((init?.headers as Record<string, string> | undefined) ?? {}), [TOKEN_HEADER]: token } })) as typeof fetch;
    env.headers = { [TOKEN_HEADER]: token };
  }
  return env;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function run(spec: RunSpec): Promise<RunResult> {
  const engine = new WaveEngine(makeEnv(spec));
  const startedAt = performance.now();
  const session = engine.open({ url: spec.url, name: spec.name ?? "wave.vcd", key: spec.url }, spec.options ?? {});
  const events: string[] = [];
  let declared: number | null = null;
  let filterMs: number | null = null;
  let filterHits: number | null = null;
  const times: Record<string, number> = {};
  let keys: string[] = [];
  let limitSeen: Promise<void> = new Promise(() => { /* never */ });
  let onLimit: () => void = () => { /* set below */ };
  if (spec.stopAtLimit) limitSeen = new Promise<void>((resolve) => { onLimit = resolve; });
  session.subscribe((event) => {
    events.push(event.type === "state" ? `state:${event.state}` : event.type);
    if (!(event.type in times)) times[event.type] = performance.now() - startedAt;
    if (event.type === "header") {
      declared = event.header.declared;
      if (spec.wantKeys) keys = Array.from({ length: Math.min(declCount(event.header.packed), spec.wantKeys) }, (_, i) => keyAt(event.header.packed, i));
      if (spec.filter !== undefined) {
        const t0 = performance.now();
        filterHits = filterDecls(event.header.packed, spec.filter).length;
        filterMs = performance.now() - t0;
      }
    }
    if (event.type === "limit") onLimit();
  });
  let cancelMs: number | null = null;
  if (spec.cancelAtInflight !== undefined) {
    const deadline = performance.now() + 120_000;
    while (session.stats.inflightBytes < spec.cancelAtInflight && performance.now() < deadline && session.state !== "done" && session.state !== "error") await sleep(1);
    const t0 = performance.now();
    session.cancel();
    await sleep(0);
    cancelMs = performance.now() - t0;
  }
  let model: DigitalModel | null = null;
  let error: RunResult["error"] = null;
  try {
    const finished = await Promise.race([session.done(), limitSeen.then(() => null)]);
    model = finished && finished.kind === "digital" ? finished : null;
  } catch (failure) {
    const e = failure as { code?: string; message?: string; status?: number };
    error = { code: e.code ?? "internal", message: e.message ?? String(failure), ...(e.status !== undefined ? { status: e.status } : {}) };
  }
  const { stats } = session;
  const result: RunResult = {
    state: session.state, error, events, stats: { ...stats },
    headerMs: stats.headerAt !== null && stats.firstByteAt !== null ? stats.headerAt - stats.firstByteAt : null,
    doneMs: stats.doneAt !== null ? stats.doneAt - startedAt : null,
    firstByteMs: stats.firstByteAt !== null ? stats.firstByteAt - startedAt : null,
    longTasks: longTasks.filter((task) => task.start >= startedAt).map((task) => Math.round(task.duration)),
    declared, changes: model?.stats.changes ?? null, modelBytes: model?.stats.modelBytes ?? null, bytes: model?.stats.bytes ?? null,
    stores: model?.stores.length ?? null, limit: session.limitInfo ? { ...session.limitInfo } : null,
    partial: session.partial ? { code: session.partial.code } : null, filterMs, filterHits, cancelMs,
    identity: session.identity ? { size: session.identity.size, etag: session.identity.etag, lastModified: session.identity.lastModified } : null,
    heapBytes: (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null,
    times, keys,
  };
  session.dispose();
  engine.close();
  return result;
}

/** The limit flow of PRF-05: a tiny budget pauses, a subset of the signals loads, "Load more signals" adds some. */
async function subsetFlow(url: string, tinyBudget: number, first: number, more: number, token?: string) {
  const env = makeEnv({ url, ...(token ? { token } : {}) });
  const engine = new WaveEngine(env);
  const input = { url, name: "wave.vcd", key: url };
  const windowBytes = 256 * 1024;
  const limited = engine.open(input, { maxModelBytes: tinyBudget, windowBytes });
  let keys: string[] = [];
  limited.subscribe((event) => {
    if (event.type === "header") keys = Array.from({ length: Math.min(declCount(event.header.packed), 64) }, (_, i) => keyAt(event.header.packed, i));
  });
  const t0 = performance.now();
  while (limited.state !== "limit" && limited.state !== "error" && performance.now() - t0 < 60_000) await sleep(2);
  const limit = limited.limitInfo ? { ...limited.limitInfo } : null;
  const limitMs = performance.now() - t0;
  limited.cancel();
  const chosen = keys.slice(0, first);
  const extra = keys.slice(first, first + more);
  const one = engine.open(input, { maxModelBytes: tinyBudget, windowBytes, subset: chosen });
  const modelOne = (await one.done()) as DigitalModel;
  const two = one.loadMore(extra);
  const modelTwo = (await two.done()) as DigitalModel;
  const out = {
    limit, limitMs, firstSubset: chosen.length, oneStores: modelOne.stores.length, oneChanges: modelOne.stats.changes,
    oneStillWhole: modelOne.times.length > 0, twoSubset: two.subset?.length ?? 0, twoStores: modelTwo.stores.length,
    twoChanges: modelTwo.stats.changes, states: { limited: limited.state, one: one.state, two: two.state },
  };
  one.dispose(); two.dispose(); engine.close();
  return out;
}

/** Whether a cross-origin `Range` request is allowed and what the page may read of the answer. */
async function rangeProbe(url: string, token?: string) {
  const headers: Record<string, string> = { Range: "bytes=10-19" };
  if (token) headers[TOKEN_HEADER] = token;
  try {
    const response = await fetch(url, { headers });
    const body = new Uint8Array(await response.arrayBuffer());
    return {
      ok: true, status: response.status, bytes: body.length, contentRange: response.headers.get("content-range"),
      acceptRanges: response.headers.get("accept-ranges"), contentLength: response.headers.get("content-length"),
      etag: response.headers.get("etag"), lastModified: response.headers.get("last-modified"), origin: location.origin,
    };
  } catch (failure) {
    return { ok: false, error: String(failure), origin: location.origin };
  }
}

(window as unknown as { waveHarness: unknown }).waveHarness = { run, subsetFlow, rangeProbe, longTaskCount: () => longTasks.length };
document.title = "wave harness ready";
