// FIX2: the defects an independent look found at commit 1184264, in real Chromium on the built UI (jsdom has no layout): the
// analog plot and measure panel with the console open at 1500 x 940 in the three themes, the settled level under a 2 % band,
// no editor actions on a waveform opened from the Explorer, whole status messages, the colour swatches of the row menu and no
// error for a trace that has no saved view. The RLC step response and the traces written into the project are SYNTHETIC.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { expect, test, type Page } from "@playwright/test";
import { build } from "vite";
import { productionCsp, serveHarness } from "./wave-harness/harness";
import { counter, createProject, openRun, recordRun, reopen } from "./wave-support";
import { runCommand } from "./support";

test.describe.configure({ mode: "serial" });

const port = Number(process.env.SB_E2E_PORT ?? 8799);
const service = `http://127.0.0.1:${port}`;
const profile = process.env.SB_E2E_PROFILE ? resolve(process.env.SB_E2E_PROFILE) : join(tmpdir(), "sb-wave-e2e");
const harnessDir = join(profile, "wave-fix2", "harness");
const shots = process.env.SB_WAVE_SHOTS;
const THEMES = ["dark", "light", "contrast"] as const;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  mkdirSync(harnessDir, { recursive: true });
  await build({
    configFile: false, root: join(dirname(fileURLToPath(import.meta.url)), "wave-fix1-harness"), base: "./", logLevel: "silent",
    plugins: [react()], define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: { outDir: harnessDir, emptyOutDir: true, target: "chrome105", assetsInlineLimit: 0, reportCompressedSize: false },
  });
});

test.afterAll(() => {
  rmSync(harnessDir, { recursive: true, force: true });
});

/** An under-damped step from 0 to 1 V: 52 % overshoot, inside 2 % of 1 V from about 305 us; sampled every 0.5 us to 500 us. */
function rlcStep(): string {
  const rows = ["time,v(in),v(out)"];
  for (let i = 0; i <= 1000; i += 1) {
    const t = i * 0.5e-6, after = t - 1e-6;
    const out = after > 0 ? 1 - Math.exp(-after / 77.9e-6) * Math.cos((2 * Math.PI * after) / 100e-6) : 0;
    rows.push(`${t.toExponential(4)},${after > 0 ? 1 : 0},${out.toFixed(6)}`);
  }
  return `${rows.join("\n")}\n`;
}

/** Switches the theme with the button of the status bar, as a person does, and waits until the canvas has drawn it. */
async function theme(page: Page, name: string): Promise<void> {
  const html = page.locator("html");
  for (let step = 0; step < 4 && (await html.getAttribute("data-theme")) !== name; step += 1) await page.locator(".statusbar .status-theme").click();
  await expect(html).toHaveAttribute("data-theme", name);
  await page.evaluate(async () => {
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined)));
  });
}

/** Relative luminance of a CSS colour, painted over white. */
const luminance = (page: Page, colour: string) => page.evaluate((value) => {
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  context.fillStyle = "white"; context.fillRect(0, 0, 1, 1);
  context.fillStyle = value; context.fillRect(0, 0, 1, 1);
  const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}, colour);

test("FIX2-1 FIX2-2 FIX2-3 FIX2-8 an analog trace at 1500 x 940 with the console open: readable, themed, compact, settled, no error", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1500, height: 940 });
  const project = await createProject(page, "E2E Wave Fix2 Analog", "rc-transient");
  recordRun(project, { "waveforms.csv": rlcStep() }, { kind: "analog_simulation" });
  const failed: string[] = [], views: number[] = [];
  page.on("console", (message) => { if (message.type() === "error" && /sbview|status of 4\d\d/i.test(`${message.text()} ${message.location().url}`)) failed.push(`${message.text()} ${message.location().url}`); });
  page.on("response", (response) => { if (response.url().includes("sbview")) views.push(response.status()); });
  await openRun(page, project, "waveforms.csv", "Analog");

  // FIX2-8: the trace has no saved view yet: the service answers without an error, and the console stays clean.
  await expect.poll(() => views.length).toBeGreaterThan(0);
  expect(views.filter((status) => status >= 400)).toEqual([]);

  await runCommand(page, "Go to Problems");
  const plot = page.locator('.wave-plot canvas[role="img"]:visible').first();
  await expect(plot).toBeVisible();
  const box = (await plot.boundingBox())!;
  const at = (fraction: number) => ({ x: box.x + 72 + fraction * (box.width - 72), y: box.y + box.height / 2 });
  await page.mouse.click(at(0.004).x, at(0.004).y);
  await page.keyboard.down("Shift");
  await page.mouse.click(at(0.9).x, at(0.9).y);
  await page.keyboard.up("Shift");
  await expect(page.locator(".wave-readout:visible")).toContainText(/v\(out\)/);
  await page.locator(".wave-legend-row").filter({ hasText: "v(out)" }).first().click();
  await page.getByRole("slider", { name: "Cursor time" }).focus();
  await page.keyboard.press("k");
  const panel = page.locator("section.wave-measure[data-kind]:visible");
  await expect(panel).toBeVisible();
  const kind = panel.getByLabel("Measurement");
  await kind.selectOption((await kind.locator("option").filter({ hasText: /^Edge/ }).first().getAttribute("value"))!);
  await panel.locator("label").filter({ hasText: /^Trace/ }).locator("select").selectOption({ label: "v(out)" });

  // FIX2-3: with cursor B near 450 us the output is inside the 2 % band, so there is a settled level and a settling time.
  await expect(panel).toContainText(/Span: cursor A [\d.]+ [nµ]?s to cursor B 4[3-6]\d(\.\d+)? µs/);
  await expect(panel).not.toContainText("No settled level");
  await expect(panel).toContainText(/Settling time\s*(29\d|30\d|31\d)(\.\d+)? µs/);

  // FIX2-2: the controls take at most two rows, "Close measure panel" shares one of them, and the panel keeps room.
  const rows = await panel.evaluate((element) => {
    const middle = (node: Element) => { const r = node.getBoundingClientRect(); return (r.top + r.bottom) / 2; };
    const selects = [...element.querySelectorAll("select")].map(middle);
    const close = [...element.querySelectorAll("button")].find((b) => /Close measure panel/.test(`${b.getAttribute("aria-label")} ${b.textContent}`))!;
    const lines: number[] = [];
    for (const y of [...selects, middle(close)].sort((a, b) => a - b)) if (lines.length === 0 || y - lines[lines.length - 1]! > 12) lines.push(y);
    return { lines: lines.length, closeShares: selects.some((y) => Math.abs(y - middle(close)) <= 12), height: element.getBoundingClientRect().height };
  });
  expect(rows.lines).toBeLessThanOrEqual(2);
  expect(rows.closeShares).toBe(true);
  expect(rows.height).toBeGreaterThanOrEqual(150);
  await expect(panel.getByText("Rise time", { exact: true })).toBeInViewport();

  for (const name of THEMES) {
    await theme(page, name);
    // FIX2-2: the native selects are drawn from the tokens of the theme, not as light system fields.
    for (const select of await panel.locator("select").all()) {
      const colours = await select.evaluate((element) => ({ back: getComputedStyle(element).backgroundColor, text: getComputedStyle(element).color }));
      const [back, text] = [await luminance(page, colours.back), await luminance(page, colours.text)];
      if (name === "light") expect(back, `${name} ${colours.back}`).toBeGreaterThan(0.7);
      else expect(back, `${name} ${colours.back}`).toBeLessThan(0.2);
      expect((Math.max(back, text) + 0.05) / (Math.min(back, text) + 0.05), `${name} select text`).toBeGreaterThanOrEqual(4.5);
    }
    if (shots) await page.screenshot({ path: join(shots, `analog-${name}.png`) });
  }
  await theme(page, "dark");
  expect(failed).toEqual([]);
});

test("FIX2-5 a waveform opened from the Explorer shows no editor actions; a source file keeps them", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 940 });
  const project = await createProject(page, "E2E Wave Fix2 Explorer");
  writeFileSync(join(project.root, "trace.vcd"), counter);
  writeFileSync(join(project.root, "waveforms.csv"), rlcStep());
  await reopen(page, project);
  const explorer = page.locator('[data-workspace-panel="explorer"]');
  const stripOf = (title: string) => page.locator(".tile-workspace .dv-tab").filter({ hasText: title }).locator("xpath=ancestor::*[contains(@class,'dv-groupview')][1]").getByTestId("panel-strip-actions");
  for (const file of ["trace.vcd", "waveforms.csv"]) {
    await explorer.getByText(file, { exact: true }).click();
    const strip = stripOf(file);
    await expect(strip.getByRole("button", { name: "Raw output" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Export", exact: true }).filter({ visible: true })).toHaveCount(1, { timeout: 30_000 });
    await expect(strip.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
    await expect(strip.getByRole("button", { name: /Simulate|RTL → SPICE|RC transient/ })).toHaveCount(0);
    // One way to save: the view, on its button or, in a tight strip, on the one menu of the header.
    const saveView = page.locator('[data-command="view.save"]:visible');
    if ((await saveView.count()) === 0) {
      await strip.getByRole("button", { name: /^Panel menu/ }).click();
      await expect(page.getByRole("menuitem", { name: /^Save/ })).toHaveCount(1);
      await expect(page.getByRole("menuitem", { name: /^Save view/ })).toBeVisible();
      await page.keyboard.press("Escape");
    } else await expect(saveView).toHaveCount(1);
  }
  await explorer.getByText("README.md", { exact: true }).click();
  await expect(stripOf("README.md").getByRole("button", { name: "Save", exact: true })).toHaveCount(1, { timeout: 30_000 });
});

test("FIX2-6 FIX2-7 a narrow viewer shows whole messages; the row menu colours are one row of swatches", async ({ page }) => {
  for (const name of THEMES) {
    await page.setViewportSize({ width: 620, height: 640 });
    await serveHarness(page, service, harnessDir, productionCsp(service));
    await page.goto(`${service}/__wave/index.html?theme=${name}`);
    await expect(page.locator(".wave-row").first()).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: /^Show bits of acc_flat/ }).click();
    const message = page.locator(".wave-statusbar .wave-message");
    await expect(message).toHaveText("Showing bits 63..0 of 80");
    const seen = await message.evaluate((element) => {
      const bar = element.closest(".wave-statusbar")!.getBoundingClientRect(), own = element.getBoundingClientRect();
      return { cut: element.scrollWidth - element.clientWidth, clipped: element.scrollHeight - element.clientHeight, inside: own.left >= bar.left - 0.5 && own.right <= bar.right + 0.5 && own.bottom <= bar.bottom + 0.5, bar: bar.height };
    });
    expect(seen, name).toMatchObject({ cut: 0, inside: true });
    expect(seen.clipped, name).toBeLessThanOrEqual(0);
    expect(seen.bar, name).toBeLessThanOrEqual(52);
    if (shots) await page.screenshot({ path: join(shots, `message-${name}.png`) });

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.locator(".wave-row").nth(2).click({ button: "right" });
    const menu = page.locator(".wave-row-menu");
    await expect(menu).toBeVisible();
    const swatches = menu.locator("[data-swatch]");
    await expect(swatches).toHaveCount(9);
    const drawn = await swatches.evaluateAll((nodes) => nodes.map((node) => ({ top: Math.round(node.getBoundingClientRect().top), colour: getComputedStyle(node, "::after").backgroundColor, name: node.textContent ?? "" })));
    expect(new Set(drawn.map((s) => s.top)).size, `${name}: one row`).toBe(1);
    expect(new Set(drawn.slice(1).map((s) => s.colour)).size, `${name}: eight colours`).toBe(8);
    for (const swatch of drawn) expect(swatch.name).toMatch(/colou?r/i);
    expect((await menu.boundingBox())!.height).toBeLessThanOrEqual(480);
    await swatches.nth(0).focus();
    await page.keyboard.press("ArrowRight");
    await expect(swatches.nth(1)).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(swatches.nth(0)).toBeFocused();
    if (shots) await page.screenshot({ path: join(shots, `swatches-${name}.png`) });
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  }
});
