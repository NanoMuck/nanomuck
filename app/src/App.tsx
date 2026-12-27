import { TopBar } from "./components/TopBar";
import "./components/workspace-shell.css";
import { menuEntries } from "./components/appMenuEntries";
import { TileWorkspace, WorkspaceTile, type TileMark, type WorkspaceHandle } from "./components/TileWorkspace";
import { hasSavedLayout, layoutKey, legacyLayoutKey } from "./layout/regions";
import { PanelTools } from "./components/PanelTools";
import { RuntimeStatusItem } from "./components/RuntimeStatusItem";
import { editorTabTitle } from "./ide/editorTab";
import type { MenuEntry } from "./ui/Menu";
import { Chip } from "./ui/Chip";
import { NumberInput, useNumberProblems } from "./ui/NumberInput";
import { modalOpen } from "./ui/Modal";
import { RunReview } from "./components/RunReview";
import { SwitchedPanel } from "./components/SwitchedPanel";
import { ProjectSetupWizard } from "./components/ProjectSetupWizard";
import { type StarterPlan, valuesGone } from "./ide/projectStarter";
import { starterDocs } from "./ide/starterDocs";
import { DesignHealthPanel } from "./components/DesignHealthPanel";
import { Box, CircleDot, FilePlus2, FolderOpen, GraduationCap, Play, Plus, RefreshCw, Save, Settings, X, CircleX, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { flushSync } from "react-dom";
import { api, earlierRunJob, HTTP_BASE, ownLostSave, WS_URL } from "./api/client";
import { NO_SERVICE } from "./api/endpoints";
import { alreadyBuilding, fileChanged, RequestError, timingFileInTheWay } from "./api/requestError";
import { GdsViewer } from "./components/GdsViewer";
import { AnalogWorkbench, openAnalysisSettings } from "./components/AnalogWorkbench";
import { LayoutStart } from "./components/LayoutStart";
import { CircuitChoice } from "./components/CircuitChoice";
import { AnalogWaveformViewer } from "./components/AnalogWaveformViewer";
import { projectViewStore } from "./wave/integration/projectStore";
import { CharacterizationPanel } from "./components/CharacterizationPanel";
import type { ProjectTemplate } from "./templates";
import { CrossProbePanel } from "./components/CrossProbePanel";
import { FileTree } from "./components/FileTree";
import { EmbeddedToolViewer } from "./components/EmbeddedToolViewer";
import { FlowPanel, waitsFor, type PhysicalSettings } from "./components/FlowPanel";
import { LayoutEditor } from "./components/LayoutEditor";
import { MappedNetlistViewer } from "./components/MappedNetlistViewer";
import { OutputViewer, type OutputTarget } from "./components/OutputViewer";
import { nativeOpener, openNetlist } from "./ide/earlierRuns";
import { AskDialog } from "./components/AskDialog";
import { ProjectRepairDialog } from "./components/ProjectRepairDialog";
import { FileUseNote } from "./components/FileUseNote";
import { TrashDialog } from "./components/TrashDialog";
import { TrashList } from "./components/TrashList";
import { failureAtTime } from "./wave/integration/FailureAction";
import { ProjectWaveViewer } from "./components/ProjectWaveViewer";
import { loadBudget, setCurrentBudget } from "./wave/worker/cache";
import { RuntimeSetupPanel } from "./components/RuntimeSetupPanel";
import { SetupEndNotice } from "./components/SetupEndNotice";
import { setupIsActive } from "./ide/setupSteps";
import { useSetupWatch } from "./runtime/useSetupWatch";
import { ReadinessOverlay, ReadinessPanel, SetupBanner, useReadiness } from "./components/ReadinessPanel";
import { DiagnosticsOverlay, DiagnosticsPanel, type DiagnosticsFocus } from "./components/DiagnosticsPanel";
import { ProjectTrustDialog } from "./components/ProjectTrustDialog";
import { StartQuestionDialog } from "./components/StartQuestionDialog";
import { TabSign } from "./components/TabSign";
import { TestDialog } from "./components/TestDialog";
import { TokenNotice } from "./components/TokenNotice";
import { UpdateStatusChip, useUpdates } from "./components/UpdateSettings";
import type { ReadinessAction } from "./ide/readiness";
import { DesignSuitePanel } from "./components/DesignSuitePanel";
import { SignalToAnalogDialog, type WaveSignal } from "./components/SignalToAnalogDialog";
import { withIncludeLine } from "./ide/signalHandoff";
import { BundleImportDialog } from "./components/BundleImportDialog";
import { LockRefusalDialog, type RefusedStart } from "./components/LockRefusalDialog";
import { ask, useQuestion, type Question } from "./ide/ask";
import { domainOfFile } from "./ide/domainOfFile";
import { marksOf } from "./editor/marks";
import { failurePlace } from "./ide/failurePlace";
import { verdictOf } from "./ide/resultWords";
import { LAYOUT_RUNS, LAYOUT_RUN_ORDER, layoutChecked, layoutRunOf, type LayoutRun } from "./ide/layoutRuns";
import { drawingQuestion, hasDrawing } from "./ide/drawingQuestion";
import { chooseCircuit, chosenCircuit, isCircuit, isDrawing, isRunCopy, simulatedCircuit } from "./ide/simulatedCircuit";
import { uncheckedLayout } from "./ide/uncheckedLayout";
import { ClockKept, clocksBeforeBuild, equalClocks, saveWithClock, setClock, type ClockHost } from "./ide/clockChange";
import { closer, minutesSince, runQuestion, type Closing } from "./ide/closing";
import { settingsBeforeBuild, type BuildStart } from "./ide/openSettings";
import { unsavedWork, useUnsavedWork } from "./ide/unsaved";
import { windowTitle } from "./ide/windowTitle";
import { PROJECT_ENDINGS } from "./ide/projectFile";
import { daemonUpdates } from "./api/updatesClient";
import { closeDesktopWindow, showInFolder } from "./ide/desktop";
import { showSaved, watchSavedFiles } from "./ide/savedFiles";
import { mayBeStarting } from "./api/openStarts";
import { isRun, isTool, sameFolder, useRunningWork, wholeWork } from "./ide/runningWork";
import { linuxToolsMissing } from "./ide/sharing";
import { isToolchainRefusal, refusalHeadline, toolLabel } from "./ide/toolchain";
import { HANDOFF_TITLE, RtlHandoffPanel } from "./components/RtlHandoffPanel";
import { ProjectSettingsPanel } from "./components/ProjectSettingsPanel";
import { ExperimentsPanel } from "./components/ExperimentsPanel";
import { StepInspector } from "./components/StepInspector";
import { TinyTapeoutPanel } from "./components/TinyTapeoutPanel";
import { WaferSpacePanel } from "./components/WaferSpacePanel";
import { Dashboard } from "./components/Dashboard";
import { MicrofabricationPanel } from "./components/MicrofabricationPanel";
import { ResultsBrowser } from "./components/ResultsBrowser";
import { ToolGuide } from "./components/ToolGuide";
import { UnaskedTool } from "./components/UnaskedTool";
import { RunOutputPanel } from "./components/RunOutputPanel";
import { PipelinePanel } from "./components/PipelinePanel";
import { InferenceLab } from "./components/InferenceLab";
import { LearningWorkbench } from "./components/LearningWorkbench";
import { TourStrip } from "./components/TourStrip";
import { tour } from "./learning/tourStore";
import type { TourDialog, TourFacts } from "./learning/tourFacts";
import { nandEngine, nandIntro, nandLessons } from "./learning/nandAdapter";
import { ProblemsDock, type DockTab } from "./components/ProblemsDock";
import { RunCompare, type RunComparison } from "./components/RunCompare";
import type { DrcFinding, EvidenceSelector, Problem, ProjectOverview, ProjectRun, RunEvidence } from "./types";
import { evidenceArtifact, problemSelector } from "./ide/evidence";
import { ProjectMarkdown } from "./components/ProjectMarkdown";
import { DocsReader } from "./components/DocsReader";
import { useDocRequest } from "./ide/docs";
import { BinaryFileNotice, ImageView, isBinaryPath, isImagePath, isLayoutPath, isViewOnlyPath, isWavePath } from "./components/FileViewers";
import { DesignHierarchyPanel, findingsIn } from "./components/DesignHierarchyPanel";
import { ChipGuidePanel } from "./components/ChipGuidePanel";
import { ProcessNodesPanel } from "./components/ProcessNodesPanel";
import { DrcFindingsPanel } from "./components/DrcFindingsPanel";
import { FIRST_SAMPLE, NEW_PROJECT_NAME, nameAfter, StartCard } from "./components/StartCard";
import { TerminalPanel, type TerminalRequest } from "./components/TerminalPanel";
import { CommandPalette } from "./components/CommandPalette";
import { appMenu, executeCommand, findCommand, matchShortcut, openPanel, outputPanelId, paletteEntries, primaryAction, primaryMenu, projectMenu, PANELS, REASON, type CommandArgs, type CommandContext, type CommandRuntime, type CommandState, type PanelHost, type PanelId } from "./ide/commands";
import { asOneRun, askToStop, ofList, stopName, stopRows, type StopRun, stopping } from "./ide/askToStop";
import { inWords, testsInFile } from "./ide/projectTests";
import { laterList, listRuns, runOfList, severalTests, testsOf, type TestListRecord } from "./ide/testList";
import { DEFAULT_STAGE, loadStage, saveStage, stageMarks, type StageId } from "./ide/stages";
import { isEarlierRun, mainOutput, stageRun } from "./ide/stageFocus";
import { outputTitles } from "./ide/outputTabs";
import { clockEdit, clockFits, loadEvidence, nextStep, noteEvidence, TIMING_STEP, type EvidenceSeen } from "./ide/nextStep";
import { showCheckCard } from "./ide/checkWish";
import { nextZoom } from "./ide/preferences";
import { makeProjectsFolder, refusedPlace, suggestedProjectsFolder, type ProjectsFolder } from "./ide/projectFolder";
import { fixesFor, recheckResult, type ProblemFix } from "./ide/problemFixes";
import { projectNameProblem } from "./ide/projectName";
import { buildDatabase, buildLayout, buildOutput, newestChip } from "./ide/buildOutput";
import { keepUnsavedText } from "./ide/unsavedCopy";
import { FileLoaded } from "./ide/fileLoaded";
import { serviceSign } from "./ide/serviceSign";
import { BusySign } from "./components/BusySign";
import { watchWheelZoom } from "./ide/wheelZoom";
import { withEnded } from "./ide/endedRuns";
import { measurable, measureRun, measures, setMeasures, useMeasures, useReached, useSpans } from "./ide/reachedLines";
import { folderOf, forgetRecent, lastFile, noteFile, noteRecent, recentProjects, rememberedProject, rememberProject, startFolder, type RecentProject } from "./ide/lastProject";
import { RecentProjects } from "./components/RecentProjects";
import { RunningStatus } from "./components/RunningStatus";
import { SettingsDialog } from "./components/SettingsDialog";
import { FindInFiles } from "./components/FindInFiles";
import { NameDialog, validateRelativePath } from "./components/NameDialog";
import { AddFilesDialog } from "./components/AddFilesDialog";
import { addedWords, withFiles, withUsedFile, type AddedFile } from "./ide/addFiles";
import { lossSaid, offerSaid, withOffer, type SettingOffer } from "./ide/settingOffers";
import { NotStarted, notStarted } from "./ide/startQuestion";
import { putBack, useLines } from "./ide/fileUses";
import { useGone, useProjectFiles } from "./ide/projectFiles";
import { sameFile, takeOpenedProject, watchOpenedProject } from "./ide/openedProject";
import { damagedProject, type DamagedProject } from "./ide/projectRepair";
import { FileGone } from "./components/FileGone";
import { HelpDialog } from "./components/HelpDialog";
import { EarlyFinding } from "./components/EarlyFinding";
import { MemoryWarning } from "./components/MemoryWarning";
import { NoChipFlow } from "./components/NoChipFlow";
import { ProjectGone } from "./components/ProjectGone";
import { Notice } from "./components/Notice";
import { ChipPlanner } from "./components/ChipPlanner";
import { TimingFileNote } from "./components/TimingFileNote";
import type { TreeAction, TreeMenuTarget } from "./components/FileTree";
import { SideFile, canStandBeside } from "./components/SideFile";
import { loadPreferences, savePreferences, type Preferences } from "./ide/preferences";
import { useVisualUndo, visualUndo } from "./ide/textHistory";
import { THEME_LABELS, applyTheme, monacoTheme, type ThemeName } from "./ide/theme";
import { EditorLoad, SourceEditor, newUndo, revertModel } from "./editor/SourceEditor";
import { ToolsRevision } from "./runtime/toolsRevision";
import { SchematicViewer } from "./components/SchematicViewer";
import { canFormat } from "./editor/editorKeys";
import { editorOptionsFor } from "./editor/minimap";
import { FileViewerDocument, ProbeContext, type ProbeState } from "./components/ViewerDocument";
import { registerHdlLanguages } from "./editor/registerHdl";
import { setHdlIndex, setHdlOpener } from "./editor/hdlIndex";
import { languageForPath } from "./project/tree";
import { useDaemon } from "./runtime/useDaemon";
import type {
  AnalogAnalysis,
  AnalogCorner,
  FlowAdapterStatus,
  Job,
  JobArtifact,
  ProjectFile,
  FileUse,
  ProjectInfo,
  RuntimeSetupRequest,
  RuntimeSetupState,
  ToolStatus,
  ToolLaunch,
  ToolchainStatus,
} from "./types";
import { Help } from "./components/FieldHelp";

/** So long the window waits, when it closes, for the service to say what runs. */
const CLOSE_ASKS_MS = 2000;
/** For an open file that got another text on the disk while it holds text that is not saved. */
const textKept = (path: string) => `${path} changed on disk. Your unsaved text is kept: when you save it, you are asked which one stays.`;

async function selectPath(kind: "directory" | "project", title?: string, defaultPath?: string): Promise<string | null> {
  if ("__TAURI_INTERNALS__" in window) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open(
      kind === "directory"
        ? { directory: true, multiple: false, title: title ?? "Choose a parent folder" }
        : { directory: false, multiple: false, title: "Open NanoMuck project", ...(defaultPath ? { defaultPath } : {}), filters: [{ name: "NanoMuck project", extensions: [...PROJECT_ENDINGS] }] },
    );
    return typeof selected === "string" ? selected : null;
  }
  const nativeApi = (window as Window & { pywebview?: { api?: { select_path?: (selectionKind: string) => Promise<string | null> } } }).pywebview?.api;
  if (nativeApi?.select_path) return nativeApi.select_path(kind);
  return null;
}

type ResizeTarget = "output" | "flow";
/** What is asked about the tools: the one of the view, the two simulations of a drawing (C, then RC), and the chip build. */
type ToolSlot = "tool" | "drawn" | "rc" | "flow";
/** One name for each, at its button and above its panel. The tool of the view has the name of that view. */
const TOOL_NAMES: Partial<Record<ToolSlot, string>> = { drawn: "ngspice", rc: "Magic RC extraction", flow: "LibreLane" };
/* What a project had open besides the dock's own saved layout. It is read before the project is shown, so its workspace mounts with
 * every tab it saved; a tab added later would lose its place and its front. */
const workspaceKeyOf = (descriptorPath: string) => `nanomuck.workspace.${descriptorPath}`;
/** Throws on a damaged record. A workspace saved before Run review joined Results carries `reviewOpen`: it opens Results on the review. */
function savedPanels(key: string): { resultsOpen: boolean; resultsView: "outputs" | "review" } {
  const raw = localStorage.getItem(key);
  const saved = raw ? JSON.parse(raw) : null;
  return { resultsOpen: Boolean(saved?.resultsOpen || saved?.reviewOpen), resultsView: saved?.resultsView === "review" || (saved?.reviewOpen && !saved?.resultsOpen) ? "review" : "outputs" };
}
/** The service's mark of a view id (an earlier run's tab is saved under one): it names no job, so no job is asked for it. */
const EARLIER_VIEW = "earlier-";
/** The saved output tabs whose run and file are still there. */
async function savedOutputs(key: string, descriptorPath: string, root: string): Promise<OutputTarget[]> {
  let references: { job: string; path: string }[] = [];
  try {
    const saved = JSON.parse(localStorage.getItem(`${key}.outputs`) ?? "[]");
    if (Array.isArray(saved)) references = saved.slice(0, 12).filter(item => typeof item?.job === "string" && typeof item?.path === "string");
  } catch { /* malformed references are ignored, never used as paths */ }
  // Read once, and only for a tab that needs it. Listing them also lets the service serve their files again after it restarted.
  const earlier = references.some(reference => reference.job.startsWith(EARLIER_VIEW))
    ? api.earlierRuns(descriptorPath).then(list => list.runs.map(earlierRunJob), (): Job[] => []) : null;
  const items = await Promise.all(references.map(async reference => {
    try {
      const job = reference.job.startsWith(EARLIER_VIEW) ? (await earlier!).find(found => found.id === reference.job) : await api.getJob(reference.job);
      if (!job) return null;
      const artifact = job.projectRoot === root ? job.artifacts.find(item => item.path === reference.path) : null;
      return artifact ? { job, artifact } : null;
    } catch { return null; }
  }));
  return items.filter((item): item is NonNullable<typeof item> => item !== null);
}
/** The user is typing, or working in the editor or a dialog: nothing may come in front of that on its own. */
const atWork = (element: Element | null = document.activeElement): boolean =>
  Boolean(element?.closest('input, textarea, select, [contenteditable="true"], .monaco-editor, [data-workspace-panel="design"], [role="dialog"]'));
/** The same text, whatever ends its lines. */
const sameLines = (a: string, b: string) => a.replace(/\r\n?/g, "\n") === b.replace(/\r\n?/g, "\n");
const inProgress = (status: string) => status === "queued" || status === "running";
/** What the editor holds, as of a render. */
interface Held { root: string | null; path: string | null; content: string; dirty: boolean }
/** A project switch from the moment it was asked for: its place in line and what the editor held then. */
interface SwitchStart { turn: number; from: Held }
function savedSize(key: string, fallback: number): number {
  const value = Number(window.localStorage.getItem(`nanomuck.${key}`));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export default function App() {
  const { connection, health, retry, lastEvent, runsEnded, endedRuns, runsChanged, runsRevision } = useDaemon();
  const [project, setProject] = useState<ProjectInfo | null>(null);
  const [files, setFiles] = useState<ProjectFile[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [content, setContent] = useState("");
  const [savedContent, showSavedContent] = useState("");
  /** The same text as of now, also before the next render: what a save expects to find on disk. */
  const savedNow = useRef("");
  /** The open file while it is missing from the folder (useGone). */
  const missing = useRef<string | null>(null);
  const setSavedContent = (text: string) => { savedNow.current = text; showSavedContent(text); };
  /** The number of the project switch that is on screen: its editors keep nothing from an earlier one. */
  const [editorLoad, setEditorLoad] = useState(0);
  const [parentPath, setParentPath] = useState("");
  const [projectName, setProjectName] = useState(NEW_PROJECT_NAME);
  const [projectTemplate, setProjectTemplate] = useState<ProjectTemplate>("empty");
  const chooseTemplate = (next: ProjectTemplate) => { setProjectTemplate(next); setProjectName(name => nameAfter(name, next)); };
  const [projectSetupOpen, setProjectSetupOpen] = useState(false);
  /** Counted: a save inside a start ends before the start does, and the buttons wait until both have ended. */
  const [atWorkNow, setAtWorkNow] = useState(0), busy = atWorkNow > 0;
  const setBusy = (on: boolean) => setAtWorkNow(count => count + (on ? 1 : -1));
  const [notice, setNoticeBox] = useState<{ text: string; good?: boolean; next?: { label: string; run: () => void }; id: number } | null>(null);
  /** What the window waits for now, with the number of the action that said it: an older one that ends does not take away a newer one's words. */
  /** The projects that were open last, newest first. */
  const [recent, setRecent] = useState<RecentProject[]>(recentProjects);
  /** A project whose file is there and does not open: its text and its last good settings are shown. */
  const [damaged, setDamaged] = useState<DamagedProject | null>(null);
  /** Whether that is why a project did not open. */
  const showDamaged = async (path: string, reason: unknown) => { const found = await damagedProject(path, reason, api.readFile); if (found) setDamaged(found); return found !== null; };
  const [busySign, setBusySign] = useState<{ id: number; text: string } | null>(null);
  const signs = useRef(0);
  const notices = useRef(0); // each message has its own number: the same words told again are a new message with its own time
  const setNotice = useCallback((text: string | null) => setNoticeBox(text === null ? null : { text, id: ++notices.current }), []);
  /** Something was done: in quiet colours, and it goes away by itself. Everything else stays until it is closed. */
  const tell = useCallback((text: string, next?: { label: string; run: () => void }) => setNoticeBox({ text, good: true, next, id: ++notices.current }), []);
  const [tool, setTool] = useState<ToolStatus | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [analogJob, setAnalogJob] = useState<Job | null>(null);
  const [layoutJob, setLayoutJob] = useState<Job | null>(null);
  const [postLayoutJob, setPostLayoutJob] = useState<Job | null>(null);
  const [postLayoutTool, setPostLayoutTool] = useState<ToolStatus | null>(null);
  const [rcJob, setRcJob] = useState<Job | null>(null);
  /** The tests of a project with several of them, as they run now or ran last. That of another project is none of this one. */
  const [knownList, setTestList] = useState<TestListRecord | null>(null);
  const testList = knownList && knownList.projectRoot === project?.root ? knownList : null, several = severalTests(project?.descriptor);
  /** The run of Run output that the person opened from a list. */
  const [openedRun, setOpenedRun] = useState("");
  const [rcTool, setRcTool] = useState<ToolStatus | null>(null);
  const [rcThreshold, setRcThreshold] = useState(0), rcNumber = useNumberProblems();
  const [selectedLayoutRun, setSelectedLayoutRun] = useState<LayoutRun>("verification");
  const [selectedDomain, setSelectedDomain] = useState<"digital" | "analog" | "layout">("digital");
  const [simulationOpen, setSimulationOpen] = useState(false);
  const [flowTool, setFlowTool] = useState<FlowAdapterStatus | null>(null);
  const [flowJob, setFlowJob] = useState<Job | null>(null);
  const [flowOpen, setFlowOpen] = useState(false);
  const [pipelineOpen, setPipelineOpen] = useState(false);
  const [inferenceOpen, setInferenceOpen] = useState(false);
  const [runtimeOpen, setRuntimeOpen] = useState(false);
  const [readinessOpen, setReadinessOpen] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  // In the workspace, setup readiness and diagnostics are the two views of one panel; the two flags above are the dialogs of a window without a project.
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupView, setSetupView] = useState<"setup" | "health">("setup");
  const [diagnosticsFocus, setDiagnosticsFocus] = useState<DiagnosticsFocus>();
  /** The help page on screen, for the lessons that ask to open one. */
  const docPage = useDocRequest();
  const readiness = useReadiness({ connection, descriptorPath: project?.descriptorPath, appVersion: __APP_VERSION__, appRevision: __APP_REVISION__ });
  const [characterizationOpen, setCharacterizationOpen] = useState(false);
  const [designHealthOpen, setDesignHealthOpen] = useState(false);
  const [suiteOpen, setSuiteOpen] = useState(false);
  /** "Share project…" was asked for and the Design suite has not gone to its share tab yet. */
  const [shareAsked, setShareAsked] = useState(false);
  const shareShown = useCallback(() => setShareAsked(false), []);
  const [choiceAsked, setChoiceAsked] = useState(false);
  const choiceShown = useCallback(() => setChoiceAsked(false), []);
  /** A start that was refused because the project records other tools; the dialog offers what can be done. */
  const [refusedStart, setRefusedStart] = useState<RefusedStart | null>(null);
  const [bundleImportOpen, setBundleImportOpen] = useState(false);
  /** The digital signal for the circuit: asked for by a wave (with the signal) or by the command. */
  const [toAnalog, setToAnalog] = useState<{ project: string; signal?: WaveSignal } | null>(null);
  const [workspaceFocus, setWorkspaceFocus] = useState<{ id: string; sequence: number; quiet?: boolean; passive?: boolean; before?: string[] }>();
  /** The panels asked for since the window was last drawn: one command can open two, and each comes to the front of its group. */
  const askedFor = useRef<string[]>([]);
  useEffect(() => { askedFor.current = []; }, [workspaceFocus]);
  /** The file whose editor tab was closed: the editor stays closed (no ghost tab) until a file is opened or the editor is asked for. */
  const [editorClosedFor, setEditorClosedFor] = useState<string | null>(null);
  const workspace = useRef<WorkspaceHandle>(null);
  /** Brings one tab to the front of its group. It opens nothing and closes nothing: opening is `openPanel` (app/src/ide/commands.ts). `passive`: the keyboard focus stays where it is. */
  const focusWorkspace = (id: string, quiet = false, passive = false) => {
    const before = askedFor.current.filter(other => other !== id);
    askedFor.current = [...before, id];
    setWorkspaceFocus(previous => ({ id, sequence: (previous?.sequence ?? 0) + 1, quiet, ...(passive ? { passive } : {}), ...(before.length ? { before } : {}) }));
  };
  const [reviewInitialJob, setReviewInitialJob] = useState<string | undefined>();
  const [settingsSection, setSettingsSection] = useState<string | undefined>(), [settingsField, setSettingsField] = useState<string | undefined>();
  const [microfabricationOpen, setMicrofabricationOpen] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  /** What the person agreed to leave, from the question before the import until the imported project is there. */
  const handoffLeaves = useRef<Awaited<ReturnType<typeof leaveProject>>>(null), sharedLeaves = useRef<Awaited<ReturnType<typeof leaveProject>>>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [experimentsOpen, setExperimentsOpen] = useState(false);
  const [experimentsMounted, setExperimentsMounted] = useState(false);
  const [stepJob, setStepJob] = useState<Job | null>(null);
  const [stepFocus, setStepFocus] = useState<string | null>(null);
  useEffect(() => { if (!stepJob) setStepFocus(null); }, [stepJob]);
  const [chipOpen, setChipOpen] = useState(false);
  const [ttOpen, setTtOpen] = useState(false);
  const [wsOpen, setWsOpen] = useState(false);
  const [hierarchyOpen, setHierarchyOpen] = useState(false);
  // The unified workspace: project overview (dashboard tab) and the Problems/Runs dock.
  /** What was read, and of which project: between two projects the old answer is still here for a moment, and must not count for the new one. */
  const [overviewRead, setOverview] = useState<{ of: string; read: ProjectOverview; /** Counts the reads: what is made of the same files is read again with it. */ at: number } | null>(null);
  const overview = useMemo(() => overviewRead && overviewRead.of === project?.descriptorPath ? withEnded(overviewRead.read, endedRuns) : null, [overviewRead, project?.descriptorPath, endedRuns]);
  /** The failed builds whose evidence was opened (per project): the next step then offers the clock constraint. */
  const [evidenceSeen, setEvidenceSeen] = useState<EvidenceSeen>({});
  /** Bumped by Run options: the pipeline then shows its run options. */
  const [runOptionsRequest, setRunOptionsRequest] = useState(0);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const overviewRequest = useRef(0);
  const [overviewVisible, setOverviewVisible] = useState(false);
  const [resultsOpen, setResultsOpen] = useState(false);
  /** The file that stands beside the open one, to read (SideFile), and how often it was to be read again. */
  const [sideFile, setSideFile] = useState<string | null>(null);
  const [sideLook, setSideLook] = useState(0);
  const [resultsView, setResultsView] = useState<"outputs" | "review">("outputs");
  const [toolGuideOpen, setToolGuideOpen] = useState(false);
  const [learningOpen, setLearningOpen] = useState(false);
  /** Which part of the learning view an action asked for: the lessons about this window, else the one the person left. */
  const [learningPart, setLearningPart] = useState<{ ide: boolean; asked: number }>({ ide: false, asked: 0 });
  useEffect(() => { if (!learningOpen) setLearningPart(part => part.ide ? { ...part, ide: false } : part); }, [learningOpen]);
  const [resultsFilter, setResultsFilter] = useState<{ text: string; nonce: number; runId?: string } | undefined>(undefined);
  const [selection, setSelection] = useState("");
  const workspaceKey = project ? workspaceKeyOf(project.descriptorPath) : null;
  const restoredWorkspace = useRef<string | null>(null);
  const [recoveryNotice, setRecoveryNotice] = useState<string | null>(null);
  useEffect(() => {
    setSelection(""); setProbeSignal(null); setProbeSource(null); setRecoveryNotice(null); setResultsFilter(undefined);
    if (!workspaceKey) return;
    restoredWorkspace.current = null;
    try {
      const saved = savedPanels(workspaceKey);
      setResultsOpen(saved.resultsOpen);
      setResultsView(saved.resultsView);
    } catch { setRecoveryNotice("Saved workspace could not be restored; using the default layout."); }
    restoredWorkspace.current = workspaceKey;
  }, [workspaceKey]);
  useEffect(() => {
    if (!workspaceKey || restoredWorkspace.current !== workspaceKey) return;
    try { localStorage.setItem(workspaceKey, JSON.stringify({ resultsOpen, resultsView })); } catch { /* storage unavailable */ }
  }, [workspaceKey, resultsOpen, resultsView]);
  const [comparison, setComparison] = useState<RunComparison | null>(null);
  /** The build whose checks run again now. The rest of the window stays usable meanwhile. */
  const [rechecks, setRechecks] = useState<Record<string, string>>({}); // project → the build that is checked again
  const rechecking = (project && rechecks[project.descriptorPath]) || null;
  const [dockOpen, setDockOpen] = useState(() => { try { return window.localStorage.getItem("nanomuck.dock.open") === "1"; } catch { return false; } });
  const [dockTab, setDockTab] = useState<DockTab>("problems");
  const [dockSource, setDockSource] = useState<Problem["source"] | "all">("all");
  /** The list shows only the open findings of this build, as many as the button said. */
  const [dockOpenOnly, setDockOpenOnly] = useState<{ job?: string; at: number } | null>(null);
  const [dockHeight, setDockHeight] = useState(() => { try { return Number(window.localStorage.getItem("nanomuck.dock.height")) || 220; } catch { return 220; } });
  const [hierarchyPath, setHierarchyPath] = useState<string | undefined>(undefined);
  // Markdown files open as a rendered preview; Edit switches to the text editor.
  const [markdownEdit, setMarkdownEdit] = useState(false);
  useEffect(() => { setMarkdownEdit(false); }, [activePath]);
  const [guideOpen, setGuideOpen] = useState(false);
  const [nodesOpen, setNodesOpen] = useState(false);
  const [drcJob, setDrcJob] = useState<Job | null>(null);
  /** How often an item went to the project trash and how often one came back: the lessons count it (learning/tourFacts.ts). */
  const trashTurns = useRef({ trashed: 0, restored: 0 });
  /** The last item that was moved to the trash in this session, and its project: another project has nothing to bring back from it. */
  const lastTrashed = useRef<{ root: string; trashed: string; /** The file that was on screen and went with it. */ open?: string } | null>(null);
  /** For each item that the settings lost with it: the settings before and after, so that bringing it back brings both back. */
  const trashedSettings = useRef(new Map<string, { before: ProjectInfo["descriptor"]; after: ProjectInfo["descriptor"] }>());
  const [trashOpen, setTrashOpen] = useState(false);
  /** The registry's state and context as of the latest render, for the global key handler. */
  const runtimeRef = useRef<CommandRuntime | null>(null);
  // Cross-probe is a toggle in the strip of the viewer documents (no panel): while it is on, a signal chosen in a viewer is looked up in the saved
  // design and the references open at the bottom of that document.
  const [crossProbe, setCrossProbe] = useState(false);
  const [probeSignal, setProbeSignal] = useState<string | null>(null);
  const [probeSource, setProbeSource] = useState<string | null>(null);
  const [probeLine, setProbeLine] = useState<number | null>(null);
  const editorRef = useRef<{ revealLineInCenter: (line: number) => void; setPosition: (position: { lineNumber: number; column: number }) => void; trigger: (source: string, handlerId: string, payload?: unknown) => void; focus: () => void; saveViewState(): unknown; restoreViewState(state: unknown): void } | null>(null);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [terminalMounted, setTerminalMounted] = useState(false);
  const [terminalRequest, setTerminalRequest] = useState<TerminalRequest>({ cwd: "", command: "", nonce: 0 });
  const [preferences, setPreferences] = useState<Preferences>(() => loadPreferences());
  const inDesktop = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  useEffect(() => { document.documentElement.dataset.density = preferences.density; }, [preferences.density]);
  const zoomed = useRef(preferences.zoom);
  useEffect(() => {
    // The desktop app zooms its webview; a browser has its own zoom (the registry says so). 100% at start needs no call.
    if (!inDesktop || (zoomed.current === preferences.zoom && preferences.zoom === 100)) return;
    zoomed.current = preferences.zoom;
    void import("@tauri-apps/api/webview").then(({ getCurrentWebview }) => getCurrentWebview().setZoom(preferences.zoom / 100)).catch(() => setNotice("The window could not change its zoom."));
  }, [preferences.zoom, inDesktop]);
  // Through the command, so that the ends of the scale count here too.
  useEffect(() => inDesktop ? watchWheelZoom(window, direction => { if (runtimeRef.current) executeCommand(direction > 0 ? "view.zoom-in" : "view.zoom-out", runtimeRef.current); }) : undefined, [inDesktop]);
  // Colour theme, also following Windows when set to "system".
  useEffect(() => {
    void applyTheme(preferences.theme, preferences.palette);
    if (preferences.theme !== "system") return;
    const query = window.matchMedia("(prefers-color-scheme: light)");
    const change = () => void applyTheme("system", preferences.palette);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, [preferences.theme, preferences.palette]);
  const [rememberFolder, setRememberFolder] = useState(false);
  // Without one, the service suggests a folder. A folder the person typed or chose is never replaced, not even by clearing the field.
  const [suggestedFolder, setSuggestedFolder] = useState<ProjectsFolder | null | undefined>(undefined);
  const parentChosen = useRef(false);
  const [parentNote, setParentNote] = useState<{ message: string; create?: string; rename?: string } | null>(null);
  const chooseParentPath = (path: string) => { parentChosen.current = true; setParentPath(path); setParentNote(null); };
  // New projects default to the saved projects folder (Settings → Projects folder), also when it is saved after the suggestion came.
  useEffect(() => {
    if (!preferences.projectsFolder) return;
    setParentPath((current) => parentChosen.current && current ? current : preferences.projectsFolder);
    if (!parentChosen.current) setParentNote(null); // it spoke of the folder before
  }, [preferences.projectsFolder]);
  useEffect(() => {
    if (connection !== "connected" || project) return;
    let alive = true;
    void suggestedProjectsFolder().then((folder) => {
      if (!alive) return;
      setSuggestedFolder(folder);
      if (folder && !parentChosen.current) setParentPath((current) => current || folder.path);
    });
    return () => { alive = false; };
  }, [connection, !project]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [ideSettingsOpen, setIdeSettingsOpen] = useState<false | "all" | "updates">(false);
  const [findOpen, setFindOpen] = useState(false);
  const [helpMode, setHelpMode] = useState<"shortcuts" | "about" | null>(null);
  const [addingFiles, setAddingFiles] = useState(false);
  /** The window of one test: its place in the project file, or undefined for one more test. */
  const [testWindow, setTestWindow] = useState<{ number?: number } | null>(null);
  const [nameDialog, setNameDialog] = useState<{ title: string; label: string; initial: string; confirmLabel: string; note?: ReactNode; option?: { label: string; initial: boolean }; submit: (value: string, option: boolean) => Promise<void> } | null>(null);
  const [runtimeSetup, setRuntimeSetup] = useState<RuntimeSetupState | null>(null);
  const [toolchain, setToolchain] = useState<ToolchainStatus | null>(null);
  const [runtimeLocation, setRuntimeLocation] = useState("");
  const [installToolchain, setInstallToolchain] = useState(true);
  const [installSky130, setInstallSky130] = useState(true);
  const [outputTabs, setOutputTabs] = useState<OutputTarget[]>([]);
  // PRF-05: the waveform viewer's memory budget comes from the service's memory figures, asked once per connection.
  useEffect(() => {
    if (connection !== "connected") return;
    void loadBudget(fetch, `${HTTP_BASE}/api/v1/system/memory`, (navigator as Navigator & { deviceMemory?: number }).deviceMemory).then(setCurrentBudget);
  }, [connection]);

  const recoveredTabs = useRef<string | null>(null);
  useEffect(() => {
    if (!project || !workspaceKey || connection !== "connected" || recoveredTabs.current === workspaceKey) return;
    let live = true; recoveredTabs.current = null;
    void savedOutputs(workspaceKey, project.descriptorPath, project.root).then(items => {
      if (!live) return;
      setOutputTabs(current => [...current, ...items.filter(item => !current.some(existing => existing.job.id === item.job.id && existing.artifact.path === item.artifact.path))]);
      recoveredTabs.current = workspaceKey;
    });
    return () => { live = false; };
  }, [workspaceKey, connection]);
  useEffect(() => {
    if (!workspaceKey || recoveredTabs.current !== workspaceKey) return;
    try { localStorage.setItem(`${workspaceKey}.outputs`, JSON.stringify(outputTabs.slice(-12).map(item => ({ job: item.job.id, path: item.artifact.path })))); } catch { /* storage unavailable */ }
  }, [workspaceKey, outputTabs]);
  const [activeOutputKey, setActiveOutputKey] = useState<string | null>(null);
  const [embeddedTool, setEmbeddedTool] = useState<ToolLaunch | null>(null);
  const [embeddedVisible, setEmbeddedVisible] = useState(false);
  const [nativeMaximized, setNativeMaximized] = useState(false);
  const [explorerVisible, setExplorerVisible] = useState(true);
  const [outputHeight, setOutputHeight] = useState(() => savedSize("outputHeight", 250));
  const [flowWidth, setFlowWidth] = useState(() => savedSize("flowWidth", 360));
  const [resizing, setResizing] = useState<ResizeTarget | null>(null);
  /** The stage (a layout preset) of the open project; each project remembers its own. */
  const [stage, setStage] = useState<StageId>(DEFAULT_STAGE);
  const autoOpenedJobs = useRef(new Set<string>());
  /** An output a run opened behind the user's work, offered by a notice. */
  const [arrival, setArrival] = useState<{ message: string; label: string; open: () => void; failed?: boolean } | null>(null);
  /** Project switches are numbered as they are asked for. `shown` is the newest one on screen (New project counts as one): an older
   * switch that finishes after it shows nothing. */
  const switches = useRef({ asked: 0, shown: 0 });
  /** The project that was on screen last: the one a reload returns to when a switch comes to nothing. */
  const shownProject = useRef<string | null>(null);
  /** One number for each thing that is asked about the tools (the tool of the view, the two simulations of a drawing, the chip build), raised
   * with each question: a late answer to an earlier one is dropped, and no question drops the answer about another thing. */
  const toolTurns = useRef({ tool: 0, drawn: 0, rc: 0, flow: 0 });
  /** Why the last question had no answer, and "" while it is asked again. That says nothing about the tool. C transient and RC transient wait
   * for an answer; nothing else is blocked. The place of the tool says it. */
  const [unanswered, setUnanswered] = useState<Partial<Record<ToolSlot, string>>>({});
  /** Asks about a tool of the project that was on the screen at `turn`. Without an answer a "not ready" is taken back, never a "ready", and
   * the reason is returned. `taken`: the number of this question, when it has one already. */
  const askTool = async <T extends { available: boolean }>(slot: ToolSlot, set: Dispatch<SetStateAction<T | null>>, question: () => Promise<T>, turn = switches.current.shown, taken?: number): Promise<string | null> => {
    if (switches.current.shown !== turn) return null;
    const mine = taken ?? ++toolTurns.current[slot], newest = () => switches.current.shown === turn && toolTurns.current[slot] === mine;
    if (newest()) setUnanswered(all => all[slot] ? { ...all, [slot]: "" } : all);
    try {
      const value = await question();
      if (newest()) { set(value); setUnanswered(all => all[slot] === undefined ? all : { ...all, [slot]: undefined }); }
      return null;
    }
    catch (reason) {
      if (!newest()) return null;
      const why = reason instanceof Error ? reason.message : String(reason);
      set(old => old?.available === false ? null : old);
      setUnanswered(all => ({ ...all, [slot]: why }));
      return why;
    }
  };
  /** The tools of the two simulations of a drawing, one after the other. */
  const askDrawnTools = (path: string) => {
    const turn = switches.current.shown;
    void askTool("drawn", setPostLayoutTool, () => api.postLayoutStatus(path), turn).then(() => askTool("rc", setRcTool, () => api.rcTransientStatus(path), turn));
  };
  /** Where a tool stands: why nothing is known about it, and how to ask again. */
  const unasked = (slot: ToolSlot, name = "") => !unanswered[slot] ? undefined : `${TOOL_NAMES[slot] ?? name} could not be checked: ${unanswered[slot].replace(/\.$/, "")}. To ask again, press Find an action and choose "Ask the tools again".`;
  /** The switch the user is waiting for, else 0: auto save waits for it, so text the user chose to discard is not written meanwhile. */
  const [switchHold, setSwitchHold] = useState(0);
  /** The open file as of the latest render, for work that finishes after the user may have gone on. */
  const buffer = useRef<Held>({ root: null, path: null, content: "", dirty: false });
  buffer.current = { root: project?.root ?? null, path: activePath, content, dirty: activePath !== null && content !== savedContent };
  keepUnsavedText(buffer.current); // for the screen that is left when drawing this one fails
  /** Taken before a switch waits for anything (the picker, the service, an import). */
  const beginSwitch = (from: Held = buffer.current): SwitchStart => ({ turn: ++switches.current.asked, from });
  /** Text typed since `from` was taken and not saved: nothing may take its place. */
  const typedSince = (from: Held) => buffer.current.dirty && (buffer.current.path !== from.path || buffer.current.content !== from.content);
  /** Counts what was asked to be shown in the editor: an answer that arrives after a later choice is dropped. */
  const reads = useRef(0);
  /** After a file was read for the editor: whether it may replace the open one. Another project and a later choice stay; text typed meanwhile is kept, and that is said. */
  const mayReplace = (from: Held, path: string, turn: number) => {
    if (buffer.current.root !== from.root || turn !== reads.current) return false;
    if (typedSince(from)) throw new Error(`${path} was not opened: ${buffer.current.path} changed while it was being read. Save it, then open ${path} again.`);
    return true;
  };
  /** Puts another file in the editor within this task. A key that arrives before React renders by itself still goes to the old
   * file's editor, which would put that whole text under the new name. */
  const showFile = (path: string, text: string, also?: () => void) => flushSync(() => {
    setActivePath(path); setContent(text); setSavedContent(text); setActiveOutputKey(null); also?.();
  });
  /** Newer text of the file that is open. Its editor would put the cursor behind the last line: the cursor and the lines on screen stay.
   * `outside`: something else wrote it, and one Undo and a save would put the older text over that work without a word. */
  const showNewer = (text: string, outside = false) => {
    const view = editorRef.current?.saveViewState();
    flushSync(() => { setContent(text); setSavedContent(text); });
    if (outside && buffer.current.path !== null) newUndo(buffer.current.path, text);
    if (view) editorRef.current?.restoreViewState(view);
  };
  /** The text the person chose to discard. It stays on screen until what replaces it is read, and when that fails: auto save never
   * writes it. Typing on, or another file, ends this. */
  const discarded = useRef<(Held & { saved: string }) | null>(null);
  /** About the open file: save, discard or cancel. */
  const askUnsaved = async (question: { message: string; save: string; discard: string; title?: string; list?: readonly string[] }) => {
    const answer = await ask({ title: question.title ?? "Unsaved changes", message: question.message, list: question.list, yes: question.save, other: question.discard, danger: "other" },
      given => { if (given === "other") discarded.current = { ...buffer.current, saved: savedNow.current }; });
    return answer === "yes" ? "save" : answer === "other" ? "discard" : "cancel";
  };
  /** Before the tab of the open file is taken off the screen: no text that is not saved stays behind where nobody sees it. */
  const closeFile = async (): Promise<boolean> => {
    if (!await leaveUnsaved("Closing its tab takes it off the screen.")) return false;
    const { path, dirty: still } = buffer.current;
    if (path !== null && still && discarded.current) { showNewer(savedNow.current); revertModel(path, savedNow.current); discarded.current = null; }
    return true;
  };
  const asking = useQuestion() !== null;
  /** Before something replaces or drops the open file: asks Save, Discard or Cancel while it has unsaved text. Returns what the editor
   * held at the answer, so what is typed from then on is kept (`typedSince`), or null to stay. The app asks itself: in the desktop
   * window `window.confirm` answers with a promise, which reads as yes before anything was asked. */
  const leaveUnsaved = async (then: string): Promise<Held | null> => {
    const asked = buffer.current;
    if (!asked.dirty) return asked;
    const answer = await askUnsaved({ message: `${asked.path} has unsaved changes. ${then}`, save: "Save", discard: "Discard changes" });
    const from = buffer.current;
    if (answer === "cancel" || from.root !== asked.root) return null;
    if (answer === "save") { try { await latest.current.save(); } catch { return null; /* the notice says why; the file stays open */ } }
    return from;
  };
  /** The open file, when it is `path` or stands in that folder, with whether it has text that is not saved. The saved text is looked at as
   * it is now: right after a save the last drawing of the window is older. */
  const openWithin = (path: string) => {
    const open = buffer.current;
    return open.path !== null && (open.path === path || open.path.startsWith(`${path}/`)) ? { path: open.path, typed: open.dirty && open.content !== savedNow.current } : null;
  };
  /** Before the open file goes with `path` to another place: its new text is saved, left out, or nothing happens (null). `leave` takes the
   * new text off the screen, for the moment when the file has gone; what was typed after the answer stays. It is the only question before
   * the trash, so it also says what goes there. */
  const takeAlong = async (path: string, act: "move to trash" | "rename", then = "", list?: readonly string[]): Promise<{ leave: () => void } | null> => {
    const open = openWithin(path), root = buffer.current.root;
    if (!open?.typed) return { leave: () => undefined };
    const trash = act === "move to trash", what = trash ? `Move ${path} to the project trash? You can bring it back at any time. ${open.path === path ? "It" : open.path}` : open.path;
    const answer = await askUnsaved({ title: trash ? "Move to trash" : undefined, message: `${what} has text that is not saved.${then}`, list, save: `Save and ${act}`, discard: `Discard and ${act}` });
    if (answer === "cancel" || buffer.current.root !== root || buffer.current.path !== open.path) return null;
    if (answer === "save") { try { await latest.current.save(); } catch { return null; /* the notice says why */ } return { leave: () => undefined }; }
    const text = buffer.current.content;
    return { leave: () => {
      if (buffer.current.root !== root || buffer.current.path !== open.path || buffer.current.content !== text) return;
      showNewer(savedNow.current); revertModel(open.path, savedNow.current); discarded.current = null;
    } };
  };
  /** The file whose move to the trash is being asked about (Settings: confirm before moving to trash). */
  const [trashAsked, setTrashAsked] = useState<{ project: string; path: string; uses: FileUse[] | null } | null>(null);

  const setNativeFocus = (enabled: boolean) => {
    setNativeMaximized(enabled);
    if ("__TAURI_INTERNALS__" in window) {
      void import("@tauri-apps/api/window")
        .then(({ getCurrentWindow }) => getCurrentWindow().setFullscreen(enabled))
        .catch(() => setNotice("Could not change the desktop window size; the native view still fills the IDE."));
    } else if (enabled && document.fullscreenEnabled) {
      void document.documentElement.requestFullscreen().catch(() => undefined);
    } else if (!enabled && document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    }
  };

  const dirty = buffer.current.dirty;
  // App and service updates (UPD-1 to UPD-3, docs/UPDATES.md). The controller asks the editor for its unsaved
  // files right before it applies an update; an update never applies while this list is not empty.
  const forms = useUnsavedWork();
  const title = windowTitle(project?.descriptor.name ?? null, dirty || forms.length > 0);
  useEffect(() => { document.title = title; }, [title]);
  // Opening the project again shows this file.
  useEffect(() => { if (project && activePath) noteFile(project.descriptorPath, activePath); }, [project?.descriptorPath, activePath]);
  /** The files that were on screen since this project is open, newest first. */
  const visited = useRef<{ root: string; files: string[] }>({ root: "", files: [] });
  useEffect(() => {
    if (!project || !activePath) return;
    const before = visited.current.root === project.root ? visited.current.files : [];
    visited.current = { root: project.root, files: [activePath, ...before.filter(file => file !== activePath)].slice(0, 20) };
  }, [project?.root, activePath]);
  const drawing = useVisualUndo();
  const updates = useUpdates({ connection, unsaved: [...(dirty && activePath ? [activePath] : []), ...forms] });
  const titlesOfOutputs = outputTitles(outputTabs);
  const activeOutput = outputTabs.find(({ job: outputJob, artifact }) => `${outputJob.id}:${artifact.path}` === activeOutputKey) ?? null;

  /** `beside`: Split right, the output opens in the second centre column (Compare). */
  const openOutput = (outputJob: Job, artifact: JobArtifact, evidence?: RunEvidence, beside = false, focus?: OutputTarget["focus"]) => {
    const key = `${outputJob.id}:${artifact.path}`;
    const open = outputTabs.some(({ job: existingJob, artifact: existingArtifact }) => `${existingJob.id}:${existingArtifact.path}` === key);
    // A tab that is already open stays one tab. Asked for, a tab that a run opened is the user's from now on, so a later run's output no
    // longer replaces it; a report opened again for a finding takes the new evidence (header and line).
    setOutputTabs((current) => {
      const held = current.find(({ job: existingJob, artifact: existingArtifact }) => `${existingJob.id}:${existingArtifact.path}` === key);
      if (!held) return [...current, { job: outputJob, artifact, evidence, beside, focus }];
      if (!held.background && !evidence && !focus) return current;
      return current.map((item) => item === held ? { ...item, background: false, ...(evidence ? { evidence } : {}), ...(focus ? { focus } : {}) } : item);
    });
    // A document: its tab comes to the front in the centre. Nothing else is closed (this used to close the native tool, the Overview, Run output and the ASIC flow).
    setActiveOutputKey(key);
    focusWorkspace(outputPanelId(key));
    if (beside && !workspace.current?.canSplit()) setNotice("There is no room for a second column in this window, so the output opened as a tab.");
    else if (beside && open) workspace.current?.splitRight(outputPanelId(key));
  };
  /** An output a run opens by itself. It never takes the keyboard focus, never expands and replaces only what an earlier run opened;
   * while the user is typing or working in the editor it only joins the tabs, and a notice offers it (in the words of `note`, if given). */
  const addRunOutput = (outputJob: Job, artifact: JobArtifact, note?: { message: string; label: string }) => {
    const key = `${outputJob.id}:${artifact.path}`;
    setOutputTabs((current) => current.some(({ job: existingJob, artifact: existingArtifact }) => `${existingJob.id}:${existingArtifact.path}` === key)
      ? current : [...current, { job: outputJob, artifact, background: true }]);
    // The inference lab shows the result of the run it started itself: its waveform must not cover the lab.
    if (atWork() || workspace.current?.activePanelId() === "inference") {
      setArrival({ message: `The run ${outputJob.status === "failed" ? "failed" : "finished"}. ${artifact.name} is in a new tab.`, label: `Open ${artifact.name}`, ...note, open: () => latest.current.openOutput(outputJob, artifact) });
      return;
    }
    setActiveOutputKey(key);
    focusWorkspace(outputPanelId(key), false, true);
  };
  /** The stage shows the run that counts now, not the tab that happened to be first: its output comes to the front, and is opened when it is not. */
  const showStageRun = (next: StageId) => {
    const root = project?.root, run = stageRun(next, overview?.results ?? [], selectedDomain);
    if (!root || !run?.job) return;
    const held = outputTabs.filter(tab => tab.job.id === run.job && !tab.evidence).at(-1);
    if (held) { const key = `${held.job.id}:${held.artifact.path}`; setActiveOutputKey(key); return focusWorkspace(outputPanelId(key), true, true); }
    void api.getJob(run.job).then(found => {
      const shown = mainOutput(found);
      if (!shown || buffer.current.root !== root || latest.current.stage !== next) return;
      autoOpenedJobs.current.add(found.id);
      addRunOutput(found, shown, { message: `${shown.name} of the last run is in a new tab.`, label: `Open ${shown.name}` });
    }).catch(() => undefined); // its record is gone: the stage is shown without it
  };
  // Open evidence (docs/user-guide/OPEN_EVIDENCE.md): the report of one finding of a saved run, in the viewer, with the line the
  // tool's output names. The service reads the run's saved files; nothing is run.
  const openEvidence = (jobId: string, selector: EvidenceSelector = {}) => {
    void Promise.all([api.getJob(jobId), api.runEvidence(jobId, selector)])
      .then(([found, evidence]) => {
        openOutput(found, evidenceArtifact(evidence), evidence);
        // What a timing finding showed is kept: the next step of that failed build is then its clock constraint.
        if (project) setEvidenceSeen(seen => {
          const note = { relevant: evidence.constraintRelevant, check: evidence.check, constraint: evidence.constraint }, old = seen[jobId];
          return old && clockFits(old) && !clockFits(note) ? seen : noteEvidence(project.descriptorPath, seen, jobId, note);
        });
      })
      .catch((reason) => setNotice(reason instanceof Error ? reason.message : String(reason)));
  };

  // The evidence view's link to the clock: the project's own constraint file at that line, else the clock setting.
  const constraintLink = (evidence: RunEvidence) => {
    if (!project || !clockFits({ relevant: evidence.constraintRelevant, check: evidence.check })) return null;
    const target = clockEdit(project.descriptor.asic?.sdc, evidence.constraint, evidence.runId);
    return { label: target.command === "open.file" ? "Open constraint" : "Open clock setting", open: () => execute(target.command, target.args) };
  };

  /** `replaced`: the workspace closed a preview because the next one opened. That is not a user close, so nothing else takes the front. */
  const closeOutput = (key: string, replaced = false) => {
    setOutputTabs((current) => current.filter(({ job: outputJob, artifact }) => `${outputJob.id}:${artifact.path}` !== key));
    if (!replaced && activeOutputKey === key) { setActiveOutputKey(null); focusWorkspace("design"); }
  };

  // Everything of the other project is read first and shown in one step. Until then the open project, its file and its tabs stay as
  // they are: nothing of one project is ever shown, or saved, under another, and a project that cannot be read changes nothing.
  // A caller that waits for something before it has the project passes `started`, taken before that wait. `onShown` is called once the
  // project is on screen: what follows only asks for its tools, and has no time limit.
  const loadProject = useCallback(async (next: ProjectInfo, options: { readme?: boolean; started?: SwitchStart; onShown?: () => void } = {}) => {
    const { turn, from } = options.started ?? beginSwitch();
    const overtaken = () => turn < switches.current.shown;
    if (overtaken()) return;
    // Remembered at once, so a reload while it is being read comes back to it; a project that is not shown is forgotten again.
    const previous = rememberedProject();
    rememberProject(next.descriptorPath);
    const forget = () => { if (rememberedProject() === next.descriptorPath) rememberProject(shownProject.current ?? previous); };
    const key = workspaceKeyOf(next.descriptorPath);
    const reading = async () => {
      const [files, outputs] = await Promise.all([api.listFiles(next.root), savedOutputs(key, next.descriptorPath, next.root)]);
      // A project created from an example opens on its tutorial (README.md) when it has one.
      const readme = options.readme ? files.find((file) => file.kind === "file" && file.path === "README.md")?.path : undefined;
      const preferred = readme ?? next.descriptor.design?.sources[0] ?? next.descriptor.analog?.schematic ?? next.descriptor.layout?.source ?? next.descriptor.analog?.netlist ?? files.find((file) => file.kind === "file")?.path;
      const read = async (path: string) => ({ path, content: isViewOnlyPath(path) ? "" : await api.readFile(next.root, path) });
      // The file the person had open last, when it is still there.
      const last = readme ? null : lastFile(next.descriptorPath);
      let shown: { path: string; content: string } | null = last && files.some((file) => file.kind === "file" && file.path === last.file) ? await read(last.file).catch(() => null) : null;
      const line = shown ? last?.line ?? null : null;
      let unread: string | null = null;
      if (!shown && preferred) {
        try { shown = await read(preferred); } catch (reason) {
          // A declared file that was renamed or deleted: the project still opens, on its project file, where that can be put right.
          const descriptorName = next.descriptorPath.split(/[\\/]/).at(-1)!;
          shown = await read(descriptorName).catch(() => { throw reason; });
          unread = `${preferred} could not be read, so ${next.descriptor.name} opened on ${descriptorName}. ${reason instanceof Error ? reason.message : String(reason)}`;
        }
      }
      return { files, outputs, readme, shown, line, unread };
    };
    const { files: nextFiles, outputs, readme, shown, line, unread } = await reading().catch((reason: unknown) => { forget(); throw reason; });
    if (overtaken()) { forget(); return; }
    if (typedSince(from)) {
      forget();
      throw new Error(`${next.descriptor.name} was not opened: the open file changed while it was being read. Save it, then open the project again.`);
    }
    switches.current.shown = turn;
    shownProject.current = next.descriptorPath;
    // The view belongs to the file on the screen, which may be the one from last time. Else a project with RTL (or nothing yet, a new empty project) starts in the digital view.
    const initialDomain = (shown && domainOfFile(shown.path, next.descriptor)) ?? (next.descriptor.analog && !next.descriptor.design ? "analog" : next.descriptor.layout && !next.descriptor.design ? "layout" : "digital");
    const question = ++toolTurns.current.tool; // before the step below: what its effects ask is newer
    // Within this task, as in showFile: a key must not put the old project's text under a file of the new one.
    flushSync(() => {
      setSwitchHold(held => held > turn ? held : 0); // from this step on, auto save writes what is typed in the new project
      // The saved tabs and panels come with the project, in the same step.
      recoveredTabs.current = key;
      setOutputTabs(outputs); setActiveOutputKey(null); setArrival(null); setSideFile(null);
      try { const panels = savedPanels(key); setResultsOpen(panels.resultsOpen); setResultsView(panels.resultsView); } catch { /* the workspace effect says so */ }
      setProject(next);
      setRecent(noteRecent(next.descriptorPath, next.descriptor.name));
      setFiles(nextFiles);
      setOverviewVisible(true); // beside the README too: it names the next step
      // The stage in the same step as the project: its workspace mounts with its own saved layout, never with the previous project's stage.
      const opening = loadStage(next.descriptorPath);
      setStage(opening);
      askedFor.current = []; // what the last project was asked to show is not asked of this one
      if (hasSavedLayout(next.descriptorPath, opening)) setWorkspaceFocus(undefined); // a saved layout keeps its own front tabs
      else focusWorkspace(readme ? "design" : "overview", true);
      setActivePath(shown?.path ?? null);
      setContent(shown?.content ?? "");
      setSavedContent(shown?.content ?? "");
      setEditorLoad(turn);
      setProbeLine(line); setRevealRequest(0); // the new editor goes to the line and leaves the focus where it is
      if (unread) setNotice(unread);
      setSelectedDomain(initialDomain);
      setTool(null); setPostLayoutTool(null); setRcTool(null); setFlowTool(null); setUnanswered({});
      setRcThreshold(next.descriptor.layout?.postLayout?.rcThresholdMilliohms ?? 0);
      setJob(null); setAnalogJob(null); setLayoutJob(null); setPostLayoutJob(null); setRcJob(null); setSelectedLayoutRun("verification"); setFlowJob(null);
      setEmbeddedVisible(false);
      setTerminalRequest({ cwd: "", command: "", nonce: 0 }); // the previous project's folder and command stay with it
      setRefusedStart(null); // and so does a question about a start
    });
    options.onShown?.();
    // The tools are asked once the project is on screen; answers for a project that was left meanwhile are dropped. Nobody waits for them:
    // on a slow PC they take half a minute, and a window that stayed busy so long refused F5 in the project it already showed.
    const askTools = async () => {
      const { asic, layout } = next.descriptor, path = next.descriptorPath;
      let said = false;
      // The project is open: what failed is only a question, and it must not read as a project that did not open. Said once.
      const failed = (why: string | null) => { if (why !== null && !said) { said = true; setNotice(`${next.descriptor.name} is open, but its tools could not be checked: ${why}`); } };
      failed(await askTool("tool", setTool, () => initialDomain === "digital" ? api.verilatorStatus(path) : initialDomain === "analog" ? api.ngspiceStatus(path) : api.layoutStatus(path), turn, question));
      if (layout?.postLayout) {
        failed(await askTool("drawn", setPostLayoutTool, () => api.postLayoutStatus(path), turn, taken.drawn));
        failed(await askTool("rc", setRcTool, () => api.rcTransientStatus(path), turn, taken.rc));
      }
      if (asic) failed(await askTool("flow", setFlowTool, () => api.flowStatus(asic.flow, asic.pdk, asic.scl, path), turn, taken.flow));
    };
    const turns = toolTurns.current, taken = { drawn: ++turns.drawn, rc: ++turns.rc, flow: ++turns.flow }; // now, for the same reason: they are asked one after the other
    void askTools();
  }, []);

  /** The folder of the open project, when it is not there any more. */
  const [goneRoot, setGoneRoot] = useState<string | null>(null);
  const openRoot = useRef<string | null>(null); openRoot.current = project?.root ?? null;
  const lookForProject = useCallback(async (open: ProjectInfo) => {
    const there = await api.openProject(open.descriptorPath).then(() => true, reason => !/ is not there any more/.test(String(reason)));
    if (openRoot.current !== open.root) return there; // another project is open by now
    setGoneRoot(there ? null : open.root);
    if (!there) setNotice(null);
    return there;
  }, []);
  // Every action in a folder that is gone fails with the same sentence: then the project itself is asked for, once.
  useEffect(() => { if (project && notice && !notice.good && notice.text.includes("not there any more")) void lookForProject(project); }, [notice, project, lookForProject]);
  useEffect(() => setGoneRoot(null), [project?.descriptorPath]);
  // It can come back by itself, for example a drive that was away. Only its list of files is asked for, again and again; the project itself once, when its file is in there.
  useEffect(() => {
    if (!project || goneRoot !== project.root) return;
    let live = true, timer = 0;
    const again = () => { timer = window.setTimeout(() => void api.listFiles(project.root)
      .then(async found => { if (live && found.some(file => file.path === project.descriptorPath.split(/[\\/]/).at(-1)) && await lookForProject(project)) void refreshFiles(); }).catch(() => undefined).then(() => { if (live) again(); }), 3000); };
    again();
    return () => { live = false; window.clearTimeout(timer); };
  }, [goneRoot, project, lookForProject]);
  const initialRecovery = useRef(false);
  /** The last project is back, or there is none to bring back: from here on, what changes in the window is the person's doing. */
  const [recovered, setRecovered] = useState(false);
  /** The project that this window opens by itself, until it is there or did not open. The start page can be looked at meanwhile. */
  const [opening, setOpening] = useState<string | null>(rememberedProject), [startPage, setStartPage] = useState(false);
  const openingName = !project && opening && connection !== "offline" ? recent.find(item => sameFile(item.path, opening))?.name ?? opening.split(/[\\/]/).at(-1)!.replace(/\.[^.]+$/, "") : null;
  useEffect(() => {
    if (connection !== "connected" || initialRecovery.current || project) return;
    initialRecovery.current = true;
    void takeOpenedProject().then(async asked => { // a double click on a project in Windows comes before the project of the last time
      const path = asked ?? rememberedProject();
      setOpening(path);
      if (!path) return;
      const started = beginSwitch();
      await api.openProject(path).then(next => loadProject(next, { started })).catch(async reason => {
        if (!await showDamaged(path, reason)) setNotice(asked ? `${asked} did not open: ${reason instanceof Error ? reason.message : String(reason)}` : `Could not reopen the last project. ${reason instanceof Error ? reason.message : String(reason)}`);
      });
    }).finally(() => { setRecovered(true); setOpening(null); });
  }, [connection, project, loadProject]);

  /** Does one thing the person asked for. `sign` says what the window waits for if it takes a while; `say` changes it on the way, for
   * something that first asks for a file or has several parts. */
  const run = async (operation: (say: (text: string) => void) => Promise<void>, sign?: string) => {
    const id = ++signs.current;
    const say = (text: string) => setBusySign({ id, text });
    setBusy(true);
    setNotice(null);
    if (sign) say(sign);
    try {
      await operation(say);
    } catch (error) {
      if (error instanceof FileLoaded || notStarted(error)) return; // said already, or the person did not start it: nothing is wrong
      if (error instanceof ClockKept) return tell(error.message); // the person chose it
      const message = error instanceof Error ? error.message : "Something went wrong";
      if (!project || !isToolchainRefusal(message)) setNotice(message);
      else if (buffer.current.root === project.root) setRefusedStart({ descriptorPath: project.descriptorPath, message, again: () => void run(operation, sign) });
      else setNotice(`${project.descriptor.name}: ${refusalHeadline(message)}`); // another project is on screen by now: the choices belong to this one
    } finally {
      setBusy(false);
      setBusySign(now => now?.id === id ? null : now);
    }
  };

  /** The same for a form that has to know: true when it worked. */
  const worked = async (operation: () => Promise<void>): Promise<boolean> => { let done = false; await run(async () => { await operation(); done = true; }); return done; };

  /** Starts a run: what the last one had to say goes. Pressed twice before the button could wait, it starts once. */
  const starting = useRef(false);
  const startRun: typeof run = async (operation, sign) => {
    if (starting.current) return;
    starting.current = true;
    setArrival(null);
    try { await run(operation, sign); } finally { starting.current = false; }
  };

  const createProjectFiles = (starter?: StarterPlan) => run(async () => {
    if (!parentPath.trim()) throw new Error("Choose or enter a parent folder.");
    const started = beginSwitch();
    setParentNote(null); // the same answer once more is a new note: it is announced, and brought into view, again
    let next: ProjectInfo;
    try { next = await api.createProject(parentPath.trim(), projectName.trim(), starter ? "empty" : projectTemplate); } catch (reason) {
      const refused = refusedPlace(reason, projectName);
      setParentNote(refused);
      if (refused) return; // said at the field, or in the setup dialog in front of it, with the offer to make the folder
      throw reason;
    }
    if (starter) {
      try {
        for (const file of starter.files) {
          // Create first: reject an existing file instead of overwriting it.
          await api.fileOperation(next.descriptorPath, "create_file", file.path);
          await api.writeFile(next.root, file.path, file.content);
        }
        // The template's two texts speak about an example. These speak about this project.
        for (const text of starterDocs(projectName, starter)) await api.writeFile(next.root, text.path, text.content);
        next = await api.saveSettings(next, { ...next.descriptor, ...starter.settings });
      } catch (reason) {
        setProjectSetupOpen(false);
        await loadProject(await api.openProject(next.descriptorPath), { started });
        throw new Error(`Project created at ${next.root}, but file setup stopped: ${String(reason)}. Created files were kept. Inspect them and finish configuration in Project settings; do not recreate or rerun blindly.`);
      }
    }
    setProjectSetupOpen(false);
    if (rememberFolder && parentPath.trim() !== preferences.projectsFolder) updatePreferences({ ...preferences, projectsFolder: parentPath.trim() });
    await loadProject(next, { readme: true, started });
    if (starter?.opens === "microfabrication") setMicrofabricationOpen(true);
  }, "Making the project.");
  const createParentFolder = (path: string) => run(async () => {
    await makeProjectsFolder(path);
    setParentNote({ message: "The folder was created. Now create the project." });
  });
  /** An example is made at once. A project of one's own has a longer form: a folder or a name that cannot work is said before it opens. */
  const createProject = () => {
    setNotice(null);
    if (projectTemplate !== "empty") { void createProjectFiles(); return; }
    setParentNote(null);
    void run(async () => {
      try { await api.checkNewProject(parentPath.trim(), projectName.trim()); } catch (reason) {
        const refused = refusedPlace(reason, projectName);
        if (!refused) throw reason;
        setParentNote(refused);
        return;
      }
      setProjectSetupOpen(true);
    });
  };

  /** A drawing tool that works in this window now. One that has ended holds nothing any more. */
  const toolAtWork = embeddedTool && ["starting", "running"].includes(embeddedTool.status) ? embeddedTool : null;
  const toolsStopped = useRef(new Set<string>());
  const endTool = async (id: string) => {
    await api.stopEmbeddedTool(id);
    toolsStopped.current.add(id);
    setEmbeddedTool(null); setEmbeddedVisible(false); setNativeFocus(false);
  };
  /** The one way out of a project. Every question comes first: the drawing tool, forms with changes, the open file. Nothing has happened
   * until `go`, which ends the tool: call it once the next project is there. Null: the person stays. `asking`: the open form that wants
   * to leave; it is not asked about, and there is no way back to the tool behind it. */
  const leaveProject = async (then: string, asking?: string): Promise<{ from: Held; go: () => Promise<void> } | null> => {
    const tool = toolAtWork, name = tool ? toolLabel(tool.tool) : "";
    if (tool) {
      const answer = await ask({ title: `${name} is still open`, message: `Save your work in ${name} first. What is not saved there is lost.`,
        ...(asking ? { yes: `Stop ${name}`, danger: "yes" as const } : { yes: `Back to ${name}`, other: `Stop ${name}`, danger: "other" as const }) });
      if (answer === "yes" && !asking) openPanel(panelHost, "native");
      if (answer !== (asking ? "yes" : "other")) return null;
    }
    const forms = unsavedWork().filter(form => form !== asking);
    if (forms.length && await ask({ title: "Unsaved changes", message: "These changes are not saved:", list: forms, yes: "Discard changes", no: "Go back", danger: "yes" }) !== "yes") return null;
    const from = await leaveUnsaved(then);
    return from && { from, go: async () => { if (tool) await endTool(tool.id); else { setEmbeddedTool(null); setEmbeddedVisible(false); setNativeFocus(false); } } };
  };

  /** `failed` answers for a project that did not open; without it the reason is a message. */
  const openProjectFrom = (choose: () => Promise<string | null>, failed?: (reason: unknown) => void) => async () => {
    const left = await leaveProject("Opening another project replaces it in the editor.");
    if (!left) return;
    await run(async say => {
      const started = beginSwitch(left.from);
      setSwitchHold(started.turn);
      try {
        const descriptorPath = await choose();
        if (!descriptorPath) return;
        say("Opening the project.");
        let next: ProjectInfo;
        try { next = await api.openProject(descriptorPath); } catch (reason) {
          if (await showDamaged(descriptorPath, reason)) return;
          if (!failed) throw reason;
          failed(reason); return;
        }
        await left.go();
        await loadProject(next, { started });
      } finally { setSwitchHold(held => held === started.turn ? 0 : held); }
    });
  };
  const openProject = openProjectFrom(() => selectPath("project", undefined, startFolder(project?.descriptorPath ?? null, rememberedProject() ?? recent[0]?.path ?? null)));
  const openProjectPath = (path: string) => openProjectFrom(async () => path)();
  /** A project that was double-clicked in Windows while this window is open. It goes the way of every other opening, with all its questions. */
  const openHandedOver = async () => {
    const path = await takeOpenedProject();
    if (!path || (project && sameFile(project.descriptorPath, path))) return; // that project is on screen, and the window is in front
    if (modalOpen()) { setNotice(`Finish the open dialog, then open ${path.split(/[\\/]/).at(-1)} again.`); return; }
    await openProjectPath(path);
  };
  useEffect(() => watchSavedFiles(({ number, name, folder, ok }) => {
    if (!ok) { setNotice(`${name} could not be saved. Try again.`); return; }
    setArrival({ message: `Saved ${name} in ${folder}.`, label: "Show in folder", open: () => void showSaved(number).catch(() => setNotice(`${name} is not there any more.`)) });
  }), []);
  const handedOver = useRef(openHandedOver); handedOver.current = openHandedOver;
  useEffect(() => watchOpenedProject(() => void handedOver.current()), []);
  /** A project of the list. Its file is looked for when it is clicked, not for all of them at each start. */
  const openRecent = (path: string) => openProjectFrom(async () => path, reason => {
    const name = recent.find(item => item.path === path)?.name ?? "This project";
    void ask({ title: `${name} did not open`, message: `It was in ${folderOf(path)}. ${reason instanceof Error ? reason.message : String(reason)}`, yes: "Choose the file", other: "Remove from list" })
      .then(answer => { if (answer === "yes") void openProject(); else if (answer === "other") setRecent(forgetRecent(path)); });
  })();

  /** What runs in the service now, in any project. */
  const runningWork = useRunningWork(connection, [runsChanged, embeddedTool?.id, embeddedTool?.status, project?.root, setupIsActive(runtimeSetup)].join("|"));
  // A run that ends gives Linux time again: the window asks soon and not in five minutes.
  const runsGoing = runningWork.filter(isRun).length;
  const runsBefore = useRef(0);
  const askRuntimeSoon = readiness.askSoon;
  useEffect(() => {
    if (runsGoing < runsBefore.current) askRuntimeSoon();
    runsBefore.current = runsGoing;
  }, [runsGoing, askRuntimeSoon]);
  /** The one drawing tool that has its picture in a NanoMuck window; it can belong to another project. */
  const drawingTool = runningWork.find(item => isTool(item) && item.id.startsWith("embed-")) ?? null;
  // A tool runs on when the page is loaded again or a new window is opened: its tab comes back. Once for each start, so a tab that the person closed stays closed.
  const toolsShown = useRef(new Set<string>());
  useEffect(() => { if (embeddedTool) toolsShown.current.add(embeddedTool.id); }, [embeddedTool?.id]);
  useEffect(() => {
    if (!drawingTool || !project || toolAtWork || !sameFolder(drawingTool.projectRoot, project.root) || toolsShown.current.has(drawingTool.id)) return;
    const owner = project.descriptorPath;
    toolsShown.current.add(drawingTool.id);
    void api.getEmbeddedTool(drawingTool.id).then(found => {
      if (!["starting", "running"].includes(found.status) || shownProject.current !== owner) return;
      setEmbeddedTool(found); openPanel(panelHost, "native");
    }).catch(() => undefined);
  }, [drawingTool?.id, project?.root, toolAtWork?.id]);
  /** Makes room for a drawing tool: one can be open at a time. False: the person keeps the open one, or it is the one asked for and is shown.
   * `path` null: a place inside a file is asked for, which needs its own start; undefined: the tool, whatever it has open. */
  const freeDrawingTool = async (next: string, path?: string | null): Promise<boolean> => {
    const seen = drawingTool && { id: drawingTool.id, tool: drawingTool.tool ?? "", path: drawingTool.path, here: sameFolder(drawingTool.projectRoot, project?.root) };
    const open = [toolAtWork && { id: toolAtWork.id, tool: toolAtWork.tool, path: toolAtWork.path, here: true }, seen].find(item => item && !toolsStopped.current.has(item.id));
    const now = open && await api.getEmbeddedTool(open.id).catch(() => null); // it can have been closed a moment ago
    if (!open || !now || !["starting", "running"].includes(now.status)) return true;
    const name = toolLabel(open.tool), other = !open.here && drawingTool?.descriptorPath;
    const show = () => { setEmbeddedTool(now); openPanel(panelHost, "native"); };
    if (open.here && open.tool === next && (path === undefined || path === open.path)) { show(); return false; }
    const back = open.here ? `Back to ${name}` : other ? "Open that project" : null;
    const answer = await ask({
      title: `${name} is still open`,
      message: `${name} is open${open.path ? ` on ${open.path}` : ""}${open.here ? "" : ` in ${drawingTool?.projectName ?? "another project"}`}. One drawing tool can be open at a time. Stop it to open ${next === open.tool ? "it anew" : toolLabel(next)}: what is not saved there is lost.`,
      ...(back ? { yes: back, other: `Stop ${name}`, danger: "other" as const } : { yes: `Stop ${name}`, danger: "yes" as const }),
    });
    if (back && answer === "yes") { if (open.here) show(); else if (other) void openProjectPath(other); }
    if (answer !== (back ? "other" : "yes")) return false;
    await endTool(open.id);
    return true;
  };

  useEffect(() => { setHdlOpener((path, line) => openProbeSource(path, line)); });

  /** The text of a file for the editor. What goes wrong names the file. */
  const readNamed = async (root: string, path: string) => {
    try { return await api.readFile(root, path); }
    catch (reason) {
      const why = reason instanceof Error ? reason.message : String(reason);
      throw notStarted(reason) || why.includes(path) ? reason : new Error(`${path} did not open. ${why}`);
    }
  };
  const openFile = async (path: string) => {
    if (!project) return;
    // The file already open keeps its unsaved text: it only comes to the front.
    if (buffer.current.dirty && buffer.current.path === path) { ++reads.current; setActiveOutputKey(null); openPanel(panelHost, "design"); return; }
    const from = await leaveUnsaved(`Opening ${path} replaces it in the editor.`);
    if (!from) return;
    const turn = ++reads.current;
    await run(async () => {
      // Images and binary files are shown, never read into the text editor.
      const nextContent = isViewOnlyPath(path) ? "" : await readNamed(project.root, path);
      if (!mayReplace(from, path, turn)) return;
      showFile(path, nextContent, () => setProbeLine(null));
      openPanel(panelHost, "design");
      latest.current.followFile(path);
    });
  };

  /** Explorer, "Open to the side": a second file beside the open one. The open file and what is typed in it stay. */
  const openBeside = (path: string) => {
    setSideFile(path);
    focusWorkspace("side");
    if (sideFile === null && !workspace.current?.canSplit()) setNotice("There is no room for a second column in this window, so the file opened as a tab.");
  };
  /** The file beside is wanted for writing: it changes places with the open one, which is asked about when it is not saved. */
  const swapSides = async () => {
    const beside = sideFile, open = activePath;
    if (beside === null) return;
    if (beside !== open) await openFile(beside); else openPanel(panelHost, "design");
    if (open !== null && open !== beside && buffer.current.path === beside && canStandBeside(open)) setSideFile(open);
  };

  // Editor navigation (Go to Definition, hover ports) uses the design's module index:
  // refreshed when a project opens and whenever a file is saved.
  const [designIssues, setDesignIssues] = useState<string[] | null>(null);
  useEffect(() => {
    setHdlIndex({}); setDesignIssues(null);
    if (!project?.descriptor.design) return;
    let alive = true;
    void api.designHierarchy(project.descriptorPath).then((index) => { if (alive) { setHdlIndex(index.definitions ?? {}); setDesignIssues(findingsIn(index)); } }).catch(() => undefined);
    return () => { alive = false; };
  }, [project?.descriptorPath, project?.descriptor.design, savedContent]);

  const refreshOverview = useCallback(async () => {
    const request = ++overviewRequest.current;
    setOverviewError(null);
    if (!project) { setOverview(null); return; }
    try {
      const next = await api.projectOverview(project.descriptorPath);
      if (request === overviewRequest.current) setOverview({ of: project.descriptorPath, read: next, at: request });
    } catch (reason) {
      if (request === overviewRequest.current) setOverviewError(reason instanceof Error ? reason.message : String(reason));
    }
  }, [project?.descriptorPath]);
  useEffect(() => {
    setOverview(null); setReviewInitialJob(undefined); setSettingsSection(undefined);
    setEvidenceSeen(project ? loadEvidence(project.descriptorPath) : {});
    void refreshOverview();
    return () => { ++overviewRequest.current; };
  }, [refreshOverview]);
  // Refresh after saves (debounced), when a run has ended, and while runs go on at most every ten seconds: an update that comes sooner is read then, never dropped.
  useEffect(() => { const timer = window.setTimeout(() => void refreshOverview(), 800); return () => window.clearTimeout(timer); }, [savedContent, refreshOverview]);
  useEffect(() => { if (runsEnded) void refreshOverview(); }, [runsEnded]);
  const overviewStamp = useRef(0);
  const overviewTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => { window.clearTimeout(overviewTimer.current); overviewTimer.current = undefined; }, [refreshOverview]);
  useEffect(() => {
    if (lastEvent?.type !== "job.updated" || !inProgress((lastEvent.payload.job as Job).status) || overviewTimer.current !== undefined) return;
    overviewTimer.current = window.setTimeout(() => {
      overviewTimer.current = undefined; overviewStamp.current = Date.now();
      void refreshOverview();
    }, Math.max(0, overviewStamp.current + 10_000 - Date.now()));
  }, [lastEvent, refreshOverview]);
  useEffect(() => { try { window.localStorage.setItem("nanomuck.dock.open", dockOpen ? "1" : "0"); window.localStorage.setItem("nanomuck.dock.height", String(Math.round(dockHeight))); } catch { /* storage unavailable */ } }, [dockOpen, dockHeight]);
  const runtimeProblems: Problem[] = (toolchain?.checks ?? []).filter((check) => !check.ok).map((check) => ({
    id: `runtime-${check.id}`, source: "runtime", severity: "warning", message: `${check.label}: ${check.detail}`, action: "tools.runtime",
  }));
  /** The current chip is accepted and yet slower than its clock in one case. A build that was not accepted has its own findings. */
  const chipResult = overview?.results.find(result => result.kind === "asic_flow"), slowCase = chipResult && (chipResult.underlying ?? chipResult.state) !== "failed" ? chipResult.slow : null;
  const allProblems: Problem[] = [...(overview?.problems ?? []), ...runtimeProblems,
    ...(embeddedTool?.status === "failed" ? [{ id: `native-${embeddedTool.id}`, source: "runtime" as const, severity: "error" as const, message: embeddedTool.error ?? "Native session failed", action: "tools.native" }] : [])];
  /** The Problems tab shows its error count (or its warning count) as a mark, which is also all a collapsed console rail shows of it. */
  const problemErrors = allProblems.filter(problem => problem.severity === "error").length;
  const problemWarnings = allProblems.filter(problem => problem.severity === "warning").length;
  const problemMark: TileMark | undefined = problemErrors > 0 ? { text: String(problemErrors), tone: "danger", label: `${problemErrors} ${problemErrors === 1 ? "error" : "errors"}` }
    : problemWarnings > 0 ? { text: String(problemWarnings), tone: "warn", label: `${problemWarnings} ${problemWarnings === 1 ? "warning" : "warnings"}` } : undefined;
  const openDock = (tab: DockTab, source: Problem["source"] | "all" = "all", open?: { job?: string }) => { setDockTab(tab); setDockSource(source); setDockOpenOnly(open ? { ...open, at: Date.now() } : null); openPanel(panelHost, "problems"); };
  const resizeDock = () => {
    const move = (event: PointerEvent) => setDockHeight(Math.min(window.innerHeight * 0.7, Math.max(120, window.innerHeight - event.clientY - 26)));
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  // One dispatcher for every "go there" action: dashboard, Problems panel, guide. They are registry commands (app/src/ide/commands.ts); an unknown name is ignored.
  const runAction = (action: string, context: CommandArgs = {}) => { if (action && findCommand(action, commandState)) execute(action, context); };
  /** `settings.<section>` in a finding opens that part of the project settings; every other name is a command. */
  const problemAction = (problem: Problem) => problem.action?.startsWith("settings.") ? openProjectSettings(problem.action.slice("settings.".length)) : runAction(problem.action ?? (problem.file ? "open.file" : ""), problem);
  /** `field`: the setting that the pressed button is about; the cursor goes there. */
  const openProjectSettings = (section?: string, field?: string) => { setSettingsSection(section); setSettingsField(field); setSettingsOpen(true); };
  const openRelevantSettings = (section: string, field?: string) => openProjectSettings(section, field);
  /** Checks a finished build's acceptance again, for a chip with its pad ring on the real layout; nothing is built. */
  const recheckBuild = async (id: string) => {
    if (!project || rechecking) return;
    const owner = project.descriptorPath;
    setRechecks(all => ({ ...all, [owner]: id })); setNotice(null);
    try {
      const checked = await api.recheckJob(id, owner);
      if (shownProject.current !== owner) return; // the answer is saved with that project
      setFlowJob(current => !current || current.id === checked.id ? checked : current);
      await refreshOverview();
      (checked.buildEvidence?.accepted ? tell : setNotice)(recheckResult(checked));
    } catch (reason) { if (shownProject.current === owner) setNotice(reason instanceof Error ? reason.message : String(reason)); } finally { setRechecks(({ [owner]: _done, ...others }) => others); }
  };
  const [focusParameter, setFocusParameter] = useState<string | null>(null);
  const fixProblem = (problem: Problem, fix: ProblemFix) => {
    if (fix.kind === "settings") openRelevantSettings(fix.section, fix.field);
    else if (fix.kind === "command") runAction(fix.command, fix.file ? { file: fix.file } : problem);
    else if (fix.kind === "recheck") void recheckBuild(problem.job!);
    else if (fix.kind === "use-file") addToList(fix.file, fix.useFor);
    else if (fix.kind === "use-top" || fix.kind === "size" || fix.kind === "clock-port" || fix.kind === "keep-file") void takeOffer(fix);
    else if (fix.kind === "clocks") void makeClocksEqual();
    else if (fix.kind === "parameter") { openPanel(panelHost, "flow"); setFocusParameter(fix.name); }
    else void api.getJob(problem.job!).then(setDrcJob).catch(reason => setNotice(String(reason)));
  };
  const problemFixes = (problem: Problem) => (project ? fixesFor(problem, Boolean((project.descriptor as { chip?: unknown }).chip), project.descriptor.asic?.sdc, targetProfile) : []);
  const evidenceOf = (problem: Problem) => { if (problem.job) openEvidence(problem.job, problemSelector(problem)); };
  const openRun = (projectRun: ProjectRun) => {
    void api.getJob(projectRun.id).then((found) => {
      if (found.kind === "asic_flow") { setStepFocus(null); setStepJob(found); }
      else if (found.artifacts.length) openOutput(found, found.artifacts[0]);
      else setNotice(found.error ?? (found.status === "cancelled" ? `${projectRun.label} was stopped. What it had written until then is in the project folder, in .wafersmith/runs/${found.id}.` : `${projectRun.label} ${found.status}; it has no files to show.`));
    }).catch((reason) => setNotice(String(reason)));
  };

  /** Opens a file at a line. It never saves or drops an unsaved file on its own: another file is asked about first, and the file already open is only scrolled. */
  const openProbeSource = async (path: string, line: number) => {
    if (!project) return;
    const keep = dirty && path === activePath;
    const from = keep ? buffer.current : await leaveUnsaved(`Opening ${path} replaces it in the editor.`);
    if (!from) return;
    const turn = ++reads.current;
    await run(async () => {
      if (!keep) {
        const source = isViewOnlyPath(path) ? "" : await readNamed(project.root, path);
        // Text typed into this very file meanwhile stays, and the link then only moves to the line.
        if (!(buffer.current.root === from.root && buffer.current.path === path && typedSince(from))) {
          if (!mayReplace(from, path, turn)) return;
          showFile(path, source, () => setProbeLine(line));
        }
      }
      setActiveOutputKey(null); setProbeLine(line);
      workspace.current?.uncover("design"); openPanel(panelHost, "design");
      latest.current.followFile(path);
      setRevealRequest((value) => value + 1);
    });
  };
  // Reveal the requested line once the editor shows the new file (a fixed delay raced the
  // model swap and left the view at line 1).
  const [revealRequest, setRevealRequest] = useState(0);
  useEffect(() => {
    if (!revealRequest || !probeLine) return;
    const frame = window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      editorRef.current?.setPosition({ lineNumber: probeLine, column: 1 });
      editorRef.current?.revealLineInCenter(probeLine);
      editorRef.current?.focus();
    }));
    return () => window.cancelAnimationFrame(frame);
  }, [revealRequest, activePath]);

  const openLatestGates = async () => {
    if (!project) return;
    const from = await leaveUnsaved("Opening the latest gate netlist replaces it in the editor.");
    if (!from) return;
    const turn = ++reads.current;
    await run(async () => {
      const current = openNetlist(flowJob, outputTabs);
      const latest = current ? { path: current.path } : await api.latestSynthesis(project.root);
      if (!latest) throw new Error("No synthesis netlist yet. Run Build ASIC once for this project.");
      const nextContent = await api.readFile(project.root, latest.path);
      if (!mayReplace(from, latest.path, turn)) return;
      showFile(latest.path, nextContent);
      openPanel(panelHost, "design");
    });
  };

  useEffect(() => {
    if (job?.status !== "succeeded" || autoOpenedJobs.current.has(job.id) || testList?.tests.some(test => test.jobId === job.id)) return; // several tests would open as many waveforms: the list has a button for each
    const waveform = job.artifacts.find((artifact) => artifact.mediaType === "application/vnd.vcd" || artifact.name.endsWith(".vcd"));
    if (waveform) {
      autoOpenedJobs.current.add(job.id);
      addRunOutput(job, waveform);
    }
  }, [job]);
  /** The simulator ends well too when the test printed that it failed. The overview, which reads what the test said, comes a moment later. */
  const testsAtWork = useRef(new Set<string>());
  useEffect(() => {
    if (job && inProgress(job.status)) testsAtWork.current.add(job.id);
    if (job?.status !== "succeeded" || !testsAtWork.current.has(job.id) || verdictOf(overview, job.id)?.state !== "failed") return;
    testsAtWork.current.delete(job.id);
    if (testList?.tests.some(test => test.jobId === job.id)) return; // said once for all of them, below
    const alone = testsOf(overview?.results.find(result => result.kind === "simulation"))?.find(part => part.job === job.id);
    setArrival({ message: alone ? `The test ${alone.label} failed${alone.detail ? `: ${alone.detail}` : "."}` : overview?.results.find(result => result.job === job.id)?.detail || "The test says that it failed.", label: "Open Run output", failed: true, open: () => { showInRunOutput(job); showFailedCard(); } });
  }, [job, overview]);
  /** The list that this window has seen at work. It says that tests failed once, when the overview has read the last of them. */
  const listAtWork = useRef("");
  useEffect(() => {
    if (listRuns(testList)) { listAtWork.current = testList.id; return; }
    const row = overview?.results.find(result => result.kind === "simulation"), parts = testsOf(row);
    if (!testList || listAtWork.current !== testList.id || !parts || testList.tests.some(test => test.jobId && !parts.some(part => part.job === test.jobId && part.state !== "running"))) return;
    listAtWork.current = "";
    // A build that waited for them says on its own page why it did not start.
    if (testList.status === "done" && !testList.pipeline && row!.state === "failed") setArrival({ message: row!.detail, label: "Open Run output", failed: true, open: () => showSimulationLog() });
  }, [testList, overview]);

  useEffect(() => {
    if (analogJob?.status !== "succeeded" || autoOpenedJobs.current.has(analogJob.id)) return;
    const waveform = analogJob.artifacts.find((artifact) => artifact.mediaType.includes("profile=waveform") || artifact.name === "waveforms.csv");
    if (waveform) {
      autoOpenedJobs.current.add(analogJob.id);
      addRunOutput(analogJob, waveform);
    }
  }, [analogJob]);

  useEffect(() => {
    if (layoutJob?.status !== "succeeded" || autoOpenedJobs.current.has(layoutJob.id)) return;
    const preview = layoutJob.artifacts.find((artifact) => artifact.name.endsWith(".gds"))
      ?? layoutJob.artifacts.find((artifact) => artifact.name === "layout.png");
    if (preview) { autoOpenedJobs.current.add(layoutJob.id); addRunOutput(layoutJob, preview); }
  }, [layoutJob]);

  useEffect(() => {
    if (postLayoutJob?.status !== "succeeded" || autoOpenedJobs.current.has(postLayoutJob.id)) return;
    const waveform = postLayoutJob.artifacts.find((artifact) => artifact.name === "waveforms.csv");
    if (waveform) { autoOpenedJobs.current.add(postLayoutJob.id); addRunOutput(postLayoutJob, waveform); }
  }, [postLayoutJob]);

  useEffect(() => {
    if (rcJob?.status !== "succeeded" || autoOpenedJobs.current.has(rcJob.id)) return;
    const waveform = rcJob.artifacts.find((artifact) => artifact.name === "waveforms.csv");
    if (waveform) { autoOpenedJobs.current.add(rcJob.id); addRunOutput(rcJob, waveform); }
  }, [rcJob]);

  /** The builds that this window has seen at work: only their end is news. */
  const seenBuilding = useRef(new Set<string>());
  useEffect(() => {
    if (flowJob && inProgress(flowJob.status)) seenBuilding.current.add(flowJob.id);
    if (!flowJob || !["succeeded", "failed"].includes(flowJob.status) || autoOpenedJobs.current.has(flowJob.id)) return;
    if (flowJob.stage === "partial" && flowJob.runOptions?.toStep === TIMING_STEP) {
      // The timing check has its answer. The page ASIC flow shows the chip again, if there is one: such a run is not a build.
      autoOpenedJobs.current.add(flowJob.id);
      const chip = latest.current.overview?.results.find(result => result.kind === "asic_flow")?.job, root = flowJob.projectRoot;
      if (chip) { autoOpenedJobs.current.add(chip); void api.getJob(chip).then(found => { if (buffer.current.root === root) setFlowJob(current => current?.id === flowJob.id ? found : current); }).catch(() => undefined); }
      if (!seenBuilding.current.has(flowJob.id)) return;
      const show = () => { showCheckCard("timing", true); openPanel(panelHost, "characterization"); };
      if (atWork()) setArrival({ message: "The timing check is finished.", label: "Look at the times", open: show });
      else show();
      return;
    }
    if (flowJob.stage === "partial") {
      // A debug run stops early on purpose: show its steps instead of a final view.
      autoOpenedJobs.current.add(flowJob.id);
      if (atWork()) setArrival({ message: "The debug run stopped where you asked.", label: "Show its steps", open: () => setStepJob(flowJob) });
      else setStepJob(flowJob);
      return;
    }
    if (flowJob.status === "failed") {
      autoOpenedJobs.current.add(flowJob.id);
      if (!seenBuilding.current.has(flowJob.id) || flowJob.experiment) return;
      const why = (flowJob.errorDetails?.message || flowJob.error || "The reason is in Problems.").split(/(?<=[.!?])\s|\n/)[0]!;
      setArrival({ message: `The ${flowJob.runOptions?.toStep === TIMING_STEP ? "timing check" : "build"} failed: ${why}`, label: "Open evidence", failed: true, open: () => openEvidence(flowJob.id) });
      if (!atWork() && workspace.current?.activePanelId() !== "inference") openDock("problems", "build");
      return;
    }
    const shown = buildOutput(flowJob);
    if (shown) {
      autoOpenedJobs.current.add(flowJob.id);
      addRunOutput(flowJob, shown, shown === buildLayout(flowJob) ? { message: "The build finished.", label: "Open the layout" } : undefined);
    }
  }, [flowJob]);

  /** The open project as of now: an action that saves first goes on with what it has just saved, and not with what was on the screen when it began. */
  const projectNow = useRef(project);
  projectNow.current = project;
  const heldNow = (owner: ProjectInfo) => projectNow.current?.root === owner.root ? projectNow.current : owner;
  /** The open project as it is on disk now, for everything that shows or saves its settings. The editor's text is the caller's business. */
  const holdProject = (next: ProjectInfo) => { projectNow.current = next; setProject(next); setRcThreshold(next.descriptor.layout?.postLayout?.rcThresholdMilliohms ?? 0); };
  /** Saves the settings of a form that shows the open project. When the project file is no longer the one the form shows, nothing is
   * written: the file is read again, so that the form shows what is there and the next try counts. */
  const saveSettings = async (owner: ProjectInfo, descriptor: ProjectInfo["descriptor"]): Promise<ProjectInfo> => {
    try { return await api.saveSettings(owner, descriptor); }
    catch (reason) {
      if (!/changed on disk/i.test(reason instanceof Error ? reason.message : String(reason))) throw reason;
      const now = await api.openProject(owner.descriptorPath);
      if (buffer.current.root === owner.root) showSavedProject(now);
      throw new Error("The project file was changed outside this form, so your change was not saved. The file was read again: check the values, then save again.");
    }
  };
  /** One save at a time: each one compares the file with what the one before it wrote. */
  const saving = useRef<Promise<void>>(Promise.resolve());
  /** The clock of the chip can stand in the timing file, too: a change of its period goes through ide/clockChange.ts, whoever makes it. */
  const asBuilt = (words: string) => overview && !flowJob && !stageRun("build", overview.results ?? [], "") ? words.replace(/Build again( to get a chip with it)?\./, "Build the chip.") : words;
  const clockHost: ClockHost = {
    project: () => projectNow.current, saveSettings, applied: next => { showSavedProject(next); }, goTo: (file, line) => { setSettingsOpen(false); setTtOpen(false); void latest.current.openProbeSource(file, line); },
    open: (root, path) => buffer.current.root === root && buffer.current.path === path ? { text: buffer.current.content, saved: savedNow.current } : null,
    show: (text, saved = text) => { showNewer(saved); if (saved !== text) setContent(text); },
    inTurn: async work => {
      const before = saving.current;
      let done = () => {};
      saving.current = new Promise(resolve => { done = resolve; });
      try { await before; return await work(); } finally { done(); }
    },
    tell: (text, next) => { window.setTimeout(() => tell(asBuilt(text), next)); }, // after the words of the form that saved: these have the Undo
    warn: setNotice,
  };
  const saveProject = (owner: ProjectInfo, descriptor: ProjectInfo["descriptor"]) => saveWithClock(clockHost, owner, descriptor);
  const takeClock = (periodNs: number) => void run(async () => { if (project) { guardProjectFile(project, "change the clock"); await setClock(clockHost, project, periodNs); } });
  const makeClocksEqual = () => run(async () => { if (project) { guardProjectFile(project, "press the button again"); await equalClocks(clockHost, project); } });
  /** Raised when the person loads the file instead of their text: a save that waited meanwhile holds that text and must not write it. */
  const loadedInstead = useRef(0);
  const save = useCallback(async (automatic = false) => {
    // A file that was deleted outside is written again with the text that is on screen, but only when the person says so.
    const again = missing.current === activePath;
    if (!project || !activePath || !(dirty || again) || (automatic && again)) return;
    setBusy(true);
    setNotice(null);
    // The person may have gone to another file while the write was on its way: that file is not this text, saved or not.
    const here = () => buffer.current.root === project.root && buffer.current.path === activePath;
    const before = saving.current, loads = loadedInstead.current;
    let done = () => {};
    saving.current = new Promise(resolve => { done = resolve; });
    try {
      await before;
      if (loadedInstead.current !== loads) throw new FileLoaded(activePath);
      try { await api.writeFile(project.root, activePath, content, here() && !again ? savedNow.current : undefined); }
      catch (reason) {
        if (!fileChanged(reason)) throw reason;
        if (automatic) throw new Error(`${activePath} was changed outside this window, so it is not saved automatically. Save it (Ctrl+S) to choose which text stays.`);
        const answer = await askUnsaved({ title: "The file was changed elsewhere", save: "Keep my text", discard: "Load the file",
          message: `${activePath} was changed by another program or window after it was read here. Keep your text and replace the file, or load the file and drop your text?` });
        if (answer === "cancel") throw new Error(`${activePath} is not saved: it was changed outside this window.`);
        if (answer === "discard") {
          const text = await api.readFile(project.root, activePath);
          loadedInstead.current += 1;
          if (here()) showNewer(text, true);
          throw new FileLoaded(activePath);
        }
        await api.writeFile(project.root, activePath, content);
      }
      if (here()) setSavedContent(content);
      // The forms save the project they hold with one value changed: it must be the one that is on disk now. The service has checked the text.
      if (project.descriptorPath.split(/[\\/]/).at(-1) === activePath && buffer.current.root === project.root) holdProject({ ...project, descriptor: JSON.parse(content) as ProjectInfo["descriptor"] });
    } catch (error) {
      if (error instanceof FileLoaded) tell(error.message); else setNotice(error instanceof Error ? (error.message.startsWith(NO_SERVICE) ? `Not saved: ${NO_SERVICE} Your text stays in the window. Try again in a moment.` : error.message.includes(activePath) ? error.message : `${activePath} is not saved. ${error.message}`) : `${activePath} is not saved.`);
      throw error;
    } finally {
      done();
      setBusy(false);
    }
  }, [activePath, content, dirty, project]);

  const STARTS_TESTS = "Starting the tests. Waiting for Linux.";
  /** `engine`: the other simulator, for this one run. */
  const simulateWith = (engine?: "iverilog") => startRun(async () => {
    if (!project) return;
    if (dirty) await save();
    const { descriptor } = heldNow(project); // what was just saved can be the project file
    if (!descriptor.simulation) {
      // A circuit is open and the project names none yet: this one is meant.
      const path = activePath ?? "", circuit = !descriptor.analog && isCircuit(path) && !isRunCopy(path) && withFiles(descriptor, [{ path, kind: isDrawing(path) ? "schematic" : "spice", text: "" }]);
      if (!circuit || engine) throw new Error("This project has no test to simulate yet. Press + in the Explorer and choose Testbench.");
      void applySavedProject(await saveProject(heldNow(project), circuit)).catch(() => undefined); // asks the tools again, which can take seconds
      setAnalogJob(await api.startSpiceSimulation(project.descriptorPath));
      openPanel(panelHost, "simulation");
      tell(`Simulate now runs ${path.split("/").at(-1)}. Its time and signals are in Analysis settings.`);
      return;
    }
    if (severalTests(descriptor) && !engine) return void await beginTests("all");
    const measure = measureRun(heldNow(project), undefined, engine);
    const next = await (measure ? api.startSimulation(project.descriptorPath, engine, undefined, undefined, measure) : engine ? api.startSimulation(project.descriptorPath, engine) : api.startSimulation(project.descriptorPath));
    setJob(next);
    openPanel(panelHost, "simulation");
  }, several && !engine ? STARTS_TESTS : "Starting the simulation. Waiting for Linux.");
  const simulate = () => simulateWith(); // the buttons hand over their event
  /** Its messages can be faster than this answer: the list that they brought is newer. */
  const beginTests = async (which: "all" | "failed") => {
    const begun = await api.startTests(project!.descriptorPath, which, ...(measures(project!.descriptorPath) ? [true] : []));
    setTestList(known => known?.id === begun.id ? known : laterList(known, begun));
    openPanel(panelHost, "simulation");
  };
  const runFailedTests = () => startRun(async () => { if (!project) return; if (dirty) await save(); await beginTests("failed"); }, STARTS_TESTS);
  /** One test alone. Without a name the first one. `again`: with the random number and the simulator of an earlier run. */
  const runTest = (name?: string, again?: { seed: number; engine?: "verilator" | "iverilog" }) => startRun(async () => {
    if (!project) return;
    if (dirty) await save();
    const measure = measureRun(heldNow(project), name, again?.engine);
    setJob(await (measure ? api.startSimulation(project.descriptorPath, again?.engine, name, again?.seed, measure) : again ? api.startSimulation(project.descriptorPath, again.engine, name, again.seed) : api.startSimulation(project.descriptorPath, undefined, name)));
    openPanel(panelHost, "simulation");
  }, "Starting the simulation. Waiting for Linux.");

  /** `drawing`: the one on the screen becomes the circuit of the project first. */
  const runSpice = (drawing?: string) => startRun(async () => {
    if (!project?.descriptor.analog) throw new Error("This project does not define an analog simulation.");
    if (buffer.current.dirty) await latest.current.save();
    const about = drawing ? chosenCircuit(project.descriptor, drawing, content) : null;
    if (drawing) showSavedProject(await saveProject(project, chooseCircuit(project.descriptor, drawing)));
    const next = await api.startSpiceSimulation(project.descriptorPath);
    setAnalogJob(next);
    openPanel(panelHost, "simulation");
    if (about) tell(about.message, about.signals ? { label: "Analysis settings", run: openAnalysisSettings } : undefined);
  }, "Starting the simulation. Waiting for Linux.");
  const simulateAnalog = async () => {
    const asked = project && editorClosedFor !== activePath ? drawingQuestion(project, activePath, content) : null;
    if (!asked) return runSpice();
    const root = project!.root, sheets = files.map(file => file.path);
    if (await hasDrawing(simulatedCircuit(project!.descriptor), activePath!, sheets, path => api.readFile(root, path))) return buffer.current.root === root ? runSpice() : undefined;
    const answer = await ask(asked.question); // outside the start: the window is not busy while the question is open
    if (answer === "no" || buffer.current.root !== root) return;
    if (answer === "other") asked.keep();
    return runSpice(answer === "yes" ? activePath! : undefined);
  };

  const takeCircuit = (path: string) => run(async () => {
    if (!project?.descriptor.analog) return;
    if (dirty) await save(); // a drawing on screen can hold text that is not in its file yet
    const about = chosenCircuit(project.descriptor, path, content);
    showSavedProject(await saveProject(project, chooseCircuit(project.descriptor, path)));
    tell(about.message, about.signals ? { label: "Analysis settings", run: openAnalysisSettings } : undefined);
  });

  const applyAnalogAnalysis = (analysis: AnalogAnalysis, corner: AnalogCorner) => run(async () => {
    if (!project?.descriptor.analog) return;
    const descriptorName = project.descriptorPath.split(/[\\/]/).at(-1);
    if (!descriptorName) throw new Error("Project descriptor path is invalid.");
    if (dirty && activePath === descriptorName) throw new Error("Save the project descriptor before changing analysis settings.");
    const descriptor = structuredClone(project.descriptor);
    descriptor.analog!.analysis = analysis;
    if (descriptor.analog!.pdk) descriptor.analog!.corner = corner;
    showSavedProject(await saveProject(project, descriptor));
    tell("Analog analysis saved. Run SPICE to generate new results.");
  });

  const bridgePwm = () => run(async () => {
    if (!project?.descriptor.simulation || !project.descriptor.analog) throw new Error("Open a mixed digital/analog project first.");
    if (dirty) await save();
    const bridged = await api.bridgePwm(project.descriptorPath);
    const bench = buffer.current.path, here = () => buffer.current.root === project.root && buffer.current.path === bench;
    let kept = false;
    if (bench && bridged.paths.includes(bench) && here()) {
      const updated = await api.readFile(project.root, bench);
      if (here() && buffer.current.dirty) kept = updated !== savedNow.current; else if (here()) { setContent(updated); setSavedContent(updated); }
    }
    tell(`Transferred ${bridged.edges} signal edges from the RTL waveform${bridged.test ? ` of the test ${bridged.test}` : ""} into the analog and post-layout benches. ${kept ? textKept(bench!) : "Run SPICE next."}`);
  }, "Moving the waveform into the analog bench.");

  const verifyLayout = () => startRun(async () => {
    if (!project?.descriptor.layout) throw new Error("This project does not define a physical layout.");
    if (dirty) await save();
    const next = await api.startLayoutVerification(project.descriptorPath);
    setLayoutJob(next);
    setSelectedLayoutRun("verification");
    openPanel(panelHost, "simulation");
  }, "Starting the layout check. Waiting for Linux.");

  const simulatePostLayout = () => startRun(async () => {
    if (!project?.descriptor.layout?.postLayout) throw new Error("This project has no post-layout transient bench.");
    if (dirty) await save();
    const next = await api.startPostLayoutTransient(project.descriptorPath);
    setPostLayoutJob(next);
    setSelectedLayoutRun("transient");
    openPanel(panelHost, "simulation");
  }, "Starting the post-layout simulation. Waiting for Linux.");

  const simulateRc = () => startRun(async () => {
    if (!project?.descriptor.layout?.postLayout) throw new Error("This project has no RC transient bench.");
    if (dirty) await save();
    const next = await api.startRcTransient(project.descriptorPath);
    setRcJob(next);
    setSelectedLayoutRun("rc");
    openPanel(panelHost, "simulation");
  }, "Starting the RC simulation. Waiting for Linux.");

  const applyRcThreshold = () => run(async () => {
    if (!project?.descriptor.layout?.postLayout) return;
    const descriptor = structuredClone(project.descriptor);
    if (!descriptor.layout?.postLayout) return;
    descriptor.layout.postLayout.rcThresholdMilliohms = rcThreshold;
    const descriptorName = project.descriptorPath.split(/[\\/]/).at(-1);
    if (!descriptorName) throw new Error("Project descriptor path is invalid.");
    if (dirty && activePath === descriptorName) throw new Error("Save the project descriptor before changing RC settings.");
    showSavedProject(await saveProject(project, descriptor));
    tell(`RC threshold saved: ${rcThreshold} mΩ.`);
  });

  /** Every Stop of the window: it asks with the name of what runs, and says that name while it ends. */
  const stopRun = async (target: StopRun) => {
    if (ofList(testList, target.id)) return stopTests(testList);
    if (!await askToStop({ label: stopName(target), startedAt: target.startedAt })) return;
    await run(async () => {
      const told = await api.cancelJob(target.id);
      for (const show of [setJob, setAnalogJob, setLayoutJob, setPostLayoutJob, setRcJob, setFlowJob]) show(shown => shown?.id === told.id ? told : shown);
      await refreshOverview();
    }, `Stopping the ${stopName(target)}.`);
  };
  /** Several tests end as a whole, from whichever of their runs it was asked. */
  const stopTests = async (list: TestListRecord) => {
    if (!project || !await askToStop({ label: stopName({ id: list.id, kind: "tests" }), startedAt: list.createdAt, also: list.pipeline ? "The chip build after it does not start." : undefined })) return;
    await run(async () => {
      // They can end while the question is open.
      setTestList(await api.cancelTests(list.id).catch((reason: unknown) => { if (reason instanceof RequestError && reason.status === 404) return api.testList(project.descriptorPath); throw reason; }));
      await refreshOverview();
    }, "Stopping the tests.");
  };
  const cancelSimulation = () => {
    if (selectedDomain === "digital" && listRuns(testList)) return void stopTests(testList); // between two of them no run is there
    const current = selectedDomain === "layout" ? (selectedLayoutRun === "rc" ? rcJob : selectedLayoutRun === "transient" ? postLayoutJob : layoutJob) : selectedDomain === "analog" ? analogJob : job;
    if (current) void stopRun(current);
  };

  /** The chip is being built, or is built and nothing has changed: shows that build, or starts another one when the person says so. */
  const [followBuild, setFollowBuild] = useState(0);
  const watchBuild = () => { setFollowBuild(count => count + 1); openPanel(panelHost, "pipeline"); };
  /** A build that runs: its progress. One that waits in line or has ended: the page with its buttons or its result. */
  const showBuild = (job: Job) => { startedBuild.current = job.id; if (["queued", "running"].includes(job.status) && !waitsFor(job)) watchBuild(); else openPanel(panelHost, "flow"); };
  const startedBuild = useRef<string | null>(null);
  // It is told in its log that a build waits in line, a moment after the start: then the page with "Start now" comes.
  useEffect(() => { if (flowJob && flowJob.id === startedBuild.current && waitsFor(flowJob)) { startedBuild.current = null; openPanel(panelHost, "flow"); } }, [flowJob]);
  /** A build that was asked for a moment ago is not known yet: it is looked for again for a few seconds before that counts as wrong. */
  const justStarted = async (jobId: string, looks = 12): Promise<Job> => {
    try { return await api.getJob(jobId); } catch (reason) {
      if (looks < 1 || !(reason instanceof RequestError && reason.status === 404)) throw reason;
      await new Promise(resolve => setTimeout(resolve, 400));
      return justStarted(jobId, looks - 1);
    }
  };
  const openFlow = () => openPanel(panelHost, "flow");
  /** Settings of ASIC flow that are changed but not applied. What stopped half way is said behind the reason, in the same message. */
  const unapplied = (start: Partial<BuildStart>) => settingsBeforeBuild({ open: openFlow, add: sentence => setNoticeBox(held => ({ ...held, text: held ? `${held.text.replace(/[^.!?]$/, "$&.")} ${sentence}` : sentence, id: ++notices.current })), ...start });
  /** The same for a panel that starts its runs itself. */
  const settingsFirst = async (start: Partial<BuildStart> = {}) => { const question = unapplied(start); if (question && !await question()) throw new NotStarted(); };
  const askAboutBuild = async (jobId: string, question: Question, options: { toStep?: string; block?: string; settings?: boolean }): Promise<void> => {
    const root = project?.root, answer = await ask(question);
    if (answer === "no" || buffer.current.root !== root) return;
    if (answer === "other") return void latest.current.runAsicFlow({ ...options, again: true });
    void run(async () => { const job = await justStarted(jobId); setFlowJob(job); showBuild(job); });
  };
  const runAsicFlow = (options: { toStep?: string; block?: string; again?: boolean; clocks?: boolean; settings?: boolean } = {}): Promise<void> => startRun(async () => {
    // Read as it is now: a refused start is asked for again from its dialog, and the file may have changed on disk since.
    if (project && buffer.current.dirty) await latest.current.save();
    const owner = project && heldNow(project); // what was just saved can be the project file
    if (!owner?.descriptor.asic) throw new Error("This project has no chip build yet.");
    // Asked outside this start, like the questions about a build: the window is not busy while the question is open.
    const askFirst = (question: () => Promise<boolean>, answered: { clocks?: true; settings?: true }) => void question().then(go => { if (go && buffer.current.root === owner.root) void latest.current.runAsicFlow({ ...options, ...answered }); }, reason => setNotice(reason instanceof Error ? reason.message : String(reason)));
    let built: ProjectOverview["results"][number] | false | null | undefined;
    if (!options.toStep && !options.block && !options.again && !options.clocks && !options.settings) {
      const finished = (from: ProjectOverview | null) => from?.results.find(result => result.kind === "asic_flow" && ["passed", "review"].includes(result.state) && result.job);
      // The list on the screen can be older than the last save: only the service knows whether nothing has changed.
      built = finished(overview) && finished(await api.projectOverview(owner.descriptorPath).catch(() => null));
    }
    const settings = options.settings ? null : unapplied({ what: options.toStep === TIMING_STEP ? "check" : "build", block: Boolean(options.block), built: Boolean(built) });
    if (settings) return askFirst(settings, { settings: true });
    if (built) return void askAboutBuild(built.job!, { title: "This chip is built already", message: "Nothing has changed since the last build.", yes: "Show the result", other: "Build again" }, options);
    const twoClocks = options.clocks ? null : await clocksBeforeBuild(clockHost, owner);
    if (twoClocks) return askFirst(twoClocks, { clocks: true });
    try {
      const { clocks: _asked, settings: _settled, ...wanted } = options;
      const started = await api.startAsicFlow(owner.descriptorPath, wanted);
      setFlowJob(started);
      showBuild(started);
    } catch (reason) {
      const going = alreadyBuilding(reason);
      if (!going) throw reason;
      const time = minutesSince(going.startedAt);
      return void askAboutBuild(going.job, going.waits ? { title: "This chip is in line to be built", message: "That build has not started yet. It starts by itself when the build before it has ended.", yes: "Show it", other: "Start another" }
        : { title: "This chip is being built", message: time ? `The build runs for ${time} so far.` : "The build has just started.", yes: "Watch it", other: "Start another" }, options);
    }
  }, `Starting the ${options.toStep === TIMING_STEP ? "timing check" : "build"}. Waiting for Linux.`);

  const applyPhysicalConstraints = (settings: PhysicalSettings) => worked(async () => {
    if (!project?.descriptor.asic) return;
    const descriptor = structuredClone(project.descriptor);
    const asic = descriptor.asic;
    if (!asic) return;
    asic.clock.periodNs = settings.clockPeriodNs;
    if (settings.dieArea) asic.dieArea = settings.dieArea;
    else if (settings.dieArea === null) delete asic.dieArea;
    const descriptorName = project.descriptorPath.split(/[\\/]/).at(-1);
    if (!descriptorName) throw new Error("Project descriptor path is invalid.");
    if (dirty && activePath === descriptorName) throw new Error("Save the project descriptor before changing physical constraints.");
    showSavedProject(await saveProject(project, descriptor));
    tell(settings.dieArea === null ? "Automatic floorplan sizing enabled." : "Physical constraints saved.");
  });

  const cancelAsicFlow = () => { if (flowJob) void stopRun(flowJob); };

  // Global shortcuts: the registry's table names the command; nothing here decides what a key does.
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const shortcut = matchShortcut(event);
      const runtime = runtimeRef.current;
      if (!shortcut || !runtime) return;
      event.preventDefault();
      // A dialog is in front: the keys of the workspace behind it do nothing. They are still kept from the browser, whose
      // F5 would reload the page and drop the dialog's edits.
      if (modalOpen() && !shortcut.overDialog) return;
      const outcome = executeCommand(shortcut.command, runtime);
      if (outcome !== true && shortcut.explain) runtime.context.notify(outcome);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  useEffect(() => {
    const gone = discarded.current;
    if (gone && (gone.path !== activePath || gone.content !== content)) {
      discarded.current = null;
      if (gone.path && gone.path !== activePath) revertModel(gone.path, gone.saved); // the editor has let go of it by now
    }
    if (preferences.autoSave !== "afterDelay" || !dirty || switchHold || asking || discarded.current) return;
    const timer = window.setTimeout(() => void save(true).catch(() => undefined), preferences.autoSaveDelayMs);
    return () => window.clearTimeout(timer);
  }, [preferences.autoSave, preferences.autoSaveDelayMs, dirty, content, save, switchHold, asking]);

  // Closing the window or reloading the page never drops unsaved text without asking. A browser asks its own question; the desktop
  // window asks Save, Discard or Cancel while something is unsaved, and otherwise closes.
  const leaving = useRef(false);
  useEffect(() => {
    const hold = (event: BeforeUnloadEvent) => { if (!leaving.current && (buffer.current.dirty || unsavedWork().length)) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", hold);
    return () => window.removeEventListener("beforeunload", hold);
  }, []);
  const closing = (): Closing => ({
    file: () => buffer.current.dirty ? buffer.current.path : null, forms: unsavedWork, tool: () => toolAtWork && toolLabel(toolAtWork.tool),
    ask, askFile: path => askUnsaved({ message: `${path} has unsaved changes.`, save: "Save and close", discard: "Discard and close" }), save: async () => { await save(); },
    showTool: () => openPanel(panelHost, "native"),
    // Only when something ran a moment ago, or may be starting: does it run? An answer that takes too long must not hold the window, so then what was known counts.
    runs: async () => { if (!runQuestion(runningWork) && !mayBeStarting()) return []; const now = await daemonUpdates.getActivity(CLOSE_ASKS_MS).catch(() => null); return now ? wholeWork(now.reasons) : runningWork; },
    endsWithWindow: "__SB_TOKEN__" in window, // with the access token the service always ends with its window
    close: async after => {
      leaving.current = true;
      try { await closeDesktopWindow(after); } catch (reason) { leaving.current = false; discarded.current = null; setNotice(`The window could not close: ${String(reason)}`); }
    },
  });
  const [closeWindow] = useState(() => closer(() => latest.current.closing()));
  // One listener for as long as the app runs. Adding it only while text is unsaved would not do: the desktop shell keeps a page's
  // listeners through a reload and holds the close back while any exists, and only a listener of the loaded page can then let go.
  useEffect(() => {
    if (!inDesktop) return;
    let gone = false; let release: (() => void) | undefined;
    void import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => getCurrentWindow().onCloseRequested((event) => {
        const now = latest.current.closing();
        if (leaving.current || !(now.file() || now.forms().length || now.tool() || runQuestion(latest.current.runningWork) || mayBeStarting())) return; // nothing to ask about: the window closes
        event.preventDefault();
        void closeWindow();
      }))
      .then((off) => { if (gone) off(); else release = off; })
      .catch(() => setNotice("The window cannot ask about unsaved changes: save before closing it."));
    return () => { gone = true; release?.(); };
  }, [inDesktop, closeWindow]);

  useEffect(() => {
    if (!lastEvent) return;
    if (lastEvent.type === "job.log") {
      const jobId = lastEvent.payload.jobId;
      const line = lastEvent.payload.line;
      if (job && jobId === job.id && typeof line === "string") {
        setJob((current) => current ? { ...current, logs: [...current.logs, line] } : current);
      }
      if (flowJob && jobId === flowJob.id && typeof line === "string") {
        setFlowJob((current) => current ? { ...current, logs: [...current.logs, line] } : current);
      }
      if (analogJob && jobId === analogJob.id && typeof line === "string") {
        setAnalogJob((current) => current ? { ...current, logs: [...current.logs, line] } : current);
      }
      if (layoutJob && jobId === layoutJob.id && typeof line === "string") {
        setLayoutJob((current) => current ? { ...current, logs: [...current.logs, line] } : current);
      }
      if (postLayoutJob && jobId === postLayoutJob.id && typeof line === "string") {
        setPostLayoutJob((current) => current ? { ...current, logs: [...current.logs, line] } : current);
      }
      if (rcJob && jobId === rcJob.id && typeof line === "string") {
        setRcJob((current) => current ? { ...current, logs: [...current.logs, line] } : current);
      }
      return;
    }
    const eventJob = lastEvent.payload.job as Job | undefined;
    if (eventJob && eventJob.id === job?.id) setJob(eventJob);
    if (eventJob && eventJob.id === flowJob?.id) setFlowJob(eventJob);
    if (eventJob && eventJob.id === analogJob?.id) setAnalogJob(eventJob);
    if (eventJob && eventJob.id === layoutJob?.id) setLayoutJob(eventJob);
    if (eventJob && eventJob.id === postLayoutJob?.id) setPostLayoutJob(eventJob);
    if (eventJob && eventJob.id === rcJob?.id) setRcJob(eventJob);
  }, [job?.id, analogJob?.id, layoutJob?.id, postLayoutJob?.id, rcJob?.id, flowJob?.id, lastEvent]);

  // Several tests: what the service says of them, what runs now, and what the overview makes of it.
  useEffect(() => {
    const list = lastEvent?.payload.tests as TestListRecord | undefined;
    if (list && list.projectRoot === project?.root) setTestList(list);
  }, [lastEvent]);
  useEffect(() => {
    if (!project || !several) return;
    let gone = false;
    const look = () => void api.testList(project.descriptorPath).then(found => { if (!gone) setTestList(known => laterList(known, found)); }).catch(() => undefined);
    look();
    // Of messages that come together only the newest is seen.
    const timer = listRuns(testList) ? window.setInterval(look, 1500) : undefined;
    return () => { gone = true; window.clearInterval(timer); };
  }, [project?.descriptorPath, several, listRuns(testList)]);
  const testAtWork = runOfList(testList), listStamp = testList && `${testList.id} ${testList.status} ${testList.tests.filter(test => test.state !== "waiting" && test.state !== "running").length}`;
  useEffect(() => {
    if (!testAtWork) return;
    let gone = false;
    void api.getJob(testAtWork).then(found => { if (!gone) setJob(found); }).catch(() => undefined);
    return () => { gone = true; };
  }, [testAtWork]);
  useEffect(() => { if (listStamp) void refreshOverview(); }, [listStamp]);

  useEffect(() => {
    if (!job || !["queued", "running"].includes(job.status)) return;
    const timer = window.setInterval(() => {
      void api.getJob(job.id).then(setJob).catch(() => undefined);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [job?.id, job?.status]);

  useEffect(() => {
    if (!analogJob || !["queued", "running"].includes(analogJob.status)) return;
    const timer = window.setInterval(() => void api.getJob(analogJob.id).then(setAnalogJob).catch(() => undefined), 1500);
    return () => window.clearInterval(timer);
  }, [analogJob?.id, analogJob?.status]);

  useEffect(() => {
    if (!layoutJob || !["queued", "running"].includes(layoutJob.status)) return;
    const timer = window.setInterval(() => void api.getJob(layoutJob.id).then(setLayoutJob).catch(() => undefined), 1500);
    return () => window.clearInterval(timer);
  }, [layoutJob?.id, layoutJob?.status]);

  useEffect(() => {
    if (!postLayoutJob || !["queued", "running"].includes(postLayoutJob.status)) return;
    const timer = window.setInterval(() => void api.getJob(postLayoutJob.id).then(setPostLayoutJob).catch(() => undefined), 1500);
    return () => window.clearInterval(timer);
  }, [postLayoutJob?.id, postLayoutJob?.status]);

  useEffect(() => {
    if (!rcJob || !["queued", "running"].includes(rcJob.status)) return;
    const timer = window.setInterval(() => void api.getJob(rcJob.id).then(setRcJob).catch(() => undefined), 1500);
    return () => window.clearInterval(timer);
  }, [rcJob?.id, rcJob?.status]);

  useEffect(() => {
    if (!flowJob || !["queued", "running"].includes(flowJob.status)) return;
    const timer = window.setInterval(() => {
      void api.getJob(flowJob.id).then(setFlowJob).catch(() => undefined);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [flowJob?.id, flowJob?.status]);

  // A run of this project that is queued or running but was not started in this window (a reload, a project switch, another window) is
  // taken up: it is followed, it can be stopped and Run stays off. A run this window holds is never replaced while it is in progress.
  const adopting = useRef(new Set<string>());
  useEffect(() => {
    if (!project) return;
    const slots: Record<string, { held: Job | null; take: typeof setJob; domain?: "digital" | "analog" | "layout"; layoutRun?: "verification" | "transient" | "rc" }> = {
      simulation: { held: job, take: setJob, domain: "digital" }, analog_simulation: { held: analogJob, take: setAnalogJob, domain: "analog" },
      layout_verification: { held: layoutJob, take: setLayoutJob, domain: "layout", layoutRun: "verification" },
      post_layout_simulation: { held: postLayoutJob, take: setPostLayoutJob, domain: "layout", layoutRun: "transient" },
      rc_transient: { held: rcJob, take: setRcJob, domain: "layout", layoutRun: "rc" }, asic_flow: { held: flowJob, take: setFlowJob },
    };
    for (const listed of overview?.runs ?? []) {
      const slot = slots[listed.kind];
      // An experiment's candidate runs belong to Experiments: they are not the user's run of this kind.
      if (!slot || listed.experiment || !inProgress(listed.status) || adopting.current.has(listed.id)) continue;
      if (slot.held && (slot.held.id === listed.id || inProgress(slot.held.status))) continue;
      adopting.current.add(listed.id);
      void api.getJob(listed.id).then((found) => {
        if (buffer.current.root !== found.projectRoot || found.experiment || !inProgress(found.status)) return;
        slot.take((current) => current && (current.id === found.id || inProgress(current.status)) ? current : found);
        // Run output shows the run being watched.
        if (slot.domain && slot.domain !== latest.current.selectedDomain) latest.current.chooseDomain(slot.domain);
        if (slot.layoutRun) setSelectedLayoutRun(slot.layoutRun);
      }).catch(() => undefined).finally(() => adopting.current.delete(listed.id));
    }
  }, [overview, project?.root, job?.id, job?.status, analogJob?.id, analogJob?.status, layoutJob?.id, layoutJob?.status, postLayoutJob?.id, postLayoutJob?.status, rcJob?.id, rcJob?.status, flowJob?.id, flowJob?.status]);

  const chooseParent = () => run(async () => {
    const selected = await selectPath("directory");
    if (selected) chooseParentPath(selected);
  });

  const setupRequest = (): RuntimeSetupRequest => ({
    installLocation: runtimeLocation.trim(),
    distribution: "Ubuntu-24.04",
    distributionName: "NanoMuck",
    installToolchain,
    installSky130: installToolchain && installSky130,
  });

  // The setup record first: while setup works, nothing inside the runtime is asked.
  const refreshRuntime = useCallback(async () => {
    const state = await api.runtimeSetupStatus();
    setRuntimeSetup(state);
    // The Linux disk stays where it is. With none installed, a folder the person chose wins over the recorded one.
    setRuntimeLocation(current => state.distributionInstalled ? state.installLocation ?? "" : current || state.installLocation || "");
    // An earlier "missing" is not repeated while the tools are asked again.
    setToolchain(current => current?.ready && !setupIsActive(state) ? current : null);
    if (setupIsActive(state)) return;
    const tools = await api.toolchainStatus();
    setToolchain(tools);
    if (state.status === "ready") retry();
  }, [retry]);

  // Once per connection: tell the user if the managed runtime lacks a setting that keeps
  // large builds alive (an older installation); Repair in Runtime Setup adds it.
  useEffect(() => {
    if (connection !== "connected") return;
    let alive = true;
    void api.toolchainStatus().then((tools) => {
      if (!alive) return;
      setToolchain(tools);
      const missing = (tools.checks ?? []).filter((check) => !check.ok);
      if (missing.length) setNotice(`Runtime needs a repair for large builds: ${missing.map((check) => check.label.toLowerCase()).join("; ")}. Open Runtime Setup and choose Repair.`);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [connection]);

  const openRuntimeSetup = () => run(async () => {
    setRuntimeOpen(true);
    await refreshRuntime();
  });

  // What this PC says before an installation, for the folder in the field (none yet: the one setup suggests).
  const { runPreflight } = readiness;
  const pcCheck = readiness.preflight.value;
  const checkPc = Boolean(runtimeOpen && runtimeSetup?.supported && !setupIsActive(runtimeSetup) && runtimeSetup.status !== "ready");
  // Asked again after each stop: it says what to do before the next try.
  const stoppedAt = runtimeSetup?.status === "failed" ? runtimeSetup.updatedAt : null;
  useEffect(() => { if (checkPc) void runPreflight(runtimeLocation.trim()); }, [checkPc, stoppedAt]);
  useEffect(() => {
    if (!checkPc || !pcCheck || runtimeSetup?.distributionInstalled) return;
    setRuntimeLocation(current => current || pcCheck.alternativeLocation || pcCheck.suggestedLocation);
  }, [checkPc, pcCheck, runtimeSetup?.distributionInstalled]);

  // After the restart that setup asked for, Runtime Setup opens once. It starts nothing. It never comes over something the person is
  // doing (a key would go into its folder field): then it is offered.
  const canResume = Boolean(readiness.report?.components.some(part => part.actions.some(action => action.id === "runtime.resume")));
  useEffect(() => {
    if (!canResume) return;
    let alive = true;
    void api.runtimeSetupStatus().then(state => {
      if (!alive || state.status !== "reboot_required" || !state.windowsRestarted) return;
      try { if (localStorage.getItem("nanomuck.setupResumed") === state.updatedAt) return; } catch { return; }
      const open = () => {
        try { localStorage.setItem("nanomuck.setupResumed", state.updatedAt); } catch { return; } // only now: an offer that nobody took counts at the next start
        setRuntimeOpen(true); // not openRuntimeSetup: a message on screen stays
        void refreshRuntime().catch(() => undefined);
      };
      if (modalOpen() || atWork()) setArrival({ message: "Windows has restarted: runtime setup can go on.", label: "Open Runtime setup", open });
      else open();
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [canResume]);

  // Diagnostics and repair (INS-8): what is wrong and which fixes are safe to run from here, and a redacted
  // bundle for a bug report. The readiness panel's Repair opens it at the plan; a fix that needs setup, a
  // download or administrator approval has a button that opens Runtime Setup, where it is started and watched.
  const openDiagnostics = (section: DiagnosticsFocus["section"] = "repair") => {
    setDiagnosticsFocus(previous => ({ section, sequence: (previous?.sequence ?? 0) + 1 }));
    if (project) { setSetupView("health"); openPanel(panelHost, "setup"); }
    else setDiagnosticsOpen(true);
  };
  const chooseDiagnosticsFolder = () => selectPath("directory", "Choose where to save the diagnostics bundle");

  // Setup readiness (INS-1). Verify is an explicit check that never installs: "ready" is recorded
  // only if every tool answers. Set up opens Runtime Setup, which shows the plan first; Repair opens the repair plan.
  const openReadiness = () => {
    if (project) { setSetupView("setup"); openPanel(panelHost, "setup"); }
    else { setReadinessOpen(true); void readiness.refresh(); }
  };
  const showResults = (view: "outputs" | "review") => { setResultsView(view); openPanel(panelHost, "results"); };
  const verifyRuntimeNow = () => run(async () => {
    const outcome = await readiness.verify();
    await refreshRuntime();
    if (outcome && !outcome.passed) setNotice(outcome.message);
  }, "Checking the Linux part.");
  const readinessAction = (action: ReadinessAction) => {
    if (action.kind === "verify") void verifyRuntimeNow();
    else if (action.kind === "repair") openDiagnostics("repair");
    else if (action.kind === "open_runtime_setup") void openRuntimeSetup();
  };
  // A passing "Check this PC" carries its folder into Runtime Setup. This only opens that dialog;
  // nothing is installed until the person reviews the plan and chooses Install runtime there.
  const useRuntimeFolder = (location: string) => { setRuntimeLocation(location); void openRuntimeSetup(); };

  const chooseRuntimeLocation = () => run(async () => {
    const selected = await selectPath("directory");
    if (selected) { setRuntimeLocation(selected); void runPreflight(selected); }
  });

  const planRuntime = () => run(async () => {
    setRuntimeSetup(await api.planRuntimeSetup(setupRequest()));
  }, "Checking the Linux part.");

  /** Setup changes the tools, so what they answered before it says nothing about its end. */
  const followSetup = (state: RuntimeSetupState) => { if (setupIsActive(state)) setToolchain(null); setRuntimeSetup(state); };
  const startRuntime = () => run(async () => {
    followSetup(await api.startRuntimeSetup(setupRequest()));
  });

  const toolCameFrom = useRef<string | null>(null);
  const openEmbeddedTool = (selectedTool: "xschem" | "magic" | "klayout" | "openroad" | "yosys" | "gtkwave", selectedPath?: string, focus?: string, focusNets?: string[], markers?: string) => { let missing = false; return run(async () => {
    if (!project) throw new Error("Open a project before launching an EDA workspace.");
    if (dirty) throw new Error("Save the current file before opening the native tool, so it receives your latest design.");
    if (focus && embeddedTool?.tool === selectedTool && embeddedTool.path === selectedPath && ["xschem", "magic"].includes(selectedTool)) {
      await api.probeNative(embeddedTool.id, focus);
      openPanel(panelHost, "native");
      return;
    }
    if (!await freeDrawingTool(selectedTool, focus || markers ? null : selectedPath)) return;
    const selectedPdk = project.descriptor.analog?.pdk ?? project.descriptor.layout?.pdk ?? project.descriptor.asic?.pdk;
    const isLabMask = selectedTool === "klayout" && selectedPath?.startsWith(".wafersmith/runs/microfab-");
    const native = (["sky130A", "gf180mcuD", "ihp-sg13g2", "ihp-sg13cmos5l"] as const).find(node => node === selectedPdk);
    const pdk = selectedTool !== "gtkwave" && !isLabMask ? native : undefined;
    const launch = await api.launchEmbeddedTool(selectedTool, project.root, selectedPath, pdk, project.descriptor.asic?.scl, project.descriptor.design?.top, focus, focusNets, markers)
      // INT-07: a missing GTKWave is a state of the waveform viewer (M7), not a notice.
      .catch((error: unknown) => { if (selectedTool !== "gtkwave" || !/not (installed|available)|unavailable|require the managed WSL runtime/i.test(String(error))) throw error; missing = true; return null; });
    if (!launch) return;
    const sheet = selectedPath && selectedPath !== activePath ? outputTabs.find(tab => tab.artifact.path === selectedPath) : undefined, front = workspace.current?.activePanelId();
    toolCameFrom.current = sheet ? outputPanelId(`${sheet.job.id}:${sheet.artifact.path}`) : selectedPath && selectedPath === activePath ? "design" : front?.startsWith("output:") ? front : "design";
    setEmbeddedTool(launch);
    openPanel(panelHost, "native");
    setRuntimeOpen(false);
  }, `Opening ${toolLabel(selectedTool)}. Waiting for Linux.`).then(() => (missing ? "not-installed" as const : undefined)); };

  const launchInteractiveTool = async (selectedTool: "xschem" | "magic" | "klayout" | "openroad", file?: string) => {
    const compatible: Record<string, string[]> = {
      xschem: [".sch", ".sym"], magic: [".mag", ".gds", ".lef"],
      klayout: [".gds", ".gds2", ".oas", ".lef"], openroad: [".odb"],
    };
    let selectedPath = file ? file : activePath && compatible[selectedTool].some((suffix) => activePath.toLowerCase().endsWith(suffix)) ? activePath : undefined;
    // Without a file they show the last finished chip. An empty KLayout is of use; an empty OpenROAD is not.
    if (!selectedPath && (selectedTool === "openroad" || selectedTool === "klayout")) {
      const chip = newestChip(overview?.runs);
      let why = chip ? "The last chip has no file for OpenROAD. Build the chip again." : "No finished chip yet. Build the chip first; OpenROAD then shows it.";
      const built = chip && await api.getJob(chip.id).catch(reason => { why = reason instanceof Error ? reason.message : String(reason); return undefined; });
      selectedPath = built && (selectedTool === "openroad" ? buildDatabase : buildLayout)(built)?.path;
      if (!selectedPath && selectedTool === "openroad") return setNotice(why);
    }
    void openEmbeddedTool(selectedTool, selectedPath);
  };

  const stopEmbeddedTool = () => run(async () => {
    if (!embeddedTool) return;
    await endTool(embeddedTool.id);
    // Back to where the tool was opened, not to whichever tab the workspace finds first.
    const from = toolCameFrom.current;
    if (from && (from === "design" || outputTabs.some(tab => outputPanelId(`${tab.job.id}:${tab.artifact.path}`) === from))) focusWorkspace(from, true, true);
    // The stop takes seconds: only the file on the screen by then may get the text of the drawing, never another one opened meanwhile.
    const drawn = embeddedTool.path, shown = () => buffer.current.root === project?.root && buffer.current.path === drawn && !buffer.current.dirty;
    if (project && drawn && shown() && !isViewOnlyPath(drawn)) {
      const updated = await api.readFile(project.root, drawn);
      if (shown()) { setContent(updated); setSavedContent(updated); }
    }
  }, "Stopping the tool.");

  const restartNative = () => {
    if (!embeddedTool) return;
    const tool = embeddedTool.tool;
    if (tool === "magic" || tool === "xschem" || tool === "klayout" || tool === "openroad" || tool === "yosys") {
      void openEmbeddedTool(tool, embeddedTool.path ?? undefined);
    } else setNotice("This native tool cannot be restarted from the workspace.");
  };

  useEffect(() => {
    if (!embeddedTool || !["starting", "running"].includes(embeddedTool.status)) return;
    const timer = window.setInterval(() => void api.getEmbeddedTool(embeddedTool.id).then(setEmbeddedTool).catch(() => undefined), 1200);
    return () => window.clearInterval(timer);
  }, [embeddedTool?.id, embeddedTool?.status]);

  // While setup works its record is followed, also with Runtime Setup closed. Once it ends, the tools and the report are asked too.
  const setupWatch = useSetupWatch({ connected: connection === "connected", working: readiness.report?.overall === "working", state: runtimeSetup, open: runtimeOpen, ask: api.runtimeSetupStatus, onState: followSetup,
    onEnd: () => { void refreshRuntime().catch(() => undefined); void readiness.refresh(true); } });

  useEffect(() => {
    if (!resizing) return;
    const move = (event: PointerEvent) => {
      if (resizing === "output") setOutputHeight(Math.max(130, Math.min(window.innerHeight - 230, window.innerHeight - event.clientY - 25)));
      if (resizing === "flow") setFlowWidth(Math.max(260, Math.min(720, window.innerWidth - event.clientX)));
    };
    const finish = () => setResizing(null);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    return () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", finish); };
  }, [resizing]);

  useEffect(() => {
    window.localStorage.setItem("nanomuck.outputHeight", String(outputHeight));
    window.localStorage.setItem("nanomuck.flowWidth", String(flowWidth));
  }, [outputHeight, flowWidth]);

  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (nativeMaximized) setNativeFocus(false);
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [nativeMaximized]);

  useEffect(() => {
    const restored = () => { if (!document.fullscreenElement) setNativeMaximized(false); };
    document.addEventListener("fullscreenchange", restored);
    return () => document.removeEventListener("fullscreenchange", restored);
  }, []);

  const isAnalogProject = selectedDomain === "analog" && Boolean(project?.descriptor.analog);
  const isLayoutProject = selectedDomain === "layout" && Boolean(project?.descriptor.layout);
  const domainCount = Number(Boolean(project?.descriptor.simulation)) + Number(Boolean(project?.descriptor.analog)) + Number(Boolean(project?.descriptor.layout));
  const chooseDomain = (domain: "digital" | "analog" | "layout") => {
    setSelectedDomain(domain);
    setSelectedLayoutRun("verification");
    setTool(null);
    void askTool("tool", setTool, () => domain === "digital" ? api.verilatorStatus(project?.descriptorPath) : domain === "analog" ? api.ngspiceStatus(project?.descriptorPath) : api.layoutStatus(project?.descriptorPath))
      .then(why => { if (why !== null) setNotice(why); });
  };
  const circuit = simulatedCircuit(project?.descriptor);
  const layoutReady = layoutChecked(layoutJob, overview?.results);
  const runLayout = (layoutRun: LayoutRun) => void (layoutRun === "rc" ? simulateRc : layoutRun === "transient" ? simulatePostLayout : verifyLayout)();
  /** The file on the screen says which view is meant, unless a run is on: its output stays in sight. */
  const followFile = (path: string) => { const domain = domainOfFile(path, project?.descriptor); if (domain && domain !== selectedDomain && !inProgress(currentSimulationJob?.status ?? "")) chooseDomain(domain); };
  const currentSimulationJob = isLayoutProject ? (selectedLayoutRun === "rc" ? rcJob : selectedLayoutRun === "transient" ? postLayoutJob : layoutJob) : isAnalogProject ? analogJob : job;
  const simulated = overview?.results.find(result => result.kind === "simulation"), mine = isLayoutProject || isAnalogProject ? null : currentSimulationJob;
  // The run on the screen speaks for the editor, too; with several tests it is all of them.
  const { answer: reached } = useReached(!project || isLayoutProject || isAnalogProject ? null : several ? testsOf(simulated)?.some(part => part.measured) ? { project: project.descriptorPath } : null
    : mine ? mine.runOptions?.measure && !inProgress(mine.status) ? { job: mine.id } : null : simulated?.measured && simulated.job ? { job: simulated.job } : null, overview);
  const measuring = useMeasures(project?.descriptorPath), bars = useSpans(reached, activePath, savedContent, dirty);
  const selectedTool = isLayoutProject ? (selectedLayoutRun === "rc" ? rcTool : selectedLayoutRun === "transient" ? postLayoutTool : tool) : tool;
  const selectedSlot: ToolSlot = isLayoutProject && selectedLayoutRun !== "verification" ? selectedLayoutRun === "rc" ? "rc" : "drawn" : "tool";
  const viewTool = isLayoutProject ? "Magic / Netgen" : isAnalogProject ? "ngspice" : "Verilator", toolName = TOOL_NAMES[selectedSlot] ?? viewTool;

  const newProject = (examples = false) => toStartPage("Starting a new project closes it.", examples);
  /** The start page, and a reload stays there: the project is one click away in the list. */
  const closeProject = async () => { if (await toStartPage("Closing the project takes it off the screen.")) rememberProject(null); };
  const toStartPage = async (then: string, examples = false): Promise<true | undefined> => {
    const left = await leaveProject(then);
    if (!left) return;
    const changed = () => { if (typedSince(left.from)) setNotice("The open file changed while it was being saved, so it stays open."); return typedSince(left.from); };
    if (changed()) return;
    try { await left.go(); } catch (error) { setNotice(error instanceof Error ? error.message : String(error)); return; }
    if (changed()) return;
    switches.current.shown = ++switches.current.asked;
    setProject(null);
    shownProject.current = null; // what is still being answered for that project is not shown on the start page
    setLearningOpen(false);
    setArrival(null);
    setJob(null); setAnalogJob(null); setLayoutJob(null); setPostLayoutJob(null); setRcJob(null); setFlowJob(null); // a run of that project goes on; the bottom line says so
    setActivePath(null);
    setActiveOutputKey(null);
    setOutputTabs([]);
    setProjectName(""); // the name of the project before is taken in this folder
    chooseTemplate(examples ? FIRST_SAMPLE : "empty");
    // The list of the examples is long: the button below it comes into sight.
    if (examples) window.requestAnimationFrame(() => document.querySelector(".welcome .create")?.scrollIntoView?.({ block: "nearest" }));
    return true;
  };
  /** The learning view: its lessons about this window, or the gates where the person left them. */
  const openLessons = (ide = true) => { setLearningPart(part => ({ ide, asked: part.asked + 1 })); openPanel(panelHost, "learning"); };
  const layoutStyle = { "--output-height": `${outputHeight}px`, "--flow-width": `${flowWidth}px` } as CSSProperties;
  const guardNativeTool = () => {
    if (toolAtWork) throw new Error("Save and stop the native tool session before changing build settings.");
  };
  const guardSettingsChange = async () => {
    if (dirty) throw new Error("Save your open file first, then reload settings before applying.");
    guardNativeTool();
  };
  /** Before a step of the Design suite and before opening a ZIP: the open file is saved here, so `dirty` of this render says nothing any more. */
  const saveFirst = async () => { if (dirty) await save(); guardNativeTool(); };
  /** "Add the line" of a digital signal: into the circuit file, which then stands in the editor. */
  const addCircuitLine = async (path: string, line: string) => {
    if (!project) return;
    await saveFirst();
    const before = await api.readFile(project.root, path), after = withIncludeLine(before, line);
    if (after !== before) await api.writeFile(project.root, path, after, before);
    if (buffer.current.root !== project.root) return; // another project is on the screen by now
    const typed = buffer.current.path === path && buffer.current.dirty;
    if (buffer.current.path !== path) await openFile(path); else if (!typed) { setContent(after); setSavedContent(after); }
    void refreshOverview();
    tell(`Added the digital source to ${path}. ${typed && after !== before ? textKept(path) : "Run SPICE next."}`);
  };
  /** False when another project was opened while the answer was on its way: it must not put the old one back. */
  const showSavedProject = (next: ProjectInfo): boolean => {
    if (buffer.current.root !== next.root) return false;
    setNoticeBox(held => held && !held.good ? null : held); // it speaks of what was before
    holdProject(next);
    // Saved settings make older results out of date, and an exported package is a run that nothing announces.
    void refreshOverview();
    const descriptorName = next.descriptorPath.split(/[\\/]/).at(-1);
    // The open project file shows the new settings, unless it holds unsaved text (read as it is now: callers wait before they get here).
    if (buffer.current.path === descriptorName) {
      if (buffer.current.dirty) setNotice(textKept(descriptorName));
      else { const text = JSON.stringify(next.descriptor, null, 2) + "\n"; setContent(text); setSavedContent(text); }
    }
    return true;
  };
  const applySavedProject = async (next: ProjectInfo) => {
    if (!showSavedProject(next)) return;
    const domain = selectedDomain === "digital" && next.descriptor.simulation ? "digital"
      : selectedDomain === "analog" && next.descriptor.analog ? "analog"
      : next.descriptor.layout ? "layout" : next.descriptor.simulation ? "digital" : "analog";
    setSelectedDomain(domain);
    if (domain !== selectedDomain) setTool(null);
    // Nobody waits for the tools: on a busy PC they need many seconds, and the settings are saved. A question that fails is named where the tool stands.
    const { asic, layout } = next.descriptor, path = next.descriptorPath, turns = toolTurns.current;
    void askTool("tool", setTool, () => domain === "digital" ? api.verilatorStatus(path) : domain === "layout" ? api.layoutStatus(path) : api.ngspiceStatus(path));
    if (layout?.postLayout) askDrawnTools(path);
    else { turns.drawn++; turns.rc++; setPostLayoutTool(null); setRcTool(null); }
    if (asic) void askTool("flow", setFlowTool, () => api.flowStatus(asic.flow, asic.pdk, asic.scl, path));
    else { turns.flow++; setFlowTool(null); }
  };
  /** Asks all tools of the project again: an answer taken when it opened must not outlive a setup. */
  const recheckTools = () => {
    if (!project) return;
    const { asic, layout } = project.descriptor, path = project.descriptorPath;
    void askTool("tool", setTool, () => selectedDomain === "digital" ? api.verilatorStatus(path) : selectedDomain === "analog" ? api.ngspiceStatus(path) : api.layoutStatus(path));
    if (asic) void askTool("flow", setFlowTool, () => api.flowStatus(asic.flow, asic.pdk, asic.scl, path));
    if (layout?.postLayout) askDrawnTools(path);
  };
  /** The same above the panel of a tool, with the way to ask again. `known`: what is known about it all the same. */
  const unaskedLine = (slot: ToolSlot, known: unknown) => !known && unanswered[slot] !== undefined && <UnaskedTool name={TOOL_NAMES[slot] ?? viewTool} why={unanswered[slot]} onAsk={recheckTools} />;
  /** Raised after a setup, for the views that ask about a tool of their own. */
  const [toolsRevision, setToolsRevision] = useState(0);
  // After Runtime Setup closes, or the setup report changes, what was not ready is asked again.
  useEffect(() => {
    if (runtimeOpen) return;
    setToolsRevision(count => count + 1);
    if (tool?.available !== true || [flowTool, postLayoutTool, rcTool].some(item => item?.available === false) || Object.values(unanswered).some(Boolean)) recheckTools(); // what was not ready, and what never answered
  }, [runtimeOpen, readiness.report?.overall]);
  /** The Overview's run buttons are blocked only by a definite "not available" from the very tool they would start. */
  const notReady = {
    "run.simulate": tool?.name === "verilator" && tool.available === false ? "The simulator is not ready." : undefined,
    "run.build": flowTool?.available === false && flowTool.id === project?.descriptor.asic?.flow ? "The build tools are not ready." : undefined,
  };
  /** A table of samples is looked at, not edited. Asked of the saved text: a header being typed must not take the editor away in the
   * middle of Monaco's own keystroke, which ends the window. */
  const waveCsv = activePath?.endsWith(".csv") === true && /^(time|frequency_hz|sweep_[VA]),/.test(savedContent.trimStart());
  const openExperiments = () => { setExperimentsMounted(true); setExperimentsOpen(true); };
  const openTerminal = (cwd = "", command = "") => {
    if (!project) { setNotice("Open a project to start a terminal."); return; }
    setTerminalRequest({ cwd, command, nonce: Date.now() });
    setTerminalMounted(true);
    setTerminalOpen(true);
    focusWorkspace("terminal");
  };
  const editorAction = (handler: string) => {
    // A drawing on the screen has its own steps; the text editor behind it can hold another file.
    const drawn = visualUndo();
    if (drawn && (handler === "undo" || handler === "redo")) { drawn[handler](); return; }
    editorRef.current?.focus(); editorRef.current?.trigger("menu", handler, null);
  };
  /** The drawing tool in this window that has just written this file. Once it is closed, that is known only of the file that it was opened with. */
  const savedFrom = useRef((_root: string, _path: string): string | null => null);
  savedFrom.current = (root, path) => {
    const tool = /\.(sch|sym)$/i.test(path) ? "xschem" : /\.mag$/i.test(path) ? "magic" : null;
    return tool && embeddedTool?.tool === tool && embeddedTool.projectRoot === root && (toolAtWork || embeddedTool.path === path) ? toolLabel(tool) : null;
  };
  /** The open file, written by something else (a script, another editor, a drawing tool): read again unless it holds unsaved text. */
  const readOpenFile = (root: string) => {
    const { path, dirty: typed } = buffer.current, shown = savedNow.current;
    if (path === null || typed || isViewOnlyPath(path)) return;
    void api.readFile(root, path).then((text) => {
      const now = buffer.current;
      if (now.root !== root || now.path !== path || now.dirty || savedNow.current !== shown || sameLines(text, shown)) return;
      if (editorClosedFor === path) return showNewer(text, true); // its tab is closed: there is nothing on the screen to speak of
      if (ownLostSave(root, path, text)) { // nobody else wrote it, and the person has gone back since: what is on the screen stays, and it is not saved
        setSavedContent(text);
        setNoticeBox(held => held ?? { text: `${path} on the disk has the text of an earlier save from this window. What you see here is not saved: press Ctrl+S to save it.`, id: ++notices.current });
        return;
      }
      showNewer(text, true);
      const drawn = savedFrom.current(root, path);
      setNoticeBox(held => held ?? { text: drawn ? `Saved from ${drawn}: ${path}.` : `${path} was changed outside this window. You see the file as it is now, and Undo starts from here.`, good: true, id: ++notices.current });
    }).catch(() => undefined);
  };
  const gone = useGone({ root: project?.root ?? null, path: activePath, files, read: api.readFile });
  /** The file that this window moved to the trash while its text stayed on the screen. */
  const trashedHere = useRef<string | null>(null);
  useEffect(() => { if (gone) return () => { trashedHere.current = null; }; }, [gone]);
  missing.current = gone;
  /** What the folder had while the open file was in it, and the new file with the same text once it is gone: that is the file under another name. */
  const listed = useRef<{ file: string; all: ReadonlySet<string> }>({ file: "", all: new Set() });
  const [movedTo, setMovedTo] = useState<{ from: string; to: string } | null>(null);
  useEffect(() => {
    if (project && activePath && files.some(file => file.path === activePath)) listed.current = { file: `${project.root}\n${activePath}`, all: new Set(files.map(file => file.path)) };
  }, [files, project?.root, activePath]);
  useEffect(() => {
    setMovedTo(null);
    if (!project || !gone || trashedHere.current === gone || !savedNow.current.trim() || listed.current.file !== `${project.root}\n${gone}`) return;
    let live = true;
    const ending = (path: string) => /\.[^./]*$/.exec(path)?.[0], fresh = files.filter(file => file.kind === "file" && !listed.current.all.has(file.path) && ending(file.path) === ending(gone)).slice(0, 8);
    void (async () => {
      for (const { path } of fresh) {
        const text = await api.readFile(project.root, path).catch(() => null);
        if (!live) return;
        if (text !== null && sameLines(text, savedNow.current)) return setMovedTo({ from: gone, to: path });
      }
    })();
    return () => { live = false; };
  }, [gone, files, project?.root]);
  /** Goes on in the file under its new name, with what was typed here since. */
  const goOnThere = () => run(async () => {
    if (!project || !movedTo) return;
    const { from, to } = movedTo, text = await api.readFile(project.root, to);
    if (buffer.current.root !== project.root || buffer.current.path !== from) return;
    if (!sameLines(text, savedNow.current)) throw new Error(`${to} has another text by now, so what you see here was not taken there. Save ${from} again, or open ${to}.`);
    const typed = buffer.current.dirty ? buffer.current.content : null;
    ++reads.current;
    showFile(to, text, () => { if (typed !== null) setContent(typed); });
    if (JSON.stringify(project.descriptor).includes(JSON.stringify(from))) tell(`${to} is open now. The project settings still name ${from}. Change the name there before the next run.`, { label: "Open the settings", run: () => openProjectSettings("design") });
  });
  const closeGone = async () => { if (await closeFile()) { setActivePath(null); setContent(""); setSavedContent(""); } };
  const { look: refreshFiles, problem: filesProblem } = useProjectFiles({ root: project?.root ?? null, busy: terminalMounted || embeddedTool?.status === "running" || embeddedTool?.status === "starting",
    changed: runsEnded, read: api.listFiles, onFiles: setFiles, onLook: root => { readOpenFile(root); setSideLook(count => count + 1); } });
  const hasChip = Boolean((project?.descriptor as { chip?: unknown } | undefined)?.chip);
  const targetProfile = (project?.descriptor as { target?: { profile?: string } } | undefined)?.target?.profile;
  // What the timing check found and one press can change stands beside its button, too: registers without a clock, else a chip that is too small for the gates.
  const timingGap = overview?.problems.find(item => item.check === "constraints" && item.job && item.job === overview.timingCheck?.job)
    ?? (overview?.timingCheck?.size?.small ? overview.problems.find(item => item.source === "design" && item.useSize) : undefined), timingRepair = timingGap && problemFixes(timingGap)[0];
  const timingFix = timingGap && timingRepair ? { label: timingRepair.label, title: timingRepair.title, onPress: () => fixProblem(timingGap, timingRepair) } : null;
  // Timing-constraint assistant: a commented starting SDC from the design's real ports.
  const createConstraints = async () => {
    if (!project) return;
    const from = await leaveUnsaved("The new timing constraints replace it in the editor.");
    if (!from) return;
    const turn = ++reads.current, owner = project;
    let inTheWay: ReturnType<typeof timingFileInTheWay> = null, made: Awaited<ReturnType<typeof api.createSdcTemplate>> | null = null;
    // The names of the inputs to choose from stand in Problems, each with its button: the refusal itself has only the wrong name.
    const wrongClock = (reason: unknown) => {
      const clock = latest.current.overview?.problems.find(problem => problem.clockPort);
      if (!clock || !(reason instanceof Error) || !reason.message.includes(`port ${clock.clockPort!.port} `)) throw reason;
      setArrival({ message: `${clock.message} No timing file was written.`, label: "Open Problems", failed: true, open: () => openDock("problems") });
      return null;
    };
    const write = (replace?: boolean) => api.createSdcTemplate(owner.descriptorPath, ...(replace ? [true] : [])).catch(reason => (inTheWay = timingFileInTheWay(reason)) ? null : wrongClock(reason));
    await run(async () => { made = await write(); });
    if (inTheWay) {
      const { file, message } = inTheWay as NonNullable<typeof inTheWay>, answer = await ask({ title: "There is a timing file already", message, yes: "Open the file", other: "Write it anew" });
      if (answer === "no" || buffer.current.root !== owner.root) return;
      if (answer === "yes") return void openFile(file);
      await run(async () => { made = await write(true); });
    }
    const created = made as Awaited<ReturnType<typeof api.createSdcTemplate>> | null;
    if (!created) return;
    await run(async () => {
      await applySavedProject(created.project);
      setFiles(await api.listFiles(created.project.root));
      const text = await api.readFile(created.project.root, created.path);
      if (mayReplace(from, created.path, turn)) { showFile(created.path, text); openPanel(panelHost, "design"); }
      else if (buffer.current.root !== from.root) return; // a file opened meanwhile stays; the notice still says what was made
      tell([created.existing ? "" : `Created ${created.path} for ${created.ports} ports and set it as the project's SDC. Replace the assumed delays with your real interface timing.`, created.note].filter(Boolean).join(" "),
        { label: "Undo", run: () => void latest.current.undoConstraints({ root: created.project.root, path: created.path, text, existing: created.existing, trashed: created.trashed, before: owner.descriptor.asic?.sdc }) });
    });
  };
  /** The new file goes to the project trash and out of the settings. One that was changed since stays, and only the settings go back.
   * `existing`: the file is the person's own and only the settings go back. `trashed`: the old file takes the place of the new one again. */
  const undoConstraints = async (made: { root: string; path: string; text: string; existing?: boolean; trashed?: string | null; before?: string }) => {
    if (!project || project.root !== made.root) { setNotice("Open that project again first."); return; }
    const typed = buffer.current.path === made.path && buffer.current.dirty;
    const now = typed ? null : await api.readFile(made.root, made.path).catch(() => null);
    if (made.trashed) return void run(async () => {
      if (now !== made.text) throw new Error(`${made.path} was changed since. It stays, and the old file is in the project trash.`);
      await api.fileOperation(project.descriptorPath, "trash", made.path);
      await api.fileOperation(project.descriptorPath, "restore", made.trashed!);
      if (project.descriptor.asic && project.descriptor.asic.sdc !== made.before) {
        const { sdc: _new, ...asic } = project.descriptor.asic;
        void applySavedProject(await saveProject(project, { ...project.descriptor, asic: { ...asic, ...(made.before && { sdc: made.before }) } })).catch(() => undefined);
      }
      const old = await api.readFile(made.root, made.path);
      if (buffer.current.root === made.root && buffer.current.path === made.path) showNewer(old, true);
      await refreshFiles(); void refreshOverview();
      tell(`${made.path} is the old file again.`);
    });
    if (now === made.text && !made.existing) { moveToTrash(made.path, true); return; }
    await run(async () => {
      if (project.descriptor.asic?.sdc === made.path) {
        guardProjectFile(project, "press Undo again");
        const { sdc: _old, ...asic } = project.descriptor.asic;
        void applySavedProject(await saveProject(project, { ...project.descriptor, asic })).catch(() => undefined); // asks the tools again, which can take seconds
      }
      tell(`The project does not use ${made.path} any more.${made.existing ? " The file stays." : typed || now !== null ? " The file was changed. It stays." : ""}`);
    });
  };
  const parentOf = (target: TreeMenuTarget) => target.kind === "directory" ? target.path : target.kind === "file" && target.path.includes("/") ? target.path.slice(0, target.path.lastIndexOf("/")) : "";
  /** The Explorer's plus button: makes the files, then writes them into the project settings when that was ticked. */
  /** Before the window writes the project settings: unsaved text of the open project file would be lost or in the way. */
  const guardProjectFile = (owner: ProjectInfo, then: string) => {
    if (buffer.current.dirty && buffer.current.path === owner.descriptorPath.split(/[\\/]/).at(-1)) throw new Error(`The project file has unsaved text. Save it first, then ${then}.`);
  };
  /** A file that lies in the project, such as one with a module that a run did not find, goes on the project's list. */
  const addToList = (path: string, useFor?: Problem["useFor"] | boolean) => void run(async () => {
    if (!project) return;
    const next = withUsedFile(project.descriptor, path, useFor);
    if (next) { guardProjectFile(project, "add the file"); void applySavedProject(await saveProject(project, next)).catch(() => undefined); }
    tell(next ? `The project uses ${path} now. Run again.` : `${path} is on the project's list already. Run again.`);
  });
  /** One press on what a finding offers: the settings change, with Undo, and nothing runs. */
  const takeOffer = async (offer: SettingOffer) => {
    const owner = project, next = owner && withOffer(owner.descriptor, offer), loss = lossSaid(offer);
    if (!owner) return;
    if (!next) return openProjectSettings("design");
    if (loss && (await ask({ title: "Take this file out?", message: loss, yes: "Take it out" }) !== "yes" || buffer.current.root !== owner.root)) return;
    await run(async () => {
      if (next === owner.descriptor) return tell(asBuilt(offerSaid(offer)));
      guardProjectFile(owner, "press the button again");
      const saved = await saveProject(owner, next);
      void applySavedProject(saved).catch(() => undefined); // asks the tools again, which can take seconds
      tell(asBuilt(offerSaid(offer, owner.descriptor, saved.descriptor)), { label: "Undo", run: () => void latest.current.undoSettings({ path: owner.descriptorPath, before: owner.descriptor, after: saved.descriptor }) });
    });
  };
  /** The settings as they were before one press; settings that somebody changed since stay as they are. */
  const undoSettings = (change: { path: string; before: ProjectInfo["descriptor"]; after: ProjectInfo["descriptor"] }) => run(async () => {
    if (!project || project.descriptorPath !== change.path) throw new Error("Open that project again first.");
    if (JSON.stringify(project.descriptor) !== JSON.stringify(change.after)) throw new Error("The project settings were changed since. Change them back in Project settings.");
    guardProjectFile(project, "press Undo again");
    void applySavedProject(await saveProject(project, change.before)).catch(() => undefined);
    tell("The project settings are as they were before.");
  });
  /** The window of one test. `number`: its place in the project file; without it, one more test. */
  const openTest = (number?: number) => void run(async () => { if (project) { guardProjectFile(project, "change the tests"); setTestWindow({ number }); } });
  /** The list can be older than the settings for a moment: the name says which test it is. */
  const changeTest = (name: string, place: number) => { const known = project ? testsInFile(project.descriptor).findIndex(test => test.name === name) : -1; openTest(known < 0 ? place : known); };
  const saveTests = async (descriptor: ProjectInfo["descriptor"], said: string) => {
    if (!project) return;
    guardProjectFile(project, "press Save again");
    const { descriptorPath: path, descriptor: before } = project, saved = await saveProject(project, descriptor);
    void applySavedProject(saved).catch(() => undefined); // asks the tools again, which can take seconds
    setTestWindow(null);
    tell(said, { label: "Undo", run: () => void latest.current.undoSettings({ path, before, after: saved.descriptor }) });
  };
  /** `left`: what the dialog did not take, each file with the reason. */
  const addFiles = async (added: AddedFile[], list: boolean, left: { name: string; why: string }[]) => {
    if (!project) return [];
    if (list && withFiles(project.descriptor, added)) guardProjectFile(project, "add the files");
    const results: { path: string; error?: string }[] = [], made: AddedFile[] = [];
    let next: ProjectInfo["descriptor"] | null = null;
    try {
      for (const file of added) { // one that is refused does not stop the others
        try {
          if (file.data) await api.uploadFile(project.descriptorPath, file.path, file.data, Boolean(file.replace));
          else {
            // The text that is there now is expected: a file that somebody changes at this moment is not written over.
            const there = file.replace ? await api.readFile(project.root, file.path) : "";
            if (!file.replace) await api.fileOperation(project.descriptorPath, "create_file", file.path);
            if (file.text !== there) await api.writeFile(project.root, file.path, file.text, there);
          }
          made.push(file); results.push({ path: file.path });
        } catch (reason) { results.push({ path: file.path, error: reason instanceof Error ? reason.message : String(reason) }); }
      }
      next = list && made.length ? withFiles(project.descriptor, made) : null;
      if (next) void applySavedProject(await saveProject(project, next)).catch(() => undefined); // asks the tools again, which can take seconds: not a reason to hold the dialog
    } finally { await refreshFiles(); }
    const now = next?.design?.top, top = project.descriptor.design && now !== project.descriptor.design.top ? now : undefined;
    const begins = next?.simulation?.top !== project.descriptor.simulation?.top ? next?.simulation?.top : undefined;
    const own = next && project.descriptor.simulation ? testsInFile(next).slice(testsInFile(project.descriptor).length).map(test => test.name) : [];
    const news = [top && `The top module is ${top} now, not ${project.descriptor.design!.top}.`, valuesGone(project.descriptor, next), begins && `Simulate starts with ${begins} now.`,
      own.length > 3 ? `Simulate runs ${own.length} new tests.` : own.length && `Simulate runs ${inWords(own)} as ${own.length > 1 ? "tests of their own" : "a test of its own"}.`].filter(Boolean);
    const refused = results.flatMap(({ path, error }) => error ? [{ name: path, why: error }] : []);
    const words = addedWords(made, next, [...left, ...refused]);
    // Not awaited: the dialog closes before openFile asks anything. The words come after it, because opening a file takes the last message away.
    const first = made.find(file => !file.data || isViewOnlyPath(file.path)); // a table of 200 MB is not for the text editor
    if (made.length) void (first ? openFile(first.path) : Promise.resolve()).finally(() => tell(news.length ? `${words}. ${news.join(" ")}` : words));
    return results;
  };
  const treeAction = (action: TreeAction, target: TreeMenuTarget) => {
    if (!project) return;
    if (action === "add-files") { setAddingFiles(true); return; }
    if (action === "trash-list") { setTrashOpen(true); return; }
    if (action === "refresh") { void refreshFiles(); return; }
    const base = parentOf(target);
    const prefix = base ? `${base}/` : "";
    if (action === "side") { openBeside(target.path); return; }
    if (action === "show") { void showInFolder(project.root, target.path).catch(reason => setNotice(reason instanceof Error ? reason.message : String(reason))); return; }
    if (action === "terminal") { openTerminal(target.kind === "file" ? base : target.path); return; }
    if (action === "copy-path") { void navigator.clipboard.writeText(target.path).then(() => tell(`Copied ${target.path}`)).catch(() => setNotice(target.path)); return; }
    if (action === "new-file" || action === "new-folder") {
      setNameDialog({ title: action === "new-file" ? "New file" : "New folder", label: "Project-relative path", initial: prefix, confirmLabel: "Create", submit: async (value) => {
        const result = await api.fileOperation(project.descriptorPath, action === "new-file" ? "create_file" : "create_folder", value);
        await refreshFiles(); void refreshOverview();
        if (action === "new-file" && result.path) void openFile(result.path); // not awaited: this dialog closes before openFile asks anything
      } });
      return;
    }
    // What the settings name is said before the question. Null: the service could not say it, and the person may go on all the same.
    const uses = api.fileUses(project.descriptorPath, target.path).catch(() => null);
    const here = () => shownProject.current === project.descriptorPath;
    if (action === "rename") {
      void uses.then(used => here() && setNameDialog({ title: "Rename or move", label: "New project-relative path", initial: target.path, confirmLabel: "Rename", note: <FileUseNote uses={used} path={target.path} />,
        option: used?.length ? { label: "Change it in the project settings too", initial: true } : undefined, submit: async (value, settings) => {
        const change = settings && Boolean(used?.length);
        if (change) guardProjectFile(project, "rename the file");
        // A folder takes its files with it: the open file inside it moves too.
        const open = openWithin(target.path), text = await takeAlong(target.path, "rename");
        if (!text) throw new Error("Nothing was renamed.");
        const result = await api.fileOperation(project.descriptorPath, "rename", target.path, value, ...(change ? [true] : []));
        if (result.project) void applySavedProject(result.project).catch(() => undefined); // asks the tools again, which can take seconds: not a reason to hold the dialog
        if (result.path) setSideFile(shown => shown !== null && (shown === target.path || shown.startsWith(`${target.path}/`)) ? result.path + shown.slice(target.path.length) : shown);
        text.leave();
        await refreshFiles(); void refreshOverview();
        if (open && result.path) await openFile(result.path + open.path.slice(target.path.length));
        if (result.project) tell(`${target.path} is now ${result.path}, in the project settings too.`);
      } }));
      return;
    }
    if (action === "trash") {
      void uses.then(async used => {
        if (!here()) return;
        if (openWithin(target.path)?.typed) { // one question for both: the text that is not saved, and what the project uses the file for
          const goes = used?.some(use => !use.required), stays = used?.some(use => use.required);
          const text = await takeAlong(target.path, "move to trash", `${!used ? " It could not be checked whether the project uses this file." : used.length ? ` The project uses ${target.kind === "file" ? "this file" : "files in this folder"}.${goes ? " The project settings change with it, and Undo brings both back." : ""}${stays ? " A place in the settings cannot stay empty: choose another file there before the next run." : ""}` : ""}`, used?.length ? useLines(used, target.path) : undefined);
          if (text) moveToTrash(target.path, goes, text.leave);
          return;
        }
        // A file that the project uses is asked about in any case.
        if (preferences.confirmTrash || !used || used.length) setTrashAsked({ project: project.descriptorPath, path: target.path, uses: used });
        else moveToTrash(target.path);
      });
    }
  };
  /** `leave`: the person gave up the new text of the open file (takeAlong). */
  const moveToTrash = (path: string, updateSettings = false, leave?: () => void) => void run(async () => {
    if (!project) return;
    const within = (file: string) => file === path || file.startsWith(`${path}/`); // a folder takes its files with it
    /** The open file when it goes with it. Another file, or another project, can be on the screen after the wait. */
    const openInside = () => { const open = buffer.current; return open.root === project.root && open.path !== null && within(open.path) ? { path: open.path, typed: open.dirty } : null; };
    if (!leave && openInside()?.typed) throw new Error("Save or discard the open file before moving it to trash.");
    if (updateSettings) guardProjectFile(project, "move the file to the trash");
    const turn = reads.current;
    const result = await (updateSettings ? api.fileOperation(project.descriptorPath, "trash", path, undefined, true) : api.fileOperation(project.descriptorPath, "trash", path));
    trashTurns.current.trashed += 1;
    leave?.();
    if (result.project) {
      trashedSettings.current.set(result.trashed!, { before: project.descriptor, after: result.project.descriptor });
      void applySavedProject(result.project).catch(() => undefined);
    }
    // The file that was on screen before it, or none: never some other file of the list.
    const open = openInside(), closes = open && !open.typed ? open.path : null; // typed meanwhile: that text is nowhere else, so it stays on the screen
    const another = closes && turn === reads.current && visited.current.root === project.root ? visited.current.files.find(path => !within(path) && !isViewOnlyPath(path) && files.some(file => file.kind === "file" && file.path === path)) : undefined;
    if (closes) { setActivePath(null); setContent(""); setSavedContent(""); }
    trashedHere.current = open?.typed ? open.path : null;
    if (buffer.current.root === project.root) setSideFile(shown => shown !== null && within(shown) ? null : shown);
    await refreshFiles(); void refreshOverview();
    lastTrashed.current = result.trashed ? { root: project.root, trashed: result.trashed, ...(closes ? { open: closes } : {}) } : null;
    if (another) await openFile(another); // it clears the message line, so the message comes after it
    // Undo is the command as it is when it is pressed: the project settings can have changed until then.
    tell(`Moved ${path} to the project trash.${result.project ? result.left?.length ? " The project settings still name a part of it." : " The project settings no longer name it." : ""}${open?.typed ? ` What you typed in ${open.path} meanwhile is still on the screen, and it is not saved.` : ""}`,
      result.trashed ? { label: "Undo", run: () => runtimeRef.current?.context.restoreTrashed() } : undefined);
  });
  /** An item of the trash back in its place. Throws the refusal, for example when a file of that name is there by now. */
  const bringBack = async (trashed: string) => {
    const owner = project!, settings = trashedSettings.current.get(trashed);
    const next = settings && putBack(owner.descriptor, settings.before, settings.after);
    if (next) guardProjectFile(owner, "bring the file back");
    const result = await api.fileOperation(owner.descriptorPath, "restore", trashed);
    trashTurns.current.restored += 1; trashedHere.current = null;
    const open = lastTrashed.current?.trashed === trashed ? lastTrashed.current.open : undefined;
    if (lastTrashed.current?.trashed === trashed) lastTrashed.current = null;
    trashedSettings.current.delete(trashed);
    await refreshFiles(); void refreshOverview();
    if (open && !buffer.current.dirty) await openFile(open).catch(() => undefined); // it was on screen when it went
    if (next) {
      try { void applySavedProject(await saveProject(owner, next)).catch(() => undefined); }
      catch (reason) { throw new Error(`${result.path} is back, but the project settings do not name it yet: ${reason instanceof Error ? reason.message : String(reason)}`); }
    }
    tell(`Restored ${result.path}${next ? ". The project settings name it again." : ""}`);
  };
  const restoreTrashed = (trashed = lastTrashed.current?.trashed) => run(async () => {
    if (!project || !trashed) throw new Error(REASON.trash);
    await bringBack(trashed);
  });
  const readTrash = useCallback(() => project ? api.listTrash(project.descriptorPath) : Promise.resolve({ items: [], more: 0 }), [project?.descriptorPath]);
  const primaryRun = () => { if (project && !busy && tool?.available !== false) void (isLayoutProject ? verifyLayout() : isAnalogProject ? simulateAnalog() : simulate()); };
  // ---- The command registry (app/src/ide/commands.ts): what is true now, and the verbs that change it. The menus, the activity rail, the
  // workflow menus, the palette and the shortcuts only name commands; none of them decides what a command does.
  const hasAsic = Boolean(project?.descriptor.asic);
  const hasDesign = Boolean(project?.descriptor.design);
  /** Each panel's own flag: opening one sets that flag and nothing else. */
  const panelSlots: Record<PanelId, { open: boolean; mount: () => void; unmount: () => void }> = {
    explorer: { open: explorerVisible, mount: () => setExplorerVisible(true), unmount: () => setExplorerVisible(false) },
    design: { open: Boolean(activePath) && editorClosedFor !== activePath, mount: () => setEditorClosedFor(null), unmount: () => { if (buffer.current.dirty) void closeFile().then(yes => { if (yes) setEditorClosedFor(buffer.current.path); }); else setEditorClosedFor(activePath); } },
    overview: { open: overviewVisible, mount: () => { setOverviewVisible(true); void refreshOverview(); }, unmount: () => setOverviewVisible(false) },
    results: { open: resultsOpen, mount: () => setResultsOpen(true), unmount: () => setResultsOpen(false) },
    problems: { open: dockOpen, mount: () => setDockOpen(true), unmount: () => setDockOpen(false) },
    simulation: { open: simulationOpen, mount: () => setSimulationOpen(true), unmount: () => setSimulationOpen(false) },
    terminal: { open: terminalMounted && terminalOpen, mount: () => { if (terminalMounted) setTerminalOpen(true); else openTerminal(); }, unmount: () => setTerminalOpen(false) },
    flow: { open: flowOpen, mount: () => setFlowOpen(true), unmount: () => setFlowOpen(false) },
    pipeline: { open: pipelineOpen && hasAsic, mount: () => setPipelineOpen(true), unmount: () => setPipelineOpen(false) },
    inference: { open: inferenceOpen && hasDesign, mount: () => setInferenceOpen(true), unmount: () => setInferenceOpen(false) },
    setup: { open: setupOpen, mount: () => { setSetupOpen(true); void readiness.refresh(); }, unmount: () => setSetupOpen(false) },
    suite: { open: suiteOpen, mount: () => setSuiteOpen(true), unmount: () => setSuiteOpen(false) },
    characterization: { open: characterizationOpen, mount: () => setCharacterizationOpen(true), unmount: () => setCharacterizationOpen(false) },
    "design-health": { open: designHealthOpen, mount: () => setDesignHealthOpen(true), unmount: () => setDesignHealthOpen(false) },
    learning: { open: learningOpen, mount: () => setLearningOpen(true), unmount: () => setLearningOpen(false) },
    native: { open: Boolean(embeddedTool) && embeddedVisible, mount: () => setEmbeddedVisible(true), unmount: () => setEmbeddedVisible(false) },
  };
  const [, setFrontTurn] = useState(0); // the lessons are told again which panels are in front
  const panelHost: PanelHost = {
    isOpen: id => panelSlots[id].open,
    isShown: id => panelSlots[id].open && workspace.current?.isShown(id) !== false,
    mount: id => panelSlots[id].mount(),
    unmount: id => panelSlots[id].unmount(),
    activate: id => focusWorkspace(id),
  };
  const cycleTheme = () => {
    const order: ThemeName[] = ["dark", "soft", "light", "contrast"];
    updatePreferences({ ...preferences, theme: order[(order.indexOf(preferences.theme === "system" ? "dark" : preferences.theme) + 1) % order.length] });
  };
  const commandState: CommandState = {
    project: Boolean(project), file: Boolean(activePath), workspace: Boolean(project), dirty: dirty || gone !== null, busy, reconnecting: connection === "reconnecting",
    domain: isLayoutProject ? "layout" : isAnalogProject ? "analog" : "digital",
    postLayout: Boolean(project?.descriptor.layout?.postLayout),
    hasTest: Boolean(project?.descriptor.simulation), tests: several, failedTests: several && Boolean(testsOf(overview?.results.find(result => result.kind === "simulation"))?.some(part => part.failed)),
    hasBench: Boolean(project?.descriptor.simulation || project?.descriptor.analog || project?.descriptor.layout),
    benchTool: tool?.available !== false,
    asic: hasAsic, timing: project?.descriptor.asic?.flow === "librelane", design: hasDesign, chip: hasChip, sdc: Boolean(targetProfile?.startsWith("wafer-space")), // the frame of wafer.space brings them
    blocks: Object.keys(project?.descriptor.blocks ?? {}),
    flowJob: flowJob ? (flowJob.kind === "asic_flow" ? "asic" : "other") : stageRun("build", overview?.results ?? [], "") ? "asic" : "none",
    editor: Boolean(activePath && editorRef.current), format: canFormat(activePath), drawing, outputActive: activeOutputKey !== null, nativeVisible: embeddedVisible,
    recent: recent.filter(item => item.path !== project?.descriptorPath).map(item => ({ ...item, folder: folderOf(item.path) })),
    trashed: Boolean(project) && lastTrashed.current?.root === project?.root, selection, expanded: Boolean(workspace.current?.isExpanded()),
    crossProbe, embedded: Boolean(embeddedTool),
    stage, theme: preferences.theme, palette: preferences.palette, density: preferences.density, zoom: preferences.zoom, canZoom: inDesktop,
    open: Object.fromEntries(Object.entries(panelSlots).map(([id, slot]) => [id, slot.open])) as Record<PanelId, boolean>,
  };
  /** What the RTL simulator said. Run output shows the runs of the chosen view, so that is the RTL view first. */
  const showSimulationLog = () => { if (selectedDomain !== "digital") chooseDomain("digital"); openPanel(panelHost, "simulation"); };
  /** Shows a run that wrote no files in Run output, in the view of its kind. False for a kind that Run output has no view for. */
  const showInRunOutput = (found: Job): boolean => {
    const keep = (now: Job | null) => now && inProgress(now.status) ? now : { ...found }; // the run at work stays on the screen; a copy, so the panel sees that it is opened once more
    const layoutRun = layoutRunOf(found.kind);
    if (found.kind === "simulation") { setJob(keep); chooseDomain("digital"); }
    else if (found.kind === "analog_simulation") { setAnalogJob(keep); chooseDomain("analog"); }
    else if (layoutRun) { (layoutRun === "rc" ? setRcJob : layoutRun === "transient" ? setPostLayoutJob : setLayoutJob)(keep); chooseDomain("layout"); setSelectedLayoutRun(layoutRun); }
    else return false;
    setOpenedRun(found.id);
    workspace.current?.uncover("simulation"); openPanel(panelHost, "simulation");
    return true;
  };
  /** The run's waveform, else its first output, else what the tool said. */
  const showRunOutput = (found: Job) => {
    const shown = found.artifacts.find((item) => /\.(vcd|fst)$/i.test(item.name) && !item.name.endsWith(".view.vcd")) ?? found.artifacts[0];
    if (shown) openOutput(found, shown);
    else if (!showInRunOutput(found)) runAction("run.outputs", { job: found.id });
  };
  /** The red card can stand below the edge of a low Run output, and it is drawn a moment after the panel opens. */
  const showFailedCard = (tries = 30) => { window.requestAnimationFrame(() => {
    const card = document.querySelector('[data-workspace-panel="simulation"] .simulation-result.failed');
    if (card) card.scrollIntoView?.({ block: "nearest" }); else if (tries) showFailedCard(tries - 1);
  }); };
  // "Open failing check" (INT-02): the waveform at the first failure when the service names its time; else the source line the log
  // names; else the run's output.
  const openFinding = (gds: string, finding: DrcFinding) => { setDrcJob(null); void openEmbeddedTool("klayout", gds, finding.box.join(","), undefined, finding.markers ?? undefined); };
  const openFailure = (jobId: string, file?: string, line?: number) => void api.getJob(jobId).then(async (found) => {
    // The run knows why it failed, for example a missing memory file: the moment when the test gave up shows nothing of that.
    const cause = latest.current.overview?.problems.find(problem => problem.job === jobId && problem.cause);
    const failure = cause ? null : await failureAtTime(found);
    if (buffer.current.root !== found.projectRoot) return;
    if (failure) latest.current.openOutput(found, failure.artifact, undefined, false, failure.focus);
    else {
      const place = failurePlace(found, file ? { file, line } : latest.current.overview?.problems.find(problem => problem.job === jobId && problem.action === "drc.locations"));
      if (place.kind === "settings") openProjectSettings(place.section);
      else if (place.kind === "box") { showInRunOutput(found); showFailedCard(); }
      else if (place.kind === "source") await latest.current.openProbeSource(place.file, place.line);
      else if (place.kind === "locations") setDrcJob(found);
      else latest.current.showRunOutput(found);
      if (cause) setNotice(cause.message);
    }
  }).catch((reason) => setNotice(String(reason)));
  /** The functions of the latest render, for callbacks that run later: a closed-over one would see an old file or old tabs. */
  const latest = useRef({ openOutput, openProbeSource, showRunOutput, closing, runningWork, chooseDomain, selectedDomain, save, runAsicFlow, followFile, overview, stage, undoConstraints, undoSettings, fixProblem });
  latest.current = { openOutput, openProbeSource, showRunOutput, closing, runningWork, chooseDomain, selectedDomain, save, runAsicFlow, followFile, overview, stage, undoConstraints, undoSettings, fixProblem };
  const commandContext: CommandContext = {
    panels: panelHost,
    openDialog: (dialog) => {
      switch (dialog) {
        case "palette": setPaletteOpen(true); break;
        case "ide-settings": setIdeSettingsOpen("all"); break;
        case "updates": setIdeSettingsOpen("updates"); break;
        case "find": setFindOpen(true); break;
        case "hierarchy": setHierarchyOpen(true); break;
        case "chip": setChipOpen(true); break;
        case "tiny-tapeout": setTtOpen(true); break;
        case "wafer-space": setWsOpen(true); break;
        case "microfabrication": setMicrofabricationOpen(true); break;
        case "process-nodes": setNodesOpen(true); break;
        case "chip-guide": setGuideOpen(true); break;
        case "tool-guide": setToolGuideOpen(true); break;
        case "shortcuts": setHelpMode("shortcuts"); break;
        case "about": setHelpMode("about"); void api.toolchainStatus().then(setToolchain).catch(() => undefined); break;
        case "handoff": setHandoffOpen(true); break;
        case "bundle-import": setBundleImportOpen(true); break;
        case "trash": setTrashOpen(true); break;
        case "learn": openLessons(); break;
        case "learn-nand": openLessons(false); break;
        case "signal-to-analog": if (project) setToAnalog({ project: project.descriptorPath }); break;
        case "learn-step": if (!tour.focus()) openLessons(); break;
      }
    },
    notify: setNotice,
    newProject, openRecent: path => void openRecent(path), closeProject: () => void closeProject(),
    openProject: () => void openProject(),
    save: () => void save().catch(() => undefined),
    fileOperation: (operation, target) => treeAction(operation, target === "root" ? { path: "", kind: "root" } : { path: activePath ?? "", kind: "file" }),
    restoreTrashed: () => void restoreTrashed(),
    refreshFiles: () => void refreshFiles(),
    editorAction,
    openSource: (file, line) => void openProbeSource(file, line),
    primaryRun,
    simulate: engine => void simulateWith(engine),
    runFailedTests: () => void runFailedTests(),
    addTest: () => openTest(), editTest: () => openTest(0),
    buildAsic: (options) => void runAsicFlow(options),
    // After a new start no build is held here; the finished one that counts has steps all the same.
    inspectSteps: () => {
      const built = stageRun("build", overview?.results ?? [], "")?.job;
      if (flowJob) setStepJob(flowJob);
      else if (built) void api.getJob(built).then(found => { setStepFocus(null); setStepJob(found); }).catch(reason => setNotice(String(reason)));
    },
    inspectJob: (job, step) => void api.getJob(job).then((found) => { setStepFocus(step); setStepJob(found); }).catch((reason) => setNotice(String(reason))),
    locateDrc: (job) => void api.getJob(job).then(setDrcJob).catch((reason) => setNotice(String(reason))),
    openExperiments,
    shareProject: () => { setShareAsked(true); openPanel(panelHost, "suite"); },
    chooseTools: () => { setChoiceAsked(true); openPanel(panelHost, "suite"); },
    createConstraints: () => void createConstraints(),
    launchTool: launchInteractiveTool,
    openProjectSettings: (section) => openProjectSettings(section),
    showCheck: showCheckCard,
    openRuntimeSetup: () => void openRuntimeSetup(),
    openDiagnostics: (section) => openDiagnostics(section),
    openSetup: () => openReadiness(),
    showResults: (view) => showResults(view),
    openLatestGates: () => void openLatestGates(),
    openTerminal: (place) => {
      if (place === "root") openTerminal();
      else if (place === "file-folder") openTerminal(activePath?.includes("/") ? activePath.slice(0, activePath.lastIndexOf("/")) : "");
      else if (flowJob) openTerminal(`.wafersmith/runs/${flowJob.id}/design`);
    },
    showDock: (tab, source, open) => openDock(tab, source, open),
    openEvidence: (job, check) => openEvidence(job, check ? { check } : {}),
    openRunOptions: () => { if (!hasAsic) { openProjectSettings(); return; } setRunOptionsRequest(count => count + 1); openPanel(panelHost, "pipeline"); },
    showResultsFor: (job) => { setResultsFilter({ text: "", runId: job, nonce: Date.now() }); showResults("outputs"); },
    openRunOutput: (job) => void api.getJob(job).then(showRunOutput).catch((reason) => setNotice(String(reason))),
    openFailure,
    showSimulationLog,
    retryConnection: () => retry(),
    recheckTools: () => recheckTools(),
    showLayoutLab: (layoutRun) => { chooseDomain("layout"); if (layoutRun) setSelectedLayoutRun(layoutRun); openPanel(panelHost, "simulation"); },
    showAnalogLab: () => { chooseDomain("analog"); openPanel(panelHost, "simulation"); },
    runLayout: (layoutRun) => runLayout(layoutRun),
    cycleTheme,
    setTheme: (theme) => updatePreferences({ ...preferences, theme }),
    setPalette: (palette) => updatePreferences({ ...preferences, palette }),
    setDensity: (density) => updatePreferences({ ...preferences, density }),
    zoomBy: (direction) => updatePreferences({ ...preferences, zoom: nextZoom(preferences.zoom, direction) }),
    selectStage: (next) => {
      setStage(next); if (project) saveStage(project.descriptorPath, next);
      // A stage without a result shows nothing new by itself: the panel with its run button comes to the front, also when it is open behind another tab.
      const first = next === "simulate" && commandState.hasBench ? "simulation" : next === "build" ? "flow" : null;
      if (first && ["none", "not-run"].includes(marks[next].status)) { panelHost.mount(first); focusWorkspace(first, true, true); }
      showStageRun(next);
    },
    changeEditorFont: (delta) => updatePreferences({ ...preferences, editorFontSize: delta > 0 ? Math.min(32, preferences.editorFontSize + 1) : Math.max(8, preferences.editorFontSize - 1) }),
    window: (action) => {
      const handle = workspace.current;
      if (!handle) return;
      if (action === "expand") handle.toggleExpand(); else if (action === "close") handle.close(); else if (action === "pop-out") handle.popOut();
      else if (action === "close-others") { const closed = handle.closeOthers(); tell(closed === 0 ? "There is no other panel to close." : closed === 1 ? "1 panel closed." : `${closed} panels closed.`); }
      else {
        handle.reset();
        const more = handle.others();
        if (more > 0) setArrival({ message: `Layout reset. ${more === 1 ? "1 more panel is" : `${more} more panels are`} open.`, label: more === 1 ? "Close it" : "Close them", open: () => { workspace.current?.closeOthers(); } });
      }
    },
    clearActiveOutput: () => setActiveOutputKey(null),
    // Compare is Split right: the output document moves to the second centre column, beside the design.
    splitOutput: () => {
      const current = workspace.current?.activePanelId();
      const id = current?.startsWith("output:") ? current : activeOutputKey ? outputPanelId(activeOutputKey) : null;
      if (!id) return;
      if (!workspace.current?.splitRight(id)) setNotice("There is no room for a second column in this window.");
    },
    toggleCrossProbe: () => { setCrossProbe(on => !on); tell(crossProbe ? "Cross-probe is off." : "Cross-probe is on. Choose a signal name in a waveform to find it in the design."); },
    clearSelection: () => { setSelection(""); setProbeSignal(null); setProbeSource(null); },
    refreshOverview: () => void refreshOverview(),
  };
  /** What the viewer documents read: the strip's Cross-probe toggle, the signal chosen and where, and the references drawn in that document. */
  const probeState: ProbeState = {
    enabled: crossProbe, signal: probeSignal, source: probeSource,
    toggle: () => setCrossProbe(on => !on),
    select: (signal, source) => { setSelection(signal); setProbeSignal(signal); setProbeSource(source); },
    references: signal => project ? <CrossProbePanel embedded project={project} signal={signal} onSelect={setSelection} onSource={(path, line) => void openProbeSource(path, line)} onNative={(tool, path, net) => void openEmbeddedTool(tool, path, net)} /> : null,
  };
  const commandRuntime: CommandRuntime = { state: commandState, context: commandContext };
  runtimeRef.current = commandRuntime;
  /** Runs a registry command; a command that cannot run says why instead of staying silent. */
  const execute = (id: string, args?: CommandArgs) => { if (id === "panel.go.pipeline" && [...liveRuns.values()].some(item => item.kind === "asic_flow" && item.status === "running")) setFollowBuild(count => count + 1); const outcome = executeCommand(id, commandRuntime, args); if (outcome !== true) setNotice(outcome); };
  // "Learn the IDE" reads the window from these facts; it never asks the service anything itself (learning/tourFacts.ts).
  const dialogsOpen: Record<TourDialog, boolean> = {
    palette: paletteOpen, "ide-settings": Boolean(ideSettingsOpen), find: findOpen, shortcuts: helpMode === "shortcuts", about: helpMode === "about", "tool-guide": toolGuideOpen,
    hierarchy: hierarchyOpen, "process-nodes": nodesOpen, "chip-guide": guideOpen, chip: chipOpen, "tiny-tapeout": ttOpen, "wafer-space": wsOpen, microfabrication: microfabricationOpen && Boolean(project),
    handoff: handoffOpen, "bundle-import": bundleImportOpen, readiness: readinessOpen, runtime: runtimeOpen, diagnostics: diagnosticsOpen, settings: settingsOpen, experiments: experimentsOpen,
    steps: Boolean(stepJob), compare: Boolean(comparison),
  };
  const tourFacts: TourFacts = {
    settled: recovered || Boolean(project) || connection === "offline", online: connection === "connected",
    project: project?.descriptorPath ?? null, descriptor: project?.descriptor ?? null, files, file: project ? activePath : null, dirty, trashed: commandState.trashed, timesTrashed: trashTurns.current.trashed, timesRestored: trashTurns.current.restored,
    domain: commandState.domain, stage, look: { theme: preferences.theme, palette: preferences.palette, density: preferences.density, zoom: preferences.zoom, editorFontSize: preferences.editorFontSize },
    panels: PANELS.map(panel => panel.id).filter(id => project && panelHost.isShown!(id)), dialogs: (Object.keys(dialogsOpen) as TourDialog[]).filter(id => dialogsOpen[id]),
    page: docPage?.page ?? null, dock: dockTab === "runs" ? "runs" : "problems", resultsView, setupView,
    output: activeOutput?.artifact.name ?? null, evidence: Boolean(activeOutput?.evidence), signal: crossProbe ? probeSignal : null, native: embeddedVisible ? embeddedTool?.tool ?? null : null,
    runs: overview?.runs ?? null, results: overview?.results ?? null,
    simulator: tool ? tool.available : null, builder: flowTool ? flowTool.available : null, runtime: readiness.report ? !linuxToolsMissing(readiness.report) : null, desktop: inDesktop,
  };
  useEffect(() => { tour.publish(tourFacts, id => execute(id)); });
  const commands = paletteEntries(commandRuntime);
  const updatePreferences = (next: Preferences) => { setPreferences(next); savePreferences(next); };
  /** The saved runs, with the state of the jobs this session started (they change before the overview is read again). */
  const liveRuns = new Map((overview?.runs ?? []).map(item => [item.id, { id: item.id, kind: item.kind, status: item.status, experiment: item.experiment, stopping: item.stopping, toStep: item.toStep, startedAt: item.startedAt, block: item.block, support: item.support }]));
  for (const live of [job, analogJob, layoutJob, postLayoutJob, rcJob, flowJob]) if (live) liveRuns.set(live.id, { id: live.id, kind: live.kind, status: live.status, experiment: live.experiment, toStep: live.runOptions?.toStep, stopping: stopping(live) !== null || liveRuns.get(live.id)?.stopping, startedAt: live.startedAt ?? liveRuns.get(live.id)?.startedAt, block: liveRuns.get(live.id)?.block ?? live.runOptions?.block, support: liveRuns.get(live.id)?.support });
  const next = nextStep(project ? {
    domain: commandState.domain, hasBench: commandState.hasBench, hasAsic, hasDesign, ...uncheckedLayout(project.descriptor, files), timing: overview?.timingCheck, sdc: project.descriptor.asic?.sdc, target: overview && overview.target.kind !== "none" ? overview.target.kind : !commandState.hasBench && !hasAsic && files.some(file => /^mnt[\\/]/.test(file.path)) ? "microfabrication" : "none",
    targetAction: overview?.guide.find(item => item.number === 1)?.action, results: overview?.results ?? null, runs: overview?.runs, problems: allProblems, evidence: evidenceSeen, unread: overview ? null : overviewError,
  } : null, [...liveRuns.values()], { connected: connection === "connected" || connection === "connecting", offline: connection === "offline", simulator: tool ? tool.available : null, simulatorIssue: tool && !tool.available ? { state: tool.state, detail: tool.detail } : null, builder: flowTool ? flowTool.available : null, builderIssue: flowTool && !flowTool.available ? { state: flowTool.state, detail: flowTool.detail } : null });
  const marks = stageMarks({ runs: overview?.runs ?? [], results: overview?.results, findings: overview ? overview.counts.error + overview.counts.warning : 0, hasBench: commandState.hasBench, hasAsic: hasAsic, reading: Boolean(project) && !overview });
  const primary = primaryAction(commandState, next), timingReason = findCommand("run.timing", commandState)!.enabled(commandState);
  const stageReason = findCommand(`stage.${stage}`, commandState)!.enabled(commandState);
  // The create card: why this name cannot be used, and whether the folder in the field is the one NanoMuck suggests and makes itself.
  const nameProblem = projectNameProblem(projectName.trim());
  const folderNote = parentNote && <p className="create-problem">{parentNote.message} {parentNote.create && <button type="button" onClick={() => void createParentFolder(parentNote.create!)} disabled={busy}>Create this folder</button>}{parentNote.rename && <button type="button" onClick={() => { setProjectName(parentNote.rename!); setParentNote(null); }} disabled={busy}>Use the name {parentNote.rename}</button>}</p>;
  const ownFolder = !preferences.projectsFolder && Boolean(suggestedFolder) && parentPath.trim() === suggestedFolder?.path;

  return (
    <div className={`app-shell ${project ? "tiled-shell" : ""} ${nativeMaximized && embeddedVisible ? "native-maximized" : ""}`} style={layoutStyle}>
      <TopBar
        project={project ? { name: project.descriptor.name, dirty } : null} opening={openingName}
        menu={menuEntries(appMenu(commandState), execute)} projectMenu={menuEntries(projectMenu(commandState), execute)}
        stage={stage} marks={marks} stageReason={stageReason} onStage={(next) => execute(`stage.${next}`)}
        primary={{ label: primary.label, reason: primary.reason, starts: next.starts, state: next.state, onRun: () => execute(primary.command, primary.args), menu: [...stopRows(asOneRun([...liveRuns.values()], testList), target => void stopRun(target)), ...menuEntries(primaryMenu(commandState, next), execute)] }}
        onSearch={() => execute("palette.open")} onSettings={() => execute("ide.settings")} />

      <main className="workspace">
        {goneRoot && project && <ProjectGone root={goneRoot} unsaved={dirty} onFind={() => execute("file.open")} onAgain={() => void lookForProject(project).then(async there => { if (there) setFiles(await api.listFiles(project.root)); }).catch(() => undefined)} onClose={() => execute("file.close-project")} />}
        {recoveryNotice && <div role="status" className="runtime-warning">{recoveryNotice}<button onClick={() => setRecoveryNotice(null)}>Dismiss</button></div>}
        {health && health.apiVersion !== 1 && <div role="alert" className="runtime-error">This frontend expects daemon API v1, but the running service reports v{health.apiVersion}. Update the app and daemon together before running tools.</div>}
        {project ? (
          <>
            {/* Stays while another view is chosen: typed settings that are not saved are still there afterwards. */}
            {project.descriptor.analog && <div style={{ display: isAnalogProject ? "contents" : "none" }}><AnalogWorkbench project={project} busy={busy || analogJob?.status === "running"} onApply={(analysis, corner) => void applyAnalogAnalysis(analysis, corner)} onNative={(nativeTool, path) => void openEmbeddedTool(nativeTool, path)} onConditions={() => { showCheckCard("conditions"); openPanel(panelHost, "characterization"); }} onLayoutStarted={() => void refreshOverview()} beforeLayoutStart={async () => { if (dirty) await save(); }} /></div>}
            {isLayoutProject && project.descriptor.layout?.source && <LayoutStart strip project={project} busy={busy} onStarted={() => void refreshOverview()} beforeStart={async () => { if (dirty) await save(); }} />}
            <ToolsRevision.Provider value={toolsRevision}><ProbeContext.Provider value={probeState}>
            <TileWorkspace ref={workspace} key={project.descriptorPath} storageKey={layoutKey(project.descriptorPath, stage)} preset={stage} runExists={(overview?.runs.length ?? 0) > 0} legacyKey={legacyLayoutKey(project.descriptorPath)} onNotice={setNotice} onFrontChange={() => setFrontTurn(turn => turn + 1)} focusRequest={workspaceFocus} maximizedPanel={nativeMaximized && embeddedVisible ? "native" : undefined}>
            {explorerVisible && <WorkspaceTile id="explorer" title="Explorer" onClose={() => setExplorerVisible(false)}><PanelTools><button type="button" className="strip-btn" aria-label="Add files" title="Add files to the project" onClick={() => setAddingFiles(true)}><Plus size={16} aria-hidden="true" /></button></PanelTools><FileTree files={files} problem={filesProblem} selected={activePath} onOpen={openFile} onAction={treeAction} /></WorkspaceTile>}
            {resultsOpen && <WorkspaceTile id="results" title="Results" onClose={() => setResultsOpen(false)}><SwitchedPanel label="Results view" view={resultsView} onView={setResultsView} views={[
              { id: "outputs", label: "Outputs", content: <ResultsBrowser overview={overview} root={project.root} descriptorPath={project.descriptorPath} revision={runsRevision(project.root)} filter={resultsFilter} onReview={job => { setReviewInitialJob(job.id); setResultsView("review"); }} onOpen={openOutput} onPin={(job, artifact) => openOutput(job, artifact, undefined, true)} /> },
              { id: "review", label: "Review", content: <RunReview overview={overview} root={project.root} descriptorPath={project.descriptorPath} revision={runsRevision(project.root)} initialJob={reviewInitialJob} onOpen={openOutput} onOpenEvidence={openEvidence} onOpenFailure={(job, artifact, focus) => openOutput(job, artifact, undefined, false, focus)} /> },
            ]} /></WorkspaceTile>}
            {learningOpen && <WorkspaceTile id="learning" title="Learn · first gates from NAND" onClose={() => setLearningOpen(false)}><LearningWorkbench engine={nandEngine} lessons={nandLessons} intro={nandIntro} ide={learningPart} onStart={() => setLearningOpen(false)} storage={(() => { try { return window.localStorage; } catch { return undefined; } })()} /></WorkspaceTile>}
            {designHealthOpen && <WorkspaceTile id="design-health" title="Improve design · repair path" onClose={() => setDesignHealthOpen(false)}><DesignHealthPanel overview={overview} error={overviewError} connection={connection} health={health} http={HTTP_BASE} events={WS_URL} fixes={problemFixes} onFix={fixProblem} onOpenEvidence={evidenceOf} onBuild={() => runAction("run.asic")} onInspect={job => { setReviewInitialJob(job); showResults("review"); }} onSource={problemAction} onRuntime={() => void openRuntimeSetup()} onRefresh={() => void refreshOverview()} /></WorkspaceTile>}
            {suiteOpen && <WorkspaceTile id="suite" title="Design suite · tools, sharing & AI" onClose={() => setSuiteOpen(false)}><DesignSuitePanel key={project.descriptorPath} project={project} onNative={path => openEmbeddedTool("gtkwave", path)} onOpenFile={path => void openFile(path)} onAddLine={addCircuitLine} beforeAction={saveFirst} onSaved={async () => { await applySavedProject(await api.openProject(project.descriptorPath)); }} share={shareAsked} onShareShown={shareShown} choose={choiceAsked} onChooseShown={choiceShown} onWorkflow={action => runAction(action)} /></WorkspaceTile>}
            {characterizationOpen && <WorkspaceTile id="characterization" title="Characterization & signoff" onClose={() => setCharacterizationOpen(false)}><CharacterizationPanel embedded saved={savedContent} results={overview?.results} runs={overview?.runs} timingCheck={overview?.timingCheck} timingFix={timingFix} timingBlocked={typeof timingReason === "string" ? timingReason : null} onCheckTiming={() => execute("run.timing")} project={project} onSettings={openRelevantSettings} onClock={takeClock} onResults={job => runAction("run.outputs", { job })} onTimingNative={(path, pin, nets) => void openEmbeddedTool("openroad", path, pin, nets)} onSource={openProbeSource} onNative={path => void openEmbeddedTool(path.endsWith(".gds") ? "klayout" : "magic", path)} beforeRun={async () => { if (dirty) await save(); }} onOutput={openOutput} /></WorkspaceTile>}
            {overviewVisible && <WorkspaceTile id="overview" title="Project overview" onClose={() => setOverviewVisible(false)}><Dashboard overview={overview} next={next} nextReason={primary.reason} onNext={() => execute(primary.command, primary.args)} onAction={(action, context) => runAction(action, context)} onOpenProblems={() => openDock("problems", "all")} onRefresh={() => void refreshOverview()} notReady={notReady} onCheckTools={recheckTools} onOpenLayout={(id) => void api.getJob(id).then(found => { const layout = buildLayout(found); if (layout) openOutput(found, layout); }).catch(reason => setNotice(String(reason)))} /></WorkspaceTile>}
            {activePath !== null && editorClosedFor !== activePath && <WorkspaceTile id="design" renderer="always" title={editorTabTitle(activePath, dirty)} mayClose={() => !buffer.current.dirty || closeFile()} onClose={() => setEditorClosedFor(activePath)}>
            <PanelTools>{/* A waveform file is only looked at: no editor actions beside the viewer's own. */}
              {isWavePath(activePath) || waveCsv ? null : <>
              {domainCount > 1 && <div className="layout-run-tabs" aria-label="Design view">{project.descriptor.simulation && <button className={selectedDomain === "digital" ? "active" : ""} onClick={() => chooseDomain("digital")}>RTL</button>}{project.descriptor.analog && <button className={selectedDomain === "analog" ? "active" : ""} onClick={() => chooseDomain("analog")}>Analog</button>}{project.descriptor.layout && <button className={selectedDomain === "layout" ? "active" : ""} onClick={() => chooseDomain("layout")}>Layout</button>}</div>}
              {project.descriptor.simulation && project.descriptor.analog && <button onClick={bridgePwm} disabled={busy} title={busy ? "Wait until the current action is done" : "Use the latest RTL waveform as the SPICE input: it goes between the AUTO PWM or AUTO SIGNALS lines of the netlist"}>RTL → SPICE</button>}
              {(activePath.endsWith(".mag") || activePath.endsWith(".sch")) && <button disabled={busy} onClick={() => void openEmbeddedTool(activePath.endsWith(".mag") ? "magic" : "xschem", activePath)}><Box size={14} /> Open in native {activePath.endsWith(".mag") ? "Magic" : "Xschem"}</button>}
              <button
                onClick={isLayoutProject ? verifyLayout : isAnalogProject ? simulateAnalog : simulate}
                disabled={busy || tool?.available === false || currentSimulationJob?.status === "running" || (selectedDomain === "digital" && listRuns(testList))}
                title={isAnalogProject && circuit && tool?.available !== false && (tool || !unanswered.tool) ? `Simulates ${circuit}` : tool?.detail ?? unasked("tool", viewTool) ?? `${viewTool} has not been checked yet`}
              ><Play size={14} /> {isLayoutProject ? "DRC + Extract + LVS" : isAnalogProject ? "Run SPICE" : several ? "Run all tests" : "Simulate"}</button>
              {isAnalogProject && <CircuitChoice descriptor={project.descriptor} path={activePath} source={content} busy={busy} onUse={path => void takeCircuit(path)} />}
              {isLayoutProject && project.descriptor.layout?.postLayout && <button
                onClick={simulatePostLayout}
                disabled={busy || !layoutReady || !postLayoutTool?.available || postLayoutJob?.status === "running"}
                title={!layoutReady ? "Check the layout first" : postLayoutTool?.detail ?? unasked("drawn") ?? `Checking ${TOOL_NAMES.drawn}`}
              ><Play size={14} /> C transient</button>}
              {isLayoutProject && project.descriptor.layout?.postLayout && <button
                onClick={simulateRc}
                disabled={busy || !layoutReady || !rcTool?.available || rcJob?.status === "running"}
                title={!layoutReady ? "Check the layout first" : rcTool?.detail ?? unasked("rc") ?? `Checking ${TOOL_NAMES.rc}`}
              ><Play size={14} /> RC transient</button>}
              {activePath.endsWith(".md") && <button onClick={() => setMarkdownEdit(!markdownEdit)}>{markdownEdit ? "Preview" : "Edit Markdown"}</button>}
              <button onClick={() => void save().catch(() => undefined)} disabled={!(dirty || gone) || busy} title="Save (Ctrl+S)"><Save size={15} /> Save</button>
              </>}
            </PanelTools>
            {gone && <FileGone path={gone} now={movedTo?.from === gone ? movedTo.to : undefined} onGo={() => void goOnThere()} inTrash={trashedHere.current === gone} busy={busy} onSave={() => void save().then(refreshFiles).catch(() => undefined)} onClose={() => void closeGone()} />}
            {activePath === project.descriptor.asic?.sdc && <TimingFileNote descriptorPath={project.descriptorPath} periodNs={project.descriptor.asic.clock?.periodNs} text={content} chip={hasChip} onEqual={() => void makeClocksEqual()} onOpenChip={() => execute("tools.chip")} />}
            <div className="editor-wrap"><EditorLoad.Provider value={editorLoad}>
{waveCsv ? <FileViewerDocument key={activePath} path={activePath} kind="analog" source={content}>{probe => <AnalogWaveformViewer source={content} onProbe={probe} project={project.root} viewStore={projectViewStore(project.root)} viewPath={activePath} analysis={null} />}</FileViewerDocument> : activePath.endsWith(".nl.v") ? <FileViewerDocument path={activePath} kind="netlist" source={content}>{() => <MappedNetlistViewer source={content} onOpenNative={(focus) => void openEmbeddedTool("yosys", activePath, focus)} />}</FileViewerDocument> : activePath.endsWith(".sch") ? <FileViewerDocument path={activePath} kind="schematic" source={content}>{() => <SchematicViewer root={project.root} path={activePath} source={content} revision={savedContent} pdk={project.descriptor.analog?.pdk} onChange={setContent} onOpenNative={() => void openEmbeddedTool("xschem", activePath)} />}</FileViewerDocument> : activePath.endsWith(".mag") ? <LayoutEditor path={activePath} source={content} onChange={setContent} /> : isWavePath(activePath) ? <ProjectWaveViewer key={activePath} root={project.root} path={activePath} onOpenNative={() => openEmbeddedTool("gtkwave", activePath)} onSetupTools={() => setRuntimeOpen(true)} /> : isImagePath(activePath) ? <ImageView key={activePath} src={api.rawFileUrl(project.root, activePath)} name={activePath.split("/").at(-1) ?? activePath} /> : isLayoutPath(activePath) ? <GdsViewer key={activePath} descriptorPath={project.descriptorPath} path={activePath} refresh onOpenNative={() => void openEmbeddedTool("klayout", activePath)} /> : isBinaryPath(activePath) ? <BinaryFileNotice path={activePath} /> : activePath.endsWith(".md") && !markdownEdit ? <ProjectMarkdown key={activePath} path={activePath} source={content} files={files} onOpenFile={(path) => void openFile(path)} /> : <SourceEditor
                path={activePath}
                language={languageForPath(activePath)}
                value={content}
                beforeMount={registerHdlLanguages}
                onMount={editor => { editorRef.current = editor; if (probeLine) { editor.setPosition({ lineNumber: probeLine, column: 1 }); editor.revealLineInCenter(probeLine); } }}
                onChange={setContent}
                onLine={line => noteFile(project.descriptorPath, activePath, line)}
                marks={marksOf(allProblems, activePath)}
                reached={bars}
                theme={monacoTheme()}
                options={{
                  ...editorOptionsFor(activePath, preferences),
                  fontFamily: "'Cascadia Code', 'SFMono-Regular', Consolas, monospace",
                  fontSize: preferences.editorFontSize,
                  lineHeight: Math.round(preferences.editorFontSize * 1.6),
                  padding: { top: 16 },
                  renderWhitespace: "selection",
                  smoothScrolling: true,
                  automaticLayout: true,
                  tabSize: preferences.tabSize,
                }}
              />}
            </EditorLoad.Provider></div>
            </WorkspaceTile>}
            {sideFile !== null && <WorkspaceTile id="side" renderer="always" beside title={`${sideFile.split("/").at(-1)} · to read`} hint={sideFile} onClose={() => setSideFile(null)}>
              <PanelTools><button type="button" title="Write in this file. The open file comes to this side." onClick={() => void swapSides()}>Swap sides</button></PanelTools>
              <SideFile root={project.root} path={sideFile} live={sideFile === activePath ? content : undefined} look={sideLook} read={api.readFile} theme={monacoTheme()}
                options={{ ...editorOptionsFor(sideFile, preferences), fontFamily: "'Cascadia Code', 'SFMono-Regular', Consolas, monospace", fontSize: preferences.editorFontSize, lineHeight: Math.round(preferences.editorFontSize * 1.6), padding: { top: 16 }, automaticLayout: true, tabSize: preferences.tabSize }} />
            </WorkspaceTile>}
            {outputTabs.map((target, i) => <WorkspaceTile key={`${target.job.id}:${target.artifact.path}`} id={`output:${target.job.id}:${target.artifact.path}`} renderer="always" viewer beside={target.beside} background={target.background} title={`${titlesOfOutputs[i]!.title}${target.job.recordedIn || isEarlierRun(target.job, overview?.results ?? []) ? " · earlier run" : ""}`} hint={titlesOfOutputs[i]!.hint} onClose={reason => closeOutput(`${target.job.id}:${target.artifact.path}`, reason === "replaced")}><OutputViewer onFinding={openFinding} onUseInAnalog={signal => setToAnalog({ project: project.descriptorPath, signal })} netlist={project.descriptor.analog?.netlist} constraintLink={constraintLink} onOpenSource={(file, line) => void openProbeSource(file, line ?? 1)} target={target} descriptorPath={project.descriptorPath} onOpenEvidence={openEvidence} onOpenNative={nativeOpener(target, (tool: Parameters<typeof openEmbeddedTool>[0], path: string, focus?: string) => openEmbeddedTool(tool, path, focus))} onSetupTools={() => setRuntimeOpen(true)} /></WorkspaceTile>)}
            {embeddedTool && embeddedVisible && <WorkspaceTile id="native" renderer="always" viewer title={`Native ${embeddedTool.tool}`} onClose={() => setEmbeddedVisible(false)}><EmbeddedToolViewer launch={embeddedTool} onStop={() => void stopEmbeddedTool()} onRestart={restartNative} maximized={nativeMaximized} onToggleMaximize={() => setNativeFocus(!nativeMaximized)} /></WorkspaceTile>}
            {simulationOpen && (
              <WorkspaceTile id="simulation" title="Run output" onClose={() => setSimulationOpen(false)}>
              {unaskedLine(selectedSlot, selectedTool)}
              <RunOutputPanel
                domain={isLayoutProject ? "layout" : isAnalogProject ? "analog" : "digital"}
                layoutRun={selectedLayoutRun}
                toolName={toolName}
                tool={selectedTool} unchecked={!selectedTool && Boolean(unanswered[selectedSlot])}
                job={currentSimulationJob ?? null}
                opened={currentSimulationJob ? openedRun === currentSimulationJob.id : undefined}
                recorded={overview?.results.find(result => result.kind === (isLayoutProject ? LAYOUT_RUNS[selectedLayoutRun].kind : isAnalogProject ? "analog_simulation" : "simulation")) ?? null}
                testList={testList} testsNow={testsInFile(project.descriptor)} onRunFailed={runFailedTests} onRunTest={runTest} onChangeTest={changeTest} reachedIn={{ project: project.descriptorPath, stamp: overview }}
                measure={!project.descriptor.simulation ? undefined : measurable(project.descriptor) ? { on: measuring, set: on => setMeasures(project.descriptorPath, on) } : "Icarus cannot measure lines."}
                runLabel={isLayoutProject ? LAYOUT_RUNS[selectedLayoutRun].button : isAnalogProject ? "Run SPICE" : several ? "Run all tests" : "Simulate"}
                runHint={isLayoutProject ? selectedLayoutRun !== "verification" && !layoutReady ? "Check the layout first (DRC + LVS)." : LAYOUT_RUNS[selectedLayoutRun].hint : isAnalogProject ? `Runs the saved analysis settings on ${circuit?.split("/").at(-1) ?? "the saved circuit"}.` : several ? "Compiles the saved RTL and runs the tests, one after the other." : "Compiles the saved RTL and runs the testbench."}
                busy={busy}
                waitsFor={busySign?.text}
                layoutTabs={isLayoutProject && <div className="layout-run-tabs">{LAYOUT_RUN_ORDER.filter(item => item === "verification" || project.descriptor.layout?.postLayout).map(item => <button key={item} className={selectedLayoutRun === item ? "active" : ""} title={LAYOUT_RUNS[item].name} onClick={() => setSelectedLayoutRun(item)}>{LAYOUT_RUNS[item].tab}</button>)}{selectedLayoutRun === "rc" && project.descriptor.layout?.postLayout && <div className="rc-settings"><Help id="layout.threshold"><label title="Minimum route resistance to extract, in milliohms. Zero extracts all eligible networks.">Threshold (mΩ)<NumberInput label="Threshold (mΩ)" min={0} max={1_000_000_000} whole value={rcThreshold} onValue={setRcThreshold} {...rcNumber.guard} /></label></Help><button onClick={applyRcThreshold} disabled={busy || rcNumber.reason !== null}>Apply</button></div>}</div>}
                onRun={isLayoutProject ? () => runLayout(selectedLayoutRun) : isAnalogProject ? simulateAnalog : simulate}
                onStop={cancelSimulation}
                onBlockFiles={async (check, overwrite) => {
                  const answer = await api.makeBlockFiles(project.descriptorPath, check.id, overwrite);
                  if (answer.state === "made") {
                    void api.listFiles(project.root).then(found => { if (shownProject.current === project.descriptorPath) setFiles(found); }).catch(() => undefined);
                    void refreshOverview(); // a chip build that used the old files is out of date now
                  }
                  return answer;
                }}
                onOpen={openOutput}
                onRuntimeSetup={openRuntimeSetup} onAskAgain={recheckTools}
                onProjectTools={() => runAction("tools.suite")}
                onResults={(id) => runAction("run.outputs", { job: id })}
                onPlace={(file, line) => void openProbeSource(file, line)}
                onSettings={openProjectSettings}
                findings={overview?.problems}
                onUseFile={addToList} onUseTop={(at, name) => void takeOffer({ kind: "use-top", at, name })}
              />
              </WorkspaceTile>
            )}
            {dockOpen && <WorkspaceTile id="problems" title="Problems & run history" mark={problemMark} onClose={() => setDockOpen(false)}><ProblemsDock key={`${dockSource}:${dockOpenOnly?.at ?? ""}`} initialOpen={dockOpenOnly} build={chipResult && !inProgress(chipResult.status ?? "") ? chipResult.job : undefined} building={Boolean(chipResult && inProgress(chipResult.status ?? ""))} reading={!overview && !overviewError} unread={overview ? null : overviewError} tab={dockTab} onOpenFailure={(job, artifact, focus) => openOutput(job, artifact, undefined, false, focus)} problems={allProblems} runs={overview?.runs ?? []} height={dockHeight} initialSource={dockSource}
              onTab={setDockTab} onAction={problemAction} fixes={problemFixes} onFix={fixProblem} checking={rechecking} onOpenEvidence={evidenceOf} onClose={() => setDockOpen(false)} onResizeStart={resizeDock}
              onWaive={async (problem, reason, author) => { if (!problem.job || !problem.check) return; try { await api.addWaiver(project.descriptorPath, problem.job, problem.check, reason, author); await applySavedProject(await api.openProject(project.descriptorPath)); await refreshOverview(); } catch (reason) { setNotice(String(reason)); } }}
              onRemoveWaiver={async (problem) => { if (!problem.job || !problem.check) return; try { await api.removeWaiver(project.descriptorPath, problem.job, problem.check); await applySavedProject(await api.openProject(project.descriptorPath)); await refreshOverview(); } catch (reason) { setNotice(String(reason)); } }}
              onCompareRuns={(newer, older) => void api.compareJobs(newer.id, older.id).then(setComparison).catch((reason) => setNotice(String(reason)))}
              onOpenRun={openRun} onRunOutputs={(run) => runAction("run.outputs", { job: run.id })} earlierRuns={overview?.earlierRuns} onShowEarlier={() => runAction("run.outputs", { job: "all" })} onCancelRun={(projectRun) => void stopRun(projectRun)} /></WorkspaceTile>}
            {terminalMounted && terminalOpen && <WorkspaceTile id="terminal" renderer="always" title="Terminal" onClose={() => setTerminalOpen(false)}><TerminalPanel key={project.descriptorPath} hidden={false} request={terminalRequest} onRequestHandled={nonce => setTerminalRequest(current => current.nonce === nonce ? { ...current, command: "" } : current)} descriptorPath={project.descriptorPath} fontSize={preferences.terminalFontSize} onClose={() => setTerminalOpen(false)} onError={setNotice} /></WorkspaceTile>}
            {setupOpen && (
              <WorkspaceTile id="setup" title="Setup and health" onClose={() => setSetupOpen(false)}>
                <SwitchedPanel label="Setup and health view" view={setupView} onView={setSetupView} views={[
                  { id: "setup", label: "Setup", content: <ReadinessPanel report={readiness.report} error={readiness.error} loading={readiness.loading} verifying={readiness.verifying} verifyResult={readiness.verifyResult} preflight={readiness.preflight} onRefresh={() => void readiness.refresh(true)} onAction={readinessAction} onPreflight={location => void readiness.runPreflight(location)} onUseLocation={useRuntimeFolder} /> },
                  { id: "health", label: "Health", keep: true, content: <DiagnosticsPanel shown={setupView === "health"} connection={connection} descriptorPath={project.descriptorPath} appVersion={__APP_VERSION__} appRevision={__APP_REVISION__} focus={diagnosticsFocus} onChooseFolder={chooseDiagnosticsFolder} onOpenRuntimeSetup={() => void openRuntimeSetup()} onRepaired={() => void readiness.refresh(true)} /> },
                ]} />
              </WorkspaceTile>
            )}
            {pipelineOpen && project.descriptor.asic && (
              <WorkspaceTile id="pipeline" title="RTL to GDS pipeline" onClose={() => setPipelineOpen(false)}>
                <PipelinePanel
                  key={project.descriptorPath}
                  project={project}
                  revision={`${lastEvent?.timestamp ?? ""} ${overviewRead?.at ?? 0}`}
                  runs={[...liveRuns.values()]}
                  optionsRequest={runOptionsRequest}
                  onOptionsShown={() => setRunOptionsRequest(0)}
                  followRequest={followBuild}
                  onFollowed={() => setFollowBuild(0)}
                  onOpenArtifact={(jobId, artifact) => void api.getJob(jobId).then(found => openOutput(found, artifact)).catch(reason => setNotice(reason instanceof Error ? reason.message : String(reason)))}
                  onInspectSteps={jobId => void api.getJob(jobId).then(found => { setStepFocus(null); setStepJob(found); }).catch(reason => setNotice(reason instanceof Error ? reason.message : String(reason)))}
                  onOpenEvidence={openEvidence}
                  onOpenNative={path => void openEmbeddedTool("klayout", path)}
                  onOpenSource={path => void openFile(path)}
                  beforeAction={async () => { if (dirty) await save(); await settingsFirst(); }}
                 
                />
              </WorkspaceTile>
            )}
            {inferenceOpen && project.descriptor.design && (
              <WorkspaceTile id="inference" title="Quantised inference lab" onClose={() => setInferenceOpen(false)}>
                <InferenceLab
                  key={project.descriptorPath}
                  project={project}
                  revision={lastEvent?.timestamp}
                  beforeAction={async () => { if (dirty) await save(); }}
                  onProjectChanged={async () => { await applySavedProject(await api.openProject(project.descriptorPath)); }}
                  onOpenArtifact={(jobId, artifact) => void api.getJob(jobId).then(found => openOutput(found, artifact)).catch(reason => setNotice(reason instanceof Error ? reason.message : String(reason)))}
                  onOpenResults={jobId => runAction("run.outputs", { job: jobId })}
                  onExamples={() => execute("file.examples")}
                  onBuild={project.descriptor.asic ? () => void runAsicFlow() : undefined}
                 
                />
              </WorkspaceTile>
            )}
            {flowOpen && !project.descriptor.asic && <WorkspaceTile id="flow" title="ASIC flow" onClose={() => setFlowOpen(false)}>
              <NoChipFlow verilog={hasDesign} onSetUp={() => openProjectSettings("asic")} />
            </WorkspaceTile>}
            {flowOpen && project.descriptor.asic && (
              <WorkspaceTile id="flow" title="ASIC flow" onClose={() => setFlowOpen(false)}>
              {unaskedLine("flow", flowTool)}
              <FlowPanel
                tool={flowTool} unchecked={!flowTool && Boolean(unanswered.flow)}
                job={flowJob}
                asic={project.descriptor.asic}
                busy={busy}
                onRun={runAsicFlow}
                descriptorPath={project.descriptorPath}
                target={project.descriptor.target}
                onInspectSteps={(inspected, step) => { setStepFocus(step ?? null); setStepJob(inspected); }}
                onOpenEvidence={(id) => openEvidence(id)} onOpenChip={() => execute("tools.chip")}
                onCancel={cancelAsicFlow}
                onStartNow={(id) => void run(async () => { setFlowJob(await api.startJobNow(id)); }, "Starting the build.")}
                onApplyConstraints={applyPhysicalConstraints}
                onSaveResources={(resources) => worked(async () => { const descriptor = structuredClone(project.descriptor); descriptor.asic!.resources = resources; await guardSettingsChange(); void applySavedProject(await saveProject(project, descriptor)).catch(() => undefined); })}
                onOpenOutput={openOutput}
                onOpenNative={(nativeTool, path) => void openEmbeddedTool(nativeTool, path)}
                onLocateDrc={setDrcJob}
                onSaveOverrides={(overrides) => worked(async () => { const descriptor = structuredClone(project.descriptor) as typeof project.descriptor & { asic: { overrides?: Record<string, unknown> } }; if (Object.keys(overrides).length) descriptor.asic.overrides = overrides; else delete descriptor.asic.overrides; await guardSettingsChange(); void applySavedProject(await saveProject(project, descriptor)).catch(() => undefined); })}
                onOpenAllVariables={() => openProjectSettings()}
                focusParameter={focusParameter}
                onParameterShown={() => setFocusParameter(null)}
                waivers={project.descriptor.waivers}
                problems={allProblems}
                timingCheck={overview?.timingCheck} timingFix={timingFix} onCheckTiming={() => execute("run.timing")} onShowTimes={() => execute("tools.timing")}
                slow={slowCase} clock={overview?.technology.clock} onClock={takeClock} onOpenSettings={openProjectSettings} onOpenSource={(file, line) => execute("open.file", { file, line })}
                onRecheck={(checked) => void recheckBuild(checked.id)} checking={rechecking}
               
              /></WorkspaceTile>
            )}
            </TileWorkspace>
            </ProbeContext.Provider></ToolsRevision.Provider>
          </>
        ) : openingName && !startPage ? (
          <div className="opening"><p role="status">Opening {openingName}…</p><button className="secondary" onClick={() => setStartPage(true)}>Show the start page</button></div>
        ) : (
          <div className="welcome">
            <div className="welcome-copy">
              <SetupBanner report={readiness.report} error={readiness.error} onOpen={openReadiness} onAction={readinessAction} onRefresh={() => void readiness.refresh(true)} />
              <div className="eyebrow">OPEN-SOURCE HARDWARE WORKBENCH</div>
              <h1>Build the design.<br /><em>See the system.</em></h1>
              <p>Draw a circuit or write it as text, try it out, and make the plan of a real chip.</p>
              {recent.length === 0 && <div className="welcome-actions welcome-first">
                <button className="primary" onClick={() => execute("help.learn")} aria-describedby="welcome-first-detail"><GraduationCap size={17} /> Learn the IDE</button>
                <strong id="welcome-first-detail">New here? Start with a short lesson.</strong>
              </div>}
              <div className="welcome-actions">
                <button className={recent.length ? "primary" : "ui-btn"} data-size="36" onClick={openProject} disabled={busy}><FolderOpen size={17} /> Open project</button>
                <button className="ui-btn" data-size="36" onClick={() => execute("file.import-bundle")} disabled={busy}>Open a shared project (ZIP)…</button>
                <span>or start a new project, or open an example</span>
              </div>
              <RecentProjects list={recent} work={runningWork} busy={busy || connection !== "connected"} onOpen={item => void openRecent(item.path)} />
              <div className="welcome-learning-entry">
                {recent.length > 0 && <><button className="welcome-learning" onClick={() => execute("help.learn")} aria-describedby="welcome-ide-detail">Learn the IDE</button>
                <small id="welcome-ide-detail">Short lessons that show what each part does</small></>}
                <button className="welcome-learning" onClick={() => execute("tools.learning")} aria-describedby="welcome-learning-detail">New to logic? Build gates from NAND</button>
                <small id="welcome-learning-detail">Try logic gates here. Nothing to install.</small>
              </div>
            </div>
            <StartCard template={projectTemplate} onTemplate={chooseTemplate} onCreate={createProject}>
              <Help id="new.name"><label>Project name<input value={projectName} aria-invalid={nameProblem ? true : undefined} aria-describedby={nameProblem ? "create-name-problem" : undefined} onChange={(event) => setProjectName(event.target.value)} /></label></Help>
              {nameProblem && <p id="create-name-problem" className="create-problem">{nameProblem}</p>}
              <Help id="new.folder"><label>Parent folder<div className="path-input"><input placeholder={"C:\\projects"} value={parentPath} aria-describedby="create-folder-note" onChange={(event) => chooseParentPath(event.target.value)} /><button type="button" onClick={chooseParent}>Browse</button></div></label></Help>
              <div id="create-folder-note" role="status">{folderNote ? folderNote
                : !parentPath.trim() ? connection === "connected" && suggestedFolder !== undefined && <p className="create-problem">Choose a parent folder</p>
                  : ownFolder && !suggestedFolder?.exists && <p>NanoMuck makes this folder with your first project.</p>}</div>
              {ownFolder ? null : parentPath.trim() && parentPath.trim() !== preferences.projectsFolder ? <Help id="new.remember" row><label className="remember-folder"><input type="checkbox" checked={rememberFolder} onChange={(event) => setRememberFolder(event.target.checked)} />Always create new projects in this folder</label></Help> : preferences.projectsFolder ? <small className="remember-folder">Default projects folder (change it in Settings)</small> : null}
              <button type="submit" className="secondary create" disabled={busy || connection !== "connected" || Boolean(nameProblem) || !parentPath.trim()} aria-describedby={nameProblem ? "create-name-problem" : "create-folder-note"}>Create project</button>
            </StartCard>
          </div>
        )}
        <TourStrip />
      </main>

      {projectSetupOpen && <ProjectSetupWizard name={projectName} busy={busy} note={folderNote} onClose={() => setProjectSetupOpen(false)} onCreate={plan => void createProjectFiles(plan)} />}
      {bundleImportOpen && <BundleImportDialog toolsMissing={linuxToolsMissing(readiness.report)} beforeImport={async () => { sharedLeaves.current = await leaveProject("Opening a shared project closes it."); return sharedLeaves.current !== null; }}
        startImport={() => { const started = beginSwitch(); return async next => { const left = sharedLeaves.current; await left?.go(); await new Promise<void>((onShown, failed) => { loadProject(next, { started: { ...started, from: left?.from ?? started.from }, onShown }).then(() => onShown(), failed); }); }; }} onClose={() => setBundleImportOpen(false)} />}
      {refusedStart && refusedStart.descriptorPath === project?.descriptorPath && <LockRefusalDialog refused={refusedStart} onRuntimeSetup={() => void openRuntimeSetup()} onNotice={setNotice} onClose={() => setRefusedStart(null)} />}
      {runtimeOpen && <RuntimeSetupPanel
        state={runtimeSetup}
        toolchain={toolchain}
        location={runtimeLocation}
        installToolchain={installToolchain}
        installSky130={installSky130}
        busy={busy}
        onLocationChange={setRuntimeLocation}
        onChooseLocation={chooseRuntimeLocation}
        onToolchainChange={setInstallToolchain}
        onSky130Change={setInstallSky130}
        onPlan={planRuntime}
        onInstall={startRuntime}
        onRefresh={() => { void run(refreshRuntime); if (checkPc) void runPreflight(runtimeLocation.trim()); }}
        canLaunchTools={Boolean(project)}
        onLaunchTool={launchInteractiveTool}
        onVerify={() => void verifyRuntimeNow()}
        verifying={readiness.verifying}
        preflight={pcCheck}
        connected={connection === "connected"}
        endsWithNanoMuck={"__SB_TOKEN__" in window}
        onCheckLocation={() => { if (checkPc && runtimeLocation.trim() !== pcCheck?.location) void runPreflight(runtimeLocation.trim()); }}
        onClose={() => { setRuntimeOpen(false); void readiness.refresh(true); }}
      />}

      {handoffOpen && <RtlHandoffPanel project={project} chooseFolder={() => selectPath("directory")} propose={api.importProposal} beforeImport={async () => { handoffLeaves.current = await leaveProject("The imported project replaces it in the editor.", HANDOFF_TITLE); return handoffLeaves.current !== null; }}
        onImported={async next => { const left = handoffLeaves.current; await left?.go(); await loadProject(next, { started: beginSwitch(left?.from) }); }} beforeRun={async () => { if (dirty) await save(); }} onSource={(path, line) => { void openProbeSource(path, line); setHandoffOpen(false); }} saveProject={saveProject} onSaved={applySavedProject} onClose={() => setHandoffOpen(false)} />}
      {settingsOpen && project && <ProjectSettingsPanel key={`settings:${project.descriptorPath}`} project={project} saveProject={saveProject} files={files} workbench={overview?.mnt} initialSection={settingsSection} initialField={settingsField} beforeSave={guardSettingsChange} onSaved={applySavedProject}
        runs={runningWork.filter(item => isRun(item) && sameFolder(item.projectRoot, project.root)).map(item => item.summary)} onConditions={() => { showCheckCard("conditions"); openPanel(panelHost, "characterization"); }} onClose={() => { setSettingsOpen(false); setSettingsSection(undefined); }} />}
      {experimentsMounted && project && <ExperimentsPanel
        key={`experiments:${project.descriptorPath}`}
        project={project}
        hidden={!experimentsOpen}
        beforeRun={async workflow => { if (dirty) await save(); if (workflow === "asic") await settingsFirst({ what: "experiment", open: () => { setExperimentsOpen(false); openFlow(); } }); }}
        beforePromote={guardSettingsChange}
        onPromoted={async next => {
          await applySavedProject(next);
          tell("Experiment settings promoted; rerun the build. Earlier outputs are historical, not current evidence.");
        }}
        onOpenOutput={(outputJob, artifact) => { setExperimentsOpen(false); openOutput(outputJob, artifact); }}
        onOpenNative={(nativeTool, path) => { setExperimentsOpen(false); void openEmbeddedTool(nativeTool, path); }}
        onInspectSteps={(candidateJob) => { setExperimentsOpen(false); setStepJob(candidateJob); }}
        onOpenFile={(path) => { setExperimentsOpen(false); void api.listFiles(project.root).then(setFiles).catch(() => undefined); void openProbeSource(path, 1); }}
        onSettings={() => { setExperimentsOpen(false); openProjectSettings(); }}
        onClose={() => setExperimentsOpen(false)}
      />}
      {stepJob && <StepInspector
        key={`${stepJob.id}:${stepFocus ?? ""}`}
        job={stepJob}
        focusStep={stepFocus}
        onOpenOutput={(outputJob, artifact) => { setStepJob(null); openOutput(outputJob, artifact); }}
        onRunTo={(stepId) => { setStepJob(null); void runAsicFlow({ toStep: stepId }); }}
        onOpenTerminal={(cwd, command) => { setStepJob(null); openTerminal(cwd, command); }}
        onClose={() => setStepJob(null)}
      />}
      {nodesOpen && <ProcessNodesPanel onClose={() => setNodesOpen(false)} cannot={id => commands.find(entry => entry.id === id)?.reason ?? null} onUse={id => { setNodesOpen(false); execute(id); }} />}
      {drcJob && project && <DrcFindingsPanel project={project} job={drcJob} onClose={() => setDrcJob(null)} onOpen={openFinding} />}
      {guideOpen && project && <ChipGuidePanel project={project} onClose={() => setGuideOpen(false)} onAction={(action, section) => { setGuideOpen(false); if (section) openProjectSettings(section); else runAction(action); }} />}
      {comparison && <RunCompare comparison={comparison} onClose={() => setComparison(null)} />}
      {readinessOpen && !project && <ReadinessOverlay report={readiness.report} error={readiness.error} loading={readiness.loading} verifying={readiness.verifying} verifyResult={readiness.verifyResult} preflight={readiness.preflight} onRefresh={() => void readiness.refresh(true)} onAction={readinessAction} onPreflight={location => void readiness.runPreflight(location)} onUseLocation={useRuntimeFolder} onClose={() => setReadinessOpen(false)} />}
      {diagnosticsOpen && !project && <DiagnosticsOverlay connection={connection} appVersion={__APP_VERSION__} appRevision={__APP_REVISION__} focus={diagnosticsFocus} onChooseFolder={chooseDiagnosticsFolder} onOpenRuntimeSetup={() => void openRuntimeSetup()} onRepaired={() => void readiness.refresh(true)} onClose={() => setDiagnosticsOpen(false)} />}
      {learningOpen && !project && <div className="learning-overlay"><LearningWorkbench engine={nandEngine} lessons={nandLessons} intro={nandIntro} ide={learningPart} onStart={() => setLearningOpen(false)} storage={(() => { try { return window.localStorage; } catch { return undefined; } })()} onClose={() => setLearningOpen(false)} /></div>}
      {toolGuideOpen && <ToolGuide commands={commands} onOpenPalette={() => setPaletteOpen(true)} onClose={() => setToolGuideOpen(false)} />}
      {microfabricationOpen && project && <MicrofabricationPanel project={project} onSaved={applySavedProject} onClose={() => setMicrofabricationOpen(false)} onNative={path => { setMicrofabricationOpen(false); void openEmbeddedTool("klayout", path); }} onResults={job => runAction("run.outputs", { job })} />}
      {hierarchyOpen && project && <DesignHierarchyPanel project={project} initialPath={hierarchyPath} onOpenSource={(path, line) => { setHierarchyOpen(false); openProbeSource(path, line); }} onOpenTarget={project.descriptor.target ? () => { setHierarchyOpen(false); setWsOpen(true); } : undefined} onClose={() => { setHierarchyOpen(false); setHierarchyPath(undefined); }} />}
      {wsOpen && project && <WaferSpacePanel project={project} beforeSave={guardSettingsChange} saveProject={saveProject} onSaved={applySavedProject} onBuild={() => { setWsOpen(false); void runAsicFlow(); }} onLocate={(instance) => { setWsOpen(false); setHierarchyPath(`${project.descriptor.design?.top}.${instance}`); setHierarchyOpen(true); }} onInspect={(job) => { void api.getJob(job).then((found) => { setWsOpen(false); setStepJob(found); }).catch((reason) => setNotice(String(reason))); }} onClose={() => setWsOpen(false)} />}
      {ttOpen && project && <TinyTapeoutPanel project={project} beforeSave={guardSettingsChange} saveProject={saveProject} onSaved={applySavedProject} onBuild={() => { setTtOpen(false); void runAsicFlow(); }} onOpenSettings={() => { setTtOpen(false); openProjectSettings(); }} onOpenWaferSpace={() => { setTtOpen(false); setWsOpen(true); }} onClose={() => setTtOpen(false)} />}
      {chipOpen && project && <ChipPlanner project={project} beforeSave={guardSettingsChange} saveProject={saveProject} onSaved={applySavedProject} onEqual={makeClocksEqual} onBuild={() => { setChipOpen(false); void runAsicFlow(); }} onOpenTarget={() => { setChipOpen(false); if (typeof project.descriptor.target?.slot === "string") setWsOpen(true); else setTtOpen(true); }} onClose={() => setChipOpen(false)} />}
      {paletteOpen && <CommandPalette commands={commands} onClose={() => setPaletteOpen(false)} />}
      {ideSettingsOpen && <SettingsDialog preferences={preferences} onSave={updatePreferences} onClose={() => setIdeSettingsOpen(false)} updates={updates} part={ideSettingsOpen === "updates" ? "updates" : undefined} onProjectSettings={project ? () => openProjectSettings() : undefined} />}
      {findOpen && project && <FindInFiles descriptorPath={project.descriptorPath} onOpen={(path, line) => { setFindOpen(false); void openProbeSource(path, line); }} onClose={() => setFindOpen(false)} />}
      {helpMode && <HelpDialog mode={helpMode} health={health} toolchain={toolchain} onClose={() => setHelpMode(null)} />}
      {toAnalog && toAnalog.project === project?.descriptorPath && <SignalToAnalogDialog project={project} signal={toAnalog.signal} beforeAction={saveFirst} onAddLine={addCircuitLine} onClose={() => setToAnalog(null)} />}
      {testWindow && project && <TestDialog descriptor={project.descriptor} descriptorPath={project.descriptorPath} number={testWindow.number} onSave={saveTests} onClose={() => setTestWindow(null)} />}
      {addingFiles && project && <AddFilesDialog descriptor={project.descriptor} descriptorPath={project.descriptorPath} unsaved={dirty && activePath ? activePath : undefined} onSave={() => save()} taken={files.map(file => file.path)} onAdd={addFiles} asItIs onClose={() => setAddingFiles(false)} />}
      {nameDialog && <NameDialog title={nameDialog.title} label={nameDialog.label} initial={nameDialog.initial} confirmLabel={nameDialog.confirmLabel} note={nameDialog.note} option={nameDialog.option} validate={validateRelativePath} onSubmit={nameDialog.submit} onClose={() => setNameDialog(null)} />}
      <footer className="statusbar">
        <span className="status-daemon" title={`Background service ${health ? `${health.version} (${health.revision ?? "unknown"})` : "does not answer"} · this window ${__APP_REVISION__}`}><Chip {...serviceSign(connection, health)} /></span>
        {health?.revision && health.revision !== "unknown" && __APP_REVISION__ !== "unknown" && health.revision !== __APP_REVISION__ && <span className="status-mismatch" title="The window and the background service come from different builds. Close and reopen NanoMuck. If this stays, restart the computer: the background service can keep running after the window closes. If it still stays, run the newest installer; your projects and recorded runs are kept.">⚠ IDE {__APP_REVISION__} ≠ daemon {health.revision}</span>}
        <UpdateStatusChip updates={updates} onOpen={() => execute("ide.settings")} />
        <RuntimeStatusItem busyRuns={runningWork.filter(isRun).length} setup={runtimeSetup} connection={connection} health={health} report={readiness.report} error={readiness.error} opens={project ? "Setup and health" : "Runtime setup"} onOpen={project ? openReadiness : () => void openRuntimeSetup()} onRetry={retry} />
        {project && <button className="status-problems" data-testid="status-problems" title="Problems (Ctrl+Shift+M)" aria-label={overview ? `Problems: ${problemErrors} ${problemErrors === 1 ? "error" : "errors"}, ${problemWarnings} ${problemWarnings === 1 ? "warning" : "warnings"}` : overviewError ? "Problems: not read" : "Problems: still reading"} onClick={() => execute("view.problems")}>{!overview && problemErrors + problemWarnings === 0 ? (overviewError ? "Problems not read" : "Reading problems") : <><CircleX size={14} aria-hidden="true" data-tone="danger" /> {problemErrors} <TriangleAlert size={14} aria-hidden="true" data-tone="warn" /> {problemWarnings}</>}</button>}
        <RunningStatus work={runningWork} root={project?.root ?? null} onRuns={() => execute("view.runs")} onProject={path => void openProjectPath(path)} />
        {designIssues && <button className={`status-design ${designIssues.length ? "issues" : "clean"}`} title={designIssues.length ? designIssues.slice(0, 6).join("\n") : "Every instance resolves; no unconnected inputs"} onClick={() => execute("tools.hierarchy")}>{designIssues.length ? `⚠ Design: ${designIssues.length} issue${designIssues.length === 1 ? "" : "s"}` : "✓ Design connected"}</button>}
        <TabSign />
        <span className="status-spacer" />
        <button className="status-theme" title="Colour theme (click to switch; Settings for all options)" onClick={cycleTheme}>◐ {THEME_LABELS[preferences.theme]}</button>
        <span>UTF-8</span>
      </footer>
      {notice && <Notice key={notice.id} good={notice.good} open={notice.next && { label: notice.next.label, run: () => { setNotice(null); notice.next!.run(); } }} onClose={() => setNotice(null)}>{notice.text}</Notice>}
      {arrival && !notice && <Notice arrival={!arrival.failed} open={{ label: arrival.label, run: () => { setArrival(null); arrival.open(); } }} onClose={() => setArrival(null)}>{arrival.message}</Notice>}
      {!notice && !arrival && <EarlyFinding problems={allProblems} runs={[...liveRuns.values()].filter(item => item.kind === "asic_flow")} onStop={id => void stopRun(liveRuns.get(id)!)} />}
      {!notice && !arrival && <MemoryWarning job={flowJob} onStop={() => void cancelAsicFlow()} />}
      {!notice && !arrival && setupWatch.ended && <SetupEndNotice state={setupWatch.ended} onShown={setupWatch.shown} onOpen={() => { setupWatch.dismiss(); void openRuntimeSetup(); }} onClose={setupWatch.dismiss} />}
      {!notice && !arrival && <BusySign sign={busySign} runs={[...liveRuns.values()].filter(item => item.status === "queued" || item.status === "running").length} />}
      {/* Closed before the project opens: the way out of a project would ask about the text in it. */}
      {damaged && <ProjectRepairDialog key={damaged.path} damaged={damaged} onClose={() => setDamaged(null)}
        onOpen={said => { flushSync(() => setDamaged(null)); void openProjectPath(damaged.path).then(() => { if (said && shownProject.current && sameFile(shownProject.current, damaged.path)) tell(said); }); }}
        onForget={recent.some(item => sameFile(item.path, damaged.path)) ? () => { setDamaged(null); setRecent(forgetRecent(damaged.path)); if (rememberedProject() === damaged.path) rememberProject(null); } : undefined} />}
      <AskDialog />
      {trashOpen && project && <TrashList read={readTrash} onRestore={item => bringBack(item.trashed)} onClose={() => setTrashOpen(false)} />}
      {trashAsked && trashAsked.project === project?.descriptorPath && <TrashDialog path={trashAsked.path} onClose={() => setTrashAsked(null)} uses={trashAsked.uses} onConfirm={settings => { setTrashAsked(null); moveToTrash(trashAsked.path, settings); }} />}
      <ProjectTrustDialog />
      <StartQuestionDialog project={project?.descriptorPath ?? null} onFix={(point, fix) => latest.current.fixProblem({ source: "design", severity: "warning", ...point }, fix)} />
      <TokenNotice />
      <DocsReader />
      {resizing && <div className={`resize-shield ${resizing}`} />}
    </div>
  );
}
