// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MaskPreview, MaskSet } from "../../api/mntClient";
import type { ProjectInfo } from "../../types";
import { click, mount } from "../../ui/testing";

const service = { materials: vi.fn(), showcase: vi.fn(), process: vi.fn(), masks: vi.fn(), maskLibrary: vi.fn(), previewMasks: vi.fn(), saveMasks: vi.fn(), exportMasks: vi.fn() };
vi.mock("../../api/mntClient", async importOriginal => ({ ...(await importOriginal<typeof import("../../api/mntClient")>()), mntApi: service }));
const { MntWorkbench } = await import("./MntWorkbench");

const project = { root: "/lab", descriptorPath: "/lab/film.nanomuck", descriptor: { name: "Film" } } as unknown as ProjectInfo;
const maskset = { schemaVersion: 1, id: "m", name: "Wires", revision: "0.1.0", field: { widthUm: 1000, heightUm: 1000 }, layers: [{ id: "m1", name: "Metal", gdsLayer: 1 }], devices: [], rules: [] } as unknown as MaskSet;
const box = (x0: number, y0: number, x1: number, y1: number) => ({ hull: [[x0, y0], [x0, y1], [x1, y1], [x1, y0]], holes: [] });
const markers = [[200, 50, 201, 50.08], [300, 50, 310, 60]];
const drawing = (count: number) => ({ layers: [{ id: "m1", name: "Metal", gds: [1, 0], polygonCount: 2, bounds: [0, 0, 400, 100], polygons: [box(0, 0, 400, 100), box(150, 50, 250, 50.08)] }],
  checks: [{ id: "narrow", kind: "width", layer: "m1", status: "failed", count, markers }, { id: "gap", kind: "space", layer: "m1", status: "passed", count: 0 }], devices: [], warnings: [], wafer: null, tool: "KLayout" }) as unknown as MaskPreview;

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => { run(); return 0; });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(new Proxy({}, { get: () => () => {}, set: () => true }) as never);
  service.materials.mockResolvedValue({ note: "", materials: [] });
  service.showcase.mockResolvedValue({ projects: [] });
  service.masks.mockResolvedValue({ configured: true, maskset, sha256: "m1" });
  service.maskLibrary.mockResolvedValue({ devices: [] });
  service.previewMasks.mockImplementation(async () => drawing(2));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const settle = () => act(async () => { for (let i = 0; i < 9; i += 1) await Promise.resolve(); });
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent) === name)!;
const press = async (name: string) => { await click(button(name)); await settle(); };
/** Micrometres per pixel in the line below the drawing. */
const zoom = () => Number(/([\d.]+) µm per pixel/.exec(document.querySelector(".mnt-picture .gds-status")!.textContent!)![1]);
const places = () => [...document.querySelectorAll('table[aria-label="Rules"] tbody tr')].map(row => row.children[3].textContent);
async function open() { await mount(<MntWorkbench project={project} />); await press("Masks"); await settle(); }

it("the drawing is a layout viewer with zoom, scale and layers, and leads to the thinnest line", async () => {
  await open();
  const whole = zoom();
  expect(document.querySelector(".mnt-picture .gds-scale")!.textContent).toContain("µm");
  expect(document.querySelector(".mnt-picture .gds-layer-name")!.textContent).toBe("Metal");
  expect(button("Zoom in").disabled).toBe(false);
  await press("Show the smallest part");
  expect(zoom()).toBeLessThan(whole / 100);
});

it("a rule that failed shows its places one after the other; one without a finding has no button", async () => {
  await open();
  expect(places()).toEqual(["2 Show", "0"]);
  const whole = zoom();
  await press("Show: narrow");
  expect(places()[0]).toBe("2 Next place Place 1 of 2");
  const first = zoom();
  expect(first).toBeLessThan(whole / 20);
  await press("Next place: narrow");
  expect(places()[0]).toContain("Place 2 of 2");
  expect(zoom()).toBeGreaterThan(first); // the second place is larger
  await press("Next place: narrow");
  expect(places()[0]).toContain("Place 1 of 2");
  await press("Draw and check without saving");
  expect(places()[0]).toBe("2 Show"); // of a new drawing nothing was shown yet
});

it("says so when the list holds only the first places", async () => {
  service.previewMasks.mockImplementation(async () => drawing(900));
  await open();
  await press("Show: narrow");
  expect(places()[0]).toContain("Place 1 of the first 2");
});
