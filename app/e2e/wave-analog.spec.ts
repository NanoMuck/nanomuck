// W5a-A6 (AXS-10, B11; docs/WAVEFORM_V2.md 3.2, 6.2): the analog document on a generated 1 M x 6 CSV in real Chromium, read by
// URL from a real service. The app shell still hands the analog viewer the text of a file (OutputViewer is W6's), so the page is
// a small harness around ui/analog (e2e/wave-analog-harness) served under the production Content-Security-Policy. Timings gate
// with the 3x margin of 6.3 and one retry; the measured values go in the test annotations. The file is generated inside the
// private profile (SB_E2E_PROFILE) and removed afterwards.
import { closeSync, copyFileSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Download, type Locator, type Page } from "@playwright/test";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { productionCsp, rawUrl, serveHarness } from "./wave-harness/harness";

test.describe.configure({ mode: "serial", retries: 1 });

const port = Number(process.env.SB_E2E_PORT ?? 8799);
const service = `http://127.0.0.1:${port}`;
const profile = process.env.SB_E2E_PROFILE ? resolve(process.env.SB_E2E_PROFILE) : join(tmpdir(), "sb-wave-e2e");
const work = join(profile, "wave-analog");
const harnessDir = join(work, "harness");
const file = join(work, "analog-1m.csv");
const sana = join(work, "s-ana");
const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "wave", "analog");
const CORNERS = ["pvt/tt-27C-1.8V.csv", "pvt/ss-125C-1.6V.csv", "pvt/ff--40C-1.95V.csv"];
const RECORDED = ["rlc-step.csv", "pwm-rc.csv", "rc-ac.csv", "two-pole/ac.csv", "two-pole/phase.csv"];
const ROWS = 1_000_000;
const SPIKE = 612_345;
const GUTTER = 72;

/** Six sines of amplitude 1 on one time axis; one sample of the first is 1000 times the amplitude. */
function generate(path: string): void {
  const out = openSync(path, "w");
  let chunk = "time,v(a),v(b),v(c),v(d),v(e),v(f)\n";
  for (let i = 0; i < ROWS; i++) {
    const t = i * 1e-9;
    let row = `${t.toExponential(9)}`;
    for (let c = 0; c < 6; c++) row += `,${i === SPIKE && c === 0 ? 1000 : Math.sin(i / (997 * (c + 1)) + c).toFixed(6)}`;
    chunk += `${row}\n`;
    if (chunk.length > 1 << 22) { writeSync(out, chunk); chunk = ""; }
  }
  writeSync(out, chunk);
  closeSync(out);
}

test.beforeAll(async () => {
  test.setTimeout(300_000);
  mkdirSync(work, { recursive: true });
  generate(file);
  for (const name of [...CORNERS, ...RECORDED]) {                  // the corner files go into the project's pvt/ folder
    mkdirSync(dirname(join(sana, name)), { recursive: true });
    copyFileSync(join(fixtures, name.replace(/^pvt\//, "")), join(sana, name));
  }
  await build({
    configFile: false, root: join(dirname(fileURLToPath(import.meta.url)), "wave-analog-harness"), base: "./", logLevel: "silent",
    plugins: [react()], define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: { outDir: harnessDir, emptyOutDir: true, target: "chrome105", assetsInlineLimit: 0, reportCompressedSize: false },
  });
});

test.afterAll(() => {
  rmSync(file, { force: true });
  rmSync(harnessDir, { recursive: true, force: true });
  rmSync(sana, { recursive: true, force: true });
});

type Stats = Record<string, number>;
const stats = async (page: Page): Promise<Stats> => JSON.parse((await page.locator(".wave-analog").getAttribute("data-wave-stats")) ?? "{}") as Stats;

/** The rows (from the top of the lane area) where a column of the plot canvas has pixels of the first trace colour. */
const traceRows = (page: Page, x: number): Promise<number[]> => page.evaluate((column) => {
  const canvas = document.querySelector<HTMLCanvasElement>('.wave-plot canvas[role="img"]')!;
  const ratio = canvas.width / canvas.getBoundingClientRect().width;
  const probe = document.createElement("canvas").getContext("2d")!;
  probe.fillStyle = getComputedStyle(document.querySelector(".wave-root")!).getPropertyValue("--wave-trace-1").trim();
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b] = probe.getImageData(0, 0, 1, 1).data;
  const found: number[] = [];
  const pixels = canvas.getContext("2d")!.getImageData(Math.round((column - 2) * ratio), 0, Math.ceil(5 * ratio), canvas.height);
  for (let y = 0; y < pixels.height; y++) for (let i = 0; i < pixels.width; i++) {
    const at = 4 * (y * pixels.width + i);
    if (Math.abs(pixels.data[at]! - r!) + Math.abs(pixels.data[at + 1]! - g!) + Math.abs(pixels.data[at + 2]! - b!) < 90) { found.push(y / ratio - 28); break; }
  }
  return found;
}, x);

test("W5a-A6: a 1 M x 6 file keeps a one-sample spike visible zoomed out; first paint within 1.0 s and interaction within one frame (B11)", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await serveHarness(page, service, harnessDir, productionCsp(service));
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const started = Date.now();
  await page.goto(`${service}/__wave/index.html?src=${encodeURIComponent(rawUrl(service, work, "analog-1m.csv"))}`);
  await expect.poll(async () => (await stats(page).catch(() => ({} as Stats))).changes ?? 0, { timeout: 90_000, intervals: [50] }).toBe(ROWS);
  const wall = Date.now() - started;
  const first = await stats(page);
  expect(errors).toEqual([]);
  await expect(page.locator(".wave-status")).toHaveText("6 of 6 traces shown");

  // The spike: its column reaches the top of the lane, columns away from it stay in the flat part near the bottom.
  const box = (await page.locator('.wave-plot canvas[role="img"]').boundingBox())!;
  const from = -0.02 * (ROWS - 1), to = 1.02 * (ROWS - 1);
  const column = GUTTER + ((SPIKE - from) / (to - from)) * (box.width - GUTTER);
  const lane = box.height - 28;
  await expect.poll(async () => Math.min(...(await traceRows(page, column)), lane)).toBeLessThan(lane * 0.15);
  expect(Math.min(...(await traceRows(page, column - 120)), lane)).toBeGreaterThan(lane * 0.85);

  // Interaction: every kind of view change, each timed by the frame it causes.
  const times: Record<string, number[]> = {};
  const timed = async (kind: string, act: () => Promise<void>) => {
    const before = (await stats(page)).frames!;
    await act();
    await expect.poll(async () => (await stats(page)).frames!, { timeout: 10_000, intervals: [60] }).toBeGreaterThan(before);
    await page.waitForTimeout(300);                       // the stats are published at most four times a second
    (times[kind] ??= []).push((await stats(page)).lastDrawMs!);
  };
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 5; i++) await timed("ctrl+wheel", async () => { await page.keyboard.down("Control"); await page.mouse.wheel(0, i < 3 ? -100 : 100); await page.keyboard.up("Control"); });
  for (let i = 0; i < 5; i++) await timed("pan drag", async () => {
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 - 60, box.y + box.height / 2, { steps: 3 });
    await page.mouse.up();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  });
  await page.getByRole("slider", { name: "Cursor time" }).focus();
  for (const key of ["f", "+", "+", "+", "+", "+", "-", "f"]) await timed("keys", () => page.keyboard.press(key));
  for (let i = 0; i < 4; i++) await timed("cursor", () => page.mouse.click(box.x + 200 + 90 * i, box.y + 120));
  const all = Object.values(times).flat().sort((a, b) => a - b);
  const p95 = all[Math.min(all.length - 1, Math.floor(all.length * 0.95))]!;
  const summary = Object.fromEntries(Object.entries(times).map(([kind, list]) => [kind, Math.max(...list)]));
  const measured = `${(statSync(file).size / 2 ** 20).toFixed(0)} MiB: parse ${first.loadMs} ms, first frame ${first.lastDrawMs} ms, navigation to painted ${wall} ms; draw p95 ${p95} ms, worst by kind ${JSON.stringify(summary)}`;
  test.info().annotations.push({ type: "measured", description: measured });
  console.log(`B11 ${measured}`);
  expect(first.loadMs! + first.lastDrawMs!).toBeLessThan(1000 * 3);
  expect(p95).toBeLessThan(16.7 * 3);
  expect(errors).toEqual([]);
});

// W5b-A5 (S-ANA steps 1 to 5; AXS-09, MEA-01 to MEA-06, MTH-01, MTH-02; docs/WAVEFORM_V2.md 2.3, 3.2): the recorded runs (the
// analytic stand-ins of app/e2e/fixtures/wave/analog, which the manifest labels as such) and the three corner files, read by
// URL from a real service, with the pointer and by keyboard only. The runs offered to "Overlay run..." are what a host passes.

/** The harness page on one project file, with its phase.csv and the runs offered to the overlay. */
function pageOf(name: string, extra: { phase?: string; runs?: readonly string[] } = {}): string {
  const query = new URLSearchParams({ src: rawUrl(service, sana, name), name });
  if (extra.phase) query.set("phase", rawUrl(service, sana, extra.phase));
  for (const run of extra.runs ?? []) query.append("run", `${run}|${rawUrl(service, sana, run)}`);
  return `${service}/__wave/index.html?${query.toString()}`;
}

async function openAnalog(page: Page, url: string, shown: string): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await serveHarness(page, service, harnessDir, productionCsp(service));
  await page.goto(url);
  await expect(page.locator(".wave-status")).toHaveText(shown, { timeout: 30_000 });
  return errors;
}

const legendRow = (page: Page, trace: string) => page.locator(`.wave-legend-row[data-trace="${trace}"]`);
const selectTrace = (page: Page, trace: string) => legendRow(page, trace).locator(".wave-legend-name").click();
const reading = (page: Page, id: string) => page.locator(`.wave-measure [data-reading="${id}"]`);
const runsBar = (page: Page) => page.getByRole("group", { name: "Overlaid runs" });
const lanes = (page: Page) => expect.poll(async () => (await stats(page)).rowsDrawn);
const text = async (download: Download): Promise<string> => readFileSync(await download.path(), "utf8");
async function downloadOf(page: Page, act: () => Promise<void>): Promise<Download> {
  const waiting = page.waitForEvent("download");
  await act();
  return waiting;
}
/** One entry of the `...` menu, and one of the Measure button. */
const MORE = '[data-tool="more"]', MEASURE = '[data-testid="wave-measure"]';
async function menu(page: Page, name: RegExp, button = MORE): Promise<void> {
  await page.locator(button).click();
  await page.getByRole("menuitem", { name }).click();
}

test("W5b-A5 S-ANA steps 1 to 3 and 5 on three corner files: lanes by unit, the legend readout, two cursors, overlay and measure across runs", async ({ page }) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: service });
  const errors = await openAnalog(page, pageOf(CORNERS[0]!, { runs: CORNERS }), "8 of 32 traces shown");

  // Step 1: a volt lane and an ampere lane; the pins are on, the internal nets stay off but listed.
  await lanes(page).toBe(2);
  await expect(page.locator(".wave-legend-row")).toHaveCount(32);
  await expect(page.getByRole("checkbox", { name: "Show v(PWM)", exact: true })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Show v(xchip.VDPWR.t4760)", exact: true })).not.toBeChecked();

  // Step 2: the legend is the readout, with the unit of each trace and its value at the cursor.
  const box = (await page.locator('.wave-plot canvas[role="img"]').boundingBox())!;
  const at = (fraction: number) => ({ x: box.x + GUTTER + fraction * (box.width - GUTTER), y: box.y + 60 });
  await page.mouse.click(at(0.3).x, at(0.3).y);
  await expect(legendRow(page, "v(PWM)").locator(".wave-legend-unit")).toHaveText("V");
  await expect(legendRow(page, "i(VDD)").locator(".wave-legend-unit")).toHaveText("A");
  await expect(legendRow(page, "i(VDD)").locator(".wave-legend-values")).toContainText(/A -?[\d.]+ [mµ]A/);
  await expect(legendRow(page, "v(FILTER)").locator(".wave-legend-values")).toContainText(/A [\d.]+ m?V/);

  // Step 3: the second cursor gives the differences and the slope; the window statistics sit beside.
  await selectTrace(page, "v(FILTER)");
  await page.keyboard.down("Shift");
  await page.mouse.click(at(0.7).x, at(0.7).y);
  await page.keyboard.up("Shift");
  const readout = page.locator(".wave-readout");
  await expect(readout).toContainText(/Δx [\d.]+ µs/);
  await expect(readout).toContainText(/1\/Δx [\d.]+ [kM]Hz/);
  await expect(readout).toContainText(/slope -?[\d.]+ \S*V\/s \(v\(FILTER\)\)/);
  await menu(page, /^Window statistics/, MEASURE);
  const statistics = page.getByRole("table", { name: "Window statistics" });
  for (const heading of ["Minimum", "Maximum", "Peak to peak", "Mean", "RMS"]) await expect(statistics.getByRole("columnheader", { name: heading, exact: true })).toBeVisible();
  await expect(statistics.locator('tr[data-trace="v(FILTER)"]')).toContainText(/\d [munpµ]V·s/);   // the integral, with a prefix
  await expect(page.locator("section.wave-measure[data-kind]")).toContainText(/Span: cursor A .* to cursor B /);

  // Step 5: the other corners. Colour keeps the trace while two or more are shown and the run otherwise.
  await menu(page, /^Overlay run/);
  const picker = page.getByRole("dialog", { name: "Overlay run" });
  await expect(picker.getByRole("checkbox")).toHaveCount(2);          // the open file is not offered to itself
  await picker.getByRole("button", { name: "All", exact: true }).click();
  await picker.getByRole("button", { name: "Overlay", exact: true }).click();
  await expect(picker).toHaveCount(0);
  await expect(runsBar(page).locator("[data-run]")).toHaveCount(3);
  await expect(runsBar(page).locator('[data-run][data-status="ready"]')).toHaveCount(2);
  const colourBy = runsBar(page).locator("select");
  await expect(colourBy.locator("option:checked")).toHaveText("Automatic: trace");
  const atCursor = page.getByRole("table", { name: /^Runs at cursor A/ });
  await expect(atCursor.locator("tbody tr")).toHaveCount(4);         // the reference, two runs and the spread
  await expect(atCursor.locator('tr[data-run="spread"]')).toContainText(/[\d.]+ \S*V/);
  for (const name of ["v(CLK)", "v(RST)", "v(PWM)", "v(PADOUT)", "i(VDD)", "v(VOUT)", "v(PADMON)"]) await page.getByRole("checkbox", { name: `Show ${name}`, exact: true }).uncheck();
  await expect(colourBy.locator("option:checked")).toHaveText("Automatic: run");
  await expect(page.locator('[data-chip="worst"]')).toHaveCount(0);  // a worst case needs seven runs

  await runsBar(page).getByRole("button", { name: "Measure across runs" }).click();
  const across = page.getByRole("table", { name: "Across runs: v(FILTER)" });
  await expect(across.locator("tbody tr")).toHaveCount(3);
  // With the runs, the statistics and this table open at once, the plot keeps a usable height.
  expect((await page.locator(".wave-plot").boundingBox())!.height).toBeGreaterThanOrEqual(200);
  await page.screenshot({ path: test.info().outputPath("overlay-all-panels.png") });
  const panel = page.locator("section.wave-across");
  await panel.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(panel).toContainText("Table copied");
  const copied = (await page.evaluate(() => navigator.clipboard.readText())).split(/\r?\n/);
  expect(copied).toHaveLength(4);
  expect(copied[0]).toMatch(/^Run\t/);
  const table = await text(await downloadOf(page, () => panel.getByRole("button", { name: "CSV", exact: true }).click()));
  expect(table.trim().split("\n")).toHaveLength(4);
  const overlay = (await text(await downloadOf(page, () => runsBar(page).getByRole("button", { name: "Export overlay CSV" }).click()))).trim().split("\n");
  expect(overlay[0]).toBe("run,x,trace,value");
  expect(overlay).toHaveLength(1 + 3 * 2000);
  expect(errors).toEqual([]);
});

test("W5b-A5 S-ANA step 4 on the recorded runs: each measurement is one menu entry with its levels, and expressions add traces", async ({ page }) => {
  const errors = await openAnalog(page, pageOf("rlc-step.csv"), "2 of 2 traces shown");
  await selectTrace(page, "v(out)");
  await menu(page, /^Rise and fall time/, MEASURE);
  await expect(reading(page, "rise")).toContainText(/[\d.]+ [nµ]s/);
  await expect(reading(page, "rise")).toContainText(/10 % \(.*\) to 90 % \(.*\); base .*, top /);
  await menu(page, /^Overshoot/, MEASURE);
  await expect(reading(page, "overshoot")).toContainText(/5[23](\.\d+)? ?%/);
  await menu(page, /^Settling time/, MEASURE);
  await expect(reading(page, "settling")).toContainText(/[\d.]+ [nµm]s/);
  await selectTrace(page, "v(in)");
  await menu(page, /^Delay between traces/, MEASURE);
  await expect(reading(page, "delay").first()).toContainText(/[\d.]+ [nµ]s/);

  await menu(page, /^Add computed trace/);
  const field = page.locator(".wave-expr-input");
  await expect(field).toBeFocused();
  await field.fill("v(in)-v(out)");
  await field.press("Enter");
  await expect(page.locator(".wave-status")).toHaveText("3 of 3 traces shown");
  await expect(page.locator(".wave-legend .wave-computed-mark")).toHaveCount(1);        // the legend marks it
  await field.fill("v(out)+");
  await field.press("Enter");
  await expect(page.locator(".wave-expr-error")).toContainText(/Position \d+/);
  await expect(page.locator(".wave-status")).toHaveText("3 of 3 traces shown");

  await page.goto(pageOf("pwm-rc.csv"));
  await expect(page.locator(".wave-status")).toHaveText("2 of 2 traces shown");
  await selectTrace(page, "v(pwm)");
  await menu(page, /^Period, frequency and duty/, MEASURE);
  await expect(reading(page, "period")).toContainText(/(?<![\d.])(20(\.0+)?|19\.99\d*) µs/);
  await expect(reading(page, "frequency")).toContainText(/(?<![\d.])(50(\.0+)?|49\.99\d*) kHz/);
  await expect(reading(page, "duty")).toContainText(/(?<![\d.])(30(\.\d+)?|29\.\d+) ?%/);
  expect(errors).toEqual([]);
});

test("W5b-A5 S-ANA step 4 on an AC result: the Bode view with phase.csv, margins and 'Not reached in this sweep'; a wrong phase file leaves the viewer working", async ({ page }) => {
  const errors = await openAnalog(page, pageOf("two-pole/ac.csv", { phase: "two-pole/phase.csv" }), "2 of 2 traces shown");
  await page.locator('[data-command="analog.bode"]').click();
  await lanes(page).toBe(2);
  await expect(page.locator(".wave-legend-unit").filter({ hasText: /^dB/ })).toHaveCount(1);
  await expect(page.locator(".wave-legend-unit").filter({ hasText: /deg|°/ })).toHaveCount(1);
  await menu(page, /^Gain and phase margin/, MEASURE);
  await expect(reading(page, "unity")).toContainText(/786(\.\d+)? kHz/);
  await expect(reading(page, "margins")).toContainText(/51\.9\d* ?°/);
  await expect(reading(page, "gainMargin")).toContainText("Not reached in this sweep");
  await page.locator('[data-action="loop-sign"]').click();
  await expect(reading(page, "margins")).toContainText(/231\.9\d* ?°/);
  await menu(page, /^-3 dB bandwidth/, MEASURE);
  await expect(reading(page, "bandwidth")).toContainText(/(?<![\d.])(1(\.00\d*)? kHz|99\d(\.\d+)? Hz|1000(\.\d+)? Hz)/);
  await menu(page, /^Gain at a frequency/, MEASURE);
  await expect(reading(page, "gain")).toContainText("dB");

  // An RC low-pass never reaches 0 dB from above, and the phase file offered here is that of another sweep.
  await page.goto(pageOf("rc-ac.csv", { phase: "two-pole/phase.csv" }));
  await expect(page.locator(".wave-status")).toHaveText("1 of 1 traces shown");
  await expect(page.locator(".wave-chips")).toContainText("Phase file does not match");
  await menu(page, /^Gain and phase margin/, MEASURE);
  await expect(reading(page, "bandwidth")).toContainText(/159(\.\d+)? Hz/);
  await expect(reading(page, "unity")).toContainText("Not reached in this sweep");
  await expect(reading(page, "margins")).toContainText("Phase margin needs a phase trace");
  await page.locator('[data-command="analog.bode"]').click();
  await lanes(page).toBe(1);
  expect(errors).toEqual([]);
});

const focused = (target: Locator) => target.evaluate((element) => element === document.activeElement, undefined, { timeout: 1_000 }).catch(() => false);
/** Presses Tab until the control has the focus: the path a person without a pointer takes. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  for (let presses = 0; presses < 250 && !(await focused(target)); presses++) await page.keyboard.press("Tab");
  await expect(target).toBeFocused();
}
async function menuByKeys(page: Page, name: RegExp, button = MORE): Promise<void> {
  await tabTo(page, page.locator(button));
  await page.keyboard.press("Enter");
  const item = page.getByRole("menuitem", { name });
  await expect(item).toBeVisible();
  for (let presses = 0; presses < 60 && !(await focused(item)); presses++) await page.keyboard.press("ArrowDown");
  await expect(item).toBeFocused();
  await page.keyboard.press("Enter");
}
async function pressOn(page: Page, target: Locator, key = "Enter"): Promise<void> {
  await tabTo(page, target);
  await page.keyboard.press(key);
}

test("W5b-A5 S-ANA by keyboard only: cursors, measure panel, expression, overlay, measure across runs and the Bode margins", async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await openAnalog(page, pageOf(CORNERS[0]!, { runs: CORNERS }), "8 of 32 traces shown");
  const slider = page.getByRole("slider");
  await tabTo(page, slider);
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("c");
  for (let i = 0; i < 40; i++) await page.keyboard.press("ArrowRight");
  await expect(page.locator(".wave-readout")).toContainText(/Δx [\d.]+ [nµ]s/);
  await page.keyboard.press("ArrowDown");                              // selects a trace
  await page.keyboard.press("k");
  await expect(page.getByRole("table", { name: "Window statistics" })).toBeVisible();
  await page.keyboard.press("k");
  await expect(page.locator("section.wave-measure[data-kind]")).toHaveCount(0);

  await page.keyboard.press("x");
  await expect(page.locator(".wave-expr-input")).toBeFocused();
  await page.keyboard.type("v(PWM)-v(FILTER)");
  await page.keyboard.press("Enter");
  await expect(page.locator(".wave-status")).toHaveText("9 of 33 traces shown");
  await pressOn(page, page.getByRole("button", { name: "Close expression field" }));
  await expect(slider).toBeFocused();

  await menuByKeys(page, /^Overlay run/);
  const picker = page.getByRole("dialog", { name: "Overlay run" });
  await expect(picker.getByRole("checkbox").first()).toBeFocused();
  await page.keyboard.press("Space");
  await pressOn(page, picker.getByRole("checkbox").nth(1), "Space");
  await pressOn(page, picker.getByRole("button", { name: "Overlay", exact: true }));
  await expect(runsBar(page).locator('[data-run][data-status="ready"]')).toHaveCount(2);
  await expect(slider).toBeFocused();

  await pressOn(page, runsBar(page).getByRole("button", { name: "Measure across runs" }));
  const panel = page.locator("section.wave-across");
  await expect(panel.locator("tbody tr")).toHaveCount(3);
  let waiting = page.waitForEvent("download");
  await pressOn(page, panel.getByRole("button", { name: "CSV", exact: true }));
  expect((await text(await waiting)).trim().split("\n")).toHaveLength(4);
  await pressOn(page, panel.getByRole("button", { name: "Close table" }));
  await expect(slider).toBeFocused();
  waiting = page.waitForEvent("download");
  await pressOn(page, runsBar(page).getByRole("button", { name: "Export overlay CSV" }));
  expect((await text(await waiting)).startsWith("run,x,trace,value\n")).toBe(true);
  await pressOn(page, runsBar(page).getByRole("button", { name: "Remove overlay" }));
  await expect(runsBar(page)).toHaveCount(0);
  await expect(slider).toBeFocused();

  await page.goto(pageOf("two-pole/ac.csv", { phase: "two-pole/phase.csv" }));
  await expect(page.locator(".wave-status")).toHaveText("2 of 2 traces shown");
  await pressOn(page, page.locator('[data-command="analog.bode"]'));
  await lanes(page).toBe(2);
  await menuByKeys(page, /^Gain and phase margin/, MEASURE);
  await expect(reading(page, "margins")).toContainText(/51\.9\d* ?°/);
  await pressOn(page, page.locator('[data-action="loop-sign"]'));
  await expect(reading(page, "margins")).toContainText(/231\.9\d* ?°/);
  await pressOn(page, page.getByRole("button", { name: "Close measure panel" }));
  await expect(slider).toBeFocused();
  expect(errors).toEqual([]);
});
