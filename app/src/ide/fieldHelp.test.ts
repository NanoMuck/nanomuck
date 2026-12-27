import { describe, expect, it } from "vitest";
import { FIELD_HELP } from "./fieldHelp";
import { SETTING_HELP } from "./settingHelp";

const sources = import.meta.glob(["../App.tsx", "../components/**/*.tsx", "!../**/*.test.tsx"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

/** Labels without an (i), by file: their own words are the whole explanation (a list to tick, a consent, a text that says it in full). */
const PLAIN: Record<string, number> = {
  "components/CurveLimits.tsx": 9, "components/ConditionsTest.tsx": 2, "components/DieSize.tsx": 2, "components/PortTables.tsx": 1, // one (i) stands over all rows of a list
  "components/BlockDiagram.tsx": 1,
  "components/AddFilesDialog.tsx": 2, "components/BundleImportDialog.tsx": 1, "components/DesignSuitePanel.tsx": 3, "components/DiagnosticsPanel.tsx": 2, "components/DigitalOrientation.tsx": 1, "components/ExperimentsPanel.tsx": 5,
  "components/InferenceLab.tsx": 3, "components/KeyParameters.tsx": 1, "components/LayoutEditor.tsx": 1, "components/LearningExperiment.tsx": 1, "components/LearningWorkbench.tsx": 1, "components/LibreLaneVariables.tsx": 1,
  "components/NameDialog.tsx": 2, "components/PaletteChoice.tsx": 1, "components/PipelinePanel.tsx": 2, "components/ProjectSettingsPanel.tsx": 2, "components/ProjectSetupWizard.tsx": 1, "components/ReachedLines.tsx": 1, "components/ReadinessPanel.tsx": 1, "components/ResultsBrowser.tsx": 1, "components/RunReviewExport.tsx": 1,
  "components/RuntimeSetupPanel.tsx": 3, "components/SharePanel.tsx": 2, "components/SpikeRasterViewer.tsx": 1, "components/StartCard.tsx": 1, "components/StepInspector.tsx": 1, "components/TopModuleChoice.tsx": 1, "components/ProofFilesChoice.tsx": 1, // the list belongs to the field above it, which has the (i)
  "components/SuiteAdvanced.tsx": 1, "components/TrashDialog.tsx": 1, "components/UpdateSettings.tsx": 1,
  "components/VersionInstallPanel.tsx": 1, "components/PadPicker.tsx": 2, "components/mnt/CalculatorSection.tsx": 1, "components/mnt/SeriesChart.tsx": 1, "components/mnt/DeviceForm.tsx": 1, "components/ChipPlanner.tsx": 1, "components/GdsViewer.tsx": 1,
};

describe("the (i) of the fields", () => {
  it("says one sentence of at most 24 words for every field", () => {
    for (const [id, sentence] of [...Object.entries(FIELD_HELP).map(([id, [, said]]) => [id, said] as const), ...Object.entries(SETTING_HELP)]) {
      expect(sentence, id).toMatch(/^[A-Z].*\.$/);
      expect(sentence.slice(0, -1), id).not.toMatch(/[.!?] [A-Z]/);
      expect(sentence.split(/\s+/).length, id).toBeLessThanOrEqual(24);
    }
  });
  it("stands beside every label that holds a field, except the ones that say it themselves", () => {
    const missing: Record<string, number> = {};
    for (const [path, source] of Object.entries(sources)) {
      const file = path.slice(3);
      for (const match of source.matchAll(/<label\b[\s\S]*?<\/label>/g)) {
        if (/<Help\b[^\n]*>\s*$/.test(source.slice(Math.max(0, match.index - 200), match.index))) continue;
        missing[file] = (missing[file] ?? 0) + 1;
      }
    }
    expect(missing).toEqual(PLAIN);
  });
  it("uses only sentences that exist, and has none that nothing shows", () => {
    const all = Object.values(sources).join("\n");
    const used = new Set([...all.matchAll(/<Help(?:Mark)?\b[^>]*? id="([^"]+)"/g)].map(match => match[1]!));
    for (const id of used) expect(FIELD_HELP, id).toHaveProperty([id]);
    const groups = [...all.matchAll(/<Help\b[^>]*? id=\{`([a-z]+)\.\$\{/g)].map(match => `${match[1]}.`);
    expect(Object.keys(FIELD_HELP).filter(id => !used.has(id) && !groups.some(group => id.startsWith(group)))).toEqual([]);
  });
});
