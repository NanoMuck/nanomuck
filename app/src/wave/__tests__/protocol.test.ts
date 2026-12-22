/**
 * W2-A1: the worker protocol and the engine (docs/WAVEFORM_V2.md 5.4, PRF-01; budgets B7 and B8 as counters).
 * The worker is a real `MessageChannel` end running `ParseHost`, so transfers and asynchrony are real; the inline engine
 * runs the same host on the main thread. The ids of the acceptance tests are in the names.
 */
import { afterEach, describe, expect, it } from "vitest";
import { fixtureBytes } from "../__fixtures__/load";
import type { DigitalModel, WaveModel } from "../model/types";
import { parseVcdBytes } from "../parse/vcd";
import { WaveEngine, openWave } from "../worker/engine";
import { ParseHost } from "../worker/host";
import { InlineTransport } from "../worker/inline";
import { modelBuffers, packModel, unpackModel } from "../worker/pack";
import { PROTOCOL, type EngineEnv, type OpenOptions, type Request, type WaveEvent } from "../worker/protocol";
import { LIMITS } from "../parse/limits";
import { channelWorker, fakeFetch, inlineEnv, record, until, wait, type ChannelWorker } from "./engine-support";
import { describe as describeModel, generateShape } from "./support";

const fixture = (name: string): Uint8Array => fixtureBytes(name);
const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const engines: WaveEngine[] = [];
const workers: ChannelWorker[] = [];

function engineWith(env: EngineEnv): WaveEngine {
  const engine = new WaveEngine(env);
  engines.push(engine);
  return engine;
}

function withWorker(options: Parameters<typeof channelWorker>[0] = {}, extra: Partial<EngineEnv> = {}): { engine: WaveEngine; worker: ChannelWorker } {
  const worker = channelWorker(options);
  workers.push(worker);
  return { engine: engineWith({ createWorker: () => worker, ...extra }), worker };
}

afterEach(() => {
  for (const engine of engines.splice(0)) engine.close();
  for (const worker of workers.splice(0)) if (!worker.terminated) worker.terminate();
});

const ref = (name: string) => ({ url: `/files/${name}`, name, key: name });

describe("W2-A1 protocol", () => {
  it("W2-A1: header comes before progress, and the model equals a direct parse (worker and inline)", async () => {
    const files = ["04-scopes-hier.vcd", "08-dump-commands.vcd", "11-values-xz.vcd", "13-strings.vcd", "24-wide-vectors.vcd", "19-aliases.vcd"];
    for (const name of files) {
      const bytes = fixture(name);
      const direct = parseVcdBytes(bytes);
      expect(direct.ok, name).toBe(true);
      const expected = describeModel((direct as { model: DigitalModel }).model);
      for (const mode of ["worker", "inline"] as const) {
        const net = fakeFetch(bytes, { pieceBytes: 1000 });
        const engine = mode === "worker" ? withWorker({}, { fetch: net.fetch }).engine : engineWith(inlineEnv({ fetch: net.fetch }));
        const session = engine.open(ref(name), {});
        const events = record(session);
        const model = (await session.done()) as DigitalModel;
        expect(describeModel(model), `${name} ${mode}`).toEqual(expected);
        const types = events.types();
        const header = types.indexOf("header");
        expect(header, `${name} ${mode}`).toBeGreaterThanOrEqual(0);
        if (types.includes("progress")) expect(header).toBeLessThan(types.indexOf("progress"));
        expect(session.state).toBe("done");
      }
    }
  });

  it("W2-A1: in-flight bytes never exceed the credit window with a slow consumer, and no read happens while the credit is spent", async () => {
    const bytes = encode(generateShape("dense-scalar", 6000, 3).text);
    expect(bytes.length).toBeGreaterThan(1_000_000);
    const windowBytes = 256 * 1024;
    const net = fakeFetch(bytes, { pieceBytes: 48 * 1024 });
    const { engine, worker } = withWorker({ delayMs: 3 }, { fetch: net.fetch });
    let spentReads = 0;
    net.onRead = () => { if (worker.unacked >= windowBytes) spentReads++; };
    const session = engine.open(ref("slow.vcd"), { windowBytes });
    const model = (await session.done()) as DigitalModel;
    expect(model.stats.bytes).toBe(bytes.length);
    expect(worker.maxUnacked).toBeLessThanOrEqual(windowBytes);
    expect(session.stats.maxInflightBytes).toBeLessThanOrEqual(windowBytes);
    expect(session.stats.maxInflightBytes).toBeGreaterThan(windowBytes / 2);   // the window was really used
    expect(session.stats.readsWhileSpent).toBe(0);
    expect(spentReads).toBe(0);
    expect(session.stats.bytesPosted).toBe(bytes.length);
    expect(session.identity).toEqual({ url: "/files/slow.vcd", size: bytes.length, etag: '"w2-test"', lastModified: null });
  });

  it("W2-A1: a user cancel with a full window terminates the worker and ends within 100 ms", async () => {
    const bytes = encode(generateShape("dense-scalar", 6000, 4).text);
    const windowBytes = 256 * 1024;
    const net = fakeFetch(bytes, { pieceBytes: 64 * 1024 });
    const { engine, worker } = withWorker({ delayMs: 40 }, { fetch: net.fetch });
    const session = engine.open(ref("cancel.vcd"), { windowBytes });
    const seen = record(session);
    await until(() => session.stats.inflightBytes >= windowBytes);        // the window is full
    const before = performance.now();
    session.cancel();
    const elapsed = performance.now() - before;
    expect(session.state).toBe("cancelled");
    expect(elapsed).toBeLessThan(PROTOCOL.cancelBudgetMs);
    expect(session.stats.cancelMs).toBeLessThan(PROTOCOL.cancelBudgetMs);
    expect(worker.terminated).toBe(true);
    await expect(session.done()).rejects.toMatchObject({ code: "cancelled" });
    const length = seen.events.length;
    await wait(120);                                                      // nothing arrives after the cancel
    expect(seen.events.length).toBe(length);
    expect(seen.types().at(-1)).toBe("state");
  });

  it("W2-A1: transferred buffers report byteLength 0, the slabs of done too, and dispose detaches the model", async () => {
    const bytes = encode(generateShape("mixed", 400, 5).text);
    const net = fakeFetch(bytes, { pieceBytes: 4096 });
    const { engine, worker } = withWorker({}, { fetch: net.fetch });
    const session = engine.open(ref("transfer.vcd"), {});
    const model = (await session.done()) as DigitalModel;
    expect(worker.chunkLengthsAfterPost.length).toBeGreaterThan(0);
    expect(worker.chunkLengthsAfterPost.every((length) => length === 0)).toBe(true);
    expect(worker.slabLengthsAfterDone.length).toBeGreaterThan(0);
    expect(worker.slabLengthsAfterDone.every((length) => length === 0)).toBe(true);
    const buffers = modelBuffers(model);
    expect(buffers.length).toBeGreaterThan(0);
    expect(model.times.length).toBeGreaterThan(0);
    session.dispose();
    expect(session.state).toBe("disposed");
    expect(buffers.every((buffer) => buffer.byteLength === 0)).toBe(true);
    expect(model.times.length).toBe(0);
    expect(model.stores[0]!.ts.length).toBe(0);
  });

  it("W2-A1: a tiny maxModelBytes pauses with a model-budget limit and keeps a partial model with memory-budget", async () => {
    const bytes = encode(generateShape("dense-scalar", 3000, 6).text);
    const net = fakeFetch(bytes, { pieceBytes: 8192 });
    const { engine } = withWorker({}, { fetch: net.fetch });
    const session = engine.open(ref("budget.vcd"), { maxModelBytes: 60_000, windowBytes: 1024 });
    const seen = record(session);
    await until(() => session.state === "limit");
    expect(session.limitInfo).toMatchObject({ reason: "model-budget", budget: 60_000 });
    expect(session.limitInfo!.projected).toBeGreaterThan(60_000);
    expect(seen.types()).toContain("limit");
    session.keepPartial();
    const model = (await session.done()) as DigitalModel;
    expect(session.state).toBe("done");
    expect(session.partial).toMatchObject({ code: "memory-budget" });
    expect(model.kind).toBe("digital");
    expect(model.stats.changes).toBeGreaterThan(0);
    expect(model.stats.changes).toBeLessThan(3000 * 64);     // less than the whole file
  });

  it("W2-A1: the host answers limit and then a cooperative cancel with the partial model (protocol level)", () => {
    const events: WaveEvent[] = [];
    const host = new ParseHost({ post: (event) => events.push(event), coalesce: false });
    const bytes = encode(generateShape("dense-scalar", 2000, 7).text);
    const options: OpenOptions = { maxModelBytes: 40_000, windowBytes: 0, limits: LIMITS, totalBytes: bytes.length };
    const requests: Request[] = [{ type: "open", id: 7, format: "auto", options, source: { kind: "chunks" } }];
    for (let at = 0; at < bytes.length; at += 4096) {
      requests.push({ type: "chunk", id: 7, buffer: bytes.slice(at, at + 4096).buffer, last: at + 4096 >= bytes.length });
    }
    requests.push({ type: "cancel", id: 7 });
    for (const request of requests) host.handle(request);
    const types = events.map((event) => event.type);
    expect(types.indexOf("header")).toBeGreaterThanOrEqual(0);
    expect(types.indexOf("header")).toBeLessThan(types.indexOf("limit"));
    const limit = events.find((event) => event.type === "limit")!;
    expect(limit).toMatchObject({ type: "limit", reason: "model-budget", budget: 40_000 });
    const done = events.find((event) => event.type === "done");
    expect(done).toMatchObject({ type: "done", partial: { code: "memory-budget" } });
    expect(types.filter((type) => type === "ack").length).toBeGreaterThan(0);
  });

  it("W2-A1: packed header round trip: the header event, the model and a direct parse agree column by column", async () => {
    const bytes = fixture("04-scopes-hier.vcd");
    const direct = (parseVcdBytes(bytes) as { model: DigitalModel }).model;
    const net = fakeFetch(bytes);
    const { engine } = withWorker({}, { fetch: net.fetch });
    const session = engine.open(ref("tree.vcd"), {});
    let early: unknown = null;
    session.subscribe((event) => { if (event.type === "header") early = event.header.packed; });
    const model = (await session.done()) as DigitalModel;
    expect(early).not.toBeNull();
    const keys = Object.keys(direct.header) as (keyof DigitalModel["header"])[];
    expect(keys.length).toBe(12);
    for (const key of keys) {
      expect(Array.from(model.header[key] as ArrayLike<number>), String(key)).toEqual(Array.from(direct.header[key] as ArrayLike<number>));
      expect(Array.from((early as DigitalModel["header"])[key] as ArrayLike<number>), `early ${String(key)}`).toEqual(Array.from(direct.header[key] as ArrayLike<number>));
    }
    // pack and unpack without any worker: the same model comes back
    const again = unpackModel(packModel(direct, false).packed) as DigitalModel;
    expect(describeModel(again)).toEqual(describeModel(direct));
    const coalesced = packModel(parseVcdBytes(bytes).ok ? (parseVcdBytes(bytes) as { model: DigitalModel }).model : direct, true);
    expect(coalesced.transfer.length).toBeLessThanOrEqual(3);          // a small model lands in one shared slab
    expect(describeModel(unpackModel(coalesced.packed) as DigitalModel)).toEqual(describeModel(direct));
  });

  it("W2-A1: a text source gives the same model as the URL path", async () => {
    const text = generateShape("mixed", 200, 8).text;
    const bytes = encode(text);
    const net = fakeFetch(bytes);
    const { engine } = withWorker({}, { fetch: net.fetch });
    const viaUrl = (await engine.open(ref("a.vcd"), {}).done()) as DigitalModel;
    const viaText = (await engine.open({ text, name: "a.vcd", key: "a.vcd" }, {}).done()) as DigitalModel;
    expect(describeModel(viaText)).toEqual(describeModel(viaUrl));
    expect(viaText.stats.bytes).toBe(bytes.length);
  });

  it("W2-A1: a CSV goes through the same path and comes back as an analog model", async () => {
    const lines = ["time,v(out),i(vdd)"];
    for (let i = 0; i < 500; i++) lines.push(`${i * 1e-9},${Math.sin(i / 20)},${i * 1e-6}`);
    const bytes = encode(lines.join("\n") + "\n");
    const net = fakeFetch(bytes, { pieceBytes: 700 });
    const { engine } = withWorker({}, { fetch: net.fetch });
    const model: WaveModel = await engine.open(ref("run.csv"), {}).done();
    expect(model.kind).toBe("analog");
    if (model.kind === "analog") {
      expect(model.x.length).toBe(500);
      expect(model.traces.map((trace) => trace.name)).toEqual(["v(out)", "i(vdd)"]);
    }
  });

  it("W2-A1: failures are typed: HTTP status, network, a binary extension without a fetch, a hung worker, a crashed worker", async () => {
    const bytes = encode("$timescale 1ns $end\n");
    const http = fakeFetch(bytes, { status: 404 });
    const first = engineWith(inlineEnv({ fetch: http.fetch })).open(ref("gone.vcd"), {});
    await expect(first.done()).rejects.toMatchObject({ code: "http", status: 404 });
    expect(first.state).toBe("error");

    const broken = fakeFetch(encode(generateShape("dense-scalar", 500, 9).text), { failAfter: 20_000, pieceBytes: 10_000 });
    const second = engineWith(inlineEnv({ fetch: broken.fetch })).open(ref("cut.vcd"), {});
    await expect(second.done()).rejects.toMatchObject({ code: "network" });

    const never = fakeFetch(bytes);
    const third = engineWith(inlineEnv({ fetch: never.fetch })).open({ url: "/x/chip.fst", name: "chip.fst", key: "k" }, {});
    await expect(third.done()).rejects.toMatchObject({ code: "not-a-vcd", format: "fst" });
    expect(never.calls).toEqual([]);

    const silent = withWorker({ silent: true }, { fetch: fakeFetch(encode(generateShape("dense-scalar", 100, 1).text)).fetch, watchdogMs: 60 });
    const hung = silent.engine.open(ref("hung.vcd"), {});
    await expect(hung.done()).rejects.toMatchObject({ code: "worker" });
    expect(silent.worker.terminated).toBe(true);

    const crash = withWorker({ silent: true }, { fetch: fakeFetch(encode(generateShape("dense-scalar", 100, 1).text)).fetch });
    const crashed = crash.engine.open(ref("crash.vcd"), {});
    await wait(10);
    crash.worker.onerror?.({ message: "boom" });
    await expect(crashed.done()).rejects.toMatchObject({ code: "worker", message: "boom" });
  });

  it("W2-A1: without a Worker the same host parses on the main thread in slices: the page keeps ticking and the result is the same", async () => {
    const text = generateShape("dense-scalar", 40000, 2).text;
    const direct = (parseVcdBytes(encode(text)) as { model: DigitalModel }).model;
    let ticks = 0;
    const ticker = setInterval(() => { ticks++; }, 1);
    const session = engineWith(inlineEnv()).open({ text, name: "slices.vcd", key: "slices" }, {});
    const model = (await session.done()) as DigitalModel;
    clearInterval(ticker);
    expect(ticks).toBeGreaterThan(2);                       // it yielded between slices (how long a slice may run: the next test)
    expect(model.stats.changes).toBe(direct.stats.changes);
    expect(model.times).toEqual(direct.times);
    expect(model.stores.length).toBe(direct.stores.length);
    expect(model.stores[0]!.ts).toEqual(direct.stores[0]!.ts);
    expect(model.stats.modelBytes).toBe(direct.stats.modelBytes);
  });

  // A wall-clock bound on the gaps between ticks flaked in a parallel test run (51.8 ms against 50), and the plan gates timings
  // in e2e only (3 x margin, one retry). The slice bound is a property of the pump, so it is checked on the pump, with a clock
  // that moves 0.5 ms per reading and no real timing: the pieces fed between two yields, counted per macrotask.
  it("W2-A1: the inline pump feeds at most one time slice of pieces before it yields (fake clock, B7 as a counter)", async () => {
    const step = 0.5;
    let clock = 0;
    const transport = new InlineTransport(() => (clock += step));
    const bytes = encode(generateShape("dense-scalar", 20000, 2).text);
    const perSlice: number[] = [];
    let batch = 0;
    let queued = false;
    let pieceBytes = 0;
    const finished = new Promise<WaveEvent>((resolve) => {
      transport.onEvent = (event) => {
        if (event.type === "ack") {
          batch++;
          pieceBytes = Math.max(pieceBytes, event.bytes);
          // The pump is one timer callback and the acks are posted inside it: a microtask runs after it and closes the slice.
          if (!queued) { queued = true; queueMicrotask(() => { perSlice.push(batch); batch = 0; queued = false; }); }
        }
        if (event.type === "done" || event.type === "error") resolve(event);
      };
    });
    transport.post({ type: "open", id: 1, format: "vcd", options: { maxModelBytes: 1 << 30, limits: LIMITS, windowBytes: PROTOCOL.windowBytes }, source: { kind: "chunks" } });
    transport.post({ type: "chunk", id: 1, buffer: bytes.buffer as ArrayBuffer, last: true });
    expect((await finished).type).toBe("done");
    transport.terminate();
    const pieces = perSlice.reduce((sum, n) => sum + n, 0);
    expect(pieces).toBe(Math.ceil(bytes.length / PROTOCOL.inlinePieceBytes));       // every byte went through in pieces
    expect(pieceBytes).toBeLessThanOrEqual(PROTOCOL.inlinePieceBytes);
    expect(perSlice.length).toBeGreaterThanOrEqual(3);                              // it yielded between slices
    expect(Math.max(...perSlice)).toBeGreaterThan(1);                               // a slice holds several pieces (one timer per piece would be slow)
    expect(Math.max(...perSlice)).toBeLessThanOrEqual(PROTOCOL.inlineSliceMs / step); // and every iteration reads the clock: no slice outruns the budget
  });

  it("W2-A1: a file that is not a VCD ends with not-a-vcd, and the default engine runs without Worker (inline fallback)", async () => {
    const net = fakeFetch(encode("this is a log file\nwith lines\n"));
    const session = openWave(ref("notes.vcd"), {}, { fetch: net.fetch, createWorker: () => { throw new Error("no worker here"); } });
    await expect(session.done()).rejects.toMatchObject({ code: "not-a-vcd" });
    const empty = openWave({ text: "", name: "e.vcd", key: "e" }, {}, inlineEnv());
    await expect(empty.done()).rejects.toMatchObject({ code: "not-a-vcd" });
  });
});
