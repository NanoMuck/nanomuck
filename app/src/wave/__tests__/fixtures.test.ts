import { describe, expect, it } from "vitest";
import {
  ANALOG_DIR, REAL_DIR, REPO_ROOT, VCD_DIR, analogBytes, fixtureBytes, loadManifest, realBytes,
  type ManifestFixture, type ManifestReal,
} from "../__fixtures__/load";

// Node built-ins have no types in this app's tsconfig (see ui/ui.tokens.test.ts); the test itself runs in Node.
// @ts-ignore
const { execFileSync } = await import("node:child_process");
// @ts-ignore
const { execPath } = await import("node:process");
// @ts-ignore
const { createHash, randomBytes } = await import("node:crypto");
// @ts-ignore
const { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } = await import("node:fs");
// @ts-ignore
const { tmpdir } = await import("node:os");
// @ts-ignore
const { join } = await import("node:path");
// @ts-ignore
const { pathToFileURL } = await import("node:url");

const GEN_VCD = `${REPO_ROOT}scripts/wave/gen-vcd.mjs`;
const GEN_CSV = `${REPO_ROOT}scripts/wave/gen-csv.mjs`;
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex") as string;

/** Regenerates with a generator script into a fresh temporary folder, runs `check`, removes the folder. */
function inTemp(check: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), `wave-gen-${randomBytes(4).toString("hex")}-`)) as string;
  try { check(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

function listFiles(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir) as string[]) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listFiles(full, `${prefix}${name}/`));
    else out.push(`${prefix}${name}`);
  }
  return out.sort();
}

describe("W0-A1 fixtures and manifest", () => {
  it("W0-A1: the 40 fixtures and manifest.json regenerate byte-identically from scripts/wave/gen-vcd.mjs", () => {
    inTemp((dir) => {
      execFileSync(execPath, [GEN_VCD, "fixtures", "--out", dir], { stdio: "pipe" });
      const fresh = listFiles(dir);
      expect(fresh).toEqual(listFiles(VCD_DIR));
      expect(fresh.filter((name) => name.endsWith(".vcd"))).toHaveLength(40);
      for (const name of fresh) expect(sha256(readFileSync(join(dir, name))), name).toBe(sha256(readFileSync(join(VCD_DIR, name))));
    });
  });

  it("W0-A1: counter_small.vcd (synthetic) regenerates byte-identically", () => {
    inTemp((dir) => {
      execFileSync(execPath, [GEN_VCD, "synthetic", "--out", dir], { stdio: "pipe" });
      expect(sha256(readFileSync(join(dir, "counter_small.vcd")))).toBe(sha256(realBytes("counter_small.vcd")));
    });
  });

  it("W0-A1: the analog fixtures and their manifest regenerate byte-identically from scripts/wave/gen-csv.mjs", () => {
    inTemp((dir) => {
      // The real slice is pinned, not generated: the manifest reads it from the output folder, so copy it over first.
      execFileSync(execPath, ["-e", `require("fs").copyFileSync(${JSON.stringify(join(ANALOG_DIR, "real-33col-2000rows.csv"))}, ${JSON.stringify(join(dir, "real-33col-2000rows.csv"))})`]);
      execFileSync(execPath, [GEN_CSV, "fixtures", "--out", dir], { stdio: "pipe" });
      const generated = listFiles(dir);
      expect(generated).toEqual(listFiles(ANALOG_DIR));
      for (const name of generated) expect(sha256(readFileSync(join(dir, name))), name).toBe(sha256(readFileSync(join(ANALOG_DIR, name))));
    });
  });

  it("W0-A1: every real fixture matches its SHA-256 pin and size, and the real folder stays within 250 KB", () => {
    const manifest = loadManifest();
    expect(manifest.real.map((real) => real.file).sort()).toEqual(["counter.vcd", "mv_accel.vcd", "qmac.vcd", "tiny8_cpu.vcd"]);
    for (const real of [...manifest.real, ...manifest.synthetic] as ManifestReal[]) {
      const bytes = realBytes(real.file);
      expect(bytes.length, `${real.file} size`).toBe(real.bytes);
      expect(sha256(bytes), `${real.file} sha256`).toBe(real.sha256);
      expect(real.path).toBe(`app/e2e/fixtures/wave/real/${real.file}`);
    }
    const total = (readdirSync(REAL_DIR) as string[]).reduce((sum, name) => sum + (statSync(join(REAL_DIR, name)).size as number), 0);
    expect(total).toBeLessThanOrEqual(250_000);
    // The trimmed mv_accel slice says what it is a slice of.
    const slice = manifest.real.find((real) => real.file === "mv_accel.vcd")!.slice!;
    expect(slice.fullBytes).toBe(2_726_476);
    expect(slice.cutBeforeTime).toBe("2375000");
  });

  it("W0-A1: the analog real slice and the generated analog files carry pins and synthetic labels", () => {
    const analog = JSON.parse(readFileSync(join(ANALOG_DIR, "manifest.json"), "utf8")) as {
      owner: string[]; fixtures: { file: string; bytes: number; sha256: string; synthetic: boolean }[]; real: { file: string; sha256: string; bytes: number; rows: number; columns: number }[];
    };
    for (const fixture of analog.fixtures) {
      expect(fixture.synthetic, `${fixture.file} is labelled synthetic`).toBe(true);
      expect(sha256(analogBytes(fixture.file)), fixture.file).toBe(fixture.sha256);
    }
    expect(analog.real).toHaveLength(1);
    const real = analog.real[0]!;
    expect(sha256(analogBytes(real.file))).toBe(real.sha256);
    expect([real.rows, real.columns]).toEqual([2000, 33]);
    // Recordings that could not be made are listed for the owner (Q18).
    expect(analog.owner.join(" ")).toMatch(/Icarus/);
    expect(analog.owner.join(" ")).toMatch(/ngspice/);
  });

  it("W0-A1: every manifest entry has legacyAgrees (a boolean)", () => {
    const manifest = loadManifest();
    const entries = [...manifest.fixtures, ...manifest.real, ...manifest.synthetic] as (ManifestFixture | ManifestReal)[];
    expect(entries).toHaveLength(40 + 4 + 1);
    for (const entry of entries) expect(typeof entry.legacyAgrees, entry.file).toBe("boolean");
  });

  it("W0-A1: defaultRows exist for exactly the six hand-written files and every row names a declared signal", () => {
    const manifest = loadManifest();
    const six = ["04-scopes-hier.vcd", "19-aliases.vcd", "counter.vcd", "mv_accel.vcd", "qmac.vcd", "tiny8_cpu.vcd"];
    expect(manifest.handWrittenDefaultRows).toEqual(six);
    const withRows = [...manifest.fixtures, ...manifest.real, ...manifest.synthetic].filter((entry) => entry.defaultRows !== undefined);
    expect(withRows.map((entry) => entry.file).sort()).toEqual(six);
    for (const entry of withRows) {
      expect(entry.handWritten, `${entry.file} says it is hand-written`).toBe(true);
      expect(entry.defaultRows!.length, `${entry.file} rows`).toBeGreaterThan(0);
      expect(entry.defaultRows!.length).toBeLessThanOrEqual(24);
      expect(entry.defaultRowsNote?.length ?? 0).toBeGreaterThan(10);
      const bytes = "expect" in entry ? fixtureBytes(entry.file) : realBytes(entry.file);
      const declared = declaredKeys(new TextDecoder().decode(bytes));
      for (const key of entry.defaultRows!) {
        expect(declared.has(key), `${entry.file}: ${key} is declared`).toBe(true);
        expect(key.startsWith(`${entry.defaultRowsScope}.`), `${entry.file}: ${key} is a direct signal of ${entry.defaultRowsScope}`).toBe(true);
        expect(key.slice(entry.defaultRowsScope!.length + 1).includes("."), `${key} has no deeper scope`).toBe(false);
      }
      expect(new Set(entry.defaultRows).size, `${entry.file} rows are distinct`).toBe(entry.defaultRows!.length);
    }
  });

  it("W0-A1: the expectations are internally consistent (declared signals, decimal times, ordered file-order changes)", () => {
    for (const fixture of loadManifest().fixtures) {
      const paths = fixture.expect.signals.map((signal) => (signal.s ? `${signal.s}.${signal.n}` : signal.n));
      for (const path of Object.keys(fixture.expect.changes)) expect(paths, `${fixture.file}: ${path}`).toContain(path);
      expect(fixture.expect.endTime, fixture.file).toMatch(/^\d+$/);
      for (const list of Object.values(fixture.expect.changes)) for (const [time] of list) expect(time).toMatch(/^\d+$/);
      expect(typeof fixture.legacyAgrees).toBe("boolean");
    }
  });

  it("W0-A1: the large generators are seeded: the same seed gives the same bytes, another seed other bytes", async () => {
    const generators = await import(/* @vite-ignore */ pathToFileURL(GEN_VCD).href) as {
      generateDense(out: string, options: { changes: number; seed: number }): { bytes: number; changes: number };
      generateGrid(out: string, options: { signals: number; steps: number; seed: number }): { bytes: number };
      generateHeader(out: string, options: { signals: number; perScope: number }): { bytes: number; signals: number };
    };
    inTemp((dir) => {
      const run = (name: string, seed: number) => { generators.generateDense(join(dir, name), { changes: 3000, seed }); return sha256(readFileSync(join(dir, name))); };
      const a = run("a.vcd", 1), b = run("b.vcd", 1), c = run("c.vcd", 2);
      expect(a).toBe(b);
      expect(a).not.toBe(c);
      expect(generators.generateGrid(join(dir, "grid.vcd"), { signals: 20, steps: 30, seed: 3 }).bytes).toBeGreaterThan(1000);
      const header = generators.generateHeader(join(dir, "header.vcd"), { signals: 2000, perScope: 100 });
      expect(header.signals).toBe(2000);
      expect(declaredKeys(readFileSync(join(dir, "header.vcd"), "utf8")).size).toBe(2000);
    });
  });
});

/** Keys (`scope.path.name range`) of every `$var` of a VCD header, by a small token scan independent of any parser. */
function declaredKeys(text: string): Set<string> {
  const tokens = text.split(/\s+/).filter(Boolean);
  const scopes: string[] = [];
  const keys = new Set<string>();
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token === "$enddefinitions") break;
    if (token === "$scope") scopes.push(tokens[i + 2]!);
    else if (token === "$upscope") scopes.pop();
    else if (token === "$var") {
      const name = tokens[i + 4]!;
      const range = tokens[i + 5] !== "$end" ? ` ${tokens[i + 5]}` : "";
      keys.add(`${[...scopes, name].join(".")}${range}`);
    }
  }
  return keys;
}
