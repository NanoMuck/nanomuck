/**
 * W2-A2: subset load, "Load more signals", the measured projection and the memory budget (docs/WAVEFORM_V2.md 5.4, PRF-05).
 * The engine runs inline here (same host as the worker); the limits of a 2.39 GB trace are exercised by feeding the host
 * a small header with a large `totalBytes`.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { DigitalModel } from "../model/types";
import { NO_STORE, declCount, keyAt, pathAt } from "../model/packed";
import { RELEASES_AT_ONCE } from "../model/store";
import { LIMITS } from "../parse/limits";
import { parseVcdBytes } from "../parse/vcd";
import { WaveEngine } from "../worker/engine";
import { ParseHost, slackFactor } from "../worker/host";
import { PROTOCOL, type EngineEnv, type OpenOptions, type WaveEvent } from "../worker/protocol";
import { channelWorker, fakeFetch, inlineEnv, until } from "./engine-support";
import { describe as describeModel, generateShape, type Shape } from "./support";

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const engines: WaveEngine[] = [];
const ref = (name: string) => ({ url: `/files/${name}`, name, key: name });

function engineWith(env: EngineEnv): WaveEngine {
  const engine = new WaveEngine(env);
  engines.push(engine);
  return engine;
}

afterEach(() => { for (const engine of engines.splice(0)) engine.close(); });

function direct(bytes: Uint8Array): DigitalModel {
  const outcome = parseVcdBytes(bytes);
  if (!outcome.ok) throw new Error("the generated file must parse");
  return outcome.model;
}

describe("W2-A2 subset and projection", () => {
  const bytes = encode(generateShape("mixed", 300, 11).text);
  const full = direct(bytes);
  const keys = Array.from({ length: declCount(full.header) }, (_, i) => keyAt(full.header, i));

  it("W2-A2: a subset parse keeps exactly the chosen signals, with the changes of a full parse", async () => {
    const chosen = [keys[0]!, keys[22]!, keys[31]!, keys[38]!, keys[40]!];      // a scalar, 8, 40 and 64 bit buses and a 130 bit bus
    const net = fakeFetch(bytes, { pieceBytes: 5000 });
    const model = (await engineWith(inlineEnv({ fetch: net.fetch })).open(ref("subset.vcd"), { subset: chosen }).done()) as DigitalModel;
    const fullDescribed = describeModel(full);
    const subsetDescribed = describeModel(model);
    expect(declCount(model.header)).toBe(declCount(full.header));               // the tree still lists every declaration
    const kept: string[] = [];
    for (let i = 0; i < declCount(model.header); i++) {
      const key = keyAt(model.header, i);
      const has = model.header.store[i] !== NO_STORE;
      expect(has, key).toBe(chosen.includes(key));
      if (has) {
        kept.push(key);
        expect(subsetDescribed.changes[pathAt(model.header, i)], key).toEqual(fullDescribed.changes[pathAt(full.header, i)]);
      }
    }
    expect(kept.sort()).toEqual([...chosen].sort());
    expect(model.stores.length).toBe(chosen.length);
    expect(model.stats.changes).toBeLessThan(full.stats.changes);
    expect(model.stats.modelBytes).toBeLessThan(full.stats.modelBytes);
  });

  it("W2-A2: Load more signals keeps the previous subset, adds the new paths and leaves the first model alone", async () => {
    const first = [keys[1]!, keys[25]!, keys[33]!];
    const net = fakeFetch(bytes, { pieceBytes: 5000 });
    const engine = engineWith(inlineEnv({ fetch: net.fetch }));
    const one = engine.open(ref("more.vcd"), { subset: first });
    const modelOne = (await one.done()) as DigitalModel;
    expect(one.subset).toEqual(first);
    const two = one.loadMore([keys[3]!, keys[25]!, keys[40]!]);                // keys[25] is already there
    expect(two.subset).toEqual([...first, keys[3]!, keys[40]!]);
    const modelTwo = (await two.done()) as DigitalModel;
    const kept = new Set<string>();
    for (let i = 0; i < declCount(modelTwo.header); i++) if (modelTwo.header.store[i] !== NO_STORE) kept.add(keyAt(modelTwo.header, i));
    expect([...kept].sort()).toEqual([...first, keys[3]!, keys[40]!].sort());
    expect(modelTwo.stores.length).toBe(5);
    expect(modelOne.stores.length).toBe(3);                                       // the first model is still whole
    expect(modelOne.times.length).toBeGreaterThan(0);
    expect(net.calls.length).toBe(2);                                             // another pass over the file
    const three = two.loadMore([]);
    expect(three.subset).toEqual(two.subset);
    three.cancel();
  });

  const SHAPES: { shape: Shape; steps: number }[] = [
    { shape: "dense-scalar", steps: 3000 },
    { shape: "sparse-scalar", steps: 40000 },
    { shape: "wide-bus", steps: 700 },
  ];

  for (const { shape, steps } of SHAPES) {
    it(`W2-A2: the projection is modelBytesSoFar / bytesSoFar x remaining (${shape})`, async () => {
      const text = generateShape(shape, steps, 21).text;
      const data = encode(text);
      const chunk = 65536;
      const headerBytes = text.indexOf("$enddefinitions $end") + "$enddefinitions $end".length;
      const prefix = direct(data.subarray(0, chunk));
      const expected = (prefix.stats.modelBytes / (chunk - headerBytes)) * (data.length - headerBytes);
      const engine = engineWith(inlineEnv());
      const session = engine.open({ text, name: `${shape}.vcd`, key: shape }, { windowBytes: chunk });
      let first: number | null = null;
      session.subscribe((event) => { if (event.type === "progress" && first === null) first = event.progress.projectedModelBytes; });
      const model = (await session.done()) as DigitalModel;
      expect(first).not.toBeNull();
      expect(Math.abs(first! - expected) / expected, `${shape} projected ${first} expected ${expected}`).toBeLessThan(0.03);
      expect(Math.abs(first! - model.stats.modelBytes) / model.stats.modelBytes, `${shape} against the final model`).toBeLessThan(0.2);
    });
  }

  it("W2-A2: the slack in the budget follows what the builders do (B6b): small where they free replaced buffers at once, the old figure where they do not", () => {
    expect(slackFactor()).toBe(RELEASES_AT_ONCE ? PROTOCOL.slackFactorReleasing : PROTOCOL.slackFactor);
    expect(PROTOCOL.slackFactorReleasing).toBeLessThan(PROTOCOL.slackFactor);
    // Measured in Chromium on a 1.5 GiB model (docs/evidence/wave-w2-2026-11-25.md): the renderer peaked at 1.25 x with the release, 2.25 x without.
    expect(1 + PROTOCOL.slackFactorReleasing).toBeGreaterThanOrEqual(1.25);
    expect(1 + PROTOCOL.slackFactor).toBeGreaterThanOrEqual(2.25);
    expect(1 + PROTOCOL.slackFactorReleasing).toBeLessThanOrEqual(1.5);             // B6b: never asks for more than the budget allows the peak
  });

  it("W2-A2: the budget covers the builders' slack and the window: a model that fits only without them pauses", async () => {
    const text = generateShape("dense-scalar", 3000, 23).text;
    const data = encode(text);
    const finalBytes = direct(data).stats.modelBytes;
    const windowBytes = 65536;
    const need = finalBytes * (1 + slackFactor()) + windowBytes;
    const run = (maxModelBytes: number) => engineWith(inlineEnv()).open({ text, name: "b.vcd", key: "b" }, { maxModelBytes, windowBytes });

    const tight = run(Math.floor(need * 0.8));                                    // would fit the bare model, not slack and window
    await until(() => tight.state === "limit");
    expect(tight.limitInfo).toMatchObject({ reason: "model-budget", budget: Math.floor(need * 0.8) });
    expect(tight.limitInfo!.projected).toBeGreaterThan(Math.floor(need * 0.8));
    expect(tight.limitInfo!.projected).toBeGreaterThan(finalBytes + windowBytes);     // slack is part of what is asked for
    tight.cancel();

    const roomy = run(Math.ceil(need * 1.5));
    const model = (await roomy.done()) as DigitalModel;
    expect(roomy.state).toBe("done");
    expect(model.stats.modelBytes).toBe(finalBytes);
  });

  it("W2-A2: without a known length the hard ceiling still stops the parse (model and builder growth, plus the window)", async () => {
    const data = encode(generateShape("dense-scalar", 3000, 24).text);
    const net = fakeFetch(data, { pieceBytes: 4096, headers: { "content-length": "" } });
    const session = engineWith(inlineEnv({ fetch: net.fetch })).open(ref("unknown-length.vcd"), { maxModelBytes: 150_000, windowBytes: 4096 });
    await until(() => session.state === "limit");
    expect(session.limitInfo).toMatchObject({ reason: "model-budget", budget: 150_000 });
    expect(session.limitInfo!.projected).toBeGreaterThan(150_000);
    session.cancel();
  });

  it("W2-A2: a file over 1 GiB stops at the header with Limit state M1 unless the budget covers the guess or a subset is chosen", () => {
    const text = generateShape("dense-scalar", 50, 25).text;
    const data = encode(text);
    const total = 2_389_214_648;                                                  // the real RISC-V trace
    const run = (options: Partial<OpenOptions>): WaveEvent[] => {
      const events: WaveEvent[] = [];
      const host = new ParseHost({ post: (event) => events.push(event), coalesce: false });
      const open: OpenOptions = { maxModelBytes: 1024 ** 3, windowBytes: PROTOCOL.windowBytes, limits: LIMITS, totalBytes: total, ...options };
      host.handle({ type: "open", id: 1, format: "auto", options: open, source: { kind: "chunks" } });
      host.handle({ type: "chunk", id: 1, buffer: data.slice().buffer, last: false });
      return events;
    };
    const stopped = run({});
    const types = stopped.map((event) => event.type);
    expect(types.indexOf("header")).toBeGreaterThanOrEqual(0);
    expect(types.indexOf("header")).toBeLessThan(types.indexOf("limit"));
    const limit = stopped.find((event) => event.type === "limit") as Extract<WaveEvent, { type: "limit" }>;
    expect(limit).toMatchObject({ reason: "model-budget", budget: 1024 ** 3 });
    expect(limit.projected).toBe(Math.round(total * PROTOCOL.denseModelPerByte * (1 + slackFactor())) + PROTOCOL.windowBytes);
    expect(run({ maxModelBytes: 3 * 1024 ** 3 }).some((event) => event.type === "limit")).toBe(false);
    const withSubset = run({ subset: ["top.s0"] });
    expect(withSubset.some((event) => event.type === "limit")).toBe(false);
    expect(withSubset.some((event) => event.type === "header")).toBe(true);
  });

  it("W2-A2: a file over the 8 GiB ceiling stops before a byte is read (M3)", async () => {
    const net = fakeFetch(encode("$timescale 1ns $end\n"), { headers: { "content-length": String(9 * 1024 ** 3) } });
    const worker = channelWorker();
    const engine = engineWith({ fetch: net.fetch, createWorker: () => worker });
    const session = engine.open(ref("huge.vcd"), {});
    await until(() => session.state === "limit");
    expect(session.limitInfo).toMatchObject({ reason: "file-too-large", projected: 9 * 1024 ** 3 });
    expect(net.reads).toBe(0);
    expect(worker.posted.length).toBe(0);
    session.cancel();
    worker.terminate();
  });
});
