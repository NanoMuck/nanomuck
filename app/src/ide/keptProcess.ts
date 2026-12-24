/**
 * The process, the cell library and the clock that a person chose in the setup window of a new project without a chip build. The project
 * file has a place for them only in the part for the chip, so they wait on this PC, under the name of the project, until that part is added.
 */
export interface KeptProcess { pdk: string; scl: string; periodNs: number }
const keyOf = (project: string) => `nanomuck.process.v1:${project.trim()}`;

export function keepProcess(project: string, chosen: KeptProcess): void {
  try { localStorage.setItem(keyOf(project), JSON.stringify(chosen)); } catch { /* the settings then ask for them */ }
}

function keptProcess(project: string): KeptProcess | null {
  try {
    const { pdk, scl, periodNs } = JSON.parse(localStorage.getItem(keyOf(project)) ?? "null") as Partial<KeptProcess>;
    return typeof pdk === "string" && typeof scl === "string" && typeof periodNs === "number" && periodNs > 0 ? { pdk, scl, periodNs } : null;
  } catch { return null; }
}

/** The part for the chip as it is added in the settings, with what was chosen in the setup window. The person sees it there and can change it. */
export function withKeptProcess<T extends { clock?: unknown }>(chip: T, project: string): T {
  const kept = keptProcess(project);
  return kept ? { ...chip, pdk: kept.pdk, scl: kept.scl, clock: { ...(chip.clock as object), periodNs: kept.periodNs } } : chip;
}
