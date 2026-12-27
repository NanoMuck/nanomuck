import { ask } from "./ask";
import { letGo, openForms, type OpenForm } from "./unsaved";

/** The panel whose forms hold the settings of a chip build: ASIC flow. */
const PANEL = "flow";
/** What starts: its name, and the word on the buttons. */
const STARTS = { build: "Build", check: "Check", experiment: "Start" } as const;
export interface BuildStart {
  /** Left out: a build. */
  what?: keyof typeof STARTS;
  /** One block of the chip is built. It has its own clock and size, so only some settings of the panel reach it. */
  block?: boolean;
  /** The chip with the settings that the project has is built already, and no file has changed since. */
  built?: boolean;
  /** Brings the panel to the front. */
  open: () => void;
  /** Adds a sentence to what the window has just said about a save that did not work. */
  add: (sentence: string) => void;
}
type Form = OpenForm & { id: string };
const formsFor = (start: BuildStart): Form[] => openForms(PANEL).filter(form => !start.block || form.block);
/** "Clock period" of "Clock period: 12 ns instead of 10 ns". */
const nameIn = (line: string) => line.split(": ", 1)[0]!;

/** Before a chip build: null when the project holds every setting that it reads, else the question about the others. Its answer is true when
 * the build can start. */
export const settingsBeforeBuild = (start: BuildStart): (() => Promise<boolean>) | null => formsFor(start).length ? () => askFirst(start) : null;

async function askFirst(start: BuildStart): Promise<boolean> {
  const { what = "build", built, open } = start, press = STARTS[what];
  const forms = formsFor(start), wrong = forms.find(form => form.mistake), wait = forms.find(form => form.wait)?.wait;
  // Of a field with a mistake only the mistake is said: the form still has the number from before.
  const list = forms.flatMap(form => form.mistake ? [form.mistake, ...form.changes.filter(line => nameIn(line) !== nameIn(form.mistake!))] : form.changes), one = list.length === 1;
  const without = `${press} without ${one ? "it" : "them"}`;
  const message = [`In ASIC flow, ${one ? "this setting is" : "these settings are"} changed but not applied. The ${what} would use the old ${one ? "value" : "values"}.`,
    built && `The chip with the old ${one ? "value" : "values"} is built already.`,
    wait ? `${wait}. You can apply ${one ? "it" : "them"} when it has ended.` : wrong && "A field has a mistake. Correct it first, then you can apply the changes."].filter(Boolean).join(" ");
  const answer = await ask({ title: `Use your changes in this ${what}?`, message, list, no: "Go back",
    ...(wait ? { yes: without } : { yes: wrong ? "Show the field" : `Apply and ${press.toLowerCase()}`, other: without }) });
  if (answer === "no") return false;
  if (answer === "other" || wait) return true;
  if (!wrong) return applyAll(start, what);
  await new Promise(resolve => setTimeout(resolve)); // the question gives the focus back first
  open();
  await new Promise(resolve => setTimeout(resolve)); // and so does a dialog that `open` closes
  wrong.show();
  return false;
}

/** One form after the other: each of them saves the whole project as it was last drawn, so the next one waits until this one has let go. */
async function applyAll(start: BuildStart, what: string): Promise<boolean> {
  const into: string[] = [];
  const halfWay = () => `${into.length ? `Already in the project: ${into.join(", ")}. The rest is not, and no` : "No"} ${what} was started.`;
  for (const { id } of formsFor(start).sort((a, b) => Number(b.asks ?? false) - Number(a.asks ?? false))) {
    const form = formsFor(start).find(item => item.id === id);
    if (!form) continue;
    const names = form.changes.map(nameIn);
    if (await form.apply() === false) { start.add(halfWay()); return false; }
    if (!await letGo(id)) throw new Error(into.length ? `${halfWay()} Look at the settings in ASIC flow.` : "The changes in ASIC flow are not in the project, so nothing was started. Look at them there.");
    into.push(...names);
  }
  return true;
}

/** The field that a sentence about a mistake begins with: "Clock period: Write a number, for example 10." */
export const fieldOf = (page: ParentNode | null, sentence: string | null | undefined): HTMLElement | undefined =>
  [...page?.querySelectorAll<HTMLElement>("input[aria-label]") ?? []].find(field => sentence?.startsWith(field.getAttribute("aria-label")!));

/** Puts the cursor in a field. Its panel can stand behind another tab: then the page is there some frames after it was asked for. A field
 * that is switched off is only shown. */
export function leadTo(field: HTMLElement | null | undefined, frames = 60): void {
  if (!field) return;
  const group = field.closest("details");
  if (group) group.open = true;
  field.scrollIntoView?.({ block: "center" });
  field.focus({ preventScroll: true });
  if (document.activeElement !== field && !field.matches(":disabled") && frames > 0) window.requestAnimationFrame(() => leadTo(field, frames - 1));
}
