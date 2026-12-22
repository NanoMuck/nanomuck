import { chooseExample } from "./start-card";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { DEFERRED, EXEMPT, longBlocks, MAX_VISIBLE_WORDS, type Offender } from "./measure";
import { STAND_IN_URL } from "./standin";
import { closeAppMenu, openAppMenu } from "./support";

// P03 guard (docs/UI_DESIGN_V2.md sections 3 and 4, "at most 12 words in a visible sentence"). The Counter project with two
// recorded runs (a passing one and a real timing failure, written by scripts/make_pipeline_fixture.py, so no EDA tool runs)
// is opened in the real UI. The default layout and then every panel that View > Panels lists are scanned in the state a
// person finds them in, and no visible block of text may be longer than 12 words. A longer explanation lives behind an (i)
// popover (40 words, a docs link) or in the docs; a person who opens it has asked for it.
//
// Not counted: the editor, the terminal, the viewers that show a file as written (reports, logs, run output) and any
// preformatted block (a command line, a log excerpt). Separators and arrows are not words. A control with block-level parts
// (a stage row: name, state, detail) is measured part by part, as a reader meets it.

const repo = resolve(process.cwd(), "..");
const python = resolve(repo, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");

/** Panels stay open while the next one is reached, so the same block is seen again: one report per block, naming the first view. */
async function scan(page: Page, label: string, seen: Map<string, Offender & { label: string }>) {
  for (const item of await page.evaluate(longBlocks, { limit: MAX_VISIBLE_WORDS, exempt: EXEMPT })) {
    const key = `${item.where} <${item.at}> ${item.text}`;
    if (!seen.has(key)) seen.set(key, { ...item, label });
  }
}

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

function recordRun(project: { descriptorPath: string }, kind: string, id: string) {
  execFileSync(python, [join(repo, "scripts", "make_pipeline_fixture.py"), project.descriptorPath, kind, "--id", id], { encoding: "utf-8" });
}

async function panelTitles(page: Page): Promise<string[]> {
  await openAppMenu(page, "Panels");
  await page.getByRole("menuitemcheckbox").first().waitFor({ timeout: 10_000 });
  const titles = await page.getByRole("menuitemcheckbox").evaluateAll(items => items.map(item => (item.textContent ?? "").trim()).filter(Boolean));
  await closeAppMenu(page);
  return titles;
}

async function goToPanel(page: Page, title: string): Promise<boolean> {
  await page.keyboard.press("Control+Shift+P");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByLabel("Command", { exact: true }).fill(`Go to ${title}`);
  const option = palette.getByRole("option").filter({ hasText: `Go to ${title}` }).first();
  const reachable = await option.isVisible().catch(() => false) && (await option.getAttribute("aria-disabled")) !== "true";
  if (reachable) await option.click();
  else {
    // A panel that is already open is not offered again: its dock tab is the way to it.
    await page.keyboard.press("Escape");
    const tab = page.locator(".dv-tab").filter({ hasText: title }).first();
    if (!await tab.isVisible().catch(() => false)) return false;
    await tab.click();
  }
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  await page.waitForTimeout(700);
  return true;
}

test("the scanner finds a block over 12 words and ignores what is not on screen or not prose", async ({ page }) => {
  await page.setContent(`<main>
    <p id="long">${"word ".repeat(13)}</p><p>${"word ".repeat(12)}</p>
    <p>${"bullet · ".repeat(10)}and ${"→ ".repeat(5)}end</p>
    <div class="row"><button>${"label ".repeat(6)}</button><button>${"label ".repeat(6)}</button><span>${"x ".repeat(6)}</span></div>
    <button style="display:grid"><span>${"part ".repeat(8)}</span><span>${"part ".repeat(8)}</span></button>
    <button style="display:grid"><span>${"part ".repeat(13)}</span></button>
    <div data-workspace-panel="terminal"><p>${"hidden-by-exemption ".repeat(20)}</p></div>
    <pre>${"as-written ".repeat(20)}</pre>
    <details><summary>Closed</summary><p>${"unseen ".repeat(20)}</p></details>
    <p style="display:none">${"unseen ".repeat(20)}</p>
    <select><option>${"option ".repeat(30)}</option></select>
    <p>${"short ".repeat(4)}<button class="ui-info" aria-label="About this">i</button></p>
  </main>`);
  const found = await page.evaluate(longBlocks, { limit: MAX_VISIBLE_WORDS, exempt: EXEMPT });
  expect(found.map(item => item.words)).toEqual([13, 13, 30]);
  expect(found.map(item => item.at)).toEqual(["p", "span", "select"]);
});

// A ready runtime from recorded values (e2e/standin_service.py), never the real one: the default views are measured with the tools ready.
test.describe("with a ready runtime (stand-in)", () => {
  test.use({ baseURL: STAND_IN_URL });

  test("no visible text block in the default views of the Counter project is longer than 12 words", async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const project = await createProject(page, "E2E Prose");
    recordRun(project, "passing", "asic-eprosepass001");
    recordRun(project, "real-timing-failure", "asic-eprosefail001");
    await page.request.post("/api/v1/projects/open", { data: { descriptorPath: project.descriptorPath } });
    await page.reload();
    await expect(page.getByTestId("project-switcher")).toContainText("E2E Prose", { timeout: 30_000 });
    await page.waitForTimeout(1_500);

    await expect(page.locator('[data-workspace-panel="overview"]')).toBeVisible();
    const seen = new Map<string, Offender & { label: string }>();
    await scan(page, "default layout", seen);
    const reached: string[] = [];
    for (const title of await panelTitles(page)) {
      if (!await goToPanel(page, title)) continue;
      reached.push(title);
      await scan(page, title, seen);
    }
    // The second view of the two panels that have one (the first was scanned with the panel).
    for (const [title, group, view] of [["Results", "Results view", "Review"], ["Setup and health", "Setup and health view", "Health"]] as const) {
      if (!await goToPanel(page, title)) continue;
      await page.getByRole("group", { name: group }).getByRole("button", { name: view, exact: true }).click();
      reached.push(view);
      await scan(page, title, seen);
    }
    // The guard must have looked at the panels that carry the prose of the audit, not at an empty page.
    for (const title of ["Results", "Review", "ASIC flow", "RTL to GDS pipeline", "Setup and health", "Health", "Design suite", "Improve design"]) {
      expect.soft(reached, `panel "${title}" was not reached`).toContain(title);
    }

    const offenders: string[] = [];
    const deferredSeen = new Set<string>();
    for (const item of seen.values()) {
      const deferred = DEFERRED[item.where];
      if (deferred) {
        if (!deferred.only) { deferredSeen.add(item.where); continue; }
        if (!item.at.includes(deferred.only)) continue;
      }
      offenders.push(`${item.words} words in ${item.where} <${item.at}> (first seen: ${item.label}): "${item.text}"`);
    }
    const clean = Object.entries(DEFERRED).filter(([panel, entry]) => !entry.only && !deferredSeen.has(panel)).map(([panel, entry]) => `${panel} (${entry.why})`);
    expect(offenders, `${offenders.length} visible block(s) over ${MAX_VISIBLE_WORDS} words:\n${offenders.join("\n")}`).toEqual([]);
    expect(clean, "these panels are clean now: remove them from DEFERRED so the guard covers them").toEqual([]);
  });
});
