import type { Health, RuntimeSetupState } from "../types";
import { bannerFor, unanswered, type OverallState, type ReadinessReport } from "./readiness";
import { setupProgress } from "./setupSteps";

/**
 * The one runtime item of the status bar. It replaces the title bar's "Runtime setup" button and "Connected" chip and the
 * status bar's "Runtime: wsl . available" text. "Runtime ready" is said only when the service answers, the runtime
 * reports itself available and the readiness report (the one place that says "Ready to build") agrees; anything less
 * names what is missing. The words are fixed so the same state always reads the same.
 */
export type RuntimeTone = OverallState | "unknown";
export interface RuntimeItem {
  label: string; tone: RuntimeTone; title: string;
  /** Said next to the item while it applies. */
  note?: string;
}
export interface RuntimeInput {
  connection: string;
  health: Health | null;
  report: ReadinessReport | null;
  /** Why the report could not be read, when it could not. */
  error?: string | null;
  /** The service has answered since the window opened. */
  answered?: boolean;
  /** How many runs go on: a slow Linux has a reason then. */
  busyRuns?: number;
  /** The setup record, when this window has it: it names the step. */
  setup?: RuntimeSetupState | null;
}

export function runtimeItem({ connection, health, report, error, answered, busyRuns = 0, setup }: RuntimeInput): RuntimeItem {
  if (connection === "offline") {
    return { label: "Runtime offline", tone: "blocked", title: "The NanoMuck service does not answer." };
  }
  // Tried and not answered, and never connected since the window opened: the service may still be starting.
  if (connection === "reconnecting" && !health && !answered) {
    return { label: "Checking runtime", tone: "unknown", title: "Waiting for the NanoMuck service.", note: "The service can take a minute on first start." };
  }
  // Before the health: on a new PC there is no Linux yet, and that reads "needs setup" while setup works on it.
  const progress = connection === "connected" ? setupProgress(setup) : null;
  if (progress) {
    const step = `tep ${progress.current} of ${progress.steps.length}`;
    return { label: `Setting up runtime, s${step}`, tone: "working", title: `S${step}: ${progress.steps[progress.current - 1].label}. ${progress.now}` };
  }
  if (connection !== "connected" || !health) {
    return { label: "Checking runtime", tone: "unknown", title: "Waiting for the NanoMuck service." };
  }
  const runtime = health.runtime;
  const where = `${runtime.type}: ${runtime.detail}`.trim();
  if (runtime.status === "unsupported") return { label: "Runtime unsupported", tone: "blocked", title: where };
  if (runtime.status === "unknown") return { label: "Checking runtime", tone: "unknown", title: where, note: "Windows is slow to answer. This PC may be short of memory." };
  if (runtime.status === "not_configured") return { label: "Runtime needs setup", tone: "attention", title: where };
  if (!report) {
    return error
      ? { label: "Setup status unavailable", tone: "attention", title: error }
      : { label: "Checking runtime", tone: "unknown", title: "Reading the setup status." };
  }
  if (unanswered(report)) {
    if (busyRuns > 0) return { label: "Linux is busy", tone: "unknown", title: bannerFor(report).message, note: `${busyRuns === 1 ? "1 run is" : `${busyRuns} runs are`} going on. NanoMuck asks again by itself.` };
    return { label: "Runtime not checked yet", tone: "unknown", title: bannerFor(report).message, note: "Linux is slow to answer. NanoMuck asks again by itself." };
  }
  const banner = bannerFor(report);
  const said = `${banner.title}. ${banner.message}`.trim();
  if (banner.tone === "ready") return { label: "Runtime ready", tone: "ready", title: `${where}. ${banner.message}`.trim() };
  if (banner.tone === "working") return { label: "Setting up runtime", tone: "working", title: said };
  if (banner.tone === "blocked") return { label: "Runtime blocked", tone: "blocked", title: said };
  return { label: "Runtime needs attention", tone: "attention", title: said };
}
