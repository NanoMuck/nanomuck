import { describe, expect, it } from "vitest";
import { createVcdParser } from "../parse/vcd";
import { LIMITS, limitsWith } from "../parse/limits";
import { declCount, keyAt, pathAt, scopeCount } from "../model/packed";
import { checkInvariants, generateShape, mustModel, parseChunked, parseText } from "./support";

const header = (vars: string, scopes = "") => `$timescale 1ns $end\n$scope module top $end\n${scopes}${vars}$upscope $end\n$enddefinitions $end\n#0\n`;

describe("W1a-A3: every PRF-09 limit gives its typed error or issue", () => {
  it("W1a-A3 the limit table has the values of PRF-09", () => {
    expect(LIMITS).toMatchObject({
      maxSignals: 500000, maxScopeDepth: 64, maxNameLength: 4096, maxVectorWidth: 65536, maxTokenBytes: 1048576, maxIssues: 100,
      maxFileBytes: 8 * 1024 ** 3, maxAnalogRows: 20000000, maxAnalogColumns: 512, maxViewBytes: 1048576, maxViewRows: 5000, maxViewMarkers: 200, maxViewString: 512,
    });
  });

  it("W1a-A3 declared signals over the limit stop the parse with the limit state and error too-large", () => {
    const text = header("$var wire 1 ! a $end\n$var wire 1 \" b $end\n$var wire 1 # c $end\n$var wire 1 $ d $end\n");
    const parser = createVcdParser({ maxModelBytes: 1 << 26, limits: limitsWith({ maxSignals: 3 }) });
    const status = parser.push(new TextEncoder().encode(text));
    expect(status).toEqual({ state: "limit", limit: { reason: "too-many-signals", projected: 4, budget: 3 } });
    expect(parser.push(new Uint8Array(8)).state, "later chunks are ignored").toBe("limit");
    const outcome = parser.finish();
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe("too-large");
  });

  it("W1a-A3 500,001 declarations against the real limit of 500,000 give Limit state M3", () => {
    const lines = ["$timescale 1ns $end", "$scope module top $end"];
    for (let i = 0; i <= 500000; i++) lines.push(`$var wire 1 s${i} n${i} $end`);
    const bytes = new TextEncoder().encode(`${lines.join("\n")}\n$upscope $end\n$enddefinitions $end\n`);
    const parser = createVcdParser({ maxModelBytes: 1 << 30, limits: LIMITS });
    let status = parser.push(bytes.subarray(0, 1 << 20));
    for (let at = 1 << 20; status.state === "ok" && at < bytes.length; at += 1 << 20) status = parser.push(bytes.subarray(at, at + (1 << 20)));
    expect(status).toMatchObject({ state: "limit", limit: { reason: "too-many-signals", budget: 500000 } });
  });

  it("W1a-A3 scope depth over the limit is flattened into the deepest scope and recorded as depth-limit", () => {
    const opens = "$scope module a $end\n$scope module b $end\n$scope module c $end\n$scope module d $end\n";
    const closes = "$upscope $end\n$upscope $end\n$upscope $end\n$upscope $end\n";
    const text = `$timescale 1ns $end\n$scope module top $end\n${opens}$var wire 1 ! deep $end\n${closes}$var wire 1 " after $end\n$upscope $end\n$enddefinitions $end\n#0\n0!\n0"\n`;
    const model = mustModel(parseText(text, { limits: limitsWith({ maxScopeDepth: 3 }) }));
    expect(scopeCount(model.header)).toBe(3);
    expect(model.issues.filter((i) => i.kind === "depth-limit")).toHaveLength(2);
    expect(pathAt(model.header, 0)).toBe("top.a.b.deep");
    expect(pathAt(model.header, 1), "the closes did not pop below the top scope").toBe("top.after");
    checkInvariants(model, "depth");
  });

  it("W1a-A3 a name over the limit is cut and recorded as name-limit", () => {
    const model = mustModel(parseText(header("$var wire 1 ! abcdefghijklmnop $end\n"), { limits: limitsWith({ maxNameLength: 8 }) }));
    expect(keyAt(model.header, 0)).toBe("top.abcdefgh");
    expect(model.issues.map((i) => i.kind)).toEqual(["name-limit"]);
  });

  it("W1a-A3 a vector wider than the limit is skipped without noise and recorded as width-limit", () => {
    const text = header("$var wire 32 ! wide [31:0] $end\n$var wire 4 \" ok [3:0] $end\n") + "b1010 \"\nb11111111111111111111111111111111 !\n#5\nb0101 \"\n";
    const model = mustModel(parseText(text, { limits: limitsWith({ maxVectorWidth: 16 }) }));
    expect(declCount(model.header)).toBe(1);
    expect(model.issues.map((i) => i.kind)).toEqual(["width-limit"]);
    expect(model.stats.changes).toBe(2);
  });

  it("W1a-A3 a token over the limit stops the parse with token-too-long, in one chunk and split over chunks", () => {
    const text = `$timescale 1ns $end\n$scope module top $end\n$var wire 1 ! ${"n".repeat(40)} $end\n`;
    for (const chunk of [1048576, 5, 1]) {
      const outcome = parseChunked(new TextEncoder().encode(text), chunk, { limits: limitsWith({ maxTokenBytes: 16 }) });
      expect(outcome.ok, `chunk ${chunk}`).toBe(false);
      if (!outcome.ok) expect(outcome.error.code).toBe("token-too-long");
    }
    const exact = parseText(`$timescale 1ns $end\n$scope module top $end\n$var wire 1 ! ${"n".repeat(16)} $end\n$upscope $end\n$enddefinitions $end\n`, { limits: limitsWith({ maxTokenBytes: 16 }) });
    expect(exact.ok, "a token of exactly the limit is accepted").toBe(true);
  });

  it("W1a-A3 only the first 100 issues are kept, the rest are counted", () => {
    const body = Array.from({ length: 250 }, (_, i) => `1?${i}`).join("\n");
    const model = mustModel(parseText(`${header("$var wire 1 ! a $end\n")}0!\n${body}\n`));
    expect(model.issues).toHaveLength(100);
    expect(model.issuesCounted).toBe(250);
    expect(model.issues[0]!.line).toBe(8);
  });

  it("W1a-A3 a file over the size limit is a limit state, from the declared size or from the bytes read", () => {
    const small = limitsWith({ maxFileBytes: 10 });
    const declared = createVcdParser({ maxModelBytes: 1 << 20, limits: small, totalBytes: 11 });
    expect(declared.push(new Uint8Array(4))).toMatchObject({ state: "limit", limit: { reason: "file-too-large", budget: 10 } });
    const read = createVcdParser({ maxModelBytes: 1 << 20, limits: small });
    expect(read.push(new Uint8Array(12))).toMatchObject({ state: "limit", limit: { reason: "file-too-large" } });
    const outcome = read.finish();
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe("too-large");
  });

  it("W1a-A3 a 1 GiB input without a newline stops at the token limit without allocating beyond the budget", () => {
    const chunk = new Uint8Array(1 << 20).fill(97);
    const parser = createVcdParser({ maxModelBytes: 1 << 20, limits: LIMITS });
    let stopped = -1;
    for (let i = 0; i < 1024; i++) {
      const status = parser.push(chunk);
      if (status.state !== "ok" && stopped < 0) { stopped = i; expect(status).toMatchObject({ state: "error", error: { code: "token-too-long" } }); }
    }
    expect(stopped, "stopped within two chunks").toBeLessThanOrEqual(1);
    expect(parser.peakBufferBytes(), "the carry buffer never exceeded the token limit").toBeLessThanOrEqual(LIMITS.maxTokenBytes + 1);
    const outcome = parser.finish();
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe("token-too-long");
  });

  it("W1a-A3 ordinary text with spaces is parsed token by token: the carry buffer stays small whatever the size", () => {
    const { text } = generateShape("mixed", 300);
    const parser = createVcdParser({ maxModelBytes: 1 << 28, limits: LIMITS });
    const bytes = new TextEncoder().encode(text);
    for (let at = 0; at < bytes.length; at += 777) expect(parser.push(bytes.subarray(at, at + 777)).state).toBe("ok");
    expect(parser.peakBufferBytes()).toBeLessThanOrEqual(1024);
  });

  it("W1a-A3 a memory budget below the model pauses with the limit state, then reports memory-budget and keeps a valid partial model", () => {
    const { text } = generateShape("mixed", 400);
    const bytes = new TextEncoder().encode(text);
    const parser = createVcdParser({ maxModelBytes: 40000, limits: LIMITS });
    let state = "ok";
    for (let at = 0; at < bytes.length && state === "ok"; at += 4096) state = parser.push(bytes.subarray(at, at + 4096)).state;
    expect(state).toBe("limit");
    const outcome = parser.finish();
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error.code).toBe("memory-budget");
      expect(outcome.partial).toBeDefined();
      checkInvariants(outcome.partial!, "partial");
      expect(outcome.partial!.stats.changes).toBeGreaterThan(0);
    }
  });

  it("W1a-A3 a projection over the budget at 5 % of the bytes pauses the parse before the model is built (PRF-05)", () => {
    const { text } = generateShape("dense-scalar", 3000);
    const bytes = new TextEncoder().encode(text);
    const parser = createVcdParser({ maxModelBytes: 600000, limits: LIMITS, totalBytes: bytes.length });
    let status = parser.push(bytes.subarray(0, 1000));
    let at = 1000;
    for (; status.state === "ok" && at < bytes.length; at += 1000) status = parser.push(bytes.subarray(at, at + 1000));
    expect(status.state).toBe("limit");
    expect(at, "paused at the 5 % or 10 % checkpoint, long before the end").toBeLessThan(bytes.length * 0.16);
    if (status.state === "limit") {
      expect(status.limit.reason).toBe("model-budget");
      expect(status.limit.projected).toBeGreaterThan(status.limit.budget);
    }
    const outcome = parser.finish();
    expect(outcome.ok).toBe(false);
  });

  it("W1a-A3 a host callback that throws, or an allocation that fails, ends the parse with a typed error, never an exception", () => {
    const text = new TextEncoder().encode(header("$var wire 1 ! a $end\n") + "0!\n#5\n1!\n");
    const progress = createVcdParser({ maxModelBytes: 1 << 20, limits: LIMITS, onProgress: () => { throw new Error("host bug"); } });
    expect(progress.push(text)).toEqual({ state: "error", error: { code: "internal", message: "host bug" } });
    const outcome = progress.finish();
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe("internal");
    const alloc = createVcdParser({ maxModelBytes: 1 << 20, limits: LIMITS, onHeader: () => { throw new RangeError("Array buffer allocation failed"); } });
    expect(alloc.push(text)).toMatchObject({ state: "error", error: { code: "alloc" } });
    expect(alloc.push(text).state, "later chunks are ignored").toBe("error");
    const finished = alloc.finish();
    expect(finished.ok).toBe(false);
    if (!finished.ok) expect(finished.error.code).toBe("alloc");
  });

  it("W1a-A3 a subset keeps only the chosen signals (paths or keys); aliases of a chosen signal come along", () => {
    const text = header("$var wire 1 ! a $end\n$var wire 4 \" b [3:0] $end\n$var wire 1 ! a2 $end\n$var wire 1 # c $end\n") + "0!\nb0001 \"\n1#\n#5\n1!\nb0010 \"\n";
    const model = mustModel(parseText(text, { subset: ["top.b [3:0]", "top.a2"] }));
    expect(declCount(model.header)).toBe(4);
    expect(model.stores).toHaveLength(2);
    expect(model.header.store[3]!, "c is not loaded").toBe(0xffffffff);
    expect(model.stats.changes).toBe(4);
    const chunked = mustModel(parseChunked(new TextEncoder().encode(text), 3, { subset: ["top.b [3:0]", "top.a2"] }));
    expect(chunked.stats.changes).toBe(4);
  });
});
