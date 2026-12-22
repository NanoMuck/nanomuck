// @vitest-environment jsdom
/**
 * FIX2-4 (the second independent look, at 1184264): a viewer header showed two (i) buttons and two `...` menus side by
 * side. A wave document inside a viewer document of the dock now puts its help into the document's (i) and its menu
 * entries into the panel menu. Each test fails on that commit; e2e/viewers.spec.ts and e2e/wave-fix2.spec.ts look at the
 * real header.
 */
import { afterEach, describe, expect, it } from "vitest";
import { StripContext } from "../../components/PanelTools";
import { usePanelContributions } from "../../components/panelMenu";
import { ViewerDocument } from "../../components/ViewerDocument";
import { AnalogDocument } from "../ui/analog";
import { S } from "../ui/strings";
import { RC_TRAN, mountAnalog, type Mounted } from "./analog-doc-support";
import { click } from "./doc-support";

let mounted: Mounted | undefined;
let slot: HTMLElement | undefined;
afterEach(async () => { await mounted?.unmount(); mounted = undefined; slot?.remove(); slot = undefined; });

/** Stands for the `...` menu of the dock header: the entries it was given, as buttons. */
function HeaderMenu() {
  const entries = usePanelContributions("p");
  return <ul data-testid="header-menu">{entries.map((entry) => <li key={entry.id}>{"label" in entry ? <button type="button" onClick={"onSelect" in entry ? entry.onSelect : undefined}>{entry.label}</button> : null}</li>)}</ul>;
}

async function mountInViewer(menu: boolean): Promise<Mounted> {
  slot = document.createElement("div");
  document.body.append(slot);
  const strip = { slot, panelId: "p", menu };
  return mountAnalog({ source: RC_TRAN, sourceName: "rc.csv" }, {
    component: (props) => (
      <StripContext.Provider value={strip}>
        <ViewerDocument kind="analog" info={{ file: "rc.csv" }} raw={{ text: "time" }}><AnalogDocument {...props} /></ViewerDocument>
        <HeaderMenu />
      </StripContext.Provider>
    ),
  });
}

const buttons = (label: string) => [...document.querySelectorAll<HTMLButtonElement>(`button[aria-label="${label}"]`)];

describe("FIX2-4 one (i) and one overflow menu in a viewer header", () => {
  it("FIX2-4 the document's (i) holds the viewer's help as well; there is no second (i)", async () => {
    mounted = await mountInViewer(true);
    expect(buttons(S.helpLabel)).toHaveLength(0);
    expect(document.querySelectorAll("button.ui-info")).toHaveLength(1);
    await click(buttons("Run, file and time")[0]!);
    const popover = document.querySelector('[role="dialog"][aria-label="Run, file and time"]')!;
    expect(popover.textContent).toContain("rc.csv");
    expect(popover.textContent).toContain(S.helpText);
  });

  it("FIX2-4 the viewer's menu entries join the panel menu by name and run, and it draws no menu of its own", async () => {
    mounted = await mountInViewer(true);
    expect(mounted.host.querySelector('[data-tool="more"]')).toBeNull();
    const menu = document.querySelector<HTMLElement>('[data-testid="header-menu"]')!;
    const named = (name: RegExp) => [...menu.querySelectorAll<HTMLButtonElement>("button")].find((b) => name.test(b.textContent ?? ""));
    expect(named(/^Measure panel/)).toBeDefined();
    await click(named(/^Measure panel/)!);
    await mounted.frame();
    expect(mounted.host.querySelector(".wave-measure")).not.toBeNull();
  });

  it("FIX2-4 a host without a panel menu leaves the viewer its own", async () => {
    mounted = await mountInViewer(false);
    expect(mounted.host.querySelector('[data-tool="more"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="header-menu"] button')).toBeNull();
  });
});
