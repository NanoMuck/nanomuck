import { chooseExample } from "./start-card";
// Shared steps of the W6 browser tests: a project with a recorded run (a fixture in the project's run folder, as the other
// wave specs do it: no simulator runs here), the run panel, and the viewer's own tools.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Download, type Locator, type Page } from "@playwright/test";
import { runCommand } from "./support";

export const counter = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "fixtures/wave/real/counter.vcd"), "utf8");

export interface Project { root: string; descriptorPath: string }

export async function createProject(page: Page, name: string, template = "counter"): Promise<Project> {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Create project" })).toBeEnabled({ timeout: 30_000 });
  await chooseExample(page, template);
  await page.getByLabel("Project name").fill(name);
  await page.locator(".path-input input").fill(mkdtempSync(join(tmpdir(), "sb-e2e-")));
  const response = page.waitForResponse((r) => r.url().endsWith("/api/v1/projects") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Create project" }).click();
  return await (await response).json();
}

/** Writes a recorded run into the project; the newest one is the run panel's "Last recorded run". */
export function recordRun(project: Project, files: Record<string, string>, extra: { kind?: string; status?: string; logs?: string[] } = {}): string {
  // Each job manager restores only the ids with its own prefix.
  const id = `${extra.kind === "analog_simulation" ? "spice" : "sim"}-e2ew6${String(Math.floor(Math.random() * 1e6)).padStart(6, "0")}`;
  const directory = join(project.root, ".wafersmith", "runs", id);
  const now = new Date().toISOString();
  for (const [name, data] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, name)), { recursive: true });
    writeFileSync(join(directory, name), data);
  }
  const mediaType = (name: string) => (name.endsWith(".vcd") ? "application/vnd.vcd" : "text/csv; profile=waveform");
  writeFileSync(join(directory, "job.json"), JSON.stringify({
    id, kind: extra.kind ?? "simulation", status: extra.status ?? "succeeded", stage: "complete", progress: 1, projectRoot: project.root, projectName: "E2E Wave W6",
    createdAt: now, startedAt: now, completedAt: now, commands: [["fixture"]], toolVersions: { fixture: "recorded" }, logs: extra.logs ?? ["fixture"],
    artifacts: Object.keys(files).map((name) => ({ name: name.split("/").at(-1), path: `.wafersmith/runs/${id}/${name}`, mediaType: mediaType(name) })),
  }));
  return id;
}

export async function reopen(page: Page, project: Project): Promise<void> {
  await page.request.post("/api/v1/projects/open", { data: { descriptorPath: project.descriptorPath } });
  await page.reload();
}

/** Opens the newest run's first waveform from the run panel. */
export async function openRun(page: Page, project: Project, file = "wave.vcd", domain = "Digital"): Promise<void> {
  await reopen(page, project);
  await runCommand(page, "Go to Run output");
  const card = page.getByRole("region", { name: `${domain} run output` }).getByRole("article", { name: "Last recorded run" });
  await card.getByRole("button", { name: `Open waveform (${file})` }).click({ timeout: 30_000 });
  await expect(page.getByRole("img", { name: domain === "Digital" ? /Simulation waveform/ : /waveforms|plot|Analog/i }).first()).toBeVisible({ timeout: 30_000 });
}

export const option = (page: Page, label: string): Locator => page.locator('.wave-doc:visible [role="option"]').filter({ hasText: new RegExp(`^${label.replace(/[[\]]/g, "\\$&")}$`) });
export const saveButton = (page: Page): Locator => page.locator('[data-command="view.save"]:visible');
/** The one menu of a viewer's header: what its strip has no room for stands there. */
export const viewerMenu = (page: Page): Locator => page.getByRole("button", { name: /^Panel menu, (wave\.vcd|waveforms\.csv)/ });
/** Save view, on its button or, in a tight strip, on the menu of the header. */
export async function saveView(page: Page): Promise<void> {
  if (await saveButton(page).count()) { await saveButton(page).click(); return; }
  await viewerMenu(page).click();
  await page.getByRole("menuitem", { name: /^Save view/ }).click();
}

/** The saved views of the project: file name to parsed text. */
export function savedViews(project: Project): Record<string, { key: string; kind: string; rows: unknown[]; hidden?: string[]; layout: { nameWidth: number; valueWidth: number } }> {
  let names: string[] = [];
  try { names = readdirSync(join(project.root, "waveform-views")); } catch { /* not saved yet */ }
  return Object.fromEntries(names.filter((n) => n.endsWith(".sbview.json")).map((n) => [n, JSON.parse(readFileSync(join(project.root, "waveform-views", n), "utf8"))]));
}

export async function exportItem(page: Page, item: string | RegExp): Promise<void> {
  await page.locator('[data-tool="export"]:visible').click();
  await page.getByRole("menuitem", { name: item }).click();
}

/** Runs an export and returns the downloaded bytes with the time from the click to the file. */
export async function download(page: Page, item: string | RegExp): Promise<{ bytes: Buffer; name: string; ms: number }> {
  await page.locator('[data-tool="export"]:visible').click();
  const waiting = page.waitForEvent("download", { timeout: 30_000 });
  const started = Date.now();
  await page.getByRole("menuitem", { name: item }).click();
  const file: Download = await waiting;
  const path = await file.path();
  return { bytes: readFileSync(path), name: file.suggestedFilename(), ms: Date.now() - started };
}
