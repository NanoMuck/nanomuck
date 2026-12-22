// @vitest-environment jsdom
// W3c-A3 and the component half of W3c-A4 (docs/WAVEFORM_V2.md 5.10, INT-01): a waveform output is given a URL, never fetched as
// text; the size guard stays for text; an FST shows state M4 and is never fetched; Enter and double-click cross-probe once.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HTTP_BASE, api } from "../api/client";
import { viewFileName } from "../wave/state/persist";
import { TOKEN_HEADER } from "../api/token";
import { formatWhen } from "../ide/dates";
import type { Job, JobArtifact } from "../types";
import { VCD_2, click, installDom, uninstallDom, until } from "../wave/__tests__/doc-support";
import { OutputViewer, VIEWER_LIMIT_BYTES, layoutPicture } from "./OutputViewer";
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

it("opens the chip beside its layout in OpenROAD, when the build kept its database", async () => {
  vi.spyOn(api, "gdsInfo").mockReturnValue(new Promise(() => undefined));
  const onOpenNative = vi.fn(), target = output("chip_top.gds", "application/octet-stream"), database = output("chip_top.odb", "application/octet-stream").artifact;
  const show = async (artifacts: typeof target.job.artifacts) => mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={{ ...target, job: { ...target.job, artifacts } }} onOpenNative={onOpenNative} />);
  const button = () => document.querySelector<HTMLButtonElement>('button[aria-label="Open in OpenROAD"]');
  await show([target.artifact, database]);
  await act(async () => button()!.click());
  expect(onOpenNative).toHaveBeenCalledWith("openroad", database.path);
  await act(async () => root!.unmount()); root = null;
  await show([target.artifact]);
  expect(button()).toBeNull();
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
  it("W3c-A4: one click and Enter call onProbe once with the path without the range; a double click asks no second time", async () => {
    const probe = vi.fn();
    const host = await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={output("wave.vcd", "application/vnd.vcd")} onProbe={probe} />);
    await until(() => options(host).length === 2);
    const bus = row(host, "count [3:0]");
    await click(bus, { detail: 1 });
    expect(bus.getAttribute("aria-selected")).toBe("true");
    expect(probe.mock.calls).toEqual([["top.count"]]);
    probe.mockClear();
    // A browser double click: two clicks, then dblclick.
    await click(bus, { detail: 1 });
    await click(bus, { detail: 2 });
    await act(async () => { bus.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, detail: 2 })); });
    expect(probe.mock.calls).toEqual([["top.count"]]);
    probe.mockClear();
    const clock = row(host, "clk");
    // A click that adds a row or opens its menu chooses no signal to look for.
    await click(clock, { detail: 1, ctrlKey: true });
    await click(clock, { detail: 1, shiftKey: true });
    await act(async () => { clock.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
    expect(probe).not.toHaveBeenCalled();
    await act(async () => { clock.focus(); });
    await act(async () => { clock.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    expect(probe.mock.calls).toEqual([["top.clk"]]);
  });
});

describe("a circuit result over another run", () => {
  const run = (id: string, createdAt: string) => ({ ...job, id, kind: "analog_simulation", benchId: "analog/ota.cir", createdAt, artifacts: [{ name: "waveforms.csv", mediaType: "text/csv; profile=waveform", path: `.wafersmith/runs/${id}/waveforms.csv` }] }) as unknown as Job;
  const now = run("spice-2", "2026-12-22T14:30:07Z");
  beforeEach(() => {
    answer = (url) => (url.includes("waveform-views") ? new Response("{}", { status: 404 })
      : counted(url.includes("spice-1") ? "time,v(out)\n0,0\n1e-3,0.8\n" : "time,v(out)\n0,0\n1e-3,1\n"));
  });
  const more = () => document.querySelector<HTMLButtonElement>('button[data-tool="more"]')!;
  const overlay = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent!.startsWith("Overlay run..."))!;

  it("asks once for the runs of the project and draws the chosen one", async () => {
    const list = vi.spyOn(api, "listJobs").mockResolvedValue([now, run("spice-1", "2026-12-22T14:05:07Z")]);
    const host = await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={{ job: now, artifact: now.artifacts[0]! }} />);
    await until(() => host.textContent!.includes("v(out)"));
    await click(more()); await click(overlay());
    const picker = host.querySelector<HTMLElement>(".wave-run-picker")!;
    expect(picker.querySelectorAll("li")).toHaveLength(1);
    expect(picker.textContent).toContain(`SPICE simulation, ota.cir, ${formatWhen("2026-12-22T14:05:07Z")}`);
    await click(picker.querySelector("input")!); await click(picker.querySelector('[data-action="overlay"]')!);
    await until(() => host.querySelector('[data-run="run:spice-1/waveforms.csv"]')?.getAttribute("data-status") === "ready");
    expect(requests.map(r => r.url)).toContain(api.artifactUrl("spice-1", ".wafersmith/runs/spice-1/waveforms.csv"));
    expect(list.mock.calls).toEqual([["/p", { logs: 0 }]]);
    list.mockRestore();
  });

  it("a simulation of the drawing is compared with the newest run of the circuit by one button", async () => {
    const drawing = { ...run("postlayout-3", "2026-12-22T14:40:07Z"), kind: "post_layout_simulation", benchId: null } as unknown as Job;
    const list = vi.spyOn(api, "listJobs").mockResolvedValue([drawing, now, run("spice-1", "2026-12-22T14:05:07Z")]);
    const host = await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={{ job: drawing, artifact: drawing.artifacts[0]! }} />);
    const button = () => host.querySelector<HTMLElement>('[data-tool="compare"]');
    await until(() => button() !== null);
    await click(button()!);
    await until(() => host.querySelector('[data-run="run:spice-2/waveforms.csv"]')?.getAttribute("data-status") === "ready");
    expect([...host.querySelectorAll(".wave-run-chip")].map(chip => chip.textContent)).toEqual([
      `Drawing with wire capacitance, ${formatWhen("2026-12-22T14:40:07Z")} (reference)`, `Circuit: SPICE simulation, ota.cir, ${formatWhen("2026-12-22T14:30:07Z")}`]);
    expect(host.querySelectorAll(".wave-across tbody tr")).toHaveLength(2);
    list.mockRestore();
  });

  it("shows the result as before when the list of runs cannot be read", async () => {
    const list = vi.spyOn(api, "listJobs").mockRejectedValue(new Error("the service is away"));
    const host = await mount(<OutputViewer descriptorPath="C:/p/p.nanomuck" target={{ job: now, artifact: now.artifacts[0]! }} />);
    await until(() => host.textContent!.includes("v(out)"));
    expect(host.textContent).not.toContain("the service is away");
    await click(more());
    expect(overlay().getAttribute("aria-disabled")).toBe("true");
    list.mockRestore();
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

describe("the picture of a finished chip", () => {
  const run = ".nanomuck/runs/asic-1/design/runs/asic-1";
  const files = (...paths: string[]) => ({ id: "asic-1", artifacts: paths.map((path) => ({ path, name: path.split("/").at(-1)!, mediaType: "" })) });
  it("goes only with the finished chip file of the same run", () => {
    const chip = { path: `${run}/final/gds/chip_top.gds` };
    const whole = files(chip.path, `${run}/final/layout-preview.png`, `${run}/57-klayout-streamout/chip_top.gds`);
    expect(layoutPicture(whole, chip)).toContain(encodeURIComponent("layout-preview.png").slice(0, 14));
    expect(layoutPicture(whole, { path: `${run}/57-klayout-streamout/chip_top.gds` })).toBeUndefined(); // before the metal fill
    expect(layoutPicture(whole, { path: "layout/chip_top.gds" })).toBeUndefined();
    expect(layoutPicture(files(chip.path), chip)).toBeUndefined();
    expect(layoutPicture(files(chip.path, `${run}/final/gds/other.gds`, `${run}/final/layout-preview.png`), chip)).toBeUndefined(); // of which one?
  });
});
