// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { ProjectInfo } from "../types";
import { CrossProbePanel } from "./CrossProbePanel";

vi.mock("../api/client", () => ({ api: { crossProbe: vi.fn() } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const project = { root: "/p", descriptorPath: "/p/p.sbproj", descriptor: { name: "P" } } as unknown as ProjectInfo;
type Found = Awaited<ReturnType<typeof api.crossProbe>>;
const found = (net: string): Found => ({ signal: net, net, note: "Exact names only.",
  references: [{ path: "src/top.sv", line: 7, text: `wire ${net};`, nativeTool: "magic" }] });
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (reason: unknown) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }

let root: Root | null = null;
const host = () => document.body; // the dialog form renders in a portal on the body, the tile form in the mount node
async function render(element: React.ReactElement) {
  if (!root) { const node = document.createElement("div"); document.body.append(node); root = createRoot(node); }
  await act(async () => { root!.render(element); });
}
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; vi.clearAllMocks(); document.body.innerHTML = ""; });

describe("cross-probe", () => {
  it("shows only the latest search when an older answer arrives last", async () => {
    const slow = deferred<Found>(); const fast = deferred<Found>();
    vi.mocked(api.crossProbe).mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise);
    const onSelect = vi.fn();
    const props = { project, onClose: vi.fn(), onSource: vi.fn(), onNative: vi.fn(), onSelect };
    await render(<CrossProbePanel {...props} signal="old_net" />);
    expect(host().textContent).toContain("Searching the design for “old_net”");
    await render(<CrossProbePanel {...props} signal="new_net" />);
    expect(host().querySelector<HTMLInputElement>('input[aria-label="Signal or net"]')!.value).toBe("new_net");
    await act(async () => { fast.resolve(found("new_net")); });
    await act(async () => { slow.resolve(found("old_net")); });
    expect(host().querySelector('[aria-label="References"] strong')!.textContent).toBe("new_net");
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("new_net");
  });

  it("drops an in-flight search when the signal is cleared", async () => {
    const pending = deferred<Found>();
    vi.mocked(api.crossProbe).mockReturnValueOnce(pending.promise);
    const onSelect = vi.fn();
    const props = { project, onClose: vi.fn(), onSource: vi.fn(), onNative: vi.fn(), onSelect };
    await render(<CrossProbePanel {...props} signal="acc" />);
    expect(host().querySelector('[role="status"]')).not.toBeNull();
    await render(<CrossProbePanel {...props} signal="" />);
    expect(host().querySelector('[role="status"]')).toBeNull();                  // no stale "Searching…"
    expect(host().querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false);
    await act(async () => { pending.resolve(found("acc")); });
    expect(host().querySelector('[aria-label="References"]')).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
    const failing = deferred<Found>();
    vi.mocked(api.crossProbe).mockReturnValueOnce(failing.promise);
    await render(<CrossProbePanel {...props} signal="acc" />);
    await render(<CrossProbePanel {...props} signal="" />);
    await act(async () => { failing.reject(new Error("late failure")); });
    expect(host().querySelector('[role="alert"]')).toBeNull();
  });

  it("explains an empty search and offers a retry after an error", async () => {
    vi.mocked(api.crossProbe).mockRejectedValueOnce(new Error("Project files could not be read"));
    await render(<CrossProbePanel project={project} signal="" onClose={vi.fn()} onSource={vi.fn()} onNative={vi.fn()} />);
    await act(async () => { host().querySelector<HTMLFormElement>("form")!.requestSubmit(); });
    expect(host().querySelector('[role="alert"]')!.textContent).toContain("Type a signal or net name first");
    expect(api.crossProbe).not.toHaveBeenCalled();
    const input = host().querySelector<HTMLInputElement>('input[aria-label="Signal or net"]')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "acc"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => { host().querySelector<HTMLFormElement>("form")!.requestSubmit(); });
    expect(host().querySelector('[role="alert"]')!.textContent).toContain("Project files could not be read");
    vi.mocked(api.crossProbe).mockResolvedValueOnce(found("acc"));
    await act(async () => { [...host().querySelectorAll("button")].find(item => item.textContent === "Try again")!.click(); });
    expect(host().querySelector('[aria-label="References"]')).not.toBeNull();
  });

  it("stays open when embedded and closes after navigating as a dialog", async () => {
    vi.mocked(api.crossProbe).mockResolvedValue(found("acc"));
    const onClose = vi.fn(); const onSource = vi.fn(); const onNative = vi.fn();
    await render(<CrossProbePanel project={project} signal="acc" embedded onClose={onClose} onSource={onSource} onNative={onNative} />);
    expect(host().querySelector('[role="dialog"]')).toBeNull();
    await act(async () => { [...host().querySelectorAll("button")].find(item => item.textContent === "src/top.sv:7")!.click(); });
    expect(onSource).toHaveBeenCalledWith("src/top.sv", 7);
    expect(onClose).not.toHaveBeenCalled();
    await render(<CrossProbePanel project={project} signal="acc2" onClose={onClose} onSource={onSource} onNative={onNative} />);
    await act(async () => { [...host().querySelectorAll("button")].find(item => item.textContent === "Highlight in magic")!.click(); });
    expect(onNative).toHaveBeenCalledWith("magic", "src/top.sv", "acc");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
