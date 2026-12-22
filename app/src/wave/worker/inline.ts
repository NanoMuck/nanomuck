/**
 * The main-thread fallback (docs/WAVEFORM_V2.md 5.4): the same `ParseHost` as the worker, driven in slices.
 *
 * Used when `Worker` is missing (jsdom, the node tests) or cannot be built (a blocked CSP). A chunk is cut into pieces
 * of about 128 KiB (a millisecond of parsing); pieces run until 8 ms have passed, then the pump yields with
 * `setTimeout(0)`, so the page stays responsive and a user cancel (`terminate`) takes effect between two pieces. Events
 * are delivered synchronously from the pump; nothing is transferred, so models keep the buffers the parser made.
 */
import { ParseHost } from "./host";
import { PROTOCOL, type Request, type Transport, type WaveEvent } from "./protocol";

interface Pending {
  id: number;
  bytes: Uint8Array;
  offset: number;
  last: boolean;
}

export class InlineTransport implements Transport {
  onEvent: ((event: WaveEvent) => void) | null = null;
  onFail: ((message: string) => void) | null = null;
  private readonly host: ParseHost;
  private readonly queue: (Request | Pending)[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private dead = false;
  private readonly now: () => number;

  constructor(now: () => number = () => performance.now()) {
    this.now = now;
    this.host = new ParseHost({ post: (event) => { if (!this.dead) this.onEvent?.(event); }, coalesce: false, now });
  }

  post(request: Request): void {
    if (this.dead) return;
    if (request.type === "chunk") this.queue.push({ id: request.id, bytes: new Uint8Array(request.buffer), offset: 0, last: request.last });
    else this.queue.push(request);
    this.schedule();
  }

  terminate(): void {
    this.dead = true;
    this.queue.length = 0;
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }
    this.host.dispose();
  }

  private schedule(): void {
    if (this.timer === null && !this.dead) this.timer = setTimeout(this.pump, 0);
  }

  private readonly pump = (): void => {
    this.timer = null;
    const start = this.now();
    while (!this.dead && this.queue.length > 0) {
      const head = this.queue[0]!;
      if ("type" in head) {
        this.queue.shift();
        this.host.handle(head);
      } else {
        const end = Math.min(head.bytes.length, head.offset + PROTOCOL.inlinePieceBytes);
        const last = head.last && end === head.bytes.length;
        const piece = head.bytes.subarray(head.offset, end);
        head.offset = end;
        if (end === head.bytes.length) this.queue.shift();
        this.host.feedBytes(head.id, piece, last);
      }
      if (this.now() - start >= PROTOCOL.inlineSliceMs) break;
    }
    if (!this.dead && this.queue.length > 0) this.schedule();
  };
}
