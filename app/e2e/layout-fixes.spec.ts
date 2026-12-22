import { chooseExample } from "./start-card";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { openWorkflow, runCommand } from "./support";

// Layout defects a look at the installed window found (0.5.0-beta.3, a 1280x800 window), checked on what the browser draws.
// The recorded run is written by scripts/make_pipeline_fixture.py: no EDA tool runs.
const repo = resolve(process.cwd(), "..");
const python = join(repo, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
type Project = { root: string; descriptorPath: string };

const NETLIST = `module counter(clk, q);
  input clk;
  output q;
  sky130_fd_sc_hd__dfxtp_2 _36_ (.CLK(clk), .D(n1), .Q(q));
  sky130_fd_sc_hd__inv_2 _22_ (.A(q), .Y(n1));
endmodule
`;

async function createProject(page: Page, name: string): Promise<Project> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Create project" })).toBeEnabled({ timeout: 30_000 });
  await chooseExample(page, "counter");
  await page.getByLabel("Project name").fill(name);
  await page.locator(".path-input input").fill(mkdtempSync(join(tmpdir(), "sb-layout-")));
  const response = page.waitForResponse(reply => reply.url().endsWith("/api/v1/projects") && reply.request().method() === "POST");
  await page.getByRole("button", { name: "Create project" }).click();
  const project = await (await response).json() as Project;
  await expect(page.locator(".tile-workspace .dv-tab").first()).toBeVisible({ timeout: 30_000 });
  return project;
}

/** The elements of `inside` that are drawn outside the box of `inside`. */
const spilling = (inside: Locator, children: string) => inside.evaluate((box: HTMLElement, selector: string) => {
  const edge = box.getBoundingClientRect();
  return [...box.querySelectorAll<HTMLElement>(selector)].filter(item => {
    const at = item.getBoundingClientRect();
    // A child that a hidden overflow clips away whole is not drawn at all.
    if (!at.width || (getComputedStyle(box).overflow === "hidden" && (at.top >= edge.bottom || at.left >= edge.right))) return false;
    return at.left < edge.left - 1 || at.right > edge.right + 1 || at.top < edge.top - 1 || at.bottom > edge.bottom + 1;
  }).map(item => item.textContent ?? item.tagName);
}, children);

test("the netlist toolbar keeps every label on one line inside the toolbar, and the opening button looks like one", async ({ page }) => {
  const project = await createProject(page, "Layout netlist");
  mkdirSync(join(project.root, "gates"), { recursive: true });
  writeFileSync(join(project.root, "gates", "counter.nl.v"), NETLIST);
  await page.reload();
  await page.getByRole("button", { name: "counter.nl.v" }).click({ timeout: 30_000 });
  const toolbar = page.locator(".mapped-netlist-tabs");
  await expect(toolbar).toBeVisible({ timeout: 30_000 });
  for (const width of [1280, 1100]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(() => spilling(toolbar, "button, select, label"), { message: `${width}` }).toEqual([]);
    const wrapped = await toolbar.evaluate((bar: HTMLElement) => [...bar.querySelectorAll<HTMLElement>("button:not(.field-help-mark)")]
      .filter(button => { const range = document.createRange(); range.selectNodeContents(button); return range.getClientRects().length > 1 || button.scrollHeight > button.clientHeight; })
      .map(button => button.textContent));
    expect(wrapped, `${width}`).toEqual([]);
  }
  const colours = (button: Locator) => button.evaluate(item => { const style = getComputedStyle(item); return [style.color, style.backgroundColor, style.borderTopColor]; });
  expect(await colours(page.getByRole("button", { name: "Open focused native schematic" })))
    .toEqual(await colours(page.getByRole("button", { name: "Open native Yosys view" })));
});

test("the Results list fills its panel", async ({ page }) => {
  await createProject(page, "Layout results");
  await runCommand(page, "Go to Results");
  const list = page.locator(".results-browser");
  await expect(list).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => list.evaluate((item: HTMLElement) => item.parentElement!.clientWidth - item.getBoundingClientRect().width)).toBeLessThanOrEqual(1);
});

test("a dock divider is never drawn through the message popup", async ({ page }) => {
  await createProject(page, "Layout popup");
  await runCommand(page, "Go to Results");
  await runCommand(page, "Latest gate schematic", "View");
  const toast = page.locator(".toast");
  await expect(toast).toContainText("No synthesis netlist yet", { timeout: 30_000 });
  // A dock divider crosses the popup, and every point of the popup is still the popup's own.
  const covered = await toast.evaluate((box: HTMLElement) => {
    const at = box.getBoundingClientRect();
    const crossing = [...document.querySelectorAll<HTMLElement>(".dv-sash")].filter(sash => {
      const line = sash.getBoundingClientRect();
      return line.left < at.right && line.right > at.left && line.top < at.bottom && line.bottom > at.top;
    });
    return crossing.map(sash => {
      const line = sash.getBoundingClientRect();
      const x = (Math.max(line.left, at.left) + Math.min(line.right, at.right)) / 2;
      const y = (Math.max(line.top, at.top) + Math.min(line.bottom, at.bottom)) / 2;
      return box.contains(document.elementFromPoint(x, y));
    });
  });
  expect(covered.length, "a divider lies under the popup").toBeGreaterThan(0);
  expect(covered).not.toContain(false);
});

test("the top bar search never draws its shortcut outside its own box, whatever the main button says", async ({ page }) => {
  await createProject(page, "Layout topbar");
  const search = page.getByTestId("topbar-search");
  for (const label of ["Set up tools", "Review 1 finding", "Review 12 findings"]) {
    // The label the next step would give the button (ide/nextStep.ts), put there directly: only its width matters here.
    await page.getByTestId("primary-run").evaluate((button: HTMLElement, text: string) => {
      const node = [...button.querySelectorAll<HTMLElement>("*"), button].flatMap(item => [...item.childNodes]).find(item => item.nodeType === Node.TEXT_NODE && item.textContent!.trim());
      node!.textContent = text;
    }, label);
    for (const width of [1101, 1180, 1280, 1366, 1600]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await spilling(search, "svg, span, kbd"), `${label} at ${width}`).toEqual([]);
      // The icon is always there, in the middle of the button's height.
      const [button, icon] = [await search.boundingBox(), await search.locator("svg").boundingBox()];
      expect(Math.abs((button!.y + button!.height / 2) - (icon!.y + icon!.height / 2)), `${label} at ${width}`).toBeLessThanOrEqual(2);
    }
  }
  // With room, the shortcut is shown.
  await page.setViewportSize({ width: 1920, height: 900 });
  const shown = await search.evaluate((box: HTMLElement) => box.querySelector("kbd")!.getBoundingClientRect().top < box.getBoundingClientRect().bottom);
  expect(shown).toBe(true);
});

test("a finding's run name and time are whole beside Open evidence, and the redact box stays with its label", async ({ page }) => {
  test.setTimeout(120_000);
  const project = await createProject(page, "Layout findings with a long project name");
  execFileSync(python, [join(repo, "scripts", "make_pipeline_fixture.py"), project.descriptorPath, "timing-failure", "--id", "asic-layout000001"], { encoding: "utf-8" });
  await page.reload();
  await expect(page.locator(".tile-workspace .dv-tab").first()).toBeVisible({ timeout: 30_000 });
  await runCommand(page, "Go to Results");
  await runCommand(page, "Go to Problems & run history");
  const where = page.locator(".problems-dock .problem-where").filter({ hasText: "ASIC build" }).first();
  await expect(where).toBeVisible({ timeout: 30_000 });
  // The recorded fixture names its project "p": a run named after a real project is longer than the column.
  await where.evaluate((item: HTMLElement) => { item.textContent = "beta-demo-counter-with-a-longer-name · ASIC build · 24 Nov 11:27"; });
  for (const width of [1280, 1100]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(() => where.evaluate((item: HTMLElement) => {
      const column = item.closest(".problem-text")!.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(item);
      return Math.max(0, ...[...text.getClientRects()].map(line => line.right - column.right));
    }), { message: `${width}` }).toBeLessThanOrEqual(1);
  }

  await page.setViewportSize({ width: 1280, height: 800 });
  await openWorkflow(page, "Inspect", "Run review · violations & reports");
  const label = page.locator(".review-export-redact");
  await expect(label).toBeVisible({ timeout: 30_000 });
  const apart = await label.evaluate((item: HTMLElement) => {
    const box = item.querySelector("input")!.getBoundingClientRect();
    const text = document.createRange();
    text.selectNode([...item.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent!.trim())!);
    return { gap: text.getClientRects()[0]!.left - box.right, width: box.width, indent: box.left - item.getBoundingClientRect().left };
  });
  expect(apart.width).toBeLessThanOrEqual(24);
  expect(apart.indent).toBeLessThanOrEqual(8);
  expect(apart.gap).toBeLessThanOrEqual(16);
});

test("a picture that cannot load keeps the top of its message in view in a short viewer", async ({ page }) => {
  test.setTimeout(120_000);
  const project = await createProject(page, "Layout broken picture");
  const id = "asic-layout000002";
  execFileSync(python, [join(repo, "scripts", "make_pipeline_fixture.py"), project.descriptorPath, "passing", "--id", id], { encoding: "utf-8" });
  // A recorded picture that is not one.
  const run = join(project.root, ".wafersmith", "runs", id);
  const job = JSON.parse(readFileSync(join(run, "job.json"), "utf-8"));
  job.artifacts.push({ name: "broken-picture.png", path: `.wafersmith/runs/${id}/broken-picture.png`, mediaType: "image/png" });
  writeFileSync(join(run, "job.json"), JSON.stringify(job));
  writeFileSync(join(run, "broken-picture.png"), "not a picture");
  await page.reload();
  await expect(page.locator(".tile-workspace .dv-tab").first()).toBeVisible({ timeout: 30_000 });
  await runCommand(page, "Go to Problems & run history");
  await runCommand(page, "Go to Results");
  await page.getByLabel("Search results").fill("broken-picture");
  await page.locator(".result-library-list article button").first().click();
  const message = page.locator(".output-message");
  await expect(message).toContainText("broken-picture.png could not be shown", { timeout: 30_000 });
  // Shorter than the smallest window: it stands for a longer file path or a taller dock, which leave the message too little room.
  await page.setViewportSize({ width: 820, height: 480 });
  await expect.poll(() => message.evaluate((box: HTMLElement) => box.scrollHeight - box.clientHeight)).toBeGreaterThan(0);
  const above = await message.evaluate((box: HTMLElement) => box.getBoundingClientRect().top - box.firstElementChild!.getBoundingClientRect().top);
  expect(above).toBeLessThanOrEqual(0);
});

test("in the desktop window the course's Copy link buttons look like the other mission buttons", async ({ page }) => {
  await createProject(page, "Layout copy link");
  // What ide/desktop.ts goes by. The shell of this test opens no browser, so the address is shown with its button once a link was pressed.
  await page.addInitScript(() => Object.assign(window, { __TAURI_INTERNALS__: { invoke: () => Promise.reject(new Error("no shell")), transformCallback: () => 0 } }));
  await page.reload();
  await expect(page.locator(".tile-workspace .dv-tab").first()).toBeVisible({ timeout: 30_000 });
  await runCommand(page, "Learn the IDE");
  const colours = (button: Locator) => button.evaluate(item => { const style = getComputedStyle(item); return [style.color, style.backgroundColor, style.borderTopColor, style.borderTopStyle]; });
  await page.locator(".learn-mission nav a").first().click();
  const copy = page.getByRole("button", { name: /^Copy link:/ }).first();
  await expect(copy).toBeVisible({ timeout: 30_000 });
  expect(await colours(copy)).toEqual(await colours(page.locator(".learn-stations button:not([aria-current])").first()));
  // A long address wraps inside the mission at the smallest window.
  await page.setViewportSize({ width: 820, height: 600 });
  await page.locator(".learn-stations button").filter({ hasText: "What is ready on this PC" }).click();
  const mission = page.locator(".learn-mission");
  await mission.locator("nav a").filter({ hasText: /Yosys/i }).first().click();
  await expect(mission.locator("nav code").filter({ hasText: "yosyshq.readthedocs.io" })).toBeVisible();
  await expect.poll(() => spilling(mission, "nav code, nav button")).toEqual([]);
});

test("at the smallest window a build mismatch in the status bar is drawn beside the service chip, not over it", async ({ page }) => {
  await page.route("**/api/v1/health", async route => {
    const answer = await route.fetch();
    await route.fulfill({ json: { ...await answer.json(), revision: "0123abc-dirty" } });
  });
  await createProject(page, "Layout statusbar");
  await page.setViewportSize({ width: 820, height: 600 });
  const warning = page.locator(".status-mismatch");
  await expect(warning).toBeVisible({ timeout: 30_000 });
  // Each item's own text stays inside its box, and no two boxes share a column.
  await expect.poll(() => page.locator(".statusbar").evaluate((bar: HTMLElement) => {
    const items = [...bar.children].filter(item => item.getBoundingClientRect().width > 0) as HTMLElement[];
    const spills = items.filter(item => [...item.querySelectorAll<HTMLElement>("*"), item].some(part => {
      const box = part.getBoundingClientRect(), edge = item.getBoundingClientRect();
      return getComputedStyle(item).overflowX === "visible" && (box.right > edge.right + 1 || (part === item && item.scrollWidth > item.clientWidth + 1));
    })).map(item => item.textContent);
    const overlaps = items.slice(1).filter((item, index) => item.getBoundingClientRect().left < items[index]!.getBoundingClientRect().right - 1).map(item => item.textContent);
    return [...spills, ...overlaps];
  })).toEqual([]);
});
