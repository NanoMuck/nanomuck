/**
 * Which lines of the design the tests reached (daemon/nanomuckd/reached.py):
 *   GET /api/v1/jobs/{id}/reached                      one run
 *   GET /api/v1/projects/reached?descriptorPath=…      all tests of a project together
 */
import { HTTP_BASE } from "./client";
import { connectionFailure } from "./endpoints";
import { RequestError, readRefusal } from "./requestError";

/** Neighbouring lines of one module. */
export interface ReachedLines { module: string | null; line: number; last: number }
/** `missing`: the way that an "if" never went, a "case" that never came, a block that did not come to its "end", one that the code can have "left" before, so that nobody knows, or another "part". */
export interface PartlyReached extends ReachedLines { missing: "if" | "else" | "case" | "end" | "left" | "part" }
export interface ReachedFile { file: string; /** So many of its lines have a count, and so many of these were reached. */ lines: number; reached: number; never: ReachedLines[]; partly: PartlyReached[] }
export interface ReachedReport {
  schemaVersion: number; /** The tests that are in it. */ tests: string[];
  /** Why there are no counts, as a sentence. */ why: string | null; files: ReachedFile[];
  /** Files without any count, or only these modules of a file. */ nothingToCount: { file: string; modules: string[] }[];
}
export interface ReachedAnswer {
  /** Whether a run measured its lines at all. */ measured: boolean; report: ReachedReport | null;
  /** Files that are not any more what the run has read. */ changed: string[];
  /** Of all tests together: those that are not in it, and why. */ without?: { test: string; why: string }[];
}

const TIMEOUT_MS = 30_000;

export async function reachedLines(of: { job: string } | { project: string }): Promise<ReachedAnswer> {
  const url = "job" in of ? `${HTTP_BASE}/api/v1/jobs/${encodeURIComponent(of.job)}/reached` : `${HTTP_BASE}/api/v1/projects/reached?descriptorPath=${encodeURIComponent(of.project)}`;
  let response: Response, answer: ReachedAnswer | null;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    answer = response.ok ? await response.json() as ReachedAnswer | null : null;
  } catch (error) { throw new Error(connectionFailure(HTTP_BASE, false), { cause: error }); }
  if (!response.ok) throw new RequestError(await readRefusal(response));
  if (typeof answer?.measured !== "boolean" || !Array.isArray(answer.changed)) throw new Error("The answer of NanoMuck's service has no lines.");
  return answer;
}
