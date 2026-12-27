// The demo sequence of the beta, in the desktop window of a packaged build or on a service from source: Counter, a failed run, Open evidence on the timing finding, a restart,
// the same again from the saved run, then the successful build and its GDSII.
//
//   node scripts/smoke-installed-evidence.mjs --daemon-exe <nanomuckd.exe> --profile <folder> --project-parent <folder> --out <folder>
//        [--port 8872] [--project-name beta-demo-counter] [--expect-version 0.6.0-beta.1] [--expect-revision <revision>]
//        [--existing <project file>]   inspect a project that already has a failed run and a successful one (no builds; the service is
//                                         stopped and started once to check that the same answer comes back)
//        [--daemon-arg <word>]...         words before --port, to check the script itself against a service from source:
//                                         --daemon-exe <python> --daemon-arg -m --daemon-arg nanomuckd (the evidence says so)
//   Desktop window mode, for the INSTALLED app (never installs anything): add --cdp http://127.0.0.1:9333 --app-exe <installed nanomuck.exe>
//   and --existing. The script launches that app with a local DevTools port (WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS) and its own
//   WEBVIEW2_USER_DATA_FOLDER and NANOMUCK_SETTINGS_DIR under --profile (add --isolate-local to give it its own LOCALAPPDATA too), drives
//   its real window, and stops the app and its service at the end. --daemon-exe is then the installed nanomuckd.exe (only hashed).
//
// What it starts: the given nanomuckd.exe (the way the desktop shell starts it: its own port, its output on the null device) with
// LOCALAPPDATA and NANOMUCK_SETTINGS_DIR inside --profile, so nothing of the person's is read or written. A service from source is
// shown in a headless Chromium, which is NOT the desktop window: the evidence says so ("target"). The packed service holds no web
// page since 0.5.0-rc.4, so for a packaged build only the window mode works.
//
// What it does, in order (every line is a check with PASS / FAIL, written to <out>/evidence-demo.json):
//   1 create the Counter project in the UI, give it its constraints (the palette command's route), run RTL to GDS from the pipeline panel
//   2 make it fail on purpose (1 ns clock in the constraints and the settings: what scripts/verify_rtl_to_gds.py does), run it again
//   3 Open evidence from Problems, from Run review and from the failed stage; header, highlighted line; before and after each: the
//     list of jobs, the files of the saved runs and the processes the service started are unchanged
//   4 stop the service, start it again, a NEW window: the same again from the saved run (answers equal, nothing started)
//   5 put the clock back, run RTL to GDS, open the successful layout in the viewer
// Real EDA tools run in steps 1, 2 and 5 (the managed WSL runtime). Exit code 0 when every check passed.
import { createRequire } from "node:module";
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const appDirectory = process.env.SB_APP_DIR ?? join(here, "..", "app");
const require = createRequire(join(appDirectory, "package.json"));
const { chromium, expect } = require("@playwright/test");

function parseArguments(argv) {
  const options = { port: 8872, projectName: "beta-demo-counter", out: "evidence-demo-out", timeoutMinutes: 12, expectVersion: "", expectRevision: "", daemonArgs: [] };
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    const next = () => argv[++index];
    if (flag === "--daemon-exe") options.exe = next();
    else if (flag === "--daemon-arg") options.daemonArgs.push(next());
    else if (flag === "--profile") options.profile = next();
    else if (flag === "--port") options.port = Number(next());
    else if (flag === "--project-parent") options.projectParent = next();
    else if (flag === "--project-name") options.projectName = next();
    else if (flag === "--existing") options.existing = next();
    else if (flag === "--layout-only") options.layoutOnly = true;     // with --existing: only open the newest successful run's layout
    else if (flag === "--out") options.out = next();
    else if (flag === "--expect-version") options.expectVersion = next();
    else if (flag === "--expect-revision") options.expectRevision = next();
    else if (flag === "--timeout-minutes") options.timeoutMinutes = Number(next());
    else if (flag === "--cdp") options.cdp = next().replace(/\/+$/, "");   // desktop window mode: the DevTools endpoint to use
    else if (flag === "--app-exe") options.appExe = next();                // the installed nanomuck.exe
    else if (flag === "--isolate-local") options.isolateLocal = true;      // also give the app its own LOCALAPPDATA
    else throw new Error(`Unknown option ${flag}`);
  }
  if (!options.exe || !options.profile) throw new Error("Give --daemon-exe and --profile (an isolated LOCALAPPDATA)");
  if (!options.cdp && !options.daemonArgs.length) throw new Error("The packed service has no web page. Use --cdp and --app-exe for the window, or --daemon-arg for a service from source.");
  if (!options.existing && !options.projectParent) throw new Error("Give --project-parent (a short folder, e.g. C:/sbw/cut-run/projects) or --existing");
  return options;
}
const options = parseArguments(process.argv.slice(2));
mkdirSync(options.out, { recursive: true });
mkdirSync(options.profile, { recursive: true });
const base = `http://127.0.0.1:${options.port}`;
const result = {
  script: "scripts/smoke-installed-evidence.mjs",
  target: options.cdp
    ? { kind: "the INSTALLED desktop app: its real window over the DevTools protocol, own WebView2 profile and settings folder", endpoint: options.cdp, url: base, appExe: options.appExe, daemonExe: options.exe }
    : { kind: `headless Chromium loading the bundled UI from ${options.daemonArgs.length ? "a service started from source, NOT a packaged build" : "a packaged service"} (NOT the desktop shell)`, url: base, daemonExe: options.exe, daemonArgs: options.daemonArgs },
  startedAt: new Date().toISOString(), checks: [], data: {}, consoleErrors: [], failedRequests: [],
};
const squash = text => text.replace(/\s+/g, " ").trim();
const sleep = milliseconds => new Promise(done => setTimeout(done, milliseconds));
const check = (id, what, ok, detail = "") => {
  result.checks.push({ id, what, result: ok ? "PASS" : "FAIL", detail: String(detail).slice(0, 1500) });
  console.log(`${ok ? "PASS" : "FAIL"}  ${id}  ${what}${detail ? `  [${String(detail).slice(0, 260)}]` : ""}`);
  return ok;
};
const note = (id, what, detail) => { result.checks.push({ id, what, result: "INFO", detail: String(detail).slice(0, 1500) }); console.log(`INFO  ${id}  ${what}  [${String(detail).slice(0, 260)}]`); };
/** Runs `fn`; a thrown error (including a failed expect) is a FAIL with its first lines, never an abort. */
const attempt = async (id, what, fn) => {
  try { const detail = await fn(); return check(id, what, true, detail ?? ""); }
  catch (error) { return check(id, what, false, String(error?.message ?? error).split("\n").filter(Boolean).slice(0, 4).join(" | ")); }
};

// --- the service --------------------------------------------------------------------------------------------------------------
let daemon = null;
const portIsFree = async port => await new Promise(done => {
  const probe = createConnection({ port, host: "127.0.0.1" });
  probe.once("connect", () => { probe.destroy(); done(false); });
  probe.once("error", () => done(true));
});
let app = null; let browser = null;
const appEnvironment = () => ({
  ...process.env,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${new URL(options.cdp).port}`,
  WEBVIEW2_USER_DATA_FOLDER: join(options.profile, "webview2"),
  NANOMUCK_SETTINGS_DIR: join(options.profile, "settings"),
  ...(options.isolateLocal ? { LOCALAPPDATA: join(options.profile, "local") } : {}),
});
const servicePid = () => {
  const list = processList().filter(item => /^nanomuckd\.exe$/i.test(item.name));
  const top = list.find(item => !list.some(other => other.pid === item.ppid));
  return (top ?? list[0])?.pid ?? 0;
};
/** Desktop mode: launch the installed app (it starts its own service) unless something already answers, then wait for the service. */
async function startApp() {
  if (await portIsFree(options.port)) {
    app = spawn(options.appExe, [], { env: appEnvironment(), detached: true, stdio: "ignore" });
    app.unref();
  }
  const deadline = Date.now() + 150_000;
  for (;;) {
    try { const answer = await fetch(`${base}/api/v1/health`); if (answer.ok) { const health = await answer.json(); daemon = { child: { pid: servicePid() }, health }; return health; } } catch { /* not listening yet */ }
    if (Date.now() > deadline) throw new Error("The installed app's service did not answer within 150 s");
    await sleep(1000);
  }
}
/** Desktop mode: stop the installed app and its service (only processes whose command line is in a NanoMuck install folder). */
async function stopApp() {
  const mine = processList().filter(item => /^(nanomuck|nanomuckd)\.exe$/i.test(item.name) && /[\\/]NanoMuck[\\/]nanomuck/i.test(item.cmd));
  for (const item of mine) { try { execFileSync("taskkill", ["/PID", String(item.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* already gone */ } }
  daemon = null; app = null;
  const cdpPort = Number(new URL(options.cdp).port);
  for (let waited = 0; (!(await portIsFree(options.port)) || !(await portIsFree(cdpPort))) && waited < 30_000; waited += 250) await sleep(250);
}
async function startDaemon() {
  if (options.cdp) return await startApp();
  if (!(await portIsFree(options.port))) throw new Error(`Port ${options.port} is in use: refusing to start (and never attaching to something else)`);
  const env = { ...process.env, LOCALAPPDATA: options.profile, NANOMUCK_SETTINGS_DIR: join(options.profile, "settings") };
  const child = spawn(options.exe, [...options.daemonArgs, "--port", String(options.port)], { cwd: options.profile, env, stdio: "ignore", windowsHide: true });
  const deadline = Date.now() + 120_000;
  for (;;) {
    try { const answer = await fetch(`${base}/api/v1/health`); if (answer.ok) { daemon = { child, health: await answer.json() }; return daemon.health; } } catch { /* not listening yet */ }
    if (child.exitCode !== null) throw new Error(`The service stopped at start-up (exit code ${child.exitCode})`);
    if (Date.now() > deadline) throw new Error("The service did not answer within 120 s");
    await sleep(500);
  }
}
async function stopDaemon() {
  if (options.cdp) return await stopApp();
  if (!daemon) return;
  try { execFileSync("taskkill", ["/PID", String(daemon.child.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* already gone */ }
  daemon = null;
  for (let waited = 0; !(await portIsFree(options.port)) && waited < 30_000; waited += 250) await sleep(250);
}
const api = async (method, path, body) => {
  // A GET that fails at the network level (a kept-alive socket reset by a service that was just restarted) is tried again, three times;
  // an HTTP error answer, and any request that is not a GET, is never repeated.
  for (let attempt = 1; ; attempt++) {
    let answer;
    try { answer = await fetch(`${base}${path}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }); }
    catch (error) { if (method !== "GET" || attempt >= 3) throw error; await sleep(700); continue; }
    const text = await answer.text();
    if (!answer.ok) throw new Error(`${method} ${path}: HTTP ${answer.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : {};
  }
};

// --- what inspecting must never change: jobs, the saved runs' files, processes --------------------------------------------------
function processList() {
  const json = execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command",
    "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress"],
  { encoding: "utf-8", maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  return JSON.parse(json).map(row => ({ pid: row.ProcessId, ppid: row.ParentProcessId, name: row.Name, cmd: row.CommandLine ?? "" }));
}
function descendants(list, root) {
  const found = [];
  for (let frontier = [root]; frontier.length;) {
    const children = list.filter(item => frontier.includes(item.ppid) && !found.includes(item));
    found.push(...children);
    frontier = children.map(item => item.pid);
  }
  return found;
}
function startedSince(before, after, daemonPid, projectRoot) {
  const known = new Set(before.map(item => item.pid));
  const ours = new Set(descendants(after, daemonPid).map(item => item.pid));
  const marks = [/--run-tag/i, /nanomuck-flow-/i, /[\\/]\.wafersmith[\\/]runs[\\/]/i, /\b(librelane|openroad|yosys|verilator)\b/i];
  const root = projectRoot.replace(/\//g, "\\");
  return after.filter(item => !known.has(item.pid)
    && (item.cmd.includes(projectRoot) || item.cmd.includes(root) || (ours.has(item.pid) && marks.some(mark => mark.test(item.cmd)) && !/--version|\s-V\b/.test(item.cmd))))
    .map(item => `${item.name} ${item.cmd}`.slice(0, 200));
}
function runFiles(projectRoot) {
  const top = join(projectRoot, ".wafersmith", "runs");
  const files = {};
  const walk = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else { const info = statSync(path); files[relative(top, path)] = `${info.size}:${info.mtimeMs}`; }
    }
  };
  walk(top);
  return files;
}
const jobList = async () => (await api("GET", "/api/v1/jobs")).map(item => `${item.id} ${item.kind} ${item.status}`).sort();
const sameJson = (left, right) => JSON.stringify(left) === JSON.stringify(right);
/** Runs `act` and checks that no job, no file of the saved runs and no EDA process appeared or changed around it. */
async function worldAround(id, what, project, act) {
  const before = { jobs: await jobList(), files: runFiles(project.root), processes: processList() };
  const answer = await act();
  await sleep(2500);                                    // a started tool would be running by now
  const after = { jobs: await jobList(), files: runFiles(project.root), processes: processList() };
  const started = startedSince(before.processes, after.processes, daemon.child.pid, project.root);
  const changedFiles = Object.keys({ ...before.files, ...after.files }).filter(name => before.files[name] !== after.files[name]);
  check(`${id}-jobs`, `${what}: the list of jobs did not change`, sameJson(before.jobs, after.jobs), `${before.jobs.length} jobs before, ${after.jobs.length} after`);
  check(`${id}-files`, `${what}: no file of the saved runs was written or changed`, changedFiles.length === 0, changedFiles.slice(0, 4).join(", ") || `${Object.keys(before.files).length} files`);
  check(`${id}-processes`, `${what}: the service started no tool process`, started.length === 0, started.slice(0, 3).join(" || ") || "none");
  return answer;
}

// --- the window ---------------------------------------------------------------------------------------------------------------
let context; let page;
async function openWindow(lastProject, folder = "chromium") {
  if (options.cdp) {
    const deadline = Date.now() + 120_000;
    for (;;) {
      try { if ((await fetch(`${options.cdp}/json/version`)).ok) break; } catch { /* not up yet */ }
      if (Date.now() > deadline) throw new Error("the window opened no DevTools endpoint within 120 s");
      await sleep(500);
    }
    browser = await chromium.connectOverCDP(options.cdp);
    context = browser.contexts()[0];
    page = context.pages()[0] ?? await context.newPage();
  } else {
    context = await chromium.launchPersistentContext(join(options.profile, folder), { headless: true, viewport: { width: 1500, height: 1000 } });
    page = context.pages()[0] ?? await context.newPage();
  }
  page.on("console", message => { if (message.type() === "error") result.consoleErrors.push(message.text()); });
  page.on("pageerror", error => result.consoleErrors.push(`pageerror: ${error.message}`));
  page.on("response", response => { if (response.status() >= 400) result.failedRequests.push(`${response.status()} ${response.request().method()} ${response.url()}`); });
  if (lastProject) await page.addInitScript(path => { try { localStorage.setItem("nanomuck.lastProject", path); } catch { /* storage unavailable */ } }, lastProject);
  if (options.cdp) {
    // the app's own page (its own origin, with the Tauri bridge): never navigate it to the service address
    result.data.windowUrl = page.url();
    if (lastProject) await page.evaluate(path => localStorage.setItem("nanomuck.lastProject", path), lastProject);
    await page.reload();
  } else await page.goto(`${base}/`);
}
async function closeWindow() { try { if (options.cdp) await browser?.close(); else await context?.close(); } catch { /* closed */ } browser = null; context = undefined; page = undefined; }
const shot = async name => { try { await page.screenshot({ path: join(options.out, name) }); } catch (error) { note("screenshot", name, String(error).split("\n")[0]); } };
/** The open project's name from the top bar's project switcher, or "" while none is open. */
async function openProjectName() {
  const text = squash(await page.locator('[data-testid="project-switcher"] .project-name').first().innerText({ timeout: 1000 }).catch(() => ""));
  return text === "No project open" ? "" : text;
}
/** A command from the palette the top bar's search opens (the menus list the same commands), typed as "Group: title". */
async function command(title, group) {
  const palette = page.getByRole("dialog", { name: "Command palette" });
  for (let tries = 0; ; tries++) {
    try {
      if (await palette.isVisible()) await page.keyboard.press("Escape");
      await page.getByTestId("topbar-search").click({ timeout: 5000 });
      await palette.getByLabel("Command", { exact: true }).fill(`${group}: ${title}`);
      await palette.getByRole("option").filter({ hasText: title }).first().click({ timeout: 2000 });
      return;
    } catch (error) {
      // A project that has just loaded moves the focus, which can close the palette between two steps: try again.
      if (tries >= 19) throw new Error(`Could not run "${group}: ${title}": ${String(error).split("\n")[0]}`);
      await sleep(500);
    }
  }
}
const openWorkflow = (stage, action) => command(action, stage);
async function waitForProject(name) {
  await expect.poll(openProjectName, { timeout: 90_000 }).toContain(name ?? "");
  await expect.poll(openProjectName, { timeout: 90_000 }).not.toBe("");
  await sleep(2500);
}
/** The status of a run from its record or its list row (the record keeps it in `manifest`). */
const statusOf = (record, run) => String(record.manifest?.status ?? record.status ?? run?.status ?? "unknown");
const projectTitle = () => (options.existing ? null : options.projectName);
const evidenceHeader = finding => page.getByRole("region", { name: new RegExp(`^Evidence for ${finding}`) });
async function highlighted() {
  const mark = page.locator(".evidence-line:visible");
  await expect(mark).toHaveCount(1, { timeout: 20_000 });
  return await mark.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const middle = rect.top + rect.height / 2;
    const editor = element.closest(".monaco-editor");
    const row = selector => [...editor.querySelectorAll(selector)].find(item => { const box = item.getBoundingClientRect(); return box.top - 1 <= middle && middle <= box.bottom + 1; });
    return { number: row(".margin-view-overlays .line-numbers")?.textContent?.trim() ?? "", text: (row(".view-lines .view-line")?.textContent ?? "").replace(/\u00a0/g, " ") };
  });
}

// --- builds through the pipeline panel ------------------------------------------------------------------------------------------
/** "Run RTL to GDS" sits under "Run options" once the panel has a run to show. */
async function clickRunPipeline(panel) {
  const run = panel.getByRole("button", { name: "Run RTL to GDS" });
  await panel.getByRole("list", { name: "Pipeline stages" }).or(run).first().waitFor({ state: "visible", timeout: 30_000 });
  if (!(await run.isVisible())) await panel.getByText("Run options", { exact: true }).click();
  await run.click();
}
async function runPipeline(project, known) {
  await openWorkflow("Implement", "RTL to GDS pipeline");
  const panel = page.locator("section.pl-panel");
  await panel.waitFor({ state: "visible", timeout: 30_000 });
  await clickRunPipeline(panel);
  const started = Date.now();
  for (;;) {
    await sleep(5000);
    const runs = (await api("GET", `/api/v1/pipelines?descriptorPath=${encodeURIComponent(project.descriptorPath)}`)).runs;
    const fresh = runs.find(run => !known.has(run.id));
    if (fresh && !["running", "queued"].includes(String(fresh.status))) {
      known.add(fresh.id);
      const record = await api("GET", `/api/v1/pipelines/${fresh.id}?descriptorPath=${encodeURIComponent(project.descriptorPath)}`);
      return { run: fresh, record, seconds: Math.round((Date.now() - started) / 1000), panel };
    }
    if (Date.now() - started > options.timeoutMinutes * 60_000) throw new Error("the run did not end in time");
  }
}

// --- Open evidence, from the three places that offer it ---------------------------------------------------------------------------
/** The header and the highlighted line after an Open evidence click. Returns what was read, for the evidence file. */
async function readEvidence(label) {
  const header = evidenceHeader(".+");
  await expect(header).toBeVisible({ timeout: 30_000 });
  const text = squash(await header.innerText());
  const status = squash(await header.getByRole("status").innerText());
  const named = /^Highlighted line (\d+) of ([^\s]+)\.$/.exec(status);
  const row = named ? await highlighted() : null;
  return { label, text, status, line: named ? Number(named[1]) : null, file: named ? named[2] : null, row };
}
function assertEvidence(id, seen, where) {
  check(`${id}-saved`, `${where}: the header says it is a saved run and that nothing was started`, /Saved run .+ \(asic-[0-9a-f]+\)/.test(seen.text) && /No tool is running and nothing was started/.test(seen.text), seen.text.slice(0, 160));
  check(`${id}-stage`, `${where}: the header names the failing stage`, /Failing stage: Timing & power analysis/.test(seen.text), (/Failing stage:[^]*?(?= LibreLane says| Clock| What to try)/.exec(seen.text) ?? [""])[0].slice(0, 160));
  check(`${id}-message`, `${where}: the header quotes LibreLane`, /LibreLane says:/.test(seen.text) && /Setup violations found/.test(seen.text), (/LibreLane says:[^]{0,140}/.exec(seen.text) ?? [""])[0]);
  check(`${id}-clock`, `${where}: the header shows the clock constraint of the run (1 ns)`, /Clock constraint: create_clock -name clk -period 1 \[get_ports clk\]/.test(seen.text), (/Clock constraint:[^]{0,160}/.exec(seen.text) ?? ["not found"])[0]);
  check(`${id}-line`, `${where}: the matching line is named, in view, and is the slack (VIOLATED) line`,
    seen.line !== null && seen.row !== null && String(seen.line) === seen.row.number && /slack \(VIOLATED\)/.test(seen.row.text), `${seen.status} | editor row ${seen.row?.number}: ${seen.row?.text.trim().slice(0, 80)}`);
}
async function openFromProblems(project, failedBuild) {
  const dock = page.getByLabel("Problems and runs");
  if (!(await dock.isVisible())) await page.keyboard.press("Control+Shift+M");   // the shortcut toggles: press it only when the dock is closed
  await dock.waitFor({ state: "visible", timeout: 30_000 });
  let row = dock.locator("li.problem").filter({ hasText: /LibreLane exited|Setup violations|timing/i });
  if (!(await row.count())) row = dock.locator("li.problem").filter({ has: page.getByRole("button", { name: /^Open evidence for/ }) });
  await expect(row.first()).toBeVisible({ timeout: 30_000 });
  const action = row.first().getByRole("button", { name: /^Open evidence for/ });
  result.data.problemsRow = squash(await row.first().innerText()).slice(0, 300);
  await action.focus();
  await page.keyboard.press("Enter");
  return await readEvidence("problems");
}
async function openFromRunReview(failedBuild) {
  await openWorkflow("Inspect", "Run review · violations & reports");
  const review = page.getByRole("region", { name: "Historical run findings" });
  await expect(review).toBeVisible({ timeout: 30_000 });
  await expect(review.getByLabel("Review run").locator(`option[value="${failedBuild}"]`)).toHaveCount(1, { timeout: 30_000 });
  await review.getByLabel("Review run").selectOption(failedBuild);
  const findings = review.getByRole("region", { name: "Findings with evidence" });
  await expect(findings).toBeVisible({ timeout: 30_000 });
  result.data.reviewFindings = squash(await findings.innerText()).slice(0, 400);
  await findings.getByRole("button", { name: /^Open evidence for Setup timing/ }).first().click();
  return await readEvidence("run-review");
}
async function openFromFailedStage(failedBuild, failedPipelineId) {
  await openWorkflow("Implement", "RTL to GDS pipeline");
  const panel = page.locator("section.pl-panel");
  await panel.waitFor({ state: "visible", timeout: 30_000 });
  const select = panel.locator(".pl-runbar select");
  await select.first().waitFor({ state: "visible", timeout: 30_000 }).catch(() => undefined);   // shown once the list of runs has loaded
  const seen = await select.count() ? await select.first().evaluate(element => [...element.options].map(option => `${option.value}|${option.textContent.trim().slice(0, 60)}|${option.selected ? "selected" : ""}`)) : [];
  note("ev-stage-runbar", `the run selector of the pipeline panel before choosing the failed run ${failedPipelineId}`, JSON.stringify(seen));
  if (await select.count()) await select.first().selectOption(failedPipelineId, { timeout: 15_000 }).catch(error => note("ev-stage-select", "choosing the failed run in the selector", String(error).split("\n")[0]));
  const stage = panel.locator('li[data-stage="timing"]');
  try { await expect(stage).toContainText("Failed", { timeout: 30_000 }); }
  catch (error) { note("ev-stage-state", "what the timing stage of the shown run says", squash(await stage.innerText().catch(() => "no stage row")).slice(0, 300)); throw error; }
  const others = await panel.locator('li[data-stage]:not([data-stage="timing"]) button[aria-label^="Open evidence"]').count();
  check("ev-stage-only", "only the stage that failed carries an Open evidence action", others === 0, `${others} on other stages`);
  await stage.getByRole("button", { name: "Open evidence for Timing & power analysis" }).click();
  return await readEvidence("failed-stage");
}

// --- the layout of the successful build --------------------------------------------------------------------------------------------
async function openLayout(panel, expectName) {
  await panel.getByRole("button", { name: "View layout" }).click();
  const viewer = page.getByRole("region", { name: /Layout viewer: .*\.gds/ });
  await viewer.waitFor({ state: "visible", timeout: 60_000 });
  const layers = viewer.getByRole("list", { name: "Layer list" });
  try {
    try { await layers.waitFor({ state: "visible", timeout: 8_000 }); }
    catch (hidden) {
      note("ev-layout-default-tile", "in the window's default layout the layer list is not visible; the tile is maximized, as the demo guide says", `window ${await page.evaluate(() => `${innerWidth}x${innerHeight}`)}`);
      await page.getByRole("button", { name: "Maximize", exact: true }).click();
      await layers.waitFor({ state: "visible", timeout: 20_000 });
    }
  }
  catch (error) {
    // What the person would see: the size of the viewer and of its layer list, and the text in the viewer.
    result.data.layoutDiagnostics = await page.evaluate(() => {
      const region = document.querySelector('[aria-label^="Layout viewer"]');
      const list = region?.querySelector(".gds-layer-list");
      const box = element => { const rect = element?.getBoundingClientRect(); return rect ? [Math.round(rect.x), Math.round(rect.y), Math.round(rect.width), Math.round(rect.height)] : null; };
      const style = element => { if (!element) return null; const css = getComputedStyle(element); return { display: css.display, visibility: css.visibility, height: css.height, overflow: css.overflow }; };
      return { window: [innerWidth, innerHeight], viewerBox: box(region), listBox: box(list), listStyle: style(list), listParentStyle: style(list?.parentElement), canvasBox: box(region?.querySelector("canvas")), itemCount: list?.children.length ?? 0, text: (region?.innerText ?? "").replace(/\s+/g, " ").slice(0, 500) };
    });
    await shot("evidence-05-layout-diagnostic.png");
    note("ev-layout-diagnostics", "the layer list was not visible; what the viewer looked like", JSON.stringify(result.data.layoutDiagnostics));
    throw error;
  }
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
  for (let tries = 0; tries < 40 && drawn <= 3; tries++) { await sleep(500); drawn = await colours(); }
  check("ev-layout-drawn", "the real layout is drawn on the canvas", drawn > 3, `${drawn} distinct colours`);
  const names = await layers.locator(".gds-layer-name").allInnerTexts();
  check("ev-layout-layers", "the layer list carries the process's own layer names", names.length > 5 && names.some(name => /\.drawing$|met1|poly|nwell/i.test(name)), `${names.length} layers, e.g. ${names.slice(0, 5).join(", ")}`);
  const title = await viewer.getAttribute("aria-label") ?? "";
  check("ev-layout-file", "the viewer opened the run's own layout file", expectName ? title.includes(expectName) : title.length > 0, title);
  await shot("evidence-05-layout.png");
  return { drawn, layers: names.length, title };
}

// --- the sequence -----------------------------------------------------------------------------------------------------------------
async function main() {
  const health = await startDaemon();
  result.data.health = { version: health.version, revision: health.revision, apiVersion: health.apiVersion };
  check("ev-health", "the service answers and names its version and revision", Boolean(health.version && health.revision), `${health.version} ${health.revision}`);
  if (options.expectVersion) check("ev-expect-version", `the service is ${options.expectVersion}`, health.version === options.expectVersion, health.version);
  if (options.expectRevision) check("ev-expect-revision", `the service was built from ${options.expectRevision}`, String(health.revision).startsWith(options.expectRevision), health.revision);

  let project; let failed = null; let passed = null; const known = new Set();
  if (options.existing && options.layoutOnly) {
    project = { descriptorPath: options.existing, root: dirname(options.existing) };
    await api("POST", "/api/v1/projects/open", { descriptorPath: project.descriptorPath });
    await openWindow(project.descriptorPath, "chromium-layout");
    await waitForProject(null);
    const runs = (await api("GET", `/api/v1/pipelines?descriptorPath=${encodeURIComponent(project.descriptorPath)}`)).runs;
    const good = runs.find(run => String(run.status) === "succeeded");
    if (!good) throw new Error("the project has no successful run");
    const record = await api("GET", `/api/v1/pipelines/${good.id}?descriptorPath=${encodeURIComponent(project.descriptorPath)}`);
    await openWorkflow("Implement", "RTL to GDS pipeline");
    const panel = page.locator("section.pl-panel");
    await panel.waitFor({ state: "visible", timeout: 30_000 });
    const select = panel.locator(".pl-runbar select");
    if (await select.count()) await select.selectOption(good.id, { timeout: 15_000 }).catch(() => undefined);
    result.data.layout = await openLayout(panel, record.gds?.path?.split("/").at(-1) ?? null);
    return;
  }
  if (options.existing) {
    project = { descriptorPath: options.existing, root: dirname(options.existing) };
    await api("POST", "/api/v1/projects/open", { descriptorPath: project.descriptorPath });
    await openWindow(project.descriptorPath);
    await waitForProject(null);
    const runs = (await api("GET", `/api/v1/pipelines?descriptorPath=${encodeURIComponent(project.descriptorPath)}`)).runs;
    for (const run of runs) known.add(run.id);
    const bad = runs.find(run => String(run.status) === "failed");
    if (!bad) throw new Error("the project has no failed run");
    const record = await api("GET", `/api/v1/pipelines/${bad.id}?descriptorPath=${encodeURIComponent(project.descriptorPath)}`);
    failed = { pipelineId: bad.id, buildId: record.jobs?.build };
  } else {
    // 1. Counter, its constraints, the build that works
    await openWindow();
    await page.getByRole("button", { name: "Create project" }).waitFor({ state: "visible", timeout: 90_000 });
    await sleep(2500);
    await page.getByLabel("Template").selectOption("counter");
    await page.getByLabel("Project name").fill(options.projectName);
    await page.locator(".path-input input").fill(options.projectParent);
    const created = page.waitForResponse(reply => reply.url().endsWith("/api/v1/projects") && reply.request().method() === "POST", { timeout: 60_000 });
    await page.getByRole("button", { name: "Create project" }).click();
    const reply = await created;
    check("ev-create", "the Counter project is created from the start screen", reply.status() === 201, `HTTP ${reply.status()}`);
    project = await reply.json();
    await waitForProject(options.projectName);
    result.data.project = { root: project.root, descriptorPath: project.descriptorPath };
    // The sample has a timing file. Take it away: this step is about making one from the ports.
    const plain = JSON.parse(readFileSync(project.descriptorPath, "utf-8"));
    const without = structuredClone(plain);
    delete without.asic.sdc;
    await api("PUT", "/api/v1/projects/settings", { descriptorPath: project.descriptorPath, expectedDescriptor: plain, descriptor: without });
    unlinkSync(join(project.root, "constraints", "counter.sdc"));
    const sdc = await api("POST", "/api/v1/projects/sdc-template", { descriptorPath: project.descriptorPath });
    check("ev-sdc", "the constraints are made from the design's real ports", Boolean(sdc.path) && sdc.ports > 0, `${sdc.path}, ${sdc.ports} ports`);
    await page.reload();
    await waitForProject(options.projectName);

    const good = await runPipeline(project, known);
    passed = good;
    check("ev-pass-run", "RTL to GDS runs from the pipeline panel and passes", statusOf(good.record, good.run) === "succeeded", `${good.seconds} s, ${good.run.id}: ${statusOf(good.record, good.run)}`);
    result.data.passingRun = { id: good.run.id, build: good.record.jobs?.build, gds: good.record.gds ?? null };
    await shot("evidence-01-passing-run.png");

    // 2. The deliberate failure: a 1 ns clock, the way scripts/verify_rtl_to_gds.py sets it
    const descriptor = JSON.parse(readFileSync(project.descriptorPath, "utf-8"));
    const changed = JSON.parse(JSON.stringify(descriptor));
    result.data.originalPeriodNs = descriptor.asic.clock.periodNs;
    changed.asic.clock.periodNs = 1.0;
    await api("PUT", "/api/v1/projects/settings", { descriptorPath: project.descriptorPath, expectedDescriptor: descriptor, descriptor: changed });
    const sdcPath = join(project.root, sdc.path);
    const original = readFileSync(sdcPath, "utf-8");
    result.data.sdcPath = sdc.path;
    await api("PUT", "/api/v1/projects/file", { root: project.root, path: sdc.path, content: original.replace("-period 10", "-period 1") });
    check("ev-1ns", "the constraints now ask for a 1 ns clock", /-period 1 /.test(readFileSync(sdcPath, "utf-8")), `constraints and settings (the clock was ${result.data.originalPeriodNs} ns)`);
    await page.reload();
    await waitForProject(options.projectName);
    const bad = await runPipeline(project, known);
    check("ev-fail-run", "the same run from the panel fails, in Timing & power analysis", statusOf(bad.record, bad.run) === "failed" && bad.record.stages.find(stage => stage.id === "timing")?.state === "failed", `${bad.seconds} s, ${bad.run.id}: ${statusOf(bad.record, bad.run)}`);
    failed = { pipelineId: bad.run.id, buildId: bad.record.jobs?.build };
    result.data.failedRun = { ...failed, timingDetail: bad.record.stages.find(stage => stage.id === "timing")?.detail?.slice(0, 300) };
    await shot("evidence-02-failed-run.png");
    result.data.sdcOriginal = original;
  }
  check("ev-failed-build", "the failed run has a build job to inspect", Boolean(failed.buildId), JSON.stringify(failed));

  // 3. Inspect it: all three places, each with the world watched
  const answerBefore = await api("GET", `/api/v1/jobs/${failed.buildId}/evidence`);
  result.data.evidenceAnswer = answerBefore;
  check("ev-answer", "the service names a report, a line and a clock for the finding", Boolean(answerBefore.report?.path) && answerBefore.line?.confidence === "exact" && answerBefore.constraint?.periodNs === 1, `${answerBefore.report?.path} line ${answerBefore.line?.number} ${answerBefore.line?.confidence}; clock ${answerBefore.constraint?.periodNs} ns from ${answerBefore.constraint?.source}`);
  result.data.findings = await api("GET", `/api/v1/jobs/${failed.buildId}/findings`);

  const surfaces = [
    ["ev-problems", "Problems", () => openFromProblems(project, failed.buildId)],
    ["ev-review", "Run review", () => openFromRunReview(failed.buildId)],
    ["ev-stage", "the failed stage", () => openFromFailedStage(failed.buildId, failed.pipelineId)],
  ];
  const seenBefore = {};
  for (const [id, where, open] of surfaces) {
    let seen = null;
    await attempt(`${id}-open`, `${where}: Open evidence opens the report of the saved run`, async () => {
      seen = await worldAround(id, `${where}`, project, open);
      if (!seen) throw new Error("no header");
      return `${seen.file}, line ${seen.line}`;
    });
    if (seen) { assertEvidence(id, seen, where); seenBefore[id] = seen; if (id === "ev-problems") await shot("evidence-03-timing-report.png"); }
  }
  result.data.seenBeforeRestart = seenBefore;

  // 4. The service stops and starts again, a new window: the same again from the saved run
  await closeWindow();
  await stopDaemon();
  const again = await startDaemon();
  check("ev-restart", "the service started again (a new process)", Boolean(again.version), `${again.version} ${again.revision}`);
  await openWindow(project.descriptorPath);
  await waitForProject(projectTitle());
  const answerAfter = await api("GET", `/api/v1/jobs/${failed.buildId}/evidence`);
  check("ev-same-answer", "after the restart the service gives the same evidence answer", sameJson(answerBefore, answerAfter), `${answerAfter.report?.path} line ${answerAfter.line?.number}`);
  const seenAfter = {};
  for (const [id, where, open] of surfaces.slice(0, 2)) {
    let seen = null;
    await attempt(`${id}-restart-open`, `after the restart, ${where}: Open evidence opens the report of the saved run`, async () => {
      seen = await worldAround(`${id}-restart`, `after the restart, ${where}`, project, open);
      if (!seen) throw new Error("no header");
      return `${seen.file}, line ${seen.line}`;
    });
    if (seen) { assertEvidence(`${id}-restart`, seen, `after the restart, ${where}`); seenAfter[id] = seen; if (id === "ev-review") await shot("evidence-04-after-restart.png"); }
  }
  result.data.seenAfterRestart = seenAfter;
  check("ev-same-line", "the same line is highlighted before and after the restart", seenBefore["ev-review"]?.line !== undefined && seenBefore["ev-review"]?.line === seenAfter["ev-review"]?.line, `${seenBefore["ev-review"]?.line} / ${seenAfter["ev-review"]?.line}`);

  // 5. The successful build and its layout. A NEW window (a window of its own, with the default tile layout): the viewer opens in a
  //    tile that is wide enough to show its layer list. (In the window of the steps above, a crowd of tiles had left it 160 px wide.)
  if (options.existing) {
    // A window of its own again (default layout): the steps above leave a crowd of panels.
    if (!options.cdp) { await closeWindow(); await openWindow(project.descriptorPath, "chromium-final"); await waitForProject(null); }
    const runsNow = (await api("GET", `/api/v1/pipelines?descriptorPath=${encodeURIComponent(project.descriptorPath)}`)).runs;
    const good = runsNow.find(run => String(run.status) === "succeeded");
    await attempt("ev-existing-layout", "the layout of the project's successful run opens in the viewer", async () => {
      if (!good) throw new Error("the project has no successful run");
      const record = await api("GET", `/api/v1/pipelines/${good.id}?descriptorPath=${encodeURIComponent(project.descriptorPath)}`);
      await openWorkflow("Implement", "RTL to GDS pipeline");
      const panel = page.locator("section.pl-panel");
      await panel.waitFor({ state: "visible", timeout: 30_000 });
      const select = panel.locator(".pl-runbar select");
      if (await select.count()) await select.selectOption(good.id, { timeout: 15_000 }).catch(() => undefined);
      result.data.layout = await worldAround("ev-existing-layout-world", "opening the layout", project, () => openLayout(panel, record.gds?.path?.split("/").at(-1) ?? null));
      return `${result.data.layout.layers} layers, ${result.data.layout.drawn} colours, ${result.data.layout.title}`;
    });
  }
  if (!options.existing) {
    await closeWindow();
    await openWindow(project.descriptorPath, "chromium-final");
    await waitForProject(options.projectName);
    const descriptor = JSON.parse(readFileSync(project.descriptorPath, "utf-8"));
    const restored = JSON.parse(JSON.stringify(descriptor));
    restored.asic.clock.periodNs = result.data.originalPeriodNs;
    await api("PUT", "/api/v1/projects/settings", { descriptorPath: project.descriptorPath, expectedDescriptor: descriptor, descriptor: restored });
    await api("PUT", "/api/v1/projects/file", { root: project.root, path: result.data.sdcPath, content: result.data.sdcOriginal });
    note("ev-restore", "the clock is put back", `${result.data.originalPeriodNs} ns, ${result.data.sdcPath}`);
    await page.reload();
    await waitForProject(options.projectName);
    const good = await runPipeline(project, known);
    check("ev-final-run", "the successful build runs from the panel and passes", statusOf(good.record, good.run) === "succeeded", `${good.seconds} s, ${good.run.id}: ${statusOf(good.record, good.run)}`);
    result.data.finalRun = { id: good.run.id, gds: good.record.gds ?? null };
    check("ev-final-gds", "the record names the run's own GDS with a checksum", Boolean(good.record.gds?.path && good.record.gds?.sha256), JSON.stringify(good.record.gds));
    result.data.layout = await openLayout(good.panel, good.record.gds?.path?.split("/").at(-1) ?? null);
    // The failed run is still there and still opens its evidence after newer runs
    const old = await api("GET", `/api/v1/jobs/${failed.buildId}/evidence`);
    check("ev-old-run-still", "the failed run still gives its evidence after a newer successful run", Boolean(old.report?.path) && old.line?.number === answerBefore.line?.number, `${old.report?.path} line ${old.line?.number}`);
  }
}

let exitCode = 1;
try {
  await main();
  exitCode = result.checks.some(item => item.result === "FAIL") ? 1 : 0;
} catch (error) {
  check("ev-fatal", "the sequence ran to its end", false, String(error?.stack ?? error).split("\n").slice(0, 4).join(" | "));
} finally {
  result.finishedAt = new Date().toISOString();
  result.summary = { pass: result.checks.filter(item => item.result === "PASS").length, fail: result.checks.filter(item => item.result === "FAIL").length, info: result.checks.filter(item => item.result === "INFO").length };
  result.consoleErrorCount = result.consoleErrors.length;
  result.sha256OfDaemonExe = (() => { try { return createHash("sha256").update(readFileSync(options.exe)).digest("hex"); } catch { return null; } })();
  writeFileSync(join(options.out, "evidence-demo.json"), JSON.stringify(result, null, 2));
  await closeWindow();
  await stopDaemon();
  console.log(`\n${result.summary.pass} passed, ${result.summary.fail} failed, ${result.summary.info} notes; ${result.consoleErrors.length} console errors; ${result.failedRequests.length} failed requests -> ${join(options.out, "evidence-demo.json")}`);
  process.exit(exitCode);
}
