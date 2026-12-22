// Pure helpers for the spike raster / event-trace viewer (components/SpikeRasterViewer.tsx).
//
// Time is discrete: a *step* is one tick of the design (docs/NEUROMORPHIC.md). A spike file holds one
// "step,neuron" row per output event and an input file one "step,address" row per input event. The viewer
// shows exactly those rows and nothing else: it never smooths, interpolates or invents an event.
//
// Step coordinates: an event of step s is the point s on the axis, and a run of W steps is the domain
// [-0.5, W - 0.5) so the first and last step are not flush with the edges. Nothing here touches the DOM,
// so each rule is unit-tested (spikeRaster.test.ts); drawRaster paints through a small context-like
// interface that a recording fake implements in the tests.

export type EventKind = "spikes" | "inputs";

/** Rows kept from one file; further rows are counted (ParseResult.table.omitted) but not loaded. */
export const MAX_EVENTS = 2_000_000;
/** Highest neuron index or input address the viewer accepts, plus one: a raster has at most this many rows. */
export const MAX_ROWS = 65_536;
/** Largest response a url source may have before the viewer refuses to read it. */
export const MAX_FILE_BYTES = 64 * 1024 * 1024;
/** Malformed rows listed by a failed parse; the scan stops after this many. */
export const MAX_ISSUES = 20;
/** Visible events above which a band is drawn as shaded cells instead of one tick per event. */
export const TICK_BUDGET = 40_000;
export const KEY_ZOOM = 1.5;
/** Arrow keys move the view by this fraction of its width. */
export const KEY_PAN = 0.2;
/** Fewest steps the view may span (fewer when the whole run is shorter). */
export const MIN_SPAN = 6;
/** How near, in CSS pixels, the pointer must be to an event to select it. */
export const HIT_RADIUS = 7;
/** Target width of a shaded cell and of a sparkline bin, in CSS pixels. */
export const CELL_PX = 3;
export const SPARK_PX = 2;
/** Target distance between two labelled gridlines. */
export const TICK_PX = 90;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const clip = (text: string, length = 80) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);

// --- parsing ---------------------------------------------------------------------------------

export interface ParseIssue {
  /** 1-based line number in the file (the header is line 1 unless blank lines precede it). */
  line: number;
  message: string;
  /** The offending line, shortened. */
  text: string;
}

/** Events of one file, ascending by step (rows of one step keep their file order). */
export interface EventTable {
  kind: EventKind;
  count: number;
  steps: Float64Array;
  /** Neuron index (spikes) or input address (inputs) of each event; parallel to `steps`. */
  ids: Uint32Array;
  /** Highest id plus one; 0 when there are no events. */
  idLimit: number;
  firstStep: number | null;
  lastStep: number | null;
  /** False only for a file with no content at all (no header line). */
  hasHeader: boolean;
  /** The rows were not in step order in the file and have been sorted. */
  reordered: boolean;
  /** Data rows after the cap that were counted but not loaded. */
  omitted: number;
}

export type ParseResult =
  | { ok: true; table: EventTable }
  | { ok: false; issues: ParseIssue[]; /** The scan stopped at MAX_ISSUES: the rest of the file was not checked. */ more: boolean };

/** Accepted spellings of the id column, lower case. */
const ID_NAMES: Record<EventKind, readonly string[]> = {
  spikes: ["neuron", "neuron_id"],
  inputs: ["address", "addr", "input"],
};
const ID_COLUMN: Record<EventKind, string> = { spikes: "neuron", inputs: "address" };

/** The header line the bench writes for this kind of file. */
export const headerOf = (kind: EventKind) => `step,${ID_COLUMN[kind]}`;

/** A non-negative whole number in text[from, to) (spaces, tabs and quotes around it ignored); -1 when it is not one, -2 when too large. */
function readUint(text: string, from: number, to: number): number {
  while (from < to) { const c = text.charCodeAt(from); if (c === 32 || c === 9 || c === 34) from++; else break; }
  while (to > from) { const c = text.charCodeAt(to - 1); if (c === 32 || c === 9 || c === 34) to--; else break; }
  if (from >= to) return -1;
  let value = 0;
  for (let i = from; i < to; i++) {
    const c = text.charCodeAt(i);
    if (c < 48 || c > 57) return -1;
    value = value * 10 + (c - 48);
    if (value > Number.MAX_SAFE_INTEGER) return -2;
  }
  return value;
}

function fieldText(text: string, from: number, stop: number, index: number): string {
  return clip((text.slice(from, stop).split(",")[index] ?? "").trim(), 40);
}

/**
 * Read a CSV of events: a header line naming the columns "step" and "neuron" (spikes) or "address" (inputs),
 * then one whole-number pair per row. Tolerant of CRLF, a byte-order mark, blank lines and column order;
 * strict about everything else: a malformed row rejects the file and is reported with its line number
 * (up to MAX_ISSUES of them), never skipped. At most `limit` rows are loaded (default MAX_EVENTS);
 * the rest are counted in `omitted`. A file with no content at all is valid and empty (hasHeader false).
 */
export function parseEventCsv(text: string, kind: EventKind, limit: number = MAX_EVENTS): ParseResult {
  const idName = ID_COLUMN[kind];
  const cap = Math.max(0, Math.min(Math.floor(limit), MAX_EVENTS));
  const issues: ParseIssue[] = [];
  const report = (line: number, message: string, raw: string): boolean => {
    issues.push({ line, message, text: clip(raw) });
    return issues.length >= MAX_ISSUES;
  };
  let capacity = Math.min(cap, 1024);
  let steps = new Float64Array(capacity);
  let ids = new Uint32Array(capacity);
  let count = 0;
  let omitted = 0;
  let idLimit = 0;
  let previous = -1;
  let sorted = true;
  let hasHeader = false;
  let stopped = false;
  let header: { step: number; id: number; fields: number } | null = null;
  const length = text.length;
  let pos = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let lineNo = 0;

  while (pos < length) {
    let end = text.indexOf("\n", pos);
    const next = end === -1 ? length : end + 1;
    if (end === -1) end = length;
    lineNo++;
    let stop = end;
    if (stop > pos && text.charCodeAt(stop - 1) === 13) stop--;
    let from = pos;
    while (from < stop && text.charCodeAt(from) <= 32) from++;
    pos = next;
    if (from === stop) continue; // a blank line

    if (header === null) {
      const raw = text.slice(from, stop);
      const names = raw.split(",").map((name) => name.trim().replace(/^"+|"+$/g, "").trim().toLowerCase());
      const stepIndex = names.indexOf("step");
      let idIndex = -1;
      for (const alias of ID_NAMES[kind]) { idIndex = names.indexOf(alias); if (idIndex >= 0) break; }
      if (stepIndex < 0 || idIndex < 0) {
        const looksLikeData = /^[\d\s,]+$/.test(raw);
        report(lineNo, looksLikeData
          ? `this is data, not a header: the first line must be "${headerOf(kind)}"`
          : `the header must name the columns "step" and "${idName}", as in "${headerOf(kind)}"`, raw);
        return { ok: false, issues, more: false };
      }
      header = { step: stepIndex, id: idIndex, fields: names.length };
      hasHeader = true;
      continue;
    }

    if (count >= cap) { omitted++; continue; }

    let fieldIndex = 0;
    let cursor = from;
    let stepValue = -1;
    let idValue = -1;
    for (;;) {
      let to = cursor;
      while (to < stop && text.charCodeAt(to) !== 44) to++;
      if (fieldIndex === header.step) stepValue = readUint(text, cursor, to);
      else if (fieldIndex === header.id) idValue = readUint(text, cursor, to);
      fieldIndex++;
      if (to >= stop) break;
      cursor = to + 1;
    }
    let problem: string | null = null;
    if (fieldIndex !== header.fields) problem = `expected ${header.fields} comma-separated values like the header, found ${fieldIndex}`;
    else if (stepValue === -1) problem = `step "${fieldText(text, from, stop, header.step)}" is not a whole number (0, 1, 2, ...)`;
    else if (stepValue === -2) problem = `step "${fieldText(text, from, stop, header.step)}" is too large`;
    else if (idValue === -1) problem = `${idName} "${fieldText(text, from, stop, header.id)}" is not a whole number (0, 1, 2, ...)`;
    else if (idValue === -2 || idValue >= MAX_ROWS) problem = `${idName} "${fieldText(text, from, stop, header.id)}" is above the highest index the viewer draws (${MAX_ROWS - 1})`;
    if (problem !== null) {
      if (report(lineNo, problem, text.slice(from, stop))) { stopped = true; break; }
      continue;
    }

    if (count === capacity) {
      capacity = Math.min(cap, Math.max(16, capacity * 2));
      const grownSteps = new Float64Array(capacity);
      const grownIds = new Uint32Array(capacity);
      grownSteps.set(steps);
      grownIds.set(ids);
      steps = grownSteps;
      ids = grownIds;
    }
    steps[count] = stepValue;
    ids[count] = idValue;
    count++;
    if (stepValue < previous) sorted = false;
    previous = stepValue;
    if (idValue >= idLimit) idLimit = idValue + 1;
  }
  if (issues.length > 0) return { ok: false, issues, more: stopped && pos < length };

  let finalSteps = steps.slice(0, count);
  let finalIds = ids.slice(0, count);
  if (!sorted) {
    const order = new Uint32Array(count);
    for (let i = 0; i < count; i++) order[i] = i;
    order.sort((a, b) => finalSteps[a] - finalSteps[b] || a - b);
    const sortedSteps = new Float64Array(count);
    const sortedIds = new Uint32Array(count);
    for (let i = 0; i < count; i++) { sortedSteps[i] = finalSteps[order[i]]; sortedIds[i] = finalIds[order[i]]; }
    finalSteps = sortedSteps;
    finalIds = sortedIds;
  }
  return {
    ok: true,
    table: {
      kind, count, steps: finalSteps, ids: finalIds, idLimit,
      firstStep: count ? finalSteps[0] : null, lastStep: count ? finalSteps[count - 1] : null,
      hasHeader, reordered: !sorted, omitted,
    },
  };
}

/** Plain-language notes about a loaded file that change how its numbers must be read. */
export function tableNotes(table: EventTable, label: string): string[] {
  const notes: string[] = [];
  if (table.omitted > 0) {
    notes.push(`${label}: only the first ${formatCount(table.count)} rows were loaded; ${formatCount(table.omitted)} more rows in the file were not read, so every count and rate here describes the loaded part only.`);
  }
  if (table.reordered) {
    notes.push(`${label}: the rows were not in step order in the file, so they are sorted by step here (rows of one step keep their file order).`);
  }
  return notes;
}

// --- model -----------------------------------------------------------------------------------

/** The visible steps: step coordinates from `start` up to (not including) `end`. */
export interface StepRange { start: number; end: number }

/** Events grouped by id: the steps of id k are values[offsets[k] .. offsets[k + 1]), ascending. */
export interface Grouped { offsets: Uint32Array; values: Float64Array }

export interface RasterModel {
  spikes: EventTable;
  inputs: EventTable | null;
  /** Rows of the spike band: the declared neuron count, or more when the data has a higher index. */
  neurons: number;
  declaredNeurons: number | null;
  /** Rows of the input band (0 without an input file). */
  addresses: number;
  /** Length of the observation window in steps, and where that number comes from. */
  windowSteps: number;
  windowSource: "run" | "data" | "none";
  /** The whole run as step coordinates: what "fit" shows. */
  domain: StepRange;
  byNeuron: Grouped;
  byAddress: Grouped | null;
  /** Disagreements between the data and what was declared; shown, never silently fixed. */
  warnings: string[];
}

export interface ModelOptions {
  inputs?: EventTable | null;
  /** Neurons in the network (silent ones then get a row). */
  neurons?: number;
  /** Input addresses (rows of the input band). */
  addresses?: number;
  /** Length of the run in steps, from the bench; without it the window ends at the last event. */
  steps?: number;
}

/** A positive whole number (at most `limit`), or null for anything else. */
function wholeCount(value: number | undefined | null, limit = Number.MAX_SAFE_INTEGER): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 1 ? Math.min(limit, Math.floor(value)) : null;
}

export function groupById(table: EventTable, rows: number): Grouped {
  const offsets = new Uint32Array(rows + 1);
  for (let i = 0; i < table.count; i++) offsets[table.ids[i] + 1]++;
  for (let row = 0; row < rows; row++) offsets[row + 1] += offsets[row];
  const cursor = offsets.slice(0, rows);
  const values = new Float64Array(table.count);
  for (let i = 0; i < table.count; i++) values[cursor[table.ids[i]]++] = table.steps[i];
  return { offsets, values };
}

export function buildModel(spikes: EventTable, options: ModelOptions = {}): RasterModel {
  const inputs = options.inputs ?? null;
  const warnings: string[] = [];
  const declaredNeurons = wholeCount(options.neurons, MAX_ROWS);
  const declaredAddresses = wholeCount(options.addresses, MAX_ROWS);
  const neurons = Math.max(spikes.idLimit, declaredNeurons ?? 0);
  if (declaredNeurons !== null && spikes.idLimit > declaredNeurons) {
    warnings.push(`The spike file has neuron ${spikes.idLimit - 1} but the network was declared with ${formatCount(declaredNeurons)} ${plural(declaredNeurons, "neuron")}: ${formatCount(neurons)} rows are shown. Check the neurons setting or the bench.`);
  }
  const addresses = inputs ? Math.max(inputs.idLimit, declaredAddresses ?? 0) : 0;
  if (inputs && declaredAddresses !== null && inputs.idLimit > declaredAddresses) {
    warnings.push(`The input file has address ${inputs.idLimit - 1} but only ${formatCount(declaredAddresses)} ${plural(declaredAddresses, "input")} ${plural(declaredAddresses, "was", "were")} declared: ${formatCount(addresses)} rows are shown. Check the inputs setting or the bench.`);
  }
  const lastEvent = Math.max(spikes.lastStep ?? -1, inputs?.lastStep ?? -1);
  const declaredSteps = wholeCount(options.steps);
  let windowSteps = 0;
  let windowSource: RasterModel["windowSource"] = "none";
  if (declaredSteps !== null) {
    windowSteps = Math.max(declaredSteps, lastEvent + 1);
    windowSource = "run";
    if (lastEvent + 1 > declaredSteps) {
      warnings.push(`Events reach step ${formatCount(lastEvent)}, beyond the declared run length of ${formatCount(declaredSteps)} steps: the window was extended to ${formatCount(windowSteps)} steps.`);
    }
  } else if (lastEvent >= 0) {
    windowSteps = lastEvent + 1;
    windowSource = "data";
  }
  return {
    spikes, inputs, neurons, declaredNeurons, addresses, windowSteps, windowSource,
    domain: { start: -0.5, end: Math.max(windowSteps, 1) - 0.5 },
    byNeuron: groupById(spikes, neurons),
    byAddress: inputs ? groupById(inputs, addresses) : null,
    warnings,
  };
}

// --- statistics ------------------------------------------------------------------------------

export interface IsiSummary { count: number; min: number; mean: number; max: number }

export interface NeuronStats {
  neuron: number;
  count: number;
  /** Spikes per step over the observation window. */
  rate: number;
  first: number | null;
  last: number | null;
  /** Inter-spike intervals in steps; null with fewer than two spikes. */
  isi: IsiSummary | null;
}

export interface RasterStats {
  total: number;
  neurons: number;
  active: number;
  silent: number;
  windowSteps: number;
  windowSource: RasterModel["windowSource"];
  firstStep: number | null;
  lastStep: number | null;
  /** Spikes per neuron per step over the observation window. */
  meanRate: number;
  perNeuron: NeuronStats[];
  /** Intervals of 0 steps: the same neuron listed twice in one step. */
  duplicates: number;
  busiest: { neuron: number; count: number } | null;
  /** The most spikes in one step. */
  peak: { step: number; count: number } | null;
  inputs: { events: number; addresses: number; firstStep: number | null; lastStep: number | null } | null;
}

export function computeStats(model: RasterModel): RasterStats {
  const { spikes, neurons, byNeuron, windowSteps } = model;
  const perNeuron: NeuronStats[] = new Array(neurons);
  let active = 0;
  let duplicates = 0;
  let busiest: RasterStats["busiest"] = null;
  for (let n = 0; n < neurons; n++) {
    const from = byNeuron.offsets[n];
    const to = byNeuron.offsets[n + 1];
    const count = to - from;
    let first: number | null = null;
    let last: number | null = null;
    let isi: IsiSummary | null = null;
    if (count > 0) {
      active++;
      first = byNeuron.values[from];
      last = byNeuron.values[to - 1];
      if (!busiest || count > busiest.count) busiest = { neuron: n, count };
    }
    if (count > 1) {
      let min = Infinity;
      let max = -Infinity;
      for (let i = from + 1; i < to; i++) {
        const gap = byNeuron.values[i] - byNeuron.values[i - 1];
        if (gap < min) min = gap;
        if (gap > max) max = gap;
        if (gap === 0) duplicates++;
      }
      isi = { count: count - 1, min, mean: (last! - first!) / (count - 1), max };
    }
    perNeuron[n] = { neuron: n, count, rate: windowSteps > 0 ? count / windowSteps : 0, first, last, isi };
  }
  let peak: RasterStats["peak"] = null;
  for (let i = 0; i < spikes.count;) {
    let j = i + 1;
    while (j < spikes.count && spikes.steps[j] === spikes.steps[i]) j++;
    if (!peak || j - i > peak.count) peak = { step: spikes.steps[i], count: j - i };
    i = j;
  }
  return {
    total: spikes.count, neurons, active, silent: neurons - active, windowSteps, windowSource: model.windowSource,
    firstStep: spikes.firstStep, lastStep: spikes.lastStep,
    meanRate: neurons > 0 && windowSteps > 0 ? spikes.count / (neurons * windowSteps) : 0,
    perNeuron, duplicates, busiest, peak,
    inputs: model.inputs ? { events: model.inputs.count, addresses: model.addresses, firstStep: model.inputs.firstStep, lastStep: model.inputs.lastStep } : null,
  };
}

// --- formatting and plain-language text -------------------------------------------------------

const grouping = new Intl.NumberFormat("en-US");
const decimals = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const significant = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 3 });

/** 12345 as "12,345" (always en-US, so text and tests do not depend on the machine's locale). */
export function formatCount(value: number): string {
  return grouping.format(Math.round(value));
}

/** Spikes per step with three significant digits ("0.0425", "12.3"). */
export function formatRate(rate: number): string {
  return rate === 0 ? "0" : significant.format(rate);
}

/** A step interval: whole numbers stay whole, means get at most two decimals. */
export function formatSteps(value: number): string {
  return decimals.format(value);
}

const plural = (count: number, word: string, many = `${word}s`) => (count === 1 ? word : many);

/** One paragraph for assistive technology and for the status line: what the file contains. */
export function describeStats(stats: RasterStats): string {
  const parts: string[] = [];
  if (stats.total === 0) {
    parts.push("No spikes were recorded in this file.");
  } else {
    parts.push(`${formatCount(stats.total)} ${plural(stats.total, "spike")} from ${formatCount(stats.active)} of ${formatCount(stats.neurons)} ${plural(stats.neurons, "neuron")}, from step ${formatCount(stats.firstStep!)} to step ${formatCount(stats.lastStep!)}.`);
    const source = stats.windowSource === "run" ? "the run length given by the bench" : "from step 0 to the last event; the run may have been longer";
    parts.push(`Mean rate ${formatRate(stats.meanRate)} spikes per neuron per step over ${formatCount(stats.windowSteps)} steps (${source}).`);
    if (stats.busiest) parts.push(`Busiest neuron: ${stats.busiest.neuron} with ${formatCount(stats.busiest.count)} ${plural(stats.busiest.count, "spike")}.`);
    if (stats.silent > 0) parts.push(`${formatCount(stats.silent)} silent ${plural(stats.silent, "neuron")}.`);
  }
  if (stats.inputs) {
    parts.push(stats.inputs.events === 0 ? "The input file has no events." : `${formatCount(stats.inputs.events)} input ${plural(stats.inputs.events, "event")} on ${formatCount(stats.inputs.addresses)} ${plural(stats.inputs.addresses, "address", "addresses")}.`);
  }
  return parts.join(" ");
}

// --- view transform --------------------------------------------------------------------------

export interface RangeLimits {
  /** The whole run: the view never leaves it. */
  start: number;
  end: number;
  /** The fewest steps the view may span. */
  minSpan: number;
}

export function limitsFor(model: Pick<RasterModel, "domain">, minSpan: number = MIN_SPAN): RangeLimits {
  const span = model.domain.end - model.domain.start;
  return { start: model.domain.start, end: model.domain.end, minSpan: Math.min(minSpan, span) };
}

/** The view that shows the whole run. */
export function fitRange(limits: RangeLimits): StepRange {
  return { start: limits.start, end: limits.end };
}

/** The range moved (never resized) back inside the limits; a range as wide as the run becomes the whole run. */
export function clampRange(range: StepRange, limits: RangeLimits): StepRange {
  const span = range.end - range.start;
  if (!(span > 0) || span >= limits.end - limits.start) return fitRange(limits);
  const start = clamp(range.start, limits.start, limits.end - span);
  return { start, end: start + span };
}

/** The x pixel of a step, for a plot starting at `left` and `width` pixels wide. */
export function stepToX(range: StepRange, left: number, width: number, step: number): number {
  return left + (step - range.start) / (range.end - range.start) * width;
}

export function xToStep(range: StepRange, left: number, width: number, x: number): number {
  return range.start + (x - left) / width * (range.end - range.start);
}

/** Zoom by `factor` (above 1 zooms in) keeping the step `anchor` where it is on screen. */
export function zoomRange(range: StepRange, anchor: number, factor: number, limits: RangeLimits): StepRange {
  if (!(factor > 0) || !Number.isFinite(factor)) return range;
  const span = range.end - range.start;
  const next = clamp(span / factor, limits.minSpan, limits.end - limits.start);
  if (next === span) return range;
  const t = clamp((anchor - range.start) / span, 0, 1);
  const start = anchor - t * next;
  return clampRange({ start, end: start + next }, limits);
}

/** Move the view by `delta` steps (positive shows later steps). */
export function panRange(range: StepRange, delta: number, limits: RangeLimits): StepRange {
  if (!Number.isFinite(delta) || delta === 0) return range;
  return clampRange({ start: range.start + delta, end: range.end + delta }, limits);
}

/** Drag the content by `dx` pixels: dragging right shows earlier steps. */
export function panPixels(range: StepRange, dx: number, plotWidth: number, limits: RangeLimits): StepRange {
  if (!(plotWidth > 0)) return range;
  return panRange(range, -dx / plotWidth * (range.end - range.start), limits);
}

export type ViewAction =
  | { kind: "zoom"; factor: number }
  | { kind: "pan"; fraction: number }
  | { kind: "fit" };

/** What a key does to the view, or null for a key the viewer does not own. */
export function keyAction(key: string): ViewAction | null {
  switch (key) {
    case "+": case "=": return { kind: "zoom", factor: KEY_ZOOM };
    case "-": case "_": return { kind: "zoom", factor: 1 / KEY_ZOOM };
    case "ArrowLeft": return { kind: "pan", fraction: -KEY_PAN };
    case "ArrowRight": return { kind: "pan", fraction: KEY_PAN };
    case "0": case "Home": return { kind: "fit" };
    default: return null;
  }
}

/** The smallest of 1, 2, 5, 10, 20, 50, ... that is at least `raw` (and at least 1). */
export function niceStep(raw: number): number {
  if (!(raw > 1)) return 1;
  let base = 1;
  while (base * 10 <= raw) base *= 10;
  for (const factor of [1, 2, 5]) if (factor * base >= raw) return factor * base;
  return base * 10;
}

/** Whole-step gridline positions inside the range, about `targetPx` apart. */
export function axisTicks(range: StepRange, plotWidth: number, targetPx: number = TICK_PX): number[] {
  const span = range.end - range.start;
  if (!(span > 0) || !(plotWidth > 0)) return [];
  const step = niceStep(span / Math.max(1, plotWidth / targetPx));
  const ticks: number[] = [];
  for (let t = Math.max(0, Math.ceil(range.start / step) * step); t <= range.end && ticks.length < 500; t += step) ticks.push(t);
  return ticks;
}

// --- sorted-array search ---------------------------------------------------------------------

/** First index in [from, to) whose value is at least `target` (`to` when none). */
export function lowerBound(values: ArrayLike<number>, target: number, from = 0, to = values.length): number {
  let lo = from;
  let hi = to;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (values[mid] < target) lo = mid + 1; else hi = mid; }
  return lo;
}

/** First index in [from, to) whose value is above `target` (`to` when none). */
export function upperBound(values: ArrayLike<number>, target: number, from = 0, to = values.length): number {
  let lo = from;
  let hi = to;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (values[mid] <= target) lo = mid + 1; else hi = mid; }
  return lo;
}

// --- binning ---------------------------------------------------------------------------------

/** Bin k holds the steps k * binSteps up to (k + 1) * binSteps - 1; bins are anchored at step 0, so they do not shift while panning. */
export interface BinSpec { binSteps: number; first: number; count: number }

export interface BinGrid {
  spec: BinSpec;
  rows: number;
  /** Events per cell, row-major: counts[row * spec.count + bin]. */
  counts: Uint32Array;
  /** Events per bin over all rows. */
  perBin: Uint32Array;
  /** The fullest cell. */
  max: number;
  /** Events counted: those in the steps the bins cover. */
  total: number;
}

/** Bins wide enough (a nice number of steps) that at most `maxBins` of them cover the range. */
export function binSpecFor(range: StepRange, maxBins: number): BinSpec {
  const span = range.end - range.start;
  const binSteps = niceStep(span / Math.max(1, maxBins));
  const first = Math.floor((range.start + 0.5) / binSteps);
  const last = Math.floor((range.end - 1e-9 + 0.5) / binSteps);
  return { binSteps, first, count: Math.max(1, last - first + 1) };
}

/**
 * Events per bin per row. Rows are the ids, or `rows` groups of neighbouring ids when there are fewer
 * rows than ids (a tall network on a short canvas). Every event whose step lies in the bins is counted
 * exactly once: the sum of `counts` equals `total`.
 */
export function binEvents(table: EventTable, idCount: number, spec: BinSpec, rows: number = idCount): BinGrid {
  const used = Math.max(1, Math.min(Math.floor(rows), Math.max(1, idCount)));
  const counts = new Uint32Array(used * spec.count);
  const perBin = new Uint32Array(spec.count);
  const lo = lowerBound(table.steps, spec.first * spec.binSteps, 0, table.count);
  const hi = lowerBound(table.steps, (spec.first + spec.count) * spec.binSteps, 0, table.count);
  const grouped = used < idCount;
  for (let i = lo; i < hi; i++) {
    const step = table.steps[i];
    const bin = (step - (step % spec.binSteps)) / spec.binSteps - spec.first;
    const row = grouped ? Math.floor(table.ids[i] * used / idCount) : table.ids[i];
    counts[row * spec.count + bin]++;
    perBin[bin]++;
  }
  let max = 0;
  for (let i = 0; i < counts.length; i++) if (counts[i] > max) max = counts[i];
  return { spec, rows: used, counts, perBin, max, total: hi - lo };
}

// --- layout ----------------------------------------------------------------------------------

export interface Band {
  /** Top edge in CSS pixels. */
  top: number;
  height: number;
  rows: number;
  rowHeight: number;
}

export interface RasterLayout {
  width: number;
  height: number;
  /** Left edge of the plot: the row labels are to its left. */
  left: number;
  right: number;
  plotWidth: number;
  inputs: Band | null;
  spikes: Band;
  rate: Band | null;
  /** Top of the step axis; the gridlines end here. */
  axisTop: number;
  /** Bottom of everything drawn. */
  bottom: number;
}

const PAD_TOP = 8;
const PAD_RIGHT = 14;
const TITLE_H = 16;
const BAND_GAP = 12;
const RATE_H = 34;
const AXIS_H = 38;
const MAX_ROW_H = 30;
const MIN_HEIGHT_FOR_RATE = 220;
const LABEL_PX = 12;
const FONT_PX = 11;
/** The least height the viewer asks of its canvas, and the most it asks for however many rows there are. */
export const MIN_STAGE_HEIGHT = 240;
export const MAX_STAGE_HEIGHT = 640;
/** Comfortable height of one row, in CSS pixels. */
export const ROW_PX = 14;

/** Height of everything that is not a row: captions, the gap between bands, the sparkline and the axis. */
function overhead(hasInputs: boolean, showRate: boolean): number {
  return PAD_TOP + TITLE_H + (hasInputs ? TITLE_H + BAND_GAP : 0) + (showRate ? BAND_GAP + TITLE_H + RATE_H : 0) + AXIS_H;
}

/**
 * The canvas height at which every row gets about `rowPx` pixels (so ticks and labels are readable),
 * between MIN_STAGE_HEIGHT and `max`; a taller network is squeezed into `max` rather than made to scroll.
 */
export function preferredHeight(model: Pick<RasterModel, "neurons" | "addresses" | "inputs">, rowPx: number = ROW_PX, max: number = MAX_STAGE_HEIGHT): number {
  const rows = Math.max(1, model.neurons) + (model.inputs ? Math.max(1, model.addresses) : 0);
  return clamp(Math.ceil(overhead(!!model.inputs, true) + rows * rowPx), MIN_STAGE_HEIGHT, max);
}

/**
 * Where everything goes on a canvas of the given CSS size: the input band (if there is an input file),
 * the spike band, the rate sparkline and the step axis, top to bottom. Rows share one height, at most
 * MAX_ROW_H, so a small network does not stretch; a network with more rows than pixels gets rows under
 * a pixel and is labelled sparsely. Drawing and hit testing both use this, so they cannot disagree.
 */
export function layoutOf(model: Pick<RasterModel, "neurons" | "addresses" | "inputs">, width: number, height: number): RasterLayout {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const spikeRows = Math.max(1, model.neurons);
  const inputRows = model.inputs ? Math.max(1, model.addresses) : 0;
  const digits = String(Math.max(spikeRows, inputRows) - 1).length;
  const left = Math.min(Math.max(40, 20 + 7 * digits), Math.max(1, w / 3));
  const right = Math.max(left + 1, w - PAD_RIGHT);
  const showRate = h >= MIN_HEIGHT_FOR_RATE;
  const available = h - overhead(inputRows > 0, showRate);
  const rowHeight = available > 0 ? Math.min(MAX_ROW_H, available / (spikeRows + inputRows)) : 1;
  let y = PAD_TOP;
  let inputs: Band | null = null;
  if (inputRows) {
    y += TITLE_H;
    inputs = { top: y, rows: inputRows, rowHeight, height: inputRows * rowHeight };
    y += inputs.height + BAND_GAP;
  }
  y += TITLE_H;
  const spikes: Band = { top: y, rows: spikeRows, rowHeight, height: spikeRows * rowHeight };
  y += spikes.height;
  let rate: Band | null = null;
  if (showRate) {
    y += BAND_GAP + TITLE_H;
    rate = { top: y, rows: 1, rowHeight: RATE_H, height: RATE_H };
    y += RATE_H;
  }
  const axisTop = y + 4;
  return { width: w, height: h, left, right, plotWidth: right - left, inputs, spikes, rate, axisTop, bottom: axisTop + AXIS_H };
}

/** The row of a band under pixel row `y`, or null above or below it. */
export function rowAt(band: Band | null, y: number): number | null {
  if (!band || y < band.top || y >= band.top + band.rows * band.rowHeight) return null;
  return Math.min(band.rows - 1, Math.floor((y - band.top) / band.rowHeight));
}

// --- drawing ---------------------------------------------------------------------------------

/** Canvas colours (any CSS colour string), one per thing drawn. */
export interface RasterPalette {
  background: string;
  /** Shading of every second row. */
  stripe: string;
  grid: string;
  ink: string;
  muted: string;
  spike: string;
  input: string;
  rate: string;
  /** Ring around the event under the pointer. */
  hit: string;
  /** Fill behind the selected neuron's row. */
  select: string;
}

/** Used only where no stylesheet supplies the --sr-* variables (the dark theme's values). */
export const FALLBACK_PALETTE: RasterPalette = {
  background: "#0b0f14", stripe: "#121a26", grid: "#2a3442", ink: "#d9dee8", muted: "#8b98aa",
  spike: "#6ea8fe", input: "#f2b84b", rate: "#6ea8fe", hit: "#ef657c", select: "#18324d",
};

export const PALETTE_VARIABLES: Readonly<Record<keyof RasterPalette, string>> = {
  background: "--sr-background", stripe: "--sr-stripe", grid: "--sr-grid", ink: "--sr-ink", muted: "--sr-muted",
  spike: "--sr-spike", input: "--sr-input", rate: "--sr-rate", hit: "--sr-hit", select: "--sr-select",
};

/** The palette in force on an element (its computed --sr-* custom properties, so it follows the theme); missing ones fall back. */
export function readPalette(style: Pick<CSSStyleDeclaration, "getPropertyValue"> | null | undefined, overrides: Partial<RasterPalette> = {}, fallback: RasterPalette = FALLBACK_PALETTE): RasterPalette {
  const palette = { ...fallback };
  for (const key of Object.keys(PALETTE_VARIABLES) as (keyof RasterPalette)[]) {
    const value = overrides[key] ?? style?.getPropertyValue(PALETTE_VARIABLES[key]).trim();
    if (value) palette[key] = value;
  }
  return palette;
}

/** The slice of the canvas 2D context the raster uses, so tests can pass a recording fake. */
export type RasterContext = Pick<CanvasRenderingContext2D,
  | "fillStyle" | "strokeStyle" | "lineWidth" | "globalAlpha" | "font" | "textAlign" | "textBaseline"
  | "save" | "restore" | "clearRect" | "fillRect" | "strokeRect"
  | "beginPath" | "moveTo" | "lineTo" | "closePath" | "fill" | "stroke" | "setLineDash" | "fillText">;

export type DrawMode = "ticks" | "density";

export interface DrawOptions {
  /** Canvas size in CSS pixels (the context is expected to be scaled for the display's pixel ratio). */
  width: number;
  height: number;
  palette: RasterPalette;
  /** CSS font family for labels. */
  fontFamily?: string;
  /** "auto" (default) draws ticks while a band shows at most `tickBudget` events and shaded cells beyond. */
  mode?: "auto" | DrawMode;
  tickBudget?: number;
  /** Event under the pointer: ringed, with a guide line through its step. */
  hit?: HitInfo | null;
  /** Neuron whose row is highlighted. */
  neuron?: number | null;
  /** Layout from layoutOf, when the caller already has it. */
  layout?: RasterLayout;
}

export interface DrawSummary {
  layout: RasterLayout;
  spikesInView: number;
  inputsInView: number;
  spikeMode: DrawMode;
  /** null without an input file. */
  inputMode: DrawMode | null;
  /** Steps one shaded cell covers (1 when the band is drawn as ticks). */
  spikeCellSteps: number;
  inputCellSteps: number;
  /** Ticks drawn in the spike band / input band. */
  ticksDrawn: number;
  inputTicksDrawn: number;
  /** Non-empty shaded cells drawn in the spike band / input band. */
  cellsDrawn: number;
  inputCellsDrawn: number;
}

export const DEFAULT_FONT_FAMILY = 'system-ui, "Segoe UI", sans-serif';
const LEVELS = 6;

/** A band's tick height in CSS pixels (shared with hit testing). */
const tickHeight = (band: Band) => clamp(band.rowHeight * 0.72, 1, 20);

/**
 * Paint the raster for the visible steps: row stripes and labels, a gridline per labelled step, one short
 * tick per event (or shaded cells counting events per cell once a band holds more than the tick budget),
 * the input band, the firing-rate sparkline and the step axis. Everything is the file's data: an empty
 * band is drawn empty.
 */
export function drawRaster(ctx: RasterContext, model: RasterModel, range: StepRange, options: DrawOptions): DrawSummary {
  const { palette } = options;
  const layout = options.layout ?? layoutOf(model, options.width, options.height);
  const family = options.fontFamily || DEFAULT_FONT_FAMILY;
  const budget = options.tickBudget ?? TICK_BUDGET;
  const summary: DrawSummary = {
    layout, spikesInView: 0, inputsInView: 0, spikeMode: "ticks", inputMode: layout.inputs ? "ticks" : null,
    spikeCellSteps: 1, inputCellSteps: 1, ticksDrawn: 0, inputTicksDrawn: 0, cellsDrawn: 0, inputCellsDrawn: 0,
  };
  ctx.save();
  ctx.clearRect(0, 0, layout.width, layout.height);
  ctx.fillStyle = palette.background;
  ctx.fillRect(0, 0, layout.width, layout.height);
  const span = range.end - range.start;
  if (!(span > 0) || !(layout.plotWidth > 0)) { ctx.restore(); return summary; }
  const pps = layout.plotWidth / span;
  const xOf = (step: number) => layout.left + (step - range.start) * pps;
  const gridTop = (layout.inputs ?? layout.spikes).top;
  const bands: { band: Band; title: string }[] = [];
  if (layout.inputs) bands.push({ band: layout.inputs, title: "Input events (address)" });
  bands.push({ band: layout.spikes, title: "Spikes (neuron)" });

  // Row stripes, the selected neuron and the row labels.
  ctx.font = `${FONT_PX}px ${family}`;
  ctx.textBaseline = "middle";
  for (const { band, title } of bands) {
    if (band.rowHeight >= 4) {
      ctx.fillStyle = palette.stripe;
      for (let row = 1; row < band.rows; row += 2) ctx.fillRect(layout.left, band.top + row * band.rowHeight, layout.plotWidth, band.rowHeight);
    }
    ctx.fillStyle = palette.muted;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(title, layout.left, band.top - 5);
    ctx.textBaseline = "middle";
  }
  const selected = options.neuron;
  if (selected !== null && selected !== undefined && selected >= 0 && selected < layout.spikes.rows) {
    const top = layout.spikes.top + selected * layout.spikes.rowHeight;
    ctx.fillStyle = palette.select;
    ctx.fillRect(layout.left, top, layout.plotWidth, layout.spikes.rowHeight);
    ctx.strokeStyle = palette.ink;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(layout.left, Math.round(top) + 0.5);
    ctx.lineTo(layout.right, Math.round(top) + 0.5);
    ctx.moveTo(layout.left, Math.round(top + layout.spikes.rowHeight) - 0.5);
    ctx.lineTo(layout.right, Math.round(top + layout.spikes.rowHeight) - 0.5);
    ctx.stroke();
  }
  ctx.textAlign = "right";
  for (const { band } of bands) {
    const stride = niceStep(LABEL_PX / Math.max(band.rowHeight, 0.001));
    for (let row = 0; row < band.rows; row += stride) {
      ctx.fillStyle = band === layout.spikes && row === selected ? palette.ink : palette.muted;
      ctx.fillText(String(row), layout.left - 8, band.top + (row + 0.5) * band.rowHeight);
    }
  }

  // Gridlines, one per labelled step, inside each band (they stay out of the caption rows).
  const ticks = axisTicks(range, layout.plotWidth);
  ctx.strokeStyle = palette.grid;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.beginPath();
  for (const band of [layout.inputs, layout.spikes, layout.rate]) {
    if (!band) continue;
    for (const tick of ticks) {
      const gx = Math.round(xOf(tick)) + 0.5;
      ctx.moveTo(gx, band.top);
      ctx.lineTo(gx, band.top + band.height);
    }
  }
  ctx.stroke();

  // Events: ticks, or shaded cells when a band holds too many to tell apart.
  const drawEvents = (table: EventTable, idCount: number, band: Band, colour: string) => {
    const lo = lowerBound(table.steps, range.start, 0, table.count);
    const hi = lowerBound(table.steps, range.end, 0, table.count);
    const inView = hi - lo;
    const mode: DrawMode = options.mode === "ticks" || (options.mode !== "density" && inView <= budget) ? "ticks" : "density";
    let drawn = 0;
    let cellSteps = 1;
    if (mode === "ticks") {
      const tickW = clamp(pps * 0.6, 1, 3);
      const tickH = tickHeight(band);
      ctx.fillStyle = colour;
      ctx.globalAlpha = 1;
      for (let i = lo; i < hi; i++) {
        const cy = band.top + (table.ids[i] + 0.5) * band.rowHeight;
        ctx.fillRect(xOf(table.steps[i]) - tickW / 2, cy - tickH / 2, tickW, tickH);
        drawn++;
      }
    } else {
      const spec = binSpecFor(range, Math.max(1, Math.floor(layout.plotWidth / CELL_PX)));
      const groups = Math.max(1, Math.min(idCount, Math.floor(band.height / 2)));
      const grid = binEvents(table, idCount, spec, groups);
      cellSteps = spec.binSteps;
      const cellH = band.height / grid.rows;
      const gapX = spec.binSteps * pps >= 4 ? 1 : 0;
      const gapY = cellH >= 5 ? 1 : 0;
      const levels: number[][] = Array.from({ length: LEVELS }, () => []);
      for (let cell = 0; cell < grid.counts.length; cell++) {
        const count = grid.counts[cell];
        // Opacity is proportional to the count, relative to the fullest cell, in LEVELS steps; a cell with any spike keeps the faintest level.
        if (count > 0) levels[clamp(Math.ceil(LEVELS * count / grid.max), 1, LEVELS) - 1].push(cell);
      }
      ctx.fillStyle = colour;
      levels.forEach((cells, level) => {
        if (!cells.length) return;
        ctx.globalAlpha = 0.25 + 0.75 * level / (LEVELS - 1);
        for (const cell of cells) {
          const row = Math.floor(cell / spec.count);
          const bin = cell - row * spec.count;
          const x0 = Math.max(layout.left, xOf((spec.first + bin) * spec.binSteps - 0.5));
          const x1 = Math.min(layout.right, xOf((spec.first + bin + 1) * spec.binSteps - 0.5));
          if (x1 <= x0) continue;
          ctx.fillRect(x0, band.top + row * cellH, Math.max(1, x1 - x0 - gapX), Math.max(1, cellH - gapY));
          drawn++;
        }
      });
      ctx.globalAlpha = 1;
    }
    return { inView, mode, drawn, cellSteps };
  };
  if (layout.inputs && model.inputs) {
    const result = drawEvents(model.inputs, model.addresses, layout.inputs, palette.input);
    summary.inputsInView = result.inView;
    summary.inputMode = result.mode;
    summary.inputCellSteps = result.cellSteps;
    if (result.mode === "ticks") summary.inputTicksDrawn = result.drawn; else summary.inputCellsDrawn = result.drawn;
  }
  const spikeResult = drawEvents(model.spikes, model.neurons, layout.spikes, palette.spike);
  summary.spikesInView = spikeResult.inView;
  summary.spikeMode = spikeResult.mode;
  summary.spikeCellSteps = spikeResult.cellSteps;
  if (spikeResult.mode === "ticks") summary.ticksDrawn = spikeResult.drawn; else summary.cellsDrawn = spikeResult.drawn;

  // The firing-rate sparkline: all neurons' spikes per bin.
  if (layout.rate) {
    const band = layout.rate;
    const spec = binSpecFor(range, Math.max(1, Math.floor(layout.plotWidth / SPARK_PX)));
    const grid = binEvents(model.spikes, model.neurons, spec, 1);
    const base = band.top + band.height;
    ctx.fillStyle = palette.muted;
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    ctx.fillText(spec.binSteps === 1 ? "Spikes per step, all neurons" : `Spikes per ${formatCount(spec.binSteps)} steps, all neurons`, layout.left, band.top - 5);
    ctx.textAlign = "right";
    ctx.fillText(`most in one bin: ${formatCount(grid.max)}`, layout.right, band.top - 5);
    if (grid.max > 0) {
      const edges: [number, number, number][] = [];
      for (let bin = 0; bin < spec.count; bin++) {
        if (grid.perBin[bin] === 0) continue;
        const x0 = Math.max(layout.left, xOf((spec.first + bin) * spec.binSteps - 0.5));
        const x1 = Math.min(layout.right, xOf((spec.first + bin + 1) * spec.binSteps - 0.5));
        if (x1 > x0) edges.push([x0, x1, base - grid.perBin[bin] / grid.max * (band.height - 2)]);
      }
      ctx.fillStyle = palette.rate;
      ctx.strokeStyle = palette.rate;
      ctx.lineWidth = 1;
      ctx.globalAlpha = 0.35;
      for (const [x0, x1, y] of edges) ctx.fillRect(x0, y, Math.max(1, x1 - x0), base - y);
      ctx.globalAlpha = 1;
      ctx.beginPath();
      edges.forEach(([x0, x1, y], index) => {
        if (index === 0 || x0 > edges[index - 1][1] + 0.5) ctx.moveTo(x0, y); else ctx.lineTo(x0, y);
        ctx.lineTo(x1, y);
      });
      ctx.stroke();
    }
    ctx.strokeStyle = palette.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(layout.left, Math.round(base) + 0.5);
    ctx.lineTo(layout.right, Math.round(base) + 0.5);
    ctx.stroke();
  }

  // The step axis.
  ctx.strokeStyle = palette.muted;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(layout.left, layout.axisTop + 0.5);
  ctx.lineTo(layout.right, layout.axisTop + 0.5);
  for (const tick of ticks) {
    const gx = Math.round(xOf(tick)) + 0.5;
    ctx.moveTo(gx, layout.axisTop);
    ctx.lineTo(gx, layout.axisTop + 4);
  }
  ctx.stroke();
  ctx.fillStyle = palette.muted;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (const tick of ticks) ctx.fillText(formatCount(tick), Math.round(xOf(tick)) + 0.5, layout.axisTop + 7);
  ctx.textAlign = "right";
  ctx.fillText("simulation step", layout.right, layout.axisTop + 22);

  // The event under the pointer.
  const hit = options.hit;
  if (hit) {
    const band = hit.kind === "spike" ? layout.spikes : layout.inputs;
    const cx = xOf(hit.step);
    if (band && cx >= layout.left && cx <= layout.right) {
      const cy = band.top + (hit.id + 0.5) * band.rowHeight;
      const half = tickHeight(band) / 2 + 2;
      ctx.strokeStyle = palette.hit;
      ctx.lineWidth = 2;
      ctx.strokeRect(cx - 5, cy - half, 10, half * 2);
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(Math.round(cx) + 0.5, gridTop);
      ctx.lineTo(Math.round(cx) + 0.5, layout.axisTop);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }
  ctx.restore();
  return summary;
}

// --- hit testing -----------------------------------------------------------------------------

export interface HitInfo {
  kind: "spike" | "input";
  /** Index into the event table (steps / ids). */
  index: number;
  step: number;
  /** Neuron (spike) or address (input). */
  id: number;
  /** Where the event is drawn, in CSS pixels, and how far the pointer is from it. */
  x: number;
  y: number;
  distance: number;
  /** Step of the previous event of the same neuron / address; null for the first. */
  previousStep: number | null;
  /** step - previousStep; null for the first. */
  isi: number | null;
}

/** Step of the previous event of the same id before event `index` (events of one step keep file order, so a repeated row has an interval of 0), or null for the id's first event. */
export function previousStepOf(grouped: Grouped, table: EventTable, index: number): number | null {
  const id = table.ids[index];
  const step = table.steps[index];
  const from = grouped.offsets[id];
  const to = grouped.offsets[id + 1];
  let rank = 0;
  for (let j = index - 1; j >= 0 && table.steps[j] === step; j--) if (table.ids[j] === id) rank++;
  const position = lowerBound(grouped.values, step, from, to) + rank;
  return position > from ? grouped.values[position - 1] : null;
}

/**
 * The event nearest to pixel (px, py) within `radius` pixels, or null. Distance is to the drawn tick,
 * so a pointer anywhere on a tall tick counts as on it. Spikes and inputs are both searched; the nearest
 * wins, spikes first on a tie. Works from the data, so it names a real event even when the band is shaded.
 */
export function hitTest(model: RasterModel, range: StepRange, layout: RasterLayout, px: number, py: number, radius: number = HIT_RADIUS): HitInfo | null {
  const pps = layout.plotWidth / (range.end - range.start);
  if (!(pps > 0) || px < layout.left - radius || px > layout.right + radius) return null;
  const stepAt = (x: number) => range.start + (x - layout.left) / pps;
  let best: HitInfo | null = null;
  const search = (kind: HitInfo["kind"], table: EventTable | null, grouped: Grouped | null, band: Band | null) => {
    if (!table || !grouped || !band || table.count === 0) return;
    if (py < band.top - radius || py > band.top + band.rows * band.rowHeight + radius) return;
    const half = tickHeight(band) / 2;
    const rowLo = clamp(Math.floor((py - radius - band.top) / band.rowHeight), 0, band.rows - 1);
    const rowHi = clamp(Math.floor((py + radius - band.top) / band.rowHeight), 0, band.rows - 1);
    const from = lowerBound(table.steps, stepAt(px - radius), 0, table.count);
    const to = upperBound(table.steps, stepAt(px + radius), 0, table.count);
    for (let i = from; i < to; i++) {
      const id = table.ids[i];
      if (id < rowLo || id > rowHi) continue;
      const ex = layout.left + (table.steps[i] - range.start) * pps;
      const ey = band.top + (id + 0.5) * band.rowHeight;
      const distance = Math.hypot(ex - px, Math.max(0, Math.abs(ey - py) - half));
      if (distance > radius || (best && distance >= best.distance)) continue;
      best = { kind, index: i, step: table.steps[i], id, x: ex, y: ey, distance, previousStep: null, isi: null };
    }
    if (best && best.kind === kind) {
      const previous = previousStepOf(grouped, table, best.index);
      best.previousStep = previous;
      best.isi = previous === null ? null : best.step - previous;
    }
  };
  search("spike", model.spikes, model.byNeuron, layout.spikes);
  search("input", model.inputs, model.byAddress, layout.inputs);
  return best;
}

export interface CellInfo { from: number; to: number; count: number }

/** The events of id `id` in the cell of `binSteps` steps that holds `step`: what one shaded cell counts. */
export function cellAt(grouped: Grouped, id: number, step: number, binSteps: number): CellInfo {
  const from = step - (step % binSteps);
  const to = from + binSteps - 1;
  const lo = grouped.offsets[id];
  const hi = grouped.offsets[id + 1];
  return { from, to, count: lowerBound(grouped.values, to + 1, lo, hi) - lowerBound(grouped.values, from, lo, hi) };
}

export interface HitText { heading: string; lines: string[] }

/** The tooltip for a hit; `cell` adds what the shaded cell under it counts. */
export function describeHit(hit: HitInfo, cell: CellInfo | null = null): HitText {
  const spike = hit.kind === "spike";
  const heading = `${spike ? "Neuron" : "Input address"} ${hit.id} · step ${formatCount(hit.step)}`;
  const lines: string[] = [];
  if (hit.isi === null || hit.previousStep === null) {
    lines.push(spike ? "First spike of this neuron in the file" : "First input event at this address");
  } else if (hit.isi === 0) {
    lines.push(spike
      ? "Same step as the previous spike of this neuron (interval 0): the file lists it twice"
      : "Same step as the previous input event at this address");
  } else if (spike) {
    lines.push(`Inter-spike interval: ${formatCount(hit.isi)} ${plural(hit.isi, "step")} (previous spike at step ${formatCount(hit.previousStep)})`);
  } else {
    lines.push(`${formatCount(hit.isi)} ${plural(hit.isi, "step")} since the previous input at this address (step ${formatCount(hit.previousStep)})`);
  }
  if (cell && cell.count > 1) {
    lines.push(`${formatCount(cell.count)} ${spike ? "spikes of this neuron" : "events at this address"} in steps ${formatCount(cell.from)} to ${formatCount(cell.to)} (one shaded cell)`);
  }
  return { heading, lines };
}

// --- export ----------------------------------------------------------------------------------

/** The events as CSV in the bench's own format (header, LF line ends); with a range, only those inside it. */
export function eventsToCsv(table: EventTable, range?: StepRange | null): string {
  const lo = range ? lowerBound(table.steps, range.start, 0, table.count) : 0;
  const hi = range ? lowerBound(table.steps, range.end, 0, table.count) : table.count;
  const lines: string[] = [headerOf(table.kind)];
  for (let i = lo; i < hi; i++) lines.push(`${table.steps[i]},${table.ids[i]}`);
  return `${lines.join("\n")}\n`;
}

/** The per-neuron table as CSV; an empty cell means "not defined" (no spikes, or fewer than two). */
export function statsToCsv(stats: RasterStats): string {
  const cell = (value: number | null | undefined) => (value === null || value === undefined ? "" : String(value));
  const lines = ["neuron,spikes,rate_per_step,first_step,last_step,isi_count,isi_min,isi_mean,isi_max"];
  for (const row of stats.perNeuron) {
    lines.push([row.neuron, row.count, row.rate, cell(row.first), cell(row.last), cell(row.isi?.count), cell(row.isi?.min), cell(row.isi?.mean), cell(row.isi?.max)].join(","));
  }
  return `${lines.join("\n")}\n`;
}

/** A safe file name for a download of the visible part (or all) of a file titled `title`. */
export function downloadName(title: string, range: StepRange | null, whole: boolean): string {
  const base = title.replace(/\.csv$/i, "").replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "events";
  return whole || !range ? `${base}.csv` : `${base}-steps-${Math.max(0, Math.ceil(range.start))}-${Math.max(0, Math.ceil(range.end) - 1)}.csv`;
}
