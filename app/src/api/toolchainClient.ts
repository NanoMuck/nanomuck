/**
 * Typed access to the daemon's toolchain routes (daemon/nanomuckd/toolchains/api.py, TC-1 and
 * TC-2; docs/TOOLCHAIN_PINNING.md has the shapes).
 *
 *   GET  /api/v1/toolchains[?refresh=true]            the bundles this app knows, the toolchain installed in the
 *                                                     runtime and which bundle it matches exactly
 *   GET  /api/v1/projects/lock?descriptorPath=        the state of the project's pin, the exact versions on both
 *                                                     sides and the recovery options. Reading never writes a lock.
 *   POST /api/v1/projects/lock                        the explicit pin or migration: {descriptorPath, bundleId?,
 *                                                     expectedLockSha256?, replaceInvalid?, createdByApp?}. Writes
 *                                                     nanomuck.lock.json only; refused while runs are active.
 *   POST /api/v1/projects/lock/custom-run             lets the project's next refused run start once as a custom
 *                                                     combination (recorded custom and unverified)
 *
 * Channels and the staged install (TC-3, TC-4; docs/TOOLCHAIN_PINNING.md section 13):
 *
 *   GET  /api/v1/toolchains/channels[?appVersion=]    LTS, Preview and Custom with their bundles (tested, signed,
 *                                                     installed, active, compatible, and why a button is off), the
 *                                                     last known good, the install in flight. Reads only.
 *   POST /api/v1/toolchains/install                   {bundleId, activate?, allowUnverified?, appVersion?}: starts the
 *                                                     install as a job of kind toolchain_install (202)
 *   POST /api/v1/toolchains/activate                  {bundleId, appVersion?}: makes an installed bundle the active one
 *   POST /api/v1/toolchains/restore                   {}: puts the last known good bundle back
 *   POST /api/v1/toolchains/custom/verdict            {baseBundleId, overrides}: what your own tool versions amount to
 *
 * None of them touches a project's lock: a pin changes only through `pinProject`. A refused change
 * (busy, unsigned, incompatible, not available in this release) is a ToolchainRequestError with the
 * service's sentence, its stable `code` and the `reasons` behind a "busy".
 *
 * Answers are read through `normalizeLockStatus` / `normalizeToolchains` / `normalizeChannels` in
 * ide/toolchain.ts, the one place that knows the shapes. Errors carry a readable message and the HTTP
 * status (409: the lock changed since you looked, or runs are active); a failure to connect says the
 * service may be down, and for the POSTs that the operation may already have reached it.
 *
 * A refused run is not an error of this client: starting a run answers 409 with the refusal text
 * (`isToolchainRefusal` in ide/toolchain.ts); call `getProjectLock` to show its options.
 */
import { HTTP_BASE } from "./client";
import { connectionFailure } from "./endpoints";
import { countStart } from "./openStarts";
import { askInLine } from "./slowLines";
import { noteWrite } from "./written";
import {
  ACTIVATE_PATH, INSTALL_PATH, RESTORE_PATH, normalizeChange, normalizeChannels, normalizeInstallJob, normalizeLockStatus,
  normalizeToolchains, normalizeVerdict, readRefusal, requestFor, requestForChoice,
  type BundleChoice, type ChangeAnswer, type ChannelsReport, type CustomVerdictView, type InstallJob, type LockStatus,
  type RecoveryOption, type ToolchainsReport,
} from "../ide/toolchain";

export class ToolchainRequestError extends Error {
  readonly status: number | null;
  /** The stable code of a refused change ("busy", "unsigned", "not-available", ...); null for any other failure. */
  readonly code: string | null;
  /** What is running, behind a "busy" refusal. */
  readonly reasons: string[];
  constructor(message: string, status: number | null, options?: ErrorOptions, refusal?: { code: string | null; reasons: string[] }) {
    super(message, options);
    this.name = "ToolchainRequestError";
    this.status = status;
    this.code = refusal?.code ?? null;
    this.reasons = refusal?.reasons ?? [];
  }
}

/** The service probes every tool in parallel and bounds each probe at 90 s; a little more is a hung request. */
export const TOOLCHAIN_TIMEOUT_MS = 120_000;

export interface PinRequest {
  descriptorPath: string;
  /** Omitted: the known bundle the installed toolchain matches exactly (an error when there is none). */
  bundleId?: string;
  /** The `lockSha256` of the state you looked at ("absent": you saw no lock). A lock that changed since is refused (409). */
  expectedLockSha256?: string;
  /** Replace a lock that cannot be read. Only ever on purpose. */
  replaceInvalid?: boolean;
  /** Recorded in the lock as `createdBy.app`, for example "NanoMuck IDE 0.4.0-alpha.5". */
  createdByApp?: string;
  signal?: AbortSignal;
}
export interface CustomRunAllowance { allowed: boolean; scope: string; expiresInSeconds: number }
export type RecoveryResult =
  | { kind: "lock"; status: LockStatus }
  | { kind: "custom-run"; allowance: CustomRunAllowance }
  | { kind: "install"; job: InstallJob };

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

async function request(path: string, init: RequestInit = {}, timeoutMs = TOOLCHAIN_TIMEOUT_MS): Promise<unknown> {
  const control = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined; // it counts for the waiting in the line, and again from the moment when the question is sent
  const limit = () => { clearTimeout(timer); timer = setTimeout(() => control.abort(new DOMException("The service did not answer in time.", "TimeoutError")), timeoutMs); };
  const sent = () => { limit(); return fetch(`${HTTP_BASE}${path}`, { ...init, signal: control.signal }); };
  const outer = init.signal;
  const forward = () => control.abort(outer?.reason);
  if (outer) { if (outer.aborted) forward(); else outer.addEventListener("abort", forward, { once: true }); }
  const mutation = !["GET", "HEAD"].includes((init.method ?? "GET").toUpperCase());
  let response: Response;
  limit();
  try { response = await askInLine(path, { ...init, signal: control.signal }, () => countStart(init, sent, path)); }
  catch (error) {
    if (outer?.aborted) throw error;                       // the caller gave up: not a failure to report
    if (control.signal.aborted) throw new ToolchainRequestError("The service did not answer the toolchain check in time. It may be busy starting the Linux runtime; check again in a moment.", null, { cause: error });
    throw new ToolchainRequestError(connectionFailure(HTTP_BASE, mutation), null, { cause: error });
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", forward);
  }
  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`.trim();
    let refusal: { code: string | null; reasons: string[] } | undefined;
    try {
      const body: unknown = await response.json();
      message = detailMessage(body, message);
      const read = readRefusal(body);
      if (read !== null) refusal = { code: read.code, reasons: read.reasons };
    }
    catch { /* keep the HTTP status when the body is not JSON */ }
    throw new ToolchainRequestError(message, response.status, undefined, refusal);
  }
  return noteWrite(response, init).json() as Promise<unknown>;
}

const post = (body: unknown, signal?: AbortSignal): RequestInit => ({
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
});

export function toolchainsPath(refresh = false): string {
  return `/api/v1/toolchains${refresh ? "?refresh=true" : ""}`;
}
export function projectLockPath(descriptorPath: string, refresh = false): string {
  return `/api/v1/projects/lock?descriptorPath=${encodeURIComponent(descriptorPath)}${refresh ? "&refresh=true" : ""}`;
}

/** The bundles this app knows and the toolchain installed in the runtime (probes the tools unless a recent answer is cached). */
export async function getToolchains(options: { refresh?: boolean; signal?: AbortSignal } = {}): Promise<ToolchainsReport> {
  const answer = normalizeToolchains(await request(toolchainsPath(options.refresh), { signal: options.signal }));
  if (!answer) throw new ToolchainRequestError("The service sent an answer that is not a list of toolchains.", null);
  return answer;
}

/** The state of the project's pin. Opening a project never writes a lock; this does not either. */
export async function getProjectLock(descriptorPath: string, options: { refresh?: boolean; signal?: AbortSignal } = {}): Promise<LockStatus> {
  const answer = normalizeLockStatus(await request(projectLockPath(descriptorPath, options.refresh), { signal: options.signal }));
  if (!answer) throw new ToolchainRequestError("The service sent an answer that is not a toolchain state.", null);
  return answer;
}

/** Explicit, user-started: writes nanomuck.lock.json beside the project and nothing else. */
export async function pinProject(pin: PinRequest): Promise<LockStatus> {
  const { signal, ...fields } = pin;
  const body = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
  const answer = normalizeLockStatus(await request("/api/v1/projects/lock", post(body, signal)));
  if (!answer) throw new ToolchainRequestError("The service sent an answer that is not a toolchain state.", null);
  return answer;
}

function readAllowance(answer: unknown): CustomRunAllowance {
  const item = (typeof answer === "object" && answer !== null ? answer : {}) as Record<string, unknown>;
  return {
    allowed: item.allowed === true, scope: typeof item.scope === "string" ? item.scope : "next run",
    expiresInSeconds: typeof item.expiresInSeconds === "number" ? item.expiresInSeconds : 0,
  };
}

/** Lets the project's next refused run start once as a custom combination. The lock is not changed. */
export async function allowCustomRun(descriptorPath: string, signal?: AbortSignal): Promise<CustomRunAllowance> {
  return readAllowance(await request("/api/v1/projects/lock/custom-run", post({ descriptorPath }, signal)));
}

/**
 * Runs a recovery option the service offered (pin, move, a custom run, or install the pinned bundle).
 * Only the two lock routes and the install route are ever sent, and only for an option that is
 * available; anything else is refused here.
 */
export async function runRecovery(option: RecoveryOption, signal?: AbortSignal): Promise<RecoveryResult> {
  const sending = requestFor(option);
  if (sending === null) throw new ToolchainRequestError(option.reason ?? "This choice is not something the window can do.", null);
  const answer = await request(sending.path, post(sending.body, signal));
  if (option.kind === "custom-run") return { kind: "custom-run", allowance: readAllowance(answer) };
  if (option.kind === "install") {
    const job = normalizeInstallJob(answer);
    if (!job) throw new ToolchainRequestError("The service sent an answer that is not a toolchain install.", null);
    return { kind: "install", job };
  }
  const status = normalizeLockStatus(answer);
  if (!status) throw new ToolchainRequestError("The service sent an answer that is not a toolchain state.", null);
  return { kind: "lock", status };
}

// ---------------------------------------------------------------------------- channels and installs (TC-3, TC-4)

export function channelsPath(appVersion?: string): string {
  return `/api/v1/toolchains/channels${appVersion ? `?appVersion=${encodeURIComponent(appVersion)}` : ""}`;
}

/**
 * LTS, Preview and Custom with their bundles, the active and the last known good bundle, and the
 * install in flight. Reads only. `appVersion` is this window's own version, for the ranges a bundle asks for.
 */
export async function getChannels(options: { appVersion?: string; signal?: AbortSignal } = {}): Promise<ChannelsReport> {
  const answer = normalizeChannels(await request(channelsPath(options.appVersion), { signal: options.signal }));
  if (!answer) throw new ToolchainRequestError("The service sent an answer that is not a list of toolchain channels.", null);
  return answer;
}

export interface InstallOptions {
  bundleId: string;
  /** False: stop after the checks and keep the bundle verified, waiting to be activated. */
  activate?: boolean;
  /** The explicit choice to install an unsigned bundle as an unverified Custom bundle. Never the default. */
  allowUnverified?: boolean;
  appVersion?: string;
  signal?: AbortSignal;
}

/**
 * Starts installing a bundle. Answers with the job (kind toolchain_install); follow it in the job list or
 * the events, and read `getChannels().install` for what it is doing. Refused, with nothing downloaded, when
 * anything is running, the bundle is unsigned (LTS never), incompatible, or this release cannot install.
 */
export async function installBundle(options: InstallOptions): Promise<InstallJob> {
  const { signal, ...fields } = options;
  const body = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
  const job = normalizeInstallJob(await request(INSTALL_PATH, post(body, signal)));
  if (!job) throw new ToolchainRequestError("The service sent an answer that is not a toolchain install.", null);
  return job;
}

/** Makes an installed (or downloaded and verified) bundle the active one. Refused while anything runs. */
export async function activateBundle(bundleId: string, options: { appVersion?: string; signal?: AbortSignal } = {}): Promise<ChangeAnswer> {
  const body = options.appVersion ? { bundleId, appVersion: options.appVersion } : { bundleId };
  const answer = normalizeChange(await request(ACTIVATE_PATH, post(body, options.signal)));
  if (!answer) throw new ToolchainRequestError("The service sent an answer that is not a toolchain change.", null);
  return answer;
}

/** Puts the last known good bundle back. Refused while anything runs, and when there is none. */
export async function restoreBundle(signal?: AbortSignal): Promise<ChangeAnswer> {
  const answer = normalizeChange(await request(RESTORE_PATH, post({}, signal)));
  if (!answer) throw new ToolchainRequestError("The service sent an answer that is not a toolchain change.", null);
  return answer;
}

/** What a bundle with your own tool versions amounts to: a verified combination or a custom one (unverified). Changes nothing. */
export async function getCustomVerdict(baseBundleId: string | null, overrides: Record<string, string>, signal?: AbortSignal): Promise<CustomVerdictView> {
  const answer = normalizeVerdict(await request("/api/v1/toolchains/custom/verdict", post({ baseBundleId, overrides }, signal)));
  if (!answer) throw new ToolchainRequestError("The service sent an answer that is not a combination verdict.", null);
  return answer;
}

export type ChoiceResult =
  | { kind: "install"; job: InstallJob }
  | { kind: "change"; change: ChangeAnswer };

/**
 * Runs a button of the channel list. Only the install, activate and restore routes are ever sent, and
 * only for an enabled choice that carries the request the service described; nothing else is built here.
 */
export async function runChoice(choice: BundleChoice, signal?: AbortSignal): Promise<ChoiceResult> {
  const sending = requestForChoice(choice);
  if (sending === null) throw new ToolchainRequestError(choice.reason ?? "This choice is not something the window can do.", null);
  const answer = await request(sending.path, post(sending.body, signal));
  if (sending.path === INSTALL_PATH) {
    const job = normalizeInstallJob(answer);
    if (!job) throw new ToolchainRequestError("The service sent an answer that is not a toolchain install.", null);
    return { kind: "install", job };
  }
  const change = normalizeChange(answer);
  if (!change) throw new ToolchainRequestError("The service sent an answer that is not a toolchain change.", null);
  return { kind: "change", change };
}
