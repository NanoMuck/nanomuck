// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { Job, RunFindings } from "../types";
import { shortRunName } from "../ide/runName";
import { RunReview } from "./RunReview";

vi.mock("../api/client", () => ({ api: { listJobs: vi.fn(), runFindings: vi.fn(), listFiles: vi.fn(), earlierRuns: vi.fn(),
  artifactUrl: (job: string, path: string) => `/${job}/${path}` } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const job = { id: "asic-1", kind: "asic_flow", status: "succeeded", projectRoot: "/p", projectName: "P",
  createdAt: "2026-10-11T00:00:00Z", artifacts: [], logs: [] } as unknown as Job;
const review: RunFindings = { jobId: "asic-1", status: "succeeded", checks: [], events: [], snapshots: [], reports: [], markers: [],
  coverage: { logsScanned: 0, limitedFiles: [], note: "Checks are recorded evidence." } };

let root: Root | null = null;
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; vi.clearAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

describe("run review: a folder with no runs of its own", () => {
  it("says so about this folder, offers nothing to choose, and says where the earlier runs are", async () => {
    vi.mocked(api.listJobs).mockResolvedValue([{ ...job, projectRoot: "/elsewhere" } as Job]);
    // Another project file sorts first in this folder: the open one is asked about, not whichever is listed first.
    vi.mocked(api.listFiles).mockResolvedValue([{ path: "a-broken.sbproj", kind: "file" }, { path: "p.sbproj", kind: "file" }]);
    vi.mocked(api.earlierRuns).mockResolvedValue({ runs: [{} as never, {} as never], notShown: 4 });
    const host = document.createElement("div"); document.body.append(host);
    root = createRoot(host);
    await act(async () => { root!.render(<RunReview root="/p" descriptorPath="/p/p.sbproj" onOpen={vi.fn()} />); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(api.earlierRuns).toHaveBeenCalledWith("/p/p.sbproj");
    expect(api.listFiles).not.toHaveBeenCalled();
    expect(host.textContent).toContain("No runs recorded in this folder.");
    expect(host.textContent).toContain("6 earlier runs came with this folder and are not counted here. They are listed under Outputs.");
    expect(host.querySelector('select[aria-label="Review run"]')).toBeNull();
    expect(host.querySelector('nav[aria-label="Review sections"]')).toBeNull();
    expect(host.querySelector('input[aria-label="Search run findings"]')).toBeNull();
    expect(api.runFindings).not.toHaveBeenCalled();
  });
});

describe("run review: what was open when the run began", () => {
  it("says it, once", async () => {
    const text = "The module alu stands in rtl/alu.v and rtl/alu_new.v with different text. This run used rtl/alu.v.";
    vi.mocked(api.listJobs).mockResolvedValue([{ ...job, remarks: [{ id: "double", text }] } as Job]);
    vi.mocked(api.runFindings).mockResolvedValue(review);
    const host = document.createElement("div"); document.body.append(host);
    root = createRoot(host);
    await act(async () => { root!.render(<RunReview root="/p" descriptorPath="/p/p.sbproj" onOpen={vi.fn()} />); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(host.textContent!.split(text)).toHaveLength(2);
    await act(async () => { root!.render(<RunReview root="/p" descriptorPath="/p/p.sbproj" onOpen={vi.fn()} overview={{ results: [{ kind: "asic_flow", label: "", state: "review", job: "asic-1", detail: `Ended. ${text}` }] } as never} />); });
    expect(host.textContent!.split(text)).toHaveLength(2);
  });
});

describe("run review: another project opened in the same panel", () => {
  it("drops the run chosen for the folder before", async () => {
    vi.mocked(api.listJobs).mockResolvedValue([job]);
    vi.mocked(api.runFindings).mockResolvedValue(review);
    vi.mocked(api.earlierRuns).mockResolvedValue({ runs: [{} as never], notShown: 0 });
    const host = document.createElement("div"); document.body.append(host);
    root = createRoot(host);
    await act(async () => { root!.render(<RunReview root="/p" descriptorPath="/p/p.sbproj" onOpen={vi.fn()} />); });
    expect(host.querySelector('select[aria-label="Review run"]')).not.toBeNull();
    vi.mocked(api.runFindings).mockClear();
    await act(async () => { root!.render(<RunReview root="/copy" descriptorPath="/copy/copy.sbproj" onOpen={vi.fn()} />); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(host.textContent).toContain("No runs recorded in this folder.");
    expect(host.textContent).toContain("1 earlier run came with this folder");
    expect(host.textContent).not.toContain("asic-1");
    expect(api.runFindings).not.toHaveBeenCalled();
  });
});

describe("run review: this folder's own runs", () => {
  it("opens the newest finished run, also a failed one", async () => {
    const stopped = { ...job, id: "sim-3", status: "cancelled" } as Job, failed = { ...job, id: "sim-2", status: "failed" } as Job;
    const listing = vi.spyOn(api, "listJobs").mockResolvedValue([stopped, failed, job]), findings = vi.spyOn(api, "runFindings").mockResolvedValue(review);
    const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
    try {
      await act(async () => root.render(<RunReview root="/p" descriptorPath="/p/p.nanomuck" onOpen={() => {}} />));
      expect(findings).toHaveBeenLastCalledWith("sim-2");
    } finally { await act(async () => root.unmount()); host.remove(); listing.mockRestore(); findings.mockRestore(); }
  });
  it("a finished run joins the list, and the chosen one stays", async () => {
    vi.mocked(api.listJobs).mockResolvedValue([job]);
    vi.mocked(api.runFindings).mockResolvedValue(review);
    const host = document.createElement("div"); document.body.append(host);
    root = createRoot(host);
    const show = (revision: number) => act(async () => { root!.render(<RunReview root="/p" descriptorPath="/p/p.sbproj" revision={revision} onOpen={vi.fn()} />); });
    const runs = () => { const box = host.querySelector<HTMLSelectElement>('select[aria-label="Review run"]')!; return [box.value, box.options.length]; };
    await show(0);
    expect(runs()).toEqual(["asic-1", 1]);
    vi.mocked(api.listJobs).mockResolvedValue([{ ...job, id: "sim-2" } as Job, job]);
    await show(1);
    expect(runs()).toEqual(["asic-1", 2]);
    expect(api.runFindings).toHaveBeenCalledTimes(1); // what is on screen is not read again
  });
  it("says in plain words when a log was not read to its end", async () => {
    vi.mocked(api.listJobs).mockResolvedValue([job]);
    const limited = ["run/sta.log: the first 256 of 300 MB were read"];
    vi.mocked(api.runFindings).mockResolvedValue({ ...review, coverage: { ...review.coverage, limitedFiles: limited } });
    const host = document.createElement("div"); document.body.append(host);
    root = createRoot(host);
    await act(async () => { root!.render(<RunReview root="/p" descriptorPath="/p/p.sbproj" onOpen={vi.fn()} />); });
    expect(host.textContent).toContain("Not everything was read: 1 file or list is incomplete here");
    expect(host.textContent).toContain(limited[0]);
  });
  it("names them in the app's one date form, with the exact name in the tooltip", async () => {
    const named = "P · ASIC build · 11 Oct 2026, 07:30:00 UTC";
    vi.mocked(api.listJobs).mockResolvedValue([{ ...job, runName: named } as Job]);
    vi.mocked(api.runFindings).mockResolvedValue(review);
    const host = document.createElement("div"); document.body.append(host);
    root = createRoot(host);
    await act(async () => { root!.render(<RunReview root="/p" descriptorPath="/p/p.sbproj" onOpen={vi.fn()} />); });
    const option = host.querySelector<HTMLOptionElement>('select[aria-label="Review run"] option')!;
    expect(option.textContent).toBe(`${shortRunName(named)} · Finished, not accepted`);
    expect(option.textContent).not.toContain("UTC");
    expect(option.title).toBe(named);
  });
});

describe("run review: open evidence", () => {
  const failedJob = { ...job, status: "failed" } as unknown as Job;
  const withFindings: RunFindings = { ...review, status: "failed", findings: [
    { kind: "step", id: "72-checker-setupviolations", label: "Setup timing", stage: "timing", stageLabel: "Timing & power analysis", status: "failed" },
    { kind: "check", id: "constraints", label: "Timing constraints", stage: "inputs", stageLabel: "Sources & constraints", status: "review" },
    { kind: "job", id: "job", label: "Build failed", stage: null, stageLabel: null, status: "failed" }] };
  const mountReview = async (data: RunFindings, onOpenEvidence?: (jobId: string, selector: object) => void, shown: Job = failedJob) => {
    vi.mocked(api.listJobs).mockResolvedValue([shown]);
    vi.mocked(api.runFindings).mockResolvedValue(data);
    const host = document.createElement("div"); document.body.append(host);
    root = createRoot(host);
    await act(async () => { root!.render(<RunReview root="/p" descriptorPath="/p/p.sbproj" onOpen={vi.fn()} onOpenEvidence={onOpenEvidence} />); });
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await Promise.resolve(); });
    return host;
  };

  it("lists the findings of a failed run, each with an action that asks for its own evidence", async () => {
    const onOpenEvidence = vi.fn();
    const host = await mountReview(withFindings, onOpenEvidence);
    const list = host.querySelector('section[aria-label="Findings with evidence"]')!;
    expect([...list.querySelectorAll("li")].map(item => item.querySelector("strong")!.textContent)).toEqual(["Setup timing", "Timing constraints", "Build failed"]);
    expect(list.textContent).toContain("Timing & power analysis");
    expect(list.textContent).toContain("Nothing is rerun");
    const buttons = [...list.querySelectorAll("button")];
    expect(buttons.map(item => item.getAttribute("aria-label"))).toEqual(["Open evidence for Setup timing", "Open evidence for Timing constraints", "Open evidence for Build failed"]);
    await act(async () => { buttons[0].click(); });
    await act(async () => { buttons[1].click(); });
    await act(async () => { buttons[2].click(); });
    expect(onOpenEvidence.mock.calls).toEqual([
      ["asic-1", { step: "72-checker-setupviolations" }], ["asic-1", { check: "constraints" }], ["asic-1", {}]]);
  });

  it("shows no findings for a passing run, for a daemon that predates them, or when the host cannot open evidence", async () => {
    expect((await mountReview({ ...review, findings: [] }, vi.fn(), job)).querySelector(".review-findings")).toBeNull();
    await act(async () => root!.unmount()); root = null; document.body.innerHTML = "";
    expect((await mountReview({ ...review }, vi.fn(), job)).querySelector(".review-findings")).toBeNull();
    await act(async () => root!.unmount()); root = null; document.body.innerHTML = "";
    expect((await mountReview(withFindings, undefined)).querySelector(".review-findings")).toBeNull();
  });
});

describe("run review", () => {
  it("offers the findings export only once the selected run's review is loaded", async () => {
    let finish: (value: RunFindings) => void = () => undefined;
    vi.mocked(api.listJobs).mockResolvedValue([job]);
    vi.mocked(api.runFindings).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const host = document.createElement("div"); document.body.append(host);
    root = createRoot(host);
    await act(async () => { root!.render(<RunReview root="/p" descriptorPath="/p/p.sbproj" onOpen={vi.fn()} />); });
    await act(async () => { await Promise.resolve(); });
    expect(api.runFindings).toHaveBeenCalledWith("asic-1");
    expect(host.querySelector('[aria-label="Export recorded findings"]')).toBeNull();   // still indexing
    await act(async () => { finish(review); await Promise.resolve(); });
    const exporter = host.querySelector('[aria-label="Export recorded findings"]');
    expect(exporter).not.toBeNull();
    expect(exporter!.textContent).toContain("Export findings JSON");
    expect(exporter!.textContent).toContain("Export findings CSV");
  });
});

async function shown(run: Job, findings: RunFindings): Promise<HTMLElement> {
  vi.mocked(api.listJobs).mockResolvedValue([run]);
  vi.mocked(api.runFindings).mockResolvedValue(findings);
  const host = document.createElement("div"); document.body.append(host);
  root = createRoot(host);
  await act(async () => { root!.render(<RunReview root="/p" descriptorPath="/p/p.sbproj" onOpen={vi.fn()} />); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  return host;
}
const tab = (host: HTMLElement, name: string) => [...host.querySelectorAll<HTMLButtonElement>('nav[aria-label="Review sections"] button')].find(item => item.textContent!.startsWith(name))!;
async function search(host: HTMLElement, text: string) {
  const box = host.querySelector<HTMLInputElement>('input[aria-label="Search run findings"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("run review: limits of a circuit simulation", () => {
  const limitedRun = { ...job, kind: "analog_simulation", status: "failed",
    artifacts: [{ name: "waveforms.csv", path: "runs/1/waveforms.csv", mediaType: "text/csv" }, { name: "checks.json", path: "runs/1/checks.json", mediaType: "application/json" }] } as unknown as Job;
  const report = { schemaVersion: 1, analysis: "transient", curves: "waveforms.csv", passed: false, skipped: ["Gain"], checks: [
    { name: "Output after one time constant", signal: "v(out)", unit: "V", value: 1.1378, minimum: 1.1, maximum: 1.17, passed: true, where: "at 1 us" },
    { name: "Highest supply current", signal: "i(vdd)", unit: "A", value: 0.00012, minimum: null, maximum: 0.0001, passed: false, where: "highest value from 0 s to 5 us" },
    { name: "Late value", signal: "v(out)", unit: "V", value: null, minimum: 1.7, maximum: null, passed: false, where: "at 9 us", problem: "outside the run, which goes from 0 s to 5 us" }] };

  it("says for each limit of a failed run in words what was measured, what is allowed and if it passed", async () => {
    const read = vi.fn().mockResolvedValue(new Response(JSON.stringify(report)));
    vi.stubGlobal("fetch", read);
    const host = await shown(limitedRun, { ...review, status: "failed" });
    expect(read).toHaveBeenCalledWith("/asic-1/runs/1/checks.json");
    const limits = host.querySelector('section[aria-label="Limits"]')!;
    expect(limits.querySelector("h3")!.textContent).toBe("Limits: 1 of 3 passed");
    const rows = [...limits.querySelectorAll("article")].map(item => item.textContent);
    expect(rows).toEqual([
      "Passed Output after one time constantValue 1.1378 V. Limits: 1.1 V to 1.17 V.v(out), at 1 us",
      "Failed Highest supply currentValue 120 µA. Limits: at most 100 µA.i(vdd), highest value from 0 s to 5 us",
      "Failed Late valueNo value: outside the run, which goes from 0 s to 5 us. Limits: at least 1.7 V.v(out), at 9 us",
      "Not checked GainThis limit belongs to another kind of analysis."]);
    expect(tab(host, "checks").textContent).toBe("checks 3");
    expect(host.textContent).not.toContain("This run has no list of checks.");
    await search(host, "supply");
    expect(limits.querySelectorAll("article")).toHaveLength(1);
    expect(limits.querySelector("h3")!.textContent).toBe("Limits: 1 of 3 passed");   // a search changes no result
  });

  it("says that the limits could not be read, and shows nothing for a run without limits", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("not found", { status: 404 })));
    const host = await shown(limitedRun, review);
    expect(host.querySelector('section[aria-label="Limits"] [role="alert"]')!.textContent).toContain("could not be read");
    expect(host.textContent).not.toContain("passed");
    await act(async () => root!.unmount()); root = null; document.body.innerHTML = "";
    const without = await shown(job, review);
    expect(without.querySelector('section[aria-label="Limits"]')).toBeNull();
    expect(without.textContent).toContain("This run has no list of checks.");
  });
});

describe("run review: messages that this version knows", () => {
  const line = { explanation: "The computer lets Magic open many files.", id: "magic-open-files", message: "WARNING: RLIMIT_NOFILE", path: "run/magic.log", line: 3, occurrences: 2 };
  const withKnown: RunFindings = { ...review,
    events: [{ severity: "warning", message: "[WARNING] a pin without a gate", step: "61-odb", path: "run/odb.log", line: 9, occurrences: 1 }],
    knownMessages: [{ ...line, step: "64-magic-drc" }, { ...line, step: "68-magic-spiceextraction" },
      { id: "netgen-command-names", explanation: "Two commands have old names.", message: "Warning: netgen command 'format'", step: "70-netgen-lvs", path: null, line: 1, occurrences: 1 }] };

  it("counts them beside the warnings and shows every line with one explanation for its group", async () => {
    const host = await shown(job, withKnown);
    expect(tab(host, "events").textContent).toBe("events 1 · 3 known");
    await act(async () => { tab(host, "events").click(); });
    const group = host.querySelector('section[aria-label="Messages from the tools that this version knows"]')!;
    expect(group.querySelector("h3")!.textContent).toBe("Messages from the tools that this version knows (3)");
    expect(group.closest("details")).toBeNull();   // always open
    const articles = [...group.querySelectorAll("article")];
    expect(articles).toHaveLength(2);
    expect(articles[0]!.textContent!.split(line.explanation)).toHaveLength(2);
    expect(articles[0]!.textContent).toContain("64-magic-drc · 2 occurrence(s)");
    expect(articles[0]!.textContent).toContain("68-magic-spiceextraction");
    expect(articles[0]!.querySelectorAll("button")).toHaveLength(2);
    expect(group.textContent).not.toContain("a pin without a gate");
    await search(host, "netgen");
    expect(group.querySelectorAll("article")).toHaveLength(1);
    expect(tab(host, "events").textContent).toBe("events 1 · 3 known");
  });

  it("says that the lines of one entry differ, and shows the first", async () => {
    const [first, ...rest] = withKnown.knownMessages!;
    const host = await shown(job, { ...withKnown, events: [{ ...withKnown.events[0]!, occurrences: 1069, alike: true }],
      knownMessages: [{ ...first!, occurrences: 4208, alike: true }, ...rest] });
    await act(async () => { tab(host, "events").click(); });
    expect(host.textContent).toContain("61-odb · 1069 lines of this kind, with other numbers or names. The first one:");
    expect(host.textContent).toContain("64-magic-drc · 4208 lines of this kind, with other numbers or names. The first one:");
    expect(host.textContent).toContain("70-netgen-lvs · 1 occurrence(s)");
  });

  it("works with a service that does not send the group", async () => {
    const host = await shown(job, { ...withKnown, knownMessages: undefined });
    expect(tab(host, "events").textContent).toBe("events 1");
    await act(async () => { tab(host, "events").click(); });
    expect(host.textContent).toContain("a pin without a gate");
    expect(host.textContent).not.toContain("this version knows");
  });
});
