import { clampWords } from "../ide/prose";
import { CellPicker } from "./CellPicker";
import { HelpMark } from "./FieldHelp";
import { useEffect, useMemo, useState } from "react";
import { api } from "../api/client";
import type { LibreLaneCatalogue, LibreLaneVariable } from "../types";
import { NumberInput } from "../ui";

type Overrides = Record<string, unknown>;

/** Initial value for a newly added override: the default when present, else a type-shaped value. */
export function initialOverride(variable: LibreLaneVariable): unknown {
  if (variable.default !== null && variable.default !== undefined) return variable.default;
  const type = variable.type.replace(/^Optional\[(.*)\]$/, "$1");
  if (type === "bool") return false;
  if (type === "int" || type === "Decimal") return 0;
  if (type.startsWith("Literal[")) return type.match(/'([^']*)'/)?.[1] ?? "";
  if (type.startsWith("List[") || type.startsWith("Tuple[")) return [];
  if (type.startsWith("Dict[")) return {};
  return "";
}

export function editorKind(type: string): "bool" | "number" | "integer" | "literal" | "text" | "path" | "json" {
  const base = type.replace(/^Optional\[(.*)\]$/, "$1");
  if (base === "bool") return "bool";
  if (base === "int") return "integer";
  if (base === "Decimal") return "number";
  if (base.startsWith("Literal[")) return "literal";
  if (base === "str") return "text";
  if (/(^|\.)Path$/.test(base)) return "path";
  return "json";
}

function ValueEditor({ variable, value, change, onProblem }: { variable: LibreLaneVariable; value: unknown; change: (value: unknown) => void; onProblem?: (name: string, problem: string | null) => void }) {
  const kind = editorKind(variable.type);
  const [text, setText] = useState(() => kind === "json" ? JSON.stringify(value) : String(value ?? ""));
  const [invalid, setInvalid] = useState(false);
  if (kind === "bool") return <input type="checkbox" aria-label={`${variable.name} value`} checked={Boolean(value)} onChange={(event) => change(event.target.checked)} />;
  if (kind === "literal") return <select aria-label={`${variable.name} value`} value={String(value)} onChange={(event) => change(event.target.value)}>{[...variable.type.matchAll(/'([^']*)'/g)].map((m) => <option key={m[1]}>{m[1]}</option>)}</select>;
  if (kind === "number" || kind === "integer") return <NumberInput label={`${variable.name} value`} whole={kind === "integer"} optional value={value as number | null} onValue={change} onProblem={(_id, _label, problem) => onProblem?.(variable.name, problem)} />;
  if (kind === "json") return <span className="json-override"><input aria-label={`${variable.name} value`} value={text} placeholder="JSON, e.g. [1, 2] or null" onChange={(event) => {
    setText(event.target.value);
    try { change(JSON.parse(event.target.value)); setInvalid(false); } catch { setInvalid(true); }
  }} />{invalid && <small role="alert">Invalid JSON</small>}</span>;
  return <input aria-label={`${variable.name} value`} value={String(value ?? "")} placeholder={kind === "path" ? "project-relative/path" : ""} onChange={(event) => change(event.target.value)} />;
}

export function LibreLaneVariables({ descriptorPath, value, change, onProblem }: {
  descriptorPath: string; value: Overrides | undefined; change: (value: Overrides | undefined) => void;
  /** A value that cannot be read, by the name of its variable; null when it is right again or its row is gone. */ onProblem?: (name: string, problem: string | null) => void;
}) {
  const overrides = value ?? {};
  const [catalogue, setCatalogue] = useState<LibreLaneCatalogue | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [picking, setPicking] = useState(false);
  const [picks, setPicks] = useState(0);  // a new list from the picker gives the row's text box a fresh start
  const [validation, setValidation] = useState<{ valid: boolean; error: string | null } | null>(null);
  const variables = useMemo(() => catalogue?.flows.Classic?.variables ?? [], [catalogue]);
  const byName = useMemo(() => new Map(variables.map((variable) => [variable.name, variable])), [variables]);

  const load = async (refresh = false) => {
    setLoading(true); setLoadError(null);
    try { setCatalogue(await api.librelaneCatalogue(descriptorPath, refresh)); }
    catch (reason) { setLoadError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, [descriptorPath]);

  const key = JSON.stringify(overrides);
  useEffect(() => {
    if (!Object.keys(overrides).length) { setValidation(null); return; }
    const timer = window.setTimeout(() => {
      void api.validateOverrides(descriptorPath, overrides).then(setValidation).catch((reason) => setValidation({ valid: false, error: String(reason) }));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [key, descriptorPath]);

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    return variables.filter((variable) => `${variable.name} ${variable.description} ${variable.steps.join(" ")}`.toLowerCase().includes(needle)).slice(0, 40);
  }, [query, variables]);

  const set = (name: string, next: unknown) => change({ ...overrides, [name]: next });
  const remove = (name: string) => { const next = { ...overrides }; delete next[name]; change(Object.keys(next).length ? next : undefined); };

  return <div className="librelane-variables">
    <p>All variables the installed LibreLane accepts{catalogue ? ` (${catalogue.reportedVersion ?? catalogue.version}: ${variables.length} for the Classic flow, ${variables.filter((v) => v.editable && !v.ownedBy).length} editable here)` : ""}. Values are type-checked against that installation before every build. Variables NanoMuck generates are owned by their own settings.</p>
    {loadError && <p role="alert" className="runtime-error">{loadError}</p>}
    <div className="librelane-actions"><button disabled={loading} onClick={() => void load(true)}>{loading ? "Reading LibreLane…" : catalogue ? "Refresh catalogue" : "Load catalogue"}</button>
      <button onClick={() => setPicking(true)}>Leave out cells…</button> <HelpMark id="cells.open" /></div>
    {Object.keys(overrides).length > 0 && <table className="experiment-table compact librelane-overrides"><thead><tr><th>Variable</th><th>Value</th><th>Type · units · default</th><th /></tr></thead><tbody>
      {Object.entries(overrides).map(([name, current]) => {
        const variable = byName.get(name);
        return <tr key={name}>
          <td><code>{name}</code>{variable?.description && <> <HelpMark name={name} text={clampWords(variable.description, 38).line} /></>}{variable?.pdk && <small>PDK-provided default</small>}</td>
          <td>{variable ? <ValueEditor key={`${name}-${picks}`} variable={variable} value={current} change={(next) => set(name, next)} onProblem={onProblem} /> : <code>{JSON.stringify(current)}</code>}{name === CELLS && <button onClick={() => setPicking(true)}>Choose from a list…</button>}</td>
          <td><small>{variable ? `${variable.type}${variable.units ? ` · ${variable.units}` : ""} · default ${JSON.stringify(variable.default)}` : "not in the loaded catalogue"}</small></td>
          <td><button onClick={() => remove(name)}>Remove</button></td>
        </tr>;
      })}
    </tbody></table>}
    {validation && <p role={validation.valid ? "status" : "alert"} className={validation.valid ? "override-ok" : "runtime-error"}>{validation.valid ? "Overrides are valid for the installed LibreLane." : validation.error}</p>}
    <label>Add a variable<input aria-label="Search LibreLane variables" placeholder="Search name, description or step (e.g. PDN, antenna, GRT)" value={query} onChange={(event) => setQuery(event.target.value)} disabled={!catalogue} /></label>
    {matches.length > 0 && <ul className="variable-matches">{matches.map((variable) => <li key={variable.name}>
      <div><code>{variable.name}</code> <small>{variable.type}{variable.units ? ` · ${variable.units}` : ""} · default {JSON.stringify(variable.default)}</small></div>
      <small>{variable.description}</small>
      <small className="muted">Used by {variable.steps.slice(0, 4).join(", ")}{variable.steps.length > 4 ? ` +${variable.steps.length - 4}` : ""}</small>
      {variable.ownedBy ? <small className="experiment-note">Owned by {variable.ownedBy}</small>
        : !variable.editable ? <small className="experiment-note">Complex type; edit in a native config file</small>
        : <button disabled={hasOverride(overrides, variable.name)} onClick={() => { set(variable.name, initialOverride(variable)); setQuery(""); }}>{hasOverride(overrides, variable.name) ? "Added" : "Add override"}</button>}
    </li>)}</ul>}
    {picking && <CellPicker descriptorPath={descriptorPath} value={cellList(overrides[CELLS])} onClose={() => setPicking(false)}
      onApply={(next) => { setPicking(false); setPicks(count => count + 1); if (next.length) set(CELLS, next); else remove(CELLS); }} />}
  </div>;
}

const CELLS = "EXTRA_EXCLUDED_CELLS";
const cellList = (value: unknown) => Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

function hasOverride(overrides: Overrides, name: string) { return Object.prototype.hasOwnProperty.call(overrides, name); }
