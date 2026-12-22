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

/** The line that each part stands on, for the messages. */
const lineOf = new WeakMap<Part, number>();
/** "a, b and out" */
const list = (names: string[]) => names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names.join("");

export function parseChip(source: string): ChipDefinition {
  if (source.length > 65536) throw new LearningError("Chip source exceeds the 64 KiB learning limit.");
  // Replace comments with spaces, retaining offsets and line numbers for diagnostics.
  const clean = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, comment => comment.replace(/[^\r\n]/g, " "));
  const tokens: { text: string; line: number }[] = [];
  const pattern = /\s+|[A-Za-z_][A-Za-z0-9_]*|[{},;():=]/gy;
  let at = 0, row = 1;
  while (at < clean.length) {
    pattern.lastIndex = at;
    const match = pattern.exec(clean);
    if (!match) throw new LearningError(`Line ${row}: ${/[0-9]/.test(clean[at])
      ? "A name cannot begin with a number. For a fixed 0 write false, for a fixed 1 write true."
      : `The sign "${clean[at]}" cannot be used here. ${/[[\].]/.test(clean[at]) ? "These labs know single wires only, no buses." : "A name has letters, numbers and _ only."}`}`);
    if (!/^\s+$/.test(match[0])) tokens.push({ text: match[0], line: row });
    else row += match[0].split("\n").length - 1;
    at = pattern.lastIndex;
  }
  let cursor = 0;
  /** The line of a word; behind the last one, the last line with text on it. */
  const line = (index = cursor) => tokens[Math.min(index, tokens.length - 1)]?.line ?? 1;
  const fail = (message: string): never => { throw new LearningError(`Line ${line()}: ${message}`); };
  const peek = () => tokens[cursor]?.text;
  const isName = (text = peek()) => text !== undefined && /^[A-Za-z_]/.test(text);
  /** A sign that is not there belongs to the end of the line before, when the next word stands on a later one. */
  const missing = (what: string): never => {
    if (cursor > 0 && (cursor >= tokens.length || line() > line(cursor - 1))) throw new LearningError(`${what} is missing at the end of line ${line(cursor - 1)}.`);
    return fail(`${what} is missing before ${isName() ? peek() : `"${peek() ?? ""}"`}.`);
  };
  const take = (text: string) => {
    if (peek() !== text) { if (isName(text) && peek()) fail(`Write ${text} here, not ${peek()}.`); missing(isName(text) ? text : `A "${text}"`); }
    cursor++;
  };
  const identifier = () => { const text = peek(); if (!text || !isName()) return missing("A name"); cursor++; return text; };
  const pins = new Set<string>();
  const names = () => {
    const result: string[] = [];
    do {
      if (result.length) take(",");
      if (["CHIP", "IN", "OUT", "PARTS"].includes(peek())) fail(`A name is missing before ${peek()}.`);
      if (peek() === "true" || peek() === "false") fail(`${peek()} is a fixed value and cannot be the name of a pin.`);
      if (pins.has(peek())) fail(`The name ${peek()} stands twice. Give each pin its own name.`);
      result.push(identifier()); pins.add(result.at(-1)!);
    } while (peek() === ",");
    if (isName() && line() === line(cursor - 1)) missing('A "," or ";"');
    take(";"); return result;
  };
  if (!tokens.length) fail("The text is empty. A gate begins with CHIP and its name.");
  take("CHIP"); const name = identifier(); take("{"); take("IN"); const inputs = names(); take("OUT"); const outputs = names(); take("PARTS"); take(":");
  const parts: Part[] = [];
  while (peek() !== "}") {
    if (!peek()) fail('The "}" at the end is missing.');
    if (!isName()) fail(`The "${peek()}" does not belong here. A gate begins with its name, as in Nand(a=a, b=b, out=out);`);
    if (parts.length >= 256) fail("A learning chip supports at most 256 parts.");
    const place = line();
    const type = identifier(); take("("); const connections: Record<string, string> = Object.create(null);
    do {
      const pin = identifier(); take("="); const net = identifier();
      if (own(connections, pin)) fail(`The pin ${pin} of ${type} is connected twice.`);
      connections[pin] = net;
      if (isName() && tokens[cursor + 1]?.text === "=") missing('A ","');
      if (peek() !== ",") break;
      take(",");
    } while (true);
    take(")"); take(";"); const part = { type, connections }; lineOf.set(part, place); parts.push(part);
  }
  take("}"); if (peek()) fail('There is more text after the last "}". Take it away, or move it before the "}".');
  return { name, inputs, outputs, parts };
}

export function evaluateChip(source: string, inputs: Pins, library: ChipLibrary = {}): Evaluation {
  if (Object.keys(library).length > 64) throw new LearningError("The learning library supports at most 64 chips.");
  const top = parseChip(source);
  if (top.name === "Nand") throw new LearningError("Nand is built in already. Give your chip another name.");
  const definitions = new Map<string, ChipDefinition>([[top.name, top], ["Nand", primitive]]);
  const trace: GateTrace[] = [];
  const definition = (name: string, problem: (text: string) => LearningError) => {
    if (definitions.has(name)) return definitions.get(name)!;
    if (!own(library, name)) {
      const known = ["Nand", ...Object.keys(library)], meant = known.find(item => item.toLowerCase() === name.toLowerCase());
      throw problem(!meant ? `There is no chip called ${name} here. You can use ${list(known)}.`
        : meant.slice(1) === name.slice(1) && meant[0] !== meant[0].toLowerCase() ? `Write ${meant} with a capital ${meant[0]}, not ${name}.`
        : `Write ${meant}, not ${name}. Capital and small letters count.`);
    }
    const chip = parseChip(library[name]);
    if (chip.name !== name) throw new LearningError(`Library key '${name}' contains CHIP ${chip.name}; the names must match.`);
    definitions.set(name, chip); return chip;
  };
  const evaluate = (chip: ChipDefinition, values: Pins, path: string, ancestors: string[], links: Record<string, string>): { outputs: Pins; signals: Pins } => {
    const problem = (text: string, part?: Part) => {
      const line = part && lineOf.get(part);
      return new LearningError(ancestors.length ? `In your chip ${chip.name}${line ? `, line ${line}` : ""}: ${text}` : line ? `Line ${line}: ${text}` : text);
    };
    if (ancestors.length > 32) throw new LearningError("There are more than 32 gates inside each other. Build this chip with fewer levels.");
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
      if (part.type === chip.name || ancestors.includes(part.type)) throw problem(`A gate cannot use itself. Build ${part.type} from other gates.`, part);
      const child = definition(part.type, text => problem(text, part)); const known = [...child.inputs, ...child.outputs];
      for (const pin of Object.keys(part.connections)) if (!known.includes(pin)) throw problem(`${part.type} has the pins ${list(known)}. There is no pin ${pin}.`, part);
      for (const pin of known) if (!own(part.connections, pin)) throw problem(`Connect the pin ${pin} of ${part.type} too: write ${pin}= and the name of a wire.`, part);
      for (const pin of child.outputs) {
        const net = part.connections[pin];
        if (chip.inputs.includes(net)) throw problem(`${net} is an input of ${chip.name}. Connect ${pin} of ${part.type} to an output or to a new wire.`, part);
        if (own(signals, net)) throw problem(`${net} is a fixed value. Connect ${pin} of ${part.type} to an output or to a new wire.`, part);
        if (drivers.has(net)) throw problem(`Two outputs drive ${net}. Give one of them a wire with another name.`, part);
        drivers.set(net, { index, pin });
      }
      return child;
    });
    const cache = new Map<number, Pins>(); const active = new Set<number>();
    const resolve = (net: string, reader?: Part): Bit => {
      if (own(signals, net)) return signals[net];
      const driver = drivers.get(net);
      if (!driver) throw chip.outputs.includes(net) ? problem(`Nothing drives ${net} yet. Connect it to the output of a gate.`, reader)
        : problem(`There is no wire called ${net}. Use an input (${chip.inputs.join(", ")}) or a wire that the output of a gate drives.`, reader);
      if (!cache.has(driver.index)) {
        if (active.has(driver.index)) throw problem(`The wire ${net} goes round in a circle: a gate cannot wait for its own output.`, chip.parts[driver.index]);
        active.add(driver.index);
        const part = chip.parts[driver.index]; const child = children[driver.index];
        const childInputs: Pins = Object.create(null);
        for (const pin of child.inputs) childInputs[pin] = resolve(part.connections[pin], part);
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
  if (!same(chip.inputs, spec.inputs) || !same(chip.outputs, spec.outputs)) throw new LearningError(`Leave the lines IN and OUT as the lesson gave them: IN ${spec.inputs.join(", ")}; OUT ${spec.outputs.join(", ")};`);
  const cases: TruthCase[] = [];
  for (let mask = 0; mask < 2 ** spec.inputs.length; mask++) {
    const inputs: Pins = Object.fromEntries(spec.inputs.map((pin, index) => [pin, ((mask >> (spec.inputs.length - index - 1)) & 1) as Bit]));
    const expected = spec.expected({ ...inputs }); const actual = evaluateChip(source, inputs, library).outputs;
    for (const pin of spec.outputs) if (!own(expected, pin) || (expected[pin] !== 0 && expected[pin] !== 1)) throw new LearningError(`Expected output '${pin}' must be 0 or 1.`);
    cases.push({ inputs, expected, actual, passed: spec.outputs.every(pin => actual[pin] === expected[pin]) });
  }
  return { passed: cases.every(item => item.passed), cases };
}
