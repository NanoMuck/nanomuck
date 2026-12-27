import { Cable, CircleOff, Component, GitCommitHorizontal, Maximize2, Plus, Trash2, Zap, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import "./schematic.css";
import { edited, kind, ONE_PIN, onlyShown, partLine, partTo, propertyOut, propertyTo, readSheet, symbolName, TWO_PINS, wireLine, wireTo, withEntries, type Drawn, type SheetPart } from "../ide/schematicFile";
import { followPins, freePlace, GRID, joined, nets, sheetView, zoomView, type Point, type View } from "../ide/schematicParts";
import { useTextHistory } from "../ide/textHistory";
import { FET_NAMES, FET_PINS, fetOf, fetPins, fetSize, FOLLOWS_WIDTH, newFet, noTransistors, type FetKind } from "../ide/transistors";
import type { PdkNode } from "../types";
import { useGreyFocus } from "../ui/greyFocus";
import { NumberInput } from "../ui/NumberInput";
import { ignoresKey } from "../wave/state/keymap";
import { Help } from "./FieldHelp";
import { FetButtons, FetFields, FetSign } from "./SchematicFet";
import { UndoButtons } from "./UndoButtons";

export const parseSchematic = readSheet;

/** The blocks of the file around the drawing. Braces inside a block are written \{ and \}. */
const BLOCK = /^([vGKVSEF]) \{((?:\\[\s\S]|[^\\}])*)\}/gm;
/** Text (SPICE, Verilog) in the blocks of a file that draws nothing: the grid would look like an empty file. */
export function onlyText(source: string): boolean {
  const { components, wires, drawn, unread } = readSheet(source);
  return !components.length && !wires.length && !drawn.length && unread === null && [...source.matchAll(BLOCK)].some(([, block, text]) => "GVSE".includes(block) && text.trim() !== "");
}

const snap = (value: number) => Math.round(value / GRID) * GRID;
const PART_NAMES: Record<string, string> = { res: "Resistor", capa: "Capacitor", vsource: "Voltage source", isource: "Current source", gnd: "Ground", lab_pin: "Net label" };
const FIELD_NAMES: Record<string, string> = { name: "Name", value: "Value", lab: "Net name" }; // the words of the file stay as they are
const WANTED: Record<string, string> = { name: "Enter a name, for example R1.", value: "Enter a value, for example 10k.", lab: "Enter a name, for example out." };
const NEEDS: Record<string, string[]> = { res: ["name", "value"], capa: ["name", "value"], vsource: ["name", "value"], isource: ["name", "value"], lab_pin: ["name", "lab"] };
/** The fields of a part: what its kind needs, also when the file has it empty or not at all, and what the file has. */
const fieldsOf = (item: SheetPart) => ["name", "value", "lab"].filter((name) => name in item.properties || NEEDS[kind(item.symbol)]?.includes(name));
/** Drawn as a net label: a point with the name of its net. */
const LABELS = ONE_PIN.filter((name) => name !== "gnd");
/** Where a part can be taken with the mouse: its whole body, not only its thin lines. */
const BODY: Record<string, [x: number, y: number, width: number, height: number]> = { capa: [-20, -30, 40, 60], vsource: [-22, -30, 44, 60], gnd: [-16, -4, 32, 26], lab_pin: [-8, -20, 40, 28] };
const bodyOf = (item: SheetPart, fet: boolean) => {
  if (fet) return [-22, -30, 44, 60];
  if (kind(item.symbol) === "res") return item.rotation % 2 ? [-30, -14, 60, 28] : [-14, -30, 28, 60];
  const [x, y, width, height] = BODY[kind(item.symbol)] ?? [-22, -16, 44, 32];
  return TWO_PINS.includes(kind(item.symbol)) && item.rotation % 2 ? [y, x, height, width] : [x, y, width, height];
};
/** The corners of a line or a box as SVG wants them, and the end of an arc. Angles are counted from the right, against the clock. */
const corners = (points: Point[]) => points.map(({ x, y }) => `${x},${y}`).join(" ");
const around = (middle: Point, radius: number, angle: number) => `${middle.x + radius * Math.cos(angle * Math.PI / 180)} ${middle.y - radius * Math.sin(angle * Math.PI / 180)}`;
function Drawing({ item }: { item: Drawn }) {
  const [at, to = at] = item.points;
  if (item.kind === "line") return <polyline points={corners(item.points)} />;
  if (item.kind === "arc") return item.sweep >= 360 ? <circle cx={at.x} cy={at.y} r={item.radius} />
    : <path d={`M ${around(at, item.radius, item.from)} A ${item.radius} ${item.radius} 0 ${item.sweep > 180 ? 1 : 0} 0 ${around(at, item.radius, item.from + item.sweep)}`} />;
  if (item.kind === "text") return <text fontSize={45 * item.size} transform={`translate(${at.x} ${at.y})${item.rotation % 2 ? " rotate(-90)" : ""}`}>
    {item.text.split(/\r?\n/).map((line, index) => <tspan key={index} x="0" y={(index * 58 + 40) * item.size}>{line}</tspan>)}</text>;
  const x = Math.min(at.x, to.x), y = Math.min(at.y, to.y);
  return <><rect x={x} y={y} width={Math.abs(to.x - at.x)} height={Math.abs(to.y - at.y)} />{item.kind === "graph" && <text fontSize="16" x={x + 8} y={y + 20}>Curves (only in Xschem)</text>}</>;
}

/** The value beside a sign; a long one is cut there and stands whole in the panel and under the mouse. */
const short = (value = "") => value.length > 14 ? `${value.slice(0, 13)}…` : value;

const ARROWS: Record<string, [x: number, y: number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

type Process = PdkNode | null | undefined;
function pins(item: SheetPart, pdk: Process): Point[] {
  const fet = fetOf(item, pdk);
  if (fet) return fetPins(fet, item);
  if (ONE_PIN.includes(kind(item.symbol))) return [{ x: item.x, y: item.y }];
  if (!TWO_PINS.includes(kind(item.symbol))) return [];
  return item.rotation % 2 ? [{ x: item.x - 30, y: item.y }, { x: item.x + 30, y: item.y }] : [{ x: item.x, y: item.y - 30 }, { x: item.x, y: item.y + 30 }];
}

/** The file with the part on this line in another place, and its wires with it. */
function movePart(source: string, line: number, to: Point, pdk: Process): string {
  const { components, wires } = readSheet(source), item = components.find((entry) => entry.line === line)!;
  if (item.x === to.x && item.y === to.y) return source;
  const others = components.filter((entry) => entry !== item).flatMap((entry) => pins(entry, pdk));
  const { wires: next, more } = followPins(wires, pins(item, pdk), others, { x: to.x - item.x, y: to.y - item.y });
  return withEntries(edited(source, [...partTo(item, to), ...wires.flatMap((wire, index) => wireTo(wire, next[index].a, next[index].b))]), more.map(({ a, b }) => wireLine(a, b)));
}

/** A text with its pins, each with the name of its part and of its net, and with what is connected in it. */
function connections(text: string, pdk: Process) {
  const { components, wires } = readSheet(text);
  const all = components.flatMap((item) => pins(item, pdk).map((pin) => ({ ...pin, line: item.line, part: item.properties.name || symbolName(item.symbol), net: ONE_PIN.includes(kind(item.symbol)) ? item.properties.lab ?? (kind(item.symbol) === "gnd" ? "GND" : undefined) : undefined })));
  return { text, all, components, wires, nets: nets(all, wires) };
}
type Connections = ReturnType<typeof connections>;

/** What each pin of a transistor is connected to: the name of its net, else the parts and its own pins there. */
function pinWords({ all, nets }: Connections, line: number): string[] {
  const first = all.findIndex((pin) => pin.line === line);
  return FET_PINS.map((_, own) => {
    const there = all.map((pin, index) => ({ ...pin, index })).filter(({ index }) => nets[index] === nets[first + own] && index !== first + own);
    const names = there.map((pin) => pin.line === line ? FET_PINS[pin.index - first] : pin.part);
    return there.find((pin) => pin.net)?.net ?? ([...new Set(names)].join(", ") || "not connected");
  });
}

/** What a move has connected or parted, in words. `before` is the file before the move, `start` the one before its last part: this drag, these keys. */
function aboutMove(before: Connections, start: Connections, after: Connections): string {
  const and = (words: string[]) => words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : words[0];
  const changed = (one: Connections, two: Connections) => joined(one.nets, two.nets).map((group) => and(group.map((net) => {
    const here = one.all.filter((_, index) => one.nets[index] === net), parts = [...new Set(here.map(({ part }) => part))];
    return here.find((pin) => pin.net)?.net ?? (parts.length > 1 ? `the wire ${parts.slice(0, 3).join("–")}` : parts[0] ?? "a loose wire");
  }))).join("; ");
  const more = changed(before, after), less = changed(after, start);
  const said = [more && `Now connected: ${more}.`, less && `No longer connected: ${less}.`].filter(Boolean);
  return said.length ? `${said.join(" ")} Ctrl+Z goes back one step.` : "";
}

interface SchematicCanvasProps {
  path?: string;
  source: string;
  /** The process of the project (analog.pdk): its transistors can be drawn. */
  pdk?: PdkNode | null;
  onChange: (source: string) => void;
  onOpenSource: () => void;
  onOpenNative?: () => void;
}

/** The drawing of an Xschem file. A sheet that this editor cannot keep whole (`onlyShown`) is shown and never changed. */
export function SchematicCanvas({ path = "", source, pdk, onChange, onOpenSource, onOpenNative }: SchematicCanvasProps) {
  const parsed = useMemo(() => readSheet(source), [source]), locked = useMemo(() => onlyShown(parsed, pdk), [parsed, pdk]);
  const [selected, setSelected] = useState<number | null>(null);
  const [wireStart, setWireStart] = useState<Point | null>(null);
  const [wireMode, setWireMode] = useState(false), wiring = wireMode && !locked, sheet = useRef(path);
  const [drag, setDrag] = useState<{ line: number; origin: Point; pointer: Point; view: View } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null), panelRef = useRef<HTMLElement>(null);
  const textOnly = useMemo(() => onlyText(source), [source]);
  const chosen = parsed.components.find((item) => item.line === selected), fet = chosen && fetOf(chosen, pdk);
  const pinned = useMemo(() => fet && selected !== null ? pinWords(connections(source, pdk), selected) : [], [Boolean(fet), selected, source, pdk]);
  const [refused, setRefused] = useState<{ why: string; source: string } | null>(null);
  /** A move is calculated from the file before it began, so a part that passes the end of another wire leaves it where it is. It goes on, also
   *  over single presses, until another part is chosen or something else is changed; what the part touches then belongs to it. */
  const move = useRef<{ line: number; first: Connections; start: Connections; now: Connections; step?: string; said: string; over?: boolean } | null>(null);
  if (move.current && move.current.line !== selected) move.current.over = true;
  const history = useTextHistory({ id: path, text: source, onChange, front: true, onJump: () => { move.current = null; setSelected(null); setDrag(null); setWireStart(null); if (sheet.current !== path) { sheet.current = path; setWireMode(false); } } });

  /** The only way into the file. */
  const change = (next: string, step?: string) => { if (!onlyShown(readSheet(history.latest()), pdk)) history.change(next, step); };

  const whole = useMemo(() => sheetView([...parsed.components, ...parsed.wires.flatMap(({ a, b }) => [a, b]), ...parsed.drawn.flatMap(({ points }) => points)]), [parsed]);
  const [closer, setCloser] = useState<{ path: string; view: View } | null>(null);
  const near = closer?.path === path && closer.view.w < whole.w ? closer.view : null;
  // While a part is dragged the sheet holds still: a sheet that grows with the part would run away under the mouse.
  const view = drag?.view ?? near ?? whole;
  const zoom = (factor: number, at: Point = { x: view.x + view.w / 2, y: view.y + view.h / 2 }) => {
    const next = zoomView(view, factor, at);
    if (next.w * 8 >= whole.w) setCloser(next.w < whole.w * 0.999 ? { path, view: next } : null);
  };
  const sheetPoint = (clientX: number, clientY: number): Point => {
    const svg = svgRef.current; if (!svg) return { x: 0, y: 0 };
    const point = svg.createSVGPoint(); point.x = clientX; point.y = clientY;
    return point.matrixTransform(svg.getScreenCTM()?.inverse());
  };
  const canvasPoint = (clientX: number, clientY: number): Point => { const { x, y } = sheetPoint(clientX, clientY); return { x: snap(x), y: snap(y) }; };
  const wheel = useRef<(event: WheelEvent) => void>(null!);
  wheel.current = (event) => {
    if (drag) return;
    if (event.ctrlKey) { event.preventDefault(); zoom(event.deltaY < 0 ? 0.8 : 1.25, sheetPoint(event.clientX, event.clientY)); return; }
    if (!near) return;
    event.preventDefault();
    const scale = near.w / (svgRef.current?.clientWidth || near.w), [dx, dy] = event.shiftKey ? [event.deltaY, 0] : [event.deltaX, event.deltaY];
    const move = (from: number, by: number, low: number, room: number) => Math.min(Math.max(from + by * scale, low), low + Math.max(0, room));
    setCloser({ path, view: { ...near, x: move(near.x, dx, whole.x, whole.w - near.w), y: move(near.y, dy, whole.y, whole.h - near.h) } });
  };
  useEffect(() => { // React listens to the wheel without the right to keep it from the window, which would change its own size on Ctrl
    const svg = svgRef.current!, turn = (event: WheelEvent) => wheel.current(event);
    svg.addEventListener("wheel", turn, { passive: false });
    return () => svg.removeEventListener("wheel", turn);
  }, []);

  const partAt = (line: number | null) => readSheet(history.latest()).components.find((item) => item.line === line);
  const moveComponent = (line: number, to: Point, step?: string) => {
    const latest = history.latest(), at = partAt(line), last = move.current;
    if (locked || !at || at.x === to.x && at.y === to.y) return;
    const same = last?.now.text === latest ? last : null, goesOn = same && !same.over && same.line === line, here = same?.now ?? connections(latest, pdk);
    const first = goesOn ? same.first : here, start = goesOn && same.step === step ? same.start : here, now = connections(movePart(first.text, line, to, pdk), pdk);
    move.current = { line, first, start, now, step, said: aboutMove(first, start, now) };
    change(now.text, step);
  };
  // The keys of the drawing work while it has the focus. A press on the sheet chooses a part before the browser takes the focus away from
  // a field, so what stands there is taken over first.
  const takeFocus = () => flushSync(() => svgRef.current?.focus({ preventScroll: true }));
  useGreyFocus((button) => button.closest(".schematic-editor")?.contains(svgRef.current) ? svgRef.current : null);
  const updateProperty = (name: string, value: string) => {
    const text = history.latest(), at = partAt(selected);
    if (at) change(edited(text, [propertyTo(at, name, value)]), `field:${name}:${at.line}`);
  };
  const updateSize = (name: string, value: string) => {
    const at = partAt(selected);
    if (!at) return;
    // Numbers that belong to the old width go: without them the kit works them out. A formula follows by itself.
    const old = name === "L" ? [] : FOLLOWS_WIDTH.filter((other) => /^[\d.]/.test(at.properties[other] ?? ""));
    change(edited(history.latest(), [propertyTo(at, name, value), ...old.flatMap((other) => propertyOut(at, other))]), `field:${name}:${at.line}`);
  };
  const removeSelected = () => {
    const text = history.latest(), { components, wires } = readSheet(text), item = [...components, ...wires].find(({ line }) => line === selected);
    if (locked || !item) return;
    takeFocus();
    change(edited(text, [[item.start, item.end, ""]])); setSelected(null); setDrag(null);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (!locked && selected !== null && (event.key === "Delete" || event.key === "Backspace") && !ignoresKey(event.nativeEvent)) { event.preventDefault(); event.stopPropagation(); removeSelected(); }
    else if (!locked && chosen && !drag && ARROWS[event.key] && !(event.ctrlKey || event.altKey || event.metaKey) && !ignoresKey(event.nativeEvent)) {
      event.preventDefault(); event.stopPropagation();
      const [dx, dy] = ARROWS[event.key], { x, y } = partAt(chosen.line)!; moveComponent(chosen.line, { x: x + dx * GRID, y: y + dy * GRID }, `keys:${chosen.line}`);
    } else if (!locked && chosen && event.key === "Enter" && !(event.ctrlKey || event.altKey || event.metaKey) && svgRef.current!.contains(event.target as Node)) {
      event.preventDefault(); event.stopPropagation(); panelRef.current!.querySelector("input")!.focus();
    } else if (event.key === "Escape" && !event.nativeEvent.isComposing && event.target instanceof HTMLInputElement && panelRef.current?.contains(event.target)) {
      event.preventDefault(); event.stopPropagation(); svgRef.current!.querySelector<SVGGElement>(".schematic-part.selected")!.focus();
    } else {
      history.onKeyDown(event);
      // The step can take the part away that has the focus.
      if (event.isDefaultPrevented() && svgRef.current!.contains(document.activeElement)) svgRef.current!.focus({ preventScroll: true });
    }
  };
  const addComponent = (type: "res" | "capa" | "vsource" | "gnd" | "lab_pin" | FetKind) => {
    // The names come from the whole text: a circuit can also stand in a block of the file.
    const text = history.latest(), { components: all, wires } = readSheet(text), used = new Set([...text.matchAll(/\b(?:name|lab)="?([^\s"}]+)/g)].map(([, name]) => name.toLowerCase()));
    const isFet = type === "n" || type === "p";
    let counts = all.filter((item) => isFet ? fetOf(item, pdk) : kind(item.symbol) === type).length + 1;
    while ([`${{ res: "r", capa: "c", vsource: "v", gnd: "gnd", lab_pin: "p", n: "m", p: "m" }[type]}${counts}`, type === "lab_pin" ? `net${counts}` : ""].some((name) => name && used.has(name))) counts += 1;
    const defaults: Record<string, Record<string, string>> = {
      res: { name: `R${counts}`, value: "1k", m: "1" }, capa: { name: `C${counts}`, value: "1u", m: "1" },
      vsource: { name: `V${counts}`, value: "1" }, gnd: { name: `gnd${counts}`, lab: "GND" },
      lab_pin: { name: `p${counts}`, lab: `net${counts}`, sig_type: "std_logic" },
    };
    const rotation = type === "res" ? 1 : 0;
    const place = freePlace(all, wires, view), folder = all.some((item) => item.symbol.startsWith("devices/")) ? "devices/" : "";
    const { symbol, values } = isFet ? newFet(type, pdk!, `M${counts}`) : { symbol: `${folder}${type}.sym`, values: defaults[type] };
    const next = withEntries(text, [partLine(symbol, place, rotation, values)]);
    change(next); setSelected(readSheet(next).components.at(-1)!.line);
    if (place.x + 30 > view.x + view.w || place.y + 30 > view.y + view.h) setCloser(null);
  };
  const addWire = (point: Point) => {
    if (!wireStart) { setWireStart(point); return; }
    if (point.x !== wireStart.x || point.y !== wireStart.y) change(withEntries(history.latest(), [wireLine(wireStart, point)]));
    setWireStart(null);
  };

  return <div className="schematic-editor" onKeyDown={onKeyDown} onKeyUp={(event) => { if (ARROWS[event.key]) history.endStep(); }}>
    <div className="schematic-palette">
      <span>ADD</span><button title="Resistor" disabled={!!locked} onClick={() => addComponent("res")}><GitCommitHorizontal /><small>R</small></button>
      <button title="Capacitor" disabled={!!locked} onClick={() => addComponent("capa")}><Component /><small>C</small></button>
      <button title="Voltage source" disabled={!!locked} onClick={() => addComponent("vsource")}><Zap /><small>V</small></button>
      <button title="Ground" disabled={!!locked} onClick={() => addComponent("gnd")}><CircleOff /><small>GND</small></button>
      <button title="Net label" disabled={!!locked} onClick={() => addComponent("lab_pin")}><Plus /><small>Label</small></button>
      <FetButtons pdk={pdk} blocked={!!locked} onAdd={addComponent} onRefused={(why) => setRefused({ why, source })} />
      <button className={wiring ? "active" : ""} title="Wire" disabled={!!locked} onClick={() => { setWireMode((value) => !value); setWireStart(null); }}><Cable /><small>Wire</small></button>
      <span className="palette-spacer" />
      <button title="Smaller (Ctrl+wheel)" disabled={!near} onClick={() => zoom(1.25)}><ZoomOut /><small>Smaller</small></button>
      <button title="Show the whole sheet" disabled={!near} onClick={() => setCloser(null)}><Maximize2 /><small>Fit</small></button>
      <button title="Larger (Ctrl+wheel)" disabled={view.w * 6.4 < whole.w} onClick={() => zoom(0.8)}><ZoomIn /><small>Larger</small></button>
      <UndoButtons history={history} word={(text) => <small>{text}</small>} /><button title="Delete selected" disabled={!!locked || selected === null} onClick={removeSelected}><Trash2 /><small>Delete</small></button>
    </div>
    {locked && <div className="schematic-text-only" role="status"><span>{locked}</span>{onOpenNative && parsed.unread === null && <button type="button" onClick={onOpenNative}>Open in native Xschem</button>}{parsed.unread !== null && <button type="button" onClick={onOpenSource}>Open the source</button>}</div>}
    {textOnly && <div className="schematic-text-only" role="status"><span>This schematic has no parts and no wires. The file has only text.</span><button type="button" onClick={onOpenSource}>Open the source</button></div>}
    <div className="schematic-edit-area">
      <svg ref={svgRef} viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`} data-own-zoom="" className={`schematic-edit-canvas ${wiring ? "wiring" : ""}`} tabIndex={0} role="group" aria-label="Drawing of the circuit" onClick={(event) => { if (wiring) addWire(canvasPoint(event.clientX, event.clientY)); else setSelected(null); }} onPointerDownCapture={() => { takeFocus(); setRefused(null); }} onPointerMove={(event) => {
        if (!drag) return; const point = canvasPoint(event.clientX, event.clientY);
        const dx = point.x - drag.pointer.x, dy = point.y - drag.pointer.y;
        moveComponent(drag.line, { x: drag.origin.x + dx, y: drag.origin.y + dy }, `drag:${drag.line}`);
      }} onPointerUp={() => { setDrag(null); history.endStep(); }} onPointerCancel={() => { setDrag(null); history.endStep(); }}>
        <defs><pattern id="grid" width="10" height="10" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="0.7" className="schematic-grid" /></pattern></defs>
        <rect x={view.x} y={view.y} width={view.w} height={view.h} className="schematic-ground" /><rect x={view.x} y={view.y} width={view.w} height={view.h} fill="url(#grid)" />
        <g className="schematic-drawn">{parsed.drawn.map((item) => <Drawing key={item.line} item={item} />)}</g>
        {parsed.wires.map((wire) => { const place = { x1: wire.a.x, y1: wire.a.y, x2: wire.b.x, y2: wire.b.y }; return <g key={wire.line}>
          <line {...place} className={`schematic-wire ${selected === wire.line ? "selected" : ""}`} />
          <line {...place} className="schematic-wire-hold" tabIndex={0} role="button" aria-label={`Wire from ${wire.a.x}, ${wire.a.y} to ${wire.b.x}, ${wire.b.y}`} onFocus={() => { if (!wiring) setSelected(wire.line); }} onClick={(event) => { if (wiring) return; event.stopPropagation(); setSelected(wire.line); }} /></g>; })}
        {wiring && wireStart && <circle cx={wireStart.x} cy={wireStart.y} r="5" className="wire-start" />}
        {parsed.components.map((item) => {
          const type = kind(item.symbol), fet = fetOf(item, pdk), places = pins(item, pdk), active = selected === item.line, value = short(item.properties.value), [left, top, width, height] = bodyOf(item, fet !== null), lying = item.rotation % 2 === 1, turned = item.rotation ? `rotate(${item.rotation * 90})` : undefined;
          return <g key={item.line} transform={`translate(${item.x} ${item.y})`} className={`schematic-part ${active ? "selected" : ""} ${locked ? "fixed" : ""}`} tabIndex={0} role="button" aria-label={[fet ? FET_NAMES[fet.kind] : PART_NAMES[type] ?? symbolName(type), item.properties.name, fet ? fetSize(fet, item.properties, true) : item.properties.value?.includes("\n") ? "" : item.properties.value ?? item.properties.lab].filter(Boolean).join(" ")} onFocus={() => { if (!wiring) setSelected(item.line); }} onClick={(event) => { event.stopPropagation(); if (wiring) { const point = canvasPoint(event.clientX, event.clientY); const nearest = [...places].sort((a, b) => Math.hypot(a.x - point.x, a.y - point.y) - Math.hypot(b.x - point.x, b.y - point.y))[0]; addWire(nearest ?? point); } else setSelected(item.line); }} onPointerDown={(event) => { if (wiring) return; event.stopPropagation(); (event.currentTarget as SVGGElement).setPointerCapture(event.pointerId); if (move.current) move.current.start = move.current.now; setSelected(item.line); if (!locked) setDrag({ line: item.line, origin: { x: item.x, y: item.y }, pointer: canvasPoint(event.clientX, event.clientY), view }); }}>
            {value !== (item.properties.value ?? "") && <title>{item.properties.name} {item.properties.value}</title>}
            <rect className="schematic-hold" x={left} y={top} width={width} height={height} />
            {type === "res" && <><path d={item.rotation % 2 ? "M-30 0 L-22 0 L-17 -9 L-8 9 L1 -9 L10 9 L18 -9 L23 0 L30 0" : "M0 -30 L0 -22 L-9 -17 L9 -8 L-9 1 L9 10 L-9 18 L0 23 L0 30"} /><text x="0" y="-16">{item.properties.name} {value}</text></>}
            {type === "capa" && <><path transform={turned} d="M0 -30 L0 -7 M-16 -7 L16 -7 M-16 7 L16 7 M0 7 L0 30" /><text className="schematic-beside" x={lying ? -16 : 22} y={lying ? -21 : 4}>{item.properties.name} {value}</text></>}
            {["vsource", "isource"].includes(type) && <><circle r="20" /><path transform={turned} d={type === "vsource" ? "M0 -30 L0 -20 M0 20 L0 30 M-6 -7 L6 -7 M0 -13 L0 -1" : "M0 -30 L0 -20 M0 20 L0 30 M0 -11 L0 11 M-5 4 L0 11 L5 4"} /><text className="schematic-beside" x={lying ? -16 : 28} y={lying ? -25 : 4}>{item.properties.name} {value}</text></>}
            {type === "gnd" && <><path d="M0 0 L0 8 M-14 8 L14 8 M-9 13 L9 13 M-4 18 L4 18" /><text className="schematic-beside" x="18" y="15">{item.properties.lab || "GND"}</text></>}
            {LABELS.includes(type) && <><circle r="3" /><text x="8" y="-7">{item.properties.lab ?? (type === "vdd" ? "VDD" : "")}</text></>}
            {fet && <FetSign fet={fet} flip={item.flip !== 0} properties={item.properties} short={short} />}
            {!fet && ![...TWO_PINS, ...ONE_PIN].includes(type) && <><rect x="-22" y="-16" width="44" height="32" /><text x="0" y="4">{item.properties.name}</text><text x="0" y="28">{symbolName(type)}</text></>}
            {places.map((pin, index) => <circle key={index} cx={pin.x - item.x} cy={pin.y - item.y} r="2.5" className="schematic-pin" />)}
          </g>;
        })}
      </svg>
      <p className="schematic-said" role="status">{refused?.source === source && refused.why === noTransistors(pdk) ? refused.why : move.current?.now.text === source ? move.current.said : ""}</p>
      {chosen && <aside key={chosen.line} ref={panelRef} className="schematic-properties"><header><strong>{fet ? FET_NAMES[fet.kind] : PART_NAMES[kind(chosen.symbol)] ?? symbolName(chosen.symbol)}</strong>{!locked && <button title="Delete selected" onClick={removeSelected}><Trash2 size={13} /></button>}</header>
        {locked ? <dl>{Object.entries(chosen.properties).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl> : <>
        {fieldsOf(chosen).map((name) => { const value = chosen.properties[name] ?? "", wanted = value ? undefined : `draw-wanted-${name}`; if (value.includes("\n")) return <div key={name}><Help id={`draw.${name}`} name={FIELD_NAMES[name]}><label>{FIELD_NAMES[name]}<textarea readOnly rows={5} value={value} /></label></Help><small>Several lines: change them in the source.</small></div>; return <div key={name}>
          <Help id={`draw.${name}`} name={FIELD_NAMES[name]}><label>{FIELD_NAMES[name]}<input value={value} aria-describedby={wanted} onChange={(event) => updateProperty(name, event.target.value)} onBlur={history.endStep} /></label></Help>
          {wanted && <small id={wanted} className="schematic-wanted">{WANTED[name]}</small>}</div>; })}
        {fet && <FetFields key={chosen.line} fet={fet} properties={chosen.properties} pins={pinned} onSize={updateSize} onLeave={history.endStep} />}
        <Help id="draw.place"><div className="schematic-place">{(["x", "y"] as const).map((axis) => <label key={axis}>{axis.toUpperCase()}
          <NumberInput label={axis.toUpperCase()} when="leave" value={chosen[axis]} onValue={(place) => moveComponent(chosen.line, { x: chosen.x, y: chosen.y, [axis]: snap(place) })} /></label>)}</div></Help>
        <small>Changes become part of the Xschem file. Save before running SPICE.</small></>}
      </aside>}
    </div>
  </div>;
}
