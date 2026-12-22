// Elaboration: turn a parsed chip into a checked ElabChip (docs/NAND_COURSE_ARCHITECTURE.md section 2).
//
// Checks, all reported as Diagnostics with a line, column and a plain-English hint:
//   library resolution (unknown chip, chip with errors, recursion, depth), pin names and slices,
//   width agreement on both sides of every connection (constants adapt), every input bit of every
//   part connected exactly once, internal net width inference, driver analysis (net read but never
//   driven, bit driven twice, partially driven bus, a bit of the chip's own OUT pins nothing drives,
//   driving an input or a constant), the part cap, the size cap, and per-pin combinational loops.
//
// A chip is elaborated once per name per run (the cache), and diagnostics are tagged with the chip
// whose source their line and column refer to.

import { bitRunsText, closestName, plural, rangeText } from "./bits";
import type { ElabBinding, ElabChip, ElabCounts, ElabNet, ElabPart, PartKind } from "./elabTypes";
import { isPrimitiveName } from "./elabTypes";
import { analyseCombinational } from "./loops";
import {
  builtinNames, isBuiltinChip,
  type BuiltinChip, type ChipDef, type ChipLibrary, type Diagnostic, type Limits, type PartDef, type PinSpec, type SourceRange,
} from "./types";

export interface ElabResult {
  /** Present only when neither the chip nor any chip it uses has an error. */
  chip?: ElabChip;
  diagnostics: Diagnostic[];
}

const TOP_KEY = "\u0000top";

interface Context {
  library: ChipLibrary;
  limits: Limits;
  cache: Map<string, ElabChip | null>;
  stack: { key: string; name: string }[];
  /** Diagnostics per chip, keyed by library name (or TOP_KEY); insertion order is elaboration order. */
  chipDiagnostics: Map<string, Diagnostic[]>;
  libraryReported: Set<string>;
}

interface Resolved {
  kind: PartKind;
  builtin?: BuiltinChip;
  chip?: ElabChip;
  inputs: PinSpec[];
  outputs: PinSpec[];
}

interface RawBinding {
  part: number;
  binding: PartDef["bindings"][number];
  isInput: boolean;
  pinIndex: number;
  pinLo: number;
  width: number;
}

function describePins(inputs: PinSpec[], outputs: PinSpec[]): string {
  const list = (pins: PinSpec[]) => pins.map(p => (p.width > 1 ? `${p.name}[${p.width}]` : p.name)).join(", ");
  const parts: string[] = [];
  if (inputs.length) parts.push(`${list(inputs)} (${inputs.length === 1 ? "input" : "inputs"})`);
  if (outputs.length) parts.push(`${list(outputs)} (${outputs.length === 1 ? "output" : "outputs"})`);
  return parts.length ? parts.join(" and ") : "no pins";
}

function sliceText(name: string, lo: number | undefined, hi: number | undefined): string {
  return lo === undefined ? name : `${name}[${rangeText(lo, hi ?? lo)}]`;
}

class ChipElaborator {
  private readonly diags: Diagnostic[] = [];
  private errorCount = 0;
  private readonly brokenReported = new Set<string>();

  constructor(private readonly def: ChipDef, private readonly ctx: Context) {}

  diagnostics(): Diagnostic[] {
    return [...this.diags].sort((a, b) => a.line - b.line || a.column - b.column);
  }

  private error(code: string, message: string, range: SourceRange, hint?: string): void {
    this.errorCount++;
    this.diags.push({
      severity: "error", code, message, hint, chip: this.def.name,
      line: range.line, column: range.column, endLine: range.endLine, endColumn: Math.max(range.endColumn, range.column + 1),
    });
  }

  private warn(code: string, message: string, range: SourceRange, hint?: string): void {
    this.diags.push({
      severity: "warning", code, message, hint, chip: this.def.name,
      line: range.line, column: range.column, endLine: range.endLine, endColumn: Math.max(range.endColumn, range.column + 1),
    });
  }

  // ---- library resolution --------------------------------------------------------------------
  private resolvePart(part: PartDef): Resolved | undefined {
    const name = part.chip;
    const ctx = this.ctx;
    if (name === this.def.name) {
      this.error("elab.recursion", `Chip "${name}" uses itself as a part, so it would contain itself forever.`, part.chipRange,
        "Build the chip out of other chips, such as Nand or chips you have already finished.");
      return undefined;
    }
    const loopAt = ctx.stack.findIndex(entry => entry.key === name);
    if (loopAt >= 0) {
      const names = ctx.stack.slice(loopAt).map(entry => entry.name);
      names.push(name);
      this.error("elab.recursion", `Chips use each other in a circle: ${names.join(" -> ")}.`, part.chipRange,
        "A chip cannot contain itself, directly or through other chips. Break the circle by building one of them from simpler chips.");
      return undefined;
    }
    const ref = ctx.library.resolve(name);
    if (!ref) {
      const broken = (ctx.library.diagnostics?.(name) ?? []).filter(d => d.severity === "error");
      if (broken.length > 0) {
        this.reportLibraryErrors(name, broken);
        this.brokenUse(name, part);
        return undefined;
      }
      const candidates = ctx.library.names?.() ?? builtinNames();
      const guess = closestName(name, candidates);
      this.error("elab.unknown-chip", `Unknown chip "${name}".`, part.chipRange,
        guess ? `Did you mean "${guess}"? Check the spelling.`
          : "Check the spelling, or finish that chip and add it to your library first. Nand and DFF are the two primitives; every other chip is built from them or is a reference chip.");
      return undefined;
    }
    if (isBuiltinChip(ref)) {
      const kind: PartKind = ref.name === "Nand" ? "nand" : ref.name === "DFF" ? "dff" : "builtin";
      return { kind, builtin: ref, inputs: ref.inputs, outputs: ref.outputs };
    }
    let child = ctx.cache.get(name);
    if (child === undefined) {
      if (ctx.stack.length + 1 > ctx.limits.maxDepth) {
        this.error("elab.too-deep", `The chip hierarchy is more than ${ctx.limits.maxDepth} levels deep at "${name}".`, part.chipRange,
          "Real designs rarely need this many layers. Look for a long chain of chips that only wrap the next one.");
        return undefined;
      }
      child = elaborateDef(ref, name, ctx);
      ctx.cache.set(name, child);
    }
    if (child === null) {
      this.brokenUse(name, part);
      return undefined;
    }
    return { kind: "chip", chip: child, inputs: child.inputs, outputs: child.outputs };
  }

  private reportLibraryErrors(name: string, broken: Diagnostic[]): void {
    const key = `lib:${name}`;
    if (this.ctx.libraryReported.has(key)) return;
    this.ctx.libraryReported.add(key);
    this.ctx.chipDiagnostics.set(key, broken.map(d => ({ ...d, chip: d.chip ?? name })));
  }

  private brokenUse(name: string, part: PartDef): void {
    if (this.brokenReported.has(name)) return;
    this.brokenReported.add(name);
    this.error("elab.chip-has-errors", `Chip "${name}" has errors, so it cannot be used as a part yet.`, part.chipRange,
      `Fix the errors reported for ${name} first. Until then you can use the reference ${name} chip instead if one exists.`);
  }

  // ---- the main pass -------------------------------------------------------------------------
  run(): ElabChip | null {
    const def = this.def;
    const limits = this.ctx.limits;
    if (def.parts.length > limits.maxParts) {
      this.error("elab.too-many-parts", `This chip has ${def.parts.length} parts, but the limit is ${limits.maxParts}.`, def.parts[limits.maxParts].chipRange,
        "Group related parts into smaller chips and use those chips as parts.");
      return null;
    }

    // Pins are nets of the chip.
    const nets: ElabNet[] = [];
    const netByName = new Map<string, number>();
    let offset = 0;
    const addNet = (name: string, width: number, kind: ElabNet["kind"], pinIndex: number): number => {
      netByName.set(name, nets.length);
      nets.push({ name, width, kind, pinIndex, offset });
      offset += width;
      return nets.length - 1;
    };
    def.inputs.forEach((pin, i) => {
      if (netByName.has(pin.name)) this.error("elab.duplicate-pin", `The pin name "${pin.name}" is used twice.`, def.inputRanges[i] ?? def.nameRange, "Pin names must be unique across IN and OUT.");
      else addNet(pin.name, pin.width, "in", i);
    });
    def.outputs.forEach((pin, i) => {
      if (netByName.has(pin.name)) this.error("elab.duplicate-pin", `The pin name "${pin.name}" is used twice.`, def.outputRanges[i] ?? def.nameRange, "Pin names must be unique across IN and OUT.");
      else addNet(pin.name, pin.width, "out", i);
    });
    if (this.errorCount > 0) return null;

    // Resolve each part's chip. A part that cannot be resolved still names nets; those names are
    // "poisoned" so one mistake does not produce a stream of follow-on errors.
    const poisoned = new Set<string>();
    const poison = (binding: PartDef["bindings"][number]): void => {
      if (binding.net.kind === "net") poisoned.add(binding.net.name);
    };
    const resolved: (Resolved | undefined)[] = def.parts.map(part => this.resolvePart(part));
    resolved.forEach((r, i) => { if (!r) def.parts[i].bindings.forEach(poison); });

    // Pass A: the pin side of every connection.
    const raws: RawBinding[] = [];
    const tainted = new Array<boolean>(def.parts.length).fill(false);
    def.parts.forEach((part, pi) => {
      const r = resolved[pi];
      if (!r) { tainted[pi] = true; return; }
      const pinMap = new Map<string, { isInput: boolean; index: number; spec: PinSpec }>();
      r.inputs.forEach((spec, index) => pinMap.set(spec.name, { isInput: true, index, spec }));
      r.outputs.forEach((spec, index) => pinMap.set(spec.name, { isInput: false, index, spec }));
      for (const binding of part.bindings) {
        const info = pinMap.get(binding.pin.name);
        if (!info) {
          const guess = closestName(binding.pin.name, pinMap.keys());
          this.error("elab.unknown-pin", `Chip "${part.chip}" has no pin called "${binding.pin.name}".`, binding.pin.range,
            `${guess ? `Did you mean "${guess}"? ` : ""}${part.chip} has ${describePins(r.inputs, r.outputs)}.`);
          tainted[pi] = true; poison(binding);
          continue;
        }
        const lo = binding.pin.lo ?? 0;
        const hi = binding.pin.lo === undefined ? info.spec.width - 1 : (binding.pin.hi ?? lo);
        if (hi >= info.spec.width) {
          this.error("elab.slice-range", `Pin "${info.spec.name}" of ${part.chip} is ${plural(info.spec.width, "bit")} wide, so ${sliceText(info.spec.name, binding.pin.lo, binding.pin.hi)} does not exist.`, binding.pin.range,
            info.spec.width === 1 ? `A single-wire pin has no bit numbers: write ${info.spec.name}=...` : `The bits of ${info.spec.name} are numbered 0 to ${info.spec.width - 1}; bit 0 is the least significant.`);
          tainted[pi] = true; poison(binding);
          continue;
        }
        raws.push({ part: pi, binding, isInput: info.isInput, pinIndex: info.index, pinLo: lo, width: hi - lo + 1 });
      }
    });

    // Pass B: internal nets are born as the destination of an output pin. Their width is the highest
    // bit any connection drives, plus one.
    const maxHi = new Map<string, number>();
    const order: string[] = [];
    for (const raw of raws) {
      if (raw.isInput) continue;
      const net = raw.binding.net;
      if (net.kind !== "net" || netByName.has(net.name)) continue;
      const hi = net.lo === undefined ? raw.width - 1 : (net.hi ?? net.lo);
      if (!maxHi.has(net.name)) order.push(net.name);
      maxHi.set(net.name, Math.max(maxHi.get(net.name) ?? 0, hi));
    }
    for (const name of order) addNet(name, (maxHi.get(name) ?? 0) + 1, "internal", -1);
    const netBits = offset;

    // Pass C: the net side of every connection, widths, and direction.
    const bindingsByPart: ElabBinding[][] = def.parts.map(() => []);
    for (const raw of raws) {
      const part = def.parts[raw.part];
      const r = resolved[raw.part]!;
      const b = raw.binding;
      const pinSpec = (raw.isInput ? r.inputs : r.outputs)[raw.pinIndex];
      const pinText = `${sliceText(pinSpec.name, b.pin.lo, b.pin.hi)}`;
      if (b.net.kind === "const") {
        if (!raw.isInput) {
          this.error("elab.drives-constant", `"${b.net.value ? "true" : "false"}" is a constant, so the output pin "${pinSpec.name}" of ${part.chip} cannot be connected to it.`, b.net.range,
            "Leave the output unconnected if you do not need it, or give it a net name such as out=result.");
          tainted[raw.part] = true;
          continue;
        }
        bindingsByPart[raw.part].push({ pin: raw.pinIndex, isInput: true, pinLo: raw.pinLo, width: raw.width, net: -1, netLo: 0, value: b.net.value, source: b });
        continue;
      }
      const index = netByName.get(b.net.name);
      if (index === undefined) {
        if (!poisoned.has(b.net.name)) {
          const guess = closestName(b.net.name, netByName.keys());
          this.error("elab.undriven", `"${b.net.name}" is read here, but nothing drives it: there is no input, output or part output called "${b.net.name}".`, b.net.range,
            `${guess ? `Did you mean "${guess}"? ` : ""}A net gets its value from an input pin of the chip or from a part's output, as in Not(in=a, out=${b.net.name}).`);
        }
        tainted[raw.part] = true;
        continue;
      }
      const net = nets[index];
      const netLo = b.net.lo ?? 0;
      const netHi = b.net.lo === undefined ? net.width - 1 : (b.net.hi ?? netLo);
      if (netHi >= net.width) {
        this.error("elab.slice-range", `"${net.name}" is only ${plural(net.width, "bit")} wide, so ${sliceText(net.name, b.net.lo, b.net.hi)} does not exist.`, b.net.range,
          net.kind === "internal"
            ? `The width of the internal net "${net.name}" is set by the part outputs that drive it (bits 0 to ${net.width - 1} here).`
            : `The bits of ${net.name} are numbered 0 to ${net.width - 1}; bit 0 is the least significant.`);
        tainted[raw.part] = true;
        continue;
      }
      const netWidth = netHi - netLo + 1;
      if (netWidth !== raw.width) {
        this.error("elab.width-mismatch",
          `${raw.isInput ? "Input" : "Output"} pin "${pinText}" of ${part.chip} is ${plural(raw.width, "bit")} wide, but "${sliceText(net.name, b.net.lo, b.net.hi)}" is ${plural(netWidth, "bit")} wide.`,
          b.range, "Both sides of = must have the same number of bits. Use a bit range such as x[0..7] on either side to pick the bits you mean; true and false adapt to any width.");
        tainted[raw.part] = true;
        continue;
      }
      if (!raw.isInput && net.kind === "in") {
        this.error("elab.drives-input", `"${net.name}" is an input of this chip, so a part cannot drive it.`, b.net.range,
          `Inputs get their values from outside the chip. Connect ${part.chip}'s output to another net name instead.`);
        tainted[raw.part] = true;
        continue;
      }
      bindingsByPart[raw.part].push({ pin: raw.pinIndex, isInput: raw.isInput, pinLo: raw.pinLo, width: raw.width, net: index, netLo, value: 0, source: b });
    }

    // Per-part coverage: every input bit connected exactly once.
    def.parts.forEach((part, pi) => {
      const r = resolved[pi];
      if (!r || tainted[pi]) return;
      r.inputs.forEach((spec, i) => {
        const claimed = new Int32Array(spec.width).fill(-1);
        const reported = new Set<number>();
        for (const binding of bindingsByPart[pi]) {
          if (!binding.isInput || binding.pin !== i) continue;
          const doubled: number[] = [];
          for (let k = 0; k < binding.width; k++) {
            const bit = binding.pinLo + k;
            if (claimed[bit] >= 0) doubled.push(bit); else claimed[bit] = pi;
          }
          if (doubled.length > 0 && !reported.has(binding.pinLo)) {
            reported.add(binding.pinLo);
            this.error("elab.pin-twice", `${spec.width === 1 ? `Pin "${spec.name}"` : `${doubled.length === 1 ? "Bit" : "Bits"} ${bitRunsText(doubled)} of pin "${spec.name}"`} of ${part.chip} ${doubled.length === 1 ? "is" : "are"} connected twice.`,
              binding.source.pin.range, "Each input bit takes exactly one connection. Remove one of them, or connect different bits of the pin.");
          }
        }
        const missing: number[] = [];
        for (let bit = 0; bit < spec.width; bit++) if (claimed[bit] < 0) missing.push(bit);
        if (missing.length > 0) {
          const whole = missing.length === spec.width;
          this.error("elab.input-unconnected",
            whole ? `Input pin "${spec.name}" of ${part.chip} is not connected.`
              : `${missing.length === 1 ? "Bit" : "Bits"} ${bitRunsText(missing)} of input pin "${spec.name}" of ${part.chip} ${missing.length === 1 ? "is" : "are"} not connected.`,
            part.chipRange,
            `Connect it with ${spec.name}${whole ? "" : `[${bitRunsText(missing)}]`}=<net>, or use true or false for a constant. ${part.chip} has ${describePins(r.inputs, r.outputs)}.`);
        }
      });
    });

    // Drivers, per net bit.
    const driverPart = new Int32Array(netBits).fill(-1);
    const driverBinding: (ElabBinding | undefined)[] = new Array(netBits);
    const external = new Uint8Array(netBits);
    for (const net of nets) if (net.kind === "in") for (let k = 0; k < net.width; k++) external[net.offset + k] = 1;
    const conflicts = new Map<string, { bits: number[]; net: number; first: ElabBinding; firstPart: number; second: ElabBinding; secondPart: number }>();
    def.parts.forEach((_, pi) => {
      for (const binding of bindingsByPart[pi]) {
        if (binding.isInput || binding.net < 0) continue;
        const net = nets[binding.net];
        for (let k = 0; k < binding.width; k++) {
          const bit = net.offset + binding.netLo + k;
          if (driverPart[bit] >= 0) {
            const first = driverBinding[bit]!;
            const key = `${driverPart[bit]}:${first.source.range.line}:${first.source.range.column}|${pi}:${binding.source.range.line}:${binding.source.range.column}`;
            const existing = conflicts.get(key);
            if (existing) existing.bits.push(binding.netLo + k);
            else conflicts.set(key, { bits: [binding.netLo + k], net: binding.net, first, firstPart: driverPart[bit], second: binding, secondPart: pi });
          } else {
            driverPart[bit] = pi;
            driverBinding[bit] = binding;
          }
        }
      }
    });
    const label = (pi: number): string => `${def.parts[pi].chip} (line ${def.parts[pi].range.line})`;
    for (const c of conflicts.values()) {
      const net = nets[c.net];
      const subject = net.width === 1 ? `Net "${net.name}" is`
        : c.bits.length === 1 ? `Bit ${c.bits[0]} of net "${net.name}" is`
          : `Bits ${bitRunsText(c.bits)} of net "${net.name}" are`;
      this.error("elab.multiple-drivers", `${subject} driven by more than one part: ${label(c.firstPart)} and ${label(c.secondPart)}.`,
        c.second.source.net.range, "A wire can have only one driver. Give the second part's output a different net name, or connect only the bits it should drive.");
    }

    // Reads: every bit that a part input reads must be driven.
    const readCount = new Int32Array(netBits);
    const reportedUndriven = new Set<number>();
    def.parts.forEach((_, pi) => {
      for (const binding of bindingsByPart[pi]) {
        if (!binding.isInput || binding.net < 0) continue;
        const net = nets[binding.net];
        const missing: number[] = [];
        for (let k = 0; k < binding.width; k++) {
          const bit = net.offset + binding.netLo + k;
          readCount[bit]++;
          if (!external[bit] && driverPart[bit] < 0) missing.push(binding.netLo + k);
        }
        if (missing.length === 0 || poisoned.has(net.name) || reportedUndriven.has(binding.net)) continue;
        reportedUndriven.add(binding.net);
        const driven: number[] = [];
        for (let k = 0; k < net.width; k++) if (driverPart[net.offset + k] >= 0) driven.push(k);
        const none = driven.length === 0;
        this.error("elab.undriven",
          none ? `${net.kind === "out" ? `"${net.name}" is an output of this chip that nothing drives yet, but it is read here.` : `"${net.name}" is read here, but nothing drives it.`}`
            : `${missing.length === 1 ? "Bit" : "Bits"} ${bitRunsText(missing)} of "${net.name}" ${missing.length === 1 ? "is" : "are"} read here, but nothing drives ${missing.length === 1 ? "it" : "them"}.`,
          binding.source.net.range,
          none ? `A net gets its value from an input pin of the chip or from a part's output, as in Not(in=a, out=${net.name}). Check the spelling.`
            : `Only ${driven.length === 1 ? "bit" : "bits"} ${bitRunsText(driven)} of "${net.name}" ${driven.length === 1 ? "is" : "are"} driven (by ${label(driverPart[net.offset + driven[0]])}).`);
      }
    });

    // The chip's own OUT pins must be driven completely.
    for (const net of nets) {
      if (net.kind !== "out" || poisoned.has(net.name)) continue;
      const missing: number[] = [];
      for (let k = 0; k < net.width; k++) if (driverPart[net.offset + k] < 0) missing.push(k);
      if (missing.length === 0) continue;
      const whole = missing.length === net.width;
      this.error("elab.output-undriven",
        whole ? `The output pin "${net.name}" is never driven.`
          : `${missing.length === 1 ? "Bit" : "Bits"} ${bitRunsText(missing)} of the output pin "${net.name}" ${missing.length === 1 ? "is" : "are"} never driven.`,
        def.outputRanges[net.pinIndex] ?? def.nameRange,
        `Connect a part's output to it, for example SomeChip(..., out=${net.name}${whole ? "" : `[${bitRunsText(missing)}]`}).`);
    }

    // Parts of internal nets that nobody reads are worth a warning, but only for a chip with no errors.
    if (this.errorCount > 0) return null;

    // Loops, and the dependency map this chip offers to the chips that use it.
    const elabParts: ElabPart[] = def.parts.map((part, pi) => {
      const r = resolved[pi]!;
      const byPin: ElabBinding[][] = Array.from({ length: r.inputs.length + r.outputs.length }, () => []);
      for (const binding of bindingsByPart[pi]) byPin[binding.isInput ? binding.pin : r.inputs.length + binding.pin].push(binding);
      return { index: pi, def: part, kind: r.kind, chipName: part.chip, builtin: r.builtin, chip: r.chip, inputs: r.inputs, outputs: r.outputs, bindings: bindingsByPart[pi], byPin };
    });
    const analysis = analyseCombinational({ nets, netBits, inputs: def.inputs, outputs: def.outputs, parts: elabParts });
    if (analysis.cycles.length > 0) {
      for (const cycle of analysis.cycles) {
        const bitName = (bit: number): string => {
          let n = nets.length - 1;
          while (n > 0 && nets[n].offset > bit) n--;
          return nets[n].width > 1 ? `${nets[n].name}[${bit - nets[n].offset}]` : nets[n].name;
        };
        const names = cycle.bits.map(bitName);
        const loopText = [...names, names[0]].join(" -> ");
        const steps = cycle.bits.map((_, i) => `${names[i]} feeds ${names[(i + 1) % names.length]} through ${def.parts[cycle.parts[i]].chip} (line ${def.parts[cycle.parts[i]].range.line})`);
        const earliest = Math.min(...cycle.parts);
        this.error("elab.comb-loop", `Combinational loop: ${loopText}.`, def.parts[earliest].chipRange,
          `Signals flow along the arrows: ${steps.join("; ")}. A signal may only come back around through a clocked part such as DFF, Bit or Register.`);
      }
      return null;
    }

    // Warnings.
    for (const net of nets) {
      let reads = 0;
      for (let k = 0; k < net.width; k++) reads += readCount[net.offset + k];
      if (net.kind === "in" && reads === 0) {
        this.warn("elab.unused-input", `The input pin "${net.name}" is never used.`, def.inputRanges[net.pinIndex] ?? def.nameRange,
          "Is a connection missing? An input that nothing reads cannot affect the chip.");
      }
      if (net.kind === "internal" && reads === 0 && !poisoned.has(net.name)) {
        const driver = driverBinding[net.offset];
        if (driver) this.warn("elab.unused-net", `The net "${net.name}" is driven but never used.`, driver.source.net.range, "Remove it, or connect it to something. If you do not need an output, you can leave it unconnected.");
      }
    }

    // Size and metadata.
    const counts: ElabCounts = { nand: 0, dff: 0, builtin: 0, instances: 1, netBits };
    let clocked = false;
    let depth = 1;
    for (const part of elabParts) {
      if (part.kind === "nand") counts.nand++;
      else if (part.kind === "dff") { counts.dff++; clocked = true; }
      else if (part.kind === "builtin") { counts.builtin++; if (part.builtin!.clocked) clocked = true; }
      else {
        const child = part.chip!;
        counts.nand += child.counts.nand; counts.dff += child.counts.dff; counts.builtin += child.counts.builtin;
        counts.instances += child.counts.instances; counts.netBits += child.counts.netBits;
        if (child.clocked) clocked = true;
        depth = Math.max(depth, child.depth + 1);
      }
    }
    const total = counts.nand + counts.dff + counts.builtin;
    if (total > limits.maxGates) {
      this.error("elab.too-big", `Chip "${def.name}" expands to ${total.toLocaleString("en-US")} gates, which is over the limit of ${limits.maxGates.toLocaleString("en-US")}.`, def.nameRange,
        "Look for a chip that uses the next level down many more times than you intend.");
      return null;
    }
    return {
      name: def.name, def, inputs: def.inputs, outputs: def.outputs, nets, netByName, netBits, parts: elabParts,
      comb: analysis.comb, clocked, depth, counts,
    };
  }
}

function elaborateDef(def: ChipDef, key: string, ctx: Context): ElabChip | null {
  ctx.stack.push({ key, name: def.name });
  const worker = new ChipElaborator(def, ctx);
  let chip: ElabChip | null;
  try {
    chip = worker.run();
  } finally {
    ctx.stack.pop();
  }
  const diagnostics = worker.diagnostics();
  ctx.chipDiagnostics.set(key, diagnostics);
  return diagnostics.some(d => d.severity === "error") ? null : chip;
}

/**
 * Elaborate `def` as the top chip. Chips it uses are resolved through `library`; the top chip itself
 * is not looked up there (a chip can be elaborated before it is saved to the library).
 */
export function elaborateTop(def: ChipDef, library: ChipLibrary, limits: Limits): ElabResult {
  const ctx: Context = { library, limits, cache: new Map(), stack: [], chipDiagnostics: new Map(), libraryReported: new Set() };
  let chip: ElabChip | null = null;
  const extra: Diagnostic[] = [];
  if (isPrimitiveName(def.name)) {
    extra.push({
      severity: "error", code: "elab.primitive-name", chip: def.name,
      message: `${def.name} is a fixed primitive; give your chip another name.`,
      hint: def.name === "Nand" ? "Nand is the one gate every other chip is built from." : "DFF is the one memory element every sequential chip is built from.",
      line: def.nameRange.line, column: def.nameRange.column, endLine: def.nameRange.endLine, endColumn: def.nameRange.endColumn,
    });
  } else {
    chip = elaborateDef(def, TOP_KEY, ctx);
  }
  const diagnostics: Diagnostic[] = [...extra, ...(ctx.chipDiagnostics.get(TOP_KEY) ?? [])];
  for (const [key, list] of ctx.chipDiagnostics) if (key !== TOP_KEY) diagnostics.push(...list);
  const failed = diagnostics.some(d => d.severity === "error");
  return failed || !chip ? { diagnostics } : { chip, diagnostics };
}
