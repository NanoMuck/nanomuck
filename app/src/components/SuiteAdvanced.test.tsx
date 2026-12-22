// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { api } from "../api/client";
import { signalDefaults } from "../ide/signalHandoff";
import type { ProjectInfo } from "../types";
import { SuiteAdvanced } from "./SuiteAdvanced";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock("../api/client", () => ({ HTTP_BASE: "", api: { prepareAiFile: vi.fn(), approveAiFile: vi.fn(), rejectAiFile: vi.fn(), startSta: vi.fn(), exportSignalHandoff: vi.fn() } }));
vi.mock("../ide/signalHandoff", async original => ({ ...await original<typeof import("../ide/signalHandoff")>(), signalDefaults: vi.fn(async () => ({ highVolts: 1.8, run: null, signals: [], more: 0 })) }));
const project = { root: "/lab", descriptorPath: "/lab/lab.sbproj", descriptor: { name: "lab", design: { top: "counter" } } } as ProjectInfo;
async function setup(mode: "ai" | "timing" | "waves" | "signal") {
  vi.clearAllMocks();
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host), beforeAction = vi.fn(async () => {});
  await act(async () => root.render(<SuiteAdvanced project={project} mode={mode} beforeAction={beforeAction} />));
  const button = (text: string) => [...host.querySelectorAll("button")].find(node => node.textContent === text)!;
  const set = async (label: string, value: string) => act(async () => {
    const input = [...host.querySelectorAll("label")].find(node => node.textContent === label)!.querySelector<HTMLInputElement | HTMLTextAreaElement>("input,textarea")!;
    Object.getOwnPropertyDescriptor(input instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return { host, button, set, beforeAction, close: async () => { await act(async () => root.unmount()); host.remove(); } };
}
it("prepares visible diff without writing, then requires separate exact approval", async () => {
  const ui = await setup("ai");
  vi.mocked(api.prepareAiFile).mockResolvedValue({ id: "proposal", diff: "+reviewed source", warning: "Unverified" });
  vi.mocked(api.approveAiFile).mockResolvedValue({ recovery: ".wafersmith/ai-actions/proposal.json" });
  try {
    await ui.set("Existing source path", "src/counter.sv"); await ui.set("Proposed replacement text", "reviewed source");
    await act(async () => ui.button("Prepare diff — no changes").click());
    expect(api.approveAiFile).not.toHaveBeenCalled();
    expect(ui.host.textContent).toContain("+reviewed source");
    await act(async () => ui.button("Approve this exact file change").click());
    expect(api.approveAiFile).toHaveBeenCalledWith("proposal");
    expect(ui.host.textContent).toContain("Recovery:");
    expect(ui.beforeAction).toHaveBeenCalledTimes(2);
  } finally { await ui.close(); }
});
it("rejects without applying and does not imply GTKWave is integrated", async () => {
  const ui = await setup("ai");
  vi.mocked(api.prepareAiFile).mockResolvedValue({ id: "rejected", diff: "-old", warning: "Unverified" });
  try {
    await ui.set("Existing source path", "src/counter.sv");
    await act(async () => ui.button("Prepare diff — no changes").click());
    await act(async () => ui.button("Reject proposal").click());
    expect(api.rejectAiFile).toHaveBeenCalledWith("rejected");
    expect(api.approveAiFile).not.toHaveBeenCalled();
  } finally { await ui.close(); }
  const tools = await setup("waves");
  try { expect(tools.button("Open native GTKWave").disabled).toBe(true); }
  finally { await tools.close(); }
});
it("requires trusted input consent for OpenSTA and sends explicit inputs", async () => {
  const ui = await setup("timing");
  vi.mocked(api.startSta).mockResolvedValue({ id: "sta-test" } as Awaited<ReturnType<typeof api.startSta>>);
  try {
    await ui.set("Gate netlist", "mapped.nl.v"); await ui.set("Liberty files (one per line)", "cells.lib\nother.lib"); await ui.set("SDC constraints", "constraints/design.sdc");
    expect(ui.button("Run standalone timing").disabled).toBe(true);
    await act(async () => ui.host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await act(async () => ui.button("Run standalone timing").click());
    expect(api.startSta).toHaveBeenCalledWith(expect.objectContaining({ netlist: "mapped.nl.v", liberty: ["cells.lib", "other.lib"], trustedInputs: true }));
    expect(ui.host.textContent).toContain("Timing run sta-test");
  } finally { await ui.close(); }
});
it("opens the dialog for a digital signal, which asks for no run and no path", async () => {
  const ui = await setup("signal");
  try {
    for (const typed of ["Simulation run ID", "Hierarchical scalar signal"]) expect(ui.host.textContent).not.toContain(typed);
    await act(async () => ui.button("Use a digital signal in an analog circuit…").click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Use a digital signal in an analog circuit");
    expect(signalDefaults).toHaveBeenCalledWith("/lab/lab.sbproj", undefined);
    await act(async () => [...dialog.querySelectorAll("button")].find(node => node.textContent === "Cancel")!.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(api.startSta).not.toHaveBeenCalled();
  } finally { await ui.close(); }
});
it("launches native GTKWave only on explicit valid-waveform action", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host), onNative = vi.fn(), beforeAction = vi.fn(async () => {});
  try {
    await act(async () => root.render(<SuiteAdvanced project={project} mode="waves" beforeAction={beforeAction} onNative={onNative} />));
    const button = [...host.querySelectorAll("button")].find(node => node.textContent === "Open native GTKWave")!;
    const input = [...host.querySelectorAll("label")].find(node => node.textContent === "VCD or FST path")!.querySelector("input")!;
    expect(button.disabled).toBe(true);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "outputs/trace.fst");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onNative).not.toHaveBeenCalled();
    await act(async () => button.click());
    expect(beforeAction).toHaveBeenCalledOnce();
    expect(onNative).toHaveBeenCalledWith("outputs/trace.fst");
  } finally { await act(async () => root.unmount()); host.remove(); }
});
