import { Cable, CircleOff, Component, GitCommitHorizontal, Plus, Trash2, Zap } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import "./schematic.css";
import { NumberInput } from "../ui/NumberInput";
import { Help } from "./FieldHelp";

interface Point { x: number; y: number }
interface SchematicComponent extends Point { line: number; symbol: string; rotation: number; flip: number; properties: Record<string, string> }
interface Wire { line: number; a: Point; b: Point; properties: Record<string, string> }
interface ParsedSchematic { components: SchematicComponent[]; wires: Wire[] }

function properties(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const match of text.matchAll(/([A-Za-z_][\w]*)=("[^"]*"|\S+)/g)) result[match[1]] = match[2].replace(/^"|"$/g, "");
  return result;
}

function propertyText(values: Record<string, string>): string {
  return Object.entries(values).map(([key, value]) => `${key}=${/\s/.test(value) ? `"${value}"` : value}`).join(" ");
}

export function parseSchematic(source: string): ParsedSchematic {
  const components: SchematicComponent[] = [], wires: Wire[] = [];
  source.split(/\r?\n/).forEach((text, line) => {
    const component = text.match(/^C \{([^}]+)\}\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(\d+)\s+(\d+)\s+\{(.*)\}$/);
    if (component) components.push({ line, symbol: component[1], x: Number(component[2]), y: Number(component[3]), rotation: Number(component[4]), flip: Number(component[5]), properties: properties(component[6]) });
    const wire = text.match(/^N\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+\{(.*)\}$/);
    if (wire) wires.push({ line, a: { x: Number(wire[1]), y: Number(wire[2]) }, b: { x: Number(wire[3]), y: Number(wire[4]) }, properties: properties(wire[5]) });
  });
  return { components, wires };
}

/** Text (SPICE, Verilog) in the blocks of a file that draws nothing: the grid would look like an empty file. Braces inside a block are written \{ and \}. */
export function onlyText(source: string): boolean {
  const block = /^([vGKVSEF]) \{((?:\\[\s\S]|[^\\}])*)\}/gm;
  // A part, a wire or a line may run over several lines, so the entries are looked for in what is left without the blocks.
  if (/^[CNLBPA] /m.test(source.replace(block, ""))) return false;
  return [...source.matchAll(block)].some(([, kind, text]) => "GVSE".includes(kind) && text.trim() !== "");
}

function replaceLine(source: string, line: number, replacement: string): string {
  const lines = source.split(/\r?\n/); lines[line] = replacement; return lines.join("\n");
}
function componentLine(item: SchematicComponent): string { return `C {${item.symbol}} ${item.x} ${item.y} ${item.rotation} ${item.flip} {${propertyText(item.properties)}}`; }
function wireLine(item: Wire): string { return `N ${item.a.x} ${item.a.y} ${item.b.x} ${item.b.y} {${propertyText(item.properties)}}`; }
const snap = (value: number) => Math.round(value / 10) * 10;
const kind = (symbol: string) => symbol.split(/[\\/]/).at(-1)?.replace(".sym", "") ?? symbol;
const PART_NAMES: Record<string, string> = { res: "Resistor", capa: "Capacitor", vsource: "Voltage source", gnd: "Ground", lab_pin: "Net label" };
const FIELD_NAMES: Record<string, string> = { name: "Name", value: "Value", lab: "Net name" }; // the words of the file stay as they are
/** The value beside a sign; a long one is cut there and stands whole in the panel and under the mouse. */
const short = (value = "") => value.length > 14 ? `${value.slice(0, 13)}…` : value;

function pins(item: SchematicComponent): Point[] {
  const type = kind(item.symbol);
  if (type === "res") return item.rotation % 2 ? [{ x: item.x - 30, y: item.y }, { x: item.x + 30, y: item.y }] : [{ x: item.x, y: item.y - 30 }, { x: item.x, y: item.y + 30 }];
  if (["capa", "vsource"].includes(type)) return [{ x: item.x, y: item.y - 30 }, { x: item.x, y: item.y + 30 }];
  return [{ x: item.x, y: item.y }];
}

export function SchematicCanvas({ source, onChange, onOpenSource }: { source: string; onChange: (source: string) => void; onOpenSource: () => void }) {
  const parsed = useMemo(() => parseSchematic(source), [source]);
  const [selected, setSelected] = useState<number | null>(null);
  const [wireStart, setWireStart] = useState<Point | null>(null);
  const [wireMode, setWireMode] = useState(false);
  const [drag, setDrag] = useState<{ line: number; origin: Point; pointer: Point } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null), panelRef = useRef<HTMLElement>(null);
  const textOnly = useMemo(() => onlyText(source), [source]);
  const chosen = parsed.components.find((item) => item.line === selected);

  const canvasPoint = (clientX: number, clientY: number): Point => {
    const svg = svgRef.current; if (!svg) return { x: 0, y: 0 };
    const point = svg.createSVGPoint(); point.x = clientX; point.y = clientY;
    const local = point.matrixTransform(svg.getScreenCTM()?.inverse());
    return { x: snap(local.x), y: snap(local.y) };
  };

  const updateComponent = (item: SchematicComponent) => onChange(replaceLine(source, item.line, componentLine(item)));
  const moveComponent = (item: SchematicComponent, next: Point) => {
    const dx = next.x - item.x, dy = next.y - item.y;
    if (!dx && !dy) return;
    const oldPins = pins(item); const lines = source.split(/\r?\n/);
    lines[item.line] = componentLine({ ...item, ...next });
    for (const wire of parsed.wires) {
      const attached = (point: Point) => oldPins.some((pin) => pin.x === point.x && pin.y === point.y);
      const a = attached(wire.a) ? { x: wire.a.x + dx, y: wire.a.y + dy } : wire.a;
      const b = attached(wire.b) ? { x: wire.b.x + dx, y: wire.b.y + dy } : wire.b;
      if (a !== wire.a || b !== wire.b) lines[wire.line] = wireLine({ ...wire, a, b });
    }
    onChange(lines.join("\n"));
  };
  // A press on the sheet chooses a part before the browser takes the focus away from a field, so what stands there is taken over first.
  const finishField = () => { const field = document.activeElement; if (field instanceof HTMLInputElement && panelRef.current?.contains(field)) flushSync(() => field.blur()); };
  const updateProperty = (name: string, value: string) => chosen && updateComponent({ ...chosen, properties: { ...chosen.properties, [name]: value } });
  const removeSelected = () => {
    if (selected === null) return;
    const lines = source.split(/\r?\n/); lines.splice(selected, 1); onChange(lines.join("\n")); setSelected(null);
  };
  const addComponent = (type: "res" | "capa" | "vsource" | "gnd" | "lab_pin") => {
    const counts = parsed.components.filter((item) => kind(item.symbol) === type).length + 1;
    const defaults: Record<string, Record<string, string>> = {
      res: { name: `R${counts}`, value: "1k", m: "1" }, capa: { name: `C${counts}`, value: "1u", m: "1" },
      vsource: { name: `V${counts}`, value: "1" }, gnd: { name: `gnd${counts}`, lab: "GND" },
      lab_pin: { name: `p${counts}`, lab: `net${counts}`, sig_type: "std_logic" },
    };
    const rotation = type === "res" ? 1 : 0;
    onChange(`${source.trimEnd()}\n${componentLine({ line: 0, symbol: `${type}.sym`, x: 300 + counts * 20, y: 100 + counts * 20, rotation, flip: 0, properties: defaults[type] })}\n`);
  };
  const addWire = (point: Point) => {
    if (!wireStart) { setWireStart(point); return; }
    if (point.x !== wireStart.x || point.y !== wireStart.y) onChange(`${source.trimEnd()}\n${wireLine({ line: 0, a: wireStart, b: point, properties: {} })}\n`);
    setWireStart(null);
  };

  return <div className="schematic-editor">
    <div className="schematic-palette">
      <span>ADD</span><button title="Resistor" onClick={() => addComponent("res")}><GitCommitHorizontal /><small>R</small></button>
      <button title="Capacitor" onClick={() => addComponent("capa")}><Component /><small>C</small></button>
      <button title="Voltage source" onClick={() => addComponent("vsource")}><Zap /><small>V</small></button>
      <button title="Ground" onClick={() => addComponent("gnd")}><CircleOff /><small>GND</small></button>
      <button title="Net label" onClick={() => addComponent("lab_pin")}><Plus /><small>Label</small></button>
      <button className={wireMode ? "active" : ""} title="Wire" onClick={() => { setWireMode((value) => !value); setWireStart(null); }}><Cable /><small>Wire</small></button>
      <span className="palette-spacer" /><button title="Delete selected" disabled={selected === null} onClick={removeSelected}><Trash2 /><small>Delete</small></button>
    </div>
    {textOnly && <div className="schematic-text-only" role="status"><span>This schematic has no parts and no wires. The file has only text.</span><button type="button" onClick={onOpenSource}>Open the source</button></div>}
    <div className="schematic-edit-area">
      <svg ref={svgRef} viewBox="0 -220 760 560" className={`schematic-edit-canvas ${wireMode ? "wiring" : ""}`} onClick={(event) => { if (wireMode) addWire(canvasPoint(event.clientX, event.clientY)); else setSelected(null); }} onPointerDownCapture={finishField} onPointerMove={(event) => {
        if (!drag) return; const point = canvasPoint(event.clientX, event.clientY); const item = parsed.components.find((entry) => entry.line === drag.line); if (!item) return;
        const dx = point.x - drag.pointer.x, dy = point.y - drag.pointer.y;
        moveComponent(item, { x: drag.origin.x + dx, y: drag.origin.y + dy });
      }} onPointerUp={() => setDrag(null)}>
        <defs><pattern id="grid" width="10" height="10" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="0.7" fill="#344151" /></pattern></defs>
        <rect x="0" y="-220" width="760" height="560" fill="#090e15" /><rect x="0" y="-220" width="760" height="560" fill="url(#grid)" />
        {parsed.wires.map((wire) => <line key={wire.line} x1={wire.a.x} y1={wire.a.y} x2={wire.b.x} y2={wire.b.y} className="schematic-wire" />)}
        {wireStart && <circle cx={wireStart.x} cy={wireStart.y} r="5" className="wire-start" />}
        {parsed.components.map((item) => {
          const type = kind(item.symbol), active = selected === item.line, value = short(item.properties.value);
          return <g key={item.line} transform={`translate(${item.x} ${item.y})`} className={`schematic-part ${active ? "selected" : ""}`} onClick={(event) => { event.stopPropagation(); if (wireMode) { const point = canvasPoint(event.clientX, event.clientY); const nearest = pins(item).sort((a, b) => Math.hypot(a.x - point.x, a.y - point.y) - Math.hypot(b.x - point.x, b.y - point.y))[0]; addWire(nearest); } else setSelected(item.line); }} onPointerDown={(event) => { if (wireMode) return; event.stopPropagation(); (event.currentTarget as SVGGElement).setPointerCapture(event.pointerId); setSelected(item.line); setDrag({ line: item.line, origin: { x: item.x, y: item.y }, pointer: canvasPoint(event.clientX, event.clientY) }); }}>
            {value !== (item.properties.value ?? "") && <title>{item.properties.name} {item.properties.value}</title>}
            {type === "res" && <><path d={item.rotation % 2 ? "M-30 0 L-22 0 L-17 -9 L-8 9 L1 -9 L10 9 L18 -9 L23 0 L30 0" : "M0 -30 L0 -22 L-9 -17 L9 -8 L-9 1 L9 10 L-9 18 L0 23 L0 30"} /><text x="0" y="-16">{item.properties.name} {value}</text></>}
            {type === "capa" && <><path d="M0 -30 L0 -7 M-16 -7 L16 -7 M-16 7 L16 7 M0 7 L0 30" /><text className="schematic-beside" x="22" y="4">{item.properties.name} {value}</text></>}
            {type === "vsource" && <><circle r="20" /><path d="M0 -30 L0 -20 M0 20 L0 30 M-6 -7 L6 -7 M0 -13 L0 -1" /><text className="schematic-beside" x="28" y="4">{item.properties.name} {value}</text></>}
            {type === "gnd" && <><path d="M0 0 L0 8 M-14 8 L14 8 M-9 13 L9 13 M-4 18 L4 18" /><text className="schematic-beside" x="18" y="15">GND</text></>}
            {type === "lab_pin" && <><circle r="3" /><text x="8" y="-7">{item.properties.lab}</text></>}
            {!(["res", "capa", "vsource", "gnd", "lab_pin"].includes(type)) && <><rect x="-22" y="-16" width="44" height="32" /><text x="0" y="4">{item.properties.name ?? type}</text></>}
            {pins(item).map((pin, index) => <circle key={index} cx={pin.x - item.x} cy={pin.y - item.y} r="2.5" className="schematic-pin" />)}
          </g>;
        })}
      </svg>
      {chosen && <aside key={chosen.line} ref={panelRef} className="schematic-properties"><header><strong>{PART_NAMES[kind(chosen.symbol)] ?? kind(chosen.symbol)}</strong><button title="Delete selected" onClick={removeSelected}><Trash2 size={13} /></button></header>
        {Object.entries(chosen.properties).filter(([name]) => ["name", "value", "lab"].includes(name)).map(([name, value]) => <Help key={name} id={`draw.${name}`} name={FIELD_NAMES[name]}><label>{FIELD_NAMES[name]}<input value={value} onChange={(event) => updateProperty(name, event.target.value)} /></label></Help>)}
        <Help id="draw.place"><div className="schematic-place">{(["x", "y"] as const).map((axis) => <label key={axis}>{axis.toUpperCase()}
          <NumberInput label={axis.toUpperCase()} when="leave" value={chosen[axis]} onValue={(place) => moveComponent(chosen, { x: chosen.x, y: chosen.y, [axis]: snap(place) })} /></label>)}</div></Help>
        <small>Changes become part of the Xschem file. Save before running SPICE.</small>
      </aside>}
    </div>
  </div>;
}
