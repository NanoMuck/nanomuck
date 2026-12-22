// @vitest-environment jsdom
// Opening a shared ZIP: what is filled in, what is sent, and what is said when something is missing.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { declaredFiles, defaultFolder } from "../api/sharingClient";
import { cleanPath, folderNameFor, linuxToolsMissing, nameList } from "../ide/sharing";
import { DEFAULT_PREFERENCES, savePreferences } from "../ide/preferences";
import type { ReadinessReport } from "../ide/readiness";
import type { ProjectInfo } from "../types";
import { BundleImportDialog } from "./BundleImportDialog";

const picker = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => picker);
vi.mock("../api/client", () => ({ api: { importSuite: vi.fn() } }));
vi.mock("../api/sharingClient", () => ({ declaredFiles: vi.fn(), defaultFolder: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const imported = { root: "C:\\Users\\ada\\NanoMuck\\lab", descriptorPath: "C:\\Users\\ada\\NanoMuck\\lab\\lab.sbproj", descriptor: { name: "lab" } } as unknown as ProjectInfo;
let unmount = async () => {};
async function show({ toolsMissing = false, leave = true, open = vi.fn(async (_: ProjectInfo) => undefined as void) } = {}) {
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  unmount = async () => { await act(async () => root.unmount()); host.remove(); };
  const onClose = vi.fn(), order: string[] = [];
  await act(async () => root.render(<BundleImportDialog toolsMissing={toolsMissing} beforeImport={async () => { order.push("asked"); return leave; }} startImport={() => { order.push("started"); return open; }} onClose={onClose} />));
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const button = (name: string) => [...dialog.querySelectorAll("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent) === name)!;
  const field = (label: string) => [...dialog.querySelectorAll("label")].find(item => item.textContent === label)!.querySelector("input")!;
  const fill = (label: string, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(label), value);
    field(label).dispatchEvent(new Event("input", { bubbles: true }));
  });
  return { dialog, button, field, fill, onClose, open, order, press: (name: string) => act(async () => button(name).click()), text: () => dialog.textContent! };
}
beforeEach(() => {
  vi.resetAllMocks(); window.localStorage.clear();
  vi.mocked(defaultFolder).mockResolvedValue({ path: "C:\\Users\\ada\\NanoMuck", exists: false });
  vi.mocked(api.importSuite).mockResolvedValue(imported);
  vi.mocked(declaredFiles).mockResolvedValue({ files: [{ path: "lab.sbproj", why: "project file", state: "present", reason: null }], others: [] });
});
afterEach(async () => { await unmount(); delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__; });

it("takes a path pasted in quotes, names the folder after the ZIP and puts it in the suggested folder", async () => {
  const ui = await show();
  expect(ui.button("Import and open").getAttribute("aria-disabled")).toBe("true");
  await ui.fill("ZIP file", ' "C:\\Users\\ada\\Downloads\\My lab-0123456789ab (1).zip" ');
  expect(ui.field("Name of the new folder").value).toBe("My lab");
  expect(ui.field("Put it in this folder").value).toBe("C:\\Users\\ada\\NanoMuck");
  expect(api.importSuite).not.toHaveBeenCalled();
  await ui.press("Import and open");
  expect(api.importSuite).toHaveBeenCalledExactlyOnceWith("C:\\Users\\ada\\Downloads\\My lab-0123456789ab (1).zip", "C:\\Users\\ada\\NanoMuck\\My lab");
  expect(ui.order).toEqual(["started", "asked"]); // taken before anything is waited for
  expect(ui.open).toHaveBeenCalledExactlyOnceWith(imported);
  expect(ui.onClose).toHaveBeenCalledTimes(1);
});

it("puts it in the projects folder of the IDE settings when there is one, as a new project", async () => {
  savePreferences({ ...DEFAULT_PREFERENCES, projectsFolder: "D:\\chips" });
  const ui = await show();
  expect(ui.field("Put it in this folder").value).toBe("D:\\chips");
  await ui.fill("Put it in this folder", ""); // emptied by the person: no other folder comes in by itself
  expect(ui.field("Put it in this folder").value).toBe("");
  expect(defaultFolder).not.toHaveBeenCalled();
});

it("imports nothing when the person stays with the open project, and can be asked again", async () => {
  const ui = await show({ leave: false });
  await ui.fill("ZIP file", "C:\\Users\\ada\\Downloads\\lab.zip");
  await ui.press("Import and open");
  expect(api.importSuite).not.toHaveBeenCalled();
  expect(ui.onClose).not.toHaveBeenCalled();
  expect(ui.button("Import and open").getAttribute("aria-disabled")).toBeNull();
});

it("says that importing runs nothing, and that the Linux tools are missing only when they are", async () => {
  const ui = await show();
  expect(ui.text()).toContain("Importing runs nothing. The first run asks you, because it executes the project's own code.");
  expect(ui.text()).not.toContain("Runtime Setup");
  await unmount();
  expect((await show({ toolsMissing: true })).text()).toContain("You can look at the files now. To run it, set up the Linux tools first (Runtime Setup).");
});

it("does not ask to set up Linux when its tools only gave no answer", async () => {
  const report = (state: string) => ({ components: [{ id: "runtime", state: "unknown" }, { id: "tools", state }] }) as unknown as ReadinessReport;
  expect((await show({ toolsMissing: linuxToolsMissing(report("unknown")) })).text()).not.toContain("Runtime Setup");
  await unmount();
  expect((await show({ toolsMissing: linuxToolsMissing(report("blocked")) })).text()).toContain("Runtime Setup");
});

it("keeps a typed folder name, refuses one that cannot be a project, and shows the service's reason", async () => {
  const ui = await show();
  await ui.fill("Name of the new folder", "mein…lab");
  await ui.fill("ZIP file", "C:\\in\\lab.zip");
  expect(ui.field("Name of the new folder").value).toBe("mein…lab");
  expect(ui.text()).toContain("Use English letters");
  expect(ui.button("Import and open").getAttribute("aria-disabled")).toBe("true");
  await ui.fill("Name of the new folder", "lab 2");
  await ui.fill("Put it in this folder", '"C:\\chips\\"');
  vi.mocked(api.importSuite).mockRejectedValue(new Error("This is not a ZIP file, or it did not arrive whole."));
  await ui.press("Import and open");
  expect(api.importSuite).toHaveBeenCalledWith("C:\\in\\lab.zip", "C:\\chips\\lab 2");
  expect(ui.dialog.querySelector('[role="alert"]')!.textContent).toContain("This is not a ZIP file");
  expect(ui.open).not.toHaveBeenCalled(); expect(ui.onClose).not.toHaveBeenCalled();
});

it("says a refusal beside the button, and takes it away when a field changes", async () => {
  const ui = await show();
  await ui.fill("ZIP file", "C:\\in\\lab.zip");
  vi.mocked(api.importSuite).mockRejectedValueOnce(new Error("There is already a folder lab."));
  await ui.press("Import and open");
  const alert = ui.dialog.querySelector('[role="alert"]')!;
  expect(alert.nextElementSibling?.contains(ui.button("Import and open"))).toBe(true);
  await ui.fill("Name of the new folder", "lab 2");
  expect(ui.dialog.querySelector('[role="alert"]')).toBeNull();
});

it("Enter in a field imports, or says what is missing", async () => {
  const ui = await show();
  const enter = (label: string) => act(async () => { ui.field(label).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
  await enter("ZIP file");
  expect(api.importSuite).not.toHaveBeenCalled();
  expect(ui.dialog.querySelector('[role="alert"]')!.textContent).toBe("Choose the ZIP file you received");
  await ui.fill("ZIP file", "C:\\in\\lab.zip");
  await enter("Name of the new folder");
  expect(api.importSuite).toHaveBeenCalledTimes(1);
});

it("opens an incomplete project too, and names what the sender has to share again", async () => {
  vi.mocked(declaredFiles).mockResolvedValue({ files: ["inc/defs.vh", "constraints/lab.sdc"].map(path => ({ path, why: "x", state: "missing" as const, reason: null })), others: [] });
  const ui = await show();
  await ui.fill("ZIP file", "C:\\in\\lab.zip");
  await ui.press("Import and open");
  expect(ui.open).toHaveBeenCalledTimes(1);
  expect(ui.text()).toContain("This project names files that are not in the ZIP: inc/defs.vh, constraints/lab.sdc. Ask the sender to share it again with these files.");
  expect(ui.onClose).not.toHaveBeenCalled();
  await ui.press("Close");
  expect(ui.onClose).toHaveBeenCalledTimes(1);
});

it("names a file that no ZIP can hold, so the sender knows to move it", async () => {
  const gap = (path: string, state: "missing" | "not-shareable") => ({ path, why: "design source", state, reason: null });
  vi.mocked(declaredFiles).mockResolvedValue({ files: [gap(".ip/core.v", "not-shareable")], others: [gap(".env", "not-shareable")] });
  let ui = await show();
  await ui.fill("ZIP file", "C:\\in\\lab.zip");
  await ui.press("Import and open");
  expect(ui.dialog.querySelector('[role="alert"]')!.textContent).toBe("This project names files that a shared ZIP cannot hold: .ip/core.v. Ask the sender to rename or move them, then to share it again.");
  await unmount();
  vi.mocked(declaredFiles).mockResolvedValue({ files: [gap(".ip/core.v", "not-shareable"), gap("inc/defs.vh", "missing")], others: [] });
  ui = await show();
  await ui.fill("ZIP file", "C:\\in\\lab.zip");
  await ui.press("Import and open");
  expect(ui.text()).toContain("not in the ZIP: inc/defs.vh. Ask"); expect(ui.text()).toContain("cannot hold: .ip/core.v. Ask");
});

it("says where the project is when it was imported but could not be opened", async () => {
  const ui = await show({ open: vi.fn(async () => { throw new Error("lab was not opened: the open file changed while it was being read."); }) });
  await ui.fill("ZIP file", "C:\\in\\lab.zip");
  await ui.press("Import and open");
  expect(ui.text()).toContain("The project was imported to C:\\Users\\ada\\NanoMuck\\lab, but it is not open yet. lab was not opened");
  expect(ui.button("Import and open")).toBeUndefined(); // the folder is there now: the same import cannot work again
});

it("offers the Windows pickers only in the desktop window", async () => {
  let ui = await show();
  expect(ui.button("Browse: ZIP file")).toBeUndefined();
  await unmount();
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  ui = await show();
  picker.open.mockResolvedValueOnce("D:\\usb\\counter-0123456789ab.zip").mockResolvedValueOnce("D:\\chips").mockResolvedValueOnce(null);
  await ui.press("Browse: ZIP file");
  expect(picker.open.mock.calls[0]![0]).toMatchObject({ filters: [{ extensions: ["zip"] }], multiple: false });
  await ui.press("Browse: Put it in this folder");
  expect(picker.open.mock.calls[1]![0]).toMatchObject({ directory: true });
  await ui.press("Browse: ZIP file"); // cancelled
  await ui.press("Import and open");
  expect(api.importSuite).toHaveBeenCalledWith("D:\\usb\\counter-0123456789ab.zip", "D:\\chips\\counter");
});

it("cleans paths and names", () => {
  expect([' "C:\\a b.zip" ', "'C:\\a.zip'", "C:\\O'Brien\\a.zip", '"half'].map(cleanPath)).toEqual(["C:\\a b.zip", "C:\\a.zip", "C:\\O'Brien\\a.zip", '"half']);
  expect(["C:/x/Jürgen: ALU-0123456789ab.zip", "project-0123456789ab.ZIP", "….zip", "", "lab (12).zip", "v1.2 .zip"].map(folderNameFor)).toEqual(["J-rgen- ALU", "project", "", "", "lab", "v1.2"]);
  expect(nameList(Array.from({ length: 14 }, (_, at) => `f${at}`))).toMatch(/f11 and 2 more$/);
  expect(nameList(["a\u202eb.v"])).toBe("ab.v");
  const report = (state: string) => ({ components: [{ id: "tools", state }] }) as unknown as ReadinessReport;
  expect([null, report("ready"), report("attention"), report("unknown"), report("blocked"), report("working")].map(linuxToolsMissing)).toEqual([false, false, false, false, true, true]);
});
