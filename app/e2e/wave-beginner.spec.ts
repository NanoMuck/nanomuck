import { chooseExample } from "./start-card";
// The beginner scenarios of the waveform viewer v2 in real Chromium against a real service (docs/WAVEFORM_V2.md 2.3):
// W3c-A1 S-BEG steps 1 to 3 on the pinned counter, W3c-A4 the cross-probe gestures, the Explorer route, W4-A7 S-BEG step 4
// and its keyboard-only variant, S-BEG-X (the reset reads x) and S-FAIL step 4 (walking back from a time). Step 5 is W6's and
// joins this file then. The recorded run is a fixture in the project's run folder, exactly as the run-panel test of
// ide.spec.ts does it: no simulator runs here.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { nextDownload, runCommand } from "./support";

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(join(here, path), "utf8");
const manifest = JSON.parse(read("../src/wave/__fixtures__/vcd/manifest.json")) as { real: { file: string; sha256: string; defaultRows: string[] }[] };
const pinned = manifest.real.find((f) => f.file === "counter.vcd")!;
const counter = read("fixtures/wave/real/counter.vcd");
const xz = read("../src/wave/__fixtures__/vcd/11-values-xz.vcd");

/** Every test records a run with an id of its own: the service knows a run by its id, and two projects with one id would show one file. */
const runId = (): string => `sim-e2ew4${String(Math.floor(Math.random() * 1e6)).padStart(6, "0")}`;

async function createProject(page: Page, name: string) {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Create project" })).toBeEnabled({ timeout: 30_000 });
  await chooseExample(page, "counter");
  await page.getByLabel("Project name").fill(name);
  await page.locator(".path-input input").fill(mkdtempSync(join(tmpdir(), "sb-e2e-")));
  const response = page.waitForResponse((r) => r.url().endsWith("/api/v1/projects") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Create project" }).click();
  return await (await response).json();
}

/** Records a run whose wave.vcd is `vcd` in a fresh project and opens it in the viewer from the run panel. */
async function openWaveform(page: Page, vcd: string, beforeOpen?: () => Promise<void>): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  const project = await createProject(page, "E2E Wave Beginner");
  const id = runId();
  const directory = join(project.root, ".wafersmith", "runs", id);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "wave.vcd"), vcd);
  writeFileSync(join(directory, "job.json"), JSON.stringify({ id, kind: "simulation", status: "succeeded", stage: "complete", progress: 1,
    projectRoot: project.root, projectName: "E2E Wave Beginner", createdAt: "2026-11-25T00:00:00Z", startedAt: "2026-11-25T00:00:00Z", completedAt: "2026-11-25T00:00:03Z",
    commands: [["verilator", "--binary"]], toolVersions: { verilator: "fixture" }, logs: ["fixture"],
    artifacts: [{ name: "wave.vcd", path: `.wafersmith/runs/${id}/wave.vcd`, mediaType: "application/vnd.vcd" }] }));
  await page.request.post("/api/v1/projects/open", { data: { descriptorPath: project.descriptorPath } });
  await page.reload();
  await runCommand(page, "Go to Run output");   // the shell redesign replaced the activity rail by the top bar: panels open through the registry
  const recorded = page.getByRole("region", { name: "Digital run output" }).getByRole("article", { name: "Last recorded run" });
  await expect(recorded).toBeVisible({ timeout: 30_000 });
  await beforeOpen?.();
  await recorded.getByRole("button", { name: "Open waveform (wave.vcd)" }).click();
  await expect(page.getByRole("img", { name: /Simulation waveform/ })).toBeVisible();
}

const slider = (page: Page) => page.getByRole("slider", { name: "Cursor time" });
const cursorText = (page: Page) => page.locator(".wave-cursor-text");
/** The cursor time in ns from the status line ("Cursor 105 ns"). */
async function cursorNs(page: Page): Promise<number> {
  const text = (await cursorText(page).textContent()) ?? "";
  const match = /Cursor ([\d.]+) ns/.exec(text);
  if (!match) throw new Error(`no cursor in "${text}"`);
  return Number(match[1]);
}

/** The fixture is the pinned Verilator trace of the counter: its hash is the manifest's. */
const expectPinned = () => expect(createHash("sha256").update(readFileSync(join(here, "fixtures/wave/real/counter.vcd"))).digest("hex")).toBe(pinned.sha256);

// ---------------------------------------------------------------------------------------------------------------------
// W3c: the expectations are read from the trace itself (timescale 1 ps) and from the manifest, never typed in.

/** Every change of the first declaration called `name`, in ps. */
function changes(vcd: string, name: string): { t: number; v: string }[] {
  const declared = [...vcd.matchAll(/\$var \w+ \d+ (\S+) (\S+)(?: \[[^\]]*\])? \$end/g)].find((m) => m[2] === name);
  const id = declared![1]!;
  const list: { t: number; v: string }[] = [];
  let t = 0;
  for (const raw of vcd.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^#\d+$/.test(line)) t = Number(line.slice(1));
    else if (line.startsWith("b")) { const [value, code] = line.slice(1).split(" "); if (code === id) list.push({ t, v: value! }); }
    else if (/^[01xz]/.test(line) && line.slice(1) === id) list.push({ t, v: line[0]! });
  }
  return list;
}
const valueAt = (list: { t: number; v: string }[], t: number) => list.filter((c) => c.t <= t).at(-1)!.v;
/** What the value column of the default rows reads at `t`: the scalars as their bit, the 8-bit counter in hex. */
function valuesAt(t: number): RegExp[] {
  return ["clk", "rst_n", "enable", "count"].map((name) => {
    const value = valueAt(changes(counter, name), t);
    return new RegExp(name === "count" ? `^0x${parseInt(value, 2).toString(16).padStart(2, "0")}$` : `^${value}$`, "i");
  });
}
const PS: Record<string, number> = { ps: 1, ns: 1e3, us: 1e6, "µs": 1e6, ms: 1e9, s: 1e12 };
function toPs(text: string | null): number {
  const match = /([-\u2212]?[\d.]+) (ps|ns|us|µs|ms|s)\b/.exec(text ?? "");
  if (!match) throw new Error(`no time in "${text}"`);
  return Math.round(Number(match[1]!.replace("\u2212", "-")) * PS[match[2]!]!);
}
const option = (page: Page, label: string) => page.locator('.wave-doc [role="option"]').filter({ hasText: new RegExp(`^${label.replace(/[[\]]/g, "\\$&")}$`) });
const values = (page: Page) => page.locator(".wave-value");
async function center(page: Page, label: string): Promise<number> {
  const box = (await option(page, label).boundingBox())!;
  return box.y + box.height / 2;
}
/** The time under the pointer in ps, from the hover tooltip (MRK-04). */
async function timeAt(page: Page, x: number, y: number): Promise<number> {
  await page.mouse.move(2, 2);
  await expect(page.locator(".wave-tooltip")).toHaveCount(0);
  await page.mouse.move(x, y, { steps: 3 });
  const first = page.locator(".wave-tooltip div").first();
  await expect(first).toBeVisible();
  return toPs(await first.textContent());
}
async function goTo(page: Page, time: string) {
  await slider(page).focus();
  await page.keyboard.press("g");
  await page.getByRole("textbox", { name: "Time", exact: true }).fill(time);
  await page.keyboard.press("Enter");
  await expect(cursorText(page)).toHaveText(`Cursor ${time.replace(" us", " µs")}`);
}

test.describe("W3c-A1 S-BEG steps 1 to 3 on the pinned counter", () => {
  test.describe.configure({ retries: 1 });   // step 1 gates a time: a 3x margin and one retry (docs/WAVEFORM_V2.md 6.3)

  test("W3c-A1 S-BEG step 1: the manifest's default rows are drawn at once, fitted, with values and one cursor at the first change", async ({ page }) => {
    expectPinned();
    await openWaveform(page, counter, async () => {
      await page.evaluate(() => {
        const w = window as unknown as { waveTiming: { clicked: number; drawn: number } };
        w.waveTiming = { clicked: 0, drawn: 0 };
        document.addEventListener("click", () => { w.waveTiming.clicked ||= performance.now(); }, { capture: true });
        const seen = new MutationObserver(() => {
          if (document.querySelectorAll('.wave-doc [role="option"]').length < 4) return;
          seen.disconnect();
          requestAnimationFrame(() => requestAnimationFrame(() => { w.waveTiming.drawn = performance.now(); }));
        });
        seen.observe(document.body, { subtree: true, childList: true });
      });
    });
    // Clock and reset first, then enable and count; WIDTH and expected stay in the tree.
    await expect(page.locator('.wave-doc [role="option"]')).toHaveText(pinned.defaultRows.map((path) => path.slice(path.indexOf("counter_tb.") + "counter_tb.".length)));
    await expect.poll(() => page.evaluate(() => (window as unknown as { waveTiming: { drawn: number } }).waveTiming.drawn)).toBeGreaterThan(0);
    const timing = await page.evaluate(() => {
      const t = (window as unknown as { waveTiming: { clicked: number; drawn: number } }).waveTiming;
      const file = performance.getEntriesByType("resource").find((e) => e.name.endsWith("/wave.vcd")) as PerformanceResourceTiming | undefined;
      return { open: t.drawn - t.clicked, afterResponse: file ? Math.max(0, t.drawn - file.responseEnd) : null, requested: file?.name ?? null };
    });
    test.info().annotations.push({ type: "measured", description: `W3c-A1: rows drawn ${timing.open.toFixed(0)} ms after the click (250 ms, gate 750); B1 ${timing.afterResponse?.toFixed(0)} ms after the response ended (150 ms, gate 450)` });
    console.log(test.info().annotations.at(-1)!.description);
    expect(timing.requested, "the viewer asked for the file itself, with no ?view=true").toContain("/artifacts/");
    expect(timing.open).toBeLessThan(250 * 3);
    expect(timing.afterResponse!).toBeLessThan(150 * 3);
    // The file is parsed in the worker of the built app, not by the main-thread fallback.
    expect(page.workers().map((worker) => worker.url()).filter((url) => url.includes("parse.worker"))).toHaveLength(1);
    // The whole run is fitted: the pane spans the 2,660 ns trace with the 2 % margins of Fit. (The last pixels at the right
    // edge lie under the grab area of the shell's sash, so the right probe stays 20 px inside the pane.)
    await expect(page.getByRole("img", { name: "Simulation waveform, 4 signals over 2.66 µs" })).toBeVisible();
    const pane = (await page.locator(".wave-pane").boundingBox())!;
    const y = await center(page, "count [7:0]");
    const span = 1.04 * 2_660_000;
    for (const px of [1, pane.width - 20]) {
      const fitted = -0.02 * 2_660_000 + (px / pane.width) * span;
      expect(Math.abs((await timeAt(page, pane.x + px, y)) - fitted), `the time ${px.toFixed(0)} px into the pane`).toBeLessThanOrEqual((2 * span) / pane.width);
    }
    // One cursor at the first change, the value column filled, no dialog, and the canvas drew all four rows.
    await expect(cursorText(page)).toHaveText("Cursor 5 ns");
    await expect(values(page)).toHaveText(valuesAt(5_000));
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect.poll(async () => (JSON.parse((await page.locator(".wave-doc").getAttribute("data-wave-stats")) ?? "{}") as { rowsDrawn?: number }).rowsDrawn).toBe(4);
  });

  test("W3c-A1 S-BEG step 2: count reads 0x00 to 0xff and R reads it in decimal, rst_n reads 0 until its release, Ctrl+wheel zooms at the pointer, the plain wheel scrolls overflowing rows", async ({ page }) => {
    await openWaveform(page, counter);
    const full = changes(counter, "count").find((c) => c.v === "11111111")!.t;   // the first 0xff
    const released = changes(counter, "rst_n").find((c) => c.v === "1")!.t;
    const countValue = values(page).nth(3);
    await expect(countValue).toHaveText("0x00");
    await goTo(page, `${(released - 5_000) / 1000} ns`);
    await expect(values(page).nth(1)).toHaveText("0");
    await goTo(page, `${released / 1000} ns`);
    await expect(values(page).nth(1)).toHaveText("1");
    await goTo(page, `${full / 1_000_000} us`);
    await expect(countValue).toHaveText(/^0xff$/i);
    await option(page, "count [7:0]").click();
    await page.keyboard.press("r");
    await expect(countValue).toHaveText("255");
    await page.keyboard.press("Shift+R");
    await expect(countValue).toHaveText(/^0xff$/i);

    // Ctrl+wheel: one notch away from the user shrinks the span by 1.25 and the time under the pointer stays under it.
    const pane = (await page.locator(".wave-pane").boundingBox())!;
    const y = await center(page, "count [7:0]");
    const x = pane.x + Math.round(pane.width * 0.3);
    const before = await timeAt(page, x, y);
    const beforeRight = await timeAt(page, x + 200, y);
    const ratio = await page.evaluate(() => window.devicePixelRatio);
    await page.mouse.move(x, y);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -100);
    await page.keyboard.up("Control");
    await expect.poll(async () => (await timeAt(page, x + 200, y)) - (await timeAt(page, x, y))).toBeLessThan((beforeRight - before) * 0.9);
    const after = await timeAt(page, x, y);
    const afterRight = await timeAt(page, x + 200, y);
    expect(Math.abs(after - before), "the time under the pointer did not move").toBeLessThanOrEqual(2 * ((afterRight - after) / 200));
    expect((afterRight - after) / (beforeRight - before)).toBeCloseTo(0.8, 2);
    expect(await page.evaluate(() => window.devicePixelRatio), "the browser did not zoom the page").toBe(ratio);

    // The eight bits of count make more rows than a short window holds: the plain wheel then scrolls them and leaves time alone.
    await option(page, "count [7:0]").click();
    await page.keyboard.press("e");
    await expect(page.locator(".wave-doc [role=\"option\"]")).toHaveCount(12);
    await page.setViewportSize({ width: 1440, height: 520 });
    const clockTop = async () => (await option(page, "clk").count()) === 0 ? -1_000 : (await option(page, "clk").boundingBox())!.y;
    await expect.poll(async () => (await page.locator(".wave-pane").boundingBox())!.height).toBeLessThan(12 * 20);
    const short = (await page.locator(".wave-pane").boundingBox())!;
    const level = short.y + short.height / 2;
    await page.mouse.move(short.x + 120, level);
    await page.mouse.wheel(0, -2_000);              // the chosen row stays in sight when the window gets lower: first back to the top row
    await expect.poll(clockTop).toBeGreaterThan(0);
    const top = await clockTop();
    const still = await timeAt(page, short.x + 120, level);
    await page.mouse.wheel(0, 120);
    await expect.poll(clockTop).toBeLessThan(top);
    expect(Math.abs((await timeAt(page, short.x + 120, level)) - still)).toBeLessThanOrEqual(10);
  });

  test("W3c-A1 S-BEG step 3: a click puts the cursor on the nearest edge, every value follows, and ArrowRight steps through the changes of count", async ({ page }) => {
    await openWaveform(page, counter);
    const count = changes(counter, "count");
    await option(page, "count [7:0]").click();
    const pane = (await page.locator(".wave-pane").boundingBox())!;
    const y = await center(page, "count [7:0]");
    const x = pane.x + Math.round(pane.width * 0.4);
    const under = await timeAt(page, x, y);
    await page.mouse.click(x, y);
    await expect(cursorText(page)).not.toHaveText("Cursor 5 ns");
    let cursor = toPs(await cursorText(page).textContent());
    // A change of count, and the nearest one: the changes are 10 ns apart, so the nearest is never farther than 5 ns.
    expect(count.map((c) => c.t)).toContain(cursor);
    expect(Math.abs(cursor - under)).toBeLessThanOrEqual(5_010);
    await expect(values(page)).toHaveText(valuesAt(cursor));
    await slider(page).focus();
    for (let step = 0; step < 3; step++) {
      const next = count.find((c) => c.t > cursor)!.t;
      await page.keyboard.press("ArrowRight");
      await expect.poll(async () => toPs(await cursorText(page).textContent())).toBe(next);
      cursor = next;
      await expect(values(page)).toHaveText(valuesAt(cursor));
    }
  });
});

test.describe("W3c-A4 the digital viewer in the output tile", () => {
  test("W3c-A4: with Cross-probe on, a click, a double click and Enter each look for the signal once, with the path without the range", async ({ page }) => {
    const probes: string[] = [];
    page.on("request", (r) => { const url = new URL(r.url()); if (url.pathname.endsWith("/api/v1/projects/cross-probe")) probes.push(url.searchParams.get("signal")!); });
    await openWaveform(page, counter);
    const toggle = page.getByRole("button", { name: "Cross-probe", exact: true });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await option(page, "enable").click();
    await expect(option(page, "enable")).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => probes).toEqual(["TOP.counter_tb.enable"]);
    await option(page, "count [7:0]").dblclick();
    await expect.poll(() => probes).toEqual(["TOP.counter_tb.enable", "TOP.counter_tb.count"]);
    await page.waitForTimeout(700);                 // the second click of a double click asks no second time, however long one waits for it
    expect(probes).toEqual(["TOP.counter_tb.enable", "TOP.counter_tb.count"]);
    await option(page, "rst_n").click();
    await expect.poll(() => probes).toHaveLength(3);
    await page.keyboard.press("ArrowUp");           // moving over the list looks for nothing, Enter does
    await page.waitForTimeout(700);
    expect(probes).toHaveLength(3);
    await page.keyboard.press("Enter");
    await expect.poll(() => probes).toHaveLength(4);
    await page.waitForTimeout(700);
    expect(probes).toHaveLength(4);
    await expect(page.locator(".viewer-probe")).toContainText(probes[3]!.split(".").at(-1)!);
  });

  test("a .vcd opened from the Explorer is drawn from the raw route and never read as text; an .fst shows its state without a request", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const project = await createProject(page, "E2E Wave Explorer");
    writeFileSync(join(project.root, "explorer.vcd"), counter);
    writeFileSync(join(project.root, "explorer.fst"), Buffer.from([0, 0, 0, 0]));
    const requests: string[] = [];
    page.on("request", (r) => { if (r.url().includes("explorer.")) requests.push(new URL(r.url()).pathname + new URL(r.url()).search); });
    await page.request.post("/api/v1/projects/open", { data: { descriptorPath: project.descriptorPath } });
    await page.reload();
    const row = (name: string) => page.locator('[data-workspace-panel="explorer"] .tree-row').filter({ hasText: name });
    await row("explorer.vcd").click();
    await expect(page.getByRole("img", { name: "Simulation waveform, 4 signals over 2.66 µs" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Cross-probe", exact: true })).toBeVisible();
    await row("explorer.fst").click();
    await expect(page.getByText("explorer.fst is an FST file")).toBeVisible();
    await expect(page.locator('[data-action="gtkwave"]')).not.toHaveAttribute("aria-disabled", "true");
    expect(requests.filter((r) => !r.includes("waveform-views"))).toHaveLength(1);   // the trace is asked for once, from the raw route
    expect(requests.filter((r) => r.includes("waveform-views"))).toHaveLength(1);   // W6: the saved view is read once
    expect(requests[0]).toMatch(/^\/api\/v1\/projects\/raw\?root=[^&]+&path=explorer\.vcd$/);
    // "Open the file" saves a project's trace as well: a browser does not draw this file type (docs/user-guide/WAVEFORMS.md).
    await row("explorer.vcd").click();
    await page.getByRole("button", { name: "Raw output", exact: true }).click();
    const saved = nextDownload(page);
    await page.getByRole("region", { name: "Raw output" }).getByRole("link", { name: "Open the file" }).click();
    const file = await saved;
    expect(readFileSync(await file.path(), "utf8")).toBe(counter);
  });
});

test.describe("W4-A7 the beginner scenarios, digital features", () => {
  test("S-BEG step 4: C adds the second cursor and the status reads delta, frequency and the rising edge of the clock", async ({ page }) => {
    expectPinned();
    await openWaveform(page, counter);
    await slider(page).focus();
    await expect(cursorText(page)).toHaveText("Cursor 5 ns");
    await page.keyboard.press("c");
    await expect(cursorText(page)).toHaveText("A 5 ns  B 15 ns  Δ 10 ns · 100 MHz · 1 rising edge of clk");
    await expect(page.locator(".wave-clock")).toHaveText("clock: clk");
    // Shift+click is the pointer way to the same thing: B lands where the pointer is.
    await page.keyboard.press("Shift+C");
    await expect(cursorText(page)).toHaveText("Cursor 5 ns");
    await page.locator(".wave-pane").click({ position: { x: 300, y: 60 }, modifiers: ["Shift"] });
    // The unit of B and of the delta depends on the width of the wave pane (the axis fits it), which the redesign's shell changed: x = 300 read 1.48 µs there.
    await expect(cursorText(page)).toHaveText(/^A 5 ns  B [\d.]+ (?:ns|µs|ms)  Δ [\d.]+ (?:ns|µs|ms) · [\d.]+ [kMG]Hz · \d+ rising edges? of clk/);
  });

  test("S-BEG keyboard only: Tab walks strip, signal list, wave and overview; arrows, R, C and ? work without the mouse and nothing traps focus", async ({ page }) => {
    await openWaveform(page, counter);
    await page.getByRole("button", { name: "Fit", exact: true }).focus();
    const stops: { role: string; name: string }[] = [];
    for (let i = 0; i < 30; i++) {
      await page.keyboard.press("Tab");
      stops.push(await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        return { role: el?.getAttribute("role") ?? el?.tagName.toLowerCase() ?? "", name: el?.getAttribute("aria-label") ?? el?.textContent?.trim().slice(0, 30) ?? "" };
      }));
      if (stops[stops.length - 1]!.name === "Time overview") break;
    }
    const at = (predicate: (s: { role: string; name: string }) => boolean) => stops.findIndex(predicate);
    const list = at((s) => s.role === "option");
    const wave = at((s) => s.name === "Cursor time");
    const overview = at((s) => s.name === "Time overview");
    expect(list).toBeGreaterThanOrEqual(0);
    expect(list).toBeLessThan(wave);
    expect(wave).toBeLessThan(overview);
    // Tab leaves the overview again: focus is not trapped.
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute("aria-label"))).not.toBe("Time overview");

    // ArrowDown selects count, ArrowRight steps its changes, R changes its radix, C adds the second cursor, ? shows the sheet.
    await page.locator('[role="option"][tabindex="0"]').focus();
    const selectedRow = () => page.evaluate(() => document.querySelector('[role="option"][aria-selected="true"]')?.textContent ?? "");
    for (let i = 0; i < 6 && (await selectedRow()) !== "count [7:0]"; i++) await page.keyboard.press("ArrowDown");
    await expect(page.locator('[role="option"][aria-selected="true"]')).toHaveText("count [7:0]");
    await page.keyboard.press("ArrowRight");
    const countValue = page.locator(".wave-value.is-selected");
    await expect(countValue).toContainText("0x");
    await page.keyboard.press("r");
    await expect(countValue).not.toContainText("0x");
    await page.keyboard.press("c");
    await expect(cursorText(page)).toContainText("Δ");
    await page.keyboard.press("?");
    const sheet = page.getByRole("dialog", { name: "Keyboard and pointer" });
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText("Next rising edge");
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
  });

  test("S-BEG-X: an unknown value reads x and never 0, R on a bus with an unknown bit shows x in decimal, and find finds the first x", async ({ page }) => {
    await openWaveform(page, xz);
    await slider(page).focus();
    await page.keyboard.press("g");
    await page.getByRole("textbox", { name: "Time", exact: true }).fill("0");
    await page.keyboard.press("Enter");
    const rows = page.locator(".wave-value");
    await expect(rows.first()).toHaveClass(/is-unknown/);
    await expect(page.locator(".wave-cursor-bar")).toContainText("bit = x");
    await expect(page.locator(".wave-cursor-bar")).not.toContainText("bit = 0");
    await page.locator('[role="option"]').filter({ hasText: "bus [7:0]" }).click();
    await page.keyboard.press("r");
    await expect(page.locator(".wave-value.is-selected")).toHaveText("x");
    // The find box in All rows scope names the row of the first change into x after the cursor.
    await page.keyboard.press("v");
    await page.getByRole("button", { name: "All rows" }).click();
    await page.getByRole("textbox", { name: "Value to find" }).fill("x");
    await page.keyboard.press("Enter");
    await expect(page.locator(".wave-find-row")).toContainText("in ");
    await expect(page.locator(".wave-find-count")).toContainText("match");
  });

  test("S-FAIL step 4: from a time, ArrowLeft, Shift+ArrowLeft, V then Shift+Enter and Shift+F3 walk back on the recorded trace", async ({ page }) => {
    await openWaveform(page, counter);
    await slider(page).focus();
    await page.keyboard.press("g");
    await page.getByRole("textbox", { name: "Time", exact: true }).fill("630 ns");
    await page.keyboard.press("Enter");
    await expect(cursorText(page)).toHaveText("Cursor 630 ns");
    // The previous change of the selected row.
    await page.locator('[role="option"]').filter({ hasText: "count [7:0]" }).click();
    await page.keyboard.press("ArrowLeft");
    const afterChange = await cursorNs(page);
    expect(afterChange).toBeLessThan(630);
    // The previous rising edge of the clock (the clock rises at 5 ns plus whole periods).
    await page.locator('[role="option"]').filter({ hasText: /^clk$/ }).click();
    await page.keyboard.press("Shift+ArrowLeft");
    const edge = await cursorNs(page);
    expect(edge).toBeLessThan(afterChange);
    expect(edge % 10).toBe(5);
    // V then Shift+Enter: the previous change into 0x10 (the direction is forward by default; Shift+Enter flips it).
    await page.locator('[role="option"]').filter({ hasText: "count [7:0]" }).click();
    await page.keyboard.press("v");
    await page.getByRole("textbox", { name: "Value to find" }).fill("0x10");
    await page.keyboard.press("Shift+Enter");
    await expect(page.locator(".wave-find-count")).toContainText("match");
    await expect(page.locator(".wave-value.is-selected")).toHaveText("0x10");
    expect(await cursorNs(page)).toBeLessThan(630);
    // Shift+F3 goes to the earlier match with the box closed (or wraps to the last one and says so).
    await page.keyboard.press("Escape");
    await slider(page).focus();
    await page.keyboard.press("Shift+F3");
    await expect(page.locator(".wave-message")).toContainText("match");
    // All rows: the counter never goes to x or z, and the box says so.
    await page.keyboard.press("v");
    await page.getByRole("button", { name: "All rows" }).click();
    await page.getByRole("textbox", { name: "Value to find" }).fill("x");
    await page.keyboard.press("Enter");
    await expect(page.locator(".wave-find-miss")).toHaveText("No match for x");
  });
});
