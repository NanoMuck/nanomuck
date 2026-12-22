// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type { MaskDeviceSpec, MaskPreview, MaskSet } from "../../api/mntClient";
import type { ProjectInfo } from "../../types";
import { click, mount, press, typeText } from "../../ui/testing";

const service = { materials: vi.fn(), showcase: vi.fn(), masks: vi.fn(), maskLibrary: vi.fn(), previewMasks: vi.fn(), saveMasks: vi.fn() };
vi.mock("../../api/mntClient", async importOriginal => ({ ...(await importOriginal<typeof import("../../api/mntClient")>()), mntApi: service }));
const { MntWorkbench } = await import("./MntWorkbench");

const project = { root: "/lab", descriptorPath: "/lab/film.sbproj", descriptor: { name: "Film" } } as unknown as ProjectInfo;
const maskset = { schemaVersion: 1, id: "m", name: "Masks", revision: "1.0.0", field: { widthUm: 10000, heightUm: 10000 }, layers: [{ id: "m1", name: "Metal", gdsLayer: 1, datatype: 0 }], devices: [], rules: [] } as unknown as MaskSet;
const pad = { type: "pad", title: "Bond pad", roles: ["metal"], params: [], boundsUm: [0, 0, 100, 100] } as unknown as MaskDeviceSpec;
const drawn: MaskSet[] = [];

beforeEach(() => {
  vi.clearAllMocks(); drawn.length = 0;
  service.materials.mockResolvedValue({ note: "", materials: [] });
  service.showcase.mockResolvedValue({ projects: [] });
  service.masks.mockResolvedValue({ configured: true, maskset, sha256: "s1" });
  service.maskLibrary.mockResolvedValue({ devices: [{ ...pad, type: "resistor" }] });
  service.previewMasks.mockImplementation(async (doc: MaskSet) => { drawn.push(doc); return { layers: [], checks: [], warnings: [], devices: [], wafer: null, tool: "KLayout" } as unknown as MaskPreview; });
  service.saveMasks.mockImplementation(async (_path: string, doc: MaskSet) => ({ configured: true, maskset: { ...doc }, sha256: "s2" }));
});

const settle = () => act(async () => { for (let count = 0; count < 5; count += 1) await Promise.resolve(); });
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent === text)!;
const use = async (text: string) => { await click(button(text)); await settle(); };
const area = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Mask set JSON"]')!;
const devices = () => (JSON.parse(area().value) as MaskSet).devices.length;
const keys = async (key: string) => { await press(document.activeElement!, key, { ctrlKey: true }); await settle(); };
async function open() { await mount(<MntWorkbench project={project} />); await use("Masks"); }

it("takes one device back at a time, with its picture, and nothing is unsaved after the last", async () => {
  await open();
  expect(button("Undo").disabled).toBe(true);
  await use("Add device"); await use("Add device");
  expect(devices()).toBe(2);
  await keys("z");
  expect(devices()).toBe(1);
  expect(drawn.at(-1)!.devices).toHaveLength(1);
  await use("Undo");
  expect(devices()).toBe(0);
  expect(document.body.textContent).not.toContain("Not saved yet");
  expect(drawn.at(-1)).toEqual(maskset);
  await keys("y");
  expect(devices()).toBe(1);
  expect(document.body.textContent).toContain("Not saved yet");
});

it("the typing in the text is one step; the keys in the text stay with the text", async () => {
  await open(); await use("Add device");
  const before = area().value;
  await act(async () => area().focus());
  await typeText(area(), before.replace("Masks", "M")); await typeText(area(), before.replace("Masks", "Mine"));
  await keys("z");
  expect(area().value).toContain("Mine");
  await use("Undo");
  expect(area().value).toBe(before);
});

it("does not go behind Save or Discard", async () => {
  await open(); await use("Add device"); await use("Save mask set");
  expect(area().value).toContain('"1.0.1"');
  expect([button("Undo").disabled, button("Redo").disabled]).toEqual([true, true]);
  await keys("z");
  expect(devices()).toBe(1);
  service.masks.mockResolvedValue({ configured: true, maskset: { ...maskset, revision: "1.0.1" }, sha256: "s2" });
  await use("Add device"); await use("Discard changes");
  expect(devices()).toBe(0);
  await keys("y"); await keys("z");
  expect([devices(), button("Undo").disabled]).toEqual([0, true]);
});
