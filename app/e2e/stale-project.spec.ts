import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { openWorkflow } from "./support";
import { createProject } from "./wave-support";

// The forms of the window (the clock and die area of the ASIC flow, the analysis of an analog project) change one value of the
// project file. What else is in that file stays: text saved in the editor before, and text another program wrote.
const editor = (page: Page) => page.locator('[data-workspace-panel="design"] .monaco-editor').first();
const unsaved = (page: Page) => page.locator(".dv-tab").filter({ hasText: "•" });
const toast = (page: Page) => page.locator(".toast");

/** The person writes `next` into the project file with the app's own editor and saves it with Ctrl+S. */
async function writeInEditor(page: Page, file: string, next: string) {
  await page.locator(`[data-workspace-panel="explorer"] .tree-row[title="${file}"]`).click();
  await expect(editor(page).locator(".view-lines")).toContainText("schemaVersion", { timeout: 30_000 });
  await expect(async () => { await editor(page).locator(".view-lines").click(); await expect(editor(page).locator(":focus")).toHaveCount(1, { timeout: 500 }); }).toPass({ timeout: 15_000 });
  await page.evaluate(text => navigator.clipboard.writeText(text), next);
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+v");
  await expect(unsaved(page)).toHaveCount(1);
  await page.keyboard.press("Control+s");
  await expect(unsaved(page)).toHaveCount(0);
}
/** The timing file of the project sets the clock too, so the window asks before it changes both. */
const both = (page: Page) => page.getByRole("dialog", { name: "Change the clock to 12 ns?" }).getByRole("button", { name: "Change both" }).click();
const flow = async (page: Page) => {
  await openWorkflow(page, "Implement", "ASIC flow");
  const panel = page.locator(".flow-panel");
  await expect(panel).toBeVisible({ timeout: 20_000 });
  return panel;
};

test.beforeEach(async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseURL });
});

test("settings saved in the editor survive Apply constraints and the performance settings", async ({ page }) => {
  const project = await createProject(page, "Stale Asic");
  const read = () => JSON.parse(readFileSync(project.descriptorPath, "utf8"));
  const next = read();
  next.asic.overrides = { FP_CORE_UTIL: 33, PL_TARGET_DENSITY_PCT: 40 };
  await writeInEditor(page, basename(project.descriptorPath), JSON.stringify(next, null, 2) + "\n");
  const panel = await flow(page);
  await panel.getByLabel("Clock period").fill("12");
  await panel.getByRole("button", { name: "Apply constraints" }).click();
  await both(page);
  await expect.poll(() => read().asic.clock.periodNs, { timeout: 15_000 }).toBe(12);
  expect(read().asic.overrides).toEqual(next.asic.overrides);
  await expect(editor(page).locator(".view-lines")).toContainText('"periodNs": 12'); // the open project file shows what was saved
  await expect(unsaved(page)).toHaveCount(0);
  await panel.getByLabel("Build thread limit").fill("2");
  await panel.getByRole("button", { name: "Save performance settings" }).click();
  await expect.poll(() => read().asic.resources?.threads, { timeout: 15_000 }).toBe(2);
  expect(read().asic).toMatchObject({ overrides: next.asic.overrides, clock: { periodNs: 12 } });
});

test("settings saved in the editor survive Save analysis settings", async ({ page }) => {
  const project = await createProject(page, "Stale Analog", "rc-transient");
  const read = () => JSON.parse(readFileSync(project.descriptorPath, "utf8"));
  await writeInEditor(page, basename(project.descriptorPath), JSON.stringify({ ...read(), name: "Renamed by me" }, null, 2) + "\n");
  const form = page.locator("details.analog-workbench");
  await form.locator("summary").click();
  await form.getByLabel("Step").fill("20n");
  await page.getByRole("button", { name: "Save analysis settings" }).click({ timeout: 10_000 });
  await expect.poll(() => read().analog.analysis.step, { timeout: 15_000 }).toBe("20n");
  expect(read().name).toBe("Renamed by me");
});

test("settings another program wrote are read again, not overwritten, and the next try counts", async ({ page }) => {
  const project = await createProject(page, "Outside Change");
  const read = () => JSON.parse(readFileSync(project.descriptorPath, "utf8"));
  const panel = await flow(page);
  const changed = read();
  changed.asic.overrides = { FP_CORE_UTIL: 33 };
  writeFileSync(project.descriptorPath, JSON.stringify(changed, null, 2) + "\n");
  await panel.getByLabel("Clock period").fill("12");
  const sdc = join(dirname(project.descriptorPath), changed.asic.sdc), before = readFileSync(sdc, "utf8");
  await panel.getByRole("button", { name: "Apply constraints" }).click();
  await both(page);
  await expect(toast(page)).toContainText("The project file was changed outside this form");
  expect(read()).toEqual(changed);
  await expect.poll(() => readFileSync(sdc, "utf8")).toBe(before); // the timing file goes back with the settings
  await panel.getByLabel("Clock period").fill("12");
  await panel.getByRole("button", { name: "Apply constraints" }).click();
  await both(page);
  await expect.poll(() => read().asic.clock.periodNs, { timeout: 15_000 }).toBe(12);
  expect(read().asic.overrides).toEqual({ FP_CORE_UTIL: 33 });
});
