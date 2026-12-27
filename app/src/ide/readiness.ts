/**
 * Readiness of the app, the service, the runtime, the tools and the PDK (checklist INS-1): the
 * shapes of daemon/nanomuckd/readiness.py, a defensive reader for its answers, and the rules
 * that turn them into one banner. No React and no network here.
 *
 * The rule the whole feature rests on: nothing is "ready" unless every part says so. The reader
 * never lets a daemon answer claim more than its parts support, a part it does not recognise is
 * "unknown", and "Ready to build" is produced in exactly one place (`bannerFor`), for an overall
 * state of "ready" whose five parts are all "ready".
 */
import type { RuntimeSetupState, ToolchainStatus } from "../types";
import { setupEnd, setupIsActive } from "./setupSteps";

export type ComponentId = "app" | "daemon" | "runtime" | "tools" | "pdk";
export type ComponentState = "ready" | "attention" | "blocked" | "working" | "unknown";
export type OverallState = "ready" | "attention" | "blocked" | "working";
export type ActionKind = "open_runtime_setup" | "verify" | "repair" | "open_guide";
export type CheckState = "ok" | "attention" | "blocked" | "unknown";

export interface ReadinessEvidence { label: string; value: string }
export interface ReadinessAction { id: string; label: string; kind: ActionKind; target?: string }
export interface ReadinessComponent {
  id: ComponentId;
  label: string;
  state: ComponentState;
  /** One plain sentence. */
  summary: string;
  detail: string;
  evidence: ReadinessEvidence[];
  /** The first action that is not a guide link is the one next step. */
  actions: ReadinessAction[];
}
export interface PreflightCheck {
  id: string; label: string; state: CheckState; value: string; message: string; nextStep: string;
}
/** What a setup that stopped still needs. The blocked checks say the rest of it. */
export interface SetupStop {
  /** The time in the record that it belongs to. */
  at: string;
  /** Null when the error itself says it. */
  why: string | null;
  wayOut: string | null;
  /** The setup before it stopped at the same place, for the same reason. */
  again: boolean;
}
export interface Preflight {
  checkedAt: string;
  location: string;
  suggestedLocation: string;
  alternativeLocation: string | null;
  minimumFreeBytes: number;
  recommendedFreeBytes: number;
  minimumDerivation: string;
  canStart: boolean;
  summary: string;
  checks: PreflightCheck[];
  /** Null when no setup has stopped. */
  stop?: SetupStop | null;
}
export interface ReadinessReport {
  overall: OverallState;
  ready: boolean;
  components: ReadinessComponent[];
  checkedAt: string;
  preflight: Preflight | null;
  /** True for the report the window makes up itself when the service cannot be reached. */
  offline?: boolean;
}
export interface VerifyOutcome {
  passed: boolean;
  message: string;
  checkedAt: string;
  /** The setup record after the verification (null when the request failed before it). */
  state: RuntimeSetupState | null;
  evidence: ReadinessEvidence[];
  missing: string[];
}

export const COMPONENT_ORDER: ComponentId[] = ["app", "daemon", "runtime", "tools", "pdk"];
export const COMPONENT_LABEL: Record<ComponentId, string> = {
  app: "NanoMuck app", daemon: "Background service", runtime: "Linux runtime (WSL2)",
  tools: "Design tools", pdk: "Process kit (PDK)",
};
/** Words, not colours: every state is also shown with an icon. */
export const STATE_LABEL: Record<ComponentState, string> = {
  ready: "Ready", attention: "Needs attention", blocked: "Blocked", working: "Working",
  unknown: "Not checked",
};
export const STATE_MEANING: Record<ComponentState, string> = {
  ready: "Checked just now and fine.",
  attention: "Works, but something is off that you should look at.",
  blocked: "Cannot work until this is fixed.",
  working: "A setup run is changing it right now.",
  unknown: "The check did not finish, so nothing is assumed.",
};
export const CHECK_LABEL: Record<CheckState, string> = {
  ok: "OK", attention: "Worth a look", blocked: "Fix first", unknown: "Not checked",
};
export const GUIDE_FILE = "docs/user-guide/FIRST_RUN.md";
const ACTION_KINDS: ActionKind[] = ["open_runtime_setup", "verify", "repair", "open_guide"];
const COMPONENT_STATES: ComponentState[] = ["ready", "attention", "blocked", "working", "unknown"];
const CHECK_STATES: CheckState[] = ["ok", "attention", "blocked", "unknown"];

// ---------------------------------------------------------------------------- reading answers

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}
function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null) : [];
}
function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? value as T : fallback;
}

function readComponent(raw: Record<string, unknown>, id: ComponentId): ReadinessComponent {
  return {
    id,
    label: text(raw.label, COMPONENT_LABEL[id]) || COMPONENT_LABEL[id],
    state: oneOf(raw.state, COMPONENT_STATES, "unknown"),
    summary: text(raw.summary, "No answer was given for this part."),
    detail: text(raw.detail),
    evidence: records(raw.evidence).map(row => ({ label: text(row.label), value: text(row.value) })),
    actions: records(raw.actions).flatMap(item => {
      // An action this window does not know how to run is dropped, not guessed at.
      if (!ACTION_KINDS.includes(item.kind as ActionKind)) return [];
      const kind = item.kind as ActionKind;
      const action: ReadinessAction = { id: text(item.id, kind), label: text(item.label, kind), kind };
      if (typeof item.target === "string") action.target = item.target;
      return [action];
    }),
  };
}

/** Always five parts, in order: a part the service did not report is "unknown", never missing. */
export function normalizeComponents(raw: unknown): ReadinessComponent[] {
  const byId = new Map(records(raw).map(item => [item.id, item] as const));
  return COMPONENT_ORDER.map(id => {
    const item = byId.get(id);
    return item ? readComponent(item, id) : {
      id, label: COMPONENT_LABEL[id], state: "unknown", summary: "The service did not report this part.",
      detail: "", evidence: [], actions: [],
    };
  });
}

/** Mirrors `aggregate` in readiness.py: ready only when every part is ready. */
export function deriveOverall(components: ReadinessComponent[]): OverallState {
  const states = new Set(components.map(component => component.state));
  if (states.has("working")) return "working";
  if (states.has("blocked")) return "blocked";
  if (components.length > 0 && states.size === 1 && states.has("ready")) return "ready";
  return "attention";
}

/** The service's overall, never more optimistic than its parts. */
export function trustedOverall(claimed: unknown, components: ReadinessComponent[]): OverallState {
  const derived = deriveOverall(components);
  if (derived === "ready") return claimed === "ready" ? "ready" : "attention";
  return derived;
}

function readCheck(raw: Record<string, unknown>): PreflightCheck {
  return {
    id: text(raw.id), label: text(raw.label), state: oneOf(raw.state, CHECK_STATES, "unknown"),
    value: text(raw.value), message: text(raw.message), nextStep: text(raw.nextStep),
  };
}

function readStop(raw: unknown): SetupStop | null {
  if (typeof raw !== "object" || raw === null) return null;
  const item = raw as Record<string, unknown>, words = (value: unknown) => typeof value === "string" && value ? value : null;
  return { at: text(item.at), why: words(item.why), wayOut: words(item.wayOut), again: item.again === true };
}

export function normalizePreflight(raw: unknown): Preflight | null {
  if (typeof raw !== "object" || raw === null) return null;
  const item = raw as Record<string, unknown>;
  const checks = records(item.checks).map(readCheck);
  const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : 0;
  return {
    checkedAt: text(item.checkedAt), location: text(item.location),
    suggestedLocation: text(item.suggestedLocation),
    alternativeLocation: typeof item.alternativeLocation === "string" ? item.alternativeLocation : null,
    minimumFreeBytes: number(item.minimumFreeBytes), recommendedFreeBytes: number(item.recommendedFreeBytes),
    minimumDerivation: text(item.minimumDerivation),
    // Starting is allowed only if nothing needs fixing first.
    canStart: item.canStart === true && !checks.some(check => check.state === "blocked"),
    summary: text(item.summary), checks, stop: readStop(item.stop),
  };
}

export function normalizeReport(raw: unknown): ReadinessReport {
  if (typeof raw !== "object" || raw === null) throw new Error("The service sent an answer that is not a readiness report.");
  const item = raw as Record<string, unknown>;
  const components = normalizeComponents(item.components);
  const overall = trustedOverall(item.overall, components);
  return {
    overall, ready: overall === "ready", components, checkedAt: text(item.checkedAt),
    preflight: normalizePreflight(item.preflight),
  };
}

export function normalizeVerify(raw: unknown): VerifyOutcome {
  if (typeof raw !== "object" || raw === null) throw new Error("The service sent an answer that is not a verification result.");
  const item = raw as Record<string, unknown>;
  return {
    passed: item.passed === true, message: text(item.message), checkedAt: text(item.checkedAt),
    state: typeof item.state === "object" && item.state !== null ? item.state as RuntimeSetupState : null,
    evidence: records(item.evidence).map(row => ({ label: text(row.label), value: text(row.value) })),
    missing: Array.isArray(item.missing) ? item.missing.filter((name): name is string => typeof name === "string") : [],
  };
}

/** Closing the window leaves the service running, so reopening alone does not replace one that hangs or is old.
 * The same words are in the service (readiness.py) and in the user guide. */
const RESTART_ADVICE = "Close and reopen NanoMuck. If this stays, restart the computer: the background service can keep running after the window closes. If it still stays, run the newest installer; your projects and recorded runs are kept.";

/** What the window can say when it cannot reach the service at all. */
export function offlineReport(reason: string, now: Date = new Date()): ReadinessReport {
  const unchecked = (id: ComponentId, summary: string): ReadinessComponent => ({
    id, label: COMPONENT_LABEL[id], state: "unknown", summary, detail: "", evidence: [], actions: [],
  });
  const components: ReadinessComponent[] = [
    unchecked("app", "This window could not be matched with the background service."),
    {
      id: "daemon", label: COMPONENT_LABEL.daemon, state: "blocked",
      summary: "The background service cannot be reached.",
      detail: `Nothing can be built until it runs. ${RESTART_ADVICE} ${reason}`.trim(),
      evidence: reason ? [{ label: "Reason", value: reason }] : [], actions: [],
    },
    unchecked("runtime", "The runtime cannot be checked without the background service."),
    unchecked("tools", "The tools cannot be checked without the background service."),
    unchecked("pdk", "The PDK cannot be checked without the background service."),
  ];
  return { overall: "blocked", ready: false, components, checkedAt: now.toISOString(), preflight: null, offline: true };
}

// ------------------------------------------------------------------------------------ banner

export interface Banner {
  tone: OverallState;
  title: string;
  message: string;
  component: ReadinessComponent | null;
  /** The one next step, when the failing part offers one that does something. */
  action: ReadinessAction | null;
}

/** The first action that does something; a guide link only when it is all there is. */
export function primaryAction(component: ReadinessComponent): ReadinessAction | null {
  return component.actions.find(action => action.kind !== "open_guide") ?? component.actions[0] ?? null;
}

/** Linux or a tool gave no answer in time, and nothing is known to be wrong: a busy PC, not a fault. It is asked again. */
export const unanswered = (report: ReadinessReport | null): boolean => Boolean(report && report.overall !== "working"
  && report.components.some(component => (component.id === "runtime" || component.id === "tools") && component.state === "unknown")
  && !report.components.some(component => component.state === "blocked" || component.state === "attention"));

/** The only place that says "Ready to build". */
export function bannerFor(report: ReadinessReport): Banner {
  const components = report.components;
  if (report.overall === "ready" && report.ready && deriveOverall(components) === "ready") {
    return {
      tone: "ready", title: "Ready to build", component: null, action: null,
      message: "App, service, runtime, tools and PDK checked out just now.",
    };
  }
  const withState = (...states: ComponentState[]) => components.find(component => states.includes(component.state));
  const [chosen, prefix] = report.overall === "working" ? [withState("working"), "Setting up"]
    : withState("blocked") ? [withState("blocked"), "Blocked"]
    : withState("attention") ? [withState("attention"), "Needs attention"]
    : [withState("unknown"), "Could not check"];
  const tone: OverallState = report.overall === "ready" ? "attention" : report.overall;
  if (!chosen) {
    return { tone, title: "Not ready", component: null, action: null, message: "The readiness report listed no parts, so nothing is assumed." };
  }
  return { tone, title: `${prefix}: ${chosen.label}`, component: chosen, message: chosen.summary, action: primaryAction(chosen) };
}

/** "just now", "12 s ago", "3 min ago": when a report was made. */
export function ago(iso: string, now: Date = new Date()): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "just now";
  const seconds = Math.max(0, Math.round((now.getTime() - then) / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 90) return `${seconds} s ago`;
  const minutes = Math.round(seconds / 60);
  return minutes < 90 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`;
}

// -------------------------------------------------------------------- the guide, in the panel

export interface GuideSection { title: string; paragraphs: string[]; fixes: { when: string; what: string }[] }
/** Keyed by the anchor of docs/user-guide/FIRST_RUN.md that an `open_guide` action points at. */
export const GUIDE: Record<string, GuideSection> = {
  "the-app": {
    title: "The NanoMuck app",
    paragraphs: ["This is the window you are using. It talks to a background service, and the two have to come from the same build, or they may disagree about what a request means."],
    fixes: [
      { when: "Needs attention: different versions or builds", what: `${RESTART_ADVICE} The installer replaces the window and the service together.` },
      { when: "Not checked", what: "The window could not read a build revision on one side. Installed builds record one; a source checkout without git cannot." },
    ],
  },
  "the-service": {
    title: "The background service",
    paragraphs: ["The service runs your tools, keeps your runs and answers every other part of this check. If this part is Ready, it is running."],
    fixes: [
      { when: "Blocked: cannot be reached", what: RESTART_ADVICE },
    ],
  },
  "the-linux-runtime": {
    title: "The Linux runtime (WSL2)",
    paragraphs: [
      "The design tools are Linux programs. On Windows NanoMuck keeps a private Ubuntu inside WSL2, called NanoMuck, in a folder you choose. It never touches your other WSL distributions.",
      "Ready is decided by checking, not by a file: the environment exists and every tool answered a moment ago.",
    ],
    fixes: [
      { when: "Blocked: WSL or the environment is missing", what: "Choose Set up the runtime. Windows asks for administrator approval and may need a restart; after it, reopen NanoMuck and choose Resume setup. What is already installed stays." },
      { when: "Needs attention: installed, not verified", what: "A tool is missing. Repair the runtime opens the repair plan: it says what is wrong and what fixes it, and changes nothing by itself. Check again only looks, and records the result if everything answers." },
      { when: "Working", what: "Setup is running. Runtime Setup shows its steps. You can close that window: setup goes on, and NanoMuck tells you when it has ended." },
      { when: "Not checked", what: "The check failed or timed out. The first check after Windows starts can be slow because WSL has to start: check again." },
      { when: "Not checked: some tools gave no answer", what: "Linux may be busy, for example with a build. NanoMuck asks again by itself. If it stays when nothing runs, choose Repair the runtime." },
    ],
  },
  "the-tools": {
    title: "The design tools",
    paragraphs: ["Ten programs: Verilator, LibreLane, Yosys, OpenROAD, KLayout, Magic, Netgen, Xschem, ngspice and CACE. Each one is started with its version flag and has to answer; the version it prints is shown under Details."],
    fixes: [
      { when: "Blocked: a digital-flow tool is missing", what: "Digital builds need Verilator, LibreLane, Yosys, OpenROAD, KLayout, Magic and Netgen. Repair the runtime opens the repair plan. What is missing is installed by running setup again in Runtime Setup, which needs the network and takes minutes." },
      { when: "Needs attention: only analog tools are missing", what: "Digital builds work. The analog and mixed-signal labs need Xschem, ngspice and CACE." },
      { when: "Not checked: a tool gave no answer", what: "Linux may be busy, for example with a build. NanoMuck asks again by itself. If it stays when nothing runs, choose Repair the runtime." },
    ],
  },
  "the-pdk": {
    title: "The process kit (PDK)",
    paragraphs: ["The PDK is the foundry's data for a manufacturing process (SKY130A unless your project uses another). NanoMuck pins the exact revision it was tested with, so a build means the same thing on every machine."],
    fixes: [
      { when: "Blocked: not installed", what: "For SKY130, run Runtime Setup with the SKY130 option ticked. GF180MCU and IHP SG13G2 are optional downloads (583 MB and 407 MB). NanoMuck has no button that installs them: search (Ctrl+Shift+P) for Process nodes, open All details, and press How to install." },
      { when: "Not checked: Linux did not answer every question", what: "Linux may be busy, for example with a build. Check again when nothing else runs." },
      { when: "Needs attention: another revision, or parts missing", what: "Details lists the installed and pinned revisions in full. Re-running setup installs the pinned one." },
      { when: "Needs attention: not downloaded yet", what: "This process (IHP SG13CMOS5L) brings its own LibreLane. Start the build: the first one downloads both, which needs an internet connection and can take well over ten minutes. Runtime Setup does not install it." },
    ],
  },
};
/** The guide section an `open_guide` action points at (`docs/user-guide/FIRST_RUN.md#the-tools`). */
export function guideFor(target: string | undefined): GuideSection | null {
  const anchor = target?.split("#")[1];
  return anchor && GUIDE[anchor] ? GUIDE[anchor] : null;
}
export function guideKey(componentId: ComponentId): string {
  return { app: "the-app", daemon: "the-service", runtime: "the-linux-runtime", tools: "the-tools", pdk: "the-pdk" }[componentId];
}

// ---------------------------------------------------- the Runtime Setup panel's own headline

export type HeadlineTone = "ok" | "warn" | "bad" | "busy" | "idle";
export interface SetupHeadline { label: string; tone: HeadlineTone; note: string | null }
const ANALOG = new Set(["xschem", "ngspice", "cace"]);

/** A distribution that exists but was never verified (ONBOARD-001: it used to read "ready"). */
export function installedNotVerified(state: RuntimeSetupState | null): boolean {
  return Boolean(state && state.status === "not_started" && state.distributionInstalled);
}

/**
 * The headline of the Runtime Setup panel. The setup record says what setup recorded; when the
 * tool check that was made at the same time disagrees, the headline says so rather than "ready".
 */
export function setupHeadline(state: RuntimeSetupState | null, toolchain: ToolchainStatus | null): SetupHeadline {
  if (!state) return { label: "checking", tone: "idle", note: null };
  if (setupIsActive(state)) return { label: "setup is working", tone: "busy", note: null };
  if (installedNotVerified(state)) {
    return {
      label: "Installed, not verified", tone: "warn",
      note: toolchain?.ready ? "Every tool answered a moment ago. Choose Verify to record that." : null,
    };
  }
  if (state.status === "ready") {
    const absent = (toolchain?.tools ?? []).filter(tool => !tool.available), but = setupEnd(state)?.but;
    // What setup itself left out is named, as long as the tools say nothing else.
    if (but && (!toolchain || absent.length > 0 && (but.startsWith("without") || absent.every(tool => ANALOG.has(tool.id))))) return { label: `ready, but ${but}`, tone: "warn", note: null };
    const silent = absent.every(tool => (tool as typeof tool & { state?: string | null }).state === "no_answer");
    return absent.length > 0
      ? { label: `ready, but ${absent.length} of ${toolchain!.tools.length} tools did not answer`, tone: "warn", note: silent ? "Linux may be busy. Check again when nothing else runs." : "Choose Repair / verify to reinstall what is missing." }
      : { label: "ready", tone: "ok", note: null };
  }
  if (state.status === "failed") return { label: "stopped", tone: "bad", note: null };
  if (state.status === "reboot_required") return { label: state.windowsRestarted ? "not finished" : "Windows must restart", tone: "warn", note: null };
  return { label: state.status.replaceAll("_", " "), tone: "idle", note: null };
}

/** The label of the button that runs the existing install / repair path. */
export function setupActionLabel(state: RuntimeSetupState | null): string {
  if (state?.status === "reboot_required" || state?.status === "failed") return "Resume setup";
  if (state?.status === "ready") return "Repair / verify";
  if (installedNotVerified(state)) return "Repair (re-run setup)";
  return "Install runtime";
}
