import { chooseExample } from "./start-card";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { runCommand } from "./support";

// SEC-2 (docs/LOCAL_TRUST.md): the optional per-launch access token, in the real UI against a real service that was
// started with NANOMUCK_TOKEN, and, as the control, against the shared test service that was started without
// one (the shipped default). The token below is made by this file for this run: it is not a real key.
//
// The desktop shell gives its webview the token with an initialization script that defines `window.__SB_TOKEN__`
// before any page script runs (src-tauri/src/launch_trust.rs). `page.addInitScript` does the same here with the
// same property shape, so this proves the page's side of the contract. It does NOT prove the Tauri launch path, the
// WebView2 injection, or the squatter case on a packaged app: those need a clean machine (docs/LOCAL_TRUST.md).

const repo = resolve(process.cwd(), "..");
const python = resolve(repo, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
const PORT = 8794 + Number(process.env.SB_E2E_PORT_OFFSET ?? 0);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = randomBytes(32).toString("hex");
const WRONG = randomBytes(32).toString("hex");
const HEADER = "x-nanomuck-token";

interface Daemon { url: string; profile: string; log: string; child: ChildProcess }

async function portIsFree(port: number): Promise<boolean> {
  return await new Promise<boolean>(done => {
    const probe = createConnection({ port, host: "127.0.0.1" });
    probe.once("connect", () => { probe.destroy(); done(false); });
    probe.once("error", () => done(true));
  });
}

async function startDaemon(port: number, environment: Record<string, string>): Promise<Daemon> {
  if (!(await portIsFree(port))) throw new Error(`Port ${port} is in use; the token tests need it for a service of their own.`);
  const profile = mkdtempSync(join(tmpdir(), "sb-token-"));
  const log = join(profile, "service.log");
  const sink = openSync(log, "w");
  const child = spawn(python, ["-m", "nanomuckd", "--port", String(port)], {
    cwd: repo, stdio: ["ignore", sink, sink], windowsHide: true,
    env: {
      ...process.env, PYTHONPATH: "daemon", LOCALAPPDATA: profile, NANOMUCK_SETTINGS_DIR: join(profile, "settings"),
      PYTHONUNBUFFERED: "1", PYTHONIOENCODING: "utf-8", ...environment,
    },
  });
  closeSync(sink);
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60_000;
  for (;;) {
    try { if ((await fetch(`${url}/api/v1/health`)).ok) return { url, profile, log, child }; } catch { /* not listening yet */ }
    if (child.exitCode !== null) throw new Error(`The service for port ${port} stopped at start-up (exit code ${child.exitCode}).`);
    if (Date.now() > deadline) throw new Error(`The service for port ${port} did not answer within 60 s.`);
    await new Promise(wait => setTimeout(wait, 250));
  }
}

function stopDaemon(daemon: Daemon | undefined) {
  if (!daemon) return;
  try {
    // The venv launcher starts the real interpreter as a child: stop the whole tree.
    if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(daemon.child.pid), "/T", "/F"], { stdio: "ignore" });
    else daemon.child.kill("SIGTERM");
  } catch { /* already gone */ }
  try { rmSync(daemon.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* a log still open: it is in the temp folder */ }
}

/** Every file under `folder` (to a sane depth and size) that contains `needle`. */
function filesContaining(folder: string, needle: string, found: string[] = [], depth = 0): string[] {
  if (depth > 8) return found;
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) filesContaining(path, needle, found, depth + 1);
    else if (entry.isFile() && statSync(path).size < 32 * 1024 * 1024 && readFileSync(path).includes(needle)) found.push(path);
  }
  return found;
}

let service: Daemon | undefined;
const projectFolders: string[] = [];

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => { service = await startDaemon(PORT, { NANOMUCK_TOKEN: TOKEN }); });
test.afterAll(() => {
  stopDaemon(service);
  for (const folder of projectFolders) { try { rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* left in the temp folder */ } }
});

/** What the shell's initialization script does: the property exists before any script of the page runs. */
async function giveTheWindowTheToken(page: Page, token: string) {
  await page.addInitScript((value: string) => {
    Object.defineProperty(window, "__SB_TOKEN__", { value, writable: false, configurable: false, enumerable: false });
  }, token);
}

const createButton = (page: Page) => page.getByRole("button", { name: "Create project" });

async function createProject(page: Page, name: string) {
  await expect(createButton(page)).toBeEnabled({ timeout: 30_000 });
  await chooseExample(page, "counter");
  await page.getByLabel("Project name").fill(name);
  const folder = mkdtempSync(join(tmpdir(), "sb-token-project-"));
  projectFolders.push(folder);
  await page.locator(".path-input input").fill(folder);
  const created = page.waitForResponse(response => response.url().endsWith("/api/v1/projects") && response.request().method() === "POST");
  await createButton(page).click();
  const response = await created;
  expect(response.ok()).toBe(true); // 201: created, not refused
  await expect(page.getByTestId("project-switcher")).toContainText(name, { timeout: 30_000 });
  return { folder, root: (await response.json() as { root: string }).root };
}

// -------------------------------------------------------------------------------------------------------------

test("a service started with a token says only what it is to a caller without one, and refuses everything else", async ({ request }) => {
  const health = await request.get(`${BASE}/api/v1/health`);
  expect(health.status()).toBe(200);
  const open = await health.json() as Record<string, unknown>;
  expect(Object.keys(open).sort()).toEqual(["revision", "service", "tokenRequired", "version"]);
  expect(open.service).toBe("nanomuckd");
  expect(open.tokenRequired).toBe(true);
  expect(JSON.stringify(open)).not.toContain(TOKEN);

  for (const [method, path] of [["GET", "/api/v1/runtime/wsl"], ["GET", "/api/v1/projects/files?root=C:/"], ["POST", "/api/v1/projects"], ["PUT", "/api/v1/projects/file"], ["GET", "/openapi.json"]]) {
    const refused = await request.fetch(`${BASE}${path}`, { method });
    expect(refused.status(), `${method} ${path}`).toBe(401);
    const text = await refused.text();
    expect(text).toContain("access token");
    expect(text).not.toContain(TOKEN);
  }
  const wrong = await request.get(`${BASE}/api/v1/runtime/wsl`, { headers: { [HEADER]: WRONG } });
  expect(wrong.status()).toBe(401);
  const right = await request.get(`${BASE}/api/v1/runtime/wsl`, { headers: { [HEADER]: TOKEN } });
  expect(right.status()).toBe(200);
  const full = await (await request.get(`${BASE}/api/v1/health`, { headers: { [HEADER]: TOKEN } })).json() as Record<string, unknown>;
  expect(full.daemon).toBe("nanomuckd");
  expect(full.runtime).toBeTruthy();
});

test("a page that was not given the token cannot load data, and says what to do", async ({ page }) => {
  const answers: { path: string; status: number }[] = [];
  page.on("response", response => { if (response.url().startsWith(`${BASE}/api/`)) answers.push({ path: new URL(response.url()).pathname, status: response.status() }); });
  await page.goto(`${BASE}/`);

  // The page itself is the open-source build of the app and loads; what it needs from the service does not.
  const notice = page.getByRole("alert").filter({ hasText: "This window has no access token" });
  await expect(notice).toBeVisible({ timeout: 30_000 });
  await expect(notice).toContainText("Close NanoMuck, restart the computer and open it again");
  await expect(notice).toContainText("start the service without NANOMUCK_TOKEN");
  await expect(createButton(page)).toBeDisabled();
  await expect(page.locator('.statusbar .status-runtime[data-connection="connected"]')).toHaveCount(0);

  const status = await page.evaluate(async () => (await fetch("/api/v1/runtime/wsl")).status);
  expect(status).toBe(401);
  expect(await page.evaluate(() => "__SB_TOKEN__" in window)).toBe(false);
  expect(answers.filter(item => item.status === 200 && item.path !== "/api/v1/health")).toEqual([]);
  await page.screenshot({ path: "test-results/token-missing.png" });
});

test("a page given a token the service did not issue is told so", async ({ page }) => {
  await giveTheWindowTheToken(page, WRONG);
  await page.goto(`${BASE}/`);
  const notice = page.getByRole("alert").filter({ hasText: "refused this window's access token" });
  await expect(notice).toBeVisible({ timeout: 30_000 });
  await expect(notice).toContainText("close NanoMuck completely and open it again");
  await expect(createButton(page)).toBeDisabled();
  await expect(page.locator('.statusbar .status-runtime[data-connection="connected"]')).toHaveCount(0);
  expect(await page.content()).not.toContain(WRONG);
});

test("a page given the token the way the webview is works end to end: open a project, see the overview, reload", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  const requests: { url: string; method: string; token: string | undefined }[] = [];
  const sockets: string[] = [];
  page.on("request", request => {
    if (request.url().startsWith(`${BASE}/api/`)) requests.push({ url: request.url(), method: request.method(), token: request.headers()[HEADER] });
  });
  page.on("websocket", socket => sockets.push(socket.url()));
  const refused: string[] = [];
  page.on("response", response => { if (response.status() === 401) refused.push(response.url()); });

  await giveTheWindowTheToken(page, TOKEN);
  await page.goto(`${BASE}/`);
  // Connected means the events socket's handshake carried the token.
  await expect(page.locator('.statusbar .status-runtime[data-connection="connected"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".tn-notice")).toHaveCount(0);

  const { folder } = await createProject(page, "E2E Token");
  await page.reload();
  await expect(page.getByTestId("project-switcher")).toContainText("E2E Token", { timeout: 30_000 });
  const overview = page.locator('.dashboard[aria-label="Project overview"]');
  if (!(await overview.isVisible())) await runCommand(page, "Go to Project overview");
  await expect(overview).toBeVisible({ timeout: 30_000 });
  // The overview shows the project and its saved results, both read with the token. Findings have one owner since phase 3.2:
  // the Problems panel, which the overview links to.
  await expect(overview).toContainText("sky130_fd_sc_hd");
  await expect(overview).toContainText("Not run yet.");
  await overview.getByRole("button", { name: "Open Problems" }).click();
  await expect(page.getByRole("region", { name: "Problems and runs" })).toContainText("No known problems.");
  await expect(page.locator(".tn-notice")).toHaveCount(0);
  await page.screenshot({ path: "test-results/token-works.png" });

  // Every request to the service carried the token in a header and none in its address; the sockets carried it
  // in the query (a socket cannot send a header); nothing was refused.
  expect(requests.length).toBeGreaterThan(5);
  expect(requests.filter(item => item.token !== TOKEN).map(item => `${item.method} ${item.url}`)).toEqual([]);
  expect(requests.filter(item => item.url.includes(TOKEN) || item.url.includes("sbtoken"))).toEqual([]);
  expect(sockets.length).toBeGreaterThan(0);
  for (const socket of sockets) expect(socket, socket).toContain(`sbtoken=${TOKEN}`);
  expect(refused).toEqual([]);

  // The token lives in memory: not in the page's storage, its address or its markup.
  const leaks = await page.evaluate((token: string) => {
    const where: string[] = [];
    const has = (text: string | null | undefined) => !!text && text.includes(token);
    for (const [name, store] of [["localStorage", localStorage], ["sessionStorage", sessionStorage]] as const) {
      for (let index = 0; index < store.length; index += 1) {
        const key = store.key(index)!;
        if (has(key) || has(store.getItem(key))) where.push(`${name}:${key}`);
      }
    }
    if (has(document.cookie)) where.push("cookie");
    if (has(location.href)) where.push("location");
    if (has(document.documentElement.outerHTML)) where.push("markup");
    if (Object.keys(window).includes("__SB_TOKEN__")) where.push("enumerable window property");
    return where;
  }, TOKEN);
  expect(leaks).toEqual([]);

  // ... and not on disk: neither the service's log (which held the sockets' request lines) nor its profile nor the
  // project holds it, whole or in part.
  const log = readFileSync(service!.log, "utf-8");
  expect(log).toContain("sbtoken=[redacted]");
  for (const needle of [TOKEN, TOKEN.slice(0, 16)]) {
    expect(filesContaining(service!.profile, needle), `the service's profile holds ${needle.length} characters of the token`).toEqual([]);
    expect(filesContaining(folder, needle), `the project holds ${needle.length} characters of the token`).toEqual([]);
  }
});

test("an image the browser loads by itself carries the token in its address, loads, and is refused without it", async ({ page, request }) => {
  await giveTheWindowTheToken(page, TOKEN);
  await page.goto(`${BASE}/`);
  const { root } = await createProject(page, "E2E Token Image");
  // An <img> cannot send a header: its address carries the token (api.rawFileUrl). A 1x1 PNG added outside the IDE
  // appears when the window regains focus, and opens in the image viewer.
  writeFileSync(join(root, "pixel.png"), Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.getByText("pixel.png", { exact: true }).click();
  const image = page.locator(".image-view img");
  await expect(image).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(1);
  const source = (await image.getAttribute("src"))!;
  expect(source).toContain(`sbtoken=${TOKEN}`);
  expect(source.startsWith(`${BASE}/api/v1/projects/raw?`)).toBe(true);
  // The same address without the token is refused: it was the token that let the image load.
  const bare = source.replace(`&sbtoken=${TOKEN}`, "");
  expect(bare).not.toContain("sbtoken");
  expect((await request.get(bare)).status()).toBe(401);
  const served = await request.get(source);
  expect(served.status()).toBe(200);
  // ... and because the address holds the token, the browser is told not to keep the response under it.
  expect(served.headers()["cache-control"]).toBe("no-store");
});

test("a job run by a service that holds the token leaves no trace of it in its record, its log or its files (needs the EDA runtime)", async ({ request }) => {
  const headers = { [HEADER]: TOKEN };
  const health = await (await request.get(`${BASE}/api/v1/health`, { headers })).json() as { runtime?: { status?: string; detail?: string } };
  test.skip(health.runtime?.status !== "available", `no EDA runtime on this machine (${health.runtime?.detail ?? "none reported"})`);
  const parent = mkdtempSync(join(tmpdir(), "sb-token-job-"));
  projectFolders.push(parent);
  const created = await request.post(`${BASE}/api/v1/projects`, { headers, data: { parentPath: parent, name: "Token Job", template: "counter" } });
  expect(created.ok()).toBe(true);
  const project = await created.json() as { root: string; descriptorPath: string };
  const started = await request.post(`${BASE}/api/v1/simulations`, { headers, data: { descriptorPath: project.descriptorPath, engine: "verilator" } });
  expect(started.ok()).toBe(true);
  const { id } = await started.json() as { id: string };

  const deadline = Date.now() + 180_000;
  let job: { status: string; logs: string[]; commands: string[][] };
  for (;;) {
    job = await (await request.get(`${BASE}/api/v1/jobs/${id}`, { headers })).json();
    if (["succeeded", "failed", "cancelled"].includes(job.status)) break;
    if (Date.now() > deadline) throw new Error(`the simulation was still ${job.status} after 180 s`);
    await new Promise(wait => setTimeout(wait, 500));
  }
  expect(job.status, job.logs.slice(-5).join("\n")).toBe("succeeded");
  // What the service tells about the job (its commands and log), what it wrote for it, and what it wrote about itself.
  expect(JSON.stringify(job)).not.toContain(TOKEN);
  for (const needle of [TOKEN, TOKEN.slice(0, 16)]) {
    expect(filesContaining(project.root, needle), "the project and its job records").toEqual([]);
    expect(filesContaining(service!.profile, needle), "the service's profile and log").toEqual([]);
  }
  // The commands recorded for the job are what was run; the token is in the service's environment, not on any command line.
  expect(job.commands.flat().join(" ")).not.toContain(TOKEN);
});

test("a service started without a token is the shipped behaviour: no notice, no header, nothing refused", async ({ page, request, baseURL }) => {
  const health = await (await request.get("/api/v1/health")).json() as Record<string, unknown>;
  test.skip(health.tokenRequired === true, "the shared test service was started with a token");
  expect(health.daemon).toBe("nanomuckd");
  expect(health).not.toHaveProperty("tokenRequired");
  const headers: (string | undefined)[] = [];
  const refused: string[] = [];
  page.on("request", item => { if (item.url().startsWith(`${baseURL}/api/`)) headers.push(item.headers()[HEADER]); });
  page.on("response", item => { if (item.status() === 401) refused.push(item.url()); });
  await page.goto("/");
  await expect(createButton(page)).toBeEnabled({ timeout: 30_000 });
  await expect(page.locator(".tn-notice")).toHaveCount(0);
  expect(await page.evaluate(() => "__SB_TOKEN__" in window)).toBe(false);
  expect(await page.evaluate(async () => (await fetch("/api/v1/runtime/wsl")).status)).toBe(200);
  expect(headers.length).toBeGreaterThan(0);
  expect(headers.filter(item => item !== undefined)).toEqual([]);
  expect(refused).toEqual([]);
});
