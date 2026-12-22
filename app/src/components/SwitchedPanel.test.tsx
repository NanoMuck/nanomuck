// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PanelTools, StripContext } from "./PanelTools";
import { SwitchedPanel } from "./SwitchedPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Harness() {
  const [view, setView] = useState<"outputs" | "review">("outputs");
  return <SwitchedPanel label="Results view" view={view} onView={setView} views={[
    { id: "outputs", label: "Outputs", content: <button type="button" id="jump" onClick={() => setView("review")}>Review findings</button> },
    { id: "review", label: "Review", content: <p>findings of the run</p> },
  ]} />;
}

describe("a panel with sub-views", () => {
  let host: HTMLDivElement; let root: Root;
  beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); act(() => root.render(<Harness />)); });
  afterEach(() => { act(() => root.unmount()); host.remove(); });
  const pressed = () => [...host.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Results view"] button')].map(item => `${item.textContent}:${item.getAttribute("aria-pressed")}`);

  it("mounts only the view that is switched on", () => {
    expect(pressed()).toEqual(["Outputs:true", "Review:false"]);
    expect(host.textContent).not.toContain("findings of the run");
    act(() => { host.querySelectorAll<HTMLButtonElement>(".view-switch-row button")[1]!.click(); });
    expect(pressed()).toEqual(["Outputs:false", "Review:true"]);
    expect(host.querySelector("#jump")).toBeNull();
    expect(host.textContent).toContain("findings of the run");
  });

  it("keeps the keyboard on the panel when a view's own action changes the view", () => {
    const jump = host.querySelector<HTMLButtonElement>("#jump")!;
    act(() => { jump.focus(); jump.click(); });
    expect(document.activeElement?.textContent).toBe("Review");
    expect(document.activeElement?.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("a view that has work of its own in progress (ux-4)", () => {
  function Counter() {
    const [count, setCount] = useState(0);
    return <><PanelTools><button type="button">Tool of the kept view</button></PanelTools><button type="button" id="count" onClick={() => setCount(value => value + 1)}>Done {count}</button></>;
  }
  function Kept({ strip }: { strip: HTMLElement }) {
    const [view, setView] = useState<"setup" | "health">("setup");
    return <StripContext.Provider value={{ slot: strip, panelId: "setup" }}><SwitchedPanel label="Setup and health view" view={view} onView={setView} views={[
      { id: "setup", label: "Setup", content: <p>readiness</p> },
      { id: "health", label: "Health", keep: true, content: <Counter /> },
    ]} /></StripContext.Provider>;
  }
  it("stays mounted once shown, hidden and without its strip tools while another view is on", () => {
    const host = document.createElement("div"), strip = document.createElement("div"); document.body.append(host, strip);
    const root = createRoot(host);
    act(() => root.render(<Kept strip={strip} />));
    const choose = (name: string) => act(() => { [...host.querySelectorAll<HTMLButtonElement>(".view-switch-row button")].find(item => item.textContent === name)!.click(); });
    expect(host.querySelector("#count")).toBeNull(); // nothing is mounted before it is first shown
    choose("Health");
    act(() => { host.querySelector<HTMLButtonElement>("#count")!.click(); });
    expect(strip.textContent).toContain("Tool of the kept view");
    choose("Setup");
    expect(host.textContent).toContain("readiness");
    expect(host.querySelector("#count")!.closest("[hidden]")).not.toBeNull();
    expect(strip.textContent).not.toContain("Tool of the kept view");
    choose("Health");
    expect(host.querySelector("#count")!.closest("[hidden]")).toBeNull();
    expect(host.querySelector("#count")!.textContent).toBe("Done 1");
    act(() => root.unmount()); host.remove(); strip.remove();
  });
});
