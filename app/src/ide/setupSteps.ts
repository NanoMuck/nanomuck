import type { RuntimeSetupState } from "../types";

/**
 * What a person can know about a setup from its record: which steps this run has, which one works now, what it does in it, and how it
 * ended. The two setup scripts (runtime/windows) write the record; they name what they do, and this says it in plain words. No React here.
 */
export type StepState = "done" | "running" | "waiting";
export interface SetupStep { label: string; state: StepState }
export interface SetupProgress {
  /** Only the steps that this run has. */
  steps: SetupStep[];
  /** The number of the step that works now, from 1. */
  current: number;
  done: number;
  /** What it does in that step, in one sentence. */
  now: string;
}

const ORDER = ["starting", "installing_wsl", "installing_distribution", "installing_toolchain", "verifying"] as const;
export const setupIsActive = (state: RuntimeSetupState | null | undefined): boolean => Boolean(state && (ORDER as readonly string[]).includes(state.status));

/** The person's own part: setup waits until Windows has an answer. */
const PERMISSION = /^Waiting for Windows administrator approval/;
export const asksPermission = (state: RuntimeSetupState): boolean => state.status === "starting" && PERMISSION.test(state.detail);

const CHIP_TOOLS = "OpenROAD, KLayout, Magic and the other tools for chip builds";
interface Run { tools: boolean; sky130: boolean }

/** The parts of the Linux script (provision-eda.sh), in its order. */
const PARTS: { name: RegExp; words: (run: Run) => string; when?: (run: Run) => boolean }[] = [
  { name: /^Installing base packages/, words: () => "the basic Linux programs" },
  { name: /^Installing Nix/, words: () => "Nix, the program that downloads the chip tools" },
  { name: /^Downloading LibreLane [\d.]+$/, words: () => "LibreLane, the program that builds chips" },
  { name: /SKY130 PDK$/, when: run => run.sky130, words: () => `${CHIP_TOOLS}, then SKY130, the data of the chip factory. This is a big download` },
  { name: /^Downloading CACE/, words: () => "CACE, the program that tests analog circuits" },
  // The first command that needs the tools of LibreLane downloads them: with SKY130 that was its part, without it this is the one.
  { name: /^Installing OpenROAD, KLayout/, words: run => run.sky130 ? "making sure that a cleanup of Linux keeps these tools" : `${CHIP_TOOLS}. This is a big download` },
  { name: /^Installing Xschem, ngspice/, words: () => "Xschem, ngspice and the other tools for analog circuits. This can be a big download" },
];
const WORDS: [RegExp, (run: Run) => string][] = [
  [/^Requesting administrator approval/, () => "Setup starts."],
  [/^Checking WSL/, () => "Windows is asked whether WSL works, its part that runs Linux programs. This can take a minute."],
  [PERMISSION, () => "Windows asks for your permission."],
  [/^Installing Windows Subsystem/, () => "Windows turns on WSL, its part that runs Linux programs."],
  [/^Updating WSL/, () => "Windows updates WSL, its part that runs Linux programs."],
  [/^Downloading Ubuntu/, () => "The chip tools run in this small Linux system. Setup downloads it and puts it into its folder."],
  [/^(Installing LibreLane, OpenROAD|Configuring the managed Linux)/, () => "Linux starts."],
  [/^(Toolchain provisioning complete|Managed Linux runtime configured)/, () => "Linux is set up."],
  [/^Restarting WSL/, () => "Linux starts again."],
  [/^Verifying the managed/, run => run.tools ? "Each chip tool is started once, to see that it answers." : "Linux is started once, to see that it works."],
  [/^All tools answered/, () => "Every tool has answered."],
];

function doingNow(detail: string, run: Run): string {
  const parts = run.tools ? PARTS.filter(part => !part.when || part.when(run)) : PARTS.slice(0, 1);
  const at = parts.findIndex(part => part.name.test(detail));
  if (at >= 0) {
    const words = `${parts[at].words(run)}.`;
    return parts.length > 1 ? `Part ${at + 1} of ${parts.length}: ${words}` : words[0].toUpperCase() + words.slice(1);
  }
  return WORDS.find(([name]) => name.test(detail))?.[1](run) ?? PARTS.find(part => part.name.test(detail))?.words(run).concat(".") ?? detail;
}

/** Null when no setup works. */
export function setupProgress(state: RuntimeSetupState | null | undefined): SetupProgress | null {
  if (!state || !setupIsActive(state)) return null;
  // The plan of the run is in its record. Without one nobody knows what is left out, so nothing is.
  const plan = state.commands, last = plan.at(-1) ?? [];
  const run: Run = { tools: !last.includes("--minimal"), sky130: !last.includes("--minimal") && !last.includes("--no-sky130") };
  // A Linux system from an earlier name of the program is used as it is: then the record has that name and the plan another one.
  const download = plan.find(command => command.includes("--location"));
  const ubuntu = !plan.length || state.status === "installing_distribution" || Boolean(download && download[download.indexOf("--name") + 1] === state.distributionName);
  const phases = ORDER.filter(phase => phase !== "installing_distribution" || ubuntu);
  const at = phases.indexOf(state.status as typeof ORDER[number]);
  const labels: Record<typeof ORDER[number], string> = {
    starting: "Check Windows",
    installing_wsl: `Turn on or update WSL${!state.wslInstalled && at <= 1 ? " (may need a restart)" : ""}`,
    installing_distribution: "Download Ubuntu, the Linux system",
    installing_toolchain: run.tools ? "Install the chip tools" : "Set up Linux, without the chip tools",
    verifying: run.tools ? "Check everything" : "Check that Linux starts",
  };
  return { steps: phases.map((phase, index) => ({ label: labels[phase], state: index < at ? "done" : index === at ? "running" : "waiting" })), current: at + 1, done: at, now: doingNow(state.detail, run) };
}

/** Longer than the 90 seconds that the check of WSL may take, the longest wait of setup that is no download. */
export const QUIET_MS = 2 * 60_000;
/** As long as the service waits before it calls a setup interrupted that nothing is heard of (INTERRUPTED_AFTER in runtime/setup.py). The
 * script itself may wait ten minutes for Ubuntu's own update, so nothing before that is worth a look. */
export const LOOK_MS = 30 * 60_000;
/** How long nothing came: null while that is nothing special, "quiet" when it is still normal, "look" from when on it is worth looking. */
export function silence(state: RuntimeSetupState, now: Date = new Date()): "quiet" | "look" | null {
  const ms = asksPermission(state) ? NaN : now.getTime() - Date.parse(state.updatedAt);
  return ms >= LOOK_MS ? "look" : ms >= QUIET_MS ? "quiet" : null;
}

/** "3 min" of a run that started at `since`; null when this service did not start it. */
export function elapsed(since: string | null | undefined, now: Date = new Date()): string | null {
  const minutes = since ? Math.floor((now.getTime() - new Date(since).getTime()) / 60_000) : NaN;
  if (!Number.isFinite(minutes) || minutes < 0) return null;
  return minutes < 1 ? "less than a minute" : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** Nix writes a warning for each download that it tries once more. That is no error: setup goes on. */
const RETRY = /retrying in/i;
/** So long the tries may go on before the connection is worth a look. Nix itself gives a file up after five tries of 15 seconds. */
export const RETRY_LONG_MS = 3 * 60_000;
export const lastLine = (logs: string[]): string | undefined => logs.filter(line => line.trim()).at(-1);
export const triesAgain = (line: string | undefined): boolean => RETRY.test(line ?? "");
/** From the first of such lines to the last one, while one follows the other. */
export interface Tries { since: number; last: number }
/** Two lines with a quiet time between them are no long trying: after the first one no try had failed for that long. */
export function retries(before: Tries | null, state: RuntimeSetupState): Tries | null {
  if (!triesAgain(lastLine(state.logs))) return null;
  const last = Date.parse(state.updatedAt);
  return { since: before && last - before.last < QUIET_MS ? before.since : last, last };
}
/** What such a line means. `ms`: from the first of them to this one. */
export function retryWords(line: string, ms: number): string {
  const what = /timeout|timed out/i.test(line) ? "The download server did not answer in time." : "A download did not work at once.";
  return `${what} Setup tries again by itself.${ms >= RETRY_LONG_MS ? " It has tried for some minutes now: look at the internet connection. Another network can help." : ""}`;
}

export interface SetupEnd {
  tone: "ok" | "warn" | "bad";
  /** What is missing after a setup that ended well: "ready, but ...". */
  but?: string;
  /** For the main window, when the setup window is closed. */
  message: string;
}
/** How a setup ended, from its own last word. Null: it did not, or the setup window opens for it by itself (after the restart). */
export function setupEnd(state: RuntimeSetupState): SetupEnd | null {
  if (state.status === "failed") return { tone: "bad", message: "Runtime setup has stopped before it was finished. Open it to see why, and to go on." };
  if (state.status === "reboot_required" && !state.windowsRestarted) return { tone: "warn", message: "Windows must restart before runtime setup can go on. Choose Restart, not Shut down. Then open NanoMuck again." };
  if (state.status !== "ready") return null;
  if (/^Digital design is ready\./.test(state.detail)) return { tone: "warn", but: "the tools for analog circuits are missing", message: "Runtime setup is finished, but the tools for analog circuits are missing. Digital projects run." };
  if (/^The Linux environment is ready\. The design tools were not/.test(state.detail)) return { tone: "warn", but: "without the chip tools", message: "Runtime setup is finished, but without the chip tools, as you chose." };
  return { tone: "ok", message: "Runtime setup is finished. The chip tools are ready." };
}
