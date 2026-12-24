// W8-A1, docs/WAVEFORM_V2.md 2.3, 4.4 and 7.5: S-BEG, S-FAIL and S-ANA by keyboard only in the real app (built UI, real
// service). Controls are reached with Tab and the command palette (Ctrl+Shift+P), never with the pointer. Also: the focus
// order strip, signal list, wave, overview, tables with no trap; targets of at least 24 px; a visible focus ring, also under
// forced colours; no motion under reduced motion; no sideways page scroll at 200 % zoom. The failing log and the failure
// events answer are SYNTHETIC (W7 owns the route); the analog corner files are SYNTHETIC. Screen-reader speech is not
// asserted here: it is the owner's checklist in docs/evidence.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { S } from "../src/wave/ui/strings";
import { counter, createProject, recordRun, reopen, saveButton, savedViews, viewerMenu, type Project } from "./wave-support";

const here = dirname(fileURLToPath(import.meta.url));
const corner = (name: string) => readFileSync(join(here, "fixtures", "wave", "analog", name), "utf8");
const LOG = ["[synthetic] %Error: counter_tb.v:41: Assertion failed in counter_tb: count mismatch at 200 ns", "[synthetic] Aborting..."];

const isFocused = (target: Locator) => target.evaluate((el) => el === document.activeElement).catch(() => false);

/** Moves the focus to `target` with Tab alone (or Shift+Tab); fails when it is not reachable or the focus is trapped. */
async function tabTo(page: Page, target: Locator, key: "Tab" | "Shift+Tab" = "Tab", limit = 300): Promise<void> {
  await expect(target).toBeVisible({ timeout: 30_000 });
  for (let presses = 0; presses < limit && !(await isFocused(target)); presses++) await page.keyboard.press(key);
  await expect(target).toBeFocused();
}
async function pressOn(page: Page, target: Locator, key = "Enter"): Promise<void> {
  await tabTo(page, target);
  await page.keyboard.press(key);
}

/** The command palette by keyboard: Ctrl+Shift+P, the title, Enter. */
async function palette(page: Page, title: string): Promise<void> {
  await expect(async () => {
    const dialog = page.getByRole("dialog", { name: "Command palette" });
    if (!(await dialog.isVisible())) await page.keyboard.press("Control+Shift+P");
    await expect(dialog).toBeVisible({ timeout: 2_000 });
    await dialog.getByLabel("Command", { exact: true }).fill(title);
    await expect(dialog.getByRole("option").filter({ hasText: title }).first()).toBeVisible({ timeout: 2_000 });
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}

/** Opens the newest run's waveform by keyboard from the run output panel. */
async function openByKeyboard(page: Page, file: string, domain: "Digital" | "Analog"): Promise<void> {
  await palette(page, "Go to Run output");
  const card = page.getByRole("region", { name: `${domain} run output` }).getByRole("article", { name: "Last recorded run" });
  await pressOn(page, card.getByRole("button", { name: `Open waveform (${file})` }));
  await expect(page.locator(".wave-doc:visible, .wave-analog:visible").first()).toBeVisible({ timeout: 30_000 });
}

async function start(page: Page, project: Project): Promise<void> {
  await reopen(page, project);
  await expect(page.getByTestId("topbar-search")).toBeVisible({ timeout: 30_000 });
}

/** An item of a menu whose button is reached by Tab: Enter, arrows, Enter. */
async function menuItem(page: Page, button: Locator, name: string | RegExp): Promise<void> {
  await pressOn(page, button);
  const item = page.getByRole("menuitem", { name }).or(page.getByRole("menuitemcheckbox", { name })).first();
  await expect(item).toBeVisible();
  for (let presses = 0; presses < 60 && !(await isFocused(item)); presses++) await page.keyboard.press("ArrowDown");
  await expect(item).toBeFocused();
  await page.keyboard.press("Enter");
}

/** Save view by keyboard, on its button or, in a tight strip, on the menu of the header. */
const saveByKeyboard = async (page: Page): Promise<void> =>
  await saveButton(page).count() ? pressOn(page, saveButton(page)) : menuItem(page, viewerMenu(page), /^Save view/);

/** Where the focus is, by the part of the viewer: the order of 7.5. */
const stop = (page: Page) => page.evaluate(() => {
  const el = document.activeElement as HTMLElement | null;
  if (!el || el === document.body) return { part: "body", name: "" };
  const name = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40);
  const doc = el.closest(".wave-doc");
  const part = el.closest(".wave-toolbar, .wave-strip-host") ? "strip"
    : doc && el.getAttribute("role") === "option" ? "list"
    : el.getAttribute("aria-label") === "Cursor time" ? "wave"
    : el.getAttribute("aria-label") === "Time overview" ? "overview"
    : doc && el.closest("table, .wave-markers, .wave-measure") ? "table"
    : doc ? "viewer" : "outside";
  const box = el.getBoundingClientRect(), style = getComputedStyle(el);
  return { part, name, ring: (style.outlineStyle !== "none" && parseFloat(style.outlineWidth) >= 1) || style.boxShadow !== "none", outline: style.outlineStyle !== "none" && parseFloat(style.outlineWidth) >= 1, w: box.width, h: box.height };
});

async function smallTargets(page: Page): Promise<string[]> {
  return page.locator(".wave-doc:visible button:visible, .wave-toolbar:visible button:visible").evaluateAll((nodes) => nodes.map((node) => {
    const box = node.getBoundingClientRect();
    return box.width < 23.5 || box.height < 23.5 ? `${node.getAttribute("aria-label") ?? node.textContent} ${Math.round(box.width)} x ${Math.round(box.height)}` : "";
  }).filter(Boolean));
}

const cursorText = (page: Page) => page.locator(".wave-doc:visible .wave-cursor-text");
const cursorNs = async (page: Page): Promise<number> => {
  const text = (await cursorText(page).textContent()) ?? "";
  const [, value, unit] = /Cursor ([\d.,]+) (ps|ns|us|µs)/.exec(text) ?? [];
  expect(value, text).toBeTruthy();
  return Number(value!.replace(/,/g, "")) * (unit === "ps" ? 0.001 : unit === "ns" ? 1 : 1000);
};
const row = (page: Page, label: string) => page.locator('.wave-doc:visible [role="option"]').filter({ hasText: new RegExp(`^${label.replace(/[[\]]/g, "\\$&")}$`) }).first();
const selected = (page: Page) => page.locator('.wave-doc:visible [role="option"][aria-selected="true"]');
const slider = (page: Page) => page.locator(".wave-doc:visible").getByRole("slider", { name: S.cursorSlider });

/** Selects a row with Tab into the list and the arrow keys. */
async function selectRow(page: Page, label: string): Promise<void> {
  if (!(await page.evaluate(() => document.activeElement?.getAttribute("role") === "option"))) {
    await tabTo(page, page.locator('.wave-doc:visible [role="option"][tabindex="0"]'), (await isFocused(slider(page))) ? "Shift+Tab" : "Tab");
  }
  for (let i = 0; i < 12; i++) await page.keyboard.press("ArrowUp");
  for (let i = 0; i < 12 && !(await isFocused(row(page, label))); i++) await page.keyboard.press("ArrowDown");
  await expect(row(page, label)).toBeFocused();
  await expect(row(page, label)).toHaveAttribute("aria-selected", "true");
}

test("W8-A1 S-BEG by keyboard only: open, radix, steps, second cursor, find a signal, sheet, export, save and reopen", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const project = await createProject(page, "E2E Wave Keys Beginner");
  recordRun(project, { "wave.vcd": counter });
  await start(page, project);

  // Step 1: the default rows, one cursor at the first change, no dialog.
  await openByKeyboard(page, "wave.vcd", "Digital");
  await expect(row(page, "count [7:0]")).toBeVisible();
  await expect(row(page, "clk")).toBeVisible();
  await expect(cursorText(page)).toHaveText(/^Cursor /);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Step 2: count reads hex and R reads it in decimal; zoom in and fit by key.
  await selectRow(page, "count [7:0]");
  const value = page.locator(".wave-doc:visible .wave-value.is-selected");
  await page.keyboard.press("ArrowRight");
  await expect(value).toContainText("0x");
  await page.keyboard.press("r");
  await expect(value).not.toContainText("0x");
  await page.keyboard.press("+");
  await page.keyboard.press("f");

  // Step 3: ArrowRight steps through the changes of count.
  const before = await cursorNs(page);
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => cursorNs(page)).toBeGreaterThan(before);

  // Step 4: C adds the second cursor; the readout says the difference, the frequency and the clock edges.
  await page.keyboard.press("c");
  await page.keyboard.press("ArrowRight");
  await expect(cursorText(page)).toContainText("Δ");
  await page.keyboard.press("Shift+C");

  // Step 5: "/" finds a signal in the list, Enter adds a row, R changes it, ? shows the sheet.
  await page.keyboard.press("/");
  const panel = page.locator(".wave-doc:visible .wave-panel");
  await expect(panel.locator("input").first()).toBeFocused();
  await page.keyboard.type("expected");
  const found = panel.getByRole("treeitem").filter({ hasText: "expected" }).first();
  await expect(found).toBeVisible();
  await tabTo(page, panel.locator('[role="treeitem"][tabindex="0"]'));
  for (let i = 0; i < 6 && !(await isFocused(found)); i++) await page.keyboard.press("ArrowDown");
  await expect(found).toBeFocused();
  await page.keyboard.press("Enter");
  const added = page.locator('.wave-doc:visible [role="option"]').filter({ hasText: /^expected/ });
  await expect(added).toBeVisible();
  await page.keyboard.press("Escape");
  if (await panel.count()) await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await slider(page).focus();
  await page.keyboard.press("?");
  const sheet = page.getByRole("dialog", { name: S.sheet.title });
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();

  // Export > Image copies or saves a PNG, from the strip button by keyboard; Save view; close and reopen restores it.
  const download = page.waitForEvent("download", { timeout: 30_000 });
  await menuItem(page, page.locator('[data-tool="export"]:visible'), S.export.image);
  expect((await (await download).createReadStream().then((s) => new Promise<Buffer>((done) => { const parts: Buffer[] = []; s.on("data", (c) => parts.push(c as Buffer)); s.on("end", () => done(Buffer.concat(parts))); }))).subarray(1, 4).toString()).toBe("PNG");
  await saveByKeyboard(page);
  await expect.poll(() => Object.keys(savedViews(project))).toEqual(["wave.vcd.sbview.json"]);
  await page.keyboard.press("Control+w");
  await openByKeyboard(page, "wave.vcd", "Digital");
  await expect(page.locator('.wave-doc:visible [role="option"]').filter({ hasText: /^expected/ })).toBeVisible();
  await selectRow(page, "count [7:0]");
  await expect(value).not.toContainText("0x");

  // Focus order strip, signal list, wave, overview, tables; Tab leaves the viewer; the ring shows on every stop.
  await slider(page).focus();
  await page.keyboard.press("m");
  await page.keyboard.press("Shift+M");
  const fit = page.locator('.wave-toolbar:visible [data-command="time.fit"]');
  await tabTo(page, fit, "Shift+Tab");
  const walk = [await stop(page)];
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press("Tab");
    walk.push(await stop(page));
    if (walk[walk.length - 1]!.part === "outside" && walk.some((s) => s.part === "table")) break;
  }
  const first = (part: string) => walk.findIndex((s) => s.part === part);
  const order = ["strip", "list", "wave", "overview", "table"].map((part) => ({ part, at: first(part) }));
  expect(order.filter((o) => o.at < 0), JSON.stringify(walk.map((s) => `${s.part}:${s.name}`))).toEqual([]);
  expect(order.map((o) => o.at)).toEqual([...order.map((o) => o.at)].sort((a, b) => a - b));
  expect(walk.at(-1)!.part, "Tab leaves the viewer: no trap").toBe("outside");
  expect(walk.filter((s) => s.part !== "outside" && s.part !== "body" && !s.ring).map((s) => `${s.part}:${s.name}`), "a focus ring on every stop").toEqual([]);
  expect(await smallTargets(page), "targets of at least 24 px").toEqual([]);

  // Forced colours: the ring stays an outline; reduced motion: nothing animates; 200 % zoom: no sideways page scroll.
  await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
  await tabTo(page, fit, "Shift+Tab");
  const forced = [await stop(page)];
  for (let i = 0; i < walk.length - 2; i++) { await page.keyboard.press("Tab"); forced.push(await stop(page)); }
  expect(forced.filter((s) => s.part !== "outside" && s.part !== "body" && !s.outline).map((s) => `${s.part}:${s.name}`), "forced colours keep an outline").toEqual([]);
  expect(await page.evaluate(() => [...document.querySelectorAll(".wave-doc, .wave-doc *, .wave-strip-host *")].filter((el) => {
    const style = getComputedStyle(el);
    return style.animationName !== "none" || style.transitionDuration.split(",").some((d) => parseFloat(d) > 0);
  }).length), "no motion").toBe(0);
  await page.emulateMedia({ forcedColors: "none", reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 720, height: 450 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

test("W8-A1 S-FAIL by keyboard only: open at the failure, walk back, cross-probe, save, export, copy and re-run", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const project = await createProject(page, "E2E Wave Keys Failure");
  recordRun(project, { "wave.vcd": counter }, { status: "failed", logs: LOG });
  await page.route("**/api/v1/jobs/*/sim-events", (route) => route.fulfill({
    json: { time: { value: "200", unit: "ns", source: "message" }, message: "count mismatch", signals: ["TOP.counter_tb.count", "TOP.counter_tb.rst_n"] },
  }));
  const probes: string[] = [];
  page.on("request", (r) => { const url = new URL(r.url()); if (url.pathname.endsWith("/api/v1/projects/cross-probe")) probes.push(url.searchParams.get("signal")!); });
  await start(page, project);

  // Steps 1 to 3: Run review's action opens the waveform with the banner, the cursor at T and the failure group.
  await palette(page, "Run review");
  await pressOn(page, page.getByRole("button", { name: S.failure.open }).first());
  await expect(page.locator(".wave-banner:visible")).toContainText("Failed at 200 ns: count mismatch (time from message)");
  await expect(cursorText(page)).toHaveText("Cursor 200 ns");
  await expect(page.locator('.wave-doc:visible [role="option"]').filter({ hasText: "Failure at 200 ns" })).toBeVisible();
  await expect(row(page, "count [7:0]")).toBeVisible();

  // Step 4: walk back from T: previous change, previous rising edge, find a value backwards, then any x.
  await selectRow(page, "count [7:0]");
  await expect(selected(page)).toHaveText("count [7:0]");
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => cursorNs(page)).toBeLessThan(200);
  const change = await cursorNs(page);
  await selectRow(page, "clk");
  await page.keyboard.press("Shift+ArrowLeft");
  await expect.poll(() => cursorNs(page)).toBeLessThan(change);
  await selectRow(page, "count [7:0]");
  await page.keyboard.press("v");
  await expect(page.getByRole("textbox", { name: "Value to find" })).toBeFocused();
  await page.keyboard.type("0x01");
  await page.keyboard.press("Enter");
  await expect(page.locator(".wave-doc:visible .wave-find-count")).toContainText("match");
  await page.keyboard.press("Escape");
  await page.keyboard.press("v");
  await pressOn(page, page.getByRole("button", { name: "All rows" }), "Space");
  await tabTo(page, page.getByRole("textbox", { name: "Value to find" }), "Shift+Tab");
  await page.keyboard.press("Control+a");
  await page.keyboard.type("x");
  await page.keyboard.press("Enter");
  await expect(page.locator(".wave-doc:visible .wave-find-miss")).toHaveText("No match for x");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Shift+F3");

  // Step 5: Cross-probe on, Enter on a row probes the source once.
  const cross = page.getByRole("button", { name: "Cross-probe", exact: true });
  await pressOn(page, cross);
  await expect(cross).toHaveAttribute("aria-pressed", "true");
  await selectRow(page, "count [7:0]");
  probes.length = 0;
  await page.keyboard.press("Enter");
  await expect.poll(() => probes).toEqual(["TOP.counter_tb.count"]);

  // Step 6: save the view, export a PNG, copy the values; after a re-run the flag is gone.
  await saveByKeyboard(page);
  await expect.poll(() => Object.keys(savedViews(project))).toEqual(["wave.vcd.sbview.json"]);
  const download = page.waitForEvent("download", { timeout: 30_000 });
  await menuItem(page, page.locator('[data-tool="export"]:visible'), S.export.image);
  expect((await download).suggestedFilename()).toMatch(/\.png$/);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await menuItem(page, page.locator('[data-tool="export"]:visible'), "Copy values");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/^Time\t[\d.]+ [a-zµ]+\r?\n/);
  recordRun(project, { "wave.vcd": counter });
  await start(page, project);
  await openByKeyboard(page, "wave.vcd", "Digital");
  await expect(page.locator('.wave-doc:visible [role="option"]').filter({ hasText: "Failure at 200 ns" })).toBeVisible();
  await expect(page.locator(".wave-banner:visible")).toHaveCount(0);
});

test("W8-A1 S-ANA by keyboard only: lanes, cursors, measure, expression, overlay, measure across runs, export and save", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const project = await createProject(page, "E2E Wave Keys Analog", "rc-transient");
  recordRun(project, { "waveforms.csv": corner("tt-27C-1.8V.csv"), "ss-125C-1.6V.csv": corner("ss-125C-1.6V.csv") }, { kind: "analog_simulation" });
  await start(page, project);
  await openByKeyboard(page, "waveforms.csv", "Analog");
  const analog = page.locator(".wave-analog:visible");
  const status = analog.locator(".wave-status");
  await expect(status).toHaveText("8 of 32 traces shown", { timeout: 30_000 });
  const cursor = analog.getByRole("slider");

  // Steps 2 and 3: the legend reads values at the cursor; two cursors give the difference.
  await tabTo(page, cursor);
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("c");
  for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowRight");
  await expect(analog.locator(".wave-readout")).toContainText(/Δx [\d.]+ [nµu]?s/);

  // Step 4: the measure panel and an expression trace.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("k");
  await expect(page.getByRole("table", { name: "Window statistics" })).toBeVisible();
  await page.keyboard.press("k");
  await tabTo(page, cursor, "Shift+Tab");
  await page.keyboard.press("x");
  await expect(analog.locator(".wave-expr-input")).toBeFocused();
  await page.keyboard.type("v(PWM)-v(FILTER)");
  await page.keyboard.press("Enter");
  await expect(status).toHaveText("9 of 33 traces shown");
  await pressOn(page, page.getByRole("button", { name: "Close expression field" }));

  // Step 5: overlay the other corner of the run, then measure across runs.
  const more = analog.locator('[data-tool="more"]:visible');
  const header = page.getByRole("button", { name: /^Panel menu, waveforms\.csv/ });
  await menuItem(page, (await more.count()) ? more : header, /^Overlay run/);
  const picker = page.getByRole("dialog", { name: "Overlay run" });
  await expect(picker.getByRole("checkbox").first()).toBeFocused();
  await page.keyboard.press("Space");
  await pressOn(page, picker.getByRole("button", { name: "Overlay", exact: true }));
  const runs = page.getByRole("group", { name: "Overlaid runs" });
  await expect(runs.locator('[data-run][data-status="ready"]')).toHaveCount(1);
  await pressOn(page, runs.getByRole("button", { name: "Measure across runs" }));
  await expect(page.locator("section.wave-across tbody tr")).toHaveCount(2);
  await pressOn(page, page.locator("section.wave-across").getByRole("button", { name: "Close table" }));

  // Step 6: export CSV and PNG and save the view.
  for (const item of ["CSV (whole trace)", S.export.image]) {
    const download = page.waitForEvent("download", { timeout: 30_000 });
    await menuItem(page, page.locator('[data-tool="export"]:visible'), item);
    expect((await download).suggestedFilename()).toMatch(/\.(csv|png)$/);
  }
  await saveByKeyboard(page);
  await expect.poll(() => Object.keys(savedViews(project)).length).toBe(1);

  // Tab through the analog viewer and out of it: no trap, every stop with a ring, targets of 24 px, 200 % zoom.
  await tabTo(page, cursor, "Shift+Tab");
  const rings: string[] = [];
  let left = false;
  for (let i = 0; i < 90 && !left; i++) {
    await page.keyboard.press("Tab");
    const at = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      const style = el ? getComputedStyle(el) : null;
      return { inside: !!el?.closest(".wave-analog"), name: (el?.getAttribute("aria-label") ?? el?.textContent ?? "").slice(0, 40),
        ring: !!style && ((style.outlineStyle !== "none" && parseFloat(style.outlineWidth) >= 1) || style.boxShadow !== "none") };
    });
    if (!at.inside) left = true; else if (!at.ring) rings.push(at.name);
  }
  expect(left, "Tab leaves the analog viewer").toBe(true);
  expect(rings, "a focus ring on every stop").toEqual([]);
  expect(await page.locator(".wave-analog:visible button:visible").evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect()).filter((b) => b.width < 23.5 || b.height < 23.5).length)).toBe(0);
  await page.setViewportSize({ width: 720, height: 450 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});
