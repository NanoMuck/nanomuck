// What only a real layout can show: the tabs of Characterization & signoff stay on one row, Fit shows the whole gate
// schematic, a picture's percentage is the width on screen against its own width, and run buttons are blocked only
// where the service says the tool is not there. No tool runs.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { STAND_IN_URL } from "./standin";
import { runCommand } from "./support";
import { createProject, type Project } from "./wave-support";

async function open(page: Page, name: string, files: Record<string, string | Buffer> = {}): Promise<Project> {
  await page.setViewportSize({ width: 1280, height: 800 });
  const project = await createProject(page, name);
  const shown = () => expect(page.locator(".tile-workspace .dv-tab").first()).toBeVisible({ timeout: 30_000 });
  await shown(); // a reload before this would not find the project again
  for (const [file, data] of Object.entries(files)) {
    mkdirSync(dirname(join(project.root, file)), { recursive: true });
    writeFileSync(join(project.root, file), data);
  }
  await page.reload(); // the app opens the project again, now with these files
  await shown();
  return project;
}
const openFile = (page: Page, file: string) => page.getByRole("button", { name: file }).click({ timeout: 30_000 });

/** A grey PNG of the given size. */
function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8;
  const rows = Buffer.alloc((width + 1) * height, 128);
  for (let row = 0; row < height; row++) rows[row * (width + 1)] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

/** A tall netlist: many cells of one rank, as a build's gate level has. */
const NETLIST = `module counter(clk, q);\n  input clk;\n  output q;\n${Array.from({ length: 60 }, (_, index) =>
  `  sky130_fd_sc_hd__dfxtp_2 _${index + 100}_ (.CLK(clk), .D(n${index}), .Q(n${index + 1}));\n  sky130_fd_sc_hd__inv_2 _${index + 300}_ (.A(n1), .Y(m${index}));\n`).join("")}  assign q = n60;\nendmodule\n`;

test("the four tabs of Characterization & signoff stay on one row, also in a narrow window", async ({ page }) => {
  await open(page, "Screens tabs");
  await runCommand(page, "Characterization & signoff", "Verify");
  const strip = page.getByRole("tablist", { name: "Characterization sections" });
  await expect(strip).toBeVisible({ timeout: 30_000 });
  /** How many rows the tabs take, and how much of the strip is out of view. */
  const rows = () => strip.evaluate((list: HTMLElement) => [new Set([...list.children].map(tab => (tab as HTMLElement).offsetTop)).size, list.scrollWidth - list.clientWidth]);
  // 1280 is the width of the window check; narrower, the labels wrap inside their tabs.
  for (const width of [1280, 1100, 1000]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(rows, { message: `${width}` }).toEqual([1, 0]);
  }
  // The keyboard still reaches the last one.
  await strip.getByRole("tab", { name: /Digital checks/ }).focus();
  await page.keyboard.press("End");
  await expect(strip.getByRole("tab", { name: "Runs" })).toHaveAttribute("aria-selected", "true");
});

test("the browser overview of a netlist opens, and Fit returns, with the whole drawing in view", async ({ page }) => {
  await open(page, "Screens netlist", { "gates/counter.nl.v": NETLIST });
  await openFile(page, "counter.nl.v");
  await page.getByRole("button", { name: "Browser overview" }).click();
  const view = page.locator(".synthesis-viewport");
  const drawing = view.locator("img");
  await expect(drawing).toBeVisible({ timeout: 60_000 });
  const hidden = () => view.evaluate((box: HTMLElement) => [box.scrollWidth - box.clientWidth, box.scrollHeight - box.clientHeight]);
  await expect.poll(hidden).toEqual([0, 0]);
  const opened = (await drawing.boundingBox())!.width;
  const bar = page.locator(".synthesis-toolbar");
  await bar.getByRole("button", { name: "Zoom in schematic" }).click();
  await bar.getByRole("button", { name: "Zoom in schematic" }).click();
  await expect.poll(async () => (await hidden()).some(more => more > 0)).toBe(true);
  await bar.getByRole("button", { name: "Fit" }).click();
  await expect.poll(hidden).toEqual([0, 0]);
  expect((await drawing.boundingBox())!.width).toBeCloseTo(opened, 0);
});

/** The width on screen against the picture's own, as the label must say it. */
const onScreen = (image: Locator) => image.evaluate((item: HTMLImageElement) => `${Math.round(item.clientWidth / item.naturalWidth * 100)}%`);

test("a project picture's percentage is its width on screen against its own, and Actual size is its own pixels", async ({ page }) => {
  await open(page, "Screens picture", { "plot.png": png(1200, 900) });
  await openFile(page, "plot.png");
  const viewer = page.locator(".image-view");
  const image = viewer.locator("img");
  const label = viewer.locator('.output-toolbar button[aria-label="Zoom out"] + span');
  await expect(label).toHaveText(/^\d+%$/, { timeout: 30_000 });
  expect(await label.textContent()).toBe(await onScreen(image));
  expect(await image.evaluate((item: HTMLImageElement) => item.clientWidth)).toBeLessThan(1200);
  await viewer.getByRole("button", { name: "Actual size" }).click();
  await expect(label).toHaveText("100%");
  expect(await image.evaluate((item: HTMLImageElement) => item.clientWidth)).toBe(1200);
  await viewer.getByRole("button", { name: "Fit to window" }).click();
  await expect.poll(async () => await label.textContent() === await onScreen(image) && await label.textContent() !== "100%").toBe(true);
  // A narrower window shrinks the fitted picture, and the figure follows.
  const before = await label.textContent();
  await page.setViewportSize({ width: 1000, height: 800 });
  await expect.poll(async () => await label.textContent() !== before && await label.textContent() === await onScreen(image)).toBe(true);
});

test("a run's picture says its percentage the same way", async ({ page }) => {
  const project = await open(page, "Screens run picture");
  // The service keeps jobs by id: each run of this test records its own.
  const id = `sim-screens${Date.now()}`, folder = join(project.root, ".wafersmith", "runs", id);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "plot.png"), png(1200, 900));
  writeFileSync(join(folder, "job.json"), JSON.stringify({ id, kind: "simulation", status: "succeeded", projectRoot: project.root, projectName: "Screens run picture",
    createdAt: "2026-11-25T09:30:00Z", artifacts: [{ name: "plot.png", path: `.wafersmith/runs/${id}/plot.png`, mediaType: "image/png" }] }));
  await page.reload();
  await expect(page.locator(".tile-workspace .dv-tab").first()).toBeVisible({ timeout: 30_000 });
  await runCommand(page, "Go to Results");
  const results = page.locator(".results-browser");
  await expect(async () => {
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(results).toContainText("1 matching output", { timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  await results.getByRole("button", { name: /^plot\.png/ }).click();
  const image = page.getByRole("img", { name: "ASIC layout" });
  const label = page.locator(".strip-status").filter({ hasText: /%$/ });
  await expect(image).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => await label.textContent() === await onScreen(image)).toBe(true);
  expect(await label.textContent()).not.toBe("100%");
});

const journey = (page: Page) => page.getByRole("table", { name: "Journey" });
const row = (page: Page, name: string) => journey(page).getByRole("row").filter({ hasText: name });
const build = (page: Page) => row(page, "ASIC build");
const simulation = (page: Page) => row(page, "RTL simulation");

const repo = resolve(process.cwd(), "..");
const python = resolve(repo, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
/** What a simulation of the project as it is now records about its files and settings, from the service's own code. */
const INPUTS = `import json, sys
sys.path.insert(0, sys.argv[1])
from nanomuckd.freshness import settings_digest
from nanomuckd.projects import ProjectService
projects = ProjectService()
project = projects.open(sys.argv[2])
print(json.dumps({"inputFingerprint": projects.input_fingerprint(project), "settingsDigest": settings_digest(project.descriptor, "simulation")}))`;

/** A simulation that passed on the project as it is and a build that is out of date: the build is then the next step, so the simulation row has its own "Run again". */
async function withEarlierResults(page: Page, project: Project) {
  const stamp = Date.now(); // the service keeps jobs by id
  const inputs = JSON.parse(execFileSync(python, ["-c", INPUTS, join(repo, "daemon"), project.descriptorPath], { encoding: "utf-8" })) as object;
  for (const [id, kind, current] of [[`sim-screens${stamp}`, "simulation", inputs], [`asic-screens${stamp}`, "asic_flow", {}]] as const) {
    const folder = join(project.root, ".wafersmith", "runs", id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "job.json"), JSON.stringify({ id, kind, status: "succeeded", projectRoot: project.root, projectName: "Screens", createdAt: "2026-11-25T09:30:00Z", artifacts: [], ...current }));
  }
  await page.reload();
}

test("without the tools, the Overview's runs and the native netlist view say so instead of looking usable", async ({ page }) => {
  const tool = await (await page.request.get("/api/v1/tools/verilator")).json() as { available: boolean };
  test.skip(tool.available, "This service has the tools (SB_E2E_REAL_TOOLS)");
  const project = await open(page, "Screens not ready", { "gates/counter.nl.v": NETLIST });
  await runCommand(page, "Go to Project overview");
  await expect(build(page).getByRole("button", { name: "Run", exact: true })).toBeDisabled({ timeout: 30_000 });
  await expect(build(page)).toContainText("The build tools are not ready.");
  await expect(build(page).getByRole("button", { name: "Check again" })).toBeVisible();
  await openFile(page, "counter.nl.v");
  await expect(page.getByRole("button", { name: "Open focused native schematic" })).toBeDisabled({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Open native Yosys view" })).toBeDisabled();
  await expect(page.locator(".native-gate-intro")).toContainText("Yosys is not ready.");
  await withEarlierResults(page, project);
  await runCommand(page, "Go to Project overview");
  await expect(simulation(page).getByRole("button", { name: "Run again" })).toBeDisabled({ timeout: 30_000 });
  await expect(simulation(page)).toContainText("The simulator is not ready.");
});

test.describe("with a ready runtime (stand-in)", () => {
  test.use({ baseURL: STAND_IN_URL });

  test("the Overview's runs are usable", async ({ page }) => {
    const project = await open(page, "Screens ready");
    // Checked after both tool answers have arrived: while they are asked every button is enabled anyway.
    const answered = () => Promise.all(["/api/v1/tools/verilator?", "/api/v1/flows/adapters?"].map(path => page.waitForResponse(response => response.url().includes(path))));
    let answers = answered();
    await page.reload();
    for (const response of await answers) expect(response.ok()).toBe(true);
    await runCommand(page, "Go to Project overview");
    await expect(build(page).getByRole("button", { name: "Run", exact: true })).toBeEnabled({ timeout: 30_000 });
    await expect(journey(page)).not.toContainText("not ready");
    answers = answered();
    await withEarlierResults(page, project);
    await answers;
    await runCommand(page, "Go to Project overview");
    await expect(simulation(page).getByRole("button", { name: "Run again" })).toBeEnabled({ timeout: 30_000 });
    await expect(journey(page).getByRole("button", { name: "Re-run build" })).toBeVisible();
    await expect(journey(page)).not.toContainText("not ready");
  });
});
