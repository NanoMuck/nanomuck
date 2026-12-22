import { describe, expect, it } from "vitest";
import { fixtureBytes, loadManifest } from "../__fixtures__/load";
import {
  HEADER_FLAG, SCOPE_KINDS, STATE_CHARS, VAR_TYPES, VIEW_FORMAT, VIEW_VERSION,
  type AnalogModel, type DigitalModel, type Issue, type PackedHeader, type SignalMeta, type Store, type VcdParser, type WaveFocusRequest,
  type WaveSourceRef, type WaveViewState,
} from "../model/types";
import { createVcdParser } from "../parse/vcd";
import { PROTOCOL, type OpenOptions, type Request, type WaveEvent, type WaveSession } from "../worker/protocol";
import {
  INVALIDATION_KINDS, PALETTE_KEYS, PALETTE_VARIABLES, type CanvasLike, type DrawInput, type Palette, type TextMetricsLike,
} from "../render/contract";

// W0-A5: the frozen interfaces compile (this file is type-checked by `npm run check`) and hold together at run time.
// The objects below are the examples of docs/WAVEFORM_V2.md 5.3, 5.4 and 5.7 written as typed values.

const issue: Issue = { kind: "time-order", line: 12, message: "a timestamp went backwards" };

const packed: PackedHeader = {
  names: new TextEncoder().encode("clkcount"), nameOff: new Uint32Array([0, 3, 8]),
  scope: new Uint32Array([0, 0]), width: new Uint32Array([1, 8]), store: new Uint32Array([0, 1]),
  flags: new Uint8Array([VAR_TYPES.indexOf("wire"), VAR_TYPES.indexOf("wire") | (HEADER_FLAG.rangeBus << HEADER_FLAG.rangeShift)]),
  rangeMsb: new Int32Array([0, 7]), rangeLsb: new Int32Array([0, 0]),
  scopeNames: new TextEncoder().encode("TOP"), scopeOff: new Uint32Array([0, 3]), scopeParent: new Uint32Array([0xffffffff]),
  scopeKind: new Uint8Array([SCOPE_KINDS.indexOf("module")]),
};

const clk: Store = { kind: "bit", n: 3, ts: new Uint32Array([0, 1, 2]), state: new Uint8Array([0, 1, 0]) };
const count: Store = { kind: "vec", n: 2, ts: new Uint32Array([0, 2]), words: new Uint32Array([0, 1]), stride: 1 };

const digital: DigitalModel = {
  kind: "digital", times: new Float64Array([0, 5, 10]), endTime: 10, timescale: { count: 1, unit: "ns" }, header: packed,
  stores: [clk, count], gaps: new Float64Array(0), issues: [issue], issuesCounted: 1, producer: "Verilator",
  stats: { bytes: 300, changes: 5, modelBytes: 120, loadMs: 1 },
};

const analog: AnalogModel = {
  kind: "analog", x: new Float64Array([0, 1e-3]), xAxis: { name: "time", unit: "s" },
  traces: [
    { name: "v(out)", unit: "V", role: "v", y: new Float64Array([0, 0.5]) },
    { name: "2*v(out)", unit: "V", role: "derived", y: new Float64Array([0, 1]), expr: "2*v(out)" },
  ],
  issues: [], issuesCounted: 0, run: { label: "tt-27C-1.8V", corner: { process: "tt", tempC: 27, volt: 1.8 } },
  stats: { bytes: 40, changes: 4, modelBytes: 32, loadMs: 1 },
};

// The persistence example of spec 5.7, including the reserved `names`, and the analog seams (lanes, exprs).
const view: WaveViewState = {
  format: VIEW_FORMAT, version: VIEW_VERSION, kind: "digital", key: "wave.vcd", timescale: "1ps", fingerprint: "7f3a9c01",
  rows: [
    { type: "signal", path: "TOP.tb.clk" },
    { type: "signal", path: "TOP.tb.count", radix: "udec", color: 3, expanded: false },
    { type: "signal", path: "TOP.tb.dut.state", radix: "names", names: { "0": "IDLE", "1": "FETCH" } },
    { type: "group", name: "Failure at 1,230 ns", collapsed: false, color: 5, rows: [{ type: "signal", path: "TOP.tb.dut.ovf" }] },
    { type: "divider", label: "Outputs" },
  ],
  viewport: { from: "0", to: "120000" }, cursors: { a: "5000", b: null, active: "a", snap: true },
  markers: [{ name: "reset release", time: "20000" }], layout: { nameWidth: 160, valueWidth: 96 },
  lanes: [{ id: "l1", unit: "V", traces: ["v(out)"], scale: "lin", range: null, lock: false, logic: false }],
  exprs: [{ name: "gain", expr: "v(out)/v(in)" }],
};

const focus: WaveFocusRequest = { id: "run-7", time: { value: "1230", unit: "ns" }, flag: "Assertion failed", rows: ["TOP.tb.dut.ovf"], banner: "Failure at 1,230 ns" };
const src: WaveSourceRef = { url: "/api/v1/jobs/j1/artifacts/wave.vcd", name: "wave.vcd", key: "wave.vcd" };

describe("W0-A5 frozen interfaces", () => {
  it("W0-A5: the data model types describe the spec's examples", () => {
    const meta: SignalMeta = {
      id: 1, path: "TOP.count", key: "TOP.count [7:0]", leaf: "count", scope: 0, type: "wire", width: 8, range: [7, 0],
      label: "count [7:0]", store: 1, alias: false, changes: count.n,
    };
    expect(meta.key).toBe(`${meta.path} [${meta.range![0]}:${meta.range![1]}]`);
    expect(digital.stores).toHaveLength(2);
    expect(analog.traces[1]!.role).toBe("derived");
    expect(view.rows).toHaveLength(5);
    expect(focus.time).toEqual({ value: "1230", unit: "ns" });
    expect(src.key).toBe("wave.vcd");
  });

  it("W0-A5: the packed header flags and the var and scope tables fit the layout the header promises", () => {
    expect(VAR_TYPES.length).toBeLessThanOrEqual(HEADER_FLAG.typeMask + 1);
    expect(VAR_TYPES[VAR_TYPES.length - 1]).toBe("other");
    expect(SCOPE_KINDS[SCOPE_KINDS.length - 1]).toBe("other");
    expect(HEADER_FLAG.alias & HEADER_FLAG.typeMask).toBe(0);
    expect(new Set(VAR_TYPES).size).toBe(VAR_TYPES.length);
    expect(STATE_CHARS).toHaveLength(9);
    expect(packed.nameOff[packed.nameOff.length - 1]).toBe(packed.names.length);
    expect(packed.flags[1]! >> HEADER_FLAG.rangeShift).toBe(HEADER_FLAG.rangeBus);
  });

  it("W0-A5: every var type and scope kind the 40 fixtures declare is one the model names", () => {
    const types = new Set<string>(VAR_TYPES);
    const kinds = new Set<string>(SCOPE_KINDS);
    for (const fixture of loadManifest().fixtures) {
      for (const signal of fixture.expect.signals) expect(types.has(signal.t), `${fixture.file}: var type ${signal.t}`).toBe(true);
      const header = new TextDecoder().decode(fixtureBytes(fixture.file));
      for (const match of header.matchAll(/\$scope\s+(\S+)/g)) expect(kinds.has(match[1]!), `${fixture.file}: scope kind ${match[1]}`).toBe(true);
    }
  });

  it("W0-A5: the protocol types describe an open, a chunk, a header, a limit and a done", () => {
    const options: OpenOptions = {
      maxModelBytes: 1 << 30, windowBytes: PROTOCOL.windowBytes, totalBytes: 1000,
      limits: {
        maxSignals: 500_000, maxScopeDepth: 64, maxNameLength: 4096, maxVectorWidth: 65_536, maxTokenBytes: 1 << 20, maxIssues: 100,
        maxFileBytes: 8 * 2 ** 30, maxStringTableBytes: 64 << 20, maxAnalogRows: 20_000_000, maxAnalogColumns: 512,
        maxViewBytes: 1 << 20, maxViewRows: 5000, maxViewMarkers: 200, maxViewString: 512,
      },
    };
    const requests: Request[] = [
      { type: "open", id: 1, format: "auto", options, source: { kind: "chunks" } },
      { type: "chunk", id: 1, buffer: new ArrayBuffer(8), last: true },
      { type: "cancel", id: 1 }, { type: "dispose", id: 1 },
    ];
    const events: WaveEvent[] = [
      { type: "ack", id: 1, bytes: 8 },
      { type: "header", id: 1, format: "vcd", timescale: digital.timescale, packed, declared: 2, aliases: 0 },
      { type: "progress", id: 1, bytes: 8, total: 1000, changes: 5, endTime: 10, projectedModelBytes: 120 },
      { type: "limit", id: 1, reason: "model-budget", projected: 2e9, budget: 1e9 },
      { type: "error", id: 1, code: "memory-budget", message: "Memory limit reached" },
    ];
    expect(requests.map((request) => request.type)).toEqual(["open", "chunk", "cancel", "dispose"]);
    expect(events).toHaveLength(5);
    expect(PROTOCOL.windowBytes).toBe(8 * 1024 * 1024);
    expect(PROTOCOL.maxChunkBytes).toBe(1024 * 1024);
    expect(PROTOCOL.watchdogMs).toBe(10_000);
    expect(PROTOCOL.cancelBudgetMs).toBe(100);
    const session: Pick<WaveSession, "state"> = { state: "opening" };
    expect(session.state).toBe("opening");
  });

  it("W0-A5: the draw contract names every palette key once and a recording context satisfies CanvasLike", () => {
    expect(PALETTE_KEYS).toHaveLength(24);
    expect(new Set(Object.values(PALETTE_VARIABLES)).size).toBe(24);
    expect(INVALIDATION_KINDS).toEqual(["rows", "time", "cursor", "theme", "size"]);
    const calls: string[] = [];
    const ctx: CanvasLike = {
      fillStyle: "", strokeStyle: "", lineWidth: 1, font: "", textAlign: "left", textBaseline: "alphabetic", globalAlpha: 1,
      save: () => calls.push("save"), restore: () => calls.push("restore"), beginPath: () => calls.push("beginPath"), closePath: () => {},
      moveTo: () => {}, lineTo: () => {}, rect: () => {}, arc: () => {}, fill: () => {}, stroke: () => calls.push("stroke"), clip: () => {},
      fillRect: () => calls.push("fillRect"), strokeRect: () => {}, clearRect: () => {}, fillText: (text) => { calls.push(`text:${text}`); },
      measureText: (text): TextMetricsLike => ({ width: text.length * 6 }), setLineDash: () => {}, translate: () => {}, scale: () => {}, setTransform: () => {},
    };
    const palette = Object.fromEntries(PALETTE_KEYS.map((key) => [key, `var(${PALETTE_VARIABLES[key]})`])) as unknown as Palette;
    const input: DrawInput = {
      layer: "ruler", width: 300, height: 24, dpr: 1, palette, font: { ui: "sans-serif", mono: "monospace", size: 13 }, forcedColors: false,
      ticks: [{ x: 10, label: "10 ns", major: true }], unit: "ns",
    };
    ctx.fillText(input.layer === "ruler" ? input.ticks[0]!.label ?? "" : "", 0, 0);
    expect(calls).toEqual(["text:10 ns"]);
  });

  it("W0-A5: the parser interface is frozen: createVcdParser(options) returns push and finish (W1a implements it)", () => {
    const shape: Pick<VcdParser, "push" | "finish"> | null = null;
    expect(shape).toBeNull();
    expect(typeof createVcdParser).toBe("function");
    expect(createVcdParser.length).toBe(1);
  });
});
