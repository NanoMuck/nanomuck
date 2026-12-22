// Public API of the chip description language engine (docs/NAND_COURSE_ARCHITECTURE.md section 2).
// Importing this module registers the primitives and the reference built-ins.

import "./builtins";

export { parseChip } from "./parser";
export type { ParseResult, ParseOptions } from "./parser";
export { tokenize } from "./lexer";
export type { Token, TokenKind, LexResult } from "./lexer";

export { makeLibrary } from "./library";
export type { LibraryOptions } from "./library";

export { Machine } from "./simulate";
export type { BuildResult, MachineStats, RecordOptions, RuntimeNote } from "./simulate";

export { runVectors, tableFromOracle, rowStep, isExhaustive, effectiveCoverage, describeCoverage } from "./vectors";
export type { Coverage, OracleOptions, RowResult, RunOptions, StepKind, VectorResult, VectorRow, VectorTable } from "./vectors";
export { explainMismatch, diagnoseMismatch, buildMismatch } from "./mismatch";
export type { ExplainableRow, MismatchExplanation, PinMismatch } from "./mismatch";

export { exportSystemVerilog, generateTestbench, svName } from "./svExport";
export type { SvExport, SvFile, Testbench, TestbenchOptions } from "./svExport";

export { Recorder, buildTrace, findTraceNode, formatTrace, resolvePin } from "./trace";
export type { RecordedPin, ResolvedPin, Sample, SamplePhase, TraceNode, TraceOptions, TracePin } from "./trace";
export { toVcd } from "./vcd";
export type { VcdOptions } from "./vcd";

export { describeChip } from "./describe";
export type { ChipDescription, PinDescription } from "./describe";

export { REFERENCE_CHIPS } from "./builtins";
export { RamInstance, WordInstance, PcInstance } from "./builtins";

export {
  DEFAULT_LIMITS, HdlError, builtinNames, getBuiltin, isBuiltinChip, isChipDef, registerBuiltin, resolveLimits,
} from "./types";
export type {
  Binding, BuiltinChip, BuiltinInstance, ChipDef, ChipLibrary, ChipRef, ConstNet, Diagnostic, Limits, NamedNet, NetRef, PartDef, PinRef,
  PinSpec, SourceRange,
} from "./types";

export {
  bitRunsText, differingBits, fitsWidth, formatBin, formatBinPlain, formatHex, maskTo, mulberry32, toSigned, toUnsigned, widthMask,
} from "./bits";
