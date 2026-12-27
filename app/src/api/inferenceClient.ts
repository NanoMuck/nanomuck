/**
 * Typed access to the daemon for the quantised inference lab (docs/INFERENCE_LAB.md).
 *
 * Routes of the lab (answers are read through `normalizeLab` / `normalizeSummary`, the one place that
 * knows the JSON shapes; daemon/nanomuckd/inference_api.py is the contract):
 *   GET  /api/v1/inference/lab?descriptorPath=        the lab descriptor and the project's applied stage and values
 *   POST /api/v1/inference/apply                      {descriptorPath, stage, values, expectedDescriptor?}: writes the project through the daemon
 *   GET  /api/v1/inference/summary?descriptorPath=    recorded evidence: reference, simulation, resource estimates, build
 *   POST /api/v1/scripts/run                          {descriptorPath, script, args?, timeoutSeconds?}: runs a project's own Python script (a job)
 *   POST /api/v1/engineering/synth-stats              {descriptorPath, target: generic | ice40 | xc7} (a job)
 * and the existing routes, through `api`: simulations, flows/asic, projects/handoff, jobs/{id}, jobs/{id}/cancel,
 * jobs/{id}/artifacts/*, health.
 *
 * Errors mirror client.ts (a readable message; a connection failure says the operation may already
 * have reached the service) and also carry the HTTP status and the service's code.
 */
import { noteWrite } from "./written";
import type { Health, Job, ProjectInfo, ProjectOverview } from "../types";
import { answerAfterTrust } from "../ide/projectTrust";
import { verdictOf } from "../ide/resultWords";
import { HTTP_BASE, api, recordProjectTrust } from "./client";
import { connectionFailure } from "./endpoints";
import { countStart } from "./openStarts";
import { readRefusal, type Refusal } from "./requestError";
import { normalizeLab, normalizeSummary, type LabModel, type LabSummary } from "../ide/inferenceLab";

export class InferenceRequestError extends Error {
  readonly status: number | null;
  readonly code: string | null;
  readonly body: unknown;
  constructor(message: string, status: number | null, options?: ErrorOptions, refusal?: Refusal) {
    super(message, options);
    this.name = "InferenceRequestError";
    this.status = status;
    this.code = refusal?.code ?? null;
    this.body = refusal?.body ?? null;
  }
}

async function fetchFrom(path: string, init?: RequestInit): Promise<Response> {
  try { return await countStart(init, () => fetch(`${HTTP_BASE}${path}`, init), path); }
  catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw new InferenceRequestError(connectionFailure(HTTP_BASE, !["GET", "HEAD"].includes((init?.method ?? "GET").toUpperCase())), null, { cause: error });
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await answerAfterTrust(await fetchFrom(path, init), init, () => fetchFrom(path, init), recordProjectTrust);
  if (!response.ok) {
    const refusal = await readRefusal(response);
    throw new InferenceRequestError(refusal.message, refusal.status, undefined, refusal);
  }
  noteWrite(response, init);
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}
const post = (body: unknown, signal?: AbortSignal): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
const query = (descriptorPath: string) => `descriptorPath=${encodeURIComponent(descriptorPath)}`;

/** The lab descriptor with the project's applied stage and values. */
export async function getInferenceLab(descriptorPath: string, signal?: AbortSignal): Promise<LabModel> {
  return normalizeLab(await request<unknown>(`/api/v1/inference/lab?${query(descriptorPath)}`, { signal }));
}

/** Recorded evidence (reference report, latest simulation result line, resource estimates, build). */
export async function getInferenceSummary(descriptorPath: string, signal?: AbortSignal): Promise<LabSummary> {
  const summary = normalizeSummary(await request<unknown>(`/api/v1/inference/summary?${query(descriptorPath)}`, { signal })), run = summary.simulation;
  if (run?.status !== "succeeded" || !run.jobId) return summary;
  // The simulator ends well too when the test printed that it failed. Only the overview reads what the test said.
  const overview = await request<ProjectOverview>(`/api/v1/projects/overview?${query(descriptorPath)}`, { signal }).catch(reason => { if (isAbortError(reason)) throw reason; return null; });
  const verdict = verdictOf(overview, run.jobId), said = overview?.results.find(result => result.job === run.jobId)?.detail;
  return { ...summary, simulation: verdict?.state === "failed" ? { ...run, status: "failed", error: said || "The test says that it failed." } : { ...run, silent: !verdict || verdict.checked === false } };
}

export interface ApplyOptions {
  signal?: AbortSignal;
  /** The caller's copy of the project descriptor: the daemon refuses the change when the file no longer matches (a stale view). */
  expectedDescriptor?: Record<string, unknown>;
}
/** Writes the stage and values into the project (design.top, simulation top, design.defines). Returns the reopened project the daemon sends back (null if it sent something else). */
export async function applyInferenceLab(descriptorPath: string, stage: string, values: Record<string, number>, options: ApplyOptions = {}): Promise<ProjectInfo | null> {
  const body = { descriptorPath, stage, values, ...(options.expectedDescriptor ? { expectedDescriptor: options.expectedDescriptor } : {}) };
  const answer = await request<unknown>("/api/v1/inference/apply", post(body, options.signal));
  return typeof answer === "object" && answer !== null && "descriptorPath" in answer && "descriptor" in answer ? answer as ProjectInfo : null;
}

/** What the lab passes to the script runner: the project-relative script and the descriptor's own arguments and time limit. */
export interface ScriptCall { path: string; args?: string[]; timeoutSeconds?: number | null }
/** Runs one of the project's own scripts in the managed runtime (python3 -I -B under a time limit). An explicit user action; returns the job. */
export function runProjectScript(descriptorPath: string, script: ScriptCall, signal?: AbortSignal): Promise<Job> {
  const body = { descriptorPath, script: script.path, ...(script.args && script.args.length > 0 ? { args: script.args } : {}), ...(script.timeoutSeconds ? { timeoutSeconds: script.timeoutSeconds } : {}) };
  return request<Job>("/api/v1/scripts/run", post(body, signal));
}

export type SynthTarget = "generic" | "ice40" | "xc7";
/** Yosys synthesis statistics for a target (an estimate); returns the job. */
export function startSynthStats(descriptorPath: string, target: SynthTarget, signal?: AbortSignal): Promise<Job> {
  return request<Job>("/api/v1/engineering/synth-stats", post({ descriptorPath, target }, signal));
}

export const startSimulation = (descriptorPath: string): Promise<Job> => api.startSimulation(descriptorPath, "verilator");
export const startAsicBuild = (descriptorPath: string): Promise<Job> => api.startAsicFlow(descriptorPath);
export const exportHandoff = (descriptorPath: string) => api.exportHandoff(descriptorPath);
export const cancelJob = (jobId: string): Promise<Job> => api.cancelJob(jobId);
export const getJob = (jobId: string): Promise<Job> => api.getJob(jobId);
export const artifactUrl = (jobId: string, path: string): string => api.artifactUrl(jobId, path);

export function getRuntime(): Promise<Health["runtime"]> { return api.health().then(health => health.runtime); }

/** A job output file as text (for example sb-result.json). */
export async function readJobArtifact(jobId: string, path: string, signal?: AbortSignal): Promise<string> {
  let response: Response;
  try { response = await fetch(artifactUrl(jobId, path), { signal }); }
  catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw new InferenceRequestError(connectionFailure(HTTP_BASE, false), null, { cause: error });
  }
  if (!response.ok) throw new InferenceRequestError(`${response.status} ${response.statusText}`.trim(), response.status);
  return response.text();
}

/* ------------------------------------------------------------------------------------------ job polling */

export const FINAL_STATUSES: ReadonlyArray<Job["status"]> = ["succeeded", "failed", "cancelled"];
export const isFinal = (job: Pick<Job, "status">): boolean => FINAL_STATUSES.includes(job.status);
export function abortError(): Error {
  const error = new Error("The operation was cancelled.");
  error.name = "AbortError";
  return error;
}
export const isAbortError = (error: unknown): boolean => error instanceof Error && error.name === "AbortError";

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortError()); return; }
    const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(abortError()); };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export interface WaitOptions {
  /** Polling interval in milliseconds (default 1000, like the IDE's own job polling). */
  intervalMs?: number;
  signal?: AbortSignal;
  /** The job as returned by the call that started it: when it is already final, nothing is polled. */
  initial?: Job;
  onUpdate?: (job: Job) => void;
  /** Consecutive failed polls tolerated before giving up (default 5): a restarting service should not end a run. */
  maxFailures?: number;
}

/** Polls GET /api/v1/jobs/{id} until the job is final. Rejects with an AbortError when the signal aborts. */
export async function waitForJob(jobId: string, options: WaitOptions = {}): Promise<Job> {
  if (options.initial && isFinal(options.initial)) return options.initial;
  const interval = options.intervalMs ?? 1000;
  const tolerated = options.maxFailures ?? 5;
  let failures = 0;
  for (;;) {
    if (options.signal?.aborted) throw abortError();
    try {
      const job = await getJob(jobId);
      failures = 0;
      options.onUpdate?.(job);
      if (isFinal(job)) return job;
    } catch (error) {
      if (isAbortError(error)) throw error;
      failures += 1;
      if (failures >= tolerated) throw error;
    }
    await sleep(interval, options.signal);
  }
}

/** Convenience bundle for callers that prefer one object. */
export const inferenceApi = {
  getLab: getInferenceLab, getSummary: getInferenceSummary, apply: applyInferenceLab,
  runScript: runProjectScript, synthStats: startSynthStats,
  startSimulation, startAsicBuild, exportHandoff, cancelJob, getJob, artifactUrl,
  getRuntime, readJobArtifact, waitForJob,
};
