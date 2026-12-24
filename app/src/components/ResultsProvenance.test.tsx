// @vitest-environment jsdom
/** Where a recorded file came from, what an earlier run is called and when, and what Results, History and the picture
 * viewer say when there is nothing to show. */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { formatWhen } from "../ide/dates";
import { outputFolder, shortRunName } from "../ide/runName";
import type { EarlierRun, Job } from "../types";
import { EarlierRuns } from "./EarlierRuns";
import { OutputViewer } from "./OutputViewer";
import { ProblemsDock } from "./ProblemsDock";
import { ResultsBrowser } from "./ResultsBrowser";

// Vitest replaces CSS imports with an empty string, so the file is read from disk (as ui.tokens.test.ts does).
// @ts-ignore
const { readFileSync } = await import("node:fs");
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const hosts: { host: HTMLElement; root: Root }[] = [];
beforeEach(() => { vi.spyOn(api, "listJobs").mockResolvedValue([]); vi.spyOn(api, "earlierRuns").mockResolvedValue({ runs: [], notShown: 0 }); });
afterEach(async () => {
  for (const { host, root } of hosts.splice(0)) { await act(async () => root.unmount()); host.remove(); }
  vi.restoreAllMocks();
});
async function mount(node: ReactNode) {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host); hosts.push({ host, root });
  await act(async () => root.render(node));
  await act(async () => {});
  return host;
}
const words = (host: Element) => (host.textContent ?? "").replace(/\s+/g, " ");
async function type(host: HTMLElement, value: string) {
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Search results"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const steps = (id: string) => `.wafersmith/runs/${id}/design/runs/${id}`;
const reports = (id: string) => ["max_ss_100C_1v60", "max_tt_025C_1v80"].map(corner => (
  { name: "max.rpt", path: `${steps(id)}/55-openroad-stapostpnr/${corner}/max.rpt`, mediaType: "text/plain" }));
const named = "Earlier run · p · ASIC build · 24 Nov 2026, 10:27:39 UTC";
const earlier: EarlierRun = {
  id: "earlier-0123456789ab-asic-1", runId: "asic-1", projectRoot: "D:/new/p", recordedIn: "C:/old/p", sameFolder: false, kind: "asic_flow",
  runName: named, projectName: "p", createdAt: "2026-11-24T10:27:39Z", startedAt: null, completedAt: null, recordedStatus: "succeeded",
  recordedAccepted: true, error: null, benchId: null, filesNotShown: 0, artifacts: reports("asic-1"),
};
const browser = () => <ResultsBrowser root="D:/new/p" descriptorPath="D:/new/p/p.sbproj" onOpen={() => {}} onPin={() => {}} />;
async function expand(host: HTMLElement) {
  await act(async () => { const row = host.querySelector(".earlier-runs details") as HTMLDetailsElement; row.open = true; row.dispatchEvent(new Event("toggle")); });
}

it("names the step and corner folder of a run's file, without the run's own folders", () => {
  expect(outputFolder(`${steps("asic-1")}/55-openroad-stapostpnr/max_ss_100C_1v60/max.rpt`)).toBe("55-openroad-stapostpnr/max_ss_100C_1v60");
  expect(outputFolder(`${steps("asic-1")}/final/nl/counter.nl.v`)).toBe("final/nl");
  expect(outputFolder(".wafersmith/runs/spice-1/pvt/ss/waveforms.csv")).toBe("pvt/ss");
  expect(outputFolder("live/06-yosys-synthesis/yosys.log")).toBe("06-yosys-synthesis");
  expect(outputFolder(".wafersmith/runs/sim-1/counter.vcd")).toBe("");
});

it("tells files of one name apart in both lists", async () => {
  vi.mocked(api.listJobs).mockResolvedValue([{ id: "asic-9", projectRoot: "D:/new/p", kind: "asic_flow", status: "succeeded", logs: [], startedAt: null, completedAt: null,
    artifacts: reports("asic-9") } as unknown as Job]);
  vi.mocked(api.earlierRuns).mockResolvedValue({ runs: [earlier], notShown: 0 });
  const host = await mount(browser());
  await expand(host);
  for (const list of [".result-library-list", ".earlier-runs ul"]) {
    const rows = [...host.querySelectorAll(`${list} li button, ${list} article > button:first-child`)];
    expect(rows.map(row => words(row).match(/55-openroad-stapostpnr\/max_[a-z]+_\w+?(?=Reports)/)?.[0])).toEqual(
      ["55-openroad-stapostpnr/max_ss_100C_1v60", "55-openroad-stapostpnr/max_tt_025C_1v80"]);
    expect(rows[0]!.getAttribute("title")).toContain("max_ss_100C_1v60/max.rpt");
  }
});

it("says an earlier run's time once, and how many of its files match a search", async () => {
  vi.mocked(api.earlierRuns).mockResolvedValue({ runs: [earlier], notShown: 0 });
  const host = await mount(browser());
  const summary = () => host.querySelector(".earlier-runs summary")!;
  expect(words(summary())).toContain(shortRunName(named));
  expect(words(summary())).not.toContain("UTC");
  expect(summary().querySelector("time")).toBeNull();
  expect(words(summary())).toContain("Recorded in C:/old/p · 2 files");
  expect(summary().getAttribute("title")).toBe(`${named}. Internal run ID: asic-1`);
  await type(host, "tt_025C");
  expect(words(summary())).toContain("1 of 2 files matches");
});

it("never says nothing matches above an earlier run that does, or asks to clear a filter that is not set", async () => {
  vi.mocked(api.earlierRuns).mockResolvedValue({ runs: [earlier], notShown: 0 });
  const host = await mount(browser());
  expect(words(host)).toContain("0 outputs in this folder");
  expect(words(host)).toContain("No outputs recorded in this folder. The earlier runs that came with this folder are listed below.");
  expect(words(host)).not.toContain("clear the filters");
  await type(host, "max.rpt");
  expect(words(host)).toContain("0 matching outputs in this folder");
  expect(words(host)).toContain("No matching outputs in this folder. 2 matching files are in the earlier runs below.");
  await type(host, "nothing like this");
  expect(words(host)).toContain("Run a configured workflow or clear the filters.");
});

it("says that a chosen run has no files to show and where its log is", async () => {
  vi.mocked(api.listJobs).mockResolvedValue([
    { id: "sim-9", projectRoot: "D:/new/p", kind: "simulation", status: "failed", error: "It did not compile.", logs: ["%Error: a.sv:1"], startedAt: null, completedAt: null, artifacts: [] },
  ] as unknown as Job[]);
  const host = await mount(<ResultsBrowser root="D:/new/p" descriptorPath="D:/new/p/p.sbproj" filter={{ text: "", nonce: 1, runId: "sim-9" }} onOpen={() => {}} onPin={() => {}} />);
  expect(words(host)).toContain("This run has no files to show. Its log is above: open Last lines of the log.");
  expect(words(host.querySelector("details")!)).toContain("%Error: a.sv:1");
  expect(words(host)).not.toContain("clear the filters");
});

it("says of a stopped run what it left, and never that it wrote nothing", async () => {
  const stopped = { id: "sim-9", projectRoot: "D:/new/p", kind: "simulation", status: "cancelled", error: "Cancelled by user", logs: [], startedAt: null, completedAt: null };
  vi.mocked(api.listJobs).mockResolvedValue([{ ...stopped, artifacts: [] }] as unknown as Job[]);
  const chosen = <ResultsBrowser root="D:/new/p" descriptorPath="D:/new/p/p.sbproj" filter={{ text: "", nonce: 1, runId: "sim-9" }} onOpen={() => {}} onPin={() => {}} />;
  const without = await mount(chosen);
  expect(words(without)).toContain("This run has no files to show. It was stopped. What it had written until then is in the project folder, in .wafersmith/runs/sim-9.");
  expect(words(without)).not.toMatch(/wrote no files|No failure description/);
  vi.mocked(api.listJobs).mockResolvedValue([{ ...stopped, artifacts: [{ name: "vga.vcd", path: ".wafersmith/runs/sim-9/vga.vcd", mediaType: "application/vnd.vcd", bytes: 4_441_113_315 }] }] as unknown as Job[]);
  const kept = await mount(chosen);
  expect(words(kept)).toContain("It was stopped. These files are from before the stop: they can be incomplete.");
  expect(words(kept)).toContain("4.1 GB");
});

it("says nothing about the whole folder while one run is chosen", async () => {
  vi.mocked(api.listJobs).mockResolvedValue([
    { id: "asic-9", projectRoot: "D:/new/p", kind: "asic_flow", status: "succeeded", logs: [], startedAt: null, completedAt: null, artifacts: reports("asic-9") },
    { id: "sim-9", projectRoot: "D:/new/p", kind: "simulation", status: "succeeded", logs: [], startedAt: null, completedAt: null, artifacts: [] },
  ] as unknown as Job[]);
  vi.mocked(api.earlierRuns).mockResolvedValue({ runs: [earlier], notShown: 0 });
  const host = await mount(<ResultsBrowser root="D:/new/p" descriptorPath="D:/new/p/p.sbproj" filter={{ text: "max.rpt", nonce: 1, runId: "sim-9" }} onOpen={() => {}} onPin={() => {}} />);
  // asic-9, a run of this folder, holds two matching files: only the chosen run has none.
  expect(words(host)).toContain("0 matching outputs in the chosen run");
  expect(words(host)).not.toContain("outputs in this folder");
  expect(words(host)).not.toContain("No matching outputs in this folder.");
  expect(words(host)).toContain("No matching outputs in the chosen run. 2 matching files are in the earlier runs below.");
});

it("finds an earlier run by the name and time it shows", async () => {
  vi.mocked(api.earlierRuns).mockResolvedValue({ runs: [earlier], notShown: 0 });
  const host = await mount(browser());
  await type(host, shortRunName(named));
  expect(words(host.querySelector(".earlier-runs summary")!)).toContain("2 files");
});

it("asks to clear no filter in a folder with no runs at all", async () => {
  const host = await mount(browser());
  expect(words(host)).toContain("0 outputs");
  expect(words(host)).toContain("No outputs recorded in this folder. Run a configured workflow.");
  expect(words(host)).not.toContain("clear the filters");
});

it("keeps the History note off the edge and names no button that may not be there", async () => {
  const nothing = () => {};
  const host = await mount(<ProblemsDock tab="runs" problems={[]} runs={[]} height={200} earlierRuns={2} onTab={nothing} onAction={nothing}
    onWaive={async () => {}} onRemoveWaiver={async () => {}} onOpenRun={nothing} onCancelRun={nothing} onResizeStart={nothing} onClose={nothing} />);
  expect(words(host)).toContain("No runs yet. Runs you start appear here. The top bar shows the next step.");
  expect(words(host)).not.toContain("Start one from the top bar");
  expect(host.querySelector(".problems-dock .earlier-runs-note")).not.toBeNull();
  expect(readFileSync("src/components/earlier-runs.css", "utf8")).toMatch(/\.problems-dock \.earlier-runs-note \{ padding: 0 var\(--sp-3\); \}/);
});

it("says that a picture could not be shown, where the file is, and tries again", async () => {
  const job = { id: "asic-1", kind: "asic_flow", status: "succeeded", projectRoot: "/p", projectName: "P", artifacts: [], logs: [] } as unknown as Job;
  const host = await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={{ job, artifact: { name: "layout-preview.png", path: `${steps("asic-1")}/final/layout-preview.png`, mediaType: "image/png" } }} />);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await act(async () => { host.querySelector("img")!.dispatchEvent(new Event("error")); });
  const alert = host.querySelector('[role="alert"]')!;
  expect(words(alert)).toContain("layout-preview.png could not be shown");
  expect(words(alert)).toContain("final/layout-preview.png");
  expect(host.querySelector("img")).toBeNull();
  expect(host.querySelector('[aria-label="Zoom in"]')).toBeNull();
  await act(async () => [...alert.querySelectorAll("button")].find(button => button.textContent === "Retry")!.click());
  expect(host.querySelector("img")).not.toBeNull();
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it("says the step and corner folder in the (i) of an opened report", async () => {
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  try {
    const job = { id: "earlier-0123456789ab-asic-1", runId: "asic-1", runName: named, kind: "asic_flow", status: "cancelled", projectRoot: "/p", projectName: "P", artifacts: [], logs: [] } as unknown as Job;
    const host = await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={{ job, artifact: reports("asic-1")[0]! }} />);
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Run, file and time"]')!.click());
    const line = document.querySelector(".viewer-line")!;
    expect(words(line)).toContain("max.rpt (55-openroad-stapostpnr/max_ss_100C_1v60)");
    expect(words(line)).not.toContain("UTC");
    expect(host.querySelector(".viewer-doc")!.getAttribute("aria-label")).toContain("max_ss_100C_1v60");
  } finally { vi.unstubAllGlobals(); }
});

it("lists nothing, and reports nothing found, when the folder has no earlier runs", async () => {
  const found = vi.fn();
  const host = await mount(<EarlierRuns descriptorPath="D:/new/p/p.sbproj" refresh={0} needle="" category="All" categoryOf={() => "Reports"} onOpen={() => {}} onFound={found} />);
  expect(host.textContent).toBe("");
  expect(found).toHaveBeenLastCalledWith({ total: 0, runs: 0, files: 0 });
});

it("names this folder's own runs in the same date form, and finds them by either form", async () => {
  const own = "p · ASIC build · 24 Nov 2026, 10:27:39 UTC";
  vi.mocked(api.listJobs).mockResolvedValue([{ id: "asic-9", projectRoot: "D:/new/p", kind: "asic_flow", status: "failed", runName: own, logs: [], error: "x", startedAt: null, completedAt: null,
    artifacts: reports("asic-9") } as unknown as Job]);
  vi.mocked(api.earlierRuns).mockResolvedValue({ runs: [], notShown: 0 });
  const host = await mount(<ResultsBrowser root="D:/new/p" descriptorPath="D:/new/p/p.sbproj" onOpen={() => {}} onPin={() => {}} onReview={() => {}} />);
  // The name of the open project is left out: every run of the list has it.
  const named = () => [host.querySelector('select[aria-label="Results run"] option:nth-child(2)'), host.querySelector(".result-run > summary")].map(found => words(found!));
  for (const text of named()) { expect(text).toContain("ASIC build"); expect(text).toContain(formatWhen("2026-11-24T10:27:39Z")); expect(text).not.toContain("UTC"); }
  expect(host.querySelector(".result-run > summary")!.getAttribute("title")).toBe(own);
  expect(host.querySelector(".result-library-list article button")!.getAttribute("title")).toContain(own);
  for (const needle of [shortRunName(own), own]) {
    await act(async () => {
      const field = host.querySelector<HTMLInputElement>('input[aria-label="Search results"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, needle);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.querySelectorAll(".result-library-list article"), needle).toHaveLength(2);
  }
});
