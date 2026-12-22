/**
 * The per-launch access token of the local service (LTS item SEC-2; design: docs/LOCAL_TRUST.md).
 *
 * OFF by default. The desktop shell starts the service with NANOMUCK_TOKEN only when the shell itself was
 * started with NANOMUCK_REQUIRE_TOKEN=1, and then gives this window the same token through a Tauri
 * initialization script that defines `window.__SB_TOKEN__` before any page script runs. Without that property
 * nothing in this file does anything: no request, URL or socket is touched and the shipped behaviour is unchanged.
 *
 * With a token the service wants it on every request except GET /api/v1/health:
 *
 *   - fetch: the header X-NanoMuck-Token, added to every request whose URL is one of the service's own
 *     addresses (one wrapper around `fetch`, so every client in the app is covered);
 *   - WebSocket: the query parameter `sbtoken`, added the same way (the terminal socket already uses `token`
 *     for its own per-session secret, so the service's token has a name of its own);
 *   - a URL the browser opens by itself (an image, a link, a frame) cannot carry a header: `withTokenQuery`
 *     adds `sbtoken` to such a URL.
 *
 * The token is only ever attached to the service's own addresses, is kept in memory only (never in local or
 * session storage, a cookie or a URL that is stored), and is never written to the page.
 */

export const TOKEN_GLOBAL = "__SB_TOKEN__";
export const TOKEN_HEADER = "X-NanoMuck-Token";
export const TOKEN_QUERY = "sbtoken";

/** What the service accepts as a token: at least 32 hexadecimal characters (the shell sends 64). */
const TOKEN_PATTERN = /^[0-9a-fA-F]{32,256}$/;

/** The token this window was given, or null when it was given none (or something that is not a token). */
export function daemonToken(scope: object = globalThis): string | null {
  const value = (scope as Record<string, unknown>)[TOKEN_GLOBAL];
  return typeof value === "string" && TOKEN_PATTERN.test(value) ? value : null;
}

export function hasDaemonToken(scope: object = globalThis): boolean {
  return daemonToken(scope) !== null;
}

/** The header that carries the token, or nothing when there is no token. */
export function tokenHeaders(token: string | null = daemonToken()): Record<string, string> {
  return token ? { [TOKEN_HEADER]: token } : {};
}

/**
 * `init` with the token header added. Without a token the very same object comes back (undefined stays
 * undefined), so a caller and its tests see no difference. A header the caller set itself is kept; the
 * caller's object is never changed.
 */
export function withToken(init?: RequestInit, token: string | null = daemonToken()): RequestInit | undefined {
  if (!token) return init;
  const headers = new Headers(init?.headers);
  if (!headers.has(TOKEN_HEADER)) headers.set(TOKEN_HEADER, token);
  return { ...init, headers };
}

// ---------------------------------------------------------------------------------------------------------
// Where the token may go
// ---------------------------------------------------------------------------------------------------------

/** The service's own addresses: the HTTP base and the events WebSocket (they may differ in scheme and path). */
export interface DaemonAddresses { http: string; ws: string }

function originOf(address: string): string | null {
  try { const url = new URL(address); return `${url.protocol}//${url.host}`; } catch { return null; }
}

/**
 * True when `url` points at the service (same scheme, host and port as one of its addresses). `base`
 * resolves a relative URL (the page's own address). Anything else, including a URL that cannot be read,
 * is somebody else's: the token never goes there.
 */
export function isDaemonUrl(url: string, addresses: DaemonAddresses, base?: string): boolean {
  let parsed: URL;
  try { parsed = new URL(url, base); } catch { return false; }
  return [originOf(addresses.http), originOf(addresses.ws)].includes(`${parsed.protocol}//${parsed.host}`);
}

/**
 * `url` with `name=value` as its last query parameter, an earlier parameter of that name replaced; the rest
 * of the URL (path, other parameters in their original spelling, fragment) is kept byte for byte.
 */
export function appendQuery(url: string, name: string, value: string): string {
  const hash = url.indexOf("#");
  const head = hash === -1 ? url : url.slice(0, hash);
  const fragment = hash === -1 ? "" : url.slice(hash);
  const mark = head.indexOf("?");
  const path = mark === -1 ? head : head.slice(0, mark);
  const kept = mark === -1 ? [] : head.slice(mark + 1).split("&").filter(part => part !== "" && part.split("=")[0] !== name);
  return `${path}?${[...kept, `${encodeURIComponent(name)}=${encodeURIComponent(value)}`].join("&")}${fragment}`;
}

/** The URL the daemon sees for a WebSocket or a direct browser request: `sbtoken` added, for the service's URLs only. */
export function urlWithToken(url: string, token: string, addresses: DaemonAddresses, base?: string): string {
  return isDaemonUrl(url, addresses, base) ? appendQuery(url, TOKEN_QUERY, token) : url;
}

// ---------------------------------------------------------------------------------------------------------
// The one wrapper: fetch and WebSocket
// ---------------------------------------------------------------------------------------------------------

/** What `installTokenTransport` patches: the page's globals, or a stand-in in a test. */
export interface TransportScope {
  fetch: typeof fetch;
  WebSocket: typeof WebSocket;
  location?: { href: string };
}

interface ActiveTransport { token: string; addresses: DaemonAddresses; base: string | undefined }

let active: ActiveTransport | null = null;
const patched = new WeakSet<object>();

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

/**
 * Make every `fetch` and `new WebSocket` of this page carry the token to the service, and nowhere else.
 * Does nothing (returns false and leaves the scope untouched) when the page was given no token. Calling it
 * again for the same scope changes the addresses but never wraps twice.
 */
export function installTokenTransport(addresses: DaemonAddresses, scope: TransportScope = globalThis as unknown as TransportScope): boolean {
  const token = daemonToken(scope);
  if (!token) return false;
  active = { token, addresses, base: scope.location?.href };
  if (patched.has(scope)) return true;
  patched.add(scope);

  const nativeFetch = scope.fetch.bind(scope);
  scope.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    if (!active || !isDaemonUrl(url, active.addresses, active.base)) return nativeFetch(input, init);
    // A Request keeps its own headers unless `init` replaces them all: start from them.
    const seeded = input instanceof Request ? { ...init, headers: new Headers(init?.headers ?? input.headers) } : init;
    return nativeFetch(input, withToken(seeded, active.token)).then(response => {
      // The service has no other use for HTTP 401 (a terminal's own refusal is a socket close code): this
      // window's token was refused, which the person is told once, in words (TokenNotice).
      if (response.status === 401) noteTokenRefusal(scope);
      return response;
    });
  }) as typeof fetch;

  const NativeSocket = scope.WebSocket;
  scope.WebSocket = class TokenWebSocket extends NativeSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      const text = String(url);
      super(active ? urlWithToken(text, active.token, active.addresses, active.base) : text, protocols);
    }
  } as typeof WebSocket;
  return true;
}

/** For a URL the browser opens by itself (image, link, frame): the URL with `sbtoken`, once the transport is installed. Never for another site. */
export function withTokenQuery(url: string): string {
  return active ? urlWithToken(url, active.token, active.addresses, active.base) : url;
}

// ---------------------------------------------------------------------------------------------------------
// Telling the person what to do
// ---------------------------------------------------------------------------------------------------------

/** "missing": the service wants a token and this window has none. "rejected": it has one and the service refused it. */
export type TokenNotice = "missing" | "rejected";

let notice: TokenNotice | null = null;
const listeners = new Set<() => void>();

function setNotice(next: TokenNotice | null): void {
  if (notice === next) return;
  notice = next;
  for (const listener of [...listeners]) listener();
}

export function getTokenNotice(): TokenNotice | null { return notice; }

export function subscribeTokenNotice(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The service refused a request for want of a token (HTTP 401, or the open health answer that says a token is required). */
export function noteTokenRefusal(scope: object = globalThis): void {
  setNotice(hasDaemonToken(scope) ? "rejected" : "missing");
}

/** The service answered in full, so whatever token this window has is accepted. */
export function noteTokenAccepted(): void { setNotice(null); }

/** The sentence for the person, or null when there is nothing to say. */
export function tokenAdvice(state: TokenNotice | null): string | null {
  if (state === "missing") {
    return "The NanoMuck service requires an access token and this window was not given one, so it cannot load anything. "
      + "Close NanoMuck, restart the computer and open it again. For development in a browser, start the service without NANOMUCK_TOKEN.";
  }
  if (state === "rejected") {
    return "The NanoMuck service refused this window's access token. A token belongs to one start of the service: "
      + "close NanoMuck completely and open it again.";
  }
  return null;
}

/** True for the answer GET /api/v1/health gives a caller without a valid token: it names the service and says a token is required, and nothing else. */
export function isTokenRequiredAnswer(answer: unknown): boolean {
  return typeof answer === "object" && answer !== null && (answer as { tokenRequired?: unknown }).tokenRequired === true;
}

export class TokenRequiredError extends Error {
  constructor(message: string) { super(message); this.name = "TokenRequiredError"; }
}

/**
 * Pass a health answer through. The open answer of a service that wants a token is not a health report (it has no
 * runtime to show), so it is turned into an error that says what to do; a full answer clears any earlier notice.
 */
export function checkHealthAnswer<T>(answer: T): T {
  if (isTokenRequiredAnswer(answer)) {
    noteTokenRefusal();
    throw new TokenRequiredError(tokenAdvice(getTokenNotice()) ?? "The NanoMuck service requires an access token.");
  }
  noteTokenAccepted();
  return answer;
}
