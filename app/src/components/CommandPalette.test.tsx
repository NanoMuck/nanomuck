// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { REASON } from "../ide/commands";
import { CommandPalette, filterCommands, type IdeCommand } from "./CommandPalette";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | null = null;
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; document.body.innerHTML = ""; vi.useRealTimers(); });

const commands = (run = vi.fn()): IdeCommand[] => [
  { id: "file.save", group: "File", label: "Save file", enabled: false, reason: "No unsaved changes.", run },
  { id: "tools.chip", group: "Implement", label: "Chip & pads", keywords: ["pinout", "esd"], run },
];
async function mount(list: IdeCommand[], onClose = vi.fn()) {
  const host = document.createElement("div"); document.body.append(host);
  root = createRoot(host);
  await act(async () => { root!.render(<CommandPalette commands={list} onClose={onClose} />); });
  return onClose;
}
const rows = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];

describe("command palette rows", () => {
  it("tell a screen reader and a pointer why a command cannot run, and run nothing", async () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const onClose = await mount(commands(run));
    const save = rows().find((row) => row.textContent?.includes("Save file"))!;
    expect(save.getAttribute("aria-disabled")).toBe("true");
    expect(save.title).toBe("No unsaved changes.");
    expect(rows().find((row) => row.textContent?.includes("Chip & pads"))!.getAttribute("aria-disabled")).toBeNull();
    await act(async () => { save.click(); vi.runAllTimers(); });
    expect(run).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
  it("close the palette and run the command on choosing an enabled row", async () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const onClose = await mount(commands(run));
    await act(async () => { rows().find((row) => row.textContent?.includes("Chip & pads"))!.click(); vi.runAllTimers(); });
    expect(onClose).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledOnce();
  });
});

describe("keywords", () => {
  it("find a command by what it is for, below a match in its label", () => {
    const list = commands();
    expect(filterCommands(list, "pinout").map((command) => command.id)).toEqual(["tools.chip"]);
    expect(filterCommands(list, "chip").map((command) => command.id)[0]).toBe("tools.chip");
    expect(filterCommands(list, "zzz")).toEqual([]);
  });
});

describe("keyboard use of a long list (ux-5)", () => {
  const many = (count: number): IdeCommand[] => Array.from({ length: count }, (_, index) => ({ id: `c.${index}`, group: "Run", label: `Command ${index}.`, run: vi.fn() }));
  const key = (name: string) => act(async () => { document.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true })); });
  it("names the active row to a screen reader and scrolls it into view", async () => {
    const seen: string[] = [];
    const scroll = vi.fn(function (this: HTMLElement, _options?: unknown) { seen.push(this.textContent ?? ""); });
    Object.assign(HTMLElement.prototype, { scrollIntoView: scroll });
    try {
      await mount(many(80));
      const input = document.querySelector("input")!;
      expect(input.getAttribute("role")).toBe("combobox");
      expect(input.getAttribute("aria-controls")).toBe(document.querySelector('[role="listbox"]')!.id);
      expect(input.getAttribute("aria-activedescendant")).toBe(rows()[0]!.id);
      for (let step = 0; step < 30; step++) await key("ArrowDown");
      expect(rows()[30]!.id).toBeTruthy();
      expect(input.getAttribute("aria-activedescendant")).toBe(rows()[30]!.id);
      expect(rows()[30]!.getAttribute("aria-selected")).toBe("true");
      expect(seen.at(-1)).toContain("Command 30.");
      expect(scroll).toHaveBeenLastCalledWith({ block: "nearest" });
      await key("ArrowUp");
      expect(seen.at(-1)).toContain("Command 29.");
    } finally { delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView; }
  });
  it("says on the row itself why a command cannot run", async () => {
    await mount(commands());
    const save = rows().find(row => row.textContent?.includes("Save file"))!;
    expect(save.querySelector(".palette-reason")?.textContent).toBe("No unsaved changes.");
  });
});

const row = (label: string, more: Partial<IdeCommand> = {}): IdeCommand => ({ id: label, group: "Tools", label, run: vi.fn(), ...more });
const found = (list: IdeCommand[], query: string) => filterCommands(list, query).map(command => command.label);

describe("the order of the rows", () => {
  it("NAND lists the course first and not Updates", () => {
    const list = [row("Updates (check for updates, choose how NanoMuck updates)…"), row("Diagnostics and repair (what is wrong, what is safe to fix)…"),
      row("Go to Learn", { group: "View", keywords: ["nand", "course"] }), row("Learn: first gates from NAND (6 labs)…")];
    expect(found(list, "NAND")).toEqual(["Learn: first gates from NAND (6 labs)…", "Go to Learn"]);
  });
  it("delete finds Move to trash before a row with the letters d e l", () => {
    const list = [row("Dark theme, else light, else the system's", { group: "View" }), row("Move the open file to project trash", { group: "File", keywords: ["delete", "remove"] })];
    expect(found(list, "delete")).toEqual(["Move the open file to project trash"]);
    expect(found(list, "delete file")).toEqual(["Move the open file to project trash"]);
  });
  it("whole words of the title come before beginnings of words, and these before the other words of a command", () => {
    const list = [row("Pin table", { keywords: ["step"] }), row("Inspect run steps…"), row("Go to the lesson step"), row("Setup")];
    expect(found(list, "step")).toEqual(["Go to the lesson step", "Inspect run steps…", "Pin table"]);
    expect(found(list, "STEP lesson")).toEqual(["Go to the lesson step"]);
  });
  it("a row that can run stands before a grey one that fits as well, and a full title before both", () => {
    const list = [row("Build ASIC", { enabled: false }), row("Build experiments…"), row("Build", { group: "Stage", enabled: false })];
    expect(found(list, "build")).toEqual(["Build", "Build experiments…", "Build ASIC"]);
  });
  it("scattered letters count only when no word fits, and nothing typed keeps the order of the list", () => {
    const list = [row("Tiny Tapeout target"), row("New terminal"), row("Run lint")];
    expect(found(list, "lint")).toEqual(["Run lint"]);
    expect(found(list, "nwtrm")).toEqual(["New terminal"]);
    expect(found(list, "  ")).toEqual(["Tiny Tapeout target", "New terminal", "Run lint"]);
  });
});

describe("choosing a row", () => {
  const type = (text: string) => act(async () => {
    const input = document.querySelector("input")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const press = (name: string) => act(async () => { document.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true })); });
  // React makes mouseenter out of mouseover; a mousemove without movement is what the browser sends when the list moves under the pointer.
  const pointer = (kind: "mouseover" | "mousemove", target: HTMLElement, x = 0, y = 0) => act(async () => {
    target.dispatchEvent(Object.defineProperties(new MouseEvent(kind, { bubbles: true }), { movementX: { value: x }, movementY: { value: y } }));
  });
  const chosen = () => rows().filter(item => item.getAttribute("aria-selected") === "true").map(item => item.textContent);
  const status = () => document.querySelector('[role="status"]')?.textContent;

  it("a list that moves under a resting mouse keeps the chosen row", async () => {
    await mount([row("Dark theme"), row("Light theme"), row("Open xschem")]);
    await type("theme");
    await pointer("mouseover", rows()[1]!);
    await pointer("mousemove", rows()[1]!);
    expect(chosen()).toEqual(["ToolsDark theme"]);
    await pointer("mousemove", rows()[1]!, 0, 1);
    expect(chosen()).toEqual(["ToolsLight theme"]);
    await type("them");
    expect(chosen()).toEqual(["ToolsDark theme"]);
  });
  it("keeps the chosen command when rows change their order because a run ended", async () => {
    const list = (busy: boolean) => [row("Build ASIC", { enabled: !busy, reason: busy ? REASON.busy : undefined }), row("Build experiments…"), row("Build your first chip")];
    await mount(list(true));
    await type("build");
    await press("ArrowDown");
    expect(chosen()).toEqual(["ToolsBuild your first chip"]);
    await act(async () => { root!.render(<CommandPalette commands={list(false)} onClose={vi.fn()} />); });
    expect(rows()[0]!.textContent).toBe("ToolsBuild ASIC");
    expect(chosen()).toEqual(["ToolsBuild your first chip"]);
  });
  it("keeps the first row marked, which nobody chose, when a run ends and another row comes first", async () => {
    const list = (busy: boolean) => [row("Build ASIC", { enabled: !busy, reason: busy ? REASON.busy : undefined }), row("ASIC flow of this project")];
    await mount(list(true));
    await type("asic");
    expect(chosen()).toEqual(["ToolsASIC flow of this project"]);
    await act(async () => { root!.render(<CommandPalette commands={list(false)} onClose={vi.fn()} />); });
    expect(rows()[0]!.textContent).toBe("ToolsBuild ASIC");
    expect(chosen()).toEqual(["ToolsASIC flow of this project"]);
  });
  it("Enter on a grey row says why and stays open", async () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const onClose = await mount(commands(run));
    expect(status()).toBe("");
    await type("save");
    await press("Enter");
    await act(async () => { vi.runAllTimers(); });
    expect(status()).toBe("Cannot run now: No unsaved changes.");
    expect(run).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    await type("sav");
    expect(status()).toBe("");
  });
  it("a click on a grey row says why, and the keys still work", async () => {
    await mount(commands());
    await press("ArrowDown");
    await act(async () => { rows()[0]!.click(); });
    expect(status()).toBe("Cannot run now: No unsaved changes.");
    expect(chosen()[0]).toContain("Save file");
    expect(document.activeElement).toBe(document.querySelector("input"));
    expect([...document.querySelectorAll("button")].map(button => button.textContent)).not.toContain("Set up tools"); // it would not help here
    await press("ArrowDown");
    expect(status()).toBe("");
  });
  it("a missing simulator offers Set up tools", async () => {
    vi.useFakeTimers();
    const setUp = vi.fn();
    const onClose = await mount([row("Simulate RTL", { group: "Run", enabled: false, reason: REASON.tool }), row("Runtime setup…", { id: "tools.runtime", run: setUp })]);
    await press("Enter");
    expect(status()).toBe(`Cannot run now: ${REASON.tool}`);
    const button = [...document.querySelectorAll("button")].find(item => item.textContent === "Set up tools")!;
    await act(async () => { button.click(); vi.runAllTimers(); });
    expect(onClose).toHaveBeenCalledOnce();
    expect(setUp).toHaveBeenCalledOnce();
  });
  it("a missing chip build offers its settings, and only where that is what is missing", async () => {
    vi.useFakeTimers();
    const setUp = vi.fn(), offered = () => [...document.querySelectorAll("button")].find(item => item.textContent === "Set up the chip build");
    const onClose = await mount([row("Build ASIC", { enabled: false, reason: REASON.asic }), row("Digital ASIC build", { id: "project.chip-build", run: setUp }), row("Zoom", { enabled: false, reason: REASON.output })]);
    await press("Enter");
    expect(status()).toBe(`Cannot run now: ${REASON.asic}`);
    await act(async () => { offered()!.click(); vi.runAllTimers(); });
    expect([onClose.mock.calls.length, setUp.mock.calls.length]).toEqual([1, 1]);
    await press("ArrowDown"); await press("ArrowDown"); await press("Enter");
    expect(status()).toBe(`Cannot run now: ${REASON.output}`); expect(offered()).toBeUndefined();
  });
  it("a sentence stands once", async () => {
    await mount([row("Split current output", { enabled: false, description: REASON.output, reason: REASON.output }), row("Build", { enabled: false, description: "Makes the chip.", reason: "Busy." })]);
    expect(rows()[0]!.textContent!.split(REASON.output)).toHaveLength(2);
    expect(rows()[1]!.textContent).toBe("ToolsBuildMakes the chip.Busy.");
  });
  it("has a colour of its own for the chosen row, with a bar, also where the system sets the colours", async () => {
    // Vitest gives an empty text for a style sheet, so it is read from the disk.
    // @ts-ignore no types of Node in the window's program
    const { readFileSync } = await import("node:fs");
    const read = (file: string) => (readFileSync(`src/${file}`, "utf8") as string).replace(/\/\*[\s\S]*?\*\//g, "");
    const own = read("components/command-palette.css");
    const active = /\.command-palette ul li\.active \{([^}]*)\}/.exec(own)?.[1];
    expect(read("ui/ui.css")).toMatch(/\.ui-modal \{[^}]*background: var\(--panel-3\)/); // what the row lies on
    expect(active).toContain("background: color-mix(in srgb, var(--accent) 22%, var(--panel-3))");
    expect(active).toContain("inset 3px 0 0 var(--accent)");
    expect(own).toMatch(/@media \(forced-colors: active\) \{\s*\.command-palette ul li\.active \{ outline: 2px solid Highlight/);
  });
});
