// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { Health } from "../types";
import { reconnectDelay, useDaemon } from "./useDaemon";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe("reconnect backoff", () => {
  it("grows exponentially and is capped", () => {
    expect(reconnectDelay(0)).toBe(500);
    expect(reconnectDelay(3)).toBe(4000);
    expect(reconnectDelay(20)).toBe(10_000);
  });
});

/** A socket the test answers for. Every attempt of the window makes one. */
class FakeSocket {
  static all: FakeSocket[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ended = false;
  constructor() { FakeSocket.all.push(this); }
  /** When the window closes it: a browser sends the close event a moment later, or (false) so late that it must not be waited for. */
  static closeEvent = true;
  close() { if (this.ended) return; this.ended = true; if (FakeSocket.closeEvent) queueMicrotask(() => this.onclose?.()); }
  refuse() { this.ended = true; this.onerror?.(); this.onclose?.(); }
  ready() { this.say({ type: "connection.ready", payload: {} }); }
  say(event: unknown) { this.onmessage?.({ data: JSON.stringify(event) }); }
  static get last() { return FakeSocket.all[FakeSocket.all.length - 1]; }
  /** Attempts that neither ended nor were closed. */
  static get open() { return FakeSocket.all.filter(socket => !socket.ended).length; }
}

describe("a service that is late or gone", () => {
  let root: Root;
  let said: string[];
  let retry: () => void;
  let ended: number, endedRuns: Readonly<Record<string, string>>;
  let revision: (root: string) => string;
  let seen: unknown[];
  let healthKnown: boolean;
  const known = () => healthKnown;
  function Window() {
    const daemon = useDaemon();
    ended = daemon.runsEnded; endedRuns = daemon.endedRuns;
    revision = daemon.runsRevision;
    healthKnown = daemon.health !== null;
    seen.push(daemon.lastEvent?.type);
    if (said[said.length - 1] !== daemon.connection) said.push(daemon.connection);
    retry = daemon.retry;
    return null;
  }
  const refuse = () => act(async () => FakeSocket.last.refuse());
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  /** The first attempt and the eight quick retries, all refused. */
  const giveUp = async () => {
    for (let attempt = 0; attempt < 8; attempt += 1) { await refuse(); await wait(reconnectDelay(attempt)); }
    expect(FakeSocket.all).toHaveLength(9);
    expect(said).toEqual(["connecting", "reconnecting"]);
    await refuse();
    expect(said).toEqual(["connecting", "reconnecting", "offline"]);
  };

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.spyOn(api, "health").mockResolvedValue({ status: "ok" } as Health);
    FakeSocket.all = [];
    FakeSocket.closeEvent = true;
    said = []; seen = [];
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Window)));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  });

  it("keeps trying every 10 s after it said offline, one attempt at a time, and stays offline on the screen", async () => {
    await giveUp();
    for (let slow = 1; slow <= 10; slow += 1) {
      await wait(9_900);
      expect(FakeSocket.all).toHaveLength(8 + slow);
      await wait(100);
      expect(FakeSocket.all).toHaveLength(9 + slow);
      expect(FakeSocket.open).toBe(1);
      await wait(14_000);                                // an attempt without an answer yet is not doubled
      expect(FakeSocket.all).toHaveLength(9 + slow);
      await refuse();
    }
    expect(said).toEqual(["connecting", "reconnecting", "offline"]);
  });

  it("connects without a click when the service comes late, and then starts over with the quick retries", async () => {
    await giveUp();
    await wait(10_000);
    await act(async () => FakeSocket.last.ready());
    expect(said).toEqual(["connecting", "reconnecting", "offline", "connected"]);
    await wait(60_000);
    expect(FakeSocket.all).toHaveLength(10);
    await refuse();
    expect(said[said.length - 1]).toBe("reconnecting");
    await wait(500);
    expect(FakeSocket.all).toHaveLength(11);
  });

  it("forgets what the service said after the second try without an answer, not after the first", async () => {
    await act(async () => FakeSocket.last.ready());
    expect(known()).toBe(true);
    await refuse();
    expect(known()).toBe(true);
    await wait(500);
    await refuse();
    expect(known()).toBe(false);
  });

  it("says that the runs of a folder changed when one began or ended there, and not at a log line", async () => {
    const say = (type: string, payload: unknown) => act(async () => FakeSocket.last.say({ type, payload }));
    await act(async () => FakeSocket.last.ready());
    const first = revision("A"), other = revision("B");
    for (let line = 0; line < 50; line += 1) await say("job.log", { jobId: "one", line: "step" });
    await say("job.updated", { job: { status: "running", projectRoot: "A" } });
    expect(revision("A")).toBe(first);
    await say("job.created", { job: { status: "queued", projectRoot: "A" } });
    const began = revision("A");
    expect(began).not.toBe(first);
    await say("job.completed", { job: { status: "failed", projectRoot: "A" } });
    expect([first, began]).not.toContain(revision("A"));
    expect(revision("B")).toBe(other);
    await act(async () => FakeSocket.last.ready()); // what happened while the connection was down said nothing
    expect(revision("B")).not.toBe(other);
  });

  it("Retry tries at once and takes the place of the slow retry that was waiting", async () => {
    await giveUp();
    await wait(4_000);
    await act(async () => retry());
    expect(FakeSocket.all).toHaveLength(10);
    expect(said[said.length - 1]).toBe("connecting");
    await wait(14_000);                                  // the slow retry would have come after 6 s
    expect(FakeSocket.all).toHaveLength(10);
    expect(FakeSocket.open).toBe(1);
  });

  it.each([true, false])("gives up an attempt that gets no answer, so a service that hangs is called offline and is still asked (close event: %s)", async closeEvent => {
    FakeSocket.closeEvent = closeEvent;
    await wait(14_999);
    expect(FakeSocket.open).toBe(1);
    expect(said).toEqual(["connecting"]);
    await wait(1);
    expect(FakeSocket.open).toBe(0);
    expect(said).toEqual(["connecting", "reconnecting"]);
    for (let attempt = 0; attempt < 8; attempt += 1) {
      expect(said).toEqual(["connecting", "reconnecting"]);
      await wait(reconnectDelay(attempt));
      expect(FakeSocket.open).toBe(1);
      await wait(15_000);
    }
    expect(said).toEqual(["connecting", "reconnecting", "offline"]);
    expect(FakeSocket.all).toHaveLength(9);
    for (let slow = 1; slow <= 10; slow += 1) {
      await wait(10_000);
      expect(FakeSocket.all).toHaveLength(9 + slow);
      expect(FakeSocket.open).toBe(1);
      await wait(15_000);
      expect(FakeSocket.open).toBe(0);
    }
    expect(said).toEqual(["connecting", "reconnecting", "offline"]);
    // It was only busy: the next attempt is answered late, but in time.
    await wait(10_000 + 14_000);
    await act(async () => FakeSocket.last.ready());
    await wait(60_000);
    expect(said[said.length - 1]).toBe("connected");
    expect(FakeSocket.all).toHaveLength(20);
    expect(FakeSocket.open).toBe(1);
  });

  it("counts a run that ended also when the window sees only the message after it, and once more when the connection is back", async () => {
    await act(async () => FakeSocket.last.ready());
    const before = ended;
    await act(async () => FakeSocket.last.say({ type: "job.updated", payload: { job: { id: "sim-1", status: "running" } } }));
    expect(ended).toBe(before);
    seen = [];
    await act(async () => {                              // as the service sends them, and a line of another run right after
      FakeSocket.last.say({ type: "job.completed", payload: { job: { id: "sim-1", status: "failed" } } });
      FakeSocket.last.say({ type: "job.updated", payload: { job: { id: "sim-1", status: "failed" } } });
      FakeSocket.last.say({ type: "job.log", payload: { jobId: "asic-1", line: "placing" } });
    });
    expect(new Set(seen)).toEqual(new Set(["job.log"]));
    expect(ended).toBeGreaterThan(before);
    expect(endedRuns).toEqual({ "sim-1": "failed" });
    const then = ended;
    await refuse();
    await wait(500);
    await act(async () => FakeSocket.last.ready());
    expect(ended).toBeGreaterThan(then);
  });

  it("stops when the window goes", async () => {
    await giveUp();
    await act(async () => root.unmount());
    await wait(60_000);
    expect(FakeSocket.all).toHaveLength(9);
  });
});
