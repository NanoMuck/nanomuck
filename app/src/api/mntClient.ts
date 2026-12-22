/**
 * Typed access to the MNT workbench routes (daemon/nanomuckd/mnt/api.py is the contract):
 *   GET  /api/v1/mnt/calculators                      catalogue of every calculator (inputs, outputs, formula, limits, sources, examples)
 *   POST /api/v1/mnt/calculators/{id}                 {values}: outputs labelled "formula"; 400 lists missing inputs
 *   GET  /api/v1/mnt/materials                        materials library, every value with its source
 *   POST /api/v1/mnt/materials/adopt                  {descriptorPath, profileMaterial, libraryMaterial, property, expectedSha256}
 *   GET  /api/v1/mnt/showcase                         the ten showcase projects
 *   GET|POST|PUT /api/v1/mnt/process                  the project's process file (mnt/process.json)
 *   POST /api/v1/mnt/process/simulate                 {descriptorPath | process | template}: cross-section after each step
 *   GET  /api/v1/mnt/masks/library, GET|PUT /api/v1/mnt/masks, POST /api/v1/mnt/masks/preview|export|import
 *   GET|PUT /api/v1/mnt/lab, GET|POST /api/v1/mnt/runs, GET /api/v1/mnt/runs/{id}, PUT /api/v1/mnt/runs/{id}/row,
 *   GET /api/v1/mnt/runs/{id}/print                   printable run card (HTML)
 */
import { HTTP_BASE } from "./client";
import { connectionFailure } from "./endpoints";

export class MntRequestError extends Error {
  readonly status: number | null;
  readonly missing: string[];
  constructor(message: string, status: number | null, missing: string[] = [], options?: ErrorOptions) {
    super(message, options);
    this.name = "MntRequestError";
    this.status = status;
    this.missing = missing;
  }
}

function detailOf(body: unknown, fallback: string): string {
  if (typeof body !== "object" || body === null) return fallback;
  const detail = (body as { detail?: unknown }).detail;
  if (typeof detail === "string" && detail) return detail;
  if (Array.isArray(detail)) return detail.map(item => (typeof item === "object" && item && "msg" in item ? String((item as { msg: unknown }).msg) : "")).filter(Boolean).join("; ") || fallback;
  return fallback;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try { response = await fetch(`${HTTP_BASE}${path}`, init); }
  catch (error) { throw new MntRequestError(connectionFailure(HTTP_BASE, !["GET", "HEAD"].includes((init?.method ?? "GET").toUpperCase())), null, [], { cause: error }); }
  const text = await response.text();
  let body: unknown = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  if (!response.ok) {
    const missing = typeof body === "object" && body && Array.isArray((body as { missing?: unknown }).missing) ? (body as { missing: string[] }).missing : [];
    throw new MntRequestError(detailOf(body, `${response.status} ${response.statusText}`), response.status, missing);
  }
  return body as T;
}

const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const q = (descriptorPath: string) => `descriptorPath=${encodeURIComponent(descriptorPath)}`;

export interface CalcInput { key: string; label: string; unit: string; kind: "number" | "choice" | "table"; minimum: number | null; maximum: number | null; choices: string[]; columns: string[]; columnUnits: string[]; optional: boolean; help: string;
  /** The fewest rows a table may have; 0: an empty table is a value of its own (for example a wafer without films). */
  minRows: number }
export interface CalcOutputSpec { key: string; label: string; unit: string; help?: string }
export interface CalcExample { title: string; inputs: Record<string, unknown>; expected: Record<string, number>; reference: string }
export interface Calculator { id: string; title: string; area: string; milestone: number; summary: string; formula: string; limits: string[]; sources: string[]; inputs: CalcInput[]; outputs: CalcOutputSpec[]; examples: CalcExample[] }
export interface Catalogue { areas: { id: string; title: string }[]; calculators: Calculator[] }
export interface Series { name: string; xLabel: string; xUnit: string; yLabel: string; yUnit: string; points: [number, number | null][] }
export interface CalcAnswer { calculator: string; formula: string; limits: string[]; sources: string[]; outputs: (CalcOutputSpec & { value: number | null; valueLabel: string; note?: string })[]; warnings: string[]; series: Series[]; table: { columns: string[]; rows: unknown[][] } | null; label: string;
  /** How each pasted table was read: the line taken as the heading, the number of rows and the first five of them. */
  tables?: { key: string; label: string; heading: string | null; headingLine: number | null; rows: number; first: number[][] }[] }
export interface ExampleCheck { title: string; passed: boolean; problems: { output: string; expected: number; got: number | null }[]; reference: string }
export interface LibraryProperty { name: string; value: number; unit: string;
  /** For people: the name in words, and the value with a readable unit ("130 GPa"). A service of an earlier build sends neither. */
  label?: string; shown?: string; source: string; sourceText: string; note?: string; adoptable: boolean; status: string }
export interface LibraryMaterial { id: string; name: string; category: string; color: string; properties: LibraryProperty[]; notes?: string }
export interface MaterialsLibrary { note: string; materials: LibraryMaterial[] }
export interface ShowcaseProject { id: string; number: number; title: string; teaches: string; milestone: number; summary: string; calculators: string[]; maskDevices: string[]; evaluations: string[]; hasProcess: boolean;
  /** The same tools with the titles of the calculator and mask screens. */
  calculatorTitles?: { id: string; title: string; area: string }[]; evaluationTitles?: { id: string; title: string; area: string }[]; maskDeviceTitles?: string[] }
export interface ProcessStep { id: string; kind: string; title?: string; [field: string]: unknown }
export interface ProcessDoc { schemaVersion: 1; id: string; name: string; revision: string; substrate: { material: string; thicknessUm: number; orientation?: string }; cut: { lengthUm: number; columns: number }; masks: { id: string; name?: string; intervalsAre: "clear" | "opaque"; intervals: [number, number][] }[]; steps: ProcessStep[] }
export interface ProcessState { configured: boolean; path: string; process?: ProcessDoc; sha256?: string; digest?: string }
export interface Shape { material: string; x0: number; x1: number; z0: number; z1: number; doping?: string }
export interface Snapshot { id: string; kind: string; title: string; side?: string; rule: string;
  /** The note of the step in the process file. */
  note?: string | null;
  /** What was drawn, for example the undercut. Information, not a warning. */
  notes?: string[];
  /** Something is wrong, or outside the range of a formula. */
  warnings: string[]; shapes: Shape[] }
export interface Simulation { steps: Snapshot[]; lengthUm: number; zMinNm: number; zMaxNm: number; digest: string; scope: string; label: string }
export interface MaskDeviceSpec { type: string; title: string; roles: string[]; params: { name: string; label: string; unit: string; default: unknown; minimum: number | null }[];
  /** [left, bottom, right, top] of the device with its default sizes at (0, 0). */
  boundsUm?: [number, number, number, number] }
export interface MaskSet { schemaVersion: 1; id: string; name: string; revision: string; layers: { id: string; name?: string; gdsLayer: number; datatype?: number; polarity?: string; biasUm?: number; scale?: number }[]; devices: { id: string; type: string; x: number; y: number; params: Record<string, unknown>; layers: Record<string, string> }[]; rules: Record<string, unknown>[]; [key: string]: unknown }
export interface MaskState { configured: boolean; maskset: MaskSet; sha256?: string; digest?: string }
export interface MaskCheck { id: string; kind: string; layer: string; other?: string; status: "passed" | "review" | "failed" | "not_run"; count: number; detail?: string; requiredUm?: number;
  /** [left, bottom, right, top] in µm of the first findings. */
  markers?: [number, number, number, number][] }
export interface MaskPreview { layers: { id: string; name: string; gds: [number, number]; polygons: { hull: [number, number][]; holes: [number, number][][] }[]; polygonCount: number; bounds: [number, number, number, number] | null }[]; checks: MaskCheck[]; devices: { id: string; type: string; info: Record<string, unknown>; unmappedRoles: string[] }[]; wafer: { count: number; dies: { x: number; y: number }[]; radiusUm: number; usableRadiusUm: number } | null; tool: string;
  /** Geometry that would get lost: outside the field, removed by the size correction, melted into one shape. */
  warnings?: string[] }
export interface MaskExport { id: string; artifacts: { name: string; path: string }[]; checks: MaskCheck[]; warnings?: string[]; gdsSha256: string; readbackIdentical: boolean }
export interface RunRow { number: number; stepId: string; title: string; kind: string; side: string; equipment?: string | null; planned: Record<string, unknown>; actual: Record<string, unknown>; operator: string | null; date: string | null; status: "pending" | "done" | "skipped" | "deviated"; deviation: string | null; photos: string[]; note?: string | null; labWarnings: string[] }
export interface RunCardState { card: { id: string; title: string; samples: string[]; processRevision: string; processDigest: string; createdAt: string; rows: RunRow[] }; sha256: string; outOfDate: boolean; progress: Record<string, number>;
  /** Words and unit of each planned value, for example thicknessNm: Thickness, nm. */
  plannedLabels?: Record<string, { label: string; unit: string }>;
  /** Words of each status, in the order of the list. The printed card uses the same ones. A service of an earlier build sends none. */
  statusWords?: Record<RunRow["status"], string> }
export interface RunListing { cards: { id: string; title?: string; createdAt?: string; processRevision?: string; outOfDate?: boolean; unreadable?: boolean; progress?: Record<string, number> }[] }

export const mntApi = {
  catalogue: () => call<Catalogue>("/api/v1/mnt/calculators"),
  calculate: (id: string, values: Record<string, unknown>) => call<CalcAnswer>(`/api/v1/mnt/calculators/${encodeURIComponent(id)}`, json("POST", { values })),
  checkExamples: (id: string) => call<{ results: ExampleCheck[] }>(`/api/v1/mnt/calculators/${encodeURIComponent(id)}/examples`),
  materials: () => call<MaterialsLibrary>("/api/v1/mnt/materials"),
  adopt: (descriptorPath: string, profileMaterial: string, libraryMaterial: string, property: string, expectedSha256: string) =>
    call<{ adopted: { name: string; value: number } }>("/api/v1/mnt/materials/adopt", json("POST", { descriptorPath, profileMaterial, libraryMaterial, property, expectedSha256 })),
  showcase: () => call<{ projects: ShowcaseProject[] }>("/api/v1/mnt/showcase"),
  process: (descriptorPath: string) => call<ProcessState>(`/api/v1/mnt/process?${q(descriptorPath)}`),
  createProcess: (descriptorPath: string, template: string | null) => call<ProcessState>("/api/v1/mnt/process", json("POST", { descriptorPath, template })),
  saveProcess: (descriptorPath: string, process: ProcessDoc, expectedSha256: string) => call<ProcessState>("/api/v1/mnt/process", json("PUT", { descriptorPath, process, expectedSha256 })),
  simulate: (body: { descriptorPath?: string; process?: ProcessDoc; template?: string }) => call<Simulation>("/api/v1/mnt/process/simulate", json("POST", body)),
  maskLibrary: () => call<{ devices: MaskDeviceSpec[] }>("/api/v1/mnt/masks/library"),
  masks: (descriptorPath: string) => call<MaskState>(`/api/v1/mnt/masks?${q(descriptorPath)}`),
  saveMasks: (descriptorPath: string, maskset: MaskSet, expectedSha256: string | null) => call<MaskState>("/api/v1/mnt/masks", json("PUT", { descriptorPath, maskset, expectedSha256 })),
  previewMasks: (maskset: MaskSet) => call<MaskPreview>("/api/v1/mnt/masks/preview", json("POST", { maskset })),
  exportMasks: (descriptorPath: string, expectedSha256: string) => call<MaskExport>("/api/v1/mnt/masks/export", json("POST", { descriptorPath, expectedSha256 })),
  runs: (descriptorPath: string) => call<RunListing>(`/api/v1/mnt/runs?${q(descriptorPath)}`),
  createRun: (descriptorPath: string, title: string, samples: string[]) => call<RunCardState>("/api/v1/mnt/runs", json("POST", { descriptorPath, title, samples })),
  run: (descriptorPath: string, id: string) => call<RunCardState>(`/api/v1/mnt/runs/${encodeURIComponent(id)}?${q(descriptorPath)}`),
  updateRow: (descriptorPath: string, id: string, number: number, changes: Partial<Pick<RunRow, "actual" | "operator" | "date" | "status" | "deviation" | "photos">> | Record<string, unknown>, expectedSha256: string) =>
    call<RunCardState>(`/api/v1/mnt/runs/${encodeURIComponent(id)}/row`, json("PUT", { descriptorPath, number, changes, expectedSha256 })),
  printRun: async (descriptorPath: string, id: string): Promise<string> => {
    let response: Response;
    try { response = await fetch(`${HTTP_BASE}/api/v1/mnt/runs/${encodeURIComponent(id)}/print?${q(descriptorPath)}`); }
    catch (error) { throw new MntRequestError(connectionFailure(HTTP_BASE, false), null, [], { cause: error }); }
    if (!response.ok) throw new MntRequestError(`${response.status} ${response.statusText}`, response.status);
    return response.text();
  },
};

export const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
