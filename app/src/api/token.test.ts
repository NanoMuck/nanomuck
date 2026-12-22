import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// SEC-2 (docs/LOCAL_TRUST.md): the window's side of the per-launch access token. Each test gets a fresh copy of
// the module (its state is the installed transport and the notice), and a stand-in for the page's globals, so
// nothing here patches the real `fetch` or `WebSocket`.

const TOKEN = "0123456789abcdef".repeat(4);
const OTHER = "f0e1d2c3b4a59687".repeat(4);
const HTTP = "http://127.0.0.1:8765";
const WS = "ws://127.0.0.1:8765/ws/v1/events";
const ADDRESSES = { http: HTTP, ws: WS };

type Token = typeof import("./token");
let token: Token;

beforeEach(async () => {
  vi.resetModules();
  token = await import("./token");
});
afterEach(() => { vi.unstubAllGlobals(); });

// ---------------------------------------------------------------------------------------------- a fake page

interface Call { input: RequestInfo | URL; init?: RequestInit }

function fakePage(extra: Record<string, unknown> = {}, answer: () => Response = () => new Response("{}", { status: 200 })) {
  const calls: Call[] = [];
  const nativeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => { calls.push({ input, init }); return answer(); }) as typeof fetch;
  const opened: { url: string; protocols?: string | string[] }[] = [];
  class NativeSocket {
    static CONNECTING = 0;
    url: string;
    constructor(url: string | URL, protocols?: string | string[]) { this.url = String(url); opened.push({ url: this.url, protocols }); }
  }
  const scope = { fetch: nativeFetch, WebSocket: NativeSocket as unknown as typeof WebSocket, location: { href: "http://tauri.localhost/index.html" }, ...extra };
  return { scope, calls, opened, nativeFetch, NativeSocket };
}

const headerOf = (call: Call, name = token.TOKEN_HEADER) => new Headers(call.init?.headers).get(name);

// -------------------------------------------------------------------------------------------- reading it

describe("the token the window was given", () => {
  it("is read from window.__SB_TOKEN__ and from nothing else", () => {
    expect(token.TOKEN_GLOBAL).toBe("__SB_TOKEN__");
    expect(token.daemonToken({})).toBeNull();
    expect(token.daemonToken({ __SB_TOKEN__: TOKEN })).toBe(TOKEN);
    expect(token.daemonToken({ __SB_TOKEN__: TOKEN.toUpperCase() })).toBe(TOKEN.toUpperCase());
    expect(token.hasDaemonToken({ __SB_TOKEN__: TOKEN })).toBe(true);
    expect(token.hasDaemonToken({ SB_TOKEN: TOKEN, sbtoken: TOKEN })).toBe(false);
  });

  it("is a token or it is nothing: a value that is not what the service accepts is never sent", () => {
    for (const bad of [undefined, null, 0, 1, true, {}, [TOKEN], "", "abc", TOKEN.slice(0, 31), `${TOKEN}g`, ` ${TOKEN}`, `${TOKEN}\n`, `${TOKEN}\r\nX-Evil: 1`, "0".repeat(257), "é".repeat(40)]) {
      expect(token.daemonToken({ __SB_TOKEN__: bad }), String(bad)).toBeNull();
    }
    expect(token.daemonToken({ __SB_TOKEN__: "0".repeat(32) })).toBe("0".repeat(32));
  });

  it("defaults to the page's own global object", () => {
    expect(token.daemonToken()).toBeNull();
    vi.stubGlobal("__SB_TOKEN__", TOKEN);
    expect(token.daemonToken()).toBe(TOKEN);
    expect(token.tokenHeaders()).toEqual({ "X-NanoMuck-Token": TOKEN });
  });

  it("makes the header only when there is a token", () => {
    expect(token.tokenHeaders(null)).toEqual({});
    expect(token.tokenHeaders(TOKEN)).toEqual({ [token.TOKEN_HEADER]: TOKEN });
    expect(token.TOKEN_HEADER).toBe("X-NanoMuck-Token");
    expect(token.TOKEN_QUERY).toBe("sbtoken");
  });
});

describe("adding the header to a request", () => {
  it("returns the very same init when there is no token, and undefined stays undefined", () => {
    const init: RequestInit = { method: "POST", body: "{}" };
    expect(token.withToken(init, null)).toBe(init);
    expect(token.withToken(undefined, null)).toBeUndefined();
  });

  it("adds the header, keeps every other field and header, and never edits the caller's object", () => {
    const headers = { "Content-Type": "application/json" };
    const init: RequestInit = { method: "PUT", body: "{}", headers, signal: new AbortController().signal };
    const sent = token.withToken(init, TOKEN)!;
    expect(sent).not.toBe(init);
    expect(sent.method).toBe("PUT");
    expect(sent.body).toBe("{}");
    expect(sent.signal).toBe(init.signal);
    const merged = new Headers(sent.headers);
    expect(merged.get("content-type")).toBe("application/json");
    expect(merged.get("x-nanomuck-token")).toBe(TOKEN);
    expect(init.headers).toBe(headers);
    expect(headers).toEqual({ "Content-Type": "application/json" });
    expect(token.withToken(undefined, TOKEN)!.method).toBeUndefined();
    expect(new Headers(token.withToken(undefined, TOKEN)!.headers).get(token.TOKEN_HEADER)).toBe(TOKEN);
  });

  it("understands the three ways to spell headers, and leaves a header the caller chose alone", () => {
    for (const headers of [new Headers({ Accept: "a/b" }), [["Accept", "a/b"]] as [string, string][], { Accept: "a/b" }]) {
      const seen = new Headers(token.withToken({ headers }, TOKEN)!.headers);
      expect(seen.get("accept")).toBe("a/b");
      expect(seen.get(token.TOKEN_HEADER)).toBe(TOKEN);
    }
    expect(new Headers(token.withToken({ headers: { "x-nanomuck-token": OTHER } }, TOKEN)!.headers).get(token.TOKEN_HEADER)).toBe(OTHER);
  });
});

// ------------------------------------------------------------------------------------- where it may go

describe("which addresses are the service's own", () => {
  it("are the HTTP base and the events socket, exactly: scheme, host and port", () => {
    for (const url of [`${HTTP}/api/v1/health`, `${HTTP}`, `${HTTP}/`, WS, "ws://127.0.0.1:8765/ws/v1/terminals/t-1?token=abc"]) {
      expect(token.isDaemonUrl(url, ADDRESSES), url).toBe(true);
    }
    for (const url of [
      "http://127.0.0.1:8766/api/v1/health", "http://localhost:8765/api/v1/health", "https://127.0.0.1:8765/api/v1/health",
      "http://127.0.0.1/api/v1/health", "http://127.0.0.1:8765.evil.example/api/v1/health", `http://127.0.0.1:8765@evil.example/`,
      "http://evil.example/http://127.0.0.1:8765/", "https://evil.example/?next=http://127.0.0.1:8765", "ws://127.0.0.1:8766/ws/v1/events",
      "data:text/plain,http://127.0.0.1:8765", "blob:http://127.0.0.1:8765/1234", "file:///C:/x", "not a url", "",
    ]) {
      expect(token.isDaemonUrl(url, ADDRESSES), url).toBe(false);
    }
  });

  it("resolves a relative address against the page, so the daemon-served page talks to its own daemon", () => {
    expect(token.isDaemonUrl("/api/v1/health", ADDRESSES, `${HTTP}/index.html`)).toBe(true);
    expect(token.isDaemonUrl("/api/v1/health", ADDRESSES, "http://tauri.localhost/")).toBe(false);
    expect(token.isDaemonUrl("/api/v1/health", ADDRESSES)).toBe(false);
  });

  it("follows a configured address (another port, a proxy path)", () => {
    const configured = { http: "http://127.0.0.1:8799", ws: "ws://127.0.0.1:8799/proxy/ws/v1/events" };
    expect(token.isDaemonUrl("http://127.0.0.1:8799/api/v1/health", configured)).toBe(true);
    expect(token.isDaemonUrl("http://127.0.0.1:8765/api/v1/health", configured)).toBe(false);
    expect(token.isDaemonUrl("ws://127.0.0.1:8799/ws/v1/events", configured)).toBe(true);
    expect(token.isDaemonUrl("x", { http: "nonsense", ws: "also nonsense" })).toBe(false);
  });
});

describe("the query parameter for what the browser opens by itself", () => {
  it("is added last, once, and the rest of the URL is kept byte for byte", () => {
    expect(token.appendQuery("http://h/p", "sbtoken", TOKEN)).toBe(`http://h/p?sbtoken=${TOKEN}`);
    expect(token.appendQuery("http://h/p?a=1&b=%20x", "sbtoken", TOKEN)).toBe(`http://h/p?a=1&b=%20x&sbtoken=${TOKEN}`);
    expect(token.appendQuery("http://h/p?a=1#frag?x", "sbtoken", TOKEN)).toBe(`http://h/p?a=1&sbtoken=${TOKEN}#frag?x`);
    expect(token.appendQuery("http://h/p#frag", "sbtoken", TOKEN)).toBe(`http://h/p?sbtoken=${TOKEN}#frag`);
    expect(token.appendQuery("http://h/p?", "sbtoken", TOKEN)).toBe(`http://h/p?sbtoken=${TOKEN}`);
    expect(token.appendQuery("http://h/p?a=1&&b=2", "sbtoken", TOKEN)).toBe(`http://h/p?a=1&b=2&sbtoken=${TOKEN}`);
  });

  it("replaces an earlier value and leaves the terminal's own `token` alone", () => {
    expect(token.appendQuery(`http://h/p?sbtoken=${OTHER}&a=1`, "sbtoken", TOKEN)).toBe(`http://h/p?a=1&sbtoken=${TOKEN}`);
    expect(token.appendQuery("http://h/ws/v1/terminals/t?token=session", "sbtoken", TOKEN)).toBe(`http://h/ws/v1/terminals/t?token=session&sbtoken=${TOKEN}`);
    expect(token.appendQuery("http://h/p?a=1", "x y", "a&b=c")).toBe("http://h/p?a=1&x%20y=a%26b%3Dc");
  });

  it("goes to the service's addresses and nowhere else", () => {
    expect(token.urlWithToken(`${HTTP}/api/v1/projects/raw?root=x`, TOKEN, ADDRESSES)).toBe(`${HTTP}/api/v1/projects/raw?root=x&sbtoken=${TOKEN}`);
    expect(token.urlWithToken(WS, TOKEN, ADDRESSES)).toBe(`${WS}?sbtoken=${TOKEN}`);
    for (const other of ["http://evil.example/a.png", "http://127.0.0.1:9999/a.png", "data:image/png;base64,AAAA", "blob:http://127.0.0.1:8765/x", "relative.png"]) {
      expect(token.urlWithToken(other, TOKEN, ADDRESSES), other).toBe(other);
    }
  });
});

// ------------------------------------------------------------------------------- the one wrapper

describe("installing the transport", () => {
  it("does nothing at all when the page was given no token", () => {
    const page = fakePage();
    expect(token.installTokenTransport(ADDRESSES, page.scope)).toBe(false);
    expect(page.scope.fetch).toBe(page.nativeFetch);
    expect(page.scope.WebSocket).toBe(page.NativeSocket);
    expect(token.withTokenQuery(`${HTTP}/api/v1/projects/raw?root=x`)).toBe(`${HTTP}/api/v1/projects/raw?root=x`);
  });

  it("does nothing when the page's value is not a token", () => {
    const page = fakePage({ __SB_TOKEN__: "not a token" });
    expect(token.installTokenTransport(ADDRESSES, page.scope)).toBe(false);
    expect(page.scope.fetch).toBe(page.nativeFetch);
  });

  it("sends the header with every request to the service and to nothing else", async () => {
    const page = fakePage({ __SB_TOKEN__: TOKEN });
    expect(token.installTokenTransport(ADDRESSES, page.scope)).toBe(true);
    expect(page.scope.fetch).not.toBe(page.nativeFetch);

    await page.scope.fetch(`${HTTP}/api/v1/projects/files?root=x`);
    await page.scope.fetch(new URL(`${HTTP}/api/v1/projects`), { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    await page.scope.fetch("/api/v1/health"); // relative to a page that is not the service
    await page.scope.fetch("http://evil.example/steal");
    await page.scope.fetch("http://127.0.0.1:9999/other");

    const [read, create, relative, evil, otherPort] = page.calls;
    expect(headerOf(read)).toBe(TOKEN);
    expect(headerOf(create)).toBe(TOKEN);
    expect(new Headers(create.init?.headers).get("content-type")).toBe("application/json");
    expect(create.init?.method).toBe("POST");
    expect(relative.init).toBeUndefined();
    expect(evil.init).toBeUndefined();
    expect(otherPort.init).toBeUndefined();
    expect(JSON.stringify(page.calls.slice(2).map(call => [String(call.input), call.init ?? null]))).not.toContain(TOKEN);
  });

  it("keeps a Request's own headers when it adds the token", async () => {
    const page = fakePage({ __SB_TOKEN__: TOKEN });
    token.installTokenTransport(ADDRESSES, page.scope);
    await page.scope.fetch(new Request(`${HTTP}/api/v1/projects`, { method: "POST", headers: { "X-Mine": "1" }, body: "{}" }));
    expect(headerOf(page.calls[0], "x-mine")).toBe("1");
    expect(headerOf(page.calls[0])).toBe(TOKEN);
  });

  it("serves a page whose own address is the service (the daemon-hosted UI)", async () => {
    const page = fakePage({ __SB_TOKEN__: TOKEN, location: { href: `${HTTP}/index.html` } });
    token.installTokenTransport(ADDRESSES, page.scope);
    await page.scope.fetch("/api/v1/projects/files");
    expect(headerOf(page.calls[0])).toBe(TOKEN);
  });

  it("wraps once however often it is called, and follows the latest addresses", async () => {
    const page = fakePage({ __SB_TOKEN__: TOKEN });
    token.installTokenTransport(ADDRESSES, page.scope);
    const wrapped = page.scope.fetch;
    token.installTokenTransport({ http: "http://127.0.0.1:8799", ws: "ws://127.0.0.1:8799/ws/v1/events" }, page.scope);
    expect(page.scope.fetch).toBe(wrapped);
    await page.scope.fetch("http://127.0.0.1:8799/api/v1/health");
    await page.scope.fetch(`${HTTP}/api/v1/health`);
    expect(headerOf(page.calls[0])).toBe(TOKEN);
    expect(page.calls[1].init).toBeUndefined();
  });

  it("puts the token in the query of the events socket and of nothing else", () => {
    const page = fakePage({ __SB_TOKEN__: TOKEN });
    token.installTokenTransport(ADDRESSES, page.scope);
    const Socket = page.scope.WebSocket;
    expect(Socket).not.toBe(page.NativeSocket);
    expect(Object.getPrototypeOf(Socket)).toBe(page.NativeSocket);
    expect(Socket.CONNECTING).toBe(0);
    new Socket(WS);
    new Socket("ws://127.0.0.1:8765/ws/v1/terminals/t-1?token=session", ["proto"]);
    new Socket(new URL(WS) as unknown as string);
    new Socket("ws://evil.example/ws/v1/events");
    new Socket("wss://127.0.0.1:8765/ws/v1/events");
    expect(page.opened.map(item => item.url)).toEqual([
      `${WS}?sbtoken=${TOKEN}`,
      `ws://127.0.0.1:8765/ws/v1/terminals/t-1?token=session&sbtoken=${TOKEN}`,
      `${WS}?sbtoken=${TOKEN}`,
      "ws://evil.example/ws/v1/events",
      "wss://127.0.0.1:8765/ws/v1/events",
    ]);
    expect(page.opened[1].protocols).toEqual(["proto"]);
  });

  it("gives the browser's own loads (images, links) a URL with the token, for the service only", () => {
    const page = fakePage({ __SB_TOKEN__: TOKEN });
    expect(token.withTokenQuery(`${HTTP}/api/v1/jobs/j-1/artifacts/a.png`)).toBe(`${HTTP}/api/v1/jobs/j-1/artifacts/a.png`);
    token.installTokenTransport(ADDRESSES, page.scope);
    expect(token.withTokenQuery(`${HTTP}/api/v1/jobs/j-1/artifacts/a.png`)).toBe(`${HTTP}/api/v1/jobs/j-1/artifacts/a.png?sbtoken=${TOKEN}`);
    expect(token.withTokenQuery("https://nand2tetris.github.io/web-ide/")).toBe("https://nand2tetris.github.io/web-ide/");
    expect(token.withTokenQuery("blob:http://tauri.localhost/1")).toBe("blob:http://tauri.localhost/1");
  });
});

// ------------------------------------------------------------------------ telling the person

describe("telling the person what to do", () => {
  it("says nothing until the service has refused something", () => {
    expect(token.getTokenNotice()).toBeNull();
    expect(token.tokenAdvice(null)).toBeNull();
  });

  it("a window without a token is told to restart the computer, a window whose token was refused to restart the app", () => {
    token.noteTokenRefusal({});
    expect(token.getTokenNotice()).toBe("missing");
    expect(token.tokenAdvice("missing")).toMatch(/requires an access token and this window was not given one/);
    // The person is in the desktop window already: what helps is a new start of both, the service included.
    expect(token.tokenAdvice("missing")).toContain("Close NanoMuck, restart the computer and open it again.");
    expect(token.tokenAdvice("missing")).toMatch(/without NANOMUCK_TOKEN/);
    token.noteTokenRefusal({ __SB_TOKEN__: TOKEN });
    expect(token.getTokenNotice()).toBe("rejected");
    expect(token.tokenAdvice("rejected")).toMatch(/refused this window's access token/);
    expect(token.tokenAdvice("rejected")).toMatch(/close NanoMuck completely and open it again/);
    for (const state of ["missing", "rejected"] as const) expect(token.tokenAdvice(state)).not.toContain(TOKEN);
    token.noteTokenAccepted();
    expect(token.getTokenNotice()).toBeNull();
  });

  it("tells a listener once per change, and not after it unsubscribed", () => {
    const heard = vi.fn();
    const stop = token.subscribeTokenNotice(heard);
    token.noteTokenRefusal({});
    token.noteTokenRefusal({});
    expect(heard).toHaveBeenCalledTimes(1);
    token.noteTokenRefusal({ __SB_TOKEN__: TOKEN });
    expect(heard).toHaveBeenCalledTimes(2);
    token.noteTokenAccepted();
    token.noteTokenAccepted();
    expect(heard).toHaveBeenCalledTimes(3);
    stop();
    token.noteTokenRefusal({});
    expect(heard).toHaveBeenCalledTimes(3);
  });

  it("learns of a refused token from a 401 of the service, and from nothing else", async () => {
    let status = 401;
    const page = fakePage({ __SB_TOKEN__: TOKEN }, () => new Response("{}", { status }));
    token.installTokenTransport(ADDRESSES, page.scope);
    await page.scope.fetch("http://evil.example/");
    expect(token.getTokenNotice()).toBeNull();
    status = 403;
    await page.scope.fetch(`${HTTP}/api/v1/projects`);
    status = 500;
    await page.scope.fetch(`${HTTP}/api/v1/projects`);
    expect(token.getTokenNotice()).toBeNull();
    status = 401;
    const response = await page.scope.fetch(`${HTTP}/api/v1/projects`);
    expect(response.status).toBe(401);
    expect(token.getTokenNotice()).toBe("rejected");
  });
});

describe("the open health answer", () => {
  const OPEN = { service: "nanomuckd", version: "0.4.0-alpha.5", revision: "abc1234", tokenRequired: true };
  const FULL = { status: "ok", daemon: "nanomuckd", version: "0.4.0-alpha.5", revision: "abc1234", runtime: { type: "wsl", status: "available", detail: "" } };

  it("is recognised by what it says, and by nothing a full answer has", () => {
    expect(token.isTokenRequiredAnswer(OPEN)).toBe(true);
    for (const other of [FULL, null, undefined, "tokenRequired", 7, [], { tokenRequired: false }, { tokenRequired: "true" }]) {
      expect(token.isTokenRequiredAnswer(other), JSON.stringify(other)).toBe(false);
    }
  });

  it("passes a full answer through untouched and clears an earlier notice", () => {
    token.noteTokenRefusal({});
    expect(token.checkHealthAnswer(FULL)).toBe(FULL);
    expect(token.getTokenNotice()).toBeNull();
  });

  it("turns the open answer into an error that says what to do, for a window without a token", () => {
    let error: unknown;
    try { token.checkHealthAnswer(OPEN); } catch (caught) { error = caught; }
    expect(error).toBeInstanceOf(token.TokenRequiredError);
    expect((error as Error).message).toBe(token.tokenAdvice("missing"));
    expect(token.getTokenNotice()).toBe("missing");
  });

  it("and says the token was refused when the window has one", () => {
    vi.stubGlobal("__SB_TOKEN__", TOKEN);
    expect(() => token.checkHealthAnswer(OPEN)).toThrow(token.tokenAdvice("rejected")!);
    expect(token.getTokenNotice()).toBe("rejected");
  });
});
