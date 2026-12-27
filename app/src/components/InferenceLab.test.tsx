// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { noteWrite } from "../api/written";
import { closeDoc, useDocRequest } from "../ide/docs";
import { unsavedWork } from "../ide/unsaved";
import { answerStart, startQuestion } from "../ide/startQuestion";
import { InferenceLab, type Props } from "./InferenceLab";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/* ------------------------------------------------------------------------------------------ fake daemon */

/*
 * A fake of the daemon's lab routes that answers in the shapes daemon/nanomuckd/inference_api.py produces
 * (app/src/ide/fixtures hold real answers; the ide tests read those): descriptor parameters with `id`, `choices`
 * as integers, `values` as a list, the summary's reference / simulation / resources / asic / verified blocks.
 */

const ROOT = "C:/work/lab";
const DESCRIPTOR_PATH = `${ROOT}/lab.sbproj`;
const REPORT = "generated/reference-report.json";
const VECTOR_FILES = ["generated/vectors.svh", "generated/weights.svh", REPORT];
const cyclesFor = (lanes: number) => Math.ceil(36 / lanes) * 4 + 2;           // 38 for 4 lanes, as in docs/INFERENCE_LAB.md
const cellsFor = (lanes: number) => 1000 + 100 * lanes;
const hashOf = (text: string) => text.replace(/[^a-z0-9]/gi, "a").padEnd(64, "e").slice(0, 64);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

function labDescriptor(freeLanes = false): Json {
  return {
    schemaVersion: 1,
    title: "Quantised inference lab",
    parameters: [
      { id: "SB_DATA_BITS", label: "Data bits", type: "int", unit: "bits", min: 4, max: 12, default: 8, description: "Signed width of activations and weights." },
      { id: "SB_ACC_BITS", label: "Accumulator bits", type: "int", unit: "bits", min: 12, max: 32, default: 24 },
      freeLanes
        ? { id: "SB_LANES", label: "Lanes", type: "int", unit: "MACs/cycle", min: 1, max: 36, default: 4 }
        : { id: "SB_LANES", label: "Lanes", type: "int", unit: "MACs/cycle", min: 1, max: 12, default: 4, choices: [1, 2, 4, 6, 12] },
      { id: "SB_ROWS", label: "Rows", type: "int", min: 4, max: 4, default: 4 },
      { id: "SB_COLS", label: "Columns", type: "int", min: 36, max: 36, default: 36 },
      { id: "SB_SHIFT", label: "Shift", type: "int", unit: "bits", min: 0, max: 16, default: 6 },
      { id: "SB_ROUND", label: "Rounding", type: "int", min: 0, max: 2, default: 1, choices: [0, 1, 2], description: "0 truncate, 1 half up, 2 nearest even." },
      { id: "SB_SAT", label: "Overflow", type: "int", min: 0, max: 1, default: 1, choices: [0, 1], description: "0 wraps, 1 saturates." },
      { id: "SB_OUT_BITS", label: "Output bits", type: "int", unit: "bits", min: 4, max: 12, default: 8 },
      { id: "SB_WEIGHT_MEM", label: "Weight memory", type: "int", min: 0, max: 1, default: 0, choices: [0, 1], description: "0 ROM, 1 weight RAM." },
    ],
    rules: [{ id: "lanes-divide-cols", expr: "SB_COLS % SB_LANES == 0", message: "Lanes ({SB_LANES}) must divide the {SB_COLS} columns." }],
    stages: [
      { id: "mac", label: "MAC", description: "The unchanged 8-bit lesson.", top: "inference_mac", testbench: "inference_mac_tb", files: ["src/inference_mac.sv", "tb/inference_mac_tb.sv"], parameters: [] },
      { id: "qmac", label: "Quantised MAC", description: "Precision, rounding and saturation.", top: "qmac", testbench: "qmac_tb", files: ["src/qmac.sv", "tb/qmac_tb.sv"],
        parameters: ["SB_DATA_BITS", "SB_ACC_BITS", "SB_ROUND", "SB_SAT"] },
      { id: "mv_accel", label: "Matrix-vector accelerator", description: "ROWS dot products over COLS inputs.", top: "mv_accel", testbench: "mv_accel_tb", files: ["src/mv_accel.sv", "tb/mv_accel_tb.sv"],
        defaults: { SB_ACC_BITS: 20 } },
    ],
    presets: [
      { id: "default", label: "Defaults", stage: "mv_accel", values: { SB_DATA_BITS: 8 } },
      { id: "narrow", label: "Narrow, saturating", description: "6-bit data and a 16-bit accumulator.", stage: "mv_accel", values: { SB_DATA_BITS: 6, SB_ACC_BITS: 16 } },
    ],
    scripts: [
      { id: "vectors", label: "Generate reference and vectors", path: "ref/gen_vectors.py", args: ["--quiet"], stages: ["qmac", "mv_accel"], timeoutSeconds: 90, outputs: VECTOR_FILES },
      { id: "train", label: "Retrain the model", path: "ref/train.py", outputs: ["model/weights.json"] },
    ],
    reference: { report: REPORT },
  };
}

type Kind = "script" | "simulation" | "synth" | "asic";
interface FakeJob { id: string; kind: Kind; target?: string; status: string; error: string | null; logs: string[]; artifacts: Json[]; outcome: "succeeded" | "failed" }
interface Call { method: string; path: string; body: Json }

class FakeDaemon {
  calls: Call[] = [];
  descriptor: Json = labDescriptor();
  stage: string | null = "mv_accel";
  defines: Record<string, string> = { SB_DATA_BITS: "8", SB_ACC_BITS: "20", SB_LANES: "4", SB_ROWS: "4", SB_COLS: "36", SB_SHIFT: "6", SB_ROUND: "1", SB_SAT: "1", SB_OUT_BITS: "8", SB_WEIGHT_MEM: "0" };
  labState: "ok" | "missing" | "invalid" = "ok";
  labWarnings: Json[] = [];
  runtime: Json = { type: "wsl", status: "available", detail: "WSL runtime ready" };
  labFailure: { status: number; detail: string } | null = null;
  summaryFailure: string | null = null;
  applyFailure: string | null = null;
  /** Files the lab's scripts write: path → SHA-256 when the file exists. */
  generated: Record<string, string | null> = { ...Object.fromEntries(VECTOR_FILES.map(path => [path, null])), "model/weights.json": hashOf("weights") };
  report: Json | null = null;
  simulation: Json | null = null;
  resources: Json[] = [];
  asic: Json | null = null;
  jobs = new Map<string, FakeJob>();
  outcomes: Partial<Record<Kind, "succeeded" | "failed">> = {};
  holds = new Map<Kind, boolean>();
  /** The daemon announces a finished job a moment before its record is on disk: this many summary reads still show the state from before the job ended. */
  lag = 0;
  /** What the overview says about the newest simulation: the test can print FAIL while the simulator ends well. */
  bench: Json = {};
  private lagging = 0;
  private before: Json | null = null;
  private counter = 0;

  hold(kind: Kind) { this.holds.set(kind, true); }
  release(kind: Kind) { this.holds.delete(kind); }
  posts(): string[] { return this.calls.filter(call => call.method === "POST").map(call => call.path); }
  starts(): string[] {
    return this.calls.filter(call => call.method === "POST" && /scripts\/run|simulations|synth-stats|flows\/asic/.test(call.path))
      .map(call => call.path.endsWith("synth-stats") ? `synth:${call.body.target}` : call.path.split("/").pop()!);
  }
  applies(): Call[] { return this.calls.filter(call => call.path === "/api/v1/inference/apply"); }
  lanes(): number { return Number(this.defines.SB_LANES); }

  private stageInfo(id: string | null): Json | undefined { return this.descriptor.stages.find((item: Json) => item.id === id); }
  private stageParameters(id: string | null): Json[] {
    const listed: string[] | undefined = this.stageInfo(id)?.parameters;
    return this.descriptor.parameters.filter((item: Json) => !listed || listed.includes(item.id));
  }
  /** `current_values` of the daemon: the project's define, else the stage default, else the parameter default. */
  values(): Json[] {
    return this.stageParameters(this.stage).map((parameter: Json) => {
      const raw = this.defines[parameter.id];
      return raw === undefined
        ? { id: parameter.id, value: this.stageInfo(this.stage)?.defaults?.[parameter.id] ?? parameter.default, source: "default", valid: true, message: null }
        : { id: parameter.id, value: Number(raw), source: "project", raw, valid: true, message: null };
    });
  }
  params(): Record<string, number> { return Object.fromEntries(this.values().map(item => [item.id, item.value])); }
  generatedFiles(): Json[] {
    const wanted = new Map<string, string | null>();
    for (const script of this.descriptor.scripts) for (const output of script.outputs) wanted.set(output, script.id);
    return [...wanted].map(([path, script]) => ({ path, script, exists: this.generated[path] !== null, bytes: this.generated[path] ? 120 : null, sha256: this.generated[path] }));
  }
  labResponse(): Json {
    const base = { labPath: "ai/inference-lab.json", warnings: this.labWarnings, ruleViolations: [] as Json[] };
    if (this.labState === "missing") return { ...base, present: false, sha256: null, descriptor: null, errors: [], stage: null, values: [], generated: [] };
    if (this.labState === "invalid") return { ...base, present: true, sha256: "b".repeat(64), descriptor: this.descriptor, errors: [{ path: "parameters.1.default", message: "default 99 is outside 12..32" }], stage: null, values: [], generated: [] };
    return { ...base, present: true, sha256: "a".repeat(64), descriptor: this.descriptor, errors: [], stage: this.stage, values: this.values(), generated: this.generatedFiles() };
  }
  paramsMatch(recorded: Record<string, number>): boolean {
    const current = this.params();
    return Object.keys(current).filter(name => name in recorded).every(name => recorded[name] === current[name]);
  }
  summaryResponse(): Json {
    return {
      stage: this.stage,
      params: this.params(),
      reference: { report: this.report, reportPath: REPORT, paramsMatch: this.report ? this.paramsMatch(this.report.params) : null, files: this.generatedFiles() },
      simulation: this.simulation ?? { jobId: null, status: "none", stale: false, staleReason: null, paramsMatch: null, result: null, error: null },
      resources: this.resources,
      asic: this.asic,
      verified: this.verifiedRows(),
    };
  }
  /** The daemon's own sentences, as far as the panel shows them. */
  verifiedRows(): Json[] {
    const row = (target: string, status: string, detail: string) => ({ target, status, detail });
    const sim = this.simulation;
    const rows = [!sim ? row("simulation", "not_performed", "No Verilator simulation has been run for this project.")
      : sim.status !== "succeeded" ? row("simulation", "not_performed", `The latest simulation ${sim.status}: ${sim.error}`)
      : sim.stale ? row("simulation", "not_performed", `The latest passing simulation is stale (${sim.staleReason}); run it again.`)
      : !sim.result ? row("simulation", "verified", "Verilator: the self-checking bench passed (it reports no SB_RESULT numbers).")
      : row("simulation", "verified", `Verilator: ${sim.result.vectors} vectors, 0 mismatches against the Python reference, for the recorded parameters (RTL simulation only).`)];
    for (const target of ["generic", "ice40", "xc7"]) {
      const found = this.resources.find(item => item.target === target);
      rows.push(!found ? row(`synthesis-${target}`, "not_performed", "No Yosys synthesis estimate has been run for this target.")
        : found.stale ? row(`synthesis-${target}`, "not_performed", `The last estimate is stale (${found.staleReason}); run it again.`)
        : row(`synthesis-${target}`, "estimate", `${found.cells} cells by Yosys technology mapping; an estimate: no placement, routing or timing, no vendor tool.`));
    }
    rows.push(!this.asic ? row("asic", "not_performed", "No LibreLane run has been recorded for this project.")
      : this.asic.accepted && this.asic.status === "succeeded" ? row("asic", "verified", "LibreLane finished and the build checks accepted it: build checks only, not a tapeout or signoff certification.")
      : row("asic", "not_performed", `The latest LibreLane run ${this.asic.status}.`));
    rows.push(row("fpga", "not_performed", "FPGA place and route, timing closure and board bring-up are not performed: there is no Vivado, Quartus or nextpnr integration. FPGA figures above are Yosys estimates."));
    rows.push(row("silicon", "not_performed", "Not applicable: this lab produces no silicon and no shuttle submission."));
    return rows;
  }

  /** The project descriptor as the daemon would hold it (the host's copy is compared with it on Apply). */
  projectDescriptor(): Json {
    const stage = this.stageInfo(this.stage) ?? this.descriptor.stages[0];
    return { schemaVersion: 1, name: "Inference Lab",
      design: { top: stage.top, sources: ["src/inference_mac.sv", "src/qmac.sv", "src/mv_accel.sv"], testbenches: ["tb/inference_mac_tb.sv", "tb/qmac_tb.sv", "tb/mv_accel_tb.sv"], defines: { ...this.defines } },
      simulation: { engine: "verilator", top: stage.testbench, trace: true } };
  }
  projectInfo(): Json { return { root: ROOT, descriptorPath: DESCRIPTOR_PATH, descriptor: this.projectDescriptor() }; }

  /** What the daemon records when a job ends (the lab's evidence). */
  record(job: FakeJob) {
    const params = this.params();
    const lanes = this.lanes();
    const at = "2026-11-23T10:00:00Z";
    if (job.kind === "script" && job.outcome === "succeeded") {
      for (const path of VECTOR_FILES) this.generated[path] = hashOf(path);
      this.report = {
        tool: "qref.py", params, vectors: 44, images: 24,
        files: Object.fromEntries(VECTOR_FILES.slice(0, 2).map(path => [path, hashOf(path)])),
        accuracy: { float: { correct: 23, total: 24 }, quantised: { correct: 22, total: 24 } },
        predicted: { cyclesPerInference: cyclesFor(lanes), loadCycles: 0, totalCycles: cyclesFor(lanes) * 44, formula: "ROWS * ceil(COLS / LANES) + 2" },
      };
    }
    if (job.kind === "simulation") {
      const failed = job.outcome === "failed";
      this.simulation = { jobId: job.id, status: job.outcome, stale: false, staleReason: null, paramsMatch: true, error: failed ? "Verilator simulation failed" : null, completedAt: at,
        result: { bench: "mv_accel_tb", vectors: 44, mismatches: failed ? 3 : 0, cycles_per_inference: cyclesFor(lanes), load_cycles: 0, total_cycles: cyclesFor(lanes) * 44, ovf: 0, sat: 3, params,
          ...(failed ? { first_mismatch: { vector: 17, expected: 2, got: 1, detail: "class output" } } : {}) } };
    }
    if (job.kind === "synth" && job.outcome === "succeeded") {
      const target = job.target!;
      const synthesis = { generic: "synth -flatten -top mv_accel", ice40: "synth_ice40 -top mv_accel", xc7: "synth_xilinx -family xc7 -flatten -noiopad -noclkbuf -top mv_accel" }[target];
      const luts = target !== "generic";
      const record = {
        target, jobId: job.id, status: "succeeded", stale: false, staleReason: null, top: "mv_accel", cells: cellsFor(lanes),
        byType: luts ? { SB_LUT4: 600, SB_DFF: 300 } : { "$_AND_": 400, "$_DFF_P_": 700 },
        summary: luts ? { logicCells: 600, flipFlops: 300, carryCells: 0, memoryCells: 0, dspCells: 0, otherCells: 0, logicKind: "LUTs" } : { logicCells: 400, flipFlops: 700, logicKind: "gates" },
        areaUm2: null,
        provenance: {
          tool: "Yosys", version: "Yosys 0.62", statCreator: "Yosys 0.62",
          command: `read_verilog -sv -DSB_LANES=${lanes} "src/mv_accel.sv"\nhierarchy -check -top mv_accel\n${synthesis}\ntee -q -o "stat.json" stat -json\n`,
          commandLine: ["yosys", "-Q", "-T", "-s", `.wafersmith/runs/${job.id}/synth.ys`], synthesis, mapping: `${target} cells`,
          defines: { ...this.defines }, includeDirs: ["src"], sourceHashes: { "src/mv_accel.sv": "c".repeat(64) }, ranAt: at,
          scope: "estimate", notIncluded: `Yosys ${target} estimate: not placed, not timed.`,
        },
        error: null,
      };
      this.resources = [...this.resources.filter(item => item.target !== target), record];
    }
    if (job.kind === "asic") {
      const ok = job.outcome === "succeeded";
      this.asic = { jobId: job.id, status: job.outcome, accepted: ok, areaUm2: ok ? 6761.48 : null, wns: ok ? 5.44 : null, cellCount: ok ? 1803 : null, stale: false, staleReason: null, error: ok ? null : "Build not accepted." };
    }
  }
  /** Seeds every record for the applied parameters (or for `lanes`), as if all steps had run. */
  seedAll(overrides: { lanes?: number } = {}) {
    const keep = this.defines.SB_LANES;
    if (overrides.lanes !== undefined) this.defines.SB_LANES = String(overrides.lanes);
    for (const [kind, target] of [["script"], ["simulation"], ["synth", "generic"], ["synth", "ice40"], ["synth", "xc7"]] as [Kind, string?][]) {
      const job: FakeJob = { id: `${kind === "synth" ? "synth" : kind === "script" ? "script" : "sim"}-seed${target ? `-${target}` : ""}`, kind, target, status: "succeeded", error: null, logs: [], artifacts: [], outcome: "succeeded" };
      this.jobs.set(job.id, job);
      this.record(job);
    }
    this.defines.SB_LANES = keep;
  }
  markStale(reason: string) {
    for (const item of [this.simulation, ...this.resources, this.asic]) if (item) Object.assign(item, { stale: true, staleReason: reason });
  }

  private job(kind: Kind, target?: string): FakeJob {
    const id = `${kind === "synth" ? "synth" : kind === "script" ? "script" : kind === "simulation" ? "sim" : "asic"}-${++this.counter}`;
    const job: FakeJob = { id, kind, target, status: "running", error: null, logs: [], artifacts: [], outcome: this.outcomes[kind] ?? "succeeded" };
    this.jobs.set(id, job);
    return job;
  }
  private view(job: FakeJob): Json {
    const versions = { script: { python3: "Python 3.12.3" }, simulation: { verilator: "Verilator 5.020 2024-01-01" }, synth: { yosys: "Yosys 0.62" }, asic: { librelane: "LibreLane v3.0.14" } }[job.kind];
    return { id: job.id, kind: job.kind === "simulation" ? "simulation" : "digital_verification", status: job.status, stage: job.status === "running" ? "working" : "complete", progress: 0, projectRoot: ROOT, projectName: "Lab",
      createdAt: "2026-11-23T10:00:00Z", startedAt: "2026-11-23T10:00:00Z", completedAt: job.status === "running" ? null : "2026-11-23T10:00:05Z", commands: [], toolVersions: versions,
      logs: job.logs, artifacts: job.artifacts, stages: [], metrics: null, generatedConfig: null, error: job.error, errorDetails: null };
  }
  private finish(job: FakeJob) {
    if (job.status !== "running") return;
    job.status = job.outcome;
    if (job.outcome === "failed") {
      job.error = job.kind === "simulation" ? "Verilator simulation failed" : `${job.kind} job failed`;
      job.logs = job.kind === "simulation" ? ["%Warning-WIDTH: tb/mv_accel_tb.sv:12: width", "%Error: tb/mv_accel_tb.sv:97: Verilog $fatal: 3 mismatches", "make: *** [Vtop] Error 1"] : ["Traceback (most recent call last):", "ValueError: parameter out of range"];
    }
    if (job.kind === "simulation") job.artifacts = [{ name: "sb-result.json", path: `.wafersmith/runs/${job.id}/sb-result.json`, mediaType: "application/json" }, { name: "mv_accel.vcd", path: `.wafersmith/runs/${job.id}/mv_accel.vcd`, mediaType: "application/vnd.vcd" }];
    if (this.lag > 0) { this.before = this.summaryResponse(); this.lagging = this.lag; }
    this.record(job);
  }

  reply(body: Json, status = 200): Response {
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return { ok: status < 400, status, statusText: status === 404 ? "Not Found" : status >= 500 ? "Internal Server Error" : "OK", json: async () => JSON.parse(text), text: async () => text } as unknown as Response;
  }

  handle = async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    const path = url.pathname;
    this.calls.push({ method, path, body });
    if (init?.signal?.aborted) { const error = new Error("aborted"); error.name = "AbortError"; throw error; }
    if (method === "GET" && path === "/api/v1/inference/lab") return this.labFailure ? this.reply({ detail: this.labFailure.detail }, this.labFailure.status) : this.reply(this.labResponse());
    if (method === "GET" && path === "/api/v1/inference/summary") {
      if (this.summaryFailure) return this.reply({ detail: this.summaryFailure }, 500);
      if (this.lagging > 0 && this.before) { this.lagging--; return this.reply(this.before); }
      return this.reply(this.summaryResponse());
    }
    if (method === "GET" && path === "/api/v1/projects/overview") return this.reply({ runs: [], problems: [], results: this.simulation ? [{ kind: "simulation", label: "RTL simulation", state: this.simulation.status === "succeeded" ? "passed" : "failed", checked: true, detail: "", job: this.simulation.jobId, ...this.bench }] : [] });
    if (method === "GET" && path === "/api/v1/health") return this.reply({ status: "ok", daemon: "nanomuckd", version: "test", apiVersion: 1, uptimeSeconds: 1, runtime: this.runtime });
    if (method === "POST" && path === "/api/v1/inference/apply") {
      if (this.applyFailure) return this.reply({ detail: this.applyFailure }, 400);
      if (body.expectedDescriptor && JSON.stringify(body.expectedDescriptor) !== JSON.stringify(this.projectDescriptor())) return this.reply({ detail: "Project settings changed on disk. Reload before applying." }, 400);
      const keep = this.defines;
      this.stage = body.stage;
      this.defines = {};
      for (const parameter of this.stageParameters(this.stage)) {
        const value = body.values[parameter.id] ?? (keep[parameter.id] !== undefined ? Number(keep[parameter.id]) : this.stageInfo(this.stage)?.defaults?.[parameter.id] ?? parameter.default);
        this.defines[parameter.id] = String(value);
      }
      return this.reply(this.projectInfo());
    }
    if (method === "POST" && path === "/api/v1/scripts/run") return this.reply(this.view(this.job("script")));
    if (method === "POST" && path === "/api/v1/simulations") return this.reply(this.view(this.job("simulation")));
    if (method === "POST" && path === "/api/v1/engineering/synth-stats") return this.reply(this.view(this.job("synth", body.target)));
    if (method === "POST" && path === "/api/v1/flows/asic") return this.reply(this.view(this.job("asic")));
    if (method === "POST" && path === "/api/v1/projects/handoff") return this.reply({ path: "exports/handoff.zip", readyForTapeout: false, files: 4, sha256: "d".repeat(64) });
    const cancel = /^\/api\/v1\/jobs\/([^/]+)\/cancel$/.exec(path);
    if (method === "POST" && cancel) { const job = this.jobs.get(cancel[1]); if (job) job.status = "cancelled"; return this.reply(this.view(job!)); }
    const artifact = /^\/api\/v1\/jobs\/([^/]+)\/artifacts\/(.+)$/.exec(path);
    if (method === "GET" && artifact) return this.reply(JSON.stringify(this.simulation?.result ?? {}));
    const poll = /^\/api\/v1\/jobs\/([^/]+)$/.exec(path);
    if (method === "GET" && poll) {
      const job = this.jobs.get(poll[1]);
      if (!job) return this.reply({ detail: "Job not found" }, 404);
      if (!this.holds.get(job.kind)) this.finish(job);
      return this.reply(this.view(job));
    }
    return this.reply({ detail: `Unexpected request ${method} ${path}` }, 404);
  };
}

/* ------------------------------------------------------------------------------------------ test helpers */

let daemon: FakeDaemon;
let root: Root | null = null;
let host: HTMLElement;

async function waitFor(assertion: () => void, timeout = 4000) {
  const end = Date.now() + timeout;
  for (;;) {
    try { assertion(); return; } catch (error) { if (Date.now() > end) throw error; }
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  }
}
/** The host's view of the project, as the fake daemon holds it now. */
const projectOf = () => daemon.projectInfo();
async function mount(props: Partial<Props> = {}, waitForLab = true) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const all: Props = { project: projectOf(), pollMs: 1, ...props };
  await act(async () => { root!.render(<InferenceLab {...all} />); });
  if (waitForLab) {
    await waitFor(() => expect(host.querySelector("[data-param]")).not.toBeNull());
    await waitFor(() => expect(host.textContent).not.toContain("Reading the recorded results"));     // evidence loaded too
  }
  return all;
}
async function remount(props: Partial<Props>) { await act(async () => root!.unmount()); root = null; host.remove(); return mount(props); }
const click = async (element: Element | null | undefined) => { expect(element).toBeTruthy(); await act(async () => { (element as HTMLElement).click(); }); };
const button = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`) ?? [...host.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent?.trim() === name) ?? null;
const field = (name: string) => host.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-param="${name}"]`)!;
async function type(element: HTMLInputElement | HTMLSelectElement, value: string) {
  await act(async () => {
    const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}
const badge = (selector: string) => host.querySelector(`${selector} .il-badge`)?.textContent?.trim();
const step = (name: string) => `[data-step="${name}"]`;
const card = (name: string) => host.querySelector(`[aria-label="${name}"]`)!;
const sweepButton = () => [...host.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent?.trim().startsWith("Run sweep"))!;
const presetSelect = () => [...host.querySelectorAll<HTMLSelectElement>("select")].find(select => [...select.options].some(option => option.value === "narrow"))!;
/** Running a project script asks first: this is the user's yes. */
const confirmScript = async () => { await click(host.querySelector('[role="alertdialog"] button.il-primary')); };

beforeEach(() => {
  daemon = new FakeDaemon();
  vi.stubGlobal("fetch", vi.fn(daemon.handle));
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

/* ------------------------------------------------------------------------------------------ rendering */

describe("rendering from the lab descriptor", () => {
  it("shows the stages, typed parameters with ranges and units, fixed values and presets", async () => {
    await mount();
    expect(host.querySelector('section[aria-label="Inference lab"]')).not.toBeNull();
    const radios = [...host.querySelectorAll<HTMLInputElement>('[role="radiogroup"] input[type="radio"]')];
    expect(radios.map(radio => radio.getAttribute("aria-label"))).toEqual(["MAC", "Quantised MAC", "Matrix-vector accelerator"]);
    expect(radios.find(radio => radio.checked)!.value).toBe("mv_accel");
    expect(host.textContent).toContain("In the project now.");

    const lanes = field("SB_LANES") as HTMLSelectElement;
    expect(lanes.tagName).toBe("SELECT");
    expect([...lanes.options].map(option => option.value)).toEqual(["1", "2", "4", "6", "12"]);
    expect(lanes.value).toBe("4");
    const shift = field("SB_SHIFT") as HTMLInputElement;
    expect([shift.type, shift.inputMode, shift.value]).toEqual(["text", "numeric", "6"]); // a number field would drop a comma
    expect(host.querySelector('label[for="il-param-SB_SHIFT"]')!.textContent).toContain("Shift");
    expect(host.textContent).toContain("Range 0 to 16 bits · default 6");
    expect(host.textContent).toContain("One of 1, 2, 4, 6, 12 · default 4");
    const rounding = field("SB_ROUND") as HTMLSelectElement;
    expect([...rounding.options].map(option => option.textContent)).toEqual(["0", "1", "2"]);
    expect(host.querySelector("#il-param-SB_ROUND-hint")!.textContent).toContain("0 truncate, 1 half up, 2 nearest even.");   // the descriptor's own description explains the values
    expect(field("SB_COLS").tagName).toBe("OUTPUT");                                   // fixed by the model: read-only
    expect(field("SB_COLS").textContent).toBe("36");
    expect(host.textContent).toContain("Fixed by the model");
    expect((field("SB_ACC_BITS") as HTMLInputElement).value).toBe("20");               // the project's value (stage 3's own default is 20)
    expect([...presetSelect().options].map(option => option.textContent)).toEqual(["Custom values", "Defaults", "Narrow, saturating"]);
    expect(presetSelect().value).toBe("default");                                      // the applied values are the "Defaults" preset
    expect(button("Apply to project")!.disabled).toBe(true);                           // nothing to apply
    expect(host.textContent).toContain("The project matches these values.");
  });

  it("switches the parameters with the stage and keeps what the unchanged first stage says", async () => {
    await mount();
    await click(host.querySelector('input[aria-label="Quantised MAC"]'));
    expect(["SB_DATA_BITS", "SB_ACC_BITS", "SB_ROUND", "SB_SAT"].every(name => field(name))).toBe(true);
    expect(host.querySelector('[data-param="SB_LANES"]')).toBeNull();
    expect((field("SB_ACC_BITS") as HTMLInputElement).value).toBe("24");               // stage 2 default, not stage 3's 20
    expect(button("Apply to project")!.disabled).toBe(false);                          // another stage needs Apply
    await click(host.querySelector('input[aria-label="MAC"]'));
    expect(host.querySelector("[data-param]")).toBeNull();
    expect(host.textContent).toContain("MAC has no editable parameters");
  });

  it("fills the fields from a preset without touching the project", async () => {
    await mount();
    await type(presetSelect(), "narrow");
    expect((field("SB_DATA_BITS") as HTMLInputElement).value).toBe("6");
    expect((field("SB_ACC_BITS") as HTMLInputElement).value).toBe("16");
    expect(host.textContent).toContain("6-bit data and a 16-bit accumulator.");
    expect(host.textContent).toContain("Not applied yet");
    expect(daemon.posts()).toEqual([]);
  });

  it("shows the descriptor's own notes and the project's invalid values", async () => {
    daemon.labWarnings = [{ path: "stages.2.files", message: "tb/mv_accel_tb.sv is not in design.sources, design.testbenches or design.includeDirs" }];
    await mount();
    expect(host.querySelector('[aria-label="Notes on the lab descriptor"]')!.textContent).toContain("stages.2.files: tb/mv_accel_tb.sv is not in design.sources");
  });
});

describe("parameter validation", () => {
  it("marks out-of-range and non-numeric entries with the reason and blocks Apply", async () => {
    await mount();
    await type(field("SB_DATA_BITS"), "13");
    expect(field("SB_DATA_BITS").getAttribute("aria-invalid")).toBe("true");
    expect(host.querySelector("#il-param-SB_DATA_BITS-error")!.textContent).toBe("Data bits must be at most 12 bits.");
    expect(field("SB_DATA_BITS").getAttribute("aria-describedby")).toContain("il-param-SB_DATA_BITS-error");
    expect(button("Apply to project")!.disabled).toBe(true);
    expect(host.textContent).toContain("Fix the marked parameters to apply.");
    await type(field("SB_SHIFT"), "");
    expect(host.querySelector("#il-param-SB_SHIFT-error")!.textContent).toBe("Shift needs a whole number.");
    await type(field("SB_DATA_BITS"), "3");
    expect(host.querySelector("#il-param-SB_DATA_BITS-error")!.textContent).toBe("Data bits must be at least 4 bits.");
    await type(field("SB_DATA_BITS"), "8");
    await type(field("SB_SHIFT"), "7");
    expect(host.querySelector('[role="alert"].il-error')).toBeNull();
    expect(button("Apply to project")!.disabled).toBe(false);
  });

  it("applies the descriptor's rule that lanes divide the columns", async () => {
    daemon.descriptor = labDescriptor(true);
    await mount();
    await type(field("SB_LANES"), "5");
    expect(host.querySelector("#il-param-SB_LANES-error")!.textContent).toBe("Lanes (5) must divide the 36 columns. (SB_COLS % SB_LANES == 0)");
    expect(button("Apply to project")!.disabled).toBe(true);
    await type(field("SB_LANES"), "9");
    expect(host.querySelector("#il-param-SB_LANES-error")).toBeNull();
    expect(button("Apply to project")!.disabled).toBe(false);
  });
});

describe("apply", () => {
  it("posts the stage and the editable values with the host's copy of the project, then shows the project as applied", async () => {
    const onProjectChanged = vi.fn();
    const beforeAction = vi.fn(async () => undefined);
    await mount({ onProjectChanged, beforeAction });
    const before = daemon.projectDescriptor();
    await type(field("SB_SHIFT"), "7");
    expect(field("SB_SHIFT").closest(".il-param")!.textContent).toContain("applied value 6");
    expect(host.textContent).toContain("Runs use the project as saved.");
    await click(button("Apply to project"));
    await waitFor(() => expect(daemon.posts()).toEqual(["/api/v1/inference/apply"]));
    expect(daemon.applies()[0].body).toEqual({ descriptorPath: DESCRIPTOR_PATH, stage: "mv_accel", expectedDescriptor: before,
      values: { SB_DATA_BITS: 8, SB_ACC_BITS: 20, SB_LANES: 4, SB_SHIFT: 7, SB_ROUND: 1, SB_SAT: 1, SB_OUT_BITS: 8, SB_WEIGHT_MEM: 0 } });   // the fixed rows and columns are not sent
    await waitFor(() => expect(host.textContent).toContain("Applied Matrix-vector accelerator to the project (SB_SHIFT)"));
    expect(host.textContent).toContain("marked stale until you run the steps again");
    expect((field("SB_SHIFT") as HTMLInputElement).value).toBe("7");
    expect(button("Apply to project")!.disabled).toBe(true);
    expect(beforeAction).toHaveBeenCalledTimes(1);
    expect(onProjectChanged).toHaveBeenCalledWith(expect.objectContaining({ descriptorPath: DESCRIPTOR_PATH, descriptor: expect.objectContaining({ design: expect.objectContaining({ defines: expect.objectContaining({ SB_SHIFT: "7" }) }) }) }));
  });

  it("writes the selected stage", async () => {
    await mount();
    const before = daemon.projectDescriptor();
    await click(host.querySelector('input[aria-label="Quantised MAC"]'));
    await click(button("Apply to project"));
    await waitFor(() => expect(daemon.posts()).toEqual(["/api/v1/inference/apply"]));
    expect(daemon.applies()[0].body).toEqual({ descriptorPath: DESCRIPTOR_PATH, stage: "qmac", expectedDescriptor: before,
      values: { SB_DATA_BITS: 8, SB_ACC_BITS: 24, SB_ROUND: 1, SB_SAT: 1 } });
    await waitFor(() => expect(host.textContent).toContain("In the project now."));
    expect((host.querySelector('input[aria-label="Quantised MAC"]') as HTMLInputElement).checked).toBe(true);
  });

  it("sends no copy of the project when the host passed none", async () => {
    await mount({ project: { root: ROOT, descriptorPath: DESCRIPTOR_PATH } });
    await type(field("SB_SHIFT"), "7");
    await click(button("Apply to project"));
    await waitFor(() => expect(daemon.applies()).toHaveLength(1));
    expect(daemon.applies()[0].body).not.toHaveProperty("expectedDescriptor");
  });

  it("tells the window while a value or a stage is chosen and not applied", async () => {
    const listed = () => unsavedWork("inference").length > 0;
    await mount();
    expect(listed()).toBe(false);
    await type(field("SB_SHIFT"), "7");
    expect(unsavedWork("inference")).toEqual(["Inference lab settings"]);
    await click(button("Discard changes"));
    expect(listed()).toBe(false);
    await click(host.querySelector('input[aria-label="Quantised MAC"]'));
    expect(listed()).toBe(true);
    await type(field("SB_ACC_BITS"), "30");
    await click(host.querySelector('input[aria-label="Matrix-vector accelerator"]'));
    expect(button("Discard changes")!.disabled).toBe(true);
    expect(listed()).toBe(true);                                                       // the 30 of the other stage is still only here
    daemon.stage = null;                                                               // a project that is set to no stage yet
    await act(async () => root!.unmount()); host.remove();
    await mount({}, false);
    await waitFor(() => expect(host.textContent).toContain("MAC has no editable parameters"));
    expect(button("Apply to project")!.disabled).toBe(false);
    expect(listed()).toBe(false);                                                      // nobody typed or chose anything
  });

  it("shows the daemon's refusal and keeps the typed values", async () => {
    daemon.applyFailure = "Cannot apply stage mv_accel: SB_LANES: 5 is not one of 1, 2, 4, 6, 12";
    await mount();
    await type(field("SB_SHIFT"), "7");
    await click(button("Apply to project"));
    await waitFor(() => expect(host.querySelector('[role="alert"].il-notice')!.textContent).toBe("Cannot apply stage mv_accel: SB_LANES: 5 is not one of 1, 2, 4, 6, 12"));
    expect((field("SB_SHIFT") as HTMLInputElement).value).toBe("7");
    expect(button("Discard changes")!.disabled).toBe(false);
    await click(button("Discard changes"));
    expect((field("SB_SHIFT") as HTMLInputElement).value).toBe("6");
  });

  it("reloads the project when the file changed on disk since the host read it, instead of overwriting it", async () => {
    const onProjectChanged = vi.fn();
    const outdated = { ...projectOf(), descriptor: { ...daemon.projectDescriptor(), name: "Edited elsewhere" } };
    await mount({ project: outdated, onProjectChanged });
    await type(field("SB_SHIFT"), "7");
    const labReads = daemon.calls.filter(call => call.path === "/api/v1/inference/lab").length;
    await click(button("Apply to project"));
    await waitFor(() => expect(host.querySelector('[role="alert"].il-notice')!.textContent).toContain("Project settings changed on disk. Reload before applying."));
    expect(host.querySelector('[role="alert"].il-notice')!.textContent).toContain("The lab reloaded the project from disk");
    expect(onProjectChanged).toHaveBeenCalledWith(null);                               // the host reopens the file
    expect(daemon.calls.filter(call => call.path === "/api/v1/inference/lab").length).toBe(labReads + 1);
    expect(daemon.defines.SB_SHIFT).toBe("6");                                         // nothing was written
  });

  it("does not run anything with unapplied changes and says why", async () => {
    await mount();
    await type(field("SB_SHIFT"), "7");
    for (const name of ["Run step 1: Generate reference and vectors", "Run step 2: Simulate (Verilator)", "Run step 3: Yosys generic estimate", "Run step 4: ASIC build", "Run steps 1 to 3 in order"]) {
      expect(button(name)!.disabled, name).toBe(true);
    }
    expect(host.textContent).toContain("Apply the parameter changes first: runs use the project as saved.");
  });

  it("lets the host veto a run (for example when saving the editor fails)", async () => {
    const beforeAction = vi.fn(async () => { throw new Error("Could not save counter.sv"); });
    await mount({ beforeAction });
    await click(button("Run step 1: Generate reference and vectors"));
    await confirmScript();
    await waitFor(() => expect(host.querySelector('[role="alert"].il-notice')!.textContent).toBe("Could not save counter.sv"));
    expect(daemon.posts()).toEqual([]);
    expect(button("Run step 1: Generate reference and vectors")!.disabled).toBe(false);   // not stuck busy
  });
});

/* ------------------------------------------------------------------------------------------ running */

describe("run steps", () => {
  it("runs steps 1 to 3 in order, showing each status change, and reads the recorded evidence", async () => {
    await mount();
    expect(badge(step("reference"))).toBe("Not run");
    expect(badge(step("simulate"))).toBe("Not run");
    expect(button("Run step 2: Simulate (Verilator)")!.disabled).toBe(true);
    expect(host.querySelector(`${step("simulate")} .il-blocked`)!.textContent).toContain("Step 1 first");

    daemon.hold("script");
    await click(button("Run steps 1 to 3 in order"));
    expect(daemon.posts()).toEqual([]);                                                // the script is not started before the answer
    await confirmScript();
    await waitFor(() => expect(badge(step("reference"))).toBe("Running"));
    expect(daemon.starts()).toEqual(["run"]);                                          // only step 1 has started
    expect(host.querySelector(".il-live")!.textContent).toContain("Running: the steps in order");
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(button("Run steps 1 to 3 in order")!.disabled).toBe(true);                  // one operation at a time
    expect(badge(step("simulate"))).toBe("Not run");

    daemon.release("script");
    await waitFor(() => expect(badge(`${step("estimates")} [data-target="xc7"]`)).toBe("Estimate"));
    expect(daemon.starts()).toEqual(["run", "simulations", "synth:generic", "synth:ice40", "synth:xc7"]);
    expect(daemon.calls.find(call => call.path === "/api/v1/scripts/run")!.body).toEqual({ descriptorPath: DESCRIPTOR_PATH, script: "ref/gen_vectors.py", args: ["--quiet"], timeoutSeconds: 90 });   // the descriptor's own arguments and limit
    expect(daemon.calls.find(call => call.path === "/api/v1/simulations")!.body).toEqual({ descriptorPath: DESCRIPTOR_PATH, engine: "verilator" });
    expect(daemon.calls.filter(call => call.path.endsWith("synth-stats")).map(call => call.body)).toEqual(
      ["generic", "ice40", "xc7"].map(target => ({ descriptorPath: DESCRIPTOR_PATH, target })));
    expect(badge(step("reference"))).toBe("Generated");
    expect(badge(step("simulate"))).toBe("Verified bit-exact");
    expect(badge(`${step("estimates")} [data-target="generic"]`)).toBe("Estimate");
    expect(host.querySelector(`${step("estimates")} [data-target="generic"]`)!.textContent).toContain("1,400 cells");
    expect(host.textContent).toContain("Steps finished.");

    // The numbers come from the recorded evidence.
    expect(card("Bit-exact result").textContent).toContain("Verified bit-exact");
    expect(card("Bit-exact result").textContent).toContain("44");
    expect(card("Cycles").textContent).toContain("38");
    expect(card("Cycles").textContent).toContain("Match");
    expect(card("Accuracy").textContent).toContain("22 of 24 (91.7%)");
    expect(card("Accuracy").textContent).toContain("23 of 24 (95.8%)");
    expect(card("Accuracy").querySelector("h4")!.textContent).toBe("Accuracy on 24 images");       // number and name come from the report
    expect(card("Accuracy").querySelector("caption")!.textContent).toContain("on these 24 images only");
    expect(host.textContent).toContain("Accuracy counts only for the images of the reference report.");
    expect(host.textContent).not.toContain("glyph");
    expect(host.querySelector(step("reference"))!.textContent).toContain("vectors.svh");          // the files the script wrote, with their hashes
  });

  it("speaks of accuracy only when there is one: a lab of one's own may have no images", async () => {
    daemon.seedAll();
    await mount();
    const accuracy = () => host.querySelector('article[aria-label="Accuracy"]');
    expect(accuracy()).not.toBeNull();
    // The report names the images by the words of its own.
    daemon.report = { ...daemon.report!, images: 60, accuracy: { dataset: "60 handwritten digits", float: { correct: 58, total: 60 } } };
    await remount({});
    expect(accuracy()!.querySelector("h4")!.textContent).toBe("Accuracy on 60 images");
    expect(accuracy()!.textContent).toContain("The report says: 60 handwritten digits");
    const { accuracy: _, images: __, ...without } = daemon.report as Json;
    daemon.report = without;
    await remount({});
    expect(card("Bit-exact result").textContent).toContain("Verified bit-exact");
    expect(accuracy()).toBeNull();
    expect(host.textContent).not.toMatch(/accuracy counts|glyph|24.image/i);
    // Before the first run the card says what fills it.
    daemon.report = null; daemon.simulation = null; daemon.generated = Object.fromEntries(Object.keys(daemon.generated).map(path => [path, null]));
    await remount({});
    expect(accuracy()!.querySelector("h4")!.textContent).toBe("Accuracy");
    expect(accuracy()!.textContent).toContain("Run step 1.");
  });

  it("shows a failing simulation's mismatches, first mismatch and the reason, and never verified", async () => {
    daemon.seedAll();
    daemon.simulation = null;
    daemon.outcomes.simulation = "failed";
    await mount();
    expect(button("Run step 2: Simulate (Verilator)")!.disabled).toBe(false);          // vectors are current
    await click(button("Run step 2: Simulate (Verilator)"));
    await waitFor(() => expect(badge(step("simulate"))).toBe("Failed"));
    const result = card("Bit-exact result");
    expect(result.querySelector(".il-badge")!.textContent).toBe("Failed");
    expect(result.querySelector(".il-facts")!.textContent).toContain("Mismatches3");
    expect(result.querySelector(".il-mismatch")!.textContent).toBe("First mismatch: vector 17, reference 2, RTL 1 (class output)");
    expect(result.textContent).toContain("Failure reason: Verilator simulation failed");
    const lines = result.querySelector('pre[aria-label="First error lines"]')!.textContent!;
    expect(lines).toContain("%Error: tb/mv_accel_tb.sv:97: Verilog $fatal: 3 mismatches");
    expect(lines).not.toContain("%Warning-WIDTH");
    expect(host.textContent).not.toContain("Verified bit-exact");
    expect(host.querySelector('[data-row="simulation"] .il-badge')!.textContent).toBe("Failed");
    expect(host.querySelector(`${step("simulate")} [role="alert"]`)!.textContent).toContain("Verilator simulation failed");
  });

  it("asks the daemon again when the record of a finished job is not on disk yet, instead of showing the run as missing", async () => {
    daemon.seedAll();
    daemon.simulation = null;
    daemon.lag = 2;                                                                    // two summary reads still show the project as it was before the simulation
    await mount();
    const reads = () => daemon.calls.filter(call => call.path === "/api/v1/inference/summary").length;
    const before = reads();
    await click(button("Run step 2: Simulate (Verilator)"));
    await waitFor(() => expect(badge(step("simulate"))).toBe("Verified bit-exact"));
    expect(reads() - before).toBeGreaterThanOrEqual(3);                                // two stale answers, then the one that holds the job
    expect(card("Bit-exact result").textContent).toContain("Verified bit-exact");
  });

  it("a test that printed FAIL is no passed step, although the simulator ended well", async () => {
    daemon.stage = "mac"; daemon.defines = {};
    daemon.bench = { state: "failed", detail: "The test says that it failed: FAIL: got 3." };
    await mount({}, false);
    await click(button("Run steps 2 and 3 in order"));
    await waitFor(() => expect(host.querySelector('[role="alert"].il-notice')?.textContent).toContain("Simulate (Verilator) did not succeed, so the steps after it were not run."));
    expect(daemon.starts()).toEqual(["simulations"]);
    expect(badge(step("simulate"))).toBe("Failed");
    expect(host.textContent).toContain("The test says that it failed: FAIL: got 3.");
    expect(host.textContent).not.toContain("Bench passed");
  });
  it("a test that did not say whether it passed only finished", async () => {
    daemon.stage = "mac"; daemon.defines = {};
    daemon.simulation = { jobId: "sim-1", status: "succeeded", stale: false, staleReason: null, paramsMatch: null, result: null, error: null, completedAt: "2026-11-23T10:00:00Z" };
    daemon.bench = { checked: false };
    await mount({}, false);
    await waitFor(() => expect(badge(step("simulate"))).toBe("Finished"));
    expect(host.textContent).not.toContain("Bench passed");
    expect(host.textContent).not.toContain("the self-checking bench passed");
  });

  it("stops the ordered run at the first failing step and says so", async () => {
    daemon.outcomes.simulation = "failed";
    await mount();
    await click(button("Run steps 1 to 3 in order"));
    await confirmScript();
    await waitFor(() => expect(host.querySelector('[role="alert"].il-notice')?.textContent).toContain("Simulate (Verilator) did not succeed, so the steps after it were not run."));
    expect(daemon.starts()).toEqual(["run", "simulations"]);                           // no Yosys run after the failure
    expect(badge(step("simulate"))).toBe("Failed");
    expect(badge(`${step("estimates")} [data-target="generic"]`)).toBe("Not run");
  });

  it("says a script failure plainly and keeps later steps blocked", async () => {
    daemon.outcomes.script = "failed";
    await mount();
    await click(button("Run step 1: Generate reference and vectors"));
    await confirmScript();
    await waitFor(() => expect(badge(step("reference"))).toBe("Failed"));
    const failure = host.querySelector(`${step("reference")} [role="alert"]`)!;
    expect(failure.textContent).toContain("script job failed");
    expect(failure.querySelector("pre")!.textContent).toContain("ValueError: parameter out of range");
    expect(badge(step("simulate"))).toBe("Not run");
    expect(button("Run step 2: Simulate (Verilator)")!.disabled).toBe(true);
  });

  it("asks before running a project script, names it, takes Cancel or Escape as no, and asks once per script", async () => {
    await mount();
    const dialog = () => host.querySelector('[role="alertdialog"]');
    const generate = button("Run step 1: Generate reference and vectors")!;
    generate.focus();
    await click(generate);
    expect(dialog()!.textContent).toContain("Run a Python script from this project?");
    expect(dialog()!.textContent).toContain("ref/gen_vectors.py with --quiet (at most 90 s)");       // what runs, with the descriptor's own arguments and limit
    expect(dialog()!.textContent).toContain("with your permissions");
    expect(dialog()!.textContent).toContain("can read and write files in this project and, because this is not a sandbox, your other Windows files.");
    expect(document.activeElement).toBe(button("Cancel"));                                          // the safe answer has focus
    expect(daemon.posts()).toEqual([]);
    await click(button("Cancel"));
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(generate);                                                   // the focus goes back to where the question came from
    await click(button("Run step 1: Generate reference and vectors"));
    await act(async () => { dialog()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(dialog()).toBeNull();
    expect(daemon.posts()).toEqual([]);                                                              // two refusals: nothing ran
    await click(button("Run step 1: Generate reference and vectors"));
    await confirmScript();
    await waitFor(() => expect(badge(step("reference"))).toBe("Generated"));
    await click(button("Run step 1: Generate reference and vectors"));                              // answered once: not asked again
    expect(dialog()).toBeNull();
    await waitFor(() => expect(daemon.starts()).toEqual(["run", "run"]));
  });

  it("does not ask before steps that start no project script", async () => {
    daemon.seedAll();
    await mount();
    await click(button("Run step 2: Simulate (Verilator)"));
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    await waitFor(() => expect(daemon.starts()).toEqual(["simulations"]));
    await waitFor(() => expect(button("Run step 3: all three estimates")!.disabled).toBe(false));
    await click(button("Run step 3: all three estimates"));
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  });

  it("starts one estimate on its own", async () => {
    daemon.seedAll();
    daemon.resources = [];
    await mount();
    await click(button("Run step 3: Yosys iCE40 estimate"));
    await waitFor(() => expect(badge(`${step("estimates")} [data-target="ice40"]`)).toBe("Estimate"));
    expect(daemon.starts()).toEqual(["synth:ice40"]);
    expect(badge(`${step("estimates")} [data-target="generic"]`)).toBe("Not run");
  });

  it("disables runs and explains when the EDA runtime is not available", async () => {
    daemon.runtime = { type: "wsl", status: "not_configured", detail: "WSL is not installed" };
    await mount();
    await waitFor(() => expect(host.textContent).toContain("The EDA runtime is not available (WSL is not installed). Open Runtime setup."));
    expect(button("Run step 1: Generate reference and vectors")!.disabled).toBe(true);
    expect(button("Run steps 1 to 3 in order")!.disabled).toBe(true);
    expect(button("Run step 5: Export FPGA handoff ZIP")!.disabled).toBe(false);       // exporting needs no runtime
  });

  it("cancels the running job when asked", async () => {
    daemon.hold("script");
    await mount();
    await click(button("Run step 1: Generate reference and vectors"));
    await confirmScript();
    await waitFor(() => expect(badge(step("reference"))).toBe("Running"));
    await click(button("Cancel"));
    await waitFor(() => expect(badge(step("reference"))).toBe("Cancelled"));
    expect(daemon.posts()).toContain("/api/v1/jobs/script-1/cancel");
    await waitFor(() => expect(button("Run step 1: Generate reference and vectors")!.disabled).toBe(false));
  });

  it("calls the host to build the ASIC when it owns the flow, else starts and follows the build itself", async () => {
    daemon.seedAll();
    const onBuild = vi.fn();
    await mount({ onBuild });
    expect(badge(step("asic"))).toBe("Not run");
    await click(button("Run step 4: ASIC build"));
    await waitFor(() => expect(onBuild).toHaveBeenCalledTimes(1));
    expect(host.textContent).toContain("The build is started from the ASIC flow panel. If a question is open, answer it first."); // it cannot know what was answered
    expect(daemon.starts()).toEqual([]);
    await remount({});
    await click(button("Run step 4: ASIC build"));
    await waitFor(() => expect(badge(step("asic"))).toBe("Accepted"));
    expect(daemon.starts()).toEqual(["asic"]);
    expect(host.querySelector(step("asic"))!.textContent).toContain("not signoff or tapeout readiness");
  });

  it("shows a build that finished without being accepted as failed, never as accepted", async () => {
    daemon.seedAll();
    daemon.outcomes.asic = "failed";
    await mount();
    await click(button("Run step 4: ASIC build"));
    await waitFor(() => expect(badge(step("asic"))).toBe("Failed"));
    expect(host.textContent).not.toContain("Accepted");
  });

  it("exports the FPGA handoff ZIP and says what it is not", async () => {
    await mount();
    await click(button("Run step 5: Export FPGA handoff ZIP"));
    await waitFor(() => expect(host.querySelector(step("handoff"))!.textContent).toContain("Written to C:/work/lab/exports/handoff.zip, 4 files, SHA-256 dddddddddddd…"));
    expect(daemon.calls.find(call => call.path === "/api/v1/projects/handoff")!.body).toEqual({ descriptorPath: DESCRIPTOR_PATH });
    expect(badge(step("handoff"))).toBe("Exported");
    expect(host.querySelector(step("handoff"))!.textContent).toContain("not a place-and-route result, not a foundry package and not tapeout readiness");
  });

  it("leaves out the reference step for the unchanged first stage", async () => {
    daemon.stage = "mac";
    daemon.defines = {};
    daemon.simulation = { jobId: "sim-1", status: "succeeded", stale: false, staleReason: null, paramsMatch: null, result: null, error: null, completedAt: "2026-11-23T10:00:00Z" };
    await mount({}, false);
    await waitFor(() => expect(host.textContent).toContain("Run steps 2 and 3"));
    expect(badge(step("reference"))).toBe("Not used");
    expect(host.querySelector(step("reference"))!.textContent).toContain("there is no reference or vector file to generate");
    expect(button("Run step 1: Generate reference and vectors")).toBeNull();
    await waitFor(() => expect(badge(step("simulate"))).toBe("Bench passed"));           // not "verified bit-exact": there is no comparison
    expect(host.textContent).not.toContain("Verified bit-exact");
  });
});

/* ------------------------------------------------------------------------------------------ evidence */

describe("stale results and provenance", () => {
  it("marks results recorded for other parameters as stale, says why and blocks the steps that depend on them", async () => {
    daemon.seedAll({ lanes: 2 });                                                    // recorded for 2 lanes; the project now has 4
    await mount();
    await waitFor(() => expect(badge(step("simulate"))).toBe("Stale"));
    expect(badge(step("reference"))).toBe("Stale");
    expect(badge(`${step("estimates")} [data-target="generic"]`)).toBe("Stale");
    const result = card("Bit-exact result");
    expect(result.querySelector(".il-badge")!.textContent).toBe("Stale");
    expect(result.textContent).toContain("Parameters changed since: SB_LANES 2 → 4");
    expect(result.querySelector(".il-dim")).not.toBeNull();                          // earlier numbers are shown dimmed
    expect(host.textContent).not.toContain("Verified bit-exact");
    expect(host.querySelector('[data-row="simulation"] .il-badge')!.textContent).toBe("Stale");
    expect(host.querySelector('[data-row="resource-generic"] .il-badge')!.textContent).toBe("Stale");
    expect(button("Run step 2: Simulate (Verilator)")!.disabled).toBe(true);
    expect(host.querySelector(`${step("simulate")} .il-blocked`)!.textContent).toContain("Step 1 first");
  });

  it("marks a result stale when the daemon says its sources changed", async () => {
    daemon.seedAll();
    daemon.markStale("design files changed since");
    await mount();
    await waitFor(() => expect(badge(step("simulate"))).toBe("Stale"));
    expect(card("Bit-exact result").textContent).toContain("design files changed since");
    expect(badge(`${step("estimates")} [data-target="ice40"]`)).toBe("Stale");
    expect(host.querySelector('[data-row="simulation"]')!.textContent).toContain("The latest passing simulation is stale");   // the daemon's own reason
  });

  /** What the window's client of the service reports after a file was saved, renamed or deleted. */
  const saved = () => act(async () => { noteWrite({ ok: true } as Response, { method: "PUT" }); });
  const reads = () => daemon.calls.filter(call => call.path === "/api/v1/inference/summary").length;
  /** The three places that say it: the step, the result and the row of the table. */
  const said = () => [badge(step("simulate")), card("Bit-exact result").querySelector(".il-badge")!.textContent, host.querySelector('[data-row="simulation"] .il-badge')!.textContent];
  const all = (text: string) => [text, text, text];

  it("looks at once whether a result still holds when a file was saved, and never shows the old answer meanwhile", async () => {
    daemon.seedAll();
    await mount({ revisionThrottleMs: 60_000 });                                      // no event of the service comes: a save sends none
    expect(said()).toEqual(all("Verified bit-exact"));
    const service = daemon.handle;
    let answer = () => {};
    const held = new Promise<void>(resolve => { answer = resolve; });
    vi.stubGlobal("fetch", vi.fn(async (input: unknown, init?: RequestInit) => { if (String(input).includes("/inference/summary")) await held; return service(input, init); }));
    daemon.markStale("design files changed since");
    await saved();
    expect(said()).toEqual(all("Checking…"));
    expect(host.querySelector('[data-verdict="verified"]')).toBeNull();
    expect(badge(step("reference"))).toBe("Checking…");
    await act(async () => { answer(); });
    await waitFor(() => expect(said()).toEqual(all("Stale")));
    expect(host.textContent).not.toContain("Checking…");
  });

  it("goes back to verified when the save changed nothing that counts, and reads no more than twice for many files", async () => {
    daemon.seedAll();
    await mount({ revisionThrottleMs: 60_000 });
    const before = reads();
    await act(async () => { for (let index = 0; index < 30; index++) noteWrite({ ok: true } as Response, { method: "PUT" }); });
    await waitFor(() => expect(said()).toEqual(all("Verified bit-exact")));
    expect(reads() - before).toBeLessThanOrEqual(2);
    expect(reads() - before).toBeGreaterThanOrEqual(1);
  });

  it("says not checked, not verified, when the results cannot be read again after a save", async () => {
    daemon.seedAll();
    await mount({ revisionThrottleMs: 60_000 });
    daemon.summaryFailure = "summary failed";
    await saved();
    await waitFor(() => expect(said()).toEqual(all("Not checked")));
    daemon.summaryFailure = null;
    await click(button("Refresh"));
    await waitFor(() => expect(said()).toEqual(all("Verified bit-exact")));
  });

  it("follows a save while a run of the lab goes on", async () => {
    daemon.seedAll();
    await mount({ revisionThrottleMs: 60_000 });
    daemon.hold("synth");
    await click(button("Run step 3: Yosys generic estimate"));
    await waitFor(() => expect(host.querySelector(".il-panel")!.getAttribute("aria-busy")).toBe("true"));
    daemon.markStale("design files changed since");
    await saved();
    await waitFor(() => expect(said()).toEqual(all("Stale")));
    expect(host.querySelector(".il-panel")!.getAttribute("aria-busy")).toBe("true");
    daemon.release("synth");
    await waitFor(() => expect(host.querySelector(".il-panel")!.getAttribute("aria-busy")).toBe("false"));
  });

  it("opens a provenance popover per estimate with tool, command, script, hashes, time and scope, and closes it with Escape", async () => {
    daemon.seedAll();
    await mount();
    await waitFor(() => expect(badge(step("simulate"))).toBe("Verified bit-exact"));
    const row = card("Resource estimates").querySelector('tr[data-target="ice40"]')!;
    expect(row.querySelector(".il-badge")!.textContent).toBe("Estimate");
    expect(row.textContent).toContain("600 LUTs, 300 flip-flops");                     // the daemon's own grouping
    const trigger = row.querySelector<HTMLButtonElement>("button.il-pop-trigger")!;
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(row.querySelector('[role="dialog"]')).toBeNull();
    await click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const dialog = row.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-label")).toBe("Provenance of the Yosys iCE40 estimate");
    expect(trigger.getAttribute("aria-controls")).toBe(dialog.id);
    const text = dialog.textContent!;
    expect(text).toContain("Yosys 0.62");
    expect(text).not.toContain("Yosys Yosys");                                         // the version already names the tool
    expect(text).toContain("yosys -Q -T -s .wafersmith/runs/synth-seed-ice40/synth.ys");
    expect(dialog.querySelector('pre[aria-label="The exact script that ran"]')!.textContent).toContain("synth_ice40 -top mv_accel");
    expect(text).toContain("src/mv_accel.sv");
    expect(text).toContain("cccccccccccc…");
    expect(dialog.querySelector('span[title^="cccc"]')!.getAttribute("title")).toBe("c".repeat(64));
    expect(text).toContain("SB_LANES=4");
    expect(text).toContain("Yosys ice40 estimate: not placed, not timed.");            // the record's own scope sentence
    expect(text).toContain("synth-seed-ice40");                                          // the job behind the number
    await act(async () => { dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(row.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    await click(trigger);
    await act(async () => { document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); });
    expect(row.querySelector('[role="dialog"]')).toBeNull();                         // a click elsewhere closes it too
  });

  it("falls back to the target's scope sentence when a record carries none, and has no popover for a missing estimate", async () => {
    daemon.seedAll();
    daemon.resources.find(record => record.target === "xc7").provenance.notIncluded = "";
    daemon.resources = daemon.resources.filter(record => record.target !== "ice40");
    await mount();
    await waitFor(() => expect(badge(step("simulate"))).toBe("Verified bit-exact"));
    const missing = card("Resource estimates").querySelector('tr[data-target="ice40"]')!;
    expect(missing.querySelector(".il-badge")!.textContent).toBe("Not run");
    expect(missing.querySelector("button.il-pop-trigger")).toBeNull();
    await click(card("Resource estimates").querySelector('tr[data-target="xc7"] button.il-pop-trigger'));
    expect(card("Resource estimates").querySelector('tr[data-target="xc7"] [role="dialog"]')!.textContent).toContain("An estimate without place-and-route or timing closure");
  });

  it("separates verified, estimated and not performed, with only recorded results marked", async () => {
    daemon.seedAll();
    await mount();
    await waitFor(() => expect(badge(step("simulate"))).toBe("Verified bit-exact"));
    const rows = Object.fromEntries([...card("Verified, estimated and not performed").querySelectorAll("tbody tr")].map(row => [row.getAttribute("data-row"), row.querySelector(".il-badge")!.textContent]));
    expect(rows).toMatchObject({ simulation: "Verified bit-exact", "resource-generic": "Estimate", "resource-ice40": "Estimate", "resource-xc7": "Estimate", asic: "Not run", fpga: "Not performed", silicon: "Not applicable" });
    expect(card("Verified, estimated and not performed").textContent).toContain("there is no Vivado, Quartus or nextpnr integration");   // the daemon's own sentence
    expect(host.textContent).toContain("Nothing here is tapeout-readiness certification.");
  });

  it("names the simulator by the version the job recorded", async () => {
    daemon.seedAll();
    await mount();
    await waitFor(() => expect(card("Bit-exact result").textContent).toContain("Verilator 5.020 2024-01-01"));
    expect(card("Bit-exact result").textContent).not.toContain("Verilator Verilator");
    expect(card("Bit-exact result").textContent).toContain("job sim-seed");
  });

  it("offers the recorded jobs in Results and the job's outputs after a run", async () => {
    daemon.seedAll();
    const onOpenResults = vi.fn();
    const onOpenArtifact = vi.fn();
    await mount({ onOpenResults, onOpenArtifact });
    await waitFor(() => expect(badge(step("simulate"))).toBe("Verified bit-exact"));
    await click([...card("Bit-exact result").querySelectorAll("button")].find(item => item.textContent === "Show in Results"));
    expect(onOpenResults).toHaveBeenCalledWith("sim-seed");
    await click(button("Run step 2: Simulate (Verilator)"));
    await waitFor(() => expect(host.querySelector(`${step("simulate")} [aria-label="Outputs"]`)).not.toBeNull());
    await click([...host.querySelectorAll(`${step("simulate")} [aria-label="Outputs"] button`)].find(item => item.textContent === "mv_accel.vcd"));
    expect(onOpenArtifact).toHaveBeenCalledWith(expect.stringMatching(/^sim-/), expect.objectContaining({ name: "mv_accel.vcd" }));
  });
});

/* ------------------------------------------------------------------------------------------ sweep */

async function addLaneSets(values: string) {
  const group = host.querySelector('[aria-label="Vary one parameter"]')!;
  await type(group.querySelector("select")!, "SB_LANES");
  await type(group.querySelector("input")!, values);
  await click([...group.querySelectorAll("button")].find(item => item.textContent?.includes("Add sets")));
}
const sweepRows = () => [...host.querySelectorAll('table[aria-label="Sweep comparison"] tbody tr')];

describe("parameter sweep", () => {
  it("applies, generates, simulates and synthesises each set in turn and fills the comparison table", async () => {
    const onProjectChanged = vi.fn();
    await mount({ onProjectChanged });
    await addLaneSets("1, 2, 4");
    const sets = [...host.querySelectorAll('ul[aria-label="Sweep sets"] li > span')].map(item => item.textContent);
    expect(sets).toEqual(["mv_accel · LANES=1", "mv_accel · LANES=2", "mv_accel · stage defaults"]);
    expect(host.textContent).toContain("3 sets are 9 jobs.");
    await click(sweepButton());
    expect(daemon.posts()).toEqual([]);                                                  // the script is not started before the answer
    await confirmScript();
    await waitFor(() => expect(host.textContent).toContain("Sweep finished: 3 of 3 sets ran; the applied parameters were restored."), 8000);

    const order = daemon.calls.filter(call => call.method === "POST").map(call => call.path.replace("/api/v1/", ""));
    expect(order).toEqual([
      "inference/apply", "scripts/run", "simulations", "engineering/synth-stats",
      "inference/apply", "scripts/run", "simulations", "engineering/synth-stats",
      "inference/apply", "scripts/run", "simulations", "engineering/synth-stats",
      "inference/apply",                                                               // the restore
    ]);
    expect(daemon.applies().map(call => call.body.values.SB_LANES)).toEqual([1, 2, 4, 4]);
    // Each apply carries the file the previous one wrote, so a change made elsewhere in between would be refused; the restore undoes the sweep's own writes.
    expect(daemon.applies().map(call => "expectedDescriptor" in call.body)).toEqual([true, true, true, false]);
    expect(daemon.applies()[1].body.expectedDescriptor.design.defines.SB_LANES).toBe("1");
    expect(daemon.calls.filter(call => call.path.endsWith("synth-stats")).map(call => call.body.target)).toEqual(["generic", "generic", "generic"]);

    const cells = sweepRows().map(row => [...row.querySelectorAll("th, td")].map(cell => cell.textContent));
    expect(cells.map(row => row[0])).toEqual(sets);
    expect(cells.map(row => row[2])).toEqual(["146", "74", "38"]);                     // measured cycles per inference
    expect(cells.map(row => row[3])).toEqual(["1,100", "1,200", "1,400"]);              // Yosys generic cells
    expect(cells.map(row => row[4])).toEqual(["0 of 44", "0 of 44", "0 of 44"]);
    expect(cells[0][5]).toBe("22 of 24 (91.7%) · —");
    expect(cells[0][6]).toBe("0 · 3");
    expect(sweepRows().map(row => row.querySelector(".il-badge")!.textContent)).toEqual(["Done", "Done", "Done"]);
    const table = host.querySelector('table[aria-label="Sweep comparison"]')!;
    expect(host.querySelector(`#${table.getAttribute("aria-describedby")}`)!.textContent).toContain("Yosys generic estimates");     // what the columns are, read with the table
    const scroller = table.closest('[role="region"]') as HTMLElement;                    // the wide table scrolls inside its section, reachable by keyboard
    expect(scroller.getAttribute("aria-label")).toBe("Sweep comparison, scrollable");
    expect(scroller.tabIndex).toBe(0);
    expect(onProjectChanged).toHaveBeenCalled();
    expect((field("SB_LANES") as HTMLSelectElement).value).toBe("4");                    // restored
    expect(daemon.defines.SB_LANES).toBe("4");
  });

  /** The service asks before every simulation until it hears "anyway". */
  const askEveryTime = () => {
    const answer = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => String(url).endsWith("/api/v1/simulations") && !JSON.parse(String(init?.body)).anyway
      ? new Response(JSON.stringify({ detail: { code: "ask_before_start", points: [{ id: "double", message: "alu stands in two files." }] } }), { status: 409 }) : answer(url, init));
  };
  it("asks once before the whole series, not before every set", async () => {
    await mount();
    await addLaneSets("1, 2");
    askEveryTime();
    await click(sweepButton());
    await confirmScript();
    await waitFor(() => expect(startQuestion()).not.toBeNull());
    await act(async () => answerStart(true));
    await waitFor(() => expect(host.textContent).toContain("Sweep finished: 2 of 2 sets ran"), 8000);
    expect(startQuestion()).toBeNull();
    expect(daemon.starts().filter(item => item === "simulations")).toHaveLength(2);
  });
  it("Cancel in that question ends the series like its own Cancel, and the applied parameters come back", async () => {
    await mount();
    await addLaneSets("1, 2");
    askEveryTime();
    await click(sweepButton());
    await confirmScript();
    await waitFor(() => expect(startQuestion()).not.toBeNull());
    await act(async () => answerStart(false));
    await waitFor(() => expect(host.textContent).toContain("Sweep cancelled: 0 of 2 sets ran; the applied parameters were restored."), 8000);
    expect(startQuestion()).toBeNull();
    expect(daemon.starts().filter(item => item === "simulations")).toHaveLength(0);
  });

  it("keeps a failing set in the table with its reason and goes on with the next", async () => {
    await mount();
    await addLaneSets("2, 4");
    daemon.outcomes.simulation = "failed";
    await click(sweepButton());
    await confirmScript();
    await waitFor(() => expect(host.textContent).toContain("Sweep finished: 2 of 2 sets ran"), 8000);
    const rows = sweepRows();
    expect(rows.map(row => row.getAttribute("data-state"))).toEqual(["failed", "failed"]);
    expect(rows[0].textContent).toContain("Simulation failed: Verilator simulation failed");
    expect(rows[0].textContent).toContain("3 of 44");                                   // mismatches of its own simulation
    expect(rows[0].textContent).toContain("1,200");                                     // the Yosys run still happened
    expect(daemon.starts().filter(item => item === "synth:generic")).toHaveLength(2);
  });

  it("a set whose test printed FAIL has failed", async () => {
    await mount();
    await addLaneSets("2");
    daemon.bench = { state: "failed", detail: "The test says that it failed: FAIL: got 3." };
    await click(sweepButton());
    await confirmScript();
    await waitFor(() => expect(host.textContent).toContain("Sweep finished: 1 of 1 sets ran"), 8000);
    expect(sweepRows().map(row => row.getAttribute("data-state"))).toEqual(["failed"]);
    expect(sweepRows()[0].textContent).toContain("Simulation failed: The test says that it failed: FAIL: got 3.");
  });

  it("can be cancelled: the running job is cancelled, the rest are not run and the applied parameters come back", async () => {
    daemon.hold("simulation");
    await mount();
    await addLaneSets("1, 2, 6");
    await click(sweepButton());
    await confirmScript();
    await waitFor(() => expect(sweepRows()[0]?.getAttribute("data-state")).toBe("running"));
    await waitFor(() => expect(sweepRows()[0].textContent).toContain("Simulating"));
    expect(host.querySelector(".il-live")!.textContent).toContain("the parameter sweep");
    await click(button("Cancel sweep"));
    await waitFor(() => expect(host.textContent).toContain("Sweep cancelled: 0 of 3 sets ran; the applied parameters were restored."), 8000);
    expect(daemon.posts()).toContain("/api/v1/jobs/sim-2/cancel");                      // script-1 was the script, sim-2 the simulation
    expect(sweepRows().map(row => row.getAttribute("data-state"))).toEqual(["cancelled", "cancelled", "cancelled"]);
    expect(daemon.starts().filter(item => item === "simulations")).toHaveLength(1);     // the second set never started
    expect(daemon.applies().map(call => call.body.values.SB_LANES)).toEqual([1, 4]);    // set 1, then the restore
    expect((field("SB_LANES") as HTMLSelectElement).value).toBe("4");
    expect(button("Cancel sweep")).toBeNull();
  });

  it("leaves the project on the last set when asked not to restore", async () => {
    await mount();
    await addLaneSets("2");
    await click(host.querySelector('.il-check input[type="checkbox"]'));
    await click(sweepButton());
    await confirmScript();
    await waitFor(() => expect(host.textContent).toContain("the project keeps the last set's parameters"), 8000);
    expect(daemon.defines.SB_LANES).toBe("2");
    expect(daemon.applies()).toHaveLength(1);
    await waitFor(() => expect((field("SB_LANES") as HTMLSelectElement).value).toBe("2"));
  });

  it("offers no Cancel once the sweep's own work is over and only the host is reloading the project", async () => {
    let reloaded: () => void = () => undefined;
    const onProjectChanged = vi.fn(() => new Promise<void>(resolve => { reloaded = resolve; }));
    await mount({ onProjectChanged });
    await addLaneSets("2");
    await click(sweepButton());
    await confirmScript();
    await waitFor(() => expect(host.textContent).toContain("Sweep finished: 1 of 1 sets ran"), 8000);
    await waitFor(() => expect(host.querySelector(".il-live")!.textContent).toBe("Reloading the project…"));
    expect(button("Cancel sweep")).toBeNull();                                          // nothing is left to cancel
    expect(sweepButton().disabled).toBe(true);                                          // but the panel is still busy: no second run meanwhile
    reloaded();
    await waitFor(() => expect(host.querySelector(".il-live")!.textContent).toBe(""));
    expect(sweepButton().disabled).toBe(false);
  });

  it("validates the value list and the sets before running", async () => {
    await mount();
    const group = host.querySelector('[aria-label="Vary one parameter"]')!;
    await type(group.querySelector("select")!, "SB_LANES");
    await type(group.querySelector("input")!, "2, x");
    await click([...group.querySelectorAll("button")].find(item => item.textContent?.includes("Add sets")));
    expect(group.querySelector('[role="alert"]')!.textContent).toContain('"x" is not a whole number');
    expect(host.querySelector('ul[aria-label="Sweep sets"]')).toBeNull();
    const run = sweepButton();
    expect(run.disabled).toBe(true);                                                    // nothing to run yet
    await type(group.querySelector("input")!, "5");                                     // 5 is not one of the lane choices
    await click([...group.querySelectorAll("button")].find(item => item.textContent?.includes("Add sets")));
    expect(host.querySelector('ul[aria-label="Sweep sets"] li .il-error')!.textContent).toContain("Lanes must be one of 1, 2, 4, 6, 12.");
    expect(run.disabled).toBe(true);
    await click(host.querySelector('button[aria-label^="Remove set"]'));
    expect(host.querySelector('ul[aria-label="Sweep sets"]')).toBeNull();
  });

  it("adds the current values and a preset as sets", async () => {
    await mount();
    await type(field("SB_SHIFT"), "7");
    await click([...host.querySelectorAll("button")].find(item => item.textContent?.includes("Add the current values")));
    const presets = [...host.querySelectorAll<HTMLSelectElement>(".il-sweep-add select")][0];
    await type(presets, "narrow");
    const sets = [...host.querySelectorAll('ul[aria-label="Sweep sets"] li > span')].map(item => item.textContent);
    expect(sets).toEqual(["mv_accel · SHIFT=7", "mv_accel · Narrow, saturating"]);
  });
});

/* ------------------------------------------------------------------------------------------ empty and error states */

describe("empty and error states", () => {
  it("asks for a project when none is open", async () => {
    await mount({ project: null }, false);
    expect(host.textContent).toContain("Open or create a project from the Portable inference MAC template");
    expect(daemon.calls).toEqual([]);
  });

  it("says what a project without a lab needs for one, and leads to the sample and the page about it", async () => {
    daemon.labState = "missing";
    const onExamples = vi.fn();
    await mount({ onExamples }, false);
    await waitFor(() => expect(host.textContent).toContain("This project has no inference lab yet."));
    expect(host.querySelector('[role="alert"]')).toBeNull();                              // nothing went wrong
    for (const part of ["ai/inference-lab.json", "Python", "test bench", "Portable inference MAC"]) expect(host.textContent).toContain(part);
    expect(host.querySelector("[data-param]")).toBeNull();
    await click(button("Show the samples"));
    expect(onExamples).toHaveBeenCalledTimes(1);
    const Asked = () => <output id="asked">{useDocRequest()?.page}</output>;
    const beside = document.createElement("div"), reader = createRoot(beside);
    document.body.append(beside);
    await act(async () => { reader.render(<Asked />); });
    await click(button("Read how to add one"));
    expect(beside.textContent).toBe("inferenceLab");
    await act(async () => { closeDoc(); reader.unmount(); });
  });

  it("shows the lab as soon as its file is in the project, and offers no sample when the window has no place for it", async () => {
    daemon.labState = "missing";
    await mount({ revisionThrottleMs: 60_000 }, false);
    await waitFor(() => expect(host.textContent).toContain("This project has no inference lab yet."));
    expect(button("Show the samples")).toBeNull();
    daemon.labState = "ok";
    await act(async () => { noteWrite({ ok: true } as Response, { method: "PUT" }); });
    await waitFor(() => expect(host.querySelector("[data-param]")).not.toBeNull());
  });

  it("lists what is wrong when the descriptor is not valid, instead of showing a half-working lab", async () => {
    daemon.labState = "invalid";
    await mount({}, false);
    await waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("The inference lab could not be loaded.");
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("parameters.1.default: default 99 is outside 12..32");
    expect(host.querySelector("[data-param]")).toBeNull();
  });

  it("explains a service that does not have the lab routes", async () => {
    daemon.labFailure = { status: 404, detail: "Not Found" };
    await mount({}, false);
    await waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("does not offer the inference lab");
    expect(host.querySelector('[role="alert"]')!.textContent).not.toContain("This project has no inference lab.");
  });

  it("shows a load error and recovers when trying again", async () => {
    daemon.labFailure = { status: 500, detail: "descriptor is corrupt" };
    await mount({}, false);
    await waitFor(() => expect(host.querySelector('[role="alert"]')!.textContent).toContain("could not be loaded"));
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("descriptor is corrupt");
    daemon.labFailure = null;
    await click(button("Try again"));
    await waitFor(() => expect(host.querySelector("[data-param]")).not.toBeNull());
  });

  it("explains when the daemon cannot be reached", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    await mount({}, false);
    await waitFor(() => expect(host.querySelector('[role="alert"]')!.textContent).toContain("NanoMuck's service does not answer"));
  });

  it("shows when the recorded results cannot be read and offers to try again", async () => {
    daemon.summaryFailure = "summary failed";
    await mount();
    await waitFor(() => expect(host.textContent).toContain("The recorded results could not be read: summary failed"));
    expect(host.querySelector("[data-param]")).not.toBeNull();                          // the design controls still work
    daemon.summaryFailure = null;
    await click([...host.querySelectorAll("button")].find(item => item.textContent === "Try again"));
    await waitFor(() => expect(host.textContent).not.toContain("could not be read"));
    expect(host.textContent).toContain("No simulation result yet");
  });

  it("shows the empty results of a new project: nothing verified, nothing estimated", async () => {
    await mount();
    await waitFor(() => expect(host.textContent).toContain("No simulation result yet. Run step 2 after step 1."));
    expect(host.textContent).toContain("No reference report yet. Run step 1.");
    expect(host.textContent).toContain("No cycle numbers yet");
    expect(host.querySelector(".il-tone-ok")).toBeNull();                               // no green anywhere without evidence
    expect(host.querySelector('[data-verdict="verified"]')).toBeNull();
  });

  it("reloads when the host's revision changes, keeping what the user is typing", async () => {
    const props = await mount({ revision: 1 });
    await type(field("SB_SHIFT"), "9");
    const before = daemon.calls.filter(call => call.path === "/api/v1/inference/lab").length;
    await act(async () => { root!.render(<InferenceLab {...props} revision={2} />); });
    await waitFor(() => expect(daemon.calls.filter(call => call.path === "/api/v1/inference/lab").length).toBe(before + 1));
    expect((field("SB_SHIFT") as HTMLInputElement).value).toBe("9");
  });

  it("has no close button of its own (the dock tab closes it) and refreshes on request", async () => {
    await mount();
    expect([...document.querySelectorAll("button")].some(item => item.getAttribute("aria-label") === "Close inference lab")).toBe(false);
    const before = daemon.calls.filter(call => call.path === "/api/v1/inference/summary").length;
    await click(button("Refresh"));
    await waitFor(() => expect(daemon.calls.filter(call => call.path === "/api/v1/inference/summary").length).toBe(before + 1));
  });
});
