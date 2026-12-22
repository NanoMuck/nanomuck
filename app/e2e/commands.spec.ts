import { chooseExample } from "./start-card";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { appMenu, closeAppMenu, openAppMenu, runCommand } from "./support";

// The command registry (app/src/ide/commands.ts) against the real UI and daemon: opening a panel closes no other panel, and the
// menus, the rail, the palette and the shortcuts all call the same commands. Tools that need the EDA runtime are not run here.

const panelOf = (page: Page, id: string) => page.locator(`[data-workspace-panel="${id}"]`);
const tabOf = (page: Page, title: string) => page.locator(".dv-tab").filter({ hasText: title });

async function createProject(page: Page, name: string) {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Create project" })).toBeEnabled({ timeout: 30_000 });
  await chooseExample(page, "counter");
  await page.getByLabel("Project name").fill(name);
  await page.locator(".path-input input").fill(mkdtempSync(join(tmpdir(), "sb-e2e-")));
  const response = page.waitForResponse(response => response.url().endsWith("/api/v1/projects") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Create project" }).click();
  const project = await (await response).json();
  await expect(page.locator(".tile-workspace .dv-tab").first()).toBeVisible({ timeout: 30_000 });
  return project;
}

/** Open-only, like every "Go to" command (View > Panels toggles, so a panel that is already open would close). */
async function goToPanel(page: Page, title: string) {
  await page.keyboard.press("Control+Shift+P");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByLabel("Command", { exact: true }).fill(`Go to ${title}`);
  await palette.getByRole("option").filter({ hasText: `Go to ${title}` }).first().click();
}

async function expectChecked(page: Page, titles: string[], checked = true) {
  await openAppMenu(page, "Panels");
  for (const title of titles) await expect(page.getByRole("menuitemcheckbox", { name: title, exact: true }), title).toHaveAttribute("aria-checked", String(checked));
  await closeAppMenu(page);
}

test("opening a panel closes no other panel, not even when a document opens beside them", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const project = await createProject(page, "Registry opens");
  const directory = join(project.root, ".wafersmith", "runs", "sim-registry");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "result.txt"), "Recorded result for the registry test");
  writeFileSync(join(directory, "job.json"), JSON.stringify({
    id: "sim-registry", kind: "simulation", status: "succeeded", projectRoot: project.root, projectName: "Registry opens",
    createdAt: "2026-11-25T00:00:00Z", artifacts: [{ name: "result.txt", path: ".wafersmith/runs/sim-registry/result.txt", mediaType: "text/plain" }],
  }));
  await page.request.post("/api/v1/projects/open", { data: { descriptorPath: project.descriptorPath } });

  // Every panel the project can have, opened one after the other: each stays open when the next one opens.
  const titles = ["Project overview", "Run output", ...(project.descriptor.asic ? ["ASIC flow"] : []), "Problems & run history", "Results"];
  const opened: string[] = [];
  for (const title of titles) {
    await goToPanel(page, title);
    opened.push(title);
    await expectChecked(page, opened);
  }

  // A document (a recorded output) opens as a tab of its own and used to close Run output, ASIC flow and the Overview.
  await panelOf(page, "results").getByRole("button", { name: /^result\.txt/ }).first().click();
  await expect(tabOf(page, "result.txt · sim-registry")).toBeVisible();
  await expectChecked(page, opened);
  // Open means its tab is there: a panel that is not the visible tab of its region is not in the page (renderer onlyWhenVisible).
  await expect(tabOf(page, "Project overview")).toHaveCount(1);
  await expect(tabOf(page, "Run output")).toHaveCount(1);

  // Splitting it beside the design keeps the Overview and the rest too. Compare is Split right: the output document moves to the second
  // centre column (there is no pinned panel any more).
  await panelOf(page, "results").getByRole("button", { name: "Split →" }).first().click();
  await expect(page.getByRole("region", { name: "Pinned result" })).toHaveCount(0);
  await expect(async () => {
    const editor = (await panelOf(page, "design").boundingBox())!;
    const box = (await page.locator('[data-workspace-panel^="output:sim-registry:"]').first().boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(editor.x + editor.width - 2);
  }).toPass({ timeout: 15_000 });
  await expectChecked(page, opened);

  // Opening a file from the Explorer brings the editor forward and closes nothing either.
  await tabOf(page, "Project overview").first().click();
  await panelOf(page, "explorer").locator(".tree-row.selected").first().click();
  await expect(panelOf(page, "design")).toBeVisible();
  await expectChecked(page, opened);
});

test("the shortcuts and the activity rail call the same commands as the menus", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  // No project yet: a project-only shortcut changes nothing (it used to leave Find in files armed for the next project).
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Create project" })).toBeEnabled({ timeout: 30_000 });
  await page.keyboard.press("Control+Shift+F");
  await expect(page.getByRole("dialog", { name: "Find in files" })).toHaveCount(0);
  await createProject(page, "Registry keys");
  await expect(page.getByRole("dialog", { name: "Find in files" })).toHaveCount(0);

  // Ctrl+B, the palette's Toggle explorer and View > Panels are one command: the Explorer tab follows each.
  await expect(tabOf(page, "Explorer")).toHaveCount(1);
  await page.keyboard.press("Control+b");
  await expect(tabOf(page, "Explorer")).toHaveCount(0);
  await runCommand(page, "Toggle explorer");
  await expect(tabOf(page, "Explorer")).toHaveCount(1);
  await page.keyboard.press("Control+b");
  await expectChecked(page, ["Explorer"], false);
  await openAppMenu(page, "Panels");
  await page.getByRole("menuitemcheckbox", { name: "Explorer", exact: true }).click();
  await expect(tabOf(page, "Explorer")).toHaveCount(1);

  // Ctrl+Shift+M and View > Panels toggle the Problems panel.
  await page.keyboard.press("Control+Shift+M");
  await expect(tabOf(page, "Problems & run history")).toHaveCount(1);
  await appMenu(page, "Panels", "Problems & run history");
  await expect(tabOf(page, "Problems & run history")).toHaveCount(0);

  // Dialogs: Ctrl+Shift+F, Ctrl+, and F1 open what Edit > Find in files, Tools > IDE settings and Help > Command palette open.
  await page.keyboard.press("Control+Shift+F");
  await expect(page.getByRole("dialog", { name: "Find in files" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+,");
  await expect(page.getByRole("dialog", { name: "IDE settings", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("F1");
  await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("a menu item that cannot run says why", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Create project" })).toBeEnabled({ timeout: 30_000 });
  await page.getByTestId("primary-more").click();
  const build = page.getByRole("menuitem", { name: "Build ASIC", exact: true });
  await expect(build).toHaveAttribute("aria-disabled", "true");
  await expect(build).toHaveAttribute("title", "Open a project first.");
  await page.keyboard.press("Escape");
  await page.getByTestId("topbar-search").click();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByLabel("Command", { exact: true }).fill("New terminal");
  const terminal = palette.getByRole("option").filter({ hasText: "New terminal" }).first();
  await expect(terminal).toHaveAttribute("aria-disabled", "true");
  await expect(terminal).toHaveAttribute("title", "Open a project to start a terminal.");
});
