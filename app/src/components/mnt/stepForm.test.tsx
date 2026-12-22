// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type { ProcessDoc, StepField, StepKinds } from "../../api/mntClient";
import type { ProjectInfo } from "../../types";
import { click, mount, typeText } from "../../ui/testing";

const service = { materials: vi.fn(), showcase: vi.fn(), process: vi.fn(), saveProcess: vi.fn(), simulate: vi.fn(), stepKinds: vi.fn(), masks: vi.fn(), maskLibrary: vi.fn(), previewMasks: vi.fn() };
vi.mock("../../api/mntClient", async importOriginal => ({ ...(await importOriginal<typeof import("../../api/mntClient")>()), mntApi: service }));
vi.mock("../../api/client", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/client")>();
  return { ...actual, api: { ...actual.api, processProfile: async () => ({ configured: false }) } };
});
const { MntWorkbench } = await import("./MntWorkbench");
const { forgetPlaces } = await import("./place");

const field = (name: string, label: string, type: StepField["type"], more: Partial<StepField> = {}): StepField => ({ name, label, type, unit: "", required: false, choices: [], minimum: null, maximum: null, above: null, maximumLetters: 256, default: null, empty: null, ...more });
const nm = (name: string, label: string, required: boolean) => field(name, label, "number", { unit: "nm", required, above: 0, maximum: 1e7 });
const words = [field("title", "Name of the step", "text"), field("note", "Note", "text", { maximumLetters: 4000 })];
const material = field("material", "Material", "material", { required: true });
const side = field("side", "Side", "choice", { choices: [{ value: "front", label: "front side" }, { value: "back", label: "back side" }], default: "front" });
const kinds: StepKinds = { materials: [{ id: "si", name: "Silicon" }, { id: "au", name: "Gold" }], kinds: [
  { kind: "deposit", title: "Deposit a film", rule: "The film is put on.", hint: "", fields: [material, nm("thicknessNm", "Thickness", true), field("mode", "Way of deposition", "choice", { required: true, choices: [{ value: "directional", label: "straight down" }, { value: "conformal", label: "equally on every surface" }] }), side, field("method", "Method", "text"), ...words] },
  { kind: "expose", title: "Expose through a mask", rule: "Light passes.", hint: "", fields: [field("mask", "Mask", "mask", { required: true }), side, ...words] },
  { kind: "etch", title: "Etch", rule: "Away.", hint: "", fields: [material, field("method", "Method", "choice", { required: true, choices: [{ value: "dry-anisotropic", label: "dry" }, { value: "wet-isotropic", label: "wet" }] }), nm("depthNm", "Depth", false), side, ...words] },
  { kind: "oxidize", title: "Grow oxide", rule: "Oxide.", hint: "Give the thickness, or the gas, the temperature and the time.", fields: [nm("thicknessNm", "Thickness", false), field("ambient", "Furnace gas", "choice", { empty: "not given", choices: [{ value: "dry", label: "dry oxygen" }, { value: "wet", label: "steam" }] }), field("temperatureC", "Temperature", "number", { unit: "°C", minimum: 600, maximum: 1300 }), ...words] },
] };
const project = { root: "/lab", descriptorPath: "/lab/film.sbproj", descriptor: { name: "Film" } } as unknown as ProjectInfo;
const blank = { schemaVersion: 1, id: "p", name: "Film", revision: "0.1.0", substrate: { material: "si", thicknessUm: 525, orientation: "100" }, cut: { lengthUm: 200, columns: 400 }, masks: [], steps: [] } as unknown as ProcessDoc;
/** With things that no field shows, on every level. */
const full = { ...blank, owner: "me", masks: [{ id: "m", name: "Pads", intervalsAre: "clear", intervals: [[20, 40]], gds: { layer: 3 } }], steps: [
  { id: "film", kind: "deposit", title: "Gold", material: "au", thicknessNm: 50, mode: "directional", note: "two\nlines", equipment: "evaporator-2", planned: { by: "me" } },
  { id: "light", kind: "expose", title: "Print", mask: "m" },
  { id: "cut", kind: "etch", title: "Open", material: "au", method: "wet-isotropic", depthNm: 50, side: null, equipment: "bench" },
] } as unknown as ProcessDoc;
const picture = (process: ProcessDoc) => ({ lengthUm: 200, zMinNm: -10, zMaxNm: 10, digest: "d", scope: "", label: "formula", steps: [{ id: "start", kind: "substrate", title: "Substrate", rule: "", warnings: [], shapes: [] },
  ...process.steps.map(step => ({ id: step.id, kind: step.kind, title: step.title ?? step.kind, side: "front", rule: "", warnings: [], shapes: [] }))] });

const onDirty = vi.fn();
beforeEach(() => {
  forgetPlaces();
  vi.resetAllMocks();
  service.materials.mockResolvedValue({ note: "", materials: [] });
  service.showcase.mockResolvedValue({ projects: [] });
  service.stepKinds.mockResolvedValue(kinds);
  service.simulate.mockImplementation(async ({ process }: { process: ProcessDoc }) => picture(process));
  service.saveProcess.mockImplementation(async (_path: string, next: ProcessDoc) => ({ configured: true, path: "mnt/process.json", process: next, sha256: "p2", digest: "e" }));
});
const settle = () => act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); });
const button = (text: string) => [...document.querySelectorAll("button")].find(item => item.textContent === text)!;
const press = async (text: string) => { expect(button(text).disabled, text).toBe(false); await click(button(text)); await settle(); };
const input = (label: string) => document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
const type = (label: string, text: string) => typeText(input(label), text);
const choose = (label: string, value: string) => act(async () => {
  const list = input(label) as unknown as HTMLSelectElement;
  expect([...list.options].map(option => option.value), label).toContain(value);
  list.value = value; list.dispatchEvent(new Event("change", { bubbles: true }));
});
const another = (label: string) => choose(label, [...(input(label) as unknown as HTMLSelectElement).options].at(-1)!.value);
const listed = () => [...document.querySelectorAll(".mnt-steps button")].map(item => item.textContent);
const written = () => JSON.parse(input("Process JSON").value) as ProcessDoc;
const said = () => [...document.querySelectorAll("[role=status], [role=alert]")].map(item => item.textContent);
async function open(process: ProcessDoc) {
  service.process.mockResolvedValue({ configured: true, path: "mnt/process.json", process, sha256: "p1", digest: "d" });
  await mount(<MntWorkbench project={project} onDirty={onDirty} />); await settle();
  await press("Process");
}
const pick = (name: string) => press(listed().find(item => item!.includes(name))!);

it("the fields of a mask say that its stretches do not come from the mask set", async () => {
  await open(full);
  await pick("Print");
  await press("Change step");
  expect(document.querySelector(".mnt-stretches")!.textContent).toContain("Type the stretches here: they are not taken from the mask set in Masks.");
});

it("a first film is added to an empty process and saved without a letter of JSON", async () => {
  await open(blank);
  expect(document.body.textContent).toContain("This process has no steps yet. Press Add step");
  await press("Add step");
  expect(document.activeElement).toBe(input("Kind of step"));
  expect(button("Add to the process").disabled).toBe(true);
  expect(button("Add to the process").title).toBe("Choose the material first.");
  await choose("Material", "au");
  expect(button("Add to the process").title).toBe("Thickness: Enter a number.");
  await type("Thickness", "96,4");
  await press("Add to the process");
  const film = { id: "deposit-1", kind: "deposit", mode: "directional", material: "au", thicknessNm: 96.4 };
  expect(service.simulate).toHaveBeenLastCalledWith({ process: { ...blank, steps: [film] } });
  expect(listed()).toEqual(["Bare wafer", "1. deposit"]);
  expect(said()).toEqual(["Step 1 is added. It is kept when you save."]);
  await press("Save as a new revision");
  expect(service.saveProcess).toHaveBeenCalledWith("/lab/film.sbproj", { ...blank, revision: "0.1.1", steps: [film] }, "p1");
});

it("a new step goes behind the chosen one, with a name of its own", async () => {
  await open(full);
  await pick("Gold");
  await press("Add step");
  expect(document.querySelector(".mnt-step-form h4")!.textContent).toBe("New step after 1. Gold");
  await choose("Kind of step", "etch");
  await choose("Material", "si"); await type("Name of the step", "Clean cut");
  await press("Add to the process");
  expect(listed()).toEqual(["Bare wafer", "1. Gold", "2. Clean cut", "3. Print", "4. Open"]);
  expect(written().steps[1]).toEqual({ id: "etch-1", kind: "etch", title: "Clean cut", method: "dry-anisotropic", material: "si" });
  expect(document.querySelector(".mnt-steps .selected")!.textContent).toBe("2. Clean cut");
});

it("a changed step keeps everything that has no field", async () => {
  await open(full);
  await pick("Gold"); await press("Change step");
  expect(input("Note").value).toBe("two\nlines");
  await type("Thickness", "80");
  await press("Change the step");
  const [film, ...others] = full.steps;
  expect(written()).toEqual({ ...full, steps: [{ ...film, thicknessNm: 80 }, ...others] });
  await pick("Open"); await press("Change step");
  await type("Depth", ""); // it can stay empty: the layer is etched through
  await press("Change the step");
  const { depthNm: _, ...rest } = full.steps[2];
  expect(written().steps[2]).toEqual(rest);
  expect(written().steps[2]).toHaveProperty("side", null);
});

it("steps are moved and removed, and Undo takes each back", async () => {
  await open(full);
  await pick("Open");
  expect(button("Later").disabled).toBe(true);
  await press("Earlier");
  expect(listed()).toEqual(["Bare wafer", "1. Gold", "2. Open", "3. Print"]);
  expect(document.querySelector(".mnt-steps .selected")!.textContent).toBe("2. Open");
  expect(said()).toEqual(["Open is now step 2."]);
  await press("Remove step");
  expect(listed()).toEqual(["Bare wafer", "1. Gold", "2. Print"]);
  expect(said()).toEqual(["Step 2, Open, is removed. Undo brings it back."]);
  await press("Undo"); await press("Undo");
  expect(written()).toEqual(full);
  expect(listed()).toEqual(["Bare wafer", "1. Gold", "2. Print", "3. Open"]);
  expect(document.body.textContent).not.toContain("changes that are not saved");
});

it("a new mask is made with the exposure, and the mask of another one says who uses it too", async () => {
  await open(full);
  await press("Add step");
  await choose("Kind of step", "expose");
  await another("Mask");
  await type("Name of the mask", "Contacts");
  await type("Stretch 1 from", "60"); await type("Stretch 1 to", "50");
  expect(button("Add to the process").title).toBe("Stretch 1: the end must be higher than the start.");
  await type("Stretch 1 to", "80,5");
  await press("Add to the process");
  expect(written().masks).toEqual([full.masks[0], { id: "mask-1", name: "Contacts", intervalsAre: "clear", intervals: [[60, 80.5]] }]);
  expect(written().steps[3]).toEqual({ id: "expose-1", kind: "expose", mask: "mask-1" });
  await press("Change step");
  await choose("Mask", "m");
  expect(document.querySelector(".mnt-stretches")!.textContent).toContain("Print uses this mask too");
  await press("Add a stretch"); await type("Stretch 2 from", "100"); await type("Stretch 2 to", "120");
  await press("Change the step");
  expect(written().masks[0]).toEqual({ ...full.masks[0], intervals: [[20, 40], [100, 120]] });
});

it("both ends of a stretch are taken, whichever is typed first", async () => {
  await open({ ...full, masks: [{ ...full.masks[0], intervals: [[60, 80]] }] });
  await pick("Print");
  await press("Change step");
  await type("Stretch 1 to", "40");
  expect(button("Change the step").title).toBe("Stretch 1: the end must be higher than the start.");
  await type("Stretch 1 from", "20");
  await press("Change the step");
  expect(written().masks[0].intervals).toEqual([[20, 40]]);
});

it("a mask whose name is no text is shown with its id, and nothing breaks", async () => {
  await open({ ...full, masks: [{ ...full.masks[0], name: { en: "Metal" } as unknown as string }] });
  await pick("Print");
  await press("Change step");
  expect([...(input("Mask") as unknown as HTMLSelectElement).options].map(option => option.textContent)).toContain("m");
  expect(input("Name of the mask").value).toBe("m");
});

it("says when nothing was changed, and nothing about a step after the process was saved", async () => {
  await open(full);
  await pick("Gold");
  await press("Change step");
  await press("Change the step");
  expect(said()).toEqual(["Nothing was changed."]);
  await press("Change step");
  await type("Thickness", "77");
  await press("Change the step");
  expect(said()[0]).toContain("It is kept when you save.");
  await press("Save as a new revision");
  expect(said().join(" ")).not.toContain("It is kept when you save.");
});

it("a step that another program changed meanwhile is not written over", async () => {
  await open(full);
  await pick("Gold");
  await press("Change step");
  await type("Thickness", "50");
  service.process.mockResolvedValue({ configured: true, path: "mnt/process.json", sha256: "p9", digest: "d9", process: { ...full, steps: full.steps.map(step => step.title === "Gold" ? { ...step, thicknessNm: 77 } : step) } });
  await press("Materials"); await press("Process");
  await press("Change the step");
  expect(said().join(" ")).toContain("This step was changed in the file after you opened it here.");
  expect(JSON.stringify(written())).toContain('"thicknessNm":77');
});

it("a step that cannot be drawn is not taken: the fields stay, and the reason uses their words", async () => {
  await open(full);
  await press("Add step");
  await choose("Kind of step", "oxidize");
  service.simulate.mockRejectedValueOnce(new Error("Step 4 (oxidize): give ambient and temperatureC or a fixed thicknessNm"));
  await press("Add to the process");
  expect(said()).toEqual(["Step 4 (oxidize): give Furnace gas and Temperature or a fixed Thickness"]);
  expect(written()).toEqual(full);
  await type("Thickness", "100");
  expect(said()).toEqual([]);
  await press("Add to the process");
  expect(written().steps).toHaveLength(4);
  await pick("Gold");
  service.simulate.mockRejectedValueOnce(new Error("Step 1 (Print): there is no resist"));
  await press("Remove step");
  expect(said()).toEqual(["Not removed. Step 1 (Print): there is no resist"]);
  expect(written().steps).toHaveLength(4);
});

it("the fields stay while something is looked up in another section, and so do steps that are not saved", async () => {
  await open(blank);
  await press("Add step");
  expect(onDirty).toHaveBeenLastCalledWith(false);
  await another("Material");
  await type("Name of the material", "gold");
  expect(onDirty).toHaveBeenLastCalledWith(true); // so the window asks before it closes
  expect(document.querySelector(".mnt-step-form")!.textContent).toContain("The library calls it au.");
  await type("Name of the material", "parylene"); await type("Thickness", "500");
  await press("Materials"); await press("Process");
  expect(input("Name of the material").value).toBe("parylene");
  await press("Add to the process");
  await press("Materials"); await press("Process");
  expect(listed()).toEqual(["Bare wafer", "1. deposit"]);
  await press("Change step");
  expect((input("Material") as unknown as HTMLSelectElement).value).toBe("parylene");
});

it("the fields of a step that is no longer in the file are closed", async () => {
  await open(full);
  await pick("Gold"); await press("Change step"); await type("Thickness", "80");
  await press("Materials");
  service.process.mockResolvedValue({ configured: true, path: "mnt/process.json", process: { ...full, steps: full.steps.slice(1) }, sha256: "p9", digest: "x" });
  await press("Process");
  expect(document.querySelector(".mnt-step-form")).toBeNull();
  expect(onDirty).toHaveBeenLastCalledWith(false);
  expect(button("Add step").disabled).toBe(false);
});

it("the buttons wait while the picture is not from the text", async () => {
  await open(full);
  await typeText(input("Process JSON") as unknown as HTMLTextAreaElement, JSON.stringify({ ...full, steps: full.steps.slice(1) }));
  expect(button("Add step").disabled).toBe(true);
  expect(document.querySelector("[aria-label='Change the steps']")!.textContent).toContain("Press Draw without saving first.");
  await press("Draw without saving");
  expect(button("Add step").disabled).toBe(false);
  // The steps are the same, but the mask has no stretches yet: the fields would have nothing to show.
  await typeText(input("Process JSON") as unknown as HTMLTextAreaElement, JSON.stringify({ ...full, masks: [...full.masks, { id: "n" }] }));
  expect([button("Add step").disabled, button("Change step").disabled]).toEqual([true, true]);
  service.simulate.mockRejectedValueOnce(new Error("Mask 2: intervalsAre must be clear or opaque"));
  await press("Draw without saving");
  expect([button("Add step").disabled, button("Change step").disabled]).toEqual([true, true]);
  await typeText(input("Process JSON") as unknown as HTMLTextAreaElement, "{");
  expect(document.querySelector("[aria-label='Change the steps']")!.textContent).toContain("Correct the text below first.");
});

it("a kind without fields is left to the text, and a list that cannot be read can be asked for again", async () => {
  await open({ ...blank, steps: [{ id: "x", kind: "plate", title: "Plate" }] } as unknown as ProcessDoc);
  service.stepKinds.mockRejectedValueOnce(new Error("404 Not Found"));
  await press("Change step");
  expect(said()[0]).toContain("The list of steps could not be read. 404 Not Found");
  await press("Read again");
  expect(document.querySelector(".mnt-step-form")!.textContent).toContain("has no fields here. Change it in the text below.");
  await press("Close without a change");
  expect(document.activeElement).toBe(button("Add step"));
  expect(input("Process JSON").readOnly).toBe(false);
});
