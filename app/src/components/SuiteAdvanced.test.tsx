// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { ProjectInfo } from "../types";
import { describedBy, typeText } from "../ui/testing";
import { SuiteAdvanced } from "./SuiteAdvanced";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock("../api/client", () => ({ api: { prepareAiFile: vi.fn(), approveAiFile: vi.fn(), rejectAiFile: vi.fn(), startSta: vi.fn(), exportSignalHandoff: vi.fn() } }));
const project = { root: "/lab", descriptorPath: "/lab/lab.sbproj", descriptor: { name: "lab", design: { top: "counter" } } } as ProjectInfo;
async function setup(mode: "tools" | "ai") {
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
  const tools = await setup("tools");
  try { expect(tools.button("Open native GTKWave").disabled).toBe(true); }
  finally { await tools.close(); }
});
it("requires trusted input consent for OpenSTA and sends explicit inputs", async () => {
  const ui = await setup("tools");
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
it("exports explicit recorded signal mapping without launching SPICE", async () => {
  const ui = await setup("tools");
  vi.mocked(api.exportSignalHandoff).mockResolvedValue({ includePath: ".wafersmith/handoffs/test/signals.cir", manifestPath: ".wafersmith/handoffs/test/handoff.json" });
  try {
    expect(ui.button("Export SPICE signal include").disabled).toBe(true);
    await ui.set("VCD or FST path", "chip.vcd");
    await ui.set("Simulation run ID", "sim-recorded");
    await ui.set("Hierarchical scalar signal", "TOP.dut.enable");
    await ui.set("High voltage (V)", "3.3");
    await act(async () => ui.button("Export SPICE signal include").click());
    expect(api.exportSignalHandoff).toHaveBeenCalledWith(expect.objectContaining({ sourceJob: "sim-recorded", artifactPath: "chip.vcd", mappings: [{ signal: "TOP.dut.enable", node: "DIGITAL_IN", low: 0, high: 3.3, transitionSeconds: 1e-12 }] }));
    expect(ui.host.textContent).toContain('.include "../../handoffs/test/signals.cir"');
    expect(api.startSta).not.toHaveBeenCalled();
  } finally { await ui.close(); }
});
it("launches native GTKWave only on explicit valid-waveform action", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host), onNative = vi.fn(), beforeAction = vi.fn(async () => {});
  try {
    await act(async () => root.render(<SuiteAdvanced project={project} mode="tools" beforeAction={beforeAction} onNative={onNative} />));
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

it("reads voltages and the transition time as SPICE numbers and says why a signal cannot be exported", async () => {
  const ui = await setup("tools");
  vi.mocked(api.exportSignalHandoff).mockResolvedValue({ includePath: ".wafersmith/handoffs/test/signals.cir", manifestPath: ".wafersmith/handoffs/test/handoff.json" });
  const field = (label: string) => ui.host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  const type = (label: string, value: string) => typeText(field(label), value);
  const send = () => ui.button("Export SPICE signal include");
  const why = () => describedBy(send()).join(" ");
  const transition = "Transition time (s), for example 1n";
  try {
    expect(why()).toBe("Enter the run ID of a passed simulation.");
    await type("Simulation run ID", "sim-recorded");
    await type("Hierarchical scalar signal", "TOP.dut.enable");
    expect(why()).toContain("VCD");
    await ui.set("VCD or FST path", "chip.vcd");
    await type("High voltage (V)", "1,000");
    expect(why()).toContain('High voltage (V): "1,000" can mean 1 or 1000.');
    expect(describedBy(field("High voltage (V)")).join()).toContain('"1,000" can mean 1 or 1000.');
    expect(send().disabled).toBe(true);
    await type("High voltage (V)", "0");
    expect(why()).toBe("High voltage must be larger than low voltage.");
    await type("High voltage (V)", "3,3");
    await type(transition, "0");
    expect(why()).toBe("Transition time must be more than 0.");
    await type(transition, "1n");
    await act(async () => send().click());
    expect(api.exportSignalHandoff).toHaveBeenCalledWith(expect.objectContaining({ mappings: [{ signal: "TOP.dut.enable", node: "DIGITAL_IN", low: 0, high: 3.3, transitionSeconds: 1e-9 }] }));
  } finally { await ui.close(); }
});
