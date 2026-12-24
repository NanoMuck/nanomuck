import { useCallback, useEffect, useId, useState } from "react";
import { api } from "../api/client";
import { openDoc } from "../ide/docs";
import type { ProcessNode } from "../types";
import { Button, Modal, type DisabledState } from "../ui";
import "./process-nodes.css";

const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const DOMAINS = [["digital", "Digital (RTL→GDS)"], ["analog", "Analog (SPICE)"], ["layout", "Layout"], ["mixedSignal", "Mixed-signal"], ["chip", "Chip (pads)"]] as const;

/** The three answers for a person who has no process yet, each with the command that opens the page where it is chosen. No price and no date: they change. */
const WAYS = [
  { command: "tools.tinytapeout", title: "A first real chip at a low price", text: "Take a tile of Tiny Tapeout: a small part of a chip that many people share. The round you choose there sets the process." },
  { command: "tools.waferspace", title: "A chip with analog parts", text: "Take GF180MCU at wafer.space: a whole chip of your own, with digital and analog parts." },
  { command: "project.settings", title: "Only to learn", text: "Take SKY130: most samples use it, and every kind of design works with it. ASAP7 is for learning only, nobody can make a chip with it." },
] as const;

/** Open process nodes: which one to take, then what each supports across domains, how it can be made, what is installed. */
export function ProcessNodesPanel({ onClose, onUse, cannot }: {
  onClose: () => void;
  /** Opens the page where an answer is chosen (a command id). Without it the answers have no buttons. */
  onUse?: (command: string) => void;
  /** Why that page cannot open now; null when it can. */
  cannot?: (command: string) => string | null;
}) {
  const names = useId();
  const [nodes, setNodes] = useState<ProcessNode[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { setNodes(await api.processNodes()); setError(null); } catch (reason) { setError(message(reason)); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  return <Modal open title="Process nodes" size={880} onClose={onClose}><div className="project-settings process-nodes">
    <h3>Which one do I take?</h3>
    <ul className="node-ways">{WAYS.map(way => { const why = cannot?.(way.command), blocked: DisabledState = why ? { disabled: true, disabledReason: why } : {}; return <li key={way.command}>
      <div><b id={`${names}-${way.command}`}>{way.title}</b><p>{way.text}</p></div>
      {onUse && <Button aria-describedby={`${names}-${way.command}`} onClick={() => onUse(way.command)} {...blocked}>Use this one</Button>}</li>; })}</ul>
    {onUse && <small>The button opens the page where you choose it. Nothing changes until you save there.</small>}
    {error && <div className="flow-error"><strong>Error</strong><span>{error}</span><Button size={28} variant="secondary" onClick={() => void load()}>Try again</Button></div>}
    <details><summary>All details and what is installed</summary>
    <div className="dialog-bar"><small>Open PDKs, what NanoMuck supports on each, and what is installed. Verified means checked with real tools, not that a chip is ready to fabricate. Magic, Xschem and KLayout open a project with the files of its own node.</small>
      <button onClick={() => void load()}>Refresh</button></div>
    {!nodes && !error && <p>Checking the runtime…</p>}
    {nodes && <div className="node-matrix-scroll"><table className="node-matrix">
      <thead><tr><th>Node</th>{DOMAINS.map(([, label]) => <th key={label}>{label}</th>)}<th>Installed</th></tr></thead>
      <tbody>{nodes.map((node) => <tr key={node.id} className={`node-${node.status}`}>
        <th scope="row"><strong>{node.title}</strong><small>{node.process}</small><small>{node.fabricable ? `Fabrication: ${node.routes.join("; ")}` : "No fabrication route (predictive)"}</small></th>
        {DOMAINS.map(([key]) => <td key={key} className={`domain-${node.domains[key].status}`}>
          <span className="domain-status">{node.domains[key].status}</span><small>{node.domains[key].detail}</small></td>)}
        <td className={node.installation.installed && !node.installation.missing.length ? "domain-verified" : "domain-unsupported"}>
          <span className="domain-status">{node.installation.installed ? (node.installation.pinMatches ? "yes, pinned" : "yes, other version") : "no"}</span>
          <small>{node.installation.detail}</small>
          {node.librelanePin && (!node.installation.installed || node.installation.missing.length > 0) && <button className="link" aria-label={`How to install ${node.title}`} onClick={() => openDoc("pdks")}>How to install</button>}
          {node.installation.klayoutDrcDeck && <small>DRC deck: <code>{node.installation.klayoutDrcDeck}</code></small>}</td>
      </tr>)}</tbody>
    </table></div>}
    {nodes?.flatMap((node) => node.notes.map((note) => <p key={node.id + note} className="node-note"><strong>{node.title}:</strong> {note}</p>))}
    </details>
  </div></Modal>;
}
