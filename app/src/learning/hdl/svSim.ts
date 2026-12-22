// Test support for the SystemVerilog export (hdl/svExport.ts): a small simulator for the subset of
// SystemVerilog that the exporter writes, so the tests can execute the exported modules and the
// generated testbench without any EDA tool. It is written from the SystemVerilog rules, not from the
// exporter's code, and shares nothing with the HDL engine. Imported by *.test.ts files only.
//
// Supported: ANSI module headers, `wire` declarations (with an optional initial expression), `assign`,
// named module instances with expressions or empty connections, expressions with sized literals,
// identifiers with bit or part selects, concatenation, `~`, reduction `|`, `& | ^ + ==` and `?:`.
// A module called DFF is a rising-edge flip-flop with state 0 (the exporter's one `always_ff`).
// Values are BigInt, so 32-bit buses never meet JavaScript's signed bit operators.

// ---- lexer ---------------------------------------------------------------------------------------
interface Tok { kind: "id" | "num" | "sym"; text: string }

function tokenize(source: string): Tok[] {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
  const tokens: Tok[] = [];
  const re = /\s*(?:([A-Za-z_][A-Za-z0-9_$]*)|(\d+'[bBdDhH][0-9a-fA-F_]+|\d+)|(==|!==|<=|[()[\]{};,.:?=~&|^+@#!]))/y;
  let pos = 0;
  while (pos < text.length) {
    if (/^\s*$/.test(text.slice(pos))) break;
    re.lastIndex = pos;
    const m = re.exec(text);
    if (!m) throw new Error(`SV subset: cannot read "${text.slice(pos, pos + 20)}"`);
    if (m[1] !== undefined) tokens.push({ kind: "id", text: m[1] });
    else if (m[2] !== undefined) tokens.push({ kind: "num", text: m[2] });
    else tokens.push({ kind: "sym", text: m[3] });
    pos = re.lastIndex;
  }
  return tokens;
}

// ---- syntax --------------------------------------------------------------------------------------
export type Expr =
  | { k: "lit"; w: number; v: bigint }
  | { k: "ref"; name: string; hi?: number; lo?: number }
  | { k: "cat"; parts: Expr[] }
  | { k: "not"; e: Expr }
  | { k: "red"; e: Expr }
  | { k: "bin"; op: "&" | "|" | "^" | "+" | "=="; l: Expr; r: Expr }
  | { k: "cond"; c: Expr; a: Expr; b: Expr };

export interface SvPort { name: string; dir: "input" | "output"; w: number }
export interface SvInstance { module: string; name: string; conns: { port: string; expr?: Expr }[] }
export interface SvModule {
  name: string;
  ports: SvPort[];
  wires: { name: string; w: number }[];
  assigns: { lhs: Expr; rhs: Expr }[];
  insts: SvInstance[];
  isDff: boolean;
  /** For the DFF module: the clock named in `always_ff @(posedge ...)` and the signal sampled by it. */
  dffClock?: string;
  dffData?: string;
  /** The words of the source text, for structural checks in tests. */
  source: string;
}

class Parser {
  private i = 0;
  constructor(private readonly t: Tok[]) {}
  private peek(): Tok | undefined { return this.t[this.i]; }
  private next(): Tok {
    const tok = this.t[this.i++];
    if (!tok) throw new Error("SV subset: unexpected end of text");
    return tok;
  }
  private is(text: string): boolean { return this.peek()?.text === text; }
  private expect(text: string): void {
    const tok = this.next();
    if (tok.text !== text) throw new Error(`SV subset: expected "${text}" but found "${tok.text}"`);
  }
  private accept(text: string): boolean { if (this.is(text)) { this.i++; return true; } return false; }
  private number(): number {
    const tok = this.next();
    if (tok.kind !== "num" || tok.text.includes("'")) throw new Error(`SV subset: expected a number, found "${tok.text}"`);
    return Number(tok.text);
  }
  private ident(): string {
    const tok = this.next();
    if (tok.kind !== "id") throw new Error(`SV subset: expected a name, found "${tok.text}"`);
    return tok.text;
  }
  private range(): number {
    // [msb:0] -> width
    if (!this.accept("[")) return 1;
    const msb = this.number();
    this.expect(":");
    const lsb = this.number();
    this.expect("]");
    return msb - lsb + 1;
  }

  parseModule(source: string): SvModule {
    this.expect("module");
    const name = this.ident();
    const mod: SvModule = { name, ports: [], wires: [], assigns: [], insts: [], isDff: name === "DFF", source };
    this.expect("(");
    while (!this.is(")")) {
      const dir = this.ident();
      if (dir !== "input" && dir !== "output") throw new Error(`SV subset: port direction expected, found "${dir}"`);
      this.expect("wire");
      const w = this.range();
      mod.ports.push({ name: this.ident(), dir, w });
      if (!this.accept(",")) break;
    }
    this.expect(")");
    this.expect(";");
    if (mod.isDff) {
      // The one sequential module: read the clock and the sampled signal from its always_ff line.
      const words: string[] = [];
      while (!this.is("endmodule")) words.push(this.next().text);
      const m = /always_ff @ \( posedge (\w+) \) (\w+) <= (\w+) ;.*assign out = \2 ;/.exec(words.join(" "));
      if (!m) throw new Error("SV subset: the DFF module is not 'always_ff @(posedge clock) state <= in; assign out = state;'");
      if (!mod.ports.some(p => p.name === m[1] && p.dir === "input") || !mod.ports.some(p => p.name === m[3] && p.dir === "input")) {
        throw new Error("SV subset: the DFF clock and data must be input ports");
      }
      mod.dffClock = m[1];
      mod.dffData = m[3];
    }
    while (!this.is("endmodule")) {
      const word = this.ident();
      if (word === "wire") {
        const w = this.range();
        const wireName = this.ident();
        mod.wires.push({ name: wireName, w });
        if (this.accept("=")) mod.assigns.push({ lhs: { k: "ref", name: wireName }, rhs: this.expr() });
        this.expect(";");
      } else if (word === "assign") {
        const lhs = this.expr();
        this.expect("=");
        mod.assigns.push({ lhs, rhs: this.expr() });
        this.expect(";");
      } else {
        const inst: SvInstance = { module: word, name: this.ident(), conns: [] };
        this.expect("(");
        while (!this.is(")")) {
          this.expect(".");
          const port = this.ident();
          this.expect("(");
          const expr = this.is(")") ? undefined : this.expr();
          this.expect(")");
          inst.conns.push({ port, expr });
          if (!this.accept(",")) break;
        }
        this.expect(")");
        this.expect(";");
        mod.insts.push(inst);
      }
    }
    this.expect("endmodule");
    return mod;
  }

  // Precedence, loosest first: ?:  |  ^  &  ==  +  unary
  private expr(): Expr {
    const c = this.or();
    if (this.accept("?")) {
      const a = this.expr();
      this.expect(":");
      const b = this.expr();
      return { k: "cond", c, a, b };
    }
    return c;
  }
  private or(): Expr {
    let l = this.xor();
    while (this.is("|")) { this.i++; l = { k: "bin", op: "|", l, r: this.xor() }; }
    return l;
  }
  private xor(): Expr {
    let l = this.and();
    while (this.is("^")) { this.i++; l = { k: "bin", op: "^", l, r: this.and() }; }
    return l;
  }
  private and(): Expr {
    let l = this.eq();
    while (this.is("&")) { this.i++; l = { k: "bin", op: "&", l, r: this.eq() }; }
    return l;
  }
  private eq(): Expr {
    let l = this.add();
    while (this.is("==")) { this.i++; l = { k: "bin", op: "==", l, r: this.add() }; }
    return l;
  }
  private add(): Expr {
    let l = this.unary();
    while (this.is("+")) { this.i++; l = { k: "bin", op: "+", l, r: this.unary() }; }
    return l;
  }
  private unary(): Expr {
    if (this.accept("~")) return { k: "not", e: this.unary() };
    if (this.accept("|")) return { k: "red", e: this.unary() };
    return this.primary();
  }
  private primary(): Expr {
    const tok = this.next();
    if (tok.kind === "num") {
      const m = /^(\d+)'([bBdDhH])([0-9a-fA-F_]+)$/.exec(tok.text);
      if (!m) throw new Error(`SV subset: unsized number "${tok.text}"`);
      const digits = m[3].replace(/_/g, "");
      const base = m[2].toLowerCase() === "b" ? 2 : m[2].toLowerCase() === "h" ? 16 : 10;
      let v = 0n;
      for (const ch of digits) v = v * BigInt(base) + BigInt(parseInt(ch, base));
      const w = Number(m[1]);
      return { k: "lit", w, v: v & ((1n << BigInt(w)) - 1n) };
    }
    if (tok.text === "(") { const e = this.expr(); this.expect(")"); return e; }
    if (tok.text === "{") {
      const parts: Expr[] = [this.expr()];
      while (this.accept(",")) parts.push(this.expr());
      this.expect("}");
      return { k: "cat", parts };
    }
    if (tok.kind !== "id") throw new Error(`SV subset: unexpected "${tok.text}"`);
    const ref: Expr = { k: "ref", name: tok.text };
    if (this.accept("[")) {
      const hi = this.number();
      let lo = hi;
      if (this.accept(":")) lo = this.number();
      this.expect("]");
      ref.hi = hi; ref.lo = lo;
    }
    return ref;
  }
}

/** Split a file into modules and parse each. */
export function parseSv(text: string): SvModule[] {
  const tokens = tokenize(text);
  const modules: SvModule[] = [];
  // The parser is cheap, so give each module its own run over the whole token list.
  let start = 0;
  while (start < tokens.length) {
    let end = start;
    while (end < tokens.length && tokens[end].text !== "endmodule") end++;
    if (end >= tokens.length) throw new Error("SV subset: module without endmodule");
    const part = tokens.slice(start, end + 1);
    modules.push(new Parser(part).parseModule(text));
    start = end + 1;
  }
  return modules;
}

// ---- simulation ------------------------------------------------------------------------------------
interface Sig { w: number; v: bigint }
const mask = (w: number): bigint => (1n << BigInt(w)) - 1n;

class Scope {
  readonly sig = new Map<string, Sig>();
  readonly kids: { inst: SvInstance; scope: Scope }[] = [];
  state = 0n;
  prevClk = 0n;
  constructor(readonly mod: SvModule) {
    for (const p of mod.ports) this.sig.set(p.name, { w: p.w, v: 0n });
    for (const w of mod.wires) this.sig.set(w.name, { w: w.w, v: 0n });
  }
}

export class SvSim {
  private readonly modules = new Map<string, SvModule>();
  private readonly root: Scope;
  private readonly dffs: Scope[] = [];

  constructor(files: { path: string; text: string }[], top: string) {
    for (const file of files) for (const mod of parseSv(file.text)) {
      if (this.modules.has(mod.name)) throw new Error(`SV subset: module ${mod.name} is defined twice`);
      this.modules.set(mod.name, mod);
    }
    this.root = this.build(top, []);
    this.settle();
  }

  moduleNames(): string[] { return [...this.modules.keys()]; }
  getModule(name: string): SvModule | undefined { return this.modules.get(name); }

  private build(name: string, stack: string[]): Scope {
    const mod = this.modules.get(name);
    if (!mod) throw new Error(`SV subset: module ${name} is used but not defined`);
    if (stack.includes(name)) throw new Error(`SV subset: module ${name} instantiates itself`);
    const scope = new Scope(mod);
    if (mod.isDff) this.dffs.push(scope);
    for (const inst of mod.insts) {
      const child = this.build(inst.module, [...stack, name]);
      for (const conn of inst.conns) {
        if (!child.mod.ports.some(p => p.name === conn.port)) throw new Error(`SV subset: ${inst.module} has no port ${conn.port} (used in ${name})`);
      }
      scope.kids.push({ inst, scope: child });
    }
    return scope;
  }

  private evalExpr(e: Expr, scope: Scope): Sig {
    switch (e.k) {
      case "lit": return { w: e.w, v: e.v };
      case "ref": {
        const sig = scope.sig.get(e.name);
        if (!sig) throw new Error(`SV subset: unknown name ${e.name} in ${scope.mod.name}`);
        if (e.hi === undefined) return sig;
        const lo = e.lo ?? e.hi;
        if (e.hi >= sig.w || lo > e.hi) throw new Error(`SV subset: ${e.name}[${e.hi}:${lo}] is outside ${sig.w} bits in ${scope.mod.name}`);
        const w = e.hi - lo + 1;
        return { w, v: (sig.v >> BigInt(lo)) & mask(w) };
      }
      case "cat": {
        let v = 0n;
        let w = 0;
        for (const part of e.parts) {
          const p = this.evalExpr(part, scope);
          v = (v << BigInt(p.w)) | p.v;
          w += p.w;
        }
        return { w, v };
      }
      case "not": { const x = this.evalExpr(e.e, scope); return { w: x.w, v: ~x.v & mask(x.w) }; }
      case "red": { const x = this.evalExpr(e.e, scope); return { w: 1, v: x.v !== 0n ? 1n : 0n }; }
      case "bin": {
        const l = this.evalExpr(e.l, scope);
        const r = this.evalExpr(e.r, scope);
        const w = Math.max(l.w, r.w);
        if (e.op === "==") return { w: 1, v: l.v === r.v ? 1n : 0n };
        const v = e.op === "&" ? l.v & r.v : e.op === "|" ? l.v | r.v : e.op === "^" ? l.v ^ r.v : l.v + r.v;
        return { w, v: v & mask(w) };
      }
      case "cond": {
        const c = this.evalExpr(e.c, scope);
        const a = this.evalExpr(e.a, scope);
        const b = this.evalExpr(e.b, scope);
        return { w: Math.max(a.w, b.w), v: c.v !== 0n ? a.v : b.v };
      }
    }
  }

  /** Write a value to an assignable expression; true when anything changed. */
  private write(scope: Scope, lhs: Expr, value: Sig): boolean {
    if (lhs.k === "cat") {
      let changed = false;
      let shift = 0;
      for (let i = lhs.parts.length - 1; i >= 0; i--) {
        const w = this.widthOf(lhs.parts[i], scope);
        changed = this.write(scope, lhs.parts[i], { w, v: (value.v >> BigInt(shift)) & mask(w) }) || changed;
        shift += w;
      }
      return changed;
    }
    if (lhs.k !== "ref") throw new Error("SV subset: cannot assign to this expression");
    const sig = scope.sig.get(lhs.name);
    if (!sig) throw new Error(`SV subset: unknown name ${lhs.name} in ${scope.mod.name}`);
    let next: bigint;
    if (lhs.hi === undefined) next = value.v & mask(sig.w);
    else {
      const lo = lhs.lo ?? lhs.hi;
      const w = lhs.hi - lo + 1;
      next = (sig.v & ~(mask(w) << BigInt(lo))) | ((value.v & mask(w)) << BigInt(lo));
    }
    if (next === sig.v) return false;
    sig.v = next;
    return true;
  }

  private widthOf(e: Expr, scope: Scope): number { return this.evalExpr(e, scope).w; }

  private pass(scope: Scope): boolean {
    let changed = false;
    if (scope.mod.isDff) {
      const out = scope.sig.get("out")!;
      if (out.v !== scope.state) { out.v = scope.state; changed = true; }
      return changed;
    }
    for (const a of scope.mod.assigns) changed = this.write(scope, a.lhs, this.evalExpr(a.rhs, scope)) || changed;
    for (const { inst, scope: child } of scope.kids) {
      for (const conn of inst.conns) {
        const port = child.mod.ports.find(p => p.name === conn.port)!;
        if (port.dir === "input" && conn.expr) changed = this.write(child, { k: "ref", name: port.name }, this.evalExpr(conn.expr, scope)) || changed;
      }
      changed = this.pass(child) || changed;
      for (const conn of inst.conns) {
        const port = child.mod.ports.find(p => p.name === conn.port)!;
        if (port.dir === "output" && conn.expr) changed = this.write(scope, conn.expr, child.sig.get(port.name)!) || changed;
      }
    }
    return changed;
  }

  /** Propagate until nothing changes, then apply rising clock edges (all flip-flops sample first). */
  settle(): void {
    for (let round = 0; round < 1000; round++) {
      let loops = 0;
      while (this.pass(this.root)) {
        if (++loops > 5000) throw new Error("SV subset: the design does not settle (a combinational loop?)");
      }
      const clock = (s: Scope): bigint => s.sig.get(s.mod.dffClock!)!.v;
      const rising = this.dffs.filter(s => clock(s) === 1n && s.prevClk === 0n);
      for (const s of this.dffs) if (clock(s) === 0n) s.prevClk = 0n;
      if (rising.length === 0) return;
      const sampled = rising.map(s => s.sig.get(s.mod.dffData!)!.v);
      rising.forEach((s, i) => { s.state = sampled[i]; s.prevClk = 1n; });
    }
    throw new Error("SV subset: clock edges do not stop");
  }

  /** Drive a top-level input and settle. */
  set(name: string, value: number): void {
    const port = this.root.mod.ports.find(p => p.name === name);
    if (!port || port.dir !== "input") throw new Error(`SV subset: ${this.root.mod.name} has no input ${name}`);
    const sig = this.root.sig.get(name)!;
    sig.v = BigInt(value) & mask(port.w);
    this.settle();
  }

  /** A top-level port or wire as a number. */
  get(name: string): number {
    const sig = this.root.sig.get(name);
    if (!sig) throw new Error(`SV subset: ${this.root.mod.name} has no signal ${name}`);
    return Number(sig.v);
  }

  /** One full clock cycle on the named top-level clock input (default "clk"). */
  step(clock = "clk"): void {
    this.set(clock, 1);
    this.set(clock, 0);
  }

  get topInputs(): SvPort[] { return this.root.mod.ports.filter(p => p.dir === "input"); }
  get topOutputs(): SvPort[] { return this.root.mod.ports.filter(p => p.dir === "output"); }
}

// ---- running a generated testbench ----------------------------------------------------------------
export interface BenchRun {
  /** True only when the bench printed its PASS line without reaching a failing check. */
  passed: boolean;
  /** The 1-based row number and the output where the first check failed. */
  failure?: { row: number; signal: string };
  /** The PASS line, when reached. */
  pass?: string;
}

/**
 * Execute a testbench written by generateTestbench: assignments of sized literals, `#1;` waits, `if (x !== lit)`
 * checks (a failing check ends the run, as the bench's $fatal would) and the closing PASS line. Anything
 * else in the bench text is ignored, so the structure is checked by separate tests.
 */
export function runBench(sim: SvSim, bench: string): BenchRun {
  let row = 0;
  const literal = (base: string, digits: string): number => parseInt(digits, base === "b" ? 2 : 16);
  for (const raw of bench.split("\n")) {
    const line = raw.trim();
    const rowLine = /^\/\/ row (\d+)/.exec(line);
    if (rowLine) { row = Number(rowLine[1]); continue; }
    const assign = /^(\w+) = \d+'([bh])([0-9a-f]+);$/.exec(line);
    if (assign) { sim.set(assign[1], literal(assign[2], assign[3])); continue; }
    const check = /^if \((\w+) !== \d+'([bh])([0-9a-f]+)\) begin$/.exec(line);
    if (check) {
      if (sim.get(check[1]) !== literal(check[2], check[3])) return { passed: false, failure: { row, signal: check[1] } };
      continue;
    }
    const pass = /^\$display\("(PASS: [^"]*)"\);$/.exec(line);
    if (pass) return { passed: true, pass: pass[1] };
  }
  return { passed: false };
}
