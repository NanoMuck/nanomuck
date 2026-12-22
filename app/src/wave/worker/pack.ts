/**
 * Slabs: how a finished model crosses the worker boundary without a clone (docs/WAVEFORM_V2.md 5.4, PRF-01).
 *
 * `packModel` turns the typed arrays of a model into `SlabView`s over `ArrayBuffer`s that are transferred. A column
 * that owns a buffer of at least `PROTOCOL.ownSlabBytes` goes as it is (no copy, so the peak stays near the model's
 * size); smaller columns are copied into a few shared slabs, so a 500,000-signal file does not hand over 500,000
 * buffers. With `coalesce: false` (the inline fallback, nothing is transferred) every column keeps its own buffer.
 * `unpackModel` builds the views again on the other side; `detachModel` is what `dispose()` does: after it the
 * model's buffers report `byteLength` 0.
 */
import type { AnalogModel, AnalogTrace, DigitalModel, PackedHeader, Store, WaveModel } from "../model/types";
import {
  PROTOCOL,
  type SlabView, type TransferredAnalog, type TransferredDigital, type TransferredHeader, type TransferredModel,
  type TransferredStore,
} from "./protocol";

export type Column = Uint8Array | Uint16Array | Uint32Array | Int32Array | Float64Array;

const HEADER_KEYS = [
  "names", "nameOff", "scope", "width", "store", "flags", "rangeMsb", "rangeLsb", "scopeNames", "scopeOff", "scopeParent",
  "scopeKind",
] as const satisfies readonly (keyof PackedHeader)[];

function typeOf(column: Column): SlabView["type"] {
  if (column instanceof Float64Array) return "f64";
  if (column instanceof Int32Array) return "i32";
  if (column instanceof Uint32Array) return "u32";
  if (column instanceof Uint16Array) return "u16";
  return "u8";
}

const EMPTY = {
  u8: new Uint8Array(0), u16: new Uint16Array(0), u32: new Uint32Array(0), i32: new Int32Array(0), f64: new Float64Array(0),
} as const;

class Packer {
  /** Own buffers are filled at once, shared ones when `finish` runs (their size is known then). */
  private readonly slabs: (ArrayBuffer | null)[] = [];
  private readonly index = new Map<ArrayBuffer, number>();
  private shared: { slab: number; used: number }[] = [];
  private readonly copies: { column: Column; slab: number; offset: number }[] = [];

  constructor(private readonly coalesce: boolean) {}

  place(column: Column): SlabView {
    const type = typeOf(column);
    if (column.length === 0) return { slab: -1, byteOffset: 0, length: 0, type };
    const buffer = column.buffer as ArrayBuffer;
    if (!this.coalesce || column.byteLength >= PROTOCOL.ownSlabBytes) {
      let slab = this.index.get(buffer);
      if (slab === undefined) {
        slab = this.slabs.length;
        this.slabs.push(buffer);
        this.index.set(buffer, slab);
      }
      return { slab, byteOffset: column.byteOffset, length: column.length, type };
    }
    let target = this.shared[this.shared.length - 1];
    const need = (column.byteLength + 7) & ~7;
    if (!target || target.used + need > PROTOCOL.sharedSlabBytes) {
      target = { slab: this.slabs.length, used: 0 };
      this.slabs.push(null);
      this.shared.push(target);
    }
    const offset = target.used;
    target.used += need;
    this.copies.push({ column, slab: target.slab, offset });
    return { slab: target.slab, byteOffset: offset, length: column.length, type };
  }

  finish(): ArrayBuffer[] {
    for (const target of this.shared) this.slabs[target.slab] = new ArrayBuffer(target.used);
    for (const copy of this.copies) {
      const view = new Uint8Array(this.slabs[copy.slab]!, copy.offset, copy.column.byteLength);
      view.set(new Uint8Array(copy.column.buffer, copy.column.byteOffset, copy.column.byteLength));
    }
    return this.slabs as ArrayBuffer[];
  }
}

function placeStore(packer: Packer, store: Store): TransferredStore {
  const out: TransferredStore = { kind: store.kind, n: store.n, ts: packer.place(store.ts) };
  if (store.state) out.state = packer.place(store.state);
  if (store.words) out.words = packer.place(store.words);
  if (store.stride !== undefined) out.stride = store.stride;
  if (store.unknown) out.unknown = packer.place(store.unknown);
  if (store.zplane) out.zplane = packer.place(store.zplane);
  if (store.f64) out.f64 = packer.place(store.f64);
  if (store.strings) out.strings = store.strings;
  if (store.ext) out.ext = store.ext;
  return out;
}

/** The transferable form of a model and the buffers to put in the transfer list (all of them). */
export function packModel(model: WaveModel, coalesce: boolean): { packed: TransferredModel; transfer: ArrayBuffer[] } {
  const packer = new Packer(coalesce);
  if (model.kind === "digital") {
    const header = {} as TransferredHeader;
    for (const key of HEADER_KEYS) header[key] = packer.place(model.header[key]);
    const packed: TransferredDigital = {
      kind: "digital", slabs: [], times: packer.place(model.times), gaps: packer.place(model.gaps), endTime: model.endTime,
      timescale: model.timescale, header, stores: model.stores.map((store) => placeStore(packer, store)),
      issues: model.issues, issuesCounted: model.issuesCounted, stats: model.stats,
    };
    if (model.producer !== undefined) packed.producer = model.producer;
    if (model.exact) packed.exact = model.exact;
    packed.slabs = packer.finish();
    return { packed, transfer: packed.slabs };
  }
  const traces = model.traces.map((trace) => {
    const { y, ...rest } = trace;
    return { ...rest, y: packer.place(y) };
  });
  const packed: TransferredAnalog = {
    kind: "analog", slabs: [], x: packer.place(model.x), xAxis: model.xAxis, traces, issues: model.issues,
    issuesCounted: model.issuesCounted, stats: model.stats,
  };
  if (model.run) packed.run = model.run;
  if (model.analysis !== undefined) packed.analysis = model.analysis;
  if (model.stimulus !== undefined) packed.stimulus = model.stimulus;
  if (model.xDescending !== undefined) packed.xDescending = model.xDescending;
  packed.slabs = packer.finish();
  return { packed, transfer: packed.slabs };
}

function view<T extends Column>(slabs: ArrayBuffer[], v: SlabView): T {
  if (v.slab < 0 || v.length === 0) return EMPTY[v.type] as unknown as T;
  const buffer = slabs[v.slab]!;
  switch (v.type) {
    case "u8": return new Uint8Array(buffer, v.byteOffset, v.length) as T;
    case "u16": return new Uint16Array(buffer, v.byteOffset, v.length) as T;
    case "u32": return new Uint32Array(buffer, v.byteOffset, v.length) as T;
    case "i32": return new Int32Array(buffer, v.byteOffset, v.length) as T;
    default: return new Float64Array(buffer, v.byteOffset, v.length) as T;
  }
}

export function unpackHeader(slabs: ArrayBuffer[], header: TransferredHeader): PackedHeader {
  const out = {} as Record<string, Column>;
  for (const key of HEADER_KEYS) out[key] = view(slabs, header[key]);
  return out as unknown as PackedHeader;
}

export function unpackModel(packed: TransferredModel): WaveModel {
  const slabs = packed.slabs;
  if (packed.kind === "digital") {
    const stores: Store[] = packed.stores.map((t) => {
      const store: Store = { kind: t.kind, n: t.n, ts: view<Uint32Array>(slabs, t.ts) };
      if (t.state) store.state = view<Uint8Array>(slabs, t.state);
      if (t.words) store.words = view<Uint32Array>(slabs, t.words);
      if (t.stride !== undefined) store.stride = t.stride;
      if (t.unknown) store.unknown = view<Uint32Array>(slabs, t.unknown);
      if (t.zplane) store.zplane = view<Uint32Array>(slabs, t.zplane);
      if (t.f64) store.f64 = view<Float64Array>(slabs, t.f64);
      if (t.strings) store.strings = t.strings;
      if (t.ext) store.ext = t.ext;
      return store;
    });
    const model: DigitalModel = {
      kind: "digital", times: view<Float64Array>(slabs, packed.times), endTime: packed.endTime, timescale: packed.timescale,
      header: unpackHeader(slabs, packed.header), stores, gaps: view<Float64Array>(slabs, packed.gaps), issues: packed.issues,
      issuesCounted: packed.issuesCounted, stats: packed.stats,
    };
    if (packed.producer !== undefined) model.producer = packed.producer;
    if (packed.exact) model.exact = packed.exact;
    return model;
  }
  const traces: AnalogTrace[] = packed.traces.map((t) => {
    const { y, ...rest } = t;
    return { ...rest, y: view<Float64Array>(slabs, y) };
  });
  const model: AnalogModel = {
    kind: "analog", x: view<Float64Array>(slabs, packed.x), xAxis: packed.xAxis, traces, issues: packed.issues,
    issuesCounted: packed.issuesCounted, stats: packed.stats,
  };
  if (packed.run) model.run = packed.run;
  if (packed.analysis !== undefined) model.analysis = packed.analysis;
  if (packed.stimulus !== undefined) model.stimulus = packed.stimulus;
  if (packed.xDescending !== undefined) model.xDescending = packed.xDescending;
  return model;
}

/** A copy of the header's columns for the `header` event: the model keeps its own, which travel with `done`. */
export function copyHeader(header: PackedHeader): { header: PackedHeader; buffers: ArrayBuffer[] } {
  const out = {} as Record<string, Column>;
  const buffers: ArrayBuffer[] = [];
  for (const key of HEADER_KEYS) {
    const copy = (header[key] as Column).slice() as Column;
    out[key] = copy;
    if (copy.byteLength > 0) buffers.push(copy.buffer as ArrayBuffer);
  }
  return { header: out as unknown as PackedHeader, buffers };
}

/** Every distinct buffer under a model's typed arrays (empty ones left out). */
export function modelBuffers(model: WaveModel): ArrayBuffer[] {
  const seen = new Set<ArrayBuffer>();
  const add = (column: Column | undefined): void => {
    if (column && column.byteLength > 0) seen.add(column.buffer as ArrayBuffer);
  };
  if (model.kind === "digital") {
    add(model.times);
    add(model.gaps);
    for (const key of HEADER_KEYS) add(model.header[key] as Column);
    for (const store of model.stores) {
      add(store.ts); add(store.state); add(store.words); add(store.unknown); add(store.zplane); add(store.f64);
    }
  } else {
    add(model.x);
    for (const trace of model.traces) add(trace.y);
  }
  return [...seen];
}

/** Detaches a buffer: its `byteLength` becomes 0 and every view on it reads as empty. */
export function detachBuffer(buffer: ArrayBuffer): void {
  if (buffer.byteLength === 0) return;
  try {
    const transfer = (buffer as ArrayBuffer & { transfer?: (length?: number) => ArrayBuffer }).transfer;
    if (typeof transfer === "function") { transfer.call(buffer, 0); return; }
  } catch { /* try the next way */ }
  try {
    if (typeof structuredClone === "function") structuredClone(buffer, { transfer: [buffer] });
  } catch { /* the buffer stays; the garbage collector frees it */ }
}

export function detachModel(model: WaveModel): void {
  for (const buffer of modelBuffers(model)) detachBuffer(buffer);
}
