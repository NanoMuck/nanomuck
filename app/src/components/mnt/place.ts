import { useEffect, useState } from "react";
import type { CalcAnswer } from "../../api/mntClient";
import type { View } from "./MntWorkbench";

/** Where somebody was in the microfabrication window of one project, so that a part that is opened again stands as it was left. */
export interface Place {
  tab: "process" | "device" | "coupon" | "mnt";
  section: "showcase" | "process" | "calculators" | "materials" | "masks" | "runs";
  /** The chosen step of the process; null: the last one. */
  step: number | null;
  view: View;
  processText: boolean;
  maskText: boolean;
  /** The device whose fields are open. */
  maskDevice: string | null;
  /** The open run card, by its id: it is read again. */
  card: string | null;
  /** The last result of a calculator, with the numbers it was made from. */
  result: { calculator: string; numbers: string; answer: CalcAnswer } | null;
  /** What became of "Keep in project" for one answer. */
  kept: { answer: CalcAnswer; path?: string; error?: string } | null;
}

/** As long as NanoMuck runs. A result belongs to a moment, and a new start begins at the beginning. */
const places = new Map<string, Partial<Place>>();
export const placeOf = (project: string): Partial<Place> => places.get(project) ?? {};
export const keepPlace = (project: string, part: Partial<Place>) => { places.set(project, { ...placeOf(project), ...part }); };
export const forgetPlaces = () => places.clear();

/** A state that starts as it was left. Without a project it is an ordinary one. */
export function useKept<K extends keyof Place>(project: string | undefined, key: K, start: Place[K]) {
  const [value, setValue] = useState<Place[K]>(() => (project === undefined ? undefined : placeOf(project)[key]) ?? start);
  useEffect(() => { if (project !== undefined) keepPlace(project, { [key]: value } as Partial<Place>); }, [project, key, value]);
  return [value, setValue] as const;
}
