/**
 * Typed access to the daemon's recovery and diagnostics routes (daemon/nanomuckd/repair.py and
 * diagnostics.py, checklist INS-8; docs/user-guide/TROUBLESHOOTING_TOOLS.md has the shapes).
 *
 *   GET  /api/v1/repair/plan            the ordered fixes for what the readiness and tool checks found:
 *                                       what is wrong, the evidence, the exact command or steps, whether
 *                                       it needs elevation or a restart, and the repair log. Writes nothing.
 *                                       query: appVersion, appRevision (this window's build), descriptorPath
 *   POST /api/v1/repair/run             {actionIds, acknowledged, appVersion?, appRevision?, descriptorPath?}:
 *                                       runs only ids the plan lists now, only the ones that are safe and
 *                                       idempotent, never while a build or setup runs. IDE origin only.
 *   POST /api/v1/diagnostics/preview    exactly what a bundle would hold: each file's name, size, redacted
 *                                       text and what was replaced. Writes and sends nothing.
 *   POST /api/v1/diagnostics/export     {destination, include, previewId?, ...}: writes one zip into the
 *                                       folder the person chose. IDE origin only. Nothing is sent anywhere.
 *
 * Answers are read through the `normalize*` functions in ide/diagnostics.ts, the one place that
 * knows the shapes and refuses to let an answer claim more than it says. Errors carry a readable
 * message and the HTTP status; a failure to connect says the service may be down, and for the two
 * POSTs that write that the operation may already have reached it.
 */
import { HTTP_BASE } from "./client";
import { connectionFailure } from "./endpoints";
import {
  normalizePreview, normalizeRepairPlan, normalizeRepairRun, normalizeSaved,
  type BundlePreview, type RepairPlan, type RepairRunResult, type SavedBundle,
} from "../ide/diagnostics";

export class DiagnosticsRequestError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null, options?: ErrorOptions) {
    super(message, options);
    this.name = "DiagnosticsRequestError";
    this.status = status;
  }
}

/** The plan and the preview probe the runtime (each probe is bounded at 45 s); a repair may wait for a restart. */
export const PLAN_TIMEOUT_MS = 100_000;
export const PREVIEW_TIMEOUT_MS = 120_000;
export const REPAIR_TIMEOUT_MS = 300_000;
export const EXPORT_TIMEOUT_MS = 120_000;

function detailMessage(body: unknown, fallback: string): string {
  if (typeof body !== "object" || body === null) return fallback;
  const detail = (body as { detail?: unknown }).detail;
  if (typeof detail === "string" && detail) return detail;
  if (Array.isArray(detail)) {
    const messages = detail
      .map(item => (typeof item === "object" && item !== null && typeof (item as { msg?: unknown }).msg === "string" ? (item as { msg: string }).msg : ""))
      .filter(Boolean);
    if (messages.length > 0) return messages.join("; ");
  }
  return fallback;
}

async function request(path: string, init: RequestInit, timeoutMs: number): Promise<unknown> {
  const control = new AbortController();
  const timer = setTimeout(() => control.abort(new DOMException("The service did not answer in time.", "TimeoutError")), timeoutMs);
  const outer = init.signal;
  const forward = () => control.abort(outer?.reason);
  if (outer) { if (outer.aborted) forward(); else outer.addEventListener("abort", forward, { once: true }); }
  const mutation = !["GET", "HEAD"].includes((init.method ?? "GET").toUpperCase());
  let response: Response;
  try { response = await fetch(`${HTTP_BASE}${path}`, { ...init, signal: control.signal }); }
  catch (error) {
    if (outer?.aborted) throw error;                       // the caller gave up: not a failure to report
    if (control.signal.aborted) {
      throw new DiagnosticsRequestError(
        mutation
          ? "The service did not answer in time. The operation may still be running: look at the plan again in a moment before trying it twice."
          : "The service did not answer in time. It may be busy starting the Linux runtime; try again in a moment.",
        null, { cause: error });
    }
    throw new DiagnosticsRequestError(connectionFailure(HTTP_BASE, mutation), null, { cause: error });
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", forward);
  }
  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`.trim();
    try { message = detailMessage(await response.json(), message); }
    catch { /* keep the HTTP status when the body is not JSON */ }
    throw new DiagnosticsRequestError(message, response.status);
  }
  return response.json() as Promise<unknown>;
}

const post = (body: unknown, signal?: AbortSignal): RequestInit => ({
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
});

/** Leave out what was not given, so the service sees only what the caller meant. */
function defined<T extends Record<string, unknown>>(fields: T): Partial<T> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined && value !== "")) as Partial<T>;
}

// ------------------------------------------------------------------------------------- repair

export interface PlanQuery {
  /** This window's own build, so the plan can say when the window and the service differ. */
  appVersion?: string;
  appRevision?: string;
  /** The open project: its PDK is the one the readiness check looks at. */
  descriptorPath?: string;
  /** Skip the service's few-second cache. */
  refresh?: boolean;
  signal?: AbortSignal;
}

export function repairPlanPath(query: Omit<PlanQuery, "signal"> = {}): string {
  const params = new URLSearchParams();
  if (query.appVersion) params.set("appVersion", query.appVersion);
  if (query.appRevision) params.set("appRevision", query.appRevision);
  if (query.descriptorPath) params.set("descriptorPath", query.descriptorPath);
  if (query.refresh) params.set("refresh", "true");
  const text = params.toString();
  return `/api/v1/repair/plan${text ? `?${text}` : ""}`;
}

/** Reads what is wrong and what could be done about it. Writes nothing and runs nothing. */
export async function getRepairPlan(query: PlanQuery = {}): Promise<RepairPlan> {
  const { signal, ...rest } = query;
  return normalizeRepairPlan(await request(repairPlanPath(rest), { signal }, PLAN_TIMEOUT_MS));
}

export interface RepairRequest {
  /** Ids of items the plan listed as running from here. Anything else is refused. */
  actionIds: string[];
  /** The person read what the repair does and chose to run it. */
  acknowledged: boolean;
  appVersion?: string;
  appRevision?: string;
  descriptorPath?: string;
  signal?: AbortSignal;
}

/** Explicit, user-started. The service checks the plan again before it changes anything. */
export async function runRepair(repair: RepairRequest): Promise<RepairRunResult> {
  const { signal, ...fields } = repair;
  return normalizeRepairRun(await request("/api/v1/repair/run", post(defined(fields), signal), REPAIR_TIMEOUT_MS));
}

// ---------------------------------------------------------------------------------- the bundle

export interface BundleOptions {
  /** The open project: its run records are read (never its sources). */
  descriptorPath?: string;
  appVersion?: string;
  appRevision?: string;
  /** How many recent runs and how many log lines of each (the service limits both). */
  jobLimit?: number;
  logLines?: number;
  refresh?: boolean;
  signal?: AbortSignal;
}

export async function previewBundle(options: BundleOptions = {}): Promise<BundlePreview> {
  const { signal, ...fields } = options;
  return normalizePreview(await request("/api/v1/diagnostics/preview", post(defined(fields), signal), PREVIEW_TIMEOUT_MS));
}

export interface SaveBundleRequest extends BundleOptions {
  /** The folder the person chose with the dialog (or typed). The service refuses a project's .wafersmith and its own folders. */
  destination: string;
  /** Ids of the preview's available entries to save. */
  include: string[];
  /** The preview these ids came from: what is saved is exactly what was shown. */
  previewId?: string;
}

export async function saveBundle(save: SaveBundleRequest): Promise<SavedBundle> {
  const { signal, ...fields } = save;
  return normalizeSaved(await request("/api/v1/diagnostics/export", post(defined(fields), signal), EXPORT_TIMEOUT_MS));
}
