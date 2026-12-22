/** Original, bounded scalar teaching simulator. Not a full course HDL runtime. */
export type Bit = 0 | 1;
export type Pins = Record<string, Bit>;
export type ChipLibrary = Record<string, string>;
export interface Part { type: string; connections: Record<string, string> }
export interface ChipDefinition { name: string; inputs: string[]; outputs: string[]; parts: Part[] }
export interface GateTrace {
  id: string; chip: "Nand"; inputs: Pins; outputs: Pins;
  /** Flattened net identities for a visual circuit; reused chip pins retain their parent nets. */
  connections: Record<string, string>;
}
export interface Evaluation { chip: string; outputs: Pins; signals: Pins; trace: GateTrace[] }
export interface TruthSpec { inputs: string[]; outputs: string[]; expected: (inputs: Pins) => Pins }
export interface TruthCase { inputs: Pins; expected: Pins; actual: Pins; passed: boolean }
export class LearningError extends Error { constructor(message: string) { super(message); this.name = "LearningError"; } }
const own = (object: object, key: string) => Object.hasOwn(object, key);
const primitive: ChipDefinition = { name: "Nand", inputs: ["a", "b"], outputs: ["out"], parts: [] };

export function parseChip(source: string): ChipDefinition {
  if (source.length > 65536) throw new LearningError("Chip source exceeds the 64 KiB learning limit.");
  // Replace comments with spaces, retaining offsets and line numbers for diagnostics.
  const clean = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, comment => comment.replace(/[^\r\n]/g, " "));
  const tokens: { text: string; at: number }[] = [];
  const pattern = /\s+|[A-Za-z_][A-Za-z0-9_]*|[{},;():=]/gy;
  let at = 0;
  while (at < clean.length) {
    pattern.lastIndex = at;
    const match = pattern.exec(clean);
    if (!match) throw new LearningError(`Line ${clean.slice(0, at).split("\n").length}: unsupported character. This lab supports scalar pins only (no buses or clocked chips).`);
    if (!/^\s+$/.test(match[0])) tokens.push({ text: match[0], at });
    at = pattern.lastIndex;
  }
  let cursor = 0;
  const fail = (message: string): never => { throw new LearningError(`Line ${clean.slice(0, tokens[cursor]?.at ?? clean.length).split("\n").length}: ${message}`); };
  const peek = () => tokens[cursor]?.text;
  const take = (text: string) => { if (peek() !== text) fail(`Expected '${text}', found '${peek() ?? "end of file"}'.`); cursor++; };
  const identifier = () => { const text = peek(); if (!text || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(text)) return fail("Expected a pin, net or chip name."); cursor++; return text; };
  const names = () => { const result = [identifier()]; while (peek() === ",") { take(","); result.push(identifier()); } take(";"); return result; };
  take("CHIP"); const name = identifier(); take("{"); take("IN"); const inputs = names(); take("OUT"); const outputs = names(); take("PARTS"); take(":");
  const reserved = new Set(["true", "false", "CHIP", "IN", "OUT", "PARTS"]);
  if ([...inputs, ...outputs].some(pin => reserved.has(pin)) || new Set([...inputs, ...outputs]).size !== inputs.length + outputs.length) fail("Input/output names must be unique and must not use reserved words.");
  const parts: Part[] = [];
  while (peek() !== "}") {
    if (parts.length >= 256) fail("A learning chip supports at most 256 parts.");
    const type = identifier(); take("("); const connections: Record<string, string> = Object.create(null);
    do {
      const pin = identifier(); take("="); const net = identifier();
      if (own(connections, pin)) fail(`Pin '${pin}' is connected twice in ${type}.`);
      connections[pin] = net;
      if (peek() !== ",") break;
      take(",");
    } while (true);
    take(")"); take(";"); parts.push({ type, connections });
  }
  take("}"); if (peek()) fail("Unexpected content after the chip definition.");
  return { name, inputs, outputs, parts };
}

export function evaluateChip(source: string, inputs: Pins, library: ChipLibrary = {}): Evaluation {
  if (Object.keys(library).length > 64) throw new LearningError("The learning library supports at most 64 chips.");
  const top = parseChip(source);
  if (top.name === "Nand") throw new LearningError("Nand is the fixed primitive; give your composed chip another name.");
  const definitions = new Map<string, ChipDefinition>([[top.name, top], ["Nand", primitive]]);
  const trace: GateTrace[] = [];
  const definition = (name: string) => {
    if (definitions.has(name)) return definitions.get(name)!;
    if (!own(library, name)) throw new LearningError(`Unknown chip '${name}'. Complete or import that dependency, or use primitive Nand.`);
    const chip = parseChip(library[name]);
    if (chip.name !== name) throw new LearningError(`Library key '${name}' contains CHIP ${chip.name}; the names must match.`);
    definitions.set(name, chip); return chip;
  };
  const evaluate = (chip: ChipDefinition, values: Pins, path: string, ancestors: string[], links: Record<string, string>): { outputs: Pins; signals: Pins } => {
    if (ancestors.length > 32 || ancestors.includes(chip.name)) throw new LearningError(`Recursive or too-deep chip hierarchy at ${path}.`);
    for (const pin of chip.inputs) if (!own(values, pin) || (values[pin] !== 0 && values[pin] !== 1)) throw new LearningError(`${path}: input '${pin}' needs a 0 or 1.`);
    for (const pin of Object.keys(values)) if (!chip.inputs.includes(pin)) throw new LearningError(`${path}: unknown input '${pin}'.`);
    if (chip.name === "Nand") {
      if (trace.length >= 2048) throw new LearningError("Circuit exceeds 2048 primitive gates; simplify this learning exercise.");
      const outputs: Pins = { out: values.a && values.b ? 0 : 1 };
      trace.push({ id: path, chip: "Nand", inputs: { ...values }, outputs, connections: { ...links } });
      return { outputs, signals: { ...values, ...outputs } };
    }
    const signals: Pins = Object.assign(Object.create(null), values, { true: 1, false: 0 });
    const drivers = new Map<string, { index: number; pin: string }>();
    const children = chip.parts.map((part, index) => {
      const child = definition(part.type); const known = [...child.inputs, ...child.outputs];
      for (const pin of Object.keys(part.connections)) if (!known.includes(pin)) throw new LearningError(`${path}/${index}:${part.type}: unknown pin '${pin}'. Expected ${known.join(", ")}.`);
      for (const pin of known) if (!own(part.connections, pin)) throw new LearningError(`${path}/${index}:${part.type}: connect pin '${pin}'.`);
      for (const pin of child.outputs) {
        const net = part.connections[pin];
        if (own(signals, net) || drivers.has(net)) throw new LearningError(`${path}: net '${net}' has multiple drivers or drives an input/constant.`);
        drivers.set(net, { index, pin });
      }
      return child;
    });
    const cache = new Map<number, Pins>(); const active = new Set<number>();
    const resolve = (net: string): Bit => {
      if (own(signals, net)) return signals[net];
      const driver = drivers.get(net);
      if (!driver) throw new LearningError(`${path}: net '${net}' is undriven. Wire it to an input or a part output.`);
      if (!cache.has(driver.index)) {
        if (active.has(driver.index)) throw new LearningError(`${path}: combinational feedback at '${net}'. A gate cannot depend on its own output.`);
        active.add(driver.index);
        const part = chip.parts[driver.index]; const child = children[driver.index];
        const childInputs: Pins = Object.create(null);
        for (const pin of child.inputs) childInputs[pin] = resolve(part.connections[pin]);
        const childLinks = Object.fromEntries([...child.inputs, ...child.outputs].map(pin => {
          const net = part.connections[pin];
          return [pin, net === "true" || net === "false" ? net : own(links, net) ? links[net] : `${path}/${net}`];
        }));
        const result = evaluate(child, childInputs, `${path}/${driver.index}:${part.type}`, [...ancestors, chip.name], childLinks);
        cache.set(driver.index, result.outputs); active.delete(driver.index);
        for (const pin of child.outputs) signals[part.connections[pin]] = result.outputs[pin];
      }
      return signals[net];
    };
    const outputs: Pins = Object.create(null);
    for (const pin of chip.outputs) outputs[pin] = resolve(pin);
    // Resolve unused logic too: disconnected erroneous parts must not silently pass.
    for (const net of drivers.keys()) resolve(net);
    return { outputs, signals };
  };
  const result = evaluate(top, inputs, top.name, [], Object.fromEntries([...top.inputs, ...top.outputs].map(pin => [pin, `${top.name}/${pin}`])));
  return { chip: top.name, ...result, trace };
}

export function verifyTruthTable(source: string, spec: TruthSpec, library: ChipLibrary = {}): { passed: boolean; cases: TruthCase[] } {
  if (spec.inputs.length > 8) throw new LearningError("Exhaustive learning checks support at most eight scalar inputs.");
  const chip = parseChip(source);
  const same = (a: string[], b: string[]) => a.length === b.length && a.every(pin => b.includes(pin));
  if (!same(chip.inputs, spec.inputs) || !same(chip.outputs, spec.outputs)) throw new LearningError(`Keep the lesson interface: IN ${spec.inputs.join(", ")}; OUT ${spec.outputs.join(", ")}.`);
  const cases: TruthCase[] = [];
  for (let mask = 0; mask < 2 ** spec.inputs.length; mask++) {
    const inputs: Pins = Object.fromEntries(spec.inputs.map((pin, index) => [pin, ((mask >> (spec.inputs.length - index - 1)) & 1) as Bit]));
    const expected = spec.expected({ ...inputs }); const actual = evaluateChip(source, inputs, library).outputs;
    for (const pin of spec.outputs) if (!own(expected, pin) || (expected[pin] !== 0 && expected[pin] !== 1)) throw new LearningError(`Expected output '${pin}' must be 0 or 1.`);
    cases.push({ inputs, expected, actual, passed: spec.outputs.every(pin => actual[pin] === expected[pin]) });
  }
  return { passed: cases.every(item => item.passed), cases };
}
