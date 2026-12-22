/** Keep HTTP and event traffic on the same configured daemon (including proxy paths). */
export function daemonEndpoints(pageUrl: string | undefined, httpOverride?: string, wsOverride?: string) {
  const page = pageUrl ? new URL(pageUrl) : null;
  const hosted = page && ["localhost", "127.0.0.1", "[::1]"].includes(page.hostname)
    && ["http:", "https:"].includes(page.protocol) && page.port !== "1420";
  const http = new URL(httpOverride || (hosted ? page.origin : "http://127.0.0.1:8765"));
  if (!["http:", "https:"].includes(http.protocol) || http.username || http.password || http.search || http.hash)
    throw new Error("Daemon HTTP address must be HTTP(S), without credentials, query or fragment.");
  const httpBase = http.href.replace(/\/+$/, "");
  const ws = new URL(wsOverride || `${httpBase.replace(/^http/, "ws")}/ws/v1/events`);
  if (!["ws:", "wss:"].includes(ws.protocol) || ws.username || ws.password || ws.hash)
    throw new Error("Daemon events address must be WS(S), without credentials or fragment.");
  return { http: httpBase, events: ws.href };
}

export function connectionFailure(base: string, mutation: boolean): string {
  return `Cannot reach the NanoMuck service at ${base}. Check that the desktop service is running and the configured address is reachable; browser origin permissions may also block it. `
    + (mutation ? "The operation may already have reached the service. Refresh its status before retrying; do not submit duplicate runs." : "Reconnect or refresh after the service is available.");
}
