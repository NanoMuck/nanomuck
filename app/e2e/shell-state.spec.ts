// What the shell keeps and takes (2026-11-30), in real Chromium: unsaved text across a project switch and a reload, a run that ends
// while the user types, "Open failing check", and a project's kept tabs across a switch. Runs are recorded fixtures: no tool runs.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { STAND_IN_URL } from "./standin";
import { runCommand } from "./support";
import { counter, createProject, recordRun, reopen, type Project } from "./wave-support";

const editor = (page: Page) => page.locator('[data-workspace-panel="design"] .monaco-editor');
const lines = (page: Page) => editor(page).locator(".view-lines");

/** The Verilog source of the project on the screen: a new project opens on its tutorial, an older one on the file that was open last. */
async function openSource(page: Page) {
  await page.locator('[data-workspace-panel="explorer"] .tree-row').filter({ hasText: /^counter\.sv$/ }).click({ timeout: 30_000 });
  await expect(lines(page)).toContainText("module", { timeout: 30_000 });
}

/** Types at the start of the file until its tab says it is unsaved (a project that has just loaded still moves the focus once). */
async function typeUnsaved(page: Page, text: string) {
  await expect(async () => {
    await lines(page).click();
    await page.keyboard.press("Control+Home");
    await page.keyboard.type(text);
    await expect(page.locator(".dv-tab").filter({ hasText: "•" })).toHaveCount(1, { timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
}

/** Another project in the same window: without the remembered one the window opens on its start screen. */
async function createAnother(page: Page, name: string) {
  await expect(page.locator(".tile-workspace .dv-tab").first()).toBeVisible({ timeout: 30_000 }); // the one before it is shown
  await page.evaluate(() => localStorage.removeItem("nanomuck.lastProject"));
  return createProject(page, name);
}

/** "Open project…" as a person runs it, with the file picker answered by the test (a browser has no native one). */
async function openProject(page: Page, project: Project) {
  await page.evaluate((path) => { Object.assign(window, { pywebview: { api: { select_path: async () => path } } }); }, project.descriptorPath);
  await runCommand(page, "Open project", "File");
}

test("a project whose first source is gone opens on its project file, and a reload asks before it drops an edit", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const other = await createProject(page, "E2E Shell Other");
  const sources: string[] = JSON.parse(readFileSync(other.descriptorPath, "utf8")).design.sources;
  await openSource(page); // left on the very file that is gone when it is opened again
  await createAnother(page, "E2E Shell First");
  rmSync(join(other.root, sources[0]!));
  await openSource(page);
  await typeUnsaved(page, "// thrown away ");

  await openProject(page, other);
  await page.getByRole("dialog", { name: "Unsaved changes" }).getByRole("button", { name: "Discard changes" }).click(); // asked in the app
  await expect(page.getByRole("alert").filter({ hasText: sources[0]! })).toBeVisible({ timeout: 30_000 });
  await expect(lines(page)).toContainText('"schemaVersion"', { timeout: 30_000 });
  await expect(lines(page)).not.toContainText("thrown away");
  await lines(page).click();
  await page.keyboard.press("Control+S");
  expect(existsSync(join(other.root, sources[0]!)), "the first project's text must not be written into the second").toBe(false);

  await typeUnsaved(page, " ");
  const asked = page.waitForEvent("dialog");
  void page.evaluate(() => { setTimeout(() => window.location.reload(), 0); });
  const question = await asked;
  expect(question.type()).toBe("beforeunload");
  await question.dismiss();
  await expect(lines(page)).toContainText('"schemaVersion"');
});

test.describe("with a ready runtime", () => {
  test.use({ baseURL: STAND_IN_URL });

  test("a run that ends while the user types adds its waveform behind the editor and keeps the focus", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const project = await createProject(page, "E2E Shell Focus");
    const id = recordRun(project, { "wave.vcd": counter });
    await reopen(page, project);
    let done = false;
    let recorded: Record<string, unknown> = {};
    await page.route(`**/api/v1/jobs/${id}`, async (route) => {
      const answer = await route.fetch();
      recorded = await answer.json();
      await route.fulfill({ json: done ? recorded : { ...recorded, status: "running", stage: "simulating", artifacts: [] } });
    });
    await page.route("**/api/v1/simulations", async (route) => {
      const job = await (await page.request.get(`/api/v1/jobs/${id}`)).json();
      await route.fulfill({ json: { ...job, status: "running", stage: "simulating", artifacts: [] } });
    });
    await openSource(page);
    await expect(page.getByRole("button", { name: "Simulate", exact: true }).first()).toBeEnabled({ timeout: 30_000 });
    await page.keyboard.press("F5");
    await expect(page.getByRole("region", { name: "Digital run output" })).toBeVisible();
    await lines(page).click();
    await page.keyboard.type("// still ");
    done = true;
    const offer = page.getByRole("status").filter({ hasText: "wave.vcd is in a new tab" });
    await expect(offer).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(500); // past the frames a late focus request would take
    await page.keyboard.type("typing");
    await expect(lines(page)).toContainText("// still typing");
    await expect(page.locator(".wave-doc:visible")).toHaveCount(0);
    await expect(page.locator(".dv-tab").filter({ hasText: "wave.vcd" })).toHaveCount(1);
    await offer.getByRole("button", { name: "Open wave.vcd" }).click();
    await expect(page.locator(".wave-doc:visible")).toBeVisible({ timeout: 30_000 });
    await expect(offer).toHaveCount(0);
  });
});

test("Open failing check opens the waveform at the failure time", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const project = await createProject(page, "E2E Shell Failing");
  recordRun(project, { "wave.vcd": counter }, { status: "failed", logs: ["[synthetic] %Error: counter_tb.v:41: Assertion failed in counter_tb: count mismatch at 200 ns", "[synthetic] Aborting..."] });
  await page.route("**/api/v1/jobs/*/sim-events", (route) => route.fulfill({ json: { time: { value: "200", unit: "ns", source: "message" }, message: "count mismatch", signals: [] } }));
  // The fixture records no input fingerprint, so the service would call it out of date: the overview answers as for a current run.
  await page.route("**/api/v1/projects/overview?**", async (route) => {
    const overview = await (await route.fetch()).json();
    for (const result of overview.results) if (result.kind === "simulation") Object.assign(result, { state: "failed", staleReason: undefined });
    await route.fulfill({ json: overview });
  });
  await reopen(page, project);
  await page.getByRole("button", { name: "Open failing check" }).first().click({ timeout: 30_000 });
  await expect(page.locator(".wave-banner:visible")).toContainText("Failed at 200 ns: count mismatch", { timeout: 30_000 });
  await expect(page.locator(".wave-doc:visible .wave-cursor-text")).toHaveText("Cursor 200 ns");
});

test("a project left in Review keeps its kept tab and its second column when it is opened from another project", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const kept = await createProject(page, "E2E Shell Kept");
  recordRun(kept, { "wave.vcd": counter, "second.vcd": counter });
  await reopen(page, kept);
  await runCommand(page, "Go to Run output");
  const card = page.getByRole("region", { name: "Digital run output" }).getByRole("article", { name: "Last recorded run" });
  await card.getByRole("button", { name: "Open waveform (wave.vcd)" }).click({ timeout: 30_000 });
  await expect(page.locator(".wave-doc:visible")).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("Alt+4");
  await runCommand(page, "Split current output");
  await runCommand(page, "Go to Run output");
  await card.getByRole("button", { name: "second.vcd" }).click();
  const tabs = page.locator(".dv-tab").filter({ hasText: /(wave|second)\.vcd/ });
  await expect(tabs).toHaveCount(2);
  await createAnother(page, "E2E Shell Elsewhere"); // opens in Write
  await openProject(page, kept);
  await expect(tabs).toHaveCount(2, { timeout: 30_000 });
  await page.waitForTimeout(1_000); // nothing closes one a moment later
  await expect(tabs).toHaveCount(2);
});

test("double-clicking another file over unsaved text leaves the question open, and the project file's JSON editor logs no error", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", message => { if (message.type() === "error" || message.type() === "warning") errors.push(message.text()); });
  page.on("pageerror", error => errors.push(String(error)));
  await page.setViewportSize({ width: 1440, height: 900 });
  const project = await createProject(page, "E2E Shell Double");
  const row = (name: RegExp) => page.locator('[data-workspace-panel="explorer"] .tree-row').filter({ hasText: name });
  await row(/^counter\.sv$/).click(); // a new project opens on its tutorial
  await expect(lines(page)).toContainText("module", { timeout: 30_000 });
  await typeUnsaved(page, "// kept ");
  await row(/\.nanomuck$/).dblclick();
  const question = page.getByRole("dialog", { name: "Unsaved changes" });
  await expect(question).toBeVisible();
  await page.waitForTimeout(500); // the second click does not answer it a moment later
  await expect(question).toBeVisible();
  await question.getByRole("button", { name: "Discard changes" }).click();
  await expect(lines(page)).toContainText('"schemaVersion"', { timeout: 30_000 });
  await lines(page).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Control+Space"); // asks the JSON language's worker
  await page.waitForTimeout(2_000);
  expect(project.descriptorPath).toContain(".nanomuck");
  expect(errors.filter(text => /requestHandler|Could not create web worker|worker/i.test(text))).toEqual([]);
});

test("a double-click on a Find in files result cannot answer the question it opens", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await createProject(page, "E2E Shell Find Double");
  await page.locator('[data-workspace-panel="explorer"] .tree-row').filter({ hasText: /^counter\.sv$/ }).click();
  await expect(lines(page)).toContainText("module", { timeout: 30_000 });
  await typeUnsaved(page, "// KEEPME ");
  const find = page.getByRole("dialog", { name: "Find in files" });
  const question = page.getByRole("dialog", { name: "Unsaved changes" });
  const elsewhere = find.locator(".find-results details").filter({ hasNotText: "counter.sv" }).locator("button");
  const search = async () => {
    await page.keyboard.press("Control+Shift+F");
    await find.getByLabel("Search text").fill("e");
    await find.getByRole("button", { name: "Search", exact: true }).click();
    await expect(elsewhere.first()).toBeVisible();
  };
  // Where "Discard changes" will be: ask once and leave.
  await search();
  await elsewhere.first().click();
  const discard = question.getByRole("button", { name: "Discard changes" });
  const box = (await discard.boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.keyboard.press("Escape");
  await expect(question).toBeHidden();
  // The same search, scrolled so that a result of another file lies exactly there.
  await search();
  const placed = await elsewhere.evaluateAll((rows, { x, y }) => rows.some(row => {
    row.scrollIntoView({ block: "center" });
    return row.contains(document.elementFromPoint(x, y));
  }), at);
  expect(placed, "a result of another file under Discard changes").toBe(true);
  await page.mouse.dblclick(at.x, at.y);
  await expect(question).toBeVisible();
  await page.waitForTimeout(500); // the second click does not answer it a moment later
  await expect(question).toBeVisible();
  await expect(lines(page)).toContainText("KEEPME");
  // The same spot, clicked once the question is on screen, answers it.
  await page.mouse.click(at.x, at.y);
  await expect(question).toBeHidden();
  await expect(lines(page)).not.toContainText("KEEPME");
});
