/**
 * Loaders and types for the waveform fixtures (milestone W0). Tests of every later milestone read the 40 synthetic VCD
 * fixtures, the pinned real files and `manifest.json` through this module; they never re-implement the file layout.
 *
 * The files are produced by `scripts/wave/gen-vcd.mjs` and `scripts/wave/gen-csv.mjs`: `fixtures.test.ts` regenerates
 * them and compares bytes, so a hand edit of a fixture fails the test. Node only (the tests run in Node).
 */

// Node built-ins have no types in this app's tsconfig (see ui/ui.tokens.test.ts); the tests themselves run in Node.
// @ts-ignore
const { readFileSync, existsSync } = await import("node:fs");
// @ts-ignore
const { fileURLToPath } = await import("node:url");

const here = new URL("./", import.meta.url);

/** `app/src/wave/__fixtures__/vcd/` */
export const VCD_DIR: string = fileURLToPath(new URL("vcd/", here));
/** `app/e2e/fixtures/wave/real/`: the pinned real VCD files and the generated counter_small. */
export const REAL_DIR: string = fileURLToPath(new URL("../../../e2e/fixtures/wave/real/", here));
/** `app/e2e/fixtures/wave/analog/` */
export const ANALOG_DIR: string = fileURLToPath(new URL("../../../e2e/fixtures/wave/analog/", here));
/** The repository root, for the generator scripts. */
export const REPO_ROOT: string = fileURLToPath(new URL("../../../../", here));

export interface ExpectSignal {
  /** Scope path. */
  s: string;
  /** Leaf name. */
  n: string;
  /** Declared var type. */
  t: string;
  /** Width. */
  w: number;
  /** Range text `msb:lsb` when declared. */
  r?: string;
}

/** Ground truth of one fixture: every change in FILE order with its exact decimal time and canonical value. */
export interface Expect {
  timescale: string | null;
  endTime: string;
  signals: ExpectSignal[];
  changes: Record<string, [time: string, value: string][]>;
  issues?: string[];
  hex?: Record<string, string[]>;
  exactTimes?: boolean;
  [more: string]: unknown;
}

export interface ManifestFixture {
  file: string;
  title: string;
  severity: string;
  tags: string[];
  notes: string;
  /** The legacy oracle reproduces `expect`, apart from the cosmetic range in the name. */
  legacyAgrees: boolean;
  legacyDifferences?: string[];
  legacyCosmetic?: string[];
  /** Hand-written SIG-13 rows (keys: path + range text); present on six entries. */
  defaultRows?: string[];
  defaultRowsScope?: string;
  defaultRowsDirect?: number;
  defaultRowsNote?: string;
  handWritten?: boolean;
  expect: Expect;
}

export interface ManifestReal {
  file: string;
  /** Repository-relative path. */
  path: string;
  synthetic: boolean;
  origin: string;
  use: string;
  slice?: { fullBytes: number; fullSha256: string; cutBeforeTime: string; recipe: string };
  bytes: number;
  sha256: string;
  producer: string | null;
  timescale: string | null;
  declared: number;
  ids: number;
  /** Value-change records of the body, counted by an independent tokenizer (aliases count once per record). */
  changeRecords: number;
  endTime: string;
  legacyAgrees: boolean;
  legacyDifferences?: string[];
  defaultRows?: string[];
  defaultRowsScope?: string;
  defaultRowsDirect?: number;
  defaultRowsNote?: string;
  handWritten?: boolean;
}

export interface Manifest {
  version: number;
  generated: string;
  policy: Record<string, unknown>;
  /** The six entries whose `defaultRows` were written by hand. */
  handWrittenDefaultRows: string[];
  fixtures: ManifestFixture[];
  real: ManifestReal[];
  synthetic: ManifestReal[];
}

export function loadManifest(): Manifest {
  return JSON.parse(readFileSync(`${VCD_DIR}manifest.json`, "utf8")) as Manifest;
}

/** The bytes of a synthetic fixture (`01-icarus-style.vcd`). */
export function fixtureBytes(file: string): Uint8Array {
  return new Uint8Array(readFileSync(`${VCD_DIR}${file}`));
}

/** The bytes of a real or generated file in `app/e2e/fixtures/wave/real/`. */
export function realBytes(file: string): Uint8Array {
  return new Uint8Array(readFileSync(`${REAL_DIR}${file}`));
}

export function analogBytes(file: string): Uint8Array {
  return new Uint8Array(readFileSync(`${ANALOG_DIR}${file}`));
}

export function fileExists(absolutePath: string): boolean {
  return existsSync(absolutePath) as boolean;
}

/** UTF-8 text of a byte array, with a byte order mark removed (what `response.text()` gives the legacy viewer). */
export function textOf(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { ignoreBOM: false }).decode(bytes).replace(/^﻿/, "");
}
