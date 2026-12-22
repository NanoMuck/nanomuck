/**
 * Where a person is in "Learn the IDE", and what they did. One object for the whole window, so that the strip, the list of lessons
 * and the strip inside a dialog always say the same. The window publishes what it shows (`publish`), the store asks the check of the
 * current step and remembers the answer.
 *
 * Kept in the storage of this PC's window, for the person and not for a project: step names, how each ended and when. No project
 * name, no path, no file text is written. A refused storage costs the memory, never the lesson.
 */
import { useSyncExternalStore } from "react";
import { LESSONS, lessonOf, stepOf, type TourLesson, type TourStep } from "./ideLessons";
import { follow, originOf, sameFacts, stepState, type Origin, type StepState, type TourFacts } from "./tourFacts";

export const TOUR_KEY = "nanomuck.tour.v1";
/** A text that could not be read is kept here before anything is written over it. */
export const TOUR_DAMAGED_KEY = `${TOUR_KEY}.damaged`;

/** seen: the window showed that it was done; said: the person pressed "I did this"; skipped: passed over. */
export type StepEnd = "seen" | "said" | "skipped";
export interface StepRecord { state: StepEnd; at: string }
export interface TourRecord {
  schemaVersion: 1;
  /** The strip is on screen. */
  open: boolean;
  lesson: string | null;
  /** null: the end of the lesson. */
  step: string | null;
  steps: Record<string, StepRecord>;
}
export const emptyTour = (): TourRecord => ({ schemaVersion: 1, open: false, lesson: null, step: null, steps: {} });

type TourStorage = Pick<Storage, "getItem" | "setItem">;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const ENDS: readonly unknown[] = ["seen", "said", "skipped"];

/** The saved place, or an empty one with the reason. `damaged` is the text that could not be used. Unknown step names are kept: they belong to another version. */
export function loadTour(storage: Pick<Storage, "getItem"> | undefined): { record: TourRecord; problem?: string; damaged?: string } {
  let raw: string | null | undefined;
  try { raw = storage?.getItem(TOUR_KEY); } catch { return { record: emptyTour(), problem: "Your progress could not be read on this PC." }; }
  if (!raw) return { record: emptyTour() };
  let data: unknown;
  try { data = JSON.parse(raw); } catch { data = null; }
  if (!isRecord(data) || data.schemaVersion !== 1 || !isRecord(data.steps)) return { record: emptyTour(), damaged: raw, problem: "Your earlier progress could not be read. A copy is kept." };
  const steps = Object.fromEntries(Object.entries(data.steps).filter((entry): entry is [string, StepRecord] =>
    isRecord(entry[1]) && ENDS.includes(entry[1].state) && typeof entry[1].at === "string"));
  const lesson = typeof data.lesson === "string" ? lessonOf(data.lesson) : undefined;
  // A lesson or step that this version does not have: the progress stays, the strip does not open on nothing.
  if (!lesson) return { record: { ...emptyTour(), steps } };
  const step = typeof data.step === "string" ? stepOf(lesson, data.step)?.id ?? lesson.steps[0].id : null;
  return { record: { schemaVersion: 1, open: data.open === true, lesson: lesson.id, step, steps } };
}

export interface TourView {
  record: TourRecord;
  lesson: TourLesson | null;
  step: TourStep | null;
  state: StepState;
  facts: TourFacts | null;
  /** Why the progress is not kept, said once in the strip. */
  problem: string | null;
}

export interface Tour {
  subscribe: (listener: () => void) => () => void;
  view: () => TourView;
  /** The window as it is now, and how it runs a command. */
  publish: (facts: TourFacts, execute: (id: string) => void) => void;
  execute: (id: string) => void;
  /** Opens a lesson where it was left, else at its first step that is not done. */
  start: (lesson: string) => void;
  /** Ends the current step and shows the next one. Without an answer it is "seen" when it is done, else "skipped". */
  pass: (end?: "said") => void;
  back: () => void;
  /** Forgets what was done in one lesson and begins it again. */
  again: (lesson: string) => void;
  close: () => void;
  /** "Go to the current lesson step": opens the strip again if it was closed, and lets it take the focus. False when there is no lesson. */
  focus: () => boolean;
  focusAsked: () => number;
}

export function createTour(storage: () => TourStorage | undefined, clock: () => string = () => new Date().toISOString()): Tour {
  const listeners = new Set<() => void>();
  let loaded = false;
  let record = emptyTour();
  let problem: string | null = null;
  let damaged: string | undefined;
  let facts: TourFacts | null = null;
  let run: (id: string) => void = () => undefined;
  /** The window when the current step began; null until the window has settled. */
  let origin: Origin | null = null;
  /** The check of the current step already held once; "before" comes from an earlier visit. */
  let seen: "now" | "before" | null = null;
  let asked = 0;
  let view: TourView | null = null;

  const reach = () => { try { return storage(); } catch { return undefined; } };
  const load = () => {
    if (loaded) return;
    loaded = true;
    const found = loadTour(reach());
    record = found.record; problem = found.problem ?? null; damaged = found.damaged;
    enter(false);
  };
  const save = () => {
    try {
      const target = reach();
      if (!target) throw new Error("no storage");
      if (damaged !== undefined) { target.setItem(TOUR_DAMAGED_KEY, damaged); damaged = undefined; }
      target.setItem(TOUR_KEY, JSON.stringify(record));
    } catch { problem = "Your progress is not kept on this PC. The lessons still work."; }
  };
  const lesson = () => record.lesson === null ? undefined : lessonOf(record.lesson);
  const step = () => { const current = lesson(); return current && record.step !== null ? stepOf(current, record.step) : undefined; };
  const state = (): StepState => { const current = step(); return current ? stepState(current, facts?.settled ? facts : null, origin?.facts ?? null, seen) : { is: "waiting" }; };
  const mark = (id: string, end: StepEnd) => { record = { ...record, steps: { ...record.steps, [id]: { state: end, at: clock() } } }; };
  /** The current step has been done: noted once, so that a state of a moment stays done. Returns whether something new was noted. */
  const notice = () => {
    const current = step(), now = current && state();
    if (!current || now?.is !== "done" || now.how !== "now" || seen === "now") return false;
    seen = "now";
    if (record.steps[current.id]?.state === "seen") return false;
    mark(current.id, "seen");
    return true;
  };
  /** A step begins: the window as it is now is what its check compares with. */
  function enter(fresh = true) {
    const before = record.step === null ? undefined : record.steps[record.step]?.state;
    seen = before === "seen" || before === "said" ? "before" : null;
    origin = facts?.settled ? originOf(facts) : null;
    if (fresh) notice();
  }
  const tell = () => { view = null; listeners.forEach(listener => listener()); };
  const move = (next: Partial<TourRecord>) => { record = { ...record, ...next }; enter(); save(); tell(); };
  const place = (target: TourLesson) => target.steps.find(item => !record.steps[item.id]) ?? target.steps[0];

  return {
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    view: () => {
      load();
      return view ??= { record, lesson: lesson() ?? null, step: step() ?? null, state: state(), facts, problem };
    },
    publish: (next, execute) => {
      load();
      run = execute;
      if (facts && sameFacts(facts, next)) return;
      facts = next;
      // Not settled (any more): the window starts, or the last project is on its way back. What it shows now is no starting point.
      origin = !next.settled ? null : origin ? follow(origin, next) : originOf(next);
      if (notice()) save();
      tell();
    },
    execute: id => run(id),
    start: id => {
      load();
      const target = lessonOf(id);
      if (!target) return;
      const resume = record.lesson === id && record.step !== null ? stepOf(target, record.step) : undefined;
      move({ open: true, lesson: id, step: (resume ?? place(target)).id });
    },
    pass: end => {
      load();
      const current = lesson(), here = step();
      if (!current || !here) return;
      const now = state();
      if (end) mark(here.id, end);
      else if (now.is === "done") { if (!record.steps[here.id] || record.steps[here.id].state === "skipped") mark(here.id, "seen"); }
      else mark(here.id, "skipped");
      move({ step: current.steps[current.steps.indexOf(here) + 1]?.id ?? null });
    },
    back: () => {
      load();
      const current = lesson();
      if (!current) return;
      const here = step(), index = here ? current.steps.indexOf(here) : current.steps.length;
      if (index > 0) move({ step: current.steps[index - 1].id });
    },
    again: id => {
      load();
      const target = lessonOf(id);
      if (!target) return;
      const own = new Set(target.steps.map(item => item.id));
      record = { ...record, steps: Object.fromEntries(Object.entries(record.steps).filter(([key]) => !own.has(key))) };
      move({ open: true, lesson: id, step: target.steps[0].id });
    },
    close: () => { load(); if (record.open) { record = { ...record, open: false }; save(); tell(); } },
    focus: () => {
      load();
      if (!lesson()) return false;
      asked += 1;
      if (record.open) tell(); else move({ open: true });
      return true;
    },
    focusAsked: () => asked,
  };
}

/** The tour of this window. The storage is looked up at each use: reading the property itself can be refused. */
export const tour = createTour(() => typeof window === "undefined" ? undefined : window.localStorage);

export function useTour(from: Tour = tour): TourView {
  return useSyncExternalStore(from.subscribe, from.view, from.view);
}

/** What became of one lesson, for the list and the end of a lesson. */
export interface LessonCount { seen: number; said: number; skipped: number; left: number; total: number }
export function countLesson(lesson: TourLesson, record: TourRecord): LessonCount {
  const count: LessonCount = { seen: 0, said: 0, skipped: 0, left: 0, total: lesson.steps.length };
  for (const step of lesson.steps) count[record.steps[step.id]?.state ?? "left"] += 1;
  return count;
}

/** The lesson after this one in the list, or null after the last. */
export const lessonAfter = (lesson: TourLesson): TourLesson | null => LESSONS[LESSONS.indexOf(lesson) + 1] ?? null;
