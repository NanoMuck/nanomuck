// Shared types of the chip description language engine (docs/NAND_COURSE_ARCHITECTURE.md
// sections 2 and 3). Written first so the hdl/ and machine/ modules can be built in parallel:
// the hdl module owns this file from here on and may extend it, but not break these shapes.
//
// Everything added after the first version is OPTIONAL on the original interfaces, so code written
// against the first version (for example the machine/ chips that call registerBuiltin) still compiles.

export interface PinSpec {
  name: string;
  /** Bus width in bits, 1..32. */
  width: number;
}

export interface Diagnostic {
  severity: "error" | "warning";
  message: string;
  /** 1-based; 0 when the diagnostic is about the chip as a whole. */
  line: number;
  column: number;
  hint?: string;
  /** End of the offending text (exclusive column), when known: lets an editor underline a span. */
  endLine?: number;
  endColumn?: number;
  /** Name of the chip whose source `line`/`column` refer to (a used chip's errors are not in the top file). */
  chip?: string;
  /** Stable machine-readable identifier of the kind of problem, such as "parse.missing-semicolon". */
  code?: string;
}

// ---------------------------------------------------------------------------------------------
// Syntax tree (parser.ts). Ranges are 1-based; endColumn is exclusive (the column after the last
// character), the convention Monaco uses for markers.
// ---------------------------------------------------------------------------------------------

export interface SourceRange {
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
}

/** A pin of the part being instantiated: `out`, `out[3]` or `out[0..7]`. */
export interface PinRef {
  name: string;
  /** Inclusive bit range, bit 0 least significant. Both undefined means the whole pin. */
  lo?: number;
  hi?: number;
  range: SourceRange;
}

/** `true` or `false`: an all-ones or all-zeros net as wide as the pin it feeds. */
export interface ConstNet {
  kind: "const";
  value: 0 | 1;
  range: SourceRange;
}

/** A named net, optionally sliced: `x`, `x[3]` or `x[8..15]`. */
export interface NamedNet {
  kind: "net";
  name: string;
  lo?: number;
  hi?: number;
  range: SourceRange;
}

export type NetRef = ConstNet | NamedNet;

export interface Binding {
  pin: PinRef;
  net: NetRef;
  range: SourceRange;
}

export interface PartDef {
  /** Name of the chip this part instantiates. */
  chip: string;
  chipRange: SourceRange;
  bindings: Binding[];
  range: SourceRange;
}

export interface ChipDef {
  name: string;
  inputs: PinSpec[];
  outputs: PinSpec[];
  parts: PartDef[];
  /** Whole definition, from CHIP to the closing brace. */
  range: SourceRange;
  nameRange: SourceRange;
  /** Declaration site of each pin, parallel to `inputs` / `outputs`. */
  inputRanges: SourceRange[];
  outputRanges: SourceRange[];
}

// ---------------------------------------------------------------------------------------------
// Native chips: the two primitives and the reference built-ins (builtins.ts, machine/hdlChips.ts).
// ---------------------------------------------------------------------------------------------

/**
 * A native (behavioural) chip: a primitive (Nand, DFF) or a reference built-in. Reference chips
 * are labelled as references everywhere in the UI; they are never offered as the answer to the
 * project that asks the learner to build them.
 */
export interface BuiltinChip {
  name: string;
  inputs: PinSpec[];
  outputs: PinSpec[];
  /** True when the chip keeps state that changes at a clock edge. */
  clocked: boolean;
  /**
   * Output pin -> input pins it reads combinationally (without waiting for a clock edge). Omit for a
   * purely combinational chip (every output then depends on every input). Used for per-pin loop
   * detection: a RAM's `out` reads `address` but not `in`.
   */
  comb?: Record<string, string[]>;
  doc: { summary: string; pins: Record<string, string> };
  /** A fresh instance with its own state. */
  create(): BuiltinInstance;
}

export interface BuiltinInstance {
  /**
   * Combinational outputs from the current inputs and the current state. Must not change state.
   * The machine may call it once per group of outputs that share the same combinational inputs,
   * so an output must depend only on the inputs listed for it in `comb` (plus state): the other
   * entries of `inputs` can be stale when that group is evaluated.
   */
  eval(inputs: Record<string, number>): Record<string, number>;
  /** Rising edge: sample the current inputs into a pending slot (no visible change yet). */
  tick?(inputs: Record<string, number>): void;
  /** Falling edge: commit the pending state. */
  tock?(): void;
  reset?(): void;
  /**
   * Set by the machine when the instance is created. Call it to raise a runtime diagnostic (for
   * example an out-of-range address) instead of throwing: the simulation carries on.
   */
  report?: (message: string) => void;
}

/** What `ChipLibrary.resolve` returns for a learner chip or a native one. */
export type ChipRef = ChipDef | BuiltinChip;

export function isBuiltinChip(chip: ChipRef): chip is BuiltinChip {
  return typeof (chip as BuiltinChip).create === "function";
}

export function isChipDef(chip: ChipRef): chip is ChipDef {
  return Array.isArray((chip as ChipDef).parts);
}

export interface ChipLibrary {
  resolve(name: string): ChipDef | BuiltinChip | undefined;
  /**
   * Diagnostics raised when the learner's source for `name` was read (syntax errors, a chip name
   * that does not match its library key). Empty for a clean or unknown entry.
   */
  diagnostics?(name: string): Diagnostic[];
  /** Names of every chip the library can resolve (learner entries and built-ins), sorted. */
  names?(): string[];
}

// ---------------------------------------------------------------------------------------------
// Limits (docs/NAND_COURSE_ARCHITECTURE.md section 2: "Caps (configurable)").
// ---------------------------------------------------------------------------------------------

export interface Limits {
  /** Source size in characters (64 KiB). */
  maxSourceChars: number;
  /** Parts in one chip definition. */
  maxParts: number;
  /** Nesting depth of learner chips, the chip being built counts as level 1. */
  maxDepth: number;
  /** Leaf instances (Nand + DFF + built-in parts) after the whole hierarchy is expanded. */
  maxGates: number;
  /** Wall-clock budget of one run call in milliseconds (interactive default; raise it for batch runs). */
  budgetMs: number;
}

export const DEFAULT_LIMITS: Readonly<Limits> = Object.freeze({
  maxSourceChars: 65536,
  maxParts: 512,
  maxDepth: 32,
  maxGates: 250_000,
  budgetMs: 250,
});

export function resolveLimits(partial?: Partial<Limits>): Limits {
  const limits: Limits = { ...DEFAULT_LIMITS };
  if (partial) {
    for (const key of Object.keys(limits) as (keyof Limits)[]) {
      const value = partial[key];
      if (typeof value === "number" && Number.isFinite(value) && value > 0) limits[key] = value;
    }
  }
  return limits;
}

// ---------------------------------------------------------------------------------------------
// Errors raised by API misuse (a value that does not fit a pin, an unknown pin name). Mistakes in
// the learner's HDL are never thrown: they come back as Diagnostics.
// ---------------------------------------------------------------------------------------------

export class HdlError extends Error {
  readonly hint?: string;
  constructor(message: string, hint?: string) {
    super(hint ? `${message} ${hint}` : message);
    this.name = "HdlError";
    this.hint = hint;
  }
}

// ---------------------------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------------------------

export const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Words with a meaning in the language: they cannot name a chip, pin or net. */
export const RESERVED_WORDS: ReadonlySet<string> = new Set(["CHIP", "IN", "OUT", "PARTS", "true", "false"]);
/** The two primitives written natively. A learner chip cannot take these names. */
export const PRIMITIVE_NAMES: readonly string[] = ["Nand", "DFF"];
export const MAX_BUS_WIDTH = 32;

// ---------------------------------------------------------------------------------------------
// Registry of native chips
// ---------------------------------------------------------------------------------------------

const registry = new Map<string, BuiltinChip>();

/** A readable reason a chip definition cannot be registered, or undefined when it is fine. */
export function checkBuiltinDefinition(chip: BuiltinChip): string | undefined {
  if (typeof chip.name !== "string" || !IDENTIFIER_PATTERN.test(chip.name)) return "the name must be an identifier (letters, digits, underscore).";
  if (RESERVED_WORDS.has(chip.name)) return `"${chip.name}" is a reserved word of the language.`;
  if (typeof chip.create !== "function") return "it has no create() function.";
  if (typeof chip.doc?.summary !== "string") return "it needs doc.summary text.";
  const seen = new Set<string>();
  for (const [kind, pins] of [["input", chip.inputs], ["output", chip.outputs]] as const) {
    if (!Array.isArray(pins)) return `${kind}s must be a list of pins.`;
    for (const pin of pins) {
      if (!IDENTIFIER_PATTERN.test(pin.name) || RESERVED_WORDS.has(pin.name)) return `${kind} pin "${pin.name}" is not a valid pin name.`;
      if (!Number.isInteger(pin.width) || pin.width < 1 || pin.width > MAX_BUS_WIDTH) return `pin "${pin.name}" must be 1..${MAX_BUS_WIDTH} bits wide.`;
      if (seen.has(pin.name)) return `pin name "${pin.name}" is used twice.`;
      seen.add(pin.name);
    }
  }
  if (chip.comb) {
    const outputs = new Set(chip.outputs.map(pin => pin.name));
    const inputs = new Set(chip.inputs.map(pin => pin.name));
    for (const [out, deps] of Object.entries(chip.comb)) {
      if (!outputs.has(out)) return `comb lists "${out}", which is not an output pin.`;
      for (const dep of deps) if (!inputs.has(dep)) return `comb says output "${out}" reads "${dep}", which is not an input pin.`;
    }
  }
  return undefined;
}

/** Register a reference built-in (or replace an earlier registration of the same name). */
export function registerBuiltin(chip: BuiltinChip): void {
  if (PRIMITIVE_NAMES.includes(chip.name)) throw new HdlError(`Cannot register chip "${chip.name}": Nand and DFF are the fixed primitives.`);
  const problem = checkBuiltinDefinition(chip);
  if (problem) throw new HdlError(`Cannot register chip "${chip.name}": ${problem}`);
  registry.set(chip.name, chip);
}

/** Register one of the two primitives. Internal: builtins.ts calls this once at start-up. */
export function registerPrimitive(chip: BuiltinChip): void {
  if (!PRIMITIVE_NAMES.includes(chip.name)) throw new HdlError(`"${chip.name}" is not a primitive.`);
  const problem = checkBuiltinDefinition(chip);
  if (problem) throw new HdlError(`Cannot register primitive "${chip.name}": ${problem}`);
  registry.set(chip.name, chip);
}

export function getBuiltin(name: string): BuiltinChip | undefined {
  return registry.get(name);
}

export function builtinNames(): string[] {
  return [...registry.keys()].sort();
}
