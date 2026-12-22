/** A window with a Counter project open and nothing run yet: the plain facts object the tests of the tour start from. */
import type { ProjectResult, ProjectRun } from "../types";
import type { TourFacts } from "./tourFacts";

export const plainFacts = (patch: Partial<TourFacts> = {}): TourFacts => ({
  settled: true, online: true, project: "C:/work/one/one.sbproj", descriptor: { schemaVersion: 1, name: "One" } as unknown as TourFacts["descriptor"],
  files: [{ path: "README.md" }, { path: "src/counter.sv" }], file: "README.md", dirty: false, trashed: false, domain: "digital", stage: "write",
  look: { theme: "dark", density: "comfortable", zoom: 100, editorFontSize: 13 }, panels: [], dialogs: [], page: null, dock: "problems", resultsView: "outputs", setupView: "setup",
  output: null, signal: null, native: null, runs: [], results: [], evidence: false, simulator: true, builder: true, runtime: true, desktop: false, ...patch,
});
export const aRun = (id: string, kind: string, status: ProjectRun["status"], patch: Partial<ProjectRun> = {}): ProjectRun => ({ id, kind, label: kind, status, ...patch });
export const aResult = (kind: string, state: ProjectResult["state"], patch: Partial<ProjectResult> = {}): ProjectResult => ({ kind, label: kind, state, detail: "", ...patch });
