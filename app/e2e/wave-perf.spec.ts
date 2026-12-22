// W8-A3 (docs/WAVEFORM_V2.md 6.2, 6.3 items 3 and 4): B9, B9b and B10 in the real app. The counters gate (probes per pixel
// column, labels per frame, elements of the document); the frame and draw times are recorded as annotations for
// scripts/wave/perf.mjs, which also runs this file in the installed Edge. The other browser budgets are in their milestones'
// specs. The traces are SYNTHETIC, generated into the project and removed afterwards.
import { expect, test, type Page } from "@playwright/test";
import { createProject, openRun, recordRun } from "./wave-support";

test.describe.configure({ mode: "serial" });

const ids = "abcdefghijklmnopqrstuvwxyzABCD".split("");
/** scripts/wave/perf.mjs sets this to run B9 at the budget's own size (1 M changes a row); the suite uses a tenth. */
const full = !!process.env.SB_WAVE_PERF_FULL;
const scalarSteps = full ? 1_000_000 : 100_000;

/** 30 scalar rows that all toggle (B9), or 30 buses of 64 bits with 10,000 distinct values each (B9b). */
function trace(bus: boolean): string {
  const steps = bus ? 10_000 : scalarSteps;
  const declare = ids.map((id, i) => (bus ? `$var wire 64 ${id} bus${String(i).padStart(2, "0")} [63:0] $end` : `$var wire 1 ${id} s${String(i).padStart(2, "0")} $end`));
  const parts = [`$timescale 1ns $end\n$scope module top $end\n${declare.join("\n")}\n$upscope $end\n$enddefinitions $end\n`];
  for (let t = 0; t <= steps; t++) {
    let chunk = `#${t * 10}\n`;
    for (let i = 0; i < ids.length; i++) chunk += bus ? `b${(BigInt(t * 31 + i + 1) * 0x9e3779b97f4a7c15n % (1n << 64n)).toString(2)} ${ids[i]}\n` : `${t % 2}${ids[i]}\n`;
    parts.push(chunk);
  }
  return parts.join("");
}

type Stats = Record<string, number>;
const stats = async (page: Page): Promise<Stats> => JSON.parse((await page.locator("[data-wave-stats]:visible").first().getAttribute("data-wave-stats")) ?? "{}") as Stats;
const percentile = (values: number[], at: number) => { const sorted = [...values].sort((a, b) => a - b); return Math.round((sorted[Math.min(sorted.length - 1, Math.ceil(at * sorted.length) - 1)] ?? 0) * 10) / 10; };

/** Pans, zooms and moves the cursor by key, and reads the draw statistics after each step with the frame intervals beside. */
async function frames(page: Page): Promise<{ draws: Stats[]; intervals: number[] }> {
  await page.evaluate(() => {
    const store = window as unknown as { sbFrames: number[]; sbRun: boolean };
    store.sbFrames = []; store.sbRun = true;
    let last = performance.now();
    const tick = (now: number) => { store.sbFrames.push(now - last); last = now; if (store.sbRun) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  await page.getByRole("slider", { name: "Cursor time" }).focus();
  const draws: Stats[] = [];
  for (const key of [..."++++++++".split(""), ...Array(12).fill("PageDown"), ...Array(12).fill("PageUp"), ...Array(20).fill("ArrowRight"), ..."--------".split("")]) {
    await page.keyboard.press(key);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    draws.push(await stats(page));
  }
  const intervals = await page.evaluate(() => { const store = window as unknown as { sbFrames: number[]; sbRun: boolean }; store.sbRun = false; return store.sbFrames; });
  return { draws, intervals };
}

for (const [budget, bus] of [["B9", false], ["B9b", true]] as const) {
  test(`W8-A3 ${budget}: 30 ${bus ? "bus rows with distinct values" : "rows"} pan, zoom and step within the frame counters; the times are recorded`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 1300 });
    const project = await createProject(page, `E2E Wave Perf ${budget}`);
    recordRun(project, { "wave.vcd": trace(bus) });
    await openRun(page, project);
    await expect.poll(async () => (await stats(page)).rowsDrawn, { timeout: 60_000 }).toBeGreaterThanOrEqual(24);
    const elements = await page.locator(".wave-doc:visible").evaluate((doc) => doc.querySelectorAll("*").length);
    expect(elements, "B10: elements of the default document").toBeLessThanOrEqual(600);
    const loaded = await stats(page);
    const { draws, intervals } = await frames(page);
    const drawn = draws.filter((draw) => draw.rowsDrawn! >= 24);
    expect(drawn.length).toBeGreaterThan(20);
    // B13 per column: at most 2 * ceil(log2 n) + 2 probes a row; B9b: at most 1,500 labels a frame.
    const bound = 2 * Math.ceil(Math.log2((bus ? 10_000 : scalarSteps) + 1)) + 2;
    expect(Math.max(...drawn.map((draw) => draw.probes! / Math.max(1, draw.columnsQueried!)))).toBeLessThanOrEqual(bound);
    if (bus) expect(Math.max(...drawn.map((draw) => draw.labels!))).toBeLessThanOrEqual(1_500);
    const values = {
      [`${budget}.rowsDrawn`]: loaded.rowsDrawn, [`${budget}.changes`]: loaded.changes, [`${budget}.loadMs`]: Math.round(loaded.loadMs ?? 0),
      [`${budget}.drawMedianMs`]: percentile(drawn.map((draw) => draw.lastDrawMs!), 0.5), [`${budget}.drawP95Ms`]: percentile(drawn.map((draw) => draw.lastDrawMs!), 0.95),
      [`${budget}.frameP95Ms`]: percentile(intervals, 0.95), "B10.elements": elements,
    };
    test.info().annotations.push({ type: "measured", description: `metrics ${JSON.stringify(values)}` });
    console.log(`${budget} ${JSON.stringify(values)}`);
  });
}
