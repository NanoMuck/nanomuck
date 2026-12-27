// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { projectMenu, type CommandState } from "../ide/commands";
import { stageMarks, type StageEvidence } from "../ide/stages";
import { menuEntries } from "./appMenuEntries";
import { TopBar, type TopBarProps } from "./TopBar";
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const undo of cleanup.reverse()) await undo(); cleanup = []; });
async function mount(node: ReactNode) {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(node));
  cleanup.push(async () => { await act(async () => root.unmount()); host.remove(); });
  return host;
}
const click = (element: Element | null | undefined) => act(async () => { (element as HTMLElement).click(); });

const evidence = (patch: Partial<StageEvidence> = {}): StageEvidence => ({ runs: [], findings: 0, hasBench: true, hasAsic: true, ...patch });
const props = (patch: Partial<TopBarProps> = {}): TopBarProps => ({
  project: { name: "Counter", dirty: false }, menu: [], projectMenu: [], stage: "write", marks: stageMarks(evidence()), stageReason: true, onStage: vi.fn(),
  primary: { label: "Run simulation", reason: true, onRun: vi.fn(), menu: [] }, onSearch: vi.fn(), onSettings: vi.fn(), ...patch,
});
const byName = (host: Element, name: string) => [...host.querySelectorAll("button")].find(button => button.getAttribute("aria-label") === name || button.textContent?.trim() === name);

it("is the banner of the window, with one navigation named Stages that holds the four stages in order", async () => {
  const host = await mount(<TopBar {...props()} />);
  expect(host.querySelector("header")).not.toBeNull();
  const nav = host.querySelector('nav[aria-label="Stages"]')!;
  expect([...nav.querySelectorAll("button")].map(button => button.getAttribute("aria-label"))).toEqual(["Write", "Simulate, not run", "Build, not run", "Review"]);
  expect([...nav.querySelectorAll("button")].map(button => button.getAttribute("aria-keyshortcuts"))).toEqual(["Alt+1", "Alt+2", "Alt+3", "Alt+4"]);
});

it("the checks of the installed program find a name only when the project is open", async () => {
  // @ts-ignore no types of Node in the window's program
  const { readFileSync } = await import("node:fs");
  const name = async (patch: Partial<TopBarProps>, query: string) => (await mount(<TopBar {...props(patch)} />)).querySelector(query)?.textContent ?? "";
  for (const script of ["gui", "evidence"]) {
    const asked = /async function openProjectName\(\) \{[\s\S]*?locator\('([^']+)'\)/.exec(readFileSync(`../scripts/smoke-installed-${script}.mjs`, "utf8"))![1]!;
    expect(await name({}, asked)).toBe("Counter");
    expect(await name({ project: null, opening: "Counter" }, asked)).toBe("");
    expect(await name({ project: null }, asked)).toBe("No project open");
  }
  // The browser tests wait for the name in the whole button.
  expect(await name({ project: null, opening: "Counter" }, '[data-testid="project-switcher"]')).toBe("");
  expect(await name({ project: null, opening: "Counter" }, '[data-testid="project-opening"]')).toBe("Opening Counter\u2026");
  expect(await name({ project: { name: "Opening doors", dirty: false } }, '[data-testid="project-switcher"]')).toBe("Opening doors");
});

it("marks the current stage with aria-current=step, and only that one", async () => {
  const host = await mount(<TopBar {...props({ stage: "build" })} />);
  const current = [...host.querySelectorAll("nav button")].filter(button => button.getAttribute("aria-current") === "step");
  expect(current.map(button => button.getAttribute("data-testid"))).toEqual(["stage-build"]);
});

it("shows each mark as an icon with a name, and leaves a stage without evidence without one", async () => {
  const marks = stageMarks(evidence({ runs: [{ id: "s1", kind: "simulation", status: "failed", createdAt: "2026-11-20T12:00:00Z" }] }));
  const host = await mount(<TopBar {...props({ marks })} />);
  const marked = (id: string) => [...host.querySelectorAll(`[data-testid="stage-${id}"] [role="img"]`)].map(mark => mark.getAttribute("aria-label"));
  expect(marked("simulate")).toEqual(["Failed"]);
  expect(marked("build")).toEqual(["Not run"]);
  expect(marked("write")).toEqual([]);
  expect(host.querySelector('[data-testid="stage-simulate"]')!.getAttribute("data-mark")).toBe("failed");
});

it("calls the stage that was chosen; a blocked stage says why and does nothing", async () => {
  const onStage = vi.fn();
  const host = await mount(<TopBar {...props({ onStage })} />);
  await click(host.querySelector('[data-testid="stage-review"]'));
  expect(onStage).toHaveBeenCalledWith("review");
  const blocked = vi.fn();
  const other = await mount(<TopBar {...props({ onStage: blocked, stageReason: "Open a file first." })} />);
  const button = other.querySelector('[data-testid="stage-build"]')!;
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(button.getAttribute("title")).toBe("Open a file first.");
  await click(button);
  expect(blocked).not.toHaveBeenCalled();
});

it("has no stages while no project is open, and says so in the project switcher", async () => {
  const host = await mount(<TopBar {...props({ project: null })} />);
  expect(host.querySelectorAll("nav button")).toHaveLength(0);
  expect(host.querySelector('[data-testid="project-switcher"]')!.textContent).toContain("No project open");
});

it("names the project in the switcher, with a dot and a spoken note while it has unsaved changes", async () => {
  const host = await mount(<TopBar {...props({ project: { name: "Counter", dirty: true } })} />);
  const switcher = host.querySelector('[data-testid="project-switcher"]')!;
  expect(switcher.textContent).toContain("Counter");
  expect(switcher.getAttribute("aria-label")).toBe("Project: Counter (unsaved changes)");
});

it("the primary button runs its command; when it cannot, it says why, stays focusable and does not run", async () => {
  const onRun = vi.fn();
  const host = await mount(<TopBar {...props({ primary: { label: "Run simulation", reason: true, onRun, menu: [] } })} />);
  const primary = host.querySelector('[data-testid="primary-run"]')!;
  expect(primary.textContent).toBe("Run simulation");
  await click(primary);
  expect(onRun).toHaveBeenCalledTimes(1);
  const blocked = vi.fn();
  const other = await mount(<TopBar {...props({ primary: { label: "Run simulation", reason: "Open a project first.", onRun: blocked, menu: [] } })} />);
  const disabled = other.querySelector('[data-testid="primary-run"]')!;
  expect(disabled.getAttribute("aria-disabled")).toBe("true");
  expect(other.textContent).toContain("Open a project first.");
  await click(disabled);
  expect(blocked).not.toHaveBeenCalled();
});

it("the chevron of the primary opens the menu of the other runs, each one a registry command", async () => {
  const run = vi.fn();
  const menu = menuEntries([{ kind: "item", id: "m1", command: "run.asic", label: "Build ASIC", reason: true }, { kind: "item", id: "m2", command: "run.steps", label: "Inspect ASIC run steps…", reason: "Build the ASIC first; there are no run steps yet." }], run);
  const host = await mount(<TopBar {...props({ primary: { label: "Run simulation", reason: true, onRun: vi.fn(), menu } })} />);
  await click(host.querySelector('[data-testid="primary-more"]'));
  const rows = [...document.querySelectorAll('[role="menuitem"]')];
  expect(rows.map(row => row.textContent)).toEqual(["Build ASIC", "Inspect ASIC run steps…"]);
  expect(rows[1]!.getAttribute("aria-disabled")).toBe("true");
  expect(rows[1]!.getAttribute("title")).toBe("Build the ASIC first; there are no run steps yet.");
  await click(rows[0]);
  expect(run).toHaveBeenCalledWith("run.asic");
});

it("the menu button opens the registry's menu: File, View and Help, with the current stage checked", async () => {
  const run = vi.fn();
  const menu = menuEntries([
    { kind: "submenu", id: "f", label: "File", items: [{ kind: "item", id: "f1", command: "file.save", label: "Save file", shortcut: "Ctrl+S", reason: "No unsaved changes." }] },
    { kind: "heading", id: "h", label: "Layout" },
    { kind: "item", id: "w", command: "stage.write", label: "Write", shortcut: "Alt+1", reason: true, checked: true },
    { kind: "item", id: "s", command: "stage.simulate", label: "Simulate", shortcut: "Alt+2", reason: true, checked: false },
  ], run);
  const host = await mount(<TopBar {...props({ menu })} />);
  await click(host.querySelector('[data-testid="app-menu"]'));
  const rows = () => [...document.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]')];
  expect(rows().map(row => [row.getAttribute("role"), row.getAttribute("aria-checked"), row.querySelector(".ui-menu-label")?.textContent])).toEqual([["menuitem", null, "File"], ["menuitemcheckbox", "true", "Write"], ["menuitemcheckbox", "false", "Simulate"]]);
  await click(rows()[2]);
  expect(run).toHaveBeenCalledWith("stage.simulate");
});

it("the menu of the project has its heading above the projects that were open last", async () => {
  const recent = ["One", "Two"].map(name => ({ path: `C:/p/${name}.nanomuck`, name, folder: "C:/p" }));
  const host = await mount(<TopBar {...props({ projectMenu: menuEntries(projectMenu({ project: true, recent } as unknown as CommandState), vi.fn()) })} />);
  await click(host.querySelector('[data-testid="project-switcher"]'));
  expect([...document.querySelector('[role="menu"]')!.children].slice(0, 5).map(item => item.getAttribute("role") === "separator" ? "-" : item.textContent)).toEqual(["Recent projects", "One, C:/p", "Two, C:/p", "-", expect.stringMatching(/^New project/)]);
});

it("search is named Find an action and shows its shortcut; the gear is named Settings", async () => {
  const onSearch = vi.fn(); const onSettings = vi.fn();
  const host = await mount(<TopBar {...props({ onSearch, onSettings })} />);
  const search = host.querySelector('[data-testid="topbar-search"]')!;
  expect(search.textContent).toContain("Find an action");
  expect(search.textContent).toContain("Ctrl+Shift+P");
  await click(search);
  expect(onSearch).toHaveBeenCalledTimes(1);
  const gear = byName(host, "Settings")!;
  expect(gear).toBeDefined();
  await click(gear);
  expect(onSettings).toHaveBeenCalledTimes(1);
});

it("says which project is being opened, and only without one that no project is open", async () => {
  const name = (host: Element) => host.querySelector(".project-name")!.textContent;
  expect(name(await mount(<TopBar {...props({ project: null, opening: "Many Core" })} />))).toBe("Opening Many Core…");
  expect(name(await mount(<TopBar {...props({ project: null })} />))).toBe("No project open");
  expect(name(await mount(<TopBar {...props({ opening: "Many Core" })} />))).toBe("Counter");
});
