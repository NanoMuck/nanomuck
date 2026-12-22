// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { click, expectDialogContract, mount, nameOf, press } from "../ui/testing";
import { CommandPalette } from "./CommandPalette";
import { DiagnosticsOverlay } from "./DiagnosticsPanel";
import { ProjectSetupWizard } from "./ProjectSetupWizard";
import { ReadinessOverlay } from "./ReadinessPanel";

// Nothing is answered: the panels show their loading state, which is all the shell contract needs.
vi.mock("../api/client", async importOriginal => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  getRepairPlan: () => new Promise(() => undefined),
  runRepair: () => new Promise(() => undefined),
  previewBundle: () => new Promise(() => undefined),
  saveBundle: () => new Promise(() => undefined),
}));

const none = () => undefined;
const diagnostics = { connection: "connected" as const, descriptorPath: "C:/chips/counter/counter.sbproj", appVersion: "0.4.0-test", appRevision: "abc1234", onChooseFolder: async () => null, onOpenRuntimeSetup: none };

// Group "palette, wizard and overlays": the palette, the new-project wizard and the two panels shown as dialogs.
describe("the palette, the wizard and the panel dialogs keep the one dialog contract (Escape, focus trap, focus return, named close, one scrim, three widths)", () => {
  const cases: Array<[string, (close: () => void) => React.ReactNode]> = [
    ["Command palette", close => <CommandPalette commands={[{ id: "a", group: "Run", label: "Build ASIC", run: none }]} onClose={close} />],
    ["Set up New lab", close => <ProjectSetupWizard name="New lab" busy={false} onCreate={none} onClose={close} />],
    ["Diagnostics and repair", close => <DiagnosticsOverlay {...diagnostics} onClose={close} />],
    ["Setup readiness", close => <ReadinessOverlay report={null} loading onRefresh={none} onAction={none} onClose={close} />],
  ];
  it.each(cases)("%s", async (name, render) => { await expectDialogContract(name, render); });

  it("a dialog stacked on another closes alone on Escape, even when focus is on the page", async () => {
    const closeReadiness = vi.fn();
    const closeDiagnostics = vi.fn();
    await mount(<>
      <ReadinessOverlay report={null} loading onRefresh={none} onAction={none} onClose={closeReadiness} />
      <DiagnosticsOverlay {...diagnostics} onClose={closeDiagnostics} />
    </>);
    expect([...document.querySelectorAll<HTMLElement>('[role="dialog"].ui-modal')].map(nameOf)).toEqual(["Setup readiness", "Diagnostics and repair"]);
    (document.activeElement as HTMLElement | null)?.blur();
    await press(document.body, "Escape");
    expect(closeDiagnostics).toHaveBeenCalledTimes(1);
    expect(closeReadiness).not.toHaveBeenCalled();
  });

  it("the wizard cannot be dismissed while the project is being created", async () => {
    const onClose = vi.fn();
    await mount(<ProjectSetupWizard name="lab" busy onCreate={none} onClose={onClose} />);
    await press(document.querySelector<HTMLElement>('[role="dialog"].ui-modal')!, "Escape");
    await click(document.querySelector<HTMLElement>(".ui-scrim")!);
    expect(onClose).not.toHaveBeenCalled();
    const close = [...document.querySelectorAll("button")].find(button => nameOf(button) === "Close dialog")!;
    expect(close.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(close.getAttribute("aria-describedby")!)?.textContent).toBe("The project is being created");
  });
});
