// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type { CalcAnswer, Catalogue, ProcessDoc } from "../../api/mntClient";
import type { ProjectInfo } from "../../types";
import { click, mount, typeText } from "../../ui/testing";

const service = { catalogue: vi.fn(), calculate: vi.fn(), materials: vi.fn(), showcase: vi.fn(), process: vi.fn(), simulate: vi.fn(), masks: vi.fn(), maskLibrary: vi.fn(), previewMasks: vi.fn(), runs: vi.fn(), run: vi.fn(), removeRun: vi.fn() };
const { writeFile, listFiles, processProfile } = vi.hoisted(() => ({ writeFile: vi.fn(), listFiles: vi.fn(), processProfile: vi.fn() }));
vi.mock("../../api/mntClient", async importOriginal => ({ ...(await importOriginal<typeof import("../../api/mntClient")>()), mntApi: service }));
vi.mock("../../api/client", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/client")>();
  return { ...actual, api: { ...actual.api, writeFile, listFiles, processProfile } };
});
const { MicrofabricationPanel } = await import("../MicrofabricationPanel");
const { MntWorkbench } = await import("./MntWorkbench");
const { forgetPlaces } = await import("./place");

const project = { root: "/lab", descriptorPath: "/lab/film.sbproj", descriptor: { name: "Film" } } as unknown as ProjectInfo;
const number = { unit: "", kind: "number" as const, minimum: null, maximum: null, choices: [], columns: [], columnUnits: [], optional: false, help: "", minRows: 1 };
const film = { id: "film", title: "Film", area: "film", milestone: 1, summary: "", formula: "", limits: [], sources: [], inputs: [{ ...number, key: "t", label: "Thickness" }], outputs: [], examples: [] };
const catalogue: Catalogue = { areas: [{ id: "film", title: "Films" }], calculators: [film, { ...film, id: "other", title: "Other" }] };
const answer = { calculator: "film", formula: "", limits: [], sources: [], label: "formula", warnings: [], series: [], table: null, outputs: [{ key: "r", label: "Resistance", unit: "Ω", value: 42, valueLabel: "formula" }] } as CalcAnswer;
const process = { schemaVersion: 1, id: "p", name: "Nanowire", revision: "1.0.0", substrate: { material: "si", thicknessUm: 525 }, cut: { lengthUm: 10, columns: 100 }, masks: [], steps: [] } as unknown as ProcessDoc;
const step = (id: string) => ({ id, kind: "note", title: `Step ${id}`, rule: "", warnings: [], shapes: [] });
const card = (id: string) => ({ card: { id, title: `Card ${id}`, samples: [], processRevision: "1", processDigest: "d", createdAt: "2026-12-18", rows: [] }, sha256: "1", outOfDate: false, progress: {} });

beforeEach(() => {
  vi.resetAllMocks(); forgetPlaces(); localStorage.clear();
  service.catalogue.mockResolvedValue(catalogue); service.calculate.mockResolvedValue(answer);
  service.materials.mockResolvedValue({ note: "", materials: [] }); service.showcase.mockResolvedValue({ projects: [] });
  service.process.mockResolvedValue({ configured: true, path: "mnt/process.json", process, sha256: "p1", digest: "d" });
  service.simulate.mockResolvedValue({ lengthUm: 10, zMinNm: -10, zMaxNm: 10, digest: "d", scope: "", label: "formula", steps: ["a", "b", "c"].map(step) });
  service.masks.mockResolvedValue({ configured: true, maskset: { schemaVersion: 1, id: "m", name: "M", revision: "1", layers: [], devices: [], rules: [] }, sha256: "m1" });
  service.maskLibrary.mockResolvedValue({ devices: [] }); service.previewMasks.mockResolvedValue({ layers: [], checks: [], warnings: [], devices: [], wafer: null, tool: "" });
  service.runs.mockResolvedValue({ cards: ["a", "b"].map(id => ({ id, title: `Card ${id}`, createdAt: "2026-12-18" })) });
  service.run.mockImplementation(async (_path: string, id: string) => card(id));
  listFiles.mockImplementation(async () => writeFile.mock.calls.map(([, path]) => ({ path, kind: "file" })));
  processProfile.mockResolvedValue({ configured: false, fabricationApproved: false });
});
const settle = () => act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
const buttons = (text: string) => [...document.querySelectorAll("button")].filter(item => item.textContent === text);
const press = async (text: string) => { expect(buttons(text).length, text).toBeGreaterThan(0); await click(buttons(text)[0]!); await settle(); };
const box = (label: string) => document.querySelector<HTMLTextAreaElement>(`[aria-label="${label}"]`)!.closest("details")!;
const openBox = async (label: string) => { await act(async () => { box(label).open = true; box(label).dispatchEvent(new Event("toggle")); }); };
const result = () => document.querySelector(".mnt-calculators tbody")?.textContent ?? null;
const thickness = () => document.querySelector<HTMLInputElement>(".mnt-form input")!;
const workbench = async (path = project.descriptorPath) => { const shown = await mount(<MntWorkbench project={{ ...project, descriptorPath: path }} />); await settle(); return shown; };

it("the text box, the chosen step and the run card are open again after another section and after the window was closed", async () => {
  const first = await workbench();
  await press("Process");
  await press("1. Step b");
  await openBox("Process JSON");
  await press("Make");
  await press("Card b");
  await press("Masks");
  await openBox("Mask set JSON");
  await press("Process");
  expect([box("Process JSON").open, document.querySelector(".mnt-steps .selected")!.textContent]).toEqual([true, "1. Step b"]);
  await press("Masks");
  expect(box("Mask set JSON").open).toBe(true);
  await press("Make");
  expect(service.run).toHaveBeenCalledTimes(2); // read again, as it can have changed
  expect(document.querySelector(".mnt-runs h3")?.textContent).toBe("Card b");
  await first.rerender(null);
  const again = await workbench();
  expect(document.querySelector(".mnt-runs h3")?.textContent).toBe("Card b");
  await again.rerender(null);
  await workbench("/lab/other.sbproj"); // another project starts at the beginning
  expect(document.querySelector("nav .selected")?.textContent).toBe("Projects");
});

it("a run card that is gone is not opened again, and nothing is said about it", async () => {
  const first = await workbench();
  await press("Make");
  await press("Card a");
  await first.rerender(null);
  service.run.mockRejectedValue(new Error("mnt/runs/a.json does not exist"));
  await workbench();
  expect([document.querySelector(".mnt-runs h3"), document.querySelector("[role=alert]")]).toEqual([null, null]);
});

it("a step and a device that are gone since give way to what is there", async () => {
  const { keepPlace } = await import("./place");
  service.masks.mockResolvedValue({ configured: true, maskset: { schemaVersion: 1, id: "m", name: "M", revision: "1", layers: [{ id: "a", gdsLayer: 1 }], devices: [{ id: "there", type: "line", x: 0, y: 0, params: {}, layers: {} }], rules: [] }, sha256: "m1" });
  service.maskLibrary.mockResolvedValue({ devices: [{ type: "line", title: "Line", roles: ["layer"], params: [] }] });
  keepPlace(project.descriptorPath, { section: "process", step: 9, maskDevice: "gone", result: { calculator: "gone", numbers: "{}", answer } });
  await workbench();
  expect(document.querySelector(".mnt-steps .selected")!.textContent).toBe("2. Step c");
  await press("Masks");
  expect(buttons("Save mask set")).toHaveLength(1);
  expect(document.body.textContent).toContain("there");
  await press("Design");
  expect([result(), document.querySelector("[role=alert]")]).toEqual([null, null]);
});

it("a result comes back as long as its numbers are the same, and stays marked as kept", async () => {
  await workbench();
  await press("Design");
  await act(async () => typeText(thickness(), "5"));
  await press("Calculate");
  await press("Keep in project");
  await press("Materials");
  await press("Design");
  expect(result()).toContain("42");
  await press("Keep in project");
  expect(writeFile).toHaveBeenCalledTimes(1);
  await act(async () => typeText(thickness(), "6"));
  await press("Materials");
  await press("Design");
  expect([result(), thickness().value]).toEqual([null, "6"]);
});

it("a kept result whose file is gone can be kept again, but no answer of the service is no reason for that", async () => {
  const first = await workbench();
  await press("Design");
  await act(async () => typeText(thickness(), "5"));
  await press("Calculate");
  await press("Keep in project");
  await first.rerender(null);
  listFiles.mockRejectedValueOnce(new Error("no answer"));
  const second = await workbench();
  expect(document.body.textContent).toContain("Kept in mnt/results/film-");
  await second.rerender(null);
  listFiles.mockResolvedValue([{ path: "mnt/process.json", kind: "file" }]);
  await workbench();
  expect([result()?.includes("42"), document.body.textContent!.includes("Kept in")]).toEqual([true, false]);
  await press("Keep in project");
  expect(writeFile).toHaveBeenCalledTimes(2);
  expect(document.body.textContent).toContain("Kept in mnt/results/film-");
});

it("the window opens on the tab that was open, but on the first one when the project has no profile for it", async () => {
  const panel = <MicrofabricationPanel project={project} onClose={() => undefined} onSaved={async () => undefined} onNative={() => undefined} />;
  const selected = () => document.querySelector("nav[aria-label='Microfabrication sections'] .selected")!.textContent;
  const first = await mount(panel); await settle();
  expect(selected()).toContain("01");
  await click([...document.querySelectorAll("nav[aria-label='Microfabrication sections'] button")].at(-1)!); await settle();
  await first.rerender(null);
  const again = await mount(panel); await settle();
  expect(selected()).toContain("04");
  await again.rerender(null);
  (await import("./place")).keepPlace(project.descriptorPath, { tab: "device" });
  await mount(panel); await settle();
  expect(selected()).toContain("01");
  expect(buttons("Create exploratory profile")).toHaveLength(1);
});
