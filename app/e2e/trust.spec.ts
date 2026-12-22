import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { STAND_IN_URL } from "./standin";
import { openWorkflow, runCommand, trustProject } from "./support";
import { createProject, type Project } from "./wave-support";

// "Run code from this project?" (ide/projectTrust.ts) in the real UI against a real daemon: a project that came as a ZIP can be read,
// edited and saved without a question, and nothing of it runs before the yes. The ready runtime is the stand-in, which runs no tool.
test.use({ baseURL: STAND_IN_URL });

const question = (page: Page) => page.getByRole("dialog", { name: "Run code from this project?" });
const lines = (page: Page) => page.locator('[data-workspace-panel="design"] .monaco-editor .view-lines');
/** The editor's own Simulate; Run output has one as well. */
const simulate = (page: Page) => page.locator(".tile-workspace").getByRole("button", { name: "Simulate", exact: true }).first().click(); // not the stage of that name
const runs = (project: Project) => existsSync(join(project.root, ".wafersmith", "runs"));

/** A project of this test, shared as a ZIP and imported again under another folder: what a colleague receives. */
async function receiveZip(page: Page, name: string, folder: string): Promise<Project> {
  const sent = await createProject(page, name);
  const { origin } = new URL(page.url());
  const post = async <T,>(path: string, data: object) => {
    const answer = await page.request.post(`${origin}${path}`, { headers: { Origin: origin }, data });
    expect(answer.status(), await answer.text()).toBe(200);
    return await answer.json() as T;
  };
  const zip = await post<{ path: string }>("/api/v1/suite/export", { descriptorPath: sent.descriptorPath, acknowledged: true, files: [basename(sent.descriptorPath), "src/counter.sv", "tb/counter_tb.sv"] });
  return post<Project>("/api/v1/suite/import", { archivePath: join(sent.root, zip.path), destination: join(mkdtempSync(join(tmpdir(), "sb-e2e-")), folder) });
}

/** "Open project…" as a person runs it, with the file picker answered by the test (a browser has no native one). */
async function openProject(page: Page, project: Project) {
  await page.evaluate((path) => { Object.assign(window, { pywebview: { api: { select_path: async () => path } } }); }, project.descriptorPath);
  const listed = page.waitForResponse(response => new URL(response.url()).searchParams.get("root") === project.root && response.url().includes("/api/v1/projects/files"));
  await runCommand(page, "Open project", "File");
  await listed;
  await expect(page.locator('[data-workspace-panel="explorer"] .tree-row').filter({ hasText: /^counter\.sv$/ })).toBeVisible({ timeout: 30_000 });
}

test("a received ZIP is read and edited without a question, and runs only after the person trusted it, once", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const project = await receiveZip(page, "E2E Trust Sent", "Von Jürgen O'Brien");
  const asked: { path: string; status: number }[] = [];
  page.on("response", response => {
    const path = new URL(response.url()).pathname;
    if (response.request().method() === "POST" && /\/(simulations|rtl-lint|projects\/trust)$/.test(path)) asked.push({ path, status: response.status() });
  });
  await openProject(page, project);

  // Looking at and editing files runs nothing, so it asks nothing.
  await page.locator('[data-workspace-panel="explorer"] .tree-row').filter({ hasText: /^counter\.sv$/ }).click();
  await expect(lines(page)).toContainText("module", { timeout: 30_000 });
  await expect(async () => {
    await lines(page).click();
    await page.keyboard.press("Control+Home");
    await page.keyboard.type("// read by grace ");
    await page.keyboard.press("Control+s");
    expect(readFileSync(join(project.root, "src", "counter.sv"), "utf8")).toContain("// read by grace");
  }).toPass({ timeout: 30_000 });
  await expect(question(page)).toBeHidden();
  expect(asked).toEqual([]);

  // Cancel has the focus, so Enter starts nothing.
  await simulate(page);
  await expect(question(page)).toBeVisible();
  await expect(question(page)).toContainText(project.root);
  await expect(question(page)).toContainText("This is not a sandbox");
  await expect(question(page).getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(question(page)).toBeHidden();
  await expect(page.locator(".toast")).toContainText("Nothing was started: you did not trust this project.");
  expect(asked).toEqual([{ path: "/api/v1/simulations", status: 409 }]);
  expect(runs(project)).toBe(false);

  // After the yes the same run starts, exactly once.
  asked.length = 0;
  await simulate(page);
  await question(page).getByRole("button", { name: "Trust this project" }).click();
  await expect(question(page)).toBeHidden();
  await expect.poll(() => asked.map(request => request.path)).toEqual(["/api/v1/simulations", "/api/v1/projects/trust", "/api/v1/simulations"]);
  expect(asked.map(request => request.status)).toEqual([409, 200, 202]);

  // And it is never asked again, not after a reload either. Another check this time: the stand-in's simulation never ends.
  await page.reload();
  await expect(page.getByTestId("project-switcher")).toContainText("E2E Trust Sent", { timeout: 30_000 });
  asked.length = 0;
  await openWorkflow(page, "Verify", "Characterization & signoff");
  await page.locator("article").filter({ hasText: "RTL lint" }).getByRole("button", { name: "Run lint" }).click();
  await expect.poll(() => asked).toEqual([{ path: "/api/v1/engineering/rtl-lint", status: 202 }]);
  await expect(question(page)).toBeHidden();
});

test("a project made here is not asked about, and the helper of the other tests answers for a received one", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const received = await receiveZip(page, "E2E Trust Mine", "Received");
  const started = () => page.waitForResponse(response => response.url().endsWith("/api/v1/simulations"));
  const mine = started();
  await simulate(page);
  expect((await mine).status()).toBe(202);

  await trustProject(page, received.descriptorPath);
  await openProject(page, received);
  const theirs = started();
  await simulate(page);
  expect((await theirs).status()).toBe(202);
  await expect(question(page)).toBeHidden();
});
