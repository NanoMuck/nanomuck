import { chooseExample } from "./start-card";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { measure, MINIMUM, paneCap, type Measured } from "./measure";

// The four-region layout (docs/UI_DESIGN_V2.md section 1) in the real UI against a real daemon: with everything open there are at most
// 5 panes from 1252 px wide, 4 from 892, 3 from 608 and 1 below, none under its minimum, no horizontal overflow, one group per region.
// A project with recorded runs (scripts/make_pipeline_fixture.py) gives the Results and the Pipeline something to show.

const repo = resolve(process.cwd(), "..");
const python = resolve(repo, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
const panelOf = (page: Page, id: string) => page.locator(`[data-workspace-panel="${id}"]`);
const tabOf = (page: Page, title: string) => page.locator(".tile-workspace .dv-tab").filter({ hasText: title });
/** The tab of a recorded output: its title says the file and the time of the run, its tooltip names the run. */
const outputTab = (page: Page, file: string, job: string) => tabOf(page, `${file} · `).filter({ has: page.locator(`[title*="${job}"]`) });

type Project = { root: string; descriptorPath: string; descriptor: { asic?: unknown } };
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

/** Two recorded RTL-to-GDS runs and a run with two plain outputs (documents to open). */
async function recordRuns(page: Page, project: Project) {
  // A job id of its own: the daemon keeps one registry of run ids, so two tests must not share one.
  const job = `sim-regions-${Math.random().toString(36).slice(2, 8)}`;
  for (const [kind, id] of [["passing", "run-pass"], ["timing-failure", "run-fail"]] as const)
    execFileSync(python, [join(repo, "scripts", "make_pipeline_fixture.py"), project.descriptorPath, kind, "--id", id], { encoding: "utf-8" });
  const directory = join(project.root, ".wafersmith", "runs", job);
  mkdirSync(directory, { recursive: true });
  for (const name of ["first.txt", "second.txt"]) writeFileSync(join(directory, name), `Recorded output ${name}`);
  writeFileSync(join(directory, "job.json"), JSON.stringify({
    id: job, kind: "simulation", status: "succeeded", projectRoot: project.root, projectName: "Regions",
    createdAt: "2026-11-25T00:00:00Z",
    artifacts: ["first.txt", "second.txt"].map(name => ({ name, path: `.wafersmith/runs/${job}/${name}`, mediaType: "text/plain" })),
  }));
  await page.request.post("/api/v1/projects/open", { data: { descriptorPath: project.descriptorPath } });
  return job;
}

async function goToPanel(page: Page, title: string) {
  await page.keyboard.press("Control+Shift+P");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByLabel("Command", { exact: true }).fill(`Go to ${title}`);
  await palette.getByRole("option").filter({ hasText: `Go to ${title}` }).first().click();
}


/** Brings the Results to the front and waits until it lists the recorded outputs (its first load can be empty or slow when the runs were written just before). */
async function showResults(page: Page) {
  await tabOf(page, "Results").click();
  const results = panelOf(page, "results");
  await expect(results).toBeVisible();
  await expect(async () => {
    if (await results.getByText(/^0 (matching )?outputs/).isVisible()) await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(results).toContainText(/[1-9]\d* matching outputs?/, { timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
}

/** Groups whose front tab is cut off: it neither sits whole in its tab list nor, when it is wider, starts at its left edge. */
async function cutFrontTabs(page: Page): Promise<string[]> {
  return page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".tile-workspace .dv-groupview")].flatMap(group => {
    const tab = group.querySelector<HTMLElement>(".dv-tabs-container .dv-tab.dv-active-tab");
    const list = tab?.closest<HTMLElement>(".dv-tabs-container");
    if (!tab || !list || !list.offsetWidth || !tab.offsetWidth) return [];
    const shown = list.getBoundingClientRect(), front = tab.getBoundingClientRect();
    const whole = front.left >= shown.left - 1 && front.right <= shown.right + 1;
    return whole || (front.width > shown.width && Math.abs(front.left - shown.left) <= 1) ? [] : [`${tab.textContent} ${Math.round(front.left)}..${Math.round(front.right)} in ${Math.round(shown.left)}..${Math.round(shown.right)}`];
  }));
}

async function openEverything(page: Page, project: Project) {
  const titles = ["Project overview", "Run output", "Problems & run history", "Results", "Setup and health", "Design suite",
    ...(project.descriptor.asic ? ["ASIC flow", "RTL to GDS pipeline"] : [])];
  for (const title of titles) await goToPanel(page, title);
  await expect(page.locator(".tile-workspace .dv-tab").filter({ hasText: "Results" })).toHaveCount(1);
}

/** The rules of section 1, checked on what the browser actually drew. */
function expectCalm(measured: Measured, windowWidth: number) {
  const where = JSON.stringify(measured.groups.map(({ region, tabs, w, h, rail }) => ({ region, tabs: tabs.length, w, h, rail })));
  const panes = measured.groups.filter(group => !group.rail && group.w > 40 && group.h > 40);
  expect(panes.length, `panes ${where}`).toBeLessThanOrEqual(paneCap(windowWidth));
  expect(panes.length, where).toBeGreaterThanOrEqual(1);
  for (const region of ["left", "right", "bottom"]) expect(measured.groups.filter(group => group.region === region).length, `one group in ${region}: ${where}`).toBeLessThanOrEqual(1);
  expect(measured.groups.filter(group => group.region === "centre").length, `at most two centre columns: ${where}`).toBeLessThanOrEqual(2);
  for (const pane of panes) {
    if (pane.region === "left") expect(pane.w, `left ${where}`).toBeGreaterThanOrEqual(MINIMUM.left - 1);
    if (pane.region === "right") expect(pane.w, `right ${where}`).toBeGreaterThanOrEqual(MINIMUM.right - 1);
    if (pane.region === "bottom") expect(pane.h, `bottom ${where}`).toBeGreaterThanOrEqual(MINIMUM.bottom - 1);
    if (pane.region === "centre") { expect(pane.w, `centre ${where}`).toBeGreaterThanOrEqual(MINIMUM.centre - 1); expect(pane.h, `centre height ${where}`).toBeGreaterThanOrEqual(240 - 1); }
  }
  expect(measured.scrollWidth, "no horizontal page overflow").toBeLessThanOrEqual(measured.innerWidth);
  for (const group of measured.groups) { expect(group.right, `inside the workspace ${where}`).toBeLessThanOrEqual(measured.workspace.right + 1); expect(group.bottom, where).toBeLessThanOrEqual(measured.workspace.bottom + 1); }
  for (const width of measured.tabWidths) expect(width, "tabs never shrink below 96 px").toBeGreaterThanOrEqual(95);
  for (const height of measured.stripHeights) expect(height, "one 32 px strip per group").toBe(32);
  return panes;
}

test("everything open is calm at 1100x720, 1440x900 and 2000x1250: one group per region, no pane under its minimum, no overflow", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const project = await createProject(page, "Regions calm");
  const job = await recordRuns(page, project);
  await openEverything(page, project);
  await expect.poll(() => cutFrontTabs(page), { timeout: 5_000 }).toEqual([]);   // the front tab of a crowded strip is in view
  // Two documents: an output beside the editor, in the centre.
  await showResults(page);
  await panelOf(page, "results").getByRole("button", { name: /^first\.txt/ }).first().click();
  await expect(outputTab(page, "first.txt", job)).toBeVisible();

  const counts: Record<string, number> = {};
  const narrowest: Record<string, number> = {};
  for (const [width, height] of [[1100, 720], [1440, 900], [2000, 1250], [824, 700], [744, 600]] as const) {
    await page.setViewportSize({ width, height });
    await expect.poll(async () => (await measure(page)).scrollWidth, { timeout: 10_000 }).toBeLessThanOrEqual(width);
    await page.waitForTimeout(400); // the budget runs on the next frame after a resize
    const panes = expectCalm(await measure(page), width);
    counts[`${width}x${height}`] = panes.length;
    narrowest[`${width}x${height}`] = Math.min(...panes.map(pane => pane.w));
    // Every region keeps its tabs: collapsing a region to a rail closes nothing.
    for (const title of ["Project overview", "Results", "Run output", "Problems & run history", "Design suite"]) await expect(tabOf(page, title), `${title} at ${width}`).toHaveCount(1);
  }
  expect(counts["1100x720"]).toBeLessThanOrEqual(4);
  expect(counts["824x700"]).toBeLessThanOrEqual(3);
  expect(counts["744x600"]).toBeLessThanOrEqual(3);
  console.log("panes", JSON.stringify(counts), "narrowest pane width", JSON.stringify(narrowest));
  // P28: controls in the page against controls on screen (panels that are not the visible tab of their region are not in the page).
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(500);
  console.log("controls", JSON.stringify(await page.evaluate(() => {
    const all = [...document.querySelectorAll('button, a[href], input, select, textarea, [role="tab"], [role="menuitem"]')];
    const shown = all.filter(element => { const box = element.getBoundingClientRect(); return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== "hidden" && !element.closest("[hidden]"); });
    return { inPage: all.length, onScreen: shown.length };
  })));

  // A rail opens on a click of its tab; the window cannot hold every region, so the least recently used one collapses instead.
  // The window is the workspace now (the 76 px activity rail is gone), so the narrow sizes are the workspace widths the rail left: 824 and 744.
  await page.setViewportSize({ width: 824, height: 700 });
  await page.waitForTimeout(600);
  const narrow = await measure(page);
  const rail = narrow.groups.find(group => group.rail && group.region !== "centre");
  expect(rail, "at 824 px a side region is a rail: " + JSON.stringify(narrow.groups.map(({ region, w, rail: isRail }) => ({ region, w, isRail })))).toBeTruthy();
  await page.locator(".tile-workspace .dv-groupview.dv-edge-collapsed .dv-tab, .tile-workspace .dv-groupview.dv-groupview-header-vertical .dv-tab").first().click();
  await page.waitForTimeout(600);
  const reopened = await measure(page);
  expectCalm(reopened, 824);
  expect(reopened.groups.some(group => !group.rail && group.region === rail!.region), "the rail that was clicked is open now").toBe(true);
  expect(reopened.groups.filter(group => !group.rail && group.region !== "centre").length + 1, "a region collapsed to make room").toBeLessThanOrEqual(paneCap(824));

  // Back to the large window: the preferred sizes come back (nothing was closed or resized for good).
  await page.setViewportSize({ width: 2000, height: 1250 });
  await page.waitForTimeout(500);
  const wide = await measure(page);
  expect(wide.groups.filter(group => group.rail), "no rail left in a 2000 px window").toHaveLength(0);
});

test("a click on the active tab of a side region never folds the region, not even on the outer edge of the tab", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  await createProject(page, "Regions stray click");
  await goToPanel(page, "Results");
  const results = panelOf(page, "results"), tab = tabOf(page, "Results");
  await expect(results).toBeVisible();
  await page.waitForTimeout(600); // the strip has settled: a moving tab would hide where the click lands
  const box = (await tab.boundingBox())!;
  for (const [where, x, y] of [["left edge", 3, box.height / 2], ["right edge", box.width - 3, box.height / 2], ["upper edge", box.width / 3, 2], ["icon", 16, box.height / 2]] as const) {
    await tab.click({ position: { x, y } });
    await page.waitForTimeout(150);
    await expect(results, `${where}: the region stays open`).toBeVisible();
  }
  // Its own button folds it, and any click on the rail opens it again, on the edge too.
  await page.locator('[data-testid="region-collapse"][data-region="right"]').click();
  await expect(results).toBeHidden();
  await tab.click({ position: { x: 3, y: 10 } });
  await expect(results).toBeVisible();
});

test("preview tabs, Split right, Expand, vetoed drops, the 32 px strip and the saved layout", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 2000, height: 1250 });
  const project = await createProject(page, "Regions behaviour");
  const job = await recordRuns(page, project);
  await openEverything(page, project);
  await expect.poll(() => cutFrontTabs(page), { timeout: 5_000 }).toEqual([]);   // the front tab of a crowded strip is in view

  // A preview is replaced by the next preview; a kept tab stays.
  await showResults(page);
  await panelOf(page, "results").getByRole("button", { name: /^first\.txt/ }).first().click();
  await expect(outputTab(page, "first.txt", job)).toBeVisible();
  await showResults(page);
  await panelOf(page, "results").getByRole("button", { name: /^second\.txt/ }).first().click();
  await expect(outputTab(page, "second.txt", job)).toBeVisible();
  await expect(outputTab(page, "first.txt", job), "the next preview replaced the first").toHaveCount(0);
  await expect(page.locator('.dv-tab [data-preview="true"], .dv-tab[data-preview="true"]').filter({ hasText: "second.txt" })).toHaveCount(1);
  await outputTab(page, "second.txt", job).click();
  await page.getByRole("button", { name: /Panel menu, second\.txt/ }).click();
  await page.getByRole("menuitem", { name: "Keep open" }).click();
  await showResults(page);
  await panelOf(page, "results").getByRole("button", { name: /^first\.txt/ }).first().click();
  await expect(outputTab(page, "second.txt", job), "a kept tab stays").toHaveCount(1);
  await expect(outputTab(page, "first.txt", job)).toHaveCount(1);

  // Split right makes the second centre column: five panes at this width, none under its minimum.
  await outputTab(page, "first.txt", job).click();
  await page.getByRole("button", { name: /Panel menu, first\.txt/ }).click();
  await page.getByRole("menuitem", { name: "Split right" }).click();
  await page.waitForTimeout(500);
  const split = await measure(page);
  const panes = expectCalm(split, 2000);
  expect(panes.filter(pane => pane.region === "centre"), JSON.stringify(split.groups)).toHaveLength(2);
  expect(panes.length).toBe(5);

  // A drop on the side of the centre never makes a third column or a new group; a move to another region is refused.
  const before = (await measure(page)).groups.length;
  const tab = (await tabOf(page, "Run output").boundingBox())!;
  const centre = split.groups.filter(group => group.region === "centre").sort((a, b) => b.x - a.x)[0]!;
  await page.mouse.move(tab.x + tab.width / 2, tab.y + tab.height / 2);
  await page.mouse.down();
  await page.mouse.move(centre.right - 12, centre.y + centre.h / 2, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const after = await measure(page);
  expect(after.groups.length, "no group was made by a drop").toBe(before);
  expect(after.groups.find(group => group.tabs.some(name => name.startsWith("Run output")))?.region, "Run output stays in the console").toBe("bottom");

  // Expand fills the workspace with one panel; Esc restores every size.
  const layoutBefore = (await measure(page)).groups.map(({ region, w, h }) => `${region}:${w}x${h}`).sort();
  await tabOf(page, "Results").click();
  await page.keyboard.press("Control+m");
  await expect.poll(async () => { const m = await measure(page); const g = m.groups.find(item => item.tabs.some(name => name.startsWith("Results"))); return g ? g.w : 0; }, { timeout: 5_000 }).toBeGreaterThan(1400);
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await measure(page)).groups.map(({ region, w, h }) => `${region}:${w}x${h}`).sort(), { timeout: 5_000 }).toEqual(layoutBefore);

  // A double-click on a tab expands too.
  await tabOf(page, "Results").dblclick();
  await expect.poll(async () => { const m = await measure(page); const g = m.groups.find(item => item.tabs.some(name => name.startsWith("Results"))); return g ? g.w : 0; }, { timeout: 5_000 }).toBeGreaterThan(1400);
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await measure(page)).groups.map(({ region, w, h }) => `${region}:${w}x${h}`).sort(), { timeout: 5_000 }).toEqual(layoutBefore);

  // The arrangement is saved under the version 2 key and the old key is not used.
  const saved = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith("nanomuck.layout.v2:")).map(([key, value]) => ({ key, value })));
  await expect.poll(async () => page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith("nanomuck.layout.v2:"))), { timeout: 5_000 }).toBe(true);
  expect(saved.length === 0 || saved[0]!.key.endsWith(":write")).toBe(true);
});

test("an enlarged side panel fills the window, whatever stands in the middle", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1600, height: 900 });
  await createProject(page, "Enlarged");
  const rest = async (title: string) => {
    await tabOf(page, title).click();
    await page.keyboard.press("Control+m");
    await expect(page.locator(".tile-workspace.tile-expanded")).toBeVisible();
    await page.waitForTimeout(400);
    const left = await page.evaluate(() => {
      const area = document.querySelector(".tile-workspace")!.getBoundingClientRect(), box = document.querySelector(".tile-expanded-group")!.getBoundingClientRect();
      return { right: Math.round(area.right - box.right), left: Math.round(box.left - area.left), top: Math.round(box.top - area.top), bottom: Math.round(area.bottom - box.bottom) };
    });
    await page.keyboard.press("Escape");
    await expect(page.locator(".tile-workspace.tile-expanded")).toHaveCount(0);
    return Math.max(...Object.values(left));
  };
  for (const title of ["Explorer", "Project overview"]) expect(await rest(title), title).toBeLessThanOrEqual(2);
  await goToPanel(page, "Run output");
  expect(await rest("Run output"), "Run output").toBeLessThanOrEqual(2);
  // Two documents beside each other are two columns in the middle; without any document the middle is an empty group.
  await goToPanel(page, "RTL to GDS pipeline");
  expect(await rest("Explorer"), "Explorer beside more panels").toBeLessThanOrEqual(2);
});
