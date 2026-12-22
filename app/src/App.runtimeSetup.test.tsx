// @vitest-environment jsdom
// Runtime setup on the whole App, with the service replaced: what is asked of it, and how often.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "./App";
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
  expect(dialog()!.textContent).toContain("Installing base packages");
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
