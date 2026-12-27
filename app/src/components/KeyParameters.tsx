import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client";
import { fieldOf, leadTo } from "../ide/openSettings";
import { useUnsaved, withSaved } from "../ide/unsaved";
import type { LibreLaneVariable } from "../types";
import { editorKind } from "./LibreLaneVariables";
import { NumberInput, ProblemLine, useNumberProblems } from "../ui";
import { Explain } from "./Prose";

/** The LibreLane variables users tune most, grouped by purpose. Only those the installed
 * LibreLane knows are shown; everything else stays in the full variables editor. */
export const PARAMETER_GROUPS: { title: string; help: string; names: string[] }[] = [
  { title: "Floorplan and placement", help: "Lower density gives cells room: easier routing, longer wires.",
    names: ["FP_CORE_UTIL", "FP_ASPECT_RATIO", "PL_TARGET_DENSITY_PCT", "FP_IO_MIN_DISTANCE"] },
  { title: "Timing repair", help: "The repairs for late paths and for slow wires, and how much reserve they aim for. The ones after routing can make the build longer.",
    names: ["PL_RESIZER_SETUP_SLACK_MARGIN", "PL_RESIZER_HOLD_SLACK_MARGIN", "GRT_RESIZER_SETUP_SLACK_MARGIN", "GRT_RESIZER_HOLD_SLACK_MARGIN", "RUN_POST_GRT_DESIGN_REPAIR", "RUN_POST_GRT_RESIZER_TIMING", "DESIGN_REPAIR_MAX_WIRE_LENGTH", "DESIGN_REPAIR_MAX_SLEW_PCT", "DESIGN_REPAIR_MAX_CAP_PCT", "GRT_DESIGN_REPAIR_MAX_SLEW_PCT", "GRT_DESIGN_REPAIR_MAX_CAP_PCT"] },
  { title: "Constraints", help: "Default limits, used when the project SDC sets none.",
    names: ["MAX_FANOUT_CONSTRAINT", "MAX_TRANSITION_CONSTRAINT", "CLOCK_UNCERTAINTY_CONSTRAINT", "IO_DELAY_CONSTRAINT", "OUTPUT_CAP_LOAD"] },
  { title: "Clock tree", help: "How the clock is distributed to the flip-flops.",
    names: ["CTS_CLK_MAX_WIRE_LENGTH", "CTS_SINK_CLUSTERING_SIZE", "CTS_SINK_CLUSTERING_MAX_DIAMETER"] },
  { title: "Routing", help: "Layers and effort of the global and detailed router.",
    names: ["RT_MAX_LAYER", "RT_MIN_LAYER", "GRT_ADJUSTMENT", "DRT_OPT_ITERS"] },
  { title: "Synthesis", help: "How Yosys and ABC map the RTL to cells.",
    names: ["SYNTH_STRATEGY", "SYNTH_ABC_BUFFERING", "SYNTH_SIZING", "SYNTH_HIERARCHY_MODE"] },
];

type Overrides = Record<string, unknown>;

/** The overrides as a text in which the order they were typed in does not count. */
const inOrder = (values: Overrides) => JSON.stringify(Object.entries(values).sort(([a], [b]) => a < b ? -1 : 1));

function display(value: unknown): string { return value === null || value === undefined ? "—" : typeof value === "object" ? JSON.stringify(value) : String(value); }

/** A value for a line of text: "60", "on", "the default (50)". */
function inWords(values: Overrides, name: string, variable: LibreLaneVariable | undefined): string {
  const say = (value: unknown) => typeof value === "boolean" ? value ? "on" : "off" : value === null || value === "" ? "empty" : display(value);
  return name in values ? say(values[name]) : variable && variable.default !== null && variable.default !== undefined ? `the default (${say(variable.default)})` : "the default";
}

/** One changed setting in a line: "FP_CORE_UTIL: 45 instead of 40". A value that is set or let go without becoming another one says what changes then. */
function changeLine(name: string, now: Overrides, was: Overrides, variable: LibreLaneVariable | undefined): string {
  const set = name in now, held = set ? now : was, value = inWords(held, name, variable), usual = variable?.default ?? null;
  if (set !== name in was && usual !== null && JSON.stringify(held[name]) === JSON.stringify(usual))
    return set ? `${name}: ${value}, now set by you. The default is also ${value}.` : `${name}: the default again. It is also ${value}.`;
  return `${name}: ${inWords(now, name, variable)} instead of ${inWords(was, name, variable)}`;
}

/** Grouped key parameters: current value (yours or the default), units and description;
 * edits become project overrides, type-checked against the installed LibreLane. */
export function KeyParameters({ descriptorPath, overrides, disabled, running, focus, onFocused, onSave, onOpenAll }: {
  descriptorPath: string; overrides: Overrides; disabled: boolean; /** A build runs: nothing can be saved until it has ended. */ running?: boolean;
  /** The setting that a finding is about: its group opens and its field gets the cursor. */
  focus?: string | null; onFocused?: () => void;
  /** False: not saved, and the window has said why. */ onSave: (next: Overrides) => Promise<boolean | void>; onOpenAll: () => void;
}) {
  const [variables, setVariables] = useState<Map<string, LibreLaneVariable> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Overrides>(overrides);
  const [saving, setSaving] = useState(false);
  const numbers = useNumberProblems();
  const [resets, setResets] = useState<Record<string, number>>({}); // a wrong text goes with its own "reset", the others stay
  const project = useRef(overrides);
  useEffect(() => { const before = project.current; project.current = overrides; setDraft(typed => withSaved(typed, before, overrides)); }, [JSON.stringify(overrides)]);
  useEffect(() => {
    let alive = true;
    void api.librelaneCatalogue(descriptorPath).then((catalogue) => {
      if (alive) setVariables(new Map((catalogue.flows.Classic?.variables ?? []).map((variable) => [variable.name, variable])));
    }).catch((reason) => { if (alive) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { alive = false; };
  }, [descriptorPath]);
  const groups = useMemo(() => PARAMETER_GROUPS.map((group) => ({ ...group, variables: group.names.map((name) => variables?.get(name)).filter((item): item is LibreLaneVariable => Boolean(item && item.editable && !item.ownedBy)) })).filter((group) => group.variables.length), [variables]);
  const dirty = inOrder(draft) !== inOrder(overrides);
  const apply = async () => { setSaving(true); try { return await onSave(draft); } finally { setSaving(false); } };
  const changed = Object.keys(draft).length;
  const elsewhere = variables ? Object.keys(draft).filter((name) => !groups.some((group) => group.variables.some((variable) => variable.name === name))).length : 0;
  const box = useRef<HTMLElement>(null);
  useUnsaved("ASIC flow settings", dirty || numbers.reason !== null, "flow", { // this form stands in the ASIC flow panel
    changes: Object.keys({ ...overrides, ...draft }).filter(name => JSON.stringify(draft[name]) !== JSON.stringify(overrides[name])).map(name => changeLine(name, draft, overrides, variables?.get(name))),
    mistake: numbers.reason, wait: running ? "A build is running" : null, apply, show: () => leadTo(fieldOf(box.current, numbers.reason)) });
  const [named, setNamed] = useState<{ name: string; here: boolean } | null>(null);
  useEffect(() => {
    if (!focus || !variables) return;
    const field = box.current?.querySelector<HTMLElement>(`[aria-label="${focus}"]`);
    setNamed({ name: focus, here: Boolean(field) });
    // Behind another tab the page is not in the window yet, and a field that is switched off is scrolled to only once: so this waits for the page.
    let frame = 0;
    const show = (frames: number) => {
      if (frames > 0 && !box.current?.isConnected) { frame = window.requestAnimationFrame(() => show(frames - 1)); return; }
      leadTo(field); onFocused?.();
    };
    show(60);
    return () => window.cancelAnimationFrame(frame);
  }, [focus, variables]);

  const set = (name: string, value: unknown) => setDraft((current) => ({ ...current, [name]: value }));
  const reset = (name: string) => {
    setDraft((current) => { const next = { ...current }; delete next[name]; return next; });
    setResets((current) => ({ ...current, [name]: (current[name] ?? 0) + 1 }));
  };

  return <section className="key-parameters" aria-label="Key parameters" ref={box}>
    <div className="flow-section-title"><strong>Key parameters</strong><small>{changed ? `${changed} set by you${elsewhere ? `, ${elsewhere} only in All LibreLane variables` : ""}` : "all at defaults"}</small></div>
    {named && !named.here && <p role="status">The installed LibreLane has no {named.name} to set here. Look in All LibreLane variables.</p>}
    {error && <p className="runtime-error">{error}</p>}
    {!variables && !error && <p className="muted">Reading the installed LibreLane's variables…</p>}
    {groups.map((group) => <details key={group.title} open={group.variables.some((variable) => variable.name in draft)}>
      <summary>{group.title}</summary>
      <p className="muted">{group.help}</p>
      {group.variables.map((variable) => {
        const own = Object.prototype.hasOwnProperty.call(draft, variable.name);
        const value = own ? draft[variable.name] : variable.default;
        const kind = editorKind(variable.type);
        return <div key={variable.name} className={`key-param ${own ? "own" : ""} ${named?.name === variable.name ? "named" : ""}`} title={variable.description}>
          <label><code>{variable.name}</code><small>{variable.description.split(". ")[0]}{variable.units ? ` (${variable.units})` : ""}</small></label>
          <div className="key-param-value">
            {kind === "bool" ? <input type="checkbox" aria-label={variable.name} checked={Boolean(value)} disabled={disabled} onChange={(event) => set(variable.name, event.target.checked)} />
              : kind === "literal" ? <select aria-label={variable.name} value={String(value)} disabled={disabled} onChange={(event) => set(variable.name, event.target.value)}>{[...variable.type.matchAll(/'([^']*)'/g)].map((match) => <option key={match[1]}>{match[1]}</option>)}</select>
              : kind === "number" || kind === "integer" ? <NumberInput label={variable.name} whole={kind === "integer"} optional note={false} value={value as number | null} disabled={disabled} onValue={(next) => set(variable.name, next)} onProblem={numbers.guard.onProblem} resetKey={resets[variable.name] ?? 0} />
              : <input aria-label={variable.name} value={display(value)} disabled={disabled} onChange={(event) => set(variable.name, event.target.value)} />}
            <small>{own ? <>default {display(variable.default)} <button className="link" onClick={() => reset(variable.name)}>reset</button></> : variable.pdk ? "PDK default" : "default"}</small>
          </div>
        </div>;
      })}
    </details>)}
    <ProblemLine text={numbers.reason} />
    <div className="ws-actions">
      <button disabled={disabled || saving || !dirty || numbers.reason !== null} title={numbers.reason ?? undefined} onClick={() => void apply()}>{saving ? "Saving…" : "Apply parameters"}</button>
      <button onClick={onOpenAll}>All LibreLane variables…</button>
    </div>
    <small className="muted">Applying marks existing results Out of date. <Explain label="About overrides" docs="buildSettings">Values are project overrides, type-checked against the installed LibreLane before each build.</Explain></small>
  </section>;
}
