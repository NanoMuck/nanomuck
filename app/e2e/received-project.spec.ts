import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { STAND_IN_URL } from "./standin";
import { appMenu, runCommand } from "./support";
import { createProject, type Project } from "./wave-support";

// What a person meets who receives a project, in one go: the import dialog (BundleImportDialog), "Run code from this project?"
// (ProjectTrustDialog) and the recorded tool versions that this PC does not have (LockRefusalDialog). Each has tests of its own; these
// watch them together, in the real UI against a real service. The ready runtime is the stand-in, which runs no tool.
const suite = (page: Page) => page.getByRole("region", { name: "Design suite", exact: true });
const importer = (page: Page) => page.getByRole("dialog", { name: "Open a shared project (ZIP)" });
const trust = (page: Page) => page.getByRole("dialog", { name: "Run code from this project?" });
const versions = (page: Page) => page.getByRole("dialog", { name: "This project records other tool versions" });
const toast = (page: Page) => page.locator(".toast");
const NOT_SET_UP = "You can look at the files now. To run it, set up the Linux tools first (Runtime Setup).";
const asicRuns = (root: string) => {
  const folder = join(root, ".wafersmith", "runs");
  return existsSync(folder) ? readdirSync(folder).filter(name => name.startsWith("asic-")) : [];
};

/** Records tool versions in the sender's project which no PC has: the lock a window of the sender's would have written there. */
function recordOtherVersions(project: Project) {
  const digest = createHash("sha256").update(readFileSync(project.descriptorPath, "utf8").replace(/\r\n/g, "\n")).digest("hex");
  const tool = (version: string) => ({ version, revision: "a".repeat(40), reportedRevision: null });
  writeFileSync(join(project.root, "nanomuck.lock.json"), `${JSON.stringify({
    schemaVersion: 1, bundle: { id: "sender-tools", channel: "lts", manifestSha256: "b".repeat(64) },
    tools: { librelane: tool("2.9.9"), verilator: tool("4.999") }, pdk: null,
    runtime: { base: "Ubuntu-24.04", generation: 1 }, descriptorSha256: digest,
    createdBy: { app: null, daemon: "0.5.0" }, pinnedAt: "2026-12-01T12:00:00Z",
  }, null, 2)}\n`);
}

/** Shares a new project through the window and gives the ZIP and an empty folder of the receiver's. */
async function shareOne(page: Page, name: string) {
  const sent = await createProject(page, name);
  recordOtherVersions(sent);
  await appMenu(page, "File", "Share project…");
  await expect(suite(page).getByRole("group", { name: "Files this project needs" }).getByLabel("nanomuck.lock.json")).toBeChecked();
  await suite(page).getByLabel("I reviewed this selection for secrets, missing dependencies and redistribution rights.").check();
  await suite(page).getByRole("button", { name: "Create the ZIP" }).click();
  const ready = suite(page).getByRole("status").filter({ hasText: "The ZIP is ready." });
  await expect(ready).toBeVisible();
  const parent = join(mkdtempSync(join(tmpdir(), "sb-e2e-")), "Jürgen O'Brien");
  mkdirSync(parent);
  return { zip: (await ready.locator("code").first().textContent())!, parent };
}

/** Opens the ZIP in the import dialog; `before` looks at the dialog before anything is imported. Gives the new project folder. */
async function receive(page: Page, zip: string, parent: string, folder: string, before: () => Promise<void>): Promise<string> {
  await runCommand(page, "Open a shared project", "File");
  await before();
  await importer(page).getByLabel("ZIP file").fill(zip);
  await importer(page).getByLabel("Name of the new folder").fill(folder);
  await importer(page).getByLabel("Put it in this folder").fill(parent);
  await importer(page).getByRole("button", { name: "Import and open" }).click();
  await expect(importer(page)).toBeHidden({ timeout: 30_000 });
  await expect.poll(() => page.evaluate(() => localStorage.getItem("nanomuck.lastProject"))).toContain(folder);
  expect(existsSync(join(parent, folder, "nanomuck.lock.json"))).toBe(true);
  return join(parent, folder);
}

/** From here on, everything that asks for a run or answers one of the two questions. */
function watch(page: Page) {
  const asked: { path: string; status: number }[] = [];
  page.on("response", response => {
    const path = new URL(response.url()).pathname.replace("/api/v1/", "");
    if (response.request().method() === "POST" && /^(flows\/asic|simulations|projects\/(trust|lock.*))$/.test(path)) asked.push({ path, status: response.status() });
  });
  return asked;
}
/** Remembers whether both questions were ever in the page together, at any change of it: a look from the test could miss a moment. */
const watchBothOpen = (page: Page) => page.evaluate(() => {
  const seen = window as unknown as { bothOpen: boolean; questions: string[] };
  Object.assign(seen, { bothOpen: false, questions: [] });
  new MutationObserver(() => {
    const open = ["project-trust", "lock-refusal"].filter(id => document.querySelector(`[data-testid="${id}"]`));
    if (open.length > 1) seen.bothOpen = true;
    if (open.length === 1 && seen.questions[seen.questions.length - 1] !== open[0]) seen.questions.push(open[0]!);
  }).observe(document.body, { childList: true, subtree: true, attributes: true });
});
const questionsSeen = (page: Page) => page.evaluate(() => {
  const { bothOpen, questions } = window as unknown as { bothOpen: boolean; questions: string[] };
  return { bothOpen, questions };
});

test("without the Linux tools the import dialog says so before anything is imported, and importing starts nothing", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const { zip, parent } = await shareOne(page, "E2E Sent One");
  const asked = watch(page);
  const root = await receive(page, zip, parent, "Received One", async () => {
    await expect(importer(page)).toContainText(NOT_SET_UP);
    expect(readdirSync(parent)).toEqual([]);
  });
  await expect(trust(page)).toBeHidden();
  await expect(versions(page)).toBeHidden();
  expect(asked).toEqual([]);
  expect(existsSync(join(root, ".wafersmith", "runs"))).toBe(false);
});

test.describe("with a ready runtime (stand-in, runs no tool)", () => {
  test.use({ baseURL: STAND_IN_URL });

  test("a received project asks for trust, then about the tool versions, and starts one job; Cancel starts nothing and says so", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const { zip, parent } = await shareOne(page, "E2E Sent Two");
    const asked = watch(page);
    const root = await receive(page, zip, parent, "Received Two", async () => {
      await expect(importer(page)).toContainText("Importing runs nothing.");
      await expect(importer(page)).not.toContainText(NOT_SET_UP); // they are set up here
    });
    await watchBothOpen(page);
    const build = () => runCommand(page, "Build ASIC", "Run");
    const refusedStart = { path: "flows/asic", status: 409 };

    // Cancel at the first question.
    await build();
    await expect(trust(page)).toBeVisible();
    await trust(page).getByRole("button", { name: "Cancel" }).click();
    await expect(toast(page)).toHaveText(/^Nothing was started: you did not trust this project\./);
    await expect(versions(page)).toBeHidden();
    expect(asked).toEqual([refusedStart]);

    // Trust it, then cancel at the second.
    await build();
    await trust(page).getByRole("button", { name: "Trust this project" }).click();
    await expect(versions(page)).toBeVisible();
    await expect(trust(page)).toBeHidden();
    await expect(versions(page)).toContainText("the project records 2.9.9");
    await versions(page).getByRole("button", { name: "Cancel" }).click();
    await expect(versions(page)).toBeHidden();
    await expect(toast(page)).toHaveText(/^Nothing was started: you did not choose which tool versions to use\./);
    expect(asked).toEqual([refusedStart, refusedStart, { path: "projects/trust", status: 200 }, refusedStart]);
    expect(asicRuns(root)).toEqual([]);

    // Trust is not asked for again; "Run once" starts the same build, once.
    asked.length = 0;
    await build();
    await versions(page).getByRole("button", { name: "Run once with this PC's tools" }).click();
    await expect(versions(page)).toBeHidden();
    await expect.poll(() => asked).toEqual([refusedStart, { path: "projects/lock/custom-run", status: 200 }, { path: "flows/asic", status: 202 }]);
    await expect.poll(() => asicRuns(root)).toHaveLength(1);
    expect(await questionsSeen(page)).toEqual({ bothOpen: false, questions: ["project-trust", "lock-refusal"] });
  });

  test("Simulate asks for trust only: it does not check the recorded tool versions", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const { zip, parent } = await shareOne(page, "E2E Sent Three");
    const asked = watch(page);
    await receive(page, zip, parent, "Received Three", async () => undefined);
    await watchBothOpen(page);
    await page.getByRole("button", { name: "Simulate", exact: true }).first().click();
    await trust(page).getByRole("button", { name: "Trust this project" }).click();
    await expect.poll(() => asked).toEqual([{ path: "simulations", status: 409 }, { path: "projects/trust", status: 200 }, { path: "simulations", status: 202 }]);
    await expect(trust(page)).toBeHidden();
    expect(await questionsSeen(page)).toEqual({ bothOpen: false, questions: ["project-trust"] });
  });
});
