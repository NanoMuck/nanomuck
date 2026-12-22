import { chooseExample } from "./start-card";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { STAND_IN_URL } from "./standin";
import { openWorkflow } from "./support";

// Milestone 1 in the real UI against a real daemon: a recorded RTL-to-GDS run (written the way
// LibreLane leaves one, with a real tiny GDS) shows every stage, keeps the three outcomes apart,
// opens the actual layout in the in-IDE viewer and comes back after a reload. No EDA tool runs:
// the run files are produced by scripts/make_pipeline_fixture.py.

const repo = resolve(process.cwd(), "..");
const python = resolve(repo, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");

async function createProject(page: Page, name: string) {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Create project" })).toBeEnabled({ timeout: 30_000 });
  await chooseExample(page, "counter");
  await page.getByLabel("Project name").fill(name);
  await page.locator(".path-input input").fill(mkdtempSync(join(tmpdir(), "sb-e2e-")));
  const response = page.waitForResponse(response => response.url().endsWith("/api/v1/projects") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Create project" }).click();
  return await (await response).json() as { root: string; descriptorPath: string };
}

async function recordRun(page: Page, project: { descriptorPath: string }, kind: string, id: string) {
  const output = execFileSync(python, [join(repo, "scripts", "make_pipeline_fixture.py"), project.descriptorPath, kind, "--id", id], { encoding: "utf-8" });
  await page.request.post("/api/v1/projects/open", { data: { descriptorPath: project.descriptorPath } });
  return JSON.parse(output.trim().split("\n").at(-1)!) as { id: string; gds: string | null };
}

async function openPipeline(page: Page) {
  await openWorkflow(page, "Implement", "RTL to GDS pipeline");
  // The dock group around the tile carries the same region name: pick the panel itself.
  const panel = page.locator("section.pl-panel");
  await expect(panel).toBeVisible();
  return panel;
}

// A ready runtime from recorded values (e2e/standin_service.py), never the real one: the layer names come from the PDK in the runtime.
test.describe("with a ready runtime (stand-in)", () => {
  test.use({ baseURL: STAND_IN_URL });

  test("a recorded run shows every stage, three separate outcomes, the real layout, and survives a reload", async ({ page }) => {
    await page.setViewportSize({ width: 1500, height: 1000 });
    const project = await createProject(page, "E2E Pipeline");
    await recordRun(page, project, "passing", "asic-e2epass00001");
    await page.reload();
    await expect(page.getByTestId("project-switcher")).toContainText("E2E Pipeline", { timeout: 30_000 });

    let panel = await openPipeline(page);
    const stages = panel.getByRole("list", { name: "Pipeline stages" }).getByRole("listitem");
    await expect(stages).toHaveCount(11);
    for (const label of ["Sources & constraints", "RTL simulation", "Synthesis", "Floorplan & power grid", "Clock tree", "Routing",
      "Timing & power analysis", "Physical verification", "GDSII & report"]) {
      await expect(panel.getByRole("list", { name: "Pipeline stages" })).toContainText(label);
    }
    // Never simulated: shown as not run, not green. The flow stages ran.
    await expect(stages.filter({ hasText: "RTL simulation" })).toContainText("Not run");
    await expect(stages.filter({ hasText: "Synthesis" }).first()).toContainText("Passed");

    // Three outcomes, kept apart.
    await expect(panel.getByRole("heading", { name: "Build checks" })).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Target precheck" })).toBeVisible();
    await expect(panel.getByRole("heading", { name: "External fabrication acceptance" })).toBeVisible();
    await expect(panel.getByRole("article", { name: "Target precheck" })).toContainText("Not applicable");
    await expect(panel.getByRole("article", { name: "External fabrication acceptance" })).toContainText("Not established");
    await expect(panel.getByText("Yosys 0.62")).toBeVisible();

    // The actual GDS, drawn by the in-IDE viewer from the file the run wrote.
    await panel.getByRole("button", { name: "View layout" }).click();
    const viewer = page.getByRole("region", { name: /Layout viewer: counter\.gds/ });
    await expect(viewer).toBeVisible({ timeout: 30_000 });
    await expect(viewer.getByRole("list", { name: "Layer list" })).toContainText("met1.drawing", { timeout: 30_000 });
    const canvas = viewer.locator("canvas.gds-canvas");
    await expect.poll(async () => canvas.evaluate((element: HTMLCanvasElement) => {
      const context = element.getContext("2d");
      if (!context) return 0;
      const data = context.getImageData(0, 0, element.width, element.height).data;
      const colours = new Set<number>();
      for (let index = 0; index < data.length; index += 4) colours.add((data[index] << 16) | (data[index + 1] << 8) | data[index + 2]);
      return colours.size;
    }), { timeout: 20_000 }).toBeGreaterThan(3);
    await expect(viewer.getByRole("status")).toContainText("TINY");

    // UI-08, in a real browser (jsdom has no layout): moving the pointer over the drawing changes the readout's
    // text on every move and must never change the height of the status bar, hence the size of the drawing.
    // The cause, checked where it is decided (the computed layout): the readout is one line that owns the last row
    // of the bar, so whatever it says, it cannot make the bar wrap differently and resize the drawing under the pointer.
    const readout = await viewer.locator(".gds-status").evaluate(bar => {
      const pointer = bar.querySelector(".gds-pointer") as HTMLElement;
      const others = [...bar.children].filter(child => child !== pointer) as HTMLElement[];
      const style = getComputedStyle(pointer);
      return {
        whiteSpace: style.whiteSpace,
        lastRow: others.every(item => item.offsetTop + item.offsetHeight <= pointer.offsetTop + 1),
        oneLine: pointer.scrollHeight <= pointer.clientHeight + 1,
      };
    });
    expect(readout).toEqual({ whiteSpace: "nowrap", lastRow: true, oneLine: true });
    const stage = viewer.locator(".gds-stage");
    const bitmapSize = () => canvas.evaluate((element: HTMLCanvasElement) => [element.width, element.height]);
    const stageBefore = await stage.boundingBox();
    const bitmapBefore = await bitmapSize();
    const area = (await canvas.boundingBox())!;
    for (const [across, down] of [[0.2, 0.3], [0.5, 0.5], [0.8, 0.7], [0.05, 0.95], [0.95, 0.05]]) {
      await page.mouse.move(area.x + area.width * across, area.y + area.height * down);
      await expect(viewer.locator(".gds-pointer")).toContainText("Pointer x");
    }
    await page.mouse.move(0, 0); // off the layout: the readout goes back to its resting text
    await expect(viewer.locator(".gds-pointer")).toContainText("move over the layout");
    expect(await stage.boundingBox()).toEqual(stageBefore);
    expect(await bitmapSize()).toEqual(bitmapBefore);
    await page.screenshot({ path: "test-results/pipeline-layout-viewer.png" });

    // Reload: the record is rebuilt from the saved run, nothing is run again.
    await page.reload();
    await expect(page.getByTestId("project-switcher")).toContainText("E2E Pipeline", { timeout: 30_000 });
    panel = await openPipeline(page);
    await expect(panel.getByRole("list", { name: "Pipeline stages" }).getByRole("listitem")).toHaveCount(11);
    await expect(panel.getByRole("button", { name: "View layout" })).toBeVisible();
    await page.screenshot({ path: "test-results/pipeline-panel.png" });
  });
});

test("a failed run says where, quotes LibreLane and offers what to try, and still opens its layout", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  const project = await createProject(page, "E2E Pipeline Failure");
  await recordRun(page, project, "timing-failure", "asic-e2efail00001");
  await page.reload();
  await expect(page.getByTestId("project-switcher")).toContainText("E2E Pipeline Failure", { timeout: 30_000 });
  const panel = await openPipeline(page);
  const stages = panel.getByRole("list", { name: "Pipeline stages" }).getByRole("listitem");
  const timing = stages.filter({ hasText: "Timing & power analysis" });
  await expect(timing).toContainText("Failed");
  // The failed stage opens by itself with LibreLane's own words and the fix to try.
  await expect(timing).toContainText("Setup violations found in the following corners");
  await expect(timing).toContainText("max_ss_100C_1v60");
  await expect(timing).toContainText("Lengthen the clock period");
  await expect(panel.getByRole("article", { name: "Build checks" })).toContainText("Failed");
  await expect(panel.getByRole("article", { name: "Target precheck" })).toContainText("Not applicable");
  await expect(panel.getByRole("article", { name: "External fabrication acceptance" })).toContainText("Not established");
  // The layout the flow produced is still inspectable, flagged as not accepted.
  await expect(panel.getByText("did not pass")).toBeVisible();
  await expect(panel.getByRole("button", { name: "View layout" })).toBeVisible();
});

test("a stopped partial run is not called a failed build, and an interrupted run is never passed", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  const project = await createProject(page, "E2E Pipeline Partial");
  await recordRun(page, project, "partial", "asic-e2epart00001");
  await page.reload();
  await expect(page.getByTestId("project-switcher")).toContainText("E2E Pipeline Partial", { timeout: 30_000 });
  const panel = await openPipeline(page);
  await expect(panel.getByRole("article", { name: "Build checks" })).toContainText("Not run");
  await expect(panel.getByRole("article", { name: "Build checks" })).toContainText("never judged for acceptance");
  const stages = panel.getByRole("list", { name: "Pipeline stages" }).getByRole("listitem");
  await expect(stages.filter({ hasText: "Routing" })).toContainText("Skipped");
  await expect(stages.filter({ hasText: "Floorplan & power grid" })).toContainText("Passed");

  // A run that says "running" but belongs to a daemon that is gone is unknown, never passed.
  await recordRun(page, project, "interrupted", "asic-e2eintr00001");
  await page.reload();
  await expect(page.getByTestId("project-switcher")).toContainText("E2E Pipeline Partial", { timeout: 30_000 });
  const reopened = await openPipeline(page);
  await reopened.getByLabel(/Run|Past runs/).first().selectOption({ index: 0 }).catch(() => undefined);
  await expect(reopened.getByRole("article", { name: "Build checks" })).toContainText(/Failed|unknown/);
  await expect(reopened.getByRole("article", { name: "Build checks" })).not.toContainText("Passed");
});

test("the external outcome can only be recorded as self-reported and says so", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  const project = await createProject(page, "E2E Pipeline External");
  await recordRun(page, project, "passing", "asic-e2eextr00001");
  await page.reload();
  await expect(page.getByTestId("project-switcher")).toContainText("E2E Pipeline External", { timeout: 30_000 });
  const panel = await openPipeline(page);
  const external = panel.getByRole("article", { name: "External fabrication acceptance" });
  await expect(external).toContainText("Self-reported: NanoMuck cannot verify this.");
  await external.getByRole("button", { name: "Record an outcome from the operator" }).click();
  await external.getByLabel("Reference (submission, ticket or shuttle id)").fill("shuttle ticket 42");
  await external.getByRole("button", { name: "Save self-reported outcome" }).click();
  await expect(external).toContainText("Recorded as self-reported");
  await expect(external).toContainText("not verified by NanoMuck");
  // Build checks and the target precheck are untouched by it.
  await expect(panel.getByRole("article", { name: "Target precheck" })).toContainText("Not applicable");
  await page.reload();
  await expect(page.getByTestId("project-switcher")).toContainText("E2E Pipeline External", { timeout: 30_000 });
  const again = (await openPipeline(page)).getByRole("article", { name: "External fabrication acceptance" });
  await expect(again).toContainText("shuttle ticket 42");
  await expect(again).toContainText("Self-reported");
});
