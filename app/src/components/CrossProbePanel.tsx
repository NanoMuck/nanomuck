import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { ProjectInfo } from "../types";
import "./engineering-panels.css";
import { Modal } from "../ui";
import { Help } from "./FieldHelp";

type ProbeResult = Awaited<ReturnType<typeof api.crossProbe>>;

/** Find where a signal or net is named in the saved design (RTL, schematic, layout) and jump
 * there. Only the latest search can update the panel: a slower, older answer is discarded. */
export function CrossProbePanel({ project, signal, embedded, onClose, onSource, onNative, onSelect }: {
  project: ProjectInfo; signal: string;
  /** Inline (docked tile) instead of a modal; never closes itself after navigating. */
  embedded?: boolean;
  onClose?: () => void;
  onSource: (path: string, line: number) => void;
  onNative: (tool: "magic" | "xschem", path: string, net: string) => void;
  onSelect?: (net: string) => void;
}) {
  const [query, setQuery] = useState(signal);
  const [result, setResult] = useState<ProbeResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searching, setSearching] = useState<string | null>(null);
  const latest = useRef(0);
  const select = useRef(onSelect); select.current = onSelect;

  const find = async (name: string) => {
    const wanted = name.trim();
    if (!wanted) { setError("Type a signal or net name first, for example accumulator or v(VOUT)."); return; }
    const request = ++latest.current;
    setSearching(wanted); setError(null);
    try {
      const found = await api.crossProbe(project.descriptorPath, wanted);
      if (request !== latest.current) return;            // a newer search started meanwhile
      setResult(found); select.current?.(found.net);
    } catch (reason) {
      if (request !== latest.current) return;
      setResult(null); setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (request === latest.current) setSearching(null);
    }
  };
  // A new signal from a waveform or native view replaces the query and searches again.
  // Any search still in flight belongs to the previous signal or project, also when the new
  // signal is empty: invalidate it before (maybe) starting the next one.
  useEffect(() => {
    latest.current++;
    setQuery(signal); setResult(null); setSearching(null); setError(null);
    if (signal) void find(signal);
  }, [signal, project.descriptorPath]);
  useEffect(() => () => { latest.current++; }, []);   // ignore answers after unmount

  const leave = () => { if (!embedded) onClose?.(); };
  const body = <div className="eng-body">
    <form className="eng-search" onSubmit={event => { event.preventDefault(); void find(query); }}>
      <Help id="probe.signal"><label className="eng-field"><span>Signal or net</span>
        <input aria-label="Signal or net" value={query} onChange={event => setQuery(event.target.value)} placeholder="v(VOUT), accumulator, output_data" /></label></Help>
      <button type="submit" disabled={Boolean(searching)}>{searching ? "Searching…" : "Find references"}</button>
    </form>
    <p className="eng-muted">Searches the saved project files for exact names. Unsaved editor changes are not searched.</p>
    {searching && <p className="eng-status" role="status">Searching the design for “{searching}”…</p>}
    {error && <div className="eng-alert" role="alert"><span>{error}</span>{query.trim() && <button onClick={() => void find(query)}>Try again</button>}</div>}
    {result && !searching && <section className="eng-card" aria-label="References">
      <header className="eng-card-head"><strong>{result.net}</strong><span className="eng-muted">{result.references.length} reference{result.references.length === 1 ? "" : "s"}</span></header>
      <p className="eng-muted">{result.note}</p>
      {result.references.length === 0 && <p>No exact reference was found in the saved design. Check the spelling, or search the net's name as it appears in the schematic or netlist.</p>}
      <ul className="eng-list">{result.references.map(reference => <li key={`${reference.path}:${reference.line}`} className="eng-reference">
        <button className="eng-link" onClick={() => { onSource(reference.path, reference.line); leave(); }}>{reference.path}:{reference.line}</button>
        <code>{reference.text}</code>
        {reference.nativeTool && <button onClick={() => { onNative(reference.nativeTool!, reference.path, result.net); leave(); }}>Highlight in {reference.nativeTool}</button>}
      </li>)}</ul>
    </section>}
  </div>;

  if (embedded) return <section className="eng-panel eng-embedded" aria-label="Cross-probe signal">
    {body}</section>;
  return <Modal open title="Cross-probe signal" size={640} onClose={onClose ?? (() => undefined)}>
    <div className="eng-panel">{body}</div>
  </Modal>;
}
