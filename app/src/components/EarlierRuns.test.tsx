// @vitest-environment jsdom
/** Runs that came with a copied or moved folder: listed read-only in Results, never as this folder's results. */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, earlierRunJob } from "../api/client";
import type { EarlierRun, EarlierRunList, Job, ProjectOverview } from "../types";
import { analogRunProps, runViewKey, runViewPath } from "../wave/integration/projectStore";
import { Dashboard } from "./Dashboard";
import { EarlierRuns, EarlierRunsNote, earlierOutcome } from "./EarlierRuns";
import { nativeOpener, openNetlist } from "../ide/earlierRuns";
import type { OutputTarget } from "./OutputViewer";
import { ProblemsDock } from "./ProblemsDock";
import { ResultsBrowser } from "./ResultsBrowser";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const hosts: { host: HTMLElement; root: Root }[] = [];
beforeEach(() => { vi.spyOn(api, "listJobs").mockResolvedValue([]); });
afterEach(async () => {
  for (const { host, root } of hosts.splice(0)) { await act(async () => root.unmount()); host.remove(); }
  vi.restoreAllMocks();
});
async function mount(node: ReactNode) {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host); hosts.push({ host, root });
  await act(async () => root.render(node));
  await act(async () => {});
  return { host, show: async (next: ReactNode) => { await act(async () => root.render(next)); await act(async () => {}); } };
}
const words = (host: HTMLElement) => (host.textContent ?? "").replace(/\s+/g, " ");
const button = (host: HTMLElement, text: string) => [...host.querySelectorAll("button")].find(item => item.textContent?.includes(text))!;

const run = (id: string, extra: Partial<EarlierRun> = {}): EarlierRun => ({
  id: `earlier-0123456789ab-${id}`, runId: id, projectRoot: "D:/new/p", recordedIn: "C:/old/p", sameFolder: false,
  kind: "asic_flow", runName: `Earlier run · ${id}`, projectName: "p", createdAt: "2026-11-20T10:00:00Z", startedAt: null,
  completedAt: null, recordedStatus: "succeeded", recordedAccepted: true, error: null, benchId: null, filesNotShown: 0,
  artifacts: [{ name: "summary.rpt", path: `.wafersmith/runs/${id}/summary.rpt`, mediaType: "text/plain" }], ...extra,
});
const list = (runs: EarlierRun[], notShown = 0): EarlierRunList => ({ runs, notShown });
const section = (onOpen: (job: Job) => void = () => {}, extra: { needle?: string; category?: string; path?: string; refresh?: number } = {}) =>
  <EarlierRuns descriptorPath={extra.path ?? "D:/new/p/p.sbproj"} refresh={extra.refresh ?? 0} needle={extra.needle ?? ""}
    category={extra.category ?? "All"} categoryOf={artifact => artifact.name.endsWith(".vcd") ? "Waveforms" : "Reports"} onOpen={onOpen} />;

it("says what the runs are, in the agreed words, with one grey chip each", async () => {
  vi.spyOn(api, "earlierRuns").mockResolvedValue(list([
    run("asic-1"),
    run("asic-2", { createdAt: null, sameFolder: true, filesNotShown: 2 }),
    run("asic-3", { recordedStatus: "failed", error: "Routing DRC failed" }),
  ], 4));
  const { host } = await mount(section());
  const text = words(host);
  expect(host.querySelector("h3")!.textContent).toBe("Earlier runs from another folder (7)");
  expect(text).toContain("These runs came with this folder and have not been checked here, so they do not count in the Overview, the guide, sign-off or exports. You can open their files. Run again to get a result for this folder. Block builds from the old folder must be built again here.");
  expect(text).not.toContain("still reused");
  const rows = [...host.querySelectorAll("details")];
  expect(rows).toHaveLength(3);
  expect(rows.every(row => !row.open)).toBe(true);
  expect(words(rows[0]!)).toContain("Recorded in C:/old/p · 1 file");
  expect(words(rows[0]!)).not.toContain("Date not recorded");
  expect(words(rows[0]!)).not.toContain("different spelling");
  expect(words(rows[0]!)).not.toContain("not shown");
  expect(words(rows[1]!)).toContain("Date not recorded");
  expect(words(rows[1]!)).toContain("Recorded under a different spelling of this folder's path");
  expect(words(rows[1]!)).toContain("2 listed files are not shown.");
  expect(words(rows[2]!)).toContain("Routing DRC failed");
  expect(text).toContain("4 more earlier runs are not listed.");
  const chips = [...host.querySelectorAll(".ui-chip")];
  expect(chips).toHaveLength(3);
  expect(chips.map(chip => chip.getAttribute("data-status"))).toEqual(["not-run", "not-run", "not-run"]);
  expect(host.querySelectorAll("button")).toHaveLength(0); // nothing to re-check, review, compare or open natively
});

it("lets the saved status decide before anything else the record says", () => {
  const said = (extra: Partial<EarlierRun>) => earlierOutcome(run("x", extra));
  expect(said({ recordedStatus: "failed" })).toBe("Recorded as failed there");
  expect(said({ recordedStatus: "cancelled" })).toBe("Recorded as cancelled there");
  expect(said({ recordedStatus: "unknown" })).toBe("Outcome unknown");
  expect(said({})).toBe("Recorded as accepted there");
  expect(said({ recordedAccepted: false })).toBe("Recorded as finished, not accepted, there");
  expect(said({ kind: "simulation", recordedAccepted: false })).toBe("Recorded as passed there");
  expect(said({ kind: "simulation", recordedStatus: "failed" })).toBe("Recorded as failed there");
});

it("opens a file as a viewer run that never reads as succeeded", async () => {
  const earlier = run("asic-1");
  vi.spyOn(api, "earlierRuns").mockResolvedValue(list([earlier]));
  const onOpen = vi.fn();
  const { host } = await mount(section(onOpen));
  await act(async () => { const row = host.querySelector("details")!; row.open = true; row.dispatchEvent(new Event("toggle")); });
  await act(async () => button(host, "summary.rpt").click());
  expect(onOpen).toHaveBeenCalledWith(earlierRunJob(earlier), earlier.artifacts[0]);
  expect(earlierRunJob(earlier)).toMatchObject({ id: earlier.id, runId: "asic-1", recordedIn: "C:/old/p", status: "cancelled", projectRoot: "D:/new/p", runName: "Earlier run · asic-1", buildEvidence: null });
});

it("applies the search and format filters, and shows nothing when there is nothing", async () => {
  const wave = run("sim-2", { kind: "simulation", artifacts: [{ name: "dump.vcd", path: ".wafersmith/runs/sim-2/dump.vcd", mediaType: "application/vnd.vcd" }] });
  const read = vi.spyOn(api, "earlierRuns").mockResolvedValue(list([run("asic-1"), wave]));
  const view = await mount(section(() => {}, { category: "Waveforms" }));
  expect(view.host.querySelectorAll("details")).toHaveLength(1);
  expect(words(view.host)).toContain("sim-2");
  await view.show(section(() => {}, { needle: "summary" }));
  expect(words(view.host)).toContain("asic-1");
  expect(words(view.host)).not.toContain("sim-2");
  await view.show(section(() => {}, { needle: "nothing like this" }));
  expect(words(view.host)).toContain("No earlier runs match the filters.");
  expect(read).toHaveBeenCalledTimes(1); // filtering reads nothing again
  read.mockResolvedValue(list([]));
  await view.show(section(() => {}, { refresh: 1 }));
  expect(view.host.textContent).toBe("");
  await view.show(section(() => {}, { path: "D:/other/p.sbproj" }));
  expect(read).toHaveBeenLastCalledWith("D:/other/p.sbproj");
});

it("reads again for another project and on Refresh, and a failure never hides this folder's list", async () => {
  vi.mocked(api.listJobs).mockResolvedValue([{ id: "sim-here", projectRoot: "D:/new/p", kind: "simulation", status: "succeeded", logs: [], startedAt: null, completedAt: null,
    artifacts: [{ name: "here.vcd", path: "here.vcd", mediaType: "text/plain" }] } as unknown as Job]);
  const read = vi.spyOn(api, "earlierRuns").mockRejectedValue(new Error("service said no"));
  const view = await mount(<ResultsBrowser root="D:/new/p" descriptorPath="D:/new/p/p.sbproj" onOpen={() => {}} onPin={() => {}} />);
  expect(words(view.host)).toContain("Earlier runs could not be read.");
  expect(words(view.host)).toContain("here.vcd");
  read.mockResolvedValue(list([run("asic-1")]));
  await act(async () => button(view.host, "Refresh").click());
  await act(async () => {});
  expect(words(view.host)).toContain("Earlier runs from another folder (1)");
  expect(words(view.host)).not.toContain("could not be read");
  const select = view.host.querySelector<HTMLSelectElement>('select[aria-label="Results run"]')!;
  expect([...select.options].map(option => option.value)).toEqual(["all", "sim-here"]); // the run list stays this folder's
});

it("adds one line to the Overview and the Runs tab, which leads to Results", async () => {
  const show = vi.fn();
  const one = await mount(<EarlierRunsNote count={1} onShow={show} />);
  expect(words(one.host)).toBe("1 earlier run came with this folder and is not counted here. Show in Results.");
  expect((await mount(<EarlierRunsNote count={0} onShow={show} />)).host.textContent).toBe("");
  const overview = { name: "p", root: "D:/new/p", target: { kind: "none", title: "No fabrication target" }, technology: {}, results: [], problems: [],
    counts: { error: 0, warning: 0, info: 0 }, guide: [], next: null, waivers: [], runs: [], earlierRuns: 6 } as ProjectOverview;
  const onAction = vi.fn();
  const dashboard = await mount(<Dashboard overview={overview} next={{ state: "no-project", label: "Open", detail: "", row: null } as never} nextReason={true} onNext={() => {}} onAction={onAction} onOpenProblems={() => {}} onRefresh={() => {}} />);
  expect(words(dashboard.host)).toContain("6 earlier runs came with this folder and are not counted here. Show in Results.");
  await act(async () => button(dashboard.host, "Show in Results").click());
  expect(onAction).toHaveBeenCalledWith("run.outputs", { job: "all" });
  const nothing = () => {};
  const dock = await mount(<ProblemsDock tab="runs" problems={[]} runs={[]} height={200} earlierRuns={6} onShowEarlier={show} onTab={nothing} onAction={nothing}
    onWaive={async () => {}} onRemoveWaiver={async () => {}} onOpenRun={nothing} onCancelRun={nothing} onResizeStart={nothing} onClose={nothing} {...{}} />);
  expect(words(dock.host)).toContain("6 earlier runs came with this folder and are not counted here.");
  await act(async () => button(dock.host, "Show in Results").click());
  expect(show).toHaveBeenCalled();
});

it("hands an earlier run's files to no native tool and never takes its netlist as the latest", () => {
  const netlist = { name: "top.nl.v", path: ".wafersmith/runs/asic-1/top.nl.v", mediaType: "text/plain" };
  const earlier: OutputTarget = { job: earlierRunJob(run("asic-1", { artifacts: [netlist] })), artifact: netlist };
  const mine: OutputTarget = { job: { id: "asic-9", artifacts: [] } as unknown as Job, artifact: { ...netlist, path: ".wafersmith/runs/asic-9/top.nl.v" } };
  const open = () => {};
  expect(nativeOpener(earlier, open)).toBeUndefined();
  expect(nativeOpener(mine, open)).toBe(open);
  expect(openNetlist(null, [earlier])).toBeUndefined();
  expect(openNetlist(null, [earlier, mine])).toBe(mine.artifact);
  expect(openNetlist({ artifacts: [netlist] }, [earlier])).toBe(netlist);
});

it("keys a saved waveform view as for the same run where it counts", () => {
  const artifacts = [
    { name: "waveforms.csv", path: ".wafersmith/runs/spice-1/waveforms.csv", mediaType: "text/csv; profile=waveform" },
    { name: "waveforms.csv", path: ".wafersmith/runs/spice-1/pvt/ss/waveforms.csv", mediaType: "text/csv; profile=waveform" },
  ];
  const viewer = earlierRunJob(run("spice-1", { kind: "analog_simulation", benchId: "tb.spice", artifacts }));
  const counted = { id: "spice-1", kind: "analog_simulation", benchId: "tb.spice", artifacts } as Job;
  const path = artifacts[0]!.path;
  expect(runViewPath(viewer, path)).toBe("waveforms.csv");
  expect(runViewKey(viewer, path)).toBe(runViewKey(counted, path));
  const mine = analogRunProps(counted, path), theirs = analogRunProps(viewer, path);
  expect(theirs.viewPath).toBe(mine.viewPath);
  expect(theirs.overlayCandidates.map(item => item.src.key)).toEqual(mine.overlayCandidates.map(item => item.src.key));
  expect((theirs.overlayCandidates[0]!.src as { url: string }).url).toContain(`/jobs/${viewer.id}/artifacts/`); // read under the view id
});
