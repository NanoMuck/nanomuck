import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { reachedLines, type PartlyReached, type ReachedAnswer } from "../api/reachedClient";
import type { ProjectInfo } from "../types";
import { testsInFile } from "./projectTests";
import { sameFolder } from "./runningWork";

/** The projects whose tests measure which lines they reach, newest first. It belongs to the person at this PC and not to the project: no result becomes out of date by it. */
const MEASURED = "nanomuck.measureLines";
const KEPT = 50;
function measuredProjects(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(MEASURED) ?? "[]");
    return (Array.isArray(saved) ? saved : []).filter((path): path is string => typeof path === "string" && path !== "").slice(0, KEPT);
  } catch { return []; }
}
const listeners = new Set<() => void>();
export const measures = (project: string): boolean => measuredProjects().some(path => sameFolder(path, project));
export function setMeasures(project: string, on: boolean) {
  const others = measuredProjects().filter(path => !sameFolder(path, project));
  try { localStorage.setItem(MEASURED, JSON.stringify((on ? [project, ...others] : others).slice(0, KEPT))); } catch { /* storage unavailable */ }
  for (const heard of [...listeners]) heard();
}
export function useMeasures(project: string | null | undefined): boolean {
  return useSyncExternalStore(heard => { listeners.add(heard); return () => { listeners.delete(heard); }; }, () => Boolean(project) && measures(project!));
}

/** Whether Verilator runs this test: Icarus cannot count lines. Without a name, whether it runs any of them. */
export function measurable(descriptor: ProjectInfo["descriptor"], test?: string): boolean {
  return testsInFile(descriptor).some(({ name, engine = descriptor.simulation?.engine }) => engine !== "icarus" && (test === undefined || name === test));
}
/** What a start of one test says about the box: true, or undefined, which is left out of the request. `engine`: the simulator that this run has in place of the one of the settings. */
export function measureRun({ descriptorPath, descriptor }: Pick<ProjectInfo, "descriptorPath" | "descriptor">, test?: string, engine?: "verilator" | "iverilog"): true | undefined {
  return measures(descriptorPath) && (engine ? engine === "verilator" : measurable(descriptor, test ?? testsInFile(descriptor)[0]?.name)) ? true : undefined;
}

/** The answers that are on the way or were asked last. Run output and the editor ask the same thing at the same time. */
const asked = new Map<string, Promise<ReachedAnswer>>();
const ASKED = 6;
function ask(of: Asked, stamp: unknown): Promise<ReachedAnswer> {
  const key = `${keyOf(of)}\n${numberOf(stamp)}`, known = asked.get(key);
  if (known) return known;
  const answer = reachedLines(of);
  asked.set(key, answer);
  answer.catch(() => { if (asked.get(key) === answer) asked.delete(key); });
  for (const old of [...asked.keys()].slice(0, -ASKED)) asked.delete(old);
  return answer;
}
export type Asked = { job: string } | { project: string };
const keyOf = (of: Asked) => "job" in of ? `run ${of.job}` : `project ${of.project}`;
const numbers = new WeakMap<object, number>();
let next = 0;
/** One number for each object: what was read anew is another one. */
const numberOf = (stamp: unknown) => { if (typeof stamp !== "object" || stamp === null) return String(stamp ?? ""); if (!numbers.has(stamp)) numbers.set(stamp, ++next); return `#${numbers.get(stamp)}`; };

export interface Reached { answer: ReachedAnswer | null; /** Why it could not be read. */ error: string | null }
const NOTHING: Reached = { answer: null, error: null };
/** Which lines a run or all tests reached. `of` null: nothing was measured there. Asked again with another `stamp`; until then the answer from before stays. */
export function useReached(of: Asked | null, stamp: unknown): Reached {
  const key = of && keyOf(of), [known, setKnown] = useState<Reached & { key: string | null }>({ ...NOTHING, key: null });
  useEffect(() => {
    if (!of) return;
    let alive = true;
    ask(of, stamp).then(answer => { if (alive) setKnown({ key, answer, error: null }); }, reason => { if (alive) setKnown({ key, answer: null, error: reason instanceof Error ? reason.message : String(reason) }); });
    return () => { alive = false; };
  }, [key, stamp]);
  return key && known.key === key ? { answer: known.answer, error: known.error } : NOTHING;
}

/** What is missing of a line that was reached in part, as the end of a sentence. */
export const MISSING: Record<PartlyReached["missing"], string> = {
  if: "the condition was never true", else: "the condition was never false", case: "this case never came",
  end: "this block never came to its end", left: "not known, because the code can leave this block before its end, where Verilator counts", part: "a part of this line was never reached",
};
const upper = (text: string) => `${text[0]!.toUpperCase()}${text.slice(1)}.`;

/** Lines for a sign in the editor. `part`: only a part of them was not reached. */
export interface ReachedSpan { line: number; last: number; text: string; part: boolean }
/** The signs for one file. None when the file has changed since: its lines can stand elsewhere now. */
export function spansOf(answer: ReachedAnswer | null, file: string | null): ReachedSpan[] {
  const found = file && !answer?.changed.includes(file) ? answer?.report?.files.find(one => one.file === file) : undefined;
  if (!found) return [];
  const several = answer!.report!.tests.length > 1, never = several ? "None of the tests reached this line." : "The test never reached this line.";
  // Beside a line the words stand alone.
  const left = `Nobody knows whether ${several ? "a" : "the"} test reached this line: the code can leave the block early, and then Verilator does not count it. Look at the waveform.`;
  return [...found.never.map(({ line, last }) => ({ line, last, text: never, part: false })), ...found.partly.map(({ line, last, missing }) => ({ line, last, text: missing === "left" ? left : upper(MISSING[missing] ?? MISSING.part), part: true }))].sort((a, b) => a.line - b.line);
}
/** The signs for the file on the screen. `saved`: its text on disk. After a save there are none until the service has answered again: a line can stand elsewhere now. */
export function useSpans(answer: ReachedAnswer | null, file: string | null, saved: string, dirty: boolean): ReachedSpan[] {
  // The text of each file that the answer is about: the one on the screen when the file was first shown with this answer.
  const seen = useRef({ answer, texts: new Map<string, string>() });
  if (seen.current.answer !== answer) seen.current = { answer, texts: new Map() };
  const { texts } = seen.current;
  if (file !== null && !texts.has(file)) texts.set(file, saved);
  return dirty || file === null || texts.get(file) !== saved ? [] : spansOf(answer, file);
}
