// @vitest-environment jsdom
// The service needs a moment to save the settings, and the form can be typed in meanwhile.
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import schema from "../../../schemas/project.schema.json";
import { api } from "../api/client";
import type { PortTiming } from "../ide/portTimes";
import type { ProjectInfo } from "../types";
import { click, mount, typeText } from "../ui/testing";
import { ProjectSettingsPanel, type SettingSchema } from "./ProjectSettingsPanel";

vi.mock("../api/client", () => ({ api: { settingsSchema: vi.fn(), openProject: vi.fn(), saveSettings: vi.fn(), projectModules: vi.fn(async () => null), portTiming: vi.fn(), usePortTiming: vi.fn() } }));
afterEach(() => { vi.clearAllMocks(); });
const times = { din: { minNs: 0, maxNs: 2 } }, FILE = "constraints/counter.sdc";
const project = (asic: object = {}, more: object = {}) => ({ root: "demo", descriptorPath: "demo/counter.nanomuck", descriptor: { schemaVersion: 1, name: "Demo", design: { top: "counter", sources: ["src/counter.sv"], testbenches: [] },
  simulation: { engine: "verilator", top: "counter_tb", trace: true }, asic: { flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 25 }, ...asic }, ...more } }) as unknown as ProjectInfo;
const field = (label: string) => document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
const button = (text: string) => [...document.querySelectorAll("button")].find(item => item.textContent === text)!;
const wait = (ms = 0) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
async function open(shown: ProjectInfo) {
  vi.mocked(api.settingsSchema).mockResolvedValue(schema as unknown as SettingSchema);
  vi.mocked(api.openProject).mockResolvedValue(shown);
  const seen: PortTiming = { top: "counter", ports: [{ name: "clk", direction: "input", range: "", width: 1 }, { name: "din", direction: "input", range: "", width: 1 }], clocks: ["clk"], unread: null, sdc: "create_clock\n", held: null, notes: [], wrong: null,
    build: { uses: "usual", file: FILE, asks: false, text: "The chip build does not use this table yet." } };
  vi.mocked(api.portTiming).mockResolvedValue(seen);
  await mount(<ProjectSettingsPanel project={shown} beforeSave={async () => {}} onSaved={async () => {}} onClose={() => {}} />);
  await wait(400);
}

it("keeps what is typed while a new circuit takes the size of the example away", async () => {
  await open(project({ dieArea: [0, 0, 100, 100] }));
  let answer!: () => void;
  vi.mocked(api.saveSettings).mockImplementation(async (from, descriptor) => { await new Promise<void>(resolve => { answer = resolve; }); return { ...from, descriptor }; });
  await typeText(field("design.top"), "cpu"); await click(button("Validate & apply"));
  await typeText(field("asic.clock.periodNs"), "30");
  await act(async () => answer()); await wait();
  expect([field("design.top").value, field("asic.clock.periodNs").value]).toEqual(["cpu", "30"]);
  await click(button("Validate & apply")); await act(async () => answer()); await wait();
  expect(vi.mocked(api.saveSettings).mock.calls[1]![1].asic).toEqual({ flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 30 } });
});

it("keeps what is typed while the table of times becomes the timing file", async () => {
  const shown = project({}, { digitalVerification: { constraints: { ioDelays: times } } });
  await open(shown);
  let answer!: () => void;
  vi.mocked(api.usePortTiming).mockImplementation(async (from, sent) => { const descriptor = sent as ProjectInfo["descriptor"]; await new Promise<void>(resolve => { answer = resolve; }); return { path: FILE, trashed: null, project: { ...from, descriptor: { ...descriptor, asic: { ...descriptor.asic!, sdc: FILE } } } }; });
  await click(button("Use these times in the chip build"));
  await typeText(field("asic.clock.periodNs"), "30");
  await act(async () => answer()); await wait();
  expect([field("asic.clock.periodNs").value, field("asic.sdc").value]).toEqual(["30", FILE]);
});
