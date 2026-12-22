// W6, docs/WAVEFORM_V2.md 7.5 for what W6 adds: the tools in the dock strip, the Export menu, the analog file tools, the
// failure action and its banner. Names, focus order by Tab and Shift+Tab without a trap, a keyboard path to each action,
// targets, focus ring and text contrast in the three themes, forced colours, reduced motion and 200 % zoom. The failure
// events answer and the failing log are SYNTHETIC (milestone W7 owns the route). What a screen reader says is not asserted.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { S } from "../src/wave/ui/strings";
import { counter, createProject, openRun, recordRun, reopen, savedViews } from "./wave-support";
import { runCommand } from "./support";

const LOG = ["[synthetic] %Error: counter_tb.v:41: Assertion failed in counter_tb: count mismatch at 200 ns", "[synthetic] Aborting..."];
const THEMES = ["dark", "light", "contrast"] as const;

const focused = (page: Page) => page.evaluate(() => {
  const el = document.activeElement as HTMLElement;
  const box = el.getBoundingClientRect(), style = getComputedStyle(el);
  return {
    name: el.getAttribute("aria-label") ?? el.textContent ?? "", x: box.x, inTools: el.closest(".wave-toolbar") !== null,
    ring: style.outlineStyle !== "none" && parseFloat(style.outlineWidth) >= 2,
  };
});

async function targets(buttons: Locator): Promise<void> {
  for (const button of await buttons.all()) {
    await expect(button).toHaveAccessibleName(/\S/);
    const box = (await button.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(24);
    expect(box.height).toBeGreaterThanOrEqual(24);
  }
}

/** Opens a menu button with Enter, walks it, closes it with Escape (focus returns) and leaves it with Tab (no trap). */
async function menuByKeyboard(page: Page, button: Locator, name: string | RegExp): Promise<void> {
  const menu = page.getByRole("menu", { name });
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(button).toHaveAttribute("aria-expanded", "true");
  const items = menu.locator('[role^="menuitem"]:not([aria-disabled="true"])');
  await expect(items.first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(1)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(button).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(items.first()).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(menu).toHaveCount(0);
}

/** The WCAG contrast of each match: its text (or `outlineColor`) over the backgrounds behind it, composited in the page. */
const contrasts = (page: Page, selector: string, property: "color" | "outlineColor" = "color") => page.evaluate(([query, name]) => {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  const paint = (colours: string[]) => {
    context.clearRect(0, 0, 1, 1);
    for (const colour of colours) { context.fillStyle = colour; context.fillRect(0, 0, 1, 1); }
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
  };
  const light = (rgb: number[]) => rgb.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
  return [...document.querySelectorAll<HTMLElement>(query!)]
    .filter((el) => el.getClientRects().length > 0 && el.getAttribute("aria-disabled") !== "true" && !(el as HTMLButtonElement).disabled)
    .map((el) => {
      const behind: string[] = [];
      for (let node: Element | null = name === "outlineColor" ? el.parentElement : el; node; node = node.parentElement) behind.unshift(getComputedStyle(node).backgroundColor);
      const back = paint(["white", ...behind]);
      const front = paint(["white", ...behind, getComputedStyle(el)[name as "color"]]);
      const [a, b] = [light(front), light(back)].sort((p, q) => q - p) as [number, number];
      return { what: `${query} ${(el.textContent ?? "").slice(0, 30)}`, ratio: Math.round(((a + 0.05) / (b + 0.05)) * 100) / 100, front: front.join(), back: back.join() };
    });
}, [selector, property] as const);

async function readable(page: Page, theme: string, selector: string, floor = 4.5, property: "color" | "outlineColor" = "color"): Promise<void> {
  const found = await contrasts(page, selector, property);
  expect(found.length, `${theme}: ${selector} is on screen`).toBeGreaterThan(0);
  expect(found.filter((entry) => entry.ratio < floor), `${theme}: below ${floor}:1`).toEqual([]);
}

/** Switches the theme with the button of the status bar, as a person does, and waits for the colour transitions to finish. */
async function theme(page: Page, name: string): Promise<void> {
  const html = page.locator("html");
  for (let step = 0; step < 4 && (await html.getAttribute("data-theme")) !== name; step += 1) await page.locator(".statusbar .status-theme").click();
  await expect(html).toHaveAttribute("data-theme", name);
  await page.evaluate(async () => {
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined)));
  });
}

test("W6 7.5: the strip tools have names, targets, the focus order on screen and no trap; the menus work by keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const project = await createProject(page, "E2E Wave Access Strip");
  recordRun(project, { "wave.vcd": counter });
  await openRun(page, project);
  const toolbar = page.locator(".dv-tabs-and-actions-container").getByRole("toolbar", { name: S.toolbar });
  await expect(toolbar).toBeVisible();
  const buttons = toolbar.getByRole("button");
  const count = await buttons.count();
  expect(count).toBeGreaterThanOrEqual(7);
  await targets(buttons);

  // Tab walks the strip from left to right, then leaves it for the tools of the viewer document; Shift+Tab walks back.
  await buttons.first().focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  const walk = [await focused(page)];
  for (let step = 1; step < count; step += 1) { await page.keyboard.press("Tab"); walk.push(await focused(page)); }
  expect(walk.filter((stop) => !stop.inTools || !stop.ring)).toEqual([]);
  expect(walk.map((stop) => stop.x)).toEqual([...walk.map((stop) => stop.x)].sort((a, b) => a - b));
  expect(new Set(walk.map((stop) => stop.x)).size).toBe(count);
  await page.keyboard.press("Tab");
  expect((await focused(page)).inTools).toBe(false);
  await expect(page.getByRole("button", { name: "Cross-probe", exact: true })).toBeFocused();
  for (let step = 0; step < count; step += 1) await page.keyboard.press("Shift+Tab");
  await expect(buttons.first()).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  expect((await focused(page)).inTools).toBe(false);

  await menuByKeyboard(page, toolbar.getByRole("button", { name: S.export.menu, exact: true }), S.export.menu);
  // In the dock the viewer draws no menu of its own: its other commands are on the one menu of the header, the panel menu.
  await expect(toolbar.getByRole("button", { name: S.strip.more })).toHaveCount(0);
  const panelMenu = page.getByRole("button", { name: /^Panel menu, wave\.vcd/ });
  await menuByKeyboard(page, panelMenu, /^Panel menu, wave\.vcd/);
  await panelMenu.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu", { name: /^Panel menu, wave\.vcd/ }).getByRole("menuitem", { name: /^Shortcuts/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panelMenu).toBeFocused();

  // Follow and Save view by keyboard.
  const cross = page.getByRole("button", { name: "Cross-probe", exact: true });
  await cross.focus();
  await page.keyboard.press("Enter");
  const follow = toolbar.getByRole("button", { name: S.follow.toggle });
  await follow.focus();
  await page.keyboard.press("Space");
  await expect(follow).toHaveAttribute("aria-pressed", "true");
  await toolbar.locator('[data-command="view.save"]').focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => Object.keys(savedViews(project))).toEqual(["wave.vcd.sbview.json"]);
});

test("W6 7.5: S-FAIL by keyboard, then contrast, forced colours, reduced motion and 200 % zoom", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const project = await createProject(page, "E2E Wave Access Failure");
  recordRun(project, { "wave.vcd": counter }, { status: "failed", logs: LOG });
  await page.route("**/api/v1/jobs/*/sim-events", (route) => route.fulfill({
    json: { time: { value: "200", unit: "ns", source: "message" }, message: "count mismatch", signals: ["TOP.counter_tb.count"] },
  }));
  await reopen(page, project);
  await runCommand(page, "Run review");
  const action = page.getByRole("button", { name: S.failure.open }).first();
  await expect(action).toBeVisible({ timeout: 30_000 });
  await targets(page.getByRole("button", { name: S.failure.open }));
  for (const name of THEMES) { await theme(page, name); await readable(page, name, ".review-failure button"); }
  await theme(page, "dark");
  await action.focus();
  await page.keyboard.press("Enter");
  const banner = page.locator(".wave-banner:visible");
  await expect(banner).toContainText("Failed at 200 ns: count mismatch (time from message)");
  await expect(banner).toHaveAttribute("role", "status");
  await expect(page.locator(".wave-doc:visible .wave-cursor-text")).toHaveText("Cursor 200 ns");
  const dismiss = banner.getByRole("button", { name: S.focus.dismiss });
  await targets(banner.getByRole("button"));

  // Text of the tools, the banner, its button and the menu rows: 4.5:1 in every theme; the focus ring 3:1.
  const exportButton = page.locator('[data-tool="export"]:visible');
  for (const name of THEMES) {
    await theme(page, name);
    await readable(page, name, ".wave-toolbar .wave-tool");
    await readable(page, name, ".wave-banner-text, .wave-banner .wave-tool");
    await exportButton.focus();
    await page.keyboard.press("Enter");
    await readable(page, name, ".ui-menu-pop .ui-menu-label");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await readable(page, name, ".wave-tool:focus-visible", 3, "outlineColor");
  }
  await theme(page, "dark");

  // Forced colours keep a visible focus ring; reduced motion leaves no animation or transition in the wave parts.
  await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
  await exportButton.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(exportButton).toBeFocused();
  expect((await focused(page)).ring).toBe(true);
  const moving = await page.evaluate(() => [...document.querySelectorAll(".wave-root, .wave-root *, .wave-strip-host *")]
    .filter((el) => { const style = getComputedStyle(el); return style.animationName !== "none" || style.transitionDuration.split(",").some((d) => parseFloat(d) > 0); }).length);
  expect(moving).toBe(0);
  await page.emulateMedia({ forcedColors: "none", reducedMotion: "no-preference" });

  await dismiss.focus();
  await page.keyboard.press("Enter");
  await expect(banner).toHaveCount(0);

  // The Problems panel offers the same action by keyboard.
  await runCommand(page, "Go to Problems");
  const again = page.locator(".problem .review-failure:visible button").first();
  await expect(again).toHaveAccessibleName(S.failure.open, { timeout: 30_000 });
  await targets(page.locator(".problem .review-failure:visible button"));
  for (const name of THEMES) { await theme(page, name); await readable(page, name, ".problem .review-failure button"); }
  await theme(page, "dark");
  await again.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".wave-banner:visible")).toContainText("Failed at 200 ns");

  // 200 % zoom of a 1440 x 900 window: no sideways page scroll, and the export tools are still reachable.
  await page.setViewportSize({ width: 720, height: 450 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  // The commands are on the Export button where the strip has room for it, else on the one menu of the header: by keyboard.
  const zoomed = page.getByRole("button", { name: /^Panel menu, wave\.vcd/ });
  await expect(async () => {
    const entry = (await exportButton.count()) > 0 ? exportButton : zoomed;
    await entry.focus({ timeout: 2_000 });
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitem", { name: S.export.image })).toBeVisible({ timeout: 2_000 });
    await page.keyboard.press("Escape");
    await expect(entry).toBeFocused({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
});

test("W6 7.5: the file tools of the analog document have names, targets, a keyboard path and readable text", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const project = await createProject(page, "E2E Wave Access Analog", "rc-transient");
  recordRun(project, { "waveforms.csv": `time,v(in),v(out)\n${Array.from({ length: 101 }, (_, i) => `${i * 1e-5},${i ? 2 : 0},${1 - Math.exp(-i / 10)}`).join("\n")}\n` }, { kind: "analog_simulation" });
  await openRun(page, project, "waveforms.csv", "Analog");
  const tools = page.getByRole("group", { name: S.export.toolbar });
  await targets(tools.getByRole("button"));
  const save = tools.locator('[data-command="view.save"]');
  const exportButton = tools.getByRole("button", { name: S.export.menu, exact: true });
  await save.focus();
  await page.keyboard.press("Tab");
  await expect(exportButton).toBeFocused();
  expect((await focused(page)).ring).toBe(true);
  await page.keyboard.press("Shift+Tab");
  await expect(save).toBeFocused();
  await menuByKeyboard(page, exportButton, S.export.menu);
  for (const name of THEMES) { await theme(page, name); await readable(page, name, ".wave-analog-files .wave-tool"); }
  await theme(page, "dark");
  await save.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => Object.keys(savedViews(project)).length).toBe(1);
});
