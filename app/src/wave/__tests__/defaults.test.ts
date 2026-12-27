import { describe, expect, it } from "vitest";
import { fixtureBytes, loadManifest, realBytes } from "../__fixtures__/load";
import { MAX_DEFAULT_ROWS, classifyName, defaultRows, nameTokens, type NameClass } from "../query/defaults";
import { activityCounts } from "../query/digital";
import { NO_STORE, nameAt } from "../model/packed";
import { mulberry32, mustModel, parseChunked, parseText } from "./support";
import { makeVcd } from "./tree-support";

const manifest = loadManifest();
type Hand = { file: string; bytes: Uint8Array; rows: string[]; scope: string; direct: number };
const hand: Hand[] = [
  ...manifest.fixtures.filter((f) => f.defaultRows).map((f) => ({ file: f.file, bytes: fixtureBytes(f.file), rows: f.defaultRows!, scope: f.defaultRowsScope!, direct: f.defaultRowsDirect! })),
  ...manifest.real.filter((r) => r.defaultRows).map((r) => ({ file: r.file, bytes: realBytes(r.file), rows: r.defaultRows!, scope: r.defaultRowsScope!, direct: r.defaultRowsDirect! })),
];

describe("W1a-A5: smart default rows (SIG-13)", () => {
  it("W1a-A5 the manifest has the six hand-written lists", () => {
    expect(hand.map((h) => h.file).sort()).toEqual(manifest.handWrittenDefaultRows.slice().sort());
  });

  for (const entry of hand) {
    it(`W1a-A5 ${entry.file}: defaultRows equals the hand-written rows (never produced by the rule), scope and direct count`, () => {
      for (const chunk of [1 << 20, 13]) {
        const model = mustModel(parseChunked(entry.bytes, chunk));
        const rows = defaultRows(model);
        expect(rows.keys, `${entry.file} @${chunk}`).toEqual(entry.rows);
        expect(rows.scopePath).toBe(entry.scope);
        expect(rows.directSignals).toBe(entry.direct);
        expect(rows.hidden).toBe(entry.direct - entry.rows.length);
      }
    });
  }

  it("W1a-A5 mv_accel: clk, rst_n and the changing signals, those that change once at the end, not the constants", () => {
    const model = mustModel(parseChunked(realBytes("mv_accel.vcd"), 1 << 20));
    const rows = defaultRows(model);
    expect(rows.rows).toHaveLength(15);
    expect(rows.keys.slice(0, 2)).toEqual(["TOP.mv_accel_tb.clk", "TOP.mv_accel_tb.rst_n"]);
    for (const key of ["in_we", "in_addr", "in_data", "start", "busy", "done"]) expect(rows.keys.some((k) => k.includes(`.${key}`)), key).toBe(true);
    expect(rows.keys.slice(-3)).toEqual(["TOP.mv_accel_tb.class_idx [1:0]", "TOP.mv_accel_tb.measured_latency [31:0]", "TOP.mv_accel_tb.images_seen [31:0]"]);
    expect(rows.clock).toBe(rows.rows[0]);
    const activity = activityCounts(model);
    const constants = model.stores.filter((_, s) => activity[s]! === 0).length;
    expect(constants).toBeGreaterThanOrEqual(22);
    expect(rows.rows.every((decl) => model.header.store[decl] !== NO_STORE && activity[model.header.store[decl]!]! >= 1)).toBe(true);
  });

  const NAMES: [string, NameClass][] = [
    ["clk", "clock"], ["CLK", "clock"], ["clock", "clock"], ["i_clk", "clock"], ["clk_i", "clock"], ["clk_100", "clock"], ["core_clk", "clock"],
    ["sys_clk", "clock"], ["sysclk", "clock"], ["refclk", "clock"], ["pclk", "clock"], ["hclk", "clock"], ["aclk", "clock"], ["mclk", "clock"],
    ["sclk", "clock"], ["wclk", "clock"], ["rclk", "clock"], ["txclk_i", "clock"], ["CoreCLK", "clock"], ["ck", "clock"], ["clk2x", "clock"], ["sysClk", "clock"], ["coreClk", "clock"], ["SYS_CLK", "clock"], ["clock_gen", "clock"],
    ["rst", "reset"], ["rst_n", "reset"], ["rstn", "reset"], ["reset", "reset"], ["reset_n", "reset"], ["resetn", "reset"], ["nrst", "reset"],
    ["nreset", "reset"], ["areset", "reset"], ["aresetn", "reset"], ["presetn", "reset"], ["hresetn", "reset"], ["rst_ni", "reset"],
    ["i_rst_ni", "reset"], ["RESET", "reset"], ["sysReset", "reset"], ["reset_i", "reset"], ["rst1", "reset"],
    // near misses
    ["preset_val", null], ["preset", null], ["block", null], ["lock", null], ["unlock", null], ["back_pressure", null], ["cluck", null],
    ["clks", null], ["reseta", null], ["restart", null], ["rstate", null], ["first", null], ["data_valid", null], ["count", null],
    ["enable", null], ["state", null], ["srst", null], ["crc", null], ["rest", null], ["o", null], ["n", null],
  ];
  it(`W1a-A5 ${NAMES.length} clock and reset names, with near misses, classify by tokens`, () => {
    expect(NAMES.length).toBeGreaterThanOrEqual(30);
    for (const [name, expected] of NAMES) expect(classifyName(name), name).toBe(expected);
    expect(nameTokens("clk_100")).toEqual(["clk"]);
    expect(nameTokens("sysClk")).toEqual(["sys", "clk"]);
    expect(nameTokens("preset_val")).toEqual(["preset", "val"]);
    expect(nameTokens("rst_n")).toEqual(["rst"]);
    expect(nameTokens("SYSClk")).toEqual(["sys", "clk"]);
  });

  const header = "$timescale 1ns $end\n$scope module top $end\n";
  it("W1a-A5 a clock-named constant (clk_div_ratio) is not a clock row and does not pick the scope", () => {
    const text = `${header}$var wire 8 ! clk_div_ratio [7:0] $end\n$var wire 1 " busy $end\n$scope module core $end\n$var wire 1 # clk $end\n$var wire 1 $ rst_n $end\n$var wire 4 % count [3:0] $end\n$upscope $end\n$upscope $end\n$enddefinitions $end\n#0\nb101 !\n0"\n0#\n0$\nb0 %\n#5\n1"\n1#\n1$\nb1 %\n#10\n0"\n0#\nb10 %\n#15\n1#\nb11 %\n#20\n0#\n`;
    const rows = defaultRows(mustModel(parseText(text)));
    expect(rows.scopePath).toBe("top.core");
    expect(rows.keys).toEqual(["top.core.clk", "top.core.rst_n", "top.core.count [3:0]"]);
    expect(rows.directSignals).toBe(3);
  });

  /** A FIFO with two clocks, as its test is written: the smallest block inside is the only one that calls its clock `clk`. */
  const fifo = (write: string, read: string) => makeVcd({
    scopes: [{ name: "TOP", children: [{
      name: "fifo_tb", signals: ["rst_n", write, read, "push", "pop", "full"], children: [{
        name: "dut", signals: ["rst_n", write, read, "push", "pop", "full", "count"], children: [
          { name: "read_reset", signals: ["clk", "rst_n", "sync_n"] }, { name: "write_reset", signals: ["clk", "rst_n", "sync_n"] },
        ],
      }],
    }] }],
    aliases: {
      ...Object.fromEntries(["rst_n", write, read, "push", "pop", "full"].map((name) => [`TOP.fifo_tb.dut.${name}`, `TOP.fifo_tb.${name}`])),
      "TOP.fifo_tb.dut.read_reset.clk": `TOP.fifo_tb.${read}`, "TOP.fifo_tb.dut.read_reset.rst_n": "TOP.fifo_tb.rst_n",
      "TOP.fifo_tb.dut.write_reset.clk": `TOP.fifo_tb.${write}`, "TOP.fifo_tb.dut.write_reset.rst_n": "TOP.fifo_tb.rst_n",
    },
  });
  it("opens at the tested block, not at the smallest inner part whose pin is called clk", () => {
    const named = defaultRows(mustModel(parseText(fifo("wclk", "rclk"))));
    expect(named.scopePath).toBe("TOP.fifo_tb");
    expect(named.keys).toEqual(["wclk", "rclk", "rst_n", "push", "pop", "full"].map((name) => `TOP.fifo_tb.${name}`));
    expect(named.clock).toBe(named.rows[0]);
    // No clock name up there at all: it is the same wire as the clk of the inner part.
    const plain = defaultRows(mustModel(parseText(fifo("tick", "tock"))));
    expect(plain.scopePath).toBe("TOP.fifo_tb");
    expect(plain.keys).toEqual(["tick", "tock", "rst_n", "push", "pop", "full"].map((name) => `TOP.fifo_tb.${name}`));
  });

  it("W1a-A5 with no clock the shallowest scope with signals is used; nothing qualifies, so the direct signals fill the view", () => {
    const text = `$timescale 1ns $end\n$scope module a $end\n$var wire 1 ! x $end\n$scope module b $end\n$var wire 1 " y $end\n$upscope $end\n$upscope $end\n$enddefinitions $end\n#0\n0!\n0"\n#5\n1"\n`;
    const rows = defaultRows(mustModel(parseText(text)));
    expect(rows.scopePath).toBe("a");
    expect(rows.keys).toEqual(["a.x"]);
  });

  it("W1a-A5 a file with no signals has no rows; aliases of a shown row are skipped", () => {
    expect(defaultRows(mustModel(parseText("$enddefinitions $end\n"))).rows).toEqual([]);
    const aliasText = `${header}$var wire 1 ! clk $end\n$var wire 1 ! clk_alias $end\n$var wire 1 " other $end\n$upscope $end\n$enddefinitions $end\n#0\n0!\n0"\n#1\n1!\n1"\n#2\n0!\n0"\n`;
    expect(defaultRows(mustModel(parseText(aliasText))).keys).toEqual(["top.clk", "top.other"]);
  });

  it("W1a-A5 property: when 24 or more signals change twice or more, every default row other than a clock or reset changes twice or more", () => {
    for (let seed = 1; seed <= 40; seed++) {
      const rnd = mulberry32(seed);
      const count = 30 + Math.floor(rnd() * 40);
      const lines = [`${header}$var wire 1 ! clk $end`, "$var wire 1 \" rst_n $end"];
      const ids: string[] = [];
      for (let i = 0; i < count; i++) {
        const id = `s${i}`;
        ids.push(id);
        lines.push(`$var wire ${rnd() < 0.3 ? 4 : 1} ${id} sig${i}${rnd() < 0.1 ? "_const" : ""} $end`);
      }
      lines.push("$upscope $end", "$enddefinitions $end", "#0", "0!", "0\"");
      const widths = lines.filter((l) => l.startsWith("$var wire") && /sig/.test(l)).map((l) => Number(l.split(" ")[2]));
      ids.forEach((id, i) => lines.push(widths[i] === 1 ? `0${id}` : `b0000 ${id}`));
      const plan = ids.map(() => Math.floor(rnd() * 5));
      for (let step = 1; step <= 4; step++) {
        lines.push(`#${step * 10}`);
        if (step <= 4) lines.push(`${step % 2}!`);
        if (step === 2) lines.push("1\"");
        ids.forEach((id, i) => { if (plan[i]! >= step) lines.push(widths[i] === 1 ? `${step % 2}${id}` : `b${(step % 2).toString().repeat(4)} ${id}`); });
      }
      const model = mustModel(parseText(lines.join("\n")));
      const activity = activityCounts(model);
      const changing = ids.filter((_, i) => plan[i]! >= 2).length;
      const rows = defaultRows(model);
      expect(rows.rows.length, `seed ${seed}`).toBeLessThanOrEqual(MAX_DEFAULT_ROWS);
      expect(rows.rows.length).toBeGreaterThan(0);
      const stores = new Set<number>();
      for (const decl of rows.rows) {
        const store = model.header.store[decl]!;
        expect(stores.has(store), `seed ${seed}: unique stores`).toBe(false);
        stores.add(store);
        const cls = classifyName(nameAt(model.header, decl));
        if (changing >= MAX_DEFAULT_ROWS && cls === null) expect(activity[store]!, `seed ${seed}: ${nameAt(model.header, decl)}`).toBeGreaterThanOrEqual(2);
      }
      expect(rows.clock).toBe(rows.rows[0]);
      expect(nameAt(model.header, rows.rows[0]!)).toBe("clk");
    }
  });
});
