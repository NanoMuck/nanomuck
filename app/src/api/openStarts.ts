/** A run is asked about from the press on: the service first asks Linux for its tools, and only then there is a run that the window can see. */
const SEEN_MS = 5000;
let open = 0;
let ended = -Infinity;

/** Requests that open, save or work something out, and after which nothing runs. One that is not in this list counts as a start. */
const NO_START = /^\/api\/v1\/(projects\/(open|check|file|file-ops|settings|sdc-template|timing-file|port-timing|waivers|waivers\/remove|folder)|chip\/plan|experiments\/preview|runtime\/wsl\/plan|updates\/(settings|last-check))(\?|$)/;

/** Sends a request and remembers for as long as it has no answer that it may be starting something. One that only reads, opens or saves starts nothing. */
export async function countStart<T>(init: RequestInit | undefined, sent: () => Promise<T>, path = ""): Promise<T> {
  if (["GET", "HEAD"].includes((init?.method ?? "GET").toUpperCase()) || NO_START.test(path)) return sent();
  open += 1;
  try { return await sent(); } finally { open -= 1; ended = performance.now(); }
}

/** Something may just be starting, or has started a moment ago and is not in the list of running work yet: then only the service knows. */
export const mayBeStarting = (now = performance.now()): boolean => open > 0 || now - ended < SEEN_MS;
/** For tests: nothing was ever sent. */
export const forgetStarts = () => { open = 0; ended = -Infinity; };
