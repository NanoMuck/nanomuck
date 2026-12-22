import { monacoTheme } from "../ide/theme";
import { SourceEditor } from "../editor/SourceEditor";
import { Code2, Cpu, Edit3 } from "lucide-react";
import { useState } from "react";
import { minimapOptions } from "../editor/minimap";
import { pdkTitle } from "../ide/gdsView";
import type { PdkNode } from "../types";
import "./schematic.css";

interface PdkSchematicViewerProps {
  path: string;
  source: string;
  /** The process of the project (analog.pdk): its name stands above the text. */
  pdk?: PdkNode;
  onChange: (value: string) => void;
  onOpenNative: () => void;
}

export function PdkSchematicViewer({ path, source, pdk, onChange, onOpenNative }: PdkSchematicViewerProps) {
  const [showSource, setShowSource] = useState(false);
  if (showSource) return <div className="schematic-workspace">
    <div className="output-toolbar"><strong>Xschem source</strong><span>{path}</span><button onClick={() => setShowSource(false)}><Edit3 size={13} /> Native workspace</button></div>
    <div className="output-text"><SourceEditor path={path} value={source} language="plaintext" theme={monacoTheme()} onChange={onChange} options={{ automaticLayout: true, minimap: minimapOptions(true), fontSize: 12 }} /></div>
  </div>;
  return <div className="output-message pdk-schematic">
    <Cpu size={34} />
    <strong>{pdkTitle(pdk) ?? "Process kit"} schematic</strong>
    <span>This project uses the installed PDK's Xschem symbols and transistor models. Open the actual Xschem editor in a Native tab to place and wire devices.</span>
    <button onClick={onOpenNative}>Open in native Xschem</button>
    <button onClick={() => setShowSource(true)}><Code2 size={13} /> View Xschem source</button>
  </div>;
}
