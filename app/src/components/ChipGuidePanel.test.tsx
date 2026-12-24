// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { ChipGuide, ProjectInfo } from "../types";
import { ChipGuidePanel } from "./ChipGuidePanel";

vi.mock("../api/client", () => ({ api: { chipGuide: vi.fn() } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const project = { root: "/p", descriptorPath: "/p/t.sbproj", descriptor: { name: "Tile" } } as unknown as ProjectInfo;
const guide: ChipGuide = {
  next: 3, readyToSubmit: false, stages: [
    { number: 1, title: "Choose a fabrication target", status: "done", detail: "Tiny Tapeout SKY130 shuttle ttsky26d, 1x1 tile.", action: "tools.tinytapeout", evidence: null },
    { number: 3, title: "Design and test the blocks", status: "todo", detail: "Sources changed since the last passing simulation.", action: "run.simulate", evidence: "sim-1" },
    { number: 4, title: "Assemble the chip with validated pads and power", status: "not_applicable", detail: "Tiny Tapeout provides the pad ring.", action: null, evidence: null },
    { number: 7, title: "Follow a bring-up and test procedure", status: "ready", detail: "Procedure ready. Testing is up to you.", action: null, evidence: null },
  ],
};

let root: Root | null = null;
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; vi.clearAllMocks(); document.body.innerHTML = ""; });

describe("Chip project guide", () => {
  it("names the button to the SPICE run", async () => {
    vi.mocked(api.chipGuide).mockResolvedValue({ ...guide, stages: [{ ...guide.stages[1]!, action: "tools.analog" }] });
    const place = document.createElement("div"); document.body.append(place); root = createRoot(place);
    await act(async () => root!.render(<ChipGuidePanel project={project} onAction={vi.fn()} onClose={vi.fn()} />));
    expect(document.querySelector(".guide-stages button")!.textContent).toBe("Open the SPICE run");
  });

  it("shows each stage with its evidence and routes the action", async () => {
    vi.mocked(api.chipGuide).mockResolvedValue(guide);
    const onAction = vi.fn();
    const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    const host = document.body; /* dialogs render in a portal on the body, so queries start there */
    root = createRoot(mountPoint);
    await act(async () => { root!.render(<ChipGuidePanel project={project} onAction={onAction} onClose={vi.fn()} />); });
    await act(async () => { await Promise.resolve(); });
    expect(host.querySelector(".guide-next")?.textContent).toContain("Sources changed");
    expect(host.querySelector(".guide-not_applicable")?.textContent).toContain("provided");
    expect(host.querySelector(".guide-ready")?.textContent).toContain("your turn");
    expect(host.textContent).not.toContain("Ready to submit");
    expect(host.textContent).toContain("sim-1");
    const simulate = [...host.querySelectorAll("button")].find((item) => item.textContent === "Simulate")!;
    await act(async () => { simulate.click(); });
    expect(onAction).toHaveBeenCalledWith("run.simulate");
  });

  it("opens the part of Project settings in which the missing field stands", async () => {
    const stage = { number: 2, title: "Define function, interfaces, clocks and supplies", status: "todo", detail: "Missing: the clock port (Project settings, part Digital ASIC build).", action: "tools.settings", evidence: null, section: "asic" };
    vi.mocked(api.chipGuide).mockResolvedValue({ next: 2, readyToSubmit: false, stages: [stage] } as ChipGuide);
    const onAction = vi.fn(), mountPoint = document.createElement("div"); document.body.append(mountPoint);
    root = createRoot(mountPoint);
    await act(async () => { root!.render(<ChipGuidePanel project={project} onAction={onAction} onClose={vi.fn()} />); });
    await act(async () => { [...document.querySelectorAll("button")].find((item) => item.textContent === "Project settings")!.click(); });
    expect(onAction).toHaveBeenCalledWith("tools.settings", "asic");
  });
});
