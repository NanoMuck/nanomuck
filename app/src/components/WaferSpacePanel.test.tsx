// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { ProjectInfo, WaferSpaceStatus } from "../types";
import { typeText } from "../ui/testing";
import { WaferSpacePanel, blockOutline, padBox, placementProblems, requiredCorner, sramOutline } from "./WaferSpacePanel";

vi.mock("../api/client", () => ({ api: { waferSpaceStatus: vi.fn(), saveSettings: vi.fn(), listFiles: vi.fn(async () => []), readFile: vi.fn() } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const project = { root: "/p", descriptorPath: "/p/rv.sbproj", descriptor: { name: "RV", asic: { clock: { port: "clk", periodNs: 150 } } } } as unknown as ProjectInfo;
const base: WaferSpaceStatus = {
  profile: "wafer-space-gf180-run3", title: "wafer.space GF180MCU Run 3", deadline: "2026-12-16", fab: "GF180",
  librelaneVersion: "3.1.0.dev2", buildPdk: "f6eeac7dad08", precheckPdk: "d658698bd8bc",
  target: { profile: "wafer-space-gf180-run3", slot: "1x1", domain: "5v", sram: false,
    srams: [{ instance: "u_ram.b0_0", location: [560, 2400], orientation: "N" }], asyncInputs: ["rst_n_PAD"] },
  slots: [{ name: "1x1", dieArea: [0, 0, 3932, 5122], coreArea: [442, 442, 3490, 4680], pads: { input: 12, bidir: 40, analog: 2 } }],
  domains: [{ name: "5v", scl: "gf180mcu_fd_sc_mcu7t5v0", pad: "gf180mcu_fd_io", sram: "gf180mcu_fd_ip_sram", supply: "5 V core and I/O" }],
  sram: { macro: "sram512x8m8wm1", size: [431.86, 484.88], orientations: ["N", "S", "E", "W"] },
  assets: { template: { repository: "https://github.com/wafer-space/gf180mcu-project-template", tag: "1.5.8", commit: "33194e694f02", license: "Apache-2.0" } },
  pads: ["rst_n_PAD", "input_PAD[0]", "bidir_PAD[0]"], errors: [],
  padRing: { south: [{ cell: "clk_pad", port: "clk_PAD", role: "clock" }, { cell: "rst_n_pad", port: "rst_n_PAD", role: "reset" }],
    east: [{ cell: "dvdd_pads[0].pad", port: "DVDD 0", role: "io-supply" }], north: [{ cell: "analog[0].pad", port: "analog_PAD[0]", role: "analog" }],
    west: [{ cell: "inputs[0].pad", port: "input_PAD[0]", role: "input" }] },
  build: { state: "failed", job: "asic-1", status: "succeeded", accepted: false, error: "Setup timing failed",
    precheck: null, checks: [{ id: "setup", label: "Setup timing", status: "review", detail: "1 unchecked corner(s) violate" }],
    timing: { setup: { nom_tt_025C_5v00: 37.4, nom_ss_125C_4v50: -12.5 }, hold: { nom_tt_025C_5v00: 0.7, nom_ss_125C_4v50: 1.5 } } },
};

let root: Root | null = null;
async function mount(element: React.ReactElement) {
  const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    const host = document.body; /* dialogs render in a portal on the body, so queries start there */
  root = createRoot(mountPoint);
  await act(async () => { root!.render(element); });
  await act(async () => { await Promise.resolve(); });
  return host;
}
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; vi.clearAllMocks(); document.body.innerHTML = ""; });
const button = (host: HTMLElement, text: string) => [...host.querySelectorAll("button")].find((item) => item.textContent === text)!;
const checkbox = (host: HTMLElement, text: string) => [...host.querySelectorAll("label")].find((item) => item.textContent === text)!.querySelector("input")!;

describe("wafer.space panel", () => {
  const without = { ...base, target: null, pads: undefined, padRing: undefined, build: undefined };
  const own = (top: string, pdk: string, scl: string) => ({ ...project, descriptor: { name: "Mine", design: { top, sources: ["src/chip_core.sv"] }, asic: { pdk, scl, clock: { port: "clk", periodNs: 80 } } } }) as unknown as ProjectInfo;
  it("gives an own design its pad frame: no line of the project file has to be written", async () => {
    vi.mocked(api.waferSpaceStatus).mockResolvedValue(without);
    const mine = own("chip_core", "gf180mcuD", "gf180mcu_fd_sc_mcu7t5v0");
    vi.mocked(api.saveSettings).mockImplementation(async (_project, descriptor) => ({ ...mine, descriptor }) as ProjectInfo);
    const onSaved = vi.fn(); const beforeSave = vi.fn();
    const host = await mount(<WaferSpacePanel project={mine} beforeSave={beforeSave} saveProject={api.saveSettings} onSaved={onSaved} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />);
    expect(host.textContent).not.toContain("First, in Project settings");
    vi.mocked(api.waferSpaceStatus).mockResolvedValue({ ...base, target: { profile: base.profile, slot: "0p5x0p5", domain: "5v", sram: false, cob: true, asyncInputs: [] } });
    await act(async () => { button(host, "Add the pad frame").click(); await Promise.resolve(); });
    expect(beforeSave).toHaveBeenCalledOnce();
    expect(vi.mocked(api.saveSettings).mock.calls[0][1]).toEqual({ ...mine.descriptor, target: { profile: "wafer-space-gf180-run3", slot: "0p5x0p5", domain: "5v", sram: false, cob: true, asyncInputs: [] } });
    expect(onSaved).toHaveBeenCalledOnce();
    expect(host.textContent).not.toContain("brings its own timing rules");   // there is no file to talk about
    expect(button(host, "Add the pad frame")).toBeUndefined();   // now the settings of the frame are there
    expect(button(host, "Build chip").disabled).toBe(false);
  });
  it("says what is missing before a design can get the frame", async () => {
    vi.mocked(api.waferSpaceStatus).mockResolvedValue(without);
    const host = await mount(<WaferSpacePanel project={own("my_design", "sky130A", "sky130_fd_sc_hd")} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />);
    expect(button(host, "Add the pad frame").disabled).toBe(true);
    expect([...host.querySelectorAll("[role=status] li")].map((item) => item.textContent)).toEqual([
      "Chip process: choose gf180mcuD and the cell library gf180mcu_fd_sc_mcu7t5v0. Now: sky130A, sky130_fd_sc_hd.",
      "Top module: name the module with your whole circuit chip_core. Now: my_design."]);
    expect(vi.mocked(api.saveSettings)).not.toHaveBeenCalled();
  });
  it("adds the frame also when the design has a timing file, and says that the frame brings its own", async () => {
    vi.mocked(api.waferSpaceStatus).mockResolvedValue(without); vi.mocked(api.saveSettings).mockResolvedValue({} as ProjectInfo);
    const mine = own("chip_core", "gf180mcuD", "gf180mcu_fd_sc_mcu7t5v0");
    const project = { ...mine, descriptor: { ...mine.descriptor, asic: { ...mine.descriptor.asic, sdc: "constraints/chip_core.sdc" } } } as ProjectInfo;
    const host = await mount(<WaferSpacePanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />);
    expect(host.querySelector("[role=status] li")).toBeNull();
    expect(host.textContent).toContain("The frame brings its own timing rules. constraints/chip_core.sdc stays in the project but is not used.");
    await act(async () => { button(host, "Add the pad frame").click(); await Promise.resolve(); });
    // One save: with the target alone, the service would refuse the next build because of the file.
    expect(vi.mocked(api.saveSettings)).toHaveBeenCalledOnce();
    const next = vi.mocked(api.saveSettings).mock.calls[0][1];
    expect(next.target).toEqual(expect.objectContaining({ profile: "wafer-space-gf180-run3", slot: "0p5x0p5" }));
    expect(next.asic).toEqual(mine.descriptor.asic);
    expect(Object.keys(next.asic!)).not.toContain("sdc");
    expect(project.descriptor.asic!.sdc).toBe("constraints/chip_core.sdc");   // only the saved copy changes
  });
  it("names the failed checks and gives each reason once", async () => {
    const magic = "4 finding(s) to fix: move them apart", precheck = "wafer.space's precheck ran to its end";
    vi.mocked(api.waferSpaceStatus).mockResolvedValue({ ...base, build: { ...base.build!, error: `Build not accepted: Magic DRC failed: ${magic}; wafer.space official precheck failed: ${precheck}`,
      precheck: { id: "ws_precheck", label: "wafer.space official precheck", status: "failed", detail: precheck },
      checks: [{ id: "magic_drc", label: "Magic DRC", status: "failed", detail: magic }, { id: "ws_precheck", label: "wafer.space official precheck", status: "failed", detail: precheck },
        { id: "setup", label: "Setup timing", status: "review", detail: "1 unchecked corner(s) violate" }] } });
    const host = await mount(<WaferSpacePanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />);
    expect(host.textContent).toContain("Not accepted: Magic DRC, wafer.space official precheck. The reasons are below.");
    expect(host.textContent!.split(magic)).toHaveLength(2);
    expect(host.textContent!.split(precheck)).toHaveLength(2);
    expect(host.textContent).toContain("Setup timing (review): 1 unchecked corner(s) violate");
  });
  it("says no number for a clock that no chip here can have", async () => {
    vi.mocked(api.waferSpaceStatus).mockResolvedValue(base);
    const asic = (project.descriptor as { asic: { clock: object } }).asic;
    for (const [periodNs, said] of [[0.025, "0.025 ns (far too fast for any chip here)"], [0.5, "0.5 ns (2 GHz)"]] as const) {
      const at = { ...project, descriptor: { ...project.descriptor, asic: { ...asic, clock: { ...asic.clock, periodNs } } } } as unknown as ProjectInfo;
      const host = await mount(<WaferSpacePanel project={at} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />);
      expect(host.textContent).toContain(`Clock: ${said}`);
    }
  });
  it("shows the target, the SRAM floorplan and every timing corner, including unrequired failures", async () => {
    vi.mocked(api.waferSpaceStatus).mockResolvedValue(base);
    const host = await mount(<WaferSpacePanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />);
    expect(host.textContent).toContain("1x1 slot · hand in by 2026-12-16");
    expect(host.textContent).toContain("150 ns (6.67 MHz)");
    expect(host.querySelectorAll(".ws-macro")).toHaveLength(1);
    expect(checkbox(host, "rst_n_PAD").checked).toBe(true);
    expect(checkbox(host, "input_PAD[0]").checked).toBe(false);
    const cells = [...host.querySelectorAll(".ws-timing td")].map((cell) => cell.textContent);
    expect(cells).toContain("-12.50 ·");   // ss setup: failing, and not required by the template
    expect(host.textContent).toContain("Not accepted: Setup timing failed");
    expect(button(host, "Saved").disabled).toBe(true);
    expect(host.querySelectorAll(".ws-pad")).toHaveLength(5);
    expect(host.querySelectorAll("rect.ws-pad-async")).toHaveLength(1);   // rst_n_PAD is declared asynchronous
    expect(host.querySelector(".ws-pinout")!.textContent).toContain("Pin-out for bring-up (5 pads)");
    expect(host.querySelector(".ws-pinout")!.textContent).toContain("Instance in the layout");
  });

  it("shows beside each input pad which signal of the design takes its value", async () => {
    vi.mocked(api.waferSpaceStatus).mockResolvedValue({ ...base, padRing: { ...base.padRing!, east: [{ cell: "bidir[0].pad", port: "bidir_PAD[0]", role: "bidir" }] }, padSignals: { rst_n_PAD: ["rst_n"], "input_PAD[0]": ["uart_rxd of u_soc", "d of u_x", "led"], "input_PAD[1]": [] }, pads: [...base.pads!, "input_PAD[1]"] });
    const host = await mount(<WaferSpacePanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />);
    const beside = (pad: string) => { const id = checkbox(host, pad).getAttribute("aria-describedby"); return id && document.getElementById(id)!.textContent; };
    // Of a pad for both ways the service says a reader or nothing: the circuit can still drive it.
    expect(["rst_n_PAD", "input_PAD[0]", "input_PAD[1]", "bidir_PAD[0]"].map(beside)).toEqual(["rst_n", "uart_rxd of u_soc, d of u_x and 1 more", "nothing reads it", null]);
    const heads = [...host.querySelectorAll(".ws-pinout th")].map((item) => item.textContent), at = heads.indexOf("Read by");
    const cell = (pad: string) => [...host.querySelectorAll(".ws-pinout tr")].find((item) => item.textContent!.includes(pad))!.children[at]!.textContent;
    expect([cell("input_PAD[0]"), cell("bidir_PAD[0]")]).toEqual(["uart_rxd of u_soc, d of u_x and 1 more", ""]);
  });
  it("keeps the cursor in the tables when a row is taken out", async () => {
    const block = { cell: "ram", gds: "ip/ram.gds", lef: "ip/ram.lef", verilog: "ip/ram.v", location: [900, 900] as [number, number], orientation: "N" as const };
    vi.mocked(api.waferSpaceStatus).mockResolvedValue({ ...base, target: { ...base.target!, srams: [{ instance: "u_a", location: [500, 500] }, { instance: "u_b", location: [1500, 500] }], blocks: [{ ...block, instance: "u_c" }] } });
    const host = await mount(<WaferSpacePanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onLocate={vi.fn()} onClose={vi.fn()} />);
    const remove = (name: string) => act(async () => { const it = host.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!; it.focus(); it.click(); }), here = () => document.activeElement!.getAttribute("aria-label") ?? document.activeElement!.textContent;
    await remove("Remove SRAM 1");
    expect([here(), host.querySelector<HTMLInputElement>('[aria-label="SRAM 1 instance"]')!.value]).toEqual(["Remove SRAM 1", "u_b"]);
    await remove("Remove SRAM 1");
    expect(here()).toBe("Add SRAM macro");
    await remove("Remove block 1");
    expect(here()).toBe("Add own block");
  });
  it("does not call a chip being built after Stop, and asks for the end of a build by itself", async () => {
    vi.useFakeTimers();
    try {
      const running = { ...base.build!, state: "running" as const, status: "running", error: null, createdAt: new Date().toISOString() };
      vi.mocked(api.waferSpaceStatus).mockResolvedValue({ ...base, build: running });
      const host = await mount(<WaferSpacePanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />);
      expect(host.textContent).toContain("This chip is being built");
      expect(button(host, "Build chip").disabled).toBe(true);
      const cell = host.querySelector<HTMLInputElement>("input[aria-label='SRAM 1 instance']")!; cell.focus();
      vi.mocked(api.waferSpaceStatus).mockResolvedValue({ ...base, build: { ...running, stopping: true } } as WaferSpaceStatus);
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(host.textContent).not.toContain("This chip is being built");
      expect(host.textContent).toContain("Build asic-1 was stopped and saves its finished steps. A new build waits until it has ended.");
      expect(button(host, "Build chip").disabled).toBe(false);
      expect(document.activeElement).toBe(cell); // the tables stay as they are
    } finally { vi.useRealTimers(); }
  });

  it("saves edited SRAMs and asynchronous inputs into the project's target", async () => {
    vi.mocked(api.waferSpaceStatus).mockResolvedValue(base);
    vi.mocked(api.saveSettings).mockResolvedValue(project);
    const beforeSave = vi.fn().mockResolvedValue(undefined);
    const onSaved = vi.fn().mockResolvedValue(undefined);
    const host = await mount(<WaferSpacePanel project={project} beforeSave={beforeSave} saveProject={api.saveSettings} onSaved={onSaved} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />);
    await act(async () => { checkbox(host, "input_PAD[0]").click(); });
    await act(async () => { button(host, "Add SRAM macro").click(); });
    expect(button(host, "Build chip").disabled).toBe(true);   // unsaved edits
    await act(async () => { button(host, "Save target settings").click(); });
    await act(async () => { await Promise.resolve(); });
    const saved = vi.mocked(api.saveSettings).mock.calls[0][1] as unknown as { target: { asyncInputs: string[]; srams: unknown[] } };
    expect(saved.target.asyncInputs).toEqual(["rst_n_PAD", "input_PAD[0]"]);   // pad order kept
    expect(saved.target.srams).toHaveLength(2);
    expect(beforeSave).toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalled();
  });

  it("offers the asynchronous inputs in groups, says when to tick, and names what is chosen", async () => {
    vi.mocked(api.waferSpaceStatus).mockResolvedValue(base);
    const host = await mount(<WaferSpacePanel project={project} beforeSave={vi.fn()} saveProject={vi.fn()} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />);
    const part = checkbox(host, "input_PAD[0]").closest("section")!;
    expect(part.textContent).toContain("Tick a pad only if your design passes it through two registers first. Then the hold check of this pad is left out.");
    expect(part.textContent).toContain("Chosen: rst_n_PAD");
    expect([...part.querySelectorAll("summary")].map((item) => item.textContent)).toEqual(["Reset (1 pad, 1 chosen)", "Inputs (1 pad, none chosen)", "Both ways (1 pad, none chosen)"]);
  });

  it("shows the target as it is in the file after a save was refused, and the next save writes nothing older over it", async () => {
    vi.mocked(api.waferSpaceStatus).mockResolvedValue(base);
    const theirs = { ...base.target!, slot: "0p5x1", asyncInputs: [] };
    const now = { ...project, descriptor: { ...project.descriptor, target: theirs } } as unknown as ProjectInfo;
    const saveProject = vi.fn();
    function Window() { // as App does it: the file changed outside, it is read again and the save is refused
      const [held, hold] = useState(project);
      saveProject.mockImplementation(async () => {
        if (saveProject.mock.calls.length > 1) return now;
        vi.mocked(api.waferSpaceStatus).mockResolvedValue({ ...base, target: theirs });
        hold(now);
        throw new Error("The file was read again");
      });
      return <WaferSpacePanel project={held} beforeSave={async () => undefined} saveProject={saveProject} onSaved={async () => undefined} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />;
    }
    const host = await mount(<Window />);
    await act(async () => { checkbox(host, "input_PAD[0]").click(); });
    await act(async () => { button(host, "Save target settings").click(); });
    await act(async () => { await Promise.resolve(); });
    expect(host.textContent).toContain("The file was read again");
    expect(checkbox(host, "rst_n_PAD").checked).toBe(false);
    expect(checkbox(host, "input_PAD[0]").checked).toBe(false);
    await act(async () => { checkbox(host, "input_PAD[0]").click(); });
    await act(async () => { button(host, "Save target settings").click(); });
    expect(saveProject).toHaveBeenLastCalledWith(now, { ...now.descriptor, target: { ...theirs, asyncInputs: ["input_PAD[0]"] } });
  });

  it("keeps what a person types while an answer of the service is still on its way", async () => {
    // After "Add the pad frame" the window asks twice: once because the project changed, once because it was saved. The last answer is slow here.
    const frame = { profile: base.profile, slot: "0p5x0p5", domain: "5v", sram: false, cob: true, asyncInputs: [] } as unknown as NonNullable<WaferSpaceStatus["target"]>;
    const answers: ((status: WaferSpaceStatus) => void)[] = [];
    vi.mocked(api.waferSpaceStatus).mockResolvedValueOnce(without).mockImplementation(() => new Promise((done) => { answers.push(done); }));
    const mine = own("chip_core", "gf180mcuD", "gf180mcu_fd_sc_mcu7t5v0"), saveProject = vi.fn(async (_project: ProjectInfo, descriptor: ProjectInfo["descriptor"]) => ({ ...mine, descriptor }) as ProjectInfo);
    function Window() {
      const [held, hold] = useState(mine);
      return <WaferSpacePanel project={held} beforeSave={async () => undefined} saveProject={saveProject} onSaved={async (next) => hold(next)} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />;
    }
    const host = await mount(<Window />), status = { ...base, target: frame, slots: [{ ...base.slots[0]!, name: "0p5x0p5" }] };
    await act(async () => { button(host, "Add the pad frame").click(); await new Promise((done) => setTimeout(done, 20)); });
    expect(answers.length).toBeGreaterThan(0);
    const cell = () => host.querySelector<HTMLInputElement>('[aria-label="Block 1 cell"]')!;
    await act(async () => { answers.at(-1)!(status); await Promise.resolve(); });
    await act(async () => { button(host, "Add own block").click(); });
    await typeText(cell(), "schmitt");
    await act(async () => { answers.forEach((answer) => answer(structuredClone(status))); await Promise.resolve(); });
    expect(cell()?.value).toBe("schmitt");
    // The same with a question that came later, for example because another part of the project was saved.
    const before = answers.length;
    await act(async () => { button(host, "Refresh")?.click(); await Promise.resolve(); });
    expect(answers.length).toBe(before); // Refresh is off while something is not saved
    // Typed on while the save runs: the newer text stays, and it counts as not saved.
    await typeText(host.querySelector<HTMLInputElement>('[aria-label="Block 1 x"]')!, "600");
    await act(async () => { button(host, "Save target settings").click(); await new Promise((done) => setTimeout(done, 20)); });
    await typeText(cell(), "schmitt2");
    const written = saveProject.mock.calls.at(-1)![1].target as unknown as NonNullable<WaferSpaceStatus["target"]>;
    expect(written.blocks![0]!.cell).toBe("schmitt");
    await act(async () => { answers.slice(before).forEach((answer) => answer({ ...status, target: structuredClone(written) })); await Promise.resolve(); });
    expect(cell().value).toBe("schmitt2");
    expect(button(host, "Save target settings")).toBeTruthy();
  });
  it("says it when a change from outside replaces what was typed", async () => {
    vi.mocked(api.waferSpaceStatus).mockResolvedValue(base);
    let hold: (next: ProjectInfo) => void = () => undefined;
    function Window() { const [held, set] = useState(project); hold = set; return <WaferSpacePanel project={held} beforeSave={vi.fn()} saveProject={vi.fn()} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />; }
    const host = await mount(<Window />), theirs = { ...base.target!, asyncInputs: [] };
    await act(async () => { checkbox(host, "input_PAD[0]").click(); });
    vi.mocked(api.waferSpaceStatus).mockResolvedValue({ ...base, target: theirs });
    await act(async () => { hold({ ...project, descriptor: { ...project.descriptor, target: theirs } } as unknown as ProjectInfo); await Promise.resolve(); });
    expect(checkbox(host, "input_PAD[0]").checked).toBe(false);
    expect(host.textContent).toContain("What you typed here and did not save is gone.");
  });

  it("takes an error away with a refresh that works, and keeps it with one that does not", async () => {
    vi.mocked(api.waferSpaceStatus).mockResolvedValueOnce(base).mockRejectedValueOnce(new Error("Cannot reach the service")).mockRejectedValueOnce(new Error("Cannot reach the service")).mockResolvedValue(base);
    const host = await mount(<WaferSpacePanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />);
    const refresh = async () => { await act(async () => { button(host, "Refresh").click(); }); await act(async () => { await Promise.resolve(); }); };
    await refresh();
    expect(host.textContent).toContain("Cannot reach the service");
    await refresh();
    expect(host.textContent).toContain("Cannot reach the service");
    await refresh();
    expect(host.textContent).not.toContain("Cannot reach the service");
  });

  it("checks the unsaved draft: a slot the SRAMs do not fit in is marked, drawn red and cannot be saved", async () => {
    const narrow = { name: "0p5x1", dieArea: [0, 0, 1936, 5122], coreArea: [442, 442, 1494, 4680], pads: { input: 4, bidir: 44, analog: 6 } };
    vi.mocked(api.waferSpaceStatus).mockResolvedValue({ ...base, slots: [...base.slots, narrow], build: { ...base.build!, state: "running", job: "asic-9" },
      target: { ...base.target!, srams: [...base.target!.srams!, { instance: "u_ram.b0_1", location: [1072, 2400], orientation: "N" }] } });
    const host = await mount(<WaferSpacePanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />);
    const select = host.querySelector<HTMLSelectElement>("select[aria-label='Slot']")!;
    expect(select.options[1].textContent).toContain("your placements do not fit");
    expect(select.options[0].textContent).not.toContain("do not fit");
    await act(async () => { select.value = "0p5x1"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(host.querySelectorAll(".ws-macro-bad")).toHaveLength(1);
    expect(host.textContent).toContain("Not saved: these changes would stop the build before it starts.");
    expect(host.textContent).toContain("SRAM u_ram.b0_1 (1072, 2400)–(1503.86, 2884.88) is outside the core area (442, 442, 1494, 4680)");
    expect(host.textContent).toContain("Build asic-9 is running on the saved settings");
    expect(button(host, "Save target settings").disabled).toBe(true);
    expect(api.saveSettings).not.toHaveBeenCalled();
  });

  it("places an own block: drawn from its LEF size, checked against the SRAMs, saved into target.blocks", async () => {
    const vref = { instance: "u_vref", cell: "vref", gds: "layout/vref.gds", lef: "layout/vref.lef", verilog: "layout/vref.v", location: [600, 700] as [number, number], orientation: "N" as const, power: ["VDD", "VSS"] as [string, string] };
    vi.mocked(api.waferSpaceStatus).mockResolvedValue({ ...base, target: { ...base.target!, blocks: [vref] }, blockSizes: { u_vref: [100, 160] } });
    vi.mocked(api.saveSettings).mockImplementation(async (_project, descriptor) => ({ ...project, descriptor }) as ProjectInfo);
    const host = await mount(<WaferSpacePanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />);
    expect(host.querySelectorAll(".ws-block")).toHaveLength(1);
    expect(host.textContent).toContain("100 × 160 µm");
    const y = host.querySelector<HTMLInputElement>("input[aria-label='Block 1 y']")!;
    const set = (input: HTMLInputElement, value: string) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); };
    await act(async () => { set(y, "2500"); });        // into the SRAM at (560, 2400)
    expect(host.textContent).toContain("SRAM u_ram.b0_0 overlaps block u_vref");
    expect(host.querySelectorAll(".ws-macro-bad")).toHaveLength(2);
    expect(button(host, "Save target settings").disabled).toBe(true);
    await act(async () => { set(y, "3000"); });
    expect(host.textContent).toContain("Unsaved changes pass the placement checks");
    await act(async () => { button(host, "Save target settings").click(); await Promise.resolve(); });
    expect((vi.mocked(api.saveSettings).mock.calls[0][1].target as unknown as { blocks: unknown[] }).blocks).toEqual([{ ...vref, location: [600, 3000] }]);
  });

  const field = (name: string) => document.querySelector<HTMLInputElement>(`input[aria-label='${name}']`)!;
  const LEF = `VERSION 5.7 ;\nMACRO vref\n  SIZE 100.000 BY 160.000 ;\n  PIN vdd\n    USE POWER ;\n  END vdd\n  PIN gnd\n    USE GROUND ;\n  END gnd\n  PIN out\n    USE SIGNAL ;\n  END out\nEND vref\nEND LIBRARY\n`;
  const ownBlock = async () => {
    vi.mocked(api.waferSpaceStatus).mockResolvedValue(base);
    vi.mocked(api.listFiles).mockResolvedValue(["vref.lef", "layout/vref.gds", "layout/two.lef", "src/vref.v", "src/chip_core.sv", "README.md"].map((path) => ({ path, kind: "file" as const })));
    vi.mocked(api.readFile).mockImplementation(async (_root, path) => path === "vref.lef" ? LEF : LEF + LEF.replaceAll("vref", "other"));
    const host = await mount(<WaferSpacePanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />);
    await act(async () => { button(host, "Add own block").click(); });
    return host;
  };
  const offered = (name: string) => [...document.getElementById(field(name).getAttribute("list")!)!.querySelectorAll("option")].map((item) => item.value);

  it("an own block has two rows, so every field has room, and its files come from lists", async () => {
    await ownBlock();
    const [first, second] = [field("Block 1 x").closest("tr")!, field("Block 1 GDS file").closest("tr")!];
    expect(second).toBe(first.nextElementSibling);
    expect(second.contains(field("Block 1 power pin"))).toBe(true);
    expect([offered("Block 1 GDS file"), offered("Block 1 LEF file"), offered("Block 1 Verilog file")]).toEqual([["layout/vref.gds"], ["layout/two.lef", "vref.lef"], ["src/chip_core.sv", "src/vref.v"]]);
    await typeText(field("Block 1 instance"), "u_ram.b0_0"); // the name of an SRAM: both rows are red
    expect([first.className, second.className]).toEqual(["tt-bad", "ws-block-more tt-bad"]);
  });

  it("the LEF that is chosen fills in the cell and the pins, and gives the size before saving", async () => {
    const host = await ownBlock();
    await typeText(field("Block 1 LEF file"), "vref.lef");
    await act(async () => { await Promise.resolve(); });
    expect([field("Block 1 cell").value, field("Block 1 power pin").value, field("Block 1 ground pin").value]).toEqual(["vref", "vdd", "gnd"]);
    expect(host.textContent).toContain("100 × 160 µm");
    expect(host.querySelectorAll(".ws-block")).toHaveLength(1);
    expect(host.textContent).toContain("Cell and pins are as in the LEF.");
  });

  it("saving and Refresh read the LEF and the list of files again", async () => {
    const block = { instance: "u_vref", cell: "vref", gds: "vref.gds", lef: "vref.lef", verilog: "src/vref.v", location: [600, 700] as [number, number], orientation: "N" as const, power: ["vdd", "gnd"] as [string, string] };
    const host = await ownBlock();
    await typeText(field("Block 1 LEF file"), "vref.lef");
    await act(async () => { await Promise.resolve(); });
    vi.mocked(api.waferSpaceStatus).mockImplementation(async () => ({ ...base, target: { ...base.target!, blocks: [block] }, blockSizes: { u_vref: [120, 90] } }));
    vi.mocked(api.saveSettings).mockResolvedValue(project);
    await act(async () => { saveButton().click(); await Promise.resolve(); });
    expect(host.textContent).toContain("120 × 90 µm");
    expect(host.textContent).toContain("vref.gds is not there. A file with this name is at layout/vref.gds.");
    vi.mocked(api.listFiles).mockResolvedValue([{ path: "vref.gds", kind: "file" }]);
    await act(async () => { button(host, "Refresh").click(); });
    expect(host.textContent).not.toContain("vref.gds is not there");
  });

  it("what was typed stays, and a LEF with two cells is not guessed at", async () => {
    await ownBlock();
    await typeText(field("Block 1 LEF file"), "layout/two.lef");
    await act(async () => { await Promise.resolve(); });
    expect([field("Block 1 cell").value, field("Block 1 power pin").value]).toEqual(["", "VDD"]);
    await typeText(field("Block 1 cell"), "mine");
    await typeText(field("Block 1 ground pin"), "agnd");
    await typeText(field("Block 1 LEF file"), "vref.lef");
    await act(async () => { await Promise.resolve(); });
    expect([field("Block 1 cell").value, field("Block 1 power pin").value, field("Block 1 ground pin").value]).toEqual(["mine", "VDD", "agnd"]);
  });

  it("a file that is not there says where one with this name is", async () => {
    const host = await ownBlock();
    await typeText(field("Block 1 LEF file"), "layout/vref.lef");
    expect(host.textContent).toContain("layout/vref.lef is not there. A file with this name is at vref.lef.");
    expect(field("Block 1 LEF file").getAttribute("aria-invalid")).toBe("true");
    await typeText(field("Block 1 GDS file"), "layout/none.gds");
    expect(host.textContent).toContain("layout/none.gds is not there.");
    await typeText(field("Block 1 GDS file"), "layout/vref.gds");
    expect(field("Block 1 GDS file").getAttribute("aria-invalid")).toBeNull();
  });

  const press = (name: string) => act(async () => { document.querySelector<HTMLButtonElement>(`button[aria-label='${name}']`)!.click(); });
  const sramAt = (instance: string, x: number, y: number) => ({ instance, location: [x, y] as [number, number], orientation: "N" as const });
  const saveButton = () => [...document.querySelectorAll("button")].find((item) => /^(Save target settings|Saved)$/.test(item.textContent!))!;

  it("saves a place that was typed with a comma, and keeps an emptied field empty", async () => {
    vi.mocked(api.waferSpaceStatus).mockResolvedValue(base);
    vi.mocked(api.saveSettings).mockResolvedValue(project);
    const host = await mount(<WaferSpacePanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />);
    await typeText(field("SRAM 1 x"), "");
    expect(field("SRAM 1 x").value).toBe("");
    expect(host.textContent).toContain("SRAM 1 x: Enter a number.");
    expect(host.textContent).not.toContain("Unsaved changes pass the placement checks");
    expect(saveButton().textContent).toBe("Save target settings");
    expect(saveButton().disabled).toBe(true);
    expect(saveButton().title).toBe("SRAM 1 x: Enter a number.");
    expect(button(host, "Build chip").disabled).toBe(true);
    await typeText(field("SRAM 1 x"), "600,5");
    await act(async () => { saveButton().click(); await Promise.resolve(); });
    expect((vi.mocked(api.saveSettings).mock.calls[0][1].target as unknown as { srams: unknown[] }).srams).toEqual([sramAt("u_ram.b0_0", 600.5, 2400)]);
  });

  it("a wrong number goes away with its row and not with another one", async () => {
    // Both macros begin at the same x, as two that were just added do.
    vi.mocked(api.waferSpaceStatus).mockResolvedValue({ ...base, target: { ...base.target!, srams: [sramAt("u_a", 560, 1000), sramAt("u_b", 560, 2400), sramAt("u_c", 560, 3000)] } });
    await mount(<WaferSpacePanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />);
    await typeText(field("SRAM 1 x"), "abc");
    await typeText(field("SRAM 3 x"), "-7");
    await typeText(field("SRAM 3 instance"), "u_c2");
    expect(field("SRAM 3 x").value).toBe("-7");
    await press("Remove SRAM 1");
    expect([field("SRAM 1 instance").value, field("SRAM 1 x").value]).toEqual(["u_b", "560"]);
    expect([field("SRAM 2 instance").value, field("SRAM 2 x").value]).toEqual(["u_c2", "-7"]);
    expect(saveButton().disabled).toBe(true);
    expect(saveButton().title).toBe("SRAM 2 x: At least 0 µm.");
    await press("Remove SRAM 2");
    expect(document.querySelector(".ws-panel .ui-field-error")).toBeNull();
    expect(saveButton().disabled).toBe(false);
  });

  it("drops a wrong text when the target is read again, also when the place in the file is the same", async () => {
    vi.mocked(api.waferSpaceStatus).mockResolvedValue(base);
    const panel = (now: ProjectInfo) => <WaferSpacePanel project={now} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />;
    await mount(panel(project));
    await typeText(field("SRAM 1 x"), "abc"); // straight away: the form never had another number
    expect(saveButton().disabled).toBe(true);
    const theirs = { ...base.target!, domain: "3v3" };
    vi.mocked(api.waferSpaceStatus).mockResolvedValue({ ...base, target: theirs });
    await act(async () => { root!.render(panel({ ...project, descriptor: { ...project.descriptor, target: theirs } } as unknown as ProjectInfo)); await Promise.resolve(); });
    expect(field("SRAM 1 x").value).toBe(String(theirs.srams![0].location[0]));
    expect(document.querySelector(".ws-panel .ui-field-error")).toBeNull();
    expect(saveButton().textContent).toBe("Saved");
  });

  it("says a wrong place of an own block under its own table", async () => {
    const vref = { instance: "u_vref", cell: "vref", gds: "layout/vref.gds", lef: "layout/vref.lef", verilog: "layout/vref.v", location: [600, 700] as [number, number], orientation: "N" as const, power: ["VDD", "VSS"] as [string, string] };
    vi.mocked(api.waferSpaceStatus).mockResolvedValue({ ...base, target: { ...base.target!, blocks: [vref] }, blockSizes: { u_vref: [100, 160] } });
    await mount(<WaferSpacePanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />);
    await typeText(field("Block 1 y"), "1,000");
    const section = field("Block 1 y").closest("section")!;
    expect(section.querySelector(".ui-problem")!.textContent).toBe("Block 1 y: \"1,000\" can mean 1 or 1000. Write it with a decimal point, or without the comma.");
    expect(field("SRAM 1 x").closest("section")!.querySelector(".ui-problem")!.textContent).toBe("");
    expect(field("Block 1 y").getAttribute("aria-invalid")).toBe("true");
    expect(saveButton().disabled).toBe(true);
  });

  it("adds an empty own-block row, and not while the template's example SRAMs are kept", async () => {
    vi.mocked(api.waferSpaceStatus).mockResolvedValue({ ...base, target: { ...base.target!, srams: [] } });
    const host = await mount(<WaferSpacePanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />);
    await act(async () => { button(host, "Add own block").click(); });
    expect(host.querySelector<HTMLInputElement>("input[aria-label='Block 1 instance']")!.value).toBe("u_block0");
    expect(host.textContent).toContain("size: save to read the LEF");
    await act(async () => { checkbox(host, "Keep the template's two example SRAM macros (sram_0, sram_1)").click(); });
    expect(button(host, "Add own block").disabled).toBe(true);
  });

  it("says what an accepted chip missed in the cases that are only analysed", async () => {
    vi.mocked(api.waferSpaceStatus).mockResolvedValue({ ...base, build: { state: "accepted", job: "asic-2", accepted: true, missed: "setup 2.9 ns too late, slew over the limit at 94 pins", timing: { setup: {}, hold: {} } } });
    const host = await mount(<WaferSpacePanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />);
    expect(host.textContent).toContain("Build completed. Enforced checks passed; the official precheck has not passed.");
    expect(host.textContent).toContain("Missed in cases that are only analysed: setup 2.9 ns too late, slew over the limit at 94 pins.");
    expect(host.textContent).not.toContain("Accepted;");
  });

  it("offers the GDS only after the official precheck passed", async () => {
    vi.mocked(api.waferSpaceStatus).mockResolvedValue({ ...base, build: { state: "ready", job: "asic-2", accepted: true,
      precheck: { id: "ws_precheck", label: "wafer.space official precheck", status: "passed", detail: "All checks clear" },
      gds: ".wafersmith/runs/asic-2/design/runs/asic-2/final/gds/chip_top.gds", timing: { setup: {}, hold: {} } } });
    const host = await mount(<WaferSpacePanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />);
    expect(host.textContent).toContain("Official precheck: passed");
    expect(host.textContent).toContain("Submit the chip file through wafer.space's site.");
    expect(host.querySelector(".file-location code")!.textContent!.replaceAll("\\", "/")).toContain(".wafersmith/runs/asic-2/design/runs/asic-2/final/gds/chip_top.gds"); // the full path, ready to copy
    expect(button(host, "Copy path")).toBeTruthy();
    expect(host.textContent).not.toContain("closed on");
  });

  const headings = () => [...document.querySelectorAll(".ws-panel .tt-section > strong:first-child")].map((item) => item.textContent!.replace(/ \(.*/, ""));
  it("a finished chip stands before the settings, and without a build the settings come first", async () => {
    const show = async (build: WaferSpaceStatus["build"]) => {
      vi.mocked(api.waferSpaceStatus).mockResolvedValue({ ...base, build });
      await mount(<WaferSpacePanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />);
      const found = headings(); await act(async () => root!.unmount()); root = null;
      return found;
    };
    const settings = ["Pinned upstream", "Chip", "Floorplan and pads", "SRAM macros", "Own blocks", "Asynchronous inputs"], result = ["Latest build", "Submit and bring up"];
    expect((await show({ ...base.build!, state: "ready" })).filter(Boolean)).toEqual([...result, ...settings]);
    expect((await show(base.build)).filter(Boolean)).toEqual([...result, ...settings]);
    expect((await show({ state: "none", detail: "No build yet." })).filter(Boolean)).toEqual([...settings, ...result]);
    expect((await show(undefined)).filter(Boolean)).toEqual([...settings, ...result]);
  });
  it("offers the repair for slow wires before the first build, above the button that starts it, and writes only this setting", async () => {
    const mine = { ...project, descriptor: { ...project.descriptor, asic: { ...project.descriptor.asic, overrides: { DRT_OPT_ITERS: 32 } }, target: base.target } } as unknown as ProjectInfo;
    const first: WaferSpaceStatus = { ...base, build: { state: "none" } as never, repairOffer: { setting: "RUN_POST_GRT_DESIGN_REPAIR", said: "One small chip was built in this frame both ways." } };
    vi.mocked(api.waferSpaceStatus).mockResolvedValue(first);
    vi.mocked(api.saveSettings).mockImplementation(async (_project, descriptor) => ({ ...mine, descriptor }) as ProjectInfo);
    const panel = () => <WaferSpacePanel project={mine} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />;
    const host = await mount(panel()), offer = "Switch it on for this project";
    expect(host.textContent).toContain("One small chip was built in this frame both ways.");
    expect(button(host, offer).compareDocumentPosition(button(host, "Build chip")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(vi.mocked(api.saveSettings)).not.toHaveBeenCalled();
    // What is typed here and not saved yet is saved first: the offer never writes it, and never drops it.
    await act(async () => { checkbox(host, "bidir_PAD[0]").click(); });
    expect(button(host, offer).disabled).toBe(true);
    await act(async () => { checkbox(host, "bidir_PAD[0]").click(); });
    vi.mocked(api.waferSpaceStatus).mockResolvedValue({ ...first, repairOffer: null });
    await act(async () => { button(host, offer).click(); await Promise.resolve(); });
    expect(vi.mocked(api.saveSettings).mock.calls.map(call => call[1])).toEqual([{ ...mine.descriptor, asic: { ...mine.descriptor.asic, overrides: { DRT_OPT_ITERS: 32, RUN_POST_GRT_DESIGN_REPAIR: true } }, target: base.target }]);
    expect(button(host, offer)).toBeUndefined();
    expect(host.textContent).toContain("The repair for slow wires is on for this project.");
    // After a build its findings say what to do.
    await act(async () => root!.unmount()); document.body.innerHTML = "";
    vi.mocked(api.waferSpaceStatus).mockResolvedValue({ ...first, build: base.build });
    expect(button(await mount(panel()), offer)).toBeUndefined();
  });
  it("a closed round does not say Submit: it says to keep the file, and when the round closed", async () => {
    const gds = ".wafersmith/runs/asic-2/design/runs/asic-2/final/gds/chip_top.gds";
    vi.mocked(api.waferSpaceStatus).mockResolvedValue({ ...base, closed: true, build: { state: "ready", job: "asic-2", accepted: true, gds, timing: { setup: {}, hold: {} } } } as WaferSpaceStatus);
    const host = await mount(<WaferSpacePanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />);
    expect(host.textContent).toContain("closed on 2026-12-16");
    expect(host.textContent).toContain(`This round closed on 2026-12-16. Keep the chip file and look for the next round on wafer.space.`);
    expect(host.querySelector(".file-location code")!.textContent!.replaceAll("\\", "/")).toContain(gds);
    expect(host.textContent).not.toContain("Submit the chip file");
    expect(host.querySelector<HTMLAnchorElement>("a[href='https://wafer.space/']")!.textContent).toBe("wafer.space");
  });

  it("does not know the size of a block with a name that JavaScript has too", async () => {
    const block = { instance: "constructor", cell: "vref", gds: "layout/vref.gds", lef: "layout/vref.lef", verilog: "layout/vref.v", location: [600, 700] as [number, number], orientation: "N" as const, power: ["VDD", "VSS"] as [string, string] };
    vi.mocked(api.waferSpaceStatus).mockResolvedValue({ ...base, target: { ...base.target!, blocks: [block] }, blockSizes: {} });
    const host = await mount(<WaferSpacePanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />);
    expect(host.textContent).toContain("size: save to read the LEF");
    expect(host.querySelectorAll(".ws-block")).toHaveLength(0);
    // A new name keeps the size of the saved block: here none.
    const input = host.querySelector<HTMLInputElement>("input[aria-label='Block 1 instance']")!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "u_vref"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(host.textContent).toContain("size: save to read the LEF");
  });

  it("draws a block with such a name once its size is known", async () => {
    vi.mocked(api.waferSpaceStatus).mockResolvedValue({ ...base, target: { ...base.target!, blocks: [{ instance: "constructor", cell: "vref", gds: "layout/vref.gds", lef: "layout/vref.lef", verilog: "layout/vref.v", location: [600, 700] }] }, blockSizes: { constructor: [100, 160] } as unknown as Record<string, [number, number]> });
    const host = await mount(<WaferSpacePanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={vi.fn()} onClose={vi.fn()} />);
    expect(host.textContent).toContain("100 × 160 µm");
    expect(host.querySelectorAll(".ws-block")).toHaveLength(1);
  });

  it("rotates E/W macros and knows which corners the template requires", () => {
    expect(sramOutline({ instance: "a", location: [0, 0], orientation: "E" }, [431.86, 484.88])).toEqual([0, 0, 484.88, 431.86]);
    expect(blockOutline({ instance: "b", cell: "c", gds: "", lef: "", verilog: "", location: [10, 20], orientation: "FW" }, [100, 160])).toEqual([10, 20, 170, 120]);
    // A block whose size is not known yet (LEF not saved) is left to the daemon's check.
    expect(placementProblems([], [1, 1], [0, 0, 50, 50], [{ instance: "b", cell: "c", gds: "", lef: "", verilog: "", location: [40, 40] }], {}).messages).toEqual([]);
    expect(placementProblems([], [1, 1], [0, 0, 50, 50], [{ instance: "b", cell: "c", gds: "", lef: "", verilog: "", location: [40, 40] }], { b: [20, 20] }).messages)
      .toEqual(["Block b (40, 40)–(60, 60) is outside the core area (0, 0, 50, 50)"]);
    expect(requiredCorner("setup", "nom_ss_125C_4v50")).toBe(false);
    expect(requiredCorner("setup", "max_tt_025C_5v00")).toBe(true);
    expect(requiredCorner("hold", "nom_ss_125C_4v50")).toBe(true);
    const [x, y] = padBox("north", 0, 3, 4000, 5000);
    expect(x).toBeLessThan(2000); expect(y).toBeGreaterThan(4000);           // north: left to right, at the top
    const [wx, wy] = padBox("west", 2, 3, 4000, 5000);
    expect(wx).toBe(0); expect(wy).toBeGreaterThan(3000);                    // west: bottom to top
  });
  it("while the chip is being built it offers to watch, and not to build it a second time", async () => {
    const onInspect = vi.fn(), createdAt = new Date(Date.now() - 20.5 * 60_000).toISOString();
    vi.mocked(api.waferSpaceStatus).mockResolvedValue({ ...base, build: { ...base.build!, state: "stale", status: "running", stale: "a source changed", job: "asic-9", createdAt } });
    const host = await mount(<WaferSpacePanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onInspect={onInspect} onClose={vi.fn()} />);
    expect(button(host, "Build chip").disabled).toBe(true);
    expect(host.textContent).toContain("This chip is being built, 20 min so far.");
    await act(async () => button(host, "Watch build").click());
    expect(onInspect).toHaveBeenCalledWith("asic-9");
  });
});
