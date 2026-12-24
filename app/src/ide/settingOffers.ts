import type { ProjectInfo } from "../types";
import type { ProblemFix } from "./problemFixes";
import { TOP_WORDS, withTop } from "./topModules";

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

/** What the window says after it. */
export function offerSaid(offer: SettingOffer): string {
  if (offer.kind === "use-top") return `${TOP_WORDS[offer.at] ?? "The comparison"} starts with ${offer.name} now. Run again.`;
  if (offer.kind === "size") return `The chip is ${offer.size.join(" x ")} µm now. Build again.`;
  if (offer.kind === "clock-port") return `The clock input is ${offer.name} now. Build again.`;
  return `The project uses ${offer.file} for ${offer.module} now. ${offer.others.join(" and ")} ${offer.others.length > 1 ? "are" : "is"} not in its list of files any more. Run again.`;
}

/** What to ask before a file leaves the lists that holds other modules, too; null when nothing else goes with it. */
export const lossSaid = (offer: SettingOffer): string | null => offer.kind === "keep-file" && offer.lost.length
  ? `${offer.others.join(" and ")} also ${offer.others.length > 1 ? "hold" : "holds"} the module${offer.lost.length > 1 ? "s" : ""} ${offer.lost.join(", ")}. The project does not use ${offer.lost.length > 1 ? "them" : "it"} any more then.` : null;
