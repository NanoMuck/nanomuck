import { Fragment } from "react";
import { shortVersion } from "../ide/toolVersion";
import type { Health, ToolchainStatus, ToolProbe } from "../types";
import { Modal } from "../ui";
import { useCopy } from "./CopyCommand";

export const SHORTCUTS: [string, string][] = [
  ["Ctrl+Shift+P / F1", "Command palette"],
  ["Ctrl+S", "Save file"],
  ["Ctrl+,", "Settings"],
  ["Ctrl+`", "Toggle terminal"],
  ["Ctrl+Shift+`", "New terminal"],
  ["Ctrl+Shift+F", "Find in files"],
  ["Ctrl+Shift+M", "Show or hide the Problems panel"],
  ["Ctrl+Shift+H", "Design hierarchy"],
  ["Ctrl+B", "Toggle explorer"],
  ["Ctrl+F / Ctrl+H", "Find / replace in the open file"],
  ["Ctrl+G", "Go to line"],
  ["Ctrl+/", "Toggle comment"],
  ["Shift+Alt+F", "Format document (.json and project files)"],
  ["F5", "Simulate / run the project's primary analysis"],
  ["Alt+1 / Alt+2 / Alt+3 / Alt+4", "Go to the Write, Simulate, Build or Review stage"],
  ["Ctrl+= / Ctrl+- / Ctrl+0", "Zoom in, zoom out, reset zoom (desktop app)"],
  ["Ctrl and the mouse wheel", "The same for the whole window. Over a layout, a drawing or a waveform only the picture changes"],
  ["Alt+M", "Expand the current panel to fill the workspace, or restore it"],
  ["Ctrl+M", "In the text: switch whether Tab leaves the text. The bar at the bottom shows it"],
  ["Escape", "Close menus; restore an expanded panel"],
];

// The names are the ones that the installer gives these files (bundle.resources in src-tauri/tauri.conf.json).
export const LICENCE_FILES: [string, string][] = [
  ["NOTICE.txt", "What the program contains, and whose work it is"],
  ["LICENSE.txt", "The Apache License 2.0, for our own source code and for the window"],
  ["THIRD_PARTY\\licenses", "Licence texts of the other software, with the GPL-3.0 for the service program as a whole"],
  ["THIRD_PARTY\\third-party-licences.zip", "The licence files that the packages in the program bring along"],
  ["THIRD_PARTY\\SOURCE_OFFER.txt", "Which source files there are and how to ask for them"],
];

const version = (tool: ToolProbe) => tool.available ? shortVersion(tool.name, tool.version) ?? "available" : tool.state === "no_answer" ? "no answer" : "missing";

/** The versions as text for a mail or a question: never an answer of a tool as it is, for that can name a folder of this PC. */
function CopyVersions({ health, toolchain }: { health: Health | null; toolchain: ToolchainStatus | null }) {
  const { state, copy } = useCopy();
  const lines = [`NanoMuck ${__APP_VERSION__} (revision ${__APP_REVISION__})`, ...(health ? [`Service ${health.version} (revision ${health.revision ?? "unknown"})`] : []), ...(toolchain?.tools ?? []).map(tool => `${tool.name} ${version(tool)}`)];
  return <p><button onClick={() => void copy(lines.join("\n"))}>{state === "copied" ? "Copied" : state === "failed" ? "Not copied" : "Copy versions"}</button></p>;
}

export function HelpDialog({ mode, health, toolchain, onClose }: { mode: "shortcuts" | "about"; health: Health | null; toolchain: ToolchainStatus | null; onClose: () => void }) {
  return <Modal open title={mode === "shortcuts" ? "Keyboard shortcuts" : "About NanoMuck"} size={640} onClose={onClose}><div className="project-settings help-dialog">
    <div className="runtime-body">
      {mode === "shortcuts" ? <table className="experiment-table compact"><tbody>{SHORTCUTS.map(([keys, action]) => <tr key={keys}><td><kbd>{keys}</kbd></td><td>{action}</td></tr>)}</tbody></table> : <>
        <p>NanoMuck integrates open-source EDA tools (Verilator, Yosys, LibreLane/OpenROAD, Magic, Netgen, KLayout, Xschem, ngspice, CACE) behind one IDE. It is not a signoff or foundry-qualified tool; generated GDS and passing checks are not tapeout readiness.</p>
        <dl className="experiment-provenance">
          <dt>App</dt><dd>version {__APP_VERSION__}, revision {__APP_REVISION__}</dd>
          <dt>Daemon</dt><dd>{health ? `${health.daemon} ${health.version}, revision ${health.revision ?? "unknown"} (API v${health.apiVersion})` : "unavailable"}</dd>
          <dt>Runtime</dt><dd>{health ? `${health.runtime.type} · ${health.runtime.status} — ${health.runtime.detail}` : "unknown"}</dd>
          {toolchain?.tools.map((tool) => <Fragment key={tool.id}><dt>{tool.name}</dt><dd title={tool.available ? tool.version ?? undefined : undefined}>{version(tool)}{!tool.available && ` — ${tool.detail}`}</dd></Fragment>)}
        </dl>
        <CopyVersions health={health} toolchain={toolchain} />
        {!toolchain && <p className="muted">Search (Ctrl+Shift+P) for Runtime setup to probe installed tools.</p>}
        <p>NanoMuck's own code is under the Apache License 2.0. The installed program also contains KLayout (GPL-3.0-or-later) and other software, so the background service as a whole is offered under the GPL-3.0-or-later. The folder where NanoMuck is installed, normally <code>%LOCALAPPDATA%\NanoMuck</code>, has the texts:</p>
        <dl className="experiment-provenance">{LICENCE_FILES.map(([name, content]) => <Fragment key={name}><dt><code>{name}</code></dt><dd>{content}</dd></Fragment>)}</dl>
        <p>The source files are published in the same place as the installer.</p>
        <p className="muted">Help has the guides that came with this version.</p>
      </>}
    </div>
  </div></Modal>;
}
