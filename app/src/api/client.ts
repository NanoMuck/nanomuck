import { nativeSize } from "../ide/nativeSize";
import type {
  ConditionsChoice,
  ConditionsOffer,
  CellChoices,
  ChipPlanResult,
  ChipPort,
  ChipReference,
  ChipSection,
  Experiment,
  ExperimentCatalogue,
  ExperimentPlan,
  ExperimentRequest,
  JobSteps,
  LibreLaneCatalogue,
  PromotionPreview,
  ProjectTemplate,
  FlowAdapterStatus,
  Health,
  Job,
  ProjectFile,
  ProjectInfo,
  RuntimeSetupRequest,
  RuntimeSetupState,
  ToolStatus,
  TrashedItems,
  FileUse,
  ProjectModules,
  ToolLaunch,
  ToolchainStatus,
} from "../types";
import type { TestListRecord } from "../ide/testList";
import { answerAfterTrust } from "../ide/projectTrust";
import { answerAfterQuestion, type StartPoint } from "../ide/startQuestion";
import { connectionFailure, daemonEndpoints } from "./endpoints";
import { RequestError, fileChanged, readRefusal } from "./requestError";
import { countStart } from "./openStarts";
import { askInLine } from "./slowLines";
import { noteWrite } from "./written";
import { checkHealthAnswer, installTokenTransport, tokenHeaders, withTokenQuery } from "./token";

// When nanomuckd itself serves the UI (from 127.0.0.1/localhost, on any port), talk to that
// daemon. The desktop shell and the Vite dev server (port 1420) use the default daemon port.
const endpoints = daemonEndpoints(typeof window !== "undefined" ? window.location.href : undefined,
  import.meta.env.VITE_NANOMUCKD_HTTP, import.meta.env.VITE_NANOMUCKD_WS);
export const HTTP_BASE = endpoints.http;
export const WS_URL = endpoints.events;
// SEC-2 (docs/LOCAL_TRUST.md): when the desktop shell gave this window an access token (window.__SB_TOKEN__), every
// fetch and WebSocket to the service carries it. Without one this does nothing and the page is exactly as before.
installTokenTransport({ http: HTTP_BASE, ws: WS_URL });

async function fetchFrom(path: string, init?: RequestInit): Promise<Response> {
  try { return await askInLine(path, init, () => countStart(init, () => fetch(`${HTTP_BASE}${path}`, init), path)); }
  catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw new Error(connectionFailure(HTTP_BASE, !["GET", "HEAD"].includes((init?.method ?? "GET").toUpperCase())), { cause: error });
  }
}

/** The person's yes to "Run code from this project?" (ide/projectTrust.ts). What goes wrong is said in that dialog. */
export async function recordProjectTrust(root: string): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`${HTTP_BASE}/api/v1/projects/trust`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ root }), signal: AbortSignal.timeout(15_000) });
  } catch (error) {
    throw new Error("Nothing was started: your answer could not be saved, because the NanoMuck service did not answer. Try again.", { cause: error });
  }
  if (!response.ok) throw new RequestError(await readRefusal(response));
}

/** `ask` is false for a request that nobody clicked: it fails with the service's refusal instead of opening the trust question. */
async function send(path: string, init?: RequestInit, ask = true): Promise<Response> {
  let response = await fetchFrom(path, init);
  if (ask) response = await answerAfterTrust(response, init, () => fetchFrom(path, init), recordProjectTrust);
  if (ask) response = await answerAfterQuestion(path, response, init, again => fetchFrom(path, again), async project => (await request<{ problems?: StartPoint[] }>(`/api/v1/projects/overview?descriptorPath=${encodeURIComponent(project)}`)).problems ?? []);
  if (!response.ok) throw new RequestError(await readRefusal(response));
  return noteWrite(response, init);
}

async function request<T>(path: string, init?: RequestInit, ask = true): Promise<T> {
  const response = await send(path, init, ask);
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

/** Per file, the texts of saves whose answer never came. The file may hold one of them: that is no change by another program. */
const unanswered = new Map<string, Set<string>>();
const fileKey = (root: string, path: string) => `${root}\n${path}`;
/** As the service compares two texts: line ends and byte order marks at the beginning do not count. */
const plain = (text: string) => text.replace(/\r\n?/g, "\n").replace(/^\ufeff+/, "");
/** Whether a text that was read from a file is one of this window's own saves whose answer never came. */
export const ownLostSave = (root: string, path: string, text: string): boolean => [...unanswered.get(fileKey(root, path)) ?? []].some(sent => plain(sent) === plain(text));

async function writeFile(root: string, path: string, content: string, expected?: string): Promise<void> {
  const file = fileKey(root, path);
  const put = async (held: string | undefined) => {
    try {
      await request<void>("/api/v1/projects/file", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ root, path, content, expected: held }),
      });
      unanswered.delete(file);
    } catch (reason) {
      if (!(reason instanceof RequestError)) unanswered.set(file, (unanswered.get(file) ?? new Set()).add(content));
      throw reason;
    }
  };
  try { await put(expected); }
  catch (refused) {
    if (!fileChanged(refused) || !unanswered.has(file)) throw refused;
    // The file is read once. Without an answer nobody knows whose text it holds, so nobody says that another program changed it.
    const now = await api.readFile(root, path).catch((reason: unknown) => { throw reason instanceof TypeError ? new Error(connectionFailure(HTTP_BASE, false), { cause: reason }) : refused; });
    if (!ownLostSave(root, path, now)) throw refused;
    await put(now); // the service compares again: what came between the two is not written over
  }
}

export const api = {
  suiteState: (descriptorPath: string) => request<import("../components/DesignSuitePanel").SuiteState>(`/api/v1/suite?descriptorPath=${encodeURIComponent(descriptorPath)}`),
  saveSuite: (descriptorPath: string, state: import("../components/DesignSuitePanel").SuiteState) => request<import("../components/DesignSuitePanel").SuiteState>("/api/v1/suite", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, manifest: state.manifest, bindings: state.bindings, expectedSha256: state.sha256 }) }),
  checkSuite: (descriptorPath: string) => request<import("../components/DesignSuitePanel").SuiteCheck>("/api/v1/suite/check", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath }) }),
  exportSuite: (descriptorPath: string, files: string[], acknowledged: boolean) => request<{ path: string; files: number; sha256: string }>("/api/v1/suite/export", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, files, acknowledged }) }),
  importSuite: (archivePath: string, destination: string) => request<ProjectInfo>("/api/v1/suite/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ archivePath, destination }) }),
  aiReview: (body: { descriptorPath: string; endpoint: string; model: string; apiKey: string; prompt: string; files: string[]; consent: boolean }) => request<{ text: string }>("/api/v1/ai/review", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  processProfile: (descriptorPath: string) => request<import("../components/MicrofabricationPanel").ProcessProfileState>(`/api/v1/microfabrication/profile?descriptorPath=${encodeURIComponent(descriptorPath)}`),
  microDevice: (descriptorPath: string) => request<import("../components/MicrofabricationDesigner").DeviceState>(`/api/v1/microfabrication/device?descriptorPath=${encodeURIComponent(descriptorPath)}`),
  saveMicroDevice: (descriptorPath: string, device: unknown, expectedSha256: string) => request<import("../components/MicrofabricationDesigner").DeviceState>("/api/v1/microfabrication/device", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, device, expectedSha256 }) }),
  previewMicroDevice: (descriptorPath: string, device: unknown) => request<import("../components/MicrofabricationDesigner").DevicePreview>("/api/v1/microfabrication/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, device }) }),
  exportMicroDevice: (descriptorPath: string, profileSha256: string, deviceSha256: string) => request<import("../components/MicrofabricationDesigner").DeviceExport>("/api/v1/microfabrication/export", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, profileSha256, deviceSha256 }) }),
  microCoupon: (descriptorPath: string) => request<import("../components/CouponDesigner").CouponState>(`/api/v1/microfabrication/coupon?descriptorPath=${encodeURIComponent(descriptorPath)}`),
  saveMicroCoupon: (descriptorPath: string, coupon: unknown, expectedSha256: string) => request<import("../components/CouponDesigner").CouponState>("/api/v1/microfabrication/coupon", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, coupon, expectedSha256 }) }),
  previewMicroCoupon: (descriptorPath: string, coupon: unknown) => request<import("../components/CouponDesigner").CouponPreview>("/api/v1/microfabrication/coupon/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, coupon }) }),
  exportMicroCoupon: (descriptorPath: string, profileSha256: string, couponSha256: string) => request<import("../components/CouponDesigner").CouponExport>("/api/v1/microfabrication/coupon/export", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, profileSha256, couponSha256 }) }),
  initializeProcessProfile: (descriptorPath: string) => request<import("../components/MicrofabricationPanel").ProcessProfileState>("/api/v1/microfabrication/profile", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath }) }),
  saveProcessProfile: (descriptorPath: string, profile: unknown, expectedSha256: string) => request<import("../components/MicrofabricationPanel").ProcessProfileState>("/api/v1/microfabrication/profile", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, profile, expectedSha256 }) }),
  settingsSchema: () => request<import("../components/ProjectSettingsPanel").SettingSchema>("/api/v1/projects/settings-schema"),
  saveSettings: (project: ProjectInfo, descriptor: ProjectInfo["descriptor"]) => request<ProjectInfo>("/api/v1/projects/settings", {
    method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ descriptorPath: project.descriptorPath, expectedDescriptor: project.descriptor, descriptor }),
  }),
  /** The ports and clocks of the design, the timing file from the table of times, and which times the chip build uses. */
  portTiming: (descriptorPath: string, descriptor: unknown) => request<import("../ide/portTimes").PortTiming>("/api/v1/projects/port-timing", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, descriptor }) }, false),
  /** Which clock the timing file sets, the file with another period, and which usual limits it has. `text`: the file as it stands in the editor. */
  timingFile: (descriptorPath: string, periodNs?: number, text?: string) => request<import("../ide/clockChange").TimingFile>("/api/v1/projects/timing-file", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, periodNs, text }) }, false),
  /** Saves the settings and makes that table the timing file of the chip build. `trashed`: where a replaced file is now. */
  usePortTiming: (project: ProjectInfo, descriptor: unknown, replace: boolean) => request<{ path: string; project: ProjectInfo; trashed: string | null }>("/api/v1/projects/port-timing/file", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath: project.descriptorPath, expectedDescriptor: project.descriptor, descriptor, replace }) }),
  importProposal: (root: string) => request<import("../components/RtlHandoffPanel").ImportProposal>("/api/v1/projects/import-proposal", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ root }) }),
  importRtl: (config: { root: string; name: string; top: string; sources: string[]; testbenches: string[]; testbenchTop: string | null; includeDirs: string[]; dependencies: string[]; defines: Record<string, string>; clockPort: string | null; clockPeriodNs: number | null }) =>
    request<ProjectInfo>("/api/v1/projects/import-rtl", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(config) }),
  portability: (descriptorPath: string) => request<{ status: string; readyForTapeout: false; inputs: string[]; findings: { severity: "blocker" | "warning"; code: string; detail: string; path: string | null; line: number | null }[]; platforms: { name: string; support: string }[] }>(`/api/v1/projects/portability?descriptorPath=${encodeURIComponent(descriptorPath)}`),
  exportHandoff: (descriptorPath: string) => request<{ path: string; readyForTapeout: false; files: number; sha256: string }>("/api/v1/projects/handoff", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath }) }),
  health: () => request<Health>("/api/v1/health").then(checkHealthAnswer),
  /** `replace`: a file that is there goes to the project trash. `existing`: one that fits was there and is used as it is. `trashed`: where the old file is now. */
  createSdcTemplate: (descriptorPath: string, replace = false) => request<{ path: string; project: import("../types").ProjectInfo; ports: number; /** What the person has to know: what became of the file that was there, or the missing period of a second clock. */ note?: string; existing?: boolean; trashed?: string | null }>("/api/v1/projects/sdc-template", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, replace }) }),
  processNodes: () => request<import("../types").ProcessNode[]>("/api/v1/pdks"),
  chipGuide: (descriptorPath: string) => request<import("../types").ChipGuide>(`/api/v1/projects/guide?descriptorPath=${encodeURIComponent(descriptorPath)}`),
  compareJobs: (jobId: string, other: string) => request<import("../components/RunCompare").RunComparison>(`/api/v1/jobs/${encodeURIComponent(jobId)}/compare?other=${encodeURIComponent(other)}`),
  projectOverview: (descriptorPath: string) => request<import("../types").ProjectOverview>(`/api/v1/projects/overview?descriptorPath=${encodeURIComponent(descriptorPath)}`),
  earlierRuns: (descriptorPath: string) => request<import("../types").EarlierRunList>(`/api/v1/projects/earlier-runs?descriptorPath=${encodeURIComponent(descriptorPath)}`),
  addWaiver: (descriptorPath: string, jobId: string, check: string, reason: string, author: string) => request<{ waivers: import("../types").Waiver[] }>("/api/v1/projects/waivers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, jobId, check, reason, author }) }),
  removeWaiver: (descriptorPath: string, jobId: string, check: string) => request<{ waivers: import("../types").Waiver[] }>("/api/v1/projects/waivers/remove", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, jobId, check }) }),
  designHierarchy: (descriptorPath: string, view: "synthesis" | "simulation" = "synthesis") => request<import("../types").DesignHierarchy>(`/api/v1/projects/hierarchy?descriptorPath=${encodeURIComponent(descriptorPath)}&view=${view}`),
  waferSpaceStatus: (descriptorPath: string) => request<import("../types").WaferSpaceStatus>(`/api/v1/targets/waferspace?descriptorPath=${encodeURIComponent(descriptorPath)}`),
  tinyTapeoutStatus: (descriptorPath: string) => request<import("../types").TinyTapeoutStatus>(`/api/v1/targets/tinytapeout?descriptorPath=${encodeURIComponent(descriptorPath)}`),
  tinyTapeoutRepoChecks: (descriptorPath: string) => request<import("../types").TinyTapeoutRepoChecks>("/api/v1/targets/tinytapeout/repo-checks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath }) }),
  tinyTapeoutGitHub: (descriptorPath: string, repository: string) => request<import("../types").TinyTapeoutGitHub>("/api/v1/targets/tinytapeout/github", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, repository }) }),
  tinyTapeoutExport: (descriptorPath: string) => request<import("../types").TinyTapeoutExport>("/api/v1/targets/tinytapeout/export", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath }) }),
  runtimeSetupStatus: () => request<RuntimeSetupState>("/api/v1/runtime/wsl"),
  planRuntimeSetup: (setup: RuntimeSetupRequest) =>
    request<RuntimeSetupState>("/api/v1/runtime/wsl/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(setup),
    }),
  startRuntimeSetup: (setup: RuntimeSetupRequest) =>
    request<RuntimeSetupState>("/api/v1/runtime/wsl/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(setup),
    }),
  toolchainStatus: () => request<ToolchainStatus>("/api/v1/tools"),
  launchTool: (tool: "xschem" | "magic" | "klayout" | "openroad", projectRoot: string, path?: string) =>
    request<ToolLaunch>("/api/v1/tools/launch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tool, projectRoot, path }),
    }),
  /** INT-05: the first failure of a simulation job (milestone W7); the viewer reads it through `failureOf`. */
  simEvents: (jobId: string) => request<unknown>(`/api/v1/jobs/${encodeURIComponent(jobId)}/sim-events`),
  launchEmbeddedTool: (tool: "xschem" | "magic" | "klayout" | "openroad" | "yosys" | "gtkwave", projectRoot: string, path?: string, pdk?: import("../types").PdkNode, scl?: string, top?: string, focus?: string, focusNets?: string[], markers?: string) =>
    request<ToolLaunch>("/api/v1/tools/embedded", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tool, projectRoot, path, pdk, scl, top, focus, focusNets, markers, ...nativeSize() }),
    }),
  drcFindings: (descriptorPath: string, jobId: string) =>
    request<{ gds: string | null; findings: import("../types").DrcFinding[]; truncated: boolean; /** Findings of a layout check without coordinates. */ leftOut?: number }>(`/api/v1/projects/drc-findings?descriptorPath=${encodeURIComponent(descriptorPath)}&jobId=${encodeURIComponent(jobId)}`),
  getEmbeddedTool: (id: string) => request<ToolLaunch>(`/api/v1/tools/embedded/${encodeURIComponent(id)}`),
  stopEmbeddedTool: (id: string) => request<ToolLaunch>(`/api/v1/tools/embedded/${encodeURIComponent(id)}/stop`, { method: "POST" }),
  probeNative: (id: string, signal: string) => request<ToolLaunch>(`/api/v1/tools/embedded/${encodeURIComponent(id)}/probe`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ signal }),
  }),
  crossProbe: (descriptorPath: string, signal: string) => request<{ signal: string; net: string; note: string; references: { path: string; line: number; text: string; nativeTool: "magic" | "xschem" | null }[] }>(`/api/v1/projects/cross-probe?descriptorPath=${encodeURIComponent(descriptorPath)}&signal=${encodeURIComponent(signal)}`),
  createProject: (parentPath: string, name: string, template: ProjectTemplate = "counter") =>
    request<ProjectInfo>("/api/v1/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ parentPath, name, template }),
    }),
  /** What `createProject` would refuse, before anything is made. */
  checkNewProject: (parentPath: string, name: string, template: ProjectTemplate = "empty") =>
    request<{ path: string }>("/api/v1/projects/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ parentPath, name, template }),
    }),
  openProject: (descriptorPath: string) =>
    request<ProjectInfo>("/api/v1/projects/open", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ descriptorPath }),
    }),
  listFiles: (root: string) =>
    request<ProjectFile[]>(`/api/v1/projects/files?root=${encodeURIComponent(root)}`),
  latestSynthesis: (root: string) =>
    request<ProjectFile | null>(`/api/v1/projects/latest-synthesis?root=${encodeURIComponent(root)}`),
  readFile: async (root: string, path: string) => {
    const response = await fetch(
      `${HTTP_BASE}/api/v1/projects/file?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`,
    );
    if (!response.ok) {
      const body = (await response.json()) as { detail?: string };
      throw new Error(body.detail ?? response.statusText);
    }
    const text = await response.text();
    if (!ownLostSave(root, path, text)) unanswered.delete(fileKey(root, path)); // somebody else wrote since: the lost saves are over
    return text;
  },
  rawFileUrl: (root: string, path: string) => withTokenQuery(`${HTTP_BASE}/api/v1/projects/raw?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`),
  /** The same route for code that fetches by itself (the waveform engine): no token in the URL; it travels as a header. */
  rawFileRequest: (root: string, path: string) => ({ url: `${HTTP_BASE}/api/v1/projects/raw?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`, headers: tokenHeaders() }),
  /** A file of this PC as it is, for what is no text. */
  uploadFile: (descriptorPath: string, path: string, file: Blob, replace: boolean) =>
    send(`/api/v1/projects/upload?descriptorPath=${encodeURIComponent(descriptorPath)}&path=${encodeURIComponent(path)}&replace=${replace}`, { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: file }).then(() => undefined),
  /** `expected` is the text last read or written here: when the file holds another one by now, nothing is written (`fileChanged`). */
  writeFile,
  verilatorStatus: (descriptorPath?: string) => request<ToolStatus>(`/api/v1/tools/verilator${descriptorPath ? `?descriptorPath=${encodeURIComponent(descriptorPath)}` : ""}`),
  yosysStatus: (descriptorPath?: string) => request<ToolStatus>(`/api/v1/tools/yosys${descriptorPath ? `?descriptorPath=${encodeURIComponent(descriptorPath)}` : ""}`),
  ngspiceStatus: (descriptorPath?: string) => request<ToolStatus>(`/api/v1/tools/ngspice${descriptorPath ? `?descriptorPath=${encodeURIComponent(descriptorPath)}` : ""}`),
  layoutStatus: (descriptorPath?: string) => request<ToolStatus>(`/api/v1/tools/layout${descriptorPath ? `?descriptorPath=${encodeURIComponent(descriptorPath)}` : ""}`),
  postLayoutStatus: (descriptorPath?: string) => request<ToolStatus>(`/api/v1/tools/post-layout${descriptorPath ? `?descriptorPath=${encodeURIComponent(descriptorPath)}` : ""}`),
  rcTransientStatus: (descriptorPath?: string) => request<ToolStatus>(`/api/v1/tools/rc-transient${descriptorPath ? `?descriptorPath=${encodeURIComponent(descriptorPath)}` : ""}`),
  caceStatus: () => request<ToolStatus>("/api/v1/tools/cace"),
  signoff: (descriptorPath: string) => request<{ readyForTapeout: boolean; checks: { name: string; passed: boolean; detail: string }[]; evidence: { job: string; path: string; sha256: string }[] }>(`/api/v1/projects/signoff?descriptorPath=${encodeURIComponent(descriptorPath)}`),
  flowStatus: async (flow: string, pdk: string, scl: string, descriptorPath?: string) => {
    const adapters = await request<import("../types").FlowAdapterStatus[]>(`/api/v1/flows/adapters?pdk=${encodeURIComponent(pdk)}&scl=${encodeURIComponent(scl)}${descriptorPath ? `&descriptorPath=${encodeURIComponent(descriptorPath)}` : ""}`);
    return adapters.find((adapter) => adapter.id === flow) ?? adapters[0];
  },
  librelaneStatus: (pdk: string, scl: string) =>
    request<FlowAdapterStatus>(
      `/api/v1/tools/librelane?pdk=${encodeURIComponent(pdk)}&scl=${encodeURIComponent(scl)}`,
    ),
  /** One test: without `test` the first one, and without `engine` in the simulator that its settings name. `seed`: the random number of this one run, in place of the one of the settings. */
  startSimulation: (descriptorPath: string, engine?: "verilator" | "iverilog", test?: string, seed?: number, measure?: boolean) =>
    request<Job>("/api/v1/simulations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ descriptorPath, engine, test, seed, measure }),
    }),
  /** Every test of the project, or those that have failed, one after the other. */
  startTests: (descriptorPath: string, which: "all" | "failed", measure?: boolean) =>
    request<TestListRecord>("/api/v1/test-lists", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, which, measure }) }),
  /** The tests that run now, else the last ones that did since the service began. */
  testList: (descriptorPath: string) => request<TestListRecord | null>(`/api/v1/test-lists?descriptorPath=${encodeURIComponent(descriptorPath)}`),
  cancelTests: (id: string) => request<TestListRecord | null>(`/api/v1/test-lists/${encodeURIComponent(id)}/cancel`, { method: "POST" }),
  prepareAiFile: (descriptorPath: string, path: string, content: string) => request<{ id: string; diff: string; warning: string }>("/api/v1/ai/proposals", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, path, content }) }),
  approveAiFile: (id: string) => request<{ recovery: string }>("/api/v1/ai/proposals/approve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, approved: true }) }),
  rejectAiFile: (id: string) => request("/api/v1/ai/proposals/reject", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) }),
  startSta: (settings: Record<string, unknown>) => request<Job>("/api/v1/timing/sta", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(settings) }),
  exportSignalHandoff: (settings: Record<string, unknown>) => request<{ includePath: string; manifestPath: string }>("/api/v1/mixed/signal-handoff", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(settings) }),
  planToolInstall: (settings: Record<string, unknown>) => request<{ sha256: string; warning: string; repositoryVersions: string; packageChanges: string; command: string[] }>("/api/v1/suite/install-plan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(settings) }),
  availableToolVersions: (descriptorPath: string, tool: string) => request<{ tool: string; package: string; versions: string[]; warning: string }>("/api/v1/suite/available-versions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, tool }) }),
  installToolVersion: (settings: Record<string, unknown>) => request<Job>("/api/v1/suite/install", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(settings) }),
  startSpiceSimulation: (descriptorPath: string) =>
    request<Job>("/api/v1/simulations/spice", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ descriptorPath }),
    }),
  prepareSubmission: (descriptorPath: string) => request<{ directory: string; readyForTapeout: boolean; templateRevision: string; blockers: string[]; files: Record<string, string>; integration?: { layout: string; precheck: { passed: number; failed: number }; pdkRevision: string; lvsScope: string } | null }>("/api/v1/submission/prepare", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath }) }),
  bridgePwm: (descriptorPath: string) =>
    request<{ edges: number; paths: string[]; sourceJob: string; /** The test that made the waveform, in a project with several. */ test?: string }>("/api/v1/mixed/bridge-pwm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ descriptorPath }),
    }),
  canStartLayout: (descriptorPath: string) => request<{ possible: boolean; reason: string | null }>(`/api/v1/layout/start?descriptorPath=${encodeURIComponent(descriptorPath)}`, undefined, false),
  startLayoutFromDrawing: (descriptorPath: string) => request<import("../components/LayoutStart").LayoutBegun>("/api/v1/layout/start", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath }) }),
  startLayoutVerification: (descriptorPath: string) =>
    request<Job>("/api/v1/layout/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ descriptorPath }),
    }),
  makeBlockFiles: (descriptorPath: string, jobId: string, overwrite: boolean) =>
    request<{ state: "made" | "exists"; files: string[]; message: string }>("/api/v1/layout/block-files", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ descriptorPath, jobId, overwrite }),
    }),
  startPostLayoutTransient: (descriptorPath: string) =>
    request<Job>("/api/v1/layout/transient", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ descriptorPath }),
    }),
  startRcTransient: (descriptorPath: string) =>
    request<Job>("/api/v1/layout/rc-transient", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ descriptorPath }),
    }),
  startSignoff: (descriptorPath: string) => request<Job>("/api/v1/signoff/run", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath }) }),
  startRtlLint: (descriptorPath: string) => request<Job>("/api/v1/engineering/rtl-lint", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath }),
  }),
  startDigitalCheck: (descriptorPath: string, mode: "formal" | "equivalence" | "cdc" | "constraints") => request<Job>("/api/v1/engineering/digital", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, mode }),
  }),
  timingPaths: (descriptorPath: string) => request<{ reports: { path: string; jobId: string; current: boolean; sha256: string; database?: string | null; paths: { startpoint: string; endpoint?: string; line: number; slackNs?: number; nets?: string[] }[] }[]; truncated: boolean }>("/api/v1/engineering/timing-paths", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath }),
  }),
  startCace: (descriptorPath: string) => request<Job>("/api/v1/characterization/cace", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath }),
  }),
  startMonteCarlo: (descriptorPath: string) => request<Job>("/api/v1/characterization/monte-carlo", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath }),
  }),
  conditions: (descriptorPath: string) => request<ConditionsOffer>(`/api/v1/characterization/conditions?descriptorPath=${encodeURIComponent(descriptorPath)}`),
  startConditions: (descriptorPath: string, choice: ConditionsChoice) => request<Job>("/api/v1/characterization/conditions", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, choice }),
  }),
  startAsicFlow: (descriptorPath: string, options: { toStep?: string; skipSteps?: string[]; block?: string; again?: boolean } = {}) =>
    request<Job>("/api/v1/flows/asic", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ descriptorPath, ...options }),
    }),
  librelaneCatalogue: (descriptorPath: string, refresh = false) =>
    request<LibreLaneCatalogue>(`/api/v1/flows/librelane/catalogue?descriptorPath=${encodeURIComponent(descriptorPath)}&refresh=${refresh}`),
  cellChoices: (descriptorPath: string) => request<CellChoices>(`/api/v1/flows/cells?descriptorPath=${encodeURIComponent(descriptorPath)}`),
  validateOverrides: (descriptorPath: string, overrides: Record<string, unknown>) =>
    request<{ valid: boolean; error: string | null; config: Record<string, unknown>; paths: string[] }>("/api/v1/flows/librelane/validate-overrides", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, overrides }),
    }),
  createTerminal: (descriptorPath: string, cwd = "", command = "") =>
    request<{ id: string; token: string; title: string; cwd: string; running: boolean }>("/api/v1/terminals", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, cwd, command }),
    }),
  closeTerminal: (id: string) => request<{ closed: boolean }>(`/api/v1/terminals/${encodeURIComponent(id)}/close`, { method: "POST" }),
  searchProject: (descriptorPath: string, query: string, regex = false, caseSensitive = false) =>
    request<{ results: { path: string; line: number; column: number; text: string }[]; truncated: boolean; filesSearched: number }>(
      `/api/v1/projects/search?descriptorPath=${encodeURIComponent(descriptorPath)}&query=${encodeURIComponent(query)}&regex=${regex}&caseSensitive=${caseSensitive}`),
  fileOperation: (descriptorPath: string, op: "create_file" | "create_folder" | "rename" | "trash" | "restore", path: string, newPath?: string, updateSettings?: boolean) =>
    request<{ path?: string; original?: string; trashed?: string; /** With `updateSettings`. */ project?: ProjectInfo; left?: FileUse[] }>("/api/v1/projects/file-ops", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, op, path, newPath, updateSettings }),
    }),
  /** The places of the project settings that name this file, or a file of this folder. */
  fileUses: (descriptorPath: string, path: string) =>
    request<{ uses: FileUse[] }>(`/api/v1/projects/file-uses?${new URLSearchParams({ descriptorPath, path })}`).then(answer => answer.uses),
  /** The modules of the project's Verilog files, for the settings that name one. */
  projectModules: (descriptorPath: string) => request<ProjectModules>(`/api/v1/projects/modules?descriptorPath=${encodeURIComponent(descriptorPath)}`),
  listTrash: (descriptorPath: string) => request<TrashedItems>(`/api/v1/projects/trash?descriptorPath=${encodeURIComponent(descriptorPath)}`),
  /** The chip planner sends this and the next one by itself, so only `ask` (its button) may open the trust question. */
  chipCorePorts: (descriptorPath: string, ask = false) =>
    request<{ top: string; ports: Record<string, ChipPort> } & ChipReference>(`/api/v1/chip/core-ports?descriptorPath=${encodeURIComponent(descriptorPath)}`, undefined, ask),
  chipPlan: (descriptorPath: string, chip?: ChipSection) =>
    request<ChipPlanResult>("/api/v1/chip/plan", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, chip }),
    }, false),
  jobSteps: (jobId: string) => request<JobSteps>(`/api/v1/jobs/${encodeURIComponent(jobId)}/steps`),
  debugAlias: (jobId: string) => request<{ alias: string; created: boolean }>(`/api/v1/jobs/${encodeURIComponent(jobId)}/debug-alias`, { method: "POST" }),
  experimentCatalogue: (descriptorPath: string) =>
    request<ExperimentCatalogue>(`/api/v1/experiments/catalogue?descriptorPath=${encodeURIComponent(descriptorPath)}`),
  previewExperiment: (body: ExperimentRequest, signal?: AbortSignal) => request<ExperimentPlan>("/api/v1/experiments/preview", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
  }),
  createExperiment: (body: ExperimentRequest) => request<Experiment>("/api/v1/experiments", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }),
  listExperiments: (descriptorPath: string) =>
    request<Experiment[]>(`/api/v1/experiments?descriptorPath=${encodeURIComponent(descriptorPath)}`),
  experimentAction: (descriptorPath: string, experimentId: string, action: "cancel" | "resume") =>
    request<Experiment>(`/api/v1/experiments/${encodeURIComponent(experimentId)}/${action}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath }),
    }),
  candidateAction: (descriptorPath: string, experimentId: string, candidateId: string, action: "cancel" | "retry") =>
    request<Experiment>(`/api/v1/experiments/${encodeURIComponent(experimentId)}/candidates/${encodeURIComponent(candidateId)}/${action}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath }),
    }),
  exportExperiment: (descriptorPath: string, experimentId: string) =>
    request<{ directory: string; files: Record<string, string>; readyForTapeout: false }>(`/api/v1/experiments/${encodeURIComponent(experimentId)}/export`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath }),
    }),
  promotionPreview: (descriptorPath: string, experimentId: string, candidateId: string) =>
    request<PromotionPreview>(`/api/v1/experiments/${encodeURIComponent(experimentId)}/promotion?descriptorPath=${encodeURIComponent(descriptorPath)}&candidateId=${encodeURIComponent(candidateId)}`),
  promoteCandidate: (descriptorPath: string, experimentId: string, candidateId: string, expectedDescriptor: ProjectInfo["descriptor"]) =>
    request<{ project: ProjectInfo; changes: PromotionPreview["changes"] }>(`/api/v1/experiments/${encodeURIComponent(experimentId)}/promote`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ descriptorPath, candidateId, expectedDescriptor, confirm: true }),
    }),
  /** The runs, newest first: of one project folder with `root`, and with the last `logs` lines of each log. */
  listJobs: (root?: string, options: { logs?: number; signal?: AbortSignal } = {}) => {
    const query = new URLSearchParams({ ...(root === undefined ? {} : { root }), ...(options.logs === undefined ? {} : { logs: String(options.logs) }) }).toString();
    return request<Job[]>(`/api/v1/jobs${query && `?${query}`}`, options.signal ? { signal: options.signal } : undefined);
  },
  runFindings: (jobId: string) => request<import("../types").RunFindings>(`/api/v1/jobs/${encodeURIComponent(jobId)}/findings`),
  // Open evidence: where one finding of a saved build is. It reads the run's saved files only and never starts a tool.
  runEvidence: (jobId: string, selector: import("../types").EvidenceSelector = {}) => {
    const query = new URLSearchParams();
    if (selector.check) query.set("check", selector.check);
    if (selector.step) query.set("step", selector.step);
    return request<import("../types").RunEvidence>(`/api/v1/jobs/${encodeURIComponent(jobId)}/evidence${query.size ? `?${query}` : ""}`);
  },
  getJob: (jobId: string) => request<Job>(`/api/v1/jobs/${encodeURIComponent(jobId)}`),
  // RTL-to-GDSII pipeline records (daemon/nanomuckd/pipeline.py) and the GDS viewer.
  startPipeline: (descriptorPath: string, options: { simulate?: boolean; toStep?: string } = {}) =>
    request<import("../ide/pipeline").PipelineManifest>("/api/v1/pipelines", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, simulate: options.simulate ?? true, toStep: options.toStep ?? null }) }),
  listPipelines: (descriptorPath: string) =>
    request<{ runs: import("../ide/pipeline").PipelineRunSummary[] }>(`/api/v1/pipelines?descriptorPath=${encodeURIComponent(descriptorPath)}`),
  /** `runId` is a pipeline id (pl-…), a build id (asic-…) or "latest". */
  getPipeline: (descriptorPath: string, runId = "latest") =>
    request<import("../ide/pipeline").PipelineRecord>(`/api/v1/pipelines/${encodeURIComponent(runId)}?descriptorPath=${encodeURIComponent(descriptorPath)}`),
  cancelPipeline: (runId: string) =>
    request<import("../ide/pipeline").PipelineManifest>(`/api/v1/pipelines/${encodeURIComponent(runId)}/cancel`, { method: "POST" }),
  recordExternalOutcome: (descriptorPath: string, jobId: string, status: "submitted" | "accepted" | "rejected", reference: string, notes: string) =>
    request<import("../ide/pipeline").ExternalRecord>("/api/v1/pipelines/external-outcome", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, jobId, status, reference, notes }) }),
  gdsInfo: (descriptorPath: string, path: string, top?: string) =>
    request<import("../ide/pipeline").GdsInfo>(`/api/v1/gds/info?descriptorPath=${encodeURIComponent(descriptorPath)}&path=${encodeURIComponent(path)}${top ? `&top=${encodeURIComponent(top)}` : ""}`),
  // `signal` aborts the request (the viewer aborts the window it no longer needs); `cells` asks for the cell outlines.
  gdsWindow: (descriptorPath: string, path: string, window: [number, number, number, number], options: { minSize?: number; maxShapes?: number; layers?: string[]; top?: string; cells?: boolean; signal?: AbortSignal } = {}) => {
    const query = new URLSearchParams({ descriptorPath, path, x0: String(window[0]), y0: String(window[1]), x1: String(window[2]), y1: String(window[3]), minSize: String(options.minSize ?? 0) });
    if (options.maxShapes) query.set("maxShapes", String(options.maxShapes));
    if (options.layers) query.set("layers", options.layers.join(",")); // an empty list asks for no layer, only the cells
    if (options.top) query.set("top", options.top);
    if (options.cells) query.set("cells", "1");
    return request<import("../ide/pipeline").GdsWindow>(`/api/v1/gds/window?${query.toString()}`, options.signal ? { signal: options.signal } : undefined);
  },
  recheckJob: (jobId: string, descriptorPath: string) => request<Job>(`/api/v1/jobs/${encodeURIComponent(jobId)}/recheck`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath }) }),
  cancelJob: (jobId: string) =>
    request<Job>(`/api/v1/jobs/${encodeURIComponent(jobId)}/cancel`, { method: "POST" }),
  startJobNow: (jobId: string) =>
    request<Job>(`/api/v1/jobs/${encodeURIComponent(jobId)}/start-now`, { method: "POST" }),
  artifactUrl: (jobId: string, path: string) =>
    `${HTTP_BASE}/api/v1/jobs/${encodeURIComponent(jobId)}/artifacts/${path
      .split("/")
      .map(encodeURIComponent)
      .join("/")}`,
  // Renders the saved schematic with Xschem, which runs Tcl that the project controls: call this
  // only from the person's own click on a button that says so.
  renderSchematic: async (root: string, path: string) =>
    (await send("/api/v1/projects/schematic", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ root, path, runProjectCode: true }) })).blob(),
  // A URL the browser loads by itself (an <img>, a link) cannot carry the token header: this adds the token to the URL
  // when there is one (SEC-2). `artifactUrl` stays plain because callers append `?view=true` or `?tail=` to it.
  browserUrl: (url: string) => withTokenQuery(url),
};

/** An earlier run as the output viewers take a run: its files are read under the view id (`artifactUrl`), saved waveform
 * views go by `runId` as for any run, and it never reads as succeeded. Only for the viewers: it is not a job. */
export function earlierRunJob(run: import("../types").EarlierRun): Job {
  return {
    id: run.id, runId: run.runId, recordedIn: run.recordedIn, runName: run.runName, kind: run.kind,
    projectRoot: run.projectRoot, projectName: run.projectName, status: "cancelled", stage: "earlier", progress: 0,
    createdAt: run.createdAt ?? "", startedAt: run.startedAt, completedAt: run.completedAt, benchId: run.benchId,
    artifacts: run.artifacts, error: run.error, commands: [], toolVersions: {}, logs: [], stages: [], metrics: null,
    generatedConfig: null, errorDetails: null, buildEvidence: null,
  };
}
