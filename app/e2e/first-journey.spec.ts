import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { appMenu, runCommand } from "./support";
import { chooseExample } from "./start-card";

// The first hour of a person who has never made a chip, in the real UI: the suggested folder, the first project, its README and
// guide, the words a failed run is told in, and what Help opens.
//
// The service is this test's own, because the first test makes the project in the SUGGESTED folder, which is in the home folder
// of the person who runs the tests: this service gets an empty home folder, under a name with an umlaut. It has no tools, and every
// run here is a stand-in or a recorded file (scripts/make_pipeline_fixture.py): no simulator and no build runs.
// The build under test is app/dist. Run it with --workers=1.

const repo = resolve(process.cwd(), "..");
const python = resolve(repo, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
const PORT = 8808 + Number(process.env.SB_E2E_PORT_OFFSET ?? 0);
const URL_ = `http://127.0.0.1:${PORT}`;
const top = mkdtempSync(join(tmpdir(), "sb-first-"));
const home = join(top, "Jürgen");
const suggested = join(home, "NanoMuck");
interface Project { root: string; descriptorPath: string }
let service: ChildProcess | undefined;

const portIsFree = () => new Promise<boolean>(done => {
  const probe = createConnection({ port: PORT, host: "127.0.0.1" });
  probe.once("connect", () => { probe.destroy(); done(false); });
  probe.once("error", () => done(true));
});

test.beforeAll(async () => {
  if (!(await portIsFree())) throw new Error(`Port ${PORT} is in use; the first-journey tests need it for a service of their own.`);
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

async function project(page: Page, name: string): Promise<Project> {
  const parent = join(top, "made"); mkdirSync(parent, { recursive: true });
  const made = await page.request.post("/api/v1/projects", { data: { parentPath: parent, name, template: "counter" } });
  expect(made.status(), await made.text()).toBe(201);
  return await made.json() as Project;
}
async function open(page: Page, made: Project) {
  await page.addInitScript((path: string) => localStorage.setItem("nanomuck.lastProject", path), made.descriptorPath);
  await page.goto("/");
  await expect(page.getByTestId("project-switcher")).toBeVisible({ timeout: 30_000 });
}
/** Records a run that no tool made: scripts/make_pipeline_fixture.py says which of them are copies of a real one. */
const record = (made: Project, kind: string, id: string) => void execFileSync(python, [join(repo, "scripts", "make_pipeline_fixture.py"), made.descriptorPath, kind, "--id", id],
  { env: { ...process.env, NANOMUCK_SETTINGS_DIR: join(top, "profile", "settings") } });
const next = (page: Page) => page.getByTestId("journey-next-row");
const cursorLine = (page: Page) => page.locator(".monaco-editor:visible .line-numbers.active-line-number").first();

/** The page at the three window sizes in the three themes: nothing makes it scroll sideways. `first` runs after a theme was chosen. */
const fits = async (page: Page, name: string, ready: () => Promise<void>, first?: () => Promise<void>, last?: () => Promise<void>) => {
  for (const [theme, row] of [["light", "Light"], ["contrast", "High contrast"], ["dark", "Dark"]]) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await appMenu(page, row);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await first?.();
    for (const [width, height] of [[1440, 900], [1100, 720], [820, 600]] as const) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(400); // the panels follow a new window size a moment later
      await ready();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} ${theme} ${width}`).toBe(true);
      if (process.env.SB_SHOTS) await page.screenshot({ path: join(process.env.SB_SHOTS, `${name}-${theme}-${width}.png`) });
    }
    await last?.();
  }
  await page.setViewportSize({ width: 1440, height: 900 });
};

test("the first project: the suggested folder, a name that fits, then the README and the guide it links to", async ({ page }) => {
  await page.goto("/");
  const card = page.locator(".create-card");
  await chooseExample(card, "counter");
  const create = card.getByRole("button", { name: "Create project" });
  await expect(card.locator(".path-input input")).toHaveValue(suggested);
  await expect(card.getByText("NanoMuck makes this folder with your first project.")).toBeVisible();
  expect(existsSync(suggested)).toBe(false);
  await card.getByLabel("Project name").fill("Zähler");
  await expect(create).toBeDisabled();
  await expect(card.getByText(/Use English letters, digits, spaces/)).toBeVisible();
  await card.getByLabel("Project name").fill("Counter");
  await create.click();
  await expect(page.getByTestId("project-switcher")).toContainText("Counter", { timeout: 30_000 });
  expect(existsSync(join(suggested, "Counter", "Counter.nanomuck"))).toBe(true);

  await page.locator('.tree-row[title="README.md"]').click();
  const text = page.locator(".markdown-view:visible");
  await expect(text.getByRole("heading", { level: 1 })).toContainText("Counter");
  await text.getByRole("button", { name: "GUIDE.md" }).click();
  await expect(page.locator(".dv-tab, [role=tab]").filter({ hasText: "GUIDE.md" }).first()).toBeVisible();
  await expect(text.getByRole("heading", { level: 1 })).toContainText(/guided lab|guide/i);
});

// Two files clicked one after the other, with both answers held until both were asked for: the one clicked last is shown, whichever answer comes first.
for (const [what, before, order, name] of [
  ["the older answer last", "src/counter.sv", ["GUIDE.md", "README.md"], "Order older last"],
  ["both answers in one moment, in order", "src/counter.sv", ["README.md", "GUIDE.md"], "Order in step"],
  ["the older answer last, and it is of the file already open", "README.md", ["GUIDE.md", "README.md"], "Order open again"],
] as const) test(`two files opened at once, ${what}: the file clicked last is the one on screen, with its text`, async ({ page }) => {
  const made = await project(page, name);
  await open(page, made);
  await expect(next(page)).toBeVisible();
  await page.locator(`.tree-row[title="${before}"]`).click();
  await expect(page.locator(".dv-tab").filter({ hasText: before.split("/").at(-1)! }).first()).toBeVisible();
  const held = new Map<string, () => void>();
  const asked = { "README.md": 0, "GUIDE.md": 0 };
  await page.route(/\/api\/v1\/projects\/file\?.*path=(README|GUIDE)\.md$/, async route => {
    const file = route.request().url().endsWith("README.md") ? "README.md" : "GUIDE.md";
    const answer = await route.fetch();
    asked[file]++;
    await new Promise<void>(go => held.set(file, go));
    await route.fulfill({ response: answer });
  });
  await page.locator('.tree-row[title="README.md"]').click();
  await page.locator('.tree-row[title="GUIDE.md"]').click();
  await expect.poll(() => held.size).toBe(2);
  const shown = page.locator(".markdown-view:visible");
  for (const file of order) held.get(file)!();
  await expect(page.locator(".dv-tab").filter({ hasText: "GUIDE.md" }).first()).toBeVisible();
  await expect(shown.getByRole("heading", { level: 1 })).toContainText(/guided lab|guide/i);
  await page.waitForTimeout(300); // an older answer that still came would replace it here
  await expect(page.locator(".dv-tab").filter({ hasText: "README.md" })).toHaveCount(0);
  await expect(shown.getByRole("heading", { level: 1 })).toContainText(/guided lab|guide/i);
  expect(asked).toEqual({ "README.md": 1, "GUIDE.md": 1 });
});

test("a parent folder that does not exist is named, and made only after the click", async ({ page }) => {
  const parent = join(top, "O'Brien's chips");
  await page.goto("/");
  const card = page.locator(".create-card");
  await chooseExample(card, "counter");
  await expect(card.locator(".path-input input")).not.toHaveValue(""); // the suggested folder arrives a moment after the page
  await card.locator(".path-input input").fill("");
  await expect(card.getByText("Choose a parent folder")).toBeVisible();
  await expect(card.getByRole("button", { name: "Create project" })).toBeDisabled();
  await card.locator(".path-input input").fill(parent);
  await card.getByRole("button", { name: "Create project" }).click();
  await expect(card.getByText(`The folder ${parent} does not exist.`)).toBeVisible();
  expect(existsSync(parent)).toBe(false);
  await card.getByRole("button", { name: "Create this folder" }).click();
  await expect(card.getByText("The folder was created. Now create the project.")).toBeVisible();
  expect(existsSync(parent)).toBe(true);
  await card.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByTestId("project-switcher")).toContainText("Counter", { timeout: 30_000 });
});

test("in a low window every part of the start page is within reach, with a lesson open too", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 600 });
  await page.goto("/");
  const card = page.locator(".create-card"), create = card.getByRole("button", { name: "Create project" });
  const reach = async () => {
    for (const part of [card.getByRole("button", { name: "Create new project" }), create]) {
      await part.scrollIntoViewIfNeeded();
      expect(await part.evaluate(element => { const box = element.getBoundingClientRect(); return element.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)); })).toBe(true);
    }
  };
  await reach();
  await chooseExample(card, "counter");
  await reach();
  // The smallest window there is: its top can be reached as well.
  await page.setViewportSize({ width: 820, height: 600 });
  await reach();
  await page.locator(".welcome").evaluate(element => element.scrollTo(0, 0));
  expect(await page.locator(".welcome").evaluate(element => Math.min(...[...element.children].map(child => child.getBoundingClientRect().top)) >= element.getBoundingClientRect().top)).toBe(true);
  await page.setViewportSize({ width: 1024, height: 600 });
  await page.getByRole("button", { name: "Learn the IDE", exact: true }).click();
  await page.getByRole("button", { name: /^Make a project and edit a file/ }).click();
  await page.getByRole("button", { name: "Start this lesson" }).click();
  await chooseExample(card, "counter");
  await reach();
});

// The failed-run walk: what a person sees first, and that one click reaches the file and line, or the report, or the next step.
test("a syntax error: one click opens the file at the line, and Problems says what is wrong", async ({ page }) => {
  const made = await project(page, "Walk syntax");
  record(made, "syntax-error", "sim-walk00000001");
  await open(page, made);
  await expect(next(page)).toContainText("The simulation failed: The Verilog text has a mistake");
  await next(page).getByRole("button", { name: "Open failing check" }).click();
  await expect(page.locator(".dv-tab, [role=tab]").filter({ hasText: "counter.sv" }).first()).toBeVisible();
  await expect(cursorLine(page)).toHaveText("11");
  await expect(page.locator(".squiggly-error").first()).toBeVisible(); // the line is marked in red
  await page.getByRole("button", { name: "Open Problems" }).click();
  await expect(page.getByText("syntax error, unexpected always_ff").first()).toBeVisible();
});

test("a failing testbench: one click opens the check that failed, and the run's output says the mismatch", async ({ page }) => {
  const made = await project(page, "Walk bench");
  record(made, "failing-testbench", "sim-walk00000002");
  await open(page, made);
  await next(page).getByRole("button", { name: "Open failing check" }).click();
  await expect(page.locator(".dv-tab, [role=tab]").filter({ hasText: "counter_tb.sv" }).first()).toBeVisible();
  await expect(cursorLine(page)).toHaveText("22");
  await runCommand(page, "Go to Run output");
  await expect(page.getByLabel("First errors")).toContainText("count mismatch at cycle 5: got 4");
});

test("a clock that is too fast: one click opens the timing report at the slack, then the next step is the clock", async ({ page }) => {
  const made = await project(page, "Walk clock");
  record(made, "real-timing-failure", "asic-walk00000003");
  await open(page, made);
  await expect(next(page)).toContainText("Setup timing failed in the last build.");
  await next(page).getByRole("button", { name: "Open evidence" }).click();
  await expect(page.getByText(/^Highlighted line \d+ of max\.rpt\.$/)).toBeVisible();
  await expect(next(page).getByRole("button", { name: "Edit clock constraint" })).toBeVisible();
});

for (const [what, kind, id, said, tried] of [
  ["a build that stops at the lint step", "lint-failure", "asic-walk00000004", "syntax error, unexpected always_ff", "Run a simulation or RTL lint: they name the file and the line."],
  ["a tool that was killed", "killed-tool", "asic-walk00000005", "Interrupted (SIGKILL)", "The usual reason is too little free memory: close other programs and build again."],
] as const) test(`${what}: one click opens the log line, with what to try`, async ({ page }) => {
  const made = await project(page, `Walk ${kind}`);
  record(made, kind, id);
  await open(page, made);
  await next(page).getByRole("button", { name: "Open evidence" }).click();
  const header = page.getByRole("region", { name: /^Evidence for / });
  await expect(header).toContainText(said);
  await expect(header.getByText(tried)).toBeVisible();
});

test("a build that recorded a layout offers it in the Overview, and it opens in the viewer", async ({ page }) => {
  const made = await project(page, "Layout");
  record(made, "passing", "asic-walk00000007"); // a finished build, written by the same script
  const saved = join(made.root, ".wafersmith", "runs", "asic-walk00000007", "job.json");
  const gds = ".wafersmith/runs/asic-walk00000007/design/runs/asic-walk00000007/final/gds/counter.gds";
  writeFileSync(saved, JSON.stringify({ ...JSON.parse(readFileSync(saved, "utf8")), artifacts: [{ name: "counter.gds", path: gds, mediaType: "application/octet-stream" }] }));
  await open(page, made);
  const layout = page.getByRole("row", { name: /ASIC build/ }).getByRole("button", { name: "Layout", exact: true });
  await fits(page, "overview", async () => {
    await layout.scrollIntoViewIfNeeded();
    await expect(layout).toBeInViewport({ ratio: 1 });
  });
  await layout.click();
  await expect(page.locator(".dv-tab, [role=tab]").filter({ hasText: "counter.gds" }).first()).toBeVisible();
  await expect(page.locator("canvas:visible").first()).toBeVisible();
});

test("a fault in the window leaves the unsaved text on screen, and a reload brings the project back", async ({ page }) => {
  const made = await project(page, "Fault");
  await open(page, made);
  await expect(next(page)).toBeVisible();
  await page.locator(".monaco-editor:visible .view-lines").first().click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("// typed and not saved");
  // An answer no service gives: the overview cannot be drawn from it.
  await page.route("**/api/v1/projects/overview**", route => route.fulfill({ json: { results: [null], problems: [], guide: [], runs: [], waivers: [], counts: {} } }));
  // The window also asks by itself. When it does so first, the fault is there already and the button is gone.
  await page.getByRole("button", { name: "Refresh", exact: true }).click({ timeout: 5_000 }).catch(() => undefined);
  const fault = page.locator(".app-error");
  await expect(fault.getByRole("alert")).toContainText("Something in this window stopped working.");
  await expect(fault).toContainText("Your unsaved changes to src/counter.sv are below.");
  await expect(fault.getByRole("textbox")).toHaveValue(/^\/\/ typed and not saved/);
  for (const theme of ["dark", "light", "contrast"]) for (const [width, height] of [[1440, 900], [1100, 720], [820, 600]] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate(name => { document.documentElement.dataset.theme = name; }, theme);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${theme} ${width}`).toBe(true);
    for (const name of ["Copy", "Reload the window", "Open without this project", "Copy the error details"]) await expect(fault.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
    if (process.env.SB_SHOTS) await page.screenshot({ path: join(process.env.SB_SHOTS, `fault-${theme}-${width}.png`) });
  }
  await page.unroute("**/api/v1/projects/overview**");
  await fault.getByRole("button", { name: "Reload the window" }).click();
  await expect(page.getByTestId("project-switcher")).toContainText("Fault", { timeout: 30_000 });
});

test("a project that cannot be drawn does not lock the person out, and a damaged run does not cause that", async ({ page }) => {
  const made = await project(page, "Locked");
  const run = join(made.root, ".wafersmith", "runs", "asic-bad");
  mkdirSync(run, { recursive: true });
  writeFileSync(join(run, "job.json"), JSON.stringify({ id: "asic-bad", kind: "asic_flow", status: null, projectRoot: made.root, createdAt: "2026-12-01T10:00:00Z", logs: [], artifacts: ["a"] }));
  await page.goto("/");
  // Once, as opening the project does it: what the window remembers must be gone after the last click.
  await page.evaluate((path: string) => localStorage.setItem("nanomuck.lastProject", path), made.descriptorPath);
  await page.reload();
  await expect(next(page)).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Open Problems" }).click();
  await expect(page.getByText(/1 saved run could not be read and is left out: asic-bad\./).first()).toBeVisible();

  await page.route("**/api/v1/projects/overview**", route => route.fulfill({ json: { results: [null], problems: [], guide: [], runs: [], waivers: [], counts: {} } }));
  const fault = page.locator(".app-error");
  await page.reload();
  await expect(fault).toBeVisible({ timeout: 30_000 });
  await fault.getByRole("button", { name: "Reload the window" }).click();
  await page.waitForLoadState("load");
  await expect(fault).toBeVisible({ timeout: 30_000 }); // the remembered project, and its fault, came back
  await fault.getByRole("button", { name: "Open without this project" }).click();
  await expect(page.locator(".create-card")).toBeVisible({ timeout: 30_000 });
  await expect(fault).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("nanomuck.lastProject"))).toBeNull();
  expect(existsSync(made.descriptorPath)).toBe(true);
});

test("a missing parent folder is said before the setup of an empty project opens, and in the setup when it went away meanwhile", async ({ page }) => {
  await page.goto("/");
  const parent = join(top, "a folder with a long name that still has to fit");
  const card = page.locator(".create-card");
  await card.getByRole("button", { name: "Create new project" }).click();
  await card.getByLabel("Project name").fill("Blinker");
  await card.locator(".path-input input").fill(parent);
  await card.locator(".path-input input").press("Enter");
  await expect(card.getByText(`The folder ${parent} does not exist.`)).toBeVisible();
  const setup = page.getByRole("dialog");
  await expect(setup).toHaveCount(0);
  await card.getByRole("button", { name: "Create this folder" }).click();
  await expect(card.getByText("The folder was created. Now create the project.")).toBeVisible();
  await card.getByRole("button", { name: "Create project" }).click();
  await expect(setup).toBeVisible();
  rmdirSync(parent); // as a drive that is pulled out
  const create = setup.getByRole("button", { name: "Create project and files" });
  const offer = setup.getByRole("button", { name: "Create this folder" });
  await setup.getByLabel("Top module name").fill("blinker");
  await page.setViewportSize({ width: 820, height: 600 });
  await setup.getByText(/Folders are created from these paths/).scrollIntoViewIfNeeded(); // the top of the dialog is out of sight
  await create.click();
  for (const [width, height] of [[820, 600], [1100, 720], [1440, 900]] as const) {
    await page.setViewportSize({ width, height });
    for (const item of [setup.getByText(`The folder ${parent} does not exist.`), offer, create]) await expect(item).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${width}`).toBe(true);
    for (const theme of ["dark", "light", "contrast"]) if (process.env.SB_SHOTS) {
      await page.evaluate(name => { document.documentElement.dataset.theme = name; }, theme);
      await page.screenshot({ path: join(process.env.SB_SHOTS, `setup-${theme}-${width}.png`) });
    }
  }
  expect(existsSync(parent)).toBe(false);
  await page.setViewportSize({ width: 820, height: 600 });
  await setup.getByText(/Folders are created from these paths/).scrollIntoViewIfNeeded();
  await expect(offer).not.toBeInViewport();
  await create.click(); // the same answer again must be seen again
  await expect(offer).toBeInViewport({ ratio: 1 });
  await offer.click();
  await expect(setup.getByText("The folder was created. Now create the project.")).toBeVisible();
  await create.click();
  await expect(page.getByTestId("project-switcher")).toContainText("Blinker", { timeout: 30_000 });
  expect(readFileSync(join(parent, "Blinker", "Blinker.nanomuck"), "utf8")).toContain('"blinker"');
});

test("Help opens a page or a panel for each of its first five rows", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".create-card")).toBeVisible({ timeout: 30_000 });
  const reader = page.getByRole("dialog").filter({ has: page.locator(".docs-reader") });
  for (const [row, file] of [["First run guide", "docs/user-guide/FIRST_RUN.md"], ["Build your first chip", "docs/FIRST_CHIP.md"], ["Troubleshooting", "docs/TROUBLESHOOTING.md"]]) {
    await appMenu(page, "Help", row);
    await expect(reader.getByText(file, { exact: true })).toBeVisible();
    await expect(reader.locator(".markdown-view h1")).toBeVisible();
    await expect(reader.getByText(/for the developers of NanoMuck/)).toHaveCount(row === "Troubleshooting" ? 1 : 0);
    await page.keyboard.press("Escape");
    await expect(reader).toHaveCount(0);
  }
  await appMenu(page, "Help", "Setup and health");
  const health = page.getByRole("dialog", { name: "Setup readiness" }); // a panel of that name when a project is open
  await expect(health).toBeVisible();
  await health.getByRole("button", { name: "Close dialog" }).click();
  await appMenu(page, "Help", "Create a diagnostic report");
  await expect(page.getByText(/diagnostics bundle/i).first()).toBeVisible();
});

test("the changed screens fit the window in every theme and at every size", async ({ page }) => {
  const made = await project(page, "Sizes");
  record(made, "killed-tool", "asic-walk00000006");
  await page.goto("/");
  const card = page.locator(".create-card");
  await chooseExample(card, "counter");
  await card.getByLabel("Project name").fill("Zähler");
  await card.locator(".path-input input").fill(join(top, "not there", "a folder with a long name that still has to fit"));
  await card.getByLabel("Project name").fill("Counter");
  await card.getByRole("button", { name: "Create project" }).click();
  await expect(card.getByText(/does not exist\./)).toBeVisible();
  await card.getByLabel("Project name").fill("Zähler");
  await fits(page, "create", async () => {
    expect(await card.evaluate(element => [element, ...element.querySelectorAll("*")].every(item => item.scrollWidth <= item.clientWidth + 1 || getComputedStyle(item).overflowX !== "visible" || item.clientWidth === 0))).toBe(true);
  });
  await open(page, made);
  await page.locator('.tree-row[title="README.md"]').click();
  await expect(page.locator(".project-markdown")).toBeVisible();
  await fits(page, "readme", async () => undefined);
  await next(page).getByRole("button", { name: "Open evidence" }).click();
  await expect(page.getByText("What to try:")).toBeVisible();
  await fits(page, "evidence", async () => undefined);
  // The page with the longest lines of the three that Help opens.
  const reader = page.getByRole("dialog").filter({ has: page.locator(".docs-reader") });
  await fits(page, "help", async () => {
    const pageOf = reader.locator(".markdown-view");
    expect(await pageOf.evaluateAll(parts => parts.length > 0 && parts.every(part => part.scrollWidth <= part.clientWidth + 1))).toBe(true);
  }, async () => {
    await appMenu(page, "Help", "Troubleshooting");
    await expect(reader.locator(".markdown-view h1")).toBeVisible();
  }, async () => { await page.keyboard.press("Escape"); await expect(reader).toHaveCount(0); });
});
