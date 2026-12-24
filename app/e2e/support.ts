import { expect, type Download, type Page } from "@playwright/test";

// The top bar replaced the menu bar, the workflow row and the activity rail (docs/UI_DESIGN_V2.md section 2). These helpers are how a
// person reaches the same things now: the menu button, or the palette, which lists the same command registry.

/** The top bar's menu button, opened at a submenu: no name for the root, "Panels" or "File" or "Help" for a submenu. */
export async function openAppMenu(page: Page, ...submenus: string[]) {
  await page.getByTestId("app-menu").click();
  for (const name of submenus) await page.getByRole("menuitem", { name, exact: true }).click();
}

/** Closes the menu button's menu at whatever level it is (Escape goes up one level, then closes). */
export async function closeAppMenu(page: Page) {
  for (let step = 0; step < 3 && (await page.getByRole("menu").count()) > 0; step++) await page.keyboard.press("Escape");
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Chooses a row of the menu button: `appMenu(page, "File", "Open project…")`, `appMenu(page, "Panels", "Run output")` or `appMenu(page, "Reset this layout")`. */
export async function appMenu(page: Page, ...path: string[]) {
  const row = path[path.length - 1]!;
  await openAppMenu(page, ...path.slice(0, -1));
  // A row's name is its label, then its shortcut when it has one ("Write Alt+1").
  const name = new RegExp(`^${escapeRegExp(row)}(\\s|$)`);
  await page.getByRole("menuitem", { name }).or(page.getByRole("menuitemcheckbox", { name })).first().click();
}

/**
 * Any command through the palette, the list the menu button shares; typed as "Group: title" when a group is given so the command of
 * that group ranks first. The text is a part of the title (a trailing ellipsis or shortcut of the old menu labels is ignored).
 */
export async function runCommand(page: Page, title: string, group?: string) {
  const wanted = title.replace(/ (Ctrl|Alt|Shift)\+\S+$/, "").replace(/…$/, "");
  // A project that has just finished loading moves the focus to its overview, which can close a dialog opened between two steps: try again.
  await expect(async () => {
    const palette = page.getByRole("dialog", { name: "Command palette" });
    if (await palette.isVisible()) await page.keyboard.press("Escape");
    await page.getByTestId("topbar-search").click();
    await palette.getByLabel("Command", { exact: true }).fill(group ? `${group}: ${wanted}` : wanted);
    await palette.getByRole("option").filter({ hasText: wanted }).first().click({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}

/** What the old workflow row offered under a stage name ("Design", "Verify", "Implement", "Inspect") is a palette group of the same name. */
export const openWorkflow = (page: Page, stage: string, action: string) => runCommand(page, action, stage);
/** What the old Tools menu offered. */
export const openTool = (page: Page, item: string) => runCommand(page, item, "Tools");

/**
 * Answers "Run code from this project?" with yes before it is asked, through the route the window uses. A project made with
 * POST /api/v1/projects needs no answer; one from a ZIP, from a folder or copied by a test does, before anything of it runs.
 */
export async function trustProject(page: Page, descriptorPath: string) {
  const { origin } = new URL((await page.request.get("/api/v1/health")).url());
  const answer = await page.request.post(`${origin}/api/v1/projects/trust`, { headers: { Origin: origin }, data: { descriptorPath } });
  expect(answer.status(), await answer.text()).toBe(200);
}

/**
 * The next "Create project" of this window asks the service for `example`, whatever the card shows. For the tests of a feature whose
 * example New project no longer offers: the service runs from the source here and still has it (SOURCE_ONLY in
 * daemon/nanomuckd/projects/templates.py). Everything else is what the window does with any new project.
 */
export async function createFromSource(page: Page, example: string) {
  let asked = false;
  await page.route(url => url.pathname === "/api/v1/projects", async route => {
    const request = route.request();
    if (asked || request.method() !== "POST") { await route.fallback(); return; }
    asked = true;
    await route.continue({ postData: JSON.stringify({ ...request.postDataJSON(), template: example }) });
  });
}

/**
 * What the service says about its Linux runtime. The health answer comes at once, and in the first seconds of a service the
 * runtime in it can be "unknown": Windows has not answered yet. That is not "missing", so this asks until it is known.
 */
export async function knownRuntime(health: () => Promise<unknown>): Promise<{ status?: string; detail?: string } | undefined> {
  for (let left = 120; ; left -= 1) {
    const { runtime } = await health() as { runtime?: { status?: string; detail?: string } };
    if (runtime?.status !== "unknown" || left === 0) return runtime;
    await new Promise(wait => setTimeout(wait, 500));
  }
}

/** The next file the browser saves. A link that opens a new tab and gets an attachment gives it to that tab, so both are watched. */
export function nextDownload(page: Page): Promise<Download> {
  return new Promise(done => {
    page.once("download", done);
    page.context().once("page", popup => popup.once("download", done));
  });
}
