// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import schema from "../../../schemas/project.schema.json";
import { api } from "../api/client";
import type { ProjectInfo } from "../types";
import { initialSetting, kitNames, kitWarning, portablePathProblem, ProjectSettingsPanel, resolveSetting, settingProblem, unsupportedPattern, type SettingSchema } from "./ProjectSettingsPanel";

vi.mock("../api/client", () => ({ api: { settingsSchema: vi.fn(), openProject: vi.fn(), saveSettings: vi.fn() } }));
const project: ProjectInfo = { root: "demo", descriptorPath: "demo/counter.sbproj", descriptor: {
  schemaVersion: 1, name: "Demo", design: { top: "counter", sources: ["src/counter.sv"], testbenches: [] },
  simulation: { engine: "verilator", top: "counter_tb", trace: true },
  asic: { flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 25 } },
} };
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(() => { vi.clearAllMocks(); vi.restoreAllMocks(); document.body.innerHTML = ""; });
function edit(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}
const button = (host: HTMLElement, text: string) => [...host.querySelectorAll("button")].find(item => item.textContent === text)!;
async function mount(onClose = vi.fn(), opened = project) {
  vi.mocked(api.settingsSchema).mockResolvedValue(schema as unknown as SettingSchema);
  vi.mocked(api.openProject).mockResolvedValue(opened);
  // The IDE must never fall back to a browser popup for discard confirmation.
  vi.spyOn(window, "confirm").mockImplementation(() => { throw new Error("window.confirm must not be used"); });
  const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    const host = document.body; /* dialogs render in a portal on the body, so queries start there */ const root = createRoot(mountPoint);
  await act(async () => root.render(<ProjectSettingsPanel project={opened} beforeSave={async () => {}} onSaved={async () => {}} onClose={onClose} />));
  return { host, root, onClose };
}
const confirmation = (host: HTMLElement) => host.querySelector<HTMLElement>('[role="alertdialog"]');
/** The dialog's own question when it is closed with unsaved changes (ui/Modal). */
const closing = (host: HTMLElement) => host.querySelector<HTMLElement>('[role="group"][aria-label="Unsaved changes"]');
const period = (host: HTMLElement) => host.querySelector<HTMLInputElement>('[aria-label="asic.clock.periodNs"]')!;
describe("Project settings", () => {
  it("opens the requested missing prerequisite section without silently configuring it", async () => {
    vi.mocked(api.settingsSchema).mockResolvedValue(schema as unknown as SettingSchema);
    vi.mocked(api.openProject).mockResolvedValue(project);
    const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    const host = document.body; /* dialogs render in a portal on the body, so queries start there */ const root = createRoot(mountPoint);
    try {
      await act(async () => root.render(<ProjectSettingsPanel project={project} initialSection="monteCarlo" beforeSave={async () => {}} onSaved={async () => {}} onClose={() => {}} />));
      expect(host.querySelector<HTMLDetailsElement>('[data-settings-section="monteCarlo"]')!.open).toBe(true);
      expect(host.querySelector('[aria-label="monteCarlo.samples"]')).toBeNull();
      expect(api.saveSettings).not.toHaveBeenCalled();
    } finally { await act(async () => root.unmount()); }
  });
  it("opens the finishing settings of a chip and keeps the rest of the chip as it is", async () => {
    const chip = { dieArea: [0, 0, 2000, 2000], pins: [{ name: "clk", side: "south" }], supplies: [], metalFill: false };
    const { host, root } = await mount(vi.fn(), { ...project, descriptor: { ...project.descriptor, chip } as unknown as ProjectInfo["descriptor"] });
    try {
      const section = host.querySelector<HTMLElement>('[data-settings-section="chip"]')!;
      expect(section.textContent).toContain("Chip finishing");
      expect(section.querySelector('[aria-label="chip.pins"]')).toBeNull(); // those belong to Chip & pads
      expect(button(section, "Remove section")).toBeUndefined();
      expect(host.querySelector('[aria-label="Fields to correct"]')).toBeNull();
      await act(async () => host.querySelector<HTMLInputElement>('[aria-label="chip.metalFill"]')!.click());
      vi.mocked(api.saveSettings).mockResolvedValue(project);
      await act(async () => button(host, "Validate & apply").click());
      expect((vi.mocked(api.saveSettings).mock.calls[0][1] as unknown as { chip: unknown }).chip).toEqual({ ...chip, metalFill: true });
    } finally { await act(async () => root.unmount()); }
  });
  it("shows no chip settings to a project without a chip", async () => {
    const { host, root } = await mount();
    try { expect(host.querySelector('[data-settings-section="chip"]')).toBeNull(); } finally { await act(async () => root.unmount()); }
  });
  it("resolves portable paths and initializes only required properties", () => {
    const root = schema as unknown as SettingSchema;
    expect(resolveSetting({ $ref: "#/$defs/relativePaths" }, root).type).toBe("array");
    expect(initialSetting(root.properties!.asic, root)).toEqual({ flow: "librelane", pdk: "", scl: "", clock: { port: "", periodNs: 1 } });
  });
  it("exposes all domains, preserves settings and reports stale-save errors", async () => {
    vi.mocked(api.settingsSchema).mockResolvedValue(schema as unknown as SettingSchema);
    vi.mocked(api.openProject).mockResolvedValue(project);
    vi.mocked(api.saveSettings).mockRejectedValue(new Error("Project settings changed on disk. Reload before applying."));
    const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    const host = document.body; /* dialogs render in a portal on the body, so queries start there */
    const root = createRoot(mountPoint); const beforeSave = vi.fn().mockResolvedValue(undefined);
    await act(async () => { root.render(<ProjectSettingsPanel project={project} beforeSave={beforeSave} onSaved={async () => {}} onClose={() => {}} />); });
    expect(host.textContent).toContain("Digital ASIC build");
    expect(host.textContent).toContain("Analog layout & extraction");
    expect(host.textContent).toContain("Mixed-signal & target checks");
    expect(host.querySelector<HTMLInputElement>('[aria-label="asic.clock.periodNs"]')?.value).toBe("25");
    await act(async () => { [...host.querySelectorAll("button")].find(button => button.textContent === "Validate & apply")!.click(); });
    expect(beforeSave).toHaveBeenCalledOnce();
    expect(api.saveSettings).toHaveBeenCalledWith(project, project.descriptor);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("changed on disk");
    await act(async () => { root.unmount(); });
  });
  it("brings the answer of Apply into view: a refusal every time, and the success", async () => {
    const { host, root } = await mount();
    const seen: string[] = [];
    const before = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) { seen.push(this.textContent ?? ""); };
    try {
      vi.mocked(api.saveSettings).mockRejectedValue(new Error("Save your open file first, then reload settings before applying."));
      for (const times of [1, 2]) {
        await act(async () => button(host, "Validate & apply").click());
        expect(seen).toEqual(Array(times).fill("Save your open file first, then reload settings before applying."));
      }
      expect(host.querySelector('[role="alert"]')?.className).toContain("runtime-error");
      vi.mocked(api.saveSettings).mockResolvedValue(project);
      await act(async () => button(host, "Validate & apply").click());
      expect(seen.at(-1)).toContain("Settings saved.");
      expect(host.querySelector('[role="alert"]')).toBeNull();
    } finally { Element.prototype.scrollIntoView = before; }
    await act(async () => root.unmount());
  });
  it("suggests the known process kits and the cell libraries of the chosen kit", async () => {
    const { host, root } = await mount();
    const suggested = (name: string) => { const field = host.querySelector<HTMLInputElement>(`[aria-label="${name}"]`)!; return [...document.getElementById(field.getAttribute("list")!)!.querySelectorAll("option")].map(item => item.value); };
    expect(suggested("asic.pdk")).toEqual(["sky130A", "gf180mcuD", "ihp-sg13g2", "ihp-sg13cmos5l", "asap7"]);
    expect(suggested("asic.scl")).toEqual(["sky130_fd_sc_hd", "sky130_fd_sc_hvl"]);
    expect(host.querySelector('[aria-label="asic.clock.port"]')!.hasAttribute("list")).toBe(false);
    expect(host.querySelector(".settings-warning")).toBeNull();
    await act(async () => edit(host.querySelector<HTMLInputElement>('[aria-label="asic.pdk"]')!, "gf180mcuD"));
    expect(suggested("asic.scl")).toContain("gf180mcu_fd_sc_mcu7t5v0");
    expect(host.querySelector(".settings-warning")?.textContent).toContain("sky130_fd_sc_hd is a cell library of sky130A. For gf180mcuD, use");
    await act(async () => root.unmount());
  });
  it("warns of an unknown kit before it is saved, with the nearest name, and does not block it", async () => {
    const { host, root } = await mount();
    const field = host.querySelector<HTMLInputElement>('[aria-label="asic.pdk"]')!;
    await act(async () => edit(field, "sky130"));
    const warning = document.getElementById(field.getAttribute("aria-describedby")!)!;
    expect(warning.textContent).toContain('NanoMuck does not know the process kit "sky130". Did you mean sky130A?');
    expect(button(host, "Validate & apply").getAttribute("aria-disabled")).toBeNull();
    await act(async () => root.unmount());
    const schemaRoot = schema as unknown as SettingSchema;
    const meant = (path: string, text: string, kit = "sky130A") => kitWarning(path, schemaRoot, text, kit)?.match(/Did you mean (\S+)\?/)?.[1];
    expect(meant("asic.pdk", "SKY130a")).toBe("sky130A");
    expect(meant("asic.pdk", "gf180")).toBe("gf180mcuD");
    expect(meant("asic.pdk", "sg13cmos5l")).toBe("ihp-sg13cmos5l");
    expect(meant("asic.scl", "sky130_fd_sc_hdd")).toBe("sky130_fd_sc_hd");
    expect(kitWarning("asic.pdk", schemaRoot, "banana", "")).toContain("It knows sky130A, gf180mcuD, ihp-sg13g2, ihp-sg13cmos5l, asap7.");
    expect(kitWarning("asic.pdk", schemaRoot, "sky130A", "")).toBeNull();
    expect(kitNames("asic.pdk", {}, "")).toBeUndefined(); // a service without the list: no suggestion and no warning
    expect(kitWarning("asic.pdk", {}, "banana", "")).toBeNull();
  });
  it("checks path form like the daemon guard on Windows and Unix spellings", () => {
    const root = schema as unknown as SettingSchema;
    for (const ok of ["src/counter.sv", "src\\counter.sv", "constraints/top.sdc", "a..b/c.v"]) expect(portablePathProblem(ok, root), ok).toBeNull();
    for (const absolute of ["/home/me/top.sv", "C:\\work\\top.sv", "c:/work/top.sv", "\\work\\top.sv", "\\\\server\\share\\top.sv", "//server/share/top.sv"])
      expect(portablePathProblem(absolute, root), absolute).toMatch(/absolute machine path.*runtime bindings/);
    expect(portablePathProblem("C:top.sv", root)).toMatch(/drive-relative/);
    for (const escape of ["../shared/top.sv", "src\\..\\..\\top.sv", "src/.."]) expect(portablePathProblem(escape, root), escape).toMatch(/".."/);
    expect(portablePathProblem("./src//top.sv", root)).toMatch(/write it as src\/top\.sv/);
    expect(portablePathProblem(" src/top.sv", root)).toMatch(/leading or trailing spaces/);
    expect(portablePathProblem("", root)).toMatch(/relative to the project folder/);
  });
  it("rejects non-finite numbers and skips schema patterns this view cannot compile", () => {
    const root = schema as unknown as SettingSchema;
    expect(settingProblem({ type: "number" }, root, Infinity)).toBe("Enter a number.");
    expect(settingProblem({ type: "number" }, root, Number.NaN)).toBe("Enter a number.");
    expect(settingProblem({ type: "number", exclusiveMinimum: 0 }, root, 2.5)).toBeNull();
    expect(settingProblem({ type: "string", pattern: "(" }, root, "anything")).toBeNull();
    expect(unsupportedPattern("(")).toBe(true);
    expect(unsupportedPattern("^[a-z]+$")).toBe(false);
    expect(portablePathProblem("src/top.sv", { $defs: { relativePath: { not: { pattern: "(" } } } })).toBeNull();
  });
  it("closes a clean panel immediately", async () => {
    const { host, root, onClose } = await mount();
    await act(async () => button(host, "Close").click());
    expect(onClose).toHaveBeenCalledOnce();
    expect(confirmation(host)).toBeNull();
    await act(async () => root.unmount());
  });
  it("asks inline before Close drops edits: Keep editing keeps them, Discard changes closes", async () => {
    const { host, root, onClose } = await mount();
    await act(async () => edit(period(host), "40"));
    await act(async () => button(host, "Close").click());
    expect(onClose).not.toHaveBeenCalled();
    expect(closing(host)?.textContent).toContain("Discard unsaved project settings changes?");
    expect(host.querySelector('[role="dialog"] h2')?.textContent).toBe("Project build settings");
    await act(async () => button(host, "Keep editing").click());
    expect(closing(host)).toBeNull();
    expect(period(host).value).toBe("40");
    await act(async () => button(host, "Close").click());
    await act(async () => button(host, "Discard changes").click());
    expect(onClose).toHaveBeenCalledOnce();
    expect(window.confirm).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });
  it("reads a decimal comma, and holds Apply with one sentence while a number cannot be read", async () => {
    const { host, root } = await mount();
    const problem = () => document.getElementById(`${period(host).getAttribute("aria-describedby")}`)?.textContent;
    await act(async () => edit(period(host), ""));
    expect(period(host).value).toBe("");
    expect(problem()).toBe("Enter a number.");
    await act(async () => edit(period(host), "1,000"));
    expect(period(host).value).toBe("1,000");
    expect(problem()).toBe('"1,000" can mean 1 or 1000. Write it with a decimal point, or without the comma.');
    expect(host.querySelector('[aria-label="Fields to correct"]')!.textContent).toContain('asic.clock.periodNs — "1,000" can mean 1 or 1000.');
    expect(button(host, "Validate & apply").getAttribute("aria-disabled")).toBe("true");
    await act(async () => edit(period(host), "0")); // a good number that the project file does not take
    expect(problem()).toBe("Must be greater than 0.");
    expect(period(host).getAttribute("aria-invalid")).toBe("true");
    await act(async () => edit(period(host), "0,5"));
    expect(period(host).getAttribute("aria-invalid")).toBeNull();
    vi.mocked(api.saveSettings).mockResolvedValue(project);
    await act(async () => button(host, "Validate & apply").click());
    expect((vi.mocked(api.saveSettings).mock.calls[0][1] as unknown as { asic: { clock: unknown } }).asic.clock).toEqual({ port: "clk", periodNs: 0.5 });
    await act(async () => root.unmount());
  });
  it("asks inline before reload drops edits and restores the saved values on discard", async () => {
    const { host, root, onClose } = await mount();
    await act(async () => edit(period(host), "40"));
    await act(async () => button(host, "Discard edits & reload").click());
    expect(api.openProject).toHaveBeenCalledTimes(1);
    expect(confirmation(host)).not.toBeNull();
    await act(async () => button(host, "Discard changes").click());
    expect(api.openProject).toHaveBeenCalledTimes(2);
    expect(confirmation(host)).toBeNull();
    expect(period(host).value).toBe("25");
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });
  it("treats an unparsable JSON edit as unsaved work on close", async () => {
    const withDefines: ProjectInfo = { ...project, descriptor: { ...project.descriptor, design: { ...project.descriptor.design!, defines: { WIDTH: "8" } } } };
    const { host, root, onClose } = await mount(vi.fn(), withDefines);
    await act(async () => edit(host.querySelector<HTMLTextAreaElement>('[aria-label="design.defines"]')!, "{ \"WIDTH\": "));
    expect(button(host, "Validate & apply").getAttribute("aria-disabled")).toBe("true"); // a kit button stays focusable and says why
    await act(async () => button(host, "Close").click());
    expect(onClose).not.toHaveBeenCalled();
    expect(closing(host)?.textContent).toContain("fields that still need correction");
    await act(async () => root.unmount());
  });
});
