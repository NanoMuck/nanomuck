// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { FlowStep, Job, JobSteps, LibreLaneCatalogue } from "../types";
import { editorKind, initialOverride, LibreLaneVariables } from "./LibreLaneVariables";
import { StepInspector, stepFilter } from "./StepInspector";

vi.mock("../api/client", () => ({ api: { jobSteps: vi.fn(), debugAlias: vi.fn(), librelaneCatalogue: vi.fn(), validateOverrides: vi.fn() } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const job = { id: "asic-1", kind: "asic_flow", status: "failed", stage: "routing" } as Job;
const step = (index: number, id: string, status: FlowStep["status"]): FlowStep => ({
  index, id, name: id, slug: id.toLowerCase().replace(".", "-"), status, runtime: "00:00:02.000",
  directory: `.wafersmith/runs/asic-1/design/runs/asic-1/${String(index).padStart(2, "0")}-${id.toLowerCase().replace(".", "-")}`,
  commands: status === "failed" ? "openroad -exit detailed_route.tcl\n" : null, truncatedFiles: 0,
  files: [{ name: "openroad.log", path: `.wafersmith/runs/asic-1/x/${index}/openroad.log`, mediaType: "text/plain", bytes: 120 }],
  debug: { cd: "cd /tmp/x", eject: "cd /tmp/x && librelane-python -m librelane.steps eject", rerun: "cd /tmp/x && librelane-python -m librelane.steps run" },
});
const steps: JobSteps = {
  jobId: "asic-1", status: "failed", runDirectory: ".wafersmith/runs/asic-1/design/runs/asic-1", scratchAlias: "/tmp/nanomuck-flow-asic-1",
  command: ["librelane", "--flow", "Classic", "config.json"], debugAliasSupported: true,
  flowFiles: [{ name: "flow.log", path: ".wafersmith/runs/asic-1/design/runs/asic-1/flow.log", mediaType: "text/plain", bytes: 10 }],
  steps: [step(6, "Yosys.Synthesis", "completed"), step(13, "OpenROAD.Floorplan", "completed"), step(44, "OpenROAD.DetailedRouting", "failed")],
};

let root: Root | null = null;
async function mount(element: React.ReactElement) {
  const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    const host = document.body; /* dialogs render in a portal on the body, so queries start there */
  root = createRoot(mountPoint);
  await act(async () => { root!.render(element); });
  return host;
}
const button = (host: HTMLElement, text: string) => [...host.querySelectorAll("button")].find((item) => item.textContent?.startsWith(text))!;
function type(element: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; vi.clearAllMocks(); document.body.innerHTML = ""; });

describe("Step inspector", () => {
  it("filters steps and opens the failing step's command and files", async () => {
    expect(stepFilter(steps.steps, "floor", false).map((s) => s.index)).toEqual([13]);
    expect(stepFilter(steps.steps, "", true).map((s) => s.index)).toEqual([44]);
    vi.mocked(api.jobSteps).mockResolvedValue(steps);
    const onOpenOutput = vi.fn(); const onRunTo = vi.fn();
    const host = await mount(<StepInspector job={job} onOpenOutput={onOpenOutput} onRunTo={onRunTo} onClose={() => {}} />);
    const detail = host.querySelector('[aria-label="Step 44"]')!;
    expect(detail.textContent).toContain("OpenROAD.DetailedRouting");
    expect(detail.textContent).toContain("openroad -exit detailed_route.tcl");
    expect(detail.textContent).toContain("librelane.steps eject");
    await act(async () => { button(detail as HTMLElement, "openroad.log").click(); });
    expect(onOpenOutput).toHaveBeenCalledWith(job, { name: "openroad.log", path: ".wafersmith/runs/asic-1/x/44/openroad.log", mediaType: "text/plain" });
    await act(async () => { button(host, "New build that stops after").click(); });
    expect(onRunTo).toHaveBeenCalledWith("OpenROAD.DetailedRouting");
    vi.mocked(api.debugAlias).mockResolvedValue({ alias: "/tmp/nanomuck-flow-asic-1", created: true });
    await act(async () => { button(host, "Prepare debug path").click(); });
    expect(host.textContent).toContain("Debug path ready");
  });
});

const catalogue: LibreLaneCatalogue = { version: "3.0.14", reportedVersion: "LibreLane v3.0.14", flows: { Classic: { steps: [], variables: [
  { name: "GRT_ADJUSTMENT", type: "Decimal", description: "Global routing capacity adjustment.", default: 0.3, units: null, pdk: false, steps: ["OpenROAD.GlobalRouting"], editable: true, ownedBy: null },
  { name: "FP_CORE_UTIL", type: "Decimal", description: "Core utilization.", default: 50, units: "%", pdk: false, steps: ["OpenROAD.Floorplan"], editable: true, ownedBy: "asic.tuning.FP_CORE_UTIL" },
  { name: "FP_IO_MODE", type: "Literal['matching', 'random_equidistant']", description: "Pin placement mode.", default: "matching", units: null, pdk: false, steps: ["OpenROAD.IOPlacement"], editable: true, ownedBy: null },
] } } };

describe("LibreLane variables editor", () => {
  it("maps LibreLane types to editors and defaults", () => {
    expect(editorKind("Optional[Decimal]")).toBe("number");
    expect(editorKind("bool")).toBe("bool");
    expect(editorKind("Literal['a', 'b']")).toBe("literal");
    expect(editorKind("Optional[librelane.common.types.Path]")).toBe("path");
    expect(editorKind("Optional[List[str]]")).toBe("json");
    expect(initialOverride(catalogue.flows.Classic.variables[0])).toBe(0.3);
    expect(initialOverride({ ...catalogue.flows.Classic.variables[0], type: "Optional[List[str]]", default: null })).toEqual([]);
  });

  it("searches the installed catalogue, blocks owned variables and shows validation", async () => {
    vi.mocked(api.librelaneCatalogue).mockResolvedValue(catalogue);
    vi.mocked(api.validateOverrides).mockResolvedValue({ valid: false, error: "GRT_ADJUSTMENT: expected a number", config: {}, paths: [] });
    const change = vi.fn();
    const host = await mount(<LibreLaneVariables descriptorPath="demo/x.sbproj" value={undefined} change={change} />);
    expect(host.textContent).toContain("LibreLane v3.0.14: 3 for the Classic flow, 2 editable here");
    await act(async () => { type(host.querySelector<HTMLInputElement>('[aria-label="Search LibreLane variables"]')!, "util"); });
    expect(host.textContent).toContain("Owned by asic.tuning.FP_CORE_UTIL");
    expect(button(host, "Add override")).toBeUndefined();
    await act(async () => { type(host.querySelector<HTMLInputElement>('[aria-label="Search LibreLane variables"]')!, "routing"); });
    await act(async () => { button(host, "Add override").click(); });
    expect(change).toHaveBeenCalledWith({ GRT_ADJUSTMENT: 0.3 });

    await act(async () => { root!.render(<LibreLaneVariables descriptorPath="demo/x.sbproj" value={{ GRT_ADJUSTMENT: "lots" }} change={change} />); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("expected a number");
  });
});

describe("build acceptance", () => {
  it("lists missing checks and opens the step that should have produced them", async () => {
    const { BuildEvidenceList } = await import("./FlowPanel");
    const onInspect = vi.fn();
    const blocked = { ...job, buildEvidence: { accepted: false, policy: "Fail closed.", checks: [
      { id: "lvs", label: "LVS", status: "missing", required: true, value: null, detail: "'design__lvs_error__count' was not recorded: the check was skipped or disabled.", step: "70-netgen-lvs" },
      { id: "klayout_drc", label: "KLayout DRC", status: "review", required: true, value: 2, detail: "2 finding(s).", step: "65-klayout-drc" },
      { id: "seal_ring", label: "Seal ring", status: "not_performed", required: false, value: null, detail: "Not performed.", step: null },
    ] } } as Job;
    const host = await mount(<BuildEvidenceList job={blocked} onInspect={onInspect} />);
    expect(host.textContent).toContain("Build not accepted");
    expect(host.querySelector(".evidence-missing")?.textContent).toContain("skipped or disabled");
    expect(host.querySelector(".evidence-not_performed")?.textContent).toContain("advisory");
    await act(async () => { (host.querySelector(".evidence-missing button") as HTMLButtonElement).click(); });
    expect(onInspect).toHaveBeenCalledWith(blocked, "70-netgen-lvs");
  });

  it("lists the places again after the pad ring was proven sound, and offers no list where nothing was reported", async () => {
    const { BuildEvidenceList } = await import("./FlowPanel");
    const onLocate = vi.fn();
    const proven = { ...job, buildEvidence: { accepted: true, policy: "Fail closed.", checks: [
      { id: "magic_drc", label: "Magic DRC", status: "passed", required: true, value: 0, detail: "0 findings in the real layout. 5 report(s) from Magic's simplified view of the pad cells are proven not to be faults: 5 at pad-ring cell seams.", step: "67-magic-drc" },
      { id: "klayout_drc", label: "KLayout DRC", status: "passed", required: true, value: 0, detail: "0 findings.", step: "65-klayout-drc" },
    ] } } as Job;
    const host = await mount(<BuildEvidenceList job={proven} onLocate={onLocate} />);
    const lists = [...host.querySelectorAll("button")].filter(button => button.textContent === "Show locations") as HTMLButtonElement[];
    expect(lists).toHaveLength(1);
    await act(async () => { lists[0].click(); });
    expect(onLocate).toHaveBeenCalledWith(proven);
  });

  it("selects the focused step in the inspector", async () => {
    vi.mocked(api.jobSteps).mockResolvedValue(steps);
    const host = await mount(<StepInspector job={job} focusStep="13-openroad-floorplan" onOpenOutput={vi.fn()} onClose={vi.fn()} />);
    await act(async () => { await Promise.resolve(); });
    expect(host.querySelector(".step-row.selected")?.textContent).toContain("OpenROAD.Floorplan");
  });
});
