/**
 * W2-A2, B6b (PRF-05): the column builders free what they replace at once, so garbage never piles up on top of the model.
 * Measured before the change: the renderer peaked at 2.25 to 2.29 x the final model (Node: 2.4 x) because every doubling left
 * the old array for the garbage collector and `finish()` copied every store while all capacity arrays were still alive.
 */
import { afterEach, describe, expect, it } from "vitest";
import { buildStore, modelBytes, RELEASES_AT_ONCE, type StoreBuilder } from "../model/store";

/** Read once at load, before the last test removes `transfer`: what this engine can do, independent of the store under test. */
const CAN_TRANSFER = typeof (ArrayBuffer.prototype as { transfer?: unknown }).transfer === "function";
const saved = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "transfer");
afterEach(() => {
  if (saved) Object.defineProperty(ArrayBuffer.prototype, "transfer", saved);
});

type Kind = "bit" | "real" | "vec" | "event";

function columns(b: StoreBuilder): ArrayBuffer[] {
  return [b.ts, b.state, b.words, b.unknown, b.zplane, b.f64].filter((c) => c !== null).map((c) => c!.buffer as ArrayBuffer);
}

/** One change, the way the parser appends it: make room first, then write the columns. */
function push(b: StoreBuilder, i: number): void {
  if (b.n === b.cap) b.grow();
  const n = b.n;
  switch (b.kind) {
    case "bit": b.state![n] = i & 1; b.ts[n] = i; b.n = n + 1; break;
    case "real": b.f64![n] = i * 0.5; b.ts[n] = i; b.n = n + 1; break;
    case "vec": b.pushVec(i, new Uint32Array(b.stride).fill(i + 1), null, null, null); break;
    default: b.ts[n] = i; b.n = n + 1;
  }
}

describe("W2-A2: builder growth and trimming release buffers at once (B6b)", () => {
  it.each(["bit", "real", "vec", "event"] as const)("W2-A2: growing a %s store frees the old buffers at once and keeps its changes", (kind: Kind) => {
    const b = buildStore(kind, kind === "vec" ? 70 : 1);
    const superseded: ArrayBuffer[] = [];
    for (let i = 0; i < 5000; i++) {
      const before = columns(b);
      const cap = b.cap;
      push(b, i);
      if (b.cap !== cap) superseded.push(...before);
    }
    expect(superseded.length).toBeGreaterThan(0);
    expect(RELEASES_AT_ONCE).toBe(CAN_TRANSFER);                         // the store says what it does, exactly when the engine can
    if (CAN_TRANSFER) for (const buffer of superseded) expect(buffer.byteLength).toBe(0);
    const store = b.finish();
    expect(store.n).toBe(5000);
    for (const i of [0, 1, 4, 5, 63, 64, 4095, 4096, 4999]) expect(store.ts[i]).toBe(i);
  });

  it("W2-A2: finish() hands out exact-size columns and frees every capacity buffer at once", () => {
    const b = buildStore("vec", 70);                                    // three words per change
    for (let i = 0; i < 1000; i++) push(b, i);
    const capacity = columns(b);
    expect(b.cap).toBeGreaterThan(b.n);
    const store = b.finish();
    expect(store.n).toBe(1000);
    expect(store.ts.length).toBe(1000);
    expect(store.words!.length).toBe(3000);
    expect(store.stride).toBe(3);
    expect(store.ts[999]).toBe(999);
    expect(store.words![999 * 3 + 2]).toBe(1000);
    expect(modelBytes({ stores: [store], times: new Float64Array(0), gaps: new Float64Array(0) })).toBe(1000 * 4 + 3000 * 4);
    if (CAN_TRANSFER) for (const buffer of capacity) expect(buffer.byteLength).toBe(0);
  });

  it("W2-A2: a store that is exactly full keeps its arrays (nothing to trim, nothing freed)", () => {
    const b = buildStore("bit", 1);
    for (let i = 0; i < 8; i++) push(b, i);                             // capacity 4 doubled to 8
    expect(b.cap).toBe(b.n);
    const before = columns(b);
    const store = b.finish();
    expect(store.ts.buffer).toBe(before[0]);
    expect(before.every((buffer) => buffer.byteLength > 0)).toBe(true);
  });

  it("W2-A2: no superseded buffer stays alive while many stores of different sizes are built side by side", () => {
    const builders = Array.from({ length: 60 }, (_, k) => buildStore(k % 3 === 0 ? "vec" : k % 3 === 1 ? "bit" : "real", k % 3 === 0 ? 40 : 1));
    const graveyard: ArrayBuffer[] = [];
    let seed = 12345;
    const random = (): number => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
    let changes = 0;
    for (let step = 0; step < 40_000; step++) {
      const b = builders[Math.floor(random() ** 3 * builders.length)]!;     // a few stores get most of the changes
      const before = columns(b);
      const cap = b.cap;
      push(b, step);
      changes++;
      if (b.cap !== cap) graveyard.push(...before);
    }
    const alive = graveyard.reduce((sum, buffer) => sum + buffer.byteLength, 0);
    if (CAN_TRANSFER) expect(alive).toBe(0);
    const capacityBytes = builders.reduce((sum, b) => sum + b.bytes, 0);
    const stores = builders.map((b) => b.finish());
    const model = modelBytes({ stores, times: new Float64Array(0), gaps: new Float64Array(0) });
    expect(stores.reduce((sum, s) => sum + s.n, 0)).toBe(changes);
    expect(capacityBytes).toBeLessThanOrEqual(2 * model + 64 * 1024);           // doubling: at most twice the exact size
    expect(model).toBeLessThan(capacityBytes);
  });

  it("W2-A2: without ArrayBuffer.prototype.transfer the builders copy and leave the old arrays to the collector", () => {
    Reflect.deleteProperty(ArrayBuffer.prototype, "transfer");
    expect((ArrayBuffer.prototype as { transfer?: unknown }).transfer).toBeUndefined();
    const b = buildStore("bit", 1);
    const first = columns(b);
    for (let i = 0; i < 3000; i++) push(b, i);
    const store = b.finish();
    expect(store.n).toBe(3000);
    expect(store.ts.length).toBe(3000);
    expect(store.state!.length).toBe(3000);
    expect(store.ts[2999]).toBe(2999);
    expect(first.every((buffer) => buffer.byteLength > 0)).toBe(true);          // nothing was detached: the old way
  });
});
