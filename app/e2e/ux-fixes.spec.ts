import { chooseExample } from "./start-card";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { runCommand } from "./support";
import { counter, createProject as waveProject, openRun, recordRun } from "./wave-support";

// Usability findings of the 2026-11-30 look at the redesigned shell (ux-1 to ux-7 and three seen by the owner),
// checked on what the browser draws. Hermetic: no runtime, no tools; the failed build is a recorded fixture.
const repo = resolve(process.cwd(), "..");
const python = join(repo, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
type Project = { root: string; descriptorPath: string };

async function createProject(page: Page, name: string): Promise<Project> {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Create project" })).toBeEnabled({ timeout: 30_000 });
  await chooseExample(page, "counter");
  await page.getByLabel("Project name").fill(name);
  await page.locator(".path-input input").fill(mkdtempSync(join(tmpdir(), "sb-e2e-")));
  const response = page.waitForResponse(response => response.url().endsWith("/api/v1/projects") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Create project" }).click();
  const project = await (await response).json() as Project;
  await expect(page.locator(".tile-workspace .dv-tab").first()).toBeVisible({ timeout: 30_000 });
  return project;
}

async function failedBuild(page: Page, project: Project): Promise<string> {
  const id = `asic-ux${Math.random().toString(36).slice(2, 8)}`;
  execFileSync(python, [join(repo, "scripts", "make_pipeline_fixture.py"), project.descriptorPath, "real-timing-failure", "--id", id], { encoding: "utf-8" });
  await page.request.post("/api/v1/projects/open", { data: { descriptorPath: project.descriptorPath } });
  await page.reload();
  await expect(page.locator(".tile-workspace .dv-tab").first()).toBeVisible({ timeout: 30_000 });
  return id;
}

/** The titles cut off in a strip whose tab list still has room to draw them whole. */
const cutWithRoom = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".tile-workspace .dv-groupview:not(.dv-edge-collapsed):not(.dv-groupview-header-vertical)")].flatMap(group => {
  const list = group.querySelector<HTMLElement>(".dv-tabs-container");
  if (!list || !group.offsetWidth) return [];
  const tabs = [...list.querySelectorAll<HTMLElement>(".dv-tab")];
  const used = tabs.reduce((sum, tab) => sum + tab.getBoundingClientRect().width, 0);
  const strip = group.querySelector<HTMLElement>(".dv-tabs-and-actions-container")!;
  const actions = strip.querySelector<HTMLElement>(".dv-right-actions-container");
  const room = strip.clientWidth - (actions?.offsetWidth ?? 0) - used;
  return tabs.flatMap(tab => {
    const title = tab.querySelector<HTMLElement>(".dv-default-tab-content");
    if (!title) return [];
    const missing = title.scrollWidth - title.clientWidth;
    return missing > 0 && missing <= room ? [`${title.textContent}: ${missing}px cut, ${Math.round(room)}px free (tab ${Math.round(tab.offsetWidth)}px, strip ${strip.clientWidth}px)`] : [];
  });
}));

test("tab titles are whole while their strip has room for them", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1500, height: 940 });
  await createProject(page, "Ux tab titles");
  for (const title of ["Project overview", "Problems & run history"]) await runCommand(page, `Go to ${title}`);
  for (const size of [{ width: 1500, height: 940 }, { width: 2000, height: 1100 }, { width: 1100, height: 720 }]) {
    await page.setViewportSize(size);
    await expect.poll(() => cutWithRoom(page), { timeout: 8_000, message: `${size.width}x${size.height}` }).toEqual([]);
  }
  await page.screenshot({ path: test.info().outputPath("tabs.png") });
});

test("a failed build: the Journey names the check, and Problems dates the run in the one date form", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1500, height: 940 });
  const project = await createProject(page, "Ux failed build");
  await failedBuild(page, project);
  await runCommand(page, "Go to Project overview");
  const journey = page.getByRole("region", { name: "Journey" });
  const row = journey.getByRole("row").filter({ hasText: /ASIC|chip/i, hasNotText: "Timing before layout" }).first();
  await expect(row).toContainText("Setup timing", { timeout: 30_000 });
  await runCommand(page, "Go to Problems & run history");
  const dock = page.getByRole("region", { name: "Problems and runs" });
  const finding = dock.locator("li.problem").filter({ hasText: "Setup timing failed" });
  await expect(finding).toHaveCount(1, { timeout: 30_000 });
  await page.screenshot({ path: test.info().outputPath("failed.png") });
  await expect(dock.locator("ul.problem-list")).not.toContainText("UTC");
  await dock.getByRole("button", { name: /^History/ }).click();
  await expect(dock.locator("table.run-table")).not.toContainText("UTC");
});

test("the command palette keeps the keyboard's row in view, and a dialog keeps the workspace's shortcuts out", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1100, height: 720 });
  await createProject(page, "Ux keys");
  await page.keyboard.press("Control+Shift+P");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  const input = palette.getByRole("combobox", { name: "Command" });
  await expect(input).toBeFocused();
  for (let step = 0; step < 25; step++) await page.keyboard.press("ArrowDown");
  const active = palette.getByRole("option", { selected: true });
  await expect(input).toHaveAttribute("aria-activedescendant", (await active.getAttribute("id"))!);
  const inView = () => active.evaluate(row => { const a = row.getBoundingClientRect(), b = row.parentElement!.getBoundingClientRect(); return a.top >= b.top - 1 && a.bottom <= b.bottom + 1; });
  expect(await inView()).toBe(true);
  await page.keyboard.press("Escape");

  // Project settings with an edit in it: F5, the palette and the stage keys wait for the dialog.
  await runCommand(page, "Project settings");
  const settings = page.getByRole("dialog", { name: "Project settings" });
  const field = settings.locator('input[type="text"]:visible:not([readonly])').first();
  await field.fill(`${await field.inputValue()}_edited`);
  const typed = await field.inputValue();
  // This project's runs only: other specs start theirs on the same service at the same time.
  const jobs = async () => ((await (await page.request.get("/api/v1/jobs")).json()) as { projectName: string }[]).filter(job => job.projectName === "Ux keys").length;
  const before = await jobs();
  const stage = page.locator('nav[aria-label="Stages"] [aria-current="step"]');
  const stageBefore = await stage.textContent();
  for (const key of ["Control+Shift+P", "F5", "Alt+3", "Control+Shift+M"]) await page.keyboard.press(key);
  await page.waitForTimeout(500);
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(field).toHaveValue(typed);
  expect(await jobs()).toBe(before);
  expect(await stage.textContent()).toBe(stageBefore);
  await page.keyboard.press("Escape");
  await settings.getByRole("button", { name: "Discard changes" }).click();
  await expect(settings).toBeHidden();
  await page.keyboard.press("Alt+3"); // with no dialog the same key works again
  await expect(stage).toContainText("Build");
});

test("Setup and health keeps what Health was doing while Setup is on screen", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1500, height: 940 });
  await createProject(page, "Ux health");
  await runCommand(page, "Go to Setup and health");
  const switcher = page.getByRole("group", { name: "Setup and health view" });
  await switcher.getByRole("button", { name: "Health" }).click();
  const health = page.getByRole("region", { name: "Diagnostics and repair" });
  await health.getByRole("button", { name: "Preview what would be saved" }).click();
  const again = health.getByRole("button", { name: "Preview again" });
  await expect(again).toBeVisible({ timeout: 60_000 });
  const height = () => health.evaluate(node => node.getBoundingClientRect().height);
  const drawn = await height();
  await switcher.getByRole("button", { name: "Setup" }).click();
  await expect(health).toBeHidden();
  await switcher.getByRole("button", { name: "Health" }).click();
  await expect(again).toBeVisible(); // the prepared preview is still there
  expect(Math.abs((await height()) - drawn)).toBeLessThan(drawn * 0.2);
});

const shown = (page: Page, panel: string) => page.locator(`.tile-content[data-workspace-panel="${panel}"]`);

test("Expand after a click in a file row: the same key and Escape both bring the other panels back", async ({ page }) => {
  await createProject(page, "UX expand");
  const row = page.locator(".tile-content .tree-row").filter({ hasText: /^README\.md$/ });
  await row.click();
  const files = page.locator(".tile-content").filter({ has: page.locator(".tree-row") }).first();
  await expect(files).toBeVisible();
  for (const back of ["Control+m", "Escape"]) {
    const before = (await files.boundingBox())!.width;
    await page.keyboard.press("Control+m");
    await expect.poll(async () => { const box = await files.isVisible() ? await files.boundingBox() : null; return box === null || box.width > before * 2; }, { message: "one panel fills the workspace" }).toBe(true);
    await page.keyboard.press(back);
    await expect.poll(async () => Math.round((await files.boundingBox())?.width ?? 0), { message: `${back} restores` }).toBe(Math.round(before));
  }
});

test("a waveform is drawn in an enlarged panel, and one opened from an enlarged Results comes to the front", async ({ page }) => {
  const project = await waveProject(page, "UX enlarged wave");
  recordRun(project, { "wave.vcd": counter });
  await openRun(page, project);
  const doc = page.locator(".wave-doc"), tab = (name: string | RegExp) => page.locator(".dv-tab").filter({ hasText: name }).first();
  await expect(doc).toBeVisible();
  // Enlarge the editor, then bring the waveform to the front of the same group.
  await tab("wave.vcd").click();
  await page.locator(".dv-tab").filter({ hasNotText: "wave.vcd" }).and(page.locator(".dv-groupview:not(.dv-groupview-edge) .dv-tab")).first().click();
  await expect(doc).toBeHidden();
  await runCommand(page, "Expand panel");
  await expect(page.locator(".tile-workspace.tile-expanded")).toHaveCount(1);
  await tab("wave.vcd").click();
  await expect(doc).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".tile-workspace.tile-expanded")).toHaveCount(0);
  // Enlarge Results and open the waveform from there.
  await runCommand(page, "Go to Results");
  const results = shown(page, "results");
  await results.locator("input").first().click();
  await page.keyboard.press("Control+m");
  await expect(page.locator(".tile-workspace.tile-expanded")).toHaveCount(1);
  await results.getByRole("button", { name: /^wave\.vcd/ }).first().click();
  await expect(page.locator(".tile-workspace.tile-expanded")).toHaveCount(0);
  await expect(doc).toBeVisible();
});

test("a message never lies on the buttons of the lesson strip", async ({ page }) => {
  await createProject(page, "UX message");
  await runCommand(page, "Learn the IDE");
  await page.getByRole("button", { name: /^Find your way/ }).click();
  await page.getByRole("button", { name: /^(Start|Continue) this lesson$/ }).click();
  const strip = page.locator(".tour-strip");
  await expect(strip).toBeVisible();
  await runCommand(page, "Latest gate schematic", "View");
  const toast = page.locator(".toast");
  await expect(toast).toContainText("No synthesis netlist yet", { timeout: 30_000 });
  await expect(toast).toHaveAttribute("role", "alert");
  await expect.poll(async () => {
    const [box, row] = [(await toast.boundingBox())!, (await strip.boundingBox())!];
    return Math.round(row.y - (box.y + box.height));
  }, { message: "the message stands above the strip" }).toBeGreaterThanOrEqual(0);
});

test("waveform keys work after a click in the waves: two cursors, then the period of the clock", async ({ page }) => {
  const project = await waveProject(page, "UX wave keys");
  recordRun(project, { "wave.vcd": counter });
  await openRun(page, project);
  const doc = page.locator(".wave-doc:visible");
  const waves = (await page.getByRole("img", { name: /Simulation waveform/ }).first().boundingBox())!;
  await page.mouse.click(waves.x + waves.width * 0.3, waves.y + 40);
  await page.keyboard.press("f");
  await doc.locator('[role="option"]').filter({ hasText: /clk/ }).first().click();
  await page.mouse.click(waves.x + waves.width * 0.3, waves.y + 40);
  await page.keyboard.press("Shift+ArrowRight"); // the next rising edge, as the lesson says
  await page.keyboard.press("c");
  await page.keyboard.press("k");
  await expect(doc.locator('.wave-measure [data-metric="period"] dd')).toHaveText("10 ns", { timeout: 10_000 });
});
