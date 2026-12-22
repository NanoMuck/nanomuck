import { DrcFindingsList } from "./DrcFindingsPanel";
import { monacoTheme } from "../ide/theme";
import Editor, { type OnMount } from "@monaco-editor/react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ExternalLink, Maximize2, Minus, Plus } from "lucide-react";
import { buildDatabase, buildLayout } from "../ide/buildOutput";
import { outputPanelId } from "../ide/commands";
import { isLayoutPath, outputKind, type ViewerKind } from "../layout/viewers";
import { api } from "../api/client";
import { analogRunProps, projectViewStore, runViewKey, runViewPath } from "../wave/integration/projectStore";
import type { WaveFocusRequest } from "../wave/model/types";
import type { DrcFinding, EvidenceSelector, Job, JobArtifact, RunEvidence } from "../types";
import { languageForPath } from "../project/tree";
import { EVIDENCE_ONLY } from "../ide/evidence";
import { EvidenceHeader } from "./EvidenceHeader";
import { WaveformViewer } from "./WaveformViewer";
import { AnalogWaveformViewer } from "./AnalogWaveformViewer";
import { MappedNetlistViewer } from "./MappedNetlistViewer";
import { usePictureZoom } from "./FileViewers";
import type { WaveSignal } from "./SignalToAnalogDialog";
import { MonteCarloViewer } from "./MonteCarloViewer";
import { GdsViewer } from "./GdsViewer";
import { ViewerDocument, ViewerTools, useProbeSelect, useViewerCompact, type ViewerRaw } from "./ViewerDocument";
import { ErrorState, Loading } from "../ui";
import { outputFolder, shortRunName } from "../ide/runName";
import { projectFilePath } from "../ide/desktop";
import { minimapOptions } from "../editor/minimap";

/** Beside "Open KLayout" of a finished chip: the same chip with its cells, wires and timing. */
function OpenDatabase({ onOpen }: { onOpen: () => void }) {
  const compact = useViewerCompact();
  return <ViewerTools><button type="button" aria-label="Open in OpenROAD" title="Open this chip in OpenROAD, with its cells and its timing" onClick={onOpen}><ExternalLink size={13} aria-hidden="true" />{compact ? null : " Open in OpenROAD"}</button></ViewerTools>;
}

/** `evidence` is set when the output was opened from a finding (Open evidence): the header and the line to highlight. */
export interface OutputTarget { job: Job; artifact: JobArtifact; evidence?: RunEvidence; /** Opens in the second centre column (Split right, Compare). */ beside?: boolean;
  /** INT-02: the waveform opens at this time (a failure); a new id applies again. */ focus?: WaveFocusRequest;
  /** A run opened this by itself: it joins the tabs behind the user's work. */ background?: boolean }

/** Largest output the IDE loads into its viewers; bigger files are described instead. */
export const VIEWER_LIMIT_BYTES = 64 * 1024 * 1024;
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** The address of the picture a build made of its finished chip file; none for every other layout of the run. */
export function layoutPicture(job: Pick<Job, "id" | "artifacts">, layout: Pick<JobArtifact, "path">): string | undefined {
  const folder = /^(.*\/final\/)gds\/[^/]+$/.exec(layout.path)?.[1];
  const chips = job.artifacts.filter((one) => folder && one.path.startsWith(`${folder}gds/`) && isLayoutPath(one.path));
  const picture = chips.length === 1 && job.artifacts.find((one) => one.path === `${folder}layout-preview.png`);
  return picture ? api.browserUrl(api.artifactUrl(job.id, picture.path)) : undefined;
}

export const isFstName = (name: string) => name.toLowerCase().endsWith(".fst");


/** "Raw output" of a waveform: the viewer reads bytes by URL, so the text is read only when asked for, up to the text limit. */
export function useWaveRaw(url: string, name: string, file: Pick<ViewerRaw, "href" | "place">): ViewerRaw {
  const [read, setRead] = useState<{ url: string; text?: string; note?: string } | null>(null);
  const asked = useRef<string | null>(null);
  if (isFstName(name)) return { note: "This file is binary and has no text form.", ...file };
  const onShow = () => {
    if (asked.current === url) return;
    asked.current = url;
    setRead({ url, note: "The file is still loading." });
    void fetch(url).then(async (response) => {
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
      const size = Number(response.headers.get("content-length") ?? "0");
      if (size <= VIEWER_LIMIT_BYTES) return { url, text: await response.text() };
      void response.body?.cancel();
      return { url, note: `${name} is ${formatBytes(size)}, over the ${formatBytes(VIEWER_LIMIT_BYTES)} the IDE loads.` };
    }).then(setRead).catch((reason: unknown) => { asked.current = null; setRead({ url, note: `The file could not be read: ${reason instanceof Error ? reason.message : String(reason)}` }); });
  };
  const current = read?.url === url ? read : null;
  return { text: current?.text, note: current?.note, ...file, onShow };
}

export function OutputViewer({ target, onOpenNative, onFinding, onProbe, onOpenEvidence, constraintLink, onOpenSource, descriptorPath, netlist, onSetupTools, onUseInAnalog }: {
  /** Takes a signal of a recorded simulation into a circuit. */ onUseInAnalog?: (signal: WaveSignal) => void;
  /** The file of the project that a failed build's error names. */ onOpenSource?: (file: string, line: number | null) => void;
  /** Opens the layout at a rule finding. */ onFinding?: (gds: string, finding: DrcFinding) => void;
  /** INT-07: the way to the tool setup from the viewer's "GTKWave is not installed" state. */ onSetupTools?: () => void; target: OutputTarget; /** The open project's file, for the GDS viewer. */ descriptorPath: string; /** Its circuit file: runs of a drawing were recorded with this name before. */ netlist?: string; onOpenNative?: (tool: "klayout" | "openroad" | "yosys" | "gtkwave", path: string, focus?: string) => void | Promise<unknown>; onProbe?: (signal: string) => void; /** Evidence of another failed finding of the same run, from the evidence header. */ onOpenEvidence?: (jobId: string, selector: EvidenceSelector) => void; /** Where the clock this finding was measured against is edited, if the finding is about timing. */ constraintLink?: (evidence: RunEvidence) => { label: string; open: () => void } | null }) {
  const { job, artifact, evidence } = target;
  const documentId = outputPanelId(`${job.id}:${artifact.path}`);
  const chosen = useProbeSelect(documentId);
  /** Signal names are clickable while the strip's Cross-probe toggle is on (an explicit handler overrides it). */
  const probe = onProbe ?? chosen;
  // Digital waveforms (VCD, and FST which only shows its own state) are never fetched as text: the viewer's engine reads the URL.
  const isFst = isFstName(artifact.name);
  const isWave = isFst || artifact.mediaType === "application/vnd.vcd" || artifact.name.toLowerCase().endsWith(".vcd");
  const url = api.artifactUrl(job.id, artifact.path);
  // PER-01: the view belongs to the artifact's path in the project, never to the job, so a re-run finds it again.
  const waveSource = useMemo(() => ({
    url, name: artifact.name, key: runViewKey(job, artifact.path),
    ...(job.benchId ? { formerKey: runViewKey({ ...job, benchId: null }, artifact.path) } : {}),
  }), [url, artifact.name, artifact.path, job]);
  const waveViews = useMemo(() => projectViewStore(job.projectRoot), [job.projectRoot]);
  /** The output outside the viewer: its URL for a browser and its place in the project. A running build's `live/` files have none yet. */
  const file: Pick<ViewerRaw, "href" | "place"> = { href: api.browserUrl(url), place: artifact.path.startsWith("live/") ? undefined : { root: job.projectRoot, path: artifact.path } };
  const waveRaw = useWaveRaw(url, artifact.name, file);
  const isAnalogWave = artifact.mediaType.includes("profile=waveform") || artifact.name === "waveforms.csv";
  const [otherRuns, setOtherRuns] = useState<Job[]>([]);
  useEffect(() => {
    if (!isAnalogWave) return;
    let left = false;
    // Without the list the run's own files are offered.
    void api.listJobs(job.projectRoot, { logs: 0 }).then(runs => { if (!left) setOtherRuns(runs); }, () => undefined);
    return () => { left = true; };
  }, [isAnalogWave, job.id, job.projectRoot]);
  // AXS-05, AXS-09, PER-01: an analog result brings its phase file, the waveform files it can be laid over and its view key.
  const analogRun = useMemo(() => analogRunProps(job, artifact.path, otherRuns), [job, artifact.path, otherRuns]);
  // Like a .vcd, an analog result is read by the viewer's engine from its URL: no text in the host and no text size limit.
  const analogSource = useMemo(() => ({ url, name: artifact.name, key: runViewPath(job, artifact.path) }), [url, artifact.name, artifact.path, job]);
  const isMappedNetlist = artifact.name.endsWith(".nl.v");
  const isImage = artifact.mediaType.startsWith("image/");
  /** The rule findings of a build or a layout check are a list with places, not a page of XML. */
  const isFindings = Boolean(onFinding) && /\.lyrdb$/i.test(artifact.name) && /^(asic|layout)-[0-9a-f]{12}$/.test(job.id);
  const isText = !isFindings && (artifact.mediaType.startsWith("text/") || artifact.mediaType.startsWith("application/json") || artifact.mediaType === "application/xml" || /\.(json|v|sv|lef|sdc|txt|log|rpt|xml|lyrdb)$/i.test(artifact.name));
  const [content, setContent] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [tooLarge, setTooLarge] = useState<number | null>(null);
  const picture = usePictureZoom({ width: "100%" }, 500);
  const [brokenPicture, setBrokenPicture] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setContent(""); setError(null); setTooLarge(null); picture.fit(); setBrokenPicture(false);
    if (isWave || isAnalogWave || isFindings || !isText) return;
    const controller = new AbortController();
    void fetch(url, { signal: controller.signal }).then((response) => {
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
      // Read the size before the body: a multi-GB waveform would exhaust the viewer.
      const size = Number(response.headers.get("content-length") ?? "0");
      if (size > VIEWER_LIMIT_BYTES) { setTooLarge(size); controller.abort(); return null; }
      return response.text();
    }).then((text) => { if (text !== null) setContent(text); }).catch((reason: unknown) => {
      if ((reason as { name?: string }).name !== "AbortError") setError(reason instanceof Error ? reason.message : "Could not load output");
    });
    return () => controller.abort();
  }, [attempt, isAnalogWave, isText, isWave, url]);

  // Open evidence: the line the tool's output names is shown highlighted and scrolled into view. Only an exact line is ever
  // marked; with none the report simply opens at the top (the header says so).
  const editorHandle = useRef<Parameters<OnMount> | null>(null);
  const markedLine = useRef<{ clear: () => void } | null>(null);
  const [editorReady, setEditorReady] = useState(0);
  const evidenceLine = evidence?.line.confidence === "exact" && evidence.report?.path === artifact.path ? evidence.line.number : null;
  useEffect(() => {
    markedLine.current?.clear();
    markedLine.current = null;
    const handle = editorHandle.current;
    if (!handle || evidenceLine === null) return;
    const [editor, monaco] = handle;
    // The line is linked to the clock it was measured against: hover says it, the header's button opens it.
    const clock = evidence?.constraintRelevant ? evidence.constraint : null;
    markedLine.current = editor.createDecorationsCollection([{
      range: new monaco.Range(evidenceLine, 1, evidenceLine, 1),
      options: { isWholeLine: true, className: "evidence-line", linesDecorationsClassName: "evidence-line-gutter",
        ...(clock ? { hoverMessage: { value: `Clock constraint: \`${clock.text}\` (${clock.file.split("/").at(-1)}${clock.line ? `, line ${clock.line}` : ""})` } } : {}) },
    }]);
    editor.setPosition({ lineNumber: evidenceLine, column: 1 });
    // The tile may still be laying out when the editor mounts: scroll now and once more on the next frame.
    editor.revealLineInCenter(evidenceLine);
    const frame = window.requestAnimationFrame(() => { editor.layout(); editor.revealLineInCenter(evidenceLine); });
    return () => window.cancelAnimationFrame(frame);
  }, [evidence, evidenceLine, editorReady]);
  const goToLine = () => {
    const handle = editorHandle.current;
    if (!handle || evidenceLine === null) return;
    handle[0].setPosition({ lineNumber: evidenceLine, column: 1 });
    handle[0].revealLineInCenter(evidenceLine);
    handle[0].focus();
  };

  // Every output is a viewer document: the strip carries the viewer's tools, Cross-probe where signals exist, Raw output, and the (i) with run, file and time.
  const kind: ViewerKind = evidence && artifact.mediaType === EVIDENCE_ONLY ? "evidence" : outputKind(artifact, Boolean(evidence));
  // An earlier run is read under a view id: the person is told the saved run's own id.
  const shownId = job.runId ?? job.id;
  // Many files of a run share one name: the (i) also says the step and corner folder this one came from.
  const folder = outputFolder(artifact.path);
  const info = { run: job.runName ? `${shortRunName(job.runName)} (${shownId})` : shownId, file: folder ? `${artifact.name} (${folder})` : artifact.name, time: job.completedAt ?? job.startedAt ?? job.createdAt };
  const show = (node: ReactNode, raw: ViewerRaw, probeable = false) => <ViewerDocument id={documentId} kind={kind} info={info} raw={raw} probeable={probeable}>{node}</ViewerDocument>;
  const binary: ViewerRaw = { note: "This file is binary and has no text form.", ...file };

  const header = evidence && <EvidenceHeader evidence={evidence} onOpenEvidence={onOpenEvidence} constraintLink={constraintLink?.(evidence)} onOpenSource={onOpenSource} onGoToLine={evidenceLine === null ? undefined : goToLine} />;
  if (evidence && artifact.mediaType === EVIDENCE_ONLY) return show(<div className="output-evidence-only">{header}</div>,
    { text: evidence.message ?? null, note: evidence.messageNote ?? "No message was recorded for this finding." });
  if (tooLarge !== null) return show(<div className="output-message"><strong>{artifact.name} is {formatBytes(tooLarge)}: too large to show here</strong>
    <span>The IDE displays outputs up to {formatBytes(VIEWER_LIMIT_BYTES)}. Open the file with a dedicated tool.</span>
    <code>{artifact.path}</code></div>, { note: `${artifact.name} is ${formatBytes(tooLarge)}, over the ${formatBytes(VIEWER_LIMIT_BYTES)} the IDE loads.`, ...file });
  if (error) return show(<div className="output-message"><ErrorState what="Output could not be loaded" impact={error === "Failed to fetch" ? "The daemon stopped sending the file (connection lost, or the file is very large)." : error}
    next="The file stays on disk; try again." raw={artifact.path} onRetry={() => setAttempt(value => value + 1)} /></div>,
    { note: `The file could not be read: ${error}`, ...file });
  if (isWave) return show(<WaveformViewer onUseInAnalog={onUseInAnalog && job.kind === "simulation" ? signal => onUseInAnalog({ ...signal, job: job.id, artifactPath: artifact.path }) : undefined} src={waveSource} project={job.projectRoot} viewStore={waveViews} focus={target.focus} onProbe={probe} onSetupTools={onSetupTools} onOpenNative={onOpenNative ? () => onOpenNative("gtkwave", artifact.path) : undefined} />, waveRaw, true);
  if (isAnalogWave) return show(<AnalogWaveformViewer {...analogRun} formerBench={job.kind === "analog_simulation" ? netlist : undefined} src={analogSource} project={job.projectRoot} viewStore={waveViews} onProbe={probe} />, waveRaw, true);
  if (isText && !content) return show(<div className="output-text"><Loading label={`Loading ${artifact.name}…`} rows={6} /></div>, { note: "The file is still loading.", ...file });
  if (isMappedNetlist) return show(<MappedNetlistViewer source={content} onOpenNative={onOpenNative ? (focus) => onOpenNative("yosys", artifact.path, focus) : undefined} />, { text: content, ...file });
  if (artifact.name === "monte-carlo.json") return show(<MonteCarloViewer source={content} />, { text: content, ...file });
  // A picture that cannot load would show only the browser's broken icon.
  if (isImage && brokenPicture) return show(<div className="output-message"><ErrorState what={`${artifact.name} could not be shown`}
    impact="The picture may be missing or damaged, or the service did not send it." next={`The file is at ${file.place ? projectFilePath(job.projectRoot, artifact.path) : artifact.path}`}
    onRetry={() => setAttempt(value => value + 1)} /></div>, binary);
  if (isImage) return show(<div className="layout-workspace">
    <ViewerTools>
      <button type="button" aria-label="Zoom out" title="Zoom out" onClick={picture.zoomOut}><Minus size={13} aria-hidden="true" /></button>
      <span className="strip-status" aria-live="polite">{picture.label}</span>
      <button type="button" aria-label="Zoom in" title="Zoom in" onClick={picture.zoomIn}><Plus size={13} aria-hidden="true" /></button>
      <button type="button" aria-label="Fit to window" title="Fit to window" onClick={picture.fit}><Maximize2 size={13} aria-hidden="true" /></button>
    </ViewerTools>
    <div className="layout-scroll"><img key={attempt} src={api.browserUrl(url)} alt="ASIC layout" {...picture.image} onError={() => setBrokenPicture(true)} /></div>
  </div>, binary);
  const textEditor = <Editor value={content} language={languageForPath(artifact.name)} theme={monacoTheme()} options={{ readOnly: true, minimap: minimapOptions(!evidence), stickyScroll: { enabled: false }, guides: { indentation: false }, automaticLayout: true, fontSize: 12, lineHeight: 19, wordWrap: "off" }}
    onMount={(editor, monaco) => { editorHandle.current = [editor, monaco]; setEditorReady(value => value + 1); }} />;
  if (isFindings) return show(<div className="output-text output-findings drc-findings"><DrcFindingsList descriptorPath={descriptorPath} job={job.id} onOpen={onFinding!} /></div>, binary);
  if (isText && evidence) return show(<div className="output-text evidence-view">{header}<div className="evidence-editor">{textEditor}</div></div>, { text: content, ...file });
  if (isText) return show(<div className="output-text">{textEditor}</div>, { text: content, ...file });
  // The real GDSII, drawn from the file itself; native KLayout stays one button away.
  const database = buildLayout(job)?.path === artifact.path ? buildDatabase(job) : undefined;
  if (isLayoutPath(artifact.name)) return show(<><GdsViewer descriptorPath={descriptorPath} path={artifact.path} title={artifact.name} preview={layoutPicture(job, artifact)} onOpenNative={onOpenNative ? () => onOpenNative("klayout", artifact.path) : undefined} />{database && onOpenNative && <OpenDatabase onOpen={() => void onOpenNative("openroad", database.path)} />}</>, binary);
  const nativeTool = artifact.name.endsWith(".odb") ? "openroad" : null;
  return show(<div className="output-message"><strong>{artifact.name}</strong><span>NanoMuck cannot show this kind of file.</span>{nativeTool && onOpenNative && <button onClick={() => onOpenNative(nativeTool, artifact.path)}>Open in native {nativeTool} inside IDE</button>}<code>{artifact.path}</code></div>, binary);
}
