import { Maximize2, Minimize2, Square } from "lucide-react";
import { useState } from "react";
import { toolLabel } from "../ide/toolchain";
import type { ToolLaunch } from "../types";
import { ViewerDocument, ViewerTools, useProbeSelect, useViewerCompact } from "./ViewerDocument";

/** The panel id of the native tool document (the cross-probe references of a net chosen here open here). */
export const NATIVE_DOCUMENT_ID = "native";

/** The session tools of the native tool, in the strip: the nets chosen in the tool (while cross-probe is on), full screen, stop. Icons only in a narrow document. */
function SessionTools({ maximized, onToggleMaximize, confirmStop, setConfirmStop, onStop, nets, onProbe }: {
  maximized: boolean; onToggleMaximize: () => void; confirmStop: boolean; setConfirmStop: (value: boolean) => void; onStop: () => void; nets: string[]; onProbe?: (net: string) => void;
}) {
  const compact = useViewerCompact();
  const fill = maximized ? "Restore IDE" : "Full screen";
  const stop = confirmStop ? "Confirm stop" : "Stop session";
  return <ViewerTools>
    {nets.map(net => <button key={net} type="button" title={`Find ${net} in the design`} onClick={() => onProbe?.(net)}>Probe {net}</button>)}
    <button type="button" aria-label={fill} onClick={onToggleMaximize} title={maximized ? "Restore IDE (Esc)" : "Fill the IDE"}>{maximized ? <Minimize2 size={12} aria-hidden="true" /> : <Maximize2 size={12} aria-hidden="true" />}{compact ? null : ` ${fill}`}</button>
    <button type="button" aria-label={stop} onClick={() => confirmStop ? onStop() : setConfirmStop(true)}><Square size={12} aria-hidden="true" />{compact ? null : ` ${stop}`}</button>
    {confirmStop && <button type="button" onClick={() => setConfirmStop(false)}>Keep open</button>}
  </ViewerTools>;
}

/**
 * The native tool (Magic, Xschem, KLayout, OpenROAD, Yosys) as a viewer document: its session tools (full screen, stop, the nets
 * chosen in the tool) are in the strip, the PDK and the file are behind the (i), and Raw output shows what the tool printed.
 */
export function EmbeddedToolViewer({ launch, onStop, maximized, onToggleMaximize, onProbe, onRestart }: { launch: ToolLaunch; onStop: () => void; maximized: boolean; onToggleMaximize: () => void; onProbe?: (net: string) => void; onRestart?: () => void }) {
  const [confirmStop, setConfirmStop] = useState(false);
  const toolName = launch.tool === "yosys" ? "Gate drawing" : `Native ${launch.tool}`;
  const chosen = useProbeSelect(NATIVE_DOCUMENT_ID);
  const probe = onProbe ?? chosen;
  const nets = launch.selectedNets ?? [];
  const probeable = ["xschem", "magic"].includes(launch.tool);
  const name = launch.tool === "yosys" ? "The gate drawing" : toolLabel(launch.tool);
  const waiting = launch.status === "starting" || launch.status === "running";
  const body = launch.viewerUrl && launch.status === "running" ?
    <iframe title={`${toolName} workspace`} src={launch.viewerUrl} allowFullScreen referrerPolicy="no-referrer" /> :
    <div className="output-message"><strong role="status">{name} {waiting ? "is starting" : launch.status === "failed" ? "failed" : "is closed"}</strong>
      {(launch.error || waiting) && <span>{launch.error ?? "This takes about 5 seconds, the first time longer. Its window then opens here."}</span>}
      {launch.logs.length > 0 && <details open={launch.status === "failed"}><summary>Details</summary><code>{launch.logs.slice(-6).map((line, index) => <div key={index}>{line}</div>)}</code></details>}</div>;
  return <ViewerDocument id={NATIVE_DOCUMENT_ID} kind="native" probeable={probeable}
    info={{ run: launch.pdk ? `${toolName}, ${launch.pdk} PDK` : `${toolName}, no CMOS technology assigned`, file: launch.path ?? "new workspace" }}
    raw={{ text: launch.logs.length ? launch.logs.join("\n") : null, note: "The tool has printed nothing yet." }}>
    <div className="embedded-tool">
      <SessionTools maximized={maximized} onToggleMaximize={onToggleMaximize} confirmStop={confirmStop} setConfirmStop={setConfirmStop} onStop={onStop}
        nets={probe && probeable ? nets : []} onProbe={probe} />
      {["failed", "exited"].includes(launch.status) && onRestart && <div className="runtime-warning">The native session is no longer running. Saved files remain in the project; unsaved native edits cannot be recovered. <button onClick={onRestart}>Start a new session</button></div>}
      {launch.error && launch.status === "running" && <div role="alert" className="runtime-warning">{launch.error}</div>}
      {confirmStop && <p className="viewer-note" role="status">Save inside {launch.tool} first; stopping discards unsaved native edits.</p>}
      {probe && probeable && nets.length === 0 && <p className="viewer-note">Select a named wire or label in the tool to probe it.</p>}
      {body}
    </div>
  </ViewerDocument>;
}
