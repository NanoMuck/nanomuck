import { describe, expect, it } from "vitest";
import { fixtureBytes, loadManifest } from "../__fixtures__/load";
import type { Radix, Store } from "../model/types";
import { declCount } from "../model/packed";
import {
  MAX_DECIMAL_BITS, RADIX_CYCLE, bitState, canonicalText, decimalAllowed, defaultRadix, formatReal, formatValue, nextRadix, parseNamesJson, parseNamesTable, unknownKind,
} from "../query/radix";
import { mustModel, parseChunked, parseText } from "./support";

/** A one-signal model of `width` bits holding `values` (canonical text, most significant bit first). */
function vector(width: number, values: string[]): { store: Store } {
  const lines = ["$timescale 1ns $end", "$scope module t $end", `$var wire ${width} ! v${width > 1 ? ` [${width - 1}:0]` : ""} $end`, "$upscope $end", "$enddefinitions $end"];
  values.forEach((value, i) => lines.push(`#${i}`, width > 1 ? `b${value} !` : `${value}!`));
  const model = mustModel(parseText(lines.join("\n")));
  return { store: model.stores[0]! };
}

const printable = (code: number) => (code >= 32 && code < 127 ? String.fromCharCode(code) : ".");

/** Independent expectation of the text of a value in a radix, from its canonical bit string. */
function expectation(bits: string, radix: Radix): string {
  const width = bits.length;
  const unknown = /[^01]/.test(bits);
  const group = (size: number) => {
    // Digits are cut from the least significant end; the top one has only the bits the value has (no padding is judged).
    const chunks: string[] = [];
    for (let end = width; end > 0; end -= size) chunks.unshift(bits.slice(Math.max(0, end - size), end));
    let out = "";
    for (const chunk of chunks) {
      if (!/[^01]/.test(chunk)) out += parseInt(chunk, 2).toString(16).toUpperCase();
      else if (/^(.)\1*$/.test(chunk) && chunk[0] !== "0" && chunk[0] !== "1") out += chunk[0];
      else out += /[^01z]/.test(chunk) ? "X" : "Z";
    }
    return out;
  };
  switch (radix) {
    case "hex": return `0x${group(4)}`;
    case "oct": return `0o${group(3)}`;
    case "bin": return `0b${bits}`;
    case "udec": return unknown ? "x" : BigInt(`0b${bits}`).toString();
    case "sdec": {
      if (unknown) return "x";
      const value = BigInt(`0b${bits}`);
      return (bits[0] === "1" ? value - (BigInt(1) << BigInt(width)) : value).toString();
    }
    default: {
      if (unknown) return "x";
      const padded = bits.padStart(Math.ceil(width / 8) * 8, "0");
      let out = "";
      for (let at = 0; at < padded.length; at += 8) out += printable(parseInt(padded.slice(at, at + 8), 2));
      return out;
    }
  }
}

const WIDTHS = [...Array.from({ length: 70 }, (_, i) => i + 2), 96, 127, 128, 129, 200, 255, 256, 257, 300, 512, 1000, 1024];
const RADIXES: Radix[] = ["hex", "udec", "sdec", "bin", "oct", "ascii"];

function samples(width: number): string[] {
  const alternate = Array.from({ length: width }, (_, i) => ((i + 1) % 2 === 0 ? "1" : "0")).join("");
  const out = [alternate, "1".repeat(width), "0".repeat(width), "x".repeat(width), "z".repeat(width), `1${"0".repeat(width - 1)}`, `${"0".repeat(width - 1)}1`];
  if (width >= 4) {
    out.push(`x${"0".repeat(width - 2)}z`, `${"1".repeat(width - 1)}x`, `z${"1".repeat(width - 1)}`);
    out.push(`${"01".repeat(Math.ceil(width / 2)).slice(0, width - 4)}1x0z`);
  }
  return out;
}

describe("W1a-A8: radix formatting (FMT-01, FMT-02, FMT-05)", () => {
  it("W1a-A8 widths 2 to 1,024 in every radix with x and z equal an independent expectation", () => {
    for (const width of WIDTHS) {
      const values = samples(width);
      const { store } = vector(width, values);
      expect(store.n, `width ${width}`).toBe(values.length);
      values.forEach((bits, i) => {
        expect(canonicalText(store, width, i), `${width} canonical`).toBe(bits);
        for (const radix of RADIXES) {
          const decimal = (radix === "udec" || radix === "sdec") && !decimalAllowed(width);
          const want = decimal ? expectation(bits, "hex") : expectation(bits, radix);
          expect(formatValue(store, width, i, radix), `${width} ${radix} ${bits.slice(0, 12)}`).toBe(want);
        }
      });
    }
  });

  it("W1a-A8 a width-1 row is a scalar: every radix shows the state character", () => {
    const { store } = vector(1, ["0", "1", "x", "z"]);
    for (const radix of [...RADIXES, undefined]) expect([0, 1, 2, 3].map((i) => formatValue(store, 1, i, radix))).toEqual(["0", "1", "x", "z"]);
  });

  it("W1a-A8 the examples of FMT-01: 0xFB reads 0xFB, 0b11111011, 251, -5, 0o373 and a dot; a 2-bit bus reads 0x1", () => {
    const { store } = vector(8, ["11111011"]);
    expect(RADIXES.map((radix) => formatValue(store, 8, 0, radix))).toEqual(["0xFB", "251", "-5", "0b11111011", "0o373", "."]);
    const two = vector(2, ["01"]).store;
    expect(formatValue(two, 2, 0, "hex")).toBe("0x1");
    expect(formatValue(two, 2, 0, undefined)).toBe("0x1");
    const word = vector(32, ["01000001010000100100001101000100"]).store;
    expect(formatValue(word, 32, 0, "ascii")).toBe("ABCD");
  });

  it("W1a-A8 fixture 11: a fully unknown nibble reads x or z, a partly unknown one X or Z", () => {
    const model = mustModel(parseChunked(fixtureBytes("11-values-xz.vcd"), 1 << 20));
    const bus = model.stores[0]!;
    const text = (i: number, radix: Radix) => formatValue(bus, 8, i, radix);
    expect(text(0, "hex")).toBe("0xxx");
    expect(text(1, "hex")).toBe("0xzz");
    expect(text(3, "hex"), "0000010x").toBe("0x0X");
    expect(text(4, "hex"), "xxxxxx01").toBe("0xxX");
    expect(text(5, "hex"), "zzzzzzz1").toBe("0xzZ");
    expect(text(6, "hex"), "xxxxxx1z").toBe("0xxX");
    for (const i of [0, 1, 3, 4, 5, 6]) for (const radix of ["udec", "sdec", "ascii"] as Radix[]) expect(text(i, radix)).toBe("x");
    expect(text(6, "bin")).toBe("0bxxxxxx1z");
    expect(unknownKind(bus, 8, 0)).toBe(1);
    expect(unknownKind(bus, 8, 1)).toBe(2);
    expect(unknownKind(bus, 8, 2)).toBe(0);
    expect(unknownKind(bus, 8, 6)).toBe(1);
    expect([0, 1, 2, 3, 4, 5, 6, 7].map((bit) => bitState(bus, 8, 6, bit))).toEqual([3, 1, 2, 2, 2, 2, 2, 2]);
  });

  it("W1a-A8 fixture 32: the VHDL states are kept per bit in every radix", () => {
    const model = mustModel(parseChunked(fixtureBytes("32-ghdl-std-logic.vcd"), 1 << 20));
    const d = model.stores[1]!;
    // uuuuuuuu xxxxxxxx 01010101 zzzzzzzz wwwwwwww llhhllhh --------
    expect([0, 1, 2, 3, 4, 5, 6].map((i) => canonicalText(d, 8, i))).toEqual(["uuuuuuuu", "xxxxxxxx", "01010101", "zzzzzzzz", "wwwwwwww", "llhhllhh", "--------"]);
    expect(formatValue(d, 8, 0, "hex")).toBe("0xuu");
    expect(formatValue(d, 8, 4, "hex")).toBe("0xww");
    expect(formatValue(d, 8, 5, "hex"), "weak levels are not numbers").toBe("0xXX");
    expect(formatValue(d, 8, 6, "hex")).toBe("0x--");
    expect(formatValue(d, 8, 5, "bin")).toBe("0bllhhllhh");
    expect(formatValue(d, 8, 5, "udec")).toBe("x");
    expect(unknownKind(d, 8, 0)).toBe(1);
  });

  it("W1a-A8 no code path converts an unknown value to 0: every fixture, every change, every radix", () => {
    // The real 4-state recording (an Icarus counter) could not be made on this PC; fixtures 11 and 32 are the 4-state and
    // the VHDL stand-ins, and every other fixture is included so a known value is never reported as unknown either.
    let unknownSeen = 0;
    for (const fixture of loadManifest().fixtures) {
      const outcome = parseChunked(fixtureBytes(fixture.file), 1 << 20);
      const model = outcome.ok ? outcome.model : outcome.partial;
      if (!model) continue;
      for (let decl = 0; decl < declCount(model.header); decl++) {
        const index = model.header.store[decl]!;
        const store = model.stores[index];
        if (!store || (store.kind !== "bit" && store.kind !== "vec")) continue;
        const width = model.header.width[decl]!;
        for (let i = 0; i < store.n; i++) {
          const canonical = canonicalText(store, width, i);
          const isUnknown = /[xzuwlh-]/.test(canonical);
          if (isUnknown) unknownSeen++;
          for (const radix of [...RADIXES, undefined, "names" as Radix]) {
            const text = formatValue(store, width, i, radix, { "0": "ZERO" });
            if (store.kind === "bit") { expect(text, `${fixture.file} ${canonical}`).toBe(radix === "names" && canonical === "0" ? "ZERO" : canonical); continue; }
            if (!isUnknown) continue;
            expect(text, `${fixture.file} ${radix} ${canonical}`).not.toBe("0");
            expect(/^(0[xob])?[0-9A-F]+$/.test(text), `${fixture.file} ${radix} ${canonical} -> ${text}`).toBe(false);
            if (radix === "udec" || radix === "sdec" || radix === "ascii") expect(text).toBe("x");
          }
        }
      }
    }
    expect(unknownSeen).toBeGreaterThan(20);
  });

  it("W1a-A8 the cycle is hex, unsigned, signed, binary, octal, ASCII, then names; a bus over 256 bits skips the decimals", () => {
    expect(RADIX_CYCLE).toEqual(["hex", "udec", "sdec", "bin", "oct", "ascii"]);
    const walk = (options: Parameters<typeof nextRadix>[1]) => { const out: Radix[] = []; let r: Radix | undefined; for (let i = 0; i < 8; i++) { r = nextRadix(r, options); out.push(r); } return out; };
    expect(walk({})).toEqual(["udec", "sdec", "bin", "oct", "ascii", "hex", "udec", "sdec"]);
    expect(walk({ hasNames: true })).toEqual(["udec", "sdec", "bin", "oct", "ascii", "names", "hex", "udec"]);
    expect(walk({ width: MAX_DECIMAL_BITS + 1 })).toEqual(["bin", "oct", "ascii", "hex", "bin", "oct", "ascii", "hex"]);
    expect(nextRadix("hex", { reverse: true, hasNames: true })).toBe("names");
    expect(nextRadix("ascii", { reverse: true })).toBe("oct");
    expect(defaultRadix(8)).toBe("hex");
    expect(defaultRadix(1)).toBeUndefined();
    expect(decimalAllowed(256)).toBe(true);
    expect(decimalAllowed(257)).toBe(false);
  });

  it("W1a-A8 value names map the decimal value, fall back to the radix, and never map x or z", () => {
    const { store } = vector(8, ["00000000", "00000001", "00000010", "0000xxxx", "zzzzzzzz"]);
    const names = { "0": "IDLE", "1": "FETCH" };
    expect([0, 1, 2, 3, 4].map((i) => formatValue(store, 8, i, "names", names))).toEqual(["IDLE", "FETCH", "0x02", "0x0x", "0xzz"]);
    expect(formatValue(store, 8, 0, "hex", names)).toBe("0x00");
    expect(formatValue(store, 8, 1, "names", null)).toBe("0x01");
    const table = parseNamesTable("0 IDLE\n0x1 FETCH\n0b10 DECODE\nbad line here\n\n300  Two words ");
    expect(table.names).toEqual({ "0": "IDLE", "1": "FETCH", "2": "DECODE", "300": "Two words" });
    expect(table.errors.map((e) => e.line)).toEqual([4]);
    // An equals sign or a colon between them is no part of the name, one inside the name is.
    expect(parseNamesTable("2 = TWO\n3=THREE\n4: FOUR\n0x5 :FIVE\n6 A=B").names).toEqual({ "2": "TWO", "3": "THREE", "4": "FOUR", "5": "FIVE", "6": "A=B" });
    expect(parseNamesTable("2 =\nabc\n= 3\n7").errors.map((e) => e.line)).toEqual([1, 2, 3, 4]);
    // A value that the signal can never have is an error of its own.
    const narrow = parseNamesTable("7 SEVEN\n9 = NINE\n0x8 EIGHT", 3);
    expect(narrow.names).toEqual({ "7": "SEVEN" });
    expect(narrow.errors).toEqual([{ line: 2, text: "9 = NINE", kind: "wide", value: "9" }, { line: 3, text: "0x8 EIGHT", kind: "wide", value: "0x8" }]);
    expect(parseNamesJson('{"TOP.cpu.state": {"0": "IDLE", "0x2": "RUN", "x": "bad"}}', "TOP.cpu.state")!.names).toEqual({ "0": "IDLE", "2": "RUN" });
    expect(parseNamesJson("not json", "a")).toBeNull();
    expect(parseNamesJson('{"a": 1}', "a")).toBeNull();
    const many = Array.from({ length: 300 }, (_, i) => `${i} n${i}`).join("\n");
    expect(Object.keys(parseNamesTable(many).names)).toHaveLength(256);
  });

  it("W1a-A8 reals show at most six significant digits; strings and events ignore the radix", () => {
    expect(formatReal(1.5)).toBe("1.5");
    expect(formatReal(0.1 + 0.2)).toBe("0.3");
    expect(formatReal(123456.789)).toBe("123457");
    expect(formatReal(NaN)).toBe("nan");
    expect(formatReal(Infinity)).toBe("inf");
    expect(formatReal(-Infinity)).toBe("-inf");
    expect(formatReal(1e-9)).toBe("1e-9");
    const reals = mustModel(parseChunked(fixtureBytes("12-reals.vcd"), 1 << 20)).stores[0]!;
    expect(Array.from({ length: reals.n }, (_, i) => formatValue(reals, 64, i, "bin")).slice(0, 3)).toEqual(["0", "1.5", "-0.25"]);
    const strings = mustModel(parseChunked(fixtureBytes("13-strings.vcd"), 1 << 20)).stores[0]!;
    expect(formatValue(strings, 1, 1, "hex")).toBe("running");
  });
});

describe("data-6 the top digit of a bus is judged over the bits it has", () => {
  it("data-6: a wholly unknown or floating bus of any width reads x or z in every digit", () => {
    const vcd = ["$timescale 1ns $end", "$scope module top $end", '$var wire 5 ! a [4:0] $end', '$var wire 33 " b [32:0] $end', '$var wire 8 # c [7:0] $end',
      "$upscope $end", "$enddefinitions $end", "#0", "bxxxxx !", 'b' + "x".repeat(33) + ' "', "bxxxxxxxx #", "#1", "bzzzzz !", 'b' + "z".repeat(33) + ' "', "bzzzzzzzz #",
      "#2", "b0xxxx !", 'b1' + "x".repeat(32) + ' "', "bx0000000 #"].join("\n");
    const model = mustModel(parseText(`${vcd}\n`));
    const text = (decl: number, i: number, radix: Radix) => formatValue(model.stores[model.header.store[decl]!]!, model.header.width[decl]!, i, radix);
    expect([text(0, 0, "hex"), text(0, 0, "oct"), text(0, 1, "hex"), text(0, 1, "oct")]).toEqual(["0xxx", "0oxx", "0xzz", "0ozz"]);
    expect([text(1, 0, "hex"), text(1, 1, "hex")]).toEqual([`0x${"x".repeat(9)}`, `0x${"z".repeat(9)}`]);
    expect(text(2, 0, "oct")).toBe("0oxxx");
    // A digit that is partly driven keeps the capital: here the top bit of the top digit is known and the rest is not.
    expect(text(0, 2, "hex")).toBe("0x0x");
    expect(text(1, 2, "hex")).toBe(`0x1${"x".repeat(8)}`);
    expect(text(2, 2, "oct"), "x in bit 7 of 8: one of the two bits of the top digit").toBe("0oX00");
  });
});
