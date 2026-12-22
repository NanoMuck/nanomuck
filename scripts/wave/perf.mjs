// W8 (docs/WAVEFORM_V2.md 6.3 item 4 and 7.7): re-measures the waveform budgets in a chosen engine and writes a record, compared
// with the last one. It gates nothing: the counters and sizes gate in `npm test`, the timings in `npm run e2e`.
//
//   cd app && npm run build && npm run perf:wave -- [--engine msedge|chromium] [--parts unit,browser,big]
//       [--big <trace.vcd of about 2.3 GB>] [--work <private folder>] [--port 8931] [--out docs/evidence/wave-perf-<date>.json]
//
// unit    the millisecond figures of B12, B18 and B21, from the unit tests that count them
// browser B1-B3, B7-B11, B14, B15, B17 and B20 from the browser tests, and the frame figures of B9 and B9b (wave-perf.spec.ts)
// big     B4 and B5 on one large trace (e2e/wave-harness/measure.ts); without --big it is skipped
//
// `--engine msedge` drives the installed Edge (the Chromium the installed WebView2 runtime shares) over CDP with a private,
// temporary user-data folder; the installed NanoMuck is never launched. Private profile, ports 8920-8939 only (never
// 8765), and the managed Linux distribution is pointed at one that does not exist.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { cpus, tmpdir, totalmem } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const app = join(root, "app");
const arg = (name, fallback) => { const at = process.argv.indexOf(`--${name}`); return at >= 0 ? process.argv[at + 1] : fallback; };
const engine = arg("engine", "msedge");
const parts = arg("parts", "unit,browser").split(",");
const work = resolve(arg("work", join(tmpdir(), "sb-wave-perf")));
const today = new Date();
const date = [today.getFullYear(), today.getMonth() + 1, today.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
const out = resolve(arg("out", join(root, "docs", "evidence", `wave-perf-${date}.json`)));
const big = arg("big");
const port = Number(arg("port", "8931"));
if (!["msedge", "chromium"].includes(engine)) throw new Error(`--engine is msedge or chromium, not ${engine}`);
if (!(port >= 8921 && port <= 8935)) throw new Error("--port is 8921 to 8935: the run also uses the ports around it, all inside 8920-8939");

mkdirSync(work, { recursive: true });
const browsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(process.env.LOCALAPPDATA ?? "", "ms-playwright");
const env = {
  ...process.env, PLAYWRIGHT_BROWSERS_PATH: browsersPath, LOCALAPPDATA: join(work, "lad"), NANOMUCK_SETTINGS_DIR: join(work, "profile", "settings"),
  SB_E2E_PROFILE: join(work, "profile"), SB_E2E_PORT: String(port), SB_E2E_STANDIN_PORT: String(port - 1), SB_E2E_PORT_OFFSET: "126",
  NANOMUCK_WSL_DISTRO: "NanoMuck-e2e-not-installed", PYTHONPATH: join(root, "daemon"),
};
delete env.SB_E2E_REAL_TOOLS;
process.env.PLAYWRIGHT_BROWSERS_PATH = browsersPath;
const appRequire = createRequire(join(app, "package.json"));
const { chromium } = appRequire("@playwright/test");
/** A tool's command line script, wherever npm put the package. */
const tool = (pkg, script) => [app, root].map((base) => join(base, "node_modules", pkg, script)).find((path) => existsSync(path)) ?? join(dirname(appRequire.resolve(`${pkg}/package.json`)), script);
const plain = (text) => text.replace(/\u001b\[[0-9;]*m/g, "").trim();

async function versions() {
  const seen = {};
  for (const [name, options] of [["playwrightChromium", {}], ["installedEdge", { channel: "msedge" }]]) {
    try {
      const browser = await chromium.launch(options);
      const page = await browser.newPage();
      await page.route("http://127.0.0.1:9/**", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
      await page.goto("http://127.0.0.1:9/");
      seen[name] = { version: browser.version(), deviceMemory: await page.evaluate(() => navigator.deviceMemory ?? null), hardwareConcurrency: await page.evaluate(() => navigator.hardwareConcurrency) };
      await browser.close();
    } catch (error) { seen[name] = { error: String(error).split("\n")[0] }; }
  }
  const runtime = "C:/Program Files (x86)/Microsoft/EdgeWebView/Application";
  seen.installedWebView2 = existsSync(runtime) ? readdirSync(runtime).filter((entry) => /^\d+\./.test(entry)) : [];
  return seen;
}

function unit() {
  const log = join(work, "unit-budgets.log");
  rmSync(log, { force: true });
  const run = spawnSync(process.execPath, [tool("vitest", "vitest.mjs"), "run", "src/wave/__tests__/digital-budgets.test.tsx", "src/wave/__tests__/window-stats.test.ts"],
    { cwd: app, env: { ...env, W4_BUDGET_LOG: log }, encoding: "utf8" });
  const records = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => {
    const [, id, json] = /^W4-BUDGET (\S+) (.*)$/.exec(line) ?? [];
    return { id, ...JSON.parse(json ?? "{}") };
  }) : [];
  const printed = `${run.stdout}\n${run.stderr}`.split("\n").map(plain).filter((line) => /\bB(6|12|16|18|21)\b.* ms/.test(line));
  return { exit: run.status, records, printed };
}

function browserBudgets() {
  const config = join(app, "playwright.perf.tmp.config.ts");
  const report = join(work, `report-${engine}.json`);
  const channel = engine === "msedge" ? 'channel: "msedge" as const, ' : "";
  writeFileSync(config, `import base from "./playwright.config";\nexport default { ...base, use: { ...base.use, ${channel}} };\n`);
  try {
    const specs = ["beginner", "limits", "theme", "analog", "export", "persist", "perf"].map((name) => `e2e/wave-${name}.spec.ts`);
    const wanted = "S-BEG step 1|W2-A7: an 18 MB|W2-A7: a 186 MB|W2-A7: a cancel|W2-A7: a 200,000|W3a-A6: both canvases|W3a-B9|W5a-A6|W6-A5 the PNG|W6-A5 CSV of 1,000,000|W6-A4 a re-run|W8-A3";
    const run = spawnSync(process.execPath, [tool("@playwright/test", "cli.js"), "test", "-c", config, ...specs, "-g", wanted,
      "--workers=1", "--reporter=json", `--output=${join(work, "results")}`], { cwd: app, env: { ...env, PLAYWRIGHT_JSON_OUTPUT_NAME: report, SB_WAVE_PERF_FULL: "1" }, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    const tests = [];
    const walk = (suite) => {
      for (const spec of suite.specs ?? []) for (const test of spec.tests) {
        const last = test.results.at(-1);
        tests.push({
          title: spec.title, status: last?.status ?? "none", retries: test.results.length - 1,
          measured: (test.annotations ?? []).concat(last?.annotations ?? []).filter((note) => note.type === "measured").map((note) => note.description),
          printed: (last?.stdout ?? []).flatMap((entry) => (entry.text ?? "").split("\n")).map(plain).filter((line) => /\bB\d+\b/.test(line)),
          ...(last?.status === "passed" || !last?.error ? {} : { error: plain(last.error.message ?? "").split("\n").slice(0, 6).join(" | ") }),
        });
      }
      for (const child of suite.suites ?? []) walk(child);
    };
    if (existsSync(report)) for (const suite of JSON.parse(readFileSync(report, "utf8")).suites) walk(suite);
    for (const entry of tests) entry.measured = [...new Set(entry.measured)];
    return { exit: run.status, tests, ...(tests.length ? {} : { error: plain(`${run.stderr}\n${run.stdout}`).slice(-2000) }) };
  } finally { rmSync(config, { force: true }); }
}

function bigRuns() {
  const report = join(work, `big-${engine}.json`);
  const run = spawnSync(process.execPath, [join(app, "e2e", "wave-harness", "measure.ts"), "--parts", "big", "--route", "chunks", "--big", resolve(big), "--out", report,
    "--engine", engine, "--work", join(work, "big"), "--ports", `${port + 2},${port + 3},${port + 4}`], { cwd: app, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return existsSync(report) ? { exit: run.status, file: basename(big), ...JSON.parse(readFileSync(report, "utf8")).big } : { exit: run.status, error: plain(`${run.stderr}\n${run.stdout}`).slice(-2000) };
}

/** The numbers that are compared from record to record: milliseconds of the unit figures, the frames and the large trace. */
function metrics(record) {
  const found = {};
  for (const entry of record.unit?.records ?? []) for (const [key, value] of Object.entries(entry)) if (/ms$/i.test(key) && typeof value === "number") found[`${entry.id}.${key}`] = value;
  for (const test of record.browser?.tests ?? []) for (const line of test.measured) {
    if (line.startsWith("metrics ")) Object.assign(found, JSON.parse(line.slice(8)));
  }
  for (const name of ["subset5Percent", "fullModel"]) if (typeof record.big?.[name]?.doneMs === "number") found[`B5.${name}.doneMs`] = record.big[name].doneMs;
  return found;
}

const record = {
  date: new Date().toISOString(), commit: execFileSync("git", ["-C", root, "log", "-1", "--format=%h"]).toString().trim(), engine, parts,
  machine: { cpu: cpus()[0]?.model, threads: cpus().length, memoryGiB: Math.round((totalmem() / 1024 ** 3) * 10) / 10 }, versions: await versions(),
};
// A run of some parts keeps the others of today's record of the same engine and commit.
const same = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : null;
if (same && same.engine === engine) for (const part of ["unit", "browser", "big"]) if (!parts.includes(part) && same[part]) record[part] = { ...same[part], commit: same[part].commit ?? same.commit };
if (parts.includes("unit")) record.unit = unit();
if (parts.includes("browser")) record.browser = browserBudgets();
if (parts.includes("big") && big) record.big = bigRuns();
record.metrics = metrics(record);

const earlier = readdirSync(dirname(out)).filter((name) => /^wave-perf-.*\.json$/.test(name) && resolve(dirname(out), name) !== out).sort().at(-1);
if (earlier) {
  const before = JSON.parse(readFileSync(join(dirname(out), earlier), "utf8"));
  record.comparedWith = { file: earlier, engine: before.engine };
  record.regressions = Object.entries(record.metrics).filter(([key, value]) => before.metrics?.[key] > 0 && value > 1.3 * before.metrics[key])
    .map(([key, value]) => ({ key, before: before.metrics[key], now: value }));
}
writeFileSync(out, `${JSON.stringify(record, null, 1)}\n`);
const failed = (record.browser?.tests ?? []).filter((test) => test.status !== "passed");
console.log(JSON.stringify({ out, engine, versions: record.versions, unitExit: record.unit?.exit, browserExit: record.browser?.exit, tests: record.browser?.tests?.length,
  notPassed: failed.map((test) => `${test.status}: ${test.title}`), bigExit: record.big?.exit, metrics: record.metrics, regressions: record.regressions ?? "no earlier record" }, null, 1));
