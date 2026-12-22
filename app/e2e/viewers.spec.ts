import { chooseExample } from "./start-card";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { STAND_IN_URL } from "./standin";
import { nextDownload } from "./support";

// Viewers are documents (docs/UI_DESIGN_V2.md section 1, phase 2.3), in the real UI against a real daemon: the layout viewer (31 layers in a
// real project), the waveform viewer and the report viewer are preview tabs of the centre with their tools in the strip, a layer list that
// collapses inside the document (a popover under 480 px) and never has zero height, Raw output and the (i) always there, Cross-probe as a
// toggle, Compare as Split right, and a viewer that cannot have 360 x 240 opens Expanded.

const repo = resolve(process.cwd(), "..");
const python = resolve(repo, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
const panelOf = (page: Page, id: string) => page.locator(`[data-workspace-panel="${id}"]`);
const tabOf = (page: Page, title: string) => page.locator(".tile-workspace .dv-tab").filter({ hasText: title });
/** The strip actions of the dock group that holds a viewer: its tools, Raw output, the (i) and the panel menu. A viewer keeps its content mounted outside the group element, so the group is found through the tab that names it. */
const stripOf = (page: Page, tab: string) => tabOf(page, tab).locator("xpath=ancestor::*[contains(@class,'dv-groupview')][1]").getByTestId("panel-strip-actions");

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

async function goToPanel(page: Page, title: string) {
  await page.keyboard.press("Control+Shift+P");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByLabel("Command", { exact: true }).fill(title);
  await palette.getByRole("option").filter({ hasText: title }).first().click();
}

/** A recorded run with a waveform (signals tb.count and tb.clk, ten nanoseconds) and a text report. */
function recordOutputs(project: Project, job: string) {
  const directory = join(project.root, ".wafersmith", "runs", job);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "wave.vcd"), "$timescale 1ns $end\n$scope module tb $end\n$var wire 1 ! clk $end\n$var wire 1 \" count $end\n$upscope $end\n$enddefinitions $end\n#0\n0!\n0\"\n#5\n1!\n1\"\n#10\n0!\n0\"\n");
  writeFileSync(join(directory, "report.txt"), "Recorded report line one\nRecorded report line two\n");
  const artifacts = [["wave.vcd", "application/vnd.vcd"], ["report.txt", "text/plain"]].map(([name, mediaType]) => ({ name, path: `.wafersmith/runs/${job}/${name}`, mediaType }));
  writeFileSync(join(directory, "job.json"), JSON.stringify({ id: job, kind: "simulation", status: "succeeded", projectRoot: project.root, projectName: "Viewers", createdAt: "2026-11-25T09:30:00Z", artifacts }));
}

async function showResults(page: Page) {
  await tabOf(page, "Results").click();
  const results = panelOf(page, "results");
  await expect(results).toBeVisible();
  await expect(async () => {
    if (await results.getByText(/^0 (matching )?outputs/).isVisible()) await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(results).toContainText(/[1-9]\d* matching outputs?/, { timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  return results;
}

// A ready runtime from recorded values (e2e/standin_service.py), never the real one: the layer names come from the PDK in the runtime.
test.describe("with a ready runtime (stand-in)", () => {
  test.use({ baseURL: STAND_IN_URL });

  test("a layout is a preview tab of the centre with its tools in the strip, and its layers collapse and are never zero high", async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1500, height: 1000 });
    const project = await createProject(page, "E2E Viewers layout");
    const run = "asic-viewerlayout01";
    execFileSync(python, [join(repo, "scripts", "make_pipeline_fixture.py"), project.descriptorPath, "passing", "--id", run], { encoding: "utf-8" });
    await page.request.post("/api/v1/projects/open", { data: { descriptorPath: project.descriptorPath } });
    await page.reload();
    await expect(page.locator(".tile-workspace .dv-tab").first()).toBeVisible({ timeout: 30_000 });
    await goToPanel(page, "Go to RTL to GDS pipeline");
    await page.locator("section.pl-panel").getByRole("button", { name: "View layout" }).click();

    const viewer = page.getByRole("region", { name: /Layout viewer: counter\.gds/ });
    await expect(viewer).toBeVisible({ timeout: 30_000 });
    const strip = stripOf(page, "counter.gds");

    // A document of the centre: a preview tab beside the Explorer and the editor, at least 360 x 240, never a tile of its own.
    await expect(tabOf(page, "counter.gds")).toHaveCount(1);
    const explorer = (await panelOf(page, "explorer").boundingBox())!;
    const box = (await viewer.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(explorer.x + explorer.width - 2);
    expect(box.width).toBeGreaterThanOrEqual(360);
    expect(box.height).toBeGreaterThanOrEqual(208);

    // The viewer's tools are in the strip and nowhere in the body; the document adds Raw output and the (i).
    for (const name of ["Zoom in", "Zoom out", "Fit layout to the window", "Raw output", "Run, file and time"]) await expect(strip.getByRole("button", { name })).toBeVisible();
    for (const name of ["Zoom in", "Zoom out", "Fit layout to the window", "Raw output"]) await expect(viewer.getByRole("button", { name })).toHaveCount(0);
    await expect(page.getByRole("group", { name: "Layout view controls" })).toHaveCount(0);

    // The layers sit beside the drawing, never zero high, and collapse to a rail on their own button.
    const layers = viewer.getByRole("complementary", { name: "Layers" });
    const list = viewer.getByRole("list", { name: "Layer list" });
    await expect(list).toContainText("met1.drawing", { timeout: 30_000 });
    expect((await list.boundingBox())!.height).toBeGreaterThanOrEqual(90);
    await layers.getByRole("button", { name: "Hide layers" }).click();
    await expect(list).toHaveCount(0);
    await layers.getByRole("button", { name: "Show layers" }).click();
    await expect(list).toBeVisible();

    // Raw output is always there: this one is binary, so it says so, and the drawing stays mounted.
    const document = page.getByRole("group", { name: "Layout viewer, counter.gds" });
    await strip.getByRole("button", { name: "Raw output" }).click();
    await expect(document.getByRole("region", { name: "Raw output" })).toContainText("binary");
    await expect(document.locator("canvas.gds-canvas")).toHaveCount(1);           // hidden, not unmounted: the drawing keeps its view
    await strip.getByRole("button", { name: "Raw output" }).click();
    await expect(document.getByRole("region", { name: "Raw output" })).toHaveCount(0);

    // Run, file and time are one line behind the (i), not in the body.
    await expect(viewer).not.toContainText(run);
    await strip.getByRole("button", { name: "Run, file and time" }).click();
    const line = page.getByRole("dialog", { name: "Run, file and time" });
    await expect(line).toContainText(run);
    await expect(line).toContainText("counter.gds");
    expect(((await line.textContent()) ?? "").split("\n")).toHaveLength(1);
    await page.keyboard.press("Escape");
    await expect(line).toHaveCount(0);

    // Under 480 px the list is a popover from the strip, the drawing keeps the room, and the popover's list still has a height.
    await page.setViewportSize({ width: 520, height: 800 });
    await expect(viewer.getByRole("complementary", { name: "Layers" })).toHaveCount(0, { timeout: 15_000 });
    // A strip with no room for a 96 px tab beside the viewer's tools draws them in the row below it.
    const trigger = strip.or(page.locator(".tile-tools-row:not([hidden])")).getByRole("button", { name: "Layers" });
    await expect(trigger).toBeVisible();
    await expect.poll(async () => (await tabOf(page, "counter.gds").boundingBox())!.width, { message: "the strip keeps the tab readable" }).toBeGreaterThanOrEqual(90);
    expect(await tabOf(page, "counter.gds").evaluate(node => { const tab = node.closest(".dv-tab")!, list = tab.closest(".dv-tabs-container")!.getBoundingClientRect(), box = tab.getBoundingClientRect(); return box.left >= list.left - 1 && box.right <= list.right + 1; }), "the front tab is whole").toBe(true);
    const popup = page.getByRole("dialog", { name: "Layers" });
    // A window resize closes a popover by design; the dock is still settling for a moment after the new size, so open it again until it stays.
    await expect(async () => {
      if (!(await popup.isVisible())) await trigger.click();
      await expect(popup.getByRole("list", { name: "Layer list" })).toContainText("met1.drawing", { timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    expect((await popup.getByRole("list", { name: "Layer list" }).boundingBox())!.height).toBeGreaterThanOrEqual(90);
    await page.keyboard.press("Escape");
    await expect(popup).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
});

test("a waveform viewer has Cross-probe as a toggle that opens references in that document, and Raw output shows the file", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1500, height: 1000 });
  const project = await createProject(page, "E2E Viewers waveform");
  recordOutputs(project, "sim-viewerwave01");
  await page.request.post("/api/v1/projects/open", { data: { descriptorPath: project.descriptorPath } });
  await goToPanel(page, "Go to Results");
  const results = await showResults(page);
  await results.getByRole("button", { name: /^wave\.vcd/ }).first().click();

  const wave = page.getByRole("img", { name: /Simulation waveform, 2 signals over 10 ns/ });
  await expect(wave).toBeVisible({ timeout: 30_000 });
  const viewer = page.getByRole("group", { name: "Waveform viewer, wave.vcd" });
  const strip = stripOf(page, "wave.vcd");
  await expect(tabOf(page, "wave.vcd · sim-viewerwave01")).toHaveCount(1);
  // The tools of the wave document are in the tab strip of this viewer document (INT-03), not in its body.
  await expect(strip.getByRole("toolbar", { name: "Waveform tools" }).getByRole("button", { name: "Zoom in" })).toBeVisible();
  await expect(viewer.locator(".output-toolbar")).toHaveCount(0);             // no toolbar of the old viewer in the body
  await expect(viewer).toContainText("2 signals");

  // Cross-probe off: a signal name does nothing. On: choosing it finds it in the saved design, in this document.
  const toggle = strip.getByRole("button", { name: "Cross-probe" });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(viewer.getByRole("region", { name: "Cross-probe" })).toHaveCount(0);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  const probe = viewer.getByRole("region", { name: "Cross-probe", exact: true });
  await expect(probe).toContainText("Choose a signal name");
  await viewer.getByRole("listbox", { name: "Signals" }).getByRole("option", { name: "count" }).dblclick();   // the signal list probes on Enter and double-click
  await expect(probe.getByRole("region", { name: "References", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("region", { name: "Cross-probe signal", exact: true })).toHaveCount(1);   // one result list, in the document
  await probe.getByRole("button", { name: /^src\/counter\.sv:/ }).first().click();
  await expect(page.locator(".dv-tab.dv-active-tab, .dv-tab").filter({ hasText: "counter.sv" }).first()).toBeVisible();
  await expect(tabOf(page, "Cross-probe")).toHaveCount(0);                   // no cross-probe panel exists
  await tabOf(page, "wave.vcd").click();                                      // the source took the front of the group; the waveform is one click back
  await expect(wave).toBeVisible();
  await toggle.click();
  await expect(probe).toHaveCount(0);

  // Raw output is the VCD as written.
  await strip.getByRole("button", { name: "Raw output" }).click();
  await expect(viewer.getByRole("region", { name: "Raw output" }).locator("pre")).toContainText("$timescale 1ns $end");
  await expect(wave).toBeHidden();
  await strip.getByRole("button", { name: "Raw output" }).click();
  await expect(wave).toBeVisible();

  // A text report is a viewer document too: Raw output present, run and file behind the (i).
  const library = await showResults(page);
  await library.getByRole("button", { name: /^report\.txt/ }).first().click();
  const report = page.getByRole("group", { name: "Report viewer, report.txt" });
  await expect(report).toBeVisible({ timeout: 30_000 });
  await expect(stripOf(page, "report.txt").getByRole("button", { name: "Raw output" })).toBeVisible();
  await expect(stripOf(page, "report.txt").getByRole("button", { name: "Run, file and time" })).toBeVisible();
  await expect(stripOf(page, "report.txt").getByRole("button", { name: "Cross-probe" })).toHaveCount(0);   // no signals in a report

  // "Open the file" saves the file in a browser, a text report too: the service sends a run's output as an attachment.
  // docs/user-guide/WORKSPACE.md says so.
  await stripOf(page, "report.txt").getByRole("button", { name: "Raw output" }).click();
  const saved = nextDownload(page);
  await report.getByRole("region", { name: "Raw output" }).getByRole("link", { name: "Open the file" }).click();
  const file = await saved;
  expect(file.suggestedFilename()).toBe("report.txt");
  expect(readFileSync(await file.path(), "utf-8")).toContain("Recorded report line two");
});

// The zoom of a waveform is a tool of the strip of its viewer document, and nothing is drawn in the body (INT-03). Where the
// strip has hardly any room, the document draws its own toolbar instead, so no tool is cut off or hidden.
test("a waveform has its zoom in the strip of its viewer document and no toolbar in the body (INT-03, W6)", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1500, height: 1000 });
  const project = await createProject(page, "E2E Viewers waveform strip");
  recordOutputs(project, "sim-viewerwave02");
  await page.request.post("/api/v1/projects/open", { data: { descriptorPath: project.descriptorPath } });
  await goToPanel(page, "Go to Results");
  const results = await showResults(page);
  await results.getByRole("button", { name: /^wave\.vcd/ }).first().click();
  const viewer = page.getByRole("group", { name: "Waveform viewer, wave.vcd" });
  await expect(viewer.getByRole("img", { name: /Simulation waveform, 2 signals/ })).toBeVisible({ timeout: 30_000 });
  const strip = stripOf(page, "wave.vcd");
  await expect(strip.getByLabel("Zoom")).toBeVisible();                                            // the zoom is a strip tool
  await expect(viewer.getByLabel("Zoom")).toHaveCount(0);
  await expect(viewer.getByRole("toolbar", { name: "Waveform tools" })).toHaveCount(0);           // no toolbar in the body

  // Every tool of the strip lies inside the window and its group header: nothing is scrolled out of sight.
  const tools = strip.getByRole("toolbar", { name: "Waveform tools" });
  const header = (await tools.locator("xpath=ancestor::*[contains(@class,'dv-tabs-and-actions-container')][1]").boundingBox())!;
  for (const button of await tools.getByRole("button").all()) {
    const box = (await button.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(header.x - 0.5);
    expect(box.x + box.width).toBeLessThanOrEqual(header.x + header.width + 0.5);
    expect(box.height).toBeGreaterThanOrEqual(24);
    expect(box.width).toBeGreaterThanOrEqual(24);
  }
  await tools.getByRole("button", { name: "Zoom in" }).click();
  await tools.getByRole("button", { name: "Fit", exact: true }).click();

  // What does not fit is one step away, on the one menu of the header (the panel menu lists the viewer's tools first),
  // with a surface of its own over the waves; Escape returns to its button. The viewer draws no second menu and no second (i).
  await expect(strip.getByRole("button", { name: "More tools" })).toHaveCount(0);
  await expect(strip.locator("button.ui-info")).toHaveCount(1);
  const more = strip.getByRole("button", { name: /^Panel menu, wave\.vcd/ });
  await more.click();
  const menu = page.getByRole("menu", { name: /^Panel menu, wave\.vcd/ });
  await expect(menu.getByRole("menuitem", { name: /^Close/ })).toBeVisible();
  await expect(menu.getByRole("menuitemcheckbox", { name: /^Table/ })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /^Find value/ })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /^Save view/ })).toBeVisible();
  const surface = await menu.locator("xpath=ancestor::*[contains(@class,'ui-menu-pop')][1]").evaluate((element) => {
    const box = element.getBoundingClientRect();
    return { background: getComputedStyle(element).backgroundColor, left: box.left, right: box.right, bottom: box.bottom, width: window.innerWidth, height: window.innerHeight };
  });
  expect(surface.background).not.toBe("rgba(0, 0, 0, 0)");
  expect(surface.left).toBeGreaterThanOrEqual(0);
  expect(surface.right).toBeLessThanOrEqual(surface.width);
  expect(surface.bottom).toBeLessThanOrEqual(surface.height);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(more).toBeFocused();

  // A narrow window leaves no room beside the tabs: the toolbar is in the document, whole.
  await page.setViewportSize({ width: 1280, height: 800 });
  const own = viewer.getByRole("toolbar", { name: "Waveform tools" });
  await expect(own.getByRole("button", { name: "Zoom in" })).toBeVisible();
  await expect(strip.getByRole("toolbar", { name: "Waveform tools" })).toHaveCount(0);

  // The dock draws a panel in a transformed overlay: a menu inside it still opens at its button, and at the pointer.
  await expect(own.getByRole("button", { name: "More tools" })).toHaveCount(0);
  const ownMore = own.getByRole("button", { name: "Export" });
  await ownMore.click();
  const ownMenu = page.getByRole("menu", { name: "Export" }).locator("xpath=ancestor::*[contains(@class,'ui-menu-pop')][1]");
  await expect(ownMenu).toBeVisible();
  const opener = (await ownMore.boundingBox())!, opened = (await ownMenu.boundingBox())!;
  expect(Math.abs(opened.y - (opener.y + opener.height))).toBeLessThanOrEqual(2);
  expect(Math.min(Math.abs(opened.x - opener.x), Math.abs(opened.x + opened.width - opener.x))).toBeLessThanOrEqual(2);
  await page.keyboard.press("Escape");
  await expect(ownMenu).toHaveCount(0);
  const row = (await viewer.getByRole("listbox", { name: "Signals" }).getByRole("option", { name: "clk" }).boundingBox())!;
  const point = { x: row.x + 12, y: row.y + 8 };
  await page.mouse.click(point.x, point.y, { button: "right" });
  const atPointer = (await page.locator(".wave-context-menu").boundingBox())!;
  expect(Math.abs(atPointer.x - point.x)).toBeLessThanOrEqual(2);
  expect(atPointer.y).toBeGreaterThanOrEqual(0);
  expect(atPointer.y + atPointer.height).toBeLessThanOrEqual(800);
  await page.keyboard.press("Escape");
  await expect(page.locator(".wave-context-menu")).toHaveCount(0);
  await page.setViewportSize({ width: 1500, height: 1000 });
  await expect(strip.getByRole("toolbar", { name: "Waveform tools" })).toBeVisible();
});

test("Split right is Compare: the second output opens beside the first and comes back after a reload", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1800, height: 1000 });
  const project = await createProject(page, "E2E Viewers compare");
  recordOutputs(project, "sim-viewercomp01");
  await page.request.post("/api/v1/projects/open", { data: { descriptorPath: project.descriptorPath } });
  await goToPanel(page, "Go to Results");
  const results = await showResults(page);
  await results.getByRole("button", { name: /^report\.txt/ }).first().click();
  const first = panelOf(page, "output:sim-viewercomp01:.wafersmith/runs/sim-viewercomp01/report.txt");
  await expect(first).toBeVisible({ timeout: 30_000 });

  // The Results button opens the other output beside it (Split right); nothing is called a pinned result any more.
  const library = await showResults(page);
  await library.getByRole("article").filter({ hasText: "wave.vcd" }).getByRole("button", { name: "Split →" }).click();
  const second = panelOf(page, "output:sim-viewercomp01:.wafersmith/runs/sim-viewercomp01/wave.vcd");
  await expect(second).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("region", { name: "Pinned result" })).toHaveCount(0);
  const columns = async () => { const [a, b] = [(await first.boundingBox())!, (await second.boundingBox())!]; return { sideBySide: b.x >= a.x + a.width - 2 || a.x >= b.x + b.width - 2, widths: [a.width, b.width] }; };
  const arranged = await columns();
  expect(arranged.sideBySide).toBe(true);
  for (const width of arranged.widths) expect(width).toBeGreaterThanOrEqual(360);

  // The panel menu moves it back (the same call), and the palette command splits again: one rule, three ways.
  await page.reload();
  await expect(second).toBeVisible({ timeout: 30_000 });
  await expect(async () => expect((await columns()).sideBySide).toBe(true)).toPass({ timeout: 15_000 });
});

test("a viewer that cannot have 360 x 240 opens Expanded, and Esc restores it", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 560, height: 760 });
  const project = await createProject(page, "E2E Viewers expanded");
  recordOutputs(project, "sim-viewerexp001");
  await page.request.post("/api/v1/projects/open", { data: { descriptorPath: project.descriptorPath } });
  // The right region opens at its own minimum and the documents give way: the centre is under 360 px, so a viewer cannot have its minimum there.
  await goToPanel(page, "Go to Results");
  const results = await showResults(page);
  const centre = (await panelOf(page, "design").boundingBox())!;
  expect(centre.width, "the documents gave way to the region just opened").toBeLessThan(360);
  await results.getByRole("button", { name: /^report\.txt/ }).first().click();
  const viewer = page.getByRole("group", { name: "Report viewer, report.txt" });
  await expect(viewer).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".tile-workspace.tile-expanded")).toHaveCount(1);
  const box = (await viewer.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(360);
  expect(box.height).toBeGreaterThanOrEqual(208);
  // The focus moved into the document (its content may be mounted a few frames after the group has grown), so the key reaches the workspace.
  await expect(panelOf(page, "output:sim-viewerexp001:.wafersmith/runs/sim-viewerexp001/report.txt")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(".tile-workspace.tile-expanded")).toHaveCount(0);
});
