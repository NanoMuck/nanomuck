// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { closeDoc, useDocRequest } from "../ide/docs";
import type { ProcessNode } from "../types";
import { ProcessNodesPanel } from "./ProcessNodesPanel";

// Vitest replaces CSS imports with an empty string, so the file is read from disk. Node built-ins have no types here.
// @ts-ignore
const { readFileSync } = await import("node:fs");

vi.mock("../api/client", () => ({ api: { processNodes: vi.fn() } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const domain = (status: "verified" | "experimental" | "unsupported", detail: string) => ({ status, detail });
const nodes: ProcessNode[] = [{
  id: "gf180mcuD", family: "gf180mcu", title: "GlobalFoundries GF180MCU (variant D)", process: "180 nm CMOS",
  status: "verified", fabricable: true, routes: ["wafer.space GF180 runs"], license: "Apache-2.0",
  librelanePin: "5443", defaultScl: "gf180mcu_fd_sc_mcu7t5v0", scls: ["gf180mcu_fd_sc_mcu7t5v0"], supplies: "3.3 V",
  analogCorners: ["tt"], notes: [],
  domains: { digital: domain("verified", "LibreLane"), analog: domain("verified", "ngspice"), layout: domain("experimental", "Magic"), mixedSignal: domain("experimental", "-"), chip: domain("unsupported", "no pads") },
  installation: { installed: true, pdkRoot: "/opt", sourceCommits: ["5443"], pinMatches: true, scls: {}, analogReady: true, missing: [], klayoutDrcDeck: "wafer-space/gf180mcu@ac7d869", detail: "Installed and complete." },
}, {
  id: "asap7", family: "asap7", title: "ASAP7 (predictive)", process: "7 nm predictive FinFET", status: "learning",
  fabricable: false, routes: [], license: "BSD-3-Clause", librelanePin: null, defaultScl: null, scls: [], supplies: "0.7 V",
  analogCorners: [], notes: ["No foundry manufactures it."],
  domains: { digital: domain("unsupported", "ORFS"), analog: domain("unsupported", "-"), layout: domain("unsupported", "-"), mixedSignal: domain("unsupported", "-"), chip: domain("unsupported", "-") },
  installation: { installed: false, pdkRoot: "/opt", sourceCommits: [], pinMatches: null, scls: {}, analogReady: false, missing: [], detail: "Not installable through LibreLane/ciel." },
}];

let root: Root | null = null;
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; vi.clearAllMocks(); document.body.innerHTML = ""; });

describe("Process nodes panel", () => {
  it("shows the domain matrix, installation, and that predictive nodes cannot be fabricated", async () => {
    vi.mocked(api.processNodes).mockResolvedValue(nodes);
    const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    const host = document.body; /* dialogs render in a portal on the body, so queries start there */
    root = createRoot(mountPoint);
    await act(async () => { root!.render(<ProcessNodesPanel onClose={vi.fn()} />); });
    await act(async () => { await Promise.resolve(); });
    const rows = host.querySelectorAll("tbody tr");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("yes, pinned");
    expect(rows[0].textContent).toContain("ac7d869");
    expect(rows[0].querySelector(".domain-unsupported")?.textContent).toContain("no pads");
    expect(rows[1].textContent).toContain("No fabrication route");
    expect(host.textContent).toContain("No foundry manufactures it.");
    expect(host.textContent).not.toContain("How to install"); // one is complete, the other cannot be installed
  });

  it("answers first which one to take, names no price and no date, and folds the table away", async () => {
    vi.mocked(api.processNodes).mockResolvedValue(nodes);
    const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    root = createRoot(mountPoint);
    const onUse = vi.fn(), cannot = (command: string) => command === "tools.waferspace" ? "This project has no ASIC section." : null;
    await act(async () => { root!.render(<ProcessNodesPanel onClose={vi.fn()} onUse={onUse} cannot={cannot} />); });
    const ways = [...document.querySelectorAll(".node-ways > li")];
    expect(document.querySelector(".process-nodes h3")!.textContent).toBe("Which one do I take?");
    expect(ways.map(way => way.querySelector("b")!.textContent)).toEqual(["A first real chip at a low price", "A chip with analog parts", "Only to learn"]);
    expect(ways.map(way => way.textContent).join(" ")).not.toMatch(/[\u20ac$]|\b20\d\d\b|USD|EUR/);
    const buttons = ways.map(way => way.querySelector("button")!);
    expect(buttons.map(button => button.textContent)).toEqual(["Use this one", "Use this one", "Use this one"]);
    // Each says which one it is, and a button that cannot help this project says why.
    for (const [index, button] of buttons.entries()) expect(button.getAttribute("aria-describedby")!.split(" ").map(id => document.getElementById(id)!.textContent), `${index}`).toContain(ways[index].querySelector("b")!.textContent);
    await act(async () => { for (const button of buttons) button.click(); });
    expect(onUse.mock.calls).toEqual([["tools.tinytapeout"], ["project.settings"]]);
    expect(buttons[1].getAttribute("aria-disabled")).toBe("true");
    const details = document.querySelector<HTMLDetailsElement>(".process-nodes details")!;
    expect(details.open).toBe(false);
    expect(details.querySelector("table.node-matrix")).not.toBeNull();
    // A window that cannot lead anywhere shows the answers without buttons.
    await act(async () => { root!.render(<ProcessNodesPanel onClose={vi.fn()} />); });
    expect(document.querySelectorAll(".node-ways button")).toHaveLength(0);
  });

  it("shows an error beside the answers, not inside the folded part, with a button that reads the list again", async () => {
    vi.mocked(api.processNodes).mockRejectedValueOnce(new Error("no answer")).mockResolvedValue(nodes);
    const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    root = createRoot(mountPoint);
    await act(async () => { root!.render(<ProcessNodesPanel onClose={vi.fn()} />); });
    expect(document.querySelector(".flow-error")!.textContent).toContain("no answer");
    expect(document.querySelector(".flow-error")!.closest("details")).toBeNull();
    const again = document.querySelector<HTMLButtonElement>(".flow-error button")!;
    expect([again.textContent, again.className, again.dataset.variant]).toEqual(["Try again", "ui-btn", "secondary"]);
    await act(async () => { again.click(); });
    expect(api.processNodes).toHaveBeenCalledTimes(2);
    expect(document.querySelector(".flow-error")).toBeNull();
    expect(document.querySelectorAll("table.node-matrix tbody tr")).toHaveLength(2);
  });

  it("keeps its table as wide as the window, so that the last column is never cut off", () => {
    const css = (readFileSync("src/components/process-nodes.css", "utf8") as string).replace(/\r/g, "");
    expect(css).toContain(".process-nodes .node-matrix { width: 100%; min-width: 0; table-layout: fixed; }");
    expect(css).toMatch(/\.process-nodes \.node-matrix :is\(th, td\) \{ width: 12\.4%; min-width: 0; overflow-wrap: anywhere; \}/);
    expect(5 * 12.4 + 2 * 19).toBe(100); // five domains between the node and what is installed
  });

  it("leads from a kit that is missing or incomplete to the page that says how to install it", async () => {
    const [gf180] = nodes;
    const missing = { ...gf180, id: "ihp-sg13g2", title: "IHP SG13G2", installation: { ...gf180.installation, installed: false, pinMatches: false, detail: "Not installed at /opt." } };
    const partly = { ...gf180, installation: { ...gf180.installation, missing: ["model library"], detail: "Installed; missing model library." } };
    vi.mocked(api.processNodes).mockResolvedValue([missing, partly]);
    const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    function Page() { return <output>{useDocRequest()?.page ?? "none"}</output>; }
    root = createRoot(mountPoint);
    await act(async () => { root!.render(<><ProcessNodesPanel onClose={vi.fn()} /><Page /></>); });
    const help = [...document.querySelectorAll("button")].filter(button => button.textContent === "How to install");
    expect(help.map(button => button.getAttribute("aria-label"))).toEqual(["How to install IHP SG13G2", "How to install GlobalFoundries GF180MCU (variant D)"]);
    await act(async () => help[0].click());
    expect(document.querySelector("output")?.textContent).toBe("pdks");
    await act(async () => closeDoc());
  });
});
