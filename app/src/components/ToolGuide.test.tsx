// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COMMANDS } from "../ide/commands";
import { TOOL_STAGES, ToolGuide } from "./ToolGuide";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | null = null;
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; document.body.innerHTML = ""; });

describe("which tool when", () => {
  it("names only commands the IDE defines", () => {
    // The commands live in the registry (app/src/ide/commands.ts), listed in the palette, which is what the guide opens from.
    const defined = new Set(COMMANDS.filter((command) => command.palette !== false).map((command) => command.id));
    const missing = TOOL_STAGES.flatMap((stage) => stage.tools).map((tool) => tool.command).filter((id) => id && !defined.has(id));
    expect(missing).toEqual([]);
  });

  it("sends nobody to a menu the window does not have: it has one menu button, and the palette", () => {
    const places = TOOL_STAGES.flatMap((stage) => stage.tools).map((tool) => tool.where);
    expect(places.filter((where) => /(^|, or )(File|View|Run|Tools|Terminal|Help) (→|>)/.test(where))).toEqual([]);
  });

  it("has every tool once, and every command that opens a panel of the project", () => {
    const tools = TOOL_STAGES.flatMap((stage) => stage.tools), names = tools.map((tool) => tool.name), commands = new Set(tools.map((tool) => tool.command));
    expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
    for (const id of ["help.learn", "panel.go.simulation", "tools.results", "view.flow-open", "view.pipeline-open", "tools.run-review", "view.design-health",
      "tools.cross-probe", "tools.suite", "file.share", "tools.readiness", "tools.diagnostics-bundle", "tools.updates", "tools.microfabrication"]) expect(commands, id).toContain(id);
  });

  it("runs the palette command, explains unavailable tools and filters by text", async () => {
    const simulate = vi.fn(); const close = vi.fn();
    const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    const host = document.body; /* dialogs render in a portal on the body, so queries start there */
    root = createRoot(mountPoint);
    await act(async () => { root!.render(<ToolGuide commands={[
      { id: "run.primary", group: "Run", label: "Simulate RTL", run: simulate },
      { id: "run.asic", group: "Run", label: "Build ASIC", enabled: false, run: vi.fn() },
    ]} onOpenPalette={vi.fn()} onClose={close} />); });
    const entry = (name: string) => [...host.querySelectorAll(".tool-guide-entry")].find((item) => item.querySelector("b")?.textContent === name)!;
    expect(entry("Build ASIC").querySelector("button")!.textContent).toBe("Not available here");
    expect(entry("Simulate").textContent).toContain("before a chip build");
    await act(async () => { entry("Simulate").querySelector("button")!.click(); });
    expect(simulate).toHaveBeenCalled(); expect(close).toHaveBeenCalled();
    const search = host.querySelector<HTMLInputElement>("input[aria-label='Search tools']")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "sram");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect([...host.querySelectorAll(".tool-guide-entry b")].map((item) => item.textContent)).toEqual(["wafer.space target"]);
  });
});
