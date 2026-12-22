// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as client from "../api/diagnosticsClient";
import {
  normalizePreview, normalizeRepairPlan, normalizeRepairRun, normalizeSaved,
  type BundlePreview, type RepairPlan, type RepairRunResult, type SavedBundle,
} from "../ide/diagnostics";
import { resetShell, setShell } from "./CopyCommand";
import { DiagnosticsOverlay, DiagnosticsPanel, type DiagnosticsPanelProps } from "./DiagnosticsPanel";
import { textWithInfo } from "../ui/testing";

vi.mock("../api/diagnosticsClient", () => ({
  getRepairPlan: vi.fn(), runRepair: vi.fn(), previewBundle: vi.fn(), saveBundle: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// -------------------------------------------------------------------------------- what the daemon answers

const NEVER = ["delete or move your projects, your recorded runs or any of your files", "send anything anywhere"];

const RESTART_ITEM = {
  id: "restart-wsl", order: 40, title: "Restart the Linux environment",
  problem: "None of the tools answered. The Linux environment may be stuck: when one program is killed for lack of memory, WSL can keep failing every session until the environment restarts.",
  evidence: [{ label: "Tool check", value: "no tool answered" }, { label: "Environment", value: "NanoMuck" }],
  command: ["wsl.exe", "--terminate", "NanoMuck"],
  steps: ["Stop the Linux environment 'NanoMuck' (wsl.exe --terminate NanoMuck). Only this one.", "Do not start it: it starts by itself the next time a tool runs."],
  action: { kind: "run", label: "Restart the environment", target: null }, executable: true, whyNotExecutable: null,
  needsElevation: false, elevationNote: "", needsRestart: "wsl", restartNote: "The Linux environment stops and starts again by itself.",
  canLoseData: false, dataSafety: "Your projects, your recorded runs and the environment itself are not touched; it is only stopped and starts again.",
  interrupts: "Everything running inside the Linux environment stops: terminals and tool windows you have open close, and unsaved work in them is lost. Save it first.",
  blockedBy: [],
};
const RESUME_ITEM = {
  id: "resume-setup", order: 60, title: "Restart Windows, then resume setup",
  problem: "Windows has to restart to finish enabling WSL. Nothing that already finished is repeated afterwards.",
  evidence: [{ label: "Setup record", value: "reboot required" }],
  command: null, steps: ["Open Runtime Setup, review the plan it shows, then choose Resume setup."],
  action: { kind: "open_runtime_setup", label: "Open Runtime Setup and choose Resume setup", target: null }, executable: false,
  whyNotExecutable: "Setup can need administrator approval, a restart and a long download, so you start it in Runtime Setup, never from here.",
  needsElevation: true, elevationNote: "Windows asks for administrator approval to install WSL.", needsRestart: "windows",
  restartNote: "Restart Windows first, then reopen NanoMuck.", canLoseData: false,
  dataSafety: "Setup never deletes projects, recorded runs or your other WSL distributions; it repeats only what did not finish.",
  interrupts: null, blockedBy: [],
};
const PDK_ITEM = {
  ...RESUME_ITEM, id: "install-pdk", order: 80, title: "Install or update the process kit (PDK)", problem: "gf180mcuD is not installed in the Linux runtime.",
  action: { kind: "open_guide", label: "How to install this PDK", target: "docs/PDKS.md#installing-gf180mcu-and-ihp-sg13g2" },
  needsElevation: false, needsRestart: "none", restartNote: "", elevationNote: "",
};
const LOG = [{
  id: "f37708f43e7c", actionId: "restart-wsl", title: "Restart the Linux environment", startedAt: "2026-11-23T09:00:00Z", finishedAt: "2026-11-23T09:00:20Z",
  outcome: "done", message: "Stopped 'NanoMuck'. It started again by itself and answers.", command: ["wsl.exe", "--terminate", "NanoMuck"],
  details: ["The environment answered after about 6 s"],
}];
const plan = (items: unknown[], extra: Record<string, unknown> = {}): RepairPlan => normalizeRepairPlan({
  generatedAt: "2026-11-24T03:00:00Z", overall: items.length ? "blocked" : "ready", summary: items.length ? `${items.length} fixes proposed.` : "Nothing needs repairing: every check passed just now.",
  items, busy: [], unchecked: [], log: [], logProblem: null, never: NEVER, ...extra,
});
const runResult = (outcome = "done", ok = true): RepairRunResult => normalizeRepairRun({
  ok, results: [{ actionId: "restart-wsl", title: "Restart the Linux environment", outcome, message: outcome === "done" ? "Stopped 'NanoMuck'. It started again by itself and answers." : "WSL did not stop 'NanoMuck': access denied.",
    details: ["wsl.exe --terminate NanoMuck: ok (The operation completed successfully.)"], startedAt: "2026-11-24T03:00:01Z", finishedAt: "2026-11-24T03:00:02Z", logged: true }],
  log: LOG,
});

const ENTRIES = [
  { id: "versions", name: "versions.json", title: "Versions", source: "The app, the service, the runtime and the build", kind: "facts", available: true, reason: null, included: true,
    bytes: 422, lines: 24, sha256: "3c23db9f", preview: "{\n  \"app\": { \"version\": \"0.4.0-test\" }\n}", previewTruncated: false, redactions: {} },
  { id: "setup-log", name: "setup-log.txt", title: "Runtime Setup log", source: "The last lines Runtime Setup wrote", kind: "log", available: true, reason: null, included: true,
    bytes: 2048, lines: 12, sha256: "fe90b120", preview: "Downloading for <user> to <wsl-location>\nmail <email> from <ip>\n", previewTruncated: true, redactions: { email: 2, "user-name": 1 } },
  { id: "jobs", name: "jobs.json", title: "Recent runs (records)", source: "Metadata and the last log lines", kind: "record", available: false,
    reason: "No run records are known.", included: false, bytes: 0, lines: 0, sha256: null, preview: "", previewTruncated: false, redactions: {} },
];
const preview = (): BundlePreview => normalizePreview({
  previewId: "a".repeat(32), generatedAt: "2026-11-24T03:00:00Z", expiresInSeconds: 900, entries: ENTRIES, totalBytes: 2470,
  alwaysIncluded: [{ name: "README.txt", title: "What this is", bytes: 1227 }, { name: "manifest.json", title: "Every file with its SHA-256", bytes: null }],
  redaction: { notice: "Redaction works by pattern and is not a guarantee: read the preview before you save.",
    rules: [{ id: "email", label: "E-mail addresses", example: "ada@example.org  ->  <email>" }] },
  never: ["your project source files, testbenches or constraints"], network: "Nothing is sent anywhere. This bundle is written to a folder you choose; sharing it is up to you.",
});
const saved = (fromPreview = true): SavedBundle => normalizeSaved({
  path: "C:\\Users\\Ada\\Documents\\nanomuck-diagnostics-20261124T030000Z.zip", fileName: "nanomuck-diagnostics-20261124T030000Z.zip", bytes: 3295,
  sha256: "9e92781455ea", manifestSha256: "7122ab00a4229f1e4d7665dcf929256c6b9beaff7cdc63323e9a177d2940ece6", createdAt: "2026-11-24T03:00:00Z",
  entries: [{ name: "nanomuck-diagnostics/README.txt", bytes: 1227, sha256: "1a0a" }, { name: "nanomuck-diagnostics/versions.json", bytes: 422, sha256: "3c23" }],
  skipped: [], fromPreview, nextStep: "Attach this file to your bug report. To see what is inside first, open the zip: manifest.json lists every file with its SHA-256.",
});

// ------------------------------------------------------------------------------------------ harness

let root: Root | null = null;
let container: HTMLElement;
let mountPoint: HTMLElement;
const writeText = vi.fn<(text: string) => Promise<void>>();
beforeEach(() => {
  window.localStorage.clear();
  resetShell();
  setShell("powershell");
  mountPoint = document.createElement("div"); document.body.append(mountPoint); container = document.body; /* dialogs render in a portal on the body */ root = createRoot(mountPoint);
  vi.mocked(client.getRepairPlan).mockReset().mockResolvedValue(plan([]));
  vi.mocked(client.runRepair).mockReset();
  vi.mocked(client.previewBundle).mockReset().mockResolvedValue(preview());
  vi.mocked(client.saveBundle).mockReset().mockResolvedValue(saved());
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  mountPoint.remove();
  Reflect.deleteProperty(navigator, "clipboard");
  vi.useRealTimers();
});

const props = (overrides: Partial<DiagnosticsPanelProps> = {}): DiagnosticsPanelProps => ({
  connection: "connected", descriptorPath: "C:/chips/counter/counter.sbproj", appVersion: "0.4.0-test", appRevision: "abc1234",
  onChooseFolder: vi.fn().mockResolvedValue(null), onOpenRuntimeSetup: vi.fn(), ...overrides,
});
async function show(node: ReactNode) { await act(async () => { root!.render(node); }); }
async function mount(overrides: Partial<DiagnosticsPanelProps> = {}) {
  const given = props(overrides);
  await show(<DiagnosticsPanel {...given} />);
  return given;
}
async function click(element: Element) { await act(async () => { (element as HTMLElement).click(); }); }
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const button = (name: string | RegExp, within: ParentNode = container): HTMLButtonElement => {
  const found = [...within.querySelectorAll("button")].find(item => {
    const names = [item.textContent?.trim() ?? "", item.getAttribute("aria-label") ?? ""];
    return names.some(text => typeof name === "string" ? text === name : name.test(text));
  });
  if (!found) throw new Error(`No button ${String(name)}. Buttons: ${[...within.querySelectorAll("button")].map(item => item.textContent?.trim()).join(" | ")}`);
  return found as HTMLButtonElement;
};
const item = (id: string) => container.querySelector<HTMLElement>(`[data-item="${id}"]`)!;
const section = (name: "repair" | "bundle") => container.querySelector<HTMLElement>(`[data-section="${name}"]`)!;
const deferred = <T,>() => { let resolve!: (value: T) => void; let reject!: (reason: unknown) => void; const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; }); return { promise, resolve, reject }; };

describe("kept behind another view (ux-4)", () => {
  it("shows the result of a repair that ended while it was hidden, and reads the plan again only on return", async () => {
    vi.mocked(client.getRepairPlan).mockResolvedValue(plan([RESTART_ITEM]));
    const gate = deferred<RepairRunResult>();
    vi.mocked(client.runRepair).mockReturnValueOnce(gate.promise);
    const given = props();
    const view = (shown: boolean) => show(<DiagnosticsPanel {...given} shown={shown} />);
    await view(true);
    await click(button("Restart the environment"));
    await click(button("Run it"));
    await view(false);
    await view(true);
    expect(client.getRepairPlan).toHaveBeenCalledTimes(1); // a running repair is left to read the plan when it ends
    expect(button("Running…").disabled).toBe(true);
    await view(false);
    gate.resolve(runResult());
    await act(async () => { await gate.promise; });
    expect(client.getRepairPlan).toHaveBeenCalledTimes(2);
    await view(true);
    expect(client.getRepairPlan).toHaveBeenCalledTimes(3);
    expect(section("repair").querySelector('.dg-result[role="status"]')!.textContent).toContain("Repair finished");
  });
});

// ------------------------------------------------------------------------------------- the repair plan

describe("the repair plan", () => {
  it("is read when the service is connected, with this window's own build and the open project", async () => {
    await mount();
    expect(client.getRepairPlan).toHaveBeenCalledTimes(1);
    expect(client.getRepairPlan).toHaveBeenCalledWith(expect.objectContaining({
      appVersion: "0.4.0-test", appRevision: "abc1234", descriptorPath: "C:/chips/counter/counter.sbproj", refresh: false }));
    expect(section("repair").textContent).toContain("Nothing to repair");
    expect(section("repair").textContent).toContain("Nothing needs repairing: every check passed just now.");
    expect(container.querySelector('ol[aria-label="Proposed fixes"]')).toBeNull();
  });

  it("asks for nothing while the service is not connected, and again when it connects", async () => {
    await mount({ connection: "connecting" });
    expect(client.getRepairPlan).not.toHaveBeenCalled();
    await mount({ connection: "connected" });
    expect(client.getRepairPlan).toHaveBeenCalledTimes(1);
    await mount({ connection: "offline" });
    expect(section("repair").textContent).not.toContain("Nothing to repair");        // a stale answer is not kept
  });

  it("lists each fix with what is wrong, what it cannot lose, the evidence, the exact command and the steps", async () => {
    vi.mocked(client.getRepairPlan).mockResolvedValue(plan([RESTART_ITEM, RESUME_ITEM]));
    await mount();
    const cards = [...container.querySelectorAll<HTMLElement>("[data-item]")];
    expect(cards.map(card => card.dataset.item)).toEqual(["restart-wsl", "resume-setup"]);
    const restart = item("restart-wsl");
    expect(restart.querySelector("h4")!.textContent).toBe("Restart the Linux environment");
    expect(restart.textContent).toContain("None of the tools answered.");
    expect(restart.textContent).toContain("Loses nothing you saved.");
    expect(await textWithInfo(restart)).toContain("it is only stopped and starts again");
    expect(restart.textContent).toContain("Can run from here");
    expect(restart.textContent).toContain("Restarts the Linux environment");
    expect(restart.querySelector(".cc-text")!.textContent).toBe("wsl.exe --terminate NanoMuck");
    expect(restart.querySelectorAll("ol.dg-steps li")).toHaveLength(2);
    expect(restart.textContent).toContain("unsaved work in them is lost");
    const toggle = button(/^Evidence/, restart);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(restart.querySelector<HTMLElement>(".dg-details")!.hidden).toBe(true);
    await click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect([...restart.querySelectorAll("dt")].map(node => node.textContent)).toEqual(["Tool check", "Environment"]);
    const resume = item("resume-setup");
    expect(resume.textContent).toContain("You start it");
    expect(resume.textContent).toContain("Needs administrator approval");
    expect(resume.textContent).toContain("Restart Windows");
    expect(resume.textContent).toContain("Why you start it: Setup can need administrator approval");
  });

  it("never says an item loses nothing unless the service said so", async () => {
    vi.mocked(client.getRepairPlan).mockResolvedValue(plan([{ ...RESTART_ITEM, canLoseData: true, dataSafety: "" }]));
    await mount();
    const note = item("restart-wsl").querySelector(".dg-safe")!;
    expect(note.getAttribute("data-loses")).toBe("true");
    expect(note.textContent).toContain("May lose data.");
    expect(note.textContent).not.toContain("Loses nothing");
  });

  it("shows what is running that pauses repairs, and what could not be checked", async () => {
    vi.mocked(client.getRepairPlan).mockResolvedValue(plan([{ ...RESTART_ITEM, blockedBy: ["Counter Lab: chip build (ASIC flow) is running"] }],
      { busy: ["Counter Lab: chip build (ASIC flow) is running"], unchecked: ["NanoMuck app: not compared with the service"] }));
    await mount();
    expect(section("repair").textContent).toContain("Repairs are paused while something is running.");
    expect(section("repair").textContent).toContain("NanoMuck app: not compared with the service");
    const run = button("Restart the environment", item("restart-wsl"));
    expect(run.disabled).toBe(true);
    expect(item("restart-wsl").textContent).toContain("Waiting: Counter Lab: chip build (ASIC flow) is running");
  });

  it("opens Runtime Setup for a fix that needs it, and tells where to read for one that is a guide", async () => {
    vi.mocked(client.getRepairPlan).mockResolvedValue(plan([RESUME_ITEM, PDK_ITEM]));
    const given = await mount();
    await click(button("Open Runtime Setup and choose Resume setup", item("resume-setup")));
    expect(given.onOpenRuntimeSetup).toHaveBeenCalledTimes(1);
    expect(item("install-pdk").querySelectorAll("button.dg-btn-primary")).toHaveLength(0);
    expect(item("install-pdk").textContent).toContain("docs/PDKS.md");
    expect(item("install-pdk").textContent).toContain("installing gf180mcu and ihp sg13g2");
    expect(client.runRepair).not.toHaveBeenCalled();
  });

  it("says when the plan could not be read, and reads it again on request", async () => {
    vi.mocked(client.getRepairPlan).mockRejectedValueOnce(new Error("NanoMuck's service does not answer")).mockResolvedValue(plan([]));
    await mount();
    expect(section("repair").querySelector('[role="alert"]')!.textContent).toBe("The repair plan could not be read: NanoMuck's service does not answer");
    await click(button("Check again"));
    expect(client.getRepairPlan).toHaveBeenLastCalledWith(expect.objectContaining({ refresh: true }));
    expect(section("repair").querySelector('[role="alert"]')).toBeNull();
    expect(section("repair").textContent).toContain("Nothing to repair");
  });
});

// ------------------------------------------------------------------------------------- running a fix

describe("running a fix", () => {
  beforeEach(() => { vi.mocked(client.getRepairPlan).mockResolvedValue(plan([RESTART_ITEM, RESUME_ITEM])); });

  it("asks first, shows what it will do, and runs nothing until the person confirms", async () => {
    await mount();
    await click(button("Restart the environment"));
    expect(client.runRepair).not.toHaveBeenCalled();
    const confirm = item("restart-wsl").querySelector<HTMLElement>(".dg-confirm")!;
    expect(confirm.getAttribute("role")).toBe("group");
    expect(confirm.getAttribute("aria-label")).toBe("Confirm: Restart the Linux environment");
    expect(confirm.textContent).toContain("Before it runs");
    expect(confirm.textContent).toContain("Stop the Linux environment 'NanoMuck'");
    expect(confirm.textContent).toContain("unsaved work in them is lost");
    expect(confirm.textContent).toContain("The Linux environment stops and starts again by itself.");
    expect(document.activeElement).toBe(button("Run it", confirm));                      // the keyboard lands on the decision
    await click(button("Cancel", confirm));
    expect(item("restart-wsl").querySelector(".dg-confirm")).toBeNull();
    expect(document.activeElement).toBe(button("Restart the environment", item("restart-wsl")));   // and goes back
    expect(client.runRepair).not.toHaveBeenCalled();
  });

  it("runs exactly the one fix, with the acknowledgement and the context, then reads the plan again", async () => {
    const gate = deferred<RepairRunResult>();
    vi.mocked(client.runRepair).mockReturnValueOnce(gate.promise);
    const onRepaired = vi.fn();
    await mount({ onRepaired });
    await click(button("Restart the environment"));
    await click(button("Run it"));
    expect(client.runRepair).toHaveBeenCalledTimes(1);
    expect(client.runRepair).toHaveBeenCalledWith({
      actionIds: ["restart-wsl"], acknowledged: true, appVersion: "0.4.0-test", appRevision: "abc1234", descriptorPath: "C:/chips/counter/counter.sbproj" });
    expect(container.textContent).toContain("Running…");                                  // while it works nothing else can be started
    expect(item("restart-wsl").querySelector(".dg-confirm")!.textContent).toContain("keep this window open");
    expect(button("Running…").disabled).toBe(true);
    expect(button("Cancel").disabled).toBe(true);
    expect(button("Check again").disabled).toBe(true);
    gate.resolve(runResult());
    await act(async () => { await gate.promise; });
    expect(item("restart-wsl").querySelector(".dg-confirm")).toBeNull();                  // and the question is gone when it ends
    expect(onRepaired).toHaveBeenCalledTimes(1);
    expect(client.getRepairPlan).toHaveBeenCalledTimes(2);
    expect(client.getRepairPlan).toHaveBeenLastCalledWith(expect.objectContaining({ refresh: true }));
    const result = section("repair").querySelector('.dg-result[role="status"]')!;
    expect(result.getAttribute("data-ok")).toBe("true");
    expect(result.textContent).toContain("Repair finished");
    expect(result.textContent).toContain("Done");
    expect(result.textContent).toContain("Stopped 'NanoMuck'. It started again by itself and answers.");
    expect(result.textContent).toContain("wsl.exe --terminate NanoMuck: ok");
  });

  it("leaves the keyboard on the answer when the fix and its button are gone from the plan", async () => {
    vi.mocked(client.runRepair).mockResolvedValueOnce(runResult());
    vi.mocked(client.getRepairPlan).mockResolvedValueOnce(plan([RESTART_ITEM, RESUME_ITEM])).mockResolvedValue(plan([RESUME_ITEM]));
    await mount();
    await click(button("Restart the environment"));
    await click(button("Run it"));
    expect(item("restart-wsl")).toBeNull();
    const answer = section("repair").querySelector<HTMLElement>(".dg-result")!;
    expect(document.activeElement).toBe(answer);
    expect(answer.getAttribute("tabindex")).toBe("-1");
  });

  it("reports a fix that did not work in words, not colour", async () => {
    vi.mocked(client.runRepair).mockResolvedValueOnce(runResult("failed", false));
    await mount();
    await click(button("Restart the environment"));
    await click(button("Run it"));
    const result = section("repair").querySelector('.dg-result')!;
    expect(result.getAttribute("data-ok")).toBe("false");
    expect(result.textContent).toContain("Repair did not finish");
    expect(result.textContent).toContain("Did not work");
    expect(result.textContent).toContain("WSL did not stop 'NanoMuck': access denied.");
  });

  it("shows the service's refusal when a build started in the meantime", async () => {
    vi.mocked(client.runRepair).mockRejectedValueOnce(new Error("Repair is paused while something is running: Counter Lab: chip build (ASIC flow) is running"));
    await mount();
    await click(button("Restart the environment"));
    await click(button("Run it"));
    expect(section("repair").querySelector('[role="alert"]')!.textContent).toContain("The repair could not be run: Repair is paused while something is running");
    expect(client.getRepairPlan).toHaveBeenCalledTimes(2);                                 // and the plan is read again
  });

  it("never offers a run button for a fix the service did not mark as running from here", async () => {
    await mount();
    expect(item("resume-setup").querySelector('button[aria-describedby]')!.textContent).toBe("Open Runtime Setup and choose Resume setup");
    for (const label of ["Run it", "Run this repair"]) expect(() => button(label, item("resume-setup"))).toThrow();
  });
});

// ------------------------------------------------------------------------------------ the repair log

describe("what repair did before", () => {
  it("lists the log newest first on request, and says when it is empty or damaged", async () => {
    vi.mocked(client.getRepairPlan).mockResolvedValue(plan([], { log: LOG }));
    await mount();
    const toggle = button(/^What repair has done on this PC/);
    expect(toggle.textContent).toContain("(1)");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await click(toggle);
    const log = container.querySelector('ul[aria-label="Repair log, newest first"]')!;
    expect(log.textContent).toContain("Restart the Linux environment");
    expect(log.textContent).toContain("Done");
    expect(log.textContent).toContain("The environment answered after about 6 s");
    vi.mocked(client.getRepairPlan).mockResolvedValue(plan([], { log: [], logProblem: "The repair log is damaged; a copy is kept when the next repair is recorded." }));
    await click(button("Check again"));
    expect(container.querySelector('[role="alert"]')!.textContent).toContain("The repair log is damaged");
  });

  it("lists what repair never does", async () => {
    await mount();
    await click(button("What repair never does"));
    expect(section("repair").textContent).toContain("Repair never will delete or move your projects, your recorded runs or any of your files.");
    expect(section("repair").textContent).toContain("Repair never will send anything anywhere.");
  });
});

// ------------------------------------------------------------------------------------ the bundle

it("cuts no sentence of a fix in the middle; what follows the first one is behind the (i)", async () => {
  vi.mocked(client.getRepairPlan).mockResolvedValue(plan([{ ...RESTART_ITEM, problem: `${RESTART_ITEM.problem} Nothing else is changed.` }]));
  await mount();
  const item = container.querySelector<HTMLElement>('[data-item="restart-wsl"]')!;
  expect(item.querySelector(".dg-problem")!.textContent!.trim()).toBe("None of the tools answered.");
  expect(item.querySelector(".dg-safe")!.textContent!.trim()).toBe(`Loses nothing you saved. ${RESTART_ITEM.dataSafety}`);
  expect([...item.querySelectorAll(".dg-steps li")].map(step => step.textContent!.trim())).toEqual(["Stop the Linux environment 'NanoMuck' (wsl.exe --terminate NanoMuck). Only this one.", RESTART_ITEM.steps[1]]);
  expect(section("bundle").textContent).toContain("Nothing is sent anywhere.");
  expect(container.textContent!.replace("Save bundle…", "").replace("Choose folder…", "")).not.toContain("…");
});

describe("the diagnostics bundle", () => {
  it("shows nothing is sent anywhere before anything is collected, and collects only when asked", async () => {
    await mount();
    expect(client.previewBundle).not.toHaveBeenCalled();
    expect(section("bundle").textContent).toContain("Nothing is sent anywhere.");
    expect(await textWithInfo(section("bundle"))).toContain("never holds your project files, waveforms, layouts, passwords or keys");
    await click(button("Preview what would be saved"));
    expect(client.previewBundle).toHaveBeenCalledWith(expect.objectContaining({
      descriptorPath: "C:/chips/counter/counter.sbproj", appVersion: "0.4.0-test", appRevision: "abc1234", refresh: true }));
  });

  it("lists every file with its size and what was replaced in it, a checkbox each, and why one is missing", async () => {
    await mount();
    await click(button("Preview what would be saved"));
    const rows = [...container.querySelectorAll<HTMLElement>("[data-entry]")];
    expect(rows.map(row => row.dataset.entry)).toEqual(["versions", "setup-log", "jobs"]);
    const log = rows[1];
    expect(log.querySelector(".dg-entry-name")!.textContent).toBe("setup-log.txt");
    expect(log.textContent).toContain("2.0 KB, 12 lines.");
    expect(log.textContent).toContain("Replaced in this file: 2 e-mail addresses, 1 user name.");
    const checkbox = log.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(checkbox.checked).toBe(true);
    expect(container.querySelector<HTMLLabelElement>(`label[for="${checkbox.id}"]`)!.textContent).toContain("setup-log.txt");   // the name is the label
    const missing = rows[2];
    expect(missing.querySelector<HTMLInputElement>('input[type="checkbox"]')!.disabled).toBe(true);
    expect(missing.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(false);
    expect(missing.textContent).toContain("Not in the bundle: No run records are known.");
    expect(section("bundle").textContent).toContain("2 items can be saved; 2 ticked, about 2.4 KB.");
    expect(section("bundle").textContent).toContain("Always in the zip: README.txt and manifest.json.");
    expect(section("bundle").textContent).toContain("Redaction works by pattern and is not a guarantee");
  });

  it("shows the redacted text of an entry on request, in a focusable box", async () => {
    await mount();
    await click(button("Preview what would be saved"));
    const row = container.querySelector<HTMLElement>('[data-entry="setup-log"]')!;
    const toggle = button(/^Show the redacted text/, row);
    expect(toggle.textContent).toContain("(the start of it)");
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)!.hidden).toBe(true);
    expect(row.querySelector("pre")).toBeNull(); // half a megabyte of text is drawn only while somebody reads it
    await click(toggle);
    const box = row.querySelector<HTMLElement>("pre.dg-pre")!;
    expect(box.textContent).toContain("Downloading for <user> to <wsl-location>");
    expect(box.getAttribute("tabindex")).toBe("0");
    expect(box.getAttribute("aria-label")).toBe("Redacted text of setup-log.txt");
  });

  it("explains the redaction rules and what a bundle never holds", async () => {
    await mount();
    await click(button("Preview what would be saved"));
    await click(button("What is replaced, and what is not"));
    expect(container.querySelector('ul[aria-label="Redaction rules"]')!.textContent).toContain("E-mail addresses");
    expect(section("bundle").textContent).toContain("Never in a bundle");
    expect(section("bundle").textContent).toContain("your project source files, testbenches or constraints");
  });

  it("saves into the folder that was typed, only the ticked files, from the preview that was shown", async () => {
    const given = await mount();
    await click(button("Preview what would be saved"));
    await click(container.querySelector('[data-entry="versions"] input[type="checkbox"]')!);      // untick one
    expect(section("bundle").textContent).toContain("1 item, about 2.0 KB before compression");
    await type(container.querySelector<HTMLInputElement>(".dg-field input")!, "C:\\Users\\Ada\\Documents");
    await click(button("Save bundle…"));
    expect(given.onChooseFolder).not.toHaveBeenCalled();
    expect(client.saveBundle).toHaveBeenCalledTimes(1);
    expect(client.saveBundle).toHaveBeenCalledWith({
      destination: "C:\\Users\\Ada\\Documents", include: ["setup-log"], previewId: "a".repeat(32),
      descriptorPath: "C:/chips/counter/counter.sbproj", appVersion: "0.4.0-test", appRevision: "abc1234" });
    const done = section("bundle").querySelector<HTMLElement>('[data-saved="true"]')!;
    expect(document.activeElement).toBe(done);                                                  // the answer, where the button was
    expect(done.textContent).toContain("Saved nanomuck-diagnostics-20261124T030000Z.zip (3.2 KB).");
    expect(done.querySelector("code")!.textContent).toBe("C:\\Users\\Ada\\Documents\\nanomuck-diagnostics-20261124T030000Z.zip");
    expect(done.textContent).toContain("Next: Attach this file to your bug report.");
    expect(done.textContent).toContain("2 files inside");
    expect(done.textContent).toContain("redaction works by pattern and is not a guarantee");
    expect(done.textContent).not.toContain("expired");
  });

  it("copies the path of the saved bundle", async () => {
    await mount();
    await click(button("Preview what would be saved"));
    await type(container.querySelector<HTMLInputElement>(".dg-field input")!, "C:\\Users\\Ada\\Documents");
    await click(button("Save bundle…"));
    await click(button("Copy the path of the saved bundle"));
    expect(writeText).toHaveBeenCalledWith("C:\\Users\\Ada\\Documents\\nanomuck-diagnostics-20261124T030000Z.zip");
    expect(button("Copy the path of the saved bundle").textContent).toBe("Copied");
  });

  it("opens the folder dialog when no folder was typed, and saves into what was chosen", async () => {
    const choose = vi.fn().mockResolvedValue("D:\\Reports");
    await mount({ onChooseFolder: choose });
    await click(button("Preview what would be saved"));
    await click(button("Save bundle…"));
    expect(choose).toHaveBeenCalledTimes(1);
    expect(container.querySelector<HTMLInputElement>(".dg-field input")!.value).toBe("D:\\Reports");
    expect(vi.mocked(client.saveBundle).mock.calls[0][0]).toMatchObject({ destination: "D:\\Reports", include: ["versions", "setup-log"] });
  });

  it("changes the folder with the dialog button", async () => {
    const choose = vi.fn().mockResolvedValue("E:\\Elsewhere");
    await mount({ onChooseFolder: choose });
    await click(button("Preview what would be saved"));
    await type(container.querySelector<HTMLInputElement>(".dg-field input")!, "D:\\Old");
    await click(button("Choose folder…"));
    expect(container.querySelector<HTMLInputElement>(".dg-field input")!.value).toBe("E:\\Elsewhere");
    expect(client.saveBundle).not.toHaveBeenCalled();
  });

  it("saves nothing when the dialog is cancelled or there is none, and says so", async () => {
    await mount();                                                                            // onChooseFolder resolves null
    await click(button("Preview what would be saved"));
    await click(button("Save bundle…"));
    expect(client.saveBundle).not.toHaveBeenCalled();
    const input = container.querySelector<HTMLInputElement>(".dg-field input")!;
    expect(document.getElementById(`${input.id}-error`)!.textContent).toContain("No folder was chosen.");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(input);
  });

  it("checks the folder text before asking the service, and clears the message when the text changes", async () => {
    await mount();
    await click(button("Preview what would be saved"));
    const input = container.querySelector<HTMLInputElement>(".dg-field input")!;
    await type(input, "Documents");
    await click(button("Save bundle…"));
    expect(client.saveBundle).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Type the whole folder path, starting with a drive letter");
    await type(input, "C:\\Documents");
    expect(input.getAttribute("aria-invalid")).toBeNull();
    expect(container.textContent).not.toContain("Type the whole folder path");
  });

  it("shows why the service refused the folder, and keeps the preview", async () => {
    vi.mocked(client.saveBundle).mockRejectedValueOnce(new Error("That folder is inside a project's .wafersmith folder, where NanoMuck keeps its run records. Choose another folder, such as Documents or the Desktop."));
    await mount();
    await click(button("Preview what would be saved"));
    await type(container.querySelector<HTMLInputElement>(".dg-field input")!, "C:\\p\\.wafersmith");
    await click(button("Save bundle…"));
    expect(section("bundle").querySelector('[role="alert"]')!.textContent).toContain("Choose another folder, such as Documents or the Desktop.");
    expect(container.querySelector('[data-saved="true"]')).toBeNull();
    expect(container.querySelectorAll("[data-entry]")).toHaveLength(3);
  });

  it("will not save with nothing ticked", async () => {
    await mount();
    await click(button("Preview what would be saved"));
    for (const id of ["versions", "setup-log"]) await click(container.querySelector(`[data-entry="${id}"] input[type="checkbox"]`)!);
    expect(button("Save bundle…").disabled).toBe(true);
    expect(section("bundle").textContent).toContain("Nothing is ticked, so there is nothing to save.");
  });

  it("says when the bundle was made again because the preview had expired", async () => {
    vi.mocked(client.saveBundle).mockResolvedValueOnce(saved(false));
    await mount();
    await click(button("Preview what would be saved"));
    await type(container.querySelector<HTMLInputElement>(".dg-field input")!, "C:\\Out");
    await click(button("Save bundle…"));
    expect(container.querySelector('[data-saved="true"]')!.textContent).toContain("The preview had expired, so the bundle was made again");
  });

  it("says when the preview could not be made", async () => {
    vi.mocked(client.previewBundle).mockRejectedValueOnce(new Error("The service did not answer in time."));
    await mount();
    await click(button("Preview what would be saved"));
    expect(section("bundle").querySelector('[role="alert"]')!.textContent).toBe("The preview could not be made: The service did not answer in time.");
    expect(container.querySelectorAll("[data-entry]")).toHaveLength(0);
  });

  it("cannot preview while the service is not connected, and drops a preview when the connection is lost", async () => {
    await mount({ connection: "offline" });
    expect(button("Preview what would be saved").disabled).toBe(true);
    await mount();
    await click(button("Preview what would be saved"));
    expect(container.querySelectorAll("[data-entry]")).toHaveLength(3);
    await mount({ connection: "reconnecting" });
    expect(container.querySelectorAll("[data-entry]")).toHaveLength(0);
  });
});

// ------------------------------------------------------------------------------------ the keyboard

describe("the keyboard and the screen reader", () => {
  it("brings the asked-for part forward, again each time it is asked", async () => {
    await mount({ focus: { section: "bundle", sequence: 1 } });
    expect(document.activeElement).toBe(section("bundle").querySelector("h3"));
    section("repair").querySelector<HTMLElement>("h3")!.focus();
    await mount({ focus: { section: "bundle", sequence: 2 } });
    expect(document.activeElement).toBe(section("bundle").querySelector("h3"));
    await mount({ focus: { section: "repair", sequence: 3 } });
    expect(document.activeElement).toBe(section("repair").querySelector("h3"));
  });

  it("is made of real controls with names, and every disclosure says whether it is open", async () => {
    vi.mocked(client.getRepairPlan).mockResolvedValue(plan([RESTART_ITEM, RESUME_ITEM], { log: LOG }));
    await mount();
    await click(button("Preview what would be saved"));
    for (const control of container.querySelectorAll<HTMLElement>("button, input, summary")) {
      expect(control.tabIndex, control.outerHTML.slice(0, 80)).toBeGreaterThanOrEqual(0);
      const name = control.getAttribute("aria-label") ?? control.textContent?.trim() ?? control.closest("label")?.textContent ?? "";
      const labelled = control instanceof HTMLInputElement && (control.labels?.length ?? 0) > 0;
      expect(name !== "" || labelled, control.outerHTML.slice(0, 120)).toBe(true);
    }
    for (const toggle of container.querySelectorAll<HTMLElement>("button[aria-controls]")) {
      expect(["true", "false"]).toContain(toggle.getAttribute("aria-expanded"));
      expect(document.getElementById(toggle.getAttribute("aria-controls")!)).not.toBeNull();
    }
    expect(container.querySelector('section[aria-label="Diagnostics and repair"]')).not.toBeNull();
    expect(container.querySelectorAll("h2")).toHaveLength(0); // in the dock the tab is the heading; only the dialog (onClose) has a title row
  });

  it("shows no state by colour alone: every chip and every result has its words", async () => {
    vi.mocked(client.getRepairPlan).mockResolvedValue(plan([RESTART_ITEM, RESUME_ITEM]));
    vi.mocked(client.runRepair).mockResolvedValueOnce(runResult("failed", false));
    await mount();
    for (const chip of container.querySelectorAll(".dg-chip")) expect(chip.textContent!.trim().length).toBeGreaterThan(2);
    await click(button("Restart the environment"));
    await click(button("Run it"));
    for (const chip of container.querySelectorAll(".dg-result .dg-chip")) expect(chip.textContent).toBe("Did not work");
  });

  it("the dialog closes with Escape and says what it is", async () => {
    const onClose = vi.fn();
    await show(<DiagnosticsOverlay {...props()} onClose={onClose} />);
    const dialog = container.querySelector<HTMLElement>('[role="dialog"].ui-modal')!;
    expect(dialog.querySelector("h2")!.textContent).toBe("Diagnostics and repair");
    expect(dialog.contains(document.activeElement)).toBe(true);                // nothing particular was asked for: the dialog takes focus
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("the dialog leaves focus with the part that was asked for, and with what is being typed when it re-renders", async () => {
    const choose = vi.fn().mockResolvedValue(null);
    await show(<DiagnosticsOverlay {...props({ focus: { section: "bundle", sequence: 1 }, onChooseFolder: choose })} onClose={vi.fn()} />);
    expect(document.activeElement).toBe(container.querySelector('[data-section="bundle"] h3'));
    await click(button("Preview what would be saved"));
    const input = container.querySelector<HTMLInputElement>(".dg-field input")!;
    input.focus();
    // the window around it renders again with a new close handler, as the app does on every event
    await show(<DiagnosticsOverlay {...props({ focus: { section: "bundle", sequence: 1 }, onChooseFolder: choose })} onClose={vi.fn()} />);
    expect(document.activeElement).toBe(input);
    const onClose = vi.fn();
    await show(<DiagnosticsOverlay {...props({ focus: { section: "bundle", sequence: 1 }, onChooseFolder: choose })} onClose={onClose} />);
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(onClose).toHaveBeenCalledTimes(1);                                  // the newest handler is the one that runs
  });

  it("closes alone when another dialog is open underneath: Escape is for the one on top", async () => {
    const below = vi.fn();
    const listener = (event: KeyboardEvent) => { if (event.key === "Escape") below(); };
    document.addEventListener("keydown", listener);                            // the dialog underneath listens the usual way
    try {
      const onClose = vi.fn();
      await show(<DiagnosticsOverlay {...props()} onClose={onClose} />);
      await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(below).not.toHaveBeenCalled();
      await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true })); });
      expect(onClose).toHaveBeenCalledTimes(1);                                // any other key is left alone
    } finally { document.removeEventListener("keydown", listener); }
  });

  it("closes from its own button when it has a way to close", async () => {
    const onClose = vi.fn();
    await mount({ onClose });
    await click(button("Close diagnostics and repair"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
