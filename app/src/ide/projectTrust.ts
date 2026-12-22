import { useSyncExternalStore } from "react";

/**
 * "Run code from this project?" The service refuses to run something of a project that it did not make and that nobody has said they
 * trust (daemon/nanomuckd/project_trust.py). The API clients bring such an answer here: one dialog asks
 * (components/ProjectTrustDialog.tsx), however many requests wait for it, and after a yes each of them is sent once more.
 */
export const NOT_TRUSTED = "project-not-trusted";
export const NOTHING_STARTED = "Nothing was started: you did not trust this project.";

/** Whether a request failed because the person has not said (or said no to) that they trust the project. */
export const needsTrust = (error: unknown): boolean => error instanceof Error && (error as { code?: unknown }).code === NOT_TRUSTED;

export interface TrustQuestion { id: number; root: string; name: string; /** The yes is being written down. */ saving: boolean; /** Why it could not be. */ error: string | null }
/** Writes the yes down. Rejects with a sentence for the dialog. */
export type RecordTrust = (root: string) => Promise<void>;
interface Asked { question: TrustQuestion; record: RecordTrust; waiting: Set<(yes: boolean) => void> }

/** The question on the screen first; another one only when the requests are about different projects. */
let asked: Asked[] = [];
let questions = 0;
const listeners = new Set<() => void>();
const announce = () => { for (const listener of [...listeners]) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const change = (entry: Asked, patch: Partial<TrustQuestion>) => { entry.question = { ...entry.question, ...patch }; announce(); };
const close = (entry: Asked) => { asked = asked.filter(item => item !== entry); announce(); };

export const trustQuestion = (): TrustQuestion | null => asked[0]?.question ?? null;
export const useTrustQuestion = (): TrustQuestion | null => useSyncExternalStore(subscribe, trustQuestion, () => null);

/** Asks, or joins the question that is open about the same folder. Rejects with an AbortError when the request is given up meanwhile. */
function ask(project: { root: string; name: string }, record: RecordTrust, signal?: AbortSignal | null): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const givenUp = () => reject(Object.assign(new Error("The operation was cancelled."), { name: "AbortError" }));
    if (signal?.aborted) { givenUp(); return; }
    let entry = asked.find(item => item.question.root === project.root);
    if (!entry) {
      entry = { question: { id: ++questions, ...project, saving: false, error: null }, record, waiting: new Set() };
      asked = [...asked, entry];
    }
    const open = entry;
    const answered = (yes: boolean) => { signal?.removeEventListener("abort", leave); resolve(yes); };
    const leave = () => {
      open.waiting.delete(answered);
      if (open.waiting.size === 0 && !open.question.saving) close(open); // nobody waits for the answer any more
      givenUp();
    };
    open.waiting.add(answered);
    signal?.addEventListener("abort", leave, { once: true });
    announce();
  });
}

/** The person's answer to the question on the screen. A yes that cannot be written down leaves the question open with the reason. */
export async function answerTrust(yes: boolean): Promise<void> {
  const entry = asked[0];
  if (!entry || entry.question.saving) return;
  if (yes) {
    change(entry, { saving: true, error: null });
    try { await entry.record(entry.question.root); }
    catch (error) {
      if (entry.waiting.size === 0) close(entry);
      else change(entry, { saving: false, error: error instanceof Error ? error.message : String(error) });
      return;
    }
  }
  close(entry);
  for (const answered of [...entry.waiting]) answered(yes);
}

/** The project of a "not trusted" answer, or null for every other answer. Reads a copy: the caller still reads the answer itself. */
async function refusedProject(answer: Response): Promise<{ root: string; name: string } | null> {
  if (answer.status !== 409) return null;
  try {
    const body = await answer.clone().json() as { code?: unknown; root?: unknown; name?: unknown } | null;
    return body?.code === NOT_TRUSTED && typeof body.root === "string" ? { root: body.root, name: typeof body.name === "string" ? body.name : "" } : null;
  } catch { return null; }
}

/**
 * The answer a client goes on with: `answer` itself unless it is the refusal above. Then the person is asked. After a yes the same
 * request is sent once more, and that answer counts whatever it is; after a no the refusal says that nothing was started.
 */
export async function answerAfterTrust(answer: Response, init: RequestInit | undefined, sendAgain: () => Promise<Response>, record: RecordTrust): Promise<Response> {
  const project = await refusedProject(answer);
  if (!project || (init?.body != null && typeof init.body !== "string")) return answer; // a body that was read once cannot be sent again
  if (await ask(project, record, init?.signal)) return sendAgain();
  return new Response(JSON.stringify({ detail: NOTHING_STARTED, code: NOT_TRUSTED, ...project }), { status: 409 });
}

/** A name or a path of somebody else's project as plain text: no control, direction or invisible characters, cut in the middle when long. */
export function plainText(text: string, limit: number): string {
  const letters = [...text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "")];
  if (letters.length <= limit) return letters.join("");
  const start = Math.ceil((limit - 1) / 2);
  return `${letters.slice(0, start).join("")}…${letters.slice(letters.length - (limit - 1 - start)).join("")}`;
}
