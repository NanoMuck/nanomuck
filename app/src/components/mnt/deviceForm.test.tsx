// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MaskDeviceSpec, MaskPreview, MaskSet } from "../../api/mntClient";
import type { ProjectInfo } from "../../types";
import { advance, click, mount, typeText } from "../../ui/testing";
import { maskText } from "./maskText";

const service = { materials: vi.fn(), showcase: vi.fn(), masks: vi.fn(), maskLibrary: vi.fn(), previewMasks: vi.fn(), saveMasks: vi.fn(), exportMasks: vi.fn() };
vi.mock("../../api/mntClient", async importOriginal => ({ ...(await importOriginal<typeof import("../../api/mntClient")>()), mntApi: service }));
const { MntWorkbench } = await import("./MntWorkbench");
const { forgetPlaces } = await import("./place");

const project = { root: "/lab", descriptorPath: "/lab/film.sbproj", descriptor: { name: "Film" } } as unknown as ProjectInfo;
const size = (name: string, label: string, unit: string, value: unknown, minimum: number | null) => ({ name, label, unit, default: value, minimum });
const library: MaskDeviceSpec[] = [
  { type: "interdigitated", title: "Interdigitated finger electrodes", roles: ["metal"], boundsUm: [0, 0, 400, 500], params: [size("fingers", "Finger pairs", "", 10, 1), size("fingerWidthUm", "Finger width", "µm", 10, 0.5)] },
  { type: "nanowire-contacts", title: "Nanowire with contact pads", roles: ["wire", "metal"], boundsUm: [-50, 0, 60, 50], params: [size("wireLengthUm", "Wire length", "µm", 5, 0.1), size("wireCount", "Number of wires", "", 1, 1)] },
  { type: "tlm", title: "Transfer-length structure", roles: ["mesa", "metal"], boundsUm: [0, 0, 600, 100], params: [size("spacingsUm", "Contact spacings", "µm", [5, 10, 20], 0.5)] },
  { type: "label", title: "Text label", roles: ["text"], boundsUm: [0, 0, 200, 50], params: [size("text", "Text", "", "CHIP-1", null), size("heightUm", "Letter height", "µm", 50, 1)] },
];
const blank = { schemaVersion: 1, id: "m", name: "Masks", revision: "1.0.0", field: { widthUm: 10000, heightUm: 10000 }, layers: [{ id: "m1", name: "Metal", gdsLayer: 1, datatype: 0 }], devices: [], rules: [] } as unknown as MaskSet;
const fingers = (id: string, x = 50) => ({ id, type: "interdigitated", x, y: 50, params: { fingers: 10, fingerWidthUm: 10 }, layers: { metal: "m1" } });

beforeEach(() => {
  forgetPlaces();
  vi.useFakeTimers();
  service.materials.mockResolvedValue({ note: "", materials: [] });
  service.showcase.mockResolvedValue({ projects: [] });
  service.maskLibrary.mockResolvedValue({ devices: library });
  service.previewMasks.mockImplementation(async (doc: MaskSet) => ({ checks: [], warnings: [], wafer: null, tool: "KLayout",
    layers: [{ id: "m1", name: "Metal", gds: [1, 0], polygons: [], polygonCount: doc.devices.length, bounds: doc.devices.length ? [50, 50, 900, 550] : null }],
    devices: doc.devices.map(device => ({ id: device.id, type: device.type, info: {}, unmappedRoles: [], boundsUm: [0, 0, 300, 500] })) }) as unknown as MaskPreview);
  service.saveMasks.mockImplementation(async (_path: string, next: MaskSet) => ({ configured: true, maskset: next, sha256: "s2" }));
});
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent === text)!;
const press = async (text: string) => { expect(button(text).disabled, text).toBe(false); await click(button(text)); await advance(300); };
const field = <T extends HTMLElement = HTMLInputElement>(label: string) => document.querySelector<T>(`.mnt-devices [aria-label="${label}"]`)!;
const labels = () => [...document.querySelectorAll(".mnt-devices [aria-label]:is(input, select)")].map(item => item.getAttribute("aria-label"));
const area = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Mask set JSON"]')!;
const written = () => JSON.parse(area().value) as MaskSet;
const type = async (label: string, text: string) => { await act(async () => field(label).focus()); await typeText(field(label), text); await advance(300); };
const choose = async (select: HTMLSelectElement, value: string) => { await act(async () => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); }); await advance(300); };
async function open(maskset: MaskSet = blank) {
  service.masks.mockResolvedValue({ configured: true, maskset, sha256: "s1" });
  await mount(<MntWorkbench project={project} />);
  await press("Masks");
}
const kind = (type: string) => choose(document.querySelector<HTMLSelectElement>('select[aria-label="Device type"]')!, type);
const add = async (type: string) => { await kind(type); await press("Add device"); };

it("a new device is open with its sizes; a number typed there is in the text, in the picture and in the file", async () => {
  await open();
  await add("interdigitated");
  expect(labels()).toEqual(["Finger pairs", "Finger width", "Position x", "Position y", "Layer"]);
  expect([field("Finger pairs").value, field("Finger width").value, field("Position x").value]).toEqual(["10", "10", "50"]);
  expect(document.querySelector(".mnt-masks [role=status]")!.textContent).toBe("Interdigitated finger electrodes added. Change its sizes in the fields under the picture, then save.");
  await type("Finger pairs", "12");
  await type("Finger width", "2,5");
  await type("Position x", "-120");
  expect(written().devices[0]).toEqual({ id: "interdigitated-1", type: "interdigitated", x: -120, y: 50, params: { fingers: 12, fingerWidthUm: 2.5 }, layers: { metal: "m1" } });
  expect(service.previewMasks).toHaveBeenLastCalledWith(written());
  await press("Save mask set");
  expect(service.saveMasks.mock.calls[0]![1].devices[0].params).toEqual({ fingers: 12, fingerWidthUm: 2.5 });
  // The other way round: the text changes the field.
  await act(async () => area().focus());
  await typeText(area(), area().value.replace('"fingers": 12', '"fingers": 7'));
  expect(field("Finger pairs").value).toBe("7");
});

it("the picture is drawn once after the typing and not after every key", async () => {
  await open({ ...blank, devices: [fingers("a")] });
  await press("a · Interdigitated finger electrodes");
  service.previewMasks.mockClear();
  for (const text of ["1", "12", "125"]) await typeText(field("Finger pairs"), text);
  expect(service.previewMasks).not.toHaveBeenCalled();
  expect(document.querySelector(".mnt-masks .ui-problem")!.textContent).toBe("Not up to date: the picture and the checks below are from another text. The new ones are being made.");
  await advance(300);
  expect(service.previewMasks).toHaveBeenCalledOnce();
  expect(service.previewMasks.mock.calls[0]![0].devices[0].params.fingers).toBe(125);
});

it("a wrong size is marked, blocks saving and exporting with its reason, and never reaches the text", async () => {
  await open({ ...blank, devices: [fingers("a")] });
  await press("a · Interdigitated finger electrodes");
  await type("Finger width", "0.1");
  expect(field("Finger width").getAttribute("aria-invalid")).toBe("true");
  expect(written().devices[0]!.params.fingerWidthUm).toBe(10);
  expect([button("Save mask set").disabled, button("Export GDS and read back").disabled, area().readOnly]).toEqual([true, true, true]);
  expect(button("Save mask set").title).toBe("Finger width: At least 0.5 µm.");
  await type("Finger pairs", "2.5");
  expect(field("Finger pairs").getAttribute("aria-invalid")).toBe("true");
  await type("Finger pairs", "10"); await type("Finger width", "10");
  expect([button("Export GDS and read back").disabled, area().readOnly]).toEqual([false, false]);
});

it("the list of gaps and the text of a label are fields too", async () => {
  await open();
  await add("tlm");
  expect(field("Contact spacings").value).toBe("5; 10; 20");
  for (const [text, list] of [["5 10 40", [5, 10, 40]], ["2.5; 7.5", [2.5, 7.5]], ["3, 6, 9", [3, 6, 9]], ["4,8,16", [4, 8, 16]]] as const) {
    await type("Contact spacings", text);
    expect(written().devices[0]!.params.spacingsUm).toEqual(list);
  }
  for (const [text, says] of [["5,10", '"5,10" can be one number or two. Write 5.10, or 5; 10.'], ["5 10,5", '"10,5" can be one number or two. Write 10.5, or 10; 5.'], ["5; x", '"x" is not a number.'], ["5; 0.1", "At least 0.5 µm."], ["", "Enter a number."]] as const) {
    await type("Contact spacings", text);
    await act(async () => field("Contact spacings").blur());
    expect(button("Save mask set").title).toContain(says);
    expect(document.querySelector(".mnt-devices .ui-field-error")!.textContent).toContain(says);
    expect(written().devices[0]!.params.spacingsUm).toEqual([4, 8, 16]);
  }
  await type("Contact spacings", "5; 10");
  await add("label");
  await type("Text", "Größe");
  expect(button("Save mask set").title).toBe("Text: The letters of a mask have no ö ß. Use plain letters, digits and signs.");
  await type("Text", "RUN 7");
  expect(written().devices[1]!.params.text).toBe("RUN 7");
  expect(button("Save mask set").disabled).toBe(false);
});

it("each part of a device can be moved to another layer or left out", async () => {
  await open();
  await add("nanowire-contacts");
  expect(written().devices[0]!.layers).toEqual({ wire: "wire", metal: "m1" });
  const wire = field<HTMLSelectElement>("Layer for the wire");
  expect([...wire.options].map(option => option.textContent)).toEqual(["not drawn", "Metal", "Wire"]);
  await choose(wire, "m1");
  expect(written().devices[0]!.layers).toEqual({ wire: "m1", metal: "m1" });
  await choose(field<HTMLSelectElement>("Layer for the metal"), "");
  expect(written().devices[0]!.layers).toEqual({ wire: "m1" });
});

it("a copy stands beside what is drawn, Remove takes a device away, and Undo brings it back", async () => {
  await open({ ...blank, devices: [fingers("a"), { ...fingers("b", 600), params: { fingers: 3, fingerWidthUm: 1 } }], joined: [["a", "b"], ["b", "c"]] });
  await press("b · Interdigitated finger electrodes");
  await press("Copy");
  expect(written().devices[2]).toEqual({ id: "interdigitated-1", type: "interdigitated", x: 950, y: 50, params: { fingers: 3, fingerWidthUm: 1 }, layers: { metal: "m1" } });
  expect(document.activeElement).toBe(button("interdigitated-1 · Interdigitated finger electrodes"));
  await press("a · Interdigitated finger electrodes");
  await press("Remove");
  expect(written().devices.map(device => device.id)).toEqual(["b", "interdigitated-1"]);
  expect(written().joined).toEqual([["b", "c"]]);
  expect(document.activeElement!.textContent).toBe("a is removed. Undo brings it back.");
  await press("Undo");
  expect(written().devices.map(device => device.id)).toEqual(["a", "b", "interdigitated-1"]);
  expect(service.previewMasks).toHaveBeenLastCalledWith(written());
});

it("the typing in one field is one step back", async () => {
  await open({ ...blank, devices: [fingers("a")] });
  await press("a · Interdigitated finger electrodes");
  await type("Finger pairs", "1"); await type("Finger pairs", "14"); await type("Finger width", "8");
  await press("Undo");
  expect(written().devices[0]!.params).toEqual({ fingers: 14, fingerWidthUm: 10 });
  await press("Undo");
  expect(written().devices[0]!.params).toEqual({ fingers: 10, fingerWidthUm: 10 });
  expect([field("Finger pairs").value, document.body.textContent!.includes("Not saved yet")]).toEqual(["10", false]);
});

it("a device of an older file shows the default of a size it does not have, and one of an unknown kind can only be moved or removed", async () => {
  await open({ ...blank, devices: [{ id: "w", type: "nanowire-contacts", x: 0, y: 0, params: { wireLengthUm: 5 }, layers: { metal: "gone" } }, { ...fingers("odd"), type: "spiral" }] });
  await press("w · Nanowire with contact pads");
  expect(field("Number of wires").value).toBe("1");
  expect(field<HTMLSelectElement>("Layer for the metal").selectedOptions[0]!.textContent).toBe("gone (no such layer)");
  expect(document.body.textContent).not.toContain("Not saved yet");
  await press("odd · spiral");
  expect(labels()).toEqual(["Position x", "Position y"]);
  expect(button("Copy")).toBeUndefined();
});

it("what the service refuses stands under the fields, and the typing goes on", async () => {
  await open({ ...blank, devices: [fingers("a")] });
  await press("a · Interdigitated finger electrodes");
  service.previewMasks.mockRejectedValueOnce(new Error("The devices have 60000 legs, fingers, lines and wires together; at most 20000 can be drawn"));
  await type("Finger pairs", "30000");
  expect(document.querySelector(".mnt-devices [role=alert]")!.textContent).toContain("at most 20000 can be drawn");
  expect(document.activeElement).toBe(field("Finger pairs"));
});

it("while the text cannot be read, one sentence stands in place of the fields", async () => {
  await open({ ...blank, devices: [fingers("a")] });
  const good = area().value;
  for (const text of [good.slice(0, -1), good.replace(/"params": \{[^}]*\}/, '"params": 3'), "[]", "null"]) {
    await typeText(area(), text);
    expect(document.querySelector(".mnt-devices")!.textContent).toBe("Correct the text below first, then the fields come back.");
  }
  await typeText(area(), good);
  expect(button("a · Interdigitated finger electrodes")).toBeTruthy();
});

/** As the service draws them: a finger pair is 10 µm wide. */
const drawnTrue = (doc: MaskSet) => ({ checks: [], warnings: [], wafer: null, tool: "KLayout",
  layers: [{ id: "m1", name: "Metal", gds: [1, 0], polygons: [], polygonCount: 1, bounds: [Math.min(...doc.devices.map(d => d.x)), 50, Math.max(...doc.devices.map(d => d.x + (d.params.fingers as number) * 10)), 150] }],
  devices: doc.devices.map(d => ({ id: d.id, type: d.type, info: {}, unmappedRoles: [], boundsUm: [0, 0, (d.params.fingers as number) * 10, 100] })) }) as unknown as MaskPreview;
const places = () => written().devices.map(device => [device.id, device.x]);

it("a copy that is asked for before the picture shows the new size waits for it, and then stands beside the large device", async () => {
  service.previewMasks.mockImplementation(async (doc: MaskSet) => drawnTrue(doc));
  await open({ ...blank, devices: [fingers("a")] });
  await press("a · Interdigitated finger electrodes");
  await typeText(field("Finger pairs"), "200");
  await click(button("Copy"));
  expect([places(), button("Save mask set").disabled]).toEqual([[["a", 50]], true]); // a save now would be without the copy
  await advance(300);
  expect(places()).toEqual([["a", 50], ["interdigitated-1", 2100]]);
  expect(written().devices[1]!.params.fingers).toBe(200);
  expect(document.querySelector(".mnt-masks [role=status]")!.textContent).toBe("interdigitated-1 is a copy of a, beside the others.");
  expect(button("Save mask set").disabled).toBe(false);
});

it("two presses of Copy one after the other give two places, and so does Add device", async () => {
  service.previewMasks.mockImplementation((doc: MaskSet) => new Promise(answer => { setTimeout(() => answer(drawnTrue(doc)), 200); }));
  await open({ ...blank, devices: [fingers("a")] });
  await press("a · Interdigitated finger electrodes");
  await click(button("Copy")); await click(button("Copy"));
  await advance(700);
  expect(places()).toEqual([["a", 50], ["interdigitated-1", 200], ["interdigitated-2", 350]]);
  await kind("interdigitated");
  await click(button("Add device")); await click(button("Add device"));
  await advance(700);
  expect(places().slice(3)).toEqual([["interdigitated-3", 500], ["interdigitated-4", 650]]);
});

it("a device is not placed by a guess when the masks cannot be drawn: the reason is said, and the next press tries again", async () => {
  await open({ ...blank, devices: [fingers("a")] });
  await kind("interdigitated");
  const good = area().value;
  await typeText(area(), good.replace('"fingers": 10', '"fingers": 0'));
  service.previewMasks.mockRejectedValueOnce(new Error("Device 'a': Finger pairs must be a number of at least 1"));
  await press("Add device");
  expect(document.querySelector(".mnt-masks [role=alert]")!.textContent).toBe("Device 'a': Finger pairs must be a number of at least 1. The device was not added.");
  expect(places()).toEqual([["a", 50]]);
  await typeText(area(), good);
  await press("Add device");
  expect(places()).toEqual([["a", 50], ["interdigitated-1", 950]]);
});

it("a mask set without a list of devices has none, and a device can be added", async () => {
  const { devices: _, ...none } = blank;
  service.previewMasks.mockImplementation(async (doc: MaskSet) => drawnTrue({ ...doc, devices: doc.devices ?? [] }));
  await open(none as MaskSet);
  expect(document.querySelector(".mnt-masks")!.textContent).not.toContain("Correct the text");
  expect(document.body.textContent).not.toContain("Not saved yet");
  await add("interdigitated");
  expect(written().devices.map(device => device.id)).toEqual(["interdigitated-1"]);
  for (const text of ['"devices": null', '"devices": [null]']) {
    await typeText(area(), area().value.replace(/"devices": (?:null|\[[^]*\])/, text));
    expect([document.querySelector(".mnt-devices")!.textContent, button("Add device").disabled]).toEqual(["Correct the text below first, then the fields come back.", true]);
  }
});

it("a name or a layer that is no text does not take the window away", async () => {
  await open({ ...blank, devices: [fingers("a")] });
  await press("a · Interdigitated finger electrodes");
  const good = area().value;
  for (const [is, odd] of [['"name": "Metal"', '"name": { "en": "Metal" }'], ['"metal": "m1"', '"metal": { "id": "m1" }'], ['"type": "interdigitated"', '"type": { "id": 1 }'], ['"x": 50', '"x": [50]']] as const) {
    await typeText(area(), good.replace(is, odd));
    expect(document.querySelector(".mnt-devices")?.textContent, odd).toBe("Correct the text below first, then the fields come back.");
  }
  await typeText(area(), good);
  expect(field("Finger pairs").value).toBe("10");
});

it("a drawn shape is one line of the text, and the text reads back equal", () => {
  const doc = { ...blank, drawn: [{ layer: "m1", polygons: Array.from({ length: 1000 }, (_, i) => [[i, 0], [i + 0.5, 0], [i + 0.5, 9], [i, 9]]) }, { layer: "shape0", polygons: [] }] } as unknown as MaskSet;
  const text = maskText(doc);
  expect(JSON.parse(text)).toEqual(doc);
  expect(text.split("\n").length).toBeLessThan(1050);
  expect(maskText(blank)).toBe(JSON.stringify(blank, null, 2));
  for (const odd of [null, 5, "a", [], { drawn: 3 }, { drawn: [null, {}] }]) expect(JSON.parse(maskText(odd as never))).toEqual(odd);
});
