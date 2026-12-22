// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type { MaskCheck, MaskPreview, MaskSet } from "../../api/mntClient";
import type { ProjectInfo } from "../../types";
import { click, mount, typeText } from "../../ui/testing";
import type { ProcessFact } from "../MicrofabricationPanel";

const service = { materials: vi.fn(), showcase: vi.fn(), process: vi.fn(), masks: vi.fn(), maskLibrary: vi.fn(), previewMasks: vi.fn(), saveMasks: vi.fn(), exportMasks: vi.fn() };
vi.mock("../../api/mntClient", async importOriginal => ({ ...(await importOriginal<typeof import("../../api/mntClient")>()), mntApi: service }));
const { MntWorkbench } = await import("./MntWorkbench");

const project = { root: "/lab", descriptorPath: "/lab/film.sbproj", descriptor: { name: "Film" } } as unknown as ProjectInfo;
const layers = [{ id: "m1", name: "Metal", gdsLayer: 1 }, { id: "opening", name: "Opening", gdsLayer: 2 }];
const maskset = { schemaVersion: 1, id: "m", name: "Masks", revision: "0.1.0", field: { widthUm: 100, heightUm: 100 }, layers, devices: [], rules: [] } as unknown as MaskSet;
const fact = (value: number | null, status: ProcessFact["status"] = "assumed"): ProcessFact => ({ value, status, source: null, note: "from the wall chart" });
const profile = (width: ProcessFact, gap: ProcessFact) => ({ rules: [{ id: "minimum-width", description: "Smallest width", valueUm: width }, { id: "minimum-gap", description: "Smallest gap", valueUm: gap }, { id: "alignment-tolerance", description: "Shift", valueUm: fact(2) }] });
const check = (id: string, status: MaskCheck["status"], count = 0): MaskCheck => ({ id, kind: "width", layer: "m1", status, count });

beforeEach(() => {
  vi.clearAllMocks();
  service.materials.mockResolvedValue({ note: "", materials: [] });
  service.showcase.mockResolvedValue({ projects: [] });
  service.masks.mockResolvedValue({ configured: true, maskset, sha256: "m1" });
  service.maskLibrary.mockResolvedValue({ devices: [] });
  service.previewMasks.mockImplementation(async (doc: MaskSet) => ({ layers: [], checks: doc.rules.map(rule => check(rule.id as string, "review")), warnings: [], devices: [], wafer: null, tool: "KLayout" }) as unknown as MaskPreview);
  service.saveMasks.mockImplementation(async (_path: string, next: MaskSet) => ({ configured: true, maskset: next, sha256: "m2" }));
});

const button = (text: string) => [...document.querySelectorAll("button")].find(item => item.textContent === text)!;
const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); });
const press = async (text: string) => { expect(button(text).disabled).toBe(false); await click(button(text)); await settle(); };
const field = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Mask set JSON"]')!;
const status = () => [...document.querySelectorAll(".mnt-masks [role=status]")].map(item => item.textContent).join(" ");
async function open(values?: ReturnType<typeof profile>) {
  await mount(<MntWorkbench project={project} profile={values} />);
  await click(button("Masks"));
  await settle();
}
const exported = (checks: MaskCheck[], rulesSaid: string) => service.exportMasks.mockResolvedValue({ id: "e", artifacts: [{ name: "maskset.gds", path: "runs/e/maskset.gds" }], checks, rulesSaid, gdsSha256: "0123456789abcdef", readbackIdentical: true });

it("the message of an export names a rule that failed, and leads to the rules", async () => {
  service.masks.mockResolvedValue({ configured: true, maskset: { ...maskset, rules: [{ id: "w" }] }, sha256: "m1" });
  exported([check("w", "failed", 8)], "1 rule failed with 8 findings.");
  await open();
  await press("Export GDS and read back");
  const warning = document.querySelector(".mnt-masks [role=status] .mnt-warning")!;
  expect(warning.textContent).toBe("Warning: 1 rule failed with 8 findings. Show the rules");
  expect(status()).toContain("runs/e/maskset.gds");
  await press("Show the rules");
  expect(document.activeElement).toBe(document.querySelector('table[aria-label="Rules"]'));
});

it("an export without a failed rule says how the rules ended, without a warning", async () => {
  exported([], "No rules were checked: this mask set has none.");
  await open();
  await press("Export GDS and read back");
  expect(status()).toContain("as your masks. No rules were checked: this mask set has none. You find it in your project: runs/e/maskset.gds");
  expect(document.querySelector(".mnt-masks .mnt-warning")).toBeNull();
  expect(button("Show the rules")).toBeUndefined();
});

it("the rules of the profile become rules of each layer, and nothing is saved before the person saves", async () => {
  await open(profile(fact(5), fact(3, "confirmed")));
  expect(document.querySelector(".mnt-masks")!.textContent).toContain("smallest width 5 µm, smallest gap 3 µm");
  await press("Take the rules of the profile");
  const rules = JSON.parse(field().value).rules;
  expect(rules.map((rule: Record<string, unknown>) => [rule.id, rule.kind, rule.layer])).toEqual([
    ["minimum-width-m1", "width", "m1"], ["minimum-gap-m1", "space", "m1"], ["minimum-width-opening", "width", "opening"], ["minimum-gap-opening", "space", "opening"]]);
  expect(rules[0].value).toEqual(fact(5));
  expect(rules[1].value).toEqual(fact(3, "confirmed"));
  expect(service.previewMasks).toHaveBeenLastCalledWith(expect.objectContaining({ rules }));
  expect(service.saveMasks).not.toHaveBeenCalled();
  expect(status()).toBe("The rules of the profile are taken for 2 layers. Save the mask set to keep them.");
  expect(button("Take the rules of the profile")).toBeUndefined(); // they are here
  await press("Save mask set");
  expect(service.saveMasks).toHaveBeenCalledWith("/lab/film.sbproj", expect.objectContaining({ rules, revision: "0.1.1" }), "m1");
});

it("a value that changed in the profile is offered again and replaces the old rule; own rules stay", async () => {
  const own = { id: "over", kind: "enclosure", layer: "m1", other: "opening", value: fact(1) };
  const old = { id: "minimum-width-m1", kind: "width", layer: "m1", value: fact(5) };
  service.masks.mockResolvedValue({ configured: true, maskset: { ...maskset, layers: [layers[0]], rules: [old, own] }, sha256: "m1" });
  await open(profile(fact(8), fact(null, "unknown")));
  expect(document.querySelector(".mnt-masks")!.textContent).toContain("Not every layer has the values of the profile in tab 01: smallest width 8 µm.");
  await press("Take the rules of the profile");
  expect(JSON.parse(field().value).rules).toEqual([own, { ...old, value: fact(8) }]);
});

it("no button where the profile has nothing to give, and rules of one's own are left alone", async () => {
  await open(profile(fact(null, "unknown"), fact(null, "unknown")));
  expect(document.querySelector(".mnt-masks")!.textContent).toContain("The profile in tab 01 has no smallest width and no smallest gap yet.");
  expect(button("Take the rules of the profile")).toBeUndefined();
  await typeText(field(), JSON.stringify({ ...maskset, rules: [{ id: "w", kind: "width", layer: "m1", value: fact(4) }] }));
  await press("Draw and check without saving");
  expect(document.querySelector(".mnt-masks")!.textContent).not.toContain("tab 01");
});

it("a rule or a layer that is no object does not take the window away, and nothing typed is lost", async () => {
  await open(profile(fact(5), fact(3)));
  const good = field().value;
  for (const change of [{ rules: [null] }, { rules: [3, "a"] }, { rules: null }, { layers: [null] }, { layers: null }]) {
    await typeText(field(), JSON.stringify({ ...maskset, ...change }));
    expect(field()?.value, JSON.stringify(change)).toContain(JSON.stringify(change).slice(1, -1));
    expect(button("Take the rules of the profile")).toBeUndefined();
  }
  for (const text of ["3", "null", "[]", '"abc"']) { await typeText(field(), text); expect(field()?.value).toBe(text); }
  await typeText(field(), good);
  expect(button("Take the rules of the profile")).toBeTruthy();
});

it("a mask set without a list of rules gets the rules of the profile too", async () => {
  const { rules: _, ...none } = maskset;
  service.previewMasks.mockResolvedValue({ layers: [], checks: [], warnings: [], devices: [], wafer: null, tool: "KLayout" });
  service.masks.mockResolvedValue({ configured: true, maskset: { ...none, layers: [layers[0]] }, sha256: "m1" });
  await open(profile(fact(5), fact(null, "unknown")));
  expect(document.querySelector(".mnt-masks")!.textContent).toContain("The profile in tab 01 has: smallest width 5 µm.");
  await press("Take the rules of the profile");
  expect(JSON.parse(field().value).rules.map((rule: { id: string }) => rule.id)).toEqual(["minimum-width-m1"]);
});

it("a rule whose value the profile no longer has is named, and goes out together with the change of the others", async () => {
  const rule = (id: string, kind: string, value: number) => ({ id, kind, layer: "m1", value: fact(value) }), own = { ...rule("minimum-gap-of-ours", "space", 2), id: "minimum-gap-of-ours" };
  service.masks.mockResolvedValue({ configured: true, maskset: { ...maskset, layers: [layers[0]], rules: [rule("minimum-width-m1", "width", 5), rule("minimum-gap-m1", "space", 5), own] }, sha256: "m1" });
  await open(profile(fact(20), fact(null, "unknown")));
  expect(document.querySelector(".mnt-masks")!.textContent).toContain("The profile in tab 01 has no smallest gap any more, but this mask set still has the rule minimum-gap-m1.");
  await press("Take the rules of the profile");
  expect(JSON.parse(field().value).rules).toEqual([own, rule("minimum-width-m1", "width", 20)]);
  expect(status()).toBe("The rules of the profile are taken for the layer. Taken out: minimum-gap-m1. Save the mask set to keep this.");
});

it("when only that rule is left over, the button takes it out and says so", async () => {
  const width = { id: "minimum-width-m1", kind: "width", layer: "m1", value: fact(5) }, gap = { id: "minimum-gap-m1", kind: "space", layer: "m1", value: fact(5) };
  service.masks.mockResolvedValue({ configured: true, maskset: { ...maskset, layers: [layers[0]], rules: [width, gap] }, sha256: "m1" });
  await open(profile(fact(5), fact(null, "unknown")));
  expect(button("Take the rules of the profile")).toBeUndefined();
  await press("Take this rule out");
  expect(JSON.parse(field().value).rules).toEqual([width]);
  expect(status()).toBe("Taken out: minimum-gap-m1. Save the mask set to keep this.");
  expect(document.querySelector(".mnt-masks")!.textContent).not.toContain("any more");
  expect(button("Take this rule out")).toBeUndefined();
});

it("with nothing known in the profile, its old rules can still be taken out", async () => {
  const rules = layers.map(layer => ({ id: `minimum-width-${layer.id}`, kind: "width", layer: layer.id, value: fact(5) }));
  service.masks.mockResolvedValue({ configured: true, maskset: { ...maskset, rules }, sha256: "m1" });
  await open(profile(fact(null, "unknown"), fact(null, "unknown")));
  expect(document.querySelector(".mnt-masks")!.textContent).toContain("The profile in tab 01 has no smallest width any more, but this mask set still has the rules minimum-width-m1, minimum-width-opening.");
  await press("Take these rules out");
  expect(JSON.parse(field().value).rules).toEqual([]);
});
