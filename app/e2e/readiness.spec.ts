import { chooseExample } from "./start-card";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { knownRuntime, runCommand } from "./support";

// INS-1, setup readiness in the real UI against real daemons. Two services are started here, each
// with a fresh profile (its own LOCALAPPDATA, so no setup record and no settings):
//
//   * one whose Linux distribution does not exist (NANOMUCK_WSL_DISTRO names a distribution that
//     was never installed): the machine without a runtime. The Setup banner has to name the next
//     action and nothing may say "Ready to build";
//   * one on this PC's managed runtime, when it has one: a distribution that exists with no setup
//     record is "Installed, not verified" until Verify passes, and only then is the record "ready".
//
// Nothing is installed: the tests plan, never start, a setup run. The build under test is app/dist
// (run `npx vite build` first): the Setup banner compares the window's build with the service's, so
// a stale build shows "Needs attention: NanoMuck app", which is the truth.

const repo = resolve(process.cwd(), "..");
const python = resolve(repo, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
const BLOCKED_PORT = 8797 + Number(process.env.SB_E2E_PORT_OFFSET ?? 0);
const REAL_PORT = 8798 + Number(process.env.SB_E2E_PORT_OFFSET ?? 0);

interface Daemon { url: string; profile: string; child: ChildProcess }

async function portIsFree(port: number): Promise<boolean> {
  return await new Promise<boolean>(done => {
    const probe = createConnection({ port, host: "127.0.0.1" });
    probe.once("connect", () => { probe.destroy(); done(false); });
    probe.once("error", () => done(true));
  });
}

async function startDaemon(port: number, environment: Record<string, string>): Promise<Daemon> {
  if (!(await portIsFree(port))) throw new Error(`Port ${port} is in use; the readiness tests need it for a service of their own.`);
  const profile = mkdtempSync(join(tmpdir(), "sb-ready-"));
  const child = spawn(python, ["-m", "nanomuckd", "--port", String(port)], {
    cwd: repo, stdio: "ignore", windowsHide: true,
    env: { ...process.env, PYTHONPATH: "daemon", LOCALAPPDATA: profile, NANOMUCK_SETTINGS_DIR: join(profile, "settings"), ...environment },
  });
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60_000;
  for (;;) {
    try { if ((await fetch(`${url}/api/v1/health`)).ok) return { url, profile, child }; } catch { /* not listening yet */ }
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

let blocked: Daemon | undefined;
let real: Daemon | undefined;
let realRuntime = false;
const projectFolders: string[] = [];

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  if (process.platform === "win32") blocked = await startDaemon(BLOCKED_PORT, { NANOMUCK_WSL_DISTRO: "NanoMuck-e2e-not-installed" });
  real = await startDaemon(REAL_PORT, {});
  const { url } = real;
  realRuntime = (await knownRuntime(async () => (await fetch(`${url}/api/v1/health`)).json()))?.status === "available";
});
test.afterAll(() => {
  stopDaemon(blocked);
  stopDaemon(real);
  for (const folder of projectFolders) { try { rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* left in the temp folder */ } }
});

const READY_SENTENCE = { exact: true } as const;
const neverReady = (page: Page) => expect(page.getByText("Ready to build", READY_SENTENCE)).toHaveCount(0);
const setupBanner = (page: Page) => page.getByRole("region", { name: "Setup", exact: true });

/** Every visible text of the readiness banner and panel whose contrast with its own background is under `minimum`:1 (WCAG AA is 4.5). Runs in the page. */
function textUnderContrast(minimum: number): string[] {
  type Colour = { r: number; g: number; b: number; a: number };
  const parse = (value: string): Colour => {
    const found = value.match(/rgba?\(([^)]+)\)/);
    if (!found) return { r: 255, g: 255, b: 255, a: 1 };
    const part = found[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return { r: part[0], g: part[1], b: part[2], a: part.length > 3 ? part[3] : 1 };
  };
  const over = (top: Colour, bottom: Colour): Colour => ({ r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a), b: top.b * top.a + bottom.b * (1 - top.a), a: 1 });
  const background = (element: Element): Colour => {
    const layers: Colour[] = [];
    for (let node: Element | null = element; node; node = node.parentElement) {
      const layer = parse(getComputedStyle(node).backgroundColor);
      if (layer.a > 0) layers.push(layer);
      if (layer.a >= 1) break;
    }
    return layers.reduceRight((below, layer) => over(layer, below), { r: 255, g: 255, b: 255, a: 1 });
  };
  const luminance = (colour: Colour) => {
    const channel = (value: number) => { const unit = value / 255; return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * channel(colour.r) + 0.7152 * channel(colour.g) + 0.0722 * channel(colour.b);
  };
  const failures = new Set<string>();
  for (const element of document.querySelectorAll(".rd-panel *, .rd-banner, .rd-banner *")) {
    if (![...element.childNodes].some(node => node.nodeType === 3 && node.textContent?.trim()) || element.closest("[hidden]")) continue;
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden") continue;
    const behind = background(element);
    let text = parse(style.color);
    if (text.a < 1) text = over(text, behind);
    const [light, dark] = [luminance(text), luminance(behind)].sort((a, b) => b - a);
    const ratio = (light + 0.05) / (dark + 0.05);
    if (ratio < minimum) failures.add(`"${element.textContent?.trim().slice(0, 40)}" (${String(element.className)}) ${ratio.toFixed(2)}:1`);
  }
  return [...failures];
}

async function createProject(page: Page, base: string, name: string) {
  await page.goto(`${base}/`);
  await expect(page.getByRole("button", { name: "Create project" })).toBeEnabled({ timeout: 30_000 });
  await chooseExample(page, "counter");
  await page.getByLabel("Project name").fill(name);
  const folder = mkdtempSync(join(tmpdir(), "sb-ready-project-"));
  projectFolders.push(folder);
  await page.locator(".path-input input").fill(folder);
  const created = page.waitForResponse(response => response.url().endsWith("/api/v1/projects") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Create project" }).click();
  await created;
  await expect(page.getByTestId("project-switcher")).toContainText(name, { timeout: 30_000 });
}

test("a fresh profile on a PC without the Linux runtime shows the Setup banner and its next action, and never says ready", async ({ page }) => {
  test.skip(!blocked, "The managed WSL runtime is a Windows concept; this PC cannot be made to lack it elsewhere");
  const base = blocked!.url;
  await page.setViewportSize({ width: 1300, height: 900 });
  await page.goto(`${base}/`);

  // First thing a new user sees: what blocks a build and the one thing to do about it.
  const banner = setupBanner(page);
  await expect(banner).toBeVisible({ timeout: 30_000 });
  await expect(banner).toContainText("Blocked: Linux runtime (WSL2)");
  await expect(banner).toContainText(/not installed/);
  await expect(banner.getByRole("button", { name: "Set up the runtime" })).toBeVisible();
  await neverReady(page);

  // The service says the same in its own words.
  const answer = await (await page.request.get(`${base}/api/v1/readiness`)).json() as { overall: string; ready: boolean; components: { id: string; state: string }[] };
  expect(answer.overall).toBe("blocked");
  expect(answer.ready).toBe(false);
  expect(Object.fromEntries(answer.components.map(part => [part.id, part.state]))).toMatchObject({ runtime: "blocked", tools: "blocked", pdk: "blocked" });

  // Details opens at what is wrong, not at the folder field below it.
  const dialog = page.getByRole("dialog", { name: "Setup readiness" });
  for (const [width, height] of [[1440, 900], [1100, 720]] as const) {
    await page.setViewportSize({ width, height });
    await banner.getByRole("button", { name: "Details" }).click();
    await expect(dialog.getByText("Check this PC before installing")).toBeAttached();
    await page.waitForTimeout(400); // whatever moves the dialog has done so by now
    await expect(dialog.locator(".rd-overall h3")).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByLabel("Folder for the Linux disk")).not.toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  }
  await page.setViewportSize({ width: 1300, height: 900 });

  // Details: five parts, each with a state in words.
  await banner.getByRole("button", { name: "Details" }).click();
  await expect(dialog).toBeVisible();
  const parts = dialog.getByRole("list", { name: "Setup components" }).getByRole("listitem");
  await expect(parts).toHaveCount(5);
  await expect.poll(() => parts.evaluateAll(items => items.map(item => [item.getAttribute("data-component"), item.querySelector(".ui-chip")?.textContent]))).toEqual([
    ["app", "Ready"], ["daemon", "Ready"], ["runtime", "Blocked"], ["tools", "Blocked"], ["pdk", "Blocked"],
  ]);
  await expect(dialog.locator(".rd-overall h3")).toHaveText("Blocked: Linux runtime (WSL2)");
  await neverReady(page);

  // Evidence behind the runtime part, and what the part means, without leaving the panel.
  const runtime = dialog.locator('[data-component="runtime"]');
  await runtime.getByRole("button", { name: /^Details/ }).click();
  await expect(runtime.locator(".rd-evidence")).toContainText("NanoMuck-e2e-not-installed");
  await expect(runtime.locator(".rd-evidence")).toContainText("Setup record");
  await runtime.getByRole("button", { name: "What this means" }).click();
  await expect(runtime.getByRole("region", { name: "About Linux runtime (WSL2)" })).toContainText("private Ubuntu");

  // The PC check reads facts only, for the folder the person chose, and each line has a next step.
  const folder = join(blocked!.profile, "wsl");
  await dialog.getByLabel("Folder for the Linux disk").fill(folder);
  await dialog.getByRole("button", { name: "Check this PC" }).click();
  const checks = dialog.getByRole("list", { name: "PC checks" });
  await expect(checks).toBeVisible({ timeout: 30_000 });
  for (const label of ["Windows version", "Windows Subsystem for Linux", "Virtualization", "Where the Linux disk goes", "Memory", "Network proxy"]) {
    await expect(checks).toContainText(label);
  }
  await expect(checks).toContainText(/Free disk space|the Linux disk\)/);                    // one line, or one for each drive that setup writes to
  expect(await checks.locator(".rd-next").count()).toBeGreaterThanOrEqual(7);
  // Needs 22 GB free on the drive of the test profile when it is the one of Windows, 25 GB without WSL.
  await expect(dialog.locator(".rd-pre-summary")).not.toContainText("Fix before installing");

  // Carry that folder into Runtime Setup. The dialog has to be on top and usable, and it must not
  // have started anything.
  await dialog.getByRole("button", { name: "Continue to Runtime Setup with this folder" }).click();
  const setup = page.getByRole("dialog", { name: "Runtime setup" });
  await expect(setup).toBeVisible();
  await expect(setup.getByLabel("WSL storage location")).toHaveValue(folder);
  await expect(setup.locator(".runtime-state strong")).toHaveText("not started");
  await expect(setup.getByRole("button", { name: "Verify", exact: true })).toHaveCount(0);   // nothing is installed to verify
  await setup.getByRole("button", { name: "Review plan" }).click();
  await expect(setup.locator(".runtime-plan")).toContainText("--location");
  await expect(setup.locator(".runtime-plan summary")).toBeInViewport();
  await expect(setup.getByRole("button", { name: "Install runtime" })).toBeEnabled();         // never clicked here
  await neverReady(page);

  // Back in the panel after closing it: looked at again, still not ready.
  const again = page.waitForResponse(response => response.url().includes("/api/v1/readiness") && response.status() === 200);
  await setup.getByRole("button", { name: "Close dialog" }).click();
  await again;
  await expect(setup).toHaveCount(0);
  await expect(dialog.locator(".rd-overall h3")).toHaveText("Blocked: Linux runtime (WSL2)");
  await neverReady(page);
  await page.screenshot({ path: "test-results/readiness-blocked.png" });

  // Nothing was installed and no setup record was written on the way.
  expect(existsSync(join(blocked!.profile, "NanoMuck", "runtime-setup.json"))).toBe(false);
});

test("in a project, setup is one status bar item that opens Setup and health; the Overview carries no copy", async ({ page }) => {
  test.skip(!blocked, "The managed WSL runtime is a Windows concept");
  const base = blocked!.url;
  await page.setViewportSize({ width: 1500, height: 1000 });
  await createProject(page, base, "E2E Readiness");
  await runCommand(page, "Go to Project overview");
  await expect(page.locator('[data-workspace-panel="overview"]')).toBeVisible();
  await expect(page.getByRole("region", { name: "Setup", exact: true })).toHaveCount(0);
  await neverReady(page);
  await expect(page.getByTestId("runtime-status")).toHaveAttribute("title", /Opens Setup and health\.$/);
  await page.getByTestId("runtime-status").click();
  const panel = page.locator("section.rd-panel");
  await expect(panel).toBeVisible();
  const views = page.getByRole("group", { name: "Setup and health view" });
  await expect(views.getByRole("button", { name: "Setup", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(panel.locator(".rd-overall h3")).toHaveText("Blocked: Linux runtime (WSL2)", { timeout: 30_000 });
  await expect(panel.locator('[data-component="pdk"] .ui-chip')).toHaveText("Blocked");
  // The one next action opens Runtime Setup; nothing starts by itself.
  await panel.getByRole("button", { name: "Set up the runtime" }).first().click();
  const setup = page.getByRole("dialog", { name: "Runtime setup" });
  await expect(setup).toBeVisible();
  await setup.getByRole("button", { name: "Close dialog" }).click();
  await views.getByRole("button", { name: "Health", exact: true }).click();
  await expect(page.locator("section.dg-panel")).toBeVisible();
  await expect(panel).toHaveCount(0);
  await neverReady(page);
  await views.getByRole("button", { name: "Setup", exact: true }).click();
  await page.screenshot({ path: "test-results/readiness-dashboard.png" });
  expect(existsSync(join(blocked!.profile, "NanoMuck", "runtime-setup.json"))).toBe(false);
});

test("without a project the status bar says that its runtime item opens Runtime setup", async ({ page }) => {
  test.skip(!blocked, "The managed WSL runtime is a Windows concept");
  await page.goto(`${blocked!.url}/`);
  const item = page.getByTestId("runtime-status");
  await expect(item).toHaveAttribute("title", /Opens Runtime setup\.$/, { timeout: 30_000 });
  await item.click();
  await expect(page.getByRole("dialog", { name: "Runtime setup" })).toBeVisible();
});

test("the banner and the panel are readable in every theme and can be used from the keyboard alone", async ({ page }) => {
  test.skip(!blocked, "The managed WSL runtime is a Windows concept");
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto(`${blocked!.url}/`);
  await expect(setupBanner(page)).toBeVisible({ timeout: 30_000 });

  // Keyboard only: reach Details, open the panel, move through it, close it with Escape.
  await setupBanner(page).getByRole("button", { name: "Details" }).focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Setup readiness" });
  await expect(dialog).toBeVisible();
  const reached: string[] = [];
  for (let step = 0; step < 8; step++) {
    await page.keyboard.press("Tab");
    reached.push(await page.evaluate(() => {
      const element = document.activeElement as HTMLElement;
      const ring = getComputedStyle(element);
      return `${element.closest('[role="dialog"]') ? "in" : "OUT"}:${(element.getAttribute("aria-label") ?? element.textContent ?? "").trim()}:${ring.outlineStyle !== "none" && parseFloat(ring.outlineWidth) > 0 ? "ring" : "NO-RING"}`;
    }));
  }
  expect(reached.every(item => item.startsWith("in:") && item.endsWith(":ring")), reached.join(" | ")).toBe(true);
  expect(reached.some(item => item.includes("Set up the runtime"))).toBe(true);
  expect(reached.some(item => item.includes("Details"))).toBe(true);

  // Open every disclosure so all of the panel's text is on screen, then measure it in each theme.
  for (const toggle of await dialog.locator(".rd-toggle").all()) await toggle.click();
  await dialog.getByRole("button", { name: "What this means" }).first().click();
  for (const theme of ["dark", "light", "contrast"]) {
    await page.evaluate(name => { document.documentElement.dataset.theme = name; }, theme);
    expect(await page.evaluate(textUnderContrast, 4.5), `text under 4.5:1 in the ${theme} theme`).toEqual([]);
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
  await page.screenshot({ path: "test-results/readiness-light.png" });

  // Escape closes the dialog and the banner is still there to open it again.
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(setupBanner(page)).toBeVisible();
  await neverReady(page);

  // The panel itself fits a phone-width window with nothing scrolling sideways. (The start screen
  // around the banner is not laid out for that width; keyboard activation does not need the pointer.)
  await page.setViewportSize({ width: 375, height: 812 });
  await setupBanner(page).getByRole("button", { name: "Details" }).focus();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  const fit = await page.evaluate(() => {
    const panel = document.querySelector(".rd-panel") as HTMLElement;
    const card = document.querySelector(".ui-modal")!.getBoundingClientRect();
    return { sideways: panel.scrollWidth - panel.clientWidth, left: card.left, right: card.right, width: window.innerWidth };
  });
  expect(fit.sideways).toBeLessThanOrEqual(0);
  expect(fit.left).toBeGreaterThanOrEqual(0);
  expect(fit.right).toBeLessThanOrEqual(fit.width);
});

test("a distribution that exists is not called verified until Verify passes, and only then is it recorded as ready", async ({ page }) => {
  test.skip(!realRuntime, "needs this PC's managed WSL runtime (it is only read: each tool is asked for its version)");
  test.setTimeout(180_000);
  const base = real!.url;
  const record = join(real!.profile, "NanoMuck", "runtime-setup.json");
  expect(existsSync(record)).toBe(false);                    // a fresh profile: nothing was ever recorded

  await page.setViewportSize({ width: 1300, height: 900 });
  const first = page.waitForResponse(response => response.url().includes("/api/v1/readiness") && response.status() === 200, { timeout: 120_000 });
  await page.goto(`${base}/`);
  const readiness = await (await first).json() as { overall: string; components: { id: string; state: string; evidence: { label: string; value: string }[] }[] };
  // The tools answer now, so the parts are ready; the missing record is shown as what it is.
  expect(readiness.components.map(part => part.state)).toEqual(["ready", "ready", "ready", "ready", "ready"]);
  const recorded = readiness.components.find(part => part.id === "runtime")!.evidence.find(row => row.label === "Setup record")!.value;
  expect(recorded).toMatch(/^not started \(no completed setup run or verification is recorded\)$/);
  await expect(setupBanner(page)).toHaveCount(0);            // nothing to fix, so no banner

  // Runtime Setup reads what setup recorded: nothing, for a distribution nobody verified.
  await page.keyboard.press("Control+Shift+P");
  await page.getByRole("dialog", { name: "Command palette" }).getByLabel("Command", { exact: true }).fill("Runtime setup");
  await page.getByRole("option").filter({ hasText: "Runtime setup" }).first().click();
  const setup = page.getByRole("dialog", { name: "Runtime setup" });
  await expect(setup.locator(".runtime-state strong")).toHaveText("Installed, not verified", { timeout: 30_000 });
  await expect(setup.locator(".runtime-state p")).toContainText("tools have not been verified");
  const verify = setup.getByRole("button", { name: "Verify", exact: true });
  await expect(verify).toBeVisible();
  expect(existsSync(record)).toBe(false);                    // looking is not recording

  // Verify asks every tool for its version; when all answer, and only then, the record says ready.
  await verify.click();
  await expect(setup.locator(".runtime-state strong")).toHaveText("ready", { timeout: 120_000 });
  await expect(setup.getByRole("button", { name: "Verify", exact: true })).toHaveCount(0);
  const saved = JSON.parse(readFileSync(record, "utf8").replace(/^﻿/, "")) as { status: string; detail: string };
  expect(saved.status).toBe("ready");
  expect(saved.detail).toMatch(/^Verified \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC: all 10 tools answered\.$/);
  await page.screenshot({ path: "test-results/readiness-verified.png" });

  // With everything checked, the panel is the one place that says Ready to build.
  await setup.getByRole("button", { name: "Close dialog" }).click();
  await runCommand(page, "Setup readiness", "Tools");
  const dialog = page.getByRole("dialog", { name: "Setup readiness" });
  await expect(dialog.locator(".rd-overall h3")).toHaveText("Ready to build", { timeout: 60_000 });
  expect(await dialog.locator("[data-component] .ui-chip").allTextContents()).toEqual(["Ready", "Ready", "Ready", "Ready", "Ready"]);
  await dialog.locator('[data-component="tools"]').getByRole("button", { name: /^Details/ }).click();
  await expect(dialog.locator('[data-component="tools"] .rd-evidence')).toContainText("Yosys");
  await page.screenshot({ path: "test-results/readiness-ready.png" });
});
