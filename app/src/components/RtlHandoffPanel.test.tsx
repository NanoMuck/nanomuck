// @vitest-environment jsdom
import { act } from "react";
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

describe("closing the handoff (ux-3)", () => {
  afterEach(() => { vi.restoreAllMocks(); });
  const escape = () => press(document.querySelector('[role="dialog"]')!, "Escape");
  const field = (label: string) => [...document.querySelectorAll("label")].find(item => item.textContent?.startsWith(label))!.querySelector<HTMLInputElement>("input, textarea")!;
  const button = (name: string) => [...document.querySelectorAll("button")].find(item => item.textContent === name)!;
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
    await typeText(field("RTL folder"), "C:/rtl");
    await click(button("Import selected RTL"));
    expect(importRtl).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(field("RTL folder").value).toBe("C:/rtl");
  });
  it("sends a clock period with a decimal comma as the number, and nothing while it can mean two", async () => {
    const importRtl = vi.spyOn(api, "importRtl").mockRejectedValue(new Error("stop here"));
    await mount(<RtlHandoffPanel project={null} {...callbacks} />);
    await typeText(field("RTL folder"), "C:/rtl");
    await typeText(field("Clock period in ns (optional)"), "1,000"); // and no clock port
    await click(button("Import selected RTL"));
    expect(importRtl).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('"1,000" can mean 1 or 1000.');
    expect(button("Import selected RTL").title).toContain("Clock period in ns (optional):");
    await typeText(field("ASIC clock port (optional)"), "clk");
    await typeText(field("Clock period in ns (optional)"), "10,5");
    await click(button("Import selected RTL"));
    expect(importRtl).toHaveBeenLastCalledWith(expect.objectContaining({ clockPort: "clk", clockPeriodNs: 10.5 }));
    await typeText(field("ASIC clock port (optional)"), "");
    await typeText(field("Clock period in ns (optional)"), "");
    await click(button("Import selected RTL"));
    expect(importRtl).toHaveBeenLastCalledWith(expect.objectContaining({ clockPort: null, clockPeriodNs: null }));
  });
  it("cannot be dismissed while an import runs, and closes without asking once it is in", async () => {
    const onClose = vi.fn();
    let finish!: (value: ProjectInfo) => void;
    const imported: ProjectInfo = { root: "r", descriptorPath: "r/a.sbproj", descriptor: { schemaVersion: 1, name: "A", design: { top: "core", sources: [], testbenches: [] } } };
    vi.spyOn(api, "importRtl").mockImplementation(() => new Promise(done => { finish = done; }));
    vi.spyOn(api, "portability").mockResolvedValue({ status: "no-text-blockers", findings: [], platforms: [] } as never);
    await mount(<RtlHandoffPanel project={null} {...callbacks} onClose={onClose} />);
    await typeText(field("RTL folder"), "C:/rtl");
    await click(button("Import selected RTL"));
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
  it("its file links wait while an import runs, so the dialog stays to say how it ended", async () => {
    let fail!: (reason: Error) => void;
    vi.spyOn(api, "importRtl").mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
    vi.spyOn(api, "portability").mockResolvedValue(review);
    const onSource = vi.fn();
    await mount(<RtlHandoffPanel project={demo} {...callbacks} onSource={onSource} />);
    await click(button("Check portability"));
    await typeText(field("RTL folder"), "C:/rtl");
    await click(button("Import selected RTL"));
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
