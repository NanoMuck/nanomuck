/** W6-A2 (docs/WAVEFORM_V2.md PER-01): precedence on open, Save and Revert, the 30 views and 2 MB, a full or broken storage. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WaveViewState } from "../model/types";
import { createViewPersistence, type ViewFileStore } from "../integration/persistence";
import { serializeView, viewFilePath, type DataIdentity } from "../state/persist";
import { MEMORY_MAX_BYTES, MEMORY_MAX_VIEWS, MEMORY_PREFIX, createViewMemory, viewHash, type StorageLike } from "../state/session";
import { S } from "../ui/strings";
import { EVERY_FIELD } from "./persist-fields";

const DATA: DataIdentity = { kind: "digital", timescale: "1ps", names: new Set(["a", "b"]) };
const view = (from: string, patch: Partial<WaveViewState> = {}): WaveViewState => ({
  format: EVERY_FIELD.format, version: 1, kind: "digital", key: "k", timescale: "1ps", fingerprint: "00000000", rows: [{ type: "signal", path: "a" }],
  viewport: { from, to: "100" }, cursors: { a: null, b: null, active: "a", snap: true }, markers: [], layout: { nameWidth: 160, valueWidth: 96 }, ...patch,
});

function fakeStorage(quota = Infinity) {
  const map = new Map<string, string>();
  let attempts = 0;
  const storage: StorageLike = {
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => map.get(k) ?? null,
    setItem(k, v) {
      attempts++;
      const used = [...map].reduce((n, [key, value]) => n + (key === k ? 0 : key.length + value.length), 0);
      if (used + k.length + v.length > quota) throw new DOMException("full", "QuotaExceededError");
      map.set(k, v);
    },
    removeItem: (k) => { map.delete(k); },
  };
  return { storage, map, attempts: () => attempts, keys: () => [...map.keys()].map((k) => k.slice(MEMORY_PREFIX.length + 2)).sort() };
}

function fakeFiles(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  let failure: string | null = null;
  const files: ViewFileStore = {
    read: async (path) => map.get(path) ?? null,
    write: async (path, text) => { if (failure) throw new Error(failure); map.set(path, text); },
  };
  return { files, map, fail: (reason: string | null) => { failure = reason; } };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("W6-A2 precedence on open", () => {
  const path = viewFilePath("k");

  it("W6-A2 takes the session memory, debounced 1 s, over an unchanged view file", async () => {
    const { storage } = fakeStorage(), disk = fakeFiles({ [path]: serializeView(view("1")) });
    const memory = createViewMemory(storage, "p");
    const first = createViewPersistence({ key: "k", files: disk.files, memory });
    expect(await first.open(DATA)).toMatchObject({ source: "file", chip: null });
    const snapshot = vi.fn(() => view("7"));
    first.changed(snapshot);
    first.changed(snapshot);
    vi.advanceTimersByTime(999);
    expect(snapshot).not.toHaveBeenCalled();
    expect(memory.read("k")).toBeNull();
    vi.advanceTimersByTime(1);
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(first.dirty()).toBe(true);
    expect(memory.read("k")).toMatchObject({ base: viewHash(serializeView(view("1"))) });
    const again = createViewPersistence({ key: "k", files: disk.files, memory });
    expect(await again.open(DATA)).toMatchObject({ source: "memory", chip: null, state: { viewport: { from: "7" } } });
    expect(disk.map.get(path)).toBe(serializeView(view("1")));
  });

  it("W6-A2 a changed view file wins over session memory and says 'Saved view updated'", async () => {
    const { storage } = fakeStorage(), disk = fakeFiles({ [path]: serializeView(view("1")) });
    const memory = createViewMemory(storage, "p");
    memory.write("k", { state: view("7"), base: viewHash(serializeView(view("1"))) });
    disk.map.set(path, serializeView(view("33")));
    const chosen = await createViewPersistence({ key: "k", files: disk.files, memory }).open(DATA);
    expect(chosen).toMatchObject({ source: "file", chip: "updated", state: { viewport: { from: "33" } } });
    expect(S.view[chosen.chip!]).toBe("Saved view updated");
    // A teammate's first view file also wins over a memory that started without one.
    memory.write("k", { state: view("7"), base: null });
    expect(await createViewPersistence({ key: "k", files: disk.files, memory }).open(DATA)).toMatchObject({ source: "file", chip: "updated" });
  });

  it("W6-A2 a view for other data is not applied and says so; a broken file is never overwritten", async () => {
    const { storage } = fakeStorage(), memory = createViewMemory(storage, "p");
    const other = serializeView(view("1", { timescale: "1ns" }));
    const disk = fakeFiles({ [path]: other });
    const chosen = await createViewPersistence({ key: "k", files: disk.files, memory }).open(DATA);
    expect(chosen).toMatchObject({ source: "default", state: null, chip: "mismatch" });
    expect(S.view[chosen.chip!]).toBe("Saved view does not match this file");
    const half = serializeView(view("1", { rows: ["a", "x", "y"].map((p) => ({ type: "signal" as const, path: p })) }));
    disk.map.set(path, half);
    expect(await createViewPersistence({ key: "k", files: disk.files, memory }).open(DATA)).toMatchObject({ chip: "mismatch" });
    disk.map.set(path, serializeView(view("1", { rows: ["a", "x"].map((p) => ({ type: "signal" as const, path: p })) })));
    expect(await createViewPersistence({ key: "k", files: disk.files, memory }).open(DATA)).toMatchObject({ source: "file", chip: null, missing: ["x"] });
    disk.map.set(path, "{ not json");
    const session = createViewPersistence({ key: "k", files: disk.files, memory });
    const broken = await session.open(DATA);
    expect(broken).toMatchObject({ source: "default", chip: "rejected" });
    expect(S.view[broken.chip!]).toBe("Saved view not applied");
    session.changed(() => view("9"));
    session.flush();
    expect(disk.map.get(path)).toBe("{ not json");
  });

  it("W6-A2 Save writes the file and clears the memory; a failure keeps both and says why", async () => {
    const { storage, map } = fakeStorage(), disk = fakeFiles();
    const dirty: boolean[] = [];
    const session = createViewPersistence({ key: "k", files: disk.files, memory: createViewMemory(storage, "p"), onDirty: (d) => dirty.push(d) });
    expect(await session.open(DATA)).toMatchObject({ source: "default" });
    session.baseline(view("0"));
    session.changed(() => view("5"));
    session.flush();
    expect(map.size).toBe(1);
    disk.fail("The folder is read-only.");
    expect(await session.save(view("5"))).toEqual({ ok: false, message: "Could not save the view. The folder is read-only. The file was not changed." });
    expect([map.size, disk.map.size, session.dirty()]).toEqual([1, 0, true]);
    disk.fail(null);
    session.changed(() => view("6"));
    expect(await session.save(view("5"))).toEqual({ ok: true });
    vi.advanceTimersByTime(2000);
    expect([map.size, disk.map.get(path), session.dirty()]).toEqual([0, serializeView(view("5")), false]);
    expect(dirty).toEqual([true, false]);
    // Back to the saved state is clean again and leaves no memory.
    session.changed(() => view("8"));
    session.flush();
    session.changed(() => view("5"));
    session.flush();
    expect([map.size, session.dirty()]).toEqual([0, false]);
  });

  it("W6-A2 Revert clears the memory and reads the saved view again", async () => {
    const { storage, map } = fakeStorage(), disk = fakeFiles({ [path]: serializeView(view("1")) });
    const session = createViewPersistence({ key: "k", files: disk.files, memory: createViewMemory(storage, "p") });
    await session.open(DATA);
    session.changed(() => view("5"));
    session.flush();
    session.changed(() => view("6"));
    expect(await session.revert(DATA)).toMatchObject({ source: "file", state: { viewport: { from: "1" } } });
    vi.advanceTimersByTime(2000);
    expect([map.size, session.dirty()]).toEqual([0, false]);
  });

  it("W6-A2 forget drops a temporary override, and without a project nothing is written but the memory", async () => {
    const { storage, map } = fakeStorage();
    const session = createViewPersistence({ key: "k", memory: createViewMemory(storage, "p") });
    await session.open(DATA);
    session.changed(() => view("5"));
    session.forget();
    vi.advanceTimersByTime(2000);
    expect(map.size).toBe(0);
    expect(session.canSave).toBe(false);
    expect(await session.save(view("5"))).toMatchObject({ ok: false });
  });
});

describe("W6-A2 the limits of the session memory", () => {
  it("W6-A2 keeps at most 30 views, dropping the least recently used one", () => {
    const store = fakeStorage();
    const memory = createViewMemory(store.storage, "p", () => 1000);
    for (let i = 0; i < MEMORY_MAX_VIEWS; i++) memory.write(`v${String(i).padStart(2, "0")}`, { state: view(String(i)), base: null });
    expect(store.map.size).toBe(30);
    expect(memory.read("v00")).not.toBeNull(); // used again, so v01 is now the oldest
    memory.write("new", { state: view("1"), base: null });
    expect(store.map.size).toBe(30);
    expect(store.keys()).toContain("v00");
    expect(store.keys()).not.toContain("v01");
  });

  it("W6-A2 keeps at most 2 MB in total and ignores keys that are not its own", () => {
    const store = fakeStorage();
    store.map.set("unrelated", "x".repeat(MEMORY_MAX_BYTES));
    const memory = createViewMemory(store.storage, "p");
    const big = view("1", { markers: Array.from({ length: 200 }, () => ({ name: "n".repeat(500), time: "1" })) }); // about 100 KB each
    for (let i = 0; i < 29; i++) expect(memory.write(`b${i}`, { state: big, base: null })).toBe(true);
    const mine = [...store.map].filter(([k]) => k.startsWith(MEMORY_PREFIX)).reduce((n, [k, v]) => n + k.length + v.length, 0);
    expect(mine).toBeLessThanOrEqual(MEMORY_MAX_BYTES);
    expect(store.map.size).toBeLessThan(29);
    expect(store.keys()).toContain("b28");
    expect(store.map.has("unrelated")).toBe(true);
  });

  it("W6-A2 evicts the least recently used view on a quota error and retries once", () => {
    const entry = { state: view("1"), base: null };
    const probe = fakeStorage();
    createViewMemory(probe.storage, "p").write("v0", entry);
    const one = [...probe.map][0]!.join("").length;
    const store = fakeStorage(one * 3 + 20);
    const memory = createViewMemory(store.storage, "p");
    for (let i = 0; i < 3; i++) memory.write(`v${i}`, entry);
    const before = store.attempts();
    expect(memory.write("v3", entry)).toBe(true);
    expect(store.attempts() - before).toBe(2);
    expect(store.keys()).toEqual(["v1", "v2", "v3"]);
    // Still full after one eviction: it gives up after the second attempt.
    const tiny = fakeStorage(10);
    const none = createViewMemory(tiny.storage, "p");
    expect(none.write("v", entry)).toBe(false);
    expect(tiny.attempts()).toBe(1);
  });

  it("W6-A2 survives a storage that throws on every access, and one that is missing", () => {
    const boom = (): never => { throw new Error("denied"); };
    const broken: StorageLike = { get length(): number { return boom(); }, key: boom, getItem: boom, setItem: boom, removeItem: boom };
    for (const storage of [broken, null]) {
      const memory = createViewMemory(storage, "p");
      expect(memory.write("k", { state: view("1"), base: null })).toBe(false);
      expect(memory.read("k")).toBeNull();
      expect(() => memory.clear("k")).not.toThrow();
    }
    const damaged = fakeStorage();
    damaged.map.set(`${MEMORY_PREFIX}p:k`, "{damaged");
    expect(createViewMemory(damaged.storage, "p").read("k")).toBeNull();
    expect(damaged.map.size).toBe(0);
  });
});
