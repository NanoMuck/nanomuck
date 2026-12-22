// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type { MaskSet, ProcessDoc } from "../../api/mntClient";
import type { ProjectInfo } from "../../types";
import { click, mount, typeText } from "../../ui/testing";

const service = { materials: vi.fn(), showcase: vi.fn(), process: vi.fn(), createProcess: vi.fn(), saveProcess: vi.fn(), simulate: vi.fn(), masks: vi.fn(), maskLibrary: vi.fn(), previewMasks: vi.fn(), saveMasks: vi.fn(), exportMasks: vi.fn(), runs: vi.fn(), createRun: vi.fn() };
vi.mock("../../api/mntClient", async importOriginal => ({ ...(await importOriginal<typeof import("../../api/mntClient")>()), mntApi: service }));
const { MntWorkbench } = await import("./MntWorkbench");

const project = { root: "/lab", descriptorPath: "/lab/film.sbproj", descriptor: { name: "Film" } } as unknown as ProjectInfo;
const maskset = { schemaVersion: 1, id: "m", name: "Masks", revision: "0.1.0", layers: [], devices: [], rules: [] } as unknown as MaskSet;
const process = { schemaVersion: 1, id: "p", name: "Beam", revision: "0.1.0", substrate: { material: "si", thicknessUm: 525 }, cut: { lengthUm: 10, columns: 100 }, masks: [], steps: [] } as unknown as ProcessDoc;
const state = { configured: true, path: "mnt/process.json", process, sha256: "p1", digest: "d" };
const onSaved = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  service.materials.mockResolvedValue({ note: "", materials: [] });
  service.showcase.mockResolvedValue({ projects: [{ id: "beam", number: 1, title: "Beam", teaches: "", milestone: 1, summary: "", calculators: [], maskDevices: [], evaluations: [], hasProcess: true }] });
  service.process.mockResolvedValue({ configured: false, path: "mnt/process.json" });
  service.createProcess.mockResolvedValue(state);
  service.saveProcess.mockImplementation(async (_path: string, next: ProcessDoc) => ({ ...state, process: next, sha256: "p2" }));
  service.simulate.mockResolvedValue({ lengthUm: 10, zMinNm: -10, zMaxNm: 10, digest: "d", scope: "", label: "formula", steps: [] });
  service.masks.mockResolvedValue({ configured: true, maskset, sha256: "m1" });
  service.maskLibrary.mockResolvedValue({ devices: [] });
  service.previewMasks.mockResolvedValue({ layers: [], checks: [], warnings: [], devices: [], wafer: null, tool: "KLayout" });
  service.saveMasks.mockImplementation(async (_path: string, next: MaskSet) => ({ configured: true, maskset: next, sha256: "m2" }));
  service.exportMasks.mockResolvedValue({ id: "e", artifacts: [{ name: "maskset.gds", path: "runs/e/maskset.gds" }], checks: [], gdsSha256: "0123456789abcdef", readbackIdentical: true });
  service.runs.mockResolvedValue({ cards: [] });
  service.createRun.mockResolvedValue({ card: { id: "r", title: "First", samples: [], processRevision: "0.1.0", processDigest: "d", createdAt: "2026-12-18T10:00:00+00:00", rows: [] }, sha256: "r1", outOfDate: false, progress: {} });
});

const button = (text: string) => [...document.querySelectorAll("button")].find(item => item.textContent === text)!;
const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); });
const press = async (text: string) => { expect(button(text).disabled).toBe(false); await click(button(text)); await settle(); };
async function open(section?: string) {
  await mount(<MntWorkbench project={project} onSaved={onSaved} />);
  await settle();
  if (section) await press(section);
  expect(onSaved).not.toHaveBeenCalled(); // looking changes nothing
}

it("an example project that was started, and an empty process, are told to the project", async () => {
  await open();
  await press("Start with this process");
  expect(onSaved).toHaveBeenCalledTimes(1);
  await press("Create an empty process");
  expect(onSaved).toHaveBeenCalledTimes(2);
});

it("a saved process is told once, a refused one is not", async () => {
  service.process.mockResolvedValue(state);
  await open("Process");
  await typeText(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Process JSON"]')!, JSON.stringify({ ...process, name: "Bridge" }));
  service.saveProcess.mockRejectedValueOnce(new Error("The process changed on disk."));
  await press("Save as a new revision");
  expect(onSaved).not.toHaveBeenCalled();
  await press("Save as a new revision");
  expect(onSaved).toHaveBeenCalledTimes(1);
});

it("a saved mask set and an exported one are told", async () => {
  await open("Masks");
  await press("Export GDS and read back");
  expect(onSaved).toHaveBeenCalledTimes(1);
  await typeText(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Mask set JSON"]')!, JSON.stringify({ ...maskset, name: "Wide" }));
  await press("Save mask set");
  expect(onSaved).toHaveBeenCalledTimes(2);
});

it("a new run card is told", async () => {
  await open("Make");
  await press("New run card from the process");
  expect(onSaved).toHaveBeenCalledTimes(1);
});
