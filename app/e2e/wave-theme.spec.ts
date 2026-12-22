// W3a-A6: the renderer in real Chromium (docs/WAVEFORM_V2.md 6.2 B9, B9b, B14; 7.4 wave-theme): both canvases redraw within 100 ms
// of a theme change (3x margin, one retry), one pixel check at deviceScaleFactor 1.25, forced colours use system colours, and the
// frame counters of a 30-row view. The viewer UI does not exist yet (W3b), so the page is a harness around render/* and view/*
// (e2e/wave-harness/render.ts) inside the app's own stylesheet, served under the production Content-Security-Policy. The final
// form of this file (the three themes and widths of the screenshots) is W8's; the measured values go in the annotations.
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { build } from "vite";
import { productionCsp, serveHarness } from "./wave-harness/harness";
import type { WaveRenderApi } from "./wave-harness/render";

test.describe.configure({ mode: "serial", retries: 1 });

const here = join(dirname(fileURLToPath(import.meta.url)), "wave-harness");
const port = Number(process.env.SB_E2E_PORT ?? 8799);
const service = `http://127.0.0.1:${port}`;
const profile = process.env.SB_E2E_PROFILE ? resolve(process.env.SB_E2E_PROFILE) : join(tmpdir(), "sb-wave-e2e");
const work = join(profile, "wave-theme");
const harnessDir = join(work, "render-harness");

test.beforeAll(async () => {
  test.setTimeout(180_000);
  mkdirSync(work, { recursive: true });
  await build({
    configFile: false, root: here, base: "./", logLevel: "silent",
    build: {
      outDir: harnessDir, emptyOutDir: true, target: "chrome105", assetsInlineLimit: 0, reportCompressedSize: false,
      rollupOptions: { input: join(here, "render.html") },
    },
  });
});

test.afterAll(() => {
  rmSync(harnessDir, { recursive: true, force: true });
});

type Api = WaveRenderApi;
declare global { interface Window { waveRender: Api } }

async function open(page: Page): Promise<void> {
  await serveHarness(page, service, harnessDir, productionCsp(service));
  await page.goto(`${service}/__wave/render.html`);
  await page.waitForFunction(() => Boolean(window.waveRender));
  await page.evaluate(() => window.waveRender.ready());
}

const same = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);

test("W3a-A6: both canvases redraw within 100 ms of a theme change (B14, 3x margin) in one frame, with the new --wave-* values on the pixels", async ({ page }) => {
  await open(page);
  const seen: string[] = [];
  for (const theme of ["light", "contrast", "dark", "light"]) {
    const result = await page.evaluate(async (name) => {
      const w = window.waveRender;
      const framesBefore = w.state().frames;
      const t0 = w.setTheme(name);
      const drawnAt = await w.drawnAfter(t0, name);
      const after = w.state();
      const scale = after.size!.scaleX;
      const bg = w.resolve(w.cssVar("--wave-bg"));
      const cursor = w.resolve(w.cssVar("--wave-cursor"));
      return {
        ms: drawnAt - t0, frames: after.frames - framesBefore, bg, cursor, paletteBg: after.palette!.bg,
        // An empty corner of the waveform canvas below the rows, and the cursor line (css x 40) on the overlay.
        waveCorner: w.pixels("wave", Math.floor(790 * scale), Math.floor(245 * scale), 1)[0]!,
        overlayCursor: w.pixels("overlay", Math.floor(40 * scale), Math.floor(150 * scale), 1)[0]!,
        theme: after.lastTheme,
      };
    }, theme);
    seen.push(`${theme} ${result.ms.toFixed(1)} ms`);
    expect(result.theme).toBe(theme);
    expect(result.frames, `${theme}: one coalesced frame`).toBe(1);
    expect(result.ms, `${theme}: redraw time`).toBeLessThan(100 * 3);
    expect(result.waveCorner, `${theme}: the waveform canvas holds the new --wave-bg`).toEqual(result.bg);
    expect(result.overlayCursor, `${theme}: the overlay holds the new --wave-cursor`).toEqual(result.cursor);
  }
  test.info().annotations.push({ type: "measured", description: `B14 theme change to redrawn canvases (budget 100 ms, gate 300 ms): ${seen.join(", ")}` });
});

test.describe("at deviceScaleFactor 1.25", () => {
  test.use({ deviceScaleFactor: 1.25 });

  test("W3a-A6: the backing store is 1.25 device pixels per css pixel and a one-pixel line is exactly one device pixel", async ({ page }) => {
    await open(page);
    const info = await page.evaluate(() => {
      const w = window.waveRender;
      const s = w.state();
      const scale = s.size!.scaleX;
      // The cursor is at css x 40 = device 50 at ratio 1.25: its line must be exactly pixel 50 of the overlay, a full row of it.
      const overlayRow = w.pixels("overlay", 44, Math.round(150 * scale), 12);
      // Grid lines: every run of non-background pixels on a row below the last row is one device pixel wide.
      const bg = w.resolve(w.cssVar("--wave-bg"));
      const grid = w.resolve(w.cssVar("--wave-grid"));
      const row = w.pixels("wave", 0, Math.round(235 * scale), s.canvas.width);
      return { dpr: s.dpr, canvas: s.canvas, overlay: s.overlayCanvas, scale, overlayRow, cursor: w.resolve(w.cssVar("--wave-cursor")), bg, grid, row };
    });
    expect(info.dpr).toBe(1.25);
    expect(info.canvas).toEqual({ width: 1000, height: 325 });
    expect(info.overlay).toEqual({ width: 1000, height: 325 });
    expect(info.scale).toBeCloseTo(1.25, 9);
    // Device pixels 44 to 55: only 50 is painted, in the cursor colour, fully opaque.
    info.overlayRow.forEach((pixel, i) => {
      if (44 + i === 50) expect(pixel, "device pixel 50").toEqual(info.cursor);
      else expect(pixel[3], `device pixel ${44 + i} is clear`).toBe(0);
    });
    const runs: number[] = [];
    let run = 0;
    for (const pixel of info.row) {
      if (!same(pixel, info.bg)) run++;
      else if (run > 0) { runs.push(run); run = 0; }
    }
    if (run > 0) runs.push(run);
    expect(runs.length, "there are grid lines on that row").toBeGreaterThanOrEqual(4);
    expect(runs.every((r) => r === 1), `grid lines are one device pixel wide: ${runs.join(",")}`).toBe(true);
    for (const pixel of info.row.filter((p) => !same(p, info.bg))) expect(pixel).toEqual(info.grid);
  });
});

test("W3a-A6: under forced-colors the palette resolves to system colours and the canvases paint them", async ({ page }) => {
  await open(page);
  const normal = await page.evaluate(() => window.waveRender.state().palette!);
  expect(normal.bg).not.toBe("Canvas");
  await page.emulateMedia({ forcedColors: "active" });
  // The media query changes, the theme observer invalidates, one frame draws with the system palette (state.forced is set after it).
  await page.waitForFunction(() => window.waveRender.state().forced === true);
  const result = await page.evaluate(() => {
    const w = window.waveRender;
    const s = w.state();
    const scale = s.size!.scaleX;
    const probe = document.createElement("div");
    probe.style.backgroundColor = "Canvas";
    document.body.appendChild(probe);
    const canvasColour = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return { forced: s.forced, palette: s.palette!, corner: w.pixels("wave", Math.floor(790 * scale), Math.floor(245 * scale), 1)[0]!, canvasColour, resolved: w.resolve("Canvas") };
  });
  expect(result.forced).toBe(true);
  for (const [key, value] of Object.entries(result.palette)) expect(value, `palette.${key} is a system colour`).toMatch(/^[A-Z][A-Za-z]+$/);
  expect(result.palette.bg).toBe("Canvas");
  expect(result.palette.text).toBe("CanvasText");
  expect(result.palette.x).toBe("Highlight");
  expect(result.corner).toEqual(result.resolved);
  expect(`rgb(${result.corner.slice(0, 3).join(", ")})`, "the browser's own Canvas colour").toBe(result.canvasColour);
  await page.emulateMedia({ forcedColors: "none" });
  await page.waitForFunction(() => window.waveRender.state().forced === false);
  expect(await page.evaluate(() => window.waveRender.state().palette!.bg)).toBe(normal.bg);
});

test("W3a-B9: 30 rows of 1 M changes at 2,000 px stay within the probe bound per column and the draw median budget (3x margin)", async ({ page }) => {
  test.setTimeout(240_000);
  await open(page);
  const r = await page.evaluate(() => window.waveRender.bench({ kind: "scalar", rows: 30, changes: 1_000_000, width: 2000, frames: 120, zoom: 3 }));
  test.info().annotations.push({
    type: "measured",
    description: `B9 30 scalar rows x 1 M changes, 2,000 px, ${r.frames} frames of pan and zoom: query and issue median ${(r.issueMedian as number).toFixed(2)} ms, p95 ${(r.issueP95 as number).toFixed(2)} ms, max ${(r.issueMax as number).toFixed(2)} ms; ` +
      `rAF cadence median ${(r.cadenceMedian as number).toFixed(1)} ms, p95 ${(r.cadenceP95 as number).toFixed(1)} ms, max ${(r.cadenceMax as number).toFixed(1)} ms; probes per column at most ${(r.maxProbesPerColumn as number).toFixed(1)}`,
  });
  expect(r.maxProbesPerColumn as number).toBeLessThanOrEqual(2 * Math.ceil(Math.log2(1_000_000)) + 2);
  expect(r.issueMedian as number, "draw median budget 8 ms, 3x margin").toBeLessThan(8 * 3);
});

test("W3a-B9b: 30 bus rows with distinct values draw at most 1,500 labels a frame and stay within the draw median budget (3x margin)", async ({ page }) => {
  test.setTimeout(240_000);
  await open(page);
  const r = await page.evaluate(() => window.waveRender.bench({ kind: "bus", rows: 30, changes: 120, width: 3000, frames: 120, fixed: 2 }));
  test.info().annotations.push({
    type: "measured",
    description: `B9b 30 bus rows, 3,000 px, ${r.frames} frames of panning: labels per frame at most ${r.maxLabels}; query and issue median ${(r.issueMedian as number).toFixed(2)} ms, p95 ${(r.issueP95 as number).toFixed(2)} ms, max ${(r.issueMax as number).toFixed(2)} ms; ` +
      `rAF cadence median ${(r.cadenceMedian as number).toFixed(1)} ms, p95 ${(r.cadenceP95 as number).toFixed(1)} ms, max ${(r.cadenceMax as number).toFixed(1)} ms`,
  });
  expect(r.maxLabels as number).toBeLessThanOrEqual(1500);
  expect(r.maxLabels as number).toBeGreaterThan(1000);
  expect(r.issueMedian as number, "16.7 ms frame budget, 3x margin").toBeLessThan(16.7 * 3);
});
