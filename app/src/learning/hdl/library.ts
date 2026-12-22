// Chip library: resolves a chip name to either the learner's own chip (parsed lazily from source)
// or a native chip (primitive or reference built-in). docs/NAND_COURSE_ARCHITECTURE.md section 2.

import "./builtins";
import { parseChip } from "./parser";
import {
  PRIMITIVE_NAMES, builtinNames, getBuiltin, resolveLimits,
  type BuiltinChip, type ChipDef, type ChipLibrary, type Diagnostic, type Limits,
} from "./types";

export interface LibraryOptions {
  /** Learner chips: library name -> HDL source. The source must contain CHIP <the same name>. */
  learner?: Record<string, string>;
  /**
   * Which chip wins when a name exists both in `learner` and as a reference built-in. "learner"
   * (the default) uses the learner's chip, "builtin" uses the reference chip so a project can be
   * tested before the chips it needs are finished. Nand and DFF are always the primitives.
   */
  prefer?: "learner" | "builtin";
  limits?: Partial<Limits>;
}

interface Entry {
  chip?: ChipDef;
  diagnostics: Diagnostic[];
}

export function makeLibrary(options: LibraryOptions = {}): ChipLibrary {
  const learner = options.learner ?? {};
  const prefer = options.prefer ?? "learner";
  const limits = resolveLimits(options.limits);
  const entries = new Map<string, Entry>();

  const hasLearner = (name: string): boolean => Object.hasOwn(learner, name);

  const entry = (name: string): Entry => {
    const cached = entries.get(name);
    if (cached) return cached;
    const result: Entry = { diagnostics: [] };
    const source = learner[name];
    if (typeof source !== "string") {
      result.diagnostics.push({ severity: "error", code: "library.not-text", chip: name, line: 1, column: 1, message: `The library entry "${name}" must be text.` });
    } else if (PRIMITIVE_NAMES.includes(name)) {
      result.diagnostics.push({
        severity: "error", code: "library.primitive-name", chip: name, line: 1, column: 1,
        message: `${name} is a fixed primitive; give your composed chip another name.`,
        hint: "Nand and DFF are provided by NanoMuck itself and cannot be redefined.",
      });
    } else {
      const parsed = parseChip(source, { limits });
      result.diagnostics = parsed.diagnostics.map(d => ({ ...d, chip: name }));
      if (parsed.chip && parsed.chip.name !== name) {
        const range = parsed.chip.nameRange;
        result.diagnostics.push({
          severity: "error", code: "library.name-mismatch", chip: name,
          line: range.line, column: range.column, endLine: range.endLine, endColumn: range.endColumn,
          message: `Library entry "${name}" contains CHIP ${parsed.chip.name}; the names must match.`,
          hint: `Rename the chip to ${name}, or store it under the name ${parsed.chip.name}.`,
        });
      } else {
        result.chip = parsed.chip;
      }
    }
    entries.set(name, result);
    return result;
  };

  return {
    resolve(name: string): ChipDef | BuiltinChip | undefined {
      const builtin = getBuiltin(name);
      if (PRIMITIVE_NAMES.includes(name)) return builtin;
      if (hasLearner(name) && (prefer === "learner" || !builtin)) return entry(name).chip;
      return builtin;
    },
    diagnostics(name: string): Diagnostic[] {
      return hasLearner(name) ? entry(name).diagnostics : [];
    },
    names(): string[] {
      return [...new Set([...Object.keys(learner), ...builtinNames()])].sort();
    },
  };
}
