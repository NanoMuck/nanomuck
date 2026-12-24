import { plural } from "../ide/diagnostics";
import { monacoTheme } from "../ide/theme";
import Editor from "@monaco-editor/react";
import { useContext, useEffect, useId, useMemo, useState } from "react";
import { api } from "../api/client";
import { SynthesisSchematic } from "./SynthesisSchematic";
import { isRegister, parseMappedNetlist, type MappedCell } from "../synthesis/netlist";
import { minimapOptions } from "../editor/minimap";
import { ToolsRevision } from "../runtime/toolsRevision";
import { Help } from "./FieldHelp";

/** So many gates stand in the list: the browser stops for a minute when it holds 100,000. From MANY on a drawing of all of them helps nobody. */
const MOST = 100, MANY = 5000;
const size = (count: number) => count.toLocaleString("en-US");
/** The gates with `words` in their name or their kind: the very name first, then those that begin with it. */
function gatesWith(cells: MappedCell[], words: string): MappedCell[] {
  const wanted = words.trim().toLowerCase();
  if (!wanted) return cells;
  const ranks: MappedCell[][] = [[], [], []], bare = (text: string) => text.replace(/^[\\_]+|[_\s]+$/g, "");
  for (const cell of cells) {
    const id = cell.id.toLowerCase();
    if (id === wanted || bare(id) === bare(wanted)) ranks[0].push(cell); else if (id.startsWith(wanted)) ranks[1].push(cell); else if (id.includes(wanted) || cell.type.toLowerCase().includes(wanted)) ranks[2].push(cell);
  }
  return ranks.flat();
}

export function MappedNetlistViewer({ source, onOpenNative }: { source: string; onOpenNative?: (focus?: string) => void }) {
  const [chosen, setView] = useState<"native" | "gates" | "source">("native");
  // Without a native opener (a run recorded elsewhere) there is no native view to offer: open on the Verilog, which costs nothing
  // at any size. The browser overview lays out the whole netlist, so it waits to be asked.
  const view = chosen === "native" && !onOpenNative ? "source" : chosen;
  const cells = useMemo(() => parseMappedNetlist(source).cells, [source]);
  const defaultFocus = cells.find((cell) => isRegister(cell.type))?.id ?? cells[0]?.id ?? "";
  const [focus, setFocus] = useState(defaultFocus);
  const [typed, setTyped] = useState("");
  useEffect(() => { setFocus(defaultFocus); setTyped(""); }, [defaultFocus]);
  const found = useMemo(() => gatesWith(cells, typed), [cells, typed]);
  const chosenCell = useMemo(() => cells.find(cell => cell.id === focus), [cells, focus]);
  // The chosen gate is always in the list, also when the words in the field do not fit it.
  const listed = found.slice(0, MOST), shown = chosenCell && !listed.includes(chosenCell) ? [chosenCell, ...listed.slice(0, MOST - 1)] : listed;
  const find = (words: string) => { setTyped(words); const first = words.trim() && gatesWith(cells, words)[0]; if (first) setFocus(first.id); };
  const told = cells.length <= MOST ? "" : !typed.trim() ? `${MOST} of ${size(cells.length)} gates. Type a name or a kind to find another one.`
    : !found.length ? "No gate has this in its name or its kind." : found.length > MOST ? `${MOST} of ${size(found.length)} gates found. Type more.` : `${plural(found.length, "gate", "gates")} found.`;
  // What the native view's launcher needs, asked as it asks it (not scoped to a project). Only a definite "not available"
  // blocks the buttons: not the wait, a failed question or an older service. Asked again on a view change, after a setup and on request.
  const native = Boolean(onOpenNative);
  const [available, setAvailable] = useState<boolean>();
  const [recheck, setRecheck] = useState(0);
  const setup = useContext(ToolsRevision);
  useEffect(() => {
    if (!native) return;
    let live = true;
    void Promise.resolve().then(() => api.yosysStatus()).then(tool => { if (live) setAvailable(tool.available); }, () => { if (live) setAvailable(undefined); });
    return () => { live = false; };
  }, [native, chosen, recheck, setup]);
  const why = available === false ? "Yosys is not ready." : undefined;
  const whyId = useId();
  const reason = why && <><span id={whyId}>{why}</span> <button type="button" className="link" onClick={() => setRecheck(count => count + 1)}>Check again</button></>;
  const blocked = { disabled: !cells.length || Boolean(why), title: why, "aria-describedby": why ? whyId : undefined };
  return <div className="mapped-netlist-view">
    <div className="mapped-netlist-tabs">
      {onOpenNative && <button className={view === "native" ? "active" : ""} onClick={() => setView("native")}>Drawing of one part</button>}
      <button className={view === "source" ? "active" : ""} onClick={() => setView("source")}>Text of the netlist</button>
      <button className={view === "gates" ? "active" : ""} onClick={() => setView("gates")}>Browser overview</button>
      {onOpenNative && <div className="native-gate-controls">{told && <span className="native-gate-find"><input type="search" aria-label="Find a gate" placeholder="Find a gate, such as dfxtp" spellCheck={false} value={typed} onChange={event => find(event.target.value)} /><small role="status">{told}</small></span>}<Help id="netlist.focus" name="Start at this gate" row><label>Start at this gate <select value={focus} onChange={(event) => setFocus(event.target.value)}><option value="">Whole design (dense)</option>{shown.map((cell) => <option key={cell.id} value={cell.id}>{cell.id} · {cell.type.split("__").at(-1)}</option>)}</select></label></Help><button onClick={() => onOpenNative(focus || undefined)} {...blocked}>Open native Yosys view</button>{view !== "native" && reason && <span>{reason}</span>}</div>}
    </div>
    {view === "native" ? <div className="native-gate-intro"><h2>Inspect the real mapped gates</h2><p>{plural(cells.length, "standard-cell instance", "standard-cell instances")} found. Choose one in Start at this gate, then open Yosys to see what it is connected to. You can zoom and search in that drawing.</p><p>The whole design view is available, but a single cell neighborhood is much easier to read.</p>{!focus && cells.length > MANY && <p role="status" className="native-gate-many">A drawing of all {size(cells.length)} gates takes very long, and nobody can read it. Choose one gate instead.</p>}{onOpenNative && <button onClick={() => onOpenNative(focus || undefined)} {...blocked}>Open focused native schematic</button>}{reason && <p className="native-gate-why">{reason}</p>}</div> : view === "gates" ? <SynthesisSchematic source={source} onOnePart={onOpenNative ? () => setView("native") : undefined} /> : <div className="output-text"><Editor value={source} language="verilog" theme={monacoTheme()} options={{ readOnly: true, minimap: minimapOptions(true), automaticLayout: true, fontSize: 12, lineHeight: 19 }} /></div>}
  </div>;
}
