// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type { MaskCheck, MaskPreview, MaskSet, ProcessDoc, ProcessState } from "../../api/mntClient";
import type { ProjectInfo } from "../../types";
import { click, mount, typeText } from "../../ui/testing";

const service = { materials: vi.fn(), showcase: vi.fn(), process: vi.fn(), simulate: vi.fn(), masks: vi.fn(), maskLibrary: vi.fn(), previewMasks: vi.fn() };
vi.mock("../../api/mntClient", async importOriginal => ({ ...(await importOriginal<typeof import("../../api/mntClient")>()), mntApi: service }));
const { MntWorkbench } = await import("./MntWorkbench");

const project = { root: "/lab", descriptorPath: "/lab/film.sbproj", descriptor: { name: "Film" } } as unknown as ProjectInfo;
const maskset = { schemaVersion: 1, id: "m", name: "Narrow", revision: "1.0.0", field: { widthUm: 100, heightUm: 100 }, layers: [], devices: [], rules: [] } as unknown as MaskSet;
const process = { schemaVersion: 1, id: "p", name: "Nanowire", revision: "1.0.0", substrate: { material: "si", thicknessUm: 525 }, cut: { lengthUm: 10, columns: 100 }, masks: [], steps: [] } as unknown as ProcessDoc;
const answer = (status: MaskCheck["status"], count: number): MaskPreview => ({ layers: [], checks: [{ id: "width", kind: "width", layer: "m1", status, count }], warnings: [], devices: [], wafer: null, tool: "KLayout" }) as unknown as MaskPreview;

beforeEach(() => {
  vi.clearAllMocks();
  service.materials.mockResolvedValue({ note: "", materials: [] });
  service.showcase.mockResolvedValue({ projects: [] });
  service.process.mockResolvedValue({ configured: true, path: "mnt/process.json", process, sha256: "p1", digest: "d" } as unknown as ProcessState);
  service.simulate.mockResolvedValue({ lengthUm: 10, zMinNm: -10, zMaxNm: 10, digest: "d", scope: "", label: "formula", steps: [] });
  service.masks.mockResolvedValue({ configured: true, maskset, sha256: "m1" });
  service.maskLibrary.mockResolvedValue({ devices: [] });
  service.previewMasks.mockImplementation(async (doc: MaskSet) => doc.name === "Narrow" ? answer("failed", 3) : answer("passed", 0)); // the saved masks break the rule
});

const button = (text: string) => [...document.querySelectorAll("button")].find(item => item.textContent === text)!;
const field = (label: string) => document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)!;
const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); });
const press = async (text: string) => { expect(button(text).disabled).toBe(false); await click(button(text)); await settle(); };
const type = async (label: string, text: string) => { await typeText(field(label), text); await settle(); };
const result = () => document.querySelector(".mnt-masks .state-passed, .mnt-masks .state-failed")!.textContent;
const sign = () => document.querySelector(".mnt-masks .ui-problem")?.textContent ?? "";
async function open(section: string) {
  await mount(<MntWorkbench project={project} />);
  await click(button(section));
  await settle();
}
const wide = JSON.stringify(maskset, null, 2).replace("Narrow", "Wide");

it("says on both pages that the masks of the process and the mask set are separate", async () => {
  service.process.mockResolvedValue({ configured: true, path: "mnt/process.json", process: { ...process, masks: [{ id: "wires", intervalsAre: "clear", intervals: [[1, 2]] }] }, sha256: "p1", digest: "d" } as unknown as ProcessState);
  await open("Process");
  expect(document.body.textContent).toContain("The masks of this process are stretches along the cut, typed for the drawing. They are not taken from the mask set in Masks.");
  await press("Masks");
  expect(document.body.textContent).toContain("A process does not change when you change a mask here. It has its own masks, which you change in Process.");
});

it("says nothing about masks in a process without one", async () => {
  await open("Process");
  expect(document.body.textContent).not.toContain("The masks of this process");
});

it("checks the saved masks again when the text is typed back to them", async () => {
  await open("Masks");
  const saved = field("Mask set JSON").value;
  expect([result(), sign()]).toEqual(["failed", ""]);
  await type("Mask set JSON", wide);
  await press("Draw and check without saving");
  expect([result(), sign()]).toEqual(["passed", ""]);
  await type("Mask set JSON", saved);
  expect(service.previewMasks).toHaveBeenLastCalledWith(maskset);
  expect([result(), sign()]).toEqual(["failed", ""]);
  expect(button("Export GDS and read back").disabled).toBe(false);
});

it("says that the picture and the checks are from another text until the ones of this text are there", async () => {
  await open("Masks");
  const saved = field("Mask set JSON").value;
  await type("Mask set JSON", wide);
  expect(sign()).toBe("Not up to date: the picture and the checks below are from another text. Press Draw and check without saving.");
  await type("Mask set JSON", "{ broken");
  expect(sign()).toBe("Not up to date: the picture and the checks below are from another text. Correct the text first.");
  await type("Mask set JSON", wide);
  await press("Draw and check without saving");
  expect(sign()).toBe("");
  let refuse!: (reason: Error) => void;
  service.previewMasks.mockReturnValueOnce(new Promise((_, reject) => { refuse = reject; }));
  await type("Mask set JSON", saved);
  expect(result()).toBe("passed"); // still the check of the other text, so it is marked
  expect(sign()).toBe("Not up to date: the picture and the checks below are from another text. The new ones are being made.");
  await act(async () => refuse(new Error("KLayout did not answer")));
  await settle();
  expect(document.querySelector(".mnt-masks [role=alert]")?.textContent).toContain("KLayout did not answer");
  expect(sign()).toBe("Not up to date: the picture and the checks below are from another text. Press Draw and check without saving.");
  await press("Draw and check without saving");
  expect([result(), sign()]).toEqual(["failed", ""]);
});

/** What stands directly after the button, or after the row it is in. */
const under = (text: string) => (button(text).closest(".micro-actions") ?? button(text)).nextElementSibling as HTMLElement | null;

it("masks: a refused text is said under the button, and a broken text is said although an older message stood there", async () => {
  await open("Masks");
  await type("Mask set JSON", wide);
  service.previewMasks.mockRejectedValueOnce(new Error("Device beam-50: Free length must be a number of at least 1"));
  await press("Draw and check without saving");
  expect(under("Draw and check without saving")!.textContent).toBe("Device beam-50: Free length must be a number of at least 1");
  expect(document.activeElement).toBe(under("Draw and check without saving"));
  field("Mask set JSON").focus();
  await type("Mask set JSON", wide.slice(0, -1)); // the last bracket is gone
  expect(document.body.textContent).not.toContain("Free length");
  expect(document.querySelector(".mnt-masks [role=alert]")!.textContent).toContain("not valid JSON");
  expect(document.activeElement).toBe(field("Mask set JSON"));
  await type("Mask set JSON", wide);
  await press("Draw and check without saving");
  expect(under("Draw and check without saving")!.textContent).toBe("Drawn and checked: the picture and the rules above are from this text.");
});

it("process: a refused step is said under the button that drew it, and a good drawing too", async () => {
  await open("Process");
  await type("Process JSON", field("Process JSON").value.replace("Nanowire", "Thin wire"));
  service.simulate.mockRejectedValueOnce(new Error("Step 3 (depo): this kind of step is not known"));
  await press("Draw without saving");
  expect(under("Draw without saving")!.textContent).toBe("Step 3 (depo): this kind of step is not known");
  expect(document.querySelectorAll("[role=alert]")).toHaveLength(1);
  await press("Draw without saving");
  expect(under("Draw without saving")!.textContent).toBe("Drawn: the picture above is from this text.");
  await type("Process JSON", field("Process JSON").value.replace("Thin", "Wide"));
  expect(document.body.textContent).not.toContain("Drawn: the picture");
});

it("draws the saved process again when the text is typed back to it", async () => {
  await open("Process");
  const saved = field("Process JSON").value;
  await type("Process JSON", saved.replace("Nanowire", "Thin wire"));
  await press("Draw without saving");
  expect(document.body.textContent).toContain("Drawn from changes that are not saved");
  await type("Process JSON", saved);
  expect(service.simulate).toHaveBeenLastCalledWith({ process });
  expect(document.body.textContent).not.toContain("Drawn from changes that are not saved");
});
