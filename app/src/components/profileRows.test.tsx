// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type { ProjectInfo } from "../types";
import { answer, openQuestion } from "../ide/ask";
import { click, mount, typeText } from "../ui/testing";
import type { ProcessFact, ProcessProfile } from "./MicrofabricationPanel";

const api = { openProject: vi.fn(), processProfile: vi.fn(), saveProcessProfile: vi.fn(), microDevice: vi.fn(), microCoupon: vi.fn(), previewMicroDevice: vi.fn() };
const mntApi = { materials: vi.fn(), showcase: vi.fn(), adopt: vi.fn(), propertyCatalogue: vi.fn() };
vi.mock("../api/client", async importOriginal => ({ ...(await importOriginal<typeof import("../api/client")>()), api }));
vi.mock("../api/mntClient", async importOriginal => ({ ...(await importOriginal<typeof import("../api/mntClient")>()), mntApi }));
const { MicrofabricationPanel } = await import("./MicrofabricationPanel");
const { forgetPlaces } = await import("./mnt/place");

const project = { root: "/lab", descriptorPath: "/lab/film.sbproj", descriptor: { name: "Film" } } as unknown as ProjectInfo;
const unknown: ProcessFact = { value: null, status: "unknown", source: null, note: "" };
const assumed = (value: string | number): ProcessFact => ({ value, status: "assumed", source: null, note: "" });
const resistivity = { name: "resistivity_ohm_m", value: 2.214e-8, unit: "ohm*m", status: "assumed" as const, source: "materials library: Gold", note: "" };
const profile: ProcessProfile = {
  schemaVersion: 1, id: "film", revision: "0.1.0", name: "One film", laboratory: null, substrate: unknown, notes: [], rules: [],
  materials: [{ id: "sensor-metal", material: assumed("gold"), thicknessNm: assumed(100), properties: [resistivity] }],
  masks: [{ id: "metal", purpose: "Conductor", layer: assumed(1), datatype: assumed(0), polarity: unknown }],
};
const stateOf = (next: ProcessProfile) => ({ configured: true, fabricationApproved: false, profile: next, path: "process/profile.json", sha256: next.revision, counts: { unknown: 2, assumed: 4, confirmed: 0 } });
const value = (name: string) => ({ name, value: 1, unit: "u", source: "s", sourceText: "Handbook", adoptable: true, status: "assumed" });

beforeEach(() => {
  forgetPlaces();
  vi.clearAllMocks();
  api.openProject.mockResolvedValue(project);
  api.processProfile.mockResolvedValue(stateOf(profile));
  api.saveProcessProfile.mockImplementation(async (_path: string, next: ProcessProfile) => stateOf(next));
  api.microDevice.mockResolvedValue({ configured: true, device: { maskId: "metal" }, sha256: "d" });
  api.microCoupon.mockResolvedValue({ configured: false, coupon: { devices: [{ id: "R01", device: { maskId: "metal" } }] } });
  api.previewMicroDevice.mockRejectedValue(new Error("no mask"));
  mntApi.showcase.mockResolvedValue({ projects: [] });
  mntApi.propertyCatalogue.mockResolvedValue({ properties: [{ name: "resistivity_ohm_m", label: "Resistivity" }] });
  mntApi.materials.mockResolvedValue({ note: "", materials: [["au", "Gold"], ["si", "Silicon (single crystal)"], ["sio2", "Silicon dioxide (thermal / fused silica)"]].map(([id, name]) => ({ id, name, category: "", color: "#888", properties: [value("resistivity_ohm_m")] })) });
  mntApi.adopt.mockResolvedValue({ adopted: { name: "resistivity_ohm_m", value: 1 } });
});

const settle = () => act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); });
const field = (label: string) => document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent) === text)!;
const press = async (text: string) => { expect(button(text).disabled, text).toBe(false); await click(button(text)); await settle(); };
const type = async (label: string, text: string) => { await act(async () => field(label).focus()); await typeText(field(label), text); await settle(); };
const reply = async (said: "yes" | "no") => { await act(async () => answer(said)); await settle(); };
const sent = () => api.saveProcessProfile.mock.lastCall![1] as ProcessProfile;
const warning = () => [...document.querySelectorAll(".runtime-body > .mnt-warning")].map(item => item.textContent);
async function open(edit = true) {
  await mount(<MicrofabricationPanel project={project} onSaved={vi.fn(async () => undefined)} onNative={vi.fn()} onClose={vi.fn()} />);
  await settle();
  if (edit) await press("Edit process values");
}

it("a layer and a mask are added with unknown values, named, and saved", async () => {
  await open();
  await press("Add layer");
  expect(document.activeElement).toBe(field("Name of layer 2"));
  expect(field("Name of layer 2").value).toBe("layer-2");
  await type("Name of layer 2", "polymer-film");
  expect(document.activeElement).toBe(field("Name of layer 2")); // the row stays the same row while its name changes
  await press("Add mask");
  await type("Name of mask 2", "opening");
  await type("Purpose of mask 2", "Contact opening");
  await press("Save process revision");
  expect(sent()).toMatchObject({ revision: "0.1.1", materials: [profile.materials[0], { id: "polymer-film", material: unknown, thicknessNm: unknown }], masks: [profile.masks[0], { id: "opening", purpose: "Contact opening", layer: unknown, datatype: unknown, polarity: unknown }] });
});

it("an empty name and a name that is taken are refused with a sentence, and what is typed in the row stays", async () => {
  await open();
  await press("Add layer");
  await type("Name of layer 2", "sensor-metal");
  expect(button("Save process revision").title).toBe('Name of layer 2: There is a layer "sensor-metal" already.');
  expect(field("Process profile JSON").value).toContain('"layer-2"');
  await type("Name of layer 2", " ");
  expect(button("Save process revision").title).toBe("Name of layer 2: Enter a name.");
  await type("Name of layer 2", "sensor-metal-2");
  await press("Save process revision");
  expect(sent().materials.map(layer => layer.id)).toEqual(["sensor-metal", "sensor-metal-2"]);
});

it("an empty row goes at once, a row with values is asked about", async () => {
  await open();
  await press("Add layer"); await press("Remove layer-2");
  expect(openQuestion()).toBeNull();
  expect(field("Name of layer 2")).toBeNull();
  expect(document.activeElement).toBe(button("Add layer"));
  await press("Remove sensor-metal");
  expect(openQuestion()).toMatchObject({ title: "Remove the layer sensor-metal?", message: "Its values are removed with it.", danger: "yes" });
  await reply("no");
  expect(field("Name of layer 1").value).toBe("sensor-metal");
  await press("Remove sensor-metal"); await reply("yes");
  await press("Save process revision");
  expect(sent().materials).toEqual([]);
});

it("what is typed in a row stays with this row when another one goes", async () => {
  await open();
  await press("Add layer");
  const status = document.querySelector<HTMLSelectElement>('select[aria-label="layer-2 thickness status"]')!;
  await act(async () => { status.value = "assumed"; status.dispatchEvent(new Event("change", { bubbles: true })); });
  await type("layer-2 thickness value", "1,000");
  await press("Remove sensor-metal"); await reply("yes");
  expect(field("Name of layer 1").value).toBe("layer-2");
  expect(field("layer-2 thickness value").value).toBe("1,000");
});

it("a mask that the resistor of tab 02 uses says so when it goes or gets another name", async () => {
  await open();
  await press("Remove metal");
  expect(openQuestion()!.list).toEqual(["The resistor of tab 02 uses this mask."]);
  await reply("no");
  expect(warning()).toEqual([]);
  await type("Name of mask 1", "conductor");
  expect(warning()).toEqual(['Warning: The resistor of tab 02 uses the mask "metal", which this profile no longer has. After saving, choose another mask there.']);
  await type("Name of mask 1", "metal");
  expect(warning()).toEqual([]);
});

it("tab 02 shows a mask that the profile no longer has as such, so that another one can be chosen", async () => {
  api.microDevice.mockResolvedValue({ configured: true, sha256: "d", device: { schemaVersion: 1, kind: "serpentine-resistor", revision: "0.1.0", maskId: "old", widthUm: 10, gapUm: 10, lengthUm: 300, legs: 6, padUm: 100, leadUm: 80, sheetResistanceOhm: null, sheetSource: "" } });
  await open(false);
  await press("02 · Device & mask review");
  const mask = document.querySelector<HTMLSelectElement>('select[aria-label="Device mask"]')!;
  expect([...mask.options].map(option => option.textContent)).toEqual(["old (not in the profile)", "metal"]);
  expect(mask.value).toBe("old");
});

it("the name of the process and the laboratory are fields", async () => {
  await open();
  await type("Name of the process", "Two films");
  await type("Laboratory", "Clean room A");
  await press("Save process revision");
  expect(sent()).toMatchObject({ name: "Two films", laboratory: "Clean room A" });
  await type("Laboratory", "");
  await press("Save process revision");
  expect(sent().laboratory).toBeNull();
  await type("Name of the process", "");
  expect(button("Save process revision").title).toBe("Name of the process: Enter a name.");
});

it("copied material values stand under their layer and can be taken out", async () => {
  await open(false);
  const values = () => document.querySelector('[aria-label="Material values of sensor-metal"]');
  expect(values()!.textContent).toContain("Resistivity2.214e-8 ohm*massumed");
  expect(values()!.textContent).toContain("Source: materials library: Gold");
  expect(button("Remove Resistivity of sensor-metal")).toBeUndefined();
  await press("Edit process values");
  await press("Remove Resistivity of sensor-metal");
  expect(values()).toBeNull();
  await press("Save process revision");
  expect(sent().materials[0]).toEqual({ id: "sensor-metal", material: assumed("gold"), thicknessNm: assumed(100) });
});

it("material values that nobody knows yet are named in one line", async () => {
  const others = ["tcr_per_k", "density_kg_m3"].map(name => ({ ...resistivity, name, value: null, status: "unknown" as const, source: null }));
  api.processProfile.mockResolvedValue(stateOf({ ...profile, materials: [{ ...profile.materials[0]!, properties: [resistivity, ...others] }] }));
  mntApi.propertyCatalogue.mockResolvedValue({ properties: [{ name: "tcr_per_k", label: "Temperature coefficient" }, { name: "density_kg_m3", label: "Mass density" }] });
  await open();
  const values = document.querySelector('[aria-label="Material values of sensor-metal"]')!;
  expect(values.querySelectorAll("button")).toHaveLength(1);
  expect(values.textContent).toContain("Not known yet: Temperature coefficient, Mass density");
});

it("without the words of the service a copied value is shown under its stored name", async () => {
  mntApi.propertyCatalogue.mockRejectedValue(new Error("404"));
  await open(false);
  expect(document.querySelector('[aria-label="Material values of sensor-metal"]')!.textContent).toContain("resistivity_ohm_m");
  expect(document.querySelector("[role=alert]")).toBeNull();
});

async function adopt(layer: ProcessFact, from: string) {
  api.processProfile.mockResolvedValue(stateOf({ ...profile, materials: [{ id: "film", material: layer, thicknessNm: unknown }] }));
  await open(false);
  await press("04 · MNT workbench"); await press("Materials");
  const place = [...document.querySelectorAll("details")].find(item => item.querySelector("summary")?.textContent?.trim() === from)!;
  await click(place.querySelector("button")!); await settle();
}

it.each([["polyimide", "Gold"], ["silicon dioxide", "Silicon (single crystal)"], ["silicon", "Silicon dioxide (thermal / fused silica)"],
  ["gold oxide", "Gold"], ["silicon carbide", "Silicon (single crystal)"], ["Silicon oxynitride, PECVD", "Silicon (single crystal)"], ["gold tin alloy", "Gold"], ["gold on chromium", "Gold"], ["amorphous silicon", "Silicon (single crystal)"], ["Si-N", "Silicon (single crystal)"]])("a layer of %s does not take a value of %s without a question", async (material, from) => {
  await adopt(assumed(material), from);
  expect(openQuestion()).toMatchObject({ title: "Take the value of another material?", message: `The layer film is ${material}. This value is the resistivity_ohm_m of ${from}.`, yes: "Take it" });
  await reply("no");
  expect(mntApi.adopt).not.toHaveBeenCalled();
});

it.each([["Gold", "Gold"], ["sputtered Au", "Gold"], ["SiO2", "Silicon dioxide (thermal / fused silica)"], ["silicon", "Silicon (single crystal)"],
  ["Gold (Au), e-beam evaporated, 100 nm thin film", "Gold"], ["thermally grown silicon dioxide (SiO2)", "Silicon dioxide (thermal / fused silica)"], ["p-type silicon <100> wafer", "Silicon (single crystal)"], ["gold 99.99 %, 0.5µm", "Gold"]])("a layer of %s takes a value of %s at once", async (material, from) => {
  await adopt(assumed(material), from);
  expect(openQuestion()).toBeNull();
  expect(mntApi.adopt).toHaveBeenCalledOnce();
});

it("a layer whose material is not known yet is not asked about", async () => {
  await adopt(unknown, "Gold");
  expect(mntApi.adopt).toHaveBeenCalledOnce();
});

it("a yes takes the value of the other material", async () => {
  await adopt(assumed("polyimide"), "Gold");
  await reply("yes");
  expect(mntApi.adopt).toHaveBeenCalledExactlyOnceWith(project.descriptorPath, "film", "au", "resistivity_ohm_m", "0.1.0");
});
