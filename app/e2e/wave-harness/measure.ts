// The W2 manual measurements (W2-A8): the route spike and the large-trace runs, in real Chromium against a real service.
// Run by hand, never by `npm run e2e`:
//   node app/e2e/wave-harness/measure.ts --parts spike --out <json>
//   node app/e2e/wave-harness/measure.ts --parts big --route chunks --big <file.vcd> --out <json>
// To measure a proposed change of a module that belongs to another milestone before it is in the tree, set
// WAVE_HARNESS_OVERRIDE="model/store.ts=<replacement file>" (see harness.ts): the harness is built with that file instead.
// It starts its own services (ports 8923 and 8924, private profiles under work/wave-measure) and a harness server
// (8925), opens the harness from the Tauri origin `http://tauri.localhost` (a host rule maps it to the harness server, so the
// page is cross-origin to the service exactly as in the installed window) under the production Content-Security-Policy, and
// reads the renderer's peak working set from outside the process with PowerShell. Nothing of the owner's is touched.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { chromium, type Page } from "@playwright/test";
import { buildHarness, generate, listenHarness, productionCsp, rawUrl, repoRoot } from "./harness.ts";

const arg = (name: string, fallback?: string): string | undefined => {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : fallback;
};
const parts = (arg("parts", "spike") ?? "spike").split(",");
const route = (arg("route", "chunks") ?? "chunks") as "chunks" | "fetch";
const out = resolve(arg("out", join(repoRoot, "work/wave-measure/measure.json"))!);
const bigFile = arg("big", join(repoRoot, "work/wave-measure/chip-synthetic.vcd"))!;
// W8: `--engine msedge` drives the installed Edge, `--work` and `--ports a,b,harness` move the private folder and the ports.
const work = resolve(arg("work", join(repoRoot, "work/wave-measure/run"))!);
const [PORT_A, PORT_B, PORT_HARNESS] = arg("ports", "8923,8924,8925")!.split(",").map(Number) as [number, number, number];
const channel = arg("engine") === "msedge" ? { channel: "msedge" } : {};
const TOKEN = "0123456789abcdef".repeat(4);
const GIB = 1024 ** 3;
const python = join(repoRoot, ".venv", "Scripts", "python.exe");

function startService(port: number, token?: string): ChildProcess {
  const profile = join(work, `service-${port}`);
  mkdirSync(join(profile, "settings"), { recursive: true });
  return spawn(python, ["-m", "nanomuckd", "--port", String(port)], {
    cwd: repoRoot, stdio: "ignore", windowsHide: true,
    env: {
      ...process.env, NANOMUCK_WSL_DISTRO: "NanoMuck-e2e-not-installed", PYTHONPATH: join(repoRoot, "daemon"), LOCALAPPDATA: profile, NANOMUCK_SETTINGS_DIR: join(profile, "settings"),
      ...(token ? { NANOMUCK_TOKEN: token } : {}),
    },
  });
}

async function waitHealth(port: number): Promise<void> {
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/v1/health`)).ok) return; } catch { /* not yet */ }
    await new Promise((resolveWait) => setTimeout(resolveWait, 500));
  }
  throw new Error(`the service on ${port} did not start`);
}

/**
 * Peak working set (MiB) of the renderer processes that belong to the browser started with this user-data-dir: the browser
 * process is found by its command line, its descendants by parent id, and the largest `PeakWorkingSet64` of the renderers
 * is reported (a dedicated worker runs in its page's renderer, so the model, the builders and the window are all in it).
 */
function rendererPeak(userDataDir: string): { peakMiB: number; processes: number; all: string } {
  const script = `$d = '${userDataDir.replace(/'/g, "''")}'; $procs = @(Get-CimInstance Win32_Process); $b = $procs | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($d) -and -not $_.CommandLine.Contains('--type=') } | Select-Object -First 1; $ids = @($b.ProcessId); $grew = $true; while ($grew) { $grew = $false; foreach ($p in $procs) { if ($ids -contains $p.ParentProcessId -and -not ($ids -contains $p.ProcessId)) { $ids += $p.ProcessId; $grew = $true } } }; $m = 0; $n = 0; $all = @(); foreach ($p in $procs) { if ($ids -contains $p.ProcessId) { $q = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue; if ($q) { $type = if ($p.CommandLine -match '--type=([a-z-]+)') { $Matches[1] } else { 'browser' }; $all += ('{0}:{1}MiB' -f $type, [int]($q.PeakWorkingSet64 / 1MB)); if ($type -eq 'renderer') { $n++; if ($q.PeakWorkingSet64 -gt $m) { $m = $q.PeakWorkingSet64 } } } } }; Write-Output ('{0}|{1}|{2}' -f $m, $n, ($all -join ','))`;
  const [peak, count, all] = execFileSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8" }).trim().split("|");
  return { peakMiB: Math.round(Number(peak) / 1048576), processes: Number(count), all: all ?? "" };
}

async function withBrowser<T>(label: string, body: (page: Page) => Promise<T>): Promise<T & { rss: { peakMiB: number; processes: number; all: string }; browser: string }> {
  const userDataDir = join(work, `chromium-${label}-${Date.now()}`);
  const context = await chromium.launchPersistentContext(userDataDir, { ...channel, headless: true, args: [`--host-resolver-rules=MAP tauri.localhost 127.0.0.1:${PORT_HARNESS}`] });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto("http://tauri.localhost/__wave/index.html");
    await page.waitForFunction(() => Boolean((window as unknown as { waveHarness?: unknown }).waveHarness));
    const result = await body(page);
    return { ...result, rss: rendererPeak(userDataDir), browser: context.browser()?.version() ?? "" };
  } finally {
    await context.close();
    rmSync(userDataDir, { recursive: true, force: true });
  }
}

const run = (page: Page, spec: Record<string, unknown>) =>
  page.evaluate((s) => (window as unknown as { waveHarness: { run(spec: unknown): Promise<any> } }).waveHarness.run(s), spec);
const summary = (r: any) => ({
  state: r.state, error: r.error, headerMs: r.headerMs, doneMs: r.doneMs, firstByteMs: r.firstByteMs, longTasks: r.longTasks,
  maxInflight: r.stats.maxInflightBytes, changes: r.changes, modelBytes: r.modelBytes, bytes: r.bytes, declared: r.declared,
  limit: r.limit, times: r.times,
});

async function spike(files: { small: string; dir: string }, results: Record<string, unknown>): Promise<void> {
  const big = rawUrl(`http://127.0.0.1:${PORT_A}`, files.dir, basename(files.small));
  const withToken = rawUrl(`http://127.0.0.1:${PORT_B}`, files.dir, basename(files.small));
  const rows: Record<string, unknown>[] = [];
  const probe = await withBrowser("spike", async (page) => {
    for (let rep = 1; rep <= 3; rep++) {
      for (const which of (process.env.WAVE_ROUTES ?? "chunks,fetch").split(",") as ("chunks" | "fetch")[]) {
        for (const secured of [false, true]) {
          const r = await run(page, { url: secured ? withToken : big, name: "dense-10m.vcd", route: which, ...(secured ? { token: TOKEN } : {}) });
          rows.push({ rep, route: which, token: secured, ...summary(r) });
        }
      }
    }
    const refused = await run(page, { url: withToken, name: "dense-10m.vcd" });                 // the token is enforced: no header, no file
    const probes = await page.evaluate(async ([a, b, t]) => {
      const h = (window as any).waveHarness;
      return { plain: await h.rangeProbe(a), withToken: await h.rangeProbe(b, t) };
    }, [big, withToken, TOKEN] as const);
    return { refused: summary(refused), probes };
  });
  results.spike = { rows, refusedWithoutToken: probe.refused, rangeProbes: probe.probes, browser: probe.browser };
}

async function bigRuns(dir: string, results: Record<string, unknown>): Promise<void> {
  const url = rawUrl(`http://127.0.0.1:${PORT_A}`, dir, basename(bigFile));
  const stage: Record<string, unknown> = { route, file: basename(bigFile) };
  results.big = stage;
  const first = await withBrowser("big-limit", (page) => run(page, { url, name: "chip.vcd", route, options: { maxModelBytes: GIB }, stopAtLimit: true, wantKeys: 20000 }));
  stage.defaultBudgetLimit = { ...summary(first), limitAfterHeaderMs: first.times.limit - first.times.header, rss: first.rss };
  const keys: string[] = first.keys;
  const subset = keys.filter((_, i) => i % 20 === 0);
  stage.subsetSignals = { chosen: subset.length, declared: keys.length };
  const five = await withBrowser("big-subset", (page) => run(page, { url, name: "chip.vcd", route, options: { maxModelBytes: GIB, subset } }));
  stage.subset5Percent = { ...summary(five), rss: five.rss };
  const full = await withBrowser("big-full", (page) => run(page, { url, name: "chip.vcd", route, options: { maxModelBytes: 5 * GIB } }));
  stage.fullModel = { ...summary(full), rss: full.rss, bytesPerChange: full.modelBytes / full.changes, peakOverModel: full.rss.peakMiB * 1048576 / full.modelBytes };
}

async function main(): Promise<void> {
  mkdirSync(work, { recursive: true });
  const results: Record<string, unknown> = {
    date: new Date().toISOString(), machine: { cpus: cpus().length, totalMemGiB: Math.round(totalmem() / GIB * 10) / 10 }, parts, route,
  };
  const dir = join(work, "files");
  mkdirSync(dir, { recursive: true });
  const small = join(dir, "dense-10m.vcd");
  generate("dense-10m", small);
  await buildHarness(join(work, "harness"));
  const services = [startService(PORT_A), startService(PORT_B, TOKEN)];
  const csp = productionCsp(`http://127.0.0.1:${PORT_A} http://127.0.0.1:${PORT_B}`);
  const server = await listenHarness(join(work, "harness"), csp, PORT_HARNESS);
  try {
    await Promise.all([waitHealth(PORT_A), waitHealth(PORT_B)]);
    if (parts.includes("spike")) await spike({ small, dir }, results);
    if (parts.includes("big")) await bigRuns(dirname(bigFile), results);
  } finally {
    server.close();
    for (const service of services) service.kill();
    writeFileSync(out, JSON.stringify(results, null, 1));
    console.log(`written ${out}`);
  }
}

await main();
