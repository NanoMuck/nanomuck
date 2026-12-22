/**
 * Column builders (docs/WAVEFORM_V2.md 5.3): one `StoreBuilder` per distinct id code collects the changes of a signal
 * in typed arrays that double when full, and `finish()` hands out exact-size arrays (`Store`).
 *
 * Layout and size (budget B6): a change costs 4 bytes in `ts` plus its payload, a distinct timestamp costs 8 bytes in
 * `DigitalModel.times`; `expectedBytes(model)` is that formula, `modelBytes(model)` the sum of the arrays' `byteLength`,
 * and the two agree to the byte on a finished model (the test allows 1 %).
 */
import type { DigitalModel, Store, StoreKind } from "./types";

const INITIAL_CAPACITY = 4;

type Column = Uint8Array | Uint32Array | Float64Array;

/**
 * Frees a buffer now (B6b, PRF-05). `ArrayBuffer.prototype.transfer` (Chromium 114, Node 21) detaches it and returns its memory
 * at once; a dropped array waits for a garbage collection, and the doubling garbage piles up on top of the model meanwhile
 * (measured: the renderer peaked at 2.3 x the final model). Older engines skip this and leave it to the collector.
 */
export function releaseColumn(array: Column): void {
  const buffer = array.buffer as ArrayBuffer & { transfer?: (length?: number) => ArrayBuffer };
  if (typeof buffer.transfer !== "function") return;
  try { buffer.transfer(0); } catch { /* the collector frees it */ }
}

/** True where `releaseColumn` frees at once: the engine's memory accounting (`PROTOCOL.slackFactor`) depends on it. */
export const RELEASES_AT_ONCE = typeof (ArrayBuffer.prototype as { transfer?: unknown }).transfer === "function";

/**
 * `array` with `length` elements (its first `length` copied) and its old buffer released. A new array is allocated and copied
 * rather than `transfer(length)`-ed on purpose: `transfer` writes the whole new buffer, so the unused tail of a grown array
 * would become resident; here it stays untouched until a change lands in it.
 */
function resized<T extends Column>(array: T, length: number): T {
  const next = new (array.constructor as new (length: number) => T)(length);
  next.set(length < array.length ? (array.subarray(0, length) as T) : array);
  releaseColumn(array);
  return next;
}

export class StoreBuilder {
  readonly kind: StoreKind;
  readonly width: number;
  /** Words per change: ceil(width / 32) for a vector, 1 for a string index, 0 otherwise. */
  readonly stride: number;
  n = 0;
  cap = INITIAL_CAPACITY;
  ts = new Uint32Array(INITIAL_CAPACITY);
  state: Uint8Array | null = null;
  words: Uint32Array | null = null;
  unknown: Uint32Array | null = null;
  zplane: Uint32Array | null = null;
  f64: Float64Array | null = null;
  ext: Map<number, string> | null = null;
  strings: string[] | null = null;
  strIndex: Map<string, number> | null = null;
  /** Bytes of capacity held now: what the memory budget counts (model plus builder growth). */
  bytes: number;

  constructor(kind: StoreKind, width: number) {
    this.kind = kind;
    this.width = width;
    this.stride = kind === "vec" ? Math.max(1, (width + 31) >>> 5) : kind === "str" ? 1 : 0;
    if (kind === "bit") this.state = new Uint8Array(INITIAL_CAPACITY);
    else if (kind === "vec" || kind === "str") this.words = new Uint32Array(INITIAL_CAPACITY * this.stride);
    else if (kind === "real") this.f64 = new Float64Array(INITIAL_CAPACITY);
    if (kind === "str") { this.strings = []; this.strIndex = new Map(); }
    this.bytes = this.capacityBytes();
  }

  private capacityBytes(): number {
    return this.ts.byteLength + (this.state?.byteLength ?? 0) + (this.words?.byteLength ?? 0) + (this.unknown?.byteLength ?? 0)
      + (this.zplane?.byteLength ?? 0) + (this.f64?.byteLength ?? 0);
  }

  /** Doubles the capacity; returns the bytes added. */
  grow(): number {
    const cap = this.cap * 2;
    this.ts = resized(this.ts, cap);
    if (this.state) this.state = resized(this.state, cap);
    if (this.words) this.words = resized(this.words, cap * this.stride);
    if (this.unknown) this.unknown = resized(this.unknown, cap * this.stride);
    if (this.zplane) this.zplane = resized(this.zplane, cap * this.stride);
    if (this.f64) this.f64 = resized(this.f64, cap);
    this.cap = cap;
    const bytes = this.capacityBytes();
    const delta = bytes - this.bytes;
    this.bytes = bytes;
    return delta;
  }

  /** The lazy x/z plane of a vector store: allocated the first time a change holds an unknown bit. Returns bytes added. */
  ensureUnknown(): number {
    if (this.unknown) return 0;
    this.unknown = new Uint32Array(this.cap * this.stride);
    const delta = this.unknown.byteLength;
    this.bytes += delta;
    return delta;
  }

  /** The lazy z plane (a subset of `unknown`), allocated the first time a change holds a z bit. Returns bytes added. */
  ensureZ(): number {
    if (this.zplane) return 0;
    this.zplane = new Uint32Array(this.cap * this.stride);
    const delta = this.zplane.byteLength;
    this.bytes += delta;
    return delta;
  }

  /** Does the vector record (words `sw`, planes `su` and `sz`) equal the last stored change? Missing planes read as zero. */
  vecSameAsLast(sw: Uint32Array, su: Uint32Array | null, sz: Uint32Array | null, ext: string | null): boolean {
    const n = this.n;
    if (n === 0) return false;
    const stride = this.stride;
    const base = (n - 1) * stride;
    const words = this.words!;
    const unknown = this.unknown;
    const zplane = this.zplane;
    for (let k = 0; k < stride; k++) {
      if (words[base + k] !== sw[k]) return false;
      if ((unknown ? unknown[base + k]! : 0) !== (su ? su[k]! : 0)) return false;
      if ((zplane ? zplane[base + k]! : 0) !== (sz ? sz[k]! : 0)) return false;
    }
    return (this.ext?.get(n - 1) ?? null) === ext;
  }

  /** Appends a vector change. The caller made room (`n < cap`) and allocated the planes it needs. */
  pushVec(ts: number, sw: Uint32Array, su: Uint32Array | null, sz: Uint32Array | null, ext: string | null): void {
    const n = this.n;
    const stride = this.stride;
    const base = n * stride;
    const words = this.words!;
    for (let k = 0; k < stride; k++) words[base + k] = sw[k]!;
    if (this.unknown) for (let k = 0; k < stride; k++) this.unknown[base + k] = su ? su[k]! : 0;
    if (this.zplane) for (let k = 0; k < stride; k++) this.zplane[base + k] = sz ? sz[k]! : 0;
    if (ext !== null) { if (!this.ext) this.ext = new Map(); this.ext.set(n, ext); }
    this.ts[n] = ts;
    this.n = n + 1;
  }

  /** Exact-size arrays, each capacity buffer freed as soon as its exact copy exists (B6b). The builder must not be used afterwards. */
  finish(): Store {
    const n = this.n;
    const exact = <T extends Column>(array: T, length: number): T => (array.length === length ? array : resized(array, length));
    const store: Store = { kind: this.kind, n, ts: exact(this.ts, n) };
    if (this.state) store.state = exact(this.state, n);
    if (this.words) { store.words = exact(this.words, n * this.stride); store.stride = this.stride; }
    if (this.unknown) store.unknown = exact(this.unknown, n * this.stride);
    if (this.zplane) store.zplane = exact(this.zplane, n * this.stride);
    if (this.f64) store.f64 = exact(this.f64, n);
    if (this.strings) store.strings = this.strings;
    if (this.ext && this.ext.size > 0) store.ext = this.ext;
    return store;
  }
}

/** The builder of a store of this kind and width (the spec's `buildStore`). */
export function buildStore(kind: StoreKind, width: number): StoreBuilder {
  return new StoreBuilder(kind, width);
}

// ---------------------------------------------------------------------------------------------------------------------
// Sizes (B6)

/** Bytes of one store's typed arrays, from the arrays themselves. */
export function storeBytes(store: Store): number {
  return store.ts.byteLength + (store.state?.byteLength ?? 0) + (store.words?.byteLength ?? 0) + (store.unknown?.byteLength ?? 0)
    + (store.zplane?.byteLength ?? 0) + (store.f64?.byteLength ?? 0);
}

/** The sum of the typed arrays' byte lengths: the stores, the timestamps and the dump gaps (not the packed header). */
export function modelBytes(model: Pick<DigitalModel, "stores" | "times" | "gaps">): number {
  let total = model.times.byteLength + model.gaps.byteLength;
  for (const store of model.stores) total += storeBytes(store);
  return total;
}

/**
 * B6, from counts only: `4 x changes + sum of payload + 8 x timestamps`. Payload is 1 byte per scalar change, 4 x
 * ceil(width / 32) per vector change (plus the same again for each lazy plane that exists), 8 per real, 4 per string
 * index, nothing for an event; dump gaps are 8 bytes per boundary.
 */
export function expectedBytes(model: Pick<DigitalModel, "stores" | "times" | "gaps">): number {
  let total = 8 * model.times.length + 8 * model.gaps.length;
  for (const store of model.stores) {
    total += 4 * store.n;
    switch (store.kind) {
      case "bit": total += store.n; break;
      case "vec": total += store.n * 4 * (store.stride ?? 1) * (1 + (store.unknown ? 1 : 0) + (store.zplane ? 1 : 0)); break;
      case "real": total += 8 * store.n; break;
      case "str": total += 4 * store.n; break;
      default: break;
    }
  }
  return total;
}
