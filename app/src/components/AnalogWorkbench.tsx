import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { formatEngineering, parseSpiceNumber, spiceProblem, spiceText } from "../ide/engineering";
import { signalDefaults } from "../ide/signalHandoff";
import { simulatedCircuit } from "../ide/simulatedCircuit";
import { useUnsaved } from "../ide/unsaved";
import type { AnalogAnalysis, AnalogCorner, ProcessNode, ProjectInfo } from "../types";
import { NumberInput, useNumberProblems } from "../ui";
import "./workbench.css";
import { Help } from "./FieldHelp";
import { LayoutStart } from "./LayoutStart";

type Field = "start" | "stop" | "step";
/** Outside it the models of a process say nothing any more, and 300 is most often meant in kelvin. The project file has the same limits. */
const COLDEST = -100, WARMEST = 250;

/** The unit of each numeric field for this analysis (a DC sweep of a current source is in A). */
function unitOf(analysis: AnalogAnalysis, field: Field): string {
  if (analysis.type === "transient") return "s";
  if (analysis.type === "ac") return "Hz";
  return /^i/i.test(analysis.source ?? "") ? "A" : "V";
}

/** What is wrong with the settings, as one sentence; "" when they can be saved. Values are checked
 * the way ngspice reads them, so a run does not fail later on a typo. */
export function analysisProblem(analysis: AnalogAnalysis, signals: string[]): string {
  if (!signals.length) return "Choose at least one signal to plot.";
  if (!analysis.stop.trim()) return "Enter an analysis stop value.";
  if (analysis.type !== "transient" && (!analysis.source?.trim() || !analysis.start?.trim())) return "Enter the source name and start value.";
  if (analysis.type === "ac" && (!Number.isInteger(analysis.points) || (analysis.points ?? 0) < 1 || (analysis.points ?? 0) > 1000)) return "AC points per decade must be an integer from 1 to 1000.";
  if (analysis.type !== "ac" && !analysis.step?.trim()) return "Enter an analysis step.";
  const read = (field: Field, label: string) => {
    const text = analysis[field] ?? "";
    const problem = spiceProblem(text);
    if (problem) throw new Error(`${label}: ${problem}`);
    return parseSpiceNumber(text)!;
  };
  try {
    const stop = read("stop", "Stop");
    if (analysis.type === "transient") {
      const step = read("step", "Step");
      if (stop <= 0) return "Stop time must be greater than 0.";
      if (step <= 0) return "Step must be greater than 0.";
      if (step >= stop) return "Step must be smaller than the stop time.";
    } else if (analysis.type === "dc") {
      const start = read("start", "Start"); const step = read("step", "Step");
      if (step <= 0) return "Step must be greater than 0 (ngspice sweeps from start to stop).";
      if (start === stop) return "Start and stop must differ.";
      if (stop < start) return `Stop must be larger than start. Write Start ${analysis.stop.trim()} and Stop ${analysis.start!.trim()}.`;
    } else {
      const start = read("start", "Start");
      if (start <= 0) return "AC start frequency must be greater than 0.";
      if (stop <= start) return "AC stop frequency must be higher than the start frequency.";
    }
  } catch (error) { return (error as Error).message; }
  return "";
}

/** The settings in the form of the project file; a text that is no number stays as it is. */
function inFileForm(analysis: AnalogAnalysis): AnalogAnalysis {
  const saved = { ...analysis };
  for (const field of ["start", "stop", "step"] as const) if (saved[field] !== undefined) saved[field] = spiceText(saved[field]) ?? saved[field];
  return saved;
}

/** Points a transient or DC run will produce, for a size warning (null when not computable). */
function pointCount(analysis: AnalogAnalysis): number | null {
  const stop = parseSpiceNumber(analysis.stop), step = parseSpiceNumber(analysis.step ?? "");
  if (analysis.type === "ac" || stop === null || step === null || step <= 0) return null;
  const start = analysis.type === "dc" ? parseSpiceNumber(analysis.start ?? "") ?? 0 : 0;
  return Math.abs(stop - start) / step;
}

const ANALYSIS_LABEL = { transient: "Transient", dc: "DC sweep", ac: "AC response" } as const;

/** Summary line for the collapsed panel: the saved values in readable units. */
export function analysisSummary(analysis: AnalogAnalysis): string {
  const show = (field: Field) => {
    const value = parseSpiceNumber(analysis[field] ?? "");
    return value === null ? analysis[field] ?? "" : formatEngineering(value, unitOf(analysis, field));
  };
  const range = analysis.type === "transient" ? `0 – ${show("stop")}, step ${show("step")}`
    : analysis.type === "dc" ? `${analysis.source} ${show("start")} – ${show("stop")}, step ${show("step")}`
    : `${analysis.source} ${show("start")} – ${show("stop")}, ${analysis.points ?? 40} points/decade`;
  const { temperature } = analysis;
  return `${ANALYSIS_LABEL[analysis.type]} · ${range}${temperature === undefined ? "" : ` · ${temperature} °C`} · plots ${analysis.signals.join(" ") || "none"}`;
}

/** Opens the panel below, wherever the person is in the design, with the cursor in its first field. */
export function openAnalysisSettings(): void {
  const panel = document.querySelector<HTMLDetailsElement>("details.analog-workbench");
  if (!panel) return;
  panel.open = true;
  panel.scrollIntoView?.({ block: "nearest" });
  panel.querySelector<HTMLElement>("select, input")?.focus();
}

export function AnalogWorkbench({ project, busy, onApply, onNative, onConditions, onLayoutStarted, beforeLayoutStart }: {
  project: ProjectInfo; busy: boolean;
  onApply: (analysis: AnalogAnalysis, corner: AnalogCorner) => void;
  onNative: (tool: "xschem" | "magic", path: string) => void;
  /** Goes to the choices of the test in every corner, temperature and supply. */
  onConditions?: () => void;
  onLayoutStarted?: () => void;
  beforeLayoutStart?: () => Promise<void>;
}) {
  const analog = project.descriptor.analog!, circuit = simulatedCircuit(project.descriptor);
  const [analysis, setAnalysis] = useState(analog.analysis);
  const [corner, setCorner] = useState(analog.corner ?? "tt");
  const [signals, setSignals] = useState(analog.analysis.signals.join(" "));
  const sourceName = useRef(analog.analysis.source ?? "Vin");
  const numbers = useNumberProblems();
  const reset = () => {
    setAnalysis(analog.analysis); setCorner(analog.corner ?? "tt");
    setSignals(analog.analysis.signals.join(" "));
    sourceName.current = analog.analysis.source ?? "Vin";
    numbers.reset();
  };
  // Only when the saved settings are other ones: every save makes a new project object, and that must not take away what is typed.
  useEffect(reset, [project.descriptorPath, JSON.stringify([analog.analysis, analog.corner])]);
  const changeType = (type: AnalogAnalysis["type"]) => {
    const next: AnalogAnalysis = type === "transient"
      ? { type, step: "1u", stop: "10m", signals: analysis.signals }
      : type === "dc" ? { type, source: sourceName.current, start: "0", stop: "1.8", step: "0.01", signals: analysis.signals }
      : { type, source: sourceName.current, start: "1", stop: "1meg", points: 40, signals: analysis.signals };
    if (analysis.temperature !== undefined) next.temperature = analysis.temperature;
    setAnalysis(next);
    // The sweep of a voltage ends at the voltage of the project, when it is known and nobody has changed the new form since.
    if (type === "dc" && unitOf(next, "stop") === "V") void signalDefaults(project.descriptorPath)
      .then(({ highVolts }) => { if (highVolts) setAnalysis(now => now === next ? { ...next, stop: String(highVolts) } : now); }, () => undefined);
  };
  const selectedSignals = signals.trim().split(/\s+/).filter(Boolean);
  const draft = inFileForm({ ...analysis, signals: selectedSignals });
  const validation = numbers.reason ?? analysisProblem(draft, selectedSignals);
  const changed = numbers.reason !== null || JSON.stringify(draft) !== JSON.stringify(inFileForm(analog.analysis)) || corner !== (analog.corner ?? "tt");
  useUnsaved("Analog analysis settings", changed);
  // Only the person closes the form: a value that is for a moment the saved one again, or a save, does not.
  const [open, setOpen] = useState(false);
  useEffect(() => { if (changed) setOpen(true); }, [changed]);
  const points = pointCount(analysis);
  // The kits do not agree what sf and fs mean. The question wakes Linux, so it waits until the panel is open.
  const [kits, setKits] = useState<ProcessNode[]>([]);
  useEffect(() => {
    if (open && analog.pdk && !kits.length) void api.processNodes().then(setKits, () => undefined);
  }, [open, analog.pdk]);
  const fast = kits.find(kit => kit.id === analog.pdk)?.fastTransistor;
  const mixed = (name: "sf" | "fs") => <option value={name}>{fast?.[name] ? `${fast[name] === "n" ? "Fast n / slow p" : "Slow n / fast p"} (${name})` : name}</option>;

  const number = (field: Field, label: string) => {
    const text = analysis[field] ?? "";
    const problem = text.trim() ? spiceProblem(text) : null;
    const unit = unitOf(analysis, field);
    return <Help id={`analog.${field}`}><label className="aw-field">{label}
      <span className="aw-input"><input aria-invalid={problem !== null} value={text}
        onChange={e => setAnalysis({ ...analysis, [field]: e.target.value })} /><span className="aw-unit" aria-hidden="true">{unit}</span></span>
      <small className={problem ? "aw-bad" : "aw-hint"}>{problem ?? (text.trim() ? `= ${formatEngineering(parseSpiceNumber(text)!, unit)}` : "required")}</small>
    </label></Help>;
  };

  return <details className="analog-workbench" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><b>Analysis settings</b> {circuit && <><span>Simulates {circuit}</span><span> · </span></>}<span>{analysisSummary(analog.analysis)}</span>{analog.pdk && <span> · {analog.pdk} {analog.corner ?? "tt"}</span>}
      {changed && <em className="aw-dirty">unsaved changes</em>}</summary>
    <div className="analog-workbench-fields">
      <Help id="analog.type"><label className="aw-field">Analysis<select value={analysis.type} onChange={e => changeType(e.target.value as AnalogAnalysis["type"])}>
        <option value="transient">Transient</option><option value="dc">DC transfer sweep</option><option value="ac">AC frequency response</option></select>
        <small className="aw-hint">{analysis.type === "transient" ? "voltages and currents over time" : analysis.type === "dc" ? "output versus a swept source" : "gain and phase versus frequency"}</small></label></Help>
      {analysis.type !== "transient" && <><Help id="analog.source"><label className="aw-field">Source name<input value={analysis.source ?? ""} onChange={e => { sourceName.current = e.target.value; setAnalysis({ ...analysis, source: e.target.value }); }} />
        <small className="aw-hint">a source in the netlist, e.g. Vin</small></label></Help>{number("start", "Start")}</>}
      {number("stop", "Stop")}
      {analysis.type === "ac" ? <Help id="analog.points"><label className="aw-field">Points / decade<NumberInput label="Points / decade" whole min={1} max={1000} note={false} value={analysis.points ?? 40} onValue={points => setAnalysis({ ...analysis, points })} {...numbers.guard} />
        <small className="aw-hint">1 – 1000</small></label></Help> : number("step", "Step")}
      <Help id="analog.signals" className="aw-field aw-wide"><label className="aw-field aw-wide">Signals (space separated)<input value={signals} onChange={e => setSignals(e.target.value)} placeholder="v(in) v(out) i(Vdd)" />
        <small className="aw-hint">v(node) for a node voltage, i(Vname) for a source current</small></label></Help>
      {analog.pdk && <Help id="analog.corner"><label className="aw-field">PDK corner<select value={corner} onChange={e => setCorner(e.target.value as typeof corner)}><option value="tt">Typical (tt)</option><option value="ss">Slow (ss)</option><option value="ff">Fast (ff)</option>{mixed("sf")}{mixed("fs")}</select>
        <small className="aw-hint">process corner of the device models</small></label></Help>}
      <Help id="analog.temperature"><label className="aw-field">Temperature<span className="aw-input"><NumberInput label="Temperature" optional min={COLDEST} max={WARMEST} note={false} value={analysis.temperature ?? null} onValue={value => setAnalysis({ ...analysis, temperature: value ?? undefined })} {...numbers.guard} /><span className="aw-unit" aria-hidden="true">°C</span></span>
        <small className="aw-hint">{`${COLDEST} to ${WARMEST}; empty: that of the circuit file, or 27`}</small></label></Help>
    </div>
    <div className="aw-actions">
      <button disabled={busy || Boolean(validation) || !changed} title={validation || (!changed ? "No changes to save" : undefined)}
        onClick={() => { if (!validation) onApply(draft, corner); }}>Save analysis settings</button>
      <button disabled={busy || !changed} onClick={reset}>Discard changes</button>
      {onConditions && <button disabled={changed} title={changed ? "Save these settings first." : "Runs this circuit with its limits in every corner, at every temperature and with every supply voltage you choose"} onClick={onConditions}>Test hot, cold, slow, fast…</button>}
      {analog.schematic && <button disabled={busy} onClick={() => onNative("xschem", analog.schematic!)}>Open schematic in Xschem</button>}
      {project.descriptor.layout?.source && <button disabled={busy} onClick={() => onNative("magic", project.descriptor.layout!.source)}>Open layout in Magic</button>}
      {project.descriptor.layout?.source && <LayoutStart project={project} busy={busy} onStarted={onLayoutStarted} beforeStart={beforeLayoutStart} />}
      <span className="aw-status" role="status">{validation ? "" : changed ? `Run SPICE ${onConditions ? "and Test hot, cold, slow, fast use" : "uses"} the saved settings: save first.` : `Saved. Run SPICE uses these settings${circuit ? ` for ${circuit.split("/").at(-1)}` : ""}.`}</span>
      {validation && <p className="aw-bad" role="alert">{validation}</p>}
    </div>
    {!validation && points !== null && points > 1e6 && <p className="aw-warn" role="note">This run produces about {formatEngineering(points)} points; it may be slow and large. A bigger step is usually enough.</p>}
    {project.descriptor.monteCarlo && <p className="aw-hint">Monte Carlo uses these settings too: every sample runs this analysis up to this stop.</p>}
    <p className="aw-hint">{analysis.type === "ac"
      ? "AC linearizes the saved circuit at its DC bias. The selected source is set to AC magnitude 1 in the run deck; magnitude and phase are separate plots. Check the other sources and bias in Xschem before running."
      : "SPICE scale factors: f p n u m k meg g t (m is milli, meg is million); a unit after them is ignored."}</p>
  </details>;
}
