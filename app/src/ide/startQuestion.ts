import { useSyncExternalStore } from "react";
import type { Problem } from "../types";
import { TIMING_STEP } from "./nextStep";

/**
 * What a person should know before a run starts, all of it in one question. The service answers a start with "ask_before_start" and the
 * points (start_question in daemon/nanomuckd/start_checks.py). The API client brings that answer here, so every start in the window
 * goes through it: one dialog asks (components/StartQuestionDialog.tsx), and "Start all the same" sends the same request with `anyway`.
 */
export const ASKED = "ask_before_start";
/** One point: its words, where it leads, and what one press can do about it (as in Problems). */
export type StartPoint = Pick<Problem, "id" | "message"> & Partial<Pick<Problem, "hint" | "action" | "job" | "file" | "line" | "useFile" | "useFor" | "useTop" | "useSize" | "choose" | "processes" | "clockPort" | "newTiming">>;
export interface StartQuestion { id: number; title: string; descriptorPath: string; points: StartPoint[]; /** The run cannot start like this at all: only the ways out and Cancel. */ stopped: boolean }

/** The person did not start the run. Nothing went wrong, so nobody shows it as an error. The name is that of every request that was given up. */
export class NotStarted extends Error {
  constructor() { super("Nothing was started."); this.name = "AbortError"; }
}
export const notStarted = (reason: unknown): boolean => reason instanceof NotStarted;

let open: { question: StartQuestion; answered: (start: boolean) => void }[] = [];
let questions = 0;
const listeners = new Set<() => void>();
const show = (next: typeof open) => { open = next; for (const listener of [...listeners]) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const startQuestion = (): StartQuestion | null => open[0]?.question ?? null;
export const useStartQuestion = (): StartQuestion | null => useSyncExternalStore(subscribe, startQuestion, () => null);
export function answerStart(start: boolean): void {
  const [first, ...rest] = open;
  if (!first || (start && first.question.stopped)) return;
  show(rest);
  first.answered(start);
}
const ask = (question: Omit<StartQuestion, "id">): Promise<boolean> => new Promise(answered => show([...open, { question: { ...question, id: ++questions }, answered }]));

/** The points that somebody said yes to, while a series of runs goes on. Null: every start asks. */
let answers: Set<string> | null = null;
const keyOf = (descriptorPath: string, point: StartPoint) => `${descriptorPath}\n${point.message}`;
/** For a series that starts many runs by itself: the same point is asked once. Returns what ends the series. */
export function rememberAnswers(): () => void {
  const own = answers = new Set<string>();
  return () => { if (answers === own) answers = null; };
}

const TITLES: Record<string, (body: Record<string, unknown>) => string> = {
  "/api/v1/simulations": () => "Start the simulation?",
  "/api/v1/test-lists": () => "Start the tests?",
  "/api/v1/engineering/rtl-lint": () => "Check the code?",
  "/api/v1/flows/asic": body => body.toStep === TIMING_STEP ? "Check the timing?" : "Build the chip?",
  "/api/v1/pipelines": body => body.simulate ? "Simulate, then build?" : "Build the chip?",
};
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const said = (point: Pick<StartPoint, "message" | "hint">) => [point.message, point.hint].filter(Boolean).join(" ");

/**
 * The answer a client goes on with: `answer` itself unless the service asks first. After a yes the same request is sent once more with
 * `anyway`; after a no nothing is sent and NotStarted is thrown. A chip without room for one gate is refused in words, and the same
 * words stand in Problems with what helps: then the question has only that (`problems` reads the list).
 */
export async function answerAfterQuestion(path: string, answer: Response, init: RequestInit | undefined, send: (init: RequestInit) => Promise<Response>, problems: (descriptorPath: string) => Promise<StartPoint[]>): Promise<Response> {
  const title = TITLES[path];
  if (![400, 409].includes(answer.status) || !title || typeof init?.body !== "string") return answer;
  const detail = await answer.clone().json().then((body: unknown) => isRecord(body) ? body.detail : null, () => null);
  const body = JSON.parse(init.body) as Record<string, unknown>, descriptorPath = String(body.descriptorPath ?? "");
  if (isRecord(detail) && detail.code === ASKED && Array.isArray(detail.points)) {
    const points = detail.points as StartPoint[], known = answers;
    if (!points.every(point => known?.has(keyOf(descriptorPath, point)))) {
      if (!await ask({ title: title(body), descriptorPath, points, stopped: false })) throw new NotStarted();
      for (const point of points) known?.add(keyOf(descriptorPath, point));
    }
    return send({ ...init, body: JSON.stringify({ ...body, anyway: true }) });
  }
  if (answer.status !== 400 || typeof detail !== "string") return answer; // 409 with words: a project that is not trusted
  const point = (await problems(descriptorPath).catch(() => [])).find(row => row.action?.startsWith("settings.") && said(row) === detail);
  if (!point) return answer;
  await ask({ title: "The chip cannot be built yet", descriptorPath, points: [point], stopped: true });
  throw new NotStarted();
}
