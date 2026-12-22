// @vitest-environment jsdom
// The share tab of the Design suite: what is ticked, what is said about the rest, and that nothing is written without a click.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { declaredFiles } from "../api/sharingClient";
import { getProjectLock, pinProject } from "../api/toolchainClient";
import type { ShareList, SharedFile } from "../ide/sharing";
import { normalizeLockStatus } from "../ide/toolchain";
import matches from "../ide/fixtures/toolchain-lock-matches.json";
import unpinned from "../ide/fixtures/toolchain-lock-unpinned.json";
import type { ProjectInfo } from "../types";
import { DesignSuitePanel } from "./DesignSuitePanel";

vi.mock("../api/client", () => ({ api: { suiteState: vi.fn(), listFiles: vi.fn(), exportSuite: vi.fn() } }));
vi.mock("../api/sharingClient", () => ({ declaredFiles: vi.fn() }));
vi.mock("../api/toolchainClient", () => ({ getProjectLock: vi.fn(), pinProject: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const project = { root: "C:\\chips\\Jürgen\\lab", descriptorPath: "C:\\chips\\Jürgen\\lab\\lab.sbproj", descriptor: { name: "lab", schemaVersion: 1 } } as unknown as ProjectInfo;
const file = (path: string, why = "", state: SharedFile["state"] = "present", reason: string | null = null): SharedFile => ({ path, why, state, reason });
const lock = file("nanomuck.lock.json", "tool versions");
const lab = (): ShareList => ({
  files: [file("lab.sbproj", "project file"), file("src/lab.sv", "design source"), file("constraints/lab.sdc", "timing constraints"), file("README.md", "guide"), lock],
  others: [file("notes.txt"), file(".env", "", "not-shareable", "Hidden files are not shareable")],
});
/** A lock state without what a project without one can be pinned to. */
const nothingToPin = { ...unpinned, options: [{ ...unpinned.options[0], available: false, reason: "This PC has a mix of tool versions that NanoMuck has no name for. Only a named set can be recorded.", request: null }] };

let close = async () => {};
async function open(share = true, beforeAction: () => Promise<void> = async () => {}) {
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  close = async () => { await act(async () => root.unmount()); host.remove(); };
  const onWorkflow = vi.fn(), onShareShown = vi.fn();
  await act(async () => root.render(<DesignSuitePanel project={project} beforeAction={beforeAction} share={share} onShareShown={onShareShown} onWorkflow={onWorkflow} />));
  const button = (name: string) => [...host.querySelectorAll("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent) === name)!;
  const tick = (path: string) => [...host.querySelectorAll("label")].find(item => item.textContent!.trim().startsWith(path))!.querySelector("input")!;
  const press = (target: HTMLElement) => act(async () => target.click());
  const ticked = () => [...host.querySelectorAll<HTMLLabelElement>(".eng-cards label")].filter(item => item.querySelector("input")!.checked).map(item => item.textContent!.trim().split(" ")[0]);
  return { host, button, tick, press, ticked, onWorkflow, onShareShown, text: () => host.textContent!, make: async () => { await press(tick("I reviewed")); await press(button("Create the ZIP")); } };
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.suiteState).mockResolvedValue({ manifest: { schemaVersion: 1, name: "lab", tools: {} }, sha256: "s", bindings: {}, catalogue: [], presets: {}, limits: "" });
  vi.mocked(api.listFiles).mockResolvedValue([]);
  vi.mocked(api.exportSuite).mockResolvedValue({ path: ".wafersmith/exports/lab-0123456789ab.zip", files: 6, sha256: "ab".repeat(32) });
  vi.mocked(declaredFiles).mockImplementation(async () => lab());
  vi.mocked(getProjectLock).mockResolvedValue(normalizeLockStatus(unpinned)!);
});
afterEach(() => close());

it("opens on the share tab when Share project was asked for, with every file the project needs ticked", async () => {
  const ui = await open();
  expect(ui.onShareShown).toHaveBeenCalledTimes(1);
  expect(ui.ticked()).toEqual(["lab.sbproj", "src/lab.sv", "constraints/lab.sdc", "README.md", "nanomuck.lock.json"]);
  expect(ui.tick("src/lab.sv").parentElement!.textContent).toContain("needed by this project · design source");
  expect(ui.tick("README.md").parentElement!.textContent).not.toContain("needed by this project");
  expect(ui.text()).not.toContain("may not be able to build");
  expect(ui.text()).toContain("2 other project files are not in the ZIP.");
  expect(ui.tick(".env").disabled).toBe(true);
  expect(ui.tick("lab.sbproj").disabled).toBe(true); expect(ui.tick("src/lab.sv").disabled).toBe(false); // no ZIP without the project file
  expect(ui.text()).toContain("earlier runs and imported measurements are never in the ZIP");
  expect(ui.text().toLowerCase()).not.toContain("complete");
  expect(getProjectLock).not.toHaveBeenCalled(); // the lock is there: nothing to ask the tools about
});

it("warns about a needed file that is unticked, missing or not shareable, and does not block", async () => {
  vi.mocked(declaredFiles).mockImplementation(async () => { const list = lab(); list.files.push(file("inc/gone.vh", "included by src/lab.sv", "missing"), file("../up.v", "design source", "not-shareable", "Path escapes the project")); return list; });
  const ui = await open();
  await ui.press(ui.tick("constraints/lab.sdc"));
  expect(ui.text()).toContain("The receiver may not be able to build without: constraints/lab.sdc, inc/gone.vh, ../up.v.");
  expect(ui.tick("inc/gone.vh").disabled).toBe(true);
  expect(ui.text()).toContain("cannot be shared: Path escapes the project");
  await ui.press(ui.tick("nanomuck.lock.json"));
  expect(ui.text()).toContain("will not see which tool versions this project uses");
  expect(ui.button("Create the ZIP").disabled).toBe(true); // only the rights question holds it back
  await ui.make();
  expect(api.exportSuite).toHaveBeenCalledWith(project.descriptorPath, ["lab.sbproj", "src/lab.sv", "README.md"], true);
});

it("ticks everything that can be shared on request, and asks for the review again", async () => {
  const ui = await open();
  await ui.press(ui.tick("I reviewed"));
  await ui.press(ui.button("Select all project files"));
  expect(ui.ticked()).toContain("notes.txt"); expect(ui.ticked()).not.toContain(".env");
  expect(ui.text()).toContain("1 other project file is not in the ZIP.");
  expect(ui.button("Create the ZIP").disabled).toBe(true);
});

it("shows where the ZIP is and its SHA-256, each with a Copy button", async () => {
  const writeText = vi.fn(async () => undefined);
  vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: { writeText } } }));
  try {
    const ui = await open();
    await ui.make();
    expect(ui.text()).toContain("Send the ZIP and its SHA-256 to the other person.");
    await ui.press(ui.button("Copy path"));
    await ui.press(ui.button("Copy the SHA-256"));
    expect(writeText.mock.calls).toEqual([["C:\\chips\\Jürgen\\lab\\.wafersmith\\exports\\lab-0123456789ab.zip"], ["ab".repeat(32)]]);
  } finally { vi.unstubAllGlobals(); }
});

it("the answer stands directly under the button, comes into view and has the focus; a look at another tab moves nothing", async () => {
  const shown = vi.fn(); Element.prototype.scrollIntoView = shown;
  try {
    const ui = await open();
    vi.mocked(api.exportSuite).mockRejectedValueOnce(new Error("The disk is full"));
    await ui.make();
    const row = () => ui.button("Create the ZIP").parentElement!;
    expect(row().nextElementSibling!.getAttribute("role")).toBe("alert");
    expect(row().nextElementSibling!.textContent).toBe("The disk is full");
    expect(document.activeElement).toBe(row().nextElementSibling);
    await ui.press(ui.button("Create the ZIP"));
    expect(ui.text()).not.toContain("The disk is full");
    expect(row().nextElementSibling!.textContent).toContain("The ZIP is ready.");
    expect(document.activeElement).toBe(row().nextElementSibling);
    expect(shown).toHaveBeenCalledTimes(2);
    await ui.press(ui.button("AI assistant")); await ui.press(ui.button("Share / import"));
    expect(ui.text()).toContain("The ZIP is ready.");
    expect(shown).toHaveBeenCalledTimes(2);
  } finally { delete (Element.prototype as Partial<Element>).scrollIntoView; }
});

it("keeps the reason why there is no ZIP for a person who looked at another tab meanwhile", async () => {
  const ui = await open();
  let fail = (_: Error) => {};
  vi.mocked(api.exportSuite).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
  await ui.make();
  await ui.press(ui.button("Tools & workflow"));
  await act(async () => fail(new Error("The disk is full")));
  expect(ui.text()).not.toContain("The disk is full"); // it belongs to the other tab
  await ui.press(ui.button("Share / import"));
  expect(ui.button("Create the ZIP").parentElement!.nextElementSibling!.textContent).toBe("The disk is full");
  await ui.make();
  expect(ui.text()).not.toContain("The disk is full"); expect(ui.text()).toContain("The ZIP is ready.");
});

it("a file that cannot be saved first is the answer under the button, and the older ZIP is not called ready", async () => {
  const save = vi.fn(async () => {});
  const ui = await open(true, save);
  await ui.make();
  expect(ui.text()).toContain("The ZIP is ready.");
  save.mockRejectedValueOnce(new Error("src/lab.sv could not be saved"));
  await ui.press(ui.button("Create the ZIP"));
  const answer = ui.button("Create the ZIP").parentElement!.nextElementSibling!;
  expect(answer.textContent).toBe("src/lab.sv could not be saved");
  expect(document.activeElement).toBe(answer);
  expect(ui.text()).not.toContain("The ZIP is ready.");
  expect(ui.host.querySelectorAll("[role=alert]")).toHaveLength(1);
  expect(api.exportSuite).toHaveBeenCalledTimes(1);
});

it("stops when the project names another file since the list was read, and keeps what was unticked", async () => {
  const ui = await open();
  await ui.press(ui.tick("README.md"));
  vi.mocked(declaredFiles).mockImplementation(async () => { const list = lab(); list.files.push(file("src/new.sv", "design source")); return list; });
  await ui.make();
  expect(api.exportSuite).not.toHaveBeenCalled();
  expect(ui.text()).toContain("its files were listed again");
  expect(ui.ticked()).toEqual(["lab.sbproj", "src/lab.sv", "constraints/lab.sdc", "nanomuck.lock.json", "src/new.sv"]);
  await ui.make();
  expect(api.exportSuite).toHaveBeenCalledTimes(1);
});

it("stops when another file of the folder came or went, so the number of files left behind is right", async () => {
  const ui = await open();
  await ui.press(ui.tick("notes.txt"));
  vi.mocked(declaredFiles).mockImplementation(async () => { const list = lab(); list.others = [file("later.txt")]; return list; });
  await ui.make();
  expect(api.exportSuite).not.toHaveBeenCalled();
  expect(ui.text()).toContain("its files were listed again"); expect(ui.text()).toContain("1 other project file is not in the ZIP.");
  expect(ui.ticked()).not.toContain("notes.txt");
});

it("keeps the finished ZIP and what is ticked while another tab is open", async () => {
  const ui = await open();
  await ui.press(ui.tick("notes.txt")); await ui.press(ui.tick("README.md"));
  await ui.make();
  expect(ui.text()).toContain("The ZIP is ready.");
  await ui.press(ui.button("AI assistant"));
  expect(ui.text()).not.toContain("The ZIP is ready.");
  await ui.press(ui.button("Share / import"));
  expect(declaredFiles).toHaveBeenCalledTimes(3); // the files are read again: opened, before the ZIP, opened again
  expect(ui.text()).toContain("The ZIP is ready."); expect(ui.text()).toContain("lab-0123456789ab.zip"); expect(ui.text()).toContain("ab".repeat(32));
  expect(ui.ticked()).toEqual(["lab.sbproj", "src/lab.sv", "constraints/lab.sdc", "nanomuck.lock.json", "notes.txt"]);
  expect(ui.tick("I reviewed").checked).toBe(false); // a next ZIP is reviewed again
});

it("does not call a ZIP ready that lacks a file the project needs by now", async () => {
  const ui = await open();
  await ui.press(ui.tick("notes.txt")); await ui.press(ui.tick("README.md"));
  await ui.make();
  await ui.press(ui.button("AI assistant"));
  vi.mocked(declaredFiles).mockImplementation(async () => { const list = lab(); list.files.push(file("src/new.sv", "design source")); return list; });
  await ui.press(ui.button("Share / import"));
  expect(ui.text()).not.toContain("The ZIP is ready.");
  expect(ui.ticked()).toEqual(["lab.sbproj", "src/lab.sv", "constraints/lab.sdc", "nanomuck.lock.json", "src/new.sv", "notes.txt"]);
});

it("says how many files a ZIP takes before the click", async () => {
  vi.mocked(declaredFiles).mockImplementation(async () => { const list = lab(); list.others = Array.from({ length: 1996 }, (_, at) => file(`log/${at}.txt`)); return list; });
  const ui = await open();
  await ui.press(ui.button("Select all project files"));
  await ui.press(ui.tick("I reviewed"));
  expect(ui.text()).toContain("A ZIP holds at most 2000 files, and 2001 are ticked. Untick some.");
  expect(ui.button("Create the ZIP").disabled).toBe(true);
  await ui.press(ui.tick("log/7.txt")); await ui.press(ui.tick("I reviewed"));
  expect(ui.text()).not.toContain("A ZIP holds at most"); expect(ui.button("Create the ZIP").disabled).toBe(false);
});

it("records the tool versions only after a click, then takes the lock into the ZIP", async () => {
  vi.mocked(declaredFiles).mockImplementation(async () => { const list = lab(); list.files = list.files.filter(item => item !== lock); return list; });
  const ui = await open();
  expect(ui.text()).toContain("This project does not record its tool versions");
  expect(ui.text()).toContain("A chip build then refuses other tool versions. A simulation runs with any version.");
  expect(pinProject).not.toHaveBeenCalled();
  vi.mocked(pinProject).mockImplementation(async () => { vi.mocked(declaredFiles).mockImplementation(async () => lab()); return normalizeLockStatus(matches)!; });
  await ui.press(ui.button("Record them now"));
  expect(pinProject).toHaveBeenCalledExactlyOnceWith({ descriptorPath: project.descriptorPath, bundleId: "lts-test", expectedLockSha256: "absent" });
  expect(ui.ticked()).toContain("nanomuck.lock.json");
  expect(ui.text()).not.toContain("does not record its tool versions");
  const said = [...document.querySelectorAll('[role="status"]')].find(item => item.textContent === "Recorded in nanomuck.lock.json.");
  expect(said).toBeDefined();
});

it("gives the service's reason instead of a button that cannot work", async () => {
  vi.mocked(declaredFiles).mockImplementation(async () => { const list = lab(); list.files = list.files.filter(item => item !== lock); return list; });
  vi.mocked(getProjectLock).mockResolvedValue(normalizeLockStatus(nothingToPin)!);
  const ui = await open();
  expect(ui.button("Record them now")).toBeUndefined();
  expect(ui.text()).toContain("They cannot be recorded now: This PC has a mix of tool versions that NanoMuck has no name for. Only a named set can be recorded.");
});

it("opens the one import dialog from here, and says when the files cannot be listed", async () => {
  const ui = await open(false);
  await ui.press(ui.button("Share / import"));
  await ui.press(ui.button("Open a shared project (ZIP)…"));
  expect(ui.onWorkflow).toHaveBeenCalledExactlyOnceWith("file.import-bundle");
  await close();
  vi.mocked(declaredFiles).mockRejectedValue(new Error("The folder cannot be read."));
  expect((await open()).text()).toContain("could not be listed: The folder cannot be read.");
});
