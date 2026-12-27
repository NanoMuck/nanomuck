import { monacoTheme } from "../ide/theme";
import { SourceEditor } from "../editor/SourceEditor";
import { Code2, Edit3, Image, Maximize2, Minus, Play, Plus, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { pdkTitle } from "../ide/gdsView";
import type { PdkNode } from "../types";
import { SchematicCanvas } from "./SchematicCanvas";
import { minimapOptions } from "../editor/minimap";

export interface SchematicViewerProps {
  /** The folder of the project; the picture by Xschem needs it. */
  root?: string;
  path: string;
  source: string;
  /** The text as it was saved last: Xschem draws the file, not the text on the screen. */
  revision?: string;
  /** The process of the project (analog.pdk): its name stands above the sheet. */
  pdk?: PdkNode;
  onChange: (value: string) => void;
  onOpenNative?: () => void;
}

/** One Xschem run, for the file and saved content it was started for. */
interface Render {
  root: string;
  path: string;
  revision?: string;
  busy?: boolean;
  url?: string;
  error?: string;
}

/** The page of every .sch file: the drawing, which runs nothing, the picture that Xschem makes of it, and its text. */
export function SchematicViewer({ root, path, source, revision, pdk, onChange, onOpenNative }: SchematicViewerProps) {
  const [mode, setMode] = useState<"edit" | "preview" | "source">("edit");
  const [zoom, setZoom] = useState(0);
  const [render, setRender] = useState<Render | null>(null);
  const latest = useRef(0);
  // Xschem runs Tcl that the project controls, so every run is the person's own click. The last picture of this file stays;
  // when the file was saved again since, the page says that the picture is older.
  const shown = render?.root === root && render?.path === path ? render : null;
  const older = shown?.url && shown.revision !== revision, unsaved = revision !== undefined && source !== revision;
  const url = render?.url;
  useEffect(() => url ? () => URL.revokeObjectURL(url) : undefined, [url]);
  useEffect(() => () => { latest.current += 1; }, []);

  const runXschem = async () => {
    if (!root) return;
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
  const title = `${pdkTitle(pdk) ?? "Xschem"} schematic`;
  const toDrawing = <button onClick={() => setMode("edit")}><Edit3 size={13} /> Drawing</button>;
  const toPicture = root && <button onClick={() => setMode("preview")}><Image size={13} /> Xschem preview</button>;

  if (mode === "source") return <div className="schematic-workspace">
    <div className="output-toolbar"><strong>{title}</strong><span>{path}</span>{toDrawing}{toPicture}</div>
    <div className="output-text"><SourceEditor path={path} value={source} language="plaintext" theme={monacoTheme()} onChange={onChange} options={{ automaticLayout: true, minimap: minimapOptions(true), fontSize: 12 }} /></div>
  </div>;

  if (mode === "edit" || !root) return <div className="schematic-workspace">
    <div className="output-toolbar"><strong>{title}</strong><span>{path}</span>{toPicture}<button onClick={() => setMode("source")}><Code2 size={13} /> Source</button></div>
    <SchematicCanvas path={path} source={source} pdk={pdk} onChange={onChange} onOpenSource={() => setMode("source")} onOpenNative={onOpenNative} />
  </div>;

  return <div className="schematic-workspace">
    <div className="output-toolbar"><strong>{title}</strong><span>{path}</span>{toDrawing}{shown?.url && <button onClick={() => void runXschem()}><RefreshCw size={13} /> Refresh saved</button>}<button title="Smaller" onClick={() => setZoom((value) => Math.max(25, (value || 100) - 25))}><Minus size={13} /></button><span>{zoom ? `${zoom}%` : "Fit"}</span><button title="Larger" onClick={() => setZoom((value) => Math.min(400, (value || 75) + 25))}><Plus size={13} /></button><button onClick={() => setZoom(0)}><Maximize2 size={13} /> Fit</button><button onClick={() => setMode("source")}><Code2 size={13} /> Source</button></div>
    {shown?.url && (older || unsaved) && <div className="schematic-text-only" role="status"><span>{unsaved ? "The sheet has changes that are not saved, so they are not in this picture. Save, then draw it again." : "The sheet changed after this picture was made."}</span>{!unsaved && <button type="button" onClick={() => void runXschem()}>Draw it again</button>}</div>}
    <div className="schematic-scroll">{shown?.url
      ? <img src={shown.url} alt="Analog circuit schematic" style={zoom ? { width: `${zoom}%` } : { width: "auto", maxWidth: "100%", maxHeight: "100%" }} />
      : <div className="schematic-consent">
        <strong>Rendering runs code from this project</strong>
        <p>Xschem runs Tcl code that the schematic, its symbols or the project&apos;s xschemrc can contain. Render only a project you trust. The page <b>Drawing</b> shows the circuit without running anything.</p>
        {unsaved && <p>Xschem draws the saved file. The changes on the screen are not saved yet.</p>}
        {shown?.error && <p role="alert">{shown.error}</p>}
        <button className="primary" onClick={() => void runXschem()} disabled={shown?.busy}><Play size={13} /> {shown?.busy ? "Rendering…" : "Run Xschem and render"}</button>
      </div>}</div>
  </div>;
}
