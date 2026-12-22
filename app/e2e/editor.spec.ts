// The source editor in real Chromium with real Monaco (the unit tests put a textarea in its place): fast input, what the editor
// shows after unsaved text was discarded, and the questions Monaco asks by itself. No tool runs.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { runCommand } from "./support";
import { createProject, reopen, type Project } from "./wave-support";

const editor = (page: Page) => page.locator('[data-workspace-panel="design"] .monaco-editor').first();
const unsaved = (page: Page) => page.locator(".dv-tab").filter({ hasText: "•" });
const question = (page: Page) => page.getByRole("dialog", { name: "Unsaved changes" });
const disk = (project: Project, file: string) => readFileSync(join(project.root, file), "utf8").replace(/\r\n/g, "\n");

/** The lines the editor shows, top to bottom. The files here are short, so that is all of the text. */
const shown = (page: Page) => editor(page).evaluate(root => [...root.querySelectorAll<HTMLElement>(".view-lines .view-line")]
  .sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top)).map(line => (line.textContent ?? "").replace(/\u00a0/g, " ")));
const shows = (page: Page, lines: string[]) => expect.poll(() => shown(page), { timeout: 15_000 }).toEqual(lines);

/** A project with the given files, opened in a window whose `window.confirm` is the desktop plugin's: a promise, nothing asked yet. */
async function projectWith(page: Page, name: string, files: Record<string, string>): Promise<Project> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    const asked: string[] = [];
    Object.assign(window, { sbAsked: asked, confirm: (message: string) => { asked.push(message); return new Promise<boolean>(() => undefined); } });
  });
  const project = await createProject(page, name);
  for (const [file, text] of Object.entries(files)) writeFileSync(join(project.root, file), text);
  await reopen(page, project);
  await expect(page.locator(".tile-workspace .dv-tab").first()).toBeVisible({ timeout: 30_000 });
  return project;
}
const open = (page: Page, file: string) => page.locator(`[data-workspace-panel="explorer"] .tree-row[title="${file}"]`).click();
/** The file is the one on screen. Its text does not tell: two files can hold the same, and until the service has answered the old one stays. A tab carries the name without its folder. */
const onScreen = (page: Page, file: string) => expect(page.locator(".dv-tab").filter({ hasText: file.split("/").at(-1)! })).toHaveCount(1, { timeout: 15_000 });
/** Opens a file and puts the cursor at its start, once the editor shows it. */
async function edit(page: Page, file: string, first: string) {
  await open(page, file);
  await onScreen(page, file);
  await expect.poll(async () => (await shown(page))[0], { timeout: 30_000 }).toBe(first);
  await expect(async () => {
    await editor(page).locator(".view-lines").click();
    await expect(editor(page).locator(":focus")).toHaveCount(1, { timeout: 500 });
  }).toPass({ timeout: 15_000 });
  await page.keyboard.press("Control+Home");
}
async function discardAndOpen(page: Page, file: string) {
  await open(page, file);
  await question(page).getByRole("button", { name: "Discard changes" }).click();
  await expect(question(page)).toBeHidden();
  await onScreen(page, file);
}
async function save(page: Page) {
  await page.keyboard.press("Control+s");
  await expect(unsaved(page)).toHaveCount(0);
}
/** A slow processor: the app renders later than the next key arrives. */
async function slowDown(page: Page) {
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  return { session, restore: () => session.send("Emulation.setCPUThrottlingRate", { rate: 1 }) };
}
async function undoUntil(page: Page, lines: string[]) {
  for (let step = 0; step < 400 && JSON.stringify(await shown(page)) !== JSON.stringify(lines); step++) await page.keyboard.press("Control+z");
  await shows(page, lines);
}

const START = ["// head", "", "// tail", ""];

test("fast typing keeps every character and the cursor, saves what is shown and can be undone", async ({ page }) => {
  const project = await projectWith(page, "E2E Editor Typing", { "fast.sv": START.join("\n") });
  await edit(page, "fast.sv", "// head");
  await page.keyboard.press("ArrowDown");
  const processor = await slowDown(page);
  const typed: string[] = [];
  for (const delay of [0, 5, 15, 30]) {
    const line = `wire w${delay}_abcdefghij_klmnopqrst = uvwxyz;`;
    typed.push(line);
    await page.keyboard.type(line, { delay });
    await page.keyboard.press("Enter");
  }
  await page.keyboard.type("here", { delay: 5 }); // wherever the cursor now is
  await processor.restore();
  const wanted = ["// head", ...typed, "here", "// tail", ""];
  await shows(page, wanted);
  await save(page);
  expect(disk(project, "fast.sv")).toBe(wanted.join("\n"));
  await undoUntil(page, START);
});

test("composed input, paste and several cursors keep their text at speed", async ({ page, context, baseURL }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseURL! });
  const project = await projectWith(page, "E2E Editor Input", { "input.sv": "// a\n// b\n// c\n" });
  await edit(page, "input.sv", "// a");
  await page.keyboard.press("End");
  const { session, restore } = await slowDown(page);
  await page.keyboard.type(" ");
  for (const word of [["n", "ni", "nih", "niha", "nihao"], ["s", "sh", "shi", "shij", "shijie"]]) {
    for (const text of word) await session.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
    await session.send("Input.insertText", { text: word[0] === "n" ? "\u4f60\u597d" : "\u4e16\u754c" });
  }
  await page.evaluate(() => navigator.clipboard.writeText("_pasted"));
  // Monaco pastes asynchronously: a key sent in the same instant as Ctrl+V cancels the paste, so one waits as a hand does.
  const paste = async () => { await page.waitForTimeout(100); await page.keyboard.press("Control+v"); await page.waitForTimeout(100); };
  await paste();
  await page.keyboard.type("_ab", { delay: 5 });
  await paste();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
  await page.keyboard.press("Control+Alt+ArrowDown"); // a second cursor on the line below
  await page.keyboard.type(" both_lines", { delay: 5 });
  await restore();
  const wanted = ["// a \u4f60\u597d\u4e16\u754c_pasted_ab_pasted", "// b both_lines", "// c both_lines", ""];
  await shows(page, wanted);
  await save(page);
  expect(disk(project, "input.sv")).toBe(wanted.join("\n"));
});

for (const view of [{ file: "cell.mag", text: "magic\ntech scmos\n<< end >>\n" }, { file: "amp.sch", text: "v {xschem version=3.4.4 file_version=1.2}\nG {}\n" }]) {
  test(`the source view of ${view.file} takes fast typing`, async ({ page }) => {
    const project = await projectWith(page, `E2E Editor ${view.file.split(".")[1]}`, { [view.file]: view.text });
    await open(page, view.file);
    await page.locator('[data-workspace-panel="design"]').getByRole("button", { name: "Source", exact: true }).click();
    await expect.poll(async () => (await shown(page))[0], { timeout: 30_000 }).toBe(view.text.split("\n")[0]);
    await editor(page).locator(".view-lines").click();
    await page.keyboard.press("Control+End");
    const processor = await slowDown(page);
    for (const delay of [5, 15]) await page.keyboard.type(`# typed_at_${delay}_abcdefghijklmnop `, { delay });
    await processor.restore();
    const wanted = `${view.text}# typed_at_5_abcdefghijklmnop # typed_at_15_abcdefghijklmnop `;
    await shows(page, wanted.split("\n"));
    await save(page);
    expect(disk(project, view.file)).toBe(wanted);
  });
}

test("a discarded text is not shown again, also between two files of the same text", async ({ page }) => {
  // A picture takes the editor's place; the editor is then made anew.
  await projectWith(page, "E2E Editor Discard", { "a.sv": "", "b.sv": "", "dot.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>' });
  await edit(page, "a.sv", "");
  await page.keyboard.type("junk", { delay: 40 });
  await discardAndOpen(page, "b.sv");
  await shows(page, [""]);
  await open(page, "a.sv");
  await onScreen(page, "a.sv");
  await shows(page, [""]);
  await expect(unsaved(page)).toHaveCount(0);

  await edit(page, "a.sv", "");
  await page.keyboard.type("lost", { delay: 40 });
  await discardAndOpen(page, "b.sv");
  await open(page, "dot.svg");
  await expect(page.locator('[data-workspace-panel="design"] .monaco-editor')).toHaveCount(0);
  await open(page, "a.sv");
  await onScreen(page, "a.sv");
  await shows(page, [""]);
  await expect(unsaved(page)).toHaveCount(0);
});

test("Undo brings no discarded text back, after another file or after the project is opened again", async ({ page }) => {
  const project = await projectWith(page, "E2E Editor Undo", { "a.sv": "// a\n", "b.sv": "// b\n" });
  await edit(page, "a.sv", "// a");
  await page.keyboard.type("gone ", { delay: 40 });
  await discardAndOpen(page, "b.sv");
  await edit(page, "a.sv", "// a");
  await page.keyboard.press("Control+z");
  await shows(page, ["// a", ""]);
  await expect(unsaved(page)).toHaveCount(0);

  // The project's first source is the file on screen after the project is opened again.
  const source = "src/counter.sv";
  const first = disk(project, source).split("\n")[0]!;
  await edit(page, source, first);
  await page.keyboard.type("// again ", { delay: 40 });
  await page.evaluate(path => { Object.assign(window, { pywebview: { api: { select_path: async () => path } } }); }, project.descriptorPath);
  await runCommand(page, "Open project", "File");
  await question(page).getByRole("button", { name: "Discard changes" }).click();
  await expect.poll(async () => (await shown(page))[0], { timeout: 30_000 }).toBe(first);
  await expect(unsaved(page)).toHaveCount(0);
  await edit(page, source, first);
  await page.keyboard.press("Control+z");
  await expect.poll(async () => (await shown(page))[0]).toBe(first);
  await expect(unsaved(page)).toHaveCount(0);
});

test("Monaco asks nothing about unusual line terminators and leaves them in the text", async ({ page }) => {
  const text = "// one\u2028two\u2029three\n";
  const project = await projectWith(page, "E2E Editor Terminators", { "odd.sv": text, "odd.mag": text });
  const asked = () => page.evaluate(() => (window as unknown as { sbAsked: string[] }).sbAsked);
  await open(page, "odd.sv"); // Monaco draws the two characters as a mark of its own
  await expect.poll(async () => (await shown(page))[0], { timeout: 30_000 }).toContain("three");
  await page.waitForTimeout(1_500); // the question comes by itself
  expect(await asked()).toEqual([]);
  await expect(unsaved(page)).toHaveCount(0);
  await editor(page).locator(".view-lines").click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("x");
  await save(page);
  expect(disk(project, "odd.sv")).toBe(`x${text}`);

  await open(page, "odd.mag");
  await page.locator('[data-workspace-panel="design"]').getByRole("button", { name: "Source", exact: true }).click();
  await expect.poll(async () => (await shown(page))[0], { timeout: 30_000 }).toContain("// one");
  await page.waitForTimeout(1_500);
  expect(await asked()).toEqual([]);
  await expect(unsaved(page)).toHaveCount(0);
});

test("text typed at speed is what Cancel keeps and Save writes, and the question stays in the app", async ({ page }) => {
  const project = await projectWith(page, "E2E Editor Guard", { "a.sv": "// a\n", "b.sv": "// b\n" });
  await edit(page, "a.sv", "// a");
  const processor = await slowDown(page);
  await page.keyboard.type("typed_quickly_abcdefghijklmnopqrstuvwxyz ", { delay: 5 });
  await open(page, "b.sv"); // at once
  await processor.restore();
  const wanted = ["typed_quickly_abcdefghijklmnopqrstuvwxyz // a", ""];
  await question(page).getByRole("button", { name: "Cancel" }).click();
  await shows(page, wanted);
  await expect(unsaved(page)).toHaveCount(1);
  expect(disk(project, "a.sv")).toBe("// a\n");
  await open(page, "b.sv");
  await question(page).getByRole("button", { name: "Save" }).click();
  await shows(page, ["// b", ""]);
  expect(disk(project, "a.sv")).toBe(wanted.join("\n"));
  expect(await page.evaluate(() => (window as unknown as { sbAsked: string[] }).sbAsked)).toEqual([]);
});

test("the editor follows what comes from outside it: the file on disk, the Markdown preview and the layout drawing", async ({ page }) => {
  const project = await projectWith(page, "E2E Editor Outside", { "a.sv": "// a\n", "b.sv": "// b\n", "notes.md": "# Notes\n", "cell.mag": "magic\ntech scmos\n<< end >>\n" });
  await edit(page, "a.sv", "// a");
  // Changed on disk, then opened again: the same file, and later a file the editor showed before.
  writeFileSync(join(project.root, "a.sv"), "// a2\n");
  await open(page, "a.sv");
  await shows(page, ["// a2", ""]);
  await open(page, "b.sv");
  await shows(page, ["// b", ""]);
  writeFileSync(join(project.root, "a.sv"), "// a3\n");
  await open(page, "a.sv");
  await shows(page, ["// a3", ""]);
  await expect(unsaved(page)).toHaveCount(0);

  // The preview takes the editor away and gives it back with the unsaved text.
  const design = page.locator('[data-workspace-panel="design"]');
  await open(page, "notes.md");
  await page.getByRole("button", { name: "Edit Markdown" }).click();
  await expect.poll(async () => (await shown(page))[0], { timeout: 30_000 }).toBe("# Notes");
  await editor(page).locator(".view-lines").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("more", { delay: 20 });
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(design.getByText("more", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Edit Markdown" }).click();
  await shows(page, ["# Notes", "more"]);
  await save(page);

  // The drawing writes the same text the source view shows.
  await open(page, "cell.mag");
  await design.getByRole("button", { name: "Rectangle" }).click();
  const canvas = design.locator("svg.layout-edit-canvas");
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 4 });
  await page.mouse.up();
  await expect(unsaved(page)).toHaveCount(1);
  await design.getByRole("button", { name: "Source", exact: true }).click();
  await expect(editor(page).locator(".view-lines")).toContainText("rect ");
});

test("typing a waveform header into a .csv keeps the window and the editor; the waveform view comes with Save", async ({ page }) => {
  const project = await projectWith(page, "E2E Editor Csv", { "data.csv": "\n0,0\n0.001,1\n" });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await edit(page, "data.csv", "");
  await page.keyboard.type("time,v", { delay: 60 }); // letters before the comma: Monaco then has work of its own on the keystroke
  await shows(page, ["time,v", "0,0", "0.001,1", ""]);
  await expect(unsaved(page)).toHaveCount(1);
  expect(errors).toEqual([]);
  await save(page);
  expect(disk(project, "data.csv")).toBe("time,v\n0,0\n0.001,1\n");
  await expect(page.locator('[data-workspace-panel="design"] .wave-doc')).toBeVisible({ timeout: 30_000 });
  expect(errors).toEqual([]);
});

for (const left of ["saved", "discarded"]) {
  test(`Undo in the source view of a .mag file brings nothing of another one, left ${left}`, async ({ page }) => {
    const x = "magic\ntech scmos\n# x\n<< end >>\n", y = "magic\ntech scmos\n# y\n<< end >>\n";
    const project = await projectWith(page, `E2E Editor Mag ${left}`, { "x.mag": x, "y.mag": y });
    await open(page, "x.mag");
    await page.locator('[data-workspace-panel="design"]').getByRole("button", { name: "Source", exact: true }).click();
    await shows(page, x.split("\n"));
    if (left === "saved") await open(page, "y.mag"); // the source view stays
    else {
      await editor(page).locator(".view-lines").click();
      await page.keyboard.press("Control+Home");
      await page.keyboard.type("# unsaved ", { delay: 40 });
      await discardAndOpen(page, "y.mag");
    }
    await shows(page, y.split("\n"));
    await editor(page).locator(".view-lines").click();
    for (let step = 0; step < 3; step++) await page.keyboard.press("Control+z");
    await page.waitForTimeout(300);
    await shows(page, y.split("\n"));
    await expect(unsaved(page)).toHaveCount(0);
    expect(disk(project, "y.mag")).toBe(y);
    await open(page, "x.mag");
    await shows(page, x.split("\n"));
  });
}

test("the keys of the text: Alt+M enlarges it and the typing goes on, Ctrl+M shows that Tab leaves it, F1 opens the search of the window", async ({ page }) => {
  await projectWith(page, "editor-keys", { "notes.txt": "one\n" });
  await edit(page, "notes.txt", "one");
  const workspace = page.locator(".tile-workspace"), sign = page.locator(".statusbar [role=status].status-tab");
  await page.keyboard.press("Alt+m");
  await expect(workspace).toHaveClass(/tile-expanded/);
  await page.keyboard.type("x", { delay: 60 });
  await shows(page, ["xone", ""]);
  await page.keyboard.press("Escape");
  await expect(workspace).not.toHaveClass(/tile-expanded/);

  await page.keyboard.press("Control+m");
  await expect(sign).toHaveText("Tab leaves the text (Ctrl+M)");
  await expect(workspace).not.toHaveClass(/tile-expanded/);
  await page.keyboard.press("Tab");
  await expect.poll(() => editor(page).evaluate(root => root.contains(document.activeElement))).toBe(false);
  await shows(page, ["xone", ""]);
  await editor(page).locator(".view-lines").click();
  await page.keyboard.press("Control+m");
  await expect(sign).not.toContainText("Ctrl+M");

  await page.keyboard.press("F1");
  await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
  await expect(page.locator(".quick-input-widget:visible")).toHaveCount(0);
});

// Monaco decodes a path it parses: `a%41.txt` was the same model as `aA.txt`. Both names can be made in the app.
for (const [first, second] of [["aA.txt", "a%41.txt"], ["a b.txt", "a%20b.txt"]]) {
  for (const left of ["saved", "discarded"]) {
    test(`Undo in ${second} brings nothing of ${first}, left ${left}`, async ({ page }) => {
      const project = await projectWith(page, `E2E Editor Twin ${first.length}${left}`, { [first]: "FIRST\n", [second]: "SECOND\n" });
      await edit(page, first, "FIRST");
      if (left === "discarded") {
        await page.keyboard.type("kkk ", { delay: 40 });
        await discardAndOpen(page, second);
      } else await open(page, second);
      await shows(page, ["SECOND", ""]);
      await editor(page).locator(".view-lines").click();
      for (let step = 0; step < 3; step++) await page.keyboard.press("Control+z");
      await page.waitForTimeout(300);
      await shows(page, ["SECOND", ""]);
      await expect(unsaved(page)).toHaveCount(0);
      await page.keyboard.press("Control+s");
      await page.waitForTimeout(500);
      expect(disk(project, second)).toBe("SECOND\n");
      expect(disk(project, first)).toBe("FIRST\n");
      await open(page, first);
      await shows(page, ["FIRST", ""]);
    });
  }
}

/** Peek Definition (Alt+F12) on the module the counter's testbench uses, and the text it then shows. */
async function peekCounter(page: Page) {
  await edit(page, "tb/counter_tb.sv", "`timescale 1ns/1ps");
  const peek = page.locator(".monaco-editor .peekview-widget");
  await expect(async () => {
    await editor(page).locator(".view-line").filter({ hasText: /counter.dut/ }).first().click();
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Alt+F12");
    await expect(peek).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 }); // the module index is read after the project opens
  await page.waitForTimeout(800);
  return (await peek.innerText()).replace(/\u00a0/g, " ");
}

test("Peek Definition shows the saved file after its changes were discarded, and Undo has nothing of them", async ({ page }) => {
  const project = await projectWith(page, "E2E Editor Peek", {});
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const first = disk(project, "src/counter.sv").split("\n")[0]!;
  await edit(page, "src/counter.sv", first);
  await page.keyboard.type("// DISCARDED ", { delay: 40 });
  await discardAndOpen(page, "tb/counter_tb.sv");
  const peeked = await peekCounter(page);
  expect(peeked).not.toContain("DISCARDED");
  expect(peeked).toContain("module counter");
  expect(errors).toEqual([]);
  await page.keyboard.press("Escape");
  await edit(page, "src/counter.sv", first);
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(300);
  await expect.poll(async () => (await shown(page))[0]).toBe(first);
  await expect(unsaved(page)).toHaveCount(0);
});

test("a file that was saved keeps its Undo and its Peek text across another file", async ({ page }) => {
  const project = await projectWith(page, "E2E Editor Kept", {});
  const first = disk(project, "src/counter.sv").split("\n")[0]!;
  await edit(page, "src/counter.sv", first);
  await page.keyboard.type("// SAVED ", { delay: 40 });
  await save(page);
  expect(await peekCounter(page)).toContain("SAVED");
  await page.keyboard.press("Escape");
  await edit(page, "src/counter.sv", `// SAVED ${first}`);
  await undoUntil(page, await shown(page).then(lines => [first, ...lines.slice(1)]));
});
