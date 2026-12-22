import { afterEach, expect, it, vi } from "vitest";
import { mntApi } from "./mntClient";

afterEach(() => vi.unstubAllGlobals());

it("asks for the trash of a run card with POST, as the service lets the page of the desktop window send no DELETE", async () => {
  const sent = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ cards: [] })));
  vi.stubGlobal("fetch", sent);
  expect(await mntApi.removeRun("C:/lab/film.nanomuck", "run-2f92f3534068 - Copy")).toEqual({ cards: [] });
  const [url, init] = sent.mock.calls[0]!;
  expect([init?.method, new URL(url).pathname, init?.body]).toEqual(["POST", "/api/v1/mnt/runs/run-2f92f3534068%20-%20Copy/trash", '{"descriptorPath":"C:/lab/film.nanomuck"}']);
});
