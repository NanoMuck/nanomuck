/**
 * The worker entry (docs/WAVEFORM_V2.md 5.4): `ParseHost` on the worker's port. Bundled by Vite through
 * `import ParseWorker from "./parse.worker?worker"` (engine.ts), the pattern of `editor/monaco.ts`. No `eval`, no remote
 * script, no `importScripts`. Everything it knows arrives in `Request`s; it never sees the token of the page.
 */
import { ParseHost } from "./host";
import type { Request } from "./protocol";

interface WorkerScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: { data: Request }) => void) | null;
}

const scope = self as unknown as WorkerScope;
const host = new ParseHost({ post: (event, transfer) => scope.postMessage(event, transfer ?? []), coalesce: true });
scope.onmessage = (event) => host.handle(event.data);
