// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { ProjectFile } from "../types";
import { FileTree } from "./FileTree";
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const files = [
  { path: "rtl", kind: "directory", size: 0 }, { path: "rtl/alu.v", kind: "file", size: 1 }, { path: "rtl/top.v", kind: "file", size: 1 }, { path: "README.md", kind: "file", size: 1 },
] as unknown as ProjectFile[];
let done = () => {};
afterEach(() => { done(); vi.restoreAllMocks(); });

async function mount() {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host), act1 = vi.fn(), open = vi.fn();
  await act(async () => root.render(<FileTree files={files} selected={null} onOpen={open} onAction={act1} />));
  done = () => { act(() => root.unmount()); host.remove(); };
  const row = (path: string) => host.querySelector<HTMLElement>(`[data-path="${path}"]`)!;
  const key = (name: string) => act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })); });
  return { row, key, open, action: act1, menu: () => document.querySelector<HTMLElement>(".tree-menu"), at: () => (document.activeElement as HTMLElement).dataset.path ?? document.activeElement!.textContent };
}

it("the arrows walk through the rows and open and close a folder; F2 renames and Delete moves to the trash", async () => {
  const ui = await mount();
  ui.row("rtl").focus();
  await ui.key("ArrowDown"); expect(ui.at()).toBe("rtl/alu.v");
  await ui.key("F2"); expect(ui.action).toHaveBeenLastCalledWith("rename", { path: "rtl/alu.v", kind: "file" });
  await ui.key("Delete"); expect(ui.action).toHaveBeenLastCalledWith("trash", { path: "rtl/alu.v", kind: "file" });
  await ui.key("ArrowLeft"); expect(ui.at()).toBe("rtl");
  await ui.key("ArrowLeft"); expect(ui.row("rtl/alu.v")).toBeNull();
  await ui.key("ArrowDown"); expect(ui.at()).toBe("README.md");
  await ui.key("Home"); await ui.key("ArrowRight"); expect(ui.row("rtl/alu.v")).not.toBeNull();
  await ui.key("End"); expect(ui.at()).toBe("README.md");
  expect(ui.open).not.toHaveBeenCalled();
});

it("the menu of the last row stays inside the window, has the focus and gives it back", async () => {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(260);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(210);
  const ui = await mount(), last = ui.row("README.md");
  last.focus();
  await act(async () => { last.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: window.innerHeight - 10 })); });
  const menu = ui.menu()!;
  expect(parseFloat(menu.style.top) + 260).toBeLessThanOrEqual(window.innerHeight);
  expect(menu.contains(document.activeElement)).toBe(true);
  const first = ui.at();
  await ui.key("ArrowDown"); expect(ui.at()).not.toBe(first);
  await ui.key("Escape");
  expect(ui.menu()).toBeNull();
  expect(ui.at()).toBe("README.md");
});

it("only the desktop program can show a file in its folder of Windows", async () => {
  const ui = await mount(), names = () => [...ui.menu()!.querySelectorAll("button")].map(one => one.textContent);
  const open = () => act(async () => { ui.row("README.md").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 40 })); });
  await open(); expect(names()).not.toContain("Show in folder");
  await ui.key("Escape");
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  try {
    await open(); await act(async () => { [...ui.menu()!.querySelectorAll("button")].find(one => one.textContent === "Show in folder")!.click(); });
  } finally { vi.unstubAllGlobals(); }
  expect(ui.action).toHaveBeenLastCalledWith("show", { path: "README.md", kind: "file" });
});
