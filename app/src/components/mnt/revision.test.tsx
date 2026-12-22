// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type { MaskSet, ProcessDoc } from "../../api/mntClient";
import type { ProjectInfo } from "../../types";
import { click, mount, typeText } from "../../ui/testing";

const service = { materials: vi.fn(), showcase: vi.fn(), process: vi.fn(), simulate: vi.fn(), saveProcess: vi.fn(), masks: vi.fn(), maskLibrary: vi.fn(), previewMasks: vi.fn(), saveMasks: vi.fn() };
vi.mock("../../api/mntClient", async importOriginal => ({ ...(await importOriginal<typeof import("../../api/mntClient")>()), mntApi: service }));
const { MntWorkbench } = await import("./MntWorkbench");
const { revisionAfter } = await import("./shared");

it.each([
  ["0.1.1", "0.1.1", "0.1.2", false], // the usual case: nobody typed a number, so nothing is explained
  ["0.1.1", "0.2.0", "0.2.0", false],
  ["0.1.9", "0.1.10", "0.1.10", false], // ten is more than nine
  ["1", "1.0.1", "1.0.1", false],
  ["0.1.1", "0.0.1", "0.1.2", true],
  ["1.0", "1", "1.1", true], // the same number, written shorter
  ["0.1.1", "banana", "0.1.2", true],
  ["0.1.1", "", "0.1.2", true],
  ["draft", "draft", "draft.1", false],
  ["draft", "0.1.0", "0.1.0", false],
  ["A", "B", "B", false],
])("after revision %s, %s is saved as %s", (saved, typed, revision, said) => {
  const next = revisionAfter(saved, typed);
  expect(next.revision).toBe(revision);
  expect(next.because).toBe(said ? `, because "${typed}" is not higher than the saved ${saved}` : "");
});

const project = { root: "/lab", descriptorPath: "/lab/film.sbproj", descriptor: { name: "Film" } } as unknown as ProjectInfo;
const maskset = { schemaVersion: 1, id: "m", name: "Masks", revision: "0.1.1", layers: [], devices: [], rules: [] } as unknown as MaskSet;
const process = { schemaVersion: 1, id: "p", name: "Beam", revision: "0.1.1", substrate: { material: "si", thicknessUm: 525 }, cut: { lengthUm: 10, columns: 100 }, masks: [], steps: [] } as unknown as ProcessDoc;
beforeEach(() => {
  vi.clearAllMocks();
  service.materials.mockResolvedValue({ note: "", materials: [] });
  service.showcase.mockResolvedValue({ projects: [] });
  service.process.mockResolvedValue({ configured: true, path: "mnt/process.json", process, sha256: "p1", digest: "d" });
  service.saveProcess.mockImplementation(async (_path: string, next: ProcessDoc) => ({ configured: true, path: "mnt/process.json", process: next, sha256: "p2", digest: "e" }));
  service.simulate.mockResolvedValue({ lengthUm: 10, zMinNm: -10, zMaxNm: 10, digest: "d", scope: "", label: "formula", steps: [] });
  service.masks.mockResolvedValue({ configured: true, maskset, sha256: "m1" });
  service.maskLibrary.mockResolvedValue({ devices: [] });
  service.previewMasks.mockResolvedValue({ layers: [], checks: [{ id: "w", kind: "width", layer: "m1", status: "review", count: 0 }], warnings: [], devices: [], wafer: null, tool: "KLayout" });
  service.saveMasks.mockImplementation(async (_path: string, next: MaskSet) => ({ configured: true, maskset: next, sha256: "m2" }));
});
const button = (text: string) => [...document.querySelectorAll("button")].find(item => item.textContent === text)!;
const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); });
async function save(section: string, label: string, doc: object, by: string) {
  await mount(<MntWorkbench project={project} />);
  await click(button(section)); await settle();
  await typeText(document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)!, JSON.stringify(doc));
  await click(button(by)); await settle();
}

it("a mask set whose revision goes backwards is saved as the next one, and the screen says why", async () => {
  await save("Masks", "Mask set JSON", { ...maskset, name: "Other", revision: "0.0.1" }, "Save mask set");
  expect(service.saveMasks).toHaveBeenCalledWith("/lab/film.sbproj", { ...maskset, name: "Other", revision: "0.1.2" }, "m1");
  expect(document.querySelector(".mnt-masks [role=status]")!.textContent).toBe('Mask set saved as revision 0.1.2, because "0.0.1" is not higher than the saved 0.1.1.');
});

it("so is a process", async () => {
  await save("Process", "Process JSON", { ...process, name: "Bridge", revision: "banana" }, "Save as a new revision");
  expect(service.saveProcess).toHaveBeenCalledWith("/lab/film.sbproj", { ...process, name: "Bridge", revision: "0.1.2" }, "p1");
  expect([...document.querySelectorAll("[role=status]")].at(-1)!.textContent).toBe('Saved as revision 0.1.2, because "banana" is not higher than the saved 0.1.1. Run cards made from the old process now say so.');
});

it("a rule without a finding has no warning colour", async () => {
  await mount(<MntWorkbench project={project} />);
  await click(button("Masks")); await settle();
  expect(document.querySelector('table[aria-label="Rules"] .state-badge')!.className).toBe("state-badge state-not_run");
});
