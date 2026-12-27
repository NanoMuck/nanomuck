/**
 * A window can have six questions to the service open at a time, no more: that is the limit of the browser in it. A question that asks
 * Linux for its tools can take half a minute on a busy PC, and several of them come at once when a project opens. All six lines were
 * taken then, and opening a file or saving waited behind them. So at most three of these questions go at a time. The others wait here.
 * The readiness check is not one of them: it ends by itself after its time and says that Linux does not answer, so it must not wait
 * behind questions that have no limit. It takes one line more, and two stay free.
 */
export const SLOW_LINES = 3;
/** The questions whose answer comes from Linux and can take as long as Linux likes. A question that is not in this list goes at once. */
const SLOW = /^\/api\/v1\/(?:tools(?:\/(?!embedded(?:\/|\?|$)|launch(?:\?|$))[\w-]+)?|pdks|toolchains|flows\/(?:adapters|librelane\/catalogue))(?:\?|$)/;

type Waiting = { path: string; go: () => void; /** Only one that nobody can call off has company. */ answer?: Promise<Response>; shared?: boolean };
let going = 0;
let waiting: Waiting[] = [];

function next() {
  while (going < SLOW_LINES && waiting.length) waiting.shift()!.go();
}

/** Sends a question, or lets it wait until one of the lines for slow questions is free. The same question that still waits is asked once. */
export function askInLine(path: string, init: RequestInit | undefined, ask: () => Promise<Response>): Promise<Response> {
  if (!["GET", "HEAD"].includes((init?.method ?? "GET").toUpperCase()) || !SLOW.test(path)) return ask();
  const signal = init?.signal;
  // Not sent yet: its answer is as new as one of an own question. One that is on its way may answer with an older state.
  const same = signal ? undefined : waiting.find(one => one.path === path && one.answer);
  if (same) { same.shared = true; return same.answer!.then(response => response.clone()); }
  const entry: Waiting = { path, go: () => undefined };
  const answer = new Promise<Response>((done, failed) => {
    const leave = () => { waiting = waiting.filter(one => one !== entry); failed(signal!.reason); };
    entry.go = () => {
      signal?.removeEventListener("abort", leave);
      going += 1;
      const line = lines, free = () => { if (line === lines) { going -= 1; next(); } };
      // Not in a later step: a question that has a free line is sent in the same moment as before.
      try { void ask().then(done, failed).finally(free); } catch (reason) { failed(reason); free(); }
    };
    if (signal?.aborted) return failed(signal.reason);
    signal?.addEventListener("abort", leave, { once: true });
  });
  if (!signal) entry.answer = answer;
  if (!signal?.aborted) { waiting.push(entry); next(); }
  return answer.then(response => entry.shared ? response.clone() : response);
}

let lines = {};
/** For tests: nothing is on its way and nothing waits. */
export const forgetLines = () => { lines = {}; going = 0; waiting = []; };
