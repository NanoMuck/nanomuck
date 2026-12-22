import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, FileText, ListTree, MousePointer2 } from "lucide-react";
import { Popover } from "../ui";
import { whenTitle } from "../ide/dates";
import { inDesktopApp } from "../ide/desktop";
import { KIND_NAME, clipRaw, isCompact, listPlacement, probePlacement, sizeWords, viewerLine, type ViewerInfo, type ViewerKind } from "../layout/viewers";
import { PanelTools } from "./PanelTools";
import { FileLocation } from "./FileLocation";
import "./viewer-document.css";

/**
 * One contract for every viewer (docs/UI_DESIGN_V2.md section 1, "Viewers are documents"): the layout viewer, the waveform
 * viewers, evidence and reports, the schematic, the netlist and the native tool all sit in a `ViewerDocument`.
 *
 * - The tools of the viewer (zoom, fit, ...) are `PanelTools`, so they live in the tab strip; the document adds three of
 *   its own at the right end of the strip: Cross-probe (a toggle, where signals can be probed), Raw output (always), and
 *   the (i) that holds run, file and time on one line. There is no toolbar and no title row in the body.
 * - A list (layers, signals) is a `ViewerList`: beside the drawing, collapsible, and a popover from the strip when the
 *   document is under 480 px wide.
 * - The document is a tab of the centre region; `TileWorkspace` opens it Expanded when the centre cannot give it 360 x 240.
 */

interface ViewerState { width: number; placement: "beside" | "popover"; id: string | undefined; /** Where the strip tools of the viewer go: before the tools of the document, so the focus order is the order on screen. */ tools: HTMLElement | null; /** Adds a viewer's own help to the document's (i); the result takes it away. */ addInfo(get: () => ReactNode): () => void }
const ViewerContext = createContext<ViewerState | null>(null);

/** True in a document too narrow for words on its strip tools: the tools show their icons (they keep their names). Outside a document: false. */
export function useViewerCompact(): boolean {
  const viewer = useContext(ViewerContext);
  return viewer ? isCompact(viewer.width) : false;
}

/** The cross-probe toggle of the strip. The app owns it: a signal chosen in one viewer is looked up in the saved design, and the references open in that document. */
export interface ProbeState {
  enabled: boolean;
  signal: string | null;
  /** The document the signal was chosen in; its references show there and nowhere else. */
  source: string | null;
  toggle(): void;
  select(signal: string, source: string): void;
  references(signal: string): ReactNode;
}
export const ProbeContext = createContext<ProbeState | null>(null);

/** The handler a viewer gives its signal names and net buttons: undefined while cross-probe is off, so nothing looks clickable that does nothing. */
export function useProbeSelect(documentId: string | undefined): ((signal: string) => void) | undefined {
  const probe = useContext(ProbeContext);
  return probe?.enabled && documentId ? (signal: string) => probe.select(signal, documentId) : undefined;
}

/** What "Raw output" shows: the output as the tool wrote it, or one sentence on why there is no text. */
export interface ViewerRaw {
  text?: string | null;
  note?: string;
  /** The file's own address, for a browser: "Open the file" there downloads it. */
  href?: string;
  /** The file in its project: the desktop app says where it is on this PC, as a link opens nothing there. */
  place?: { root: string; path: string };
  /** Called when the raw view is opened: a viewer that did not read the text reads it then. */
  onShow?: () => void;
}

function useElementWidth(ref: { current: HTMLElement | null }): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const read = () => setWidth(Math.round(element.getBoundingClientRect().width));
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

function RawOutput({ raw, file }: { raw: ViewerRaw; file: string }) {
  const shown = raw.text ? clipRaw(raw.text) : null;
  const desktop = inDesktopApp();
  return <div className="viewer-raw" role="region" aria-label="Raw output">
    <p className="viewer-raw-head">
      <span>{shown ? <>The output as written, <code>{file}</code></> : raw.note ?? "This output has no text form."}</span>
      {desktop ? raw.place && <span>The file is at: <FileLocation {...raw.place} /></span> : raw.href && <a href={raw.href} target="_blank" rel="noreferrer">Open the file</a>}
    </p>
    {shown && <pre tabIndex={0} aria-label={`Raw output of ${file}`}>{shown.text}</pre>}
    {shown?.clipped && <p className="viewer-raw-clip" role="status">Showing the first {sizeWords(shown.text.length)} of {sizeWords(shown.total)}.</p>}
  </div>;
}

export function ViewerDocument({ id, kind, info, raw, probeable = false, children }: {
  /** The panel id of the document; the cross-probe references of a signal chosen here open here. */
  id?: string;
  kind: ViewerKind;
  info: ViewerInfo;
  raw: ViewerRaw;
  /** Signals or nets in this viewer can be cross-probed: the strip shows the toggle. */
  probeable?: boolean;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const width = useElementWidth(root);
  const probe = useContext(ProbeContext);
  const [showRaw, setShowRaw] = useState(false);
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const compact = isCompact(width);
  const [more, setMore] = useState<(() => ReactNode) | null>(null);
  const addInfo = useCallback((get: () => ReactNode) => {
    setMore(() => get);
    return () => setMore((now: (() => ReactNode) | null) => (now === get ? null : now));
  }, []);
  const probing = probeable && probe?.enabled === true;
  const own = probing && probe.signal !== null && probe.source !== null && probe.source === id;
  return <ViewerContext.Provider value={{ width, placement: listPlacement(width), id, tools, addInfo }}>
    <div ref={root} className="viewer-doc" role="group" aria-label={`${KIND_NAME[kind]} viewer, ${info.file}`} data-kind={kind} data-list={listPlacement(width)}>
      <PanelTools>
        <span className="viewer-tools-slot" ref={setTools} />
        {probeable && probe && <button type="button" className="viewer-toggle" aria-pressed={probe.enabled} aria-label="Cross-probe" title={probe.enabled ? "Cross-probe is on: choose a signal to find it in the design" : "Cross-probe: find a chosen signal in the design"} onClick={probe.toggle}><MousePointer2 size={14} aria-hidden="true" />{compact ? null : " Cross-probe"}</button>}
        <button type="button" className="viewer-toggle" aria-pressed={showRaw} aria-label="Raw output" title={showRaw ? "Back to the viewer" : "Show the output as the tool wrote it"} onClick={() => { if (!showRaw) raw.onShow?.(); setShowRaw(value => !value); }}><FileText size={14} aria-hidden="true" />{compact ? null : " Raw output"}</button>
        <Popover label="Run, file and time" className="strip-btn" panel={more !== null}><span className="viewer-line" title={whenTitle(info.time)}>{viewerLine(info)}</span>{more ? <LateInfo get={more} /> : null}</Popover>
      </PanelTools>
      <div className="viewer-main" data-probe={probing ? probePlacement(width) : undefined}>
        <div className="viewer-body" hidden={showRaw}>{children}</div>
        {showRaw && <RawOutput raw={raw} file={info.file} />}
        {probing && probe && <div className="viewer-probe" role="region" aria-label="Cross-probe">
          {own && probe.signal !== null ? probe.references(probe.signal) : <p className="viewer-probe-hint">Choose a signal name to find it in the design.</p>}
        </div>}
      </div>
    </div>
  </ViewerContext.Provider>;
}

/** Reads its content when it is drawn, that is each time the popover opens. */
function LateInfo({ get }: { get: () => ReactNode }) {
  return <>{get()}</>;
}

/**
 * A viewer's help goes into the (i) of the document around it, so that the header has one (i). True when there is such a
 * document; false means the viewer shows its own.
 */
export function useViewerInfo(info: ReactNode): boolean {
  const viewer = useContext(ViewerContext);
  const latest = useRef(info);
  latest.current = info;
  const add = viewer?.addInfo;
  useEffect(() => add?.(() => latest.current), [add]);
  return viewer !== null;
}

/**
 * The tools of a viewer, in the strip: before the tools of the document (Cross-probe, Raw output, the (i)), in the DOM as on screen.
 * Outside a viewer document (a unit test, a dialog) they fall back to `PanelTools`.
 */
export function ViewerTools({ children }: { children?: ReactNode }) {
  const viewer = useContext(ViewerContext);
  if (!viewer) return <PanelTools>{children}</PanelTools>;
  return viewer.tools ? createPortal(children, viewer.tools) : null;
}

/**
 * A list that belongs to a viewer (the 31 layers, the signals of an analog plot). Beside the drawing it can be collapsed to a
 * thin rail; in a document under 480 px wide it is a popover from the strip, so the drawing keeps the room. It never takes
 * its height from the drawing: the list has a minimum of its own (viewer-document.css), so it cannot collapse to nothing.
 */
export function ViewerList({ label, count, children }: { label: string; count?: string; children: ReactNode }) {
  const viewer = useContext(ViewerContext);
  const [open, setOpen] = useState(true);
  if ((viewer?.placement ?? "beside") === "popover") {
    return <ViewerTools>
      <Popover panel label={label} className="viewer-list-trigger" trigger={<><ListTree size={14} aria-hidden="true" /> {label}</>}>
        {count ? <p className="viewer-list-count viewer-list-popcount">{count}</p> : null}
        <div className="viewer-list-body">{children}</div>
      </Popover>
    </ViewerTools>;
  }
  return <aside className="viewer-list" aria-label={label} data-open={open ? "true" : "false"}>
    <div className="viewer-list-head">
      {open && <><strong>{label}</strong>{count && <span className="viewer-list-count">{count}</span>}</>}
      <button type="button" className="viewer-list-toggle" aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} ${label.toLowerCase()}`} title={`${open ? "Hide" : "Show"} ${label.toLowerCase()}`} onClick={() => setOpen(value => !value)}>
        {open ? <ChevronRight size={14} aria-hidden="true" /> : <ChevronLeft size={14} aria-hidden="true" />}
      </button>
    </div>
    {open && <div className="viewer-list-body">{children}</div>}
  </aside>;
}

/** The panel id of the editor document; a signal chosen in a file viewer opens its references there. */
export const EDITOR_DOCUMENT_ID = "design";

/** A project file shown by a viewer instead of the editor (an analog result, a netlist, a schematic): the same document chrome inside the editor's tab. */
export function FileViewerDocument({ path, kind, source, children }: {
  path: string; kind: ViewerKind; source: string;
  children: (probe: ((signal: string) => void) | undefined) => ReactNode;
}) {
  const probe = useProbeSelect(EDITOR_DOCUMENT_ID);
  return <ViewerDocument id={EDITOR_DOCUMENT_ID} kind={kind} info={{ file: path }} raw={{ text: source }} probeable={kind === "analog"}>{children(probe)}</ViewerDocument>;
}
