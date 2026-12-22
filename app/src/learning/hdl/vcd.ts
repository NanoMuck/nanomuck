// Value Change Dump (IEEE 1364 section 18) text for a Recorder: timescale 1 ns, one time unit per
// sample (that is, per eval, tick, tock or reset), buses as vectors, a synthetic clock signal that
// is high between a tick and the next tock. The output has no date or other run-dependent text, so
// the same recording always produces the same file.

import { formatBinPlain } from "./bits";
import type { Recorder, RecordedPin } from "./trace";

export interface VcdOptions {
  /** Include the synthetic clock signal (default true). */
  includeClock?: boolean;
  /** Name of the top scope when the pins give none (default "top"). */
  topScope?: string;
}

/** Identifier codes are printable ASCII from "!" to "~", base 94, shortest first. */
export function vcdId(n: number): string {
  let id = "";
  let value = n;
  do {
    id = String.fromCharCode(33 + (value % 94)) + id;
    value = Math.floor(value / 94) - 1;
  } while (value >= 0);
  return id;
}

function clean(text: string): string {
  const out = text.replace(/[^A-Za-z0-9_$]/g, "_");
  return /^[0-9]/.test(out) ? `p${out}` : out;
}

/** Scope segment for the VCD: "2:Mux16" becomes "p2_Mux16". */
function scopeName(segment: string): string {
  return clean(segment.replace(/^(\d+):/, "p$1_"));
}

interface Variable {
  id: string;
  pin?: RecordedPin;
  index: number;
  name: string;
  width: number;
}

interface ScopeNode {
  name: string;
  children: Map<string, ScopeNode>;
  vars: Variable[];
}

function newScope(name: string): ScopeNode {
  return { name, children: new Map(), vars: [] };
}

function emitScope(node: ScopeNode, lines: string[]): void {
  lines.push(`$scope module ${node.name} $end`);
  for (const variable of node.vars) {
    const suffix = variable.width > 1 ? ` [${variable.width - 1}:0]` : "";
    lines.push(`$var wire ${variable.width} ${variable.id} ${variable.name}${suffix} $end`);
  }
  for (const child of node.children.values()) emitScope(child, lines);
  lines.push("$upscope $end");
}

function valueText(variable: Variable, value: number): string {
  return variable.width === 1 ? `${value & 1}${variable.id}` : `b${formatBinPlain(value, variable.width)} ${variable.id}`;
}

export function toVcd(recorder: Recorder, options: VcdOptions = {}): string {
  const includeClock = options.includeClock !== false;
  const pins = recorder.pins;
  const root = newScope(clean(pins[0]?.scope[0] ?? options.topScope ?? "top"));
  const variables: Variable[] = [];
  let nextId = 0;

  // A slice such as out[0..7] becomes a vector named out_0_7; a single bit out[3] becomes out_3.
  const pinVarName = (pin: RecordedPin): string =>
    clean(pin.name.replace(/\[(\d+)\.\.(\d+)\]/, "_$1_$2").replace(/\[(\d+)\]/, "_$1"));

  let clockVar: Variable | undefined;
  if (includeClock) {
    // The synthetic clock never takes the name of a recorded pin of the top chip.
    const topNames = new Set(pins.filter(p => p.scope.length <= 1).map(pinVarName));
    let name = "clk";
    while (topNames.has(name)) name = `sb_${name}`;
    clockVar = { id: vcdId(nextId++), index: -1, name, width: 1 };
    root.vars.push(clockVar);
    variables.push(clockVar);
  }

  pins.forEach((pin, index) => {
    let node = root;
    for (const segment of pin.scope.slice(1)) {
      const name = scopeName(segment);
      let child = node.children.get(name);
      if (!child) { child = newScope(name); node.children.set(name, child); }
      node = child;
    }
    const base = pinVarName(pin);
    let name = base;
    for (let suffix = 2; node.vars.some(v => v.name === name); suffix++) name = `${base}_${suffix}`;
    const variable: Variable = { id: vcdId(nextId++), pin, index, name, width: pin.width };
    node.vars.push(variable);
    variables.push(variable);
  });

  const lines: string[] = ["$version", "  NanoMuck HDL engine", "$end", "$timescale 1ns $end"];
  if (recorder.truncated) lines.push(`$comment Recording stopped after ${recorder.maxSamples} samples. $end`);
  emitScope(root, lines);
  lines.push("$enddefinitions $end");

  const previous = new Map<Variable, number>();
  const valueOf = (variable: Variable, sampleIndex: number): number =>
    variable === clockVar ? recorder.samples[sampleIndex].clk : recorder.samples[sampleIndex].values[variable.index];

  let lastTime = -1;
  recorder.samples.forEach((sample, s) => {
    const changes: string[] = [];
    for (const variable of variables) {
      const value = valueOf(variable, s);
      if (s === 0 || previous.get(variable) !== value) changes.push(valueText(variable, value));
      previous.set(variable, value);
    }
    if (s === 0) {
      lines.push(`#${sample.time}`, "$dumpvars", ...changes, "$end");
      lastTime = sample.time;
    } else if (changes.length > 0) {
      lines.push(`#${sample.time}`, ...changes);
      lastTime = sample.time;
    }
  });
  const end = recorder.samples.length > 0 ? recorder.samples[recorder.samples.length - 1].time : 0;
  if (recorder.samples.length === 0) lines.push("#0");
  else if (end !== lastTime) lines.push(`#${end}`);
  return `${lines.join("\n")}\n`;
}
