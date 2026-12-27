// @vitest-environment jsdom
// Runtime setup on the whole App, with the service replaced: what is asked of it, and how often.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "./App";
import { daemonUpdates } from "./api/updatesClient";
import type { RuntimeSetupState } from "./types";

const h = vi.hoisted(() => {
  const calls: Record<string, unknown[][]> = {};
  const impl: Record<string, (...args: any[]) => unknown> = {};
  const api = new Proxy({} as Record<string, unknown>, {
    get: (_target, name: string) => (...args: unknown[]) => { (calls[name] ??= []).push(args); return impl[name] ? impl[name](...args) : new Promise(() => undefined); },
  });
  return { calls, impl, api, retry: vi.fn(), preflight: vi.fn(), readiness: vi.fn() };
});
vi.mock("./api/client", async importOriginal => ({ ...(await importOriginal<Record<string, unknown>>()), api: h.api }));
vi.mock("./runtime/useDaemon", () => ({ useDaemon: () => ({ connection: "connected", health: null, lastEvent: null, retry: h.retry, refreshHealth: async () => null }) }));
vi.mock("./api/readinessClient", async importOriginal => ({ ...(await importOriginal<Record<string, unknown>>()), getReadiness: h.readiness, getPreflight: h.preflight }));
vi.mock("@monaco-editor/react", () => ({ default: () => null }));
vi.mock("@xterm/xterm", () => ({ Terminal: class {} }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class {} }));

const record = (patch: Partial<RuntimeSetupState> = {}): RuntimeSetupState => ({ platform: "windows", supported: true, wslInstalled: true, distributionInstalled: false, distributionName: "NanoMuck",
  installLocation: null, status: "not_started", progress: 0, detail: "Choose where.", commands: [], logs: [], error: null, updatedAt: "2026-12-15T10:00:00Z", ...patch });
const tools = { ready: true, runtime: { type: "wsl", status: "available", detail: "" }, tools: [{ id: "yosys", name: "Yosys", domain: "digital", available: true, version: "1", detail: "" }], checks: [] };
const suggested = "C:\\Users\\ada\\AppData\\Local\\NanoMuck-Linux";
const roomy = "D:\\NanoMuck\\wsl";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let current: RuntimeSetupState;
/** In short steps: React shows what changed only at the end of each act(). */
const settle = async (ms: number) => { for (let passed = 0; passed < ms; passed += 250) await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(250, ms)); }); };
const start = async () => { root = createRoot(document.body.appendChild(document.createElement("div"))); await act(async () => root.render(<App />)); await settle(50); };
const count = (name: string) => h.calls[name]?.length ?? 0;
const dialog = () => document.querySelector(".runtime-setup");
const folder = () => document.querySelector<HTMLInputElement>(".runtime-path input")!;
const openDialog = async () => {
  const opener = [...document.querySelectorAll<HTMLElement>("button")].find(found => /runtime|set ?up/i.test(`${found.textContent} ${found.getAttribute("aria-label")}`) && !found.closest("[role=dialog]"))!;
  await act(async () => opener.click());
  await settle(50);
};

beforeEach(() => {
  vi.useFakeTimers();
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
  localStorage.clear();
  for (const key of Object.keys(h.calls)) delete h.calls[key];
  for (const key of Object.keys(h.impl)) delete h.impl[key];
  current = record();
  h.impl.runtimeSetupStatus = async () => current;
  h.impl.toolchainStatus = async () => tools;
  // The service's own report: it offers "Resume setup" for a setup that stopped or waits for a restart.
  h.readiness.mockReset().mockImplementation(async () => ({ overall: "blocked", ready: false, checkedAt: "", components: [{ id: "runtime", label: "", state: "blocked", summary: "", detail: "", evidence: [],
    actions: current.status === "reboot_required" ? [{ id: "runtime.resume", label: "Resume setup", kind: "open_runtime_setup" }] : [] }] }));
  h.preflight.mockReset().mockImplementation(async (location: string) => ({ checkedAt: "", location: location || roomy, suggestedLocation: suggested, alternativeLocation: roomy,
    minimumFreeBytes: 20 * 1024 ** 3, recommendedFreeBytes: 40 * 1024 ** 3, minimumDerivation: "", canStart: true, summary: "", checks: [] }));
});
afterEach(() => { act(() => root.unmount()); document.body.replaceChildren(); vi.useRealTimers(); });

it("fills in a folder on a drive with room when the person chose none", async () => {
  await start();
  expect(dialog()).toBeNull();                                     // nothing opens by itself on an ordinary start
  expect(count("runtimeSetupStatus")).toBe(0);                     // and nothing more is asked than before
  await openDialog();
  expect(h.preflight).toHaveBeenCalledWith("");
  expect(folder().value).toBe(roomy);
});

it("keeps a recorded folder and one the person typed", async () => {
  current = record({ status: "failed", installLocation: "E:\\linux", error: "x" });
  await start();
  await openDialog();
  expect(h.preflight).toHaveBeenCalledWith("E:\\linux");
  expect(folder().value).toBe("E:\\linux");
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(folder(), "F:\\mine"); folder().dispatchEvent(new Event("input", { bubbles: true })); });
  await act(async () => [...document.querySelectorAll("button")].find(found => found.textContent?.includes("Refresh"))!.click());
  await settle(50);
  expect(folder().value).toBe("F:\\mine");
});

it("asks only for the setup record while setup works, one question at a time, and for the tools once it ends", async () => {
  current = record({ status: "installing_toolchain", detail: "Installing base packages" });
  await start();
  const before = count("toolchainStatus");                          // the one question per connection
  await openDialog();
  expect(dialog()!.textContent).toContain("the basic Linux programs");
  expect(h.preflight).not.toHaveBeenCalled();
  let open = 0, most = 0;
  h.impl.runtimeSetupStatus = () => { open += 1; most = Math.max(most, open); return new Promise(resolve => window.setTimeout(() => { open -= 1; resolve(current); }, 7000)); };
  const asked = count("runtimeSetupStatus");
  await settle(40_000);                                             // a slow service: an answer takes 7 s, a question is due every 2 s
  expect(count("runtimeSetupStatus") - asked).toBeGreaterThanOrEqual(4);
  expect(most).toBe(1);
  expect(count("toolchainStatus")).toBe(before);
  current = record({ status: "ready", distributionInstalled: true, installLocation: roomy, detail: "WSL2 and the open-source EDA toolchain are ready." });
  h.impl.runtimeSetupStatus = async () => current;
  await settle(20_000);
  expect(count("toolchainStatus")).toBe(before + 1);
  expect(document.querySelector(".runtime-state strong")!.textContent).toBe("ready");
  expect(folder().value).toBe(roomy);
  const done = count("runtimeSetupStatus");
  await settle(20_000);
  expect(count("runtimeSetupStatus")).toBe(done);                   // and then nobody asks any more
});

it("opens once after the restart that setup asked for, and starts nothing", async () => {
  current = record({ status: "reboot_required", windowsRestarted: true, detail: "Windows has restarted. Choose Resume setup to continue." });
  await start();
  expect(dialog()!.textContent).toContain("Windows has restarted. Choose Resume setup to continue.");
  expect(count("startRuntimeSetup")).toBe(0);
  expect(document.activeElement).toBe(dialog()); // not the folder field: the next key would change the folder of the Linux disk
  act(() => root.unmount()); document.body.replaceChildren();
  await start();
  expect(dialog()).toBeNull();
});

it("is offered after that restart, not opened, while the person types", async () => {
  current = record({ status: "reboot_required", windowsRestarted: true, detail: "Windows has restarted. Choose Resume setup to continue." });
  let answer!: () => void;
  h.impl.runtimeSetupStatus = () => new Promise(resolve => { answer = () => resolve(current); });
  const whileTyping = async () => {
    await start();
    const field = document.querySelector<HTMLInputElement>(".create-card input")!;
    field.focus();
    await act(async () => answer());
    await settle(50);
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(field);
  };
  const again = () => { act(() => root.unmount()); document.body.replaceChildren(); };
  await whileTyping();
  again();
  await whileTyping(); // nobody took the offer: it is made again
  h.impl.runtimeSetupStatus = async () => current;
  await act(async () => [...document.querySelectorAll("button")].find(found => found.textContent === "Open Runtime setup")!.click());
  await settle(50);
  expect(dialog()!.textContent).toContain("Windows has restarted.");
  again();
  await start();
  expect(dialog()).toBeNull(); // once
});

it("does not open while the restart is still to come", async () => {
  current = record({ status: "reboot_required" });
  await start();
  expect(count("runtimeSetupStatus")).toBe(1);
  expect(dialog()).toBeNull();
});

// How a person sees that setup works, how far it is and when it has ended, also with its window closed.
const plan = (tools = "--full", sky = "--sky130") => [["wsl.exe", "--install", "--no-distribution"], ["wsl.exe", "--update"],
  ["wsl.exe", "--install", "Ubuntu-24.04", "--name", "NanoMuck", "--location", roomy], ["wsl.exe", "--exec", "bash", "provision-eda.sh", sky, tools]];
const working = (patch: Partial<RuntimeSetupState> = {}) => record({ status: "installing_distribution", detail: "Downloading Ubuntu into the selected location", commands: plan(), updatedAt: new Date().toISOString(), ...patch });
const ready = () => record({ status: "ready", distributionInstalled: true, installLocation: roomy, detail: "WSL2 and the open-source EDA toolchain are ready.", commands: plan() });
const bottom = () => document.querySelector("[data-testid=runtime-status]")!.textContent;
const message = () => document.querySelector(".toast.setup-end");
const press = async (name: string) => { await act(async () => [...document.querySelectorAll<HTMLElement>("button")].find(found => found.textContent?.trim() === name || found.getAttribute("aria-label") === name)!.click()); await settle(50); };
/** NanoMuck is closed and opened again. */
const reopen = async () => { act(() => root.unmount()); document.body.replaceChildren(); await start(); };

it("follows setup with its window closed, names the step at the bottom, and says once that it has ended", async () => {
  await start();
  await openDialog();
  h.impl.startRuntimeSetup = async () => current = working({ status: "starting", detail: "Requesting administrator approval for WSL setup…" });
  await press("Install runtime");
  expect(document.querySelector(".setup-now")!.textContent).toContain("Step 1 of 5: Check Windows");
  await press("Close dialog");
  expect(dialog()).toBeNull();
  current = working();
  await settle(6000);
  expect(bottom()).toBe("Setting up runtime, step 3 of 5");
  expect(message()).toBeNull();
  current = ready();
  const tools = count("toolchainStatus");
  await settle(6000);
  expect(message()!.textContent).toContain("Runtime setup is finished. The chip tools are ready.");
  expect(message()!.getAttribute("role")).toBe("status");
  expect(count("toolchainStatus")).toBe(tools + 1);
  const asked = count("runtimeSetupStatus");
  await settle(60_000);
  expect(message()).not.toBeNull();                                 // somebody who was away still finds it
  expect(count("runtimeSetupStatus")).toBe(asked);
  await press("Open Runtime setup");
  expect(dialog()!.textContent).toContain("make your first project");
  expect(message()).toBeNull();
  await press("Close dialog");
  await reopen();
  await settle(6000);
  expect(message()).toBeNull();                                     // once for each run
});

it("does not measure a finished setup by what the tools answered before it", async () => {
  const ten = Array.from({ length: 10 }, (_, index) => ({ id: `t${index}`, name: `T${index}`, domain: "digital", available: false, version: null, detail: "" }));
  h.impl.toolchainStatus = async () => ({ ...tools, ready: false, tools: ten });
  await start();
  await openDialog();
  h.impl.startRuntimeSetup = async () => current = working({ status: "starting", detail: "Checking WSL (can take a minute)" });
  await press("Install runtime");
  h.impl.toolchainStatus = () => new Promise(() => undefined);      // the tools take a while for their first answer
  current = working({ status: "verifying", detail: "Verifying the managed environment" });
  await settle(3000);
  // The end is known; the question that follows it takes a while.
  const end = ready();
  let asked = 0;
  h.impl.runtimeSetupStatus = () => asked++ ? new Promise(() => undefined) : Promise.resolve(end);
  await settle(3000);
  expect(asked).toBeGreaterThan(1);
  expect(document.querySelector(".runtime-state strong")!.textContent).toBe("ready");
  expect(dialog()!.textContent).not.toContain("did not answer");
});

it("looks at the PC again after each stop, and on Refresh", async () => {
  await start();
  await openDialog();
  const asked = h.preflight.mock.calls.length;
  h.impl.startRuntimeSetup = async () => current = record({ status: "failed", installLocation: roomy, detail: "Setup did not start.", error: "Drive C: had 465 MB free, and WSL, the part of Windows that runs Linux, alone needs more than that.", updatedAt: "2026-12-15T10:05:00Z" });
  await press("Install runtime");
  expect(h.preflight.mock.calls.length).toBe(asked + 1);
  h.impl.startRuntimeSetup = async () => current = { ...current, updatedAt: "2026-12-15T10:06:00Z" };
  await press("Resume setup");
  expect(h.preflight.mock.calls.length).toBe(asked + 2);
  await press("Refresh");
  expect(h.preflight.mock.calls.length).toBe(asked + 3);
});

it("goes on with the new folder after a stop at the recorded one", async () => {
  current = record({ status: "failed", installLocation: "D:\\nanomuck", error: "x" });
  await start();
  await openDialog();
  expect(folder().value).toBe("D:\\nanomuck");
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(folder(), "D:\\nanomuck-linux"); folder().dispatchEvent(new Event("input", { bubbles: true })); });
  const given: string[] = [];
  // Even a record that still names the old folder does not bring it back.
  h.impl.startRuntimeSetup = async (request: { installLocation: string }) => { given.push(request.installLocation); return current = { ...current, updatedAt: "2026-12-15T10:07:00Z" }; };
  await press("Resume setup");
  await press("Refresh");
  await press("Resume setup");
  expect(given).toEqual(["D:\\nanomuck-linux", "D:\\nanomuck-linux"]);
  expect(folder().value).toBe("D:\\nanomuck-linux");
});

it("says nothing beside its open window: that one shows the end", async () => {
  current = working();
  await start();
  await openDialog();
  current = record({ status: "failed", detail: "Runtime setup failed.", error: "Updating WSL failed with exit code 1" });
  await settle(6000);
  expect(dialog()!.textContent).toContain("Updating WSL failed with exit code 1");
  await press("Close dialog");
  await settle(1000);
  expect(message()).toBeNull();
});

it("follows a setup that this window did not start", async () => {
  current = working({ startedAt: null });
  h.readiness.mockImplementation(async () => { const state = current.status === "ready" ? "attention" : "working"; return { overall: state, ready: false, checkedAt: "", components: ["app", "daemon", "runtime", "tools", "pdk"].map(id => ({ id, label: "", state: id === "runtime" ? state : "ready", summary: "Setup is running", detail: "", evidence: [], actions: [] })) }; });
  await start();
  expect(bottom()).toBe("Setting up runtime, step 3 of 5");
  expect(dialog()).toBeNull();
  current = ready();
  await settle(6000);
  expect(message()!.textContent).toContain("Runtime setup is finished.");
});

it("says at the next start how a setup ended that went on without NanoMuck", async () => {
  current = working();
  await start();
  await openDialog();
  current = record({ status: "failed", detail: "Setup was interrupted.", error: "Setup stopped before it finished (the app, the service or the PC stopped)." });
  await reopen();
  await settle(1000);
  expect(message()!.textContent).toContain("Runtime setup has stopped before it was finished.");
  expect(message()!.getAttribute("role")).toBe("alert");
  await press("Dismiss");
  await reopen();
  await settle(1000);
  expect(message()).toBeNull();
});

it("asks for the restart that setup needs, and leaves the time after it to the setup window", async () => {
  current = working({ status: "installing_wsl", detail: "Installing Windows Subsystem for Linux" });
  await start();
  await openDialog();
  await press("Close dialog");
  current = record({ status: "reboot_required", detail: "Windows enabled WSL components." });
  await settle(6000);
  expect(message()!.textContent).toContain("Windows must restart before runtime setup can go on. Choose Restart, not Shut down. Then open NanoMuck again.");
  // NanoMuck was closed before it could say so, and Windows has restarted: the setup window opens, and nothing is said twice.
  await openDialog();
  current = working({ status: "installing_wsl" });
  await press("Refresh");
  current = record({ status: "reboot_required", windowsRestarted: true, detail: "Windows has restarted. Choose Resume setup to continue." });
  await reopen();
  await settle(1000);
  expect(dialog()!.textContent).toContain("Windows has restarted.");
  await press("Close dialog");
  await settle(1000);
  expect(message()).toBeNull();
});

it("waits with the end of setup while a dialog is open", async () => {
  current = working();
  await start();
  await openDialog();
  await press("Close dialog");
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "P", code: "KeyP", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })); });
  await settle(100);
  const open = () => document.querySelector("[role=dialog]");
  expect(open()).not.toBeNull();
  current = ready();
  await settle(6000);
  expect(message()).toBeNull();
  await act(async () => { open()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  await settle(1000);
  expect(open()).toBeNull();
  expect(message()).not.toBeNull();
});

it("says the end at the next start when a dialog hid it until NanoMuck was closed", async () => {
  current = working();
  await start();
  await openDialog();
  await press("Close dialog");
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "P", code: "KeyP", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })); });
  await settle(100);
  current = ready();
  await settle(6000);
  expect(document.querySelector("[role=dialog]")).not.toBeNull();
  expect(message()).toBeNull();
  await reopen();
  await settle(1000);
  expect(message()!.textContent).toContain("Runtime setup is finished.");
  await reopen();                                                   // shown now, so it is over
  await settle(1000);
  expect(message()).toBeNull();
});

it("does not call an old finished setup new", async () => {
  current = ready();
  await start();
  await openDialog();
  await press("Close dialog");
  await settle(6000);
  expect(message()).toBeNull();
});

it("asks what runs when setup starts and when it has ended, so closing NanoMuck can speak of it", async () => {
  const asked = vi.spyOn(daemonUpdates, "getActivity").mockResolvedValue({ idle: true, reasons: [], checkedAt: "" });
  try {
    await start();
    await openDialog();
    await settle(5000);
    const before = asked.mock.calls.length;
    await settle(10_000);
    expect(asked.mock.calls.length).toBe(before);
    h.impl.startRuntimeSetup = async () => current = working();
    await press("Install runtime");
    await settle(1000);
    expect(asked.mock.calls.length).toBe(before + 1);
    current = ready();
    await settle(6000);
    expect(asked.mock.calls.length).toBe(before + 2);
  } finally { asked.mockRestore(); }
});
