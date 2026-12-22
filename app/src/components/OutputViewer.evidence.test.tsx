// @vitest-environment jsdom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import setupJson from "../ide/fixtures/runEvidenceSetup.json";
import holdJson from "../ide/fixtures/runEvidenceHold.json";
import type { Job, RunEvidence } from "../types";
import { evidenceArtifact } from "../ide/evidence";
import { OutputViewer, type OutputTarget } from "./OutputViewer";

// Monaco does not run in jsdom: a stand-in editor reports its mount the way the real one does, with an editor whose
// decoration, caret and scroll calls are recorded.
const monaco = vi.hoisted(() => {
  const collections: { items: unknown[]; clear: ReturnType<typeof vi.fn> }[] = [];
  const editor = {
    createDecorationsCollection: vi.fn((items: unknown[]) => { const collection = { items, clear: vi.fn() }; collections.push(collection); return collection; }),
    setPosition: vi.fn(), revealLineInCenter: vi.fn(), layout: vi.fn(),
  };
  class Range { constructor(readonly startLineNumber: number, readonly startColumn: number, readonly endLineNumber: number, readonly endColumn: number) {} }
  return { editor, collections, api: { Range } };
});
vi.mock("@monaco-editor/react", () => ({
  default: (props: { value: string; onMount?: (editor: unknown, api: unknown) => void }) => {
    useEffect(() => { props.onMount?.(monaco.editor, monaco.api); }, []); // eslint-disable-line react-hooks/exhaustive-deps
    return <pre data-testid="editor">{props.value}</pre>;
  },
}));
vi.mock("../api/client", () => ({
  api: { artifactUrl: (jobId: string, path: string) => `http://127.0.0.1:8765/api/v1/jobs/${jobId}/artifacts/${path}`, browserUrl: (url: string) => url },
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const setup = () => structuredClone(setupJson) as unknown as RunEvidence;
const hold = () => structuredClone(holdJson) as unknown as RunEvidence;
const job = { id: "asic-c1ns00000001", kind: "asic_flow", status: "failed", projectRoot: "/p", projectName: "P", artifacts: [], logs: [] } as unknown as Job;
const REPORT = Array.from({ length: 60 }, (_, index) => index === 42 ? "  -2.787961   slack (VIOLATED)" : `line ${index + 1}`).join("\n");
const target = (evidence?: RunEvidence): OutputTarget => ({ job, artifact: evidence ? evidenceArtifact(evidence) : { name: "max.rpt", path: setup().report!.path, mediaType: "text/plain" }, evidence });

let root: Root | null = null;
let fetched: string[] = [];
async function mount(element: React.ReactElement) {
  const host = document.createElement("div"); document.body.append(host);
  root = createRoot(host);
  await act(async () => { root!.render(element); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  return host;
}
const render = (next: React.ReactElement) => act(async () => { root!.render(next); await new Promise(resolve => setTimeout(resolve, 0)); });

beforeEach(() => {
  fetched = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => { fetched.push(url); return new Response(REPORT, { headers: { "content-length": String(REPORT.length) } }); }));
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 1; });
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null; document.body.innerHTML = ""; monaco.collections.length = 0; vi.clearAllMocks(); vi.unstubAllGlobals();
});

describe("a report opened from a finding", () => {
  it("shows the header and marks the line the tool's output names, scrolled into view", async () => {
    const host = await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={target(setup())} />);
    expect(fetched).toEqual([`http://127.0.0.1:8765/api/v1/jobs/asic-c1ns00000001/artifacts/${setup().report!.path}`]);
    expect(host.querySelector('[data-testid="editor"]')!.textContent).toBe(REPORT);
    expect(host.querySelector('[role="status"]')!.textContent).toBe("Highlighted line 43 of max.rpt.");
    expect(monaco.editor.createDecorationsCollection).toHaveBeenCalledTimes(1);
    const [item] = monaco.collections[0].items as { range: { startLineNumber: number; endLineNumber: number }; options: Record<string, unknown> }[];
    expect([item.range.startLineNumber, item.range.endLineNumber]).toEqual([43, 43]);
    expect(item.options).toMatchObject({ isWholeLine: true, className: "evidence-line", linesDecorationsClassName: "evidence-line-gutter" });
    expect(monaco.editor.setPosition).toHaveBeenCalledWith({ lineNumber: 43, column: 1 });
    expect(monaco.editor.revealLineInCenter).toHaveBeenCalledWith(43);
  });

  it("opens the report at the top and says so when no line could be identified", async () => {
    const none = { ...setup(), line: { number: null, text: null, confidence: "none" as const, how: null, reason: "No line matches." } };
    const host = await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={target(none)} />);
    expect(host.querySelector('[data-testid="editor"]')!.textContent).toBe(REPORT);
    expect(host.querySelector('[role="status"]')!.textContent).toBe("Opened the report; the exact line could not be identified reliably.");
    expect(monaco.editor.createDecorationsCollection).not.toHaveBeenCalled();
    expect(monaco.editor.revealLineInCenter).not.toHaveBeenCalled();
  });

  it("never marks a line of a report other than the one the evidence is about", async () => {
    const other = { ...target(setup()), artifact: { name: "min.rpt", path: ".wafersmith/runs/x/min.rpt", mediaType: "text/plain" } };
    await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={other} />);
    expect(monaco.editor.createDecorationsCollection).not.toHaveBeenCalled();
  });

  it("moves the mark when the same report is opened for another finding, and clears it for one without a line", async () => {
    await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={target(setup())} />);
    const first = monaco.collections[0];
    const sameReport = { ...hold(), report: { ...hold().report!, path: setup().report!.path } };
    const next = { ...target(sameReport), artifact: { name: "max.rpt", path: setup().report!.path, mediaType: "text/plain" } };
    await render(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={next} />);
    expect(first.clear).toHaveBeenCalledTimes(1);
    expect(monaco.collections).toHaveLength(2);
    expect((monaco.collections[1].items as { range: { startLineNumber: number } }[])[0].range.startLineNumber).toBe(44);
    const none = { ...next, evidence: { ...sameReport, line: { number: null, text: null, confidence: "none" as const, how: null, reason: "x" } } };
    await render(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={none} />);
    expect(monaco.collections[1].clear).toHaveBeenCalledTimes(1);
    expect(monaco.collections).toHaveLength(2);
  });

  it("shows only the header, and fetches nothing, when the run kept no report", async () => {
    const missing = { ...hold(), report: null, line: { number: null, text: null, confidence: "none" as const, how: null, reason: "No report of this finding was saved with the run." } };
    const host = await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={target(missing)} />);
    expect(fetched).toEqual([]);
    expect(host.querySelector('[data-testid="editor"]')).toBeNull();
    expect(host.querySelector(".output-evidence-only section.ev")).not.toBeNull();
    expect(host.querySelector('[role="status"]')!.textContent).toBe("No saved report belongs to this finding.");
  });

  it("offers the evidence of the other failed findings of the run, from the header", async () => {
    const onOpenEvidence = vi.fn();
    const host = await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={target(setup())} onOpenEvidence={onOpenEvidence} />);
    const button = [...host.querySelectorAll("button")].find(item => item.textContent === "Open evidence for Hold timing")!;
    await act(async () => { button.click(); });
    expect(onOpenEvidence).toHaveBeenCalledWith("asic-c1ns00000001", { step: "73-checker-holdviolations" });
  });

  it("leaves a report that was opened without evidence exactly as it was", async () => {
    const host = await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={target()} />);
    expect(host.querySelector(".output-text")).not.toBeNull();
    expect(host.querySelector(".output-text.evidence-view")).toBeNull();
    expect(host.querySelector("section.ev")).toBeNull();
    expect(monaco.editor.createDecorationsCollection).not.toHaveBeenCalled();
  });
});
