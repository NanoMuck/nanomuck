import { chooseExample } from "./start-card";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { openWorkflow } from "./support";

// Open evidence (docs/user-guide/OPEN_EVIDENCE.md), in the real UI against a real daemon that is stopped and started again.
//
// The run is a SAVED failed build: a trimmed copy of a real one (the Counter with a 1 ns clock, LibreLane 3.0.14), written by
// scripts/make_pipeline_fixture.py, so nothing here needs the managed runtime and no EDA tool runs. After the service restarted:
//   * Run Review lists the findings; Open evidence opens the worst corner's STA report with the slack line highlighted, under a
//     header that names the stage, quotes LibreLane, shows the clock constraint, and says it is a saved run;
//   * the Problems dock and the pipeline panel open the same evidence;
//   * a report whose line the tool's output does not name opens at the top and says so;
//   * none of it starts a job or a process, or writes a file of the run; and the successful run's GDS still opens.
// The build under test is app/dist (run `npx vite build` first). Run it with --workers=1.

const repo = resolve(process.cwd(), "..");
const python = resolve(repo, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
const PORT = 8806 + Number(process.env.SB_E2E_PORT_OFFSET ?? 0);
const FAILED = "asic-e2eevid00001";
const PASSED = "asic-e2epass00001";
const UNNAMED = "asic-e2enone00001";

interface Daemon { url: string; profile: string; child: ChildProcess }
interface Project { root: string; descriptorPath: string }

async function portIsFree(port: number): Promise<boolean> {
  return await new Promise<boolean>(done => {
    const probe = createConnection({ port, host: "127.0.0.1" });
    probe.once("connect", () => { probe.destroy(); done(false); });
    probe.once("error", () => done(true));
  });
}

/** A service of this test's own: its own profile folder and a Linux distribution that does not exist, so no tool can run. */
async function startDaemon(profile: string): Promise<Daemon> {
  if (!(await portIsFree(PORT))) throw new Error(`Port ${PORT} is in use; the Open evidence tests need it for a service of their own.`);
  const child = spawn(python, ["-m", "nanomuckd", "--port", String(PORT)], {
    cwd: repo, stdio: "ignore", windowsHide: true,
    env: { ...process.env, PYTHONPATH: "daemon", LOCALAPPDATA: profile, NANOMUCK_SETTINGS_DIR: join(profile, "settings"), NANOMUCK_WSL_DISTRO: "NanoMuck-e2e-not-installed" },
  });
  const url = `http://127.0.0.1:${PORT}`;
  const deadline = Date.now() + 60_000;
  for (;;) {
    try { if ((await fetch(`${url}/api/v1/health`)).ok) return { url, profile, child }; } catch { /* not listening yet */ }
    if (child.exitCode !== null) throw new Error(`The service stopped at start-up (exit code ${child.exitCode}).`);
    if (Date.now() > deadline) throw new Error("The service did not answer within 60 s.");
    await new Promise(wait => setTimeout(wait, 250));
  }
}

function stopProcess(daemon: Daemon | undefined) {
  if (!daemon) return;
  try {
    // The venv launcher starts the real interpreter as a child: stop the whole tree.
    if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(daemon.child.pid), "/T", "/F"], { stdio: "ignore" });
    else daemon.child.kill("SIGTERM");
  } catch { /* already gone */ }
}

async function restart(daemon: Daemon): Promise<Daemon> {
  stopProcess(daemon);
  for (let waited = 0; !(await portIsFree(PORT)) && waited < 30_000; waited += 250) await new Promise(wait => setTimeout(wait, 250));
  return await startDaemon(daemon.profile);
}

// --- what the evidence view must never change: jobs, the run's files, and processes ----------------------------------------

interface Proc { pid: number; ppid: number; name: string; cmd: string }

function processList(): Proc[] {
  if (process.platform === "win32") {
    const json = execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command",
      "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress"],
    { encoding: "utf-8", maxBuffer: 256 * 1024 * 1024, windowsHide: true });
    // PowerShell 5.1 writes a control character of somebody's command line as it is; in JSON it must be escaped.
    const rows = JSON.parse(json.replace(/[\u0000-\u001f]/g, " ")) as { ProcessId: number; ParentProcessId: number; Name: string; CommandLine: string | null }[];
    return rows.map(row => ({ pid: row.ProcessId, ppid: row.ParentProcessId, name: row.Name, cmd: row.CommandLine ?? "" }));
  }
  const out = execFileSync("ps", ["-eo", "pid=,ppid=,comm=,args="], { encoding: "utf-8", maxBuffer: 256 * 1024 * 1024 });
  return out.split("\n").flatMap(line => {
    const found = /^\s*(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/.exec(line);
    return found ? [{ pid: Number(found[1]), ppid: Number(found[2]), name: found[3], cmd: found[4] }] : [];
  });
}

function descendants(list: Proc[], root: number): Proc[] {
  const found: Proc[] = [];
  for (let frontier = [root]; frontier.length;) {
    const children = list.filter(item => frontier.includes(item.ppid) && !found.includes(item));
    found.push(...children);
    frontier = children.map(item => item.pid);
  }
  return found;
}

/**
 * Processes that appeared and belong to an EDA run of THIS test: anything that names this project's folder, and anything the
 * service itself started that carries the marks of a flow (its run tag, its scratch folder, a run directory of a project, a tool
 * of the flow). A readiness probe has none of them. Other builds on the same PC (another project, another service) are not ours:
 * they match neither the folder nor the service's process tree.
 */
function startedSince(before: Proc[], after: Proc[], daemonPid: number, projectRoot: string): string[] {
  const known = new Set(before.map(item => item.pid));
  const ours = new Set(descendants(after, daemonPid).map(item => item.pid));
  const marks = [/--run-tag/i, /nanomuck-flow-/i, /[\\/]\.wafersmith[\\/]runs[\\/]/i, /\b(librelane|openroad|yosys|verilator)\b/i];
  return after.filter(item => !known.has(item.pid)
    && (item.cmd.includes(projectRoot) || (ours.has(item.pid) && marks.some(mark => mark.test(item.cmd)) && !/--version|\s-V\b/.test(item.cmd))))
    .map(item => `${item.name} ${item.cmd}`.slice(0, 200));
}

function runFiles(project: Project): Record<string, string> {
  const base = join(project.root, ".wafersmith", "runs");
  const files: Record<string, string> = {};
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else { const info = statSync(path); files[relative(base, path)] = `${info.size}:${info.mtimeMs}`; }
    }
  };
  walk(base);
  return files;
}

async function jobs(daemon: Daemon): Promise<string[]> {
  const list = await (await fetch(`${daemon.url}/api/v1/jobs`)).json() as { id: string; kind: string; status: string }[];
  return list.map(item => `${item.id} ${item.kind} ${item.status}`).sort();
}

/** The same three views of the world, before and after: asserts that nothing was started and nothing of the saved runs was written. */
async function worldAround(daemon: Daemon, project: Project, act: () => Promise<void>) {
  const before = { jobs: await jobs(daemon), files: runFiles(project), processes: processList() };
  await act();
  await new Promise(wait => setTimeout(wait, 1500));           // a started tool would be running by now
  const after = { jobs: await jobs(daemon), files: runFiles(project), processes: processList() };
  expect(after.jobs, "the list of jobs").toEqual(before.jobs);
  expect(after.files, "the files of the saved runs").toEqual(before.files);
  expect(startedSince(before.processes, after.processes, daemon.child.pid!, project.root), "processes started").toEqual([]);
}

// --- driving the UI ----------------------------------------------------------------------------------------------------------

const scratch: string[] = [];
let daemon: Daemon;
let project: Project;

async function createProject(page: Page, name: string): Promise<Project> {
  await page.goto(`${daemon.url}/`);
  await expect(page.getByRole("button", { name: "Create project" })).toBeEnabled({ timeout: 30_000 });
  await chooseExample(page, "counter");
  await page.getByLabel("Project name").fill(name);
  const folder = mkdtempSync(join(tmpdir(), "sb-evid-"));
  scratch.push(folder);
  await page.locator(".path-input input").fill(folder);
  const response = page.waitForResponse(reply => reply.url().endsWith("/api/v1/projects") && reply.request().method() === "POST");
  await page.getByRole("button", { name: "Create project" }).click();
  return await (await response).json() as Project;
}

/** A new browser context remembers no project: tell the app which one was open last, the way the app stores it itself. */
async function reopen(page: Page) {
  await page.addInitScript((path: string) => { try { localStorage.setItem("nanomuck.lastProject", path); } catch { /* storage unavailable */ } }, project.descriptorPath);
  await page.goto(`${daemon.url}/`);
  await expect(page.getByTestId("project-switcher")).toContainText("E2E Evidence", { timeout: 30_000 });
}

function record(kind: string, id: string) {
  execFileSync(python, [join(repo, "scripts", "make_pipeline_fixture.py"), project.descriptorPath, kind, "--id", id], { encoding: "utf-8" });
}

async function reviewOf(page: Page, run: string): Promise<Locator> {
  await openWorkflow(page, "Inspect", "Run review · violations & reports");
  const review = page.getByRole("region", { name: "Historical run findings" });
  await expect(review).toBeVisible({ timeout: 30_000 });
  await expect(review.getByLabel("Review run").locator(`option[value="${run}"]`)).toHaveCount(1, { timeout: 30_000 });
  await review.getByLabel("Review run").selectOption(run);
  return review;
}

/**
 * The row of the editor that carries the highlight: its line number and its text, read from what is on screen. A report opened
 * earlier keeps its own (hidden) editor, so only the visible highlight is looked at, and the rows of its own editor.
 */
async function highlighted(page: Page): Promise<{ number: string; text: string }> {
  const mark = page.locator(".evidence-line:visible");
  await expect(mark).toHaveCount(1, { timeout: 20_000 });
  return await mark.evaluate((element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    const middle = rect.top + rect.height / 2;
    const editor = element.closest(".monaco-editor")!;
    const row = (selector: string) => [...editor.querySelectorAll<HTMLElement>(selector)].find(item => {
      const box = item.getBoundingClientRect();
      return box.top - 1 <= middle && middle <= box.bottom + 1;
    });
    return { number: row(".margin-view-overlays .line-numbers")?.textContent?.trim() ?? "", text: (row(".view-lines .view-line")?.textContent ?? "").replace(/\u00a0/g, " ") };
  });
}

/** The viewer asked the service for this report of this run (the output route every run file is opened through). */
const reportLoaded = (page: Page, run: string, tail: string) => page.waitForResponse(reply =>
  reply.url().includes(`/api/v1/jobs/${run}/artifacts/.wafersmith/runs/${run}/design/runs/${run}/55-openroad-stapostpnr/`) && reply.url().endsWith(tail) && reply.ok());

const evidenceHeader = (page: Page, finding: string) => page.getByRole("region", { name: new RegExp(`^Evidence for ${finding}`) });

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  daemon = await startDaemon(mkdtempSync(join(tmpdir(), "sb-evid-profile-")));
});
test.afterAll(() => {
  stopProcess(daemon);
  for (const folder of [...scratch, daemon?.profile]) { try { if (folder) rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* a log still open: it is in the temp folder */ } }
});

test("the helpers notice a flow that was started, and ignore a readiness probe", () => {
  const before: Proc[] = [{ pid: 1, ppid: 0, name: "python.exe", cmd: "python -m nanomuckd" }];
  const probe: Proc = { pid: 2, ppid: 1, name: "wsl.exe", cmd: "wsl.exe -d NanoMuck -- sh -c yosys -V" };
  const flow: Proc = { pid: 3, ppid: 1, name: "wsl.exe", cmd: "wsl.exe -d NanoMuck -- librelane --flow Classic --run-tag asic-0123456789ab config.json" };
  const unrelated: Proc = { pid: 4, ppid: 99, name: "wsl.exe", cmd: "wsl.exe -d Ubuntu -- ls" };
  // Another build on the same PC (another service, another project) is not ours, however much it looks like a flow.
  const another: Proc = { pid: 6, ppid: 99, name: "wsl.exe", cmd: "wsl.exe -d NanoMuck --cd /mnt/c/x/.wafersmith/runs/asic-ffffffffffff/design -- librelane --run-tag asic-ffffffffffff" };
  expect(startedSince(before, [...before, probe, unrelated, another], 1, "C:\\p")).toEqual([]);
  expect(startedSince(before, [...before, probe, flow, unrelated, another], 1, "C:\\p")).toHaveLength(1);
  expect(startedSince(before, [...before, { pid: 5, ppid: 99, name: "x", cmd: "tool C:\\p\\src\\a.v" }], 1, "C:\\p")).toHaveLength(1);   // names our project
});

test("a saved failed run, after the service restarted, opens its timing report at the slack line, and starts nothing", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1500, height: 1000 });
  project = await createProject(page, "E2E Evidence");
  record("passing", PASSED);                       // the successful build: its layout is opened at the end
  record("real-timing-failure", FAILED);           // the build that failed: a trimmed copy of the real failure
  await page.request.post(`${daemon.url}/api/v1/projects/open`, { data: { descriptorPath: project.descriptorPath } });
  const answered = await (await page.request.get(`${daemon.url}/api/v1/jobs/${FAILED}/evidence`)).json();
  expect(answered.line).toMatchObject({ number: 43, confidence: "exact" });

  // The service stops and starts again: nothing of the run is in its memory.
  daemon = await restart(daemon);
  await page.reload();
  await expect(page.getByTestId("project-switcher")).toContainText("E2E Evidence", { timeout: 30_000 });
  await expect.poll(async () => (await jobs(daemon)).some(job => job.startsWith(FAILED)), { timeout: 30_000 }).toBe(true);
  expect(await (await fetch(`${daemon.url}/api/v1/jobs/${FAILED}/evidence`)).json()).toEqual(answered);

  const review = await reviewOf(page, FAILED);
  const findings = review.getByRole("region", { name: "Findings with evidence" });
  await expect(findings).toContainText("Setup timing");
  await expect(findings).toContainText("Hold timing");
  await expect(findings).toContainText("Nothing is rerun");

  await worldAround(daemon, project, async () => {
    const loaded = reportLoaded(page, FAILED, "max_ss_100C_1v60/max.rpt");
    await findings.getByRole("button", { name: "Open evidence for Setup timing" }).click();
    await loaded;
    const header = evidenceHeader(page, "Setup timing");
    await expect(header).toBeVisible({ timeout: 30_000 });
    await expect(header).toContainText("Saved run Counter · ASIC build (1 ns clock) (asic-e2eevid00001)");
    await expect(header).toContainText("No tool is running and nothing was started");
    await expect(header).toContainText("Failing stage: Timing & power analysis · Setup timing (step Checker.SetupViolations)");
    await expect(header).toContainText("LibreLane says:");
    await expect(header).toContainText("Setup violations found in the following corners:");
    await expect(header).toContainText("* max_ss_100C_1v60");
    await expect(header).toContainText("Clock constraint: create_clock -name clk -period 1 [get_ports clk]");
    await expect(header).toContainText("1 ns clock, from the constraints file counter.sdc, line 7");
    await expect(header).toContainText("What to try: Lengthen the clock period");
    await expect(header.getByRole("status")).toHaveText("Highlighted line 43 of max.rpt.");
    await expect(header).toBeFocused();
    // The failing line is linked both ways: to the clock it was measured against, and back to the line.
    await expect(header.getByRole("button", { name: /^Open (constraint|clock setting)$/ })).toBeVisible();
    await expect(header.getByRole("button", { name: "Go to line 43" })).toBeVisible();
    // The report of THAT run (fetched above), its worst corner, with the slack line marked and in view.
    const row = await highlighted(page);
    expect(row.number).toBe("43");
    expect(row.text).toContain("-2.787961");
    expect(row.text).toContain("slack (VIOLATED)");
    await page.screenshot({ path: "test-results/open-evidence-timing-report.png" });
  });

  // The other failed finding of the run is one click away, from the header.
  await evidenceHeader(page, "Setup timing").getByRole("button", { name: "Open evidence for Hold timing" }).click();
  await expect(evidenceHeader(page, "Hold timing").getByRole("status")).toHaveText("Highlighted line 44 of min.rpt.");
  const hold = await highlighted(page);
  expect(hold.number).toBe("44");
  expect(hold.text).toContain("-1.136978");
});

test("asked over HTTP with no window open, the service starts no process at all, and the same answer comes every time", async () => {
  // The windows of the tests above are closed, so nothing polls the service and any new process would be the evidence's own.
  // (With a window open the page's readiness probes start short-lived processes of their own: the tests that drive the UI look
  // for the marks of a flow instead.)
  await new Promise(wait => setTimeout(wait, 1500));
  const ours = (list: Proc[]) => new Set(descendants(list, daemon.child.pid!).map(item => item.pid));
  const before = processList();
  const jobsBefore = await jobs(daemon);
  const answers: string[] = [];
  for (let again = 0; again < 3; again++) {
    for (const query of ["", "?step=73-checker-holdviolations"]) {
      const evidence = await fetch(`${daemon.url}/api/v1/jobs/${FAILED}/evidence${query}`);
      expect(evidence.status).toBe(200);
      answers.push(JSON.stringify(await evidence.json()));
    }
    expect((await fetch(`${daemon.url}/api/v1/jobs/${FAILED}/findings`)).status).toBe(200);
  }
  expect(new Set(answers.filter((_, index) => index % 2 === 0)).size).toBe(1);
  expect(new Set(answers.filter((_, index) => index % 2 === 1)).size).toBe(1);
  await new Promise(wait => setTimeout(wait, 1500));
  const known = ours(before);
  expect([...ours(processList())].filter(pid => !known.has(pid)), "new processes of the service").toEqual([]);
  expect(await jobs(daemon)).toEqual(jobsBefore);
});

test("the Problems dock opens the same evidence from the keyboard, and so does the failed stage of the pipeline panel", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1500, height: 1000 });
  await reopen(page);
  await page.keyboard.press("Control+Shift+M");
  const dock = page.getByLabel("Problems and runs");
  const row = dock.locator("li.problem").filter({ hasText: "LibreLane exited with code 2" });
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  const action = row.getByRole("button", { name: /^Open evidence for: Setup timing failed: LibreLane exited with code 2/ });
  await worldAround(daemon, project, async () => {
    await action.focus();
    await page.keyboard.press("Enter");
    const header = evidenceHeader(page, "Setup timing");
    await expect(header).toBeVisible({ timeout: 30_000 });
    await expect(header.getByRole("status")).toHaveText("Highlighted line 43 of max.rpt.");
    expect((await highlighted(page)).number).toBe("43");
  });
  // A finding of the passing run (a review item) has evidence as well; the passing run has no failure to open.
  await expect(dock.locator("li.problem").filter({ hasText: "Timing constraints" }).getByRole("button", { name: /^Open evidence/ })).toHaveCount(1);

  // The pipeline panel: the stage that failed carries the action.
  await openWorkflow(page, "Implement", "RTL to GDS pipeline");
  const panel = page.locator("section.pl-panel");
  await expect(panel).toBeVisible();
  await panel.locator(".pl-runbar select").selectOption(FAILED, { timeout: 15_000 });
  const stage = panel.locator('li[data-stage="timing"]');
  await expect(stage).toContainText("Failed", { timeout: 30_000 });
  await worldAround(daemon, project, async () => {
    await stage.getByRole("button", { name: "Open evidence for Timing & power analysis" }).click();
    await expect(evidenceHeader(page, "Setup timing").getByRole("status")).toHaveText("Highlighted line 43 of max.rpt.");
  });
  // No other stage of that run failed: no action there.
  await expect(panel.locator('li[data-stage="synthesis"] button[aria-label^="Open evidence"]')).toHaveCount(0);
});

test("a report whose line the tool's output does not name opens at the top and says so", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1500, height: 1000 });
  record("real-timing-failure", UNNAMED);
  // The recorded slack no longer appears in the report: nothing ties a line to the finding.
  const report = join(project.root, ".wafersmith", "runs", UNNAMED, "design", "runs", UNNAMED, "55-openroad-stapostpnr", "max_ss_100C_1v60", "max.rpt");
  writeFileSync(report, readFileSync(report, "utf-8").replace("-2.787961", "-2.780000"));
  await page.request.post(`${daemon.url}/api/v1/projects/open`, { data: { descriptorPath: project.descriptorPath } });
  await reopen(page);
  const review = await reviewOf(page, UNNAMED);
  await worldAround(daemon, project, async () => {
    const loaded = reportLoaded(page, UNNAMED, "max_ss_100C_1v60/max.rpt");
    await review.getByRole("region", { name: "Findings with evidence" }).getByRole("button", { name: "Open evidence for Setup timing" }).click();
    await loaded;
    const header = evidenceHeader(page, "Setup timing");
    await expect(header).toBeVisible({ timeout: 30_000 });
    await expect(header.getByRole("status")).toHaveText("Opened the report; the exact line could not be identified reliably.");
    await expect(header).toContainText("Saved run Counter · ASIC build (1 ns clock) (asic-e2enone00001)");
    await expect(header).toContainText("Clock constraint: create_clock -name clk -period 1 [get_ports clk]");
    await expect(page.locator(".evidence-editor .monaco-editor .view-lines")).toContainText("report_checks -path_delay max (Setup)");   // the top of the report
    await expect(page.locator(".evidence-line:visible")).toHaveCount(0);
    await page.screenshot({ path: "test-results/open-evidence-line-not-identified.png" });
  });
});

test("a finding whose run kept no report says so, and the successful run's layout still opens", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1500, height: 1000 });
  await reopen(page);
  // The failed run's reports and log are removed from disk: the finding is still listed, with a header and no report.
  // The reopened window may still be reading the report it had open, which Windows will not delete: ask again.
  const gone = join(project.root, ".wafersmith", "runs", UNNAMED, "design", "runs", UNNAMED);
  for (const entry of readdirSync(gone)) {
    if (/^\d+-/.test(entry) || entry === "flow.log") rmSync(join(gone, entry), { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
  mkdirSync(join(gone, "final"), { recursive: true });
  const review = await reviewOf(page, UNNAMED);
  await page.getByRole("button", { name: "Refresh saved evidence" }).click(); // a panel tool: it sits in the dock tab strip
  await review.getByRole("region", { name: "Findings with evidence" }).getByRole("button", { name: "Open evidence for Build failed" }).click();
  const header = evidenceHeader(page, "Build failed");
  await expect(header).toBeVisible({ timeout: 30_000 });
  await expect(header.getByRole("status")).toHaveText("No saved report belongs to this finding.");
  await expect(header).toContainText("NanoMuck build record says:");   // no step to quote: the build record's own sentence, not LibreLane's
  await expect(header).toContainText("LibreLane exited with code 2");

  // The successful build, afterwards: its real layout opens in the viewer.
  await openWorkflow(page, "Implement", "RTL to GDS pipeline");
  const panel = page.locator("section.pl-panel");
  await expect(panel).toBeVisible();
  await panel.locator(".pl-runbar select").selectOption(PASSED, { timeout: 15_000 });
  await worldAround(daemon, project, async () => {
    await panel.getByRole("button", { name: "View layout" }).click();
    const viewer = page.getByRole("region", { name: /Layout viewer: counter\.gds/ });
    await expect(viewer).toBeVisible({ timeout: 30_000 });
    // This service has no runtime, so the layers carry their numbers; with the process kit they carry its names (pipeline.spec.ts).
    await expect(viewer.getByRole("list", { name: "Layer list" })).toContainText("64/20", { timeout: 30_000 });
    await expect(viewer.getByRole("status")).toContainText("TINY");
    // The drawing is on the canvas (more than a blank background), and the layout is the saved run's own file.
    const canvas = viewer.locator("canvas.gds-canvas");
    await expect.poll(async () => canvas.evaluate((element: HTMLCanvasElement) => {
      const data = element.getContext("2d")!.getImageData(0, 0, element.width, element.height).data;
      const colours = new Set<number>();
      for (let index = 0; index < data.length; index += 4) colours.add((data[index] << 16) | (data[index + 1] << 8) | data[index + 2]);
      return colours.size;
    }), { timeout: 20_000 }).toBeGreaterThan(3);
  });
});
