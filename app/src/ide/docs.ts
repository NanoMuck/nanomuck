import { useSyncExternalStore } from "react";

/**
 * The page an (i) popover opens for the rest of an explanation (specification section 3: at most 40 words in the popover,
 * the remainder in the documentation). The documentation is the repository's docs/ folder. The pages named here are bundled
 * with the app and shown by its own reader (components/DocsReader.tsx): there is no published site, the repository is
 * private, and the desktop window cannot open a link elsewhere. Pages are named here, never as free strings in a
 * component, so a test can check that every page exists and is bundled.
 */
export const DOC_PAGES = {
  analogWorkbench: "user-guide/ANALOG_WORKBENCH.md",
  asicFlow: "user-guide/ASIC_FLOW.md",
  buildPerformance: "BUILD_PERFORMANCE.md",
  buildSettings: "BUILD_SETTINGS.md",
  characterization: "characterization-and-signoff.md",
  coupons: "THIN_FILM_COUPONS.md",
  designRepair: "user-guide/DESIGN_REPAIR.md",
  designSuite: "user-guide/DESIGN_SUITE.md",
  examples: "user-guide/EXAMPLES.md",
  experiments: "EXPERIMENTS.md",
  firstChip: "FIRST_CHIP.md",
  firstRun: "user-guide/FIRST_RUN.md",
  fpgaToAsic: "FPGA_TO_ASIC.md",
  inferenceLab: "INFERENCE_LAB.md",
  install: "user-guide/INSTALL.md",
  learning: "user-guide/LEARNING.md",
  localTrust: "LOCAL_TRUST.md",
  microfabrication: "MICROFABRICATION.md",
  mnt: "mnt/README.md",
  mntCourse: "mnt/COURSE.md",
  openEvidence: "user-guide/OPEN_EVIDENCE.md",
  padsAndBlocks: "user-guide/PADS_AND_BLOCKS.md",
  pdks: "PDKS.md",
  projects: "user-guide/PROJECTS.md",
  rtlToGds: "RTL_TO_GDS.md",
  runReview: "WORKSPACE_AND_RUN_REVIEW.md",
  runtimeSetup: "user-guide/RUNTIME_SETUP.md",
  simulation: "user-guide/SIMULATION.md",
  tinyTapeout: "TINYTAPEOUT.md",
  toolchainPinning: "TOOLCHAIN_PINNING.md",
  troubleshooting: "user-guide/TROUBLESHOOTING_TOOLS.md",
  troubleshootingAll: "TROUBLESHOOTING.md",
  updates: "UPDATES.md",
  waferSpace: "WAFER_SPACE.md",
  waveforms: "user-guide/WAVEFORMS.md",
  workspace: "user-guide/WORKSPACE.md",
} as const;

export type DocPage = keyof typeof DOC_PAGES;

/** One loader per page above, each its own chunk of the build: a page is read only when somebody opens it. */
const SOURCES: Record<DocPage, () => Promise<{ default: string }>> = {
  analogWorkbench: () => import("../../../docs/user-guide/ANALOG_WORKBENCH.md?raw"),
  asicFlow: () => import("../../../docs/user-guide/ASIC_FLOW.md?raw"),
  buildPerformance: () => import("../../../docs/BUILD_PERFORMANCE.md?raw"),
  buildSettings: () => import("../../../docs/BUILD_SETTINGS.md?raw"),
  characterization: () => import("../../../docs/characterization-and-signoff.md?raw"),
  coupons: () => import("../../../docs/THIN_FILM_COUPONS.md?raw"),
  designRepair: () => import("../../../docs/user-guide/DESIGN_REPAIR.md?raw"),
  designSuite: () => import("../../../docs/user-guide/DESIGN_SUITE.md?raw"),
  examples: () => import("../../../docs/user-guide/EXAMPLES.md?raw"),
  experiments: () => import("../../../docs/EXPERIMENTS.md?raw"),
  firstChip: () => import("../../../docs/FIRST_CHIP.md?raw"),
  firstRun: () => import("../../../docs/user-guide/FIRST_RUN.md?raw"),
  fpgaToAsic: () => import("../../../docs/FPGA_TO_ASIC.md?raw"),
  inferenceLab: () => import("../../../docs/INFERENCE_LAB.md?raw"),
  install: () => import("../../../docs/user-guide/INSTALL.md?raw"),
  learning: () => import("../../../docs/user-guide/LEARNING.md?raw"),
  localTrust: () => import("../../../docs/LOCAL_TRUST.md?raw"),
  microfabrication: () => import("../../../docs/MICROFABRICATION.md?raw"),
  mnt: () => import("../../../docs/mnt/README.md?raw"),
  mntCourse: () => import("../../../docs/mnt/COURSE.md?raw"),
  openEvidence: () => import("../../../docs/user-guide/OPEN_EVIDENCE.md?raw"),
  padsAndBlocks: () => import("../../../docs/user-guide/PADS_AND_BLOCKS.md?raw"),
  pdks: () => import("../../../docs/PDKS.md?raw"),
  projects: () => import("../../../docs/user-guide/PROJECTS.md?raw"),
  rtlToGds: () => import("../../../docs/RTL_TO_GDS.md?raw"),
  runReview: () => import("../../../docs/WORKSPACE_AND_RUN_REVIEW.md?raw"),
  runtimeSetup: () => import("../../../docs/user-guide/RUNTIME_SETUP.md?raw"),
  simulation: () => import("../../../docs/user-guide/SIMULATION.md?raw"),
  tinyTapeout: () => import("../../../docs/TINYTAPEOUT.md?raw"),
  toolchainPinning: () => import("../../../docs/TOOLCHAIN_PINNING.md?raw"),
  troubleshooting: () => import("../../../docs/user-guide/TROUBLESHOOTING_TOOLS.md?raw"),
  troubleshootingAll: () => import("../../../docs/TROUBLESHOOTING.md?raw"),
  updates: () => import("../../../docs/UPDATES.md?raw"),
  waferSpace: () => import("../../../docs/WAFER_SPACE.md?raw"),
  waveforms: () => import("../../../docs/user-guide/WAVEFORMS.md?raw"),
  workspace: () => import("../../../docs/user-guide/WORKSPACE.md?raw"),
};

/** Every page with a short name, in the groups of the reader's list "All pages". */
export const DOC_GROUPS: readonly { name: string; pages: readonly (readonly [DocPage, string])[] }[] = [
  { name: "Start here", pages: [["firstRun", "First run"], ["install", "Install, upgrade, remove"], ["learning", "Learn the IDE, first gates"], ["examples", "Examples"], ["firstChip", "Build your first chip"]] },
  { name: "The window and your projects", pages: [["workspace", "The window"], ["projects", "Projects"], ["runReview", "Panels and run review"]] },
  { name: "Digital design", pages: [["simulation", "Simulation"], ["waveforms", "Waveforms"], ["asicFlow", "ASIC flow"], ["buildSettings", "Build settings"], ["rtlToGds", "From RTL to GDS"], ["padsAndBlocks", "Pads, memories and blocks"], ["designRepair", "Improve design"],
    ["openEvidence", "Open evidence"], ["experiments", "Build experiments"], ["buildPerformance", "Build speed"], ["characterization", "Characterization and signoff"], ["fpgaToAsic", "From FPGA to ASIC"], ["designSuite", "Design suite"], ["inferenceLab", "Inference lab"]] },
  { name: "Analog, micro and nano", pages: [["analogWorkbench", "Analog workbench"], ["mnt", "MNT workbench"], ["mntCourse", "Course: micro and nano"], ["microfabrication", "Microfabrication"], ["coupons", "Resistor test coupons"]] },
  { name: "Have a chip made", pages: [["pdks", "Process nodes (PDKs)"], ["tinyTapeout", "Tiny Tapeout"], ["waferSpace", "wafer.space"]] },
  { name: "This PC and help", pages: [["troubleshootingAll", "Troubleshooting"], ["troubleshooting", "Repair and diagnostics"], ["runtimeSetup", "Runtime setup"], ["toolchainPinning", "Fixed tool versions"], ["updates", "Updates"], ["localTrust", "Access token and local trust"]] },
];

/** The text of a page, as shipped with this build. */
export const loadDoc = (page: DocPage): Promise<string> => SOURCES[page]().then(module => module.default);

/** Where a link written in a page leads: another bundled page, a file that is only in the repository, or the web. */
export type DocLink =
  | { kind: "page"; page: DocPage; anchor?: string }
  | { kind: "file"; path: string }
  | { kind: "web"; url: string };

export function resolveDocLink(from: DocPage, href: string): DocLink {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return { kind: "web", url: href };
  const [target, anchor] = href.split("#", 2);
  if (!target) return { kind: "page", page: from, anchor };
  const parts = `docs/${DOC_PAGES[from]}`.split("/").slice(0, -1);
  for (const part of target.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  const path = parts.join("/");
  const page = (Object.keys(DOC_PAGES) as DocPage[]).find(name => `docs/${DOC_PAGES[name]}` === path);
  return page ? { kind: "page", page, anchor } : { kind: "file", path };
}

/**
 * The commands that the guides send one to the search box for ("Search (Ctrl+Shift+P) for **X**"), by the name in the page. The reader
 * draws a button beside them. Only commands that open something: a run, a build or a terminal is started by the person.
 */
export const DOC_GO: Readonly<Record<string, string>> = {
  "ASIC flow": "view.flow-open",
  "Add another test…": "run.addTest",
  "Build experiments": "run.experiments",
  "Change the test…": "run.editTest",
  "Characterization & signoff": "tools.characterization",
  "Chip & pads": "tools.chip",
  "Chip project guide": "tools.guide",
  "Design suite": "tools.suite",
  "Diagnostics bundle for a bug report": "tools.diagnostics-bundle",
  "Improve design": "view.design-health",
  "Inspect ASIC run steps": "run.steps",
  "Learn the IDE": "help.learn",
  "Memory, SRAM, macro or finished block": "tools.blocks",
  "Microfabrication process": "tools.microfabrication",
  "Problems & run history": "view.problems",
  "Process nodes": "tools.nodes",
  "Project settings": "project.settings",
  "RTL to GDS pipeline": "view.pipeline-open",
  "Runtime setup": "tools.runtime",
  "Setup readiness": "tools.readiness",
  "Tiny Tapeout target": "tools.tinytapeout",
  "wafer.space target": "tools.waferspace",
};
/** What a link to a command begins with, in the text that the reader draws; no page is written with it. */
export const DOC_COMMAND = "command:";
/** The text of a page with a link at each command of the list above. */
export const withOpenButtons = (text: string): string => text.replace(/(Ctrl\+Shift\+P`?\)?\s+for\s+)(\*\*([^*]+)\*\*)/g,
  (all, before: string, bold: string, name: string) => Object.hasOwn(DOC_GO, name) ? `${before}[${bold}](${DOC_COMMAND}${DOC_GO[name]})` : all);

/** How far each page was read, as long as the window is open: a guide is closed to do a step, and opened again to go on. */
const readTo = new Map<DocPage, number>();
export const docReadTo = (page: DocPage): number => readTo.get(page) ?? 0;
export const keepDocReadTo = (page: DocPage, top: number): void => { readTo.set(page, top); };

/** A page somebody asked to read. The id tells two requests for the same page apart. */
export interface DocRequest { id: number; page: DocPage }

let request: DocRequest | null = null;
let asked = 0;
const listeners = new Set<() => void>();
function announce(next: DocRequest | null): void {
  request = next;
  for (const listener of [...listeners]) listener();
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** Show a documentation page in the app, over whatever is open. */
export const openDoc = (page: DocPage): void => announce({ id: ++asked, page });
export const closeDoc = (): void => announce(null);
export const useDocRequest = (): DocRequest | null => useSyncExternalStore(subscribe, () => request, () => null);
