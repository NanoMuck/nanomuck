import { useCallback, useEffect, useRef, useState } from "react";
import { api, WS_URL } from "../api/client";
import type { ConnectionState, DaemonEvent, Health, JobStatus } from "../types";

const MAX_RETRIES = 8;
/** After the quick retries the window says offline and keeps asking at this pace: a service that comes late connects by itself. */
const SLOW_RETRY_MS = 10_000;
/** A service that hangs still accepts a connection and then says nothing. An attempt without an answer after this time has failed like a refused one. */
const ANSWER_LIMIT_MS = 15_000;
const ENDED: readonly unknown[] = ["succeeded", "failed", "cancelled"];

export function reconnectDelay(attempt: number): number {
  return Math.min(500 * 2 ** attempt, 10_000);
}

export function useDaemon() {
  const [connection, setConnection] = useState<ConnectionState>("connecting");
  const [health, setHealth] = useState<Health | null>(null);
  const [lastEvent, setLastEvent] = useState<DaemonEvent | null>(null);
  /** Raised when a run has ended, and when the connection came: what ended while it was down sent nothing. Counted as the messages
   * come, because of several that come together only the newest is ever seen in `lastEvent`. */
  const [runsEnded, setRunsEnded] = useState(0);
  /** How often the list of runs of a folder changed (a run began or ended); "*" counts the connections. A log line changes nothing. */
  const [runChanges, setRunChanges] = useState<Readonly<Record<string, number>>>({});
  /** How each run ended that has ended since the window opened. The overview of a large project comes much later than this message. */
  const [endedRuns, setEndedRuns] = useState<Readonly<Record<string, JobStatus>>>({});
  const [retryNonce, setRetryNonce] = useState(0);
  const generation = useRef(0);

  const refreshHealth = useCallback(async () => {
    try {
      const next = await api.health();
      setHealth(next);
      return next;
    } catch {
      setHealth(null);
      return null;
    }
  }, []);

  const retry = useCallback(() => setRetryNonce((value) => value + 1), []);

  useEffect(() => {
    generation.current += 1;
    const currentGeneration = generation.current;
    let socket: WebSocket | null = null;
    let timer: number | undefined;
    let attempts = 0;
    let disposed = false;

    const open = () => {
      if (disposed || currentGeneration !== generation.current) return;
      // A slow retry stays "offline" until the service answers: nothing on the screen changes every ten seconds.
      if (attempts <= MAX_RETRIES) setConnection(attempts === 0 ? "connecting" : "reconnecting");
      const attempt = new WebSocket(WS_URL);
      socket = attempt;
      attempt.onmessage = (event) => {
        try {
          const envelope = JSON.parse(event.data as string) as DaemonEvent;
          setLastEvent(envelope);
          const run = envelope.payload?.job as { id?: unknown; status?: unknown; projectRoot?: unknown } | undefined;
          const ended = ENDED.includes(run?.status), connected = envelope.type === "connection.ready";
          if (connected || ended) setRunsEnded((count) => count + 1);
          if (ended && typeof run?.id === "string") { const id = run.id, status = run.status as JobStatus; setEndedRuns((known) => ({ ...known, [id]: status })); }
          const where = connected ? "*" : envelope.type === "job.created" || ended ? run?.projectRoot : undefined;
          if (typeof where === "string") setRunChanges((counts) => ({ ...counts, [where]: (counts[where] ?? 0) + 1 }));
          if (envelope.type === "connection.ready") {
            attempts = 0;
            window.clearTimeout(timer);
            setConnection("connected");
            void refreshHealth();
          }
        } catch {
          // Bad server events do not take down the UI connection loop.
        }
      };
      const failed = () => {
        if (disposed || currentGeneration !== generation.current) return;
        window.clearTimeout(timer);
        // What the service said before it went away is no longer true. One break of half a second does not make the window blink.
        if (attempts > 0) setHealth(null);
        if (attempts >= MAX_RETRIES) {
          attempts = MAX_RETRIES + 1;
          setConnection("offline");
          timer = window.setTimeout(open, SLOW_RETRY_MS);
          return;
        }
        setConnection("reconnecting");
        timer = window.setTimeout(open, reconnectDelay(attempts++));
      };
      attempt.onclose = failed;
      attempt.onerror = () => attempt.close();
      timer = window.setTimeout(() => {
        // Not left to the close event: after a handshake with a side that then stays silent, Chromium sends it 60 s later.
        attempt.onmessage = attempt.onclose = attempt.onerror = null;
        attempt.close();
        failed();
      }, ANSWER_LIMIT_MS);
    };

    void refreshHealth();
    open();
    return () => {
      disposed = true;
      if (timer) window.clearTimeout(timer);
      socket?.close();
    };
  }, [refreshHealth, retryNonce]);

  /** Another text when the list of runs of this folder may have changed. */
  const runsRevision = useCallback((root: string) => `${runChanges["*"] ?? 0}:${runChanges[root] ?? 0}`, [runChanges]);

  return {
    connection,
    health,
    retry,
    refreshHealth,
    lastEvent,
    runsEnded,
    endedRuns,
    /** Goes up when any run began or ended, in any project. */
    runsChanged: Object.values(runChanges).reduce((sum, count) => sum + count, 0),
    runsRevision,
  };
}
