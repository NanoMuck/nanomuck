// @vitest-environment jsdom
// W3c-A3 and the component half of W3c-A4 (docs/WAVEFORM_V2.md 5.10, INT-01): a waveform output is given a URL, never fetched as
// text; the size guard stays for text; an FST shows state M4 and is never fetched; Enter and double-click cross-probe once.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HTTP_BASE, api } from "../api/client";
import { viewFileName } from "../wave/state/persist";
import { TOKEN_HEADER } from "../api/token";
import type { Job, JobArtifact } from "../types";
import { VCD_2, click, installDom, uninstallDom, until } from "../wave/__tests__/doc-support";
import { OutputViewer, VIEWER_LIMIT_BYTES } from "./OutputViewer";
import { ProjectWaveViewer } from "./ProjectWaveViewer";
import type { WaveDocumentProps } from "../wave";

vi.mock("@monaco-editor/react", () => ({ default: (props: { value: string }) => <pre data-testid="editor">{props.value}</pre> }));

/** Every prop set the wrapper is given, so the tests see what the host passes; the real viewer is still drawn. */
const seen = vi.hoisted(() => ({ props: [] as unknown[] }));
vi.mock("./WaveformViewer", async (importOriginal) => {
  const real = await importOriginal<typeof import("./WaveformViewer")>();
  return { ...real, WaveformViewer: (props: WaveDocumentProps) => { seen.props.push(props); return <real.WaveformViewer {...props} />; } };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const job = { id: "sim-w3c000000001", kind: "simulation", status: "succeeded", projectRoot: "/p", projectName: "P", artifacts: [], logs: [] } as unknown as Job;
const output = (name: string, mediaType: string): { job: Job; artifact: JobArtifact } => ({ job, artifact: { name, mediaType, path: `.wafersmith/runs/${job.id}/${name}` } });

let root: Root | null = null;
let requests: { url: string; init?: RequestInit }[] = [];
let textReads = 0;
let answer: (url: string) => Response;

const viewUrl = (root: string, file: string) => `${HTTP_BASE}/api/v1/projects/file?root=${root}&path=waveform-views%2F${file}`;
/** A response that counts `text()` calls: the viewer's engine reads bytes (the stream), never the text. */
function counted(body: string, headers: Record<string, string> = {}): Response {
  const response = new Response(body, { headers: { "content-length": String(new TextEncoder().encode(body).length), ...headers } });
  const text = response.text.bind(response);
  response.text = () => { textReads++; return text(); };
  return response;
}

async function mount(element: React.ReactElement) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => { root!.render(element); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  return host;
}
const options = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('[role="option"]')];
const row = (host: HTMLElement, label: string) => options(host).find((o) => o.textContent === label)!;

beforeEach(() => {
  installDom();
  requests = []; textReads = 0; seen.props.length = 0;
  // W6: a document in a project also asks for its saved view (PER-01); there is none, so the route answers 404.
  answer = (url) => (url.includes("waveform-views") ? new Response('{"detail":"File not found"}', { status: 404 }) : counted(VCD_2));
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { requests.push({ url: String(url), init }); return answer(String(url)); }));
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null; document.body.innerHTML = ""; uninstallDom(); vi.unstubAllGlobals();
  delete (globalThis as { __SB_TOKEN__?: string }).__SB_TOKEN__;
});

it("a marker file shows its findings with their places, not a sentence about its type", async () => {
  const findings = vi.spyOn(api, "drcFindings").mockResolvedValue({ gds: "layout.gds", truncated: false, findings: [{ tool: "KLayout", rule: "m1.1", cell: "top", box: [1, 2, 1.05, 3], markers: "drc.lyrdb" }] });
  const onFinding = vi.fn(), target = output("drc.lyrdb", "application/xml");
  target.job = { ...target.job, id: "layout-0123456789ab" };
  const host = await mount(<OutputViewer target={target} descriptorPath="/p/p.nanomuck" onFinding={onFinding} />);
  expect(findings).toHaveBeenCalledWith("/p/p.nanomuck", "layout-0123456789ab");
  expect(host.textContent).toContain("KLayout m1.1");
  await act(async () => [...host.querySelectorAll("button")].find(item => item.textContent === "Open in KLayout")!.click());
  expect(onFinding).toHaveBeenCalledWith("layout.gds", expect.objectContaining({ rule: "m1.1" }));
  findings.mockRestore();
});

it("draws every layout file of a run, whatever its ending", async () => {
  vi.spyOn(api, "gdsInfo").mockReturnValue(new Promise(() => undefined));
  for (const name of ["layout.gds", "LAYOUT.GDS", "chip.gds2", "chip.oas"]) {
    const host = await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={output(name, "application/octet-stream")} />);
    expect(host.querySelector(`[aria-label="Layout viewer: ${name}"]`), name).not.toBeNull();
    await act(async () => root!.unmount());
    root = null;
  }
});

describe("W3c-A3 the output viewer feeds waveforms by URL", () => {
  it("W3c-A3: a .vcd gets a URL source, the text is never fetched and no ?view=true is sent", async () => {
    const target = output("wave.vcd", "application/vnd.vcd");
    const url = api.artifactUrl(job.id, target.artifact.path);
    const host = await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={target} />);
    const props = seen.props.at(-1) as WaveDocumentProps;
    expect(props.src).toEqual({ url, name: "wave.vcd", key: "wave.vcd" });
    expect(props.source).toBeUndefined();
    await until(() => options(host).length === 2);
    expect(options(host).map((o) => o.textContent)).toEqual(["clk", "count [3:0]"]);
    // One request for the file, made by the engine for its bytes; the only other one asks for the saved view (W6).
    await until(() => requests.length === 2);
    expect(requests.map((r) => r.url)).toEqual([url, viewUrl("%2Fp", "wave.vcd.sbview.json")]);
    expect(url).not.toContain("view=");
    expect(textReads).toBe(0);
    expect(host.textContent).not.toContain("Loading wave.vcd");
  });

  it("W3c-A3: Raw output reads the text of a waveform only when it is opened, and refuses it over the size limit", async () => {
    const target = output("wave.vcd", "application/vnd.vcd");
    const host = await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={target} />);
    await until(() => options(host).length === 2 && requests.length === 2); // the bytes, then the saved view (W6)
    expect(textReads).toBe(0);
    const toggle = document.querySelector<HTMLButtonElement>('button[aria-label="Raw output"]')!;
    await click(toggle);
    await until(() => host.querySelector('[aria-label="Raw output of wave.vcd"]') !== null);
    expect(host.querySelector("pre")!.textContent).toContain("$timescale 1ns $end");
    expect(textReads).toBe(1);
    expect(requests).toHaveLength(3);                                    // the viewer's bytes, the saved view, then the text on demand
    await click(toggle); await click(toggle);
    expect(requests).toHaveLength(3);                                    // read once
    await act(async () => root!.unmount());
    root = null; document.body.innerHTML = ""; requests = []; textReads = 0;
    const missing = answer;
    answer = (url) => (url.includes("waveform-views") ? missing(url) : counted(VCD_2, { "content-length": String(VIEWER_LIMIT_BYTES + 1) }));
    const big = await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={output("big.vcd", "application/vnd.vcd")} />);
    await click(document.querySelector<HTMLButtonElement>('button[aria-label="Raw output"]')!);
    await until(() => big.textContent!.includes("big.vcd is 64.0 MB, over the 64.0 MB the IDE loads."));
    expect(textReads).toBe(0);
  });

  it("W3c-A3: an .fst entry shows the FST state with Open in GTKWave and is never fetched", async () => {
    const opened = vi.fn();
    const target = output("wave.fst", "application/octet-stream");
    const host = await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={target} onOpenNative={opened} />);
    await until(() => host.textContent!.includes("wave.fst is an FST file"));
    expect(host.textContent).toContain("GTKWave opens FST.");
    const button = host.querySelector<HTMLButtonElement>('[data-action="gtkwave"]')!;
    expect(button.getAttribute("aria-disabled")).toBeNull();
    await click(button);
    expect(opened).toHaveBeenCalledWith("gtkwave", target.artifact.path);
    expect(requests).toEqual([]);
    // The same from the Explorer: no request, and no file link, because the raw route refuses an .fst.
    await act(async () => root!.unmount());
    root = null; document.body.innerHTML = "";
    const project = await mount(<ProjectWaveViewer root="/projects/counter" path="sim/wave.fst" />);
    await until(() => project.textContent!.includes("wave.fst is an FST file"));
    await click(document.querySelector<HTMLButtonElement>('button[aria-label="Raw output"]')!);
    expect(project.querySelector('[aria-label="Raw output"] a')).toBeNull();
    expect(requests).toEqual([]);
  });

  it("release-1: in the desktop app, Raw output beside Open in GTKWave gives the path and claims nothing the button contradicts", async () => {
    const desktop = window as { __TAURI_INTERNALS__?: unknown };
    desktop.__TAURI_INTERNALS__ = {};
    try {
      const target = output("wave.fst", "application/octet-stream");
      const host = await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={target} onOpenNative={vi.fn()} />);
      await until(() => host.textContent!.includes("wave.fst is an FST file"));
      expect(host.querySelector('[data-action="gtkwave"]')!.getAttribute("aria-disabled")).toBeNull();
      await click(document.querySelector<HTMLButtonElement>('button[aria-label="Raw output"]')!);
      const raw = host.querySelector('[role="region"][aria-label="Raw output"]')!;
      expect(raw.querySelector("a")).toBeNull();
      expect(raw.querySelector("code")!.textContent).toBe(`/p/${target.artifact.path}`);
      expect(raw.textContent).toContain("The file is at:");
      expect(raw.textContent).not.toMatch(/cannot open|another program|does not work/);
    } finally { delete desktop.__TAURI_INTERNALS__; }
  });

  it("in the desktop app, a project's own waveform names its place, and a file that a running build still writes names none", async () => {
    const desktop = window as { __TAURI_INTERNALS__?: unknown };
    desktop.__TAURI_INTERNALS__ = {};
    const showRaw = async (host: HTMLElement) => {
      await click(document.querySelector<HTMLButtonElement>('button[aria-label="Raw output"]')!);
      return host.querySelector('[role="region"][aria-label="Raw output"]')!;
    };
    try {
      const project = await showRaw(await mount(<ProjectWaveViewer root="/projects/counter" path="sim/wave.fst" />));
      expect(project.querySelector("code")!.textContent).toBe("/projects/counter/sim/wave.fst");
      await act(async () => root!.unmount());
      root = null; document.body.innerHTML = "";
      const target = output("wave.fst", "application/octet-stream");
      const live = await showRaw(await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={{ ...target, artifact: { ...target.artifact, path: "live/wave.fst" } }} />));
      expect(live.querySelector("code")).toBeNull();
      expect(live.textContent).not.toContain("The file is at:");
    } finally { delete desktop.__TAURI_INTERNALS__; }
  });

  it("W3c-A3: a text file over 64 MiB is still refused and its body is not read", async () => {
    answer = () => counted("short", { "content-length": String(VIEWER_LIMIT_BYTES + 1) });
    const host = await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={output("sim.log", "text/plain")} />);
    await until(() => host.textContent!.includes("too large to show here"));
    expect(host.querySelector('[data-testid="editor"]')).toBeNull();
    expect(textReads).toBe(0);
  });

  it("W3c-A3: an analog CSV over 64 MiB is plotted: the viewer reads it by URL, never as text (merge-2)", async () => {
    answer = (url) => (url.includes("waveform-views") ? new Response('{"detail":"File not found"}', { status: 404 })
      : counted("time,v(out)\n0,0\n1e-6,1\n2e-6,0\n", { "content-length": String(VIEWER_LIMIT_BYTES + 1) }));
    const target = output("waveforms.csv", "text/csv;profile=waveform");
    const host = await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={target} />);
    await until(() => host.textContent!.includes("v(out)"));
    expect(host.textContent).not.toContain("too large to show here");
    expect(requests.map((r) => r.url)).toContain(api.artifactUrl(job.id, target.artifact.path));
    expect(textReads).toBe(0);
  });

  it("W3c-A3: a project .vcd is read through the raw route, with the token in a header and never in the URL", async () => {
    const token = "ab".repeat(32);
    (globalThis as { __SB_TOKEN__?: string }).__SB_TOKEN__ = token;
    const request = api.rawFileRequest("/projects/counter", "sim/wave.vcd");
    expect(request.url).toContain("/api/v1/projects/raw?root=%2Fprojects%2Fcounter&path=sim%2Fwave.vcd");
    expect(request.url).not.toContain(token);
    expect(request.headers).toEqual({ [TOKEN_HEADER]: token });
    const host = await mount(<ProjectWaveViewer root="/projects/counter" path="sim/wave.vcd" />);
    await until(() => options(host).length === 2);
    await until(() => requests.length === 2);
    expect(requests.map((r) => r.url)).toEqual([request.url, viewUrl("%2Fprojects%2Fcounter", viewFileName("sim/wave.vcd"))]);
    expect(requests.some((r) => r.url.includes(token))).toBe(false);
    expect((seen.props.at(-1) as WaveDocumentProps).src).toEqual({ url: request.url, name: "wave.vcd", key: "sim/wave.vcd" });
    expect(textReads).toBe(0);
  });
});

describe("W3c-A4 (component half) cross-probe from the digital viewer", () => {
  it("W3c-A4: Enter and double-click call onProbe once with the path without the range; a single click only selects", async () => {
    const probe = vi.fn();
    const host = await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={output("wave.vcd", "application/vnd.vcd")} onProbe={probe} />);
    await until(() => options(host).length === 2);
    const bus = row(host, "count [3:0]");
    await click(bus, { detail: 1 });
    expect(bus.getAttribute("aria-selected")).toBe("true");
    expect(probe).not.toHaveBeenCalled();
    // A browser double click: two clicks, then dblclick.
    await click(bus, { detail: 1 });
    await click(bus, { detail: 2 });
    await act(async () => { bus.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, detail: 2 })); });
    expect(probe.mock.calls).toEqual([["top.count"]]);
    probe.mockClear();
    const clock = row(host, "clk");
    await click(clock, { detail: 1 });
    await act(async () => { clock.focus(); });
    await act(async () => { clock.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    expect(probe.mock.calls).toEqual([["top.clk"]]);
  });
});

describe("the saved view of a circuit simulation", () => {
  const csv = "time,v(out)\n0,0\n1e-3,1\n2e-3,0\n";
  const curves = (benchId: string) => ({ job: { ...job, kind: "analog_simulation", benchId } as unknown as Job, artifact: output("waveforms.csv", "text/csv; profile=waveform").artifact });
  const views = () => requests.map(r => r.url).filter(url => url.includes("waveform-views"));

  it("a saved view under the old name is found: runs of a drawing used to be recorded with the circuit file", async () => {
    answer = (url) => (url.includes("waveform-views") ? new Response("{}", { status: 404 }) : counted(csv));
    await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={curves("schematic/a.sch")} netlist="analog/a.cir" />);
    await until(() => views().length === 3);
    expect(views()).toEqual(["waveforms.csv#tran@schematic/a.sch", "waveforms.csv#tran@analog/a.cir", "waveforms.csv#tran"].map(key => viewUrl("%2Fp", viewFileName(key))));
  });

  it("a run of the circuit file asks for its own view and the one without a name", async () => {
    answer = (url) => (url.includes("waveform-views") ? new Response("{}", { status: 404 }) : counted(csv));
    await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={curves("analog/a.cir")} netlist="analog/a.cir" />);
    await until(() => views().length === 2);
    expect(views()).toEqual(["waveforms.csv#tran@analog/a.cir", "waveforms.csv#tran"].map(key => viewUrl("%2Fp", viewFileName(key))));
  });
});
