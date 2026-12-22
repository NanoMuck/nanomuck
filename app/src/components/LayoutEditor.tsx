import { monacoTheme } from "../ide/theme";
import { SourceEditor } from "../editor/SourceEditor";
import { BoxSelect, Code2, Eye, EyeOff, MousePointer2, Plus, Trash2 } from "lucide-react";
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { minimapOptions } from "../editor/minimap";
import { aboutLayout, addRectangle, ordered, parseMagic, rectLine, withLines, type Box, type LayoutPart, type LayoutRect } from "../ide/magicFile";
import { useTextHistory } from "../ide/textHistory";
import { ignoresKey } from "../wave/state/keymap";
import { UndoButtons } from "./UndoButtons";
import "./layout-editor.css";

export { parseMagic };

const layerColors: Record<string, string> = {
  nwell: "#5ca85c88", pwell: "#7e6ec688", scnmos: "#e25d5dcc", scpmoshvt: "#e99150cc",
  ndiff: "#5dbf79bb", pdiff: "#d8c655bb", ndiffc: "#48ddb8dd", pdiffc: "#f2df6fdd",
  poly: "#ef6262cc", polycont: "#ff9f67dd", locali: "#63c8e8bb", viali: "#efefefcc",
  // the names that the process kits of SKY130, GF180MCU and IHP use in Magic
  polysilicon: "#ef6262cc", polycontact: "#ff9f67dd", xpolycontact: "#ff9f67dd", ppolyres: "#c9688fcc", xpolyres: "#c9688fcc",
  nmos: "#e25d5dcc", pmos: "#e99150cc", psubdiff: "#a7a04dbb", nsubdiff: "#4e9c8abb", psubdiffcont: "#d9d06add", nsubdiffcont: "#6fd0bbdd",
  via1: "#efefefcc", via2: "#cfd8dccc",
  metal1: "#6f84ffbb", metal2: "#d16fffbb", metal3: "#68d9d0bb", metal4: "#e8b04abb", metal5: "#8fd45cbb", via3: "#dfe6c8cc", via4: "#f0dcc0cc", checkpaint: "#8882",
  // the 5 V and 6 V devices of GF180MCU, its capacitor and its resistors
  hvnmos: "#e25d5dcc", hvpmos: "#e99150cc", mvndiff: "#5dbf79bb", mvpdiff: "#d8c655bb", mvndiffc: "#48ddb8dd", mvpdiffc: "#f2df6fdd",
  mvpsubdiff: "#a7a04dbb", mvnsubdiff: "#4e9c8abb", mvpsubdiffcont: "#d9d06add", mvnsubdiffcont: "#6fd0bbdd", nhighres: "#c9688fcc", mvnhighres: "#c9688fcc", ndiode: "#5dbf79bb", ndiodec: "#48ddb8dd", mimcap: "#c48be8bb", mimcapcontact: "#ead6f7cc",
};
const editableLayers = ["nwell", "pwell", "ndiff", "pdiff", "poly", "locali", "metal1", "metal2"];
/** The parts in the list of what is hidden; no layer has a space at the front. */
const PARTS = " parts";
const snap = (value: number) => Math.round(value / 2) * 2;

const FIELDS = ["x1", "y1", "x2", "y2"] as const;
/** Room around the drawing, and the room that a small or an empty one gets. */
const PAGE: Box = { x1: -50, y1: -80, x2: 350, y2: 620 };
/** A length in micrometres, without the rest of the calculation. */
const micro = (units: number, unit: number) => String(Number((units * unit).toFixed(4)));

/** The outline of a part with its name, as large as it fits, along the longer side. */
function PartOutline({ part, x, y }: { part: LayoutPart; x: (value: number) => number; y: (value: number) => number }) {
  const width = part.x2 - part.x1, height = part.y2 - part.y1, name = `${part.name.replace(/^.*__/, "")}${part.count > 1 ? ` (${part.count} times)` : ""}`;
  const along = Math.max(width, height), size = Math.min(along / (name.length * 0.62 + 1), Math.min(width, height) * 0.5);
  return <g className="layout-part" stroke="#e6edf3" fill="#e6edf3"><title>{`${part.name} (${part.cell})`}</title><rect x={x(part.x1)} y={y(part.y2)} width={width} height={height} />
    <text fontSize={size} transform={`translate(${x((part.x1 + part.x2) / 2)} ${y((part.y1 + part.y2) / 2)})${height > width ? " rotate(-90)" : ""}`} dy=".35em">{name}</text></g>;
}

/** The four numbers of a shape. What a person types stays as typed until they leave the numbers: a half-typed number is never changed, and
 *  a corner may pass the opposite one on its way. Behind a text that is no whole number the shape has the place from before the typing
 *  began. The file always gets whole numbers with the lower left corner first. */
function Corners({ rect, onChange, onLeave }: { rect: LayoutRect; onChange: (rect: LayoutRect) => void; onLeave: () => void }) {
  type Texts = Record<(typeof FIELDS)[number], string>;
  const [typed, setTyped] = useState<{ texts: Texts; field: (typeof FIELDS)[number]; before: Texts } | null>(null);
  const shown = typed?.texts ?? { x1: String(rect.x1), y1: String(rect.y1), x2: String(rect.x2), y2: String(rect.y2) };
  const whole = (text: string) => /^-?\d+$/.test(text);
  const good = (entry: NonNullable<typeof typed>) => whole(entry.texts[entry.field]) ? entry.texts : entry.before;
  const write = (texts: Texts, finish: (value: number) => number) => {
    if (!FIELDS.every((field) => whole(texts[field]))) return;
    const next = ordered({ ...rect, x1: finish(Number(texts.x1)), y1: finish(Number(texts.y1)), x2: finish(Number(texts.x2)), y2: finish(Number(texts.y2)) });
    if (FIELDS.some((field) => next[field] !== rect[field])) onChange(next);
  };
  return <div onBlur={(event) => {
    if (event.currentTarget.contains(event.relatedTarget)) { if (typed) setTyped({ ...typed, texts: good(typed) }); return; }
    if (typed) write(good(typed), snap);
    setTyped(null); onLeave();
  }}>
    {FIELDS.map((field) => <label key={field}>{field}<input inputMode="numeric" autoComplete="off" value={shown[field]} onChange={(event) => {
      const next = { texts: { ...shown, [field]: event.target.value }, field, before: typed?.field === field ? typed.before : shown };
      setTyped(next); write(good(next), (value) => value);
    }} /></label>)}
  </div>;
}

export function LayoutEditor({ path, source, onChange }: { path: string; source: string; onChange: (value: string) => void }) {
  const layout = useMemo(() => parseMagic(source), [source]);
  const [mode, setMode] = useState<"layout" | "source">("layout");
  const [tool, setTool] = useState<"select" | "draw">("select");
  const [paintLayer, setPaintLayer] = useState("metal1");
  const [hidden, setHidden] = useState(new Set<string>());
  const [selected, setSelected] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ line: number; start: { x: number; y: number }; original: LayoutRect } | null>(null);
  const [drawing, setDrawing] = useState<{ start: { x: number; y: number }; end: { x: number; y: number } } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const visible = layout.rectangles.filter((rect) => !hidden.has(rect.layer));
  const { x1: minX, y1: minY, x2: maxX, y2: maxY } = useMemo(() => [...layout.rectangles, ...layout.parts].reduce((all: Box, box: Box) =>
    ({ x1: Math.min(all.x1, box.x1), y1: Math.min(all.y1, box.y1), x2: Math.max(all.x2, box.x2), y2: Math.max(all.y2, box.y2) }), PAGE), [layout]);
  const padding = 50, width = maxX - minX + padding * 2, height = maxY - minY + padding * 2;
  const x = (value: number) => value - minX + padding; const y = (value: number) => maxY - value + padding;
  const point = (clientX: number, clientY: number) => { const svg = svgRef.current; if (!svg) return { x: 0, y: 0 }; const p = svg.createSVGPoint(); p.x = clientX; p.y = clientY; const local = p.matrixTransform(svg.getScreenCTM()?.inverse()); return { x: snap(local.x + minX - padding), y: snap(maxY - local.y + padding) }; };
  const about = useMemo(() => aboutLayout(layout), [layout]), unit = layout.micrometres;
  const toggle = (name: string) => setHidden((current) => { const next = new Set(current); if (next.has(name)) next.delete(name); else next.add(name); return next; });
  const chosen = layout.rectangles.find((rect) => rect.line === selected);
  const history = useTextHistory({ id: path, text: source, onChange, front: mode === "layout", onJump: () => { setSelected(null); setDrag(null); setDrawing(null); } });

  /** The keys of the drawing work while it has the focus. What stands in a field is taken over first, because the field loses the focus. */
  const takeFocus = () => flushSync(() => svgRef.current?.focus({ preventScroll: true }));
  const updateRect = (rect: LayoutRect, step: string) => {
    const next = rectLine(rect);
    history.change(withLines(history.latest(), (lines) => {
      if (lines[rect.line].trim().replace(/\s+/g, " ") !== next) lines[rect.line] = next; // a press without a move changes nothing in the file
    }), `${step}:${rect.line}`);
  };
  const remove = () => { if (!chosen) return; takeFocus(); history.change(withLines(history.latest(), (lines) => { lines.splice(chosen.line, 1); })); setSelected(null); setDrag(null); };
  const onKeyDown = (event: KeyboardEvent) => {
    if (chosen && (event.key === "Delete" || event.key === "Backspace") && !ignoresKey(event.nativeEvent)) { event.preventDefault(); event.stopPropagation(); remove(); }
    else history.onKeyDown(event);
  };
  const addRect = (rect: Omit<LayoutRect, "line">) => {
    let place = 0;
    history.change(withLines(history.latest(), (lines) => { place = addRectangle(lines, rect.layer, rect); })); setSelected(place);
  };

  if (mode === "source") return <div className="layout-editor"><div className="output-toolbar"><strong>Magic source</strong><button onClick={() => setMode("layout")}><BoxSelect size={13} /> Layout</button></div><div className="output-text"><SourceEditor path={path} value={source} language="plaintext" theme={monacoTheme()} onChange={onChange} options={{ automaticLayout: true, minimap: minimapOptions(true), fontSize: 12 }} /></div></div>;
  return <div className="layout-editor" onKeyDown={onKeyDown}>
    <div className="layout-tools"><button className={tool === "select" ? "active" : ""} onClick={() => setTool("select")}><MousePointer2 />Select</button><button className={tool === "draw" ? "active" : ""} onClick={() => setTool("draw")}><Plus />Rectangle</button><select aria-label="Layer of a new rectangle" value={paintLayer} onChange={(event) => setPaintLayer(event.target.value)}>{editableLayers.map((layer) => <option key={layer}>{layer}</option>)}</select><button disabled={!chosen} onClick={remove}><Trash2 />Delete</button><UndoButtons history={history} /><span /><button onClick={() => setMode("source")}><Code2 />Source</button></div>
    {about && <p className="layout-about" role="status">{about}</p>}
    <div className="layout-body"><aside className="layer-panel">{layout.parts.length > 0 && <button aria-pressed={!hidden.has(PARTS)} onClick={() => toggle(PARTS)}><i className="layout-part-sign" />{hidden.has(PARTS) ? <EyeOff /> : <Eye />}<span>Parts inside</span><small>{layout.parts.reduce((sum, part) => sum + part.count, 0)}</small></button>}<strong>LAYERS</strong>{layout.layers.map((layer) => <button key={layer} aria-pressed={!hidden.has(layer)} onClick={() => toggle(layer)}><i style={{ background: layerColors[layer] ?? "#aeb8c6aa" }} />{hidden.has(layer) ? <EyeOff /> : <Eye />}<span>{layer}</span><small>{layout.rectangles.filter((rect) => rect.layer === layer).length}</small></button>)}</aside>
      <div className="layout-canvas-wrap"><svg ref={svgRef} viewBox={`0 0 ${width} ${height}`} className={`layout-edit-canvas ${tool}`} tabIndex={0} role="group" aria-label="Drawing of the layout" onPointerDownCapture={takeFocus} onPointerDown={(event) => { if (tool !== "draw") return; event.currentTarget.setPointerCapture(event.pointerId); const start = point(event.clientX, event.clientY); setDrawing({ start, end: start }); }} onPointerMove={(event) => { if (drawing) setDrawing({ ...drawing, end: point(event.clientX, event.clientY) }); if (drag) { const current = point(event.clientX, event.clientY); const dx = current.x - drag.start.x, dy = current.y - drag.start.y; updateRect({ ...drag.original, x1: drag.original.x1 + dx, x2: drag.original.x2 + dx, y1: drag.original.y1 + dy, y2: drag.original.y2 + dy }, "drag"); } }} onPointerUp={(event) => { if (drawing) { const { start } = drawing, end = point(event.clientX, event.clientY); if (start.x !== end.x && start.y !== end.y) addRect({ layer: paintLayer, x1: Math.min(start.x, end.x), y1: Math.min(start.y, end.y), x2: Math.max(start.x, end.x), y2: Math.max(start.y, end.y) }); } setDrawing(null); setDrag(null); history.endStep(); }} onPointerCancel={() => { setDrawing(null); setDrag(null); history.endStep(); }} onClick={(event) => { if (tool === "select" && event.target === event.currentTarget) setSelected(null); }}>
        <rect width={width} height={height} fill="#070b10" onClick={() => { if (tool === "select") setSelected(null); }} />
        {visible.map((rect) => <rect key={rect.line} x={x(rect.x1)} y={y(rect.y2)} width={rect.x2 - rect.x1} height={rect.y2 - rect.y1} fill={layerColors[rect.layer] ?? "#aeb8c666"} stroke={selected === rect.line ? "#fff" : "#161d27"} strokeWidth={selected === rect.line ? 2 : .5} onClick={(event) => { event.stopPropagation(); setSelected(rect.line); }} onPointerDown={(event) => { if (tool !== "select") return; event.stopPropagation(); (event.currentTarget as SVGRectElement).setPointerCapture(event.pointerId); setSelected(rect.line); setDrag({ line: rect.line, start: point(event.clientX, event.clientY), original: rect }); }} />)}
        {!hidden.has(PARTS) && layout.parts.map((part) => <PartOutline key={part.line} part={part} x={x} y={y} />)}
        {drawing && <rect x={x(Math.min(drawing.start.x, drawing.end.x))} y={y(Math.max(drawing.start.y, drawing.end.y))} width={Math.abs(drawing.end.x - drawing.start.x)} height={Math.abs(drawing.end.y - drawing.start.y)} fill={layerColors[paintLayer]} stroke="#fff" strokeDasharray="4 3" />}
      </svg></div>
      <aside className="layout-properties" aria-label="The chosen shape">{!chosen ? <small>Click a shape to see its numbers.</small> : <><header><i style={{ background: layerColors[chosen.layer] }} /><strong>{chosen.layer}</strong><button aria-label="Delete the chosen shape" title="Delete the chosen shape" onClick={remove}><Trash2 size={13} /></button></header><Corners key={chosen.line} rect={chosen} onChange={(rect) => updateRect(rect, "numbers")} onLeave={history.endStep} />{unit !== null && <p className="layout-size">{micro(chosen.x2 - chosen.x1, unit)} × {micro(chosen.y2 - chosen.y1, unit)} µm</p>}<small>{unit !== null ? `The numbers are in Magic units of ${micro(1, unit)} µm.` : "The numbers are in Magic units."} Save, then run DRC + Extract + LVS.</small></>}</aside>
    </div>
  </div>;
}
