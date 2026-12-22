// W2-A7: the engine on generated large files, in real Chromium, against a real service (docs/WAVEFORM_V2.md 6.2, 7.4).
// The viewer does not exist yet, so the page is a harness around worker/engine.ts (e2e/wave-harness) served under the
// production Content-Security-Policy; the visible Limit states and the Choose signals dialog are the viewer's (W3b, W4) and
// get their own assertions there. Budgets gate with the 3x margin of 6.3 and one retry; the measured values go in the
// test annotations. Files are generated inside the private profile (SB_E2E_PROFILE) and removed afterwards.
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, expect, test, type Page } from "@playwright/test";
import { buildHarness, generate, listenHarness, productionCsp, rawUrl, serveHarness } from "./wave-harness/harness";
import type { RunResult } from "./wave-harness/main";

test.describe.configure({ mode: "serial", retries: 1 });

const port = Number(process.env.SB_E2E_PORT ?? 8799);
const service = `http://127.0.0.1:${port}`;
const profile = process.env.SB_E2E_PROFILE ? resolve(process.env.SB_E2E_PROFILE) : join(tmpdir(), "sb-wave-e2e");
const work = join(profile, "wave-limits");
const MIB = 1024 * 1024;
const harnessDir = join(work, "harness");
const sizes: Record<string, number> = {};

test.beforeAll(async () => {
  test.setTimeout(300_000);
  mkdirSync(work, { recursive: true });
  sizes.small = generate("dense-1m", join(work, "dense-1m.vcd"));
  sizes.large = generate("dense-10m", join(work, "dense-10m.vcd"));
  sizes.header = generate("header-200k", join(work, "header-200k.vcd"));
  await buildHarness(harnessDir);
});

test.afterAll(() => {
  for (const name of ["dense-1m.vcd", "dense-10m.vcd", "header-200k.vcd"]) rmSync(join(work, name), { force: true });
  rmSync(harnessDir, { recursive: true, force: true });
});

const url = (name: string) => rawUrl(service, work, name);

async function openHarness(page: Page, origin = service): Promise<void> {
  await serveHarness(page, origin, harnessDir, productionCsp(service));
  await page.goto(`${origin}/__wave/index.html`);
  await page.waitForFunction(() => Boolean((window as unknown as { waveHarness?: unknown }).waveHarness));
}

async function run(page: Page, spec: Record<string, unknown>): Promise<RunResult> {
  return page.evaluate((s) => (window as unknown as { waveHarness: { run(spec: unknown): Promise<unknown> } }).waveHarness.run(s), spec) as Promise<RunResult>;
}

const over50 = (tasks: number[]) => tasks.filter((duration) => duration > 50);

test("W2-A7: an 18 MB file shows its tree within 250 ms of the first byte (B2) and loads without a main-thread task over 50 ms (B7)", async ({ page }) => {
  await openHarness(page);
  const result = await run(page, { url: url("dense-1m.vcd"), options: {} });
  test.info().annotations.push({ type: "measured", description: `18 MB: header ${result.headerMs?.toFixed(0)} ms after the first byte, done ${result.doneMs?.toFixed(0)} ms, long tasks ${JSON.stringify(result.longTasks)}` });
  expect(result.error).toBeNull();
  expect(result.state).toBe("done");
  expect(result.headerMs).not.toBeNull();
  expect(result.headerMs!).toBeLessThan(250 * 3);
  expect(over50(result.longTasks)).toEqual([]);
  expect(result.doneMs!).toBeLessThan(1000 * 3);                       // B3: 1 M changes, model ready
  expect(result.changes!).toBeGreaterThan(900_000);
  expect(result.stats.maxInflightBytes).toBeLessThanOrEqual(8 * MIB);
  expect(result.stats.readsWhileSpent).toBe(0);
  expect(result.identity?.size).toBe(sizes.small);
  const progress = result.events.indexOf("progress");
  if (progress >= 0) expect(result.events.indexOf("header")).toBeLessThan(progress);
});

test("W2-A7: a 186 MB file shows its tree within 250 ms of the first byte (B2), with no long main-thread task (B7) and a bounded window", async ({ page }) => {
  await openHarness(page);
  const result = await run(page, { url: url("dense-10m.vcd"), options: {} });
  test.info().annotations.push({ type: "measured", description: `186 MB: header ${result.headerMs?.toFixed(0)} ms, done ${result.doneMs?.toFixed(0)} ms, long tasks ${JSON.stringify(result.longTasks)}, max in flight ${result.stats.maxInflightBytes}` });
  expect(result.error).toBeNull();
  expect(result.state).toBe("done");
  expect(result.headerMs!).toBeLessThan(250 * 3);
  expect(over50(result.longTasks)).toEqual([]);
  expect(result.doneMs!).toBeLessThan(3000 * 3);                       // B4: 10 M changes, model ready
  expect(result.changes!).toBeGreaterThan(9_000_000);
  expect(result.stats.maxInflightBytes).toBeLessThanOrEqual(8 * MIB);
  expect(result.stats.readsWhileSpent).toBe(0);
  expect(result.bytes).toBe(sizes.large);
  expect(result.modelBytes!).toBeGreaterThan(0);                       // B6 (bytes per change) is the unit test of W1a
});

test("W2-A7: a cancel with a full credit window stops within 100 ms (B8)", async ({ page }) => {
  await openHarness(page);
  const result = await run(page, { url: url("dense-10m.vcd"), options: {}, cancelAtInflight: 7 * MIB });
  test.info().annotations.push({ type: "measured", description: `cancel with ${result.stats.inflightBytes} bytes in flight (most ${result.stats.maxInflightBytes}): ${result.cancelMs?.toFixed(2)} ms` });
  expect(result.state).toBe("cancelled");
  expect(result.error?.code).toBe("cancelled");
  expect(result.stats.maxInflightBytes).toBeGreaterThanOrEqual(7 * MIB);          // the window really was full
  expect(result.cancelMs!).toBeLessThan(100);
});

test("W2-A7: a 200,000-signal header shows its tree and filters within budget with no long task (B20)", async ({ page }) => {
  await openHarness(page);
  const result = await run(page, { url: url("header-200k.vcd"), options: {}, filter: "sig_19999" });
  test.info().annotations.push({ type: "measured", description: `200,000 signals: header ${result.headerMs?.toFixed(0)} ms, filter ${result.filterMs?.toFixed(1)} ms (${result.filterHits} hits), long tasks ${JSON.stringify(result.longTasks)}` });
  expect(result.declared).toBe(200_000);
  expect(result.headerMs!).toBeLessThan(250 * 3);
  expect(result.filterMs!).toBeLessThan(250 * 3);
  expect(result.filterHits!).toBeGreaterThan(0);
  expect(over50(result.longTasks)).toEqual([]);
});

test("W2-A7: a tiny budget pauses with the model-budget limit; a chosen subset loads and Load more signals adds to it", async ({ page }) => {
  await openHarness(page);
  const flow = await page.evaluate(
    ([target]) => (window as unknown as { waveHarness: { subsetFlow(...args: unknown[]): Promise<Record<string, any>> } }).waveHarness.subsetFlow(target, 6 * 1024 * 1024, 3, 2),
    [url("dense-1m.vcd")],
  );
  test.info().annotations.push({ type: "measured", description: `limit after ${flow.limitMs.toFixed(0)} ms: ${JSON.stringify(flow.limit)}` });
  expect(flow.limit.reason).toBe("model-budget");
  expect(flow.limit.projected).toBeGreaterThan(flow.limit.budget);
  expect(flow.limit.budget).toBe(6 * 1024 * 1024);
  expect(flow.limitMs).toBeLessThan(2000);
  expect(flow.states.limited).toBe("cancelled");
  expect(flow.firstSubset).toBe(3);
  expect(flow.oneStores).toBe(3);
  expect(flow.oneStillWhole).toBe(true);
  expect(flow.twoSubset).toBe(5);
  expect(flow.twoStores).toBe(5);
  expect(flow.twoChanges).toBeGreaterThan(flow.oneChanges);
});

test("W2-A7: the engine runs under the production CSP from the Tauri origin, and a cross-origin Range request is answered", async () => {
  // Its own browser: the host rule that makes `tauri.localhost` reach the harness server is a launch argument.
  const harnessPort = port + 2;
  let server;
  try {
    server = await listenHarness(harnessDir, productionCsp(service), harnessPort);
  } catch {
    test.skip(true, `port ${harnessPort} is busy: the cross-origin run needs a second port next to the service`);
    return;
  }
  const browser = await chromium.launch({ args: [`--host-resolver-rules=MAP tauri.localhost 127.0.0.1:${harnessPort}`] });
  try {
    const page = await browser.newPage();
    await page.goto("http://tauri.localhost/__wave/index.html");
    await page.waitForFunction(() => Boolean((window as unknown as { waveHarness?: unknown }).waveHarness));
    const result = await run(page, { url: url("dense-1m.vcd"), options: {} });
    expect(result.error).toBeNull();
    expect(result.state).toBe("done");
    expect(result.identity?.size).toBe(sizes.small);                                 // Content-Length is readable cross-origin
    expect(result.identity?.lastModified).not.toBeNull();                            // and so is Last-Modified (ETag is not exposed)
    const probe = await page.evaluate(
      ([target]) => (window as unknown as { waveHarness: { rangeProbe(url: string): Promise<Record<string, unknown>> } }).waveHarness.rangeProbe(target!),
      [url("dense-1m.vcd")],
    );
    test.info().annotations.push({ type: "measured", description: `cross-origin Range from tauri.localhost: ${JSON.stringify(probe)}; identity ${JSON.stringify(result.identity)}` });
    expect(probe.ok).toBe(true);
    expect(probe.status).toBe(206);
    expect(probe.bytes).toBe(10);
  } finally {
    await browser.close();
    server.close();
  }
});
