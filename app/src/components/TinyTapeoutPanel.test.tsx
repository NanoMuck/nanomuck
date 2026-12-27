// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { ProjectInfo, TinyTapeoutStatus } from "../types";
import { typeText } from "../ui/testing";
import { TinyTapeoutPanel } from "./TinyTapeoutPanel";

vi.mock("../api/client", () => ({ api: { tinyTapeoutStatus: vi.fn(), tinyTapeoutExport: vi.fn(), tinyTapeoutRepoChecks: vi.fn(), saveSettings: vi.fn() } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const project = { root: "/p", descriptorPath: "/p/t.sbproj", descriptor: { name: "Tile" } } as unknown as ProjectInfo;
const base: TinyTapeoutStatus = {
  profile: "tinytapeout-sky130-ttsky26d", shuttle: "ttsky26d", ready: false,
  target: { profile: "tinytapeout-sky130-ttsky26d", tiles: "1x1", info: { title: "Counter", author: "" } },
  assets: { template: { repository: "https://github.com/TinyTapeout/ttsky-verilog-template", commit: "68c3fd3f3ec6", license: "Apache-2.0" } },
  infoErrors: ["Author is empty"], build: { accepted: false, reason: "No Tiny Tapeout build exists yet. Run Build ASIC first." },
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

describe("Tiny Tapeout panel", () => {
  it("blocks export until details and a fresh accepted build exist", async () => {
    vi.mocked(api.tinyTapeoutStatus).mockResolvedValue(base);
    const host = await mount(<TinyTapeoutPanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onClose={vi.fn()} />);
    expect(host.textContent).toContain("ttsky-verilog-template@68c3fd3");
    expect(host.textContent).toContain("Still to fill in: Author, One-line description");
    expect(host.textContent).toContain("No Tiny Tapeout build exists yet");
    expect(button(host, "Export repository").getAttribute("aria-disabled")).toBe("true");
    await act(async () => { button(host, "Export repository").click(); });
    expect(api.tinyTapeoutExport).not.toHaveBeenCalled();
  });

  it("names the LibreLane and the process of an IHP tile, not SKY130's", async () => {
    vi.mocked(api.tinyTapeoutStatus).mockResolvedValue({ ...base, profile: "tinytapeout-ihp-ttihp27a", shuttle: "ttihp27a", process: "IHP SG13CMOS5L", deadline: "2027-03-08", fab: "IHP SG13CMOS5L 130 nm", librelane: "3.1.0rc1", flowConfig: { RT_MAX_LAYER: "Metal4" } });
    const host = await mount(<TinyTapeoutPanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onClose={vi.fn()} />);
    expect(host.textContent).toContain("IHP SG13CMOS5L · ttihp27a · hand in by 2027-03-08");
    expect(host.textContent).toContain("top metal Metal4, with LibreLane 3.1.0rc1");
    expect(host.textContent).not.toContain("3.0.14");
    expect(host.textContent).not.toContain("SKY130");
  });

  it("exports when ready and lists the next steps", async () => {
    vi.mocked(api.tinyTapeoutStatus).mockResolvedValue({ ...base, ready: true, infoErrors: [], build: { accepted: true, job: "asic-1", fresh: true } });
    vi.mocked(api.tinyTapeoutExport).mockResolvedValue({ path: ".wafersmith/submissions/ttsky26d-1", zip: ".wafersmith/submissions/ttsky26d-1.zip", build: "asic-1", files: {}, next: ["Push the folder to a public GitHub repository"] });
    const host = await mount(<TinyTapeoutPanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onClose={vi.fn()} />);
    expect(host.textContent).toContain("Build asic-1 is accepted");
    await act(async () => { button(host, "Export repository").click(); });
    await act(async () => { await Promise.resolve(); });
    expect(api.tinyTapeoutExport).toHaveBeenCalledWith("/p/t.sbproj");
    expect(host.textContent).toContain("Push the folder to a public GitHub repository");
    expect([...host.querySelectorAll(".tt-result .file-location code")].map(item => item.textContent!.replaceAll("\\", "/"))).toEqual(["/p/.wafersmith/submissions/ttsky26d-1", "/p/.wafersmith/submissions/ttsky26d-1.zip"]);
  });
});

describe("the button that was pressed", () => {
  const ready: TinyTapeoutStatus = { ...base, ready: true, infoErrors: [], build: { accepted: true, job: "asic-1", fresh: true } };
  it("is the only one that says Running: not the checks while the details are saved", async () => {
    vi.mocked(api.tinyTapeoutStatus).mockResolvedValue(ready);
    vi.mocked(api.tinyTapeoutRepoChecks).mockReturnValue(new Promise(() => undefined));
    let saved: (next: ProjectInfo) => void = () => undefined;
    const save = vi.fn(() => new Promise<ProjectInfo>(resolve => { saved = resolve; }));
    const host = await mount(<TinyTapeoutPanel project={project} beforeSave={vi.fn()} saveProject={save} onSaved={vi.fn()} onBuild={vi.fn()} onClose={vi.fn()} />);
    const title = [...host.querySelectorAll<HTMLInputElement>(".tt-section input")].find(input => input.value === "Counter")!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(title, "Counter 2"); title.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => { button(host, "Save details").click(); });
    expect(save).toHaveBeenCalledTimes(1);
    expect(button(host, "Run repository checks").disabled).toBe(true); // it waits, and does not say that it runs
    expect(host.textContent).not.toContain("Running…");
    await act(async () => { saved(project); });
    await act(async () => { button(host, "Run repository checks").click(); });
    expect(button(host, "Running…").disabled).toBe(true);
  });
});

describe("building with unsaved tile details (ux-7)", () => {
  it("is not offered until they are saved, and says why", async () => {
    vi.mocked(api.tinyTapeoutStatus).mockResolvedValue(base);
    const onBuild = vi.fn();
    const host = await mount(<TinyTapeoutPanel project={project} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={onBuild} onClose={vi.fn()} />);
    expect(button(host, "Build tile").disabled).toBe(false);
    const title = [...host.querySelectorAll<HTMLInputElement>(".tt-section input")].find(input => input.value === "Counter")!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(title, "Counter 2"); title.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(button(host, "Build tile").disabled).toBe(true);
    expect(host.textContent).toContain("Save the details first: the build uses the saved ones.");
    await act(async () => { button(host, "Build tile").click(); });
    expect(onBuild).not.toHaveBeenCalled();
  });
});

describe("an own project becomes a tile", () => {
  const rounds = [
    { profile: "tinytapeout-sky130-ttsky26d", shuttle: "ttsky26d", process: "SKY130", deadline: "2000-11-30", pdk: "sky130A", scl: "sky130_fd_sc_hd", tiles: ["1x1", "1x2"] },
    { profile: "tinytapeout-ihp-ttihp27a", shuttle: "ttihp27a", process: "IHP SG13CMOS5L", deadline: "2999-03-08", pdk: "ihp-sg13cmos5l", scl: "sg13cmos5l_stdcell", tiles: ["1x1", "1x2", "8x4"] },
  ];
  const none: TinyTapeoutStatus = { profile: "tinytapeout-ihp-ttihp27a", shuttle: "ttihp27a", process: "IHP SG13CMOS5L", ready: false, target: null };
  const design = { top: "tt_um_counter", sources: ["src/tt_um_counter.v"], testbenches: [] };
  const sky = { flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clock", periodNs: 40 }, dieArea: [0, 0, 150, 150] };
  type Props = Parameters<typeof TinyTapeoutPanel>[0];
  const open = async (descriptor: object, more: Partial<Props> = {}, status: object = {}) => {
    vi.mocked(api.tinyTapeoutStatus).mockResolvedValue({ ...none, profiles: rounds, ...status } as TinyTapeoutStatus);
    const save = vi.fn(async (_: ProjectInfo, next: ProjectInfo["descriptor"]) => ({ ...project, descriptor: next }));
    const host = await mount(<TinyTapeoutPanel project={{ ...project, descriptor: { name: "Counter", ...descriptor } } as ProjectInfo} beforeSave={vi.fn()} saveProject={save} onSaved={vi.fn()} onBuild={vi.fn()} onClose={vi.fn()} {...more} />);
    return { host, save, written: () => save.mock.calls[0]![1] as unknown as { target: Record<string, unknown>; asic: Record<string, unknown> } };
  };
  const field = (host: HTMLElement, name: string) => [...host.querySelectorAll("label")].find(label => label.firstChild!.textContent === name)!.querySelector<HTMLInputElement & HTMLSelectElement>("input, select")!;
  const choose = (select: HTMLSelectElement, value: string) => act(async () => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });
  const make = (host: HTMLElement) => act(async () => { button(host, "Make this a Tiny Tapeout tile").click(); });

  it("a counter project becomes a tile with one save", async () => {
    const { host, save, written } = await open({ design });
    expect([...field(host, "Round").options].map(option => option.textContent)).toEqual(["IHP SG13CMOS5L \u00b7 ttihp27a \u00b7 hand in by 2999-03-08", "SKY130 \u00b7 ttsky26d \u00b7 closed on 2000-11-30"]);
    expect([...field(host, "Tile size").options].map(option => option.value)).toEqual(["1x1", "1x2", "8x4"]);
    expect(field(host, "Title").value).toBe("Counter");
    await choose(field(host, "Tile size"), "1x2");
    await typeText(field(host, "Author"), "Ada");
    await typeText(field(host, "Clock (MHz)"), "40 ns");
    expect(host.querySelector(".ui-field-said")!.textContent).toBe("40 ns = 25 MHz");
    await typeText(field(host, "Clock (MHz)"), "12,5");
    await make(host);
    expect(save).toHaveBeenCalledTimes(1);
    expect(written().target).toEqual({ profile: "tinytapeout-ihp-ttihp27a", tiles: "1x2", info: { title: "Counter", author: "Ada", clockHz: 12_500_000 } });
    expect(written().asic).toEqual({ flow: "librelane", pdk: "ihp-sg13cmos5l", scl: "sg13cmos5l_stdcell", clock: { port: "clk", periodNs: 80 } });
  });

  it("asks before it changes the process, and keeps the other settings of the build", async () => {
    const { host, save, written } = await open({ design, asic: { ...sky, tuning: { FP_CORE_UTIL: 40 } } });
    // The round of the project's own process is closed, so the open one is offered.
    expect(field(host, "Round").value).toBe("tinytapeout-ihp-ttihp27a");
    expect(field(host, "Clock (MHz)").value).toBe("25");
    await make(host);
    expect(save).not.toHaveBeenCalled();
    const question = host.querySelector('[role="alertdialog"]')!;
    expect(question.textContent).toContain("This round needs IHP SG13CMOS5L with sg13cmos5l_stdcell. The project is set to sky130A with sky130_fd_sc_hd. Change it?");
    await act(async () => { button(host, "Keep sky130A").click(); });
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(save).not.toHaveBeenCalled();
    await make(host);
    await act(async () => { button(host, "Change the process").click(); });
    expect(written().asic).toEqual({ flow: "librelane", pdk: "ihp-sg13cmos5l", scl: "sg13cmos5l_stdcell", clock: { port: "clk", periodNs: 40 }, tuning: { FP_CORE_UTIL: 40 } });
  });

  it("does not ask when the project has the process of the round already", async () => {
    const { host, save } = await open({ design, asic: { ...sky, pdk: "ihp-sg13cmos5l", scl: "sg13cmos5l_stdcell" } });
    await make(host);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("says first what the project lacks, with the way there", async () => {
    const onOpenSettings = vi.fn();
    const { host, save } = await open({ design: { ...design, top: "counter", sources: [] } }, { onOpenSettings });
    expect(host.textContent).toContain("First, in Project settings:");
    expect(host.textContent).toContain("Verilog sources: the project has none yet.");
    expect(host.textContent).toContain("Top module: its name must begin with tt_um_. Now: counter.");
    expect(button(host, "Make this a Tiny Tapeout tile").disabled).toBe(true);
    await make(host);
    expect(save).not.toHaveBeenCalled();
    await act(async () => { button(host, "Open Project settings").click(); });
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("a second target is refused", async () => {
    const onOpenWaferSpace = vi.fn();
    const { host } = await open({ design, asic: sky, target: { profile: "wafer-space-gf180-run3" } }, { onOpenWaferSpace });
    expect(host.textContent).toContain("This project already builds for wafer.space. A project has one target.");
    expect(button(host, "Make this a Tiny Tapeout tile")).toBeUndefined();
    await act(async () => { button(host, "Open wafer.space").click(); });
    expect(onOpenWaferSpace).toHaveBeenCalledTimes(1);
  });

  it("a wrong clock is not saved as another one", async () => {
    const { host, save } = await open({ design });
    await typeText(field(host, "Clock (MHz)"), "0");
    expect(button(host, "Make this a Tiny Tapeout tile").disabled).toBe(true);
    await make(host);
    expect(save).not.toHaveBeenCalled();
  });

  const target = { profile: "tinytapeout-ihp-ttihp27a", tiles: "1x1", info: { title: "Counter", author: "", clockHz: 10_000_000, pinout: { "ui[0]": "enable", "uo[7]": "carry" } } };
  const tile = { target, tiles: ["1x1", "1x2"], infoErrors: ["Author is empty", "One-line description is empty"], build: { accepted: false, reason: "No Tiny Tapeout build exists yet." } };

  it("the 24 pins, the tile size and the clock are saved", async () => {
    const { host, written } = await open({ design, asic: sky, target }, {}, tile);
    const uses = [...host.querySelectorAll<HTMLInputElement>('input[aria-label^="Use of "]')];
    expect(uses.map(input => input.getAttribute("aria-label"))).toEqual(["ui", "uo", "uio"].flatMap(name => [0, 1, 2, 3, 4, 5, 6, 7].map(bit => `Use of ${name}[${bit}]`)));
    expect(uses[0]!.value).toBe("enable");
    expect(button(host, "Save details").disabled).toBe(true);
    await typeText(uses[0]!, "");
    await typeText(uses[23]!, "ready");
    await choose(field(host, "Tile size"), "1x2");
    expect(field(host, "Clock (MHz)").value).toBe("10");
    await typeText(field(host, "Clock (MHz)"), "0");
    await act(async () => { button(host, "Save details").click(); });
    expect(written().target).toEqual({ ...target, tiles: "1x2", info: { title: "Counter", author: "", clockHz: 0, pinout: { "uo[7]": "carry", "uio[7]": "ready" } } });
    expect(written().asic).toEqual(sky);
  });

  it("a text that is saved adds nothing that the build counts", async () => {
    const { tiles: _, ...unnamed } = target;
    const { host, written } = await open({ design, asic: sky, target: unnamed }, {}, { ...tile, target: unnamed });
    await typeText(field(host, "Author"), "Ada");
    await act(async () => { button(host, "Save details").click(); });
    expect(written().target).toEqual({ ...unnamed, info: { ...target.info, author: "Ada" } });
  });

  it("nothing is red before Export; then the first empty field has the focus", async () => {
    const { host } = await open({ design, asic: sky, target }, {}, tile);
    expect(host.textContent).toContain("Still to fill in: Author, One-line description");
    expect(host.querySelector(".tt-section .tt-bad")).toBeNull();
    expect(host.textContent).toContain("Fill in Author and One-line description first.");
    await act(async () => { button(host, "Export repository").click(); });
    expect(api.tinyTapeoutExport).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field(host, "Author"));
    expect(field(host, "Author").getAttribute("aria-invalid")).toBe("true");
    expect(field(host, "Title").getAttribute("aria-invalid")).toBeNull();
    expect(host.querySelectorAll(".tt-section .tt-bad").length).toBeGreaterThan(0);
  });

  it("a wrong process is red at once, and is said once", async () => {
    const said = "The settings of the chip build are missing. Add them in Project settings under Digital ASIC build";
    const { host } = await open({ design, target }, {}, { ...tile, infoErrors: [said, said] });
    expect([...host.querySelectorAll(".tt-section .tt-bad li")].map(item => item.textContent)).toEqual([said]);
  });

  /** The window with its project file: a save writes the file, and each answer about the target says what stands in it. */
  const withFile = async () => {
    type File = ProjectInfo["descriptor"] & { target?: { tiles: string; info: Record<string, unknown> } };
    let file = { name: "Counter", design } as unknown as File;
    const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    root = createRoot(mountPoint);
    vi.mocked(api.tinyTapeoutStatus).mockImplementation(async () => ({ ...none, profiles: rounds, tiles: ["1x1", "1x2"], target: file.target ?? null, infoErrors: [], build: { accepted: false, reason: "No build." } }) as unknown as TinyTapeoutStatus);
    const now = () => ({ ...project, descriptor: file }) as ProjectInfo;
    const save = vi.fn(async (_: ProjectInfo, next: ProjectInfo["descriptor"]) => { file = next as File; return now(); });
    const show = () => root!.render(<TinyTapeoutPanel project={now()} beforeSave={async () => undefined} saveProject={save} onSaved={async () => { show(); }} onBuild={vi.fn()} onClose={vi.fn()} />);
    await act(async () => { show(); });
    const host = document.body;
    return {
      host, save, target: () => file.target,
      /** Another program writes the project file, and the window reads it. */
      outside: (tiles: string, info: Record<string, unknown>) => act(async () => { file = { ...file, target: { ...file.target!, tiles, info: { ...file.target!.info, ...info } } } as File; show(); }),
      shown: () => ["Title", "Author", "One-line description", "Tile size", "Clock (MHz)"].map(name => field(host, name).value),
      press: (name: string) => act(async () => { button(host, name).click(); }),
    };
  };

  it("a tile that was just made shows what was written, and there is nothing to save", async () => {
    const { host, target, shown, press } = await withFile();
    await choose(field(host, "Tile size"), "1x2");
    await typeText(field(host, "Author"), "Ada");
    await press("Make this a Tiny Tapeout tile");
    expect(target()).toEqual({ profile: "tinytapeout-ihp-ttihp27a", tiles: "1x2", info: { title: "Counter", author: "Ada", clockHz: 50_000_000 } });
    expect(shown()).toEqual(["Counter", "Ada", "", "1x2", "50"]);
    expect(button(host, "Save details").disabled).toBe(true);
    expect(host.textContent).toContain("Still to fill in: One-line description");
  });

  it("from a new tile to the next save: only what was typed and not saved differs from the file", async () => {
    const { host, target, outside, shown, press } = await withFile();
    await typeText(field(host, "Author"), "Ada");
    await press("Make this a Tiny Tapeout tile");
    await typeText(field(host, "One-line description"), "It counts");
    await press("Save details");
    expect(target()).toEqual({ profile: "tinytapeout-ihp-ttihp27a", info: { title: "Counter", author: "Ada", description: "It counts", clockHz: 50_000_000 }, tiles: "1x1" });
    expect(button(host, "Save details").disabled).toBe(true);
    await typeText(field(host, "Author"), "Grace");
    await outside("1x2", { title: "A title from Git", description: "It counts up" });
    expect(shown()).toEqual(["A title from Git", "Grace", "It counts up", "1x2", "50"]);
    await press("Save details");
    expect(target()).toEqual({ profile: "tinytapeout-ihp-ttihp27a", info: { title: "A title from Git", author: "Grace", description: "It counts up", clockHz: 50_000_000 }, tiles: "1x2" });
    await outside("1x1", { author: "Linus" });
    expect(shown()).toEqual(["A title from Git", "Linus", "It counts up", "1x1", "50"]);
  });

  it("while a tile is written nobody can type into a form that goes away; after a failure the text is still there", async () => {
    const { host, save, press } = await withFile();
    let fail: (reason: Error) => void = () => undefined;
    save.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    await typeText(field(host, "Author"), "Ada");
    await press("Make this a Tiny Tapeout tile");
    for (const name of ["Round", "Tile size", "Clock (MHz)", "Title", "Author"]) expect(field(host, name).matches(":disabled"), name).toBe(true);
    await act(async () => { fail(new Error("The disk is full.")); });
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("The disk is full.");
    expect([field(host, "Author").value, field(host, "Author").matches(":disabled")]).toEqual(["Ada", false]);
    await press("Make this a Tiny Tapeout tile");
    expect(field(host, "Author").value).toBe("Ada");
    expect(button(host, "Make this a Tiny Tapeout tile")).toBeUndefined();
  });
});

describe("somebody types while the form is read again", () => {
  const target = { profile: "tinytapeout-ihp-ttihp27a", tiles: "1x1", info: { title: "Counter", author: "", pinout: { "ui[0]": "enable" } } };
  type Target = Partial<Omit<typeof target, "info">> & { info?: Record<string, unknown> };
  const answer = (more: Target = {}) => ({ ...base, tiles: ["1x1", "1x2"], target: { ...target, ...more, info: { ...target.info, ...more.info } } }) as unknown as TinyTapeoutStatus;
  const field = (host: HTMLElement, name: string) => [...host.querySelectorAll("label")].find(label => label.firstChild!.textContent === name)!.querySelector<HTMLInputElement & HTMLSelectElement>("input, select")!;
  const pin = (host: HTMLElement, name: string) => host.querySelector<HTMLInputElement>(`[aria-label="Use of ${name}"]`)!;
  /** The window as the app has it: a save gives the panel the project that was written. Every reading of the target waits until the test answers it. */
  const open = async () => {
    const reads: ((next: TinyTapeoutStatus) => Promise<void>)[] = [];
    vi.mocked(api.tinyTapeoutStatus).mockImplementation(() => new Promise(resolve => { reads.push(next => act(async () => { resolve(next); })); }));
    const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    root = createRoot(mountPoint);
    const show = (shown: ProjectInfo) => root!.render(<TinyTapeoutPanel project={shown} beforeSave={async () => undefined} saveProject={async (_, descriptor) => ({ ...project, descriptor })} onSaved={async next => { show(next); }} onBuild={vi.fn()} onClose={vi.fn()} />);
    const project1 = { ...project, descriptor: { name: "Tile", target } } as unknown as ProjectInfo;
    await act(async () => { show(project1); });
    await reads[0]!(answer());
    /** Another program wrote the project file, and the app read it. */
    const outside = (next: Target) => act(async () => { show({ ...project, descriptor: { name: "Tile", target: { ...target, ...next } } } as unknown as ProjectInfo); });
    return { host: document.body, reads, outside };
  };

  it("after a save the text stays as typed, and the next save writes it", async () => {
    const { host, reads } = await open();
    await typeText(field(host, "Author"), "Ada");
    await act(async () => { button(host, "Save details").click(); });
    expect(reads.length).toBeGreaterThan(1); // the form asks once more
    await typeText(field(host, "Author"), "Grace");
    await typeText(pin(host, "ui[1]"), "reset");
    for (const read of reads.slice(1)) await read(answer({ info: { author: "Ada" } }));
    expect(field(host, "Author").value).toBe("Grace");
    expect(pin(host, "ui[1]").value).toBe("reset");
    expect(button(host, "Save details").disabled).toBe(false);
  });

  it("a field that nobody typed in takes what another program wrote, each pin for itself", async () => {
    const { host, reads, outside } = await open();
    await typeText(field(host, "Author"), "Ada");
    await typeText(pin(host, "ui[1]"), "reset");
    const written = { tiles: "1x2", info: { title: "A title from Git", author: "", pinout: { "ui[0]": "run", "uo[7]": "carry" } } };
    await outside(written);
    await reads[1]!(answer(written));
    expect([field(host, "Title").value, field(host, "Author").value, field(host, "Tile size").value]).toEqual(["A title from Git", "Ada", "1x2"]);
    expect([0, 1].map(bit => pin(host, `ui[${bit}]`).value)).toEqual(["run", "reset"]);
    expect(pin(host, "uo[7]").value).toBe("carry");
  });

  it("an answer that comes late does not bring the older text back", async () => {
    const { host, reads, outside } = await open();
    await outside({ info: { title: "First" } });
    await outside({ info: { title: "Second" } });
    await reads[2]!(answer({ info: { title: "Second" } }));
    await reads[1]!(answer({ info: { title: "First" } }));
    expect(field(host, "Title").value).toBe("Second");
    expect(button(host, "Save details").disabled).toBe(true);
  });
});
