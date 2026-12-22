import { monacoTheme } from "../ide/theme";
import { SourceEditor } from "../editor/SourceEditor";
import { BoxSelect, Code2, Eye, EyeOff, MousePointer2, Plus, Trash2 } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { minimapOptions } from "../editor/minimap";

interface LayoutRect { line: number; layer: string; x1: number; y1: number; x2: number; y2: number }
export interface MagicLayout { rectangles: LayoutRect[]; layers: string[] }

const layerColors: Record<string, string> = {
  nwell: "#5ca85c88", pwell: "#7e6ec688", scnmos: "#e25d5dcc", scpmoshvt: "#e99150cc",
  ndiff: "#5dbf79bb", pdiff: "#d8c655bb", ndiffc: "#48ddb8dd", pdiffc: "#f2df6fdd",
  poly: "#ef6262cc", polycont: "#ff9f67dd", locali: "#63c8e8bb", viali: "#efefefcc",
  // the names that the process kits of SKY130, GF180MCU and IHP use in Magic
  polysilicon: "#ef6262cc", polycontact: "#ff9f67dd", xpolycontact: "#ff9f67dd", ppolyres: "#c9688fcc", xpolyres: "#c9688fcc",
  nmos: "#e25d5dcc", pmos: "#e99150cc", psubdiff: "#a7a04dbb", nsubdiff: "#4e9c8abb", psubdiffcont: "#d9d06add", nsubdiffcont: "#6fd0bbdd",
  via1: "#efefefcc", via2: "#cfd8dccc",
  metal1: "#6f84ffbb", metal2: "#d16fffbb", metal3: "#68d9d0bb", checkpaint: "#8882",
};
const editableLayers = ["nwell", "pwell", "ndiff", "pdiff", "poly", "locali", "metal1", "metal2"];
const snap = (value: number) => Math.round(value / 2) * 2;

export function parseMagic(source: string): MagicLayout {
  const rectangles: LayoutRect[] = [], layers: string[] = []; let layer = "";
  source.split(/\r?\n/).forEach((text, line) => {
    const section = text.match(/^<<\s+(.+?)\s+>>$/);
    if (section) { layer = section[1]; if (!layers.includes(layer) && !["labels", "properties", "end"].includes(layer)) layers.push(layer); return; }
    const rect = text.match(/^rect\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)$/);
    if (rect && layer) rectangles.push({ line, layer, x1: Number(rect[1]), y1: Number(rect[2]), x2: Number(rect[3]), y2: Number(rect[4]) });
  });
  return { rectangles, layers };
}

function replaceLine(source: string, line: number, value: string): string { const lines = source.split(/\r?\n/); lines[line] = value; return lines.join("\n"); }
const rectLine = (rect: LayoutRect) => `rect ${rect.x1} ${rect.y1} ${rect.x2} ${rect.y2}`;
const FIELDS = ["x1", "y1", "x2", "y2"] as const;
/** The same shape with its lower left corner first, as Magic writes it. */
const ordered = (rect: LayoutRect): LayoutRect => ({ ...rect, x1: Math.min(rect.x1, rect.x2), y1: Math.min(rect.y1, rect.y2), x2: Math.max(rect.x1, rect.x2), y2: Math.max(rect.y1, rect.y2) });

/** The four numbers of a shape. What a person types stays as typed until they leave the numbers: a half-typed number is never changed, and
 *  a corner may pass the opposite one on its way. Behind a text that is no whole number the shape has the place from before the typing
 *  began. The file always gets whole numbers with the lower left corner first. */
function Corners({ rect, onChange }: { rect: LayoutRect; onChange: (rect: LayoutRect) => void }) {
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
    setTyped(null);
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
  const minX = Math.min(...layout.rectangles.map((rect) => rect.x1), -50), maxX = Math.max(...layout.rectangles.map((rect) => rect.x2), 350);
  const minY = Math.min(...layout.rectangles.map((rect) => rect.y1), -80), maxY = Math.max(...layout.rectangles.map((rect) => rect.y2), 620);
  const padding = 50, width = maxX - minX + padding * 2, height = maxY - minY + padding * 2;
  const x = (value: number) => value - minX + padding; const y = (value: number) => maxY - value + padding;
  const point = (clientX: number, clientY: number) => { const svg = svgRef.current; if (!svg) return { x: 0, y: 0 }; const p = svg.createSVGPoint(); p.x = clientX; p.y = clientY; const local = p.matrixTransform(svg.getScreenCTM()?.inverse()); return { x: snap(local.x + minX - padding), y: snap(maxY - local.y + padding) }; };
  const chosen = layout.rectangles.find((rect) => rect.line === selected);

  const updateRect = (rect: LayoutRect) => onChange(replaceLine(source, rect.line, rectLine(rect)));
  const remove = () => { if (selected === null) return; const lines = source.split(/\r?\n/); lines.splice(selected, 1); onChange(lines.join("\n")); setSelected(null); };
  const addRect = (rect: Omit<LayoutRect, "line">) => {
    const lines = source.split(/\r?\n/); const header = `<< ${rect.layer} >>`; let section = lines.indexOf(header);
    if (section < 0) { const end = lines.indexOf("<< end >>"); section = end < 0 ? lines.length : end; lines.splice(section, 0, header); }
    let insert = section + 1; while (insert < lines.length && !lines[insert].startsWith("<< ")) insert += 1;
    lines.splice(insert, 0, rectLine({ ...rect, line: insert })); onChange(lines.join("\n")); setSelected(insert);
  };

  if (mode === "source") return <div className="layout-editor"><div className="output-toolbar"><strong>Magic source</strong><button onClick={() => setMode("layout")}><BoxSelect size={13} /> Layout</button></div><div className="output-text"><SourceEditor path={path} value={source} language="plaintext" theme={monacoTheme()} onChange={onChange} options={{ automaticLayout: true, minimap: minimapOptions(true), fontSize: 12 }} /></div></div>;
  return <div className="layout-editor">
    <div className="layout-tools"><button className={tool === "select" ? "active" : ""} onClick={() => setTool("select")}><MousePointer2 />Select</button><button className={tool === "draw" ? "active" : ""} onClick={() => setTool("draw")}><Plus />Rectangle</button><select value={paintLayer} onChange={(event) => setPaintLayer(event.target.value)}>{editableLayers.map((layer) => <option key={layer}>{layer}</option>)}</select><button disabled={!chosen} onClick={remove}><Trash2 />Delete</button><span /><button onClick={() => setMode("source")}><Code2 />Source</button></div>
    <div className="layout-body"><aside className="layer-panel"><strong>LAYERS</strong>{layout.layers.map((layer) => <button key={layer} onClick={() => setHidden((current) => { const next = new Set(current); if (next.has(layer)) next.delete(layer); else next.add(layer); return next; })}><i style={{ background: layerColors[layer] ?? "#aeb8c6aa" }} />{hidden.has(layer) ? <EyeOff /> : <Eye />}<span>{layer}</span><small>{layout.rectangles.filter((rect) => rect.layer === layer).length}</small></button>)}</aside>
      <div className="layout-canvas-wrap"><svg ref={svgRef} viewBox={`0 0 ${width} ${height}`} className={`layout-edit-canvas ${tool}`} onPointerDown={(event) => { if (tool !== "draw") return; event.currentTarget.setPointerCapture(event.pointerId); const start = point(event.clientX, event.clientY); setDrawing({ start, end: start }); }} onPointerMove={(event) => { if (drawing) setDrawing({ ...drawing, end: point(event.clientX, event.clientY) }); if (drag) { const current = point(event.clientX, event.clientY); const dx = current.x - drag.start.x, dy = current.y - drag.start.y; updateRect({ ...drag.original, x1: drag.original.x1 + dx, x2: drag.original.x2 + dx, y1: drag.original.y1 + dy, y2: drag.original.y2 + dy }); } }} onPointerUp={(event) => { if (drawing) { const { start } = drawing, end = point(event.clientX, event.clientY); if (start.x !== end.x && start.y !== end.y) addRect({ layer: paintLayer, x1: Math.min(start.x, end.x), y1: Math.min(start.y, end.y), x2: Math.max(start.x, end.x), y2: Math.max(start.y, end.y) }); } setDrawing(null); setDrag(null); }} onPointerCancel={() => { setDrawing(null); setDrag(null); }} onClick={(event) => { if (tool === "select" && event.target === event.currentTarget) setSelected(null); }}>
        <rect width={width} height={height} fill="#070b10" onClick={() => { if (tool === "select") setSelected(null); }} />
        {visible.map((rect) => <rect key={rect.line} x={x(rect.x1)} y={y(rect.y2)} width={rect.x2 - rect.x1} height={rect.y2 - rect.y1} fill={layerColors[rect.layer] ?? "#aeb8c666"} stroke={selected === rect.line ? "#fff" : "#161d27"} strokeWidth={selected === rect.line ? 2 : .5} onClick={(event) => { event.stopPropagation(); setSelected(rect.line); }} onPointerDown={(event) => { if (tool !== "select") return; event.stopPropagation(); (event.currentTarget as SVGRectElement).setPointerCapture(event.pointerId); setSelected(rect.line); setDrag({ line: rect.line, start: point(event.clientX, event.clientY), original: rect }); }} />)}
        {drawing && <rect x={x(Math.min(drawing.start.x, drawing.end.x))} y={y(Math.max(drawing.start.y, drawing.end.y))} width={Math.abs(drawing.end.x - drawing.start.x)} height={Math.abs(drawing.end.y - drawing.start.y)} fill={layerColors[paintLayer]} stroke="#fff" strokeDasharray="4 3" />}
      </svg></div>
      {chosen && <aside className="layout-properties"><header><i style={{ background: layerColors[chosen.layer] }} /><strong>{chosen.layer}</strong><button onClick={remove}><Trash2 size={13} /></button></header><Corners key={chosen.line} rect={chosen} onChange={updateRect} /><small>Magic units. Save, then run DRC + Extract + LVS.</small></aside>}
    </div>
  </div>;
}
