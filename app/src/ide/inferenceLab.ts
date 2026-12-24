import { formatWhen as shortWhen } from "./dates";
/**
 * Pure logic of the quantised inference lab panel (examples/inference-mac, docs/INFERENCE_LAB.md):
 * the lab model (descriptor plus the applied parameter values), parameter validation with the
 * descriptor's rules, the recorded-evidence model with its vocabulary (verified, estimate, stale,
 * failed, running, not run), staleness, and the helpers of the parameter sweep.
 *
 * Everything the panel knows about the daemon's JSON lives in `normalizeLab` and `normalizeSummary`.
 * daemon/nanomuckd/inference_api.py and inference_lab.py are the contract (the descriptor schema is
 * schemas/inference-lab.schema.json); app/src/ide/fixtures/*.json hold real answers of those routes.
 * The normalisers refuse what they cannot understand instead of guessing. The one free-form input is
 * the reference report (`reference.report`): its layout belongs to the example's script, so the reader
 * of that report accepts the spellings the example uses. Nothing here touches the network or React.
 *
 * Honesty rules the helpers enforce: a result is `verified` only when a recorded run with a job id
 * succeeded, reported zero mismatches and is not stale; Yosys numbers are always `estimate`; FPGA
 * place and route, timing closure and board bring-up are `not-performed`.
 */
import type { JobArtifact } from "../types";
import { withPoint } from "../ui/numberText";

type Json = Record<string, unknown>;
export const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

function text(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return fallback;
}
function numberOf(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^[+-]?\d+(\.\d+)?$/.test(value.trim())) return Number(value);
  return null;
}
function pick(source: Json, ...keys: string[]): unknown {
  for (const key of keys) if (source[key] !== undefined && source[key] !== null) return source[key];
  return undefined;
}
const entries = (value: unknown): Json[] => Array.isArray(value) ? value.filter(isRecord) : [];
function numericMap(value: unknown): Record<string, number> {
  const result: Record<string, number> = {};
  if (isRecord(value)) for (const [key, item] of Object.entries(value)) { const parsed = numberOf(item); if (parsed !== null) result[key] = parsed; }
  return result;
}
function stringMap(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (isRecord(value)) for (const [key, item] of Object.entries(value)) { const parsed = text(item, ""); if (parsed !== "") result[key] = parsed; }
  return result;
}
function humanize(name: string): string {
  const words = name.replace(/^SB_/, "").toLowerCase().split("_").filter(Boolean).join(" ");
  return words ? words[0].toUpperCase() + words.slice(1) : name;
}

/* ------------------------------------------------------------------------------------------ lab model */

export interface LabChoice { value: number; label: string }
export interface LabParameter {
  name: string;
  label: string;
  description: string;
  unit: string;
  /** `range`: integer between min and max; `choice`: one of the listed values; `fixed` (min equals max, or one choice): set by the model, shown read-only. */
  kind: "range" | "choice" | "fixed";
  min: number;
  max: number;
  choices: LabChoice[];
  /** Default per stage id (the stage's own `defaults` entry); "*" is the parameter's default. */
  defaults: Record<string, number>;
}
export interface LabStage {
  id: string;
  label: string;
  description: string;
  top: string;
  testbench: string;
  files: string[];
  /** Parameter ids of this stage, or null when the stage takes every parameter of the lab. */
  parameters: string[] | null;
  /** Whether the stage has a reference-and-vectors script (the original stage 1 bench has none). */
  reference: boolean;
}
export interface LabPreset { id: string; label: string; description: string; stage: string; values: Record<string, number> }
export interface LabRule { id: string; message: string; expression: string }
export interface LabScript { id: string; label: string; description: string; path: string; args: string[]; outputs: string[]; stages: string[]; timeoutSeconds: number | null }
export interface LabIssue { name: string | null; severity: "error" | "warning"; message: string; rule: string | null }
export interface GeneratedFile { path: string; script: string | null; exists: boolean; bytes: number | null; sha256: string | null }
export interface LabModel {
  title: string;
  description: string;
  labPath: string;
  stages: LabStage[];
  parameters: LabParameter[];
  presets: LabPreset[];
  rules: LabRule[];
  scripts: LabScript[];
  /** The project-relative path of the reference report the lab's scripts write. */
  referenceReport: string | null;
  /** The stage the project is set to (its design top and simulation top). Without a matching stage this is the first one and `applied` is false. */
  stage: string;
  applied: boolean;
  /** The parameter values in the project now (design.defines, else the stage default). */
  values: Record<string, number>;
  /** SHA-256 of the descriptor file the model was read from. */
  revision: string;
  /** Problems of the project's current values (a value out of range, a rule that does not hold). */
  issues: LabIssue[];
  /** What the descriptor check warns about (a stage's files that the flow would not see). */
  warnings: string[];
  /** The files the lab's scripts write, as they are now. */
  generated: GeneratedFile[];
}

/** The lab cannot be shown: the project has no descriptor, or the descriptor is not valid. */
export class LabUnavailable extends Error {
  readonly kind: "missing" | "invalid";
  readonly issues: LabIssue[];
  constructor(kind: "missing" | "invalid", message: string, issues: LabIssue[] = []) {
    super(message);
    this.name = "LabUnavailable";
    this.kind = kind;
    this.issues = issues;
  }
}

function normalizeParameter(raw: Json): LabParameter | null {
  const name = text(raw.id);
  const min = numberOf(raw.min), max = numberOf(raw.max), fallback = numberOf(raw.default);
  if (!name || min === null || max === null || fallback === null) return null;
  const choices = list(raw.choices).flatMap((item): LabChoice[] => { const value = numberOf(item); return value === null ? [] : [{ value, label: String(value) }]; });
  const fixed = min === max || choices.length === 1;
  return {
    name,
    label: text(raw.label) || humanize(name),
    description: text(raw.description),
    unit: text(raw.unit),
    kind: fixed ? "fixed" : choices.length > 1 ? "choice" : "range",
    min, max, choices,
    defaults: { "*": fallback },
  };
}

function normalizeStage(raw: Json): { stage: LabStage; defaults: Record<string, number> } | null {
  const id = text(raw.id);
  if (!id) return null;
  return {
    stage: {
      id,
      label: text(raw.label) || id,
      description: text(raw.description),
      top: text(raw.top),
      testbench: text(raw.testbench),
      files: list(raw.files).map(item => text(item)).filter(Boolean),
      parameters: Array.isArray(raw.parameters) ? raw.parameters.map(item => text(item)).filter(Boolean) : null,
      reference: false,
    },
    defaults: numericMap(raw.defaults),
  };
}

function normalizePreset(raw: Json): LabPreset | null {
  const id = text(raw.id), stage = text(raw.stage);
  if (!id || !stage) return null;
  return { id, label: text(raw.label) || id, description: text(raw.description), stage, values: numericMap(raw.values) };
}

function normalizeRule(raw: Json): LabRule | null {
  const expression = text(raw.expr);
  if (!expression) return null;
  return { id: text(raw.id) || expression, message: text(raw.message) || `Rule not met: ${expression}`, expression };
}

function normalizeScript(raw: Json): LabScript | null {
  const path = text(raw.path);
  if (!path) return null;
  const id = text(raw.id) || path;
  return {
    id, path,
    label: text(raw.label) || humanize(id),
    description: text(raw.description),
    args: list(raw.args).map(item => text(item)).filter(Boolean),
    outputs: list(raw.outputs).map(item => text(item)).filter(Boolean),
    stages: list(raw.stages).map(item => text(item)).filter(Boolean),
    timeoutSeconds: numberOf(raw.timeoutSeconds),
  };
}

/** `{path, message}` problems of the daemon (descriptor errors and warnings, rule violations) as readable issues. */
function normalizeIssues(value: unknown, severity: LabIssue["severity"] = "error"): LabIssue[] {
  return list(value).flatMap((item): LabIssue[] => {
    if (typeof item === "string") return [{ name: null, severity, message: item, rule: null }];
    if (!isRecord(item)) return [];
    const message = text(item.message);
    if (!message) return [];
    const path = text(item.path);
    return [{ name: null, severity, message: path ? `${path}: ${message}` : message, rule: path.startsWith("rules.") ? path.slice(6) : null }];
  });
}

function normalizeGenerated(raw: unknown): GeneratedFile[] {
  if (!isRecord(raw) || text(raw.path) === "") return [];
  return [{ path: text(raw.path), script: text(raw.script) || null, exists: raw.exists === true, bytes: numberOf(raw.bytes), sha256: text(raw.sha256) || null }];
}

/**
 * The script that generates the reference and the vectors for a stage: the one (applying to the stage)
 * that lists the reference report among its outputs, else one with a telling id. Never "the only script":
 * a retraining script must not be taken for it.
 */
export function referenceScript(lab: Pick<LabModel, "scripts" | "referenceReport">, stageId?: string): LabScript | null {
  const candidates = lab.scripts.filter(script => !stageId || script.stages.length === 0 || script.stages.includes(stageId));
  return candidates.find(script => lab.referenceReport !== null && script.outputs.includes(lab.referenceReport))
    ?? candidates.find(script => /^(vectors?|reference|gen[-_]?vectors?)$/i.test(script.id))
    ?? null;
}

/** The lab descriptor with the project's applied state, from `GET /api/v1/inference/lab`. Throws LabUnavailable when there is nothing to show. */
export function normalizeLab(raw: unknown): LabModel {
  if (!isRecord(raw)) throw new Error("The daemon returned an unreadable inference lab response.");
  const labPath = text(raw.labPath) || "ai/inference-lab.json";
  if (raw.present === false) throw new LabUnavailable("missing", `This project has no inference lab descriptor (${labPath}).`);
  const errors = normalizeIssues(raw.errors);
  const descriptor = isRecord(raw.descriptor) ? raw.descriptor : null;
  if (errors.length > 0 || !descriptor) {
    throw new LabUnavailable("invalid", `${labPath} is not valid${errors.length > 0 ? `: ${errors.slice(0, 5).map(item => item.message).join("; ")}${errors.length > 5 ? "; …" : ""}` : "."}`, errors);
  }
  const parameters = entries(descriptor.parameters).map(normalizeParameter).filter((item): item is LabParameter => item !== null);
  const parsedStages = entries(descriptor.stages).map(normalizeStage).filter((item): item is NonNullable<ReturnType<typeof normalizeStage>> => item !== null);
  if (parsedStages.length === 0 || parameters.length === 0) throw new LabUnavailable("invalid", `${labPath} lists no stages or no parameters.`);
  for (const { stage, defaults } of parsedStages) {
    for (const [name, value] of Object.entries(defaults)) {
      const parameter = parameters.find(item => item.name === name);
      if (parameter) parameter.defaults[stage.id] = value;
    }
  }
  const reference = isRecord(descriptor.reference) ? text(descriptor.reference.report) || null : null;
  const scripts = entries(descriptor.scripts).map(normalizeScript).filter((item): item is LabScript => item !== null);
  const stages = parsedStages.map(({ stage }) => ({ ...stage, reference: referenceScript({ scripts, referenceReport: reference }, stage.id) !== null }));
  const found = stages.find(item => item.id === text(raw.stage));
  const values: Record<string, number> = {};
  const issues: LabIssue[] = [];
  for (const item of entries(raw.values)) {
    const id = text(item.id), value = numberOf(item.value);
    if (id && value !== null) values[id] = value;
    if (id && item.valid === false) issues.push({ name: id, severity: "error", message: `${id}: ${text(item.message) || "the value in the project is not valid"}`, rule: null });
  }
  issues.push(...normalizeIssues(raw.ruleViolations));
  return {
    title: text(descriptor.title) || "Quantised inference lab",
    description: text(descriptor.description),
    labPath,
    stages, parameters,
    presets: entries(descriptor.presets).map(normalizePreset).filter((item): item is LabPreset => item !== null),
    rules: entries(descriptor.rules).map(normalizeRule).filter((item): item is LabRule => item !== null),
    scripts,
    referenceReport: reference,
    stage: found?.id ?? stages[0].id,
    applied: found !== undefined,
    values,
    revision: text(raw.sha256),
    issues,
    warnings: normalizeIssues(raw.warnings, "warning").map(item => item.message),
    generated: list(raw.generated).flatMap(normalizeGenerated),
  };
}

export function stageOf(lab: LabModel, id: string): LabStage { return lab.stages.find(stage => stage.id === id) ?? lab.stages[0]; }

/** Parameters shown for a stage, in descriptor order (as the daemon orders them). */
export function applicableParameters(lab: LabModel, stageId: string): LabParameter[] {
  const listed = stageOf(lab, stageId).parameters;
  return lab.parameters.filter(parameter => listed === null || listed.includes(parameter.name));
}
export function defaultOf(parameter: LabParameter, stageId: string): number {
  return parameter.defaults[stageId] ?? parameter.defaults["*"] ?? parameter.min;
}
export function defaultsFor(lab: LabModel, stageId: string): Record<string, number> {
  const result: Record<string, number> = {};
  for (const parameter of applicableParameters(lab, stageId)) result[parameter.name] = defaultOf(parameter, stageId);
  return result;
}
export function presetsForStage(lab: LabModel, stageId: string): LabPreset[] {
  return lab.presets.filter(preset => preset.stage === stageId);
}

/* ------------------------------------------------------------------------------------------ drafts */

/** What the user typed, per parameter name (kept as text so an invalid entry can still be shown and explained). */
export type Draft = Record<string, string>;

/** The draft for a stage from known values; missing parameters take the stage default. */
export function draftFrom(lab: LabModel, stageId: string, values: Record<string, number>): Draft {
  const draft: Draft = {};
  for (const parameter of applicableParameters(lab, stageId)) draft[parameter.name] = String(values[parameter.name] ?? defaultOf(parameter, stageId));
  return draft;
}
export function parseInteger(input: string): number | null {
  const trimmed = input.trim();
  if (!/^[+-]?\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : null;
}
/** Numeric values of a draft for the parameters that parse. */
export function draftValues(lab: LabModel, stageId: string, draft: Draft): Record<string, number> {
  const result: Record<string, number> = {};
  for (const parameter of applicableParameters(lab, stageId)) {
    const value = parseInteger(draft[parameter.name] ?? "");
    if (value !== null) result[parameter.name] = value;
  }
  return result;
}
/** Values sent with Apply: the editable parameters of the stage (fixed ones are set by the model). */
export function payloadFromValues(lab: LabModel, stageId: string, values: Record<string, number>): Record<string, number> {
  const result: Record<string, number> = {};
  for (const parameter of applicableParameters(lab, stageId)) {
    if (parameter.kind !== "fixed" && values[parameter.name] !== undefined) result[parameter.name] = values[parameter.name];
  }
  return result;
}
export function applyPayload(lab: LabModel, stageId: string, draft: Draft): Record<string, number> {
  return payloadFromValues(lab, stageId, draftValues(lab, stageId, draft));
}
/** The applied values of the lab's own stage, defaults filled in, as numbers. */
export function appliedValues(lab: LabModel): Record<string, number> {
  const values = defaultsFor(lab, lab.stage);
  if (!lab.applied) return values;
  for (const parameter of applicableParameters(lab, lab.stage)) if (lab.values[parameter.name] !== undefined) values[parameter.name] = lab.values[parameter.name];
  return values;
}
/** A stable key of the applied state: results recorded for another key are not about the current project. */
export function appliedKey(lab: LabModel): string {
  if (!lab.applied) return "none|";
  const values = appliedValues(lab);
  return `${lab.stage}|${Object.keys(values).sort().map(name => `${name}=${values[name]}`).join(",")}`;
}
export function changedNames(lab: LabModel, stageId: string, draft: Draft): string[] {
  if (stageId !== lab.stage || !lab.applied) return applicableParameters(lab, stageId).map(parameter => parameter.name);
  const applied = appliedValues(lab);
  return applicableParameters(lab, stageId).filter(parameter => parseInteger(draft[parameter.name] ?? "") !== (applied[parameter.name] ?? null)).map(parameter => parameter.name);
}
export function isDirty(lab: LabModel, stageId: string, draft: Draft): boolean {
  return stageId !== lab.stage || !lab.applied || changedNames(lab, stageId, draft).length > 0;
}
export function matchingPreset(lab: LabModel, stageId: string, draft: Draft): LabPreset | null {
  const values = draftValues(lab, stageId, draft);
  const defaults = defaultsFor(lab, stageId);
  return presetsForStage(lab, stageId).find(preset => {
    const full = { ...defaults, ...preset.values };
    return applicableParameters(lab, stageId).every(parameter => parameter.kind === "fixed" || full[parameter.name] === values[parameter.name]);
  }) ?? null;
}

/* ------------------------------------------------------------------------------------------ rules */

type Token = { kind: "number"; value: number } | { kind: "name"; value: string } | { kind: "op"; value: string };
const KEYWORDS = new Set(["and", "or", "not"]);
const COMPARISONS = ["==", "!=", "<=", ">=", "<", ">"];
function tokenize(source: string): Token[] | null {
  const tokens: Token[] = [];
  const pattern = /\s*(?:(\d+)|([A-Za-z_][A-Za-z0-9_]*)|(==|!=|<=|>=|<<|>>|\/\/|[-+*%()<>]))/y;
  let index = 0;
  while (index < source.length) {
    pattern.lastIndex = index;
    const match = pattern.exec(source);
    if (!match) return source.slice(index).trim() === "" ? tokens : null;
    if (match[1] !== undefined) tokens.push({ kind: "number", value: Number(match[1]) });
    else if (match[2] !== undefined) tokens.push(KEYWORDS.has(match[2]) ? { kind: "op", value: match[2] } : { kind: "name", value: match[2] });
    else tokens.push({ kind: "op", value: match[3] });
    index = pattern.lastIndex;
  }
  return tokens;
}

type Expr =
  | { kind: "number"; value: number }
  | { kind: "name"; name: string }
  | { kind: "unary"; op: "-" | "+" | "not"; arg: Expr }
  | { kind: "binary"; op: string; left: Expr; right: Expr }
  | { kind: "compare"; first: Expr; rest: { op: string; arg: Expr }[] }
  | { kind: "logic"; op: "and" | "or"; items: Expr[] };
class RuleSyntaxError extends Error {}
class RuleRuntimeError extends Error {}

/** Python's grammar for the rule language, lowest precedence first: or, and, not, comparisons (chained), shifts, + -, * // %, unary + -. */
function parseExpression(tokens: Token[]): Expr {
  let position = 0;
  const accept = (...ops: string[]): string | null => {
    const token = tokens[position];
    if (token?.kind === "op" && ops.includes(token.value)) { position++; return token.value; }
    return null;
  };
  const primary = (): Expr => {
    const token = tokens[position++];
    if (!token) throw new RuleSyntaxError("the expression ends too early");
    if (token.kind === "number") return { kind: "number", value: token.value };
    if (token.kind === "name") return token.value === "True" ? { kind: "number", value: 1 } : token.value === "False" ? { kind: "number", value: 0 } : { kind: "name", name: token.value };
    if (token.value === "(") {
      const inner = orExpression();
      if (!accept(")")) throw new RuleSyntaxError("a closing bracket is missing");
      return inner;
    }
    throw new RuleSyntaxError(`unexpected ${token.value}`);
  };
  const unary = (): Expr => {
    const op = accept("-", "+");
    return op ? { kind: "unary", op: op as "-" | "+", arg: unary() } : primary();
  };
  const level = (next: () => Expr, ...ops: string[]) => (): Expr => {
    let left = next();
    for (let op = accept(...ops); op; op = accept(...ops)) left = { kind: "binary", op, left, right: next() };
    return left;
  };
  const multiplicative = level(unary, "*", "//", "%");
  const additive = level(multiplicative, "+", "-");
  const shifts = level(additive, "<<", ">>");
  const comparison = (): Expr => {
    const first = shifts();
    const rest: { op: string; arg: Expr }[] = [];
    for (let op = accept(...COMPARISONS); op; op = accept(...COMPARISONS)) rest.push({ op, arg: shifts() });
    return rest.length === 0 ? first : { kind: "compare", first, rest };
  };
  const notExpression = (): Expr => accept("not") ? { kind: "unary", op: "not", arg: notExpression() } : comparison();
  const logic = (next: () => Expr, op: "and" | "or") => (): Expr => {
    const items = [next()];
    while (accept(op)) items.push(next());
    return items.length === 1 ? items[0] : { kind: "logic", op, items };
  };
  const andExpression = logic(notExpression, "and");
  const orExpression: () => Expr = logic(andExpression, "or");
  const tree = orExpression();
  if (position !== tokens.length) throw new RuleSyntaxError("the expression has something left over");
  return tree;
}

function evaluateTree(node: Expr, variables: Record<string, number | undefined>): number {
  switch (node.kind) {
    case "number": return node.value;
    case "name": {
      const value = variables[node.name];
      if (value === undefined) throw new RuleRuntimeError(`${node.name} has no value`);
      return value;
    }
    case "unary": {
      const value = evaluateTree(node.arg, variables);
      return node.op === "-" ? -value : node.op === "+" ? value : value === 0 ? 1 : 0;
    }
    case "binary": {
      const left = evaluateTree(node.left, variables), right = evaluateTree(node.right, variables);
      switch (node.op) {
        case "+": return left + right;
        case "-": return left - right;
        case "*": return left * right;
        case "//":
        case "%":
          if (right === 0) throw new RuleRuntimeError("integer division or modulo by zero");
          return node.op === "//" ? Math.floor(left / right) : left - Math.floor(left / right) * right;   // Python: the remainder takes the divisor's sign
        default:
          if (right < 0 || right > 64) throw new RuleRuntimeError("shift distance must be between 0 and 64");
          return node.op === "<<" ? left * 2 ** right : Math.floor(left / 2 ** right);
      }
    }
    case "compare": {
      let left = evaluateTree(node.first, variables);
      for (const { op, arg } of node.rest) {
        const right = evaluateTree(arg, variables);
        const holds = op === "==" ? left === right : op === "!=" ? left !== right : op === "<=" ? left <= right : op === ">=" ? left >= right : op === "<" ? left < right : left > right;
        if (!holds) return 0;
        left = right;
      }
      return 1;
    }
    case "logic":
      // Lazy, like the daemon's: `A != 0 and 10 // A > 1` never divides by zero.
      return node.op === "and" ? (node.items.every(item => evaluateTree(item, variables) !== 0) ? 1 : 0) : (node.items.some(item => evaluateTree(item, variables) !== 0) ? 1 : 0);
  }
}

/** `syntax`: the daemon would have refused the descriptor; `unevaluable`: a runtime problem (division by zero, a shift outside 0..64), which the daemon counts as a violation. */
export type RuleOutcome =
  | { state: "holds" }
  | { state: "violated" }
  | { state: "syntax"; reason: string }
  | { state: "unevaluable"; reason: string };

/**
 * Evaluates a rule expression the way the daemon does (grammar of docs/INFERENCE_LAB.md and
 * inference_lab.py): integers, parameter names, `+ - * // %`, `<< >>`, unary minus, comparisons (chained
 * like Python), `and or not`, `True False`, parentheses; booleans are 1 and 0. No eval, no calls.
 */
export function evaluateRule(source: string, variables: Record<string, number | undefined>): RuleOutcome {
  const tokens = tokenize(source);
  if (!tokens || tokens.length === 0) return { state: "syntax", reason: "the expression is not valid" };
  let tree: Expr;
  try { tree = parseExpression(tokens); }
  catch (error) {
    if (error instanceof RuleSyntaxError) return { state: "syntax", reason: error.message };
    throw error;
  }
  try { return { state: evaluateTree(tree, variables) !== 0 ? "holds" : "violated" }; }
  catch (error) {
    if (error instanceof RuleRuntimeError) return { state: "unevaluable", reason: error.message };
    throw error;
  }
}
/** The value of an expression, or null when it cannot be evaluated (a syntax error, an unknown name, division by zero ...). */
export function evaluateExpression(source: string, variables: Record<string, number | undefined>): number | null {
  const tokens = tokenize(source);
  if (!tokens || tokens.length === 0) return null;
  try { return evaluateTree(parseExpression(tokens), variables); }
  catch (error) {
    if (error instanceof RuleSyntaxError || error instanceof RuleRuntimeError) return null;
    throw error;
  }
}
function identifiers(source: string): string[] {
  return [...new Set((tokenize(source) ?? []).filter((token): token is { kind: "name"; value: string } => token.kind === "name" && token.value !== "True" && token.value !== "False").map(token => token.value))];
}

function interpolate(message: string, variables: Record<string, number | undefined>): string {
  return message.replace(/\{(\w+)\}/g, (whole, name: string) => variables[name] === undefined ? whole : String(variables[name]));
}

/**
 * Problems of a draft: each parameter against its type and range, then the descriptor's rules
 * (lanes must divide columns, ...) evaluated on the values that parse. As in the daemon, a rule
 * applies to a stage when every parameter it names belongs to the stage. A rule that mentions a value
 * that is missing or invalid is skipped: the parameter's own message already explains it. A violated
 * rule is attached to the one editable parameter it names, or shown on its own when it names several.
 */
export function validateDraft(lab: LabModel, stageId: string, draft: Draft): LabIssue[] {
  const issues: LabIssue[] = [];
  const parameters = applicableParameters(lab, stageId);
  const inStage = new Set(parameters.map(parameter => parameter.name));
  const variables: Record<string, number | undefined> = {};
  for (const parameter of parameters) {
    if (parameter.kind === "fixed") { variables[parameter.name] = parseInteger(draft[parameter.name] ?? "") ?? defaultOf(parameter, stageId); continue; }
    const shown = parameter.label;
    const input = draft[parameter.name] ?? "";
    if (input.trim() === "") { issues.push({ name: parameter.name, severity: "error", message: `${shown} needs a whole number.`, rule: null }); continue; }
    const value = parseInteger(input);
    if (value === null) {
      const comma = withPoint(input.trim()).problem; // "1,000" can mean two numbers
      issues.push({ name: parameter.name, severity: "error", message: comma ?? `${shown} must be a whole number, not "${input.trim()}".`, rule: null });
      continue;
    }
    const unit = parameter.unit ? ` ${parameter.unit}` : "";
    if (value < parameter.min) { issues.push({ name: parameter.name, severity: "error", message: `${shown} must be at least ${parameter.min}${unit}.`, rule: null }); continue; }
    if (value > parameter.max) { issues.push({ name: parameter.name, severity: "error", message: `${shown} must be at most ${parameter.max}${unit}.`, rule: null }); continue; }
    if (parameter.kind === "choice" && !parameter.choices.some(choice => choice.value === value)) {
      issues.push({ name: parameter.name, severity: "error", message: `${shown} must be one of ${parameter.choices.map(choice => choice.value).join(", ")}.`, rule: null });
      continue;
    }
    variables[parameter.name] = value;
  }
  const editable = new Set(parameters.filter(parameter => parameter.kind !== "fixed").map(parameter => parameter.name));
  for (const rule of lab.rules) {
    const names = identifiers(rule.expression);
    if (names.some(name => !inStage.has(name) || variables[name] === undefined)) continue;
    const outcome = evaluateRule(rule.expression, variables);
    if (outcome.state === "holds" || outcome.state === "syntax") continue;
    const editableNames = names.filter(name => editable.has(name));
    const target = editableNames.length === 1 ? editableNames[0] : null;
    if (target && issues.some(issue => issue.name === target)) continue;
    const message = interpolate(rule.message, variables);
    issues.push({ name: target, severity: "error", rule: rule.id,
      message: outcome.state === "violated" ? `${message} (${rule.expression})` : `${message}: the rule cannot be evaluated (${outcome.reason})` });
  }
  return issues;
}

/* ------------------------------------------------------------------------------------------ evidence model */

export type RunStatus = "succeeded" | "failed" | "cancelled" | "running" | "queued" | "unknown";
interface RunBase { status: RunStatus; jobId: string | null; ranAt: string | null; error: string | null; stale: boolean; staleReason: string | null }
export interface FirstMismatch { index: number | null; expected: string; actual: string; detail: string }
export interface Provenance {
  tool: string; version: string;
  /** The command line that ran. */
  command: string;
  /** The tool script (the exact Yosys script), when the record carries one. */
  script: string;
  synthesis: string; mapping: string; top: string;
  defines: Record<string, string>; includeDirs: string[]; sourceHashes: { path: string; sha256: string }[];
  ranAt: string | null;
  /** What the numbers do not cover, as a sentence. */
  scope: string;
  /** Other recorded facts, such as the LibreLane run id and report hash. */
  extras: { label: string; value: string }[];
}
export interface AccuracyRow { id: string; label: string; correct: number | null; total: number | null; fraction: number | null }
export interface ReferenceRecord extends RunBase {
  reportPath: string;
  /** `present`: the report was read; `unreadable`: the file exists but is not a JSON object; `missing`: no such file. */
  reportState: "present" | "unreadable" | "missing";
  /** Whether the report's recorded parameters equal the project's (null: the report records none). */
  paramsMatch: boolean | null;
  params: Record<string, number>; vectors: number | null;
  /** The hashes the report recorded for the files it generated. */
  recorded: { path: string; sha256: string }[];
  /** The files the lab's scripts write, as they are on disk now (the daemon's own listing). */
  generated: GeneratedFile[];
  script: string;
  dataset: string; images: number | null; accuracy: AccuracyRow[];
  predicted: { cyclesPerInference: number | null; loadCycles: number | null; totalCycles: number | null; formula: string } | null;
}
export interface SimulationRecord extends RunBase {
  bench: string; params: Record<string, number>;
  paramsMatch: boolean | null;
  vectors: number | null; mismatches: number | null;
  cyclesPerInference: number | null; loadCycles: number | null; totalCycles: number | null;
  overflows: number | null; saturations: number | null;
  firstMismatch: FirstMismatch | null; tool: string; toolVersion: string; artifacts: JobArtifact[];
  /** The bench's result line could not be used (it was not valid JSON). */
  resultError: string | null;
  /** Nothing says that the test passed: it ended without an error and that is all (api/inferenceClient.ts). */
  silent?: boolean;
  /** Accuracy of the RTL's own classifications, when the bench reports it. */
  rtlAccuracy: AccuracyRow | null;
}
export interface ResourceRecord extends RunBase {
  target: string; top: string; total: number | null;
  byType: { type: string; count: number }[];
  /** The grouping the daemon computed from the cell types, non-zero groups only (LUTs, flip-flops, carry cells ...). */
  groups: { label: string; count: number }[];
  areaUm2: number | null; provenance: Provenance;
}
export interface AsicRecord {
  state: "running" | "passed" | "unjudged" | "failed" | "stale" | "not_run";
  detail: string; jobId: string | null; staleReason: string | null; ranAt: string | null;
  areaUm2: number | null; wns: number | null; cellCount: number | null;
}
export interface HandoffRecord { path: string; files: number | null; sha256: string | null; exportedAt: string | null }
export interface DaemonRow { target: string; status: "verified" | "estimate" | "not_performed"; detail: string }
export interface LabSummary {
  stage: string | null;
  values: Record<string, number>;
  reference: ReferenceRecord | null;
  simulation: SimulationRecord | null;
  resources: ResourceRecord[];
  asic: AsicRecord | null;
  /** The daemon's own statement of what each claim rests on (shown as the basis of each row). */
  verified: DaemonRow[];
}

function statusOf(value: unknown): RunStatus {
  const word = text(value).toLowerCase();
  if (["succeeded", "success", "passed", "pass", "ok", "done", "complete", "completed"].includes(word)) return "succeeded";
  if (["failed", "fail", "error", "errored"].includes(word)) return "failed";
  if (["cancelled", "canceled"].includes(word)) return "cancelled";
  if (word === "running") return "running";
  if (word === "queued") return "queued";
  return "unknown";
}
function runBase(raw: Json): RunBase {
  const staleReason = text(raw.staleReason);
  return {
    status: statusOf(raw.status),
    jobId: text(raw.jobId) || null,
    ranAt: text(pick(raw, "completedAt", "ranAt")) || null,
    error: text(raw.error) || null,
    stale: raw.stale === true,
    staleReason: staleReason || null,
  };
}
function hashList(value: unknown): { path: string; sha256: string }[] {
  if (isRecord(value)) return Object.entries(value).map(([path, item]) => ({ path, sha256: isRecord(item) ? text(pick(item, "sha256", "hash")) : text(item) })).filter(item => item.sha256 !== "");
  return list(value).flatMap(item => isRecord(item) && text(pick(item, "path", "name")) !== "" ? [{ path: text(pick(item, "path", "name")), sha256: text(pick(item, "sha256", "hash")) }] : []);
}
function accuracyRow(id: string, label: string, raw: unknown, images: number | null): AccuracyRow | null {
  if (raw === undefined || raw === null) return null;
  if (isRecord(raw)) {
    const correct = numberOf(pick(raw, "correct", "hits")), total = numberOf(pick(raw, "total", "images", "count")) ?? images;
    const fraction = numberOf(pick(raw, "accuracy", "fraction", "value")) ?? (correct !== null && total ? correct / total : null);
    return { id, label, correct, total, fraction };
  }
  const value = numberOf(raw);
  if (value === null) return null;
  if (value > 1 && images !== null && Number.isInteger(value)) return { id, label, correct: value, total: images, fraction: images ? value / images : null };
  return { id, label, correct: images !== null ? Math.round(value * images) : null, total: images, fraction: value };
}
const ACCURACY_LABELS: [string, string, string[]][] = [
  ["float", "Float baseline", ["float", "floatBaseline", "baseline", "fp32"]],
  ["quantised", "Quantised (bit-exact Python reference)", ["quantised", "quantized", "quant", "reference"]],
  ["rtl", "RTL (Verilator)", ["rtl", "hardware", "simulation"]],
];
function accuracyRows(raw: unknown, images: number | null): AccuracyRow[] {
  if (Array.isArray(raw)) {
    return raw.filter(isRecord).flatMap(item => {
      const id = text(pick(item, "id", "model", "name")); if (!id) return [];
      const known = ACCURACY_LABELS.find(([key, , names]) => key === id || names.includes(id));
      const row = accuracyRow(known?.[0] ?? id, text(item.label) || known?.[1] || id, item, images);
      return row ? [row] : [];
    });
  }
  if (!isRecord(raw)) return [];
  return ACCURACY_LABELS.flatMap(([id, label, names]) => {
    const key = names.find(name => raw[name] !== undefined && raw[name] !== null);
    const row = key ? accuracyRow(id, label, raw[key], images) : null;
    return row ? [row] : [];
  });
}

/**
 * The reference block of the summary: the report the script wrote (free-form: its layout belongs to the
 * example's script), which parameters it is for, and the generated files now on disk. Null when the
 * descriptor names no report.
 */
function normalizeReference(raw: unknown): ReferenceRecord | null {
  if (!isRecord(raw)) return null;
  const reportPath = text(raw.reportPath);
  const report = isRecord(raw.report) ? raw.report : null;
  if (!reportPath && !report) return null;
  const generated = list(raw.files).flatMap(normalizeGenerated);
  const onDisk = generated.find(file => file.path === reportPath);
  const reportState = report ? "present" : onDisk?.exists ? "unreadable" : "missing";
  const source = report ?? {};
  const accuracyRaw = pick(source, "accuracy");
  const images = numberOf(pick(source, "images", "imageCount")) ?? (isRecord(accuracyRaw) ? numberOf(pick(accuracyRaw, "images", "total")) : null);
  const cycles = pick(source, "predicted", "predictedCycles", "predicted_cycles", "cycles", "expectedCycles");
  const cycleSource = isRecord(cycles) ? cycles : source;
  const predicted = {
    cyclesPerInference: numberOf(pick(cycleSource, "cyclesPerInference", "cycles_per_inference", "perInference", "per_inference")),
    loadCycles: numberOf(pick(cycleSource, "loadCycles", "load_cycles", "load")),
    totalCycles: numberOf(pick(cycleSource, "totalCycles", "total_cycles", "total")),
    formula: text(pick(cycleSource, "formula", "equation")) || text(pick(source, "cycleFormula", "cycle_formula")),
  };
  const hasPrediction = predicted.cyclesPerInference !== null || predicted.loadCycles !== null || predicted.totalCycles !== null;
  const accuracy = accuracyRows(accuracyRaw, images);
  return {
    status: report ? "succeeded" : "unknown", jobId: null, error: null, stale: false, staleReason: null, ranAt: text(pick(source, "generatedAt", "createdAt", "ranAt")) || null,
    reportPath, reportState,
    paramsMatch: typeof raw.paramsMatch === "boolean" ? raw.paramsMatch : null,
    params: numericMap(pick(source, "params", "parameters", "defines")),
    vectors: numberOf(pick(source, "vectors", "vectorCount")),
    recorded: hashList(pick(source, "files", "hashes", "outputs")),
    generated,
    script: text(pick(source, "script", "tool", "command")),
    dataset: (isRecord(accuracyRaw) ? text(pick(accuracyRaw, "dataset")) : "") || text(pick(source, "dataset")),
    images: images ?? accuracy.find(row => row.total !== null)?.total ?? null,       // else the size of the set each accuracy was counted on
    accuracy,
    predicted: hasPrediction ? predicted : null,
  };
}

function normalizeMismatch(raw: unknown): FirstMismatch | null {
  if (typeof raw === "string") return raw ? { index: null, expected: "", actual: "", detail: raw } : null;
  if (!isRecord(raw)) return null;
  return {
    index: numberOf(pick(raw, "index", "vector", "n", "case")),
    expected: text(pick(raw, "expected", "exp", "want", "reference")),
    actual: text(pick(raw, "actual", "got", "rtl", "observed")),
    detail: text(pick(raw, "detail", "message", "what", "signal", "field")),
  };
}

/** The simulation block of the summary (or the same shape built from a finished job): the job and its parsed `sb-result.json`. Null when no simulation was recorded. */
function normalizeSimulation(raw: unknown): SimulationRecord | null {
  if (!isRecord(raw) || text(raw.status) === "none" || text(raw.jobId) === "") return null;
  const result = isRecord(raw.result) ? raw.result : {};
  const images = numberOf(pick(result, "images"));
  return {
    ...runBase(raw),
    bench: text(pick(result, "bench", "testbench")),
    params: numericMap(pick(result, "params", "parameters", "defines")),
    paramsMatch: typeof raw.paramsMatch === "boolean" ? raw.paramsMatch : null,
    vectors: numberOf(pick(result, "vectors", "vectorCount")),
    mismatches: numberOf(pick(result, "mismatches", "mismatchCount")),
    cyclesPerInference: numberOf(pick(result, "cycles_per_inference", "cyclesPerInference")),
    loadCycles: numberOf(pick(result, "load_cycles", "loadCycles")),
    totalCycles: numberOf(pick(result, "total_cycles", "totalCycles")),
    overflows: numberOf(pick(result, "ovf", "overflows", "overflowCount")),
    saturations: numberOf(pick(result, "sat", "saturations", "saturationCount")),
    firstMismatch: normalizeMismatch(pick(result, "first_mismatch", "firstMismatch", "firstError")),
    tool: text(raw.tool) || "Verilator",
    toolVersion: text(raw.toolVersion),
    artifacts: list(raw.artifacts).flatMap((item): JobArtifact[] => isRecord(item) && text(item.path) !== "" ? [{ name: text(item.name) || text(item.path), path: text(item.path), mediaType: text(item.mediaType) }] : []),
    resultError: text(result.error) || null,
    rtlAccuracy: accuracyRow("rtl", "RTL (Verilator)", pick(result, "rtlAccuracy", "accuracy"), images),
  };
}

const GROUPS: [string, (kind: string) => string][] = [
  ["logicCells", kind => kind === "LUTs" ? "LUTs" : "logic gates"],
  ["flipFlops", () => "flip-flops"],
  ["carryCells", () => "carry cells"],
  ["memoryCells", () => "memory cells"],
  ["dspCells", () => "DSP cells"],
  ["otherCells", () => "other cells"],
];

function normalizeProvenance(raw: Json, target: string): Provenance {
  const source = isRecord(raw.provenance) ? raw.provenance : {};
  const extras: { label: string; value: string }[] = [];
  for (const [key, label] of [["source", "Source"], ["runId", "Run"], ["libreLaneVersion", "LibreLane"], ["reportPath", "Report"], ["reportSha256", "Report SHA-256"], ["statCreator", "Statistics by"]] as const) {
    const value = text(source[key]);
    if (value) extras.push({ label, value });
  }
  const commandLine = Array.isArray(source.commandLine) ? source.commandLine.map(part => text(part)).join(" ") : text(source.commandLine);
  const commandText = text(source.command);
  return {
    tool: text(source.tool),
    version: text(source.version),
    command: commandLine || (commandText.includes("\n") ? "" : commandText),
    script: commandText.includes("\n") ? commandText : "",
    synthesis: text(source.synthesis),
    mapping: text(source.mapping),
    top: text(raw.top),
    defines: stringMap(source.defines),
    includeDirs: list(source.includeDirs).map(item => text(item)).filter(Boolean),
    sourceHashes: hashList(source.sourceHashes),
    ranAt: text(source.ranAt) || null,
    scope: text(source.notIncluded) || TARGETS[target]?.scope || "",
    extras,
  };
}

/** A resource record of the summary: a Yosys estimate (generic, ice40, xc7) or the LibreLane synthesis step of an ASIC run (target: the PDK). */
function normalizeResource(raw: Json): ResourceRecord | null {
  const target = text(raw.target);
  if (!target) return null;
  const byType = Object.entries(isRecord(raw.byType) ? raw.byType : {}).flatMap(([type, count]) => numberOf(count) === null ? [] : [{ type, count: numberOf(count) as number }]);
  byType.sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
  const summary = isRecord(raw.summary) ? raw.summary : {};
  const kind = text(summary.logicKind);
  const groups = GROUPS.flatMap(([key, label]) => (numberOf(summary[key]) ?? 0) > 0 ? [{ label: label(kind), count: numberOf(summary[key]) as number }] : []);
  const provenance = normalizeProvenance(raw, target);
  const cells = numberOf(raw.cells);
  return {
    ...runBase(raw),
    ranAt: provenance.ranAt,
    target, top: provenance.top, byType, groups, provenance,
    total: cells ?? (byType.length > 0 ? byType.reduce((sum, cell) => sum + cell.count, 0) : null),
    areaUm2: numberOf(raw.areaUm2),
  };
}

function normalizeAsic(raw: unknown): AsicRecord | null {
  if (!isRecord(raw)) return null;
  const status = statusOf(raw.status);
  const stale = raw.stale === true;
  const accepted = typeof raw.accepted === "boolean" ? raw.accepted : null;
  const area = numberOf(raw.areaUm2), wns = numberOf(raw.wns), cells = numberOf(raw.cellCount);
  // The daemon's `setup` object keeps the slack at the corners the build policy judges apart from the worst corner it timed:
  // a build can be accepted with a positive slack at the first and a negative one at the second, so neither is called "the" slack.
  const setup = isRecord(raw.setup) ? raw.setup : null;
  const judged = setup ? numberOf(setup.judgedSlackNs) : null;
  const standardCells = numberOf(raw.standardCellAreaUm2);
  const slack = wns === null ? ""
    : judged !== null && judged >= 0 && wns < 0
      ? `setup slack ${judged} ns at the judged corners, ${wns} ns at the worst corner timed, which the build policy does not judge`
      : `worst setup slack of every corner timed ${wns} ns`;
  // "Area" is the instance area (every placed instance, fill cells included: it equals the core area), not the area of the logic.
  const numbers = [area !== null ? `instance area ${Math.round(area).toLocaleString("en-US")} µm²` : "",
    standardCells !== null ? `standard cells ${Math.round(standardCells).toLocaleString("en-US")} µm²` : "",
    slack, cells !== null ? `${cells.toLocaleString("en-US")} cells` : ""].filter(Boolean).join(", ");
  const base = { jobId: text(raw.jobId) || null, staleReason: text(raw.staleReason) || null, ranAt: null, areaUm2: area, wns, cellCount: cells };
  if (status === "running" || status === "queued") return { ...base, state: "running", detail: "The LibreLane build is running." };
  if (stale) return { ...base, state: "stale", detail: base.staleReason ?? "Files or settings changed since the build." };
  // "Accepted" with not one check result recorded is a claim, not evidence (an older daemon sends no count: then the flag stands).
  if (status === "succeeded" && accepted === true && numberOf(raw.checks) === 0) return { ...base, state: "unjudged", detail: "The build is marked accepted, but no check result is recorded with it: it is not shown as accepted." };
  if (status === "succeeded" && accepted === true) return { ...base, state: "passed", detail: `The flow's build checks accepted it${numbers ? ` (${numbers})` : ""}.` };
  if (status === "succeeded" && accepted === null) return { ...base, state: "unjudged", detail: "The build finished, but no acceptance evidence was recorded: it is not shown as accepted." };
  return { ...base, state: "failed", detail: text(raw.error) || (status === "succeeded" ? "The build was not accepted by its own checks." : `The build ${status === "unknown" ? "did not finish" : status}.`) };
}

function normalizeDaemonRows(value: unknown): DaemonRow[] {
  return entries(value).flatMap((item): DaemonRow[] => {
    const target = text(item.target);
    if (target === "") return [];
    const status = text(item.status);
    return [{ target, status: status === "verified" || status === "estimate" ? status : "not_performed", detail: text(item.detail) }];
  });
}

/** The recorded evidence of the project, from `GET /api/v1/inference/summary`. */
export function normalizeSummary(raw: unknown): LabSummary {
  if (!isRecord(raw)) throw new Error("The daemon returned an unreadable inference summary.");
  return {
    stage: text(raw.stage) || null,
    values: numericMap(raw.params),
    reference: normalizeReference(raw.reference),
    simulation: normalizeSimulation(raw.simulation),
    resources: entries(raw.resources).map(normalizeResource).filter((item): item is ResourceRecord => item !== null),
    asic: normalizeAsic(raw.asic),
    verified: normalizeDaemonRows(raw.verified),
  };
}

/* ------------------------------------------------------------------------------------------ staleness */

export const TARGETS: Record<string, { label: string; scope: string }> = {
  generic: { label: "Yosys generic (technology-independent)", scope: "Technology-independent gate counts from Yosys synth and stat. No placement, routing or timing is included and no vendor tool ran: an estimate." },
  ice40: { label: "Yosys iCE40", scope: "LUT and flip-flop counts from Yosys synth_ice40. An estimate without place-and-route or timing closure; no FPGA tool was run." },
  xc7: { label: "Yosys xc7 (Xilinx 7-series)", scope: "LUT, flip-flop and carry counts from Yosys synth_xilinx for 7-series. An estimate without place-and-route or timing closure; no Vivado was run." },
  sky130A: { label: "LibreLane synthesis, SKY130A", scope: "Standard-cell count and area from LibreLane's Yosys synthesis step, before placement and routing: an estimate." },
};
/** The three Yosys targets of the synth-stats route; any other resource target is the PDK of a LibreLane run. */
export const ESTIMATE_TARGETS = ["generic", "ice40", "xc7"] as const;
export const isEstimateTarget = (target: string): boolean => (ESTIMATE_TARGETS as readonly string[]).includes(target);
export function targetLabel(target: string): string { return TARGETS[target]?.label ?? `LibreLane synthesis (${target})`; }
/** A short name for a table that has little room: "Yosys iCE40", "LibreLane synthesis (SKY130A)". */
const SHORT_TARGETS: Record<string, string> = { generic: "Yosys generic", ice40: "Yosys iCE40", xc7: "Yosys xc7", sky130A: "LibreLane synthesis (SKY130A)" };
export function targetShort(target: string): string { return SHORT_TARGETS[target] ?? `LibreLane synthesis (${target})`; }

function differences(recorded: Record<string, number>, applied: Record<string, number>, names: string[]): string[] {
  return names.filter(name => recorded[name] !== undefined && applied[name] !== undefined && recorded[name] !== applied[name])
    .map(name => `${name} ${recorded[name]} → ${applied[name]}`);
}
function numericDefines(defines: Record<string, string>): Record<string, number> {
  const result: Record<string, number> = {};
  for (const [name, value] of Object.entries(defines)) { const parsed = numberOf(value); if (parsed !== null) result[name] = parsed; }
  return result;
}
/** The daemon's own stale flag wins; otherwise the record is stale when `reasons` is not empty. */
function mark<T extends RunBase>(record: T, reasons: string[]): T {
  if (record.stale) return { ...record, staleReason: record.staleReason ?? "Recorded as out of date by the daemon." };
  return reasons.length > 0 ? { ...record, stale: true, staleReason: reasons.join("; ") } : record;
}

/** A simulation record checked against the applied parameters and stage: the daemon's stale flag, parameters that differ, a bench of another stage. */
export function markSimulation(record: SimulationRecord, lab: LabModel): SimulationRecord {
  const reasons: string[] = [];
  const names = applicableParameters(lab, lab.stage).map(parameter => parameter.name);
  const changed = differences(record.params, appliedValues(lab), names);
  const testbench = stageOf(lab, lab.stage).testbench;
  const bare = (name: string) => name.replace(/_tb$/i, "").toLowerCase();       // a bench may print "mv_accel" for the module mv_accel_tb
  if (changed.length > 0) reasons.push(`Parameters changed since: ${changed.join(", ")}`);
  else if (record.paramsMatch === false) reasons.push("The run used other parameters than the ones in the project");
  if (record.bench && testbench && bare(record.bench) !== bare(testbench)) reasons.push(`This run used ${record.bench}; the project now simulates ${testbench}`);
  return mark(record, reasons);
}

/**
 * Marks records that are not about the project as it is now: the daemon's own stale flag (design files or
 * settings changed since the run), parameters that differ from the applied ones (the daemon's `paramsMatch`
 * and the parameters the record names), a bench of another stage, and generated files that no longer match
 * the hashes the reference report recorded.
 */
export function withStaleness(summary: LabSummary, lab: LabModel): LabSummary {
  const applied = appliedValues(lab);
  const names = applicableParameters(lab, lab.stage).map(parameter => parameter.name);
  const stage = stageOf(lab, lab.stage);
  let reference: ReferenceRecord | null = null;
  if (summary.reference) {
    const record = summary.reference;
    const reasons: string[] = [];
    const changed = differences(record.params, applied, names);
    if (changed.length > 0) reasons.push(`Parameters changed since: ${changed.join(", ")}`);
    else if (record.paramsMatch === false) reasons.push("The report was written for other parameters than the ones in the project");
    const moved = record.recorded.filter(item => record.generated.some(file => file.path === item.path && file.sha256 !== null && file.sha256 !== item.sha256)).map(item => item.path);
    if (moved.length > 0) reasons.push(`Generated files changed since the report was written: ${moved.join(", ")}`);
    reference = mark(record, reasons);
  }
  const resources = summary.resources.map(record => {
    const reasons: string[] = [];
    if (isEstimateTarget(record.target)) {
      const changed = differences(numericDefines(record.provenance.defines), applied, names);
      if (changed.length > 0) reasons.push(`Parameters changed since: ${changed.join(", ")}`);
      if (record.top && stage.top && record.top !== stage.top) reasons.push(`This estimate was for ${record.top}; the project now builds ${stage.top}`);
    }
    return mark(record, reasons);
  });
  return { ...summary, reference, simulation: summary.simulation ? markSimulation(summary.simulation, lab) : null, resources };
}

/* ------------------------------------------------------------------------------------------ verdicts */

export type Tone = "ok" | "info" | "warn" | "bad" | "neutral";
export type Verdict = "verified" | "bench-passed" | "unverified" | "generated" | "estimate" | "accepted" | "failed" | "stale" | "running" | "cancelled" | "not-run" | "not-performed" | "not-applicable" | "exported";
export interface VerdictInfo { verdict: Verdict; label: string; tone: Tone; detail: string }
const info = (verdict: Verdict, label: string, tone: Tone, detail: string): VerdictInfo => ({ verdict, label, tone, detail });

/** Whether the stage compares RTL output with vectors from the reference (so a result line is expected). */
export function simulationVerdict(record: SimulationRecord | null, compared: boolean): VerdictInfo {
  if (!record) return info("not-run", "Not run", "neutral", "No simulation has been recorded for this project.");
  if (record.status === "running" || record.status === "queued") return info("running", "Running", "info", "The simulation is running.");
  if (record.status === "cancelled") return info("cancelled", "Cancelled", "neutral", "The simulation was cancelled before it finished.");
  if (record.stale) return info("stale", "Stale", "warn", record.staleReason ?? "Recorded for different parameters or files.");
  if (record.status === "failed" || (record.mismatches !== null && record.mismatches > 0)) {
    return info("failed", "Failed", "bad", record.mismatches ? `${record.mismatches} of ${record.vectors ?? "?"} vectors do not match the reference.` : record.error ?? "The simulation failed.");
  }
  if (record.status !== "succeeded" || !record.jobId) return info("unverified", "Not verified", "warn", "No complete recorded run backs this result.");
  if (record.resultError) return info("unverified", "Not verified", "warn", `The bench's result line is unusable (${record.resultError}), so bit-exactness is not shown.`);
  if (compared) {
    if (record.mismatches === 0 && (record.vectors ?? 0) > 0) return info("verified", "Verified bit-exact", "ok", `${record.vectors} vectors, 0 mismatches against the Python reference.`);
    return info("unverified", "Not verified", "warn", "The run finished but recorded no vector count and mismatch count, so bit-exactness is not shown.");
  }
  if (record.silent) return info("unverified", "Finished", "neutral", "The run ended without an error, but nothing shows that its test passed.");
  return info("bench-passed", "Bench passed", "ok", "The bench's own checks passed. It reports no reference comparison.");
}
/**
 * `scriptId` is the reference script of the stage: only the files it writes (and the report) must exist.
 * Files of other scripts the lab lists (a retraining script's model) are not part of this step.
 */
export function referenceVerdict(record: ReferenceRecord | null, scriptId?: string): VerdictInfo {
  if (!record || record.reportState === "missing") return info("not-run", "Not run", "neutral", "No reference report has been generated for this project.");
  if (record.reportState === "unreadable") return info("unverified", "Unreadable", "warn", `${record.reportPath} exists but is not a valid JSON object, so nothing in it is shown.`);
  if (record.stale) return info("stale", "Stale", "warn", record.staleReason ?? "Generated for different parameters.");
  const missing = record.generated.filter(file => !file.exists && (file.script === null || scriptId === undefined || file.script === scriptId));
  if (missing.length > 0) return info("unverified", "Incomplete", "warn", `The report exists, but these generated files are missing now: ${missing.map(file => file.path).join(", ")}.`);
  const note = record.paramsMatch === null && Object.keys(record.params).length === 0 ? " The report records no parameters, so it cannot be checked against the applied ones." : "";
  return info("generated", "Generated", "ok", `Report${record.vectors !== null ? ` with ${record.vectors} vectors` : ""} written${record.generated.some(file => file.sha256) ? "; the generated files carry recorded hashes" : ""}.${note}`);
}
export function resourceVerdict(record: ResourceRecord | undefined | null): VerdictInfo {
  if (!record) return info("not-run", "Not run", "neutral", "No estimate has been recorded.");
  if (record.status === "running" || record.status === "queued") return info("running", "Running", "info", "Yosys is running.");
  if (record.status === "cancelled") return info("cancelled", "Cancelled", "neutral", "The run was cancelled.");
  if (record.status === "failed") return info("failed", "Failed", "bad", record.error ?? "Yosys failed.");
  if (record.stale) return info("stale", "Stale", "warn", record.staleReason ?? "Recorded for different parameters or files.");
  if (record.total === null && record.areaUm2 === null) return info("unverified", "No numbers", "warn", "The run finished but recorded no counts.");
  return info("estimate", "Estimate", "info", "Recorded numbers; not placed, routed or timed.");
}
export function asicVerdict(record: AsicRecord | null): VerdictInfo {
  if (!record || record.state === "not_run") return info("not-run", "Not run", "neutral", "No ASIC build has been recorded for this project.");
  switch (record.state) {
    case "running": return info("running", "Running", "info", record.detail || "The ASIC build is running.");
    case "failed": return info("failed", "Failed", "bad", record.detail || "The build failed or was not accepted.");
    case "stale": return info("stale", "Stale", "warn", record.staleReason ?? record.detail);
    case "unjudged": return info("unverified", "Finished, not judged", "warn", record.detail);
    default: return info("accepted", "Accepted", "ok", `${record.detail || "The flow's own acceptance checks passed."} Acceptance is not signoff or tapeout readiness.`);
  }
}
export function exportedVerdict(record: HandoffRecord | null): VerdictInfo {
  return record ? info("exported", "Exported", "info", record.path) : info("not-run", "Not exported", "neutral", "No handoff ZIP has been written in this session.");
}

export interface EvidenceRow { id: string; label: string; verdict: VerdictInfo; basis: string; jobId: string | null }

const CLAIMS = ["verified", "bench-passed", "accepted", "estimate"];
/**
 * How the daemon's row and this panel's verdict relate: `agree` (the daemon's sentence is the basis shown),
 * `veto` (the daemon records the claim as not performed while this panel would show success: it is shown as
 * not verified, with the daemon's reason) or `none`.
 */
function relation(daemon: DaemonRow | undefined, verdict: VerdictInfo): "agree" | "veto" | "none" {
  if (!daemon) return "none";
  if (daemon.status === "verified") return ["verified", "bench-passed", "accepted"].includes(verdict.verdict) ? "agree" : "none";
  if (daemon.status === "estimate") return verdict.verdict === "estimate" ? "agree" : "none";
  return CLAIMS.includes(verdict.verdict) ? "veto" : "agree";
}

/** The "verified / estimate / not performed" table, from recorded evidence only. */
export function evidenceRows(lab: LabModel, summary: LabSummary | null): EvidenceRow[] {
  const stage = stageOf(lab, lab.stage);
  const daemonRow = (target: string) => summary?.verified.find(item => item.target === target);
  const row = (id: string, label: string, verdict: VerdictInfo, fallback: string, jobId: string | null, daemonTarget?: string): EvidenceRow => {
    const daemon = daemonTarget ? daemonRow(daemonTarget) : undefined;
    const how = relation(daemon, verdict);
    if (how === "veto") return { id, label, verdict: info("unverified", "Not verified", "warn", daemon!.detail), basis: daemon!.detail, jobId };
    return { id, label, verdict, basis: how === "agree" && daemon!.detail ? daemon!.detail : fallback, jobId };
  };
  const simulation = summary?.simulation ?? null;
  const simulationState = simulationVerdict(simulation, stage.reference);
  const rows: EvidenceRow[] = [row("simulation", "RTL simulation (Verilator) against the reference", simulationState,
    simulationState.verdict === "not-run" ? "Runs the testbench; every output is compared with the reference." : simulationState.detail, simulation?.jobId ?? null, "simulation")];
  for (const target of ESTIMATE_TARGETS) {
    const record = summary?.resources.find(item => item.target === target);
    rows.push(row(`resource-${target}`, `${targetShort(target)} estimate`, resourceVerdict(record),
      `${toolText(record?.provenance.tool || "Yosys", record?.provenance.version ?? "")}. ${record?.provenance.scope || TARGETS[target].scope}`, record?.jobId ?? null, `synthesis-${target}`));
  }
  const other = summary?.resources.find(item => !isEstimateTarget(item.target));
  if (other) rows.push(row(`resource-${other.target}`, `${targetShort(other.target)} area`, resourceVerdict(other), other.provenance.scope || TARGETS.sky130A.scope, other.jobId));
  const asic = summary?.asic ?? null;
  rows.push(row("asic", "LibreLane full flow", asicVerdict(asic),
    "Acceptance means the flow's own checks passed for these inputs. It is not signoff, a shuttle precheck or tapeout readiness.", asic?.jobId ?? null, "asic"));
  rows.push({ id: "fpga", label: "FPGA place and route, timing closure, board bring-up", verdict: info("not-performed", "Not performed", "neutral", ""),
    basis: daemonRow("fpga")?.detail || "No Vivado, Quartus or nextpnr integration. The handoff ZIP is for a collaborator's own FPGA flow.", jobId: null });
  rows.push({ id: "silicon", label: "Silicon and shuttle precheck", verdict: info("not-applicable", "Not applicable", "neutral", ""),
    basis: daemonRow("silicon")?.detail || "Nothing in this lab is submitted to a shuttle.", jobId: null });
  return rows;
}

/* ------------------------------------------------------------------------------------------ cycles and numbers */

export interface CycleRow { id: string; label: string; predicted: number | null; measured: number | null; outcome: "match" | "differs" | "unknown"; delta: number | null }
/** Predicted (the report's formula) against measured (the bench) cycles. The comparison is computed here, never taken on trust. */
export function cycleRows(reference: ReferenceRecord | null, simulation: SimulationRecord | null): CycleRow[] {
  const pairs: [string, string, number | null, number | null][] = [
    ["perInference", "Cycles per inference", reference?.predicted?.cyclesPerInference ?? null, simulation?.cyclesPerInference ?? null],
    ["load", "Weight-load cycles", reference?.predicted?.loadCycles ?? null, simulation?.loadCycles ?? null],
    ["total", "Total cycles for all vectors", reference?.predicted?.totalCycles ?? null, simulation?.totalCycles ?? null],
  ];
  return pairs.filter(([, , predicted, measured]) => predicted !== null || measured !== null).map(([id, label, predicted, measured]) => {
    const known = predicted !== null && measured !== null;
    return { id, label, predicted, measured, outcome: !known ? "unknown" : predicted === measured ? "match" : "differs", delta: known ? measured - predicted : null };
  });
}

/** "Yosys 0.62 (git ...)" for tool Yosys and a version that already names the tool; "Verilator 5.020" for tool Verilator and version "5.020". */
export function toolText(tool: string, version: string): string {
  if (!version) return tool;
  return !tool || version.toLowerCase().startsWith(tool.toLowerCase()) ? version : `${tool} ${version}`;
}
export const formatCount = (value: number | null): string => value === null ? "—" : value.toLocaleString("en-US");
export function formatAccuracy(row: AccuracyRow | null | undefined): string {
  if (!row || row.fraction === null) return "—";
  const percent = `${(row.fraction * 100).toFixed(1)}%`;
  return row.correct !== null && row.total !== null ? `${row.correct} of ${row.total} (${percent})` : percent;
}
export function formatBytes(bytes: number | null): string {
  if (bytes === null) return "";
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
export function shortHash(hash: string): string { return hash.length > 16 ? `${hash.slice(0, 12)}…` : hash; }
export function formatTime(iso: string | null): string {
  if (!iso) return "unknown time";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : shortWhen(date);
}
/** The first lines a tool printed as errors, for showing a failure without opening the log. */
export function failureLines(logs: string[], limit = 6): string[] {
  return logs.filter(line => /(%?Error|ERROR|FATAL|fatal|mismatch|MISMATCH|Traceback|Exception|FAIL)/.test(line)).slice(0, limit);
}

/* ------------------------------------------------------------------------------------------ sweep */

export const MAX_SWEEP_SETS = 12;
export interface SweepSet { id: string; label: string; stage: string; values: Record<string, number> }
export type SweepState = "pending" | "running" | "done" | "failed" | "cancelled" | "skipped";
export interface SweepRow {
  set: SweepSet; state: SweepState; phase: string | null; error: string | null;
  cycles: number | null; predicted: number | null; cells: number | null;
  mismatches: number | null; vectors: number | null; overflows: number | null; saturations: number | null;
  quantised: AccuracyRow | null; rtl: AccuracyRow | null;
  jobs: { reference: string | null; simulation: string | null; synthesis: string | null };
}

/** "4, 8, 12" or "4..8" or "4..12:2" (inclusive range with a step) as a list of whole numbers. */
export function parseValueList(input: string, limit = MAX_SWEEP_SETS): { values: number[]; error: string | null } {
  const values: number[] = [];
  const pair = /^([+-]?\d+),(\d+)$/.exec(input.trim()); // a decimal comma, or two values: ask, do not guess
  if (pair) return { values: [], error: `"${pair[0]}" can be one number or two. Only whole numbers count here: write ${pair[1]}; ${pair[2]} for two values.` };
  for (const part of input.split(/[\s,;]+/).filter(Boolean)) {
    const range = /^([+-]?\d+)\.\.([+-]?\d+)(?::(\d+))?$/.exec(part);
    if (range) {
      const start = Number(range[1]), end = Number(range[2]), step = range[3] ? Number(range[3]) : 1;
      if (step < 1) return { values: [], error: `The step in "${part}" must be at least 1.` };
      if (end < start) return { values: [], error: `"${part}" ends before it starts.` };
      for (let value = start; value <= end; value += step) { values.push(value); if (values.length > limit) return { values: [], error: `At most ${limit} values.` }; }
    } else if (/^[+-]?\d+$/.test(part)) { values.push(Number(part)); }
    else return { values: [], error: `"${part}" is not a whole number or a range such as 4..8.` };
  }
  if (values.length === 0) return { values: [], error: "Enter whole numbers such as 2, 4, 6 or a range such as 4..8." };
  if (values.length > limit) return { values: [], error: `At most ${limit} values.` };
  return { values: [...new Set(values)], error: null };
}
/** A short description of a set: the values that differ from the stage defaults, or "stage defaults". */
export function describeSet(lab: LabModel, stageId: string, values: Record<string, number>): string {
  const defaults = defaultsFor(lab, stageId);
  const parameters = applicableParameters(lab, stageId).filter(parameter => parameter.kind !== "fixed");
  const changed = parameters.filter(parameter => values[parameter.name] !== undefined && values[parameter.name] !== defaults[parameter.name]);
  return changed.length === 0 ? "stage defaults" : changed.map(parameter => `${parameter.name.replace(/^SB_/, "")}=${values[parameter.name]}`).join(" ");
}
export function sweepSetFrom(lab: LabModel, stageId: string, values: Record<string, number>, label?: string): SweepSet {
  const complete = { ...defaultsFor(lab, stageId), ...values };
  const key = `${stageId}:${Object.keys(complete).sort().map(name => `${name}=${complete[name]}`).join(",")}`;
  return { id: key, label: label ?? `${stageId} · ${describeSet(lab, stageId, complete)}`, stage: stageId, values: complete };
}
/** One set per listed value of one parameter, everything else as in `base`. */
export function expandSweep(lab: LabModel, stageId: string, base: Record<string, number>, name: string, values: number[]): SweepSet[] {
  return values.map(value => sweepSetFrom(lab, stageId, { ...base, [name]: value }));
}
export function emptySweepRow(set: SweepSet): SweepRow {
  return { set, state: "pending", phase: null, error: null, cycles: null, predicted: null, cells: null, mismatches: null, vectors: null,
    overflows: null, saturations: null, quantised: null, rtl: null, jobs: { reference: null, simulation: null, synthesis: null } };
}
/**
 * Fills a sweep row from the summary read right after the set's last step. A record counts only when
 * it is the job this set just ran (or, for the reference, which has no job, when its parameters are the
 * set's): an earlier set's record is never attributed to this one.
 */
export function sweepRowFrom(row: SweepRow, summary: LabSummary, ran: { reference: string | null; simulation: string | null; synthesis: string | null }): SweepRow {
  const values = row.set.values;
  const sameParameters = (params: Record<string, number>) => Object.keys(params).every(name => values[name] === undefined || values[name] === params[name]);
  const reference = ran.reference !== null && summary.reference && summary.reference.reportState === "present" && sameParameters(summary.reference.params) && summary.reference.paramsMatch !== false ? summary.reference : null;
  const simulation = ran.simulation !== null && summary.simulation?.jobId === ran.simulation ? summary.simulation : null;
  const generic = summary.resources.find(item => item.target === "generic");
  const synthesis = ran.synthesis !== null && generic?.jobId === ran.synthesis ? generic : null;
  return {
    ...row,
    cycles: simulation?.cyclesPerInference ?? null,
    predicted: reference?.predicted?.cyclesPerInference ?? null,
    cells: synthesis && synthesis.status === "succeeded" ? synthesis.total : null,
    mismatches: simulation?.mismatches ?? null,
    vectors: simulation?.vectors ?? null,
    overflows: simulation?.overflows ?? null,
    saturations: simulation?.saturations ?? null,
    quantised: reference?.accuracy.find(item => item.id === "quantised") ?? null,
    rtl: simulation?.rtlAccuracy ?? reference?.accuracy.find(item => item.id === "rtl") ?? null,
    jobs: { reference: ran.reference, simulation: simulation?.jobId ?? ran.simulation, synthesis: synthesis?.jobId ?? ran.synthesis },
  };
}

/** What a finished simulation job and its sb-result.json say, in the same shape as the summary's record. */
export function simulationRecordFromJob(job: { id: string; status: string; error: string | null; completedAt: string | null; toolVersions?: Record<string, string>; artifacts?: JobArtifact[] }, result: unknown): SimulationRecord | null {
  return normalizeSimulation({ status: job.status, jobId: job.id, error: job.error, completedAt: job.completedAt, tool: "Verilator",
    toolVersion: Object.values(job.toolVersions ?? {})[0] ?? "", artifacts: job.artifacts ?? [], result });
}
