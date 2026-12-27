// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as client from "../api/readinessClient";
import {
  COMPONENT_ORDER, STATE_LABEL, deriveOverall, guideKey, normalizeReport,
  type ComponentId, type ComponentState, type Preflight, type ReadinessAction, type ReadinessComponent,
  type ReadinessReport, type VerifyOutcome,
} from "../ide/readiness";
import type { RuntimeSetupState, ToolchainStatus } from "../types";
import {
  ReadinessOverlay, ReadinessPanel, SetupBanner, useReadiness,
  type PreflightState, type ReadinessController, type ReadinessOptions, type ReadinessPanelProps,
} from "./ReadinessPanel";
import { RuntimeSetupPanel } from "./RuntimeSetupPanel";

vi.mock("../api/readinessClient", () => ({
  getReadiness: vi.fn(), getPreflight: vi.fn(), verifyRuntime: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// ----------------------------------------------------------------------------------- fixtures

const guideAction = (id: ComponentId): ReadinessAction => ({ id: `${id}.guide`, label: "What this means", kind: "open_guide", target: `docs/user-guide/FIRST_RUN.md#${guideKey(id)}` });
const SETUP: ReadinessAction = { id: "runtime.setup", label: "Set up the runtime", kind: "open_runtime_setup" };
const REPAIR: ReadinessAction = { id: "runtime.repair", label: "Repair the runtime", kind: "repair", target: "runtime" };
const VERIFY: ReadinessAction = { id: "runtime.verify", label: "Check again", kind: "verify", target: "runtime" };

function part(id: ComponentId, state: ComponentState, extra: Partial<ReadinessComponent> = {}): ReadinessComponent {
  return {
    id, label: { app: "NanoMuck app", daemon: "Background service", runtime: "Linux runtime (WSL2)", tools: "Design tools", pdk: "Process kit (PDK)" }[id],
    state, summary: `The ${id} is ${state}.`, detail: `More about the ${id}.`,
    evidence: [{ label: "Version", value: "1.2.3" }, { label: "Build", value: "abc1234" }], actions: [guideAction(id)], ...extra,
  };
}
function report(states: ComponentState[] | Partial<Record<ComponentId, Partial<ReadinessComponent> & { state: ComponentState }>>, extra: Partial<ReadinessReport> = {}): ReadinessReport {
  const components = COMPONENT_ORDER.map((id, index) => Array.isArray(states) ? part(id, states[index]) : part(id, states[id]?.state ?? "ready", states[id]));
  const overall = deriveOverall(components);
  return { overall, ready: overall === "ready", components, checkedAt: new Date().toISOString(), preflight: null, ...extra };
}
const READY = () => report(["ready", "ready", "ready", "ready", "ready"]);
const NO_RUNTIME = () => report({
  app: { state: "ready" }, daemon: { state: "ready" },
  runtime: { state: "blocked", summary: "Windows Subsystem for Linux (WSL) is not installed, so there is nowhere to run the design tools.", actions: [SETUP, guideAction("runtime")] },
  tools: { state: "blocked", summary: "No tool can run until the Linux runtime is installed.", actions: [SETUP] },
  pdk: { state: "blocked", summary: "sky130A cannot be installed until the Linux runtime is.", actions: [SETUP] },
});

let root: Root | null = null;
let container: HTMLElement;
let mountPoint: HTMLElement;
beforeEach(() => { mountPoint = document.createElement("div"); document.body.append(mountPoint); container = document.body; /* dialogs render in a portal on the body */ root = createRoot(mountPoint); });
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null; mountPoint.remove(); vi.useRealTimers(); vi.clearAllMocks();
});

async function show(node: ReactNode) { await act(async () => { root!.render(node); }); }
const props = (overrides: Partial<ReadinessPanelProps> = {}): ReadinessPanelProps => ({
  report: READY(), onRefresh: vi.fn(), onAction: vi.fn(), ...overrides,
});
const all = <T extends Element>(selector: string) => [...container.querySelectorAll<T>(selector)];
/** A button by its visible text or, for an icon-only button, by its accessible name. */
function button(name: string | RegExp, within: ParentNode = container): HTMLButtonElement {
  const names = (item: Element) => [item.textContent?.trim() ?? "", item.getAttribute("aria-label") ?? ""];
  const found = [...within.querySelectorAll("button")].find(item => names(item).some(text => typeof name === "string" ? text === name : name.test(text)));
  if (!found) throw new Error(`No button "${name}". Buttons: ${[...within.querySelectorAll("button")].map(item => names(item).find(Boolean) ?? "(unnamed)").join(" | ")}`);
  return found as HTMLButtonElement;
}
const card = (id: ComponentId) => container.querySelector<HTMLElement>(`[data-component="${id}"]`)!;
async function click(element: Element) { await act(async () => { (element as HTMLElement).click(); }); }
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

// ------------------------------------------------------------------------------- the panel

describe("the five parts", () => {
  it("are listed separately and in order, each with its state, one sentence and its actions", async () => {
    await show(<ReadinessPanel {...props({ report: NO_RUNTIME() })} />);
    const cards = all<HTMLElement>("[data-component]");
    expect(cards.map(item => item.dataset.component)).toEqual(COMPONENT_ORDER);
    expect(all("h3.rd-card-title").map(item => item.textContent)).toEqual(["NanoMuck app", "Background service", "Linux runtime (WSL2)", "Design tools", "Process kit (PDK)"]);
    expect(card("runtime").querySelector(".rd-summary")!.textContent).toMatch(/^Windows Subsystem for Linux \(WSL\) is not installed/);
    expect(card("runtime").querySelector(".ui-chip")!.textContent).toBe("Blocked");
    expect(card("app").querySelector(".ui-chip")!.textContent).toBe("Ready");
    expect(container.querySelector('ol[aria-label="Setup components"]')).not.toBeNull();
  });

  it.each(["ready", "attention", "blocked", "working", "unknown"] as ComponentState[])("shows %s with an icon and a word, never a colour alone", async state => {
    await show(<ReadinessPanel {...props({ report: report({ app: { state }, daemon: { state: "ready" }, runtime: { state: "ready" }, tools: { state: "ready" }, pdk: { state: "ready" } }) })} />);
    const chip = card("app").querySelector(".ui-chip")!;
    expect(chip.textContent).toBe(STATE_LABEL[state]);
    expect(chip.getAttribute("data-status")).toBe({ ready: "passed", attention: "needs-review", blocked: "failed", working: "running", unknown: "not-run" }[state]);
    expect(chip.querySelector("svg")).not.toBeNull();
    expect(chip.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
    expect(chip.querySelector("svg")!.classList.contains("ui-spin")).toBe(state === "working");
  });

  it("explain the states in words on request", async () => {
    await show(<ReadinessPanel {...props()} />);
    const toggle = button("What the states mean");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector<HTMLElement>(".rd-legend")!.hidden).toBe(true);
    await click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const legend = container.querySelector<HTMLElement>(".rd-legend")!;
    expect(legend.hidden).toBe(false);
    for (const label of Object.values(STATE_LABEL)) expect(legend.textContent).toContain(label);
    expect(legend.textContent).toContain("Checked just now and fine.");
  });
});

describe("the details disclosure", () => {
  it("is closed to start, opens by button, and shows the evidence rows and the longer explanation", async () => {
    await show(<ReadinessPanel {...props({ report: NO_RUNTIME() })} />);
    const runtime = card("runtime");
    const toggle = button(/^Details/, runtime);
    expect(toggle.textContent).toBe("Details (2)");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const body = runtime.querySelector<HTMLElement>(".rd-details")!;
    expect(body.id).toBe(toggle.getAttribute("aria-controls"));
    expect(body.hidden).toBe(true);
    await click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(body.hidden).toBe(false);
    expect(body.textContent).toContain("More about the runtime.");
    expect([...body.querySelectorAll("dt")].map(item => item.textContent)).toEqual(["Version", "Build"]);
    expect([...body.querySelectorAll("dd")].map(item => item.textContent)).toEqual(["1.2.3", "abc1234"]);
    await click(toggle);
    expect(body.hidden).toBe(true);
    // Other parts are independent.
    expect(card("tools").querySelector<HTMLElement>(".rd-details")!.hidden).toBe(true);
  });

  it("says when no evidence was recorded", async () => {
    await show(<ReadinessPanel {...props({ report: report({ app: { state: "unknown", evidence: [], detail: "" }, daemon: { state: "ready" }, runtime: { state: "ready" }, tools: { state: "ready" }, pdk: { state: "ready" } }) })} />);
    const toggle = button(/^Details/, card("app"));
    expect(toggle.textContent).toBe("Details");
    await click(toggle);
    expect(card("app").textContent).toContain("No evidence was recorded for this part.");
  });
});

describe("the overall banner", () => {
  it("says Ready to build only when the overall state is ready", async () => {
    await show(<ReadinessPanel {...props()} />);
    const banner = container.querySelector('.rd-overall[role="status"]')!;
    expect(banner.getAttribute("data-tone")).toBe("ready");
    expect(banner.querySelector("h3")!.textContent).toBe("Ready to build");
    expect(banner.querySelector("button")).toBeNull();
  });

  it.each([
    ["blocked", NO_RUNTIME(), "Blocked: Linux runtime (WSL2)", "Set up the runtime"],
    ["attention", report({ app: { state: "ready" }, daemon: { state: "ready" }, runtime: { state: "ready" }, tools: { state: "ready" }, pdk: { state: "attention", summary: "sky130A is installed at revision 0123 but this release pins 8afc.", actions: [{ id: "pdk.setup", label: "Install the PDK (Runtime Setup)", kind: "open_runtime_setup" }] } }), "Needs attention: Process kit (PDK)", "Install the PDK (Runtime Setup)"],
    ["working", report({ app: { state: "ready" }, daemon: { state: "ready" }, runtime: { state: "working", summary: "Setup is running: Installing LibreLane", actions: [{ id: "runtime.watch", label: "Watch progress", kind: "open_runtime_setup" }] }, tools: { state: "working" }, pdk: { state: "working" } }), "Setting up: Linux runtime (WSL2)", "Watch progress"],
    ["unknown", report({ app: { state: "unknown" }, daemon: { state: "ready" }, runtime: { state: "ready" }, tools: { state: "ready" }, pdk: { state: "ready" } }), "Could not check: NanoMuck app", null],
  ])("says what is %s, with its one next action", async (_name, state, title, label) => {
    const onAction = vi.fn();
    await show(<ReadinessPanel {...props({ report: state as ReadinessReport, onAction })} />);
    const banner = container.querySelector(".rd-overall")!;
    expect(banner.querySelector("h3")!.textContent).toBe(title);
    expect(container.textContent).not.toContain("Ready to build");
    if (label) {
      const next = button(label, banner);
      await click(next);
      expect(onAction).toHaveBeenCalledTimes(1);
      expect(onAction.mock.calls[0][0].label).toBe(label);
    } else expect(banner.querySelector("button")).toBeNull();
  });

  it("is never Ready for a report that claims it but has a part that is not", async () => {
    const liar: ReadinessReport = { ...report(["ready", "ready", "ready", "unknown", "ready"]), overall: "ready", ready: true };
    await show(<ReadinessPanel {...props({ report: liar })} />);
    expect(container.textContent).not.toContain("Ready to build");
    expect(container.querySelector(".rd-overall h3")!.textContent).toBe("Could not check: Design tools");
  });
});

describe("the actions", () => {
  const withActions = () => report({
    app: { state: "ready" }, daemon: { state: "ready" },
    runtime: { state: "attention", summary: "The distribution is installed but not verified: 1 tool did not answer.", actions: [REPAIR, VERIFY, guideAction("runtime")] },
    tools: { state: "ready" }, pdk: { state: "ready" },
  });

  it("run through the one handler with the action and the part it belongs to", async () => {
    const onAction = vi.fn();
    await show(<ReadinessPanel {...props({ report: withActions(), onAction })} />);
    const runtime = card("runtime");
    await click(button("Repair the runtime", runtime));
    await click(button("Check again", runtime));
    expect(onAction.mock.calls.map(([action, component]) => [action.kind, component.id])).toEqual([["repair", "runtime"], ["verify", "runtime"]]);
    expect(onAction.mock.calls[0][0]).toEqual(REPAIR);
    // The first action that does something is the primary one.
    expect(button("Repair the runtime", runtime).classList.contains("rd-btn-primary")).toBe(true);
    expect(button("Check again", runtime).classList.contains("rd-btn-primary")).toBe(false);
  });

  it("open the runtime setup", async () => {
    const onAction = vi.fn();
    await show(<ReadinessPanel {...props({ report: NO_RUNTIME(), onAction })} />);
    await click(button("Set up the runtime", card("runtime")));
    expect(onAction).toHaveBeenCalledWith(SETUP, expect.objectContaining({ id: "runtime" }));
  });

  it("show a guide link in the panel itself, and hide it again, without calling the handler", async () => {
    const onAction = vi.fn();
    await show(<ReadinessPanel {...props({ report: withActions(), onAction })} />);
    const link = button("What this means", card("runtime"));
    expect(card("runtime").querySelector(".rd-guide")).toBeNull();
    await click(link);
    const region = card("runtime").querySelector<HTMLElement>('[role="region"]')!;
    expect(region.getAttribute("aria-label")).toBe("About Linux runtime (WSL2)");
    expect(region.querySelector("h4")!.textContent).toBe("The Linux runtime (WSL2)");
    expect(region.textContent).toContain("private Ubuntu inside WSL2");
    expect(region.textContent).toContain("Repair the runtime opens the repair plan");
    expect(region.textContent).toContain("docs/user-guide/FIRST_RUN.md");
    await click(link);
    expect(card("runtime").querySelector(".rd-guide")).toBeNull();
    expect(onAction).not.toHaveBeenCalled();
  });

  it("name another document when the guide link points outside this guide", async () => {
    const elsewhere: ReadinessAction = { id: "pdk.guide-install", label: "How to install this PDK", kind: "open_guide", target: "docs/PDKS.md#installing-gf180mcu-and-ihp-sg13g2" };
    await show(<ReadinessPanel {...props({ report: report({ pdk: { state: "blocked", actions: [elsewhere] } }) })} />);
    await click(button("How to install this PDK", card("pdk")));
    const region = card("pdk").querySelector('[role="region"]')!;
    expect(region.textContent).toContain("docs/PDKS.md");
    expect(region.textContent).toContain("installing gf180mcu and ihp sg13g2");
  });

  it("disable Verify while a verification runs, and say so", async () => {
    await show(<ReadinessPanel {...props({ report: withActions(), verifying: true })} />);
    const verify = button(/Verifying/, card("runtime"));
    expect(verify.disabled).toBe(true);
    expect(button("Repair the runtime", card("runtime")).disabled).toBe(false);
    expect(all("button").filter(item => item.textContent?.includes("Verifying"))).toHaveLength(1);
  });

  it("show the result of a verification, passed or not", async () => {
    const outcome = (passed: boolean, message: string): VerifyOutcome => ({ passed, message, checkedAt: "", state: null, evidence: [], missing: [] });
    await show(<ReadinessPanel {...props({ verifyResult: outcome(true, "All 10 tools answered; the result was recorded.") })} />);
    expect(container.querySelector(".rd-verify")!.textContent).toBe("Verified. All 10 tools answered; the result was recorded.");
    expect(container.querySelector(".rd-verify")!.getAttribute("data-passed")).toBe("true");
    await show(<ReadinessPanel {...props({ verifyResult: outcome(false, "2 tools did not answer: Xschem and CACE. Nothing was recorded.") })} />);
    expect(container.querySelector(".rd-verify")!.textContent).toMatch(/^Not verified\. 2 tools did not answer/);
    expect(container.querySelector(".rd-verify")!.getAttribute("data-passed")).toBe("false");
  });
});

describe("keyboard and screen readers", () => {
  it("uses real buttons and inputs only, none removed from the tab order", async () => {
    await show(<ReadinessPanel {...props({ report: NO_RUNTIME(), onClose: vi.fn(), onPreflight: vi.fn(), preflight: { status: "idle", value: null, error: null } })} />);
    const interactive = all<HTMLElement>("button, input, a, [tabindex], [role=button]");
    expect(interactive.length).toBeGreaterThan(10);
    for (const element of interactive) {
      expect(["BUTTON", "INPUT"]).toContain(element.tagName);
      expect(element.getAttribute("tabindex")).not.toBe("-1");
    }
    for (const toggle of all("[aria-expanded]")) {
      const controlled = toggle.getAttribute("aria-controls");
      if (controlled) expect(document.getElementById(controlled)).not.toBeNull();
    }
    expect(button("Close setup readiness")).toBeTruthy();
    expect(container.querySelector("label[for]")!.getAttribute("for")).toBe(container.querySelector("input")!.id);
  });

  it("announces the overall state and the way the panel is labelled", async () => {
    await show(<ReadinessPanel {...props({ report: NO_RUNTIME() })} />);
    expect(container.querySelector('section[aria-label="Setup readiness"]')).not.toBeNull();
    expect(container.querySelector('.rd-overall')!.getAttribute("role")).toBe("status");
    expect(container.querySelector("h2")).toBeNull(); // in the dock the tab is the heading; only the dialog (onClose) has a title row
  });
});

describe("checking and failing", () => {
  it("asks for a new check, and is disabled while checking", async () => {
    const onRefresh = vi.fn();
    await show(<ReadinessPanel {...props({ onRefresh })} />);
    await click(button("Check again"));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    await show(<ReadinessPanel {...props({ onRefresh, loading: true })} />);
    expect(button("Checking…").disabled).toBe(true);
  });

  it("says it is checking before the first answer and shows the error if there is none", async () => {
    await show(<ReadinessPanel {...props({ report: null, loading: true })} />);
    expect(container.querySelector('[role="status"]')!.textContent).toContain("Checking the app, the service, the runtime, the tools and the PDK");
    expect(container.querySelector("[data-component]")).toBeNull();
    expect(container.textContent).not.toContain("Ready to build");
    await show(<ReadinessPanel {...props({ report: null, error: "NanoMuck's service does not answer." })} />);
    const alert = container.querySelector('[role="alert"]')!;
    expect(alert.querySelector("strong")!.textContent).toBe("Setup readiness could not be read: NanoMuck's service does not answer.");
    expect(alert.textContent!.replace(/\s+/g, " ")).toContain("Failed Setup readiness could not be read");
    expect(alert.textContent).toContain("Nothing about this PC is shown as ready.");
    expect(alert.textContent).toContain("Check that the service is running, then retry.");
    expect([...alert.querySelectorAll("button")].map(item => item.textContent)).toEqual(["Retry"]);
  });

  it("closes", async () => {
    const onClose = vi.fn();
    await show(<ReadinessPanel {...props({ onClose })} />);
    await click(button("Close setup readiness"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("checking this PC before installing", () => {
  const pre = (changes: Partial<Preflight> = {}): Preflight => ({
    checkedAt: "", location: "C:\\Users\\Ada\\AppData\\Local\\NanoMuck\\wsl", suggestedLocation: "C:\\Users\\Ada\\AppData\\Local\\NanoMuck\\wsl",
    alternativeLocation: "D:\\NanoMuck\\wsl", minimumFreeBytes: 20 * 1024 ** 3, recommendedFreeBytes: 40 * 1024 ** 3,
    minimumDerivation: "A provisioned managed distribution measured 16.2 GB.", canStart: false, summary: "Fix before installing: free disk space.",
    checks: [
      { id: "windows", label: "Windows version", state: "ok", value: "Windows 11 Pro, build 22631, AMD64", message: "Windows 11 on a 64-bit PC is the system this release is tested on.", nextStep: "Nothing to do." },
      { id: "disk", label: "Free disk space", state: "blocked", value: "5 GB free", message: "Setup needs at least 20 GB free and this drive has 5 GB.", nextStep: "Free up space or choose a folder on a roomier drive." },
      { id: "memory", label: "Memory", state: "attention", value: "15 GB installed; WSL can use 7.7 GB", message: "Less than the 8 GB the largest tutorial design asks for.", nextStep: "Only if this PC has memory to spare: raise it." },
      { id: "virtualization", label: "Virtualization", state: "unknown", value: "unknown", message: "Whether hardware virtualization is on could not be read.", nextStep: "If setup stops, turn it on in the firmware." },
    ], ...changes,
  });
  const idle: PreflightState = { status: "idle", value: null, error: null };

  it("asks only when asked, with the folder the user typed", async () => {
    const onPreflight = vi.fn();
    await show(<ReadinessPanel {...props({ report: NO_RUNTIME(), onPreflight, preflight: idle })} />);
    expect(container.querySelector(".rd-checks")).toBeNull();
    expect(container.textContent).toContain("nothing is installed or changed");
    await click(button("Check this PC"));
    expect(onPreflight).toHaveBeenLastCalledWith("");
    await type(container.querySelector("input")!, "E:\\chips\\wsl");
    await click(button("Check this PC"));
    expect(onPreflight).toHaveBeenLastCalledWith("E:\\chips\\wsl");
  });

  it("shows every check with its state in words, its message and its next step", async () => {
    await show(<ReadinessPanel {...props({ report: NO_RUNTIME(), onPreflight: vi.fn(), preflight: { status: "done", value: pre(), error: null } })} />);
    const items = all<HTMLElement>(".rd-check");
    expect(items.map(item => item.dataset.state)).toEqual(["ok", "blocked", "attention", "unknown"]);
    expect(items.map(item => item.querySelector(".ui-chip")!.textContent)).toEqual(["OK", "Fix first", "Worth a look", "Not checked"]);
    for (const item of items) expect(item.querySelector(".ui-chip svg")).not.toBeNull();
    expect(items[1].textContent).toContain("5 GB free");
    expect(items[1].textContent).toContain("Setup needs at least 20 GB free");
    expect(items[1].querySelector(".rd-next")!.textContent).toBe("Next: Free up space or choose a folder on a roomier drive.");
    const summary = container.querySelector<HTMLElement>(".rd-pre-summary")!;
    expect(summary.textContent).toBe("Fix before installing: free disk space.");
    expect(summary.dataset.canStart).toBe("false");
  });

  it("offers the suggested and the roomier folder, and explains the disk minimum on request", async () => {
    await show(<ReadinessPanel {...props({ report: NO_RUNTIME(), onPreflight: vi.fn(), preflight: { status: "done", value: pre(), error: null } })} />);
    const input = container.querySelector("input")!;
    expect(input.placeholder).toBe("C:\\Users\\Ada\\AppData\\Local\\NanoMuck\\wsl");
    await click(button("Use the suggested folder"));
    expect(input.value).toBe("C:\\Users\\Ada\\AppData\\Local\\NanoMuck\\wsl");
    await click(button(/^Use D:\\NanoMuck\\wsl/));
    expect(input.value).toBe("D:\\NanoMuck\\wsl");
    expect(container.textContent).not.toContain("measured 16.2 GB");
    await click(button("How the disk minimum was worked out"));
    expect(container.textContent).toContain("measured 16.2 GB");
  });

  it("carries the folder of a passing check into Runtime Setup, and offers no way forward while something must be fixed first", async () => {
    const onUseLocation = vi.fn();
    const passing = pre({ canStart: true, summary: "This PC is ready for setup.", location: "D:\\NanoMuck\\wsl", checks: [] });
    await show(<ReadinessPanel {...props({ report: NO_RUNTIME(), onPreflight: vi.fn(), onUseLocation, preflight: { status: "done", value: passing, error: null } })} />);
    await click(button("Continue to Runtime Setup with this folder"));
    expect(onUseLocation).toHaveBeenCalledExactlyOnceWith("D:\\NanoMuck\\wsl");
    await show(<ReadinessPanel {...props({ report: NO_RUNTIME(), onPreflight: vi.fn(), onUseLocation, preflight: { status: "done", value: pre(), error: null } })} />);
    expect(container.textContent).not.toContain("Continue to Runtime Setup");
    await show(<ReadinessPanel {...props({ report: NO_RUNTIME(), onPreflight: vi.fn(), preflight: { status: "done", value: passing, error: null } })} />);
    expect(container.textContent).not.toContain("Continue to Runtime Setup");        // the host did not provide it
  });

  it("is folded at the end, and leads to no setup, when the Linux part is there", async () => {
    const passing = pre({ canStart: true, summary: "Setup can start. Worth a look: Memory.", location: "D:\\NanoMuck\\wsl" });
    for (const state of ["ready", "attention"] as const) {
      await show(<ReadinessPanel {...props({ report: report({ runtime: { state } }), onPreflight: vi.fn(), onUseLocation: vi.fn(), preflight: { status: "done", value: passing, error: null } })} />);
      const fold = container.querySelector<HTMLDetailsElement>("details.rd-section")!;
      expect([fold.open, fold.querySelector("summary")!.textContent]).toEqual([false, "Check this PC again"]);
      expect(fold.parentElement!.lastElementChild).toBe(fold);
      expect(fold.querySelectorAll(".rd-check")).toHaveLength(4);
      for (const words of ["Check this PC before installing", "Continue to Runtime Setup", "Setup can start"]) expect(container.textContent).not.toContain(words);
    }
    await show(<ReadinessPanel {...props({ report: null, loading: true, onPreflight: vi.fn(), preflight: idle })} />); // not known yet: nothing that goes away again
    expect(container.textContent).not.toContain("Check this PC");
    await show(<ReadinessPanel {...props({ report: null, error: "No answer.", onPreflight: vi.fn(), preflight: idle })} />);
    expect(container.textContent).toContain("Check this PC before installing");
  });

  it("is folded while tools answer late or a setup runs, and keeps the folder that was typed", async () => {
    const passing = pre({ canStart: true, summary: "Setup can start.", location: "D:\\NanoMuck\\wsl" });
    const host = (runtime: Partial<ReadinessComponent> & { state: ComponentState }) => show(<ReadinessPanel {...props({ report: report({ runtime }), onPreflight: vi.fn(), onUseLocation: vi.fn(), preflight: { status: "done", value: passing, error: null } })} />);
    await host({ state: "blocked" });
    await type(container.querySelector("input")!, "E:\\chips\\wsl");
    for (const state of ["unknown", "working"] as const) {
      await host({ state });
      expect(container.querySelector<HTMLDetailsElement>("details.rd-section")?.open, state).toBe(false);
      for (const words of ["Check this PC before installing", "Continue to Runtime Setup", "Setup can start"]) expect(container.textContent).not.toContain(words);
      expect(container.querySelector("input")!.value).toBe("E:\\chips\\wsl");
    }
    await host({ state: "blocked" });
    expect(container.querySelector("details.rd-section")).toBeNull();
    expect(container.querySelector("input")!.value).toBe("E:\\chips\\wsl");
    button("Continue to Runtime Setup with this folder");
  });

  it("shows progress and errors", async () => {
    await show(<ReadinessPanel {...props({ report: NO_RUNTIME(), onPreflight: vi.fn(), preflight: { status: "loading", value: null, error: null } })} />);
    expect(button(/Checking this PC/).disabled).toBe(true);
    await show(<ReadinessPanel {...props({ report: NO_RUNTIME(), onPreflight: vi.fn(), preflight: { status: "error", value: null, error: "The service did not answer." } })} />);
    expect(container.querySelector('[role="alert"]')!.textContent).toBe("The service did not answer.");
  });

  it("shows the sentence of a part whole, however long it is", async () => {
    await show(<ReadinessPanel {...props({ report: NO_RUNTIME() })} />);
    expect(card("runtime").querySelector(".rd-summary")!.textContent).toBe("Windows Subsystem for Linux (WSL) is not installed, so there is nowhere to run the design tools.");
  });

  it("is left out when the host does not provide it", async () => {
    await show(<ReadinessPanel {...props()} />);
    expect(container.textContent).not.toContain("Check this PC");
  });
});

// ------------------------------------------------------------------------------- the banner

describe("the compact Setup banner", () => {
  const banner = (overrides: Partial<Parameters<typeof SetupBanner>[0]> = {}) => (
    <SetupBanner report={NO_RUNTIME()} onOpen={vi.fn()} onAction={vi.fn()} onRefresh={vi.fn()} {...overrides} />
  );

  it("says nothing before the first answer and nothing once everything is ready", async () => {
    await show(banner({ report: null }));
    expect(mountPoint.innerHTML).toBe("");
    await show(banner({ report: READY() }));
    expect(mountPoint.innerHTML).toBe("");
    // Not even for a report that merely claims to be ready.
    await show(banner({ report: { ...report(["ready", "ready", "ready", "ready", "blocked"]), overall: "ready", ready: true } }));
    expect(container.querySelector('[aria-label="Setup"]')).not.toBeNull();
  });

  it.each([
    ["blocked", NO_RUNTIME(), "Setup Blocked: Linux runtime (WSL2)", "Set up the runtime"],
    ["working", report({ app: { state: "ready" }, daemon: { state: "ready" }, runtime: { state: "working", actions: [{ id: "w", label: "Watch progress", kind: "open_runtime_setup" }] }, tools: { state: "working" }, pdk: { state: "working" } }), "Setup Setting up: Linux runtime (WSL2)", "Watch progress"],
    ["attention", report({ app: { state: "attention", actions: [guideAction("app")] }, daemon: { state: "ready" }, runtime: { state: "ready" }, tools: { state: "ready" }, pdk: { state: "ready" } }), "Setup Needs attention: NanoMuck app", "Check again"],
  ])("appears when setup is %s, with the next action", async (_name, state, title, label) => {
    const onAction = vi.fn(), onRefresh = vi.fn(), onOpen = vi.fn();
    await show(banner({ report: state as ReadinessReport, onAction, onRefresh, onOpen }));
    const region = container.querySelector<HTMLElement>('section[aria-label="Setup"]')!;
    expect(region).not.toBeNull();
    expect(region.dataset.tone).toBe(_name);
    expect(region.querySelector("strong")!.textContent).toBe(title);
    expect(region.querySelector('[aria-live="polite"]')).not.toBeNull();
    expect(region.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
    expect(container.textContent).not.toContain("Ready to build");
    await click(button(label, region));
    if (label === "Check again") expect(onRefresh).toHaveBeenCalledTimes(1); else expect(onAction).toHaveBeenCalledTimes(1);
    await click(button("Details", region));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("passes the action and its part to the handler", async () => {
    const onAction = vi.fn();
    await show(banner({ onAction }));
    await click(button("Set up the runtime"));
    expect(onAction).toHaveBeenCalledWith(SETUP, expect.objectContaining({ id: "runtime", state: "blocked" }));
  });

  it("shows a read error as a banner with Check again", async () => {
    const onRefresh = vi.fn();
    await show(banner({ report: null, error: "503 Service Unavailable", onRefresh }));
    expect(container.querySelector("strong")!.textContent).toBe("Setup Could not read the setup status");
    expect(container.textContent).toContain("503 Service Unavailable");
    await click(button("Check again"));
    expect(onRefresh).toHaveBeenCalled();
  });

  it("names a service that cannot be reached", async () => {
    const offline = normalizeReport({});
    expect(offline.overall).toBe("attention");
    const unreachable = (await import("../ide/readiness")).offlineReport("refused");
    await show(banner({ report: unreachable }));
    expect(container.querySelector("strong")!.textContent).toBe("Setup Blocked: Background service");
    expect(container.textContent).toContain("The background service cannot be reached.");
  });
});

describe("the dialog around the panel", () => {
  it("is a labelled dialog that closes with Escape and takes focus", async () => {
    const onClose = vi.fn();
    await show(<ReadinessOverlay {...props()} onClose={onClose} />);
    const dialog = container.querySelector<HTMLElement>('[role="dialog"].ui-modal')!;
    expect(dialog.querySelector("h2")!.textContent).toBe("Setup readiness");
    expect(document.activeElement).toBe(dialog.querySelector(".rd-panel")); // not the folder field, far below the headline
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true })); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------------- the hook

const getReadiness = vi.mocked(client.getReadiness);
const verifyRuntime = vi.mocked(client.verifyRuntime);
const getPreflight = vi.mocked(client.getPreflight);

let controller: ReadinessController;
function Harness(options: ReadinessOptions) {
  controller = useReadiness(options);
  return <output>{controller.report ? controller.report.overall : controller.error ?? "none"}</output>;
}
const base: ReadinessOptions = { connection: "connected", appVersion: "0.4.0-alpha.5", appRevision: "abc1234", descriptorPath: undefined };
const mountHook = (options: Partial<ReadinessOptions> = {}) => show(<Harness {...base} {...options} />);
const shown = () => container.querySelector("output")!.textContent;
async function settle() { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); }

describe("reading readiness", () => {
  it("asks the service once it is connected, with this window's own build and the open project", async () => {
    getReadiness.mockResolvedValue(READY());
    await mountHook({ connection: "connecting" });
    expect(getReadiness).not.toHaveBeenCalled();
    expect(controller.report).toBeNull();
    await mountHook({ connection: "connected", descriptorPath: "C:/p/chip.sbproj" });
    await settle();
    expect(getReadiness).toHaveBeenCalledTimes(1);
    expect(getReadiness.mock.calls[0][0]).toMatchObject({ appVersion: "0.4.0-alpha.5", appRevision: "abc1234", descriptorPath: "C:/p/chip.sbproj", refresh: false });
    expect(shown()).toBe("ready");
    expect(controller.error).toBeNull();
    // Another project: the PDK of that project is checked.
    await mountHook({ descriptorPath: "C:/p/other.sbproj" });
    await settle();
    expect(getReadiness).toHaveBeenCalledTimes(2);
    expect(getReadiness.mock.calls[1][0]).toMatchObject({ descriptorPath: "C:/p/other.sbproj" });
  });

  it("forgets a report the moment the connection is lost, and says so when it is offline", async () => {
    getReadiness.mockResolvedValue(READY());
    await mountHook();
    await settle();
    expect(shown()).toBe("ready");
    await mountHook({ connection: "reconnecting" });
    expect(controller.report).toBeNull();
    await mountHook({ connection: "offline" });
    expect(controller.report?.offline).toBe(true);
    expect(controller.report?.overall).toBe("blocked");
    expect(controller.report?.ready).toBe(false);
  });

  it("does not keep a stale report when a check fails, and recovers on the next one", async () => {
    getReadiness.mockResolvedValueOnce(READY());
    await mountHook();
    await settle();
    expect(shown()).toBe("ready");
    getReadiness.mockRejectedValueOnce(new Error("503 Service Unavailable"));
    await act(async () => { await controller.refresh(true); });
    expect(controller.report).toBeNull();
    expect(controller.error).toBe("503 Service Unavailable");
    expect(getReadiness.mock.calls.at(-1)![0]).toMatchObject({ refresh: true });
    getReadiness.mockResolvedValueOnce(NO_RUNTIME());
    await act(async () => { await controller.refresh(); });
    expect(controller.error).toBeNull();
    expect(shown()).toBe("blocked");
  });

  it("ignores an answer that arrives after a newer one", async () => {
    let finishFirst!: (value: ReadinessReport) => void;
    getReadiness.mockImplementationOnce(() => new Promise<ReadinessReport>(resolve => { finishFirst = resolve; }));
    await mountHook();
    getReadiness.mockResolvedValueOnce(NO_RUNTIME());
    await act(async () => { await controller.refresh(true); });
    expect(shown()).toBe("blocked");
    await act(async () => { finishFirst(READY()); await Promise.resolve(); });
    expect(shown()).toBe("blocked");                          // the older "ready" never shows
  });

  it("looks again every few seconds while setup works, and stops when it is done", async () => {
    vi.useFakeTimers();
    const working = report({ app: { state: "ready" }, daemon: { state: "ready" }, runtime: { state: "working" }, tools: { state: "working" }, pdk: { state: "working" } });
    getReadiness.mockResolvedValue(working);
    await mountHook({ pollMs: 1000 });
    await settle();
    expect(shown()).toBe("working");
    expect(getReadiness).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(getReadiness.mock.calls.length).toBeGreaterThanOrEqual(3);
    getReadiness.mockResolvedValue(READY());
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(shown()).toBe("ready");
    const calls = getReadiness.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(getReadiness.mock.calls.length).toBe(calls);        // not polling a settled state
  });

  it("asks again by itself when Linux gave no answer in time, until it does", async () => {
    vi.useFakeTimers();
    getReadiness.mockResolvedValue(report({ app: { state: "ready" }, daemon: { state: "ready" }, runtime: { state: "unknown" }, tools: { state: "unknown" }, pdk: { state: "unknown" } }));
    await mountHook({ pollMs: 1000 });
    await settle();
    expect(getReadiness).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(getReadiness).toHaveBeenCalledTimes(2);
    expect(getReadiness.mock.calls[1][0]).toMatchObject({ refresh: true });
    // One try that fails altogether does not end it, and does not replace what is known.
    getReadiness.mockRejectedValueOnce(new Error("The status endpoint timed out."));
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(getReadiness).toHaveBeenCalledTimes(3);
    expect(shown()).toBe("attention");
    getReadiness.mockResolvedValue(READY());
    await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
    expect(shown()).toBe("ready");
    const calls = getReadiness.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
    expect(getReadiness.mock.calls.length).toBe(calls);
  });

  it("asks by itself less and less often, and soon again after a click or the end of a run", async () => {
    vi.useFakeTimers();
    getReadiness.mockResolvedValue(report({ app: { state: "ready" }, daemon: { state: "ready" }, runtime: { state: "unknown" }, tools: { state: "unknown" }, pdk: { state: "ready" } }));
    await mountHook();                                          // the pauses of the real window
    await settle();
    const passes = (seconds: number) => act(async () => { await vi.advanceTimersByTimeAsync(seconds * 1000); });
    const askedAfter = async (seconds: number) => {
      const before = getReadiness.mock.calls.length;
      await passes(seconds - 1);
      expect(getReadiness.mock.calls.length).toBe(before);
      await passes(1);
      expect(getReadiness.mock.calls.length).toBe(before + 1);
    };
    for (const pause of [15, 30, 60, 300, 300]) await askedAfter(pause);
    // The service is told who asks: these questions do not keep Linux awake.
    expect(getReadiness.mock.calls.map(([query]) => Boolean(query?.byItself))).toEqual([false, true, true, true, true, true]);
    await act(async () => { await controller.refresh(true); });
    expect(getReadiness.mock.calls.at(-1)![0]).toMatchObject({ refresh: true, byItself: false });
    await askedAfter(15);
    await askedAfter(30);
    await passes(20);
    await act(async () => controller.askSoon());
    await askedAfter(15);
  });

  it("does not ask again into a question that is still open", async () => {
    vi.useFakeTimers();
    const open = report({ app: { state: "ready" }, daemon: { state: "ready" }, runtime: { state: "unknown" }, tools: { state: "unknown" }, pdk: { state: "unknown" } });
    getReadiness.mockResolvedValueOnce(open);
    await mountHook({ pollMs: 1000 });
    await settle();
    let answer!: (value: ReturnType<typeof READY>) => void;
    getReadiness.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
    await act(async () => { await vi.advanceTimersByTimeAsync(21000); }); // the answer needs longer than four waits
    expect(getReadiness).toHaveBeenCalledTimes(2);
    await act(async () => { answer(READY()); await Promise.resolve(); });
    expect(shown()).toBe("ready");
  });

  it("does not poll a blocked or ready machine", async () => {
    vi.useFakeTimers();
    getReadiness.mockResolvedValue(NO_RUNTIME());
    await mountHook({ pollMs: 500 });
    await settle();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(getReadiness).toHaveBeenCalledTimes(1);
  });
});

describe("verifying and the preflight", () => {
  const outcome = (passed: boolean): VerifyOutcome => ({ passed, message: passed ? "All 10 tools answered; the result was recorded." : "1 tool did not answer: OpenROAD.", checkedAt: "", state: null, evidence: [], missing: passed ? [] : ["OpenROAD"] });

  it("verifies on request, then looks again without the service's cache", async () => {
    getReadiness.mockResolvedValue(NO_RUNTIME());
    await mountHook();
    await settle();
    verifyRuntime.mockResolvedValueOnce(outcome(true));
    getReadiness.mockResolvedValueOnce(READY());
    let result: VerifyOutcome | null = null;
    await act(async () => { result = await controller.verify(); });
    expect(result).toMatchObject({ passed: true });
    expect(controller.verifyResult).toMatchObject({ passed: true });
    expect(controller.verifying).toBe(false);
    expect(getReadiness.mock.calls.at(-1)![0]).toMatchObject({ refresh: true });
    expect(shown()).toBe("ready");
  });

  it("reports a failed verification and a request that failed", async () => {
    getReadiness.mockResolvedValue(NO_RUNTIME());
    await mountHook();
    await settle();
    verifyRuntime.mockResolvedValueOnce(outcome(false));
    await act(async () => { await controller.verify(); });
    expect(controller.verifyResult).toMatchObject({ passed: false, missing: ["OpenROAD"] });
    expect(shown()).toBe("blocked");
    verifyRuntime.mockRejectedValueOnce(new Error("Runtime setup is running; wait for it to finish, then verify."));
    let result: VerifyOutcome | null = outcome(true);
    await act(async () => { result = await controller.verify(); });
    expect(result).toBeNull();
    expect(controller.verifyResult).toMatchObject({ passed: false, message: "Runtime setup is running; wait for it to finish, then verify." });
  });

  it("asks for the preflight only when told to, and keeps the answer", async () => {
    getReadiness.mockResolvedValue(READY());
    await mountHook();
    await settle();
    expect(getPreflight).not.toHaveBeenCalled();
    expect(controller.preflight.status).toBe("idle");
    const answer = { location: "D:\\x", checks: [], canStart: true, summary: "This PC is ready for setup." } as unknown as Preflight;
    getPreflight.mockResolvedValueOnce(answer);
    await act(async () => { await controller.runPreflight("D:\\x"); });
    expect(getPreflight).toHaveBeenCalledWith("D:\\x");
    expect(controller.preflight).toEqual({ status: "done", value: answer, error: null });
    getPreflight.mockRejectedValueOnce(new Error("no answer"));
    await act(async () => { await controller.runPreflight(""); });
    expect(controller.preflight).toEqual({ status: "error", value: null, error: "no answer" });
  });
});

// ------------------------------------------------------- the Runtime Setup panel's own headline

describe("the Runtime Setup panel", () => {
  const record = (changes: Partial<RuntimeSetupState> = {}): RuntimeSetupState => ({
    platform: "windows", supported: true, wslInstalled: true, distributionInstalled: true, distributionName: "NanoMuck",
    installLocation: "D:\\NanoMuck", status: "not_started", progress: 0,
    detail: "The managed NanoMuck WSL2 distribution exists, but its tools have not been verified. Choose Verify to check them.",
    commands: [], logs: [], error: null, updatedAt: "2026-11-23T12:00:00Z", ...changes,
  });
  const toolchain = (missing: string[] = []): ToolchainStatus => ({
    ready: missing.length === 0, runtime: { type: "wsl", status: "available", detail: "" }, checks: [],
    tools: ["verilator", "librelane", "yosys", "openroad", "klayout", "magic", "netgen", "xschem", "ngspice", "cace"]
      .map(id => ({ id, name: id, domain: "digital" as const, available: !missing.includes(id), version: null, detail: "" })),
  });
  const handlers = () => ({
    onLocationChange: vi.fn(), onChooseLocation: vi.fn(), onToolchainChange: vi.fn(), onSky130Change: vi.fn(),
    onPlan: vi.fn(), onInstall: vi.fn(), onRefresh: vi.fn(), onLaunchTool: vi.fn(), onClose: vi.fn(),
  });
  const panel = (state: RuntimeSetupState | null, extra: Partial<Parameters<typeof RuntimeSetupPanel>[0]> = {}) => (
    <RuntimeSetupPanel state={state} toolchain={null} location="D:\NanoMuck" installToolchain installSky130 busy={false} canLaunchTools={false} {...handlers()} {...extra} />
  );
  const headline = () => container.querySelector(".runtime-state strong")!.textContent;
  /** The actions of the dialog: its footer (the one primary) and the row at the end of its body. */
  const actionTexts = () => [...container.querySelectorAll(".runtime-setup > .dialog-bar button, .ui-modal-foot button")].map(item => item.textContent).join(" | ");

  it("says Installed, not verified for a distribution that exists but was never verified, and offers Verify", async () => {
    const onVerify = vi.fn(), onInstall = vi.fn();
    await show(panel(record(), { onVerify, onInstall }));
    expect(headline()).toBe("Installed, not verified");
    expect(container.querySelector(".runtime-state")!.classList.contains("unverified")).toBe(true);
    expect(container.querySelector(".runtime-state p")!.textContent).toContain("tools have not been verified");
    const footer = container.querySelector<HTMLElement>(".ui-modal")!; // the one primary action is in the dialog's footer, the others in a row at the end of its body
    expect(button("Verify", footer).getAttribute("data-variant")).toBe("primary");
    await click(button("Verify", footer));
    expect(onVerify).toHaveBeenCalledTimes(1);
    expect(onInstall).not.toHaveBeenCalled();              // Verify never starts an installation
    // Repairing is a separate, plainly named choice that does run the install path.
    await click(button("Repair (re-run setup)", footer));
    expect(onInstall).toHaveBeenCalledTimes(1);
  });

  it("has Review plan beside the button that carries the plan out, and says why a tool cannot be opened", async () => {
    const onPlan = vi.fn();
    const notInstalled = record({ distributionInstalled: false, wslInstalled: false });
    await show(panel(notInstalled, { onPlan }));
    const foot = () => [...container.querySelectorAll<HTMLElement>(".ui-modal-foot button")];
    expect(foot().map(item => item.textContent)).toEqual(["Review plan", "Install runtime"]);
    await click(foot()[0]);
    expect(onPlan).toHaveBeenCalledTimes(1);
    await show(panel(notInstalled, { onPlan, location: "" }));
    expect(foot()[0].getAttribute("aria-disabled")).toBe("true");
    const tools = toolchain(["klayout"]);
    const reasons = (canLaunchTools: boolean) => show(panel(record(), { toolchain: tools, canLaunchTools })).then(() => Object.fromEntries([...container.querySelectorAll<HTMLButtonElement>(".tool-grid button")]
      .map(item => [item.closest("div")!.querySelector("span")!.firstChild!.textContent, item.disabled ? item.title : "on"])));
    const without = await reasons(false), withProject = await reasons(true);
    expect(Object.values(without).filter(text => text === "Open a project first.").length).toBeGreaterThan(0);
    expect(Object.values(without)).not.toContain("");
    expect(Object.entries(withProject).filter(([, text]) => text !== "on").map(([, text]) => text)).toEqual([expect.stringMatching(/ is not available\.$/)]);
  });

  it("never turns Verify into an install when the host has no way to verify", async () => {
    const onInstall = vi.fn();
    await show(panel(record(), { onInstall }));
    expect([...container.querySelectorAll(".runtime-setup > .dialog-bar button, .ui-modal-foot button")].map(item => item.textContent)).toEqual(["Review plan", "Repair (re-run setup)"]);
    expect(headline()).toBe("Installed, not verified");
  });

  it("says what the tools did a moment ago without calling the distribution ready", async () => {
    await show(panel(record(), { onVerify: vi.fn(), toolchain: toolchain() }));
    expect(headline()).toBe("Installed, not verified");
    expect(container.querySelector(".runtime-state p")!.textContent).toContain("Every tool answered a moment ago. Choose Verify to record that.");
  });

  it("disables Verify and says so while a verification runs", async () => {
    await show(panel(record(), { onVerify: vi.fn(), verifying: true }));
    const verify = button("Verifying…", container.querySelector<HTMLElement>(".ui-modal-foot")!);
    expect(verify.getAttribute("aria-disabled")).toBe("true"); // a kit button stays focusable and says why
  });

  it("keeps the other headlines: ready only from the record, never over tools that did not answer", async () => {
    await show(panel(record({ status: "ready", progress: 1, detail: "WSL2 and the open-source EDA toolchain are ready." }), { onVerify: vi.fn(), toolchain: toolchain() }));
    expect(headline()).toBe("ready");
    expect(container.querySelector(".runtime-state")!.classList.contains("unverified")).toBe(false);
    expect(actionTexts()).not.toContain("Verify");     // already verified: only Repair / verify
    expect(button("Repair / verify", container.querySelector<HTMLElement>(".ui-modal")!)).toBeTruthy();
    await show(panel(record({ status: "ready", progress: 1 }), { onVerify: vi.fn(), toolchain: toolchain(["cace", "xschem"]) }));
    expect(headline()).toBe("ready, but 2 of 10 tools did not answer");
    await show(panel(record({ status: "failed", progress: 0, error: "x" }), { onVerify: vi.fn() }));
    expect(headline()).toBe("stopped");
    expect(button("Resume setup", container.querySelector<HTMLElement>(".ui-modal")!)).toBeTruthy();
    await show(panel(record({ distributionInstalled: false, wslInstalled: false, detail: "Choose where NanoMuck should store its WSL2 virtual disk." }), { onVerify: vi.fn() }));
    expect(headline()).toBe("not started");
    expect(actionTexts()).not.toContain("Verify");     // nothing to verify yet
    expect(button("Install runtime", container.querySelector<HTMLElement>(".ui-modal")!)).toBeTruthy();
  });

  it("shows the raw checking state before the first answer", async () => {
    await show(panel(null, { onVerify: vi.fn() }));
    expect(headline()).toBe("checking");
    expect(actionTexts()).not.toContain("Verify");
  });
});
