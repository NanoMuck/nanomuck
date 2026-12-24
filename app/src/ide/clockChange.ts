import { api } from "../api/client";
import type { ClockSource, ProjectInfo } from "../types";
import { ask } from "./ask";

/** What stands in the timing file of a project (daemon/nanomuckd/timing_file.py). */
export interface TimingFile {
  file: string | null;
  /** The next chip build reads it. */
  used: boolean;
  clock: ClockSource | null; settingsNs: number | null;
  /** The settings and the file name different periods. */
  two: { settingsNs: number; fileNs: number; file: string; line: number } | null;
  /** Which of the two counts for what, in one sentence. */
  which: string;
  /** The file with the wanted period. `rows`: the clock line as it is and as it will be, then the comment above it. `outside`: it also has times outside the chip. */
  change: { line: number; text: string; rows: { now: string; new: string }[]; outside: boolean; /** Words of the person beside the clock line that keep the old period. */ comments?: { line: number; said: string }[] } | null;
  /** Why the line is left to the person. */
  why: string | null; lineText: string | null;
  /** `has` is null when the file has more commands than its plain lines. `usual` is null when the value of this process is not known here. */
  limits: { id: string; words: string; usual: string | null; has: boolean | null }[];
}

type Descriptor = ProjectInfo["descriptor"];
type Offer = { label: string; run: () => void };
/** What the window gives: the open editor, its order of saves, and the settings. */
export interface ClockHost {
  /** The project that is open now. */
  project: () => ProjectInfo | null;
  /** The file as it stands in the editor and as it was saved last; null when another file is open. */
  open: (root: string, path: string) => { text: string; saved: string } | null;
  /** Another text for the open file, as one step that Ctrl+Z takes back. `saved`: what is on disk, when that is not the same. */
  show: (text: string, saved?: string) => void;
  /** One save after the other. */
  inTurn: <T>(work: () => Promise<T>) => Promise<T>;
  saveSettings: (owner: ProjectInfo, descriptor: Descriptor) => Promise<ProjectInfo>;
  /** The window shows the project with these settings. */
  applied: (project: ProjectInfo) => void;
  goTo: (file: string, line: number) => void;
  tell: (text: string, next?: Offer) => void;
  warn: (text: string) => void;
}

/** The person left the clock as it is. The message says what that means; nothing is wrong. */
export class ClockKept extends Error {}

const periodOf = (descriptor: Descriptor) => descriptor.asic?.clock?.periodNs;
export const withPeriod = (descriptor: Descriptor, periodNs: number): Descriptor => ({ ...descriptor, asic: { ...descriptor.asic!, clock: { ...descriptor.asic!.clock, periodNs } } });
const said = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);

interface Seen { held: { text: string; saved: string } | null; disk: string | null; text: string | null; found: TimingFile }
async function look(host: ClockHost, owner: ProjectInfo, file: string, periodNs?: number): Promise<Seen> {
  const held = host.open(owner.root, file);
  const disk = held ? held.saved : await api.readFile(owner.root, file).catch(() => null);
  const text = held?.text ?? disk;
  return { held, disk, text, found: await api.timingFile(owner.descriptorPath, periodNs, text ?? undefined) };
}

const place = (found: TimingFile) => `${found.file}${found.clock?.line ? `, line ${found.clock.line}` : ""}`;
const rowsOf = (found: TimingFile) => found.change!.rows.flatMap((row, at) => at ? [`The comment above it, new: ${row.new}`] : [`${place(found)}, now: ${row.now}`, `${place(found)}, new: ${row.new}`]);
/** Only when the file changes: a comment that names the old clock is wrong then. */
const comments = (found: TimingFile) => (found.change?.comments ?? []).map(({ line, said }) => ` The comment in line ${line} still says ${said}. Change it by hand.`).join("");
const besides = ({ found, held }: Seen) => [
  found.change?.outside ? " The file also sets the times outside the chip (input and output delay). They stay as they are: check them for the new clock." : "",
  held && held.text !== held.saved ? ` ${found.file} has text that is not saved. It is saved with this change.` : ""].join("");

/** Writes the file, then the settings. When the settings cannot be saved, the file is put back. */
async function writeBoth(host: ClockHost, owner: ProjectInfo, descriptor: Descriptor, seen: Seen): Promise<ProjectInfo> {
  const { held, disk, text, found } = seen, file = found.file!, next = found.change!.text, before = periodOf(owner.descriptor), after = periodOf(descriptor)!;
  if (host.open(owner.root, file)?.text !== held?.text) throw new ClockKept(`${file} was changed while the question was open, so nothing was saved. Try again.`);
  if (disk === null) throw new ClockKept(`${file} could not be read, so nothing was saved. Try again.`); // without the old text the service would not compare
  const write = async (to: string, from: string, shown = to) => {
    await host.inTurn(() => api.writeFile(owner.root, file, to, from));
    if (host.open(owner.root, file)) host.show(shown, to);
  };
  await write(next, disk);
  let saved = owner;
  if (JSON.stringify(descriptor) !== JSON.stringify(owner.descriptor)) {
    try { saved = await host.saveSettings(owner, descriptor); }
    catch (reason) {
      try { await write(disk, next, text!); }
      catch { throw new Error(`${said(reason)} The clock in ${file} is changed already: the file says ${after} ns, the settings do not.`); }
      throw reason;
    }
  }
  const undo = async () => {
    try {
      const now = host.project(), open = host.open(owner.root, file);
      if (now?.descriptorPath !== owner.descriptorPath) throw new Error("Open that project again first.");
      if (open && open.text !== next) throw new Error(`${file} was changed since. Change the clock there.`);
      if (before !== undefined && before !== after) host.applied(await host.saveSettings(now, withPeriod(now.descriptor, before)));
      await write(text!, next);
      host.tell(`The clock is as it was before, in the settings and in ${file}.`);
    } catch (reason) { host.warn(`The clock was not changed back everywhere. ${said(reason)}`); }
  };
  host.tell(`The clock is ${after} ns in the settings and in ${file}. Build again to get a chip with it.`, { label: "Undo", run: () => void undo() });
  return saved;
}

/**
 * Saves settings. When they change the period of the clock and the timing file of the project sets it too, both change, after the
 * person has seen the line as it is and as it will be. `sure`: the person asked for this period, also when the settings have it already.
 */
export async function saveWithClock(host: ClockHost, owner: ProjectInfo, descriptor: Descriptor, sure = false): Promise<ProjectInfo> {
  const old = periodOf(owner.descriptor), now = periodOf(descriptor), file = descriptor.asic?.sdc;
  if (now === undefined || !file || file !== owner.descriptor.asic?.sdc || (now === old && !sure)) return host.saveSettings(owner, descriptor);
  const seen = await look(host, owner, file, now), { found } = seen;
  if (!found.used || found.clock?.source !== "sdc" || found.clock.periodNs === now) return now === old ? owner : host.saveSettings(owner, descriptor);
  const kept = new ClockKept(`Nothing was saved. The clock stays as it is${old === undefined ? "" : `: ${old} ns in the settings`}.`);
  if (found.change) {
    const answer = await ask({ title: `Change the clock to ${now} ns?`, yes: now === old ? "Change the file" : "Change both",
      message: `The clock stands in the settings and in ${file}. The layout and the timing checks take it from the file${now === old ? `. The settings say ${now} ns already.` : ", so both change."}${comments(found)}${besides(seen)}`,
      list: [...(now === old ? [] : [`Settings: ${old} ns becomes ${now} ns.`]), ...rowsOf(found)] });
    if (answer !== "yes") throw kept;
    return writeBoth(host, owner, descriptor, seen);
  }
  const answer = await ask({ title: "The timing file sets its own clock", yes: "Open the file", other: now === old ? undefined : "Change only the settings",
    message: `The layout and the timing checks take the clock from ${place(found)}. NanoMuck does not change it there. ${found.why ?? ""} Change it by hand${now === old ? "" : ": the settings alone change only how the gates are made"}. To open the file, this change of the settings is left out.`,
    list: found.lineText ? [found.lineText] : undefined });
  if (answer === "other") return host.saveSettings(owner, descriptor);
  if (answer === "yes") host.goTo(file, found.clock.line ?? 1);
  throw kept;
}

/** "Use 12.9 ns" beside a chip that is too slow: this period in every place that sets the clock. */
export async function setClock(host: ClockHost, owner: ProjectInfo, periodNs: number): Promise<void> {
  let told = false;
  host.applied(await saveWithClock({ ...host, tell: (...words) => { told = true; host.tell(...words); } }, owner, withPeriod(owner.descriptor, periodNs), true));
  if (!told) host.tell(`The clock in the settings is ${periodNs} ns now.`);
}

/** The settings and the timing file name different periods: the person chooses the one that counts, and the other place gets it. */
async function makeEqual(host: ClockHost, owner: ProjectInfo, seen: Seen): Promise<ProjectInfo | null> {
  const { found } = seen, { settingsNs, fileNs, file, line } = found.two!;
  const answer = await ask({ title: "Which clock shall the chip have?", message: `The other place gets the same number.${besides(seen)}`,
    list: [found.change ? `${settingsNs} ns: ${rowsOf(found).slice(1).join(" ")}${comments(found)}` : `${settingsNs} ns: change it by hand in ${place(found)}. ${found.why ?? ""}`, `${fileNs} ns: the settings change from ${settingsNs} ns to ${fileNs} ns.`],
    yes: found.change ? `Take ${settingsNs} ns` : "Open the file", other: `Take ${fileNs} ns` });
  if (answer === "no") return null;
  if (answer === "other") return host.saveSettings(owner, withPeriod(owner.descriptor, fileNs));
  if (!found.change) { host.goTo(file, line); return null; }
  return writeBoth(host, owner, owner.descriptor, seen);
}

const differing = async (host: ClockHost, owner: ProjectInfo): Promise<Seen | null> => {
  const file = owner.descriptor.asic?.sdc;
  if (!file) return null;
  const seen = await look(host, owner, file, periodOf(owner.descriptor));
  return seen.found.two ? seen : null;
};

/** "Make the clocks equal", from Problems and from the timing file. */
export async function equalClocks(host: ClockHost, owner: ProjectInfo): Promise<void> {
  const seen = await differing(host, owner);
  if (!seen) return host.tell("The settings and the timing file have the same clock now.");
  const next = await makeEqual(host, owner, seen);
  if (next) host.applied(next);
}

/** Pairs of periods that the person builds as they are, until the window closes. */
const left = new Set<string>();
/** Before a build: null when nothing is to be asked, else the question, whose answer is true when the build can start. Both numbers have to be
 * known and different, and a service without an answer stops nothing. */
export async function clocksBeforeBuild(host: ClockHost, owner: ProjectInfo): Promise<(() => Promise<boolean>) | null> {
  const seen = await differing(host, owner).catch(() => null);
  return seen && !left.has(pair(owner, seen)) ? () => askBeforeBuild(host, owner, seen) : null;
}
const pair = (owner: ProjectInfo, { found: { two } }: Seen) => `${owner.descriptorPath}|${two!.settingsNs}|${two!.fileNs}`;
async function askBeforeBuild(host: ClockHost, owner: ProjectInfo, seen: Seen): Promise<boolean> {
  const two = seen.found.two!, answer = await ask({ title: "Two different clocks", message: `${seen.found.which} For one clock everywhere, make them equal first.`,
    list: [`Settings: ${two.settingsNs} ns`, `${two.file}, line ${two.line}: ${two.fileNs} ns`], yes: "Make the clocks equal", other: "Build as it is" });
  if (answer === "no") return false;
  if (answer === "other") { left.add(pair(owner, seen)); return true; }
  const next = await makeEqual(host, owner, seen);
  if (next) host.applied(next);
  return next !== null;
}
/** For the tests: a new window has no such pairs. */
export const forgetPairs = () => left.clear();
