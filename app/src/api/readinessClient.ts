/**
 * Typed access to the daemon's readiness routes (daemon/nanomuckd/readiness.py, INS-1).
 *
 *   GET  /api/v1/readiness            app, service, runtime, tools and PDK, each with its own state;
 *                                     query: appVersion, appRevision (this window's own build),
 *                                     descriptorPath (the project whose PDK is checked), refresh, byItself,
 *                                     preflight and location (embed the preflight block)
 *   GET  /api/v1/readiness/preflight  this PC before setup: Windows, WSL, virtualization, folder,
 *                                     disk, memory, proxy (only computed when asked)
 *   POST /api/v1/runtime/wsl/verify   an explicit verification: probes the tools, never installs,
 *                                     records "ready" in the setup record only if they all answer
 *
 * Answers are read through `normalizeReport` / `normalizePreflight` / `normalizeVerify` in
 * ide/readiness.ts, the one place that knows the shapes and refuses to let an answer claim more
 * than its parts support. Errors carry a readable message; a failure to connect says the service
 * may be down, and for the one POST that the operation may already have reached it.
 */
import { HTTP_BASE } from "./client";
import { connectionFailure } from "./endpoints";
import {
  normalizePreflight, normalizeReport, normalizeVerify,
  type Preflight, type ReadinessReport, type VerifyOutcome,
} from "../ide/readiness";

export class ReadinessRequestError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null, options?: ErrorOptions) {
    super(message, options);
    this.name = "ReadinessRequestError";
    this.status = status;
  }
}

/** The service's own slowest probe is bounded at 45 s; a little more than that is a hung request. */
export const READINESS_TIMEOUT_MS = 70_000;

function detailMessage(body: unknown, fallback: string): string {
  if (typeof body !== "object" || body === null) return fallback;
  const detail = (body as { detail?: unknown }).detail;
  if (typeof detail === "string" && detail) return detail;
  if (Array.isArray(detail)) {
    const messages = detail.map(item => typeof item === "object" && item !== null && typeof (item as { msg?: unknown }).msg === "string" ? (item as { msg: string }).msg : "").filter(Boolean);
    if (messages.length > 0) return messages.join("; ");
  }
  return fallback;
}

async function request(path: string, init: RequestInit = {}, timeoutMs = READINESS_TIMEOUT_MS): Promise<unknown> {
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
    if (control.signal.aborted) throw new ReadinessRequestError("The service did not answer the readiness check in time. It may be busy starting the Linux runtime; check again in a moment.", null, { cause: error });
    throw new ReadinessRequestError(connectionFailure(HTTP_BASE, mutation), null, { cause: error });
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", forward);
  }
  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`.trim();
    try { message = detailMessage(await response.json(), message); }
    catch { /* keep the HTTP status when the body is not JSON */ }
    throw new ReadinessRequestError(message, response.status);
  }
  return response.json() as Promise<unknown>;
}

export interface ReadinessQuery {
  /** This window's own build (`__APP_VERSION__`, `__APP_REVISION__`); without them the app part is "not checked". */
  appVersion?: string;
  appRevision?: string;
  /** The open project: its PDK is the one checked (SKY130A by default). */
  descriptorPath?: string;
  /** Skip the service's few-second cache (the "Check again" button). */
  refresh?: boolean;
  /** The window repeats the question by itself: the service does not keep Linux awake for it. */
  byItself?: boolean;
  signal?: AbortSignal;
}

export function readinessPath(query: ReadinessQuery = {}): string {
  const params = new URLSearchParams();
  if (query.appVersion) params.set("appVersion", query.appVersion);
  if (query.appRevision) params.set("appRevision", query.appRevision);
  if (query.descriptorPath) params.set("descriptorPath", query.descriptorPath);
  if (query.refresh) params.set("refresh", "true");
  if (query.byItself) params.set("byItself", "true");
  const text = params.toString();
  return `/api/v1/readiness${text ? `?${text}` : ""}`;
}

export async function getReadiness(query: ReadinessQuery = {}): Promise<ReadinessReport> {
  return normalizeReport(await request(readinessPath(query), { signal: query.signal }));
}

export async function getPreflight(location?: string, signal?: AbortSignal): Promise<Preflight> {
  const path = `/api/v1/readiness/preflight${location?.trim() ? `?location=${encodeURIComponent(location.trim())}` : ""}`;
  const answer = normalizePreflight(await request(path, { signal }));
  if (!answer) throw new ReadinessRequestError("The service sent an answer that is not a preflight result.", null);
  return answer;
}

/** Explicit, user-started: probes the tools and, only if every one answers, records "ready". */
export async function verifyRuntime(signal?: AbortSignal): Promise<VerifyOutcome> {
  return normalizeVerify(await request("/api/v1/runtime/wsl/verify", { method: "POST", signal }));
}
