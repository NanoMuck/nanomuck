import { monacoTheme } from "../ide/theme";
import { SourceEditor } from "../editor/SourceEditor";
import { Code2, Edit3, Image, Maximize2, Minus, Play, Plus, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { SchematicCanvas } from "./SchematicCanvas";
import { minimapOptions } from "../editor/minimap";

interface SchematicViewerProps {
  root: string;
  path: string;
  source: string;
  revision: string;
  onChange: (value: string) => void;
}

/** One Xschem run, for the file and saved content it was started for. */
interface Render {
  root: string;
  path: string;
  revision: string;
  busy?: boolean;
  url?: string;
  error?: string;
}

export function SchematicViewer({ root, path, source, revision, onChange }: SchematicViewerProps) {
  const [mode, setMode] = useState<"edit" | "preview" | "source">("edit");
  const [zoom, setZoom] = useState(0);
  const [render, setRender] = useState<Render | null>(null);
  const latest = useRef(0);
  // Xschem runs Tcl that the project controls, so every run is the person's own click, and a picture
  // is shown only for the file and saved content that click was about.
  const shown = render?.root === root && render.path === path && render.revision === revision ? render : null;
  const url = render?.url;
  useEffect(() => url ? () => URL.revokeObjectURL(url) : undefined, [url]);
  useEffect(() => () => { latest.current += 1; }, []);

  const runXschem = async () => {
    const run = ++latest.current;
    const target = { root, path, revision };
    setRender({ ...target, busy: true });
    try {
      const picture = await api.renderSchematic(root, path);
      if (run === latest.current) setRender({ ...target, url: URL.createObjectURL(picture) });
    } catch (reason) {
      if (run === latest.current) setRender({ ...target, error: reason instanceof Error ? reason.message : String(reason) });
    }
  };

  if (mode === "source") return <div className="schematic-workspace">
    <div className="output-toolbar"><strong>Xschem source</strong><span>{path}</span><button onClick={() => setMode("edit")}><Edit3 size={13} /> Edit circuit</button><button onClick={() => setMode("preview")}><Image size={13} /> Xschem preview</button></div>
    <div className="output-text"><SourceEditor path={path} value={source} language="plaintext" theme={monacoTheme()} onChange={onChange} options={{ automaticLayout: true, minimap: minimapOptions(true), fontSize: 12 }} /></div>
  </div>;

  if (mode === "edit") return <div className="schematic-workspace">
    <div className="output-toolbar"><strong>Graphical schematic editor</strong><span>{path}</span><button onClick={() => setMode("preview")}><Image size={13} /> Xschem preview</button><button onClick={() => setMode("source")}><Code2 size={13} /> Source</button></div>
    <SchematicCanvas source={source} onChange={onChange} onOpenSource={() => setMode("source")} />
  </div>;

  return <div className="schematic-workspace">
    <div className="output-toolbar"><strong>Xschem preview</strong><span>{path}</span><button onClick={() => setMode("edit")}><Edit3 size={13} /> Edit circuit</button>{shown?.url && <button onClick={() => void runXschem()}><RefreshCw size={13} /> Refresh saved</button>}<button onClick={() => setZoom((value) => Math.max(25, (value || 100) - 25))}><Minus size={13} /></button><span>{zoom ? `${zoom}%` : "Fit"}</span><button onClick={() => setZoom((value) => Math.min(400, (value || 75) + 25))}><Plus size={13} /></button><button onClick={() => setZoom(0)}><Maximize2 size={13} /> Fit</button><button onClick={() => setMode("source")}><Code2 size={13} /> Source</button></div>
    <div className="schematic-scroll">{shown?.url
      ? <img src={shown.url} alt="Analog circuit schematic" style={zoom ? { width: `${zoom}%` } : { width: "auto", maxWidth: "100%", maxHeight: "100%" }} />
      : <div className="schematic-consent">
        <strong>Rendering runs code from this project</strong>
        <p>Xschem runs Tcl code that the schematic, its symbols or the project&apos;s xschemrc can contain. Render only a project you trust. The graphical editor shows the circuit without running anything.</p>
        {shown?.error && <p role="alert">{shown.error}</p>}
        <button className="primary" onClick={() => void runXschem()} disabled={shown?.busy}><Play size={13} /> {shown?.busy ? "Rendering…" : "Run Xschem and render"}</button>
      </div>}</div>
  </div>;
}
