// @vitest-environment jsdom
// "Open clock settings" ends in the table with the clock of each input, not at the closed top of a long page.
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import schema from "../../../schemas/project.schema.json";
import { api } from "../api/client";
import type { DesignPort, PortTiming } from "../ide/portTimes";
import type { Job, ProjectInfo } from "../types";
import { mount } from "../ui/testing";
import { CharacterizationPanel } from "./CharacterizationPanel";
import { ProjectSettingsPanel, type SettingSchema } from "./ProjectSettingsPanel";

vi.mock("../api/client", () => {
  const ready = async () => ({ name: "tool", available: true, version: null, detail: "" });
  return { api: { artifactUrl: () => "report", settingsSchema: vi.fn(), openProject: vi.fn(), saveSettings: vi.fn(), projectModules: vi.fn(async () => null), portTiming: vi.fn(), listJobs: vi.fn(), signoff: vi.fn(async () => null),
    verilatorStatus: ready, yosysStatus: ready, ngspiceStatus: ready, caceStatus: ready, health: async () => ({ runtime: { type: "wsl", status: "available", detail: "" } }) } };
});
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const project = (digitalVerification?: object) => ({ root: "demo", descriptorPath: "demo/cpu.nanomuck", descriptor: { schemaVersion: 1, name: "Cpu", design: { top: "cpu", sources: ["src/cpu.v"], testbenches: [] },
  simulation: { engine: "verilator", top: "cpu_tb", trace: true }, ...(digitalVerification && { digitalVerification }) } }) as unknown as ProjectInfo;
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

/** What the button of a finished clock review asks for. */
async function asked(): Promise<[string, string?]> {
  vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ memories: [], items: [{ severity: "info", text: "No clock is named for 1 input: button.", file: null, line: null, todo: "Name it.", code: "input" }] }) }));
  vi.mocked(api.listJobs).mockResolvedValue([{ id: "cdc-1", kind: "digital_verification", status: "succeeded", stage: "done", projectRoot: "demo", createdAt: "2026-12-01T00:00:00Z", logs: [], artifacts: [{ name: "cdc-report.json", path: "a" }] } as unknown as Job]);
  const onSettings = vi.fn();
  const { rerender } = await mount(<CharacterizationPanel embedded project={project({ cdc: { inputDomains: {} } })} onSettings={onSettings} beforeRun={vi.fn()} onOutput={vi.fn()} onSource={vi.fn()} onNative={vi.fn()} onTimingNative={vi.fn()} />);
  await wait(10);
  await act(async () => { [...document.querySelectorAll("button")].find(item => item.textContent === "Open clock settings")!.click(); });
  await rerender(null);
  return onSettings.mock.calls[0] as [string, string?];
}

it.each([["the table is there", { cdc: { inputDomains: {} } }, "digitalVerification.cdc.inputDomains"], ["the clock review is not set up yet", { formal: { sources: [] } }, "digitalVerification.cdc"]])("goes to the clocks of the inputs: %s", async (_case, verification, wanted) => {
  const [section, field] = await asked();
  vi.mocked(api.settingsSchema).mockResolvedValue(schema as unknown as SettingSchema);
  vi.mocked(api.openProject).mockResolvedValue(project(verification));
  // Reading the ports takes longer than reading the settings.
  const seen: PortTiming = { top: "cpu", ports: ["clk", "rst", "button"].map((name): DesignPort => ({ name, direction: "input", range: "", width: 1 })), clocks: ["clk"], unread: null, sdc: "", held: null, notes: [], wrong: null, build: null };
  vi.mocked(api.portTiming).mockImplementation(() => new Promise(resolve => setTimeout(() => resolve(seen), 900)));
  await mount(<ProjectSettingsPanel project={project(verification)} initialSection={section} initialField={field} beforeSave={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} />);
  await wait(2000);
  expect(document.activeElement!.closest<HTMLElement>("[data-setting]")?.dataset.setting).toBe(wanted);
});
