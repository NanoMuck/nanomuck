/**
 * Toolchain bundles and project locks (checklist TC-1 and TC-2): the shapes of
 * daemon/nanomuckd/toolchains (api.py, resolve.py, manifest.py), a defensive reader for its
 * answers, and the plain-language rules the screens share. No React and no network here.
 * docs/TOOLCHAIN_PINNING.md is the model; this file is the one place the window learns it.
 *
 * Rules the whole feature rests on:
 *   - A project is "pinned" only when `nanomuck.lock.json` sits beside it and is readable. A
 *     project without one is "unpinned" and runs on whatever is installed: that is said, not hidden.
 *   - "Matches" means every tool the build uses, the PDK and the runtime layout were compared with
 *     the lock. A tool that prints no revision is checked by version only, and the text says so.
 *   - "Verified" is never claimed for a custom combination, an edited or unknown bundle, or a tool
 *     the project binds itself. A bundle that is only a candidate says so; evidence class S (tests
 *     on a developer machine) is never described as a clean-machine result.
 *   - A value the service did not send is unknown, never assumed: an answer this window does not
 *     recognise becomes the state "unknown" and refuses to claim that a run will start.
 */

export const LOCK_FILE = "nanomuck.lock.json";
/** The same file in a project from the time when the program was called Wafersmith or SiliconBench. It stays in use under its name. */
export const EARLIER_LOCK_FILES = ["wafersmith.lock.json", "siliconbench.lock.json"];

export type Channel = "lts" | "preview" | "custom";
export type BundleStatus = "draft" | "candidate" | "released" | "withdrawn";
export type LockState =
  | "unpinned" | "pinned-matches" | "pinned-mismatch" | "pinned-unavailable" | "invalid" | "unknown";
export type CompareKind = "tool" | "pdk" | "runtime";
export type CompareResult = "match" | "differs" | "missing" | "not-pinned" | "unknown";
export type Severity = "info" | "warning" | "error";
/** Words, not colours: a tone is always shown with its chip text as well. */
export type Tone = "ok" | "info" | "attention" | "blocked";
/** What a run would do: start, be refused, or (when this window cannot tell) unknown. */
export type RunOutcome = "starts" | "refused" | "unknown";
export type ChoiceKind = "pin" | "migrate" | "install" | "custom-run" | "open-runtime-setup" | "restore-lock";
export type EvidenceClass = "S" | "H" | "C" | "I";

export interface BundleView {
  id: string;
  channel: Channel | null;
  title: string;
  status: BundleStatus | null;
  /** False when this app has no manifest of that id (a lock made by another version). */
  known: boolean;
  manifestSha256: string | null;
  lockedManifestSha256: string | null;
  /** The manifest was edited after the project was pinned. */
  manifestChanged: boolean;
  hasEvidence: boolean;
}

export interface Comparison {
  kind: CompareKind;
  id: string;
  result: CompareResult;
  /** "version", "version+revision", "revision" or "value": how much was actually compared. */
  checked: string | null;
  message: string;
  /** What the pin says / what is installed, as one short string each. */
  pinned: string;
  installed: string;
  external: boolean;
}

export interface Problem { code: string; severity: Severity; message: string; subject: string | null }

export interface RecoveryRequest { method: "POST"; path: string; body: Record<string, unknown> }
export interface RecoveryOption {
  id: string;
  kind: ChoiceKind;
  label: string;
  available: boolean;
  /** Why it cannot be used (set when `available` is false). */
  reason: string | null;
  /** What choosing it changes. */
  effect: string | null;
  bundleId: string | null;
  /** What to send to run it; null when it is not something the window sends. */
  request: RecoveryRequest | null;
}

export interface InstalledSummary {
  available: boolean;
  reason: string | null;
  platform: string | null;
  base: string | null;
  generation: number | null;
  cached: boolean;
  detectedAt: string | null;
  /** The known bundle the installed toolchain matches exactly, if any. */
  bundleId: string | null;
}

/** A process node that brings its own LibreLane (IHP SG13CMOS5L): pinned by NanoMuck, outside every bundle. */
export interface OwnToolchain { librelane: string; commit: string; pdk: string; pdkRevision: string }

export interface LockStatus {
  state: LockState;
  descriptorPath: string;
  lockFile: string;
  /** Digest of the lock file as read (send it back as expectedLockSha256 when changing the pin). */
  lockSha256: string | null;
  lockPresent: boolean;
  pinnedAt: string | null;
  createdBy: { app: string | null; daemon: string | null } | null;
  bundle: BundleView | null;
  defaultBundle: BundleView | null;
  comparison: Comparison[];
  problems: Problem[];
  options: RecoveryOption[];
  /** The refusal text a run would get; empty when the state does not refuse. */
  message: string;
  summary: string;
  descriptorChanged: boolean | null;
  scope: { tools: string[]; pdk: string | null };
  ownToolchain: OwnToolchain | null;
  installed: InstalledSummary;
  /** True only in the answer to the request that wrote the lock. */
  written: boolean;
}

export interface ManifestTool {
  id: string;
  version: string | null;
  verified: boolean;
  external: boolean;
  reportedRevision: string | null;
  sourceKind: string | null;
  evidence: string[];
}
export interface ManifestPdk { name: string; version: string; revision: string }
export interface ManifestEvidence {
  id: string; kind: string; evidenceClass: EvidenceClass; description: string;
  path: string | null; url: string | null; sha256: string;
}
export interface ManifestSummary {
  id: string;
  channel: Channel;
  status: BundleStatus;
  title: string;
  createdAt: string;
  manifestSha256: string;
  platforms: string[];
  runtime: { platform: string; base: string; generation: number | null };
  supersedes: string | null;
  tools: ManifestTool[];
  pdks: ManifestPdk[];
  evidence: ManifestEvidence[];
  compatibility: string[];
}
export interface InvalidManifest { file: string; bundleId: string | null; problems: string[] }
export interface InstalledTool {
  id: string; version: string | null; reportedRevision: string | null; via: string; dirty: boolean | null; external: boolean;
}
export interface InstalledToolchain {
  available: boolean;
  reason: string | null;
  platform: string | null;
  base: string | null;
  generation: number | null;
  tools: InstalledTool[];
  pdks: { name: string; commits: string[] }[];
  detectedAt: string | null;
  cached: boolean;
}
export interface MatchReport { bundleId: string; exact: boolean; matched: number; total: number; differences: Comparison[] }
export interface ToolchainsReport {
  manifests: ManifestSummary[];
  invalid: InvalidManifest[];
  installed: InstalledToolchain;
  matches: MatchReport[];
  /** The known bundle the installed toolchain matches exactly (the default for new pins). */
  matchedBundleId: string | null;
}

export interface EnvironmentTool { id: string; installed: string; pinned: string | null; result: CompareResult | "unpinned"; checked: string | null }
export interface RunEnvironment {
  /** unpinned, pinned-matches, custom (a run's own states) or unrecorded / unreadable (no usable record). */
  state: string;
  source: "lock" | "default" | "custom" | null;
  summary: string;
  verified: boolean;
  pinned: boolean | null;
  bundle: BundleView | null;
  tools: EnvironmentTool[];
  pdk: { name: string; installed: string; pinned: string | null; result: CompareResult | "unpinned" } | null;
  runtime: { platform: string | null; base: string | null; generation: number | null };
  lockSha256: string | null;
  custom: { overrides: string; acknowledgedAt: string; differences: string[] } | null;
  ownToolchain: OwnToolchain | null;
  problems: Problem[];
  resolvedAt: string | null;
  /** Where the record is (project-relative) and its digest, as the pipeline record shows them. */
  path: string | null;
  sha256: string | null;
}

// ---------------------------------------------------------------------------- vocabulary

export const CHANNELS: Record<Channel, { label: string; meaning: string }> = {
  lts: { label: "LTS", meaning: "A tested set of tools that the maintainers promoted. Only critical fixes change it." },
  preview: { label: "Preview", meaning: "Newer tools that are still being tested. They may change before they are promoted." },
  custom: { label: "Custom", meaning: "Your own combination of tools. It is recorded, and always labelled unverified." },
};
export const BUNDLE_STATUS: Record<BundleStatus, { label: string; meaning: string }> = {
  draft: { label: "Draft", meaning: "Made by the manifest script and not valid or not reviewed yet. It cannot be pinned." },
  candidate: { label: "Candidate", meaning: "It passed its checks, but no maintainer has promoted it yet." },
  released: { label: "Released", meaning: "A maintainer promoted it." },
  withdrawn: { label: "Withdrawn", meaning: "Do not start new projects on it." },
};
export const EVIDENCE_CLASS: Record<EvidenceClass, { label: string; meaning: string }> = {
  S: { label: "Source tests", meaning: "Tests on a developer machine, from source. Not a clean machine." },
  H: { label: "Hosted CI", meaning: "A hosted CI runner. It carries developer tools, so it is not a clean machine." },
  C: { label: "Clean machine", meaning: "A clean machine or virtual machine on a named image, no developer tools." },
  I: { label: "Independent tester", meaning: "An independent tester on their own machine." },
};
export const RESULT_LABEL: Record<CompareResult, string> = {
  match: "Matches", differs: "Differs", missing: "Missing", "not-pinned": "Not pinned", unknown: "Not checked",
};
const EVIDENCE_RANK: EvidenceClass[] = ["I", "C", "H", "S"];
const TOOL_LABELS: Record<string, string> = {
  librelane: "LibreLane", openroad: "OpenROAD", yosys: "Yosys", klayout: "KLayout", magic: "Magic", netgen: "Netgen",
  verilator: "Verilator", ngspice: "ngspice", xschem: "Xschem", cace: "CACE", iverilog: "Icarus Verilog", gtkwave: "GTKWave",
};
const RUNTIME_LABELS: Record<string, string> = {
  platform: "Runtime platform", base: "Base system", generation: "Runtime layout",
};
const LOCK_PATH = "/api/v1/projects/lock";
const CUSTOM_RUN_PATH = "/api/v1/projects/lock/custom-run";
/** The staged-install routes (TC-4). The window sends these three and no other toolchain route. */
export const INSTALL_PATH = "/api/v1/toolchains/install";
export const ACTIVATE_PATH = "/api/v1/toolchains/activate";
export const RESTORE_PATH = "/api/v1/toolchains/restore";
const OPTION_KINDS: Record<string, ChoiceKind> = {
  pin: "pin", migrate: "migrate", "install-pinned": "install", "setup-runtime": "open-runtime-setup",
  "restore-lock": "restore-lock", "run-custom": "custom-run",
};
const LOCK_STATES: LockState[] = ["unpinned", "pinned-matches", "pinned-mismatch", "pinned-unavailable", "invalid"];

export function toolLabel(id: string): string { return TOOL_LABELS[id] ?? id; }
export function channelLabel(channel: Channel | null): string { return channel ? CHANNELS[channel].label : "Unknown channel"; }
export function statusLabel(status: BundleStatus | null): string { return status ? BUNDLE_STATUS[status].label : "Unknown status"; }

/** "lts-2026.1 (LTS, candidate)": a bundle named with its channel and how far it has been promoted. */
export function bundleLabel(bundle: { id: string; channel: Channel | null; status: BundleStatus | null }): string {
  return `${bundle.id} (${channelLabel(bundle.channel)}, ${statusLabel(bundle.status).toLowerCase()})`;
}

/** A version for a sentence: a bare 40-character commit (OpenROAD prints only that) is shortened. */
export function showVersion(version: string | null | undefined): string {
  if (!version) return "unknown";
  return /^[0-9a-f]{40}$/.test(version) ? version.slice(0, 12) : version;
}

/** The strongest evidence class a bundle links, or null when it links none. */
export function strongestEvidence(manifest: Pick<ManifestSummary, "evidence">): EvidenceClass | null {
  const classes = new Set(manifest.evidence.map(item => item.evidenceClass));
  return EVIDENCE_RANK.find(item => classes.has(item)) ?? null;
}

/** What a bundle's evidence allows anyone to say: never more than its class proves. */
export function evidenceClaim(manifest: Pick<ManifestSummary, "evidence">): string {
  return claimFor(strongestEvidence(manifest));
}

/** The claim for a strongest evidence class (null: none is linked), shared by every screen that states one. */
export function claimFor(strongest: EvidenceClass | null): string {
  if (strongest === null) return "No verification evidence is linked to this bundle, so nothing is claimed about it.";
  const { label, meaning } = EVIDENCE_CLASS[strongest];
  const limit = strongest === "S" || strongest === "H"
    ? " It has not been tested on a clean machine or by an independent tester."
    : strongest === "C" ? " It has not been tested by an independent tester." : "";
  return `Strongest evidence: ${label} (class ${strongest}). ${meaning}${limit}`;
}

// ---------------------------------------------------------------------------- reading answers

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}
function maybeText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}
function flag(value: unknown): boolean { return value === true; }
function maybeFlag(value: unknown): boolean | null { return typeof value === "boolean" ? value : null; }
function whole(value: unknown): number | null { return typeof value === "number" && Number.isFinite(value) ? value : null; }
function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => record(item) !== null) : [];
}
function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}
function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? value as T : null;
}
const CHANNEL_IDS: Channel[] = ["lts", "preview", "custom"];
const STATUS_IDS: BundleStatus[] = ["draft", "candidate", "released", "withdrawn"];
const RESULTS: CompareResult[] = ["match", "differs", "missing", "not-pinned", "unknown"];
const SEVERITIES: Severity[] = ["info", "warning", "error"];
const EVIDENCE_CLASSES: EvidenceClass[] = ["S", "H", "C", "I"];

function readBundle(raw: unknown): BundleView | null {
  const item = record(raw);
  if (item === null || typeof item.id !== "string" || item.id === "") return null;
  return {
    id: item.id, channel: oneOf(item.channel, CHANNEL_IDS), title: text(item.title), status: oneOf(item.status, STATUS_IDS),
    known: flag(item.known), manifestSha256: maybeText(item.manifestSha256), lockedManifestSha256: maybeText(item.lockedManifestSha256),
    manifestChanged: flag(item.manifestChanged), hasEvidence: flag(item.hasEvidence),
  };
}

function readProblems(raw: unknown): Problem[] {
  return records(raw).map(item => ({
    code: text(item.code, "unknown"), severity: oneOf(item.severity, SEVERITIES) ?? "info",
    message: text(item.message), subject: maybeText(item.subject),
  })).filter(item => item.message !== "");
}

/** One side of a comparison as a short string ("3.0.14", "open_pdks 8afc8346a57f", "not installed"). */
function sideText(kind: CompareKind, side: Record<string, unknown> | null, absent: string): string {
  if (side === null) return absent;
  if (kind === "tool") {
    const version = maybeText(side.version);
    if (version === null) return absent;
    const revision = maybeText(side.reportedRevision);
    let result = showVersion(version);
    if (revision !== null && revision !== version) result += ` (revision ${revision.slice(0, 12)})`;
    if (side.dirty === true) result += ", with local changes";
    if (side.external === true) result += ", your own executable";
    return result;
  }
  if (kind === "pdk") {
    if (Array.isArray(side.commits)) {
      const commits = strings(side.commits);
      return commits.length === 0 ? "no open_pdks commit recorded" : commits.map(item => `open_pdks ${item.slice(0, 12)}`).join(", ");
    }
    return maybeText(side.version) ?? maybeText(side.revision)?.slice(0, 12) ?? absent;
  }
  const value = side.value;
  return typeof value === "string" || typeof value === "number" ? String(value) : absent;
}

function readComparison(item: Record<string, unknown>): Comparison | null {
  const kind = oneOf(item.kind, ["tool", "pdk", "runtime"] as const);
  const id = maybeText(item.id);
  if (kind === null || id === null) return null;
  const installed = record(item.installed);
  return {
    kind, id, result: oneOf(item.result, RESULTS) ?? "unknown", checked: maybeText(item.checked),
    message: text(item.message), pinned: sideText(kind, record(item.pinned), "not pinned"),
    installed: sideText(kind, installed, "not installed"), external: installed?.external === true,
  };
}
function readComparisons(raw: unknown): Comparison[] {
  return records(raw).flatMap(item => { const read = readComparison(item); return read ? [read] : []; });
}

/** An option the daemon offers; one this window does not know how to run is dropped, not guessed at. */
function readOption(item: Record<string, unknown>): RecoveryOption | null {
  const id = text(item.id);
  const kind = OPTION_KINDS[id];
  if (kind === undefined) return null;
  const request = record(item.request);
  const body = record(request?.body);
  const path = text(request?.path);
  const bundleId = maybeText(item.bundleId);
  // "Install the pinned bundle" (TC-4) is sent to the install route, for the very bundle the option names
  const installs = kind === "install" && path === INSTALL_PATH && bundleId !== null && body?.bundleId === bundleId;
  const sendable = request !== null && body !== null && request.method === "POST" && (path === LOCK_PATH || path === CUSTOM_RUN_PATH || installs);
  const available = flag(item.available) && (sendable || request === null);
  return {
    id, kind, label: text(item.label, id), available,
    reason: available ? null : maybeText(item.reason) ?? (flag(item.available) ? "This window cannot run that action." : null),
    effect: maybeText(item.effect), bundleId: maybeText(item.bundleId),
    request: sendable && available ? { method: "POST", path, body } : null,
  };
}

function readInstalledSummary(raw: unknown): InstalledSummary {
  const item = record(raw) ?? {};
  return {
    available: flag(item.available), reason: maybeText(item.reason), platform: maybeText(item.platform), base: maybeText(item.base),
    generation: whole(item.generation), cached: flag(item.cached), detectedAt: maybeText(item.detectedAt), bundleId: maybeText(item.bundleId),
  };
}

/** The answer of GET and POST /api/v1/projects/lock; null when it is not an object at all. */
function readOwnToolchain(raw: unknown): OwnToolchain | null {
  const item = record(raw);
  const librelane = maybeText(item?.librelane), commit = maybeText(item?.commit), pdk = maybeText(item?.pdk), pdkRevision = maybeText(item?.pdkRevision);
  return librelane && commit && pdk && pdkRevision ? { librelane, commit, pdk, pdkRevision } : null;
}

export function normalizeLockStatus(raw: unknown): LockStatus | null {
  const item = record(raw);
  if (item === null) return null;
  const lock = record(item.lock);
  const created = record(lock?.createdBy);
  const scope = record(item.scope);
  const state = oneOf(item.state, LOCK_STATES) ?? "unknown";
  return {
    state, descriptorPath: text(item.descriptorPath), lockFile: text(item.lockFile, LOCK_FILE), lockSha256: maybeText(item.lockSha256),
    lockPresent: lock !== null, pinnedAt: maybeText(lock?.pinnedAt),
    createdBy: created ? { app: maybeText(created.app), daemon: maybeText(created.daemon) } : null,
    bundle: readBundle(item.bundle), defaultBundle: readBundle(item.default),
    comparison: readComparisons(item.comparison), problems: readProblems(item.problems),
    options: records(item.options).flatMap(entry => { const read = readOption(entry); return read ? [read] : []; }),
    message: text(item.message), summary: text(item.summary), descriptorChanged: maybeFlag(item.descriptorChanged),
    scope: { tools: strings(scope?.tools), pdk: maybeText(scope?.pdk) }, ownToolchain: readOwnToolchain(item.ownToolchain),
    installed: readInstalledSummary(item.installed), written: flag(item.written),
  };
}

function readManifest(item: Record<string, unknown>): ManifestSummary | null {
  const id = maybeText(item.id);
  const channel = oneOf(item.channel, CHANNEL_IDS);
  const status = oneOf(item.status, STATUS_IDS);
  if (id === null || channel === null || status === null) return null;
  const runtime = record(item.runtime) ?? {};
  return {
    id, channel, status, title: text(item.title, id), createdAt: text(item.createdAt), manifestSha256: text(item.manifestSha256),
    platforms: strings(item.platforms),
    runtime: { platform: text(runtime.platform), base: text(runtime.base), generation: whole(runtime.generation) },
    supersedes: maybeText(item.supersedes),
    tools: records(item.tools).flatMap(tool => {
      const toolId = maybeText(tool.id);
      if (toolId === null) return [];
      const source = record(tool.source);
      return [{
        id: toolId, version: maybeText(tool.version), external: flag(tool.external),
        // verified only when the daemon says so and the tool is not the user's own
        verified: flag(tool.verified) && !flag(tool.external), reportedRevision: maybeText(tool.reportedRevision),
        sourceKind: maybeText(source?.kind), evidence: strings(tool.evidence),
      }];
    }),
    pdks: records(item.pdks).map(pdk => ({ name: text(pdk.name), version: text(pdk.version), revision: text(pdk.revision) })),
    evidence: records(item.evidence).flatMap(entry => {
      const evidenceClass = oneOf(entry.class, EVIDENCE_CLASSES);
      return evidenceClass === null ? [] : [{
        id: text(entry.id), kind: text(entry.kind), evidenceClass, description: text(entry.description),
        path: maybeText(entry.path), url: maybeText(entry.url), sha256: text(entry.sha256),
      }];
    }),
    compatibility: strings(item.compatibility),
  };
}

function readInstalledToolchain(raw: unknown): InstalledToolchain {
  const item = record(raw) ?? {};
  const tools = record(item.tools) ?? {};
  const pdks = record(item.pdks) ?? {};
  return {
    available: flag(item.available), reason: maybeText(item.reason), platform: maybeText(item.platform), base: maybeText(item.base),
    generation: whole(item.generation),
    tools: Object.keys(tools).sort().flatMap(id => {
      const tool = record(tools[id]);
      return tool === null ? [] : [{
        id, version: maybeText(tool.version), reportedRevision: maybeText(tool.reportedRevision), via: text(tool.via, "version-output"),
        dirty: maybeFlag(tool.dirty), external: flag(tool.external),
      }];
    }),
    pdks: Object.keys(pdks).sort().map(name => ({ name, commits: strings(pdks[name]) })),
    detectedAt: maybeText(item.detectedAt), cached: flag(item.cached),
  };
}

/** The answer of GET /api/v1/toolchains. An exact match is claimed only if the service lists a manifest that says so. */
export function normalizeToolchains(raw: unknown): ToolchainsReport | null {
  const item = record(raw);
  if (item === null) return null;
  const manifests = records(item.manifests).flatMap(entry => { const read = readManifest(entry); return read ? [read] : []; });
  const matches: MatchReport[] = records(item.matches).flatMap(entry => {
    const bundleId = maybeText(entry.bundleId);
    return bundleId === null ? [] : [{
      bundleId, exact: flag(entry.exact), matched: whole(entry.matched) ?? 0, total: whole(entry.total) ?? 0,
      differences: readComparisons(entry.differences),
    }];
  });
  const claimed = maybeText(record(item.match)?.bundleId);
  const exact = claimed !== null && matches.some(entry => entry.bundleId === claimed && entry.exact)
    && manifests.some(entry => entry.id === claimed);
  return {
    manifests,
    invalid: records(item.invalid).map(entry => ({
      file: text(entry.file), bundleId: maybeText(entry.bundleId),
      problems: records(entry.problems).map(problem => `${text(problem.path, "/")}: ${text(problem.message)}`),
    })),
    installed: readInstalledToolchain(item.installed), matches, matchedBundleId: exact ? claimed : null,
  };
}

function readSide(value: unknown): { text: string; present: boolean } {
  const side = record(value);
  if (side === null) return { text: "", present: false };
  const version = maybeText(side.version);
  return { text: version === null ? "" : showVersion(version), present: version !== null };
}

function readEnvironmentTools(raw: unknown): EnvironmentTool[] {
  const tools = record(raw) ?? {};
  return Object.keys(tools).flatMap(id => {
    const entry = record(tools[id]);
    if (entry === null) return [];
    const installed = readSide(entry.installed);
    const pinned = record(entry.pinned);
    const result = entry.result === "unpinned" ? "unpinned" : oneOf(entry.result, RESULTS) ?? "unknown";
    return [{
      id, installed: installed.present ? installed.text : "not installed",
      pinned: pinned === null ? null : showVersion(maybeText(pinned.version)), result, checked: maybeText(entry.checked),
    }];
  });
}

/** The environment a run recorded (environment.json, as the pipeline record shows it). */
export function normalizeEnvironment(raw: unknown): RunEnvironment | null {
  const item = record(raw);
  if (item === null) return null;
  const pdk = record(item.pdk);
  const runtime = record(item.runtime) ?? {};
  const lock = record(item.lock);
  const custom = record(item.custom);
  const source = oneOf(item.source, ["lock", "default", "custom"] as const);
  const pdkInstalled = record(pdk?.installed);
  const pdkPinned = record(pdk?.pinned);
  const verified = flag(item.verified);
  const state = text(item.state, "unrecorded");
  return {
    state, source, summary: text(item.summary), verified: verified && state !== "custom" && state !== "unrecorded" && state !== "unreadable",
    pinned: maybeFlag(item.pinned), bundle: readBundle(item.bundle), tools: readEnvironmentTools(item.tools),
    pdk: pdk === null ? null : {
      name: text(pdk.name),
      installed: pdkInstalled === null ? "not installed" : sideText("pdk", pdkInstalled, "not installed"),
      pinned: pdkPinned === null ? null : sideText("pdk", pdkPinned, "not pinned"),
      result: pdk.result === "unpinned" ? "unpinned" : oneOf(pdk.result, RESULTS) ?? "unknown",
    },
    runtime: { platform: maybeText(runtime.platform), base: maybeText(runtime.base), generation: whole(runtime.generation) },
    lockSha256: maybeText(lock?.sha256),
    custom: custom === null ? null : {
      overrides: text(custom.overrides), acknowledgedAt: text(custom.acknowledgedAt), differences: strings(custom.differences),
    },
    ownToolchain: readOwnToolchain(item.ownToolchain),
    problems: readProblems(item.problems), resolvedAt: maybeText(item.resolvedAt), path: maybeText(item.path), sha256: maybeText(item.sha256),
  };
}

// ---------------------------------------------------------------------------- the state of a pin

export interface DifferenceRow {
  id: string;
  kind: CompareKind;
  label: string;
  result: CompareResult;
  pinned: string;
  installed: string;
  message: string;
}
export interface LockDescription {
  tone: Tone;
  /** A few words for a badge. */
  chip: string;
  headline: string;
  detail: string;
  /** What a build or pipeline would do right now (a custom run aside). */
  runs: RunOutcome;
  /** The rows to show under "versions on both sides": what differs, or all rows with `all`. */
  differences: DifferenceRow[];
  /** Cautions that do not block a run: an unpromoted bundle, an edited manifest, a version-only check. */
  notes: string[];
}

export function comparisonLabel(item: Pick<Comparison, "kind" | "id">): string {
  if (item.kind === "tool") return toolLabel(item.id);
  if (item.kind === "pdk") return `PDK ${item.id}`;
  return RUNTIME_LABELS[item.id] ?? item.id;
}

export function differenceRows(status: Pick<LockStatus, "comparison">, all = false): DifferenceRow[] {
  return status.comparison
    .filter(item => all || (item.result !== "match" && item.result !== "unknown"))
    .map(item => ({
      id: item.id, kind: item.kind, label: comparisonLabel(item), result: item.result,
      pinned: item.pinned, installed: item.installed, message: item.message,
    }));
}

function plural(count: number, noun: string): string { return `${count} ${noun}${count === 1 ? "" : "s"}`; }
function list(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** Cautions worth a line under a state that does not block: the daemon's own warnings, plus what a match did not check. */
function cautions(status: LockStatus): string[] {
  const notes: string[] = [];
  for (const problem of status.problems) {
    if (problem.severity === "error" || problem.code === "pin-unknown") continue;
    if (!notes.includes(problem.message)) notes.push(problem.message);
  }
  const versionOnly = status.comparison.filter(item => item.kind === "tool" && item.result === "match" && item.checked === "version");
  if (versionOnly.length > 0) {
    notes.push(`${list(versionOnly.map(item => toolLabel(item.id)))} print${versionOnly.length === 1 ? "s" : ""} no revision, so ${versionOnly.length === 1 ? "it was" : "they were"} checked by version only.`);
  }
  const unknown = status.comparison.filter(item => item.result === "unknown");
  if (unknown.length > 0) notes.push(`Could not be read, so not compared: ${list(unknown.map(comparisonLabel))}.`);
  return notes;
}

/** The state of a project's pin in plain language: what it means for a run, and what to look at. */
export function describeLockState(status: LockStatus): LockDescription {
  const rows = differenceRows(status);
  const pinned = status.bundle;
  const name = pinned ? pinned.id : "its bundle";
  const base = { differences: rows, notes: cautions(status) };
  switch (status.state) {
    case "unpinned": {
      const known = status.defaultBundle;
      if (!status.installed.available) {
        return { ...base, tone: "attention", chip: "Not pinned", runs: "unknown",
          headline: "This project is not pinned to a toolchain.",
          detail: `No Linux runtime is available here, so the installed tools cannot be read. ${status.installed.reason ?? ""}`.trim() };
      }
      if (status.ownToolchain) {
        return { ...base, tone: "info", chip: "Own toolchain", runs: "starts",
          headline: `${status.ownToolchain.pdk} builds with its own LibreLane ${status.ownToolchain.librelane}.`,
          detail: "NanoMuck pins that LibreLane and its PDK by commit, so a bundle pin is not needed. The first build downloads them." };
      }
      return known ? {
        ...base, tone: "info", chip: "Not pinned", runs: "starts",
        headline: "This project is not pinned to a toolchain.",
        detail: `It runs with whatever is installed, which is bundle ${known.id}. Pin it to ${known.id} so that another machine uses the same tools, or leave it unpinned.`,
      } : {
        ...base, tone: "attention", chip: "Not pinned", runs: "starts",
        headline: "This project is not pinned, and the installed toolchain is not a known bundle.",
        detail: "It runs with whatever is installed, and each run records exactly which versions those were. There is no bundle to pin it to yet.",
      };
    }
    case "pinned-matches": {
      // A pin can match and still be less than "verified": the notes (from the service's own
      // warnings) say why, and the tone is only "ok" when nothing of the kind applies.
      const caveat = Boolean(pinned && (!pinned.known || pinned.manifestChanged || pinned.status !== "released"));
      return {
        ...base, tone: pinned?.status === "withdrawn" ? "attention" : caveat ? "info" : "ok", chip: `Pinned: ${name}`, runs: "starts",
        headline: `Pinned to ${pinned ? bundleLabel(pinned) : name}. The installed toolchain matches.`,
        detail: `Compared with the lock: ${list(status.scope.tools.map(toolLabel))}${status.scope.pdk ? `, the PDK ${status.scope.pdk}` : ""} and the runtime layout.`,
      };
    }
    case "pinned-mismatch":
      return {
        ...base, tone: "blocked", chip: "Toolchain differs", runs: "refused",
        headline: `Pinned to ${name}, but the installed toolchain differs.`,
        detail: `A build or pipeline would not start: ${plural(rows.length, "thing")} ${rows.length === 1 ? "differs" : "differ"} from the pin. Nothing was changed.`,
      };
    case "pinned-unavailable": {
      const why = status.installed.available ? `${plural(rows.length, "pinned item")} ${rows.length === 1 ? "is" : "are"} not installed.`
        : `No Linux runtime is available here. ${status.installed.reason ?? ""}`.trim();
      return {
        ...base, tone: "blocked", chip: "Pinned toolchain missing", runs: "refused",
        headline: `Pinned to ${name}, but the pinned toolchain is not available here.`,
        detail: `A build or pipeline would not start. ${why}`,
      };
    }
    case "invalid": {
      const first = status.problems.find(item => item.severity === "error");
      return {
        ...base, tone: "blocked", chip: "Lock unreadable", runs: "refused",
        headline: `${status.lockFile} cannot be used.`,
        detail: `${first ? `${first.message} ` : ""}NanoMuck never edits a lock it cannot read. Restore the file from version control, or replace it on purpose.`,
      };
    }
    default:
      return {
        ...base, tone: "attention", chip: "Not checked", runs: "unknown",
        headline: "This window does not understand the toolchain state the service sent.",
        detail: "Update the app, or check the service. Nothing is assumed about whether a run would start.",
      };
  }
}

// ---------------------------------------------------------------------------- recovery

export interface Confirmation { title: string; body: string; confirmLabel: string }

/** The option to offer first: moving or pinning the project, or setting up the runtime. Never a custom run. */
export function primaryChoice(options: RecoveryOption[]): RecoveryOption | null {
  for (const kind of ["migrate", "pin", "open-runtime-setup"] as const) {
    const found = options.find(item => item.kind === kind && item.available);
    if (found) return found;
  }
  return null;
}

/** Whether to offer the pin: only a project that has no lock, with a bundle to pin it to. */
export function pinOffer(status: LockStatus): RecoveryOption | null {
  return status.state === "unpinned" ? status.options.find(item => item.kind === "pin" && item.available) ?? null : null;
}

/** The text a confirmation shows before a choice that changes something; null for choices that only navigate. */
export function confirmationFor(option: RecoveryOption, status: Pick<LockStatus, "bundle">): Confirmation | null {
  const effect = option.effect ? ` ${option.effect}` : "";
  switch (option.kind) {
    case "pin":
      return { title: `Pin this project to ${option.bundleId ?? "the installed bundle"}?`, confirmLabel: "Pin project",
        body: `${effect.trim()} You can move the pin to another bundle later.`.trim() };
    case "migrate":
      return { title: `Move this project to ${option.bundleId ?? "the installed bundle"}?`, confirmLabel: "Move project",
        body: `${status.bundle ? `It is pinned to ${status.bundle.id} now.` : ""}${effect}`.trim() };
    case "custom-run":
      return { title: "Run once as a custom combination?", confirmLabel: "Run once, unverified",
        body: `${effect.trim()} A custom run cannot be reproduced from a lock, and its record says so.`.trim() };
    case "install":
      // TC-4: only reachable when the service offered the install (the option is available)
      return { title: `Install ${option.bundleId ?? "the pinned bundle"}?`, confirmLabel: "Install bundle",
        body: `${effect.trim()} It becomes the active bundle; projects pinned to another bundle keep their pins.`.trim() };
    default:
      return null;
  }
}

/**
 * What to send for an option: the two lock routes, and the install route for the "install the pinned
 * bundle" option (TC-4), and only for an available option.
 */
export function requestFor(option: RecoveryOption): RecoveryRequest | null {
  const request = option.request;
  if (!option.available || request === null) return null;
  if (request.path === LOCK_PATH || request.path === CUSTOM_RUN_PATH) return request;
  return option.kind === "install" && request.path === INSTALL_PATH ? request : null;
}

/** True for the message a refused run (HTTP 409) carries; fetch the lock state to show the options. */
export function isToolchainRefusal(message: string): boolean {
  return [LOCK_FILE, ...EARLIER_LOCK_FILES].some(name => message.includes(name)) && /so the run was not started/.test(message);
}

/** The first line of a refusal, for a toast; the full text lists every version and option. */
export function refusalHeadline(message: string): string {
  return message.split("\n", 1)[0] ?? message;
}

// ---------------------------------------------------------------------------- the installed toolchain

export interface InstalledDescription { tone: Tone; headline: string; detail: string; closest: MatchReport | null }

/** The bundle the installed tools are closest to (most checks equal), for "your toolchain is not a known bundle". */
export function closestBundle(report: Pick<ToolchainsReport, "matches">): MatchReport | null {
  let best: MatchReport | null = null;
  for (const entry of report.matches) {
    if (entry.total === 0) continue;
    if (best === null || entry.matched / entry.total > best.matched / best.total) best = entry;
  }
  return best;
}

export function describeInstalled(report: ToolchainsReport): InstalledDescription {
  const { installed } = report;
  if (!installed.available) {
    return { tone: "attention", closest: null, headline: "The installed tools cannot be read.",
      detail: `${installed.reason ?? "The Linux runtime is not available."} Open Runtime Setup, then check again.`.trim() };
  }
  const matched = report.matchedBundleId === null ? null : report.manifests.find(item => item.id === report.matchedBundleId) ?? null;
  if (matched) {
    return { tone: matched.status === "released" ? "ok" : "info", closest: null,
      headline: `The installed toolchain is bundle ${bundleLabel(matched)}.`,
      detail: `Every tool, the PDK and the runtime layout equal that bundle's manifest. ${evidenceClaim(matched)}` };
  }
  const closest = closestBundle(report);
  const differences = closest ? closest.differences.map(item => item.message).slice(0, 4) : [];
  return {
    tone: "attention", closest,
    headline: "The installed toolchain is not a known bundle.",
    detail: closest
      ? `Closest is ${closest.bundleId} (${closest.matched} of ${closest.total} checks equal). ${differences.join(" ")} Unpinned projects still run, and each run records the versions it used.`.trim()
      : "No bundle manifest is available to compare with. Unpinned projects still run, and each run records the versions it used.",
  };
}

// ---------------------------------------------------------------------------- what a run recorded

export interface EnvironmentDescription { tone: Tone; chip: string; headline: string; detail: string; verified: boolean }

/** The environment of a finished run in plain language. "Verified" only for a pin that matched a known bundle. */
export function describeEnvironment(environment: RunEnvironment): EnvironmentDescription {
  const bundle = environment.bundle;
  const name = bundle ? bundle.id : "no bundle";
  switch (environment.state) {
    case "pinned-matches": {
      if (!environment.verified) {
        return { tone: "info", verified: false, chip: `Pinned: ${name} (not verified)`, headline: `Ran on the versions in the project's lock (${name}).`,
          detail: "They matched the lock, but nothing known vouches for the bundle: it is unknown to this app, was edited after the pin, or a tool is the project's own." };
      }
      // verified means "equals a known, unedited bundle that links evidence", not "a maintainer promoted it"
      const promoted = bundle?.status === "released";
      return { tone: promoted ? "ok" : "info", verified: true, chip: `Pinned: ${name}`, headline: `Ran on bundle ${name}, as the project's lock says.`,
        detail: `Every tool and the PDK matched the lock when the run started.${promoted ? "" : ` The bundle is ${statusLabel(bundle?.status ?? null).toLowerCase()}: no maintainer has promoted it.`}` };
    }
    case "unpinned":
      if (environment.ownToolchain) {
        const own = environment.ownToolchain;
        return { tone: "info", verified: false, chip: "Own toolchain", headline: `Ran with the process's own LibreLane ${own.librelane}, not the installed bundle.`,
          detail: `NanoMuck pins it by commit (${showVersion(own.commit)}) together with ${own.pdk} (${showVersion(own.pdkRevision)}).` };
      }
      return bundle
        ? { tone: "info", verified: environment.verified, chip: "Not pinned", headline: `Not pinned: ran with the installed toolchain, which is bundle ${name}.`,
            detail: "The project has no lock, so a different toolchain would have been used without any warning." }
        : { tone: "attention", verified: false, chip: "Not pinned", headline: "Not pinned, and the installed toolchain was not a known bundle.",
            detail: "The versions it used are recorded with the run." };
    case "custom":
      return { tone: "attention", verified: false, chip: "Custom (unverified)",
        headline: "Custom combination: the toolchain differed from the project's lock and the run was started on purpose.",
        detail: environment.custom && environment.custom.differences.length > 0 ? environment.custom.differences.join(" ") : "The lock was not changed." };
    case "unrecorded":
      return { tone: "info", verified: false, chip: "Not recorded", headline: "No toolchain was recorded for this run.",
        detail: "It predates toolchain locks, so which versions it used is unknown. It is not assumed to be the current toolchain." };
    case "unreadable":
      return { tone: "attention", verified: false, chip: "Unreadable", headline: "The recorded toolchain could not be read.", detail: environment.summary };
    default:
      return { tone: "attention", verified: false, chip: "Unknown", headline: "This window does not understand the recorded toolchain.", detail: environment.summary };
  }
}

/** The rows of a run's "tools used" table. */
export function environmentRows(environment: RunEnvironment): { label: string; installed: string; pinned: string | null; result: string }[] {
  const own = environment.ownToolchain;
  if (own && environment.state === "unpinned") {
    // The build uses exactly these or it stops, whatever the runtime has installed.
    return [["LibreLane", `${own.librelane} (${showVersion(own.commit)})`], [`PDK ${own.pdk}`, showVersion(own.pdkRevision)]]
      .map(([label, version]) => ({ label, installed: version, pinned: version, result: "Pinned by NanoMuck" }));
  }
  const rows = environment.tools.map(tool => ({
    label: toolLabel(tool.id), installed: tool.installed, pinned: tool.pinned,
    result: tool.result === "unpinned" ? "Not pinned" : RESULT_LABEL[tool.result],
  }));
  if (environment.pdk) {
    rows.push({
      label: `PDK ${environment.pdk.name}`, installed: environment.pdk.installed, pinned: environment.pdk.pinned,
      result: environment.pdk.result === "unpinned" ? "Not pinned" : RESULT_LABEL[environment.pdk.result],
    });
  }
  return rows;
}

// ---------------------------------------------------------------------------- channels and installs (TC-3, TC-4)
//
// GET /api/v1/toolchains/channels and the answers of install, activate, restore and the custom verdict
// (daemon/nanomuckd/toolchains/staging.py and api.py; docs/TOOLCHAIN_PINNING.md section 13).
//
//   - "Tested" means the manifest links evidence AND its signature is valid. This reader checks both again
//     whatever the service called the bundle, so a bundle is never shown as tested on a bare claim.
//   - An unsigned bundle is never shown as anything but unsigned; installing one is an explicit choice to
//     use an unverified Custom bundle, with its own wording.
//   - A request is sent only to the install, activate or restore route, for the bundle the row names, and
//     only when the service said the action is allowed. A request that names anything else is dropped.
//   - A value the service did not send is unknown, never assumed: an unknown compatibility is "not fully
//     checked", never "compatible".

export type SignatureState = "valid" | "missing" | "invalid" | "untrusted";
export type TrustState =
  | "tested" | "signed" | "unsigned" | "invalid-signature" | "untrusted-signature" | "unverified" | "unknown";
export type CompatibilityState = "compatible" | "unchecked" | "incompatible";
export type CheckState = "ok" | "blocked" | "unknown";
export type InstallState =
  | "queued" | "fetching" | "verifying" | "health" | "activating" | "done" | "failed" | "cancelled" | "interrupted";
export type VerdictKind = "bundle" | "verified-combination" | "custom-combination" | "refused" | "unknown";

const SIGNATURE_STATES: SignatureState[] = ["valid", "missing", "invalid", "untrusted"];
const TRUST_STATES: TrustState[] = ["tested", "signed", "unsigned", "invalid-signature", "untrusted-signature", "unverified", "unknown"];
const COMPATIBILITY_STATES: CompatibilityState[] = ["compatible", "unchecked", "incompatible"];
const CHECK_STATES: CheckState[] = ["ok", "blocked", "unknown"];
const INSTALL_STATES: InstallState[] = ["queued", "fetching", "verifying", "health", "activating", "done", "failed", "cancelled", "interrupted"];
const VERDICT_KINDS: VerdictKind[] = ["bundle", "verified-combination", "custom-combination", "refused"];

export const INSTALL_STATE_LABEL: Record<InstallState, string> = {
  queued: "Waiting to start", fetching: "Downloading", verifying: "Verifying signature and digests",
  health: "Checking compatibility and health", activating: "Activating", done: "Done", failed: "Failed",
  cancelled: "Cancelled", interrupted: "Interrupted",
};
const INSTALL_ACTIVE: InstallState[] = ["queued", "fetching", "verifying", "health", "activating"];

export interface ChannelAction {
  allowed: boolean;
  /** Why it cannot be done (set when `allowed` is false). */
  reason: string | null;
  /** What to send; null unless the action is allowed and is something this window sends. */
  request: RecoveryRequest | null;
}
export interface InstallAction extends ChannelAction {
  /** Refused only because the bundle is unsigned, and installable as an unverified Custom bundle on request. */
  needsOptIn: boolean;
  optIn: (ChannelAction & { channel: Channel }) | null;
}
export interface RestoreAction extends ChannelAction { target: string | null }
export interface CompatibilityCheck { id: string; state: CheckState; message: string }
export interface BundleCompatibility { state: CompatibilityState; checks: CompatibilityCheck[]; notes: string[]; requires: string[] }
export interface BundleSignature { state: SignatureState | "unknown"; code: string; message: string; keyId: string | null }

export interface ChannelBundle {
  id: string;
  title: string;
  /** The channel it is shown under: a bundle installed as an unverified Custom bundle reads "custom". */
  channel: Channel;
  declaredChannel: Channel;
  status: BundleStatus | null;
  createdAt: string;
  manifestSha256: string;
  supersedes: string | null;
  platforms: string[];
  runtime: { platform: string; base: string; generation: number | null };
  tools: { id: string; version: string | null; external: boolean }[];
  pdks: { name: string; version: string }[];
  signature: BundleSignature;
  /** Signed with a trusted key AND linking evidence: checked again here, whatever the service sent. */
  tested: boolean;
  trust: TrustState;
  evidenceClasses: EvidenceClass[];
  installed: boolean;
  active: boolean;
  /** Installed and kept beside the active bundle. */
  retained: boolean;
  previous: boolean;
  lastKnownGood: boolean;
  /** Downloaded and verified, waiting for the moment nothing is running. */
  staged: boolean;
  interrupted: boolean;
  /** The update source serves other content under the id of the installed bundle: refused. */
  conflict: boolean;
  unverified: boolean;
  compatibility: BundleCompatibility;
  install: InstallAction;
  activate: ChannelAction;
}
export interface ChannelGroup { id: Channel; label: string; meaning: string; recommended: string | null; bundles: ChannelBundle[] }
export interface InstalledBundleView {
  bundleId: string;
  active: boolean;
  retained: boolean;
  installedAt: string | null;
  /** "backend": installed through this app. "detected": recognised in place, not installed by this app. */
  source: string;
  previous: boolean;
  lastKnownGood: boolean;
  unverified: boolean;
  channel: Channel | null;
}
export interface InstallProgress { item: string; done: number; total: number | null; fraction: number | null }
export interface InstallArtifact { component: string; name: string; size: number; verified: boolean; checked: string | null }
export interface InstallView {
  id: string;
  bundleId: string;
  state: InstallState;
  outcome: "activated" | "staged" | null;
  channel: Channel | null;
  unverified: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  resumable: boolean;
  interruptedAt: InstallState | null;
  /** The bundle was activated, failed its check and the previous bundle was put back. */
  rolledBack: boolean;
  failedAt: string | null;
  error: { code: string; message: string } | null;
  progress: InstallProgress | null;
  artifacts: InstallArtifact[];
  health: { ok: boolean | null; problems: string[] } | null;
  /** Why a verified bundle was not activated (something was running), when that happened. */
  deferred: { message: string; reasons: string[] } | null;
  previousActive: string | null;
}
export interface TrustedKeyView { id: string; channels: Channel[]; status: string; fingerprint: string; note: string | null }
export interface ChannelsReport {
  groups: ChannelGroup[];
  active: string | null;
  previous: string | null;
  lastKnownGood: string | null;
  /** The bundle a new project is pinned to. Existing pins never follow it. */
  newProjectDefault: string | null;
  restore: RestoreAction;
  installed: InstalledBundleView[];
  install: InstallView | null;
  invalid: InvalidManifest[];
  busy: { blocked: boolean; reasons: string[] };
  /** The pointer is being moved right now. */
  switching: boolean;
  backend: { id: string; multiBundle: boolean; canInstall: boolean; reason: string | null };
  runtime: { available: boolean; reason: string | null; platform: string | null; base: string | null; generation: number | null };
  host: { platform: string | null; daemon: string | null; app: string | null };
  detected: { matchesBundle: string | null; summary: string } | null;
  trust: { source: string; note: string; problems: string[]; keys: TrustedKeyView[] };
  /** Which adapters can run a tool in another version: "own-executable" (a binding, never verified), "apt-version". */
  customAdapters: Record<string, string[]>;
  notes: string[];
}
export interface ToolchainChange { changed: boolean; active: string | null; previous: string | null; lastKnownGood: string | null; reason: string; message: string | null }
export interface ChangeAnswer { action: ToolchainChange; channels: ChannelsReport | null }
export interface InstallJob { id: string; kind: string; runName: string; status: string; stage: string | null; progress: number; error: string | null }
export interface VerdictTool { id: string; version: string; source: "bundle" | "override"; bundleVersion: string; adapters: string[] }
export interface CustomVerdictView {
  verdict: VerdictKind;
  /** True only for a combination a tested bundle lists exactly, or an unchanged tested bundle. */
  verified: boolean;
  label: string;
  base: string | null;
  overrides: Record<string, string>;
  matchedBundle: string | null;
  tools: VerdictTool[];
  reasons: string[];
  refusals: string[];
  evidence: EvidenceClass[];
}
/** The body of a refused change: the sentence to show, a stable code, and the reasons behind a "busy". */
export interface ToolchainRefusalBody { detail: string; code: string | null; reasons: string[] }

function readAction(raw: unknown, path: string, names?: (body: Record<string, unknown>) => boolean): ChannelAction {
  const item = record(raw) ?? {};
  const request = record(item.request);
  const body = record(request?.body);
  const sendable = request !== null && body !== null && request.method === "POST" && request.path === path && (names?.(body) ?? true);
  const allowed = flag(item.allowed) && sendable;
  return {
    allowed,
    reason: allowed ? null : maybeText(item.reason) ?? (flag(item.allowed) ? "This window cannot run that action." : null),
    request: allowed && body !== null ? { method: "POST", path, body } : null,
  };
}

function readInstallAction(raw: unknown, bundleId: string): InstallAction {
  const item = record(raw) ?? {};
  // a plain install must not carry the opt-in, and the opt-in must carry it: neither can pass for the other
  const plain = readAction(item, INSTALL_PATH, body => body.bundleId === bundleId && body.allowUnverified === undefined);
  const needsOptIn = flag(item.needsOptIn);
  const optRaw = needsOptIn ? record(item.optIn) : null;
  const opt = optRaw === null ? null : {
    ...readAction(optRaw, INSTALL_PATH, body => body.bundleId === bundleId && body.allowUnverified === true),
    channel: oneOf(optRaw.channel, CHANNEL_IDS) ?? "custom",
  };
  return { ...plain, needsOptIn, optIn: opt };
}

function readSignature(raw: unknown): BundleSignature {
  const item = record(raw) ?? {};
  return { state: oneOf(item.state, SIGNATURE_STATES) ?? "unknown", code: text(item.code, "unknown"), message: text(item.message), keyId: maybeText(item.keyId) };
}

function readCompatibility(raw: unknown): BundleCompatibility {
  const item = record(raw) ?? {};
  const checks = records(item.checks).flatMap(entry => {
    const id = maybeText(entry.id);
    return id === null ? [] : [{ id, state: oneOf(entry.state, CHECK_STATES) ?? "unknown", message: text(entry.message) }];
  });
  // the verdict is never better than its checks: a blocked check makes it incompatible, an unread one unchecked
  const claimed = oneOf(item.state, COMPATIBILITY_STATES) ?? "unchecked";
  const state: CompatibilityState = claimed === "incompatible" || checks.some(check => check.state === "blocked") ? "incompatible"
    : claimed === "unchecked" || checks.some(check => check.state === "unknown") ? "unchecked" : "compatible";
  return { state, checks, notes: strings(item.notes), requires: strings(item.requires) };
}

function readChannelBundle(item: Record<string, unknown>): ChannelBundle | null {
  const id = maybeText(item.id);
  if (id === null) return null;
  const signature = readSignature(item.signature);
  const evidenceClasses = strings(item.evidenceClasses).flatMap(value => { const read = oneOf(value, EVIDENCE_CLASSES); return read ? [read] : []; });
  const claimed = oneOf(item.trust, TRUST_STATES) ?? "unknown";
  const unverified = flag(item.unverified) || claimed === "unverified";
  // tested needs a valid signature and linked evidence, and an unverified bundle is never tested
  const tested = flag(item.tested) && signature.state === "valid" && evidenceClasses.length > 0 && !unverified;
  const trust: TrustState = unverified ? "unverified" : tested ? "tested"
    : claimed === "tested" ? (signature.state === "valid" ? "signed" : "unknown") : claimed;
  const runtime = record(item.runtime) ?? {};
  const channel = oneOf(item.channel, CHANNEL_IDS) ?? "custom";
  return {
    id, title: text(item.title, id), channel, declaredChannel: oneOf(item.declaredChannel, CHANNEL_IDS) ?? channel,
    status: oneOf(item.status, STATUS_IDS), createdAt: text(item.createdAt), manifestSha256: text(item.manifestSha256),
    supersedes: maybeText(item.supersedes), platforms: strings(item.platforms),
    runtime: { platform: text(runtime.platform), base: text(runtime.base), generation: whole(runtime.generation) },
    tools: records(item.tools).flatMap(tool => { const toolId = maybeText(tool.id); return toolId === null ? [] : [{ id: toolId, version: maybeText(tool.version), external: flag(tool.external) }]; }),
    pdks: records(item.pdks).map(pdk => ({ name: text(pdk.name), version: text(pdk.version) })),
    signature, tested, trust, evidenceClasses, installed: flag(item.installed), active: flag(item.active), retained: flag(item.retained),
    previous: flag(item.previous), lastKnownGood: flag(item.lastKnownGood), staged: flag(item.staged), interrupted: flag(item.interrupted),
    conflict: flag(item.conflict), unverified, compatibility: readCompatibility(item.compatibility),
    install: readInstallAction(item.install, id), activate: readAction(item.activate, ACTIVATE_PATH, body => body.bundleId === id),
  };
}

function readInstallView(raw: unknown): InstallView | null {
  const item = record(raw);
  const state = oneOf(item?.state, INSTALL_STATES);
  const bundleId = maybeText(item?.bundleId);
  if (item === null || state === null || bundleId === null) return null;
  const progress = record(item.progress);
  const error = record(item.error);
  const health = record(item.health);
  const deferred = record(item.deferred);
  const total = whole(progress?.total);
  return {
    id: text(item.id), bundleId, state, outcome: oneOf(item.outcome, ["activated", "staged"] as const), channel: oneOf(item.channel, CHANNEL_IDS),
    unverified: flag(item.unverified), startedAt: maybeText(item.startedAt), finishedAt: maybeText(item.finishedAt),
    resumable: flag(item.resumable), interruptedAt: oneOf(item.interruptedAt, INSTALL_STATES), rolledBack: flag(item.rolledBack),
    failedAt: maybeText(item.failedAt), error: error === null ? null : { code: text(error.code, "unknown"), message: text(error.message) },
    progress: progress === null ? null : { item: text(progress.item), done: whole(progress.done) ?? 0, total, fraction: whole(progress.fraction) },
    artifacts: records(item.artifacts).map(entry => ({
      component: text(entry.component), name: text(entry.name), size: whole(entry.size) ?? 0, verified: flag(entry.verified), checked: maybeText(entry.checked),
    })),
    health: health === null ? null : { ok: maybeFlag(health.ok), problems: strings(health.problems) },
    deferred: deferred === null ? null : { message: text(deferred.message), reasons: strings(deferred.reasons) },
    previousActive: maybeText(item.previousActive),
  };
}

function readRestore(raw: unknown): RestoreAction {
  const item = record(raw) ?? {};
  return { ...readAction(item, RESTORE_PATH, body => Object.keys(body).length === 0), target: maybeText(item.target) };
}

/** The answer of GET /api/v1/toolchains/channels; null when it is not an object with channel groups at all. */
export function normalizeChannels(raw: unknown): ChannelsReport | null {
  const item = record(raw);
  if (item === null || !Array.isArray(item.channels)) return null;
  const groups = records(item.channels).flatMap(group => {
    const id = oneOf(group.id, CHANNEL_IDS);
    if (id === null) return [];
    const bundles = records(group.bundles).flatMap(entry => { const read = readChannelBundle(entry); return read ? [read] : []; });
    const recommended = maybeText(group.recommended);
    return [{
      id, label: text(group.label, CHANNELS[id].label), meaning: text(group.meaning, CHANNELS[id].meaning),
      // only a tested bundle that is not incompatible is ever recommended, whatever was sent
      recommended: recommended !== null && bundles.some(entry => entry.id === recommended && entry.tested && entry.compatibility.state !== "incompatible") ? recommended : null,
      bundles,
    }];
  });
  const backend = record(item.backend) ?? {};
  const runtime = record(item.runtime) ?? {};
  const host = record(item.host) ?? {};
  const busy = record(item.busy) ?? {};
  const detected = record(item.detected);
  const trust = record(item.trust) ?? {};
  const adapters = record(item.customAdapters) ?? {};
  return {
    groups, active: maybeText(item.active), previous: maybeText(item.previous), lastKnownGood: maybeText(item.lastKnownGood),
    newProjectDefault: maybeText(item.newProjectDefault), restore: readRestore(item.restore),
    installed: records(item.installed).flatMap(entry => {
      const bundleId = maybeText(entry.bundleId);
      return bundleId === null ? [] : [{
        bundleId, active: flag(entry.active), retained: flag(entry.retained), installedAt: maybeText(entry.installedAt), source: text(entry.source, "unknown"),
        previous: flag(entry.previous), lastKnownGood: flag(entry.lastKnownGood), unverified: flag(entry.unverified), channel: oneOf(entry.channel, CHANNEL_IDS),
      }];
    }),
    install: readInstallView(item.install),
    invalid: records(item.invalid).map(entry => ({
      file: text(entry.file), bundleId: maybeText(entry.bundleId), problems: records(entry.problems).map(problem => `${text(problem.path, "/")}: ${text(problem.message)}`),
    })),
    busy: { blocked: flag(busy.blocked), reasons: strings(busy.reasons) }, switching: flag(item.switching),
    backend: { id: text(backend.id, "unknown"), multiBundle: flag(backend.multiBundle), canInstall: flag(backend.canInstall), reason: maybeText(backend.reason) },
    runtime: { available: flag(runtime.available), reason: maybeText(runtime.reason), platform: maybeText(runtime.platform), base: maybeText(runtime.base), generation: whole(runtime.generation) },
    host: { platform: maybeText(host.platform), daemon: maybeText(host.daemon), app: maybeText(host.app) },
    detected: detected === null ? null : { matchesBundle: maybeText(detected.matchesBundle), summary: text(detected.summary) },
    trust: {
      source: text(trust.source), note: text(trust.note), problems: strings(trust.problems),
      keys: records(trust.keys).flatMap(key => {
        const keyId = maybeText(key.id);
        return keyId === null ? [] : [{
          id: keyId, channels: strings(key.channels).flatMap(value => { const read = oneOf(value, CHANNEL_IDS); return read ? [read] : []; }),
          status: text(key.status, "unknown"), fingerprint: text(key.fingerprint), note: maybeText(key.note),
        }];
      }),
    },
    customAdapters: Object.fromEntries(Object.keys(adapters).sort().map(tool => [tool, strings(adapters[tool])])),
    notes: strings(item.notes),
  };
}

/** The `action` of an activate or restore answer, and the report that came with it. */
export function normalizeChange(raw: unknown): ChangeAnswer | null {
  const item = record(raw);
  const action = record(item?.action);
  if (item === null || action === null) return null;
  return {
    action: {
      changed: flag(action.changed), active: maybeText(action.active), previous: maybeText(action.previous),
      lastKnownGood: maybeText(action.lastKnownGood), reason: text(action.reason, "unknown"), message: maybeText(action.message),
    },
    channels: normalizeChannels(item.channels),
  };
}

/** The job an install starts (POST /api/v1/toolchains/install answers 202 with it); follow it with the job list or the events. */
export function normalizeInstallJob(raw: unknown): InstallJob | null {
  const item = record(raw);
  const id = maybeText(item?.id);
  if (item === null || id === null || item.kind !== "toolchain_install") return null;
  return {
    id, kind: "toolchain_install", runName: text(item.runName), status: text(item.status, "unknown"), stage: maybeText(item.stage),
    progress: whole(item.progress) ?? 0, error: maybeText(item.error),
  };
}

/** The answer of POST /api/v1/toolchains/custom/verdict. */
export function normalizeVerdict(raw: unknown): CustomVerdictView | null {
  const item = record(raw);
  if (item === null) return null;
  const verdict = oneOf(item.verdict, VERDICT_KINDS) ?? "unknown";
  const overrides = record(item.overrides) ?? {};
  const evidence = strings(item.evidence).flatMap(value => { const read = oneOf(value, EVIDENCE_CLASSES); return read ? [read] : []; });
  return {
    verdict,
    // verified only for the two verdicts that mean it, and only when a tested bundle is named
    verified: flag(item.verified) && (verdict === "verified-combination" || verdict === "bundle") && maybeText(item.matchedBundle) !== null,
    label: text(item.label), base: maybeText(item.base), matchedBundle: maybeText(item.matchedBundle),
    overrides: Object.fromEntries(Object.keys(overrides).sort().flatMap((tool): [string, string][] => {
      const version = overrides[tool];
      return typeof version === "string" ? [[tool, version]] : [];
    })),
    tools: records(item.tools).flatMap(tool => {
      const id = maybeText(tool.id);
      return id === null ? [] : [{
        id, version: text(tool.version), source: tool.source === "override" ? "override" as const : "bundle" as const,
        bundleVersion: text(tool.bundleVersion), adapters: strings(tool.adapters),
      }];
    }),
    reasons: strings(item.reasons), refusals: strings(item.refusals), evidence,
  };
}

/** What a refused change says (HTTP 409, 404 or 501 with `{detail, code, reasons}`); null for any other body. */
export function readRefusal(raw: unknown): ToolchainRefusalBody | null {
  const item = record(raw);
  const detail = maybeText(item?.detail);
  if (item === null || detail === null || typeof item.code !== "string") return null;
  return { detail, code: item.code, reasons: strings(item.reasons) };
}

// ---------------------------------------------------------------------------- saying what it means

export function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  const units = ["KiB", "MiB", "GiB"];
  let value = size / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

export interface TrustDescription { tone: Tone; chip: string; headline: string; detail: string }

/** What a bundle's signature and evidence allow anyone to say. Never more than they prove. */
export function describeTrust(bundle: Pick<ChannelBundle, "trust" | "signature" | "evidenceClasses" | "declaredChannel">): TrustDescription {
  const strongest = EVIDENCE_RANK.find(item => bundle.evidenceClasses.includes(item)) ?? null;
  const channel = CHANNELS[bundle.declaredChannel].label;
  switch (bundle.trust) {
    case "tested":
      return { tone: strongest === "C" || strongest === "I" ? "ok" : "info", chip: `Tested (class ${strongest ?? "?"})`,
        headline: `Signed${bundle.signature.keyId ? ` by key ${bundle.signature.keyId}` : ""}, and its manifest links verification evidence.`,
        detail: claimFor(strongest) };
    case "signed":
      return { tone: "attention", chip: "Signed, no evidence", headline: "Signed, but it links no verification evidence.",
        detail: "The signature shows who published it. Nothing here says it was tested." };
    case "unsigned":
      return { tone: "attention", chip: "Unsigned", headline: "Unsigned: nothing vouches for this bundle.",
        detail: bundle.declaredChannel === "lts"
          ? "An unsigned bundle is never accepted into the LTS channel."
          : `An unsigned ${channel} bundle can only be installed as an unverified Custom bundle, which you must choose.` };
    case "invalid-signature":
      return { tone: "blocked", chip: "Signature invalid", headline: "The signature does not verify.",
        detail: `${bundle.signature.message || "The manifest is not what was signed."} The bundle is refused.`.trim() };
    case "untrusted-signature":
      return { tone: "blocked", chip: "Signer not trusted", headline: "It is signed with a key this app does not trust.",
        detail: `${bundle.signature.message || "The signing key is unknown, revoked, expired or not allowed for this channel."} The bundle is refused.`.trim() };
    case "unverified":
      return { tone: "attention", chip: "Unverified (Custom)", headline: "Installed as a Custom bundle: unverified.",
        detail: "Nothing vouches for it. A run on it is recorded as a custom combination." };
    default:
      return { tone: "attention", chip: "Not checked", headline: "This window does not understand the trust state the service sent.",
        detail: "Nothing is assumed about the bundle." };
  }
}

export interface CompatibilityDescription { tone: Tone; chip: string; headline: string; detail: string }

export function describeCompatibility(compatibility: BundleCompatibility): CompatibilityDescription {
  const blocked = compatibility.checks.filter(check => check.state === "blocked");
  const unread = compatibility.checks.filter(check => check.state === "unknown");
  switch (compatibility.state) {
    case "incompatible":
      return { tone: "blocked", chip: "Incompatible", headline: blocked[0]?.message ?? "This bundle cannot be used here.",
        detail: blocked.length > 1 ? blocked.slice(1).map(check => check.message).join(" ") : "It cannot be installed or activated on this machine." };
    case "unchecked":
      return { tone: "attention", chip: "Not fully checked", headline: "Some compatibility facts were not known, so they were not checked.",
        detail: unread.map(check => check.message).join(" ") };
    default:
      return { tone: "ok", chip: "Compatible", headline: "Compatible with this machine and this app.",
        detail: compatibility.notes.length > 0 ? compatibility.notes.join(" ") : "Every compatibility check passed." };
  }
}

export interface BundleDescription { tone: Tone; chip: string; headline: string; detail: string; tags: string[] }

/** One bundle of the channel list in a few words: where it stands on this machine. */
export function describeChannelBundle(bundle: ChannelBundle): BundleDescription {
  const tags = [
    ...(bundle.active ? ["Active"] : bundle.retained ? ["Installed, kept"] : []), ...(bundle.previous ? ["Previous"] : []),
    ...(bundle.lastKnownGood ? ["Last known good"] : []), ...(bundle.staged ? ["Downloaded, not active"] : []),
    ...(bundle.interrupted ? ["Interrupted"] : []), ...(bundle.conflict ? ["Source changed"] : []),
  ];
  const name = bundleLabel(bundle);
  if (bundle.conflict) {
    return { tone: "blocked", chip: "Source changed", tags, headline: `${name}: the update source now serves other content under this id.`,
      detail: "A bundle id never changes content, so it will not be installed again. The installed copy is unchanged." };
  }
  if (bundle.active) return { tone: "ok", chip: "Active", tags, headline: `${name} is the active bundle.`, detail: describeTrust(bundle).headline };
  if (bundle.installed) return { tone: "info", chip: "Installed", tags, headline: `${name} is installed and kept.`, detail: "Projects pinned to it keep running on it while another bundle is active." };
  if (bundle.staged) return { tone: "info", chip: "Downloaded", tags, headline: `${name} is downloaded and verified, and waiting.`, detail: "Activate it when nothing is running." };
  const trust = describeTrust(bundle);
  return { tone: bundle.compatibility.state === "incompatible" ? "blocked" : trust.tone, chip: trust.chip, tags, headline: `${name} is not installed.`, detail: trust.headline };
}

export interface InstallDescription {
  tone: Tone;
  chip: string;
  headline: string;
  detail: string;
  /** 0 to 1 while a transfer reports progress, else null. */
  fraction: number | null;
  /** Something is being done right now (queued to activating). */
  active: boolean;
  /** Installing the same bundle again picks up where this stopped. */
  resumable: boolean;
}

/** The install in flight, or the last one, in plain language. */
export function describeInstall(view: InstallView): InstallDescription {
  const name = view.bundleId;
  const base = { resumable: view.resumable && view.state === "interrupted" };
  if (INSTALL_ACTIVE.includes(view.state)) {
    const progress = view.state === "fetching" ? view.progress : null;
    const amount = progress === null ? "" : progress.total === null
      ? ` ${progress.item}: ${formatBytes(progress.done)}.` : ` ${progress.item}: ${formatBytes(progress.done)} of ${formatBytes(progress.total)}.`;
    return { ...base, tone: "info", chip: INSTALL_STATE_LABEL[view.state], active: true, fraction: progress?.fraction ?? null,
      headline: `${INSTALL_STATE_LABEL[view.state]}: ${name}.`,
      detail: `${amount} The active bundle is not changed until every check has passed.`.trim() };
  }
  const none = { active: false, fraction: null as number | null };
  switch (view.state) {
    case "done":
      return view.outcome === "staged"
        ? { ...base, ...none, tone: "info", chip: "Downloaded", headline: `${name} is downloaded and verified, and waiting.`,
            detail: view.deferred?.message ?? "Activate it when nothing is running." }
        : { ...base, ...none, tone: "ok", chip: "Installed", headline: `${name} is installed and active.`,
            detail: view.previousActive ? `The previous bundle ${view.previousActive} is kept and can be restored.` : "No earlier bundle was installed." };
    case "failed": {
      const stayed = view.error?.code !== "health-failed-after-switch";
      return { ...base, ...none, tone: "blocked", chip: "Failed", headline: `Installing ${name} failed.`,
        detail: [view.error?.message ?? "", view.rolledBack && view.previousActive ? `The previous bundle ${view.previousActive} was put back and is active.`
          : stayed ? "The active bundle was not changed." : ""].filter(Boolean).join(" ") };
    }
    case "cancelled":
      return { ...base, ...none, tone: "info", chip: "Cancelled", headline: `Installing ${name} was cancelled.`, detail: "Nothing was changed." };
    default: {
      const where = view.interruptedAt ? INSTALL_STATE_LABEL[view.interruptedAt].toLowerCase() : "an unknown step";
      return { ...base, ...none, tone: "attention", chip: "Interrupted", headline: `Installing ${name} was interrupted while ${where}.`,
        detail: `${view.error?.message ?? "The active bundle was not changed."}${view.resumable ? " Files that were already whole are kept." : ""}`.trim() };
    }
  }
}

export interface BackendDescription { tone: Tone; headline: string; detail: string; canChange: boolean }

/** Whether this release can add or switch bundles at all, in words (the real runtime backend only reads). */
export function describeBackend(report: Pick<ChannelsReport, "backend" | "runtime">): BackendDescription {
  if (!report.runtime.available) {
    return { tone: "attention", canChange: false, headline: "The Linux runtime is not available.", detail: report.runtime.reason ?? "Open Runtime Setup, then check again." };
  }
  if (!report.backend.canInstall) {
    return { tone: "info", canChange: false, headline: "This release shows which toolchain is installed. It cannot add or switch bundles.",
      detail: report.backend.reason ?? "" };
  }
  return { tone: "ok", canChange: true, headline: "Bundles can be installed and switched here.", detail: "A change waits until nothing is running." };
}

/** The active bundle and what that means for new and existing projects. */
export function describeActive(report: ChannelsReport): { tone: Tone; headline: string; detail: string } {
  const found = report.groups.flatMap(group => group.bundles).find(bundle => bundle.id === report.active) ?? null;
  if (report.active === null) {
    return { tone: "attention", headline: "No known bundle is active.",
      detail: "The installed toolchain matches no known bundle. Unpinned projects still run, and each run records the versions it used." };
  }
  const lines = [
    report.newProjectDefault ? `New projects pin ${report.newProjectDefault}.` : "",
    "A project keeps its pin until you move it.",
    report.lastKnownGood && report.lastKnownGood !== report.active ? `Last known good: ${report.lastKnownGood}.` : "",
  ].filter(Boolean);
  return { tone: found?.tested ? "info" : "attention", headline: `Active bundle: ${found ? bundleLabel(found) : report.active}.`, detail: lines.join(" ") };
}

// ---------------------------------------------------------------------------- the buttons

export type ChoiceId = "install" | "install-unverified" | "activate" | "restore";
export interface BundleChoice {
  id: ChoiceId;
  label: string;
  enabled: boolean;
  /** Why the button is disabled. */
  reason: string | null;
  request: RecoveryRequest | null;
  confirmation: Confirmation | null;
}

/** Install (or the explicit unverified Custom install) for a bundle that is not installed; null when it already is. */
export function installChoice(bundle: ChannelBundle): BundleChoice | null {
  if (bundle.installed || bundle.staged) return null;
  const trust = describeTrust(bundle);
  const steps = "It is downloaded aside, its signature and every digest are checked, and it is checked for health before it becomes the active bundle. No project's lock is changed.";
  if (!bundle.install.allowed && bundle.install.needsOptIn && bundle.install.optIn !== null) {
    const opt = bundle.install.optIn;
    return { id: "install-unverified", label: "Install as Custom (unverified)", enabled: opt.allowed, reason: opt.reason, request: opt.request,
      confirmation: { title: "Install as an unverified Custom bundle?", confirmLabel: "Install, unverified",
        body: `${trust.headline} It is installed as a Custom bundle and labelled unverified everywhere; a run on it is recorded as a custom combination. ${steps}` } };
  }
  return { id: "install", label: "Install and activate", enabled: bundle.install.allowed, request: bundle.install.request,
    reason: bundle.install.allowed ? null : bundle.install.reason ?? "This bundle cannot be installed.",
    confirmation: bundle.install.allowed ? { title: `Install ${bundle.id}?`, confirmLabel: "Install bundle", body: `${steps} ${trust.detail}`.trim() } : null };
}

/** Make an installed or downloaded bundle the active one; null for the active bundle and for one that is not here. */
export function activateChoice(bundle: ChannelBundle, report: Pick<ChannelsReport, "active">): BundleChoice | null {
  if (bundle.active || (!bundle.installed && !bundle.staged)) return null;
  const kept = report.active ? `Bundle ${report.active} stays installed, and projects pinned to it keep using it.` : "";
  return { id: "activate", label: "Make active", enabled: bundle.activate.allowed, request: bundle.activate.request,
    reason: bundle.activate.allowed ? null : bundle.activate.reason ?? "This bundle cannot be activated.",
    confirmation: bundle.activate.allowed ? { title: `Make ${bundle.id} the active bundle?`, confirmLabel: "Make active",
      body: `${kept} New projects will pin ${bundle.id}. Projects pinned to another bundle keep their pins until you move them. It is checked again before the switch, and nothing is changed while a build is running.`.trim() } : null };
}

/** Put the last known good bundle back. */
export function restoreChoice(report: Pick<ChannelsReport, "restore" | "active">): BundleChoice {
  const target = report.restore.target;
  return { id: "restore", label: target ? `Restore ${target}` : "Restore the previous bundle", enabled: report.restore.allowed, request: report.restore.request,
    reason: report.restore.allowed ? null : report.restore.reason ?? "There is no earlier bundle to restore.",
    confirmation: report.restore.allowed ? { title: `Put back ${target}?`, confirmLabel: "Restore bundle",
      body: `${target} is the last bundle that passed its check before ${report.active ?? "the active bundle"} replaced it. ${report.active ? `Bundle ${report.active} stays installed. ` : ""}Nothing is changed while a build is running.`.trim() } : null };
}

/** What to send for a choice: only the install, activate and restore routes, and only for an enabled choice. */
export function requestForChoice(choice: BundleChoice): RecoveryRequest | null {
  const request = choice.request;
  if (!choice.enabled || request === null) return null;
  return request.path === INSTALL_PATH || request.path === ACTIVATE_PATH || request.path === RESTORE_PATH ? request : null;
}

// ---------------------------------------------------------------------------- custom combinations

export interface VerdictDescription { tone: Tone; chip: string; headline: string; detail: string }

/** A bundle with your own tool versions: "verified combination" only when a tested bundle lists exactly those versions. */
export function describeVerdict(verdict: CustomVerdictView): VerdictDescription {
  switch (verdict.verdict) {
    case "verified-combination":
      return { tone: verdict.verified ? "info" : "attention", chip: "Verified combination",
        headline: `Verified combination: bundle ${verdict.matchedBundle ?? "?"} is tested with exactly these versions.`,
        detail: verdict.evidence.length > 0 ? claimFor(EVIDENCE_RANK.find(item => verdict.evidence.includes(item)) ?? null) : verdict.reasons.join(" ") };
    case "bundle":
      return verdict.verified
        ? { tone: "info", chip: "Bundle", headline: `Bundle ${verdict.base ?? "?"}, no changes.`, detail: verdict.evidence.length > 0 ? claimFor(EVIDENCE_RANK.find(item => verdict.evidence.includes(item)) ?? null) : "" }
        : { tone: "attention", chip: "Bundle, not tested", headline: `Bundle ${verdict.base ?? "?"}, no changes.`, detail: verdict.reasons.join(" ") };
    case "custom-combination":
      return { tone: "attention", chip: "Custom (unverified)", headline: "Custom combination (unverified).",
        detail: verdict.reasons.join(" ") };
    case "refused":
      return { tone: "blocked", chip: "Refused", headline: "These versions cannot be used.", detail: verdict.refusals.join(" ") };
    default:
      return { tone: "attention", chip: "Not checked", headline: "This window does not understand the verdict the service sent.", detail: "Nothing is assumed about the combination." };
  }
}
