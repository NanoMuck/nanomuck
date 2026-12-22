// Shared by e2e/wave-limits.spec.ts and wave-harness/measure.mjs: builds the harness page with Vite (the app's worker
// pipeline; target `chrome105` like the Windows build, or `safari13` through WAVE_HARNESS_TARGET), serves it from inside Playwright under the production Content-Security-Policy, and
// writes the generated trace files. Nothing here is part of the app.
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { build, type Plugin } from "vite";

const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = resolve(here, "..", "..", "..");

/**
 * `WAVE_HARNESS_OVERRIDE="model/store.ts=<file>,..."` builds the harness with modules of `app/src/wave` replaced by other files,
 * so a proposed change to a file of another milestone can be measured in Chromium before it is in the tree. The suite never
 * sets it; the replacement may only import types (they are erased), because its own relative imports would not resolve.
 */
function overridePlugins(): Plugin[] {
  const spec = process.env.WAVE_HARNESS_OVERRIDE;
  if (!spec) return [];
  const table = new Map(spec.split(",").map((pair): [string, string] => {
    const at = pair.indexOf("=");
    return [resolve(repoRoot, "app", "src", "wave", pair.slice(0, at)).replace(/\\/g, "/"), pair.slice(at + 1)];
  }));
  return [{
    name: "wave-harness-override", enforce: "pre",
    resolveId(source, importer) {
      if (!importer || !source.startsWith(".")) return null;
      const target = resolve(dirname(importer.split("?")[0]!), source).replace(/\\/g, "/");
      return table.get(`${target}.ts`) ?? table.get(target) ?? null;
    },
  }];
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".map": "application/json",
};

/** `app/src-tauri` production policy with the test service's origin in `connect-src` (what the installed window allows). */
export function productionCsp(serviceOrigin: string): string {
  return `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' ${serviceOrigin}; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:`;
}

export async function buildHarness(outDir: string): Promise<void> {
  await build({
    configFile: false, root: here, base: "./", logLevel: "silent", plugins: overridePlugins(), worker: { plugins: () => overridePlugins() },
    build: { outDir, emptyOutDir: true, target: process.env.WAVE_HARNESS_TARGET ?? "chrome105", assetsInlineLimit: 0, reportCompressedSize: false },
  });
}

/** Serves the built harness at `<origin>/__wave/` inside `page` (the service never sees these requests). */
export async function serveHarness(page: Page, origin: string, dir: string, csp: string): Promise<void> {
  const root = resolve(dir);
  await page.route(`${origin}/__wave/**`, async (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname.replace(/^\/__wave\/?/, "")) || "index.html";
    const file = normalize(join(root, path));
    if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) { await route.fulfill({ status: 404, body: "not found" }); return; }
    await route.fulfill({
      status: 200, body: readFileSync(file),
      headers: { "content-type": MIME[extname(file)] ?? "application/octet-stream", "content-security-policy": csp, "cache-control": "no-store" },
    });
  });
}

/** `scripts/wave/gen-vcd.mjs large <preset>`: dense-1m (18.5 MB), dense-10m (186 MB), header-200k. */
export function generate(preset: "dense-1m" | "dense-10m" | "header-200k", file: string): number {
  if (!existsSync(file)) {
    execFileSync(process.execPath, [join(repoRoot, "scripts", "wave", "gen-vcd.mjs"), "large", preset, "--out", file], { stdio: "pipe", maxBuffer: 1 << 26 });
  }
  return statSync(file).size;
}

/** The URL the viewer would use for a project file: the raw route of the service. */
export function rawUrl(serviceOrigin: string, root: string, path: string): string {
  return `${serviceOrigin}/api/v1/projects/raw?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`;
}

/**
 * A real HTTP server for the harness on its own port, for the cross-origin runs: Chromium is started with
 * `--host-resolver-rules=MAP tauri.localhost 127.0.0.1:<port>`, so the page's origin is exactly the installed window's
 * `http://tauri.localhost` (allowed by the service's CORS list) and it really is a different origin from the service.
 * A page that Playwright fulfils itself has no address space, so Chromium treats it as public and blocks requests to
 * 127.0.0.1: it cannot stand in for the Tauri window.
 */
export async function listenHarness(dir: string, csp: string, port: number): Promise<Server> {
  const root = resolve(dir);
  const server = createServer((request, response) => {
    const path = decodeURIComponent((request.url ?? "/").split("?")[0]!.replace(/^\/__wave\/?/, "")) || "index.html";
    const file = normalize(join(root, path));
    if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) { response.writeHead(404).end("not found"); return; }
    response.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream", "content-security-policy": csp, "cache-control": "no-store" });
    response.end(readFileSync(file));
  });
  await new Promise<void>((resolveListen, rejectListen) => { server.once("error", rejectListen); server.listen(port, "127.0.0.1", resolveListen); });
  return server;
}
