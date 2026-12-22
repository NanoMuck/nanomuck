// FIX1: the layout defects of the digital viewer, in real Chromium (jsdom has no layout): the context menu's surface and
// placement in the three themes, label and value of each measurement together, a status line that cuts no value, a wide
// value elided in the middle, the pressed tools. The page is e2e/wave-fix1-harness, served under the production CSP.
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { expect, test, type Page } from "@playwright/test";
import { build } from "vite";
import { productionCsp, serveHarness } from "./wave-harness/harness";

test.describe.configure({ mode: "serial" });

const port = Number(process.env.SB_E2E_PORT ?? 8799);
const service = `http://127.0.0.1:${port}`;
const profile = process.env.SB_E2E_PROFILE ? resolve(process.env.SB_E2E_PROFILE) : join(tmpdir(), "sb-wave-e2e");
const harnessDir = join(profile, "wave-fix1", "harness");
const shots = process.env.SB_WAVE_SHOTS;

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

async function open(page: Page, theme = "dark", size = { width: 1280, height: 720 }): Promise<void> {
  await page.setViewportSize(size);
  await serveHarness(page, service, harnessDir, productionCsp(service));
  await page.goto(`${service}/__wave/index.html?theme=${theme}`);
  await expect(page.locator(".wave-row").first()).toBeVisible({ timeout: 30_000 });
}

/** Cursor A and, with Shift, cursor B at fractions of the pane's width; neither on an edge (snap is switched off). */
async function twoCursors(page: Page): Promise<void> {
  await page.locator('.wave-row[data-row="top.clk"]').click();
  await page.keyboard.press("s");
  const pane = (await page.locator(".wave-pane").boundingBox())!;
  await page.mouse.click(pane.x + pane.width * 0.213, pane.y + 150);
  await page.keyboard.down("Shift");
  await page.mouse.click(pane.x + pane.width * 0.871, pane.y + 150);
  await page.keyboard.up("Shift");
}

test("FIX1-1 the row menu has a surface and stays inside the window in dark, light and contrast", async ({ page }) => {
  for (const theme of ["dark", "light", "contrast"]) {
    await open(page, theme);
    const rows = page.locator(".wave-row");
    await rows.nth((await rows.count()) - 2).click({ button: "right" });
    const menu = page.locator(".wave-row-menu");
    await expect(menu).toBeVisible();
    const seen = await menu.evaluate((element) => {
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      const onTop = [8, box.height / 2, box.height - 8].every((dy) => element.contains(document.elementFromPoint(box.left + box.width / 2, box.top + dy)));
      return { background: style.backgroundColor, border: style.borderTopWidth, top: box.top, bottom: box.bottom, left: box.left, right: box.right, width: window.innerWidth, height: window.innerHeight, onTop };
    });
    expect(seen.background, theme).not.toBe("rgba(0, 0, 0, 0)");
    expect(seen.border, theme).toBe("1px");
    expect(seen.onTop, `${theme}: nothing is drawn over the menu`).toBe(true);
    expect(seen.top, theme).toBeGreaterThanOrEqual(7.5);
    expect(seen.left, theme).toBeGreaterThanOrEqual(7.5);
    expect(seen.bottom, theme).toBeLessThanOrEqual(seen.height - 7.5);
    expect(seen.right, theme).toBeLessThanOrEqual(seen.width - 7.5);
    if (shots) await page.screenshot({ path: join(shots, `menu-${theme}.png`) });
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  }
  // A window lower than the menu (the colours are one row of swatches, so it is about 190 px high): it fills the height and
  // scrolls inside, the rows stay where they were.
  await open(page, "dark", { width: 1000, height: 180 });
  await page.locator(".wave-row").nth(1).click({ button: "right" });
  const menu = page.locator(".wave-row-menu");
  const size = await menu.evaluate((element) => ({ top: element.getBoundingClientRect().top, bottom: element.getBoundingClientRect().bottom, scroll: element.scrollHeight, client: element.clientHeight }));
  expect(size.top).toBeGreaterThanOrEqual(7.5);
  expect(size.bottom).toBeLessThanOrEqual(172.5);
  expect(size.scroll).toBeGreaterThan(size.client);
  const first = (await page.locator(".wave-row").first().boundingBox())!.y;
  await menu.hover();
  await page.mouse.wheel(0, 200);
  await expect.poll(() => menu.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect((await page.locator(".wave-row").first().boundingBox())!.y).toBe(first);
});

test("FIX1-3 FIX1-5 FIX1-8 each value stands by its label; the value column and the pressed tool say what they show", async ({ page }) => {
  await open(page);
  await twoCursors(page);
  const tool = page.locator('[data-command="view.measure"]');
  const border = () => tool.evaluate((element) => getComputedStyle(element).borderTopColor);
  const idle = await border();
  await tool.click();
  await expect(tool).toHaveAttribute("aria-pressed", "true");
  expect(await border()).not.toBe(idle);
  await expect(page.locator(".wave-values-head")).toHaveText("Value at B");
  await expect(page.locator('.wave-measure [data-metric="period"] dd')).toHaveText("10 ns");
  await expect(page.locator('.wave-measure [data-metric="frequency"] dd')).toHaveText("100 MHz");
  const pairs = await page.locator(".wave-measure-row").evaluateAll((rows) => rows.map((row) => {
    const label = row.querySelector("dt")!.getBoundingClientRect();
    const value = row.querySelector("dd")!.getBoundingClientRect();
    return { left: label.left, right: value.right, top: label.top, gap: value.left - label.right };
  }));
  expect(pairs).toHaveLength(6);
  for (const [i, pair] of pairs.entries()) {
    expect(pair.gap).toBeGreaterThanOrEqual(2);
    expect(pair.gap).toBeLessThanOrEqual(8);
    const next = pairs[i + 1];
    if (next && Math.abs(next.top - pair.top) < 4) expect(next.left - pair.right, "the next label is clearly further away").toBeGreaterThanOrEqual(3 * pair.gap);
  }
  // The definitions are printed under the numbers, in view (the panel is not cut off).
  await expect(page.locator(".wave-measure-note")).toBeInViewport({ ratio: 1 });
  const panel = await page.locator(".wave-measure").evaluate((element) => ({ cut: element.scrollHeight - element.clientHeight, note: element.querySelector(".wave-measure-note")!.getBoundingClientRect().bottom, bottom: element.getBoundingClientRect().bottom }));
  expect(panel.cut).toBeLessThanOrEqual(1);
  expect(panel.note).toBeLessThanOrEqual(panel.bottom + 0.5);
  if (shots) await page.screenshot({ path: join(shots, "measure-dark.png") });
});

test("FIX1-4 the status line shows whole items only; +N more and the clock stay in view", async ({ page }) => {
  for (const width of [1280, 900, 620]) {
    await open(page, "dark", { width, height: 640 });
    await twoCursors(page);
    const read = () => page.locator(".wave-statusbar").evaluate((bar) => {
      const fit = bar.querySelector(".wave-fit")!.getBoundingClientRect();
      const items = [...bar.querySelectorAll(".wave-fit .wave-cursor-part, .wave-fit [data-pair]")].map((item) => {
        const box = item.getBoundingClientRect();
        const shown = box.top < fit.bottom - 1;
        return { text: item.textContent, pair: item.hasAttribute("data-pair"), shown, whole: !shown || (box.left >= fit.left - 0.5 && box.right <= fit.right + 0.5), gone: shown || box.top >= fit.bottom - 0.5 };
      });
      const frame = bar.getBoundingClientRect();
      const inside = (selector: string) => { const box = bar.querySelector(selector)?.getBoundingClientRect(); return box !== undefined && box.width > 0 && box.left >= frame.left - 0.5 && box.right <= frame.right + 0.5; };
      return { items, more: bar.querySelector(".wave-more")?.textContent ?? "", moreInside: inside(".wave-more"), clockInside: inside(".wave-clock"), height: frame.height };
    });
    await expect.poll(async () => { const state = await read(); return state.more === `+${15 - state.items.filter((item) => item.pair && item.shown).length} more`; }, { message: `${width}: the count includes what is out of view` }).toBe(true);
    const state = await read();
    for (const item of state.items) expect(item.whole && item.gone, `${width}: ${item.text}`).toBe(true);
    expect(state.items[0]!.shown, `${width}: cursor A stays`).toBe(true);
    expect(state.moreInside, `${width}: +N more`).toBe(true);
    expect(state.clockInside, `${width}: clock`).toBe(true);
    expect(state.height).toBeLessThanOrEqual(30);
    if (shots) await page.locator(".wave-statusbar").screenshot({ path: join(shots, `status-${width}.png`) });
  }
});

test("FIX1-6 a wide bus value is elided in the middle and shown whole on hover", async ({ page }) => {
  await open(page);
  const cell = page.locator('.wave-value[data-row^="top.acc_flat"]');
  const full = (await cell.textContent())!;
  const seen = await cell.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const head = element.querySelector(".wave-value-head")!;
    const tail = element.querySelector(".wave-value-tail")!.getBoundingClientRect();
    return { cut: head.scrollWidth > head.clientWidth, overflow: getComputedStyle(head).textOverflow, tailInside: tail.right <= box.right + 0.5 && tail.width > 0 };
  });
  expect(seen).toEqual({ cut: true, overflow: "ellipsis", tailInside: true });
  await cell.hover();
  const tip = page.locator(".wave-value-full");
  await expect(tip).toHaveText(full);
  const box = (await tip.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(1280);
});
