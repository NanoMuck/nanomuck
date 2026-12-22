import { useEffect, useMemo, useRef, useState } from "react";
import { plural } from "../ide/diagnostics";
import { MAX_DRAWN, focusConnections, isRegister, parseMappedNetlist, schematicConnections } from "../synthesis/netlist";
import { EmptyState } from "../ui";
import { Help } from "./FieldHelp";

interface RenderedDiagram { url: string; width: number; height: number }

/** The margins the stylesheet puts around the drawing (.synthesis-viewport img), and a pixel for rounding. */
const AROUND = 2 * 16 + 1;
/** The picture follows the typing after this pause, not with every letter. */
const TYPING_PAUSE_MS = 300;
const count = (value: number) => value.toLocaleString("en-US");
/** The smallest zoom of Fit and of the buttons. */
const SMALLEST = 0.02;
const LARGEST = 4;
/** One press of a zoom button. A drawing that is already under the smallest stays where it is. */
export const stepZoom = (current: number, factor: number) => Math.max(Math.min(SMALLEST, current), Math.min(LARGEST, current * factor));
/** The zoom that shows the whole drawing in a view of this size, never enlarging it. A view that is hidden has no size. */
export function fitZoom(view: { offsetWidth: number; offsetHeight: number } | null, drawing: { width: number; height: number }): number {
  return Math.max(SMALLEST, Math.min(1, ((view?.offsetWidth || 1000) - AROUND) / drawing.width, ((view?.offsetHeight || 600) - AROUND) / drawing.height));
}

/** `onOnePart`: opens the native drawing of one part, where there is one. */
export function SynthesisSchematic({ source, onOnePart }: { source: string; onOnePart?: () => void }) {
  const netlist = useMemo(() => parseMappedNetlist(source), [source]);
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(typed.trim()), TYPING_PAUSE_MS);
    return () => window.clearTimeout(timer);
  }, [typed]);
  const [showControls, setShowControls] = useState(false);
  const graph = useMemo(() => focusConnections(schematicConnections(netlist, showControls), query), [netlist, showControls, query]);
  const cells = graph.nodes.filter((node) => node.kind === "cell" || node.kind === "register").length;
  const tooMany = graph.nodes.length > MAX_DRAWN;
  const matching = [graph.cells && "cells", graph.nets && "nets"].filter(Boolean).join(" and ");
  const onlyCells = graph.around?.every((node) => node.kind === "cell" || node.kind === "register");
  const [diagram, setDiagram] = useState<RenderedDiagram | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);

  useEffect(() => {
    let disposed = false;
    let objectUrl: string | null = null;
    setDiagram(null);
    setError(null);
    if (!graph.nodes.length || graph.nodes.length > MAX_DRAWN) return;
    void import("@viz-js/viz").then(({ instance }) => instance()).then((viz) => {
      if (disposed) return;
      const svg = viz.renderString({
        directed: true,
        graphAttributes: { rankdir: "LR", bgcolor: "transparent", pad: 0.3, nodesep: 0.38, ranksep: 0.8, splines: "polyline" },
        nodeAttributes: { fontname: "Consolas", fontsize: 10, margin: 0.15, color: "#596b82", fontcolor: "#e4eaf1", penwidth: 1.2 },
        edgeAttributes: { color: "#64748b", fontname: "Consolas", fontsize: 8, fontcolor: "#91a4bd", arrowsize: 0.5 },
        nodes: graph.nodes.map((node) => ({
          name: node.id,
          attributes: {
            label: node.label,
            shape: node.kind === "input" || node.kind === "output" ? "oval" : "box",
            style: "rounded,filled",
            fillcolor: node.kind === "register" ? "#264970" : node.kind === "cell" ? "#1d4f48" : "#514326",
          },
        })),
        edges: graph.edges.map((edge) => ({ tail: edge.from, head: edge.to, attributes: { tooltip: edge.net } })),
      }, { format: "svg", engine: "dot" });
      const width = Number(svg.match(/<svg[^>]*\bwidth="([\d.]+)pt"/)?.[1] ?? 1200) * 4 / 3;
      const height = Number(svg.match(/<svg[^>]*\bheight="([\d.]+)pt"/)?.[1] ?? 800) * 4 / 3;
      objectUrl = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
      setDiagram({ url: objectUrl, width, height });
      setZoom(fitZoom(viewport.current, { width, height }));
    }).catch((reason: unknown) => {
      if (!disposed) setError(reason instanceof Error ? reason.message : "Could not render the schematic");
    });
    return () => { disposed = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [graph]);

  const registerCount = netlist.cells.filter((cell) => isRegister(cell.type)).length;
  const changeZoom = (factor: number) => setZoom((current) => stepZoom(current, factor));

  return <section className="synthesis-schematic">
    <div className="synthesis-toolbar">
      <div><strong>Mapped gates · {netlist.module}</strong><span>{plural(netlist.cells.length, "cell", "cells")} · {plural(registerCount, "register", "registers")} · {plural(graph.edges.length, "visible connection", "visible connections")}</span></div>
      <Help id="netlist.find" row><label>Find cell, type or net <input value={typed} onChange={(event) => setTyped(event.target.value)} placeholder="e.g. dfrtp or _022_" /></label></Help>
      <Help id="netlist.controls" row><label className="synthesis-toggle"><input type="checkbox" checked={showControls} onChange={(event) => setShowControls(event.target.checked)} /> Clock/reset wires</label></Help>
      <button onClick={() => changeZoom(0.75)} disabled={zoom <= SMALLEST} aria-label="Zoom out schematic">−</button>
      <span>{Math.round(zoom * 100)}%</span>
      <button onClick={() => changeZoom(1.333)} disabled={zoom >= LARGEST} aria-label="Zoom in schematic">+</button>
      <button onClick={() => diagram && setZoom(fitZoom(viewport.current, diagram))}>Fit</button>
    </div>
    <div className="synthesis-viewport" ref={viewport}
      onPointerDown={(event) => { if (!viewport.current) return; drag.current = { x: event.clientX, y: event.clientY, left: viewport.current.scrollLeft, top: viewport.current.scrollTop }; viewport.current.setPointerCapture(event.pointerId); }}
      onPointerMove={(event) => { if (!drag.current || !viewport.current) return; viewport.current.scrollLeft = drag.current.left - (event.clientX - drag.current.x); viewport.current.scrollTop = drag.current.top - (event.clientY - drag.current.y); }}
      onPointerUp={() => { drag.current = null; }}
      onPointerCancel={() => { drag.current = null; }}
    >
      {!netlist.cells.length ? <div className="output-message">No mapped cell instances were found in this netlist. Open a synthesis-stage .nl.v output.</div>
        : !graph.nodes.length ? <div className="output-message">No cells or nets match “{query}”.</div>
          : tooMany ? <EmptyState
            title={graph.name !== undefined ? `${graph.name} is connected to ${count(graph.around!.length)} ${onlyCells ? "cells" : "cells, inputs and outputs"}, too many for one picture`
              : query ? `${count(graph.cells + graph.nets)} ${matching} match. Type more of the name.`
              : cells > MAX_DRAWN ? `${count(cells)} cells are too many for one picture` : `${count(cells)} cells with ${count(graph.nodes.length - cells)} inputs and outputs are too many for one picture`}
            line={graph.name !== undefined ? `At most ${MAX_DRAWN} are drawn. Type a cell or a net with fewer connections.`
              : `Type the name of a cell or a net above to see what it is connected to. At most ${MAX_DRAWN} are drawn.`}
            action={onOnePart && <button type="button" onClick={onOnePart}>Drawing of one part</button>} />
          : error ? <div className="output-message"><strong>Schematic could not be rendered</strong><span>{error}</span></div>
            : !diagram ? <div className="output-message">Drawing {plural(cells, "cell", "cells")}…</div>
              : <img draggable={false} src={diagram.url} alt={`Synthesized gate schematic for ${netlist.module}`} style={{ width: diagram.width * zoom, height: diagram.height * zoom }} />}
    </div>
    <div className="synthesis-help">Built from the Yosys/LibreLane standard-cell netlist. Drag to pan; zoom in to read cell names. This is logical connectivity, not physical placement.</div>
  </section>;
}
