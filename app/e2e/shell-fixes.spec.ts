import { chooseExample } from "./start-card";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";

// Defects an independent look found in the four-region shell (2026-11-29), checked on what the browser draws.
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
  await page.getByRole("button", { name: "Create project" }).focus(); // by keyboard: the focus the app then moves would show a ring
  await page.keyboard.press("Enter");
  const project = await (await response).json() as Project;
  await expect(page.locator(".tile-workspace .dv-tab").first()).toBeVisible({ timeout: 30_000 });
  return project;
}

/** A command of the palette, chosen with the keyboard only. */
async function goToPanel(page: Page, title: string) {
  await page.keyboard.press("Control+Shift+P");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByLabel("Command", { exact: true }).fill(`Go to ${title}`);
  await expect(palette.getByRole("option").first()).toContainText(`Go to ${title}`);
  await page.keyboard.press("Enter");
  await expect(palette).toBeHidden();
}

const setTheme = (page: Page, theme: string) => page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);

/** Every strip with a tab list: whether the front tab is whole, tabs cut at the start, the true and the shown hidden count, clipped tools. */
const strips = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".tile-workspace .dv-groupview:not(.dv-edge-collapsed):not(.dv-groupview-header-vertical)")].flatMap(group => {
  const list = group.querySelector<HTMLElement>(".dv-tabs-container");
  const front = list?.querySelector<HTMLElement>(".dv-tab.dv-active-tab");
  if (!list || !front || !group.offsetWidth) return [];
  const shown = list.getBoundingClientRect();
  const whole = (box: DOMRect) => box.left >= shown.left - 1 && box.right <= shown.right + 1;
  const tabs = [...list.querySelectorAll<HTMLElement>(".dv-tab")].map(tab => ({ name: tab.textContent ?? "", box: tab.getBoundingClientRect() }));
  const row = [...document.querySelectorAll<HTMLElement>(".tile-tools-row:not([hidden])")].find(item => {
    const a = item.getBoundingClientRect(), b = group.getBoundingClientRect();
    return a.width > 0 && a.left >= b.left - 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1;
  });
  const tools = [group.querySelector<HTMLElement>(".strip-actions"), row].flatMap(box => box ? [...box.querySelectorAll<HTMLElement>(".tool-host > *")].map(item => ({ item, box })) : []);
  const edge = group.getBoundingClientRect();
  return [{
    front: front.textContent ?? "",
    frontWhole: whole(front.getBoundingClientRect()),
    cutAtStart: tabs.filter(tab => tab.box.left < shown.left - 1 && tab.box.right > shown.left + 1).map(tab => tab.name),
    hidden: tabs.filter(tab => !whole(tab.box)).length,
    counted: Number(group.querySelector(".dv-tabs-overflow-dropdown-root")?.textContent?.trim() || 0),
    clippedTools: tools.filter(({ item, box }) => { const a = item.getBoundingClientRect(), b = box.getBoundingClientRect(); return a.width === 0 || a.left < b.left - 1 || a.right > b.right + 1 || a.right > edge.right + 1; }).map(({ item }) => item.textContent ?? ""),
  }];
}));

test("with every panel open the front tabs are whole, no title is cut at its start, the hidden count is true and no tool is clipped", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1500, height: 940 });
  await createProject(page, "Fixes strips");
  for (const title of ["Project overview", "Run output", "Problems & run history", "Results", "ASIC flow", "RTL to GDS pipeline", "Setup and health", "Design suite", "Characterization & signoff", "Improve design", "Learn: first gates from NAND"])
    await goToPanel(page, title);
  const faults = async () => (await strips(page)).flatMap(strip => [
    ...(strip.frontWhole ? [] : [`front tab cut: ${strip.front}`]),
    ...strip.cutAtStart.map(name => `cut at the start: ${name}`),
    ...(strip.counted === strip.hidden ? [] : [`${strip.front}: counts ${strip.counted}, hides ${strip.hidden}`]),
    ...strip.clippedTools.map(name => `clipped tool: ${name}`),
  ]);
  for (const size of [{ width: 1500, height: 940 }, { width: 1100, height: 720 }]) {
    await page.setViewportSize(size);
    await expect.poll(faults, { timeout: 10_000, message: `${size.width}x${size.height}` }).toEqual([]);
    expect((await strips(page)).length).toBeGreaterThanOrEqual(3);
    // The Learn panel's own buttons are below the strip, whole, and still work from the keyboard.
    const exporting = page.locator(".tile-tools-row").getByRole("button", { name: "Export my work" });
    await expect(exporting).toBeVisible();
    await exporting.focus();
    await expect(exporting).toBeFocused();
    // Going to another tab of a crowded strip keeps all of this.
    await goToPanel(page, "Project overview");
    await goToPanel(page, "Results");
    await expect.poll(faults, { timeout: 10_000 }).toEqual([]);
    await goToPanel(page, "Learn: first gates from NAND");
  }
  // With room to spare the tools go back into the strip.
  await page.setViewportSize({ width: 2560, height: 1300 });
  await goToPanel(page, "Run output");
  await expect.poll(faults, { timeout: 10_000 }).toEqual([]);
});

test("a loaded project draws no ring, keyboard focus does; the light theme's buttons and unchecked radios look as they are; run output has one title", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1500, height: 940 });
  await createProject(page, "Fixes looks");
  // The app moved the focus to a panel as the project loaded: it is not outlined as if it were selected.
  const landed = page.locator("[data-workspace-panel]:focus");
  await expect(landed).toHaveCount(1);
  await expect(landed).toHaveCSS("outline-style", "none");
  await setTheme(page, "light");
  await goToPanel(page, "Project overview");
  const overview = page.locator('[data-workspace-panel="overview"]');
  await expect(overview).toBeFocused();
  await expect(overview).toHaveCSS("outline-style", "solid"); // a focus the person moved does show
  await expect(overview.locator(".dash-result-actions button").first()).toBeVisible();
  // Enabled secondary buttons: an outline of at least 3:1 against what is behind them.
  const weak = await overview.evaluate(root => {
    const light = (color: string) => { const [r, g, b] = color.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
    const behind = (node: Element): string => { for (let at = node.parentElement; at; at = at.parentElement) { const color = getComputedStyle(at).backgroundColor; if (!/rgba\(.*, 0\)$|transparent/.test(color)) return color; } return "rgb(255, 255, 255)"; };
    const found = [...root.querySelectorAll<HTMLButtonElement>(".dash-result-actions button:not(:disabled):not(.link)")];
    return { total: found.length, weak: found.filter(button => {
      const style = getComputedStyle(button), a = light(style.borderTopColor), b = light(behind(button));
      return style.borderTopStyle === "none" || parseFloat(style.borderTopWidth) < 1 || (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) < 3 || style.opacity !== "1";
    }).map(button => `${button.textContent} ${getComputedStyle(button).borderTopColor} on ${behind(button)}`) };
  });
  expect(weak.total).toBeGreaterThan(0);
  expect(weak.weak).toEqual([]);

  await goToPanel(page, "Run output");
  const output = page.locator('[data-workspace-panel="simulation"]');
  await expect(output.getByRole("button", { name: "Simulate" })).toBeVisible();
  await expect(output.locator("header")).toHaveCount(0);
  await expect(output.getByRole("button", { name: /^Close/ })).toHaveCount(0);

  await goToPanel(page, "Learn: first gates from NAND");
  const radios = page.locator('[data-workspace-panel="learning"] input[type="radio"]');
  await expect(radios.first()).toBeAttached();
  for (const theme of ["light", "dark"]) {
    await setTheme(page, theme);
    // A native control is drawn in the colour scheme it inherits: a dark one in the light theme paints an empty radio as a black disc.
    expect(await radios.evaluateAll(list => list.map(item => `${(item as HTMLInputElement).checked} ${getComputedStyle(item).colorScheme}`)))
      .toEqual(Array(await radios.count()).fill(`false ${theme}`));
  }
});

test("a failed build: the finding names the check once, its evidence leaves the report most of the height, and a rail has no menu", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1500, height: 940 });
  const project = await createProject(page, "Fixes evidence");
  const id = `asic-fix${Math.random().toString(36).slice(2, 8)}`;
  execFileSync(python, [join(repo, "scripts", "make_pipeline_fixture.py"), project.descriptorPath, "real-timing-failure", "--id", id], { encoding: "utf-8" });
  await page.request.post("/api/v1/projects/open", { data: { descriptorPath: project.descriptorPath } });
  await page.reload();
  await expect(page.locator(".tile-workspace .dv-tab").first()).toBeVisible({ timeout: 30_000 });
  await goToPanel(page, "Problems & run history");
  const row = page.locator("li.problem").filter({ hasText: "Setup timing failed: LibreLane exited with code 2" });
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  const place = (await row.locator(".problem-where").textContent())!;
  expect((await row.textContent())!.split(place).length - 1, `"${place}" once`).toBe(1);
  await row.getByRole("button", { name: /^Open evidence/ }).click();
  const header = page.locator("section.ev");
  await expect(header.getByRole("status")).toHaveText("Highlighted line 43 of max.rpt.", { timeout: 30_000 });
  const viewer = page.locator(".output-text.evidence-view").filter({ has: header });
  const heights = async () => viewer.evaluate(node => ({ viewer: node.clientHeight, header: node.querySelector<HTMLElement>("section.ev")!.offsetHeight, report: node.querySelector<HTMLElement>(".evidence-editor")!.offsetHeight }));
  const measured = await heights();
  expect(measured.header, JSON.stringify(measured)).toBeLessThanOrEqual(200); // with the first advice in view
  expect(measured.report / measured.viewer, JSON.stringify(measured)).toBeGreaterThanOrEqual(0.65);
  // The detail is one keyboard press away.
  await header.locator(".ev-more > summary").focus();
  await page.keyboard.press("Enter");
  await expect(header.getByText(/Lengthen the clock period/)).toBeVisible();

  await page.getByRole("button", { name: "Collapse Explorer to a rail" }).or(page.locator('[data-testid="region-collapse"][data-region="left"]')).first().click().catch(() => undefined);
  const rails = page.locator(".tile-workspace .dv-groupview.dv-edge-collapsed, .tile-workspace .dv-groupview.dv-groupview-header-vertical");
  await expect(rails.first()).toBeVisible();
  await expect(rails.getByTestId("panel-menu").filter({ visible: true })).toHaveCount(0);
});
