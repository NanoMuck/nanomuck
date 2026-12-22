// @vitest-environment jsdom
import { describe, it, vi } from "vitest";
import type { ProjectInfo } from "../types";
import { expectDialogContract } from "../ui/testing";
import { BundleImportDialog } from "./BundleImportDialog";
import { CharacterizationPanel } from "./CharacterizationPanel";
import { CrossProbePanel } from "./CrossProbePanel";
import { RtlHandoffPanel } from "./RtlHandoffPanel";
import { RuntimeSetupPanel } from "./RuntimeSetupPanel";

// Every request waits forever: the dialogs show their loading state, which is all the shell contract needs.
vi.mock("../api/client", async importOriginal => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: new Proxy({}, { get: () => () => new Promise(() => undefined) }),
}));

const project = { root: "/p", descriptorPath: "/p/t.sbproj", descriptor: { name: "Tile", design: { top: "top", sources: ["top.sv"], testbenches: [] } } } as unknown as ProjectInfo;
const none = () => undefined;
const later = async () => undefined;

// Group "runtime dialogs": the cards that used the runtime-modal shell.
describe("the runtime dialogs keep the one dialog contract (Escape, focus trap, focus return, named close, one scrim, three widths)", () => {
  const cases: Array<[string, (close: () => void) => React.ReactNode]> = [
    ["Open a shared project (ZIP)", close => <BundleImportDialog toolsMissing={false} beforeImport={async () => true} startImport={() => later} onClose={close} />],
    ["Characterization and signoff", close => <CharacterizationPanel project={project} beforeRun={later} onOutput={none} onSource={none} onNative={none} onTimingNative={none} onClose={close} />],
    ["Cross-probe signal", close => <CrossProbePanel project={project} signal="acc" onSource={none} onNative={none} onClose={close} />],
    ["FPGA to ASIC handoff", close => <RtlHandoffPanel project={project} onImported={later} chooseFolder={async () => null} beforeRun={later} beforeImport={async () => true} onSource={none} onClose={close} />],
    ["Runtime setup", close => <RuntimeSetupPanel state={null} toolchain={null} location="D:\NanoMuck" installToolchain installSky130 busy={false} canLaunchTools={false}
      onLocationChange={none} onChooseLocation={none} onToolchainChange={none} onSky130Change={none} onPlan={none} onInstall={none} onRefresh={none} onLaunchTool={none} onClose={close} />],
  ];
  it.each(cases)("%s", async (name, render) => { await expectDialogContract(name, render); });
});
