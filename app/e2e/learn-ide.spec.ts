import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { FOREIGN, nameProblems, statusProblems } from "./audit-checks";
import { longBlocks, MAX_VISIBLE_WORDS } from "./measure";
import { runCommand } from "./support";

// "Learn the IDE" in the real window: the list of lessons, the strip below the work, and that it sees what a person does.
//
// The service is this test's own and has no chip tools. No simulator and no build runs here: a run is written by
// scripts/make_pipeline_fixture.py, and where a passed simulation is needed the saved record of it is changed by hand (passedSimulation).
// So these tests prove that the window reads recorded runs, not that a tool works. The build under test is app/dist. Use --workers=1.

const repo = resolve(process.cwd(), "..");
const python = resolve(repo, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
const PORT = 8810 + Number(process.env.SB_E2E_PORT_OFFSET ?? 0);
const URL_ = `http://127.0.0.1:${PORT}`;
const top = mkdtempSync(join(tmpdir(), "sb-learn-"));
const home = join(top, "home");
interface Project { root: string; descriptorPath: string }
let service: ChildProcess | undefined;

const portIsFree = () => new Promise<boolean>(done => {
  const probe = createConnection({ port: PORT, host: "127.0.0.1" });
  probe.once("connect", () => { probe.destroy(); done(false); });
  probe.once("error", () => done(true));
});

test.beforeAll(async () => {
  if (!(await portIsFree())) throw new Error(`Port ${PORT} is in use; the lesson tests need it for a service of their own.`);
  mkdirSync(home);
  service = spawn(python, ["-m", "nanomuckd", "--port", String(PORT)], { cwd: repo, stdio: "ignore", windowsHide: true,
    env: { ...process.env, PYTHONPATH: "daemon", USERPROFILE: home, HOME: home, LOCALAPPDATA: join(top, "profile"), NANOMUCK_SETTINGS_DIR: join(top, "profile", "settings"),
      NANOMUCK_WSL_DISTRO: "NanoMuck-e2e-not-installed" } });
  await expect.poll(async () => { try { return (await fetch(`${URL_}/api/v1/health`)).ok; } catch { return false; } }, { timeout: 60_000 }).toBe(true);
});
test.afterAll(() => {
  try {
    // The venv launcher starts the real interpreter as a child: stop the whole tree.
    if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(service!.pid), "/T", "/F"], { stdio: "ignore" });
    else service!.kill("SIGTERM");
  } catch { /* already gone */ }
  try { rmSync(top, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch { /* a file of the stopped service can stay locked */ }
});
test.use({ baseURL: URL_ });

async function project(page: Page, name: string, template = "counter"): Promise<Project> {
  const parent = join(top, "made"); mkdirSync(parent, { recursive: true });
  const made = await page.request.post("/api/v1/projects", { data: { parentPath: parent, name, template } });
  expect(made.status(), await made.text()).toBe(201);
  return await made.json() as Project;
}
/** Opens the window with this project, as a restart does. Set once and not in an init script, so that a later reload keeps what the window remembers. */
async function open(page: Page, made: Project) {
  const name = made.descriptorPath.split(/[\\/]/).pop()!.replace(/\.\w+$/, "");
  // The first page may still be opening its own project and write that one down after this one: then once more.
  await expect(async () => {
    await page.goto("/");
    await page.evaluate((path: string) => localStorage.setItem("nanomuck.lastProject", path), made.descriptorPath);
    await page.reload();
    await expect(page.getByRole("button", { name: `Project: ${name}`, exact: true })).toBeVisible({ timeout: 20_000 });
  }).toPass({ timeout: 70_000 });
  await expect(page.getByTestId("journey-next-row")).toBeVisible({ timeout: 30_000 });
}
let recorded = 0;
/**
 * Records a run that no tool made: scripts/make_pipeline_fixture.py says which of them are copies of a real one. The script gives every
 * run the same time, so each gets one of its own here: the window goes by the newest.
 */
function record(made: Project, kind: string, id: string, change: Record<string, unknown> = {}) {
  execFileSync(python, [join(repo, "scripts", "make_pipeline_fixture.py"), made.descriptorPath, kind, "--id", id],
    { env: { ...process.env, NANOMUCK_SETTINGS_DIR: join(top, "profile", "settings") } });
  const saved = join(made.root, ".wafersmith", "runs", id, "job.json");
  const at = new Date(Date.UTC(2026, 10, 20, 12, 10 * ++recorded)).toISOString();
  writeFileSync(saved, JSON.stringify({ ...JSON.parse(readFileSync(saved, "utf8")), createdAt: at, startedAt: at, completedAt: at, ...change }));
}
/** The record of a failed simulation, changed by hand into one that passed: no tool made it. */
const passedSimulation = (made: Project, id: string) =>
  record(made, "failing-testbench", id, { status: "succeeded", error: null, errorDetails: null, logs: ["PASS: written by a browser test, no simulator ran"] });
const refresh = (page: Page) => page.getByRole("button", { name: "Refresh", exact: true }).first().click();

const strip = (page: Page) => page.getByRole("region", { name: "Current lesson" });
const place = (page: Page) => strip(page).locator(".tour-where span");
const state = (page: Page) => strip(page).locator(".tour-state");
const list = (page: Page) => page.getByRole("region", { name: "Learning workbench" });
const key = (page: Page, name: string) => strip(page).getByRole("button", { name, exact: true }).press("Enter");
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

async function choose(page: Page, title: string) {
  await runCommand(page, "Learn the IDE");
  await list(page).getByRole("navigation", { name: "Lessons about the IDE" }).getByRole("button", { name: new RegExp(`^${title}`) }).click();
  await list(page).getByRole("button", { name: /^(Start|Continue) this lesson$/ }).click();
  await expect(strip(page)).toContainText(title);
}
/** Goes on until this step, over the steps before it. */
async function goTo(page: Page, step: number) {
  for (let turn = 0; turn < 12 && !(await place(page).textContent())!.startsWith(`Step ${step} of`); turn++)
    await strip(page).getByRole("button", { name: /^(Skip step|Continue)$/ }).click();
  await expect(place(page)).toContainText(`Step ${step} of`);
}

test("the first lesson with the keyboard only: start, do, go on, and the end of the lesson", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await page.getByRole("button", { name: "Learn the IDE", exact: true }).press("Enter");
  await expect(list(page).getByRole("heading", { name: "Learn the IDE" })).toBeVisible();
  await list(page).getByRole("button", { name: "Start this lesson" }).press("Enter");
  await expect(list(page)).toHaveCount(0);
  await expect(place(page)).toHaveText("Step 1 of 7");
  await expect(state(page)).toHaveText("Not done yet.");

  // Done is seen while the dialog is open and stays after it was closed; nothing goes on by itself.
  await page.keyboard.press("Control+Shift+P");
  await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
  await page.keyboard.type("clock");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(state(page)).toHaveText("Done.");
  await expect(place(page)).toHaveText("Step 1 of 7");
  await key(page, "Continue");

  // A step that the window cannot see: the person says it.
  await expect(place(page)).toHaveText("Step 2 of 7");
  await page.getByTestId("app-menu").press("Enter");
  await expect(page.getByRole("menuitem", { name: "Help", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await key(page, "I did this");

  await expect(place(page)).toHaveText("Step 3 of 7");
  await page.locator(".status-theme").press("Enter");
  await expect(state(page)).toHaveText("Done.");
  await key(page, "Continue");

  // In a browser the zoom keys belong to the browser.
  await expect(state(page)).toHaveText("This works only in the installed app.");
  await key(page, "Skip step");

  for (const [step, title] of [[5, "Keyboard shortcuts"], [6, "Which tool when"], [7, /^First run/]] as const) {
    await expect(place(page)).toHaveText(`Step ${step} of 7`);
    await key(page, "Show me");
    await expect(page.getByRole("dialog", { name: title })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(state(page)).toHaveText("Done.");
    await key(page, step === 7 ? "Finish lesson" : "Continue");
  }
  await expect(place(page)).toHaveText("End of this lesson");
  await expect(strip(page)).toContainText("6 of 7 steps done, 1 skipped");
  await expect(strip(page)).toContainText("guided practice, not a scored pass");
  // The button that was pressed is gone or has another name: the focus must not be lost with it.
  await expect(strip(page).getByRole("button", { name: "Next lesson" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(strip(page)).toContainText("Make a project and edit a file");
});

test("the second lesson with the keyboard only: a project, a file, saving, searching, the trash", async ({ page }) => {
  test.setTimeout(180_000);
  const parent = join(top, "by keyboard"); mkdirSync(parent);
  const palette = page.getByRole("dialog", { name: "Command palette" });
  const command = async (title: string) => {
    await page.keyboard.press("Control+Shift+P");
    await palette.getByLabel("Command", { exact: true }).fill(title);
    await expect(palette.getByRole("option").first()).toContainText(title);
    await page.keyboard.press("Enter");
    await expect(palette).toHaveCount(0);
  };
  await page.goto("/");
  await page.getByRole("button", { name: "Learn the IDE", exact: true }).press("Enter");
  await list(page).getByRole("button", { name: /^Make a project and edit a file/ }).press("Enter");
  await list(page).getByRole("button", { name: "Start this lesson" }).press("Enter");
  const card = page.locator(".create-card");
  await card.getByRole("button", { name: "Examples" }).press("Enter");
  await card.getByLabel("Project name").fill("Lesson keys");
  await card.locator(".path-input input").fill(parent);
  await card.getByRole("button", { name: "Create project" }).press("Enter");
  await expect(page.getByTestId("project-switcher")).toContainText("Lesson keys", { timeout: 30_000 });
  await expect(place(page)).toHaveText("Step 1 of 9");
  await expect(state(page)).toHaveText("Done.");
  await key(page, "Continue");
  await expect(state(page)).toHaveText("Already so here.");                       // the README of the sample opened by itself
  await key(page, "Continue");

  await page.locator('.tree-row[title="src/counter.sv"]').press("Enter");
  await expect(state(page)).toHaveText("Done.");
  await key(page, "Continue");
  await runKeysInEditor(page, "// a note of the lesson");
  await expect(state(page)).toHaveText("Done.");
  await key(page, "Continue");
  await page.keyboard.press("Control+S");
  await expect(state(page)).toHaveText("Done.");
  await expect.poll(() => readFileSync(join(parent, "Lesson keys", "src", "counter.sv"), "utf8")).toContain("// a note of the lesson");
  await key(page, "Continue");
  await page.keyboard.press("Control+Shift+F");
  await expect(page.getByRole("dialog", { name: "Find in files" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(state(page)).toHaveText("Done.");
  await key(page, "Continue");

  await command("New file");
  await page.getByRole("dialog", { name: "New file" }).getByLabel("Project-relative path").fill("notes.md");
  await page.getByRole("dialog", { name: "New file" }).getByRole("button", { name: "Create" }).press("Enter");
  await expect(state(page)).toHaveText("Done.");
  await expect(page.locator('.tree-row[title="notes.md"]')).toBeVisible();
  await key(page, "Continue");
  await command("Move the open file to project trash");
  await page.getByRole("dialog", { name: "Move to trash" }).getByRole("button", { name: "Move to trash" }).press("Enter");
  await expect(state(page)).toHaveText("Done.");
  expect(existsSync(join(parent, "Lesson keys", "notes.md"))).toBe(false);
  await key(page, "Continue");
  await command("Restore last trashed item");
  await expect(state(page)).toHaveText("Done.");
  expect(existsSync(join(parent, "Lesson keys", "notes.md"))).toBe(true);
  await key(page, "Finish lesson");
  await expect(strip(page)).toContainText("9 of 9 steps done.");
});

/** Types at the beginning of the open file, with the editor focused by the keyboard command. */
async function runKeysInEditor(page: Page, text: string) {
  await page.keyboard.press("Control+Shift+P");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByLabel("Command", { exact: true }).fill("Go to Editor");
  await expect(palette.getByRole("option").first()).toContainText("Go to Editor");
  await page.keyboard.press("Enter");
  await expect(palette).toHaveCount(0);
  await page.locator(".monaco-editor:visible").locator("textarea, .native-edit-context").first().focus();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type(`${text}\n`);
}

test("without chip tools a run step says so, offers the setup, and can be skipped to the end", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, await project(page, "No tools"));
  await choose(page, "Run a simulation, break it, repair it");
  await goTo(page, 2);
  await expect(state(page)).toHaveText("This step needs the chip tools. They are not ready here.", { timeout: 30_000 });
  await strip(page).getByRole("button", { name: "Set up tools" }).click();
  await expect(page.getByRole("region", { name: "Setup readiness" })).toBeVisible();      // a panel and not a dialog: the strip stays usable
  await expect(strip(page)).toBeVisible();
  for (let turn = 0; turn < 12 && await place(page).textContent() !== "End of this lesson"; turn++)
    await strip(page).getByRole("button", { name: /^(Skip step|Continue|Finish lesson)$/ }).click();
  await expect(place(page)).toHaveText("End of this lesson");
});

test("a recorded simulation and a recorded build are seen when they end, and stay done in another project", async ({ page }) => {
  test.setTimeout(120_000);
  const made = await project(page, "Recorded");
  await open(page, made);
  await choose(page, "Run a simulation, break it, repair it");
  await goTo(page, 2);
  passedSimulation(made, "sim-learn0000001");
  await refresh(page);
  await expect(state(page)).toHaveText("Done.", { timeout: 30_000 });
  // The failed run of the step "break it" is what that step asks for.
  await goTo(page, 6);
  record(made, "failing-testbench", "sim-learn0000002");
  await refresh(page);
  await expect(state(page)).toHaveText("Done.", { timeout: 30_000 });

  await choose(page, "From RTL to a layout");
  await goTo(page, 3);
  record(made, "killed-tool", "asic-learn000001");
  await refresh(page);
  await expect(state(page)).toHaveText("The run failed.", { timeout: 30_000 });
  await strip(page).getByRole("button", { name: "If it does not work" }).click();
  await expect(page.getByRole("dialog", { name: "If it does not work" })).toBeVisible();
  await page.keyboard.press("Escape");
  record(made, "passing", "asic-learn000002");
  await refresh(page);
  await expect(state(page)).toHaveText("Done.", { timeout: 30_000 });

  // Another project has no build: the step is not done there now, it was done before.
  await open(page, await project(page, "Recorded other"));
  await expect(place(page)).toContainText("Step 3 of");
  await expect(state(page)).toHaveText("Done before.");
});

test("a dialog, another project and a reload do not lose the strip; closing it is remembered, and it comes back where it was", async ({ page }) => {
  const first = await project(page, "Strip one"), second = await project(page, "Strip two");
  await open(page, first);
  await choose(page, "Panels, stages and the next step");
  await goTo(page, 3);
  await page.keyboard.press("Control+,");
  await expect(page.getByRole("dialog", { name: "IDE settings" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(place(page)).toHaveText("Step 3 of 7");
  await page.reload();
  await expect(place(page)).toHaveText("Step 3 of 7", { timeout: 30_000 });
  await open(page, second);
  await expect(place(page)).toHaveText("Step 3 of 7");

  await strip(page).getByRole("button", { name: "Close the lesson" }).click();
  await expect(strip(page)).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("journey-next-row")).toBeVisible({ timeout: 30_000 });
  await expect(strip(page)).toHaveCount(0);
  await runCommand(page, "Go to the current lesson step");
  await expect(strip(page)).toBeFocused();
  await expect(place(page)).toHaveText("Step 3 of 7");
  // What is kept names no project and no folder.
  const kept = await page.evaluate(() => localStorage.getItem("nanomuck.tour.v1"));
  expect(kept).not.toMatch(/Strip|\.nanomuck|sbproj|sb-learn|[A-Z]:/);
});

test("inside the Microfabrication window the strip stands there, once, and its buttons can be reached", async ({ page }) => {
  await open(page, await project(page, "Film", "microfabrication-process"));
  await choose(page, "Thin film: process, device, coupon");
  await strip(page).getByRole("button", { name: "Show me" }).click();
  const dialog = page.getByRole("dialog").filter({ has: page.locator(".micro-workspace") });
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  await expect(strip(page)).toHaveCount(1);
  await expect(dialog.getByRole("region", { name: "Current lesson" })).toBeVisible();
  await expect(state(page)).toHaveText("Done.");
  await strip(page).getByRole("button", { name: "Continue" }).click();
  await expect(place(page)).toContainText("Step 2 of");
  await dialog.getByRole("button", { name: "02 · Device & mask review" }).click();
  for (const [width, height] of [[1440, 900], [820, 600], [380, 800]] as const) {
    await page.setViewportSize({ width, height });
    await expect(strip(page).getByRole("button", { name: "I did this" })).toBeInViewport({ ratio: 1 });
    expect(await outside(strip(page)), `${width}`).toEqual([]);
  }
});

/** The parts of the strip that are drawn outside it. */
const outside = (box: Locator) => box.evaluate((element: HTMLElement) => {
  const edge = element.getBoundingClientRect();
  return [...element.querySelectorAll<HTMLElement>("button, p, span, b")].filter(item => {
    const at = item.getBoundingClientRect();
    return at.width > 0 && (at.left < edge.left - 1 || at.right > edge.right + 1 || at.top < edge.top - 1 || at.bottom > edge.bottom + 1);
  }).map(item => item.textContent ?? item.tagName);
});

test("the strip and the list fit at every size in every theme, also at 380 px, and keep the rules of the window", async ({ page }) => {
  test.setTimeout(180_000);
  await open(page, await project(page, "Sizes"));
  await choose(page, "Run a simulation, break it, repair it");
  await runCommand(page, "Go to Problems & run history");                          // the lower region open: the least room for the work
  for (const theme of ["dark", "light", "contrast"]) {
    await page.evaluate(name => { document.documentElement.dataset.theme = name; }, theme);
    for (const [width, height] of [[1440, 900], [1100, 720], [820, 600], [380, 800]] as const) {
      await page.setViewportSize({ width, height });
      const where = `${theme} ${width}`;
      await expect(strip(page).getByRole("button", { name: /^(Skip step|Continue|I did this)$/ }).first(), where).toBeInViewport({ ratio: 1 });
      await expect.poll(() => outside(strip(page)), { message: where }).toEqual([]);
      expect(await strip(page).evaluate(element => element.scrollWidth - element.clientWidth), where).toBeLessThanOrEqual(1);
      // It covers nothing: the work ends where the strip begins.
      const work = await page.locator(".tile-workspace").first().boundingBox(), own = await strip(page).boundingBox();
      expect(work!.y + work!.height, where).toBeLessThanOrEqual(own!.y + 1);
      if (width >= 820) expect(await sideways(page), where).toBeLessThanOrEqual(0);
      if (process.env.SB_SHOTS) await page.screenshot({ path: join(process.env.SB_SHOTS, `learn-strip-${theme}-${width}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    const status = await page.evaluate(statusProblems, FOREIGN);
    expect(status.problems, theme).toEqual([]);
    expect((await nameProblems(page)).problems, theme).toEqual([]);
    const long = (await page.evaluate(longBlocks, { limit: MAX_VISIBLE_WORDS, exempt: "pre, .monaco-editor, .xterm, [data-workspace-panel]" }));
    expect(long.map(item => `${item.words}: ${item.text}`), theme).toEqual([]);
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
  await runCommand(page, "Learn the IDE");
  // Between two open side regions there is no room for a column of its own: the map waits behind its button.
  await expect(page.locator(".learn-roadmap")).toHaveCount(0);
  await page.getByRole("button", { name: "Show course map" }).click();
  for (const width of [1440, 820, 380]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(list(page).getByRole("button", { name: /^(Start|Continue) this lesson$/ })).toBeVisible();
    const article = list(page).getByRole("article", { name: "Learn the IDE" });
    expect(await article.evaluate(element => element.scrollWidth - element.clientWidth), `${width}`).toBeLessThanOrEqual(1);
    // In a narrow panel the course map stands above the lessons, not beside them, and never under them.
    expect(await article.evaluate(element => {
      const map = element.closest(".learn-workbench")!.querySelector(".learn-roadmap")!.getBoundingClientRect(), own = element.getBoundingClientRect();
      return map.height > 100 && (own.top >= map.bottom || own.left >= map.right);
    }), `the map beside or above the lessons at ${width}`).toBe(true);
    expect(await article.evaluate(element => element.clientWidth / element.closest(".learn-workbench")!.clientWidth), `${width}`).toBeGreaterThan(0.5);
    if (process.env.SB_SHOTS) await page.screenshot({ path: join(process.env.SB_SHOTS, `learn-list-${width}.png`) });
  }
});

test("a lesson asks for a project it does not have, and names one that this version offers", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Learn the IDE", exact: true }).click();
  await list(page).getByRole("button", { name: /^Simulate a circuit/ }).click();
  const chosen = list(page).getByRole("region", { name: "Chosen lesson" });
  await expect(chosen.getByRole("note")).toContainText("Needs a project with an analog circuit. RC low-pass fits");
  await chosen.getByRole("button", { name: "Examples" }).click();
  // The list with the named sample is open, not the page for an empty project.
  await expect(page.locator(".create-card").getByRole("radio", { name: /^RC low-pass/ })).toBeVisible();
});
