import { describe, expect, it } from "vitest";
import type { RuntimeSetupState, ToolchainStatus } from "../types";
import {
  COMPONENT_ORDER, GUIDE, STATE_LABEL, ago, bannerFor, deriveOverall, guideFor, guideKey,
  installedNotVerified, normalizePreflight, normalizeReport, normalizeVerify, offlineReport,
  primaryAction, setupActionLabel, setupHeadline, trustedOverall, unanswered,
  type ComponentId, type ComponentState, type ReadinessComponent, type ReadinessReport,
} from "./readiness";

const STATES: ComponentState[] = ["ready", "attention", "blocked", "working", "unknown"];

function part(id: ComponentId, state: ComponentState, extra: Partial<ReadinessComponent> = {}): ReadinessComponent {
  return { id, label: `label ${id}`, state, summary: `${id} is ${state}.`, detail: "", evidence: [], actions: [], ...extra };
}
function report(states: ComponentState[], extra: Partial<ReadinessReport> = {}): ReadinessReport {
  const components = COMPONENT_ORDER.map((id, index) => part(id, states[index]));
  const overall = deriveOverall(components);
  return { overall, ready: overall === "ready", components, checkedAt: "2026-11-23T12:00:00Z", preflight: null, ...extra };
}
/** The shape daemon/nanomuckd/readiness.py sends for a machine that is ready. */
function wire(states: ComponentState[] = ["ready", "ready", "ready", "ready", "ready"]): Record<string, unknown> {
  return {
    overall: states.every(state => state === "ready") ? "ready" : "attention", ready: states.every(state => state === "ready"),
    checkedAt: "2026-11-23T12:00:00Z", preflight: null,
    components: COMPONENT_ORDER.map((id, index) => ({
      id, label: `label ${id}`, state: states[index], summary: `${id} summary.`, detail: "more",
      evidence: [{ label: "Version", value: "1" }],
      actions: [{ id: `${id}.guide`, label: "What this means", kind: "open_guide", target: `docs/user-guide/FIRST_RUN.md#${guideKey(id)}` }],
    })),
  };
}

describe("reading the service's answer", () => {
  it("always yields the five parts in order, whatever the service sent", () => {
    const sparse = normalizeReport({ overall: "ready", components: [{ id: "tools", state: "ready", summary: "All 10 tools answered." }] });
    expect(sparse.components.map(item => item.id)).toEqual(COMPONENT_ORDER);
    expect(sparse.components.find(item => item.id === "tools")!.state).toBe("ready");
    for (const id of COMPONENT_ORDER.filter(item => item !== "tools")) {
      const missing = sparse.components.find(item => item.id === id)!;
      expect(missing.state).toBe("unknown");
      expect(missing.summary).toBe("The service did not report this part.");
    }
    // A report with a missing part is not ready, even though the service claimed it was.
    expect(sparse.overall).toBe("attention");
    expect(sparse.ready).toBe(false);
  });

  it("turns a state it does not know into unknown, and drops actions it cannot run", () => {
    const answer = normalizeReport({
      overall: "ready",
      components: COMPONENT_ORDER.map(id => ({
        id, state: "fine-i-guess", summary: 7, evidence: [{ label: "a", value: 5 }, "x", null],
        actions: [{ id: "a", label: "Reinstall everything", kind: "delete_everything" }, { id: "b", label: "Check again", kind: "verify", target: "runtime" }],
      })),
    });
    for (const item of answer.components) {
      expect(item.state).toBe("unknown");
      expect(item.summary).toBe("No answer was given for this part.");
      expect(item.evidence).toEqual([{ label: "a", value: "" }]);
      expect(item.actions).toEqual([{ id: "b", label: "Check again", kind: "verify", target: "runtime" }]);
    }
    expect(answer.overall).toBe("attention");
  });

  it("never lets the claimed overall be more optimistic than the parts", () => {
    for (const claimed of ["ready", "attention", "blocked", "working", "nonsense", undefined, 3]) {
      for (const states of [
        ["ready", "ready", "ready", "ready", "unknown"], ["ready", "ready", "attention", "ready", "ready"],
        ["ready", "ready", "ready", "blocked", "ready"], ["ready", "ready", "working", "working", "working"],
      ] as ComponentState[][]) {
        const wired = { ...wire(states), overall: claimed };
        const answer = normalizeReport(wired);
        expect(answer.ready).toBe(false);
        expect(answer.overall).not.toBe("ready");
        expect(answer.overall).toBe(deriveOverall(answer.components));
      }
    }
  });

  it("is ready only when the service says so and every part agrees", () => {
    expect(normalizeReport(wire()).overall).toBe("ready");
    expect(normalizeReport(wire()).ready).toBe(true);
    // All parts ready but the service claims something else: believe neither.
    expect(normalizeReport({ ...wire(), overall: "blocked" }).overall).toBe("attention");
    expect(normalizeReport({ ...wire(), overall: undefined }).ready).toBe(false);
  });

  it("refuses something that is not a report", () => {
    for (const bad of [null, undefined, "ready", 5]) expect(() => normalizeReport(bad)).toThrow(/not a readiness report/);
  });

  it("agrees with the service's rule on all 3125 combinations of five states", () => {
    let combos = 0;
    const walk = (prefix: ComponentState[]) => {
      if (prefix.length === 5) {
        combos += 1;
        const states = new Set(prefix);
        const expected = states.has("working") ? "working" : states.has("blocked") ? "blocked" : states.size === 1 && states.has("ready") ? "ready" : "attention";
        const components = prefix.map((state, index) => part(COMPONENT_ORDER[index], state));
        expect(deriveOverall(components)).toBe(expected);
        expect(trustedOverall("ready", components) === "ready").toBe(expected === "ready");
        return;
      }
      for (const state of STATES) walk([...prefix, state]);
    };
    walk([]);
    expect(combos).toBe(3125);
    expect(deriveOverall([])).toBe("attention");
  });
});

describe("the banner", () => {
  it("says Ready to build only for a report whose five parts are all ready", () => {
    expect(bannerFor(report(["ready", "ready", "ready", "ready", "ready"]))).toMatchObject({ tone: "ready", title: "Ready to build", action: null });
    for (const states of [
      ["ready", "ready", "ready", "ready", "unknown"], ["attention", "ready", "ready", "ready", "ready"],
      ["ready", "ready", "blocked", "blocked", "blocked"], ["ready", "ready", "working", "ready", "ready"],
    ] as ComponentState[][]) {
      const banner = bannerFor(report(states));
      expect(banner.tone).not.toBe("ready");
      expect(banner.title).not.toMatch(/Ready to build/);
    }
  });

  it("cannot be talked into Ready by a report object that contradicts itself", () => {
    const liar: ReadinessReport = { ...report(["ready", "ready", "ready", "ready", "blocked"]), overall: "ready", ready: true };
    const banner = bannerFor(liar);
    expect(banner.title).toBe("Blocked: label pdk");
    expect(banner.tone).not.toBe("ready");
    const half: ReadinessReport = { ...report(["ready", "ready", "ready", "ready", "ready"]), overall: "attention", ready: false };
    expect(bannerFor(half).title).not.toBe("Ready to build");
  });

  it("names the first blocked part, then the first needing attention, then the first not checked", () => {
    expect(bannerFor(report(["attention", "ready", "blocked", "blocked", "ready"])).title).toBe("Blocked: label runtime");
    expect(bannerFor(report(["ready", "ready", "attention", "unknown", "attention"])).title).toBe("Needs attention: label runtime");
    expect(bannerFor(report(["ready", "unknown", "ready", "ready", "unknown"])).title).toBe("Could not check: label daemon");
    expect(bannerFor(report(["ready", "ready", "working", "blocked", "ready"])).title).toBe("Setting up: label runtime");
    const banner = bannerFor(report(["ready", "ready", "blocked", "ready", "ready"]));
    expect(banner.message).toBe("runtime is blocked.");
    expect(banner.component?.id).toBe("runtime");
  });

  it("offers the part's one next step, preferring one that does something to a guide link", () => {
    const guide = { id: "g", label: "What this means", kind: "open_guide" as const, target: "docs/x.md#y" };
    const repair = { id: "r", label: "Repair the runtime", kind: "repair" as const };
    const verify = { id: "v", label: "Check again", kind: "verify" as const };
    const withActions = part("runtime", "attention", { actions: [guide, repair, verify] });
    expect(primaryAction(withActions)).toBe(repair);
    expect(primaryAction(part("app", "attention", { actions: [guide] }))).toBe(guide);
    expect(primaryAction(part("app", "attention"))).toBeNull();
    const state = report(["ready", "ready", "attention", "ready", "ready"]);
    state.components[2] = withActions;
    expect(bannerFor(state).action).toBe(repair);
  });

  it("says so when there is nothing to say", () => {
    const empty: ReadinessReport = { overall: "attention", ready: false, components: [], checkedAt: "", preflight: null };
    expect(bannerFor(empty)).toMatchObject({ title: "Not ready", action: null, component: null });
  });
});

describe("a window that cannot reach the service", () => {
  it("is blocked at the service and unknown everywhere else, never ready", () => {
    const offline = offlineReport("connection refused", new Date("2026-11-23T12:00:00Z"));
    expect(offline.offline).toBe(true);
    expect(offline.overall).toBe("blocked");
    expect(offline.ready).toBe(false);
    expect(Object.fromEntries(offline.components.map(item => [item.id, item.state]))).toEqual({
      app: "unknown", daemon: "blocked", runtime: "unknown", tools: "unknown", pdk: "unknown",
    });
    expect(offline.components.find(item => item.id === "daemon")!.evidence).toEqual([{ label: "Reason", value: "connection refused" }]);
    expect(bannerFor(offline).title).toBe("Blocked: Background service");
    expect(deriveOverall(offline.components)).toBe("blocked");
  });
});

describe("when a report was made", () => {
  const now = new Date("2026-11-23T12:00:00Z");
  it.each([
    ["2026-11-23T12:00:00Z", "just now"], ["2026-11-23T11:59:58Z", "just now"], ["2026-11-23T11:59:30Z", "30 s ago"],
    ["2026-11-23T11:57:00Z", "3 min ago"], ["2026-11-23T10:00:00Z", "2 h ago"], ["not a date", "just now"], ["", "just now"],
    ["2026-11-23T12:05:00Z", "just now"],
  ])("%s is %s", (iso, expected) => expect(ago(iso, now)).toBe(expected));
});

describe("the guide", () => {
  it("has a section for every anchor the service points at, each with fixes", () => {
    for (const id of COMPONENT_ORDER) {
      const section = GUIDE[guideKey(id)];
      expect(JSON.stringify(section)).not.toMatch(/Repair re-runs/); // the button opens the repair plan
      expect(section, id).toBeTruthy();
      expect(section.title.length).toBeGreaterThan(3);
      expect(section.paragraphs.length).toBeGreaterThan(0);
      expect(section.fixes.length).toBeGreaterThan(0);
      expect(guideFor(`docs/user-guide/FIRST_RUN.md#${guideKey(id)}`)).toBe(section);
    }
    expect(guideFor("docs/PDKS.md#installing-gf180mcu-and-ihp-sg13g2")).toBeNull();
    expect(guideFor(undefined)).toBeNull();
    expect(guideFor("docs/user-guide/FIRST_RUN.md")).toBeNull();
  });

  it("promises only that what is installed stays when setup goes on", () => {
    // Resume setup begins with the check of Windows and updates WSL again.
    expect(GUIDE["the-linux-runtime"].fixes[0].what).toMatch(/choose Resume setup\. What is already installed stays\.$/);
    expect(JSON.stringify(GUIDE)).not.toMatch(/not repeated/i);
  });

  it("names no file of the source tree, which the installed program does not show", () => {
    expect(JSON.stringify(GUIDE)).not.toMatch(/docs\/|\.md\b/);
    expect(GUIDE["the-pdk"].fixes[0].what).toMatch(/Process nodes, open All details, and press How to install\.$/);
  });

  it("names every state in plain words", () => {
    expect(Object.values(STATE_LABEL)).toEqual(["Ready", "Needs attention", "Blocked", "Working", "Not checked"]);
  });
});

describe("the preflight and the verification answers", () => {
  const check = (state: string) => ({ id: "disk", label: "Free disk space", state, value: "10 GB free", message: "Too little.", nextStep: "Free some." });
  it("never allows starting while a check says to fix something first", () => {
    const answer = normalizePreflight({ canStart: true, summary: "ok", checks: [check("ok"), check("blocked")] })!;
    expect(answer.canStart).toBe(false);
    expect(normalizePreflight({ canStart: true, checks: [check("ok"), check("attention")] })!.canStart).toBe(true);
    expect(normalizePreflight({ canStart: "yes", checks: [] })!.canStart).toBe(false);
  });

  it("reads defaults for what is missing and rejects what is not an object", () => {
    const answer = normalizePreflight({ checks: [check("who-knows")], minimumFreeBytes: "20" })!;
    expect(answer.checks[0].state).toBe("unknown");
    expect(answer.minimumFreeBytes).toBe(0);
    expect(answer.alternativeLocation).toBeNull();
    expect(answer.stop).toBeNull();
    expect(normalizePreflight({ checks: [], stop: { at: "2026-12-26T10:00:00Z", why: "", wayOut: "Do it.", again: "yes" } })!.stop).toEqual({ at: "2026-12-26T10:00:00Z", why: null, wayOut: "Do it.", again: false });
    expect(normalizePreflight(null)).toBeNull();
    expect(normalizePreflight("x")).toBeNull();
  });

  it("reads a verification result", () => {
    const answer = normalizeVerify({ passed: true, message: "All 10 tools answered.", checkedAt: "t", state: { status: "ready" }, evidence: [{ label: "a", value: "b" }], missing: ["x", 3] });
    expect(answer).toMatchObject({ passed: true, message: "All 10 tools answered.", missing: ["x"], evidence: [{ label: "a", value: "b" }] });
    expect(answer.state).toEqual({ status: "ready" });
    expect(normalizeVerify({ passed: "true" }).passed).toBe(false);
    expect(normalizeVerify({}).state).toBeNull();
    expect(() => normalizeVerify(null)).toThrow();
  });
});

// ------------------------------------------------------------------ the Runtime Setup headline

function state(changes: Partial<RuntimeSetupState> = {}): RuntimeSetupState {
  return {
    platform: "windows", supported: true, wslInstalled: true, distributionInstalled: true, distributionName: "NanoMuck",
    installLocation: "D:\\NanoMuck", status: "ready", progress: 1, detail: "d", commands: [], logs: [], error: null,
    updatedAt: "2026-11-23T12:00:00Z", ...changes,
  };
}
function tools(missing: string[] = [], reason?: string): ToolchainStatus {
  const ids = ["verilator", "librelane", "yosys", "openroad", "klayout", "magic", "netgen", "xschem", "ngspice", "cace"];
  return {
    ready: missing.length === 0, runtime: { type: "wsl", status: "available", detail: "" }, checks: [],
    tools: ids.map(id => ({ id, name: id, domain: "digital" as const, available: !missing.includes(id), version: null, detail: "", ...(missing.includes(id) && reason ? { state: reason } : {}) })) as ToolchainStatus["tools"],
  };
}

describe("a Linux that gives no answer", () => {
  it("is asked again when only the tools were silent, not when something is known to be wrong", () => {
    expect(unanswered(report(["ready", "ready", "ready", "unknown", "ready"]))).toBe(true);
    expect(unanswered(report(["ready", "ready", "unknown", "unknown", "unknown"]))).toBe(true);
    for (const wrong of ["blocked", "attention"] as const) {
      expect(unanswered(report(["ready", "ready", "ready", "unknown", wrong]))).toBe(false);
      expect(unanswered(report(["ready", "ready", wrong, "unknown", "ready"]))).toBe(false);
    }
    // A window without a build number, or a process kit without a pinned release, stays as it is: asking again changes nothing.
    expect(unanswered(report(["unknown", "ready", "ready", "ready", "unknown"]))).toBe(false);
    expect(unanswered(report(["ready", "ready", "ready", "ready", "ready"]))).toBe(false);
    expect(unanswered(null)).toBe(false);
  });

  it("is no reason to install anything in Runtime Setup", () => {
    const silent = setupHeadline(state(), tools(["magic"], "no_answer"));
    expect(silent).toMatchObject({ label: "ready, but 1 of 10 tools did not answer", tone: "warn" });
    expect(silent.note).toBe("Linux may be busy. Check again when nothing else runs.");
    for (const reason of ["missing", undefined]) expect(setupHeadline(state(), tools(["magic"], reason)).note).toContain("reinstall what is missing");
    const both = tools(["magic", "cace"], "no_answer");
    (both.tools.find(tool => tool.id === "cace") as { state?: string }).state = "missing";
    expect(setupHeadline(state(), both).note).toContain("reinstall what is missing");
  });
});

describe("the Runtime Setup headline", () => {
  it("says Installed, not verified for a distribution nobody verified, and offers Verify", () => {
    const unverified = state({ status: "not_started", progress: 0, detail: "The managed NanoMuck WSL2 distribution exists, but its tools have not been verified." });
    expect(installedNotVerified(unverified)).toBe(true);
    expect(setupHeadline(unverified, null)).toEqual({ label: "Installed, not verified", tone: "warn", note: null });
    expect(setupHeadline(unverified, tools(["magic"])).label).toBe("Installed, not verified");
    // The tools answering a moment ago is said, but never promoted to "ready" by the window.
    const answered = setupHeadline(unverified, tools());
    expect(answered.label).toBe("Installed, not verified");
    expect(answered.note).toBe("Every tool answered a moment ago. Choose Verify to record that.");
    expect(setupActionLabel(unverified)).toBe("Repair (re-run setup)");
  });

  it("does not call a distribution that is not installed unverified", () => {
    const empty = state({ status: "not_started", progress: 0, distributionInstalled: false });
    expect(installedNotVerified(empty)).toBe(false);
    expect(installedNotVerified(null)).toBe(false);
    expect(setupHeadline(empty, null)).toEqual({ label: "not started", tone: "idle", note: null });
    expect(setupActionLabel(empty)).toBe("Install runtime");
    expect(setupHeadline(null, null).label).toBe("checking");
  });

  it("keeps the other headlines, and does not say ready over tools that did not answer", () => {
    expect(setupHeadline(state(), tools())).toEqual({ label: "ready", tone: "ok", note: null });
    expect(setupHeadline(state(), null).label).toBe("ready");
    const broken = setupHeadline(state(), tools(["netgen", "cace"]));
    expect(broken.label).toBe("ready, but 2 of 10 tools did not answer");
    expect(broken.tone).toBe("warn");
    expect(setupHeadline(state({ status: "installing_toolchain" }), null)).toEqual({ label: "setup is working", tone: "busy", note: null });
    expect(setupHeadline(state({ status: "failed" }), null)).toEqual({ label: "stopped", tone: "bad", note: null });
    expect(setupHeadline(state({ status: "reboot_required" }), null).label).toBe("Windows must restart");
    expect(setupActionLabel(state())).toBe("Repair / verify");
    expect(setupActionLabel(state({ status: "failed" }))).toBe("Resume setup");
    expect(setupActionLabel(state({ status: "reboot_required" }))).toBe("Resume setup");
  });
});
