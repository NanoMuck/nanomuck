/**
 * Every user-visible string of the wave viewer (docs/WAVEFORM_V2.md 3.3 States, 4.2, 5.2). Rules: sentence case, at most 12
 * words per sentence, numbers with units, an error says what happened, what it affects and what to do. `{x}` marks a value
 * that `fill` replaces. The tests assert these texts verbatim against the table of the specification. Later milestones add
 * their own groups below (W3b-2 after this file has merged); nothing outside `app/src/wave/ui/` holds a visible string.
 */

/**
 * Replaces `{key}` by the value of `params.key`, and `{key|row is|rows are}` by the words for one or for more of them; an
 * unknown key stays visible so a missing value is noticed.
 */
export function fill(template: string, params: Readonly<Record<string, string | number | undefined>> = {}): string {
  return template.replace(/\{(\w+)(?:\|([^|}]*)\|([^}]*))?\}/g, (whole, key: string, one?: string, many?: string) => {
    const value = params[key];
    return value === undefined ? whole : one === undefined ? String(value) : String(value) === "1" ? one : many!;
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// The state table (STA-01 to STA-04)

export type StateId =
  | "E1" | "E2" | "E3" | "E4" | "E5" | "E6" | "L1" | "L2" | "L3" | "L4" | "L5" | "L6" | "L7"
  | "R1" | "R2" | "R3" | "R4" | "R5" | "R6" | "R7" | "M1" | "M2" | "M3" | "M4" | "M5" | "M6" | "M7" | "N1";

/** The buttons a state can offer; the host or the document gives each one its handler. */
export type StateActionId =
  | "run" | "raw" | "add" | "showAll" | "clearFilter" | "cancel" | "loadAgain" | "chooseSignals" | "retry" | "gtkwave"
  | "keepPartial" | "setupTools" | "expand";

export const ACTION_LABELS: Readonly<Record<StateActionId, string>> = {
  run: "Run simulation", raw: "Show raw output", add: "Add signals", showAll: "Show all traces", clearFilter: "Clear filter", cancel: "Cancel",
  loadAgain: "Load again", chooseSignals: "Choose signals", retry: "Retry", gtkwave: "Open in GTKWave", keepPartial: "Keep partial view",
  setupTools: "Set up tools", expand: "Expand",
};

/** A panel under this size shows only N1 (4.1). */
export const MIN_DOCUMENT = { width: 300, height: 160 } as const;

export interface StateText {
  title: string;
  line: string;
  actions: readonly StateActionId[];
}

export const STATES: Readonly<Record<StateId, StateText>> = {
  E1: { title: "No waveform yet", line: "Run a simulation to record signals.", actions: ["run"] },
  E2: { title: "No signals in this file", line: "The run ended before anything was dumped.", actions: ["raw"] },
  E3: { title: "No signals shown", line: "Add signals from the signal list.", actions: ["add"] },
  E4: { title: "No data rows", line: "This file has a header and no numbers.", actions: ["raw"] },
  E5: { title: "No traces shown", line: "All traces are hidden.", actions: ["showAll"] },
  E6: { title: "No signals match \"{q}\"", line: "", actions: ["clearFilter"] },
  L1: { title: "Reading {name}", line: "{read} of {total}", actions: ["cancel"] },
  L2: { title: "Reading {name}", line: "{read} read", actions: ["cancel"] },
  L3: { title: "", line: "Reading values: {pct} %", actions: ["cancel"] },
  L4: { title: "Reading {name}", line: "{n} rows", actions: ["cancel"] },
  L5: { title: "Loading cancelled", line: "{name} was not loaded.", actions: ["loadAgain", "chooseSignals"] },
  L6: { title: "", line: "Reloading", actions: [] },
  L7: { title: "Reading {name}", line: "Adding {n} {n|signal|signals} · {pct} %", actions: ["cancel"] },
  R1: { title: "Not a VCD file", line: "{name} has no VCD header.", actions: ["raw"] },
  R2: { title: "Not an analog result", line: "{name} has no numeric columns.", actions: ["raw"] },
  R3: { title: "Could not read {name}", line: "The service stopped sending the file.", actions: ["retry", "raw"] },
  R4: { title: "Could not read {name}", line: "The service answered {status}.", actions: ["retry", "raw"] },
  R5: { title: "The waveform reader stopped", line: "Your project was not changed.", actions: ["retry", "raw"] },
  R6: { title: "Not enough memory for {name}", line: "Choose fewer signals to load.", actions: ["chooseSignals"] },
  R7: { title: "This file is empty", line: "{name} has no content. Run the simulation again. If it stays empty, check $dumpfile in the testbench.", actions: [] },
  M1: { title: "{name} is large ({size})", line: "All {n} signals need about {proj}. Choose which to load.", actions: ["chooseSignals", "gtkwave"] },
  M2: { title: "Memory limit reached", line: "Loaded up to {time} of {end}. Choose fewer signals to see the rest.", actions: ["chooseSignals", "keepPartial"] },
  M3: { title: "{name} is too large for this viewer", line: "Files over 8 GB open in GTKWave.", actions: ["gtkwave"] },
  M4: { title: "{name} is an FST file", line: "This viewer reads VCD and CSV. GTKWave opens FST.", actions: ["gtkwave"] },
  M5: { title: "{name} has {n} rows", line: "The limit is 20 million rows.", actions: ["raw"] },
  M6: { title: "{name} has {n} columns", line: "The limit is 512 traces.", actions: ["raw"] },
  M7: { title: "GTKWave is not installed", line: "Set up the tools to open this file there.", actions: ["setupTools"] },
  N1: { title: "Make this panel larger", line: `The waveform needs ${MIN_DOCUMENT.width} by ${MIN_DOCUMENT.height} pixels.`, actions: ["expand"] },
};

/** M3 has a second line when the reason is the signal count and not the size. */
export const M3_SIGNALS_LINE = "More than 500,000 signals.";

/** An empty result of a circuit simulation: no testbench wrote it. */
export const R7_ANALOG_LINE = "{name} has no content. Run the simulation again.";

// ---------------------------------------------------------------------------------------------------------------------
// The document

export const S = {
  /** The accessible name of the whole viewer. */
  document: "Waveform",
  toolbar: "Waveform tools",
  /** ACC-03: the canvas is an image with this name and is not focusable. */
  canvasName: "Simulation waveform, {shown} {signals} over {span}",
  signal: "signal",
  signals: "signals",
  cursorSlider: "Cursor time",
  rowList: "Signals",
  noCursor: "No cursor",
  cursor: "Cursor {time}",
  /** The flags of the two cursors on the ruler, and the heading of the value column (which cursor it reads). */
  cursorNames: { a: "A", b: "B" },
  cursorFlag: "{name} {time}",
  valuesAt: "Value at {name}",
  valuesAtStart: "Value at start",
  moreValues: "+{n} more",
  noLaterChange: "No later change",
  noEarlierChange: "No earlier change",
  notDumped: "not dumped",
  notInFile: "not in this run",
  aliasOf: "same signal as {path}",
  scopeBadge: "in {scope}",
  scopeBadgeTitle: "Every signal shown is in this scope.",
  /** SIG-13 status text. */
  statusDefault: "{shown} of {total} {total|signal|signals} shown ({hidden} that never {hidden|changes is|change are} hidden)",
  statusShown: "{shown} of {total} {total|signal|signals} shown",
  clock: "clock: {name}",
  reloading: "Reloading",
  loading: "Loading the waveform",
  /** The viewer failed to draw (ViewerBoundary); the rest of the app is not touched. */
  crash: { title: "The waveform viewer stopped", line: "Your files and edits are not affected.", reload: "Reload viewer" },
  /** Splitters (SIG-07). */
  resizeNames: "Resize names",
  resizeValues: "Resize values",
  /** Hover (MRK-04). */
  hoverAt: "{time}",
  hoverValue: "{name} = {value}",
  hoverChanged: "changed {ago} earlier",
  hoverNoChange: "no change yet",
  hoverGlitch: "glitch x{n} at this time",
  hoverDensity: "{n} {n|change|changes} here",
  /** The (i) popover: at most 40 words and a docs link. */
  helpLabel: "About the waveform",
  helpText: "Click the wave to place the cursor. Arrow keys step through changes. Ctrl and wheel zooms; Shift and wheel pans. R changes the radix of the selected row.",
  /** The row menu (radix and colour). */
  rowMenu: "Row menu",
  menuRadix: "Radix",
  menuColour: "Colour",
  menuDefaultColour: "Default colour",
  menuColourN: "Colour {n}",
  menuRemove: "Remove from view",
  menuCopyPath: "Copy path",
  tooWideForDecimal: "Too wide for decimal",
  radix: {
    hex: "Hex", udec: "Unsigned decimal", sdec: "Signed decimal", bin: "Binary", oct: "Octal", ascii: "ASCII", names: "Names",
  },
  /** Warning chips (status line): each is a button that opens a popover. */
  chips: {
    phase: { label: "Phase file does not match", text: "The result is shown without it." },
    truncated: { label: "Incomplete file", text: "{name} ends at {time}. Everything before it is shown." },
    skipped: { label: "{n} {n|line|lines} skipped", text: "{n} {n|line was|lines were} not valid VCD. First: line {k}." },
    timeOrder: { label: "Time order fixed", text: "{n} {n|timestamp|timestamps} went backwards and {n|was|were} clamped." },
    inexact: { label: "Times are approximate", text: "Times above 9,007,199,254,740,991 ticks lose precision." },
  },
  /** Command titles: menu items, tooltips and accessible names (the title is the name). */
  cmd: {
    fit: "Fit", zoomIn: "Zoom in", zoomOut: "Zoom out", back: "Previous view", forward: "Next view", zoomCursors: "Zoom to cursors",
    region: "Region zoom mode", panLeft: "Pan left", panRight: "Pan right", start: "Go to start", end: "Go to end",
    prevChange: "Previous change", nextChange: "Next change", snap: "Snap to changes",
    selectPrev: "Select previous row", selectNext: "Select next row", extendPrev: "Extend selection up", extendNext: "Extend selection down",
    moveUp: "Move rows up", moveDown: "Move rows down", remove: "Remove rows", radixNext: "Next radix", radixPrev: "Previous radix",
    undo: "Undo", redo: "Redo", cancel: "Cancel",
    addSignals: "Add signals", filterSignals: "Filter signals", table: "Values table", shortcuts: "Shortcuts",
  },
  menu: { time: "Time", cursors: "Cursors", rows: "Rows", view: "View", lanes: "Lanes", export: "Export" },
  disabled: {
    noModel: "Nothing is loaded yet",
    noEarlierView: "No earlier view",
    noLaterView: "No later view",
    noCursor: "Place a cursor first",
    noSelection: "Select a row first",
    nothingToUndo: "Nothing to undo",
    nothingToRedo: "Nothing to redo",
    radixOnBus: "Radix applies to buses",
  },
  snapOn: "Snap on",
  snapOff: "Snap off",
  regionOn: "Region zoom on",
  regionOff: "Pan mode",
  /** Announcements of edits (status text). */
  removed: "Removed {n} {n|row|rows} from the view",
  radixSet: "Radix {name}",
  /** The signal browser (W3b-2: SIG-01 to SIG-04). */
  tree: {
    browser: "Signal browser",
    treeName: "Signal tree",
    filter: "Filter signals",
    placeholder: "Signal or scope, * ?, /regex/",
    invalid: "Not a valid pattern",
    count: "{k} of {n}",
    hideConstants: "Hide constants",
    hidden: "{n} hidden",
    onlyConstants: "Only signals that never change match \"{q}\". Hide constants hides them.",
    showConstants: "Show constants",
    filtering: "Filtering",
    alias: "alias",
    shown: "shown",
    notLoaded: "not loaded",
    changes: "{n} changes",
    changeOne: "{n} change",
    scopeCounts: "{direct} {direct|signal|signals} here, {total} in total",
    addSignal: "Add signal",
    addScope: "Add scope",
    addRecursively: "Add recursively",
    toggleChoice: "Choose or clear",
    rowMenu: "Signal menu",
    toAnalog: "Use in an analog circuit…",
    loadMore: "Load {n} more {n|signal|signals}",
    alreadyShown: "Already shown",
    addedOne: "Added {name}",
    added: "Added {n} {n|signal|signals}",
    addedOf: "Added {n} of {total}. At most {limit} at once: choose a smaller scope, or add again.",
    nothingToAdd: "Nothing to add",
  },
  /** The Choose signals dialog (PRF-05). */
  choose: {
    title: "Choose signals to load",
    summary: "{k} of {n} {n|signal|signals} · about {proj}",
    load: "Load",
    cancel: "Cancel",
    over: "Over the memory limit",
    none: "Choose at least one signal",
    list: "Signals to load",
  },
  /** The shortcut sheet (NAV-06). */
  sheet: {
    title: "Keyboard and pointer",
    close: "Close",
    pointer: "Pointer",
    menuOnly: "Menu only",
    or: "or",
    pointerMap: [
      ["Click", "Place the cursor"],
      ["Shift+click", "Place the second cursor"],
      ["Drag", "Pan the time axis; in region mode, zoom to a region"],
      ["Ctrl+drag", "Zoom to a region"],
      ["Ctrl+wheel or pinch", "Zoom at the pointer"],
      ["Wheel", "Scroll the rows; zoom when every row fits"],
      ["Shift+wheel or middle-drag", "Pan the time axis"],
      ["Wheel over names or values", "Scroll the rows"],
      ["Right-click or the menu key", "Open the row menu"],
      ["Click a name with Cross-probe on", "Find the signal in the design"],
      ["Double-click a group or divider", "Rename it"],
    ],
  },
  /** The values table and the change list (ACC-03). */
  table: {
    pane: "Values and changes",
    valuesAt: "Values at {time}",
    signal: "Signal",
    value: "Value",
    changed: "Changed",
    nextChange: "Next change",
    none: "none",
    showMore: "Show more",
    changesOf: "Changes of {name} in view",
    time: "Time",
    noChanges: "No changes in view",
    goTo: "Go to {time}",
  },
  /** The strip. */
  strip: { addSignals: "Add signals", signalsN: "Signals ({n})", table: "Table", more: "More tools", moreMark: "...", zoom: "Zoom", zoomOutMark: "−", zoomInMark: "+" },
  /** Read-only and error wording shared by the states. */
  unknownSize: "unknown size",
  unavailable: "Not available in this version",
  /** W4: the digital features (groups, bits, cursors, markers, find, go to time, measure, value names, overview). */
  digital: {
    menu: { markers: "Markers" },
    deleteKey: "Delete",
    groupBase: "Group",
    dividerBase: "Divider",
    bitsShowing: "Showing bits {hi}..{lo} of {width}",
    delta: "A {a}  B {b}  Δ {d}",
    sep: " · ",
    edgeOne: "1 rising edge of {clock}",
    edgeMany: "{n} rising edges of {clock}",
    cycles: " = {n} cycles",
    clockMenu: "Clock row",
    cmd: {
      prevRise: "Previous rising edge", nextRise: "Next rising edge", prevFall: "Previous falling edge", nextFall: "Next falling edge",
      second: "Second cursor", removeSecond: "Remove second cursor", clock: "Use selected row as clock",
      find: "Find value", findNext: "Next match", findPrev: "Previous match", goTo: "Go to time",
      addMarker: "Add marker", prevMarker: "Previous marker", nextMarker: "Next marker", markerTable: "Marker table", removeMarker: "Remove marker",
      rename: "Rename", group: "Group rows", ungroup: "Ungroup", divider: "Add divider", expand: "Expand or collapse bus", names: "Value names",
      curve: "Bus as numbers or curve", curveSigned: "Curve with or without sign", higher: "Higher row", lower: "Lower row",
      measure: "Measure panel",
    },
    disabled: {
      selectBit: "Select a single-bit row first",
      edgesBit: "Edges apply to single-bit rows",
      noSecond: "No second cursor",
      nothingToFind: "Press V and enter a value first",
      noMarkers: "No markers yet",
      noMarker: "Select a marker first",
      renameWhat: "Select a group, divider or marker",
      selectSignals: "Select signals to group",
      noGroup: "No group selected",
      selectBus: "Select a bus first",
      curveBus: "Select a bus of 2 to 256 bits", noCurve: "Draw the bus as a curve first",
      highest: "This is the greatest height", lowest: "This is the smallest height",
    },
    say: {
      rising: "rising", falling: "falling",
      edge: "{kind} edge",
      edgeFrom: "{kind} edge from {state}",
      edgeTo: "{kind} edge to {state}",
      noLaterEdge: "No later {kind} edge",
      noEarlierEdge: "No earlier {kind} edge",
      glitch: "glitch, {n} changes",
      activeCursor: "Cursor {name} is active",
      secondOn: "Second cursor placed",
      secondOff: "Second cursor removed",
      clockSet: "Clock is {name}",
      markerAdded: "Added marker {name}",
      markerHere: "Marker {name} is already here",
      markerLimit: "At most {n} markers",
      markerRemoved: "Removed marker {name}",
      markerRenamed: "Marker renamed to {name}",
      noEarlierMarker: "No earlier marker",
      noLaterMarker: "No later marker",
      atMarker: "{name} at {time}",
      grouped: "Grouped {n} {n|row|rows} as {name}",
      ungrouped: "Ungrouped {n} {n|row|rows}",
      dividerAdded: "Added divider {name}",
      renamed: "Renamed to {name}",
      nameEmpty: "A name is needed",
      nameTaken: "The name {name} is taken",
      expanded: "Expanded {name} into {n} bits",
      collapsed: "Collapsed {name}",
      cannotExpand: "Only buses expand",
      tooManyChanges: "Too many changes to expand this bus",
      collapseToHide: "Collapse the bus to hide its bits",
    },
    /** A bus drawn as a curve: the choices of the row menu (what a key did reads the same), the range beside it and what a screen reader hears. */
    curve: {
      heading: "Draw as", numbers: "Numbers", steps: "Curve with steps", line: "Curve with lines", signed: "With sign",
      signOn: "Curve with sign", signOff: "Curve without sign", height: "Row height {n} px",
      range: "In view: {min} to {max}", spoken: "{kind}, from {min} to {max}", spokenNone: "{kind}, no known value here",
    },
    row: {
      openGroup: "Open {name}", closeGroup: "Close {name}",
      expandBus: "Show bits of {name}", collapseBus: "Hide bits of {name}",
      renameField: "Name",
    },
    find: {
      label: "Find value", input: "Value to find", placeholder: "Value, for example {value}",
      direction: "Direction", forward: "Forward", backward: "Backward", allRows: "All rows", go: "Find",
      close: "Close find", closeMark: "×",
      empty: "Enter a value to find", noRow: "Select a row to search", none: "No match for {pattern}",
      countOne: "1 match", countN: "{n} matches", countMany: "999+ matches",
      wrappedFirst: "Wrapped to the first match", wrappedLast: "Wrapped to the last match", inRow: "in {row}",
    },
    goto: {
      label: "Go to time", input: "Time", placeholder: "120 ns, 1.5 µs or a marker name", go: "Go", close: "Close go to time",
      invalid: "Not a time (try 120 ns)", afterEnd: "The wave ends at {time}.", plain: "A number alone means {unit}.",
    },
    marker: {
      title: "Markers", caption: "Markers by time", name: "Name", time: "Time", dPrev: "Δ previous", dCursor: "Δ cursor",
      copy: "Copy as text", copied: "Copied {n} {n|marker|markers}", empty: "No markers yet. Press M to add one at the cursor.",
      seek: "Go to {name}", renameField: "Marker name", close: "Close markers",
    },
    measure: {
      title: "Measure", titleOf: "Measure {name}", close: "Close measure", about: "What the numbers mean", pick: "Select a single-bit row to measure it.",
      period: "Period", frequency: "Frequency", duty: "Duty", high: "high", low: "low", cycles: "Cycles", highTime: "High", lowTime: "Low",
      pulse: "Pulse", pulseOf: "Pulse width {width} ({level})", pulseOpen: "Pulse width {width} ({level}, until the end)",
      periodMin: "Period min", periodMean: "Period mean", periodMax: "Period max",
      fewEdges: "Fewer than two rising edges in view.", noEdges: "Two rising edges are needed between the cursors.",
      unknownOne: "1 unknown transition", unknownN: "{n} unknown transitions",
      definitions: "Period runs between rising edges. Duty is high time over the period. Edges that involve x or z are not counted.",
      pairDefinition: "Cycles are the complete periods between the cursors. The other values are means over these periods.",
    },
    names: {
      title: "Value names for {name}", field: "Value names",
      hint: "Type one value and name per line, for example 0 IDLE. Values are decimal, 0x or 0b. Unknown values x and z are never named.",
      placeholder: "0 IDLE\n1 FETCH", apply: "Apply", cancel: "Cancel", clear: "Clear names", import: "Import JSON",
      importFailed: "That file could not be read.", noneFor: "No names for {path} in that file.", imported: "Imported {n} {n|name|names}. Review {n|it|them}, then apply.",
      badLine: "Line {line} was not understood. Write it like 0 IDLE.", tooWide: "Line {line}: {value} does not fit into {n} {n|bit|bits}.",
      tooMany: "Line {line} is one too many: at most {max} names.", applied: "Applied {n} {n|name|names} to {name}", cleared: "Cleared the names of {name}",
      nameOne: "name", nameMany: "names",
    },
    overview: { label: "Time overview", position: "{n} %" },
  },
  /** W5a: the analog plot (AXS-01 to AXS-07, AXS-12, MRK-08). */
  analog: {
    canvasName: "Analog waveform, {n} {traces} over {span}",
    trace: "trace", traces: "traces", legend: "Traces", popover: "Traces ({k} of {n})", closeLegend: "Close traces",
    filter: "Filter traces", noMatch: "No trace matches", show: "Show {name}", unitless: "unitless", laneMenu: "Lane menu for {name}",
    probe: "Probe {name}", probeShort: "Probe", toLane: "Move to lane {n}", plotSigned: "Plot signed values", fromToolbar: "From the buttons above the curves",
    valueA: "A {value}", valueB: "B {value}", valueDelta: "Δ {value}", none: "-", interpolated: "interpolated", cursorPair: "A {a} · B {b}",
    shownCount: "{k} of {n} {n|trace|traces} shown", logHidden: "{n} {n|point is|points are} not shown on a log axis",
    phaseNoRoom: "Phase not shown: {name} needs {needed}, {free} is free. Close other waveforms, then open this result again.",
    phaseOverLimit: "Phase not shown: {name} is over the viewer's limits.",
    allValues: "All values", lessValues: "One line",
    readout: "Cursor readout", traceHeader: "Trace", unitHeader: "Unit", columnA: "A", columnB: "B", columnDy: "Δy", columnDelta: "Δ",
    columnMin: "Min", columnMax: "Max",
    dx: "Δx {value}", inverse: "1/Δx {value}", slope: "slope {value} ({name})", ratio: "ratio {value}", decades: "{value} decades",
    octaves: "{value} octaves", perDecade: "{value} per decade ({name})",
    axisTitle: "Axis range of lane {n}", minimum: "Minimum", maximum: "Maximum", lockRange: "Lock range", scale: "Scale", linear: "Linear",
    logarithmic: "Logarithmic", decibel: "Decibels", apply: "Apply", closeAxis: "Close", badRange: "Type a minimum below the maximum.",
    zoomMode: "Zoom mode", logXOn: "Log X on", logXOff: "Linear X axis", autoscaled: "Autoscaled", noEarlierSample: "No earlier sample",
    noLaterSample: "No later sample",
    cmd: {
      mode: "Pan or zoom mode", stepLeft: "Previous sample", stepRight: "Next sample", second: "Second cursor", removeSecond: "Remove second cursor",
      logX: "Log X axis", logY: "Log Y axis", db: "Decibel scale", autoscale: "Autoscale", bode: "Bode view",
      selectPrevTrace: "Select previous trace", selectNextTrace: "Select next trace", toggleTrace: "Show or hide trace", newLane: "Move to new lane",
      onePerTrace: "One lane per trace", removeLane: "Remove lane", plotAbs: "Plot |y|", logic: "Show as logic", asAnalog: "Show as analog",
      axisRange: "Axis range", showAll: "Show all traces",
    },
    disabled: {
      noSecond: "No second cursor", noPositive: "No positive x values", noLane: "Select an analog lane first", noMag: "No mag() trace in this lane",
      notAc: "Bode needs an AC result", noTrace: "Select a trace first", ownLane: "The trace has its own lane", allShown: "Every trace is shown",
    },
    pointerMap: [
      ["Click", "Place cursor A"],
      ["Shift+click", "Place cursor B"],
      ["Drag a cursor", "Move that cursor"],
      ["Drag", "Pan; in zoom mode, zoom to a box"],
      ["Ctrl+drag", "Zoom to a box"],
      ["Ctrl+wheel or pinch", "Zoom x at the pointer"],
      ["Wheel", "Zoom x; scroll lanes that do not fit"],
      ["Wheel over an axis", "Zoom the y axis of that lane"],
      ["Click an axis", "Type the range of that lane"],
      ["Shift+wheel", "Pan x"],
      ["Double-click", "Autoscale every lane and fit x"],
    ],
  },
  measure: {
    menu: "Measure", title: "Measure", kindLabel: "Measurement", traceLabel: "Trace", close: "Close measure panel", readings: "Readings",
    kinds: {
      window: "Window statistics", crossings: "Level crossings", edge: "Edge: rise, overshoot, settling", pulse: "Period, frequency, duty",
      delay: "Delay to a second trace", response: "Frequency response",
    },
    spanCursors: "Span: cursor A {a} to cursor B {b}", spanWindow: "Span: the visible window, {a} to {b}", spanSweep: "Span: the whole sweep; gain at cursor A", said: "{trace}, {label}: {value}",
    reasons: {
      "no-settled-level": "No settled level in the span", "level-not-reached": "Level not reached in this span", "not-reached": "Not reached in this sweep",
      "no-edge": "No edge in this span", "no-span": "No span: widen the window or move the cursors", "no-data": "No data in this span",
    },
    noTrace: "Select a trace first", missingTrace: "Trace missing in this run", needOther: "Choose a second trace",
    windowDefinition: "Mean over the span, trapezoidal. RMS is the square root of the trapezoid of the squares. The integral is trapezoidal.",
    metrics: { min: "Minimum", max: "Maximum", pp: "Peak to peak", mean: "Mean", rms: "RMS", integral: "Integral", atMin: "Minimum at", atMax: "Maximum at" },
    level: "Level", count: "Crossings", guideLevel: "level", levelTyped: "Level {value} (typed)",
    levelTail: "Level {value} (50 % between base and top)", levelHistogram: "Level {value} (50 % between the histogram base and top)",
    levelRange: "Level {value} (halfway between minimum and maximum: no settled level)", levelInput: "Level (empty: 50 %)", badLevel: "Type a number, for example 1.5m",
    crossingDefinition: "Crossing times are interpolated linearly between samples.", stepHint: "N and Shift+N move cursor A to the next and previous crossing.",
    edgeLabel: "Edge", either: "Rising or falling", rising: "rising", falling: "falling", crossingList: "Crossing times", crossingAt: "{edge} at {x}",
    crossingsCount: "{n} {n|crossing|crossings} in the span", crossingsFirst: "The first {n} of {total} crossings",
    edgeDefinition: "Base is the value at the span start. Top: time-weighted median of the span, last 20 %. Settled when that tail stays within top ± {pct} % (settling band). Crossing times are interpolated linearly.",
    histogramDefinition: "Base and top: the two peaks of a time-weighted histogram.",
    base: "Base", top: "Top", amplitude: "Amplitude", rise: "Rise time", fall: "Fall time", overshoot: "Overshoot", undershoot: "Undershoot",
    settling: "Settling time", slew: "Maximum slew rate", notSettled: "Still outside the band at the end of the span",
    noteBase: "value at the span start", noteTop: "time-weighted median of the last 20 % of the span", noteHistogram: "histogram peak",
    noteAmplitude: "base {base}, top {top}", noteTransition: "{low} % ({lowValue}) to {high} % ({highValue}); base {base}, top {top}",
    noteAsked: "thresholds {low} % and {high} %, settling band {pct} %", noteOvershoot: "(max - top) / amplitude; top {top}, amplitude {amp}",
    noteUnsettled: "The tail leaves top ± {pct} %. Move cursor B later or widen the band.",
    noteUndershoot: "(base - min) / amplitude; base {base}, amplitude {amp}", noteSettling: "outside {top} ± {pct} % of {amp}, since the span start", noteAt: "at {x}",
    guideBase: "base", guideTop: "top", guidePercent: "{n} %", guideHalf: "50 %",
    thresholds: "Thresholds", t1090: "10 % and 90 %", t2080: "20 % and 80 %", settleLabel: "Settling band", methodLabel: "Base and top", tail: "Settled tail", histogram: "Histogram",
    pulseDefinition: "Means over the full cycles of the threshold crossings. Times are interpolated linearly.",
    period: "Period", frequency: "Frequency", duty: "Duty", width: "Pulse width", cycles: "Full cycles",
    delayDefinition: "From the first edge of one trace to the other. Each edge at 50 % of its own amplitude.",
    delay: "Delay", delayTo: "Delay to {name}", noteDelay: "{a} crosses {la} at {ta}; {b} crosses {lb} at {tb}", secondTrace: "Second trace",
    responseDefinition: "Phase is unwrapped from the lowest frequency. Phase margin = 180° + φ(f_u) − φ0. Here f_u is the last downward 0 dB crossing. Nothing is extrapolated.",
    noGain: "Select a dB or mag() trace over frequency", noPhase: "Phase margin needs a phase trace", noPhaseFor: "No phase trace belongs to {name}",
    dcGain: "DC gain", noteDc: "{name} at the lowest frequency {f}, the reference", gainAt: "Gain at {f}", noteGainAt: "{name} at cursor A",
    bandwidth: "-3 dB bandwidth", noteBandwidth: "first frequency 3.01 dB under {dc}", unity: "Unity-gain frequency", noteUnity: "the last downward 0 dB crossing",
    zeroDb: "0 dB crossings", noteZeroDb: "every crossing of the sweep", peak: "Peak", sampledPeak: "Sampled peak",
    notePeak: "parabola through the three samples around the maximum (dB over log f)", noteSampledPeak: "the largest sample, not refined",
    phi0: "DC phase φ0", notePhi0Auto: "from the lowest-frequency value of {name}", notePhi0Set: "set with Loop sign; phase from {name}",
    phaseMargin: "Phase margin", notePhaseMargin: "180° + φ(f_u) − φ0. φ0 = {phi0}, φ(f_u) = {at}, f_u = {fu}",
    gainMargin: "Gain margin", noteGainMargin: "gain below 0 dB at f = {f}. There φ(f) − φ0 = −180°.",
    noteNoF180: "φ(f) − φ0 does not reach −180° in this sweep.",
    loopSign: "Loop sign: {sign}", inverting: "inverting (φ0 = ±180°)", noninverting: "non-inverting (φ0 = 0°)", loopAuto: "Loop sign: automatic",
    cmd: {
      panel: "Measure panel", window: "Window statistics", crossings: "Level crossings", rise: "Rise and fall time", overshoot: "Overshoot", settling: "Settling time",
      delay: "Delay between traces", period: "Period, frequency and duty", gain: "Gain at a frequency", bandwidth: "-3 dB bandwidth", unity: "Unity-gain frequency",
      margins: "Gain and phase margin", nextCrossing: "Next crossing", prevCrossing: "Previous crossing", expr: "Add computed trace", fft: "FFT of the selected trace",
      overlay: "Overlay run...", across: "Measure across runs", overlayCsv: "Export overlay CSV", fromMenu: "From the Measure menu",
      notFrequency: "Needs a frequency sweep", notTime: "Needs a curve over time", noLaterCrossing: "No later crossing", noEarlierCrossing: "No earlier crossing", oneTrace: "Needs two traces",
      notTransient: "Needs a transient result", noCandidates: "No other runs to overlay", noRuns: "No overlaid run",
    },
  },
  expr: {
    title: "Computed traces", field: "Expression", placeholder: "v(outp) - v(outn)", add: "Add", close: "Close expression field", listed: "Computed traces",
    hint: "Trace names, numbers like 1.5m and + - * / ^. Functions: abs sqrt log10 db deriv integ.",
    mark: "ƒ", computed: "Computed trace. No source for a computed trace", remove: "Remove", removeNamed: "Remove {name}", tooMany: "At most {n} computed traces",
    errorAt: "Position {n}: {message}", noTrace: "The expression reads no trace", names: "Put a trace name into the expression",
    twoCurves: "Here a signal is two curves: its size and its phase.", didYouMean: "Did you mean {text}?",
    needsPhase: "The size of a sum or a difference needs the phase too. Add a source to the circuit: Ediff diff 0 outp outn 1. Record v(diff) and run again.",
    useThat: "Use this", missing: "Trace {name} is missing",
    errors: {
      empty: "type an expression", "too-long": "the expression is too long", "too-deep": "too many nested parentheses",
      "unexpected-character": "unexpected character", "unexpected-token": "unexpected symbol", "unexpected-end": "the expression ends too early",
      "unknown-trace": "no trace of this name", "bad-number": "not a number",
    },
  },
  overlay: {
    otherAxis: "These runs use different x axes", unreadable: "The file could not be read", computedName: "ƒ {name}",
    noRoom: "Not loaded: needs {needed} of memory, {free} free. Close other waveforms, then choose the run again.",
    overLimit: "Not loaded: the file is over the viewer's limits.",
    pick: "Overlay run", pickHint: "The open file is the reference run.", limit: "Showing {max} of {n} runs", all: "All", none: "None", apply: "Overlay", cancel: "Cancel",
    runs: "Overlaid runs", reference: "{name} (reference)", colourBy: "Colour by", auto: "Automatic: {by}", automatic: "Automatic", byRun: "run", byTrace: "trace",
    removeAll: "Remove overlay", loading: "Loading runs: {n}", worst: "Worst case: {run}. Largest difference from the reference on {name}.",
    runNote: "{run}: {note}", missing: "{run}: {name} is missing", noneOf: "{run} has none of the signals that are shown here",
    only: "Not in the open run, but in {run}: {names}", onlyMore: "Not in the open run, but in {run}: {names} and {n} more",
    compare: "Compare circuit and drawing", compareOn: "Draws {run} over this curve, with a table of both", compareOff: "Takes {run} away again", readout: "Runs at cursor A, {x}", run: "Run", spread: "Spread (max - min)",
    acrossOf: "Across runs: {name}", columns: "Measurements", copy: "Copy", csv: "CSV", closeTable: "Close table", atNote: "Values and gains are read at cursor A, {x}.",
    copied: "Table copied", copyFailed: "Copy failed",
    kinds: {
      atCursor: "Value at A", min: "Minimum", max: "Maximum", mean: "Mean", frequency: "Frequency", gainAt: "Gain at A", bandwidth: "-3 dB bandwidth", unity: "Unity-gain frequency",
      phaseMargin: "Phase margin",
    },
  },
  fft: {
    title: "FFT of {name}", window: "Window", hann: "Hann", rect: "Rectangular", close: "Close FFT", resolution: "Resolution 1/T: {value} ({n} points)",
    fundamental: "Fundamental {f}, amplitude {a}", thd: "THD {value} % over {n} harmonics",
    noThd: {
      flat: "THD: the trace is flat in this span", "no-sine": "THD: no sine fits this short span",
      short: "THD: the span is too short for this window", "no-harmonic": "THD: no harmonic fits below the highest frequency",
    },
    dB: "{value} dB", picture: "Spectrum of {name} in dB, 0 to {f}",
  },
  // W6: saved views, reload in place, export, the handle and the minimal run header.
  view: {
    save: "Save view", saveAt: "A button above the waves, or in the ... menu", revert: "Revert view", revertAt: "In the Export menu, and a button after a change",
    saved: "View saved to {path}", reverted: "Saved view restored", revertedDefault: "Default view restored",
    unsaved: "Unsaved view changes", noProject: "There is no project to save into", newer: "A newer version wrote the saved view", saveFailed: "Could not save the view. {reason}. The file was not changed.",
    updated: "Saved view updated", rejected: "Saved view not applied", mismatch: "Saved view does not match this file",
    rowsMissing: "{n} rows missing", rowMissing: "1 row missing", missingList: "Not in this run: {names}",
  },
  export: {
    menu: "Export", image: "Image (PNG)", copyImage: "Copy image", csv: "CSV (view range)", csvAll: "CSV (whole trace)", copyValues: "Copy values",
    caption: "Caption line", on: "on", off: "off", tooMany: "Too many rows to export (limit 1,000,000)", cut: "Image cut to 8192 px", copyFailed: "Could not copy the image",
    copied: "Image copied", valuesCopied: "Values copied", valuesFailed: "Could not copy the values", saved: "Saved {name}", failed: "Could not export. {reason}",
    time: "Time", delta: "Δ", inMenu: "In the Export menu", noRows: "There is nothing to export", captionText: "{name}  {from} to {to}  timescale {timescale}",
    captionAnalog: "{name}  {x} {from} to {to}", toolbar: "Saved view and export",
  },
  follow: { toggle: "Follow selection", computed: "No source for a computed trace", off: "Cross-probe is not available here" },
  focus: { group: "Failure at {time}", dismiss: "Dismiss", flag: "Failure" },
  header: {
    open: "About this file", title: "{name}", line: "{name} · {span}", size: "Size", producer: "Producer", timescale: "Timescale", span: "Time span",
    signals: "Signals", signalsValue: "{declared} declared, {shown} shown, {aliased} aliased", changes: "Changes", samples: "Samples", corner: "Corner", loadTime: "Load time", raw: "Show raw output", gtkwave: "Open in GTKWave", unknown: "-",
  },
  native: { close: "Close" },
  failure: { open: "Open waveform at failure", banner: "Failed at {time}: {message}", noTime: "No failure time in the log: {message}", stopped: "Run stopped at {time}", fromMessage: "{message} (time from message)" },
} as const;

/** A count with its noun: `2 signals`, `1 signal`. */
export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}
