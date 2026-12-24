// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import schema from "../../../schemas/project.schema.json";
import { api } from "../api/client";
import { SETTING_HELP, SETTING_NAME } from "../ide/settingHelp";
import type { ProjectFile, ProjectInfo } from "../types";
import { initialSetting, kitNames, kitWarning, portablePathProblem, ProjectSettingsPanel, resolveSetting, settingProblem, unsupportedPattern, type SettingSchema } from "./ProjectSettingsPanel";

vi.mock("../api/client", () => ({ api: { settingsSchema: vi.fn(), openProject: vi.fn(), saveSettings: vi.fn(), readFile: vi.fn(), writeFile: vi.fn(), projectModules: vi.fn(async () => null) } }));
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
async function mount(onClose = vi.fn(), opened = project, files?: ProjectFile[]) {
  vi.mocked(api.settingsSchema).mockResolvedValue(schema as unknown as SettingSchema);
  vi.mocked(api.openProject).mockResolvedValue(opened);
  // The IDE must never fall back to a browser popup for discard confirmation.
  vi.spyOn(window, "confirm").mockImplementation(() => { throw new Error("window.confirm must not be used"); });
  const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    const host = document.body; /* dialogs render in a portal on the body, so queries start there */ const root = createRoot(mountPoint);
  await act(async () => root.render(<ProjectSettingsPanel project={opened} files={files} beforeSave={async () => {}} onSaved={async () => {}} onClose={onClose} />));
  return { host, root, onClose };
}
const ticksIn = (host: HTMLElement, section: string) => [...host.querySelectorAll(`[data-settings-section="${section}"] .setting-enable`)].map(item => item.textContent);
const confirmation = (host: HTMLElement) => host.querySelector<HTMLElement>('[role="alertdialog"]');
/** The dialog's own question when it is closed with unsaved changes (ui/Modal). */
const closing = (host: HTMLElement) => host.querySelector<HTMLElement>('[role="group"][aria-label="Unsaved changes"]');
const period = (host: HTMLElement) => host.querySelector<HTMLInputElement>('[aria-label="asic.clock.periodNs"]')!;
describe("the size of the starting chip", () => {
  const sized = (dieArea: number[]) => ({ ...project, descriptor: { ...project.descriptor, asic: { ...project.descriptor.asic!, dieArea } } }) as ProjectInfo;
  const save = async (opened: ProjectInfo, change: (host: HTMLElement) => void) => {
    vi.mocked(api.saveSettings).mockImplementation(async (from, descriptor) => ({ ...from, descriptor }));
    const { host } = await mount(undefined, opened);
    await act(async () => change(host));
    await act(async () => button(host, "Validate & apply").click());
    return { host, sent: vi.mocked(api.saveSettings).mock.calls[0]![1] };
  };
  const top = (name: string) => (host: HTMLElement) => edit(host.querySelector<HTMLInputElement>('[aria-label="design.top"]')!, name);
  it("goes away with the starting circuit, and the answer says so", async () => {
    const { host, sent } = await save(sized([0, 0, 100, 100]), top("cpu"));
    expect([sent.design!.top, sent.asic]).toEqual(["cpu", project.descriptor.asic]);
    expect(host.textContent).toContain("Settings saved. The chip size of the example is gone, because the design is another one now. The build chooses the size.");
  });
  it("stays with the same top, and a size that somebody chose stays always", async () => {
    expect((await save(sized([0, 0, 100, 100]), host => edit(period(host), "30"))).sent.asic!.dieArea).toEqual([0, 0, 100, 100]);
    vi.clearAllMocks(); document.body.innerHTML = "";
    const other = await save(sized([0, 0, 300, 300]), top("cpu"));
    expect(other.sent.asic!.dieArea).toEqual([0, 0, 300, 300]);
    expect(other.host.textContent).not.toContain("chip size of the example");
  });
});
describe("Project settings", () => {
  it("opens the requested missing prerequisite section without silently configuring it", async () => {
    vi.mocked(api.settingsSchema).mockResolvedValue(schema as unknown as SettingSchema);
    vi.mocked(api.openProject).mockResolvedValue(project);
    const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    const host = document.body; /* dialogs render in a portal on the body, so queries start there */ const root = createRoot(mountPoint);
    try {
      await act(async () => root.render(<ProjectSettingsPanel project={project} initialSection="monteCarlo" beforeSave={async () => {}} onSaved={async () => {}} onClose={() => {}} />));
      expect(host.querySelector<HTMLDetailsElement>('[data-settings-section="monteCarlo"]')!.open).toBe(true);
      expect(host.querySelector<HTMLDetailsElement>("details[data-settings-more]")!.open).toBe(true); // it stands among the parts to add
      expect(host.querySelector('[aria-label="monteCarlo.samples"]')).toBeNull();
      expect(api.saveSettings).not.toHaveBeenCalled();
    } finally { await act(async () => root.unmount()); }
  });
  it("puts the cursor into the field that a button is about, and never on the button that throws edits away", async () => {
    vi.mocked(api.settingsSchema).mockResolvedValue(schema as unknown as SettingSchema);
    vi.mocked(api.openProject).mockResolvedValue(project);
    const at = async (field?: string, section?: string) => {
      const mountPoint = document.createElement("div"); document.body.append(mountPoint);
      const root = createRoot(mountPoint);
      await act(async () => root.render(<ProjectSettingsPanel project={project} initialSection={section} initialField={field} beforeSave={async () => {}} onSaved={async () => {}} onClose={() => {}} />));
      const focus = document.activeElement as HTMLElement, seen = { name: focus.getAttribute("aria-label"), text: focus.textContent, tag: focus.tagName, of: focus.closest<HTMLElement>("[data-setting]")?.dataset.setting };
      await act(async () => root.unmount()); mountPoint.remove();
      return seen;
    };
    expect((await at("asic.clock.periodNs", "asic")).name).toBe("asic.clock.periodNs");
    expect(await at("asic.tuning.SYNTH_STRATEGY", "asic")).toMatchObject({ tag: "INPUT", of: "asic.tuning" }); // it is not set yet: the box that adds it
    expect(await at(undefined, "asic")).toMatchObject({ tag: "SUMMARY", text: expect.stringContaining("Digital ASIC build") });
    expect((await at()).tag).toBe("SUMMARY");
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
      const fill = host.querySelector<HTMLSelectElement>('[aria-label="chip.metalFill"]')!;
      expect([fill.value, [...fill.options].map(option => option.textContent)]).toEqual(["false", ["Default (on)", "On", "Off"]]);
      await act(async () => { fill.value = "true"; fill.dispatchEvent(new Event("change", { bubbles: true })); });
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
  it("puts the section that was asked for at the top, and again when the parts above it grow", async () => {
    vi.mocked(api.settingsSchema).mockResolvedValue(schema as unknown as SettingSchema);
    vi.mocked(api.openProject).mockResolvedValue(project);
    const seen: { section: string | undefined; how: unknown }[] = [], grown: (() => void)[] = [], before = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: HTMLElement, how?: unknown) { seen.push({ section: this.dataset.settingsSection, how }); };
    vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { grown.push(callback); } observe() {} disconnect() {} });
    const mountPoint = document.createElement("div"); document.body.append(mountPoint); const root = createRoot(mountPoint);
    try {
      await act(async () => root.render(<ProjectSettingsPanel project={project} initialSection="monteCarlo" beforeSave={async () => {}} onSaved={async () => {}} onClose={() => {}} />));
      expect(seen[0]).toEqual({ section: "monteCarlo", how: { block: "start" } });
      const times = seen.length;
      await act(async () => grown.at(-1)!());
      expect(seen.length).toBe(times + 1);
    } finally { Element.prototype.scrollIntoView = before; vi.unstubAllGlobals(); await act(async () => root.unmount()); mountPoint.remove(); }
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
  describe("the fields and the process follow the round", () => {
    const withTarget = (target: object, asic: object | undefined = project.descriptor.asic) => ({ ...project, descriptor: { ...project.descriptor, asic, target } }) as unknown as ProjectInfo;
    const section = (host: HTMLElement) => host.querySelector<HTMLElement>('[data-settings-section="target"]')!;
    const offered = (host: HTMLElement) => [...section(host).querySelectorAll(".setting-field")].map(item => item.querySelector("code")!.textContent).filter(name => name !== "profile");
    const pick = (host: HTMLElement, name: string, value: string) => act(async () => { const field = host.querySelector<HTMLSelectElement>(`[aria-label="${name}"]`)!; field.value = value; field.dispatchEvent(new Event("change", { bubbles: true })); });
    const value = (host: HTMLElement, name: string) => host.querySelector<HTMLInputElement>(`[aria-label="${name}"]`)!.value;

    it("a tile shows no slot and no SRAM, and wafer.space shows no tile", async () => {
      const { host, root } = await mount(vi.fn(), withTarget({ profile: "tinytapeout-sky130-ttsky26d" }));
      try {
        expect(offered(host)).toEqual(["tiles", "test", "info"]);
        expect(host.querySelector('[aria-label="Process of this round"]')).toBeNull(); // the project fits already
        await pick(host, "target.profile", "wafer-space-gf180-run3");
        expect(offered(host)).toEqual(["slot", "sram", "srams", "blocks", "domain", "asyncInputs", "cob"]);
      } finally { await act(async () => root.unmount()); }
    });
    it("asks once whether to set the process and the cells of the round, and saves them only with Apply", async () => {
      const { host, root } = await mount(vi.fn(), withTarget({ profile: "tinytapeout-sky130-ttsky26d" }));
      try {
        await pick(host, "target.profile", "tinytapeout-ihp-ttihp27a");
        const note = () => host.querySelector<HTMLElement>('[aria-label="Process of this round"]');
        expect(note()!.textContent).toContain("This round needs the process ihp-sg13cmos5l with the cells sg13cmos5l_stdcell. The project has sky130A with sky130_fd_sc_hd.");
        await act(async () => button(host, "Leave them").click());
        expect(value(host, "asic.pdk")).toBe("sky130A");
        expect(button(host, "Set them")).toBeUndefined();
        await pick(host, "target.profile", "wafer-space-gf180-run3");
        await act(async () => button(host, "Set them").click());
        expect([value(host, "asic.pdk"), value(host, "asic.scl"), value(host, "asic.clock.periodNs")]).toEqual(["gf180mcuD", "gf180mcu_fd_sc_mcu7t5v0", "25"]);
        expect(note()!.textContent).toContain("Validate & apply saves them.");
        expect(document.activeElement).toBe(host.querySelector('[aria-label="target.profile"]')); // the button is gone
        expect(api.saveSettings).not.toHaveBeenCalled();
        // The cells of wafer.space hang on the supply domain.
        await act(async () => [...section(host).querySelectorAll<HTMLElement>(".setting-enable")].find(item => item.textContent === "Set: Supply domain domain")!.querySelector("input")!.click());
        await pick(host, "target.domain", "3v3");
        expect(note()!.textContent).toContain("with the cells gf180mcu_as_sc_mcu7t3v3");
      } finally { await act(async () => root.unmount()); }
    });
    it("offers the settings of the chip build to a project that has none", async () => {
      const { host, root } = await mount(vi.fn(), { ...withTarget({ profile: "tinytapeout-ihp-ttihp27a" }), descriptor: { ...withTarget({ profile: "tinytapeout-ihp-ttihp27a" }).descriptor, asic: undefined } } as unknown as ProjectInfo);
      try {
        await act(async () => button(host, "Add them").click());
        expect([value(host, "asic.pdk"), value(host, "asic.scl")]).toEqual(["ihp-sg13cmos5l", "sg13cmos5l_stdcell"]);
      } finally { await act(async () => root.unmount()); }
    });
    it("a slot from before is shown under another round, and stays until the person removes it", async () => {
      const { host, root } = await mount(vi.fn(), withTarget({ profile: "tinytapeout-sky130-ttsky26d", tiles: "1x2", slot: "1x1", cob: true }));
      try {
        const other = () => host.querySelector<HTMLElement>('[aria-label="Set for another round"]');
        expect(other()!.textContent).toContain('slot: "1x1"');
        expect(other()!.textContent).toContain("cob: true");
        await act(async () => button(host, "Remove slot").click());
        expect(other()!.textContent).not.toContain("slot");
        vi.mocked(api.saveSettings).mockResolvedValue(project);
        await act(async () => button(host, "Validate & apply").click());
        expect((vi.mocked(api.saveSettings).mock.calls[0][1] as unknown as { target: unknown }).target).toEqual({ profile: "tinytapeout-sky130-ttsky26d", tiles: "1x2", cob: true });
      } finally { await act(async () => root.unmount()); }
    });
  });
  it("gives an empty drawing the new process with the settings, and says that one with shapes does not fit", async () => {
    const drawn = { ...project, descriptor: { schemaVersion: 1, name: "Demo", layout: { engine: "magic", source: "layout/cell.mag", cell: "cell", pdk: "sky130A", reference: { spice: "reference/cell.spice", cell: "cell" } } } } as unknown as ProjectInfo;
    vi.mocked(api.saveSettings).mockImplementation(async (owner, descriptor) => ({ ...owner, descriptor }));
    for (const [content, words] of [["", "The drawing layout/cell.mag was empty, so it now starts with the layers of IHP SG13G2."], ["<< metal1 >>\nrect 0 0 1 1\n", "is made for SKY130A and is not empty"]] as const) {
      vi.mocked(api.readFile).mockResolvedValue(`magic\ntech sky130A\ntimestamp 0\n${content}<< end >>\n`);
      vi.mocked(api.writeFile).mockClear().mockResolvedValue(undefined);
      const { host, root } = await mount(vi.fn(), drawn);
      const process = host.querySelector<HTMLSelectElement>('[aria-label="layout.pdk"]')!;
      await act(async () => { process.value = "ihp-sg13g2"; process.dispatchEvent(new Event("change", { bubbles: true })); });
      await act(async () => button(host, "Validate & apply").click());
      const answer = host.querySelector(".settings-answer")!;
      expect(answer.textContent).toContain(words);
      expect([vi.mocked(api.writeFile).mock.calls.length, answer.classList.contains("settings-warning")]).toEqual(content ? [0, true] : [1, false]);
      await act(async () => root.unmount());
    }
  });
  describe("with the list of the project's files", () => {
    const files: ProjectFile[] = ["src/counter.sv", "src/debounce.sv", "tb/counter_tb.sv", "asic/top.sdc"].map(path => ({ path, kind: "file" }));
    const sources = (host: HTMLElement) => host.querySelector<HTMLTextAreaElement>('[aria-label="design.sources"]')!;
    const saved = () => vi.mocked(api.saveSettings).mock.calls.at(-1)![1];
    it("names a source that does not exist at its field and before the save, and still saves", async () => {
      const { host, root } = await mount(vi.fn(), project, files);
      expect(host.textContent).not.toContain("There is no file");
      await act(async () => edit(sources(host), "src/counter.sv\nsrc/not_there.sv"));
      const notes = document.getElementById(sources(host).getAttribute("aria-describedby")!)!;
      expect(notes.textContent).toBe("There is no file src/not_there.sv in the project.");
      expect(host.querySelector('[aria-label="Names that are not in the project"]')!.textContent).toContain("Not in the project yet: src/not_there.sv.");
      vi.mocked(api.saveSettings).mockImplementation(async (owner, descriptor) => ({ ...owner, descriptor }));
      await act(async () => button(host, "Validate & apply").click());
      expect(saved().design!.sources).toEqual(["src/counter.sv", "src/not_there.sv"]);
      expect(host.querySelector(".settings-answer")!.textContent).toMatch(/^Settings saved\. Not in the project yet: src\/not_there\.sv\./);
      await act(async () => root.unmount());
    });
    it("puts the nearest name in place with one press, and reads two names in one line", async () => {
      const { host, root } = await mount(vi.fn(), project, files);
      await act(async () => edit(sources(host), "src/counter.sv, rtl/debounce.sv"));
      await act(async () => button(host, "Use src/debounce.sv").click());
      expect(sources(host).value).toBe("src/counter.sv\nsrc/debounce.sv");
      expect(host.textContent).not.toContain("There is no file");
      vi.mocked(api.saveSettings).mockImplementation(async (owner, descriptor) => ({ ...owner, descriptor }));
      await act(async () => button(host, "Validate & apply").click());
      expect(saved().design!.sources).toEqual(["src/counter.sv", "src/debounce.sv"]);
      expect(host.querySelector(".settings-answer")!.textContent).toMatch(/^Settings saved\. Existing outputs/);
      await act(async () => root.unmount());
    });
    it("looks at a field with one file too, and says it is no test when the simulation starts with the design itself", async () => {
      const { host, root } = await mount(vi.fn(), { ...project, descriptor: { ...project.descriptor, asic: { ...project.descriptor.asic!, sdc: "asic/tops.sdc" } } }, files);
      expect(host.textContent).toContain("There is no file asic/tops.sdc in the project. Did you mean asic/top.sdc?");
      await act(async () => button(host, "Use asic/top.sdc").click());
      expect(host.querySelector<HTMLInputElement>('[aria-label="asic.sdc"]')!.value).toBe("asic/top.sdc");
      const top = host.querySelector<HTMLInputElement>('[aria-label="simulation.top"]')!;
      expect(top.getAttribute("aria-describedby")).toBeNull();
      await act(async () => edit(top, "counter"));
      expect(document.getElementById(top.getAttribute("aria-describedby")!)!.textContent).toBe("counter is the design itself. A simulation needs a test: write its module here, for example counter_tb.");
      await act(async () => root.unmount());
    });
    it("offers the modules of the files for the top of the design, the simulation and the proof", async () => {
      vi.mocked(api.projectModules).mockResolvedValue({ complete: true, included: [], modules: [
        { name: "counter", file: "src/counter.sv", line: 1, test: false, ports: 3, used: false }, { name: "counter_test", file: "tb/counter_tb.sv", line: 1, test: true, ports: 0, used: false }] });
      const { host, root } = await mount(vi.fn(), { ...project, descriptor: { ...project.descriptor, design: { ...project.descriptor.design!, testbenches: ["tb/counter_tb.sv"] },
        digitalVerification: { formal: { sources: ["src/counter.sv"], top: "counter", depth: 8 } } } }, files);
      const choices = (at: string) => [...host.querySelectorAll<HTMLOptionElement>(`[aria-label="Module for ${at}"] option`)].map(item => item.value).filter(Boolean);
      expect(["design.top", "simulation.top", "digitalVerification.formal.top"].map(choices)).toEqual([["counter"], ["counter_test", "counter"], ["counter"]]);
      // The settings name counter_tb, and the file has counter_test: one press corrects it, and it can still be typed.
      await act(async () => button(host, "Use counter_test").click());
      const top = host.querySelector<HTMLInputElement>('[aria-label="simulation.top"]')!;
      expect(top.value).toBe("counter_test");
      await act(async () => edit(top, "later_tb"));
      expect(host.textContent).toContain("None of the listed files has a module called later_tb.");
      vi.mocked(api.saveSettings).mockImplementation(async (opened, descriptor) => ({ ...opened, descriptor }));
      await act(async () => button(host, "Validate & apply").click()); // a name of a file that is written later is allowed
      expect((vi.mocked(api.saveSettings).mock.calls[0]![1] as ProjectInfo["descriptor"]).simulation!.top).toBe("later_tb");
      await act(async () => root.unmount());
    });
    it("makes no claim without the list", async () => {
      const { host, root } = await mount();
      await act(async () => edit(sources(host), "src/not_there.sv"));
      expect(host.textContent).not.toContain("There is no file");
      expect(host.textContent).toContain("not whether each file exists");
      await act(async () => root.unmount());
    });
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
  it("says every rule of the project file in words, with no pattern on the screen", () => {
    const root = schema as unknown as SettingSchema, seen = new Set<string>();
    const walk = (node: SettingSchema) => {
      const found = resolveSetting(node, root);
      if (found.pattern && !seen.has(found.pattern)) {
        seen.add(found.pattern);
        const said = settingProblem(node, root, "?? ??")!;
        expect(said, found.pattern).not.toContain(found.pattern);
        expect(said, found.pattern).toMatch(/^"\?\? \?\?" does not fit\. [A-Z].*\.$/);
      }
      Object.values(found.properties ?? {}).forEach(walk);
    };
    Object.values(root.properties!).forEach(walk);
    expect(seen.size).toBeGreaterThan(5);
    expect(settingProblem(root.properties!.simulation.properties!.top, root, "two words")).toBe('"two words" does not fit. A name starts with a letter or _ and has only letters, digits and _. No spaces.');
    expect(settingProblem(root.properties!.analog.properties!.analysis.properties!.stop, root, "5ms")).toBe('"5ms" does not fit. Write a number and at most one size letter, without the unit, for example 10n, 1.5u or 5m.');
    expect(settingProblem({ type: "string", pattern: "^x+$", description: "Some x, for example xxx." }, root, "y")).toBe('"y" does not fit. Some x, for example xxx.');
  });
  it("offers to take a setting away only where it may be missing", async () => {
    const { host, root } = await mount(vi.fn(), { ...project, descriptor: { ...project.descriptor, asic: { ...project.descriptor.asic!, sdc: "asic/top.sdc" } } });
    const said = (name: string) => document.getElementById(`${name}-problem`)!.textContent;
    await act(async () => edit(host.querySelector<HTMLInputElement>('[aria-label="design.top"]')!, ""));
    await act(async () => edit(host.querySelector<HTMLInputElement>('[aria-label="asic.sdc"]')!, ""));
    expect(said("design.top")).toBe("Fill this in.");
    expect(said("asic.sdc")).toBe("Enter a path relative to the project folder, or take the tick away.");
    await act(async () => root.unmount());
  });
  it("takes the words Settings saved away as soon as something is changed", async () => {
    const { host, root } = await mount();
    vi.mocked(api.saveSettings).mockImplementation(async (owner, descriptor) => ({ ...owner, descriptor }));
    const top = () => host.querySelector<HTMLInputElement>('[aria-label="simulation.top"]')!;
    for (const [next, field] of [["two words", top], ["40", () => period(host)], ["", () => period(host)]] as const) {
      await act(async () => button(host, "Validate & apply").click());
      expect(host.querySelector(".settings-answer")!.textContent).toMatch(/^Settings saved\./);
      await act(async () => edit(field(), next));
      expect(host.querySelector(".settings-answer"), next).toBeNull();
      if (field === top) await act(async () => edit(top(), "counter_tb"));
    }
    await act(async () => root.unmount());
  });
  it("a yes or no that may be missing is one choice, and one that must be there has its box before its name", async () => {
    const chip = { dieArea: [0, 0, 2000, 2000], pins: [], supplies: [], metalFill: false };
    const { host, root } = await mount(vi.fn(), { ...project, descriptor: { ...project.descriptor, chip } as unknown as ProjectInfo["descriptor"] });
    const pick = (name: string, value: string) => act(async () => { const field = host.querySelector<HTMLSelectElement>(`[aria-label="${name}"]`)!; field.value = value; field.dispatchEvent(new Event("change", { bubbles: true })); });
    const fill = host.querySelector<HTMLSelectElement>('[aria-label="chip.metalFill"]')!;
    expect(fill.closest("label")!.className).toBe("setting-choice");
    expect(fill.closest(".setting-field")!.querySelector("input")).toBeNull(); // no second box for the same question
    await pick("chip.metalFill", ""); await pick("chip.sealRing", "false");
    vi.mocked(api.saveSettings).mockResolvedValue(project);
    await act(async () => button(host, "Validate & apply").click());
    const { metalFill: _gone, ...rest } = chip;
    expect((vi.mocked(api.saveSettings).mock.calls[0][1] as unknown as { chip: object }).chip).toStrictEqual({ ...rest, sealRing: false });
    const trace = host.querySelector<HTMLInputElement>('[aria-label="simulation.trace"]')!;
    expect(trace.closest("label")!.classList.contains("setting-enable")).toBe(true);
    expect(trace.closest("label")!.firstElementChild).toBe(trace);
    await act(async () => root.unmount());
  });
  it("has a plain name for every field, and the words of the schema for none", () => {
    const root = schema as unknown as SettingSchema, chip = ["sealRing", "metalFill", "edgeSpacing", "resetPin", "resetActiveLow"];
    const paths: string[] = [];
    const walk = (node: SettingSchema, path: string) => {
      const found = resolveSetting(node, root);
      if (path.includes(".")) { paths.push(path); expect(SETTING_NAME[path], path).toMatch(/^[A-Z]/); expect(SETTING_HELP[path] ?? found.description === undefined ? "said" : "schema", path).toBe("said"); }
      Object.entries(found.properties ?? {}).forEach(([key, child]) => { if (path !== "chip" || chip.includes(key)) walk(child, `${path}.${key}`); });
    };
    ["microfabrication", "design", "simulation", "digitalVerification", "asic", "chip", "analog", "layout", "characterization", "monteCarlo", "target", "signoff"].forEach(key => walk(root.properties![key], key));
    expect(Object.keys(SETTING_NAME).filter(path => !paths.includes(path))).toEqual([]);
  });
  it("speaks in plain names, keeps the name of the file beside them, and shows a fixed program as text", async () => {
    const analog = { engine: "ngspice", netlist: "analog/rc.spice", analysis: { type: "transient", stop: "5m", step: "1u", signals: ["v(out)"] } };
    const { host, root } = await mount(vi.fn(), { ...project, descriptor: { ...project.descriptor, analog } as unknown as ProjectInfo["descriptor"] });
    const ticks = [...host.querySelectorAll(".setting-enable")].map(item => item.textContent);
    expect(ticks).toContain("Set: Process pdk");
    expect(ticks).toContain("Set: Data files the design or the test reads dependencies");
    expect(host.textContent).not.toMatch(/Override |Schema default|librelane for the|\[xMin/);
    expect(host.querySelector('[aria-label="analog.engine"]')).toBeNull();
    expect(host.querySelector('[data-settings-section="analog"] .setting-fixed')!.textContent).toBe("Simulator engine ngspice");
    expect(host.querySelector('[data-settings-section="simulation"] .setting-fixed')!.textContent).toBe("Simulator engine verilator");
    expect(host.querySelector('[data-settings-section="design"] fieldset > legend')!.textContent).toBe("RTL inputs design");
    expect([...host.querySelectorAll('[data-settings-section="design"] button')].map(item => item.textContent)).toContain("About Circuit files");
    await act(async () => button(host, "Configure Digital verification").click());
    expect(ticksIn(host, "digitalVerification")).toContain("Set up formal checks formal");
    await act(async () => edit(host.querySelector<HTMLInputElement>('[aria-label="simulation.top"]')!, "two words"));
    expect(host.querySelector('[aria-label="Fields to correct"] li')!.textContent).toMatch(/^Top module of the test simulation\.top — "two words"/);
    await act(async () => root.unmount());
  });
  it("lets the period of a new chip part follow its process, until a person types one", async () => {
    const { host, root } = await mount(vi.fn(), { ...project, descriptor: { ...project.descriptor, asic: undefined } } as typeof project);
    const process = (name: string) => act(async () => edit(host.querySelector<HTMLInputElement>('[aria-label="asic.pdk"]')!, name));
    try {
      await act(async () => button(host, "Configure Digital ASIC build").click());
      await process("gf180mcuD"); expect(period(host).value).toBe("25");
      await process("sky130A"); expect(period(host).value).toBe("10");
      await act(async () => edit(period(host), "25"));   // typed: the usual one of GF180 as well
      await process("gf180mcuD"); expect(period(host).value).toBe("25");
      await process("sky130A"); expect(period(host).value).toBe("25"); // it became 10
      await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Remove Digital ASIC build section"]')!.click());
      await act(async () => button(host, "Configure Digital ASIC build").click()); // a new part, and nobody typed there yet
      await process("gf180mcuD"); expect(period(host).value).toBe("25");
      await process("sky130A"); expect(period(host).value).toBe("10");
    } finally { await act(async () => root.unmount()); }
  });
  it("lists the parts of the project first, and brings a part that is added or removed to the eye", async () => {
    const { host, root } = await mount();
    const more = () => host.querySelector<HTMLDetailsElement>("details[data-settings-more]")!;
    const inside = (key: string) => more().contains(host.querySelector(`[data-settings-section="${key}"]`));
    expect([inside("design"), inside("asic"), inside("monteCarlo"), inside("layout")]).toEqual([false, false, true, true]);
    expect(more().open).toBe(false);
    expect(more().querySelector("summary")!.textContent).toContain("Statistical variation");
    await act(async () => button(host, "Configure Statistical variation").click());
    expect(inside("monteCarlo")).toBe(false);
    const added = host.querySelector<HTMLDetailsElement>('[data-settings-section="monteCarlo"]')!;
    expect([added.open, document.activeElement === added.querySelector("summary")]).toEqual([true, true]);
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Remove Statistical variation section"]')!.click());
    expect([inside("monteCarlo"), document.activeElement === more().querySelector("summary")]).toEqual([true, true]);
    await act(async () => root.unmount());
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
    expect(host.querySelector('[role="dialog"] h2')?.textContent).toBe("Project settings");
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
