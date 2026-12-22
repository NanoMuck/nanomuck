// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MaskSet, ProcessDoc } from "../api/mntClient";
import type { ProjectInfo } from "../types";
import { answer, openQuestion } from "../ide/ask";
import { advance, click, describedBy, mount, typeText } from "../ui/testing";
import type { ProcessFact, ProcessProfile } from "./MicrofabricationPanel";

// The service of this test keeps what was saved, so that "discard" has something to go back to.
const api = {
  openProject: vi.fn(), processProfile: vi.fn(), saveProcessProfile: vi.fn(),
  microDevice: vi.fn(), previewMicroDevice: vi.fn(), saveMicroDevice: vi.fn(), exportMicroDevice: vi.fn(),
  microCoupon: vi.fn(), previewMicroCoupon: vi.fn(), saveMicroCoupon: vi.fn(),
};
const mntApi = {
  materials: vi.fn(), showcase: vi.fn(), process: vi.fn(), simulate: vi.fn(), saveProcess: vi.fn(),
  masks: vi.fn(), maskLibrary: vi.fn(), previewMasks: vi.fn(), saveMasks: vi.fn(),
};
vi.mock("../api/client", async importOriginal => ({ ...(await importOriginal<typeof import("../api/client")>()), api }));
vi.mock("../api/mntClient", async importOriginal => ({ ...(await importOriginal<typeof import("../api/mntClient")>()), mntApi }));
const { MicrofabricationPanel } = await import("./MicrofabricationPanel");

const project = { root: "/lab", descriptorPath: "/lab/film.sbproj", descriptor: { name: "Film" } } as unknown as ProjectInfo;
const unknown: ProcessFact = { value: null, status: "unknown", source: null, note: "" };
const profile: ProcessProfile = {
  schemaVersion: 1, id: "film", revision: "0.1.0", name: "One film", laboratory: null, substrate: unknown, materials: [], notes: [], rules: [{ id: "minimum-width", description: "Smallest width", valueUm: unknown }],
  masks: [{ id: "metal", purpose: "Conductor", layer: { ...unknown, value: 1, status: "assumed" }, datatype: { ...unknown, value: 0, status: "assumed" }, polarity: unknown }],
};
const device = { schemaVersion: 1, kind: "serpentine-resistor", revision: "0.1.0", maskId: "metal", widthUm: 10, gapUm: 10, lengthUm: 300, legs: 6, padUm: 100, leadUm: 80, sheetResistanceOhm: null, sheetSource: "" };
const coupon = { schemaVersion: 1, revision: "0.1.0", columns: 3, separationUm: 100, layer: 1, datatype: 0, labelLayer: 63, labelDatatype: 0, devices: [{ id: "R01", device }] };
const process: ProcessDoc = { schemaVersion: 1, id: "p", name: "Nanowire", revision: "1.0.0", substrate: { material: "si", thicknessUm: 525 }, cut: { lengthUm: 10, columns: 100 }, masks: [], steps: [] } as unknown as ProcessDoc;
const maskset = { schemaVersion: 1, id: "m", name: "Two masks", revision: "1.0.0", field: { widthUm: 100, heightUm: 100 }, layers: [], devices: [], rules: [] } as unknown as MaskSet;

beforeEach(() => {
  vi.useFakeTimers(); // the drawings wait a moment after the last key before they ask the service
  const profileState = (next: ProcessProfile) => ({ configured: true, fabricationApproved: false, profile: next, path: "process/profile.json", sha256: next.revision, counts: { unknown: 2, assumed: 2, confirmed: 0 } });
  api.openProject.mockResolvedValue(project);
  api.processProfile.mockImplementation(async () => profileState(profile));
  api.saveProcessProfile.mockImplementation(async (_path: string, next: ProcessProfile) => profileState(next));
  api.microDevice.mockResolvedValue({ configured: true, device, sha256: "d1" });
  api.previewMicroDevice.mockResolvedValue({ polygons: [], bounds: [0, 0, 10, 10], fabricationApproved: false, tool: "KLayout", dbuUm: 0.001, profileSha256: "", estimateScope: "", metrics: { trackLengthUm: 2060, squares: 206, areaUm2: 1, resistanceOhm: null }, checks: [] });
  api.saveMicroDevice.mockImplementation(async (_path: string, next: unknown) => ({ configured: true, device: next, sha256: "d2" }));
  api.microCoupon.mockResolvedValue({ configured: true, coupon, sha256: "c1" });
  api.previewMicroCoupon.mockResolvedValue({ polygons: [], bounds: [0, 0, 10, 10], devices: [], checks: [], limitations: [], tool: "KLayout", mask: { id: "metal", purpose: "Conductor" }, layer: 1, datatype: 0, pitchUm: [10, 10] });
  api.saveMicroCoupon.mockImplementation(async (_path: string, next: unknown) => ({ configured: true, coupon: next, sha256: "c2" }));
  mntApi.materials.mockResolvedValue({ note: "", materials: [] });
  mntApi.showcase.mockResolvedValue({ projects: [] });
  mntApi.process.mockResolvedValue({ configured: true, path: "mnt/process.json", process, sha256: "p1", digest: "d" });
  mntApi.simulate.mockResolvedValue({ lengthUm: 10, zMinNm: -10, zMaxNm: 10, digest: "d", scope: "", label: "formula", steps: [] });
  mntApi.saveProcess.mockImplementation(async (_path: string, next: ProcessDoc) => ({ configured: true, path: "mnt/process.json", process: next, sha256: "p2", digest: "e" }));
  mntApi.masks.mockResolvedValue({ configured: true, maskset, sha256: "m1" });
  mntApi.maskLibrary.mockResolvedValue({ devices: [] });
  mntApi.previewMasks.mockResolvedValue({ layers: [], checks: [], warnings: [], devices: [], wafer: null, tool: "KLayout" });
  mntApi.saveMasks.mockImplementation(async (_path: string, next: MaskSet) => ({ configured: true, maskset: next, sha256: "m2" }));
});
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

const field = (label: string) => document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`)!;
const button = (text: string) => [...document.querySelectorAll("button")].find(item => item.textContent === text)!;
const tabs = () => [...document.querySelectorAll<HTMLButtonElement>("nav[aria-label='Microfabrication sections'] button")];
/** The numbers of the other tabs (not the open one) that cannot be pressed now. */
const locked = () => tabs().filter(tab => tab.disabled && !tab.classList.contains("selected")).map(tab => tab.textContent!.slice(0, 2));
const settle = () => advance(400);

async function openTab(number: string) {
  const onSaved = vi.fn(async () => undefined);
  await mount(<MicrofabricationPanel project={project} onSaved={onSaved} onNative={vi.fn()} onClose={vi.fn()} />);
  await settle();
  expect(locked()).toEqual([]);
  await click(tabs().find(tab => tab.textContent!.startsWith(number))!);
  await settle();
  return onSaved;
}
const type = async (label: string, text: string) => { await typeText(field(label), text); await settle(); };
const pressButton = async (text: string) => { expect(button(text).disabled).toBe(false); await click(button(text)); await settle(); };

it("01: unsaved process values lock the other tabs until they are saved", async () => {
  const onSaved = await openTab("01");
  await click(button("Edit process values"));
  await type("Process revision", "0.2.0");
  expect(locked()).toEqual(["02", "03", "04"]);
  await pressButton("Save process revision");
  expect(api.saveProcessProfile).toHaveBeenCalledWith(project.descriptorPath, expect.objectContaining({ revision: "0.2.0" }), "0.1.0");
  expect(onSaved).toHaveBeenCalled();
  expect(locked()).toEqual([]);
});

it("01: a refused save says what is missing, in a sentence and apart from the button", async () => {
  await openTab("01");
  await click(button("Edit process values"));
  await type("Process revision", "0.2.0");
  api.saveProcessProfile.mockRejectedValueOnce(new Error("Substrate: a confirmed fact needs its source (a document or a person)"));
  await pressButton("Save process revision");
  expect(document.querySelector("[role=alert]")?.textContent).toBe("Substrate: a confirmed fact needs its source (a document or a person) Load the saved values");
  expect(field("Process revision").value).toBe("0.2.0"); // what was typed is still there
});

it("01: discarding the process edits unlocks the other tabs and brings the saved values back", async () => {
  await openTab("01");
  await click(button("Edit process values"));
  await type("Process revision", "0.2.0");
  expect(locked()).toEqual(["02", "03", "04"]);
  await pressButton("Discard process edits");
  expect(field("Process revision").value).toBe("0.1.0");
  expect(locked()).toEqual([]);
  expect(api.saveProcessProfile).not.toHaveBeenCalled();
});

it("02: an unsaved device locks the other tabs until it is saved", async () => {
  await openTab("02");
  await type("Track width", "20");
  expect(locked()).toEqual(["01", "03", "04"]);
  await pressButton("Save device");
  expect(api.saveMicroDevice).toHaveBeenCalledWith(project.descriptorPath, { ...device, widthUm: 20 }, "d1");
  expect(locked()).toEqual([]);
});

it("02: typing the saved size again unlocks the other tabs (this tab has no Discard button)", async () => {
  await openTab("02");
  await type("Track width", "20");
  expect(locked()).toEqual(["01", "03", "04"]);
  await type("Track width", "10");
  expect(locked()).toEqual([]);
  expect(api.saveMicroDevice).not.toHaveBeenCalled();
});

it("03: an unsaved test mask locks the other tabs until it is saved or typed back", async () => {
  await openTab("03");
  await type("Device separation", "150");
  expect(locked()).toEqual(["01", "02", "04"]);
  await type("Device separation", "100");
  expect(locked()).toEqual([]);
  await type("Device separation", "150");
  await type("Coupon revision", "0.2.0");
  await pressButton("Save coupon");
  expect(api.saveMicroCoupon).toHaveBeenCalledWith(project.descriptorPath, expect.objectContaining({ separationUm: 150, revision: "0.2.0" }), "c1");
  expect(locked()).toEqual([]);
});

// The workbench has two texts that can be unsaved. Both lock the device tab too.
const workbench = [
  { section: "Process", text: "Process JSON", save: "Save as a new revision", saved: mntApi.saveProcess, sha: "p1" },
  { section: "Masks", text: "Mask set JSON", save: "Save mask set", saved: mntApi.saveMasks, sha: "m1" },
];
for (const { section, text, save, saved, sha } of workbench) {
  const edit = async () => {
    await openTab("04");
    await pressButton(section);
    await type(text, field(text).value.replace('"name": "', '"name": "My '));
    expect(locked()).toEqual(["01", "02", "03"]);
  };

  it(`04: an unsaved text under ${section} locks the other tabs, the device tab too, until it is saved`, async () => {
    await edit();
    await click(button("Materials")); // another button of the workbench keeps the text, and the lock
    await settle();
    expect(locked()).toEqual(["01", "02", "03"]);
    await pressButton(section);
    await pressButton(save);
    expect(saved).toHaveBeenCalledWith(project.descriptorPath, expect.objectContaining({ name: expect.stringMatching(/^My /), revision: "1.0.1" }), sha);
    expect(locked()).toEqual([]);
  });

  it(`04: discarding the text under ${section} unlocks the other tabs`, async () => {
    await edit();
    await pressButton("Discard changes");
    expect(field(text).value).not.toContain('"My ');
    expect(locked()).toEqual([]);
    expect(saved).not.toHaveBeenCalled();
  });
}

/** One key after the other: what the field shows after each key is what the next key is added to. */
const keys = async (label: string, text: string) => { await type(label, ""); for (const key of text) await type(label, field(label).value + key); };
const choose = (label: string, value: string) => act(async () => { const select = document.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!; select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });
const drawing = (name: string) => document.querySelector(`svg[aria-label="${name}"]`);

it("02: reads a decimal comma, and a size typed key by key never counts as 0", async () => {
  await openTab("02");
  await keys("Track width", "0,5");
  expect(field("Track width").value).toBe("0,5");
  expect(api.previewMicroDevice).toHaveBeenLastCalledWith(project.descriptorPath, { ...device, widthUm: 0.5 });
  await keys("Sheet resistance", "0.265");
  expect(api.previewMicroDevice).toHaveBeenLastCalledWith(project.descriptorPath, { ...device, widthUm: 0.5, sheetResistanceOhm: 0.265 });
  for (const [, sent] of api.previewMicroDevice.mock.calls) { expect(sent.widthUm).toBeGreaterThan(0); expect(sent.sheetResistanceOhm).not.toBe(0); }
  await type("Track width", "1,265");
  expect(describedBy(field("Track width")).join()).toContain('"1,265" can mean 1.265 or 1265.');
  expect(button("Save device").disabled).toBe(true);
  await type("Sheet resistance", ""); // no estimate is an answer
  await type("Track width", "12");
  await pressButton("Save device");
  expect(api.saveMicroDevice).toHaveBeenCalledWith(project.descriptorPath, { ...device, widthUm: 12 }, "d1");
});

it("02: the last good drawing stays, marked, while a size is wrong or refused", async () => {
  await openTab("02");
  const canvas = () => document.querySelector(".micro-canvas")!;
  expect(canvas().hasAttribute("data-stale")).toBe(false);
  await type("Number of legs", "500");
  expect(drawing("Interactive resistor mask preview")).not.toBeNull();
  expect(canvas().hasAttribute("data-stale")).toBe(true);
  expect(document.body.textContent).toContain("Not up to date: Number of legs: Between 2 and 64.");
  expect(button("Save device").title).toBe("Number of legs: Between 2 and 64.");
  expect(button("Save device").disabled).toBe(true);
  expect(locked()).toEqual(["01", "03", "04"]);
  api.previewMicroDevice.mockRejectedValueOnce(new Error("Leg length and contact pad must be at least the track width"));
  await type("Number of legs", "8");
  expect(drawing("Interactive resistor mask preview")).not.toBeNull();
  expect(document.body.textContent).toContain("Not up to date: Leg length and contact pad must be at least the track width");
  expect(button("Save device").disabled).toBe(true);
  await type("Number of legs", "6");
  expect(canvas().hasAttribute("data-stale")).toBe(false);
  expect(document.querySelector("[role=alert]")).toBeNull();
  expect(locked()).toEqual([]);
});

it("01: a value that is no longer unknown starts empty and must be filled in", async () => {
  await openTab("01");
  await click(button("Edit process values"));
  await choose("minimum-width status", "assumed");
  expect(field("minimum-width value").value).toBe(""); // nobody typed a number
  expect(document.body.textContent).toContain("minimum-width: Enter a number, or choose unknown.");
  await type("Process revision", "0.2.0");
  expect(button("Save process revision").disabled).toBe(true);
  await type("minimum-width value", "-5");
  expect(describedBy(field("minimum-width value"))).toEqual(["More than 0 µm."]);
  await type("minimum-width value", "0,5");
  await choose("metal polarity status", "assumed");
  expect(document.body.textContent).toContain("metal polarity: Enter a value, or choose unknown.");
  await choose("metal polarity status", "unknown");
  await pressButton("Save process revision");
  expect(api.saveProcessProfile.mock.calls[0]![1].rules[0].valueUm).toMatchObject({ value: 0.5, status: "assumed" });
});

it("01: choosing unknown takes a refused text away, so that nothing that cannot be corrected blocks saving", async () => {
  await openTab("01");
  await click(button("Edit process values"));
  await type("Process revision", "0.2.0");
  await choose("minimum-width status", "assumed");
  await type("minimum-width value", "2,500");
  expect(button("Save process revision").title).toContain('"2,500" can mean 2.5 or 2500');
  await choose("minimum-width status", "confirmed");
  expect(field("minimum-width value").value).toBe("2,500"); // still a value that somebody can correct
  await choose("minimum-width status", "unknown");
  expect(field("minimum-width value").value).toBe("");
  await pressButton("Save process revision");
  expect(api.saveProcessProfile.mock.calls[0]![1]).toMatchObject({ revision: "0.2.0", rules: [{ valueUm: { value: null, status: "unknown" } }] });
});

it("01: a value without its number blocks saving also when the fields are not on the page", async () => {
  await openTab("01");
  await click(button("Edit process values"));
  await choose("minimum-width status", "assumed");
  await pressButton("Inspect values");
  const reason = "minimum-width: Enter a number, or choose unknown.";
  expect(button("Validate & save profile").disabled).toBe(true);
  expect(button("Validate & save profile").title).toBe(reason);
  expect(document.body.textContent).toContain(reason);
  expect(document.body.textContent).toContain("Unsaved process changes");
  await type("Process profile JSON", field("Process profile JSON").value.replace('"0.1.0"', '"0.2.0"'));
  expect(button("Validate & save profile").disabled).toBe(true);
  await pressButton("Edit process values");
  await type("minimum-width value", "2.5");
  await pressButton("Validate & save profile");
  expect(api.saveProcessProfile.mock.calls[0]![1]).toMatchObject({ revision: "0.2.0", rules: [{ valueUm: { value: 2.5, status: "assumed" } }] });
});

it("01: a refused text is not thrown away by looking at the values or by typing in the JSON", async () => {
  await openTab("01");
  await click(button("Edit process values"));
  await type("metal layer value", "1,265");
  expect(button("Inspect values").disabled).toBe(true);
  expect(button("Inspect values").title).toContain('"1,265" can mean 1.265 or 1265');
  expect((field("Process profile JSON") as HTMLTextAreaElement).readOnly).toBe(true);
  await type("metal layer value", "1265");
  expect((field("Process profile JSON") as HTMLTextAreaElement).readOnly).toBe(false);
  await pressButton("Inspect values");
  await pressButton("Edit process values");
  expect(field("metal layer value").value).toBe("1265");
});

it("01: a saved profile that already lacks a value can be looked at and left without a question", async () => {
  const old = { ...profile, rules: [{ ...profile.rules[0]!, valueUm: { ...unknown, status: "assumed" as const } }] };
  api.processProfile.mockResolvedValue({ configured: true, fabricationApproved: false, profile: old, path: "process/profile.json", sha256: "0.1.0" });
  await openTab("01");
  await click(button("Edit process values"));
  expect(locked()).toEqual([]);
  await pressButton("Inspect values");
  expect(locked()).toEqual([]);
});

it("01: discarding takes a wrong text away too, and a mask with layer in its name keeps a text for its polarity", async () => {
  const mask = { ...profile.masks[0]!, id: "top-layer" };
  api.processProfile.mockResolvedValue({ configured: true, fabricationApproved: false, profile: { ...profile, masks: [mask] }, path: "process/profile.json", sha256: "0.1.0" });
  await openTab("01");
  await click(button("Edit process values"));
  await type("top-layer layer value", "1,000");
  expect(locked()).toEqual(["02", "03", "04"]); // not saved, though the draft still has the 1
  await pressButton("Discard process edits");
  expect(field("top-layer layer value").value).toBe("1");
  expect(locked()).toEqual([]);
  await choose("top-layer polarity status", "assumed");
  await type("top-layer polarity value", "dark field");
  expect(field("top-layer polarity value").value).toBe("dark field");
  expect(button("Save process revision").disabled).toBe(false);
});

it("03: a wrong size in the table marks its field and goes away with its row; the drawing stays", async () => {
  api.microCoupon.mockResolvedValue({ configured: true, coupon: { ...coupon, devices: ["R01", "R02", "R03"].map(id => ({ id, device })) }, sha256: "c1" });
  await openTab("03");
  await type("R01 Gap µm", "12,5");
  expect(api.previewMicroCoupon.mock.lastCall![1].devices[0].device.gapUm).toBe(12.5);
  await type("R02 Gap µm", "1,000");
  expect(field("R02 Gap µm").getAttribute("aria-invalid")).toBe("true");
  expect(document.body.textContent).toContain('R02 Gap µm: "1,000" can mean 1 or 1000.');
  expect(drawing("Coupon mask preview")).not.toBeNull();
  expect(document.querySelector(".micro-canvas")!.hasAttribute("data-stale")).toBe(true);
  expect(button("Save coupon").disabled).toBe(true);
  await click(document.querySelector('[aria-label="Remove R02"]')!);
  await settle();
  expect(field("R03 Gap µm").value).toBe("10"); // the wrong text did not move to the next row
  await pressButton("Save coupon");
  expect(api.saveMicroCoupon.mock.lastCall![1].devices.map((item: { id: string }) => item.id)).toEqual(["R01", "R03"]);
});

it("03: a name that the mask cannot take is explained at once, and the last drawing stays", async () => {
  await openTab("03");
  const asked = api.previewMicroCoupon.mock.calls.length;
  await type("Device 1 ID", "r01 wide");
  expect(document.body.textContent).toContain("Name R01 WIDE: Start with a capital letter. Use only capital letters, digits and _, at most 24.");
  expect(field("Device 1 ID").getAttribute("aria-invalid")).toBe("true");
  expect(api.previewMicroCoupon.mock.calls.length).toBe(asked);
  expect(drawing("Coupon mask preview")).not.toBeNull();
  expect(button("Save coupon").disabled).toBe(true);
  await type("Device 1 ID", "r01_wide");
  await pressButton("Save coupon");
});

/** The one question on the screen is about these saved values, and starts on the button that loses nothing. */
const asked = () => expect(openQuestion()).toMatchObject({ title: "Load the saved values?", message: "The changes you typed are lost.", yes: "Load the saved values", no: "Keep my changes", danger: "yes" });
const reply = async (value: "yes" | "no") => { await act(async () => answer(value)); await settle(); };

it("01: the button beside a refused save keeps the typed values until the question is answered", async () => {
  await openTab("01");
  await click(button("Edit process values"));
  await type("Process revision", "0.2.0");
  api.saveProcessProfile.mockRejectedValueOnce(new Error("Substrate: a confirmed fact needs its source"));
  await pressButton("Save process revision");
  await pressButton("Load the saved values");
  asked();
  await reply("no");
  expect(field("Process revision").value).toBe("0.2.0");
  expect(document.querySelector("[role=alert]")).not.toBeNull();
  await pressButton("Load the saved values");
  await reply("yes");
  expect(field("Process revision").value).toBe("0.1.0");
  expect(document.querySelector("[role=alert]")).toBeNull();
});

it("01: with nothing typed the profile is read again without a question", async () => {
  api.processProfile.mockRejectedValueOnce(new Error("The service did not answer"));
  await mount(<MicrofabricationPanel project={project} onSaved={vi.fn(async () => undefined)} onNative={vi.fn()} onClose={vi.fn()} />);
  await settle();
  await pressButton("Reload");
  expect(openQuestion()).toBeNull();
  expect(document.body.textContent).toContain("One film");
});

it("02: the button beside a refused device asks too, and only when something was typed", async () => {
  await openTab("02");
  await type("Track width", "12");
  api.saveMicroDevice.mockRejectedValueOnce(new Error("Change the device revision"));
  await pressButton("Save device");
  await pressButton("Load the saved values");
  asked();
  await reply("no");
  expect(field("Track width").value).toBe("12");
  await pressButton("Load the saved values");
  await reply("yes");
  expect(field("Track width").value).toBe("10");
  expect(locked()).toEqual([]);
  api.exportMicroDevice.mockRejectedValueOnce(new Error("KLayout did not answer"));
  await pressButton("Export review package");
  await pressButton("Reload saved device");
  expect(openQuestion()).toBeNull();
});
