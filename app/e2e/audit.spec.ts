import { chooseExample } from "./start-card";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { STAND_IN_URL } from "./standin";
import { closeAppMenu, openAppMenu, runCommand } from "./support";
import { chromeShare, longBlocks, MAX_VISIBLE_WORDS } from "./measure";
import { AS_WRITTEN, escapeRoundTrip, FOREIGN, keyboardProblems, nameProblems, screenProblems, sidewaysProblems, statusProblems } from "./audit-checks";

// The measurable items of docs/UI_AUDIT.md as rules of docs/UI_DESIGN_V2.md, checked on the built UI with recorded runs
// (scripts/make_pipeline_fixture.py, so no EDA tool runs) in the three states the audit measured: the default view of the
// Counter project, everything open, and a failed build. Each state is checked at three window sizes in the four themes
// (layout, region minimums, the 12-word rule, status never by colour alone, names of icon-only controls) and once with the
// keyboard (menus, popovers and dialogs close on Escape and give the focus back; Tab reaches every region). e2e/audit-checks.ts
// holds the rules. No axe-core is installed, so the accessibility rules asserted here are the basics, not a full audit.
//
// SB_E2E_SHOTS_DIR=<folder> also writes a screenshot of each state at 1500x940 in each theme. Nothing is written without it.

const repo = resolve(process.cwd(), "..");
const python = resolve(repo, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
const SIZES = [[1100, 720], [1440, 900], [2000, 1250]] as const;
const THEMES = [["dark", "Dark theme"], ["soft", "Soft light theme"], ["light", "Light theme"], ["contrast", "High contrast theme"]] as const;
const SHOTS = process.env.SB_E2E_SHOTS_DIR;

type Project = { root: string; descriptorPath: string };
const tabOf = (page: Page, title: string) => page.locator(".tile-workspace .dv-tab").filter({ hasText: title });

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

/** Recorded RTL-to-GDS runs, oldest first, then the page reads the project again. */
async function withRuns(page: Page, name: string, runs: Array<[kind: string, id: string]>): Promise<Project> {
  const project = await createProject(page, name);
  for (const [kind, id] of runs) execFileSync(python, [join(repo, "scripts", "make_pipeline_fixture.py"), project.descriptorPath, kind, "--id", id], { encoding: "utf-8" });
  await page.request.post("/api/v1/projects/open", { data: { descriptorPath: project.descriptorPath } });
  await page.reload();
  await expect(page.getByTestId("project-switcher")).toContainText(name, { timeout: 30_000 });
  await expect(page.getByTestId("stage-build")).not.toHaveAttribute("data-mark", "none", { timeout: 30_000 });
  return project;
}

async function settle(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  await page.waitForTimeout(600); // the region budget runs on the frame after a change
}

async function goToPanel(page: Page, title: string) {
  await page.keyboard.press("Control+Shift+P");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByLabel("Command", { exact: true }).fill(`Go to ${title}`);
  const option = palette.getByRole("option").filter({ hasText: `Go to ${title}` }).first();
  if (await option.isVisible().catch(() => false) && (await option.getAttribute("aria-disabled")) !== "true") await option.click();
  else {
    await page.keyboard.press("Escape"); // a panel that is already open is reached through its tab
    const tab = tabOf(page, title).first();
    if (await tab.isVisible().catch(() => false)) await tab.click();
  }
  await settle(page);
}

/** The default view: the Counter project after a build that its checks passed, in the Write stage it opens in. */
async function openDefault(page: Page) {
  await withRuns(page, "Audit Counter", [["passing", "asic-audpass00001"]]);
  await expect(page.locator('[data-workspace-panel="overview"]')).toBeVisible();
}

/** The layout viewer of a recorded run, from the Pipeline. */
async function openLayout(page: Page, run: string) {
  await goToPanel(page, "RTL to GDS pipeline");
  const pipeline = page.locator("section.pl-panel");
  await pipeline.locator(".pl-runbar select").selectOption(run, { timeout: 30_000 });
  await pipeline.getByRole("button", { name: "View layout" }).click();
  await expect(page.getByRole("region", { name: /Layout viewer: counter\.gds/ })).toBeVisible({ timeout: 30_000 });
  await settle(page);
}

/**
 * Everything open, as the audit's S3 and mockup m2a: every panel View > Panels lists (but the terminal, which would start a
 * shell) and a recorded output, then the layout viewer split to the right of the editor.
 */
async function openEverything(page: Page) {
  const project = await createProject(page, "Audit Everything");
  for (const [kind, id] of [["passing", "asic-audpass00002"], ["real-timing-failure", "asic-audfail00002"]] as const)
    execFileSync(python, [join(repo, "scripts", "make_pipeline_fixture.py"), project.descriptorPath, kind, "--id", id], { encoding: "utf-8" });
  const job = `sim-audit-${Math.random().toString(36).slice(2, 8)}`;
  const directory = join(project.root, ".wafersmith", "runs", job);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "notes.txt"), "Recorded output of a simulation");
  writeFileSync(join(directory, "job.json"), JSON.stringify({
    id: job, kind: "simulation", status: "succeeded", projectRoot: project.root, projectName: "Audit Everything",
    createdAt: "2026-11-25T00:00:00Z", artifacts: [{ name: "notes.txt", path: `.wafersmith/runs/${job}/notes.txt`, mediaType: "text/plain" }],
  }));
  await page.request.post("/api/v1/projects/open", { data: { descriptorPath: project.descriptorPath } });
  await page.reload();
  await expect(page.getByTestId("project-switcher")).toContainText("Audit Everything", { timeout: 30_000 });
  await settle(page);
  // The project comes back with the file that was open last, its README: the audited view has the circuit in the editor.
  await page.locator('[data-workspace-panel="explorer"]').getByRole("button", { name: "counter.sv", exact: true }).click();
  await expect(tabOf(page, "counter.sv").first()).toBeVisible();
  await openAppMenu(page, "Panels");
  await page.getByRole("menuitemcheckbox").first().waitFor({ timeout: 10_000 });
  const titles = await page.getByRole("menuitemcheckbox").evaluateAll(items => items.map(item => (item.textContent ?? "").trim()).filter(Boolean));
  await closeAppMenu(page);
  for (const title of titles) if (!/terminal/i.test(title)) await goToPanel(page, title);
  // The layout of the passing run beside the editor.
  await openLayout(page, "asic-audpass00002");
  const gds = tabOf(page, "counter.gds").first();
  await gds.click();
  await page.getByRole("button", { name: /Panel menu, counter\.gds/ }).click();
  await page.getByRole("menuitem", { name: "Split right" }).click();
  await tabOf(page, "counter.sv").first().click();
  for (const title of ["Project overview", "Problems"]) await tabOf(page, title).first().click();
  await settle(page);
}

/**
 * The failed run, as the audit's S4 and mockup m3: a passing build, then a real timing failure; the Review stage, Problems
 * in the console (the preset activates that tab but does not open the panel) and the evidence the primary button offers.
 */
async function openFailed(page: Page) {
  await withRuns(page, "Audit Failed", [["passing", "asic-audpass00003"], ["real-timing-failure", "asic-audfail00003"]]);
  await expect(page.getByTestId("stage-build")).toHaveAttribute("data-mark", "failed", { timeout: 30_000 });
  await page.getByTestId("stage-review").click();
  await expect(page.getByTestId("stage-review")).toHaveAttribute("aria-current", "step");
  await page.keyboard.press("Control+Shift+M");
  await expect(tabOf(page, "Problems")).toBeVisible();
  const primary = page.getByRole("group", { name: "Run", exact: true }).getByRole("button").first();
  await expect(primary).toContainText("Open evidence", { timeout: 30_000 });
  await primary.click();
  await expect(page.getByText(/Highlighted line \d+ of /).first()).toBeVisible({ timeout: 30_000 });
  await settle(page);
}

async function setTheme(page: Page, theme: string, title: string) {
  if ((await page.locator("html").getAttribute("data-theme")) !== theme) await runCommand(page, title, "View");
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}

const VIEWS = [
  { id: "default", title: "the default Counter view", open: openDefault, chromeBudget: 11.2 },
  { id: "everything", title: "everything open", open: openEverything, chromeBudget: 13 },
  { id: "failed", title: "the failed run", open: openFailed, chromeBudget: undefined },
] as const;

/**
 * Defects these checks found in the product and not fixed yet (none now; the three of 2026-11-29 are fixed and their tests
 * assert the right behaviour). A new one gets a test marked as expected to fail and a line here, which the state checks leave
 * out in exactly the states it names.
 */
const KNOWN: ReadonlyArray<{ line: RegExp; states: RegExp }> = [];

test("the rules find what they are for", async ({ page }) => {
  await page.setContent(`<style>
      :root { --ok: #0a0; --warn: #c80; --danger: #d00; --info: #00d; --text: #111; --muted: #555; --border: #ccc; --border-control: #777; --panel: #fff; --panel-2: #fafafa; --panel-3: #f4f4f4; --bg: #fefefe }
      body { color: var(--text) } .row { height: 30px } .dot { display: inline-block; width: 8px; height: 8px; background: var(--danger) }
    </style>
    <div class="tile-workspace"><div data-workspace-panel="probe" style="width: 320px">
      <div class="row"><i class="dot"></i></div>
      <div class="row"><i class="dot"></i> counter</div>
      <div class="row"><i class="dot"></i> Failed</div>
      <div class="row"><span style="color: var(--danger)">Failed</span></div>
      <div class="row"><span class="ui-chip" data-status="failed"><span>Failed</span></span></div>
      <div class="row"><button class="stage" data-testid="stage-probe" data-mark="failed" aria-label="Build">Build</button></div>
      <button><svg width="16" height="16"><rect width="16" height="16"/></svg></button>
      <button aria-label="Refresh"><svg width="16" height="16"></svg></button>
      <div style="width: 100px; overflow-x: auto"><div style="width: 400px">wide</div></div>
      <div style="width: 100px; overflow: hidden"><button style="margin-left: 80px; width: 60px">Cut</button></div>
    </div></div>
    <button id="open" onclick="document.getElementById('stuck').hidden = false">Open</button><div role="dialog" id="stuck" hidden>Stuck</div>`);
  const status = await page.evaluate(statusProblems, FOREIGN);
  expect(status.problems.map(line => line.replace(/ "[^"]*"$/, ""))).toEqual([
    "status colour without a word or a named icon: probe <i.dot>",
    "status colour without a word or a named icon: probe <i.dot>",
    "chip without its icon or word: probe <span.ui-chip> failed",
    "stage mark without icon or word: stage-probe failed",
  ]);
  const names = await nameProblems(page);
  expect(names.problems).toHaveLength(1);
  expect(names.problems[0]).toContain("probe <button><svg");
  const sideways = await page.evaluate(sidewaysProblems, FOREIGN);
  expect(sideways).toEqual(["scrolls sideways: probe <div> (400 px in 100)", 'cut off at the right edge: probe <button> "Cut"']);
  const open = page.locator("#open");
  expect(await escapeRoundTrip(page, "a stuck dialog", open, () => open.click())).toEqual(["Escape does not close: a stuck dialog"]);
});

test.describe("the audit's measurements on the built UI (a ready runtime from recorded values)", () => {
  test.use({ baseURL: STAND_IN_URL });

  for (const view of VIEWS) {
    test(`${view.title}: three sizes in three themes, then the keyboard`, async ({ page }) => {
      test.setTimeout(600_000);
      page.setDefaultTimeout(20_000); // a control that cannot be used fails its step, not the whole walk
      const started = Date.now();
      const clock = () => `${Math.round((Date.now() - started) / 1000)}s`;
      await page.setViewportSize({ width: 1440, height: 900 });
      await view.open(page);
      const problems = new Map<string, string[]>(); // one line per problem, with the states it was seen in
      const note = (state: string, lines: string[]) => { for (const line of lines) problems.set(line, [...(problems.get(line) ?? []), state]); };

      for (const [theme, themeTitle] of THEMES) {
        await setTheme(page, theme, themeTitle);
        for (const [width, height] of SIZES) {
          await page.setViewportSize({ width, height });
          await settle(page);
          const state = `${theme} ${width}x${height}`;
          const found = await screenProblems(page, width);
          note(state, found.problems);
          console.log(`AUDIT ${view.id} ${state}: chrome ${await chromeShare(page)}% panes ${found.panes} groups ${found.groups} rails ${found.rails}`
            + ` | status marks ${found.statusSeen} icon-only controls ${found.iconOnly} text blocks over 12 words ${found.longBlocks}`);
        }
        await page.setViewportSize({ width: 1500, height: 940 });
        await settle(page);
        const share = await chromeShare(page);
        const found = await screenProblems(page, 1500);
        note(`${theme} 1500x940`, found.problems);
        console.log(`AUDIT ${view.id} ${theme} 1500x940: chrome ${share}% panes ${found.panes} groups ${found.groups} rails ${found.rails} ${found.layout}`);
        if (view.chromeBudget !== undefined) expect.soft(share, `chrome share of ${view.title}, ${theme}`).toBeLessThanOrEqual(view.chromeBudget);
        if (SHOTS) {
          mkdirSync(SHOTS, { recursive: true });
          await page.mouse.move(0, 0);
          await page.screenshot({ path: join(SHOTS, `${view.id}-${theme}-1500x940.png`) });
        }
      }

      console.log(`AUDIT ${view.id} screens done at ${clock()}`);
      await setTheme(page, "dark", "Dark theme");
      for (const [width, height] of [[1100, 720], [1440, 900]] as const) {
        await page.setViewportSize({ width, height });
        await settle(page);
        // Tab order and popups depend on what fits the window; a dialog's Escape does not, so the dialogs are walked once.
        const keyboard = await keyboardProblems(page, { dialogs: width === 1440 });
        note(`keyboard ${width}x${height}`, keyboard.problems);
        console.log(`AUDIT ${view.id} keyboard ${width}x${height} (at ${clock()}): ${keyboard.summary}`);
      }

      const known = ([line, states]: [string, string[]]) => KNOWN.some(item => item.line.test(line) && states.every(state => item.states.test(state)));
      const describe = ([line, states]: [string, string[]]) => `${line}  [${states.length > 3 ? `${states.length} states, first ${states[0]}` : states.join(", ")}]`;
      for (const entry of [...problems].filter(known)) console.log(`AUDIT ${view.id} known defect: ${describe(entry)}`);
      const report = [...problems].filter(entry => !known(entry)).map(describe);
      expect(report, `${report.length} problem(s) in ${view.title}:\n${report.join("\n")}`).toEqual([]);
    });
  }

  test("the search button of a narrow top bar has an accessible name", async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 720 });
    await createProject(page, "Audit Search");
    const search = page.getByTestId("topbar-search");
    await expect(search.locator(".topbar-search-text")).toBeHidden(); // the state in which the defect shows
    await expect(search).toHaveAccessibleName("Find an action", { timeout: 2_000 });
  });

  test("the sentences of the layout viewer are 12 words at most", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await withRuns(page, "Audit Layout", [["passing", "asic-audpass00004"]]);
    await openLayout(page, "asic-audpass00004");
    const long = await page.evaluate(longBlocks, { limit: MAX_VISIBLE_WORDS, exempt: AS_WRITTEN });
    expect(long.filter(item => item.where.endsWith("counter.gds")).map(item => item.text)).toEqual([]);
  });

  test("Escape gives the focus back to the menu that opened a dialog", async ({ page }) => {
    await createProject(page, "Audit Focus");
    const switcher = page.getByTestId("project-switcher");
    await switcher.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: /^Project settings/ }).first().focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(switcher).toBeFocused({ timeout: 2_000 });
  });
});
