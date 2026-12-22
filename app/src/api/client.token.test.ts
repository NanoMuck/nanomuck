import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// SEC-2 (docs/LOCAL_TRUST.md) as the application's own API client uses it. The client installs the token
// transport when it is first imported, so each test imports a fresh copy of it with the page's globals (`fetch`,
// `WebSocket`, `__SB_TOKEN__`) already in place: with a token, and without one (the shipped default).

const TOKEN = "0123456789abcdef".repeat(4);
const OPEN_ANSWER = { service: "nanomuckd", version: "0.4.0-alpha.5", revision: "abc1234", tokenRequired: true };
const FULL_ANSWER = { status: "ok", daemon: "nanomuckd", version: "0.4.0-alpha.5", revision: "abc1234", uptimeSeconds: 1, runtime: { type: "wsl", status: "available", detail: "ok" } };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
const opened: string[] = [];
class FakeSocket {
  url: string;
  constructor(url: string | URL) { this.url = String(url); opened.push(this.url); }
}

async function load(options: { token?: unknown } = {}) {
  vi.resetModules();
  fetchMock.mockReset();
  opened.length = 0;
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("WebSocket", FakeSocket);
  if ("token" in options) vi.stubGlobal("__SB_TOKEN__", options.token);
  const client = await import("./client");
  const token = await import("./token");
  return { ...client, token };
}

const headerOf = (init: RequestInit | undefined, name: string) => new Headers(init?.headers).get(name);

afterEach(() => { vi.unstubAllGlobals(); });
beforeEach(() => { vi.unstubAllGlobals(); });

describe("a window that was given the access token", () => {
  it("sends it with every request the client makes, next to the headers the request had", async () => {
    const { api, HTTP_BASE } = await load({ token: TOKEN });
    expect(globalThis.fetch).not.toBe(fetchMock);
    fetchMock.mockResolvedValueOnce(json({ descriptorPath: "C:/p/p.sbproj" }));
    await api.openProject("C:/p/p.sbproj");
    fetchMock.mockResolvedValueOnce(json([]));
    await api.listFiles("C:/p");
    fetchMock.mockResolvedValueOnce(new Response("module m; endmodule", { status: 200 }));
    await api.readFile("C:/p", "src/m.sv");

    const [open, list, read] = fetchMock.mock.calls;
    expect(open[0]).toBe(`${HTTP_BASE}/api/v1/projects/open`);
    expect(open[1]?.method).toBe("POST");
    expect(headerOf(open[1], "content-type")).toBe("application/json");
    expect(headerOf(open[1], "x-nanomuck-token")).toBe(TOKEN);
    expect(headerOf(list[1], "x-nanomuck-token")).toBe(TOKEN);
    expect(headerOf(read[1], "x-nanomuck-token")).toBe(TOKEN);
    for (const [url] of fetchMock.mock.calls) expect(String(url)).not.toContain(TOKEN);
  });

  it("asks for a schematic render with a POST that carries the token in its header, not its address", async () => {
    const { api, HTTP_BASE } = await load({ token: TOKEN });
    fetchMock.mockResolvedValueOnce(new Response("<svg/>", { status: 200, headers: { "Content-Type": "image/svg+xml" } }));
    expect(await (await api.renderSchematic("C:/p", "a.sch")).text()).toBe("<svg/>");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${HTTP_BASE}/api/v1/projects/schematic`);
    expect(init?.method).toBe("POST");
    expect(headerOf(init, "x-nanomuck-token")).toBe(TOKEN);
    expect(JSON.parse(String(init?.body))).toEqual({ root: "C:/p", path: "a.sch", runProjectCode: true });
  });

  it("puts it in the events socket's address, and keeps it out of the plain address it was built from", async () => {
    const { WS_URL } = await load({ token: TOKEN });
    expect(WS_URL).not.toContain(TOKEN);
    new WebSocket(WS_URL);
    expect(opened).toEqual([`${WS_URL}?sbtoken=${TOKEN}`]);
  });

  it("puts it in the address of what the browser loads by itself, and only there", async () => {
    const { api, HTTP_BASE } = await load({ token: TOKEN });
    expect(api.rawFileUrl("C:/p", "doc/a b.png")).toBe(`${HTTP_BASE}/api/v1/projects/raw?root=C%3A%2Fp&path=doc%2Fa%20b.png&sbtoken=${TOKEN}`);
    // Callers add their own query to an artifact address, so it stays plain; the element that loads it asks for the token.
    const artifact = api.artifactUrl("job-1", "reports/a b.png");
    expect(artifact).toBe(`${HTTP_BASE}/api/v1/jobs/job-1/artifacts/reports/a%20b.png`);
    expect(`${artifact}?tail=12000`).not.toContain(TOKEN);
    expect(api.browserUrl(artifact)).toBe(`${artifact}?sbtoken=${TOKEN}`);
    expect(api.browserUrl(`${artifact}?view=true`)).toBe(`${artifact}?view=true&sbtoken=${TOKEN}`);
    expect(api.browserUrl("https://nand2tetris.github.io/web-ide/")).toBe("https://nand2tetris.github.io/web-ide/");
  });

  it("reads the service's health answer, and says what to do when the service answers with only its name", async () => {
    const { api, token } = await load({ token: TOKEN });
    fetchMock.mockResolvedValueOnce(json(FULL_ANSWER));
    expect((await api.health()).version).toBe("0.4.0-alpha.5");
    expect(token.getTokenNotice()).toBeNull();
    fetchMock.mockResolvedValueOnce(json(OPEN_ANSWER));
    await expect(api.health()).rejects.toThrow(/refused this window's access token/);
    expect(token.getTokenNotice()).toBe("rejected");
  });

  it("tells the person when a request is refused for want of the token", async () => {
    const { api, token } = await load({ token: TOKEN });
    fetchMock.mockResolvedValueOnce(json({ detail: "This request needs the NanoMuck access token." }, 401));
    await expect(api.listFiles("C:/p")).rejects.toThrow(/needs the NanoMuck access token/);
    expect(token.getTokenNotice()).toBe("rejected");
  });
});

describe("a window that was given no token (the shipped default)", () => {
  it("leaves fetch and WebSocket exactly as the page had them", async () => {
    const { api, WS_URL } = await load();
    expect(globalThis.fetch).toBe(fetchMock);
    expect(globalThis.WebSocket).toBe(FakeSocket);
    fetchMock.mockResolvedValueOnce(json([]));
    await api.listFiles("C:/p");
    expect(fetchMock.mock.calls[0][1]).toBeUndefined();
    new WebSocket(WS_URL);
    expect(opened).toEqual([WS_URL]);
  });

  it("builds the same addresses as before, whatever else is on the page", async () => {
    const { api, HTTP_BASE } = await load({ token: "not a token" });
    expect(globalThis.fetch).toBe(fetchMock);
    expect(api.rawFileUrl("C:/p", "a.png")).toBe(`${HTTP_BASE}/api/v1/projects/raw?root=C%3A%2Fp&path=a.png`);
    expect(api.browserUrl(api.artifactUrl("job-1", "a.png"))).toBe(`${HTTP_BASE}/api/v1/jobs/job-1/artifacts/a.png`);
  });

  it("returns a full health answer unchanged", async () => {
    const { api, token } = await load();
    fetchMock.mockResolvedValueOnce(json(FULL_ANSWER));
    expect(await api.health()).toEqual(FULL_ANSWER);
    expect(token.getTokenNotice()).toBeNull();
  });

  it("says what to do when it meets a service that wants a token", async () => {
    const { api, token } = await load();
    fetchMock.mockResolvedValueOnce(json(OPEN_ANSWER));
    await expect(api.health()).rejects.toThrow(/not given one/);
    expect(token.getTokenNotice()).toBe("missing");
    expect(token.tokenAdvice(token.getTokenNotice())).toMatch(/Close NanoMuck, restart the computer and open it again/);
  });
});
