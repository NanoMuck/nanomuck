import type { ProjectInfo } from "../types";

export type Domain = "digital" | "analog" | "layout";
const ENDINGS: readonly [Domain, RegExp][] = [["layout", /\.mag$/i], ["analog", /\.(sch|cir|sp|spi|spice)$/i], ["digital", /\.(v|sv|vh|svh)$/i]];

/** The view that a file belongs to, when the project has that view: a drawing opens with the button that checks it, not with Simulate. */
export function domainOfFile(path: string, descriptor: ProjectInfo["descriptor"] | undefined): Domain | null {
  const domain = ENDINGS.find(([, ending]) => ending.test(path))?.[0];
  if (!domain || !descriptor) return null;
  const has = { digital: descriptor.simulation, analog: descriptor.analog, layout: descriptor.layout };
  return has[domain] ? domain : null;
}
