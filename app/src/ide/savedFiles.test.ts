import { afterEach, expect, it, vi } from "vitest";
import shell from "../../../src-tauri/src/outside.rs?raw";
import { showSaved, watchSavedFiles } from "./savedFiles";

const tauri = vi.hoisted(() => ({ invoke: vi.fn(async (..._: unknown[]) => undefined), listen: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: tauri.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: tauri.listen }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("listens first and then says that it tells the person itself, by the names the desktop program knows", async () => {
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
  const off = vi.fn(), tell = vi.fn(); tauri.listen.mockResolvedValue(off);
  const end = watchSavedFiles(tell);
  await vi.waitFor(() => expect(tauri.invoke).toHaveBeenCalledWith("page_tells_saved"));
  expect(tauri.listen.mock.invocationCallOrder[0]).toBeLessThan(tauri.invoke.mock.invocationCallOrder[0]!);
  const [name, handler] = tauri.listen.mock.calls[0]!;
  const saved = { number: 3, name: "work.zip", folder: "Downloads", ok: true };
  handler({ payload: saved }); expect(tell).toHaveBeenCalledWith(saved);
  await showSaved(3); expect(tauri.invoke).toHaveBeenLastCalledWith("show_saved", { number: 3 });
  end(); expect(off).toHaveBeenCalledTimes(1);
  expect(shell).toContain(`SAVED_EVENT: &str = "${name}"`);
  for (const command of ["page_tells_saved()", "show_saved(number: u64)", "open_web(address: String)", "show_in_folder(root: String, path: String)"]) expect(shell).toContain(`pub fn ${command}`);
});

it("in a browser nothing is asked: the browser says it itself", () => {
  watchSavedFiles(() => undefined)();
  expect([tauri.invoke.mock.calls.length, tauri.listen.mock.calls.length]).toEqual([0, 0]);
});
