import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { runCommand } from "./support";
import { createProject, reopen } from "./wave-support";

// One file, two windows (or a window and another program): the second save asks before it takes away what the first one wrote.
const editor = (page: Page) => page.locator('[data-workspace-panel="design"] .monaco-editor').first();
const text = (page: Page) => editor(page).locator(".view-lines");
const unsaved = (page: Page) => page.locator(".dv-tab").filter({ hasText: "•" });

async function edit(page: Page, file: string, typed: string) {
  await page.locator(`[data-workspace-panel="explorer"] .tree-row[title="${file}"]`).click();
  await expect(text(page)).toContainText("head", { timeout: 30_000 });
  await atTop(page);
  if (typed) await page.keyboard.type(typed, { delay: 20 });
}
async function atTop(page: Page) {
  await expect(async () => { await text(page).click(); await expect(editor(page).locator(":focus")).toHaveCount(1, { timeout: 500 }); }).toPass({ timeout: 15_000 });
  await page.keyboard.press("Control+Home");
}

test("a file saved in another window is shown here when the window is used again, and is never overwritten unasked", async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const project = await createProject(page, "Two Windows");
  const file = join(project.root, "a.sv");
  const disk = () => readFileSync(file, "utf8");
  writeFileSync(file, "// head\r\n"); // as an editor of Windows writes it
  await reopen(page, project);
  await edit(page, "a.sv", "");

  const other = await context.newPage();
  await other.setViewportSize({ width: 1440, height: 900 });
  await other.goto("/");
  await edit(other, "a.sv", "// an hour of work in window 2\n");
  await other.keyboard.press("Control+s");
  await expect(unsaved(other)).toHaveCount(0);
  expect(disk()).toContain("// an hour of work in window 2");

  // Nothing unsaved here: the window shows the newer text when the person comes back to it.
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(text(page)).toContainText("an hour of work in window 2");
  await expect(unsaved(page)).toHaveCount(0);
  await atTop(other);
  await other.keyboard.type("// a second hour\n", { delay: 20 });
  await expect(unsaved(other)).toHaveCount(1);
  await atTop(page);
  await page.keyboard.type("// window 1\n", { delay: 20 });
  await page.keyboard.press("Control+s");
  await expect(unsaved(page)).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(disk()).toContain("// window 1");
  expect(disk()).toContain("// an hour of work in window 2");

  // Window 2 held text of its own all the time: it does not know of window 1's line.
  await other.bringToFront();
  await other.keyboard.press("Control+s");
  const question = other.getByRole("dialog", { name: "The file was changed elsewhere" });
  await expect(question).toContainText("a.sv was changed by another program or window");
  expect(disk()).toContain("// window 1");
  for (const [width, height] of [[820, 600], [1100, 720], [1440, 900]] as const) {
    await other.setViewportSize({ width, height });
    for (const name of ["Cancel", "Load the file", "Keep my text"]) await expect(question.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
  }
  await question.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(disk()).toContain("// window 1");
  await expect(text(other)).toContainText("a second hour");
  await atTop(page);
  await page.keyboard.type("x", { delay: 20 });
  await other.keyboard.press("Control+s");
  await question.getByRole("button", { name: "Keep my text" }).click();
  await expect(unsaved(other)).toHaveCount(0);
  expect(disk()).toContain("// a second hour");
  expect(disk()).not.toContain("// window 1");

  await page.bringToFront();
  await page.keyboard.press("Control+s");
  await page.getByRole("dialog").getByRole("button", { name: "Load the file" }).click();
  await expect(text(page)).toContainText("a second hour");
  await expect(unsaved(page)).toHaveCount(0);
  expect(disk()).toContain("// a second hour");
});

test("the cursor stays on its line when the open file is read again, and when the person loads the file", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const project = await createProject(page, "Cursor Stays");
  const file = join(project.root, "a.sv");
  const lines = (first: string) => [first, ...Array.from({ length: 18 }, (_, index) => `// line ${index + 2}`)].join("\n") + "\n";
  const second = () => readFileSync(file, "utf8").split("\n")[1];
  const line = editor(page).locator(".line-numbers.active-line-number");
  writeFileSync(file, lines("// head"));
  await reopen(page, project);
  await edit(page, "a.sv", "");

  // The person goes to line 2 while the file is still being read.
  writeFileSync(file, lines("// head, written by Git"));
  let read = () => {};
  const asked = new Promise<void>(resolve => {
    void page.route("**/api/v1/projects/file?**", async route => { const go = new Promise<void>(done => { read = done; }); resolve(); await go; await route.continue(); }, { times: 1 });
  });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await asked;
  await page.keyboard.press("ArrowDown");
  await expect(line).toHaveText("2");
  read();
  await expect(text(page)).toContainText("written by Git");
  await expect(line).toHaveText("2");
  await page.keyboard.type("// my note ", { delay: 20 });
  await page.keyboard.press("Control+s");
  await expect(unsaved(page)).toHaveCount(0);
  expect(second()).toBe("// my note // line 2");

  writeFileSync(file, lines("// head, a later one"));
  await page.keyboard.type("dropped ", { delay: 20 });
  await page.keyboard.press("Control+s");
  await page.getByRole("dialog").getByRole("button", { name: "Load the file" }).click();
  await expect(text(page)).toContainText("a later one");
  await expect(line).toHaveText("2");
});

test("the Tiny Tapeout form shows a project file that was changed outside, and the next save counts", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const project = await createProject(page, "Tile", "ttihp-counter");
  const disk = () => JSON.parse(readFileSync(project.descriptorPath, "utf8")) as { description: string; target: { info: Record<string, string> } };
  const outside = (change: (descriptor: ReturnType<typeof disk>) => void) => { const now = disk(); change(now); writeFileSync(project.descriptorPath, `${JSON.stringify(now, null, 2)}\n`); };
  await runCommand(page, "Tiny Tapeout", "Tools");
  const form = page.getByRole("dialog", { name: "Tiny Tapeout target" });
  const author = form.getByLabel("Author"), save = form.getByRole("button", { name: "Save details" });

  // Something this form does not show: what was typed stays, and the second try writes it.
  outside(now => { now.description = "changed by Git"; });
  await author.fill("Ada");
  await save.click();
  await expect(form).toContainText("your change was not saved");
  expect(disk().target.info.author).toBe("");
  await expect(author).toHaveValue("Ada");
  await save.click();
  await expect.poll(disk).toMatchObject({ description: "changed by Git", target: { info: { author: "Ada" } } });

  // Something it shows: the form shows what is in the file now, and does not write the older value over it.
  outside(now => { now.target.info.title = "A title from Git"; });
  await expect(async () => { await author.fill("Grace"); await save.click({ timeout: 1000 }); }).toPass(); // the form is read once more after a save
  await expect(form).toContainText("your change was not saved");
  await expect(form.getByLabel("Title")).toHaveValue("A title from Git");
  await author.fill("Grace");
  await save.click();
  await expect.poll(() => disk().target.info).toMatchObject({ title: "A title from Git", author: "Grace" });
});
