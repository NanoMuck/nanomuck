// Smoke test of the NanoMuck window: what a person sees on the first screen, and the first-chip journey.
//
// It drives the REAL desktop window through the Chromium DevTools protocol (WebView2 opens a debugging port when the
// app is started with WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333), or, when no window can be
// used, a plain headless Chromium that loads the same UI from a service started from source on a spare port (the packed
// service has no web page). The evidence says
// which of the two it was ("target"), because they are not the same evidence: a browser tab is not the desktop shell.
// It drives the window of docs/UI_DESIGN_V2.md (top bar, command palette, status bar); builds before that need the
// script of their own revision.
//
//   node scripts/smoke-installed-gui.mjs --mode first-screen --cdp http://127.0.0.1:9333 --out <dir>
//   node scripts/smoke-installed-gui.mjs --mode journey --url http://127.0.0.1:8871 --user-data <dir> \
//        --project-parent C:/chips --project-name beta-counter --state <state.json> --out <dir>
//   node scripts/smoke-installed-gui.mjs --mode reopen --url http://127.0.0.1:8871 --user-data <same dir> --state <state.json> --out <dir>
//   node scripts/smoke-installed-gui.mjs --mode first-run --url http://127.0.0.1:8872 --verify --out <dir>
//
// Modes
//   first-screen  read-only: title, version, status bar, readiness banner and panel, Runtime setup, Updates, Diagnostics.
//                 Never clicks Verify, Repair, Install or Run.
//   journey       creates a Counter project, simulates it, runs RTL to GDS, opens the layout; saves --state for `reopen`.
//   reopen        a NEW window on the same web profile: the last project comes back, the saved run opens, same stages,
//                 same layout checksum, and no job was started (the job and run lists are compared with --state).
//   first-run     like first-screen on a profile with no setup record; with --verify it also clicks Verify (only ever do
//                 that on a throwaway profile: Verify writes runtime-setup.json).
//
// Exit code 0 when every check passed, 1 otherwise. The JSON is written even when a check fails.
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, "..", "app", "package.json"));
const { chromium, expect } = require("@playwright/test");

function parseArguments(argv) {
  const options = { mode: "first-screen", out: "smoke-gui-out", verify: false, expectVersion: "", expectBanner: "any", timeoutMinutes: 8 };
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    const next = () => argv[++index];
    if (flag === "--mode") options.mode = next();
    else if (flag === "--cdp") options.cdp = next();
    else if (flag === "--url") options.url = next().replace(/\/+$/, "");
    else if (flag === "--api") options.api = next().replace(/\/+$/, "");
    else if (flag === "--out") options.out = next();
    else if (flag === "--user-data") options.userData = next();
    else if (flag === "--project-parent") options.projectParent = next();
    else if (flag === "--project-name") options.projectName = next();
    else if (flag === "--state") options.state = next();
    else if (flag === "--expect-version") options.expectVersion = next();
    else if (flag === "--expect-banner") options.expectBanner = next(); // any | none | blocked
    else if (flag === "--timeout-minutes") options.timeoutMinutes = Number(next());
    else if (flag === "--verify") options.verify = true;
    else if (flag === "--pc-check") options.pcCheck = next();       // a folder for the Linux disk; reads facts only
    else if (flag === "--review-plan") options.reviewPlan = true;   // needs --pc-check; shows the plan, never installs
    else throw new Error(`Unknown option ${flag}`);
  }
  if (!options.cdp && !options.url) throw new Error("Give --cdp <endpoint of the window> or --url <service address>");
  if (!["first-screen", "journey", "reopen", "first-run"].includes(options.mode)) throw new Error(`Unknown mode ${options.mode}`);
  return options;
}

const options = parseArguments(process.argv.slice(2));
mkdirSync(options.out, { recursive: true });
const apiBase = options.api ?? options.url ?? "http://127.0.0.1:8765";
const result = {
  mode: options.mode,
  target: options.cdp ? { kind: "desktop window over the DevTools protocol", endpoint: options.cdp }
    : { kind: "headless Chromium loading the bundled UI from a service (NOT the desktop shell)", url: options.url },
  startedAt: new Date().toISOString(),
  checks: [], texts: {}, data: {}, consoleErrors: [], failedRequests: [],
};
const check = (id, what, ok, detail = "") => {
  result.checks.push({ id, what, result: ok ? "PASS" : "FAIL", detail: String(detail).slice(0, 1200) });
  console.log(`${ok ? "PASS" : "FAIL"}  ${id}  ${what}${detail ? `  [${String(detail).slice(0, 300)}]` : ""}`);
  return ok;
};
const note = (id, what, detail) => { result.checks.push({ id, what, result: "INFO", detail: String(detail).slice(0, 1200) }); console.log(`INFO  ${id}  ${what}  [${String(detail).slice(0, 300)}]`); };
const squash = text => text.replace(/\s+/g, " ").trim();
const shot = async (page, name) => { try { await page.screenshot({ path: join(options.out, name) }); } catch (error) { note("screenshot", name, String(error).split("\n")[0]); } };

let browser; let context; let page;
async function openWindow() {
  if (options.cdp) {
    browser = await chromium.connectOverCDP(options.cdp);
    context = browser.contexts()[0];
    page = context.pages().find(candidate => !candidate.url().startsWith("devtools:")) ?? await context.newPage();
  } else if (options.userData) {
    context = await chromium.launchPersistentContext(options.userData, { headless: true, viewport: { width: 1500, height: 1000 } });
    page = context.pages()[0] ?? await context.newPage();
  } else {
    browser = await chromium.launch({ headless: true });
    context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
    page = await context.newPage();
  }
  page.on("console", message => { if (message.type() === "error") result.consoleErrors.push(message.text()); });
  page.on("pageerror", error => result.consoleErrors.push(`pageerror: ${error.message}`));
  page.on("request", request => {
    if (!request.url().includes("/api/v1/readiness?")) return;
    const query = new URL(request.url()).searchParams;
    if (query.get("appVersion")) result.data.windowBuild = { version: query.get("appVersion"), revision: query.get("appRevision") ?? "" };
  });
  page.on("requestfailed", request => result.failedRequests.push(`${request.method()} ${request.url()} ${request.failure()?.errorText}`));
  page.on("response", response => { if (response.status() >= 400) result.failedRequests.push(`${response.status()} ${response.request().method()} ${response.url()}`); });
  if (!options.cdp) await page.goto(`${options.url}/`);
}
async function closeWindow() {
  try { if (options.cdp) await browser?.close(); else { await context?.close(); await browser?.close(); } } catch { /* already closed */ }
}
// A reused keep-alive connection that the service closes at the very moment it is used is answered with ECONNRESET: ask again.
// (Seen once on the final installer's service; the repeat of the same run needed no retry. Retries are recorded in the evidence.)
const get = async path => {
  let last;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const response = await context.request.get(`${apiBase}${path}`);
      if (!response.ok()) throw new Error(`GET ${path}: HTTP ${response.status()}`);
      return await response.json();
    } catch (error) {
      last = error;
      if (!/ECONNRESET|socket hang up/i.test(String(error))) throw error;
      (result.data.retriedConnectionResets ??= []).push(`${path} (attempt ${attempt + 1})`);
      await new Promise(done => setTimeout(done, 1000));
    }
  }
  throw last;
};
const sha256 = text => createHash("sha256").update(text).digest("hex");

// --- the window's controls (docs/UI_DESIGN_V2.md): top bar, command palette, status bar ----------------------------
/** The open project's name from the top bar's project switcher, or "" while none is open. */
async function openProjectName() {
  const name = page.locator('[data-testid="project-switcher"] .project-name').first();
  const text = squash(await name.innerText({ timeout: 1000 }).catch(() => ""));
  return text === "No project open" ? "" : text;
}
/** A command from the palette the top bar's search opens (the menus list the same commands), typed as "Group: title". */
async function command(title, group) {
  const palette = page.getByRole("dialog", { name: "Command palette" });
  for (let attempt = 0; ; attempt++) {
    try {
      if (await palette.isVisible()) await page.keyboard.press("Escape");
      await page.getByTestId("topbar-search").click({ timeout: 5000 });
      await palette.getByLabel("Command", { exact: true }).fill(`${group}: ${title}`);
      await palette.getByRole("option").filter({ hasText: title }).first().click({ timeout: 2000 });
      return;
    } catch (error) {
      // A project that has just loaded moves the focus, which can close the palette between two steps: try again.
      if (attempt >= 19) throw new Error(`Could not run "${group}: ${title}": ${String(error).split("\n")[0]}`);
      await page.waitForTimeout(500);
    }
  }
}
async function closeDialog(dialog) {
  const close = dialog.getByRole("button", { name: "Close dialog" });
  if (await close.count()) await close.first().click(); else await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached", timeout: 10_000 }).catch(() => undefined);
}
async function waitForStartScreenOrProject() {
  await page.getByTestId("topbar").waitFor({ state: "visible", timeout: 90_000 });
  const create = page.getByRole("button", { name: "Create project" });
  for (let attempt = 0; attempt < 180 && !(await create.isVisible()) && !(await openProjectName()); attempt++) await page.waitForTimeout(500);
  await page.waitForTimeout(2500); // the health and readiness requests answer, and the last project comes back
}

// --- first screen (read-only) -------------------------------------------------------------------------------------
async function firstScreen(prefix) {
  await waitForStartScreenOrProject();
  result.texts.title = await page.title();
  check(`${prefix}title`, "the window has a title", result.texts.title.length > 0, JSON.stringify(result.texts.title));
  result.texts.statusBar = squash(await page.locator(".status-daemon").first().innerText().catch(() => ""));
  check(`${prefix}statusbar`, "the status bar names the service, its version and revision", /nanomuckd\s+\d\S*/.test(result.texts.statusBar) && (!options.expectVersion || result.texts.statusBar.includes(options.expectVersion)), JSON.stringify(result.texts.statusBar));
  const mismatch = (await page.locator(".status-mismatch").allInnerTexts().catch(() => [])).join(" | ");
  check(`${prefix}nomismatch`, "no 'window and service are different builds' warning", mismatch === "", mismatch || "none");
  const loadingForever = await page.getByText(/connection refused|Cannot reach|could not connect/i).count();
  check(`${prefix}connected`, "no connection-refused text and no permanent loading screen", loadingForever === 0 && (await page.getByRole("button", { name: "Create project" }).count() > 0 || await openProjectName() !== ""), `matches=${loadingForever}`);

  const banner = page.getByRole("region", { name: "Setup", exact: true });
  result.texts.setupBanner = (await banner.count()) ? squash(await banner.first().innerText()) : null;
  const bannerOk = options.expectBanner === "none" ? result.texts.setupBanner === null
    : options.expectBanner === "blocked" ? /Blocked/.test(result.texts.setupBanner ?? "") : true;
  check(`${prefix}banner`, `the Setup banner is ${options.expectBanner === "none" ? "absent (nothing needs fixing)" : options.expectBanner === "blocked" ? "present and says what blocks" : "recorded as shown"}`, bannerOk, result.texts.setupBanner ?? "no banner");
  await shot(page, `${prefix}01-start-screen.png`);

  // Runtime setup dialog: reads what setup recorded; opening it records nothing.
  check(`${prefix}runtime-item`, "the status bar has the runtime item", await page.getByTestId("runtime-status").count() === 1, squash(await page.getByTestId("runtime-status").innerText().catch(() => "")));
  {
    await command("Runtime setup", "Tools");
    const dialog = page.getByRole("dialog", { name: "Runtime setup" });
    await dialog.waitFor({ state: "visible", timeout: 30_000 });
    await dialog.locator(".runtime-state strong").waitFor({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    result.texts.runtimeState = squash(await dialog.locator(".runtime-state").innerText());
    note(`${prefix}runtime`, "Runtime setup states what is recorded", result.texts.runtimeState);
    await shot(page, `${prefix}02-runtime-setup.png`);
    if (options.verify) {
      const verify = dialog.getByRole("button", { name: "Verify", exact: true });
      check(`${prefix}verify-offered`, "Verify is offered for a distribution that exists and has no record", await verify.count() === 1, result.texts.runtimeState);
      if (await verify.count()) {
        await verify.click();
        await dialog.locator(".runtime-state strong").filter({ hasText: /^ready$/i }).waitFor({ timeout: 180_000 }).catch(() => undefined);
        result.texts.runtimeStateAfterVerify = squash(await dialog.locator(".runtime-state").innerText());
        check(`${prefix}verify-passes`, "Verify passes and the record turns to ready", /\bready\b/i.test(result.texts.runtimeStateAfterVerify) && !/not verified/i.test(result.texts.runtimeStateAfterVerify), result.texts.runtimeStateAfterVerify);
        await shot(page, `${prefix}03-runtime-verified.png`);
      }
    } else {
      check(`${prefix}no-verify`, "Verify was not clicked (read-only run)", true);
    }
    await closeDialog(dialog);
  }

  // Setup readiness: a dialog on the start screen, the Setup and health panel in a project. Five parts, each with a state in words.
  await command("Setup readiness", "Tools");
  const panel = page.getByRole("dialog", { name: "Setup readiness" }).or(page.locator(".rd-panel")).first();
  await panel.waitFor({ state: "visible", timeout: 30_000 });
  await panel.locator(".rd-overall h3").waitFor({ timeout: 90_000 });
  await page.waitForTimeout(1000);
  result.texts.readinessOverall = squash(await panel.locator(".rd-overall").innerText());
  result.texts.readinessComponents = await panel.locator("[data-component]").evaluateAll(items => items.map(item => [item.getAttribute("data-component"), item.querySelector(".ui-chip")?.textContent?.trim(), (item.querySelector(".rd-summary")?.textContent ?? "").trim(), item.getAttribute("data-state")]));
  check(`${prefix}readiness`, "the readiness panel lists five parts with a state in words", result.texts.readinessComponents.length === 5 && result.texts.readinessComponents.every(([, words]) => Boolean(words)), JSON.stringify(result.texts.readinessComponents));
  for (let attempt = 0; attempt < 60 && !result.data.windowBuild; attempt++) await page.waitForTimeout(500);
  const build = result.data.windowBuild;
  check(`${prefix}version`, "the window reports the release version (in its own readiness request)", Boolean(build) && (!options.expectVersion || build.version === options.expectVersion), JSON.stringify(build ?? "no readiness request with a version was seen"));
  note(`${prefix}readiness-overall`, "the panel's overall line", result.texts.readinessOverall);
  await shot(page, `${prefix}04-readiness-panel.png`);

  // Optional, read-only: the PC check (facts only) and the plan Runtime setup would run. Install is never clicked.
  if (options.pcCheck) {
    await panel.getByLabel("Folder for the Linux disk").fill(options.pcCheck);
    await panel.getByRole("button", { name: "Check this PC" }).click();
    const checks = panel.getByRole("list", { name: "PC checks" });
    await checks.waitFor({ state: "visible", timeout: 90_000 });
    result.texts.pcChecks = squash(await checks.innerText());
    result.texts.pcCheckSummary = squash(await panel.locator(".rd-pre-summary").innerText().catch(() => ""));
    const labels = ["Windows version", "Windows Subsystem for Linux", "Virtualization", "Where the Linux disk goes", "Memory", "Network proxy"];
    // The free space has one line, or one for each drive that setup writes to.
    const space = /Free disk space|\(the Linux disk\)|and the Linux disk\)/;
    check(`${prefix}pc-check`, "the PC check reads its facts, each with a next step", labels.every(label => result.texts.pcChecks.includes(label)) && space.test(result.texts.pcChecks) && await checks.locator(".rd-next").count() >= 7, result.texts.pcChecks.slice(0, 700));
    note(`${prefix}pc-check-summary`, "the PC check's summary line", result.texts.pcCheckSummary);
    await shot(page, `${prefix}04b-pc-check.png`);
    if (options.reviewPlan) {
      await panel.getByRole("button", { name: "Continue to Runtime Setup with this folder" }).click();
      const setup = page.getByRole("dialog", { name: "Runtime setup" });
      await setup.waitFor({ state: "visible", timeout: 30_000 });
      result.texts.setupStateBeforePlan = squash(await setup.locator(".runtime-state").innerText());
      await setup.getByRole("button", { name: "Review plan" }).click();
      await setup.locator(".runtime-plan").waitFor({ state: "visible", timeout: 60_000 });
      result.texts.setupPlan = squash(await setup.locator(".runtime-plan").innerText());
      check(`${prefix}plan`, "Review plan shows the exact elevated commands before anything runs", /--location/.test(result.texts.setupPlan) || /wsl/i.test(result.texts.setupPlan), result.texts.setupPlan.slice(0, 600));
      check(`${prefix}install-not-clicked`, "Install runtime is offered and was not clicked", await setup.getByRole("button", { name: "Install runtime" }).count() === 1, result.texts.setupStateBeforePlan);
      await shot(page, `${prefix}04c-setup-plan.png`);
      await closeDialog(setup);
    }
  }
  const readinessDialog = page.getByRole("dialog", { name: "Setup readiness" });
  if (await readinessDialog.count()) await closeDialog(readinessDialog);

  // Diagnostics and repair: opens read-only. Nothing is run; the buttons it offers are only listed.
  await command("Diagnostics and repair", "Tools");
  const diagnostics = page.getByRole("dialog", { name: "Diagnostics and repair" }).or(page.getByRole("region", { name: "Diagnostics and repair" })).first();
  await diagnostics.waitFor({ state: "visible", timeout: 30_000 });
  await page.waitForTimeout(2500);
  result.texts.diagnostics = squash(await diagnostics.innerText()).slice(0, 1500);
  result.texts.diagnosticsButtons = await diagnostics.getByRole("button").evaluateAll(items => items.map(item => (item.getAttribute("aria-label") || item.textContent || "").trim()).filter(Boolean));
  check(`${prefix}diagnostics`, "the Diagnostics and repair tile opens and reads the plan without running a fix", result.texts.diagnostics.length > 0, result.texts.diagnostics.slice(0, 300));
  await shot(page, `${prefix}05-diagnostics.png`);
  const diagnosticsDialog = page.getByRole("dialog", { name: "Diagnostics and repair" });
  if (await diagnosticsDialog.count()) await closeDialog(diagnosticsDialog);   // in a project it is a panel and stays

  // Settings, Updates: says plainly what this build can do about updates.
  await command("IDE settings", "Tools");
  const settings = page.getByRole("dialog", { name: "IDE settings" });
  await settings.waitFor({ state: "visible", timeout: 30_000 });
  const updates = settings.locator("fieldset.upd");
  await updates.waitFor({ state: "visible", timeout: 30_000 });
  await page.waitForTimeout(1500);
  result.texts.updates = squash(await updates.innerText());
  const statusAfterSettings = squash(await page.locator("footer.statusbar").first().innerText().catch(() => ""));
  check(`${prefix}updates`, "Settings has an Updates section that says whether this build can look for updates", /Updates/.test(result.texts.updates) && /(cannot|can't|not configured|no update|placeholder|not the desktop|desktop app)/i.test(result.texts.updates), result.texts.updates.slice(0, 500));
  check(`${prefix}updates-status`, "no alarming error appears in the status bar", !/(error|failed|unreachable)/i.test(statusAfterSettings), statusAfterSettings);
  await shot(page, `${prefix}06-settings-updates.png`);
  await closeDialog(settings);

  // The service's own readiness, for comparison with what the window said.
  try {
    // The window sends its own version and revision with every readiness check: ask with the same ones.
    const version = encodeURIComponent(result.data.windowBuild?.version ?? "");
    const revision = encodeURIComponent(result.data.windowBuild?.revision ?? "");
    result.data.readiness = await get(`/api/v1/readiness?appVersion=${version}&appRevision=${revision}`);
    const same = result.texts.readinessComponents.map(([id, , , state]) => `${id}=${state}`).join(",").toLowerCase();
    const theirs = result.data.readiness.components.map(part => `${part.id}=${part.state}`).join(",").toLowerCase();
    check(`${prefix}readiness-matches`, "the panel says what the service's readiness says", same === theirs, `window ${same} | service ${theirs}`);
  } catch (error) { note(`${prefix}readiness-matches`, "service readiness could not be read for comparison", String(error)); }
}

// --- journey ------------------------------------------------------------------------------------------------------
/** "Run RTL to GDS" sits under "Run options" once the panel has a run to show. */
async function clickRunPipeline(panel) {
  const run = panel.getByRole("button", { name: "Run RTL to GDS" });
  await panel.getByRole("list", { name: "Pipeline stages" }).or(run).first().waitFor({ state: "visible", timeout: 30_000 });
  if (!(await run.isVisible())) await panel.getByText("Run options", { exact: true }).click();
  await run.click();
}
async function stagesOf(panel) {
  // runs in the page: it cannot call the helpers of this file
  return await panel.getByRole("list", { name: "Pipeline stages" }).getByRole("listitem")
    .evaluateAll(items => items.map(item => (item.querySelector(".pl-stage-toggle")?.textContent ?? item.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 160)));
}
async function layoutChecks(panel, prefix, expectName) {
  await panel.getByRole("button", { name: "View layout" }).click();
  const viewer = page.getByRole("region", { name: /Layout viewer: .*\.gds/ });
  await viewer.waitFor({ state: "visible", timeout: 60_000 });
  const layers = viewer.getByRole("list", { name: "Layer list" });
  // A narrow panel hides the layer list: maximize it, as a person would.
  await layers.waitFor({ state: "visible", timeout: 8000 }).catch(async () => {
    await page.getByRole("button", { name: "Maximize", exact: true }).first().click();
    await layers.waitFor({ state: "visible", timeout: 30_000 });
  });
  const canvas = viewer.locator("canvas.gds-canvas");
  const colours = async () => await canvas.evaluate(element => {
    const context2d = element.getContext("2d");
    if (!context2d) return 0;
    const data = context2d.getImageData(0, 0, element.width, element.height).data;
    const seen = new Set();
    for (let index = 0; index < data.length; index += 4) seen.add((data[index] << 16) | (data[index + 1] << 8) | data[index + 2]);
    return seen.size;
  });
  let drawn = 0;
  for (let attempt = 0; attempt < 40 && drawn <= 3; attempt++) { await page.waitForTimeout(500); drawn = await colours(); }
  check(`${prefix}layout-drawn`, "the real layout is drawn on the canvas", drawn > 3, `${drawn} distinct colours`);
  const names = await layers.locator(".gds-layer-name").allInnerTexts();
  result.data.layerNames = names.slice(0, 60);
  check(`${prefix}layer-names`, "the layer list carries the process's own layer names", names.length > 5 && names.some(name => /\.drawing$|met1|poly|nwell/i.test(name)), `${names.length} layers, e.g. ${names.slice(0, 6).join(", ")}`);
  const status = page.locator(".gds-status").first();
  const before = squash(await status.innerText());
  // The viewer's buttons sit in the strip of its panel, outside the viewer's own region.
  await page.getByRole("button", { name: "Zoom in", exact: true }).first().click();
  await page.waitForTimeout(1500);
  const after = squash(await status.innerText());
  const sizeBefore = await canvas.evaluate(element => [element.width, element.height]);
  check(`${prefix}zoom`, "zoom works (the view readout changes)", before !== after, `before: ${before.slice(0, 120)} | after: ${after.slice(0, 120)}`);
  result.data.viewerStatus = after;
  const shown = await viewer.getAttribute("aria-label");
  if (expectName) check(`${prefix}layout-file`, "the viewer opened the run's own layout file", Boolean(shown?.includes(expectName)), shown);
  await shot(page, `${prefix}layout-viewer.png`);
  return { drawn, layerCount: names.length, status: after, size: sizeBefore };
}

async function journey() {
  if (!options.projectParent || !options.projectName || !options.state) throw new Error("journey needs --project-parent, --project-name and --state");
  await waitForStartScreenOrProject();
  await page.setViewportSize({ width: 1500, height: 1000 });
  // 1. Create the Counter project from the start screen (the wizard's quick form).
  await page.getByRole("button", { name: "Create project" }).waitFor({ state: "visible", timeout: 60_000 });
  await page.getByLabel("Template").selectOption("counter");
  await page.getByLabel("Project name").fill(options.projectName);
  await page.locator(".path-input input").fill(options.projectParent);
  const created = page.waitForResponse(response => response.url().endsWith("/api/v1/projects") && response.request().method() === "POST", { timeout: 60_000 });
  await page.getByRole("button", { name: "Create project" }).click();
  const createdResponse = await created;
  check("journey-create", "the Counter project is created from the start screen", createdResponse.status() === 201, `HTTP ${createdResponse.status()}`);
  const project = await createdResponse.json();
  await expect(page.getByTestId("project-switcher")).toContainText(options.projectName, { timeout: 60_000 });
  result.data.project = { root: project.root, descriptorPath: project.descriptorPath };
  const jobsBefore = (await get("/api/v1/jobs")).map(job => job.id);
  await shot(page, "journey-01-project.png");

  // 2. Simulate and read the waveform.
  // Simulate is a tool of the editor's dock strip; older installed builds have it in the editor's tab row as button.simulate-button.
  const simulate = page.locator(".strip-tools button, button.simulate-button").filter({ hasText: /^\s*Simulate\s*$/ }).first();
  await simulate.waitFor({ state: "visible", timeout: 60_000 });
  for (let attempt = 0; attempt < 120 && await simulate.isDisabled(); attempt++) await page.waitForTimeout(500);
  check("journey-sim-ready", "Simulate is enabled (Verilator answered)", !(await simulate.isDisabled()), await simulate.getAttribute("title") ?? "");
  await simulate.click();
  const wave = page.getByRole("img", { name: /Simulation waveform, \d+ signals? over/ });
  await wave.waitFor({ state: "visible", timeout: 180_000 }).catch(() => undefined);
  const waveLabel = (await wave.count()) ? await wave.first().getAttribute("aria-label") : null;
  check("journey-sim-waveform", "the simulation finished and its waveform is shown", Boolean(waveLabel), waveLabel ?? "no waveform appeared");
  await shot(page, "journey-02-waveform.png");
  const simulations = (await get("/api/v1/jobs")).filter(job => job.kind === "simulation");
  result.data.simulation = simulations.map(job => ({ id: job.id, status: job.status, artifacts: (job.artifacts ?? []).map(item => item.name) }));
  check("journey-sim-job", "the simulation job succeeded and kept its waveform", simulations.some(job => job.status === "succeeded" && (job.artifacts ?? []).some(item => /\.vcd$/.test(item.name))), JSON.stringify(result.data.simulation));

  // 3. RTL to GDS from the pipeline tile.
  await command("RTL to GDS pipeline", "Implement");
  const panel = page.locator("section.pl-panel");
  await panel.waitFor({ state: "visible", timeout: 30_000 });
  await clickRunPipeline(panel);
  const started = Date.now();
  let record = null;
  for (;;) {
    await page.waitForTimeout(5000);
    const list = (await get(`/api/v1/pipelines?descriptorPath=${encodeURIComponent(project.descriptorPath)}`)).runs;
    const newest = list[0];
    if (newest && !["running", "queued"].includes(String(newest.status))) { result.data.runList = list; break; }
    if (Date.now() - started > options.timeoutMinutes * 60_000) break;
  }
  const seconds = Math.round((Date.now() - started) / 1000);
  const runs = result.data.runList ?? [];
  check("journey-pipeline-finished", "the RTL to GDS run reached an end state", runs.length > 0, `${seconds} s; runs: ${JSON.stringify(runs.map(run => [run.id, run.status]))}`);
  if (!runs.length) return;
  const run = runs[0];
  record = await get(`/api/v1/pipelines/${run.id}?descriptorPath=${encodeURIComponent(project.descriptorPath)}`);
  await panel.getByRole("button", { name: "Refresh the run record" }).click().catch(() => undefined);
  await page.waitForTimeout(2500);
  const stages = await stagesOf(panel);
  result.data.stages = stages;
  check("journey-eleven-stages", "the record lists eleven stages", stages.length === 11, stages.join(" | "));
  const stageStates = record.stages.map(stage => [stage.id, stage.state]);
  result.data.stageStates = stageStates;
  // "Ran" is not "passed": a stage can finish and still ask for the person's review (here: no SDC, clock-domain notes).
  const notRan = stageStates.filter(([, state]) => !["passed", "review"].includes(state));
  check("journey-stages-ran", "all eleven stages ran (none failed, was skipped or was not run)", stageStates.length === 11 && notRan.length === 0, JSON.stringify(stageStates));
  note("journey-stages-review", "stages that ran and ask for the person's review", JSON.stringify(stageStates.filter(([, state]) => state === "review")));
  const outcomes = record.outcomes ?? {};
  result.data.outcomes = outcomes;
  const articles = {};
  for (const name of ["Build checks", "Target precheck", "External fabrication acceptance"]) articles[name] = squash(await panel.getByRole("article", { name }).innerText().catch(() => ""));
  result.data.outcomeArticles = articles;
  check("journey-three-outcomes", "build checks, target precheck and external acceptance are three separate answers", Object.values(articles).every(text => text.length > 0), JSON.stringify(articles).slice(0, 600));
  check("journey-external-not-established", "external acceptance says it is not established", /not established/i.test(articles["External fabrication acceptance"]), articles["External fabrication acceptance"].slice(0, 200));
  result.data.tools = record.tools ?? null;
  const toolText = squash(await panel.innerText());
  check("journey-tool-versions", "tool and process-kit versions are shown", /Yosys/.test(toolText) && /(sky130A|open_pdks)/.test(toolText) && /LibreLane/.test(toolText), toolText.match(/(Yosys[^|]{0,40}|LibreLane[^|]{0,30}|sky130A[^|]{0,40})/g)?.slice(0, 5).join(" ; ") ?? "");
  const headline = squash(await panel.locator(".pl-summary").first().innerText().catch(() => ""));
  result.data.headline = headline;
  note("journey-headline", "the run summary the person reads", headline.slice(0, 400));
  await shot(page, "journey-03-pipeline.png");

  // 4. The real layout.
  const gds = record.gds ?? null;
  result.data.gds = gds;
  check("journey-gds-recorded", "the record names the run's own GDS with a checksum", Boolean(gds && gds.path && gds.sha256), JSON.stringify(gds));
  const layout = await layoutChecks(panel, "journey-", gds?.path?.split("/").at(-1) ?? null);
  result.data.layout = layout;

  const jobsAfter = (await get("/api/v1/jobs")).map(job => job.id);
  const state = {
    savedAt: new Date().toISOString(), projectName: options.projectName, project: result.data.project, runId: run.id, runKind: run.kind ?? record.source,
    status: record.status ?? run.status, stages: stageStates, outcomes, gds, jobsBefore, jobsAfter, runIds: runs.map(item => item.id),
    pipelineSeconds: seconds, articles,
  };
  writeFileSync(options.state, JSON.stringify(state, null, 2));
  note("journey-state", "state saved for the reopen phase", options.state);
}

async function reopen() {
  if (!options.state || !existsSync(options.state)) throw new Error("reopen needs --state from a journey run");
  const saved = JSON.parse(readFileSync(options.state, "utf8"));
  await expect(page.getByTestId("project-switcher")).toContainText(saved.projectName, { timeout: 90_000 }).catch(() => undefined);
  const title = await openProjectName();
  check("reopen-project", "the last project comes back by itself in a new window", title.includes(saved.projectName), title);
  await shot(page, "reopen-01-project.png");
  const jobs = (await get("/api/v1/jobs")).map(job => job.id);
  const runListBefore = (await get(`/api/v1/pipelines?descriptorPath=${encodeURIComponent(saved.project.descriptorPath)}`)).runs.map(run => run.id);
  check("reopen-same-runs", "the saved runs are listed, no more and no fewer", JSON.stringify(runListBefore) === JSON.stringify(saved.runIds), `now ${JSON.stringify(runListBefore)} | saved ${JSON.stringify(saved.runIds)}`);
  await command("RTL to GDS pipeline", "Implement");
  const panel = page.locator("section.pl-panel");
  await panel.waitFor({ state: "visible", timeout: 30_000 });
  await panel.getByRole("list", { name: "Pipeline stages" }).waitFor({ state: "visible", timeout: 60_000 });
  const stages = await stagesOf(panel);
  check("reopen-eleven-stages", "the saved run shows the same eleven stages", stages.length === 11, stages.join(" | "));
  const record = await get(`/api/v1/pipelines/${saved.runId}?descriptorPath=${encodeURIComponent(saved.project.descriptorPath)}`);
  const sameStages = JSON.stringify(record.stages.map(stage => [stage.id, stage.state])) === JSON.stringify(saved.stages);
  check("reopen-same-stages", "the stage states equal the ones saved before the restart", sameStages, JSON.stringify(record.stages.map(stage => [stage.id, stage.state])));
  check("reopen-same-outcomes", "the three outcomes equal the ones saved before the restart", JSON.stringify(record.outcomes) === JSON.stringify(saved.outcomes), JSON.stringify(record.outcomes));
  check("reopen-same-gds", "the layout checksum is the same", Boolean(record.gds?.sha256) && record.gds.sha256 === saved.gds?.sha256, `${record.gds?.sha256 ?? "none"} | saved ${saved.gds?.sha256}`);
  const layout = await layoutChecks(panel, "reopen-", saved.gds?.path?.split("/").at(-1) ?? null);
  result.data.layout = layout;
  const jobsLater = (await get("/api/v1/jobs")).map(job => job.id);
  const runListAfter = (await get(`/api/v1/pipelines?descriptorPath=${encodeURIComponent(saved.project.descriptorPath)}`)).runs.map(run => run.id);
  const newJobs = jobsLater.filter(id => !saved.jobsAfter.includes(id) && !jobs.includes(id));
  check("reopen-no-new-job", "inspecting the saved run started no job", newJobs.length === 0 && jobsLater.length === jobs.length && JSON.stringify(runListAfter) === JSON.stringify(saved.runIds), `jobs ${jobs.length} -> ${jobsLater.length}; new ids ${JSON.stringify(newJobs)}; runs ${JSON.stringify(runListAfter)}`);
  result.data.jobsAtReopen = jobs;
  result.data.jobsAfterInspecting = jobsLater;
  await shot(page, "reopen-02-pipeline.png");
}

// --- main ---------------------------------------------------------------------------------------------------------
let failure = null;
try {
  await openWindow();
  if (options.mode === "first-screen") await firstScreen("fs-");
  else if (options.mode === "first-run") await firstScreen("fr-");
  else if (options.mode === "journey") await journey();
  else if (options.mode === "reopen") await reopen();
} catch (error) {
  failure = error;
  check("ran-to-the-end", "the script ran to its end", false, String(error?.stack ?? error).split("\n").slice(0, 4).join(" / "));
  if (page) await shot(page, "failure.png");
} finally {
  result.finishedAt = new Date().toISOString();
  const noisy = result.consoleErrors.filter(text => !/net::ERR_ABORTED/.test(text));
  check("console", "no console errors in this run", noisy.length === 0, noisy.slice(0, 4).join(" | ") || "none");
  const bad = result.failedRequests.filter(text => !/ERR_ABORTED/.test(text));
  check("requests", "no failed or error responses in this run", bad.length === 0, bad.slice(0, 6).join(" | ") || "none");
  result.summary = { pass: result.checks.filter(item => item.result === "PASS").length, fail: result.checks.filter(item => item.result === "FAIL").length, info: result.checks.filter(item => item.result === "INFO").length };
  writeFileSync(join(options.out, `smoke-gui-${options.mode}.json`), JSON.stringify(result, null, 2));
  await closeWindow();
}
console.log(`SUMMARY ${options.mode}: ${result.summary.pass} passed, ${result.summary.fail} failed, ${result.summary.info} noted`);
process.exit(result.summary.fail > 0 || failure ? 1 : 0);
