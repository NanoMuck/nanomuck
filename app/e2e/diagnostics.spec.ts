import { chooseExample } from "./start-card";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { hostname, tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { openWorkflow, runCommand } from "./support";

// INS-8 (recovery) and UX-7 (every run offers its exact command), in the real UI against real daemons.
//
//   * An isolated service with a fresh profile (its own LOCALAPPDATA, and a Linux distribution that was never
//     installed) is the PC with a missing settings folder and no runtime. The repair panel offers the one fix that
//     can run from the app (recreate the folder), runs it after a confirmation, shows it in the log, and leaves the
//     setup to Runtime Setup. The bundle is previewed, saved into a folder that was typed, refused for the
//     folders it must not go to, and read back by Python: every digest in its manifest is right, and the user and
//     computer names of this PC are in none of its files. No repair is ever run against this PC's own profile.
//   * The default service of the e2e suite shows a recorded run's exact command in the RTL to GDS panel, the run
//     review and the results library, and copies it to the clipboard.
//
// The build under test is app/dist (run `npx vite build` first).

const repo = resolve(process.cwd(), "..");
const python = resolve(repo, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
const ISOLATED_PORT = 8804 + Number(process.env.SB_E2E_PORT_OFFSET ?? 0);
const COPY_PORT = 8805 + Number(process.env.SB_E2E_PORT_OFFSET ?? 0);

interface Daemon { url: string; profile: string; child: ChildProcess }

async function portIsFree(port: number): Promise<boolean> {
  return await new Promise<boolean>(done => {
    const probe = createConnection({ port, host: "127.0.0.1" });
    probe.once("connect", () => { probe.destroy(); done(false); });
    probe.once("error", () => done(true));
  });
}

async function startDaemon(port: number, environment: Record<string, string>): Promise<Daemon> {
  if (!(await portIsFree(port))) throw new Error(`Port ${port} is in use; the diagnostics tests need it for a service of their own.`);
  const profile = mkdtempSync(join(tmpdir(), "sb-diag-"));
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

let isolated: Daemon | undefined;
let copier: Daemon | undefined;
const scratch: string[] = [];
const scratchFolder = (prefix: string) => { const folder = mkdtempSync(join(tmpdir(), prefix)); scratch.push(folder); return folder; };

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  const noRuntime = { NANOMUCK_WSL_DISTRO: "NanoMuck-e2e-not-installed" };
  if (process.platform === "win32") isolated = await startDaemon(ISOLATED_PORT, noRuntime);
  copier = await startDaemon(COPY_PORT, noRuntime);          // a service of its own: the recorded run is written into a project of this test only
});
test.afterAll(() => {
  stopDaemon(isolated);
  stopDaemon(copier);
  for (const folder of scratch) { try { rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* left in the temp folder */ } }
});

/** Opens the diagnostics panel from the Tools menu, the way a person does. */
async function openFromTools(page: Page, item: RegExp): Promise<Locator> {
  await runCommand(page, item.source.replace(/^\^/, ""), "Tools");
  const dialog = page.getByRole("dialog", { name: "Diagnostics and repair" });
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  return dialog;
}

/** Every visible text of the panel whose contrast with its own background is under `minimum`:1 (WCAG AA is 4.5). Runs in the page. */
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
  for (const element of document.querySelectorAll(".dg-panel *")) {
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

// What Python reads back from a saved bundle: nothing here is trusted from the service's own answer.
const READ_BUNDLE = [
  "import hashlib, json, sys, zipfile",
  "path, *needles = sys.argv[1:]",
  "z = zipfile.ZipFile(path)",
  "names = sorted(z.namelist())",
  "manifest = json.loads(z.read([n for n in names if n.endswith('/manifest.json')][0]))",
  "mismatch = [e['name'] for e in manifest['entries'] if hashlib.sha256(z.read(e['name'])).hexdigest() != e['sha256']]",
  "blob = ' '.join(z.read(n).decode('utf-8', 'replace') for n in names).lower()",
  "print(json.dumps({'bad': z.testzip(), 'names': names, 'listed': sorted(e['name'] for e in manifest['entries']), 'mismatch': mismatch,",
  "                  'leaks': [n for n in needles if n and n.lower() in blob], 'network': manifest['network'], 'size': len(blob)}))",
].join("\n");

test("repair: a missing settings folder is recreated after a confirmation, logged and shown; setup stays the person's", async ({ page }) => {
  test.skip(!isolated, "The managed WSL runtime and its setup record are a Windows concept");
  const base = isolated!.url;
  const state = join(isolated!.profile, "NanoMuck");
  expect(existsSync(state)).toBe(false);                      // a fresh profile: nothing was ever recorded or created
  await page.setViewportSize({ width: 1300, height: 900 });
  await page.goto(`${base}/`);
  const dialog = await openFromTools(page, /^Diagnostics and repair/);

  // The plan says what is wrong, in order, and which fix runs from the app and which the person starts.
  const items = dialog.getByRole("list", { name: "Proposed fixes" });
  await expect(items).toBeVisible({ timeout: 60_000 });
  await expect(dialog.locator("[data-item]").first()).toHaveAttribute("data-item", "state-folder");
  const folderFix = dialog.locator('[data-item="state-folder"]');
  await expect(folderFix).toContainText("Recreate NanoMuck's settings folder");
  await expect(folderFix).toContainText("Can run from here");
  await expect(folderFix).toContainText("Loses nothing you saved.");
  await expect(folderFix).toContainText(state);
  const setupFix = dialog.locator('[data-item="resume-setup"]');
  await expect(setupFix).toContainText("You start it");
  await expect(setupFix.getByRole("button", { name: "Open Runtime Setup and choose Resume setup" })).toBeVisible();
  await expect(setupFix.getByRole("button", { name: /Run it|Recreate/ })).toHaveCount(0);   // never offered a button that runs setup
  await page.screenshot({ path: "test-results/diagnostics-plan.png" });

  // The service refuses what the plan did not offer, and a caller that is not the IDE. (This window's own request
  // carries the IDE's origin; a command-line client carries none.)
  const asked = (ids: string[]) => page.evaluate(async actionIds => {
    const response = await fetch("/api/v1/repair/run", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ actionIds, acknowledged: true }),
    });
    return { status: response.status, detail: ((await response.json()) as { detail: string }).detail };
  }, ids);
  const unknown = await asked(["delete-everything"]);
  expect(unknown.status).toBe(400);
  expect(unknown.detail).toContain("is not a repair this service runs");
  const guided = await asked(["resume-setup"]);
  expect(guided.status).toBe(409);
  expect(guided.detail).toContain("step you take yourself in Runtime Setup");
  const outsider = await page.request.post(`${base}/api/v1/repair/run`, { data: { actionIds: ["state-folder"], acknowledged: true } });
  expect(outsider.status()).toBe(403);                        // no Origin: a command-line client may read, not repair
  const foreign = await page.request.post(`${base}/api/v1/repair/run`, { data: { actionIds: ["state-folder"], acknowledged: true }, headers: { Origin: "https://evil.example" } });
  expect(foreign.status()).toBe(403);
  expect(existsSync(state)).toBe(false);                      // none of those changed anything

  // Run the fix: ask, read what it will do, confirm.
  await folderFix.getByRole("button", { name: "Recreate the folder" }).click();
  const confirm = folderFix.getByRole("group", { name: "Confirm: Recreate NanoMuck's settings folder" });
  await expect(confirm).toContainText("Create the empty folder");
  await expect(confirm).toContainText("Nothing else is created, changed or removed.");
  await expect(confirm.getByRole("button", { name: "Run it" })).toBeFocused();       // the keyboard lands on the decision
  expect(existsSync(state)).toBe(false);                      // asking is not running
  await confirm.getByRole("button", { name: "Run it" }).click();
  const result = dialog.getByRole("status").filter({ hasText: "Repair finished" });
  await expect(result).toContainText("Created", { timeout: 30_000 }); // a repair looks at the PC first: slow beside chip builds
  await expect(result).toContainText("Done");

  // On disk: the folder, its logs folder and the log of what was done.
  expect(existsSync(join(state, "logs"))).toBe(true);
  const log = JSON.parse(readFileSync(join(state, "repair-log.json"), "utf8")) as { schemaVersion: number; entries: { actionId: string; outcome: string; message: string; startedAt: string; finishedAt: string }[] };
  expect(log.schemaVersion).toBe(1);
  expect(log.entries).toHaveLength(1);
  expect(log.entries[0]).toMatchObject({ actionId: "state-folder", outcome: "done" });
  expect(log.entries[0].message).toContain("Created");
  expect(existsSync(join(state, "runtime-setup.json"))).toBe(false);                 // repair did not write a setup record

  // The plan was read again: the fixed item is gone, the setup is still the person's, the log is shown.
  await expect(dialog.locator('[data-item="state-folder"]')).toHaveCount(0, { timeout: 30_000 }); // the new plan looks at the PC first, as above
  await expect(setupFix).toBeVisible();
  await dialog.getByRole("button", { name: /^What repair has done on this PC \(1\)/ }).click();
  await expect(dialog.getByRole("list", { name: "Repair log, newest first" })).toContainText("Recreate NanoMuck's settings folder");
  // and the same entry is in the service's own plan answer
  const plan = await (await page.request.get(`${base}/api/v1/repair/plan`)).json() as { log: { actionId: string }[]; items: { id: string; canLoseData: boolean }[] };
  expect(plan.log.map(entry => entry.actionId)).toEqual(["state-folder"]);
  expect(plan.items.every(item => item.canLoseData === false)).toBe(true);
  // asking again is refused: there is nothing left to fix
  const again = await asked(["state-folder"]);
  expect(again.status).toBe(409);
  expect(again.detail).toContain("not in the repair plan now");

  // The fix that needs Runtime Setup opens Runtime Setup and starts nothing.
  await setupFix.getByRole("button", { name: "Open Runtime Setup and choose Resume setup" }).click();
  const setup = page.getByRole("dialog", { name: "Runtime setup" });
  await expect(setup).toBeVisible();
  await expect(setup.locator(".runtime-state strong")).toHaveText("not started");        // nothing was started, and nothing is
  expect(existsSync(join(state, "runtime-setup.json"))).toBe(false);
  await page.screenshot({ path: "test-results/diagnostics-repaired.png" });
});

test("bundle: a preview, a chosen folder, the folders it must not go to, and what is inside the saved zip", async ({ page }) => {
  test.skip(!isolated, "The managed WSL runtime and its setup record are a Windows concept");
  const base = isolated!.url;
  const requested: string[] = [];
  await page.setViewportSize({ width: 1300, height: 1000 });
  await page.goto(`${base}/`);
  const dialog = await openFromTools(page, /^Diagnostics bundle for a bug report/);
  await expect(dialog.getByRole("heading", { name: "Diagnostics bundle" })).toBeFocused();   // opened at the bundle
  await expect(dialog.locator("[data-network]")).toContainText("Nothing is sent anywhere");

  // Nothing is collected until it is asked for; then every entry is listed with what was replaced in it.
  await expect(dialog.getByRole("list", { name: "Bundle contents" })).toHaveCount(0);
  page.on("request", request => { requested.push(request.url()); });                // from here to the end: everything this window asks for
  await dialog.getByRole("button", { name: "Preview what would be saved" }).click();
  const contents = dialog.getByRole("list", { name: "Bundle contents" });
  await expect(contents).toBeVisible({ timeout: 90_000 });
  const rows = contents.locator("[data-entry]");
  await expect(rows).toHaveCount(12);
  for (const name of ["versions.json", "platform.json", "readiness.json", "doctor.json", "toolchains.json", "locks.json", "setup-record.json", "setup-log.txt", "jobs.json", "pipelines.json", "daemon-log.txt", "repair-log.json"]) {
    await expect(contents).toContainText(name);
  }
  await expect(dialog.locator('[data-entry="versions"] input[type="checkbox"]')).toBeChecked();
  await expect(dialog.locator('[data-entry="jobs"] input[type="checkbox"]')).toBeDisabled();       // no run was ever recorded here
  await expect(dialog.locator('[data-entry="jobs"]')).toContainText("Not in the bundle: No run records are known.");
  await expect(dialog.locator('[data-entry="repair-log"] input[type="checkbox"]')).toBeChecked();   // the first test's repair is in it
  await dialog.locator('[data-entry="versions"]').getByRole("button", { name: /^Show the redacted text/ }).click();
  await expect(dialog.getByLabel("Redacted text of versions.json")).toContainText("\"service\"");
  await dialog.getByRole("button", { name: "What is replaced, and what is not" }).click();
  await expect(dialog.getByRole("list", { name: "Redaction rules" })).toContainText("E-mail addresses");
  await expect(dialog.getByText("Redaction works by pattern and is not a guarantee", { exact: false }).first()).toBeVisible();
  await page.screenshot({ path: "test-results/diagnostics-preview.png" });

  // A person can leave an entry out.
  await dialog.locator('[data-entry="doctor"] input[type="checkbox"]').uncheck();
  await expect(dialog.getByRole("status").filter({ hasText: "can be saved" })).toContainText("ticked");

  // The folders a bundle must not go to are refused in the service's words, and nothing is written there.
  const folder = dialog.getByLabel("Folder to save the bundle in");
  const project = scratchFolder("sb-diag-project-");
  const protectedRuns = join(project, ".wafersmith", "runs");
  mkdirSync(protectedRuns, { recursive: true });
  const refusals: [string, RegExp][] = [
    [protectedRuns, /inside a project's \.wafersmith folder/],
    [join(isolated!.profile, "NanoMuck"), /installation or its settings/],
    [resolve(repo, "daemon", "nanomuckd"), /installation or its settings/],
  ];
  for (const [path, message] of refusals) {
    await folder.fill(path);
    await dialog.getByRole("button", { name: "Save bundle…" }).click();
    await expect(dialog.getByRole("alert").filter({ hasText: "could not be saved" })).toContainText(message);
  }
  expect(readdirNames(protectedRuns)).toEqual([]);
  expect(readdirNames(join(isolated!.profile, "NanoMuck")).filter(name => name.endsWith(".zip"))).toEqual([]);
  await folder.fill("Documents");                                                                    // not a whole path: said before any request
  await dialog.getByRole("button", { name: "Save bundle…" }).click();
  await expect(dialog).toContainText("Type the whole folder path, starting with a drive letter");

  // Save into a folder that was typed.
  const target = scratchFolder("sb-diag-out-");
  await folder.fill(target);
  await dialog.getByRole("button", { name: "Save bundle…" }).click();
  const saved = dialog.locator('[data-saved="true"]');
  await expect(saved).toBeVisible({ timeout: 60_000 });
  await expect(saved).toContainText("Next: Attach this file to your bug report.");
  const path = (await saved.locator("code").first().textContent())!;
  expect(path.startsWith(target)).toBe(true);
  expect(path).toMatch(/nanomuck-diagnostics-\d{8}T\d{6}Z\.zip$/);
  expect(existsSync(path)).toBe(true);
  expect(readFileSync(path).subarray(0, 2).toString("latin1")).toBe("PK");
  await page.screenshot({ path: "test-results/diagnostics-saved.png" });

  // What is inside, read back by a different program: every digest right, the ticked files only, no name of this PC.
  const found = JSON.parse(execFileSync(python, ["-I", "-c", READ_BUNDLE, path, userInfo().username, hostname()], { encoding: "utf-8" }).trim().split("\n").at(-1)!) as
    { bad: string | null; names: string[]; listed: string[]; mismatch: string[]; leaks: string[]; network: string; size: number };
  expect(found.bad).toBeNull();
  expect(found.mismatch).toEqual([]);
  const files = found.names.map(name => name.split("/").at(-1)!);
  expect(files).toContain("README.txt");
  expect(files).toContain("manifest.json");
  expect(files).toContain("versions.json");
  expect(files).toContain("repair-log.json");
  expect(files).not.toContain("doctor.json");                                                        // unticked
  expect(files).not.toContain("jobs.json");                                                          // nothing to save
  expect(found.listed.sort()).toEqual(found.names.filter(name => !name.endsWith("/manifest.json")).sort());
  expect(found.leaks, "this PC's user name or computer name in the bundle").toEqual([]);
  expect(found.network).toMatch(/^Nothing is sent anywhere/);

  // From the preview to the saved file, nothing left this window for any other address than the service's own.
  expect(requested.some(url => url.startsWith(`${base}/api/v1/diagnostics/export`))).toBe(true);
  const outside = requested.filter(url => !url.startsWith(base) && !url.startsWith("data:") && !url.startsWith("blob:"));
  expect(outside, "requests to anywhere but the service").toEqual([]);
});

function readdirNames(folder: string): string[] {
  try { return readdirSync(folder).sort(); } catch { return []; }
}

test("the panel is usable from the keyboard, readable in every theme and fits a phone-width window", async ({ page }) => {
  test.skip(!isolated, "The managed WSL runtime and its setup record are a Windows concept");
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto(`${isolated!.url}/`);
  const dialog = await openFromTools(page, /^Diagnostics and repair/);
  await expect(dialog.getByRole("list", { name: "Proposed fixes" })).toBeVisible({ timeout: 60_000 });

  // Keyboard only: Tab moves through every control of the panel in turn, each stop shows a focus ring, and Escape closes it.
  const stops = dialog.locator('button:not([disabled]), input:not([disabled]), [tabindex="0"]').filter({ visible: true });
  await expect.poll(() => stops.count()).toBeGreaterThanOrEqual(6);   // web-first: waits for the panel to finish rendering
  const count = await stops.count();
  await stops.first().focus();
  const reached: string[] = [];
  for (let step = 1; step < count; step++) {
    await page.keyboard.press("Tab");
    reached.push(await page.evaluate(() => {
      const element = document.activeElement as HTMLElement;
      const ring = getComputedStyle(element);
      return `${element.closest('[role="dialog"]') ? "in" : "OUT"}:${(element.getAttribute("aria-label") ?? element.textContent ?? "").trim().slice(0, 40)}:${ring.outlineStyle !== "none" && parseFloat(ring.outlineWidth) > 0 ? "ring" : "NO-RING"}`;
    }));
  }
  expect(reached.every(item => item.startsWith("in:") && item.endsWith(":ring")), reached.join(" | ")).toBe(true);

  // Every disclosure open and a preview made, so all the text is on screen; then measure it in each theme.
  for (const toggle of await dialog.locator(".dg-toggle").all()) await toggle.click();
  await dialog.getByRole("button", { name: "Preview what would be saved" }).click();
  await expect(dialog.getByRole("list", { name: "Bundle contents" })).toBeVisible({ timeout: 90_000 });
  for (const toggle of await dialog.locator(".dg-toggle").all()) { if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click(); }
  for (const theme of ["dark", "light", "contrast"]) {
    await page.evaluate(name => { document.documentElement.dataset.theme = name; }, theme);
    expect(await page.evaluate(textUnderContrast, 4.5), `text under 4.5:1 in the ${theme} theme`).toEqual([]);
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
  await page.screenshot({ path: "test-results/diagnostics-light.png" });
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // A narrow window: nothing scrolls sideways and the card stays inside the window.
  await page.setViewportSize({ width: 375, height: 812 });
  await openFromTools(page, /^Diagnostics and repair/);
  const fit = await page.evaluate(() => {
    const panel = document.querySelector(".dg-panel") as HTMLElement;
    const card = document.querySelector(".ui-modal")!.getBoundingClientRect();
    return { sideways: panel.scrollWidth - panel.clientWidth, left: card.left, right: card.right, width: window.innerWidth };
  });
  expect(fit.sideways).toBeLessThanOrEqual(0);
  expect(fit.left).toBeGreaterThanOrEqual(0);
  expect(fit.right).toBeLessThanOrEqual(fit.width);
});

test("the Repair button of the readiness check opens the repair plan, and Set up still opens Runtime Setup", async ({ page }) => {
  // This PC's runtime is not what is under test: the readiness answer is made up here (a runtime whose tools did not all
  // answer), so that the real window shows the real "Repair the runtime" button. The repair plan behind it is the real service's.
  const part = (id: string, label: string, state: string, summary: string, actions: unknown[] = []) => ({ id, label, state, summary, detail: "", evidence: [], actions });
  await page.route("**/api/v1/readiness?*", route => route.fulfill({
    json: {
      overall: "attention", ready: false, checkedAt: new Date().toISOString(), preflight: null,
      components: [
        part("app", "NanoMuck app", "ready", "Same build."), part("daemon", "Background service", "ready", "Running."),
        part("runtime", "Linux runtime (WSL2)", "attention", "The distribution is installed but not verified: 2 tools did not answer.", [
          { id: "runtime.repair", label: "Repair the runtime", kind: "repair", target: "runtime" },
          { id: "runtime.setup", label: "Set up the runtime", kind: "open_runtime_setup" },
        ]),
        part("tools", "Design tools", "ready", "All 10 tools answered."), part("pdk", "Process kit (PDK)", "ready", "Installed."),
      ],
    },
  }));
  await page.setViewportSize({ width: 1300, height: 900 });
  await page.goto(`${(isolated ?? copier)!.url}/`);
  const banner = page.getByRole("region", { name: "Setup", exact: true });
  await expect(banner).toContainText("Needs attention: Linux runtime (WSL2)", { timeout: 30_000 });

  // The banner's one next step is Repair: it opens the repair plan at its Repair section, not Runtime Setup.
  await banner.getByRole("button", { name: "Repair the runtime" }).click();
  const dialog = page.getByRole("dialog", { name: "Diagnostics and repair" });
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  await expect(dialog.getByRole("heading", { name: "Repair", exact: true })).toBeFocused();
  await expect(page.getByRole("dialog", { name: "Runtime setup" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close dialog" }).click();
  await expect(dialog).toHaveCount(0);

  // The same from the readiness panel itself; and its Set up button keeps opening Runtime Setup.
  await banner.getByRole("button", { name: "Details" }).click();
  const readiness = page.getByRole("dialog", { name: "Setup readiness" });
  await readiness.locator('[data-component="runtime"]').getByRole("button", { name: "Repair the runtime" }).click();
  await expect(page.getByRole("dialog", { name: "Diagnostics and repair" })).toBeVisible();
  await page.keyboard.press("Escape");
  await readiness.locator('[data-component="runtime"]').getByRole("button", { name: "Set up the runtime" }).click();
  await expect(page.getByRole("dialog", { name: "Runtime setup" })).toBeVisible();
});

// ------------------------------------------------------------------------------------------ UX-7

async function createProject(page: Page, base: string, name: string) {
  await page.goto(`${base}/`);
  await expect(page.getByRole("button", { name: "Create project" })).toBeEnabled({ timeout: 30_000 });
  await chooseExample(page, "counter");
  await page.getByLabel("Project name").fill(name);
  await page.locator(".path-input input").fill(scratchFolder("sb-copy-"));
  const response = page.waitForResponse(response => response.url().endsWith("/api/v1/projects") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Create project" }).click();
  return await (await response).json() as { root: string; descriptorPath: string };
}

test("every recorded run offers its exact command: the RTL to GDS panel, the run review and the results library", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.setViewportSize({ width: 1500, height: 1000 });
  const base = copier!.url;
  const project = await createProject(page, base, "E2E Copy Command");
  execFileSync(python, [join(repo, "scripts", "make_pipeline_fixture.py"), project.descriptorPath, "passing", "--id", "asic-e2ecopy00001"], { encoding: "utf-8" });
  await page.request.post(`${base}/api/v1/projects/open`, { data: { descriptorPath: project.descriptorPath } });
  await page.reload();
  await expect(page.getByTestId("project-switcher")).toContainText("E2E Copy Command", { timeout: 30_000 });

  // The RTL to GDS record: the command line used, quoted for the chosen shell, with a copy button.
  await openWorkflow(page, "Implement", "RTL to GDS pipeline");
  const panel = page.locator("section.pl-panel");
  await expect(panel).toBeVisible();
  const command = panel.locator("details", { hasText: "Command line used" });
  await command.locator("summary").click();
  const text = command.locator(".cc-text");
  await expect(text).toHaveText("librelane --flow Classic config.json");
  for (const shell of ["PowerShell", "bash"]) {
    await command.getByRole("button", { name: shell, exact: true }).click();
    await expect(command.getByRole("button", { name: shell, exact: true })).toHaveAttribute("aria-pressed", "true");
  }
  await command.getByRole("button", { name: /^Copy command as run for bash$/ }).click();
  await expect(command.getByRole("status")).toContainText("Copied the bash command.");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("librelane --flow Classic config.json");
  await page.screenshot({ path: "test-results/copy-command-pipeline.png" });

  // The run review: how the run was started, with the digest of its settings.
  await openWorkflow(page, "Inspect", "Run review · violations & reports");
  const review = page.getByRole("region", { name: "Historical run findings" });
  await expect(review).toBeVisible();
  const started = review.locator("details.cc-record");
  await expect(started).toHaveCount(1, { timeout: 30_000 });
  await started.locator("summary").click();
  await expect(started.locator(".cc-text")).toHaveText("librelane --flow Classic config.json");
  await expect(started).toContainText("Settings digest");
  await expect(started).toContainText("recorded a digest of its settings, not the settings");   // this fixture kept no configuration
  await started.getByRole("button", { name: /^Copy command as run for/ }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("librelane --flow Classic config.json");

  // The results library: every run lists how it was started.
  await openWorkflow(page, "Inspect", "Results library");
  const results = page.getByRole("complementary", { name: "Project results" });
  await expect(results).toBeVisible();
  await expect(results.locator(".result-run-navigation article details.cc-record")).toHaveCount(1, { timeout: 30_000 });
});
