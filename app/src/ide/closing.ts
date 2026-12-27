import type { Question, Answer } from "./ask";
import { isInstall, isRun, type RunningWork } from "./runningWork";

/** What happens to a run after the window has gone: the service finishes it and then ends, or it stops it and ends. */
export type After = "finish" | "stop";

export interface Closing {
  /** The open file with unsaved text. */
  file(): string | null;
  /** Everything else that is not saved, by name. */
  forms(): readonly string[];
  /** The drawing tool that is open, by name. */
  tool(): string | null;
  /** What runs in the service now, in any project. Left out: the window does not ask about it. */
  runs?(): Promise<readonly RunningWork[]>;
  /** The service ends with its window, so nothing can go on behind it. */
  endsWithWindow?: boolean;
  ask(question: Question): Promise<Answer>;
  askFile(path: string): Promise<"save" | "discard" | "cancel">;
  save(): Promise<void>;
  showTool(): void;
  close(after: After): Promise<void>;
}

const MOST = 5;
/** "22 min", "1 h 5 min"; null for less than a minute, or when the start is not known. */
export function minutesSince(startedAt: string | null | undefined, now = Date.now()): string | null {
  const minutes = startedAt ? Math.floor((now - Date.parse(startedAt)) / 60_000) : NaN;
  return minutes >= 1 ? minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min` : null;
}
/** "Counter Lab: chip build is running, 22 min so far" */
export function runLines(runs: readonly RunningWork[], now = Date.now()): string[] {
  const lines = runs.slice(0, MOST).map(run => {
    const time = minutesSince(run.startedAt, now);
    return time ? `${run.summary.replace(/\.$/, "")}, ${time} so far` : run.summary;
  });
  return runs.length > MOST ? [...lines, `And ${runs.length - MOST} more`] : lines;
}

/** The question about what still runs, and what each of its answers means. Null: nothing to ask. An open tool has a question of its own, and a terminal is no reason to hold the window. */
export function runQuestion(work: readonly RunningWork[], endsWithWindow = false): { question: Question; yes: After; other?: After } | null {
  const runs = work.filter(isRun), installs = work.filter(isInstall), unknown = work.filter(item => item.kind === "unknown");
  if (runs.length) {
    const what = runs.some(run => /chip build|RTL-to-GDS/i.test(run.summary)) ? "build" : "run", list = runLines(runs);
    const starting = runs.every(run => / is starting$/.test(run.summary)), title = `A ${what === "build" ? "chip build" : "run"} is ${starting ? "just starting" : "running"}`;
    if (endsWithWindow) return { question: { title, message: `Closing the window stops the ${what}.`, list, yes: `Stop the ${what} and close`, danger: "yes" }, yes: "stop" };
    return { question: { title, list,
      // Linux can be busy, or hang. Then nobody can say when the run begins.
      message: starting ? `Nothing has run yet: NanoMuck still asks Linux for the tools. In the background it waits for the answer, also when that takes long, and then does the ${what}.` : `Stop the ${what}, or let it continue in the background? In the background NanoMuck saves the result and ends by itself when the ${what} is done. You can open it again at any time.`,
      yes: "Continue in the background", other: `Stop the ${what} and close`, danger: "other" }, yes: "finish", other: "stop" };
  }
  if (installs.length) return { question: { title: "NanoMuck is installing tools", message: endsWithWindow ? "Closing the window stops this. You can go on with it at the next start." : "It finishes this in the background and then ends.", list: runLines(installs), yes: "Close" }, yes: "finish" };
  if (unknown.length) return { question: { title: "Something may still run", message: "NanoMuck cannot tell whether something still runs. If so, it is finished in the background.", yes: "Close" }, yes: "finish" };
  return null;
}

/**
 * Closing the window: the open tool, what runs, and last what is not saved, because only that answer does something. Each question can keep the
 * window, and nothing has happened until the last one is answered. While a question is on the screen another press of X does nothing; while it
 * waits for something else (a save that hangs) another press starts again, so the window can always be closed.
 */
export function closer(deps: () => Closing): () => Promise<"closed" | "stayed"> {
  let turn = 0, asking = false;
  const put = async <T>(question: () => Promise<T>): Promise<T> => { asking = true; try { return await question(); } finally { asking = false; } };
  return async () => {
    if (asking) return "stayed";
    const mine = ++turn, name = deps().tool();
    if (name) {
      const answer = await put(() => deps().ask({ title: `${name} is still open`, message: `What you did not save in ${name} is lost.`, yes: `Back to ${name}`, other: "Close anyway", danger: "other" }));
      if (answer === "yes") deps().showTool();
      if (answer !== "other") return "stayed";
    }
    let after: After = "finish";
    const work = await deps().runs?.();
    if (turn !== mine) return "stayed";
    const running = work && runQuestion(work, deps().endsWithWindow);
    if (running) {
      const answer = await put(() => deps().ask(running.question));
      const chosen = answer === "yes" ? running.yes : answer === "other" ? running.other : undefined;
      if (!chosen) return "stayed";
      after = chosen;
    }
    const file = deps().file(), forms = deps().forms();
    if (forms.length) {
      if (await put(() => deps().ask({ title: "Unsaved changes", message: "These changes are not saved:", list: file ? [...forms, file] : forms, yes: "Discard and close", no: "Go back", danger: "yes" })) !== "yes") return "stayed";
    } else if (file) {
      const answer = await put(() => deps().askFile(file));
      if (answer === "cancel") return "stayed";
      if (answer === "save") { try { await deps().save(); } catch { return "stayed"; /* the notice says why */ } }
    }
    if (turn !== mine) return "stayed";
    await deps().close(after);
    return "closed";
  };
}
