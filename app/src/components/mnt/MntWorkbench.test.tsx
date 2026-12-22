// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Catalogue, MaskSet, ProcessDoc, Simulation } from "../../api/mntClient";
import type { ProjectInfo } from "../../types";

const calculate = vi.fn();
const checkExamples = vi.fn();
const flow = {
  materials: vi.fn(), showcase: vi.fn(), createProcess: vi.fn(), process: vi.fn(), simulate: vi.fn(),
  adopt: vi.fn(), runs: vi.fn(), createRun: vi.fn(), updateRow: vi.fn(), run: vi.fn(), printRun: vi.fn(), renameRun: vi.fn(), removeRun: vi.fn(),
  saveProcess: vi.fn(), masks: vi.fn(), maskLibrary: vi.fn(), previewMasks: vi.fn(), saveMasks: vi.fn(), exportMasks: vi.fn(),
};
const processProfile = vi.fn();
const writeFile = vi.fn();
vi.mock("../../api/client", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/client")>();
  return { ...actual, api: { ...actual.api, processProfile, writeFile } };
});
const catalogue: Catalogue = {
  areas: [{ id: "film", title: "Thin films" }],
  calculators: [{
    id: "film-sheet-resistance", title: "Sheet resistance", area: "film", milestone: 1, summary: "Film resistance.",
    formula: "R_s = ρ / t", limits: ["Uniform film."], sources: ["CRC Handbook"],
    inputs: [
      { key: "resistivity_uohm_cm", label: "Resistivity", unit: "µΩ·cm", kind: "number", minimum: 0, maximum: null, choices: [], columns: [], columnUnits: [], optional: false, help: "", minRows: 1 },
      { key: "thickness_nm", label: "Thickness", unit: "nm", kind: "number", minimum: 0, maximum: null, choices: [], columns: [], columnUnits: [], optional: false, help: "", minRows: 1 },
    ],
    outputs: [{ key: "sheet_ohm_sq", label: "Sheet resistance", unit: "Ω/sq" }],
    examples: [{ title: "Aluminium", inputs: { resistivity_uohm_cm: 2.65, thickness_nm: 100 }, expected: { sheet_ohm_sq: 0.265 }, reference: "hand" }],
  }],
};

vi.mock("../../api/mntClient", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/mntClient")>();
  return { ...actual, mntApi: { ...actual.mntApi, catalogue: vi.fn(async () => catalogue), calculate, checkExamples, ...flow } };
});

const { CrossSection, heightRange, MntWorkbench, undersides } = await import("./MntWorkbench");
const { CalculatorSection } = await import("./CalculatorSection");
const { SeriesChart } = await import("./SeriesChart");
const { forgetPlaces } = await import("./place");
const { withDevice } = await import("./MaskSection");
const { parseActual } = await import("./RunSection");
const { ownColors, sideWords } = await import("./shared");
const { MntRequestError } = await import("../../api/mntClient");
const { formatWhen } = await import("../../ide/dates");
const { answer, openQuestion } = await import("../../ide/ask");
// Vitest replaces style sheets with an empty text, so they are read from disk. Node built-ins have no types here.
// @ts-ignore
const { readFileSync } = await import("node:fs");
const sheet = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8") as string;
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let cleanup: (() => void) | null = null;
afterEach(() => { cleanup?.(); cleanup = null; localStorage.clear(); forgetPlaces(); calculate.mockReset(); checkExamples.mockReset(); processProfile.mockReset(); writeFile.mockReset(); Object.values(flow).forEach(fn => fn.mockReset()); });

async function mount(node: ReactNode) {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  await act(async () => { root.render(node); });
  await act(async () => { await Promise.resolve(); });
  cleanup = () => { act(() => root.unmount()); host.remove(); };
  return host;
}
const button = (host: HTMLElement, text: string) => [...host.querySelectorAll("button")].find(b => b.textContent?.includes(text))!;

it("names the missing inputs the daemon refuses and marks their fields", async () => {
  calculate.mockRejectedValueOnce(new MntRequestError("Missing inputs: Resistivity, Thickness", 400, ["resistivity_uohm_cm", "thickness_nm"]));
  const host = await mount(<CalculatorSection />);
  await act(async () => { button(host, "Calculate").click(); });
  expect(calculate).toHaveBeenCalledWith("film-sheet-resistance", {});
  expect(host.querySelector("[role=alert]")?.textContent).toContain("Missing inputs: Resistivity, Thickness");
  expect(host.querySelectorAll(".mnt-missing")).toHaveLength(2);
});

it("loads an example, sends numbers and shows each result with its label", async () => {
  calculate.mockResolvedValueOnce({ calculator: "film-sheet-resistance", formula: "R_s = ρ / t", limits: [], sources: [], label: "formula", warnings: ["Uniform film assumed."], series: [], table: null,
    outputs: [{ key: "sheet_ohm_sq", label: "Sheet resistance", unit: "Ω/sq", value: 0.265, valueLabel: "formula" }] });
  const host = await mount(<CalculatorSection />);
  await act(async () => { button(host, "Example: Aluminium").click(); });
  expect([...host.querySelectorAll<HTMLInputElement>(".mnt-form input")].map(input => input.value)).toEqual(["2.65", "100"]);
  await act(async () => { button(host, "Calculate").click(); });
  expect(calculate).toHaveBeenCalledWith("film-sheet-resistance", { resistivity_uohm_cm: 2.65, thickness_nm: 100 });
  const row = host.querySelector("tbody tr")!;
  expect(row.textContent).toContain("0.265 Ω/sq");
  expect(row.textContent).toContain("formula");
  expect(host.textContent).toContain("Uniform film assumed.");
});

it("runs the known-answer examples on the daemon and shows which differ", async () => {
  checkExamples.mockResolvedValueOnce({ results: [
    { title: "Aluminium", passed: true, problems: [], reference: "hand" },
    { title: "Broken", passed: false, problems: [{ output: "sheet_ohm_sq", expected: 0.265, got: 0.3 }], reference: "hand" },
  ] });
  const host = await mount(<CalculatorSection />);
  await act(async () => { button(host, "Check known answers").click(); });
  expect(checkExamples).toHaveBeenCalledWith("film-sheet-resistance");
  const items = [...host.querySelectorAll("[aria-label='Known-answer checks'] li")];
  expect(items.map(item => item.querySelector(".state-badge")?.className)).toEqual(["state-badge state-passed", "state-badge state-failed"]);
  expect(items[1].textContent).toContain("sheet_ohm_sq: expected 0.265, got 0.3");
});

const project = { root: "lab", descriptorPath: "lab/design.sbproj", descriptor: { schemaVersion: 1, name: "lab" } } as unknown as ProjectInfo;
const doc = { schemaVersion: 1, id: "thin-film-resistor", name: "Thin-film resistor", revision: "0.1.0", substrate: { material: "si", thicknessUm: 525 },
  cut: { lengthUm: 10, columns: 10 }, masks: [], steps: [] } as unknown as ProcessDoc;
const section = (host: HTMLElement, label: string) => [...host.querySelectorAll<HTMLButtonElement>("nav[aria-label='Micro and nano stages'] button")].find(b => b.textContent === label)!;
const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };

it("starts a showcase project and shows its process with the cross-section", async () => {
  flow.materials.mockResolvedValue({ note: "", materials: [] });
  flow.showcase.mockResolvedValue({ projects: [{ id: "thin-film-resistor", number: 1, title: "Thin-film resistor", teaches: "Masks", milestone: 1, summary: "s", calculators: ["film-tcr"], maskDevices: [], evaluations: [], hasProcess: true }] });
  flow.createProcess.mockResolvedValue({ configured: true, path: "mnt/process.json", process: doc, sha256: "a", digest: "d" });
  flow.process.mockResolvedValueOnce({ configured: false }).mockResolvedValue({ configured: true, path: "mnt/process.json", process: doc, sha256: "a", digest: "d" });
  flow.simulate.mockResolvedValue({ lengthUm: 10, zMinNm: -1000, zMaxNm: 0, digest: "d", scope: "teaching", label: "formula", steps: [{ id: "substrate", kind: "substrate", title: "Substrate", rule: "", warnings: [], shapes: [{ material: "si", x0: 0, x1: 10, z0: -1000, z1: 0 }] }] });
  const host = await mount(<MntWorkbench project={project} />);
  await act(async () => { button(host, "Start with this process").click(); });
  await settle();
  expect(flow.createProcess).toHaveBeenCalledWith("lab/design.sbproj", "thin-film-resistor");
  expect(host.querySelector("h3")?.textContent).toBe("Thin-film resistor · revision 0.1.0");
  expect(flow.simulate).toHaveBeenCalledWith({ process: doc });
  expect(host.querySelector("figure.mnt-section")).not.toBeNull();
});

it("adopts a library value into the profile and asks the panel to reload it", async () => {
  flow.materials.mockResolvedValue({ note: "Literature values.", materials: [{ id: "pt", name: "Platinum", category: "metal", color: "#ccc",
    properties: [{ name: "tcr_per_k", value: 0.00385, unit: "1/K", label: "Temperature coefficient of resistance", shown: "3850 ppm/K", source: "iec60751", sourceText: "IEC 60751", adoptable: true, status: "assumed" }] }] });
  flow.showcase.mockResolvedValue({ projects: [] });
  processProfile.mockResolvedValue({ configured: true, fabricationApproved: false, sha256: "p1", profile: { materials: [{ id: "heater" }] } });
  flow.adopt.mockResolvedValue({ adopted: { name: "tcr_per_k", value: 0.00385 } });
  const onProfileChanged = vi.fn();
  const host = await mount(<MntWorkbench project={project} onProfileChanged={onProfileChanged} />);
  await act(async () => { section(host, "Materials").click(); });
  await settle();
  expect([...host.querySelectorAll("tbody td")].slice(0, 2).map(cell => cell.textContent)).toEqual(["Temperature coefficient of resistance", "3850 ppm/K"]);
  await act(async () => { button(host, "Adopt as assumed").click(); });
  await settle();
  expect(flow.adopt).toHaveBeenCalledWith("lab/design.sbproj", "heater", "pt", "tcr_per_k", "p1");
  expect(onProfileChanged).toHaveBeenCalledTimes(1);
  expect(host.querySelector("[role=status]")?.textContent).toBe("Temperature coefficient of resistance: 3850 ppm/K is now recorded for the layer heater as an assumed fact, with its source.");
  expect(host.textContent).not.toContain("tcr_per_k");
});

const statusWords = { pending: "to do", done: "done", skipped: "skipped", deviated: "done differently" };

it("makes a run card from the process and records a step as done", async () => {
  flow.materials.mockResolvedValue({ note: "", materials: [] });
  flow.showcase.mockResolvedValue({ projects: [] });
  flow.runs.mockResolvedValue({ cards: [] });
  const card = { card: { id: "run-1", title: "First run", samples: [], processRevision: "0.1.0", processDigest: "d", createdAt: "2026-12-18",
    rows: [{ number: 1, stepId: "s1", title: "RCA clean", kind: "clean", side: "front", planned: {}, actual: {}, operator: null, date: null, status: "pending", deviation: null, photos: [], labWarnings: [] }] },
    sha256: "c1", outOfDate: false, progress: {}, statusWords };
  flow.createRun.mockResolvedValue(card);
  flow.updateRow.mockResolvedValue({ ...card, sha256: "c2" });
  const host = await mount(<MntWorkbench project={project} />);
  await act(async () => { section(host, "Make").click(); });
  await settle();
  await act(async () => { button(host, "New run card from the process").click(); });
  await settle();
  const status = host.querySelector<HTMLSelectElement>("select[aria-label='Status of step 1']")!;
  await act(async () => { status.value = "done"; status.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(flow.updateRow).toHaveBeenCalledWith("lab/design.sbproj", "run-1", 1, { status: "done" }, "c1");
});

it("draws one rectangle per material shape of the chosen step", async () => {
  const simulation: Simulation = { lengthUm: 10, zMinNm: -1000, zMaxNm: 200, digest: "d", scope: "teaching", label: "formula", steps: [
    { id: "substrate", kind: "substrate", title: "Substrate", rule: "", warnings: [], shapes: [{ material: "si", x0: 0, x1: 10, z0: -1000, z1: 0 }] },
    { id: "ox", kind: "oxidize", title: "Oxide", rule: "Deal–Grove", warnings: [], shapes: [{ material: "si", x0: 0, x1: 10, z0: -1000, z1: -44 }, { material: "sio2", x0: 0, x1: 10, z0: -44, z1: 56 }] },
  ] };
  const host = await mount(<CrossSection simulation={simulation} index={1} colors={{ si: "#888", sio2: "#9ecae1" }} view="all" />);
  expect(host.querySelectorAll("svg rect")).toHaveLength(1); // the background
  const parts = host.querySelectorAll("svg g path");
  expect(parts).toHaveLength(2);
  expect(parts[1].getAttribute("fill")).toBe("#9ecae1");
  expect(parts[1].querySelector("title")?.textContent).toBe("sio2: x 0.00–10.00 µm, height -44.0–56.0 nm");
  expect(host.querySelector("figcaption")?.textContent).toContain("sio2");
});

const type = async (field: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
  field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
});
const leave = async (field: HTMLElement) => act(async () => { field.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
const quiet = () => {
  flow.materials.mockResolvedValue({ note: "", materials: [] });
  flow.showcase.mockResolvedValue({ projects: [] });
  processProfile.mockResolvedValue({ configured: false, fabricationApproved: false });
};
const step = (id: string, title: string, more = {}) => ({ id, kind: "deposit", title, rule: "Straight up.", warnings: [], shapes: [{ material: "si", x0: 0, x1: 10, z0: -1000, z1: 0 }], ...more });
const twoSteps = { lengthUm: 10, zMinNm: -1000, zMaxNm: 0, digest: "d", scope: "teaching", label: "formula",
  steps: [step("start", "Substrate"), step("a", "Evaporate", { note: "Chromium sticks." }), step("b", "Etch", { notes: ["Undercut 1 µm."], warnings: ["Resist is gone."] })] };
async function openProcess(more = {}) {
  quiet();
  flow.process.mockResolvedValue({ configured: true, path: "mnt/process.json", process: doc, sha256: "a", digest: "d" });
  flow.simulate.mockResolvedValue(twoSteps);
  const host = await mount(<MntWorkbench project={project} {...more} />);
  await act(async () => { section(host, "Process").click(); });
  await settle();
  return host;
}

it("gives a material of one's own a colour that no other material of the process has", async () => {
  const library = Object.fromEntries((JSON.parse(sheet("../../../../daemon/nanomuckd/resources/mnt-materials.json")).materials as { id: string; color: string }[]).map(m => [m.id, m.color]));
  // Polyimide looked like gold, glass like silicon and "nitride" like silicon dioxide.
  const materials = ["si", "nitride", "sio2", "al", "au", "polyimide", "glass", "su8"];
  const shapes = materials.map((material, i) => ({ material, x0: i, x1: i + 1, z0: 0, z1: 100 }));
  const host = await mount(<CrossSection index={0} colors={library} simulation={{ lengthUm: 8, zMinNm: 0, zMaxNm: 100, digest: "d", scope: "", label: "formula", steps: [{ ...step("a", "Films"), shapes }] } as unknown as Simulation} />);
  const drawn = Object.fromEntries([...host.querySelectorAll("path")].map(path => [path.textContent!.split(":")[0], path.getAttribute("fill")]));
  expect(new Set(Object.values(drawn)).size).toBe(materials.length);
  expect([drawn.si, drawn.au]).toEqual([library.si, library.au]);
  // Far enough from every colour of the library, and from the red outline of doped silicon, to be told apart.
  const parts = (color: string) => [1, 3, 5].map(at => parseInt(color.slice(at, at + 2), 16));
  const own = Object.values(ownColors(Array.from({ length: 8 }, (_, i) => `own ${i}`), {}));
  for (const color of own) for (const other of [...Object.values(library), "#d62728", ...own.filter(item => item !== color)])
    expect(Math.hypot(...parts(color).map((part, i) => part - parts(other)[i])), `${color} and ${other}`).toBeGreaterThan(60);
  expect(new Set(Object.values(ownColors(Array.from({ length: 40 }, (_, i) => `own ${i}`), {}))).size).toBe(40);
});

it("moves through the process steps with the arrow keys and tells information from warnings", async () => {
  const host = await openProcess();
  const steps = host.querySelector<HTMLElement>(".mnt-steps")!;
  const marked = () => steps.querySelector("[aria-current=step]")?.textContent;
  expect(marked()).toContain("2. Etch"); // the finished device first
  expect([...host.querySelectorAll(".mnt-warning")].map(p => p.textContent)).toEqual(["Warning: Resist is gone."]);
  expect(host.textContent).toContain("Undercut 1 µm.");
  await act(async () => { steps.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })); });
  expect(marked()).toContain("1. Evaporate");
  expect(document.activeElement?.textContent).toContain("1. Evaporate");
  expect(host.textContent).toContain("Chromium sticks.");
  expect(host.querySelectorAll(".mnt-warning")).toHaveLength(0);
  await act(async () => { steps.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })); });
  expect(marked()).toBe("Bare wafer");
  expect(button(host, "Previous step").disabled).toBe(true);
});

it("puts the picture beside the list of the steps", async () => {
  const host = await openProcess();
  const walk = host.querySelector(".mnt-walk")!;
  expect([...walk.children].map(part => [part.matches(".mnt-steps"), part.querySelector("figure.mnt-section") !== null])).toEqual([[true, false], [false, true]]);
});

it("starts an example only in a project without a process, and says why not", async () => {
  quiet();
  flow.showcase.mockResolvedValue({ projects: [{ id: "p", number: 1, title: "P", teaches: "", milestone: 1, summary: "s", calculators: [], maskDevices: [], evaluations: [], hasProcess: true }] });
  flow.process.mockResolvedValue({ configured: true, path: "mnt/process.json", process: doc, sha256: "a", digest: "d" });
  const host = await mount(<MntWorkbench project={project} />);
  await settle();
  const start = button(host, "Start with this process");
  expect(start.getAttribute("aria-disabled")).toBe("true");
  expect(document.getElementById(start.getAttribute("aria-describedby")!)?.textContent).toBe("This project has a process already. Make a new project to start one of these.");
  await act(async () => { start.click(); });
  expect(flow.createProcess).not.toHaveBeenCalled();
});

it("keeps unsaved process changes while another section is open and saves them as a new revision", async () => {
  const onDirty = vi.fn();
  const host = await openProcess({ onDirty });
  const text = () => host.querySelector<HTMLTextAreaElement>("textarea[aria-label='Process JSON']")!;
  await type(text(), text().value.replace("Thin-film resistor", "My resistor"));
  expect(onDirty).toHaveBeenLastCalledWith(true);
  await act(async () => { section(host, "Materials").click(); });
  await act(async () => { section(host, "Process").click(); });
  await settle();
  expect(text().value).toContain("My resistor");
  flow.saveProcess.mockImplementation(async (_path: string, next: ProcessDoc) => ({ configured: true, path: "mnt/process.json", process: next, sha256: "b", digest: "e" }));
  await act(async () => { button(host, "Save as a new revision").click(); });
  await settle();
  expect(flow.saveProcess).toHaveBeenCalledWith("lab/design.sbproj", expect.objectContaining({ name: "My resistor", revision: "0.1.1" }), "a");
  expect(onDirty).toHaveBeenLastCalledWith(false);
  expect(host.querySelector("h3")?.textContent).toBe("My resistor · revision 0.1.1");
});

it("typing a letter into the process or the masks and taking it back leaves nothing unsaved", async () => {
  const onDirty = vi.fn();
  flow.masks.mockResolvedValue({ configured: true, maskset, sha256: "m1" });
  flow.maskLibrary.mockResolvedValue({ devices: [] });
  flow.previewMasks.mockResolvedValue({ layers: [], checks: [], warnings: [], devices: [], wafer: null, tool: "KLayout" });
  const host = await openProcess({ onDirty });
  for (const [name, title, sign] of [["Process", "Process JSON", "The process has changes that are not saved"], ["Masks", "Mask set JSON", "Not saved yet"]] as const) {
    await act(async () => { section(host, name).click(); });
    await settle();
    const text = () => host.querySelector<HTMLTextAreaElement>(`textarea[aria-label='${title}']`)!;
    const saved = text().value;
    await type(text(), `${saved} `);
    expect(onDirty).toHaveBeenLastCalledWith(true);
    expect(host.textContent).toContain(sign);
    await type(text(), saved);
    expect(onDirty).toHaveBeenLastCalledWith(false);
    expect(host.textContent).not.toContain(sign);
    expect(button(host, "Discard changes")).toBeUndefined();
  }
});

it("says what is wrong with text that is not JSON instead of doing nothing", async () => {
  const host = await openProcess();
  await type(host.querySelector<HTMLTextAreaElement>("textarea[aria-label='Process JSON']")!, "{ broken");
  expect(host.querySelector("[role=alert]")?.textContent).toContain("not valid JSON");
  expect(button(host, "Save as a new revision").disabled).toBe(true);
  expect(flow.saveProcess).not.toHaveBeenCalled();
});

it("shows the front films at a readable height also when the back of the wafer is coated", () => {
  const shapes = [
    { material: "si3n4", x0: 0, x1: 10, z0: -525500, z1: -525000 }, { material: "si", x0: 0, x1: 10, z0: -525000, z1: 0 }, { material: "si3n4", x0: 0, x1: 10, z0: 0, z1: 500 },
  ];
  const simulation = { lengthUm: 10, zMinNm: -525500, zMaxNm: 500, digest: "d", scope: "", label: "formula", steps: [step("start", "Substrate", { shapes: [{ material: "si", x0: 0, x1: 10, z0: -525000, z1: 0 }] }), step("n", "Nitride", { shapes })] } as Simulation;
  const [low, high] = heightRange(simulation, shapes, "front");
  expect(low).toBeGreaterThan(-1000); expect(low).toBeLessThan(0); expect(high).toBeGreaterThan(500); expect(high).toBeLessThan(1500);
  const [backLow, backHigh] = heightRange(simulation, shapes, "back");
  expect(backLow).toBeLessThan(-525500); expect(backHigh).toBeGreaterThan(-525000); expect(backHigh).toBeLessThan(-524000);
  expect(heightRange(simulation, shapes, "all")[0]).toBeLessThan(-525500);
});

/** The parts of the picture as a screen without soft edges fills them: a pixel belongs to a part when its middle lies inside. */
function pixels(host: HTMLElement, scale: number): string[][] {
  const fills = [...host.querySelectorAll("svg g path")].map(path => path.getAttribute("fill")!);
  const parts = [...host.querySelectorAll("svg g path")].map(path => /^M(\S+),(\S+)H(\S+)V(\S+)H\1Z$/.exec(path.getAttribute("d")!)!.slice(1).map(n => Math.fround(Math.fround(Number(n)) * scale)));
  const columns = Array.from({ length: Math.floor(760 * scale) }, () => Array<string>(Math.floor(300 * scale)).fill(""));
  for (const [i, [x0, y0, x1, y1]] of parts.entries()) for (let x = Math.ceil(x0 - 0.5); x + 0.5 < x1 && x < columns.length; x += 1)
    for (let y = Math.max(0, Math.ceil(y0 - 0.5)); y + 0.5 < y1 && y < columns[x].length; y += 1) columns[x][y] = fills[i];
  return columns;
}

it("leaves no light pixel between the columns of a slope, at any size of the window", async () => {
  // a slope of 900 columns: silicon below, a film of 60 nm that follows it on top
  const round = (value: number) => Math.round(value * 1000) / 1000;
  const shapes = Array.from({ length: 900 }, (_, i) => {
    const x0 = Math.round(i / 0.0009) / 1e6, x1 = Math.round((i + 1) / 0.0009) / 1e6, surface = round(-700 * (i / 900) ** 1.7);
    return [{ material: "si", x0, x1, z0: -1000, z1: surface }, { material: "sio2", x0, x1, z0: surface, z1: round(surface + 60) }];
  }).flat();
  const simulation = { lengthUm: 1, zMinNm: -1000, zMaxNm: 60, digest: "d", scope: "", label: "formula", steps: [step("start", "Substrate", { shapes })] } as Simulation;
  const host = await mount(<CrossSection simulation={simulation} index={0} colors={{}} view="all" />);
  expect(host.querySelector("svg g")?.getAttribute("shape-rendering")).toBe("crispEdges"); // no soft edge that mixes in the background
  for (const scale of [1, 844 / 760, 1.25, 1.5, 2]) {
    const bottom = Math.floor(300 * (1 - 0.02 / 1.04) * scale - 0.5); // 2 % of the height stay empty below the silicon
    for (const column of pixels(host, scale)) {
      const top = column.findIndex(Boolean);
      expect(top).toBeGreaterThanOrEqual(0);
      expect(column.slice(top, bottom).includes("")).toBe(false);
    }
  }
});

it("draws a film that is thinner than a pixel, and outlines doped silicon", async () => {
  const shapes = [{ material: "si", x0: 0, x1: 10, z0: -525000, z1: -500 }, { material: "si", x0: 0, x1: 10, z0: -500, z1: 0, doping: "p" }, { material: "cr", x0: 0, x1: 10, z0: 0, z1: 10 }];
  const simulation = { lengthUm: 10, zMinNm: -525000, zMaxNm: 10, digest: "d", scope: "", label: "formula", steps: [step("start", "Substrate", { shapes })] } as Simulation;
  const host = await mount(<CrossSection simulation={simulation} index={0} colors={{}} view="all" />);
  const [, y0, y1] = /^M0,(\S+)H760V(\S+)H0Z$/.exec(host.querySelectorAll("svg g path")[2].getAttribute("d")!)!.map(Number);
  expect(y1 - y0).toBeCloseTo(1.25, 6);
  expect(host.querySelectorAll("path.mnt-doped")).toHaveLength(1);
  expect(host.querySelector("figcaption")?.textContent).toContain("red outline: doped silicon");
  // 10 µm wide and 546 µm high in a picture of 760 x 300: (760 / 10) / (300 / 546) = 138
  expect(host.querySelector("figcaption")?.textContent).toContain("The width is stretched about 140 times");
  expect(host.querySelector("figcaption")?.textContent).not.toContain("Heights are stretched");
});

it("keeps the oxide in sight below a much thinner film, on both sides of the wafer", async () => {
  const layer = (material: string, z0: number, z1: number) => ({ material, x0: 0, x1: 10, z0, z1 });
  const shapes = [layer("si3n4", -528400, -528000), layer("sio2", -528000, -525000), layer("si", -525000, 0), layer("sio2", 0, 3000), layer("si3n4", 3000, 3400)];
  const simulation = { lengthUm: 10, zMinNm: -528400, zMaxNm: 3400, digest: "d", scope: "", label: "formula", steps: [step("start", "Substrate", { shapes: [layer("si", -525000, 0)] }), step("s1", "Nitride", { shapes })] } as Simulation;
  const host = await mount(<CrossSection simulation={simulation} index={1} colors={{ si: "grey", sio2: "blue", si3n4: "green" }} view="all" />);
  for (const scale of [1, 844 / 760, 1.5, 2]) {
    const column = pixels(host, scale)[100].filter(Boolean);
    expect(column.filter((fill, i) => fill !== column[i - 1])).toEqual(["green", "blue", "grey", "blue", "green"]);
  }
});

it("lets a film below a membrane grow away from the silicon, where it stays in sight", async () => {
  const part = (material: string, x0: number, x1: number, z0: number, z1: number) => ({ material, x0, x1, z0, z1 });
  // the back of the wafer is etched away up to a membrane of 20 µm; then metal comes from below
  const shapes = [part("al", 0, 5, -525300, -525000), part("si", 0, 5, -525000, 0), part("al", 5, 10, -20300, -20000), part("si", 5, 10, -20000, 0), part("al", 5, 10, 0, 300)];
  const simulation = { lengthUm: 10, zMinNm: -525300, zMaxNm: 300, digest: "d", scope: "", label: "formula", steps: [step("start", "Substrate", { shapes: [part("si", 0, 10, -525000, 0)] }), step("s1", "Metal", { shapes })] } as Simulation;
  expect([...undersides(simulation, shapes, 2000)]).toEqual([shapes[0], shapes[2]]);
  const host = await mount(<CrossSection simulation={simulation} index={1} colors={{ si: "grey", al: "blue" }} view="all" />);
  const column = pixels(host, 2)[1200].filter(Boolean); // through the membrane
  expect(column.filter((fill, i) => fill !== column[i - 1])).toEqual(["blue", "grey", "blue"]);
});

it("opens a run card and the materials of a service from an earlier build, which sends no words for them", async () => {
  quiet();
  flow.materials.mockResolvedValue({ note: "", materials: [{ id: "si", name: "Silicon", category: "", color: "#888", properties: [{ name: "bandgap_ev", value: 1.12, unit: "eV", source: "s", sourceText: "Sze", adoptable: false, status: "assumed" }] }] });
  flow.runs.mockResolvedValue({ cards: [] });
  flow.createRun.mockResolvedValue({ card: { id: "run-1", title: "First run", samples: [], processRevision: "0.1.0", processDigest: "d", createdAt: "2026-12-18",
    rows: [{ number: 1, stepId: "s1", title: "RCA clean", kind: "clean", side: "front", planned: {}, actual: {}, operator: null, date: null, status: "pending", deviation: null, photos: [], labWarnings: [] }] }, sha256: "c1", outOfDate: false, progress: {} });
  const host = await mount(<MntWorkbench project={project} />);
  await act(async () => { section(host, "Materials").click(); });
  await settle();
  expect(host.querySelector("table")!.textContent).toContain("bandgap_ev1.12 eV");
  await act(async () => { section(host, "Make").click(); });
  await settle();
  await act(async () => { button(host, "New run card from the process").click(); });
  await settle();
  expect([...host.querySelectorAll("select[aria-label='Status of step 1'] option")].map(item => item.textContent)).toEqual(["to do", "done", "skipped", "done differently"]);
});

it("names the side of a step only when its title does not", () => {
  for (const title of ["Develop (back)", "Develop on the back", "Open backside oxide in BHF", "Evaporate 300 nm aluminium (back contact)"]) expect(sideWords(title, "back")).toBe("");
  expect(sideWords("Develop", "back")).toBe(" (back)");
  expect(sideWords("Etch back the oxide", "back")).toBe(" (back)"); // "etch back" is a kind of etch, not a side
  expect(sideWords("LPCVD silicon nitride 500 nm (both sides)", "both")).toBe("");
  expect(sideWords("Wet oxidation 1050 °C, 60 min", "both")).toBe(" (both sides)");
  expect(sideWords("Develop", "front")).toBe("");
});

it("offers to read the materials again when the library cannot be read", async () => {
  quiet();
  flow.materials.mockReset().mockRejectedValueOnce(new MntRequestError("The service does not answer", null)).mockResolvedValue({ note: "Literature values.", materials: [] });
  processProfile.mockResolvedValue({ configured: false, fabricationApproved: false });
  const host = await mount(<MntWorkbench project={project} />);
  await act(async () => { section(host, "Materials").click(); });
  await settle();
  expect(host.querySelector("[role=alert]")?.textContent).toContain("The service does not answer");
  await act(async () => { button(host, "Read again").click(); });
  await settle();
  expect(host.textContent).toContain("Literature values.");
});

const result = (value: number) => ({ calculator: "film-sheet-resistance", formula: "", limits: [], sources: [], label: "formula", warnings: [], series: [], table: null, outputs: [{ key: "sheet_ohm_sq", label: "Sheet resistance", unit: "Ω/sq", value, valueLabel: "formula" }] });

it("takes a result away when a number changes and ignores the late answer for the old number", async () => {
  let late: (value: unknown) => void = () => {};
  calculate.mockResolvedValueOnce(result(0.265)).mockImplementationOnce(() => new Promise(resolve => { late = resolve; }));
  const host = await mount(<CalculatorSection />);
  const form = host.querySelector("form")!;
  const submit = () => act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }); // the Enter key
  const [resistivity] = form.querySelectorAll("input");
  await submit();
  expect(host.querySelector("tbody")?.textContent).toContain("0.265");
  await type(resistivity, "5");
  expect(host.querySelector("tbody")).toBeNull();
  await submit();
  await type(resistivity, "6");
  await act(async () => { late(result(9.99)); });
  expect(host.textContent).not.toContain("9.99");
});

it("shows how a pasted table was read, and opens it when a line was taken as the heading", async () => {
  const first = [[99.5], [101.5], [102], [103], [104]];
  calculate.mockResolvedValueOnce({ ...result(1), tables: [{ key: "resistivity_uohm_cm", label: "Readings", heading: "time, thickness", headingLine: 3, rows: 6, first }] })
    .mockResolvedValueOnce({ ...result(1), tables: [{ key: "resistivity_uohm_cm", label: "Readings", heading: null, headingLine: null, rows: 1, first: [[99.5]] }, { key: "none", label: "Nothing", heading: null, headingLine: null, rows: 0, first: [] }] });
  const host = await mount(<CalculatorSection />);
  const read = () => [...host.querySelectorAll<HTMLDetailsElement>("[role=status] details")];
  await act(async () => { button(host, "Calculate").click(); });
  expect(read().map(box => box.open)).toEqual([true]);
  expect(read()[0].textContent).toContain("6 rows. Line 3 was read as a heading: time, thickness. These are the first 5:");
  expect([...read()[0].querySelectorAll("tbody td")].map(cell => cell.textContent)).toEqual(["99.5", "101.5", "102", "103", "104"]);
  await act(async () => { button(host, "Calculate").click(); });
  expect(read().map(box => box.open)).toEqual([false]);
  expect(read()[0].textContent).toContain("1 row. No line was read as a heading.");
});

describe("a long result", () => {
  const long = (rows: number) => ({ ...result(1), series: [{ name: "Dose", xLabel: "", xUnit: "", yLabel: "", yUnit: "", points: [[0, 1], [1, 2]] }],
    table: { columns: ["line", "dose"], rows: Array.from({ length: rows }, (_, i) => [i + 1, 0.12345678901 + i]) } });
  const project = { root: "C:/lab", descriptorPath: "C:/lab/design.nanomuck" } as ProjectInfo;
  const table = (host: HTMLElement) => host.querySelector<HTMLElement>(".mnt-result-table")!;

  it("shows every row below the curve, and copies them all with all digits", async () => {
    calculate.mockResolvedValueOnce(long(302));
    const copied = vi.fn(async (_text: string) => {});
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText: copied } }));
    const host = await mount(<CalculatorSection />);
    await act(async () => { button(host, "Calculate").click(); });
    expect(table(host).querySelectorAll("tbody tr")).toHaveLength(302);
    expect(host.querySelector(".mnt-chart")!.compareDocumentPosition(table(host)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(table(host).tabIndex).toBe(0); // the arrow keys reach the last row
    await act(async () => { button(host, "Copy the table").click(); });
    const lines = copied.mock.calls[0][0].split("\n");
    expect([lines.length, lines[0], lines[1]]).toEqual([303, "line\tdose", "1\t0.12345678901"]);
    expect(host.textContent).toContain("302 rows copied.");
    expect(button(host, "Keep in project")).toBeUndefined(); // there is no project here
    vi.unstubAllGlobals();
  });

  it("draws a very long table in two steps", async () => {
    calculate.mockResolvedValueOnce(long(4000));
    const host = await mount(<CalculatorSection />);
    await act(async () => { button(host, "Calculate").click(); });
    expect(table(host).querySelectorAll("tbody tr")).toHaveLength(500);
    await act(async () => { button(host, "Show all 4,000 rows").click(); });
    expect(table(host).querySelectorAll("tbody tr")).toHaveLength(4000);
    expect(button(host, "Show all")).toBeUndefined();
  });

  it("is kept in the project with what was typed, once, and never over another file", async () => {
    calculate.mockResolvedValueOnce(long(302)).mockResolvedValueOnce(result(2));
    writeFile.mockRejectedValueOnce(new Error("The disk is full")).mockResolvedValueOnce(undefined);
    const host = await mount(<CalculatorSection project={project} />);
    await type(host.querySelector(".mnt-form input")!, "2,65");
    await act(async () => { button(host, "Calculate").click(); });
    await act(async () => { button(host, "Keep in project").click(); });
    expect(host.querySelector("[role=alert]")?.textContent).toContain("Nothing was kept. The disk is full");
    await act(async () => { button(host, "Keep in project").click(); });
    const [root, path, text, expected] = writeFile.mock.calls[1];
    expect([root, expected]).toEqual(["C:/lab", ""]);
    expect(path).toMatch(/^mnt\/results\/film-sheet-resistance-\d{4}-\d\d-\d\d-\d{6}\.csv$/);
    expect(text).toContain("# Resistivity (µΩ·cm): 2,65\n");
    expect(text.trimEnd().split("\n").at(-1)).toBe("302;301.12345678901");
    expect(host.textContent).toContain(`Kept in ${path}. You find it in the Explorer.`);
    expect(host.querySelector("[role=alert]")).toBeNull();
    await act(async () => { button(host, "Keep in project").click(); });
    expect(writeFile).toHaveBeenCalledTimes(2);
    await act(async () => { button(host, "Calculate").click(); }); // another result can be kept again
    expect(host.textContent).not.toContain("Kept in");
    await act(async () => { button(host, "Keep in project").click(); });
    expect(writeFile).toHaveBeenCalledTimes(3);
  });
});

/** Two calculators for films (the second with a choice and two examples) and one for optics. */
const [film] = catalogue.calculators, [resistivity] = film.inputs;
const several: Catalogue = { areas: [...catalogue.areas, { id: "optics", title: "Optics" }], calculators: [film,
  { ...film, id: "film-tcr", title: "Temperature coefficient", inputs: [{ ...resistivity, key: "r0", label: "Resistance" }, { ...resistivity, key: "kind", label: "Kind", kind: "choice", choices: ["film", "wire"] }],
    examples: [{ title: "Platinum", inputs: { r0: 100, kind: "wire" }, expected: {}, reference: "hand" }, { title: "Nickel", inputs: { r0: 50, kind: "film" }, expected: {}, reference: "hand" }] },
  { ...film, id: "film-stack", title: "Film stack", area: "optics", inputs: [{ ...resistivity, key: "layers", label: "Layers", kind: "table" }], examples: [] }] };
it("shows in an empty table what a row holds, with the units there are and a row of an example", async () => {
  const table = { ...resistivity, kind: "table" as const };
  vi.mocked((await import("../../api/mntClient")).mntApi.catalogue).mockResolvedValueOnce({ ...catalogue, calculators: [{ ...film,
    inputs: [{ ...table, key: "layers", label: "Layers", columns: ["n", "k", "thickness"], columnUnits: ["", "", "nm"] }, { ...table, key: "spectrum", label: "Spectrum", columns: ["x", "y"], columnUnits: ["as measured", "as measured"] }, { ...table, key: "bare", label: "Bare", columns: ["value"], columnUnits: [] }],
    examples: [{ title: "Bare glass", inputs: { layers: [], spectrum: [[0, 50.00000005771202]] }, expected: {}, reference: "" }, { title: "Mirror", inputs: { layers: [[2.3, 0, 75], [1.38, 0, 125]] }, expected: {}, reference: "" }] }] });
  const host = await mount(<CalculatorSection />);
  expect([...host.querySelectorAll("textarea")].map(field => field.placeholder)).toEqual(["n, k, thickness (nm); one row per line, for example 2.3, 0, 75", "x (as measured), y (as measured); one row per line, for example 0, 50", "value; one row per line"]);
});

it("takes the films of the process from the top down, leaves n and k empty and keeps the own numbers", async () => {
  const layers = { ...resistivity, key: "layers", label: "Layers", kind: "table" as const, minRows: 0, columns: ["n", "k", "thickness"], columnUnits: ["", "", "nm"] };
  vi.mocked((await import("../../api/mntClient")).mntApi.catalogue).mockResolvedValue({ ...catalogue, calculators: [{ ...film, examples: [], inputs: [resistivity, layers] }, { ...film, id: "other", title: "Other", examples: [], inputs: [resistivity] }] });
  const answer = (films: unknown) => flow.simulate.mockResolvedValue({ lengthUm: 100, zMinNm: 0, zMaxNm: 0, digest: "d", scope: "", label: "formula", steps: [], films });
  answer({ xUm: 50.05, everywhere: true, layers: [{ material: "mgf2", thicknessNm: 96.4 }, { material: null, thicknessNm: 500 }, { material: "au", thicknessNm: 82.1 }] });
  const host = await mount(<CalculatorSection project={project} names={{ au: "Gold" }} />);
  const rows = () => host.querySelector<HTMLTextAreaElement>(".mnt-form textarea")!.value, number = host.querySelector<HTMLInputElement>(".mnt-form input")!;
  await type(host.querySelector<HTMLTextAreaElement>(".mnt-form textarea")!, "2.3, 0, 75");
  await type(number, "5");
  const press = async (text: string) => { await act(async () => { button(host, text).click(); }); };
  await press("Take my films");
  expect(flow.simulate).toHaveBeenLastCalledWith({ descriptorPath: project.descriptorPath });
  expect([rows(), number.value]).toEqual([", , 96.4\n1, 0, 500\n, , 82.1", "5"]);
  expect(host.textContent).toContain("From the top down: mgf2 96.4 nm, open gap 500 nm, Gold 82.1 nm.");
  expect(host.textContent).toContain("Read at 50.05 µm, the middle of the cut. Fill in n and k.");
  await press("Bring back my numbers");
  expect([rows(), host.textContent!.includes("From the top down")]).toEqual(["2.3, 0, 75", false]);
  answer({ xUm: 50.05, everywhere: false, layers: [{ material: "au", thicknessNm: 5 }] });
  await press("Take my films");
  expect(host.textContent).toContain("Elsewhere on the cut the films are different.");
  answer({ xUm: 50.05, everywhere: true, layers: [] });
  await press("Take my films");
  expect(host.textContent).toContain("The process leaves no film on the wafer at 50.05 µm, the middle of the cut.");
  expect(rows()).toBe(", , 5"); // nothing to take changes nothing
  flow.simulate.mockRejectedValue(new Error("The project has no process yet"));
  await press("Take my films");
  expect(host.querySelector("[role=alert]")!.textContent).toContain("The project has no process yet");
  await type(host.querySelectorAll("select")[1]!, "other");
  expect([...host.querySelectorAll("button")].some(item => item.textContent === "Take my films")).toBe(false);
});

it("the table from before the films comes back also after n and k were typed, and the typed ones are not lost", async () => {
  const layers = { ...resistivity, key: "layers", label: "Layers", kind: "table" as const, minRows: 0, columns: ["n", "k", "thickness"], columnUnits: ["", "", "nm"] };
  vi.mocked((await import("../../api/mntClient")).mntApi.catalogue).mockResolvedValue({ ...catalogue, calculators: [{ ...film, examples: [], inputs: [resistivity, layers] }] });
  const films = (thicknessNm: number) => flow.simulate.mockResolvedValue({ lengthUm: 100, zMinNm: 0, zMaxNm: 0, digest: "d", scope: "", label: "formula", steps: [], films: { xUm: 50, everywhere: true, layers: [{ material: "au", thicknessNm }] } });
  const memory = { current: { area: "film", selected: null, values: {}, own: {} } };
  const first = await mount(<CalculatorSection project={project} memory={memory} />);
  const table = () => document.querySelector<HTMLTextAreaElement>(".mnt-form textarea")!;
  const press = async (text: string) => { await act(async () => { button(document.body, text).click(); }); };
  await type(table(), "2.3, 0, 75");
  films(80);
  await press("Take my films");
  await type(table(), "0.2, , 80");
  expect(button(first, "Bring back my numbers")).toBeDefined();
  await type(document.querySelector<HTMLInputElement>(".mnt-form input")!, "5");
  await type(table(), "0.2, 3.1, 80");
  films(90); // another thickness in the process
  await press("Take my films");
  expect(table().value).toBe(", , 90");
  await press("Take my films"); // nothing was typed since: the filled table is still the one to bring back
  await type(table(), "0.2, , 90");
  cleanup?.(); cleanup = null;
  await mount(<CalculatorSection project={project} memory={memory} />);
  await press("Bring back my numbers");
  expect(table().value).toBe("0.2, 3.1, 80");
  await press("Bring back my numbers"); // what was typed after the films is not lost either
  expect(table().value).toBe("0.2, , 90");
});

it("switches a field off that the choice above does not use, says so and does not send its number", async () => {
  const [angle, period] = ["angle (period given)", "period (angle given)"];
  vi.mocked((await import("../../api/mntClient")).mntApi.catalogue).mockResolvedValueOnce({ ...catalogue, calculators: [{ ...film, examples: [],
    inputs: [{ ...resistivity, key: "solve_for", label: "Solve for", kind: "choice", choices: [angle, period] }, { ...resistivity, key: "period", label: "Grating period", unit: "nm", optional: true, help: "Needed when solving for the angle.", usedWhen: { key: "solve_for", value: angle } }] }] });
  calculate.mockResolvedValue(result(1));
  const host = await mount(<CalculatorSection />);
  const field = host.querySelector<HTMLInputElement>(".mnt-form input")!, solve = host.querySelector<HTMLSelectElement>(".mnt-form select")!;
  await type(field, "999");
  await type(solve, period);
  expect([field.disabled, field.value]).toEqual([true, "999"]);
  expect(field.closest("label")!.textContent).toContain('Not used while "Solve for" is "period (angle given)".');
  await act(async () => { button(host, "Calculate").click(); });
  expect(calculate).toHaveBeenLastCalledWith("film-sheet-resistance", { solve_for: period });
  await type(solve, angle);
  expect([field.disabled, field.closest("label")!.textContent!.includes("Not used")]).toEqual([false, false]);
  await act(async () => { button(host, "Calculate").click(); });
  expect(calculate).toHaveBeenLastCalledWith("film-sheet-resistance", { solve_for: angle, period: 999 });
});

describe("the numbers of each calculator stay", () => {
  const field = (host: HTMLElement, label: string) => [...host.querySelectorAll<HTMLLabelElement>(".mnt-form label")].find(l => l.textContent?.startsWith(label))!.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input, textarea, select")!;
  const picker = (host: HTMLElement, name: string) => [...host.querySelectorAll<HTMLLabelElement>(".mnt-calculators > .micro-actions label")].find(l => l.textContent?.startsWith(name))!.querySelector("select")!;
  const openDesign = async (more: Partial<ProjectInfo> = {}) => {
    quiet();
    const host = await mount(<MntWorkbench project={{ ...project, ...more }} />);
    await act(async () => { section(host, "Design").click(); });
    await settle();
    return host;
  };
  const close = () => { cleanup?.(); cleanup = null; };
  beforeEach(async () => { vi.mocked((await import("../../api/mntClient")).mntApi.catalogue).mockImplementation(async () => several); });
  afterEach(async () => { vi.mocked((await import("../../api/mntClient")).mntApi.catalogue).mockImplementation(async () => catalogue); });

  it("while another calculator or another area is chosen; only the result goes, also one that comes late", async () => {
    let late: (value: unknown) => void = () => {};
    calculate.mockResolvedValueOnce(result(0.265)).mockImplementationOnce(() => new Promise(resolve => { late = resolve; }));
    const host = await openDesign();
    await type(field(host, "Resistivity"), "2.65");
    await type(field(host, "Thickness"), "100");
    await act(async () => { button(host, "Calculate").click(); });
    expect(host.querySelector("tbody")?.textContent).toContain("0.265");
    await act(async () => { button(host, "Calculate").click(); });
    await type(picker(host, "Calculator"), "film-tcr");
    await act(async () => { late(result(9.99)); });
    expect(host.querySelector("tbody")).toBeNull();
    expect(field(host, "Resistance").value).toBe("");
    await type(field(host, "Resistance"), "120");
    await type(picker(host, "Area"), "optics");
    await type(field(host, "Layers"), "2.3, 0, 75");
    await type(picker(host, "Area"), "film");
    expect([field(host, "Resistivity").value, field(host, "Thickness").value]).toEqual(["2.65", "100"]);
    await type(picker(host, "Calculator"), "film-tcr");
    expect(field(host, "Resistance").value).toBe("120");
  });

  it("when the window is closed and opened again, with the area and the calculator that were chosen", async () => {
    const first = await openDesign();
    await type(field(first, "Thickness"), "100");
    await type(picker(first, "Area"), "optics");
    await type(field(first, "Layers"), "2.3, 0, 75");
    close();
    const again = await openDesign();
    expect([picker(again, "Area").value, picker(again, "Calculator").value, field(again, "Layers").value]).toEqual(["optics", "film-stack", "2.3, 0, 75"]);
    await type(picker(again, "Area"), "film");
    expect(field(again, "Thickness").value).toBe("100");
    close();
    const other = await openDesign({ descriptorPath: "other/design.sbproj" });
    expect([picker(other, "Area").value, field(other, "Thickness").value]).toEqual(["film", ""]);
  });

  it("when an example project opens a calculator", async () => {
    const first = await openDesign();
    await type(picker(first, "Calculator"), "film-tcr");
    await type(field(first, "Resistance"), "120");
    flow.showcase.mockResolvedValue({ projects: [{ id: "p", number: 1, title: "P", teaches: "", milestone: 1, summary: "s", calculators: ["film-tcr"], calculatorTitles: [{ id: "film-tcr", title: "Temperature coefficient", area: "film" }], maskDevices: [], evaluations: [], hasProcess: true }] });
    await act(async () => { section(first, "Projects").click(); });
    await settle();
    await act(async () => { button(first, "Temperature coefficient").click(); });
    await settle();
    expect(field(first, "Resistance").value).toBe("120");
  });

  it("an example over own numbers can be taken back, also after a second example and after the window was closed", async () => {
    const first = await openDesign();
    await type(picker(first, "Calculator"), "film-tcr");
    await act(async () => { button(first, "Example: Platinum").click(); });
    expect(button(first, "Bring back my numbers")).toBeUndefined(); // nothing was typed
    await type(field(first, "Resistance"), "120");
    await act(async () => { button(first, "Example: Platinum").click(); });
    expect(field(first, "Resistance").value).toBe("100");
    await act(async () => { button(first, "Example: Nickel").click(); });
    await type(picker(first, "Calculator"), "film-sheet-resistance");
    expect(button(first, "Bring back my numbers")).toBeUndefined(); // they belong to the other calculator
    close();
    const again = await openDesign();
    await type(picker(again, "Calculator"), "film-tcr");
    expect(field(again, "Resistance").value).toBe("50");
    const back = button(again, "Bring back my numbers");
    back.focus();
    await act(async () => { back.click(); });
    expect([field(again, "Resistance").value, field(again, "Kind").value]).toEqual(["120", "wire"]);
    expect(button(again, "Bring back my numbers")).toBeUndefined();
    expect(document.activeElement).toBe(button(again, "Calculate")); // the button is gone, the keyboard is not
  });

  it("numbers typed after an example are the own ones: the older ones are not offered any more", async () => {
    const host = await openDesign();
    await type(field(host, "Thickness"), "80");
    await act(async () => { button(host, "Example: Aluminium").click(); });
    await type(field(host, "Thickness"), "90");
    expect(button(host, "Bring back my numbers")).toBeUndefined();
    await act(async () => { button(host, "Example: Aluminium").click(); });
    await act(async () => { button(host, "Bring back my numbers").click(); });
    expect([field(host, "Resistivity").value, field(host, "Thickness").value]).toEqual(["2.65", "90"]);
  });

  it("an area, a calculator or a choice that is not offered any more does no harm", async () => {
    localStorage.setItem("nanomuck.calculators.lab/design.sbproj", JSON.stringify({ area: "gone", selected: "gone", values: { "film-tcr": { r0: "5", kind: "ribbon" } } }));
    calculate.mockRejectedValueOnce(new MntRequestError("Missing inputs: Kind", 400, ["kind"]));
    const host = await openDesign();
    expect([picker(host, "Area").value, picker(host, "Calculator").value]).toEqual(["film", "film-sheet-resistance"]);
    await type(picker(host, "Calculator"), "film-tcr");
    expect(field(host, "Kind").value).toBe("");
    await act(async () => { button(host, "Calculate").click(); });
    expect(calculate).toHaveBeenCalledWith("film-tcr", { r0: 5 }); // what the field shows is what is sent
  });
});

it("draws gaps for missing values and nothing for an empty curve", async () => {
  const curve = { name: "Fit", xLabel: "x", xUnit: "", yLabel: "y", yUnit: "" };
  const host = await mount(<SeriesChart series={[{ ...curve, points: [[0, 1], [1, 2], [2, null], [3, 2], [4, 1]] }]} />);
  expect(host.querySelectorAll("polyline")).toHaveLength(2);
  cleanup?.();
  const empty = await mount(<SeriesChart series={[{ ...curve, points: [[0, null]] }]} />);
  expect(empty.innerHTML).toBe("");
});

it("draws one chart for each pair of axes", async () => {
  const current = { xLabel: "V_GS", xUnit: "V", yLabel: "I_D", yUnit: "A" };
  const host = await mount(<SeriesChart series={[
    { ...current, name: "drain current", points: [[0, 0], [1, 0.004]] }, { ...current, yLabel: "log10 |I_D|", yUnit: "log10(A)", name: "log of it", points: [[0, -12.5], [1, -2.4]] },
    { ...current, name: "tangent", points: [[0.5, 0], [1, 0.0039]] }, { ...current, xLabel: "Radius", xUnit: "nm", name: "radius", points: [[5, 0.001], [100, 0.002]] },
  ]} />);
  const charts = [...host.querySelectorAll("figure")];
  expect(charts.map(chart => chart.querySelector("figcaption")?.textContent)).toEqual(["drain currenttangent", "log of it", "radius"]);
  expect(charts[0].querySelectorAll("polyline")).toHaveLength(2);
  expect(charts[0].textContent).toContain("I_D (A), from 0 to 0.004");
  expect(charts[1].textContent).toContain("log10 |I_D| (log10(A)), from -12.5 to -2.4");
  expect(charts[2].textContent).toContain("Radius (nm)");
});

describe("a curve that shows its result", () => {
  const wave = { xLabel: "Wavelength", xUnit: "nm", yLabel: "Reflectance", yUnit: "" };
  const coating = { ...wave, name: "available coating", percent: true, points: [[266, 0.0426], [532, 4e-11], [1064, 0.03]] as [number, number][], lines: [{ y: 0.0426, name: "bare substrate" }], mark: { x: 532, name: "design wavelength" } };
  const texts = (host: HTMLElement) => [...host.querySelectorAll("svg text")].map(text => text.textContent);
  const press = (host: HTMLElement, key: string) => act(async () => { host.querySelector("svg")!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });

  it("an anti-reflection coating is drawn in percent from 0, beside the bare substrate, and never as a logarithm by itself", async () => {
    const host = await mount(<SeriesChart series={[coating]} />);
    expect(host.textContent).toContain("Reflectance (%), from 0 to 5");
    expect(host.textContent).not.toContain("logarithmic axis");
    expect(texts(host)).toEqual(expect.arrayContaining(["bare substrate", "design wavelength", "0", "1", "5", "400", "1000"]));
    expect(host.querySelectorAll(".mnt-chart-line")).toHaveLength(1);
    const [high, low] = host.querySelector("polyline")!.getAttribute("points")!.split(" ").map(point => Number(point.split(",")[1]));
    expect(low - high).toBeGreaterThan(100); // of the 150 units between the axes
    await act(async () => { host.querySelector<HTMLInputElement>("input[type=checkbox]")!.click(); });
    expect(host.textContent).toContain("logarithmic axis");
  });

  it("the marks of a narrow range are written with the digits that tell them apart", async () => {
    const host = await mount(<SeriesChart series={[{ ...wave, name: "ring", yLabel: "T", points: [[531.78, 1], [531.84, 0.1], [531.9, 1]] }]} />);
    expect(texts(host)).toEqual(expect.arrayContaining(["531.80", "531.85", "531.90"]));
    expect(texts(host)).not.toContain("532");
  });

  it("reads the values with the arrow keys and names the line to compare with", async () => {
    const host = await mount(<SeriesChart series={[coating, { ...coating, name: "ideal coating", lines: undefined, mark: undefined, points: [[266, 0.04], [532, 0], [1064, 0.02]] }]} />);
    const said = () => host.querySelector(".mnt-chart-reading")!.textContent;
    await press(host, "Home");
    expect(said()).toBe("266 nm: available coating 4.26 %, ideal coating 4 % (bare substrate 4.26 %)");
    await press(host, "ArrowRight");
    expect(said()).toBe("532 nm: available coating 0 %, ideal coating 0 % (bare substrate 4.26 %)");
    await press(host, "End"); await press(host, "ArrowRight");
    expect(said()).toContain("1064 nm: available coating 3 %");
    expect(host.querySelector(".mnt-chart-reading")!.getAttribute("aria-live")).toBe("polite");
  });

  it("two panels of the same axes are two pictures, and doping still gets its logarithm by itself", async () => {
    const host = await mount(<SeriesChart series={[{ ...coating, panel: "R" }, { ...coating, panel: "T", name: "Transmittance" }, { name: "doping", xLabel: "Depth", xUnit: "µm", yLabel: "Doping", yUnit: "1/cm³", points: [[0, 1e20], [1, 1e15]] }]} />);
    expect([...host.querySelectorAll("figcaption")].map(caption => caption.textContent)).toEqual(["available coating", "Transmittance", "doping"]);
    const doping = host.querySelectorAll("figure")[2];
    expect(doping.textContent).toContain("from 1e15 to 1e20 (logarithmic axis");
    expect(doping.querySelector<HTMLInputElement>("input")!.checked).toBe(true);
  });
});

it("sends an empty table only to a calculator that takes one, and leaves the others out so that they are named", async () => {
  const table = { unit: "", kind: "table" as const, minimum: null, maximum: null, choices: [], columns: ["n"], columnUnits: [""], optional: false, help: "" };
  const { mntApi } = await import("../../api/mntClient");
  vi.mocked(mntApi.catalogue).mockResolvedValueOnce({ ...catalogue, calculators: [{ ...catalogue.calculators[0], id: "stack", inputs: [
    { ...table, key: "layers", label: "Layers", minRows: 0 }, { ...table, key: "readings", label: "Readings", minRows: 3 }, { ...table, key: "extra", label: "Extra", minRows: 0, optional: true }, catalogue.calculators[0].inputs[0],
  ] }] });
  calculate.mockRejectedValueOnce(new MntRequestError("these inputs have no value: Readings, Resistivity", 400, ["readings", "resistivity_uohm_cm"]));
  const host = await mount(<CalculatorSection />);
  await act(async () => { button(host, "Calculate").click(); });
  expect(calculate).toHaveBeenCalledWith("stack", { layers: [] });
  expect([...host.querySelectorAll(".mnt-missing")].map(label => label.textContent)).toEqual(["Readings", "Resistivity (µΩ·cm)"]);
});

/** Splits a list of selectors at its own commas, not at those inside brackets. */
function selectors(text: string): string[] {
  const found = [""]; let depth = 0;
  for (const sign of text) {
    if ("([".includes(sign)) depth += 1; else if (")]".includes(sign)) depth -= 1;
    if (sign === "," && depth === 0) found.push(""); else found[found.length - 1] += sign;
  }
  return found.map(selector => selector.trim());
}

/** The value a browser takes: the strongest selector wins, then the last rule. (The test browser only looks at the order.) */
function winner(element: Element, property: string, sheets: string[]): string | undefined {
  let best: { strength: number; value: string } | undefined;
  for (const text of sheets) {
    const style = document.createElement("style"); style.textContent = text; document.head.append(style);
    for (const rule of [...style.sheet!.cssRules] as CSSStyleRule[]) {
      const value = rule.selectorText && rule.style.getPropertyValue(property);
      if (!value) continue;
      for (const selector of selectors(rule.selectorText)) {
        if (!element.matches(selector)) continue;
        if (/[(]/.test(selector)) throw new Error(`Count the strength of ${selector} by hand`);
        const classes = /\.[\w-]+|\[[^\]]+\]|:[\w-]+/g;
        const strength = (selector.match(classes) ?? []).length * 100 + (selector.replace(classes, " ").match(/[a-z][\w-]*/gi) ?? []).length;
        if (!best || strength >= best.strength) best = { strength, value };
      }
    }
    style.remove();
  }
  return best?.value;
}

it("keeps the text boxes high and the status readable against the rules of the shared style sheet", () => {
  const box = document.createElement("div");
  box.className = "project-settings micro-workspace";
  box.innerHTML = `<div class="mnt-workbench"><textarea class="process-json"></textarea><div class="mnt-runs"><div class="mnt-run-table"><table class="ws-table"><tr><td><select></select></td></tr></table></div></div></div>`;
  document.body.append(box);
  for (const order of [["../../styles.css", "./mnt.css"], ["./mnt.css", "../../styles.css"]]) {
    const won = (selector: string, property: string) => winner(box.querySelector(selector)!, property, order.map(sheet));
    expect(won("textarea", "min-height")).toBe("350px");
    expect(won("select", "min-width")).toBe("10rem"); // "done differently" and the arrow
    expect(won("td", "padding")).toBe("var(--sp-2, 0.5rem)");
    expect(won(".mnt-run-table", "overflow")).toBe("auto");
  }
  box.remove();
});

const maskset = { schemaVersion: 1, id: "m", name: "Masks", revision: "0.1.0", field: { widthUm: 10000, heightUm: 10000 }, layers: [{ id: "m1", name: "Metal", gdsLayer: 1, datatype: 0 }], devices: [], rules: [] } as MaskSet;
const pad = { type: "contact-pad", title: "Bond pad", roles: ["metal", "opening"], params: [{ name: "padUm", label: "Pad", unit: "µm", default: 100, minimum: 1 }], boundsUm: [-5, -5, 95, 95] as [number, number, number, number] };

it("gives every part of a new device its own layer and puts devices beside each other", () => {
  const first = withDevice(maskset, pad, []);
  expect(first.newLayers).toEqual(["Opening"]);
  expect(first.doc.devices[0]).toMatchObject({ id: "contact-pad-1", x: 55, y: 55, layers: { metal: "m1", opening: "opening" } });
  expect(first.doc.layers.map(l => l.gdsLayer)).toEqual([1, 2]);
  const second = withDevice({ ...first.doc, devices: [{ ...first.doc.devices[0], id: "contact-pad-2" }] }, pad, [[50, 50, 150, 150]]);
  expect(second.doc.devices[1]).toMatchObject({ id: "contact-pad-1", x: 205, y: 55 }); // a free name, and no overlap
  const row = withDevice(first.doc, pad, [[50, 50, 9950, 150]]);
  expect(row.doc.devices[1]).toMatchObject({ x: 55, y: 205 }); // the field is 10 mm wide: a new row
});

it("exports only a saved mask set and shows what would get lost", async () => {
  quiet();
  flow.masks.mockResolvedValue({ configured: true, maskset, sha256: "m1" });
  flow.maskLibrary.mockResolvedValue({ devices: [pad] });
  flow.previewMasks.mockResolvedValue({ layers: [{ id: "m1", name: "Metal", gds: [1, 0], polygons: [], polygonCount: 0, bounds: null }], checks: [], warnings: ["Metal: a part is outside."], devices: [], wafer: null, tool: "KLayout" });
  flow.saveMasks.mockImplementation(async (_path: string, next: MaskSet) => ({ configured: true, maskset: next, sha256: "m2" }));
  flow.exportMasks.mockResolvedValue({ id: "e", artifacts: [{ name: "maskset.gds", path: "runs/e/maskset.gds" }], checks: [], gdsSha256: "0123456789abcdef", readbackIdentical: true });
  const onNative = vi.fn();
  const host = await mount(<MntWorkbench project={project} onNative={onNative} />);
  await act(async () => { section(host, "Masks").click(); });
  await settle();
  expect(host.textContent).toContain("Nothing is drawn yet");
  expect(host.textContent).toContain("no rules yet");
  expect(host.querySelector(".mnt-warning")?.textContent).toContain("outside");
  const exporting = button(host, "Export GDS");
  expect(exporting.disabled).toBe(false);
  await type(host.querySelector<HTMLSelectElement>("select[aria-label='Device type']")!, "contact-pad");
  await act(async () => { button(host, "Add device").click(); });
  expect(exporting.disabled).toBe(true); // the export writes the saved file, which lacks the new device
  await act(async () => { button(host, "Save mask set").click(); });
  await settle();
  expect(flow.saveMasks).toHaveBeenCalledWith("lab/design.sbproj", expect.objectContaining({ revision: "0.1.1" }), "m1");
  await act(async () => { button(host, "Export GDS").click(); });
  await settle();
  expect(flow.exportMasks).toHaveBeenCalledWith("lab/design.sbproj", "m2");
  expect(host.querySelector("[role=status]")?.textContent).toContain("The file maskset.gds is written. It was read back and has the same shapes");
  expect(host.querySelector("[role=status]")?.textContent).toContain("runs/e/maskset.gds");
  expect(onNative).not.toHaveBeenCalled(); // it would close the window before anybody could read this
  await act(async () => { button(host, "Open in KLayout").click(); });
  expect(onNative).toHaveBeenCalledExactlyOnceWith("runs/e/maskset.gds");
  await act(async () => { button(host, "Add device").click(); });
  expect(button(host, "Open in KLayout")).toBeUndefined(); // the file no longer shows what is drawn
});

const runState = (id: string, sha: string, changes = {}) => ({ card: { id, title: `Card ${id}`, samples: [], processRevision: "0.1.0", processDigest: "d", createdAt: "2026-12-18T10:00:00+00:00",
  rows: [{ number: 1, stepId: "s1", title: "RCA clean", kind: "clean", side: "front", planned: { timeMin: 10 }, actual: {}, operator: null, date: null, status: "pending", deviation: null, photos: [], labWarnings: [], ...changes }] },
  sha256: sha, outOfDate: false, progress: {}, plannedLabels: { timeMin: { label: "Time", unit: "min" } }, statusWords });
async function openRuns() {
  quiet();
  flow.runs.mockResolvedValue({ cards: [{ id: "a", title: "Card a", createdAt: "2026-12-18T10:00:00+00:00" }, { id: "b", title: "Card b", createdAt: "2026-12-18" }, { id: "broken", unreadable: true }] });
  flow.run.mockImplementation(async (_path: string, id: string) => runState(id, `${id}1`));
  const host = await mount(<MntWorkbench project={project} />);
  await act(async () => { section(host, "Make").click(); });
  await settle();
  await act(async () => { button(host, "Card a").click(); });
  await settle();
  return host;
}
const field = (host: HTMLElement, name: string) => host.querySelector<HTMLInputElement>(`input[aria-label='${name} of step 1']`)!;

it("sends two quick entries one after the other, each with the version the other returned", async () => {
  const host = await openRuns();
  expect(host.textContent).toContain("Time: 10 min");
  expect(host.textContent).toContain("damaged");
  const made = host.querySelector("li time")!;
  expect(made.textContent).toBe(formatWhen("2026-12-18T10:00:00Z")); // the local time, as in Results
  expect(made.getAttribute("title")).toBe("18 Dec 2026, 10:00:00 UTC");
  expect([...host.querySelectorAll("select[aria-label='Status of step 1'] option")].map(option => option.textContent)).toEqual(["to do", "done", "skipped", "done differently"]);
  let first: (value: unknown) => void = () => {};
  flow.updateRow.mockImplementationOnce(() => new Promise(resolve => { first = resolve; }))
    .mockImplementationOnce(async () => runState("a", "a3", { operator: "Mia", status: "done" }));
  await type(field(host, "Operator"), "Mia"); await leave(field(host, "Operator"));
  await type(host.querySelector<HTMLSelectElement>("select[aria-label='Status of step 1']")!, "done");
  expect(flow.updateRow).toHaveBeenCalledTimes(1); // the second waits for the first
  await act(async () => { first(runState("a", "a2", { operator: "Mia" })); });
  await settle();
  expect(flow.updateRow.mock.calls.map(call => [call[3], call[4]])).toEqual([[{ operator: "Mia" }, "a1"], [{ status: "done" }, "a2"]]);
  await leave(field(host, "Operator")); await leave(host.querySelector<HTMLInputElement>("input[aria-label='What was different in step 1']")!);
  expect(flow.updateRow).toHaveBeenCalledTimes(2); // leaving a field without a change sends nothing
});

it("shows the status of a step and what was different under its name, where they are in sight", async () => {
  const host = await openRuns();
  expect(host.querySelectorAll(".mnt-run-table thead th")).toHaveLength(5);
  const cell = host.querySelectorAll<HTMLElement>(".mnt-run-table tbody td")[1];
  expect(cell.textContent).toContain("RCA clean");
  const different = cell.querySelector<HTMLInputElement>("input[aria-label='What was different in step 1']")!;
  expect(cell.querySelector("select[aria-label='Status of step 1']")).not.toBeNull();
  flow.updateRow.mockResolvedValueOnce(runState("a", "a2", { deviation: "5 °C too cold" }));
  await type(different, "5 °C too cold"); await leave(different);
  expect(flow.updateRow).toHaveBeenCalledWith("lab/design.sbproj", "a", 1, { deviation: "5 °C too cold" }, "a1");
  expect(host.querySelector<HTMLElement>(".mnt-run-table")!.tabIndex).toBe(0);
});

it("does not carry text of one run card into another and refuses actual values without a name", async () => {
  const host = await openRuns();
  await type(field(host, "Actual values"), "1049 degrees"); await leave(field(host, "Actual values"));
  expect(flow.updateRow).not.toHaveBeenCalled();
  expect(host.querySelector("[role=alert]")?.textContent).toContain("name = value");
  await act(async () => { button(host, "Card b").click(); });
  await settle();
  expect(host.querySelector("h3")?.textContent).toBe("Card b");
  expect(field(host, "Actual values").value).toBe("");
  expect(parseActual("temperature = 1049; gas = O2 = dry; ")).toEqual({ actual: { temperature: 1049, gas: "O2 = dry" }, error: null });
});

it("gives a run card another title, and the next entry goes to the file that this made", async () => {
  const host = await openRuns();
  await act(async () => { button(host, "Rename").click(); });
  const title = host.querySelector<HTMLInputElement>("input[aria-label='New title']")!;
  expect([title.value, document.activeElement]).toEqual(["Card a", title]);
  await type(title, "   ");
  expect(button(host, "Save title").disabled).toBe(true);
  await act(async () => { button(host, "Cancel").click(); });
  expect([host.querySelector("h3")?.textContent, document.activeElement?.textContent]).toEqual(["Card a", "Rename"]);
  await act(async () => { button(host, "Rename").click(); });
  await type(host.querySelector<HTMLInputElement>("input[aria-label='New title']")!, " Wafer 2 ");
  const named = runState("a", "a2");
  flow.renameRun.mockResolvedValue({ ...named, card: { ...named.card, title: "Wafer 2" } });
  flow.runs.mockResolvedValue({ cards: [{ id: "a", title: "Wafer 2", createdAt: "2026-12-18T10:00:00+00:00" }] });
  await act(async () => { button(host, "Save title").click(); });
  await settle();
  expect(flow.renameRun).toHaveBeenCalledExactlyOnceWith("lab/design.sbproj", "a", "Wafer 2", "a1");
  expect([host.querySelector("h3")?.textContent, host.querySelector("li button")?.textContent]).toEqual(["Wafer 2", "Wafer 2"]);
  flow.updateRow.mockResolvedValue(runState("a", "a3"));
  await type(host.querySelector<HTMLSelectElement>("select[aria-label='Status of step 1']")!, "done");
  expect(flow.updateRow.mock.lastCall![4]).toBe("a2");
});

it("moves a run card to the trash after a question that says what is filled in, a damaged one too", async () => {
  const host = await openRuns();
  const toTrash = () => [...host.querySelectorAll("button")].filter(item => item.textContent === "Move to trash").at(-1)!; // the damaged card in the list has one too
  await act(async () => { toTrash().click(); });
  expect(openQuestion()).toMatchObject({ title: 'Move the run card "Card a" to the trash?', yes: "Move to trash", danger: "yes" });
  expect(openQuestion()!.message).toContain("0 of 1 steps are filled in.");
  await act(async () => { answer("no"); });
  expect(flow.removeRun).not.toHaveBeenCalled();
  flow.removeRun.mockResolvedValueOnce({ cards: [{ id: "broken", unreadable: true }] }).mockResolvedValueOnce({ cards: [] });
  await act(async () => { toTrash().click(); });
  await act(async () => { answer("yes"); });
  await settle();
  expect(flow.removeRun).toHaveBeenLastCalledWith("lab/design.sbproj", "a");
  expect([host.querySelector("h3"), host.querySelectorAll("li").length]).toEqual([null, 1]);
  expect(host.querySelector("[role=status]")?.textContent).toBe('"Card a" is in the trash of the project. Project trash… in the menu File brings it back.');
  await act(async () => { toTrash().click(); });
  expect(openQuestion()!.message).toContain("This file is damaged and cannot be opened.");
  await act(async () => { answer("yes"); });
  await settle();
  expect(flow.removeRun).toHaveBeenLastCalledWith("lab/design.sbproj", "broken");
  expect(host.textContent).toContain("No run card yet.");
});

it("prints the card from a frame of this window, where no script of the card can run", async () => {
  const host = await openRuns();
  const opened = vi.spyOn(window, "open").mockReturnValue(null);
  flow.printRun.mockResolvedValue("<p>card</p>");
  await act(async () => { button(host, "Print").click(); });
  await settle();
  const frame = document.querySelector<HTMLIFrameElement>("iframe.mnt-print")!;
  expect(frame.srcdoc).toBe("<p>card</p>");
  expect(frame.getAttribute("sandbox")).toBe("allow-same-origin allow-modals");
  expect(opened).not.toHaveBeenCalled(); // the desktop window opens no browser tabs
  frame.remove(); opened.mockRestore();
});
