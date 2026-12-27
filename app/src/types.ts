export type ConnectionState = "connecting" | "connected" | "reconnecting" | "offline";
export type { ProjectTemplate } from "./templates";

export interface AnalogAnalysis {
  type: "transient" | "dc" | "ac";
  step?: string;
  start?: string;
  stop: string;
  source?: string;
  points?: number;
  signals: string[];
  /** Of the circuit, in °C. Without it that of the circuit file counts, or 27. */
  temperature?: number;
}

export interface RuntimeStatus {
  type: "linux" | "wsl" | "unsupported";
  /** unknown: Windows has not answered yet. It never means "not installed". */
  status: "available" | "not_configured" | "unsupported" | "unknown";
  detail: string;
}

export type RuntimeSetupPhase =
  | "not_started" | "starting" | "installing_wsl" | "reboot_required"
  | "installing_distribution" | "installing_toolchain" | "verifying" | "ready" | "failed";

export interface RuntimeSetupState {
  platform: string;
  supported: boolean;
  wslInstalled: boolean;
  distributionInstalled: boolean;
  distributionName: string;
  installLocation: string | null;
  status: RuntimeSetupPhase;
  progress: number;
  detail: string;
  commands: string[][];
  logs: string[];
  error: string | null;
  updatedAt: string;
  /** Windows has started again since setup asked for a restart (also in a later record, until WSL works). */
  windowsRestarted?: boolean;
  /** What the log says about a step that failed with nothing but an exit code. */
  cause?: string | null;
  startedAt?: string | null;
}

export interface RuntimeSetupRequest {
  installLocation: string;
  distribution: string;
  distributionName: string;
  installToolchain: boolean;
  installSky130: boolean;
}

export type ToolState = "ready" | "off" | "missing" | "other_version" | "no_answer";

export interface ToolProbe {
  id: string;
  name: string;
  domain: "digital" | "mixed_signal" | "analog" | "verification";
  available: boolean;
  version: string | null;
  detail: string;
  state?: ToolState | null;
}

export interface RuntimeCheck { id: string; label: string; ok: boolean; detail: string }
export interface ToolchainStatus {
  ready: boolean;
  runtime: RuntimeStatus;
  tools: ToolProbe[];
  checks?: RuntimeCheck[];
}

export interface ToolLaunch {
  id: string;
  tool: string;
  status: "starting" | "running" | "exited" | "failed" | "cancelled";
  command: string[];
  projectRoot: string;
  path: string | null;
  pdk?: string | null;
  logs: string[];
  error: string | null;
  viewerUrl?: string | null;
  selectedNets?: string[];
}

export interface Health {
  status: "ok" | "degraded";
  daemon: string;
  version: string;
  revision?: string;
  apiVersion: number;
  uptimeSeconds: number;
  runtime: RuntimeStatus;
}

/** A further test of a project. What it does not say it has from the first one, `simulation` itself. */
export interface ProjectTest { name: string; top: string; files?: string[]; engine?: "verilator" | "icarus"; /** What the test is given when it runs, such as +LEN=20. */ plusargs?: string[]; /** Its random number: the same in every run, or a new one for each. */ seed?: number | "new" }

export interface ProjectInfo {
  root: string;
  descriptorPath: string;
  descriptor: {
    schemaVersion: number;
    name: string;
    description?: string;
    microfabrication?: { profile: string; device?: string; coupon?: string };
    design?: { top: string; sources: string[]; testbenches: string[]; includeDirs?: string[]; dependencies?: string[]; defines?: Record<string, string>; /** Other values for the parameters of the top module; the source has the usual ones. */ parameters?: Record<string, number> };
    simulation?: { engine: string; top: string; trace: boolean; traceDepth?: number; /** Only in a project with several tests: the name of this one, and the test files that are its own. */ name?: string; files?: string[]; plusargs?: string[]; seed?: number | "new"; moreTests?: ProjectTest[] };
    digitalVerification?: {
      formal?: { sources: string[]; top: string; depth: number; mode?: "bounded" | "induction"; multiclock?: boolean };
      equivalence?: { referenceSources: string[]; referenceTop: string; candidateSources?: string[]; candidateTop?: string; cellModels?: string[] };
      cdc?: { inputDomains?: Record<string, string> };
      constraints?: { uncertaintyNs?: { setup?: number; hold?: number }; ioDelays?: Record<string, { minNs: number; maxNs: number }> };
    };
    asic?: {
      flow: string;
      pdk: string;
      scl: string;
      dieArea?: [number, number, number, number];
      clock: { port: string; periodNs: number };
      sdc?: string;
      resources?: { threads?: number; staWorkers?: number; klayoutWorkers?: number };
      tuning?: { FP_CORE_UTIL?: number; PL_TARGET_DENSITY_PCT?: number; SYNTH_STRATEGY?: string };
      macros?: Record<string, { block: string; location: [number, number]; orientation?: "N" | "S" | "FN" | "FS" }>;
    };
    blocks?: Record<string, { sources: string[]; clock: { port: string; periodNs: number }; dieArea: [number, number, number, number] }>;
    target?: { profile: string; [key: string]: unknown };
    waivers?: Waiver[];
    analog?: {
        engine: "ngspice";
        schematic?: string;
        netlist?: string;
        pdk?: PdkNode;
        corner?: AnalogCorner;
        checks?: WaveformCheck[];
      analysis: AnalogAnalysis;
    };
    characterization?: { datasheet: string; source?: "schematic" | "layout" | "pex" | "rcx"; parameter?: string };
    monteCarlo?: { samples: number; seed: number; variation?: "tolerance" | "mismatch" | "process" | "combined"; measurements: { name: string; signal: string; statistic?: string; minimum?: number; maximum?: number }[] };
    signoff?: { target?: string };
    layout?: {
      engine: "magic";
      source: string;
      cell: string;
      pdk: PdkNode;
      reference: { library?: string; spice?: string; cell: string };
      postLayout?: {
        bench: string;
        corner: AnalogCorner;
        checks?: WaveformCheck[];
        rcThresholdMilliohms?: number;
        analysis: { step: string; stop: string; signals: string[] };
      };
    };
  };
}

export interface ToolStatus {
  name: string;
  available: boolean;
  version: string | null;
  detail: string;
  state?: ToolState | null;
  asked?: string | null;
}

export interface FlowAdapterStatus {
  id: string;
  name: string;
  available: boolean;
  toolAvailable: boolean;
  pdkAvailable: boolean;
  state?: ToolState | null;
  version: string | null;
  detail: string;
  pdk: string;
  scl: string;
  pdkRoot: string;
}

export type JobStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";

export interface JobArtifact {
  name: string;
  path: string;
  mediaType: string;
  /** Known for the waveforms of a simulation. */
  bytes?: number | null;
}

export type StageStatus = "idle" | "queued" | "running" | "success" | "warning" | "failed";

export interface FlowStage {
  id: string;
  label: string;
  status: StageStatus;
  startedAt: string | null;
  completedAt: string | null;
}

export interface FlowMetrics {
  wns: number | null;
  tns: number | null;
  areaUm2: number | null;
  cellCount: number | null;
  utilizationPercent: number | null;
  wirelengthUm: number | null;
  drcCount: number | null;
}

export interface FlowError {
  stage: string;
  tool: string;
  errorCode: string | null;
  message: string;
  category: string;
  confirmed: boolean;
  rawLogReference: string | null;
  file?: string | null;
  line?: number | null;
  hint?: string | null;
  /** A command of the window, or "settings.<section>". */
  action?: string | null;
}

export interface BuildCheck {
  id: string;
  label: string;
  status: "passed" | "failed" | "missing" | "review" | "not_performed";
  required: boolean;
  value: number | null;
  detail: string;
  step: string | null;
}

export interface BuildEvidence {
  accepted: boolean;
  policy: string;
  checks: BuildCheck[];
  scope?: "fabrication" | "learning";
}

export interface Job {
  id: string;
  runName?: string | null;
  kind: "simulation" | "analog_simulation" | "layout_verification" | "post_layout_simulation" | "rc_transient" | "asic_flow" | "characterization" | "monte_carlo" | "conditions" | "tapeout_signoff" | "rtl_lint" | "digital_verification" | "microfabrication";
  projectRoot: string;
  projectName: string;
  status: JobStatus;
  stage: string;
  progress: number;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  commands: string[][];
  toolVersions: Record<string, string>;
  logs: string[];
  artifacts: JobArtifact[];
  stages: FlowStage[];
  metrics: FlowMetrics | null;
  generatedConfig: string | null;
  error: string | null;
  errorDetails: FlowError | null;
  experiment?: { experimentId: string; candidateId: string } | null;
  runOptions?: { /** Of a simulation: which lines it reached is counted. */ measure?: boolean; toStep?: string; block?: string; skipSteps?: string[]; analysis?: string; circuit?: string; corner?: string | null; conditions?: ConditionsChoice } | null;
  buildEvidence?: BuildEvidence | null;
  /** What was open when the run began (daemon start_checks.py): a module in two files, or a part of the design that is not in it. */
  remarks?: { id: string; text: string }[];
  /** What a simulation has written into its folder: it grows while the run goes on. */
  writtenBytes?: number | null;
  /** Hash of the project settings this kind of run read (daemon freshness.py). Missing: recorded before it existed. */
  settingsDigest?: string | null;
  /** The testbench a simulation ran (the digital top module, or the analog netlist). Missing: recorded before it existed. */
  benchId?: string | null;
  /** The test that a simulation ran: its name in a project that names its tests, and the random number and the options that it was given. */
  test?: { name?: string; seed?: number; plusargs?: string[] } | null;
  /** Only on the viewers' stand-in for an earlier run (api `earlierRunJob`), whose `id` is a view id and names no job:
   * the saved run's id, and the folder its record names. */
  runId?: string;
  recordedIn?: string;
}

/** A saved run that came with a copied or moved project folder (daemon earlier_runs.py): its files can be opened, it counts
 * nowhere, and what it says about its outcome is only what the record says. Not a `Job`. */
export interface EarlierRun {
  id: string; runId: string; projectRoot: string; recordedIn: string;
  /** The record names this folder with another spelling (letter case or slashes). */
  sameFolder: boolean;
  kind: Job["kind"]; runName: string; projectName: string;
  createdAt: string | null; startedAt: string | null; completedAt: string | null;
  recordedStatus: "succeeded" | "failed" | "cancelled" | "unknown"; recordedAccepted: boolean;
  error: string | null; benchId: string | null; artifacts: JobArtifact[]; filesNotShown: number;
}
/** The newest earlier runs of a project, and how many more it has. */
export interface EarlierRunList { runs: EarlierRun[]; notShown: number }

export interface LibreLaneVariable {
  name: string;
  type: string;
  description: string;
  default: unknown;
  units: string | null;
  pdk: boolean;
  steps: string[];
  editable: boolean;
  ownedBy: string | null;
}

export interface CellChoices {
  pdk: string | null;
  library: string | null;
  cells: { name: string; short: string; area: number | null; function: string; about: string; inRow: number; weak: boolean }[];
  error: string | null;
  build: { run: string; step: string; corners: string[]; slowest: { name: string; short: string; delayNs: number; count: number }[]; counts: Record<string, number> } | null;
}

export interface LibreLaneCatalogue {
  version: string;
  reportedVersion?: string;
  flows: Record<string, { steps: { id: string; name: string }[]; variables: LibreLaneVariable[] }>;
}

export interface StepFile { name: string; path: string; mediaType: string; bytes: number }

export interface FlowStep {
  index: number;
  directory: string;
  slug: string;
  id: string | null;
  name: string;
  status: "completed" | "running" | "failed" | "cancelled" | "incomplete";
  runtime: string | null;
  commands: string | null;
  files: StepFile[];
  truncatedFiles: number;
  debug: { cd: string; eject: string; rerun: string };
}

export interface JobSteps {
  jobId: string;
  status: JobStatus;
  runDirectory: string | null;
  /** True while the build runs: steps are read from its scratch directory. */
  live?: boolean;
  scratchAlias: string;
  command: string[] | null;
  steps: FlowStep[];
  flowFiles: StepFile[];
  debugAliasSupported: boolean;
}

export interface DaemonEvent {
  type: string;
  timestamp: string;
  payload: Record<string, unknown>;
}

/** A place of the project settings that names a file (GET /api/v1/projects/file-uses). `required`: it cannot be empty. */
export interface FileUse { place: string; why: string; path: string; required: boolean }
/** A module in a Verilog file of the project (GET /api/v1/projects/modules). `test`: it drives itself. `used`: another module of the design has it inside. */
export interface ProjectModule { name: string; file: string; line: number; test: boolean; ports: number; used: boolean }
/** `complete`: there are no more modules than these. `included`: files that another one brings in with `include. */
export interface ProjectModules { complete: boolean; included: string[]; modules: ProjectModule[] }
/** One item of the project trash (GET /api/v1/projects/trash). `when` is null for something that a person put there by hand. */
export interface TrashedItem { trashed: string; original: string; when: string | null; kind: "file" | "directory"; files: number }
export interface TrashedItems { items: TrashedItem[]; more: number }

export interface ProjectFile {
  path: string;
  kind: "file" | "directory";
}

export type ExperimentWorkflow = "asic" | "analog";
export type ExperimentScalar = number | string;
export type CandidateStatus = "pending" | "running" | "succeeded" | "failed" | "cancelled" | "interrupted";
export type ExperimentStatus = "queued" | "running" | "completed" | "completed_with_failures" | "cancelled" | "interrupted";

export interface ExperimentParameterInfo {
  id: string;
  label: string;
  unit: string;
  kind: "number" | "enum" | "spice";
  description: string;
  consumedBy: string;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  pattern?: string;
  options?: string[];
  applicable: boolean;
  note: string | null;
  caution: string | null;
  baseline: ExperimentScalar | null;
}

export interface ExperimentWorkflowInfo {
  id: ExperimentWorkflow | "mixed";
  label: string;
  supported: boolean;
  reason: string;
  parameters: ExperimentParameterInfo[];
  measurementSignals: string[];
  analysisType: "transient" | "dc" | "ac" | null;
}

export interface ExperimentCatalogue {
  workflows: ExperimentWorkflowInfo[];
  hardMaxRuns: number;
  defaultMaxRuns: number;
  execution: "sequential";
}

export interface AnalogMeasurementSpec { name: string; signal: string; statistic: "final" | "minimum" | "maximum" | "mean" }

export interface ExperimentRequest {
  descriptorPath: string;
  name: string;
  workflow: ExperimentWorkflow;
  parameters: { id: string; values: ExperimentScalar[] }[];
  includeBaseline: boolean;
  maxRuns: number;
  measurements: AnalogMeasurementSpec[];
}

export interface ExperimentPlanCandidate {
  id: string;
  label: string;
  isBaseline: boolean;
  settings: Record<string, ExperimentScalar | null>;
  descriptorSha256: string;
  changes: { parameter: string; label: string; unit: string; baseline: ExperimentScalar | null; value: ExperimentScalar }[];
}

export interface ExperimentPlan {
  candidates: ExperimentPlanCandidate[];
  runCount: number;
  maxRuns: number;
  errors: string[];
  warnings: string[];
  inputs: string[];
}

export interface ExperimentMeasurement { id: string; label: string; unit: string; value: number | null; origin: string; note: string | null }

export interface ExperimentEvidence {
  processCompleted: "yes" | "no" | "unknown";
  processDetail: string;
  artifactsGenerated: string[];
  timing: "met" | "violated" | "unavailable" | "not_applicable";
  timingDetail: string;
  verification: "clean_reported" | "violations_reported" | "unavailable" | "not_applicable";
  verificationDetail: string;
}

export interface ExperimentCandidate {
  id: string;
  label: string;
  isBaseline: boolean;
  settings: Record<string, ExperimentScalar | null>;
  descriptorSha256: string;
  status: CandidateStatus;
  jobId: string | null;
  attempts: { jobId: string; status: string; createdAt: string; completedAt: string | null; error: string | null }[];
  startedAt: string | null;
  completedAt: string | null;
  error: string | null;
  generatedConfig: string | null;
  configSha256: string | null;
  toolVersions: Record<string, string>;
  inputFingerprint: Record<string, string>;
  measurements: ExperimentMeasurement[];
  evidence: ExperimentEvidence | null;
  artifacts: JobArtifact[];
}

export interface Experiment {
  schemaVersion: 1;
  kind: "wafersmith.experiment";
  id: string;
  name: string;
  workflow: ExperimentWorkflow;
  workflowLabel: string;
  projectRoot: string;
  descriptorPath: string;
  projectName: string;
  createdAt: string;
  updatedAt: string;
  status: ExperimentStatus;
  cancelRequested: boolean;
  maxRuns: number;
  executionPolicy: { mode: string; maxConcurrent: number };
  parameters: { id: string; label: string; unit: string; consumedBy: string; values: ExperimentScalar[]; baseline: ExperimentScalar | null }[];
  baseline: { descriptorSha256: string; settings: Record<string, ExperimentScalar | null>; descriptor: ProjectInfo["descriptor"] };
  inputs: { mode: "snapshot" | "verified-in-place"; directory: string | null; files: Record<string, string>; combinedSha256: string; referenced: { kind: string; name: string; location: string; note: string }[] };
  environment: { toolVersions?: Record<string, string>; pdk?: string; scl?: string; pdkRoot?: string; pdkNodeInfo?: Record<string, unknown> | null; runtime?: RuntimeStatus };
  measurementsConfig: AnalogMeasurementSpec[];
  candidates: ExperimentCandidate[];
  /** waitsFor and since: the experiment waits for this run, which began then. */
  notes: { at: string; message: string; waitsFor?: string | null; since?: string | null }[];
  limitations: string[];
  ownedElsewhere: boolean;
}

export interface PromotionPreview {
  experimentId: string;
  candidateId: string;
  candidateLabel: string;
  currentDescriptor: ProjectInfo["descriptor"];
  proposedDescriptor: ProjectInfo["descriptor"];
  changes: { parameter: string; label: string; unit: string; current: ExperimentScalar | null; proposed: ExperimentScalar | null }[];
  baselineDrift: { parameter: string; label: string; unit: string; baseline: ExperimentScalar | null; current: ExperimentScalar | null }[];
  changedSections: string[];
  inputDrift: string[];
  blockers: string[];
  warnings: string[];
}

export type ChipSide = "south" | "east" | "north" | "west";
export type ChipPinKind = "input" | "output" | "inout" | "analog";
export type ChipDriveMode = "push_pull" | "open_drain" | "open_source" | "pull_up_strong_low" | "strong_high_pull_down";
export type ChipSupplyKind = "vccd" | "vssd" | "vddio" | "vssio" | "vdda" | "vssa";

export interface ChipPin {
  name: string;
  kind: ChipPinKind;
  side: ChipSide;
  signal?: string;
  in?: string;
  out?: string;
  oe?: string;
  driveMode?: ChipDriveMode;
  esd?: "esd" | "noesd";
  acknowledgeNoEsd?: boolean;
}

export interface ChipSection {
  top?: string;
  dieArea: [number, number, number, number];
  coreArea?: [number, number, number, number];
  edgeSpacing?: number;
  sealRing?: boolean;
  metalFill?: boolean;
  resetPin?: string;
  resetActiveLow?: boolean;
  coreMargin?: number;
  clockPin?: string;
  pins: ChipPin[];
  supplies: { name: string; kind: ChipSupplyKind; side: ChipSide }[];
  tieInputs?: Record<string, 0 | 1>;
  coreParameters?: Record<string, number | string>;
  ioTiming?: { outputLoadPf?: number; ioDelayPercent?: number; inputDriverCell?: string };
}

export interface ChipPort { direction: "input" | "output" | "inout"; width: number }

export interface ChipReference {
  driveModes: Record<ChipDriveMode, { dm: string; description: string }>;
  supplies: Record<ChipSupplyKind, { master: string; description: string }>;
}

export interface PlannedPad {
  instance: string;
  master: string;
  side: ChipSide;
  kind: string;
  port: string | null;
  esd: string;
  detail: string;
  width: number;
  core: Record<string, string>;
  dm: string | null;
}

export interface ChipPlanResult extends ChipReference {
  valid: boolean;
  error: string | null;
  /** The fault alone, without the size that `error` proposes, and the size that is too small for the pads. Not set for any other fault. */
  fault?: string | null; size?: [number, number] | null;
  /** Where the next build of the chip takes its clock from. */
  clock?: ClockSource | null;
  corePorts?: Record<string, ChipPort>;
  plan?: { top: string; die: number[]; coreArea: number[]; ringDepth: number; sideUsage: Record<ChipSide, { available: number; used: number }>; warnings: string[]; clockPort: string | null; ties: Record<string, number>; pads: PlannedPad[] };
  config?: Record<string, unknown>;
  /** The timing file of the design inside, with the names of the pads (daemon/nanomuckd/chip/timing_names.py). Null: nothing to offer. */
  timingFile?: { from: string; path: string; text: string; left: string[]; outside: boolean; /** The period in it, when it is a plain number. */ periodNs?: number | null } | null;
}

export interface TinyTapeoutInfo {
  title?: string; author?: string; discord?: string; description?: string; language?: string;
  clockHz?: number; pinout?: Record<string, string>;
}

export interface TinyTapeoutTarget {
  profile: string; tiles?: string; test?: string; info?: TinyTapeoutInfo;
}

export interface TinyTapeoutStatus {
  profile: string;
  shuttle: string;
  process?: string;
  deadline?: string | null;
  fab?: string;
  /** The LibreLane version this shuttle builds with. */
  librelane?: string;
  tiles?: string[];
  target: TinyTapeoutTarget | null;
  ready: boolean;
  reason?: string;
  assets?: Record<string, { repository: string; commit: string; license: string }>;
  assetsError?: string;
  infoErrors?: string[];
  flowConfig?: Record<string, unknown>;
  build?: { job?: string; accepted: boolean; fresh?: boolean; reason?: string };
  /** Every round, with what a project needs to become one of its tiles. */
  profiles?: { profile: string; shuttle: string; process: string; deadline: string | null; pdk: string; scl: string; tiles: string[] }[];
}

export interface HierarchyNode {
  instance: string;
  module: string;
  path: string;
  kind: "module" | "interface" | "program" | "checker" | "primitive" | "macro" | "cell" | "missing" | "recursive";
  connections: Record<string, string>;
  params: Record<string, string>;
  generated: boolean;
  instantiatedAt: number | null;
  children: HierarchyNode[];
  file?: string;
  line?: number;
  ports?: { name: string; direction: string; range: string }[];
  placement?: { location: [number, number]; orientation?: string };
  truncated?: boolean;
  /** The conditions of a generate around it, as the code writes them: "if (FAST)", "else of if (FAST)". */
  branch?: string;
}
export interface DesignHierarchy {
  top: string;
  view: "synthesis" | "simulation";
  tree: HierarchyNode | null;
  modules: number;
  instances: number;
  unused: string[];
  /** Modules that use the chosen top, so it is not the top of all: they are left out by mistake and never too many. */
  above?: string[];
  issues: string[];
  warnings: string[];
  /** The same findings as in Problems, with what each one offers. */
  problems?: Partial<Problem>[];
  definitions?: Record<string, { file: string; line: number; ports: { name: string; direction: string; range: string }[] }>;
}

export type WaferSpaceOrientation ="N" | "S" | "E" | "W";
export interface WaferSpaceSram { instance: string; location: [number, number]; orientation?: WaferSpaceOrientation }
/** A hard block of the project's own layout (an analog block, say), placed like an SRAM macro. */
export interface WaferSpaceBlock {
  instance: string; cell: string; gds: string; lef: string; verilog: string; spice?: string;
  location: [number, number]; orientation?: WaferSpaceBlockOrientation; power?: [string, string];
}
export type WaferSpaceBlockOrientation = "N" | "S" | "E" | "W" | "FN" | "FS" | "FE" | "FW";
export interface WaferSpaceTarget {
  profile: string;
  slot?: string;
  domain?: string;
  cob?: boolean;
  sram?: boolean;
  srams?: WaferSpaceSram[];
  blocks?: WaferSpaceBlock[];
  asyncInputs?: string[];
  [key: string]: unknown;
}
export interface WaferSpaceCheck { id: string; label: string; status: string; detail: string }
export interface WaferSpaceBuild {
  state: "none" | "running" | "failed" | "stale" | "accepted" | "ready";
  detail?: string;
  job?: string;
  status?: string;
  /** It was told to stop and has not ended yet. */
  stopping?: boolean;
  error?: string | null;
  accepted?: boolean;
  stale?: string | null;
  createdAt?: string;
  precheck?: WaferSpaceCheck | null;
  checks?: WaferSpaceCheck[];
  timing?: { setup: Record<string, number>; hold: Record<string, number> };
  /** What an accepted build missed in the cases that it only analyses, in words. */
  missed?: string;
  gds?: string;
}
export interface WaferSpaceStatus {
  profile: string;
  title: string;
  deadline: string;
  /** The last day to hand in has passed. */
  closed?: boolean;
  fab: string;
  librelaneVersion: string;
  buildPdk: string;
  precheckPdk: string;
  target: WaferSpaceTarget | null;
  slots: { name: string; dieArea: number[]; coreArea: number[]; pads: { input: number; bidir: number; analog: number } }[];
  domains: { name: string; scl: string; pad: string; sram: string; supply: string }[];
  sram: { macro: string; size: [number, number]; orientations: WaferSpaceOrientation[] };
  /** Width and height (µm) of each own block, from its LEF; null when the LEF gives none. */
  blockSizes?: Record<string, [number, number] | null>;
  assets?: Record<string, { repository: string; tag?: string; commit: string; license: string }>;
  assetsError?: string;
  pads?: string[];
  /** What reads each pad in chip_core. An empty list, only of an input pad: nothing. A pad that is missing: not known, or one for both ways that nothing reads (daemon/nanomuckd/pad_signals.py). */
  padSignals?: Record<string, string[]>;
  padRing?: Record<"south" | "east" | "north" | "west", { cell: string; port: string; role: string }[]>;
  config?: Record<string, unknown>;
  errors: string[];
  build?: WaferSpaceBuild;
  /** The repair for slow wires with what it did in a trial, offered before the first build; null when the project has decided (repair_offer in daemon/nanomuckd/targets/wafer_space.py). */
  repairOffer?: { setting: string; said: string } | null;
}

export interface TinyTapeoutExport {
  path: string; zip: string; build: string; files: Record<string, string>; next: string[];
}

export interface ChipGuideStage {
  number: number;
  title: string;
  status: "done" | "todo" | "blocked" | "not_applicable" | "ready";
  detail: string;
  action: string | null;
  evidence: string | null;
  /** The part of Project settings that the action opens. */
  section?: string | null;
}

export interface ChipGuide {
  stages: ChipGuideStage[];
  next: number | null;
  readyToSubmit: boolean;
  githubVerified?: boolean;
}

export interface ProcessNodeDomain { status: "verified" | "experimental" | "unsupported"; detail: string }

export interface ProcessNode {
  id: string; family: string; title: string; process: string;
  status: "verified" | "experimental" | "learning"; fabricable: boolean; routes: string[];
  license: string; librelanePin: string | null; defaultScl: string | null; scls: string[];
  supplies: string; analogCorners: string[]; notes: string[];
  /** Which transistor is the fast one in the mixed corners: the kits differ. An older service does not say it. */
  fastTransistor?: Partial<Record<"sf" | "fs", "n" | "p">>;
  domains: Record<"digital" | "analog" | "layout" | "mixedSignal" | "chip", ProcessNodeDomain>;
  installation: {
    installed: boolean; pdkRoot: string; sourceCommits: string[]; pinMatches: boolean | null;
    scls: Record<string, boolean>; analogReady: boolean; missing: string[];
    klayoutDrcDeck?: string | null; detail: string;
  };
}

export type AnalogCorner = "tt" | "ss" | "ff" | "sf" | "fs";
/** The processes a factory makes and NanoMuck supports (docs/PDKS.md). */
export type PdkNode = "sky130A" | "gf180mcuD" | "ihp-sg13g2" | "ihp-sg13cmos5l";
/** Of the test in every corner, temperature and supply: what one run tries, and what the circuit offers (daemon adapters/conditions.py). */
export interface ConditionsChoice { corners: string[]; temperatures: number[]; /** The id of a supply; null leaves it as it is. */ supply: string | null; factors: number[] }
export interface ConditionsOffer { corners: { id: string; words: string }[]; temperatures: number[]; factors: number[]; supplies: { id: string; name: string; value: number }[]; /** The one that is proposed. */ supply: string | null; /** So many runs at most. */ most: number }
/** One limit on a curve: a value at a point, or a statistic between two points. */
export interface WaveformCheck {
  name: string; signal: string; analysis?: "transient" | "dc" | "ac";
  at?: string; from?: string; to?: string; statistic?: "mean" | "minimum" | "maximum" | "peakToPeak" | "frequency";
  minimum?: number; maximum?: number;
}

export interface TinyTapeoutRepoChecks {
  ranAt: string; build: string; export: string; tools: string | null; exitCode: number; log: string; note: string;
  checks: Record<"test" | "gl_test" | "docs", { status: "passed" | "failed" | "missing" }>;
}

export interface DrcFinding {
  tool: "KLayout" | "Magic"; rule: string; cell: string; box: [number, number, number, number]; markers: string | null;
  // Chip builds only: what the check of the pad ring found out about this finding.
  layer?: string | null; pads?: string[]; shapes?: string[];
  verdict?: "failed" | "review" | "explained" | null; reason?: string | null;
}

export interface TinyTapeoutGitHub {
  repository: string; commit: string; branch: string; checkedAt: string; compared: number; mismatched: string[];
  workflows: Record<string, { status: string; conclusion: string | null; url: string }>;
}

export type ResultState = "running" | "passed" | "review" | "failed" | "stale" | "not_run";
/** A check without its result: a rule is broken, the time or the steps were not enough, or the tool could not handle the design (daemon/nanomuckd/proof_reason.py). */
export type ProofEnding = "rule_broken" | "not_decided" | "not_checked";
export interface ProjectResult {
  kind: string; label: string; state: ResultState; detail: string;
  job?: string; status?: string; createdAt?: string; completedAt?: string | null;
  staleReason?: string; underlying?: ResultState;
  /** What stopped a failed build, in a few words ("Setup timing"), when the service can name it. */
  failedCheck?: string;
  /** "owner_unavailable" when the run was left over from a service that stopped; else absent. */
  stage?: string;
  /** The final GDS this chip build recorded, if it made one. */
  layout?: string | null;
  /** The drawing of a layout project, when nothing is drawn in it yet. */
  empty?: string;
  /** The trace this simulation recorded, if it got so far. */
  waveform?: string | null;
  /** False when the run ended well but nothing was compared with anything: finished, not passed. */
  checked?: boolean;
  /** The run of this result measured which lines it reached (ide/reachedLines.ts). */
  measured?: boolean;
  counts?: Record<string, number>;
  /** The digital checks that this row stands for, or the tests of a project with several of them (testsOf in ide/testList.ts), each with its own answer. */
  parts?: { mode: string; label: string; state: ResultState; underlying?: ResultState; checked?: boolean; ending?: ProofEnding; detail: string; job?: string; status?: string;
    /** Of a test. `failed` stays true after a correction, until the test has run again. */ failed?: boolean; seconds?: number; waveform?: string | null; createdAt?: string | null; completedAt?: string | null; staleReason?: string;
    /** The random number of its run, and the simulator that had it. */ seed?: number; engine?: "verilator" | "iverilog" | null; /** That run measured which lines it reached. */ measured?: boolean }[];
  /** How a failed digital check ended. Only the first one is a fault of the design. */
  ending?: ProofEnding;
  /** A finished build that is slower than its clock in some cases: the numbers for the choice. */
  slow?: SlowCase | null;
  /** Timing before layout: the slack of the worst case, and of the worst one that a build is judged by. */
  worstNs?: number | null; judgedNs?: number | null; periodNs?: number | null; corner?: string | null; /** The run went on until the wires were there, and these are the times with them. */ routed?: boolean;
  /** What nothing timed there, in one short sentence: registers without a clock, ends without a limit. */
  untimed?: string;
  /** The slowest path in words, and one next step (`next`, empty when none is needed). `build`: this step is the chip build. */
  path?: { text: string; next: string; build: boolean };
  /** The gates hardly fit the size of the chip (`small`), or most of it stays empty. */ size?: { text: string; small: boolean };
  /** How long the check worked ("7 min"), and the case that a build is judged by, when it has one ("typical case"). */ took?: string; judgedCase?: string;
}
/** Where the clock period of the next build is written: a project with a timing file (SDC) has it there. */
export interface ClockSource { periodNs: number | null; source: "settings" | "sdc"; file: string | null; line: number | null; /** How many the file has, when there are several. */ clocks?: number }
export interface SlowCase { corner: string; words: string; slackNs: number; /** So many of the cases are too slow; the others here are about the worst. */ late?: number; cases?: number; periodNs: number | null; needsNs: number | null; needsMHz: number | null; /** How the gates of this build were made. */ strategy: string | null; /** False where a build takes no SYNTH_STRATEGY (wafer.space). */ fasterGates?: boolean; clock: ClockSource | null }
export interface Waiver { check: string; job: string; reason: string; author: string; date: string; label?: string }
export interface Problem {
  id: string;
  source: "design" | "target" | "simulation" | "build" | "results" | "runtime";
  severity: "error" | "warning" | "info";
  message: string;
  file?: string | null; line?: number | null; instance?: string | null;
  job?: string; runName?: string; check?: string; step?: string | null;
  action?: string;
  waivable?: boolean; waiver?: Waiver | null;
  /** What to try next. */
  hint?: string | null;
  /** What the tool itself wrote about it, one entry for each place, when the message is in our own words. */
  said?: string[];
  /** The file of the project that holds what a run asks for and that no list names yet: one press adds it. */
  useFile?: string;
  /** The list for it: a module that the design, only a test or the proof needs, a data file, or a folder with included files. */
  useFor?: "design" | "test" | "proof" | "data" | "headers";
  /** The top module of the settings (`at`, such as simulation.top) is in no file: the modules that fit there, the best one first. */
  useTop?: { at: string; names: string[] };
  /** Width and height in µm that have room for the design: the chip can take this size (daemon/nanomuckd/chip_size.py). */
  useSize?: [number, number];
  /** A module stands in several listed files. `used`: the one that counts now. `also`: the other modules that each file holds. */
  choose?: { module: string; files: string[]; used: string; also: Record<string, string[]> };
  /** The process of the circuit and that of the chip, when they differ. */
  processes?: { analog: string; chip: string };
  /** The clock of the settings is no input of the top module: the inputs that can be it, the best one first. `used`: the build takes this name. */
  clockPort?: { port: string; inputs: string[]; used: boolean };
  /** The timing file was made for another design: the command can write a new one. */
  newTiming?: boolean;
  /** The repairs that were on in this build and did not solve it, by their settings; and how many wires a finding about pins comes to (daemon/nanomuckd/repair_advice.py). */
  tried?: string[]; wires?: number;
  /** Where the limit of inputs stands that put amplifiers into the slowest path: in the settings or in the timing file. */
  inputs?: "setting" | "file";
  /** The next number for the repair margin that no build of this chip had yet (daemon/nanomuckd/repair_advice.py). */
  margin?: number | null;
  /** The settings and the timing file name different clock periods (ide/clockChange.ts). */
  clocks?: boolean;
  /** Earlier-run evidence stays visible but is not a current-design blocker. */
  scope?: "current" | "historical";
  /** What the entry means, whatever its colour is (daemon/nanomuckd/problem_rows.py). The words: ide/resultWords.ts. */
  kind?: "broken" | "undecided" | "tool" | "warning" | "judge" | "note";
  /** Why the run failed, in the words of the run itself. What the simulator says followed from it. */
  cause?: boolean;
  /** The rule of the tool, such as WIDTHTRUNC. */
  code?: string | null;
  /** The runs that found the same; the entry is in the words of the first one. */
  seen?: { job: string; label: string }[];
  /** The way of a loop: a signal, the logic that makes the next one from it, and so on. */
  loop?: { file: string | null; line: number | null; text: string }[];
}
/** Which finding of a saved build to open evidence for: a check id, a failed step's directory, or neither (the first finding). */
export interface EvidenceSelector { check?: string; step?: string }
/** A finding of a finished build that evidence can be opened for (daemon/nanomuckd/run_evidence.py). */
export interface RunFinding { kind: "check" | "step" | "job"; id: string; label: string; stage: string | null; stageLabel: string | null; status: string }
/** Where one finding of a saved build is: the report, the line of it when the tool's output names one, the clock the run used. */
export interface RunEvidence {
  schemaVersion: number; readOnly: true; runId: string; jobStatus: JobStatus;
  /** The run's readable name (the id is the unambiguous one). */
  runName: string | null;
  finding: { kind: RunFinding["kind"]; id: string; label: string; status: string };
  stage: string | null; stageLabel: string | null;
  /** The build check that the finding is about ("setup", "hold"), if it is one. */
  check?: string | null;
  step: { directory: string; id: string | null; name: string; state: string } | null;
  /** Who said `message`: "LibreLane" (its own words), "NanoMuck build check" or "NanoMuck build record". */
  tool: string; message: string; messageNote: string | null; hint: string | null;
  /** `inRun` is the report's place in the run: step folder, corner folder, file. */
  report: { path: string; name: string; inRun: string; step: string | null; bytes: number | null; exists: boolean; mediaType: string; tool: string | null; note: string | null } | null;
  line: { number: number | null; text: string | null; confidence: "exact" | "none"; how: string | null; reason: string | null };
  /** The file of the project that the tool names in its error. */
  source?: { file: string; line: number | null } | null;
  constraint: { kind: "clock"; source: "sdc" | "config"; file: string; line: number | null; text: string; periodNs: number | null } | null;
  /** True for a timing finding: the clock constraint (or that it was not recorded) belongs in the header. */
  constraintRelevant: boolean;
  alsoFailed: { kind: RunFinding["kind"]; id: string; label: string }[];
}
export interface RunFindings {
  /** Absent from a service that predates Open evidence. */
  findings?: RunFinding[];
  jobId: string; status: JobStatus; checks: BuildCheck[];
  /** `alike`: the lines differ in numbers or names; `message` is the first one. */
  events: { severity: "error" | "warning"; message: string; step: string; path: string | null; line: number; occurrences: number; alike?: boolean }[];
  /** Fixed lines of the tools, known by their exact text and tool version; always shown, with what they mean. */
  knownMessages?: { id: string; message: string; explanation: string; step: string; path: string | null; line: number; occurrences: number; alike?: boolean }[];
  snapshots: { step: string; path: string; metrics: Record<string, unknown> }[];
  reports: { name: string; path: string; step: string; bytes: number; markerCount?: number }[];
  markers: { rule: string; cell: string; geometry: string; step: string; path: string }[];
  coverage: { logsScanned: number; limitedFiles: string[]; note: string };
}
export interface ProjectRun {
  runName?: string;
  id: string; kind: string; label: string; status: JobStatus; stage?: string | null; progress?: number;
  error?: string | null; createdAt?: string; startedAt?: string | null; completedAt?: string | null;
  /** A build up to one step (`toStep`): it makes no chip. */
  partial?: boolean; toStep?: string | null; block?: string | null; accepted?: boolean | null;
  /** Accepted, and a limit was missed in a case that is only analysed. */
  missed?: boolean;
  /** Set on a candidate run of a build experiment. */
  experiment?: Job["experiment"];
  /** It was told to stop and has not ended yet. */
  stopping?: boolean;
  /** A tool install or an inference lab run: it shares the verification kind and checks nothing about the design. */
  support?: boolean;
  /** What the report of a finished run says; absent for builds and old services. */
  state?: ResultState; checked?: boolean; short?: string;
  ending?: ProofEnding;
}
export interface ProjectOverview {
  name: string; root: string;
  target: { kind: string; title: string; detail?: string; deadline?: string; action?: string };
  technology: { pdk?: string; scl?: string; clockNs?: number; top?: string; clock?: ClockSource | null };
  results: ProjectResult[];
  /** The line "Timing before layout"; null when this project has no such step. Absent from an older service. */
  timingCheck?: ProjectResult | null;
  problems: Problem[];
  counts: { error: number; warning: number; info: number };
  guide: ChipGuideStage[];
  next: ChipGuideStage | null;
  waivers: Waiver[];
  runs: ProjectRun[];
  /** Runs that came with a copied or moved folder: counted nowhere above. Absent from an older service. */
  earlierRuns?: number;
  /** What the MNT workbench has saved: absent from an older service. */
  mnt?: { process?: { name: string; revision: string; steps: number }; masks?: { name: string; revision: string; devices: number } } | null;
}
