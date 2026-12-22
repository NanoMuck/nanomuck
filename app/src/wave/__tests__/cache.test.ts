/**
 * W2-A3: the model cache and the memory budget (docs/WAVEFORM_V2.md 5.4, PRF-05): refcounts, eviction of hidden models in
 * least-recently-used order, a shared model for a second view, and the reload order around the 25 % rule.
 */
import { describe, expect, it } from "vitest";
import type { WaveModel } from "../model/types";
import { BUDGET, ModelCache, loadBudget, resolveBudget, sharedCache, setCurrentBudget, currentBudget, keyText, type ModelHandle } from "../worker/cache";

const MIB = 1024 * 1024;
const fake = (bytes: number): WaveModel => ({ kind: "analog", stats: { bytes: 0, changes: 0, modelBytes: bytes, loadMs: 0 } } as unknown as WaveModel);

describe("W2-A3 model cache", () => {
  it("W2-A3: a second view of the same trace shares the model and each handle is its own refcount", () => {
    const cache = new ModelCache(100 * MIB);
    const model = fake(10 * MIB);
    const key = keyText({ url: "/a.vcd", size: 100, tag: '"1"' });
    const first = cache.add(key, model);
    const second = cache.acquire(key)!;
    expect(second.model).toBe(model);
    expect(first.model).toBe(model);
    expect(cache.size).toBe(1);
    expect(cache.bytes).toBe(10 * MIB);                  // counted once
    cache.release(first);
    expect(cache.has(key)).toBe(true);
    expect(second.model).toBe(model);                     // the other view still holds it
    expect(cache.acquire(keyText({ url: "/a.vcd", size: 101, tag: '"1"' }))).toBeNull();   // another size is another trace
    expect(cache.acquire(keyText({ url: "/a.vcd", size: 100, tag: '"2"' }))).toBeNull();   // another etag too
  });

  it("W2-A3: over the budget the models nobody holds go first, then hidden ones, least recently used first, never a visible one", () => {
    const evicted: string[] = [];
    const cache = new ModelCache(100 * MIB, (handle) => evicted.push(handle.key));
    const idle = cache.add("idle", fake(30 * MIB));
    cache.release(idle);
    const old = cache.add("hidden-old", fake(30 * MIB));
    cache.setHidden(old, true);
    const recent = cache.add("hidden-recent", fake(30 * MIB));
    cache.setHidden(recent, true);
    const visible = cache.add("visible", fake(30 * MIB));                 // 120 MiB: over by 20
    expect(cache.has("idle")).toBe(false);                                // the idle one covers it (no document to tell)
    expect(evicted).toEqual([]);
    cache.touch(old);                                                     // the old hidden one was used again: now the recent one is older
    const more = cache.add("more", fake(30 * MIB));                       // 120 MiB again
    expect(evicted).toEqual(["hidden-recent"]);
    expect(recent.model).toBeNull();
    expect(recent.evicted).toBe(true);
    expect(old.model).not.toBeNull();
    expect(visible.model).not.toBeNull();
    expect(more.model).not.toBeNull();
    cache.setHidden(old, false);                                          // shown again: it can no longer be evicted
    cache.setHidden(visible, true);
    cache.setHidden(more, true);
    cache.setBudget(70 * MIB);                                            // 90 MiB held, only hidden ones may go
    expect(evicted).toEqual(["hidden-recent", "visible"]);                 // the older hidden one of the two goes
    expect(cache.bytes).toBeLessThanOrEqual(70 * MIB);
    expect(old.model).not.toBeNull();
    cache.setBudget(10 * MIB);                                            // nothing evictable is left but visible: the cache stays over
    expect(old.model).not.toBeNull();
    expect(cache.has("hidden-old")).toBe(true);
  });

  it("W2-A3: a hidden handle that was evicted reads null, a handle that shares the model with a visible one is never evicted", () => {
    const cache = new ModelCache(50 * MIB);
    const a = cache.add("shared", fake(40 * MIB));
    const b = cache.acquire("shared")!;
    cache.setHidden(a, true);
    cache.add("other", fake(40 * MIB));                                   // over the budget, but "shared" has a visible view
    expect(a.model).not.toBeNull();
    cache.setHidden(b, true);
    cache.add("third", fake(40 * MIB));
    expect(a.model).toBeNull();
    expect(b.model).toBeNull();
  });

  it("W2-A3: a reload builds the new model first unless the old one exceeds 25 % of the budget", () => {
    const cache = new ModelCache(400 * MIB);
    const small = cache.add("small", fake(100 * MIB));                    // exactly 25 %: not over
    const big = cache.add("big", fake(101 * MIB));                        // over 25 %
    expect(cache.planReload(small)).toBe("parse-first");
    expect(cache.planReload(big)).toBe("drop-first");

    const keep = cache.beginReload(small);
    expect(keep.order).toBe("parse-first");
    expect(keep.maxModelBytes).toBe(400 * MIB - 100 * MIB - 101 * MIB);   // both old models stay while the new one is built
    expect(cache.has("small")).toBe(true);

    const drop = cache.beginReload(big);
    expect(drop.order).toBe("drop-first");
    expect(cache.has("big")).toBe(false);                                 // dropped before parsing
    expect(drop.maxModelBytes).toBe(400 * MIB - 100 * MIB);
    expect(big.model).toBeNull();

    const fresh = cache.replace(small, "small", fake(90 * MIB));          // the new model of the same document
    expect(fresh.model).not.toBeNull();
    expect(cache.bytes).toBe(100 * MIB);                                  // same key: shared, not duplicated
  });

  it("W2-A3: the budget is 12.5 % of the available memory clamped to 512 MiB to 2 GiB, with fallbacks", async () => {
    expect(resolveBudget({ availableBytes: 8 * 1024 * MIB })).toBe(1024 * MIB);
    expect(resolveBudget({ availableBytes: 64 * 1024 * MIB })).toBe(2048 * MIB);
    expect(resolveBudget({ availableBytes: 2 * 1024 * MIB })).toBe(512 * MIB);
    expect(resolveBudget({ deviceMemoryGiB: 16 })).toBe(2048 * MIB);
    expect(resolveBudget({ availableBytes: null, deviceMemoryGiB: 8 })).toBe(1024 * MIB);
    expect(resolveBudget({})).toBe(BUDGET.fallback);
    const answer = (body: unknown, ok = true) => (async () => ({ ok, json: async () => body })) as unknown as typeof fetch;
    expect(await loadBudget(answer({ totalBytes: 16e9, availableBytes: 8 * 1024 * MIB }), "/api/v1/system/memory")).toBe(1024 * MIB);
    expect(await loadBudget(answer({ totalBytes: null, availableBytes: null }), "/x", 16)).toBe(2048 * MIB);
    expect(await loadBudget(answer({}, false), "/x")).toBe(BUDGET.fallback);
    expect(await loadBudget((async () => { throw new Error("offline"); }) as unknown as typeof fetch, "/x", 4)).toBe(512 * MIB);
  });

  it("W2-A3: one process-wide cache follows the current budget", () => {
    const before = currentBudget();
    try {
      setCurrentBudget(640 * MIB);
      expect(currentBudget()).toBe(640 * MIB);
      expect(sharedCache().budget).toBe(640 * MIB);
      const handle: ModelHandle = sharedCache().add("process-wide", fake(MIB));
      expect(handle.model).not.toBeNull();
      sharedCache().release(handle);
    } finally {
      setCurrentBudget(before);
    }
  });
});
