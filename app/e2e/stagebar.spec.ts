import { chooseExample } from "./start-card";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { chromeShare } from "./measure";
import { STAND_IN_URL } from "./standin";
import { appMenu, closeAppMenu, openAppMenu, runCommand } from "./support";

// The top bar and the stage bar (docs/UI_DESIGN_V2.md sections 1 and 2) in the real UI against a real daemon: one 44 px row that holds
// the whole navigation, four stages that apply a layout preset and carry a mark from the recorded runs, one menu button and one palette
// that list the same commands, and the split primary button.

const repo = resolve(process.cwd(), "..");
const python = resolve(repo, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
const tabOf = (page: Page, title: string) => page.locator(".tile-workspace .dv-tab").filter({ hasText: title });
const stage = (page: Page, id: string) => page.getByTestId(`stage-${id}`);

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
function recordRun(project: Project, kind: string, id: string) {
  execFileSync(python, [join(repo, "scripts", "make_pipeline_fixture.py"), project.descriptorPath, kind, "--id", id], { encoding: "utf-8" });
}

// A ready runtime from recorded values (e2e/standin_service.py), never the real one: Run is offered only where the tools are ready.
test.describe("with a ready runtime (stand-in)", () => {
  test.use({ baseURL: STAND_IN_URL });

  test("one 44 px top bar holds the whole navigation; the menu bar, the workflow row, the rail and the title bar are gone", async ({ page }) => {
    await page.setViewportSize({ width: 1500, height: 940 });
    await createProject(page, "Stage Bar");
    const box = await page.getByTestId("topbar").boundingBox();
    expect(Math.round(box!.height)).toBe(44);
    for (const gone of ["nav.menu-bar", "aside.activity-bar", ".titlebar", ".workbench-commandbar", "aside.sidebar"]) await expect(page.locator(gone), gone).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Project workflow" })).toHaveCount(0);
    // Brand, one menu button, the project switcher, four stages, search, the split primary and the gear.
    await expect(page.getByRole("img", { name: "NanoMuck" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Main menu" })).toBeVisible();
    await expect(page.getByTestId("project-switcher")).toContainText("Stage Bar");
    const stages = page.getByRole("navigation", { name: "Stages" }).getByRole("button");
    await expect(stages).toHaveCount(4);
    await expect(stages.first()).toHaveAttribute("aria-current", "step");
    await expect(page.getByRole("button", { name: /^Find an action/ })).toBeVisible();
    await expect(page.getByTestId("primary-run")).toContainText(/Run simulation/);
    await expect(page.getByRole("button", { name: "Settings", exact: true })).toBeVisible();
    // The shell is the top bar, the workspace and the 28 px status bar.
    const rows = await page.evaluate(() => getComputedStyle(document.querySelector(".app-shell")!).gridTemplateRows.split(" ").map(parseFloat));
    expect(rows[0]).toBe(44);
    expect(rows[2]).toBe(28);
    expect(rows).toHaveLength(3);
    // Landmarks: one banner, one main, the Stages navigation.
    await expect(page.getByRole("banner")).toHaveCount(1);
    await expect(page.getByRole("main")).toHaveCount(1);
    await expect(page.getByRole("navigation", { name: "Stages" })).toHaveCount(1);
  });
});

test("a stage applies its preset, closes nothing, and is remembered per project and per stage", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 940 });
  const project = await createProject(page, "Stage Presets");
  await stage(page, "simulate").click();
  await expect(stage(page, "simulate")).toHaveAttribute("aria-current", "step");
  // Run output lives in the console: open in Simulate (its preset opens the console), hidden by Write (its preset hides it).
  await runCommand(page, "Go to Run output");
  const runOutput = tabOf(page, "Run output");
  await expect(runOutput).toBeVisible();
  const before = (await page.locator(".tile-workspace .dv-tab").allTextContents()).map(text => text.trim()).sort();
  await stage(page, "write").click();
  await expect(stage(page, "write")).toHaveAttribute("aria-current", "step");
  await expect(runOutput).toBeHidden();
  await expect(tabOf(page, "Explorer")).toBeVisible();
  await stage(page, "simulate").click();
  await expect(runOutput).toBeVisible();
  // Alt+1 to Alt+4 are the same four commands; going through all of them closes no panel and no document. Build has no result yet, so it
  // brings the panel that starts one.
  await page.keyboard.press("Alt+3");
  await expect(stage(page, "build")).toHaveAttribute("aria-current", "step");
  await page.keyboard.press("Alt+4");
  await expect(stage(page, "review")).toHaveAttribute("aria-current", "step");
  await page.keyboard.press("Alt+1");
  await expect(stage(page, "write")).toHaveAttribute("aria-current", "step");
  await page.keyboard.press("Alt+2");
  await expect(stage(page, "simulate")).toHaveAttribute("aria-current", "step");
  const after = (await page.locator(".tile-workspace .dv-tab").allTextContents()).map(text => text.trim()).sort();
  expect(after).toEqual([...before, "ASIC flow"].sort());
  // One saved layout per project and stage, and the stage the project was left in.
  await expect.poll(() => page.evaluate((descriptor) => Object.keys(localStorage).filter(key => key.startsWith(`nanomuck.layout.v2:${descriptor}:`)).map(key => key.split(":").pop()).sort(), project.descriptorPath), { timeout: 10_000 })
    .toEqual(expect.arrayContaining(["build", "review", "simulate", "write"]));
  expect(await page.evaluate((descriptor) => localStorage.getItem(`nanomuck.stage.v1:${descriptor}`), project.descriptorPath)).toBe("simulate");
  await page.reload();
  await expect(stage(page, "simulate")).toHaveAttribute("aria-current", "step", { timeout: 30_000 });
  // Panels are opened again by the person (the open state is not saved); Simulate opens the console they are put in.
  await runCommand(page, "Go to Run output");
  await expect(tabOf(page, "Run output")).toBeVisible();
});

for (const [width, height] of [[1440, 900], [1100, 720]] as const) test(`in a new project the next step is beside the README, and Simulate and Build show where their first run starts (${width})`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  await createProject(page, `New ${width}`);
  await expect(page.locator(".project-markdown")).toBeInViewport();
  const next = page.getByTestId("journey-next-row");
  await expect(next.getByRole("button", { name: "Run simulation" }).or(next.getByRole("button", { name: "Set up tools" }))).toBeInViewport({ ratio: 1 });
  await expect(stage(page, "simulate")).toHaveAttribute("title", /^Show the panels for running the testbench/);
  await stage(page, "simulate").click();
  await expect(page.getByRole("region", { name: "Digital run output" }).getByRole("button", { name: "Simulate", exact: true })).toBeInViewport({ ratio: 1 });
  await expect(stage(page, "simulate")).toBeFocused(); // the panel comes up, the keyboard stays where it was
  await stage(page, "build").click();
  const flow = page.locator(".flow-panel");
  await expect(flow).toBeInViewport();
  await expect(flow.getByLabel("Clock period")).toBeVisible();
  await expect(stage(page, "build")).toBeFocused();
  await stage(page, "write").click();
  await expect(next).toBeVisible();
  if (process.env.SB_SHOTS) await page.screenshot({ path: join(process.env.SB_SHOTS, `new-project-${width}.png`) });
  // Behind another tab the panel is open and not to be seen: the stage brings it to the front again, pressed a second time or come back to.
  for (const back of [false, true]) {
    await stage(page, "build").click();
    await tabOf(page, "Project overview").click();
    await expect(flow).toBeHidden();
    if (back) await stage(page, "write").click();
    await stage(page, "build").click();
    await expect(flow).toBeInViewport();
    await expect(stage(page, "build")).toBeFocused();
    await stage(page, "simulate").click();
    await page.getByTestId("status-problems").click();
    const output = page.getByRole("region", { name: "Digital run output" });
    await expect(output).toBeHidden();
    if (back) await stage(page, "write").click();
    await stage(page, "simulate").click();
    await expect(output.getByRole("button", { name: "Simulate", exact: true })).toBeInViewport({ ratio: 1 });
  }
});

test("with no recorded run, Simulate and Build read Not run, and Write and Review have nothing to say", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 940 });
  await createProject(page, "Marks None");
  await expect(stage(page, "simulate")).toHaveAttribute("aria-label", "Simulate, not run");
  await expect(stage(page, "build")).toHaveAttribute("aria-label", "Build, not run");
  await expect(stage(page, "write")).toHaveAttribute("aria-label", "Write");
  await expect(stage(page, "review")).toHaveAttribute("aria-label", "Review");
  await expect(stage(page, "write").locator('[role="img"]')).toHaveCount(0);
});

// Passed, Failed and Needs review are never shown without a recorded run: each of these projects has one run, recorded outside the app.
for (const [kind, build, review] of [["passing", "needs-review", /^needs-review$/], ["timing-failure", "failed", /^needs-review$/], ["partial", "needs-review", /^needs-review$/]] as const) {
  test(`the marks follow a recorded ${kind} run`, async ({ page }) => {
    await page.setViewportSize({ width: 1500, height: 940 });
    const project = await createProject(page, `Marks ${kind}`);
    recordRun(project, kind, `asic-e2emark-${kind.replace(/\W/g, "")}`);
    await page.reload();
    await expect(page.getByTestId("project-switcher")).toContainText(`Marks ${kind}`, { timeout: 30_000 });
    await expect(stage(page, "build")).toHaveAttribute("data-mark", build, { timeout: 30_000 });
    await expect(stage(page, "review")).toHaveAttribute("data-mark", review);
    await expect(stage(page, "build").locator('[role="img"]')).toHaveCount(1);
  });
}

test("an accepted build with a review item left reads Needs review, as the Journey does, and Passed once it is waived", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 940 });
  const project = await createProject(page, "Marks Waived");
  recordRun(project, "passing", "asic-e2emark-waived");
  const read = async () => await (await page.request.get("/api/v1/projects/overview", { params: { descriptorPath: project.descriptorPath } })).json() as { problems: { job?: string; check?: string; waivable?: boolean }[] };
  const waivable = (await read()).problems.filter(item => item.waivable);
  expect(waivable.length).toBeGreaterThan(0);
  for (const item of waivable) {
    const response = await page.request.post("/api/v1/projects/waivers", { data: { descriptorPath: project.descriptorPath, jobId: item.job, check: item.check, reason: "Reviewed for the stage mark.", author: "e2e" } });
    expect(response.ok(), await response.text()).toBe(true);
  }
  await page.reload();
  await expect(stage(page, "build")).toHaveAttribute("data-mark", "passed", { timeout: 30_000 });
});

test("the menu button is File, Edit, Run, Tools, Terminal, View and Help; Layout selects a stage; Theme and Density apply at once; Zoom says why it is off in a browser", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 940 });
  await createProject(page, "Menu Button");
  await openAppMenu(page);
  const labels = await page.getByRole("menuitem").evaluateAll(items => items.map(item => item.querySelector(".ui-menu-label")?.textContent));
  expect(labels).toEqual(["File", "Edit", "Run", "Tools", "Terminal", "Panels", "Expand panel", "Reset this layout", "Latest gate schematic", "Colours", "Zoom in", "Zoom out", "Reset zoom", "Help"]);
  await expect(page.getByRole("menuitemcheckbox", { name: /^Write/ })).toHaveAttribute("aria-checked", "true");
  for (const [row, reason] of [["Zoom in", /desktop app/], ["Zoom out", /desktop app/], ["Reset zoom", /desktop app/]] as const) {
    const zoom = page.getByRole("menuitem", { name: new RegExp(`^${row}`) });
    await expect(zoom).toHaveAttribute("aria-disabled", "true");
    await expect(zoom).toHaveAttribute("title", reason);
  }
  await closeAppMenu(page);
  await appMenu(page, "Build");
  await expect(stage(page, "build")).toHaveAttribute("aria-current", "step");
  await appMenu(page, "Light");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await appMenu(page, "Dark");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const primary = page.getByTestId("primary-run");
  expect(Math.round((await primary.boundingBox())!.height)).toBe(36);
  await appMenu(page, "Compact");
  await expect(page.locator("html")).toHaveAttribute("data-density", "compact");
  expect(Math.round((await primary.boundingBox())!.height)).toBe(32);
  await appMenu(page, "Comfortable");
  expect(Math.round((await primary.boundingBox())!.height)).toBe(36);
  // File and Help are submenus of the same button; Esc goes up one level, then closes.
  await openAppMenu(page, "File");
  await expect(page.getByRole("menuitem", { name: /^Open a shared project/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menuitem", { name: "Help", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.getByTestId("app-menu")).toBeFocused();
});

test("the palette lists every command with no cut, shows the descriptions and says why a command is off", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 940 });
  await createProject(page, "Palette Registry");
  await page.getByTestId("topbar-search").click();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  expect(await palette.getByRole("option").count()).toBeGreaterThan(100);
  await palette.getByLabel("Command", { exact: true }).fill("Stage: Build");
  const build = palette.getByRole("option").filter({ hasText: "Build" }).first();
  await expect(build).toContainText("Alt+3");
  await expect(build).toContainText("Show the panels for turning the design into a chip layout.");
  await palette.getByLabel("Command", { exact: true }).fill("Inspect ASIC run steps");
  const steps = palette.getByRole("option").filter({ hasText: "Inspect ASIC run steps" }).first();
  await expect(steps).toHaveAttribute("aria-disabled", "true");
  await expect(steps).toHaveAttribute("title", /Build the ASIC first/);
  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
  // The gear opens Settings, by its name.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "IDE settings", exact: true })).toBeVisible();
});

const groupOf = (page: Page, title: string) => page.locator(".tile-workspace .dv-groupview").filter({ has: page.locator(".dv-tab", { hasText: title }) });

test("chrome stays within the budget of the design (11% default, 13% with the console open at 1500x940) and a sash still grabs", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 940 });
  await createProject(page, "Chrome Budget");
  // 44 + 28 px of rows and 32 px strips over the width of the window: 11.1%. A 4 px sash box was 0.6 points more, and it showed nothing.
  await expect.poll(() => chromeShare(page), { timeout: 10_000 }).toBeLessThanOrEqual(11.2);
  // Everything open: Explorer, the documents, the right panels and the console, four strips (280 + 840 + 840 + 380 px wide).
  await runCommand(page, "Go to Project overview");
  await runCommand(page, "Go to Run output");
  await expect(tabOf(page, "Project overview")).toBeVisible();
  await expect(tabOf(page, "Run output")).toBeVisible();
  await expect.poll(() => chromeShare(page), { timeout: 10_000 }).toBeLessThanOrEqual(13);
  // The sash is a 1 px box with an 8 px grab area on both neighbours: a press 3 px inside the Explorer and one 3 px above the console still take it.
  const explorer = groupOf(page, "Explorer");
  const wide = (await explorer.boundingBox())!;
  await page.mouse.move(wide.x + wide.width - 3, wide.y + wide.height / 2);
  await page.mouse.down();
  await page.mouse.move(wide.x + wide.width + 37, wide.y + wide.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await explorer.boundingBox())!.width)).toBeGreaterThanOrEqual(Math.round(wide.width) + 30);
  const console_ = groupOf(page, "Run output");
  const low = (await console_.boundingBox())!;
  await page.mouse.move(low.x + low.width / 2, low.y - 3);
  await page.mouse.down();
  await page.mouse.move(low.x + low.width / 2, low.y - 43, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await console_.boundingBox())!.height)).toBeGreaterThanOrEqual(Math.round(low.height) + 30);
});

test("a sash drag is kept when the workspace plans its sizes again before the release", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 940 });
  await createProject(page, "Sash Held");
  await runCommand(page, "Go to Run output");
  await expect(tabOf(page, "Run output")).toBeVisible();
  const console_ = groupOf(page, "Run output");
  const height = async () => Math.round((await console_.boundingBox())!.height);
  const low = (await console_.boundingBox())!;
  await page.mouse.move(low.x + low.width / 2, low.y - 3);
  await page.mouse.down();
  await page.mouse.move(low.x + low.width / 2, low.y - 43, { steps: 8 });
  await expect.poll(height).toBeGreaterThanOrEqual(Math.round(low.height) + 30);
  // A resize of the workspace plans every size again, as a re-render of the window does while a build writes its log.
  await page.setViewportSize({ width: 1480, height: 940 });
  await page.waitForTimeout(300);
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect(await height()).toBeGreaterThanOrEqual(Math.round(low.height) + 30);
});

test("a terminal in the console leaves the focus order and the reading order when a stage hides the console, and comes back with it", async ({ page }) => {
  // The terminal is the one panel of a region a stage hides that dockview keeps in an overlay outside the group (renderer always). The session
  // request is answered here: the test must not start a shell, and the socket of a session that does not exist is refused by the daemon.
  await page.route("**/api/v1/terminals", route => route.request().method() === "POST"
    ? route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ id: "stub", token: "stub", title: "Terminal 1", cwd: "/", running: true }) })
    : route.continue());
  await page.setViewportSize({ width: 1500, height: 940 });
  await createProject(page, "Hidden Terminal");
  await stage(page, "simulate").click();
  await runCommand(page, "Go to Terminal");
  const overlay = page.locator(".dv-render-overlay").filter({ has: page.locator(".terminal-panel") });
  await expect(overlay).toHaveCSS("visibility", "visible", { timeout: 15_000 });
  await expect(page.locator(".terminal-panel")).toBeVisible();
  await stage(page, "write").click();
  await expect(tabOf(page, "Terminal")).toBeHidden();
  await expect(overlay).toHaveCSS("visibility", "hidden");
  await expect(page.locator(".terminal-panel")).toBeHidden();
  await stage(page, "simulate").click();
  await tabOf(page, "Terminal").click(); // without a run yet, Run output came to the front
  await expect(overlay).toHaveCSS("visibility", "visible");
  await expect(page.locator(".terminal-panel")).toBeVisible();
});
