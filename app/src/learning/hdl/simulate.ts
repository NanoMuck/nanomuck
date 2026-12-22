// The Machine: an elaborated, runnable chip (docs/NAND_COURSE_ARCHITECTURE.md section 2).
//
// Two-phase clock, as specified:
//   eval()  settles all combinational logic from the current inputs and the current state;
//   tick()  is the rising edge: every clocked part samples its CURRENT inputs into a pending slot
//           (the machine settles first if an input changed, so the sample is of settled values);
//   tock()  is the falling edge: every clocked part's output becomes its sampled value, then the
//           logic settles again. Between tick and tock clocked outputs still show the old value.
//   step() = tick(); tock().      DFF: out(t+1) = in(t). State starts at 0.
// Inputs changed after a tick are not an error: they affect the combinational outputs shown after
// the tock, but not what was sampled at the tick.
//
// The design was flattened by netlist.ts, so this file is a tight loop over typed arrays.

import { closestName, fitsWidth, widthMask } from "./bits";
import { elaborateTop } from "./elaborate";
import type { ElabChip } from "./elabTypes";
import { buildNetlist, type EvalGroup, type Netlist, type PinWires } from "./netlist";
import { parseChip } from "./parser";
import { buildTrace, findBuiltin, listBuiltins, Recorder, resolvePin, type RecordedPin, type SamplePhase, type TraceNode, type TraceOptions } from "./trace";
import { HdlError, resolveLimits, type BuiltinInstance, type ChipDef, type ChipLibrary, type Diagnostic, type Limits, type PinSpec } from "./types";
import { gather, scatter } from "./wires";

export interface BuildResult {
  /** Present when the chip and every chip it uses have no errors. Warnings may still be listed. */
  machine?: Machine;
  diagnostics: Diagnostic[];
}

/** A problem found while running that does not stop the simulation (for example a bad RAM address). */
export interface RuntimeNote {
  /** Path of the part that reported it. */
  path: string;
  message: string;
  /** Completed cycles when it happened. */
  cycle: number;
}

export interface MachineStats {
  nands: number;
  dffs: number;
  /** Reference built-in parts (RAM, ALU, ...). */
  builtins: number;
  /** Learner chip instances in the expanded hierarchy, the top chip included. */
  instances: number;
  wires: number;
  /** Depth of the longest combinational path, counted in schedule levels. */
  levels: number;
  /** Segments in the evaluation schedule. */
  scheduleOps: number;
  /** Nesting depth of learner chips. */
  depth: number;
}

export interface RecordOptions {
  /** Stop sampling after this many samples (default 100,000). */
  maxSamples?: number;
}

const MAX_NOTES = 100;

export class Machine {
  readonly name: string;
  readonly inputs: PinSpec[];
  readonly outputs: PinSpec[];
  /** Nets of the top chip that are not its pins; readable with get() and recordable. */
  readonly internalNets: PinSpec[];
  readonly clocked: boolean;
  readonly notes: RuntimeNote[] = [];

  private readonly w: Uint8Array;
  private readonly nl: Netlist;
  private readonly pending: Uint8Array;
  private readonly inputByName = new Map<string, PinWires>();
  private readonly outputByName = new Map<string, PinWires>();
  private readonly recorders: Recorder[] = [];
  private readonly noteKeys = new Set<string>();
  private readonly elab: ElabChip;
  private dirty = true;
  private sampled = false;
  private high = false;
  private cycles = 0;

  private constructor(elab: ElabChip, netlist: Netlist) {
    this.elab = elab;
    this.nl = netlist;
    this.name = elab.name;
    this.inputs = elab.inputs.map(p => ({ name: p.name, width: p.width }));
    this.outputs = elab.outputs.map(p => ({ name: p.name, width: p.width }));
    this.internalNets = elab.nets.filter(n => n.kind === "internal").map(n => ({ name: n.name, width: n.width }));
    this.clocked = elab.clocked;
    this.w = new Uint8Array(netlist.wireCount);
    this.pending = new Uint8Array(netlist.dffCount);
    for (const pin of netlist.inputs) this.inputByName.set(pin.name, pin);
    for (const pin of netlist.outputs) this.outputByName.set(pin.name, pin);
    for (const inst of netlist.insts) {
      inst.instance.report = (message: string) => this.addNote(inst.path, message);
    }
    this.powerUp();
  }

  /** Parse (when given text), elaborate and flatten a chip. Mistakes come back as diagnostics. */
  static build(source: string | ChipDef, library: ChipLibrary, limits?: Partial<Limits>): BuildResult {
    const lim = resolveLimits(limits);
    const diagnostics: Diagnostic[] = [];
    let def: ChipDef;
    if (typeof source === "string") {
      const parsed = parseChip(source, { limits: lim });
      diagnostics.push(...parsed.diagnostics);
      if (!parsed.chip) return { diagnostics };
      def = parsed.chip;
    } else {
      def = source;
    }
    const elaborated = elaborateTop(def, library, lim);
    diagnostics.push(...elaborated.diagnostics);
    if (!elaborated.chip) return { diagnostics };
    let netlist: Netlist;
    try {
      netlist = buildNetlist(elaborated.chip, lim);
    } catch (error) {
      if (error instanceof HdlError) {
        diagnostics.push({ severity: "error", code: "build.failed", chip: def.name, line: 0, column: 0, message: error.message });
        return { diagnostics };
      }
      throw error;
    }
    return { machine: new Machine(elaborated.chip, netlist), diagnostics };
  }

  // ---- state ---------------------------------------------------------------------------------
  /** Completed clock cycles: the number of tock() calls that followed a tick(). */
  get cycle(): number { return this.cycles; }
  /** "high" between a tick and the next tock, otherwise "low". */
  get phase(): "low" | "high" { return this.high ? "high" : "low"; }

  get stats(): MachineStats {
    const nl = this.nl;
    return {
      nands: nl.nandCount, dffs: nl.dffCount, builtins: nl.insts.length, instances: this.elab.counts.instances,
      wires: nl.wireCount, levels: nl.levels, scheduleOps: nl.opKind.length, depth: this.elab.depth,
    };
  }

  // ---- pins ----------------------------------------------------------------------------------
  /** Set an input pin to a bus value 0..2^width-1. The logic is settled lazily by eval/tick/get. */
  set(pin: string, value: number): void {
    const target = this.inputByName.get(pin);
    if (!target) {
      const isOutput = this.outputByName.has(pin);
      const guess = closestName(pin, this.inputByName.keys());
      throw new HdlError(`${this.name} has no input pin called "${pin}".`,
        isOutput ? `"${pin}" is an output: read it with get(). Inputs are: ${this.inputs.map(p => p.name).join(", ") || "none"}.`
          : `${guess ? `Did you mean "${guess}"? ` : ""}Inputs are: ${this.inputs.map(p => p.name).join(", ") || "none"}.`);
    }
    if (typeof value !== "number" || !Number.isInteger(value)) {
      throw new HdlError(`Input "${pin}" needs a whole number, but got ${String(value)}.`, "Bus values are integers from 0 to 2^width - 1.");
    }
    if (!fitsWidth(value, target.width)) {
      throw new HdlError(
        `Input "${pin}" is ${target.width} bit${target.width === 1 ? "" : "s"} wide, so it takes 0 to ${widthMask(target.width)}, but got ${value}.`,
        value < 0 ? "For a negative number use toUnsigned(value, width) to get its two's complement bits." : "Mask the value to the pin width, or use a wider pin.");
    }
    if (gather(this.w, target.wires) === value) return;
    scatter(this.w, target.wires, value);
    this.dirty = true;
  }

  /** Read a pin: an input, an output, an internal net of the top chip, or a path such as "Top/2:Mux16/sel". */
  get(pin: string): number {
    if (this.dirty) this.settle();
    const fast = this.outputByName.get(pin) ?? this.inputByName.get(pin);
    if (fast) return gather(this.w, fast.wires);
    return gather(this.w, resolvePin(this.nl, pin).wires);
  }

  /** Current value of every input pin. */
  readInputs(): Record<string, number> {
    const result: Record<string, number> = Object.create(null);
    for (const pin of this.nl.inputs) result[pin.name] = gather(this.w, pin.wires);
    return result;
  }

  /** Current value of every output pin (settles first). */
  readOutputs(): Record<string, number> {
    if (this.dirty) this.settle();
    const result: Record<string, number> = Object.create(null);
    for (const pin of this.nl.outputs) result[pin.name] = gather(this.w, pin.wires);
    return result;
  }

  // ---- evaluation ----------------------------------------------------------------------------
  private settle(): void {
    const w = this.w;
    const nl = this.nl;
    const A = nl.nandA;
    const B = nl.nandB;
    const base = nl.nandBase;
    const kinds = nl.opKind;
    const from = nl.opFrom;
    const to = nl.opTo;
    for (let k = 0; k < kinds.length; k++) {
      if (kinds[k] === 0) {
        for (let i = from[k], end = to[k]; i < end; i++) w[base + i] = (w[A[i]] & w[B[i]]) ^ 1;
      } else {
        this.evalGroup(nl.groups[from[k]]);
      }
    }
    this.dirty = false;
  }

  private inputRecord(inputs: PinWires[]): Record<string, number> {
    const record: Record<string, number> = {};
    for (let i = 0; i < inputs.length; i++) record[inputs[i].name] = gather(this.w, inputs[i].wires);
    return record;
  }

  private evalGroup(group: EvalGroup): void {
    const inst = group.inst;
    const result = inst.instance.eval(this.inputRecord(inst.inputs));
    for (let j = 0; j < group.outputs.length; j++) {
      const pin = group.outputs[j];
      let value = result ? result[pin.name] : undefined;
      if (typeof value !== "number" || !Number.isFinite(value)) {
        this.addNote(inst.path, `${inst.chip.name} returned no number for its output "${pin.name}", so 0 was used.`);
        value = 0;
      }
      scatter(this.w, pin.wires, value);
    }
  }

  private addNote(path: string, message: string): void {
    const key = `${path}\u0000${message}`;
    if (this.noteKeys.has(key) || this.notes.length >= MAX_NOTES) return;
    this.noteKeys.add(key);
    this.notes.push({ path, message, cycle: this.cycles });
  }

  /** Runtime notes as diagnostics (warnings; line and column are 0 because they are not in the source). */
  diagnostics(): Diagnostic[] {
    return this.notes.map(n => ({
      severity: "warning" as const, code: "run.note", chip: this.name, line: 0, column: 0,
      message: `${n.path}: ${n.message} (cycle ${n.cycle})`,
    }));
  }

  private capture(phase: SamplePhase): void {
    if (this.recorders.length === 0) return;
    const clk = this.high ? 1 : 0;
    for (const recorder of this.recorders) recorder.capture(this.w, phase, this.cycles, clk);
  }

  /** Settle the combinational logic from the current inputs and state. Changes no state. */
  eval(): void {
    this.settle();
    this.capture("eval");
  }

  /** Rising edge: sample the (settled) inputs of every clocked part. Outputs do not change yet. */
  tick(): void {
    if (this.dirty) this.settle();
    const nl = this.nl;
    const w = this.w;
    const pending = this.pending;
    const dffIn = nl.dffIn;
    for (let j = 0; j < dffIn.length; j++) pending[j] = w[dffIn[j]];
    const insts = nl.clockedInsts;
    for (let i = 0; i < insts.length; i++) {
      const inst = insts[i];
      inst.instance.tick?.(this.inputRecord(inst.inputs));
    }
    this.sampled = true;
    this.high = true;
    this.capture("tick");
  }

  /** Falling edge: the sampled values become visible, then the logic settles. */
  tock(): void {
    const nl = this.nl;
    if (this.sampled) {
      const w = this.w;
      const pending = this.pending;
      const dffOut = nl.dffOut;
      for (let j = 0; j < dffOut.length; j++) w[dffOut[j]] = pending[j];
      const insts = nl.clockedInsts;
      for (let i = 0; i < insts.length; i++) insts[i].instance.tock?.();
      this.sampled = false;
      this.cycles++;
    }
    this.high = false;
    this.settle();
    this.capture("tock");
  }

  /** A full clock cycle: tick() then tock(). */
  step(): void {
    this.tick();
    this.tock();
  }

  private powerUp(): void {
    this.w.fill(0);
    this.w[1] = 1;
    this.pending.fill(0);
    for (const inst of this.nl.insts) inst.instance.reset?.();
    this.sampled = false;
    this.high = false;
    this.cycles = 0;
    this.settle();
  }

  /** Back to power-up: inputs 0, every flip-flop and built-in state 0, cycle 0, clock low. */
  reset(): void {
    this.powerUp();
    this.capture("reset");
  }

  // ---- inspection ----------------------------------------------------------------------------
  /** Hierarchy of parts with the pin values after the last settle (settles first if needed). */
  trace(options?: TraceOptions): TraceNode {
    if (this.dirty) this.settle();
    return buildTrace(this.nl, this.w, options);
  }

  /**
   * Record pins every time the machine settles, ticks, tocks or resets. A pin is a name ("out",
   * "out[3]", "nb") or a path ("Top/2:Mux16/sel"). The first sample is the present state.
   */
  record(pins: string[], options: RecordOptions = {}): Recorder {
    if (this.dirty) this.settle();
    const resolved: RecordedPin[] = pins.map(spec => {
      const pin = resolvePin(this.nl, spec);
      return { spec, scope: pin.scope, name: pin.name, width: pin.width, wires: pin.wires };
    });
    const recorder = new Recorder(resolved, options.maxSamples);
    recorder.capture(this.w, "eval", this.cycles, this.high ? 1 : 0);
    this.recorders.push(recorder);
    return recorder;
  }

  /** Stop feeding a recorder (it keeps its samples). */
  stopRecording(recorder: Recorder): void {
    const index = this.recorders.indexOf(recorder);
    if (index >= 0) this.recorders.splice(index, 1);
  }

  /**
   * The built-in instance at a path, for example to load a program into a ROM: builtin("ROM32K"),
   * builtin("Top/1:ROM32K"). A bare chip name finds the only built-in of that name anywhere in the
   * design. Returns undefined when nothing matches or the name is ambiguous.
   */
  builtin(path: string): BuiltinInstance | undefined {
    const instance = findBuiltin(this.nl, path)?.instance;
    // The caller is about to change the instance's state directly (loading a program into a ROM,
    // poking a RAM word), so settle again before the next read and the outputs show the change.
    if (instance) this.dirty = true;
    return instance;
  }

  /** Every built-in instance of the design with its path. */
  builtins(): { path: string; chip: string; instance: BuiltinInstance }[] {
    this.dirty = true;
    return listBuiltins(this.nl);
  }
}
