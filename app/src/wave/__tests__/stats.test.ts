import { describe, expect, it } from "vitest";
import {
  WAVE_BUDGETS, WAVE_STATS_ATTRIBUTE, WAVE_STATS_KEYS, WAVE_STATS_MAX_HZ, createStatsPublisher, emptyWaveStats, expectedModelBytes,
  parseWaveStats, probeBound, serializeWaveStats, type StatsClock,
} from "../render/contract";

// Node built-ins have no types in this app's tsconfig (see ui/ui.tokens.test.ts); the test itself runs in Node.
// @ts-ignore
const { readFileSync, readdirSync, statSync } = await import("node:fs");
// @ts-ignore
const { join } = await import("node:path");
// @ts-ignore
const { fileURLToPath } = await import("node:url");

const waveDir = fileURLToPath(new URL("../", import.meta.url)) as string;
const e2eStats = fileURLToPath(new URL("../../../e2e/fixtures/wave/stats.ts", import.meta.url)) as string;

/** A manual clock: timers fire when `advance` passes them. */
function fakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  const clock: StatsClock = {
    now: () => now,
    setTimeout: (run, ms) => { const id = nextId++; timers.set(id, { at: now + ms, run }); return id; },
    clearTimeout: (handle) => { timers.delete(handle as number); },
  };
  return {
    clock,
    now: () => now,
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].run();
      }
      now = end;
    },
  };
}

function host(now: () => number) {
  const writes: { at: number; value: string }[] = [];
  const attributes = new Map<string, string>();
  return {
    writes, attributes,
    setAttribute(name: string, value: string) { attributes.set(name, value); writes.push({ at: now(), value }); },
  };
}

describe("W0-A6 data-wave-stats (PRF-04 harness)", () => {
  it("W0-A6: the stats carry frames, lastDrawMs, rowsDrawn, columnsQueried, probes, labels, changes, modelBytes, loadMs and inflightBytes", () => {
    expect([...WAVE_STATS_KEYS]).toEqual([
      "frames", "lastDrawMs", "rowsDrawn", "columnsQueried", "probes", "labels", "changes", "modelBytes", "loadMs", "inflightBytes",
    ]);
    expect(WAVE_STATS_ATTRIBUTE).toBe("data-wave-stats");
    const fake = fakeClock();
    const target = host(fake.now);
    const publisher = createStatsPublisher(target, fake.clock);
    for (const [index, key] of WAVE_STATS_KEYS.entries()) publisher.set(key, index + 0.5);
    publisher.flush();
    const text = target.attributes.get(WAVE_STATS_ATTRIBUTE)!;
    expect(Object.keys(JSON.parse(text))).toEqual([...WAVE_STATS_KEYS]);
    const parsed = parseWaveStats(text)!;
    expect(parsed.frames).toBe(0.5);
    expect(parsed.inflightBytes).toBe(9.5);
    expect(serializeWaveStats(parsed)).toBe(text);
  });

  it("W0-A6: updates are written at most four times a second and the last value always arrives", () => {
    expect(WAVE_STATS_MAX_HZ).toBe(4);
    const fake = fakeClock();
    const target = host(fake.now);
    const publisher = createStatsPublisher(target, fake.clock);
    for (let step = 0; step < 200; step++) { publisher.add("frames"); fake.advance(5); }   // 1,000 ms of busy drawing
    expect(target.writes.filter((write) => write.at < 1000).length).toBeLessThanOrEqual(4);
    expect(target.writes.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < target.writes.length; i++) expect(target.writes[i]!.at - target.writes[i - 1]!.at).toBeGreaterThanOrEqual(250);
    fake.advance(300);
    expect(parseWaveStats(target.attributes.get(WAVE_STATS_ATTRIBUTE))!.frames).toBe(200);
    const before = target.writes.length;
    fake.advance(2000);
    expect(target.writes.length, "an idle viewer writes nothing").toBe(before);
  });

  it("W0-A6: dispose cancels a pending write", () => {
    const fake = fakeClock();
    const target = host(fake.now);
    const publisher = createStatsPublisher(target, fake.clock);
    publisher.add("frames");
    publisher.add("frames");
    expect(target.writes).toHaveLength(1);
    publisher.dispose();
    fake.advance(1000);
    expect(target.writes).toHaveLength(1);
  });

  it("W0-A6: the reader accepts exactly the keys with finite numbers and nothing else", () => {
    const good = serializeWaveStats(emptyWaveStats());
    expect(parseWaveStats(good)).toEqual(emptyWaveStats());
    expect(parseWaveStats(null)).toBeNull();
    expect(parseWaveStats("")).toBeNull();
    expect(parseWaveStats("not json")).toBeNull();
    expect(parseWaveStats("[]")).toBeNull();
    const withExtra = { ...JSON.parse(good), extra: 1 };
    expect(parseWaveStats(JSON.stringify(withExtra))).toBeNull();
    const missing = JSON.parse(good);
    delete missing.probes;
    expect(parseWaveStats(JSON.stringify(missing))).toBeNull();
    expect(parseWaveStats(JSON.stringify({ ...JSON.parse(good), frames: "3" }))).toBeNull();
    expect(parseWaveStats(`{${WAVE_STATS_KEYS.map((key) => `"${key}": ${key === "loadMs" ? "1e999" : 0}`).join(",")}}`)).toBeNull();
    expect(parseWaveStats("x".repeat(5000))).toBeNull();
    const stats = emptyWaveStats();
    stats.lastDrawMs = Number.NaN;
    expect(parseWaveStats(serializeWaveStats(stats))!.lastDrawMs).toBe(0);
  });

  it("W0-A6: the stats attribute is the only channel: nothing under app/src/wave touches window, and the e2e reader reads only the attribute", () => {
    const production: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir) as string[]) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) { if (name !== "__tests__" && name !== "__fixtures__") walk(full); }
        else if (/\.(ts|tsx)$/.test(name) && !/\.test\.[jt]sx?$/.test(name)) production.push(full);
      }
    };
    walk(waveDir);
    expect(production.length).toBeGreaterThan(3);
    for (const file of production) {
      const code = (readFileSync(file, "utf8") as string).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
      expect(code, `${file}: no global channel`).not.toMatch(/\b(?:window|globalThis|self)\s*(?:\.\s*__\w+|\[\s*["']__)/);
      expect(code, `${file}: nothing assigned to window`).not.toMatch(/\bwindow\s*\.\s*\w+\s*=[^=]/);
      expect(code, `${file}: no stats channel besides the attribute`).not.toMatch(/\b(?:waveStats|__wave|WAVE_STATS)\b\s*=\s*[^=]/);
    }
    const reader = readFileSync(e2eStats, "utf8") as string;
    expect(reader).toContain("WAVE_STATS_ATTRIBUTE");
    expect(reader).toContain("parseWaveStats");
    expect(reader).not.toMatch(/\.evaluate\(|window\./);
  });

  it("W0-A6: the budget counters that gate in npm test are the spec's figures", () => {
    expect(WAVE_BUDGETS.maxDomElements).toBe(600);
    expect(WAVE_BUDGETS.maxLabelsPerFrame).toBe(1500);
    expect(WAVE_BUDGETS.creditWindowBytes).toBe(8 * 1024 * 1024);
    expect(WAVE_BUDGETS.cancelMs).toBe(100);
    expect(probeBound(1_000_000)).toBe(42);
    expect(probeBound(1)).toBe(4);
    expect(probeBound(10_000_000)).toBe(2 * 24 + 2);
    // B6 on a dense scalar file: 4 B per change plus 1 B payload plus 8 B per timestamp.
    expect(expectedModelBytes({ changes: 1000, payloadBytes: 1000, timestamps: 100 })).toBe(4000 + 1000 + 800);
  });
});
