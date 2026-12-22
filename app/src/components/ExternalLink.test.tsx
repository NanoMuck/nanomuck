// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ExternalLink } from "./ExternalLink";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root, host: HTMLElement;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); Object.assign(window, { __TAURI_INTERNALS__: {} }); invoke.mockReset(); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__; });
const show = (url: string) => act(async () => root.render(<ExternalLink url={url} label="Verilator guide" arrow />));
const press = async () => { const event = new MouseEvent("click", { bubbles: true, cancelable: true }); await act(async () => { host.querySelector("a")!.dispatchEvent(event); }); await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); return event; };

it("a known page opens in the browser, and the window itself goes nowhere", async () => {
  invoke.mockResolvedValue(undefined);
  await show("https://verilator.org/guide/latest/");
  expect(host.textContent).toBe("Verilator guide ↗");
  expect((await press()).defaultPrevented).toBe(true);
  expect(invoke).toHaveBeenCalledWith("open_web", { address: "https://verilator.org/guide/latest/" });
});

it("when the browser does not open, the address is there to copy", async () => {
  invoke.mockRejectedValue("no browser");
  await show("https://verilator.org/guide/latest/");
  await press();
  expect(host.querySelector('[role="status"]')!.textContent).toContain("The browser did not open.");
  expect(host.querySelector("code")!.textContent).toBe("https://verilator.org/guide/latest/");
  expect(host.querySelector('button[aria-label="Copy link: Verilator guide"]')).not.toBeNull();
});

it.each(["https://example.com/x", "http://verilator.org/", "https://verilator.org.example.com/", "https://me@verilator.org/", "javascript:alert(1)"])("an unknown address is never opened, only copied: %s", async url => {
  await show(url);
  expect(host.querySelector("a")).toBeNull();
  expect(host.querySelector("button")!.textContent).toBe("Copy link");
});

it("in a browser it is a plain link", async () => {
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  await show("https://example.com/x");
  expect(host.querySelector("a")!.target).toBe("_blank");
});
