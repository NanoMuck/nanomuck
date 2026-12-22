// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { signalDefaults } from "../ide/signalHandoff";
import type { ProjectInfo } from "../types";
import { click, describedBy, mount, typeText } from "../ui/testing";
import { SignalToAnalogDialog } from "./SignalToAnalogDialog";

vi.mock("../api/client", () => ({ HTTP_BASE: "", api: { exportSignalHandoff: vi.fn() } }));
vi.mock("../ide/signalHandoff", async original => ({ ...await original<typeof import("../ide/signalHandoff")>(), signalDefaults: vi.fn() }));

const project = { root: "/lab", descriptorPath: "/lab/lab.sbproj", descriptor: { name: "lab", analog: { engine: "ngspice", netlist: "analog/rc.cir" } } } as ProjectInfo;
const run = { job: "sim-new", artifactPath: ".wafersmith/runs/sim-new/trace.vcd", name: "trace.vcd" };
const made = { includePath: ".wafersmith/handoffs/ab/signals.cir", manifestPath: ".wafersmith/handoffs/ab/handoff.json", nodes: ["COUNT_0"], digitalDurationSeconds: "0.000001" };
const line = '.include ".wafersmith/handoffs/ab/signals.cir"';

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(signalDefaults).mockResolvedValue({ highVolts: 5, run, signals: [{ name: "top.count", width: 4 }, { name: "top.clk", width: 1 }], more: 0 });
  vi.mocked(api.exportSignalHandoff).mockResolvedValue(made);
});
async function open(props: Partial<Parameters<typeof SignalToAnalogDialog>[0]> = {}) {
  const calls = { onClose: vi.fn(), beforeAction: vi.fn(async () => {}), onAddLine: vi.fn(async () => {}) };
  await mount(<SignalToAnalogDialog project={project} {...calls} {...props} />);
  await act(async () => {});
  const field = (label: string) => document.getElementById([...document.querySelectorAll("label")].find(node => node.textContent!.startsWith(label))!.htmlFor) as HTMLInputElement;
  const button = (text: string) => [...document.querySelectorAll("button")].find(node => node.textContent === text)!;
  return { ...calls, field, button, text: () => document.querySelector('[role="dialog"]')!.textContent! };
}

it("knows signal, run, voltage and name when it is opened from a wave, and adds the line", async () => {
  const ui = await open({ signal: { path: "top.count[0]", width: 1, job: "sim-1", artifactPath: "a/trace.vcd" } });
  expect(signalDefaults).toHaveBeenCalledWith("/lab/lab.sbproj", { job: "sim-1", artifactPath: "a/trace.vcd" });
  expect(ui.text()).toContain("top.count[0]");
  expect([ui.field("Name in the circuit").value, ui.field("Voltage of a 1").value, ui.field("Voltage of a 0").value, ui.field("Time of an edge").value]).toEqual(["COUNT_0", "5", "0", "1p"]);
  await click(ui.button("Make the source"));
  expect(ui.beforeAction).toHaveBeenCalledOnce();
  expect(api.exportSignalHandoff).toHaveBeenCalledExactlyOnceWith({ descriptorPath: "/lab/lab.sbproj", sourceJob: "sim-new", artifactPath: run.artifactPath, mappings: [{ signal: "top.count[0]", node: "COUNT_0", low: 0, high: 5, transitionSeconds: 1e-12 }] });
  expect(ui.text()).toContain("The source is ready");
  expect(ui.text()).toContain("COUNT_0");
  expect(ui.text()).toContain("1 µs");
  expect(ui.text()).toContain(line);
  expect(ui.text()).toContain("Add this line to rc.cir?");
  await click(ui.button("Add the line"));
  expect(ui.onAddLine).toHaveBeenCalledExactlyOnceWith("analog/rc.cir", line);
  expect(ui.onClose).toHaveBeenCalledOnce();
});

it("opened without a signal takes the newest run and offers its signals", async () => {
  const ui = await open();
  expect(signalDefaults).toHaveBeenCalledWith("/lab/lab.sbproj", undefined);
  const signal = ui.field("Signal"), choices = [...document.getElementById(signal.getAttribute("list")!)!.querySelectorAll("option")];
  expect(choices.map(one => one.value)).toEqual(["top.count", "top.clk"]);
  expect(describedBy(ui.button("Make the source")).join()).toContain("Choose a signal");
  await typeText(signal, "top.count");
  expect(ui.field("Name in the circuit").value).toBe("COUNT");
  expect(ui.text()).toContain("COUNT_0, COUNT_1, COUNT_2, COUNT_3");
  // A name that was typed stays when the signal changes.
  await typeText(ui.field("Name in the circuit"), "TRIM");
  await typeText(signal, "top.clk");
  expect(ui.field("Name in the circuit").value).toBe("TRIM");
});

it("leaves the voltage empty when the project does not say it, and asks for it", async () => {
  vi.mocked(signalDefaults).mockResolvedValue({ highVolts: null, run, signals: [], more: 0 });
  const ui = await open({ signal: { path: "clk", width: 1, job: "sim-1", artifactPath: "t.vcd" } });
  const send = () => ui.button("Make the source"), why = () => describedBy(send()).join(" ");
  expect(ui.field("Voltage of a 1").value).toBe("");
  expect(why()).toContain("Voltage of a 1");
  await typeText(ui.field("Voltage of a 1"), "1,000");
  expect(why()).toContain("can mean 1 or 1000");
  await typeText(ui.field("Voltage of a 1"), "0");
  expect(why()).toContain("must be larger than");
  await typeText(ui.field("Voltage of a 1"), "3,3");
  await typeText(ui.field("Time of an edge"), "0");
  expect(why()).toContain("more than 0");
  await typeText(ui.field("Time of an edge"), "1n");
  await typeText(ui.field("Name in the circuit"), "2x");
  expect(why()).toContain("begins with a letter");
  await typeText(ui.field("Name in the circuit"), "X2");
  await click(send());
  expect(vi.mocked(api.exportSignalHandoff).mock.calls[0]![0]).toMatchObject({ mappings: [{ node: "X2", high: 3.3, transitionSeconds: 1e-9 }] });
});

it.each([
  ["no passed run", undefined, null, "No digital simulation has passed and recorded a wave yet"],
  ["a wave of something else", { path: "clk", width: 1, job: "lint-1", artifactPath: "t.vcd" }, null, "This wave is not from a digital simulation that passed"],
  ["too many wires", { path: "bus", width: 33, job: "sim-1", artifactPath: "t.vcd" }, run, "bus has 33 wires; at most 32"],
])("says what is missing: %s", async (_name, signal, recorded, sentence) => {
  vi.mocked(signalDefaults).mockResolvedValue({ highVolts: 1.8, run: recorded, signals: [], more: 0 });
  const ui = await open({ signal });
  expect(`${ui.text()} ${describedBy(ui.button("Make the source")).join()}`).toContain(sentence);
  await click(ui.button("Make the source"));
  expect(api.exportSignalHandoff).not.toHaveBeenCalled();
});

it("keeps what was typed when the service refuses, and without a circuit file offers only the line", async () => {
  vi.mocked(api.exportSignalHandoff).mockRejectedValueOnce(new Error("clk: the value is unknown (x) at 40 ns"));
  const ui = await open({ onAddLine: undefined, signal: { path: "clk", width: 1, job: "sim-1", artifactPath: "t.vcd" } });
  await typeText(ui.field("Name in the circuit"), "CLOCK");
  await click(ui.button("Make the source"));
  await act(async () => {});
  expect(ui.text()).toContain("unknown (x) at 40 ns");
  expect(ui.field("Name in the circuit").value).toBe("CLOCK");
  await click(ui.button("Make the source"));
  expect(ui.text()).toContain(line);
  expect([...document.querySelectorAll("button")].some(node => node.textContent!.startsWith("Add the line"))).toBe(false);
  expect(ui.button("Copy the line")).toBeTruthy();
});
