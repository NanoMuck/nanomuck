// @vitest-environment jsdom
import { act, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { click, mount, press, typeText } from "../ui/testing";
import { RtlHandoffPanel } from "./RtlHandoffPanel";
import type { ProjectInfo } from "../types";

const callbacks = { onImported: async () => {}, onClose: () => {},
  chooseFolder: async () => null, beforeRun: async () => {}, beforeImport: async () => true, onSource: () => {} };

describe("RTL handoff boundaries", () => {
  it("offers explicit ordered inputs without claiming vendor conversion", async () => {
    await mount(<RtlHandoffPanel project={null} {...callbacks} />);
    const html = document.body.textContent ?? "";
    expect(html).toContain("Ordered RTL files");
    expect(html).toContain("Simulation top (testbench)");
    expect(html).toContain("No vendor scripts are executed or converted");
    expect(html).not.toContain("Export RTL handoff ZIP");
  });
  it("offers review and export for digital projects", async () => {
    const project: ProjectInfo = { root: "project", descriptorPath: "project/demo.sbproj",
      descriptor: { schemaVersion: 1, name: "Demo", design: { top: "core", sources: ["core.sv"], testbenches: [] } } };
    await mount(<RtlHandoffPanel project={project} {...callbacks} />);
    const html = document.body.textContent ?? "";
    expect(html).toContain("Check portability");
    expect(html).toContain("Export RTL handoff ZIP");
    expect(html).toContain("complete full-chip checks separately");
  });
});

describe("the exported archive", () => {
  afterEach(() => { vi.restoreAllMocks(); });
  const project = { root: "C:\\Projects\\light", descriptorPath: "C:\\Projects\\light\\light.nanomuck",
    descriptor: { schemaVersion: 1, name: "Light", design: { top: "core", sources: ["core.sv"], testbenches: [] } } } as ProjectInfo;
  const saved = { path: ".wafersmith/exports/handoff-1.zip", readyForTapeout: false as const, files: 2, sha256: "aa", included: ["core.sv", "light.nanomuck"] };
  const exportIt = async (more: object) => {
    vi.spyOn(api, "exportHandoff").mockResolvedValue({ ...saved, ...more });
    await mount(<RtlHandoffPanel project={project} {...callbacks} />);
    await click([...document.querySelectorAll("button")].find(item => item.textContent === "Export RTL handoff ZIP")!);
    return document.querySelector(".handoff-saved")!;
  };
  it("says what is in it, what is left out, and where it is", async () => {
    const box = await exportIt({ leftOut: ["constraints/board.xdc"] });
    expect(box.querySelector('[role="status"]')!.textContent).toBe("Saved: 2 files. Left out: constraints/board.xdc. It belongs to the FPGA board, and a chip does not use it.");
    expect(box.querySelector(".file-location code")!.textContent).toBe("C:\\Projects\\light\\.wafersmith\\exports\\handoff-1.zip");
    expect([...box.querySelectorAll("button")].map(item => item.textContent)).toContain("Copy path");
    expect([...box.querySelectorAll("details li")].map(item => item.textContent)).toEqual(["core.sv", "light.nanomuck"]);
  });
  it("names nothing as left out when nothing is", async () => {
    expect((await exportIt({ leftOut: [] })).querySelector('[role="status"]')!.textContent).toBe("Saved: 2 files.");
  });
});

describe("closing the handoff (ux-3)", () => {
  afterEach(() => { vi.restoreAllMocks(); });
  const escape = () => press(document.querySelector('[role="dialog"]')!, "Escape");
  const field = (label: string) => [...document.querySelectorAll("label")].find(item => item.textContent?.startsWith(label))!.querySelector<HTMLInputElement>("input, textarea")!;
  const button = (name: string) => [...document.querySelectorAll("button")].find(item => item.textContent === name)!;
  /** What an import needs at least. */
  const fill = async () => { await typeText(field("RTL folder"), "C:/rtl"); await typeText(field("Synthesis top module"), "core"); await typeText(field("Ordered RTL files"), "rtl/core.sv"); };
  const reason = () => { const id = button("Import and open").getAttribute("aria-describedby"); return id && document.getElementById(id)?.textContent; };
  const form = () => document.querySelector<HTMLDetailsElement>(".rtl-handoff details")!;
  it("closes at once while empty, and asks before typed details are thrown away", async () => {
    const onClose = vi.fn();
    await mount(<RtlHandoffPanel project={null} {...callbacks} onClose={onClose} />);
    await escape();
    expect(onClose).toHaveBeenCalledTimes(1);
    await typeText(field("Ordered RTL files"), "rtl/core.sv");
    await escape();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("Discard the import details?");
  });
  it("imports nothing when the person stays with what is open, and keeps what is typed", async () => {
    const importRtl = vi.spyOn(api, "importRtl");
    await mount(<RtlHandoffPanel project={demo} {...callbacks} beforeImport={async () => false} />);
    await fill();
    await click(button("Import and open"));
    expect(importRtl).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(field("RTL folder").value).toBe("C:/rtl");
  });
  it("sends a clock period with a decimal comma as the number, and nothing while it can mean two", async () => {
    const importRtl = vi.spyOn(api, "importRtl").mockRejectedValue(new Error("stop here"));
    await mount(<RtlHandoffPanel project={null} {...callbacks} />);
    await fill();
    await typeText(field("Clock period in ns (optional)"), "1,000"); // and no clock port
    await click(button("Import and open"));
    expect(importRtl).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('"1,000" can mean 1 or 1000.');
    expect(reason()).toContain("Clock period in ns (optional):");
    await typeText(field("ASIC clock port (optional)"), "clk");
    await typeText(field("Clock period in ns (optional)"), "25 MHz");
    expect(document.querySelector(".ui-field-said")!.textContent).toBe("25 MHz = 40 ns");
    await typeText(field("Clock period in ns (optional)"), "10,5");
    await click(button("Import and open"));
    expect(importRtl).toHaveBeenLastCalledWith(expect.objectContaining({ clockPort: "clk", clockPeriodNs: 10.5 }));
    await typeText(field("ASIC clock port (optional)"), "");
    await typeText(field("Clock period in ns (optional)"), "");
    await click(button("Import and open"));
    expect(importRtl).toHaveBeenLastCalledWith(expect.objectContaining({ clockPort: null, clockPeriodNs: null }));
  });
  it("cannot be dismissed while an import runs, and closes without asking once it is in", async () => {
    const onClose = vi.fn();
    let finish!: (value: ProjectInfo) => void;
    const imported: ProjectInfo = { root: "r", descriptorPath: "r/a.sbproj", descriptor: { schemaVersion: 1, name: "A", design: { top: "core", sources: [], testbenches: [] } } };
    vi.spyOn(api, "importRtl").mockImplementation(() => new Promise(done => { finish = done; }));
    vi.spyOn(api, "portability").mockResolvedValue({ status: "no-text-blockers", findings: [], platforms: [] } as never);
    await mount(<RtlHandoffPanel project={null} {...callbacks} onClose={onClose} />);
    await fill();
    await click(button("Import and open"));
    await escape();
    await click(document.querySelector('[aria-label="Close dialog"]')!);
    expect(onClose).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("Discard the import details?");
    await act(async () => { finish(imported); });
    await escape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  const demo: ProjectInfo = { root: "p", descriptorPath: "p/demo.sbproj", descriptor: { schemaVersion: 1, name: "Demo", design: { top: "core", sources: ["rtl/core.sv"], testbenches: [] } } };
  const finding = { severity: "blocker", detail: "Vendor primitive", path: "rtl/core.sv", line: 3 };
  const review = { status: "review", findings: [finding], platforms: [] } as never;
  it("a finding's file link opens at once while nothing is typed, and asks before it drops typed details", async () => {
    vi.spyOn(api, "portability").mockResolvedValue(review);
    const onSource = vi.fn();
    const onClose = vi.fn();
    await mount(<RtlHandoffPanel project={demo} {...callbacks} onSource={onSource} onClose={onClose} />);
    await click(button("Check portability"));
    await click(button("rtl/core.sv:3"));
    expect(onSource).toHaveBeenLastCalledWith("rtl/core.sv", 3);
    onSource.mockClear();
    await typeText(field("Ordered RTL files"), "rtl/other.sv");
    await click(button("rtl/core.sv:3"));
    expect(onSource).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Discard the import details?");
    await click(button("Keep editing"));
    expect(document.body.textContent).not.toContain("Discard the import details?");
    expect(field("Ordered RTL files").value).toBe("rtl/other.sv");
    await click(button("rtl/core.sv:3"));
    await press([...document.querySelectorAll('[role="dialog"]')].at(-1)!, "Escape");
    expect(onSource).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    await click(button("rtl/core.sv:3"));
    await click(button("Discard changes"));
    expect(onSource).toHaveBeenCalledTimes(1);
    expect(onSource).toHaveBeenLastCalledWith("rtl/core.sv", 3);
  });
  const blinky = { top: "blinky", sources: ["rtl/types.sv", "rtl/blinky.v"], testbenches: ["tb/blinky_tb.v"], testbenchTop: "blinky_tb", includeDirs: ["inc"], dependencies: ["rtl/level.mem"], clockPort: "clk", clockPeriodNs: 8, notes: [] as string[] };
  const uart = { top: "uart", sources: ["rtl/uart.v"], testbenches: [], testbenchTop: null, includeDirs: [], dependencies: [], clockPort: null, clockPeriodNs: null, notes: ["No testbench was found: the simulation has nothing that checks the design."] };
  it("Browse fills the form from the folder, and closing does not ask about it", async () => {
    const importRtl = vi.spyOn(api, "importRtl").mockRejectedValue(new Error("stop here")), onClose = vi.fn();
    const propose = vi.fn(async () => ({ tops: [blinky], notes: ["old.v is larger than 1 MB and was not read."] }));
    await mount(<RtlHandoffPanel project={null} {...callbacks} onClose={onClose} chooseFolder={async () => "C:/rtl"} propose={propose} />);
    await click(button("Browse"));
    expect(propose).toHaveBeenCalledWith("C:/rtl");
    expect(document.body.textContent).toContain("Filled in from the folder: top module, RTL files, testbench, include directories, data files, clock.");
    expect(document.body.textContent).toContain("old.v is larger than 1 MB and was not read.");
    expect(field("Clock period in ns (optional)").value).toBe("8");
    await escape();
    expect(onClose).toHaveBeenCalledTimes(1);
    await click(button("Import and open"));
    expect(importRtl).toHaveBeenLastCalledWith({ root: "C:/rtl", name: "Imported RTL", top: "blinky", sources: blinky.sources, testbenches: blinky.testbenches, testbenchTop: "blinky_tb", includeDirs: ["inc"], dependencies: ["rtl/level.mem"], defines: {}, clockPort: "clk", clockPeriodNs: 8 });
  });
  it("what is typed stays, and another top takes the rest of the form with it", async () => {
    const onClose = vi.fn(), folders = ["C:/rtl", "C:/other"];
    const propose = vi.fn(async (root: string) => root === "C:/rtl" ? { tops: [blinky, uart], notes: [] } : { tops: [], notes: ["No Verilog or SystemVerilog design was found in this folder."] });
    await mount(<RtlHandoffPanel project={null} {...callbacks} onClose={onClose} chooseFolder={async () => folders.shift()!} propose={propose} />);
    await typeText(field("ASIC clock port (optional)"), "clock");
    await click(button("Browse"));
    expect([field("Synthesis top module").value, field("ASIC clock port (optional)").value, field("Clock period in ns (optional)").value]).toEqual(["blinky", "clock", ""]);
    await typeText(field("Data / weights / explicit dependencies"), "mine.hex");
    await click(button("Use uart"));
    expect([field("Synthesis top module").value, field("Ordered RTL files").value, field("Simulation top (testbench)").value, field("Data / weights").value]).toEqual(["uart", "rtl/uart.v", "", "mine.hex"]);
    expect(document.body.textContent).toContain("nothing that checks the design");
    expect(button("Use blinky")).toBeDefined();
    await click(button("Browse")); // a folder without a design keeps nothing of the one before
    expect(document.body.textContent).toContain("No Verilog or SystemVerilog design was found in this folder.");
    expect([field("Synthesis top module").value, field("Data / weights").value]).toEqual(["", "mine.hex"]);
    await escape();
    expect(onClose).not.toHaveBeenCalled(); // two fields were typed
  });
  it("a folder that is typed is looked through when the field is left, and an answer that comes too late fills nothing", async () => {
    let answer!: (value: { tops: typeof blinky[]; notes: string[] }) => void;
    const propose = vi.fn((_root: string) => new Promise<{ tops: typeof blinky[]; notes: string[] }>(done => { answer = done; }));
    await mount(<RtlHandoffPanel project={null} {...callbacks} propose={propose} />);
    const leave = () => act(async () => { field("RTL folder").dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    await leave();
    expect(propose).not.toHaveBeenCalled();
    await typeText(field("RTL folder"), "C:/rtl"); await leave();
    expect(propose).toHaveBeenCalledWith("C:/rtl");
    await typeText(field("RTL folder"), "C:/rtl2");
    await act(async () => { answer({ tops: [blinky], notes: [] }); });
    expect(field("Synthesis top module").value).toBe("");
    propose.mockRejectedValueOnce(new Error("not there")); await leave();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    await leave(); await act(async () => { answer({ tops: [blinky], notes: [] }); });
    expect(field("Synthesis top module").value).toBe("blinky");
  });
  /** Two folders with the same design; the look through the second one waits for `answer` or `fail`. */
  const twoFolders = () => {
    const older = { ...uart, top: "old", sources: ["a.v"], notes: [] }, newer = { ...uart, top: "fresh", sources: ["a.v", "b.v"], notes: [] }, folders = ["C:/v1", "C:/v2"];
    let answer!: () => void, fail!: () => void;
    const propose = vi.fn((root: string) => root === "C:/v1" ? Promise.resolve({ tops: [older], notes: [] }) : new Promise<{ tops: typeof older[]; notes: string[] }>((done, refuse) => { answer = () => done({ tops: [newer], notes: [] }); fail = () => refuse(new Error("not there")); }));
    return { propose, chooseFolder: async () => folders.shift()!, answer: () => act(async () => answer()), fail: () => act(async () => fail()) };
  };
  const design = () => [field("Synthesis top module").value, field("Ordered RTL files").value];
  const said = () => document.querySelector(".handoff-found")?.textContent;
  it("a second folder is not imported with the files of the first: the fields are emptied, and the import waits for the look", async () => {
    const importRtl = vi.spyOn(api, "importRtl").mockRejectedValue(new Error("stop here")), onClose = vi.fn(), look = twoFolders();
    await mount(<RtlHandoffPanel project={null} {...callbacks} onClose={onClose} chooseFolder={look.chooseFolder} propose={look.propose} />);
    await click(button("Browse"));
    expect(design()).toEqual(["old", "a.v"]);
    await typeText(field("Data / weights"), "mine.hex");
    await click(button("Browse"));
    expect([...design(), field("Data / weights").value]).toEqual(["", "", "mine.hex"]);
    expect([said(), reason()]).toEqual(["Looking through the folder…", "Looking through the folder…"]);
    await typeText(field("Synthesis top module"), "mine"); await typeText(field("Ordered RTL files"), "mine.v");
    await click(button("Import and open"));
    expect(importRtl).not.toHaveBeenCalled(); // also when the form is full by now
    await typeText(field("Synthesis top module"), ""); await typeText(field("Ordered RTL files"), "");
    await look.answer();
    expect(design()).toEqual(["fresh", "a.v\nb.v"]);
    expect(said()).toContain("Filled in from the folder");
    await click(button("Import and open"));
    expect(importRtl).toHaveBeenLastCalledWith(expect.objectContaining({ root: "C:/v2", top: "fresh", sources: ["a.v", "b.v"] }));
  });
  it("a folder that is typed over the first one empties the fields before the look, and a look at a folder that is not wanted any more fills nothing", async () => {
    const importRtl = vi.spyOn(api, "importRtl"), look = twoFolders();
    await mount(<RtlHandoffPanel project={null} {...callbacks} chooseFolder={look.chooseFolder} propose={look.propose} />);
    await click(button("Browse"));
    await typeText(field("RTL folder"), "C:/v2");
    expect(design()).toEqual(["", ""]);
    await act(async () => { field("RTL folder").dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    await click(button("Import and open"));
    expect(importRtl).not.toHaveBeenCalled();
    await typeText(field("RTL folder"), "C:/v3"); // the look at the folder before does not count any more
    expect([said(), reason()]).toEqual([undefined, "Name the top module"]);
    await look.answer();
    expect(design()).toEqual(["", ""]);
  });
  it("a clock that belongs to a typed period stays with it", async () => {
    const folders = ["C:/rtl", "C:/other"];
    await mount(<RtlHandoffPanel project={null} {...callbacks} chooseFolder={async () => folders.shift()!} propose={async root => ({ tops: root === "C:/rtl" ? [blinky] : [], notes: [] })} />);
    await click(button("Browse"));
    await typeText(field("Clock period in ns (optional)"), "12");
    await click(button("Browse"));
    expect([field("ASIC clock port (optional)").value, field("Clock period in ns (optional)").value, field("Testbench files").value]).toEqual(["clk", "12", ""]);
  });
  it("says when a folder could not be looked through", async () => {
    const look = twoFolders();
    await mount(<RtlHandoffPanel project={null} {...callbacks} chooseFolder={look.chooseFolder} propose={look.propose} />);
    await click(button("Browse")); await click(button("Browse"));
    await look.fail();
    expect(design()).toEqual(["", ""]);
    expect([said(), reason()]).toEqual(["The folder could not be looked through. Fill in the fields yourself.", "Name the top module"]);
    await typeText(field("RTL folder"), "C:/v3");
    expect(said()).toBeUndefined();
  });
  it("one press puts a data file on the project's list and looks through the project again", async () => {
    const data = { ...finding, detail: "The data file rtl/level.mem is in the project folder, but not on the project's list.", declare: "rtl/level.mem" };
    const portability = vi.spyOn(api, "portability").mockResolvedValueOnce({ status: "review", findings: [data], platforms: [] } as never).mockResolvedValue({ status: "no-text-blockers", findings: [], platforms: [] } as never);
    const steps: string[] = [];
    const saveProject = vi.fn(async (owner: ProjectInfo, descriptor: ProjectInfo["descriptor"]) => { steps.push("save"); return { ...owner, descriptor }; }), onSaved = vi.fn(async () => {});
    await mount(<RtlHandoffPanel project={demo} {...callbacks} beforeRun={async () => { steps.push("open file"); }} saveProject={saveProject} onSaved={onSaved} />);
    await click(button("Check portability"));
    await click(button("Add rtl/level.mem to the project's list"));
    expect(steps).toEqual(["open file", "open file", "save"]);
    expect(saveProject.mock.calls[0]![1].design).toEqual({ ...demo.descriptor.design, dependencies: ["rtl/level.mem"] });
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ descriptor: saveProject.mock.calls[0]![1] }));
    expect(portability).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).toContain("rtl/level.mem is on the project's list now");
    expect(button("Add rtl/level.mem to the project's list")).toBeUndefined();
  });
  it("offers no such button where nobody can save the project", async () => {
    vi.spyOn(api, "portability").mockResolvedValue({ status: "review", findings: [{ ...finding, declare: "rtl/level.mem" }], platforms: [] } as never);
    await mount(<RtlHandoffPanel project={demo} {...callbacks} />);
    await click(button("Check portability"));
    expect(button("Add rtl/level.mem to the project's list")).toBeUndefined();
  });
  it("the import says what is missing, one thing after the other, and sends nothing before it is there", async () => {
    const importRtl = vi.spyOn(api, "importRtl").mockRejectedValue(new Error("stop here"));
    await mount(<RtlHandoffPanel project={null} {...callbacks} />);
    const steps: [string, string, string][] = [["RTL folder", "C:/rtl", "Choose the RTL folder"], ["Synthesis top module", "2core", "Name the top module"],
      ["Synthesis top module", "core", "The top module is one word of letters, digits and _, and does not begin with a digit"], ["Ordered RTL files", "rtl/core.sv", "List at least one RTL file"]];
    for (const [label, text, before] of steps) {
      expect(reason()).toBe(before);
      await click(button("Import and open"));
      await typeText(field(label), text);
    }
    expect(importRtl).not.toHaveBeenCalled();
    expect(reason()).toBeNull();
    await typeText(field("Defines"), "WIDTH=8\nFAST");
    expect(reason()).toBe("Defines, line 2: write NAME=value");
    await typeText(field("Defines"), "WIDTH=8\nWIDTH=9");
    expect(reason()).toBe("Defines, line 2: WIDTH is there twice");
    await typeText(field("Defines"), "");
    await typeText(field("Testbench files"), "tb/core_tb.sv");
    expect(reason()).toBe("Name the simulation top of the testbench");
    await typeText(field("Testbench files"), "");
    await typeText(field("ASIC clock port (optional)"), "clk");
    expect(reason()).toBe("Enter a clock period, or empty the clock port");
    await typeText(field("ASIC clock port (optional)"), "");
    await typeText(field("Clock period in ns (optional)"), "10");
    expect(reason()).toBe("Name the clock port, or empty the clock period");
    await typeText(field("Clock period in ns (optional)"), "");
    await click(button("Import and open"));
    expect(importRtl).toHaveBeenCalledTimes(1);
  });
  it("a refused import says why beside the button, until something is typed", async () => {
    vi.spyOn(api, "importRtl").mockRejectedValue(new Error("Missing selected file: rtl/brigth.v"));
    await mount(<RtlHandoffPanel project={demo} {...callbacks} />);
    expect(form().open).toBe(true); // the window is opened with the menu entry for an import
    await fill();
    await click(button("Import and open"));
    const alert = document.querySelector('[role="alert"]')!;
    expect(alert.textContent).toBe("Missing selected file: rtl/brigth.v");
    expect(alert.nextElementSibling?.contains(button("Import and open"))).toBe(true);
    await typeText(field("Ordered RTL files"), "rtl/bright.v");
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });
  it("after a good import the form is closed, the answer is said and the review has the focus", async () => {
    const blinky: ProjectInfo = { root: "r", descriptorPath: "r/Blinky.nanomuck", descriptor: { schemaVersion: 1, name: "Blinky", design: { top: "core", sources: ["rtl/core.sv"], testbenches: [] } } };
    vi.spyOn(api, "importRtl").mockResolvedValue(blinky);
    const portability = vi.spyOn(api, "portability").mockResolvedValue(review);
    function Window() {
      const [open, setOpen] = useState(demo);
      return <RtlHandoffPanel project={open} {...callbacks} onImported={async next => setOpen(next)} />;
    }
    await mount(<Window />);
    await fill();
    await click(button("Import and open"));
    expect(portability).toHaveBeenCalledExactlyOnceWith("r/Blinky.nanomuck");
    expect(form().open).toBe(false);
    expect(document.querySelector(".ui-modal-message[role=status]")?.textContent).toBe("Blinky is imported and open. Look through its review.");
    expect(document.activeElement?.textContent).toBe("Blinky · portability review");
    expect(button("Import and open")).toBeUndefined();
  });
  it("says that the project is there when only its review did not work", async () => {
    vi.spyOn(api, "importRtl").mockResolvedValue(demo);
    vi.spyOn(api, "portability").mockRejectedValue(new Error("No answer"));
    await mount(<RtlHandoffPanel project={demo} {...callbacks} />);
    await fill();
    await click(button("Import and open"));
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Demo is imported and open, but the review did not work: No answer");
    expect(form().open).toBe(false);
  });
  it("its file links wait while an import runs, so the dialog stays to say how it ended", async () => {
    let fail!: (reason: Error) => void;
    vi.spyOn(api, "importRtl").mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
    vi.spyOn(api, "portability").mockResolvedValue(review);
    const onSource = vi.fn();
    await mount(<RtlHandoffPanel project={demo} {...callbacks} onSource={onSource} />);
    await click(button("Check portability"));
    await fill();
    await click(button("Import and open"));
    const link = button("rtl/core.sv:3") as HTMLButtonElement;
    expect(link.disabled).toBe(true);
    expect(link.title).toBe("Wait until the current step ends");
    await click(link);
    expect(onSource).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("Discard the import details?");
    await act(async () => { fail(new Error("The folder holds a project already.")); });
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("The folder holds a project already.");
    expect((button("rtl/core.sv:3") as HTMLButtonElement).disabled).toBe(false);
  });
});
