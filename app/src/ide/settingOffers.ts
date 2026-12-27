import type { ProjectInfo } from "../types";
import type { ProblemFix } from "./problemFixes";
import { valuesGone } from "./projectStarter";
import { topWords, withTop } from "./topModules";

type Descriptor = ProjectInfo["descriptor"];
type Unnamed<Fix> = Fix extends unknown ? Omit<Fix, "label" | "title"> : never;
/** An offer that changes the project settings (offerFixes in problemFixes.ts). */
export type SettingOffer = Unnamed<Extract<ProblemFix, { kind: "use-top" | "size" | "clock-port" | "keep-file" }>>;

const plain = (path: string) => path.trim().replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");

/** The project settings after an offer; the same ones when they say it already, null when this offer cannot be carried out by itself. */
export function withOffer(descriptor: Descriptor, offer: SettingOffer): Descriptor | null {
  if (offer.kind === "use-top") return withTop(descriptor, offer.at, offer.name) ?? descriptor;
  const next = structuredClone(descriptor);
  if (offer.kind === "keep-file") {
    const lists = next.design && [next.design.sources, next.design.testbenches ?? []];
    // A file that the lists do not have, such as one of a finished block, is for the person to sort out.
    if (!lists || !offer.others.every(file => lists.some(list => list.some(item => plain(item) === plain(file))))) return null;
    const stays = (item: string) => !offer.others.some(file => plain(file) === plain(item));
    next.design!.sources = next.design!.sources.filter(stays);
    if (next.design!.testbenches) next.design!.testbenches = next.design!.testbenches.filter(stays);
    return next;
  }
  if (!next.asic) return null;
  if (offer.kind === "size") next.asic.dieArea = [0, 0, ...offer.size];
  else next.asic.clock.port = offer.name;
  return next;
}

/** What the window says after it. `before` and `after`: the settings, for what else went away. */
export function offerSaid(offer: SettingOffer, before?: Descriptor, after?: Descriptor): string {
  if (offer.kind === "use-top") return [`${topWords(offer.at)} starts with ${offer.name} now.`, valuesGone(before, after), "Run again."].filter(Boolean).join(" ");
  if (offer.kind === "size") return `The chip is ${offer.size.join(" x ")} µm now. Build again.`;
  if (offer.kind === "clock-port") return `The clock input is ${offer.name} now. Build again.`;
  return `The project uses ${offer.file} for ${offer.module} now. ${offer.others.join(" and ")} ${offer.others.length > 1 ? "are" : "is"} not in its list of files any more. Run again.`;
}

const and = (items: string[]) => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/** What to ask before a file leaves the lists that holds something else, too; null when nothing else goes with it. */
export function lossSaid(offer: SettingOffer): string | null {
  if (offer.kind !== "keep-file" || !offer.lost.length) return null;
  const kinds = new Map<string, string[]>(); // "types" is a module, "package types" says what it is
  for (const one of offer.lost) {
    const [name, kind = "module"] = one.split(" ").reverse();
    kinds.set(kind, [...kinds.get(kind) ?? [], name!]);
  }
  const lost = [...kinds].map(([kind, names]) => `the ${kind}${names.length > 1 ? "s" : ""} ${and(names)}`);
  return `${and(offer.others)} also ${offer.others.length > 1 ? "hold" : "holds"} ${and(lost)}. The project does not use ${offer.lost.length > 1 ? "them" : "it"} any more then.`;
}
