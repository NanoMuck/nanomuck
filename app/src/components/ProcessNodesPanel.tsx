import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { openDoc } from "../ide/docs";
import type { ProcessNode } from "../types";
import { Modal } from "../ui";
import "./process-nodes.css";

const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const DOMAINS = [["digital", "Digital (RTL→GDS)"], ["analog", "Analog (SPICE)"], ["layout", "Layout"], ["mixedSignal", "Mixed-signal"], ["chip", "Chip (pads)"]] as const;

/** Open process nodes: what each supports across domains, how it can be made, what is installed. */
export function ProcessNodesPanel({ onClose }: { onClose: () => void }) {
  const [nodes, setNodes] = useState<ProcessNode[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { setNodes(await api.processNodes()); setError(null); } catch (reason) { setError(message(reason)); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  return <Modal open title="Process nodes" size={880} onClose={onClose}><div className="project-settings process-nodes">
    <div className="dialog-bar"><small>Open PDKs, what NanoMuck supports on each, and what is installed. Verified means checked with real tools, not that a chip is ready to fabricate. Magic, Xschem and KLayout open a project with the files of its own node.</small>
      <button onClick={() => void load()}>Refresh</button></div>
    {error && <div className="flow-error"><strong>Error</strong><span>{error}</span></div>}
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
  </div></Modal>;
}
