/** What the service answered instead of a result, for the API clients that turn it into an Error. */
export interface Refusal { message: string; status: number; code: string | null; body: unknown }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The words of an error body. FastAPI sends `detail` as a sentence, or as a list when the request itself was not valid:
 * of a list the first three entries are said as "FIELD: MESSAGE". Nothing else is ever shown as "[object Object]".
 */
export function detailText(body: unknown, fallback: string): string {
  const detail = isRecord(body) ? body.detail : undefined;
  if (typeof detail === "string" && detail) return detail;
  if (isRecord(detail) && typeof detail.message === "string" && detail.message) return detail.message;
  if (!Array.isArray(detail)) return fallback;
  const said = detail.filter(isRecord).filter(item => typeof item.msg === "string" && item.msg).slice(0, 3).map(item => {
    const field = Array.isArray(item.loc) ? item.loc.filter(part => typeof part === "string" && part !== "body" && part !== "query").at(-1) as string | undefined : undefined;
    return field ? `${field}: ${item.msg as string}` : item.msg as string;
  });
  return said.join("; ") || fallback;
}

export async function readRefusal(response: Response): Promise<Refusal> {
  const fallback = `${response.status} ${response.statusText}`.trim();
  let body: unknown = null;
  try { body = await response.json(); } catch { /* keep the HTTP status when the body is not JSON */ }
  return { message: detailText(body, fallback), status: response.status, code: isRecord(body) && typeof body.code === "string" ? body.code : null, body };
}

/** An Error with the service's own words as its message, and the rest of the answer beside them. */
export class RequestError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly body: unknown;
  constructor(refusal: Refusal) {
    super(refusal.message);
    this.status = refusal.status;
    this.code = refusal.code;
    this.body = refusal.body;
  }
}

/** A save that was refused because the file holds newer text than the one it would replace. */
export const fileChanged = (reason: unknown): boolean => reason instanceof RequestError && (reason.body as { detail?: { code?: unknown } } | null)?.detail?.code === "file_changed";

/** New timing constraints that were refused because a timing file is there: that file, and why it was left alone. */
export function timingFileInTheWay(reason: unknown): { file: string; message: string } | null {
  const detail = reason instanceof RequestError ? (reason.body as { detail?: { code?: unknown; file?: unknown } } | null)?.detail : null;
  return detail?.code === "timing_file_in_the_way" && typeof detail.file === "string" ? { file: detail.file, message: (reason as RequestError).message } : null;
}

/** A full build that was refused because one of the same chip is running or waits in line: that build, and since when it runs. */
export function alreadyBuilding(reason: unknown): { job: string; startedAt: string | null; waits: boolean } | null {
  const detail = reason instanceof RequestError ? (reason.body as { detail?: { code?: unknown; job?: unknown; startedAt?: unknown; /** "starting": asked for a moment ago, so its job can still be unknown. */ status?: unknown } } | null)?.detail : null;
  return detail?.code === "already_building" && typeof detail.job === "string" ? { job: detail.job, startedAt: typeof detail.startedAt === "string" ? detail.startedAt : null, waits: detail.status === "queued" } : null;
}
