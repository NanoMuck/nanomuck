import { afterEach, expect, it, vi } from "vitest";
import shell from "../../../src-tauri/src/instance.rs?raw";
import { sameFile, takeOpenedProject, watchOpenedProject } from "./openedProject";

const tauri = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: tauri.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: tauri.listen }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("in a browser nothing is asked", async () => {
  expect(await takeOpenedProject()).toBeNull();
  watchOpenedProject(() => undefined)();
  expect([tauri.invoke.mock.calls.length, tauri.listen.mock.calls.length]).toEqual([0, 0]);
});

it("asks the desktop program by the names it knows, and an older one that does not know them starts as before", async () => {
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
  tauri.invoke.mockResolvedValueOnce("C:\\chips\\Light.nanomuck");
  expect(await takeOpenedProject()).toBe("C:\\chips\\Light.nanomuck");
  tauri.invoke.mockRejectedValueOnce(new Error("Command project_to_open not found"));
  expect(await takeOpenedProject()).toBeNull();
  const off = vi.fn(), open = vi.fn(); tauri.listen.mockResolvedValue(off);
  const end = watchOpenedProject(open);
  await vi.waitFor(() => expect(tauri.listen).toHaveBeenCalledTimes(1));
  await new Promise(resolve => setTimeout(resolve, 0));
  const [name, handler] = tauri.listen.mock.calls[0]!;
  handler(); expect(open).toHaveBeenCalledTimes(1);
  end(); expect(off).toHaveBeenCalledTimes(1);
  expect(shell).toContain(`OPEN_EVENT: &str = "${name}"`);
  expect(shell).toContain(`pub fn ${tauri.invoke.mock.calls[0]![0]}() -> Option<String>`);
});

it("knows the same file whatever its capitals and slashes", () => {
  expect(sameFile("C:\\Chips\\Light.nanomuck", "c:/chips/light.nanomuck")).toBe(true);
  expect(sameFile("C:/chips/a.nanomuck", "C:/chips/b.nanomuck")).toBe(false);
});
