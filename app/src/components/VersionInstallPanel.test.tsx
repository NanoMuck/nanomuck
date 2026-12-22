// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { api } from "../api/client";
import { VersionInstallPanel } from "./VersionInstallPanel";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock("../api/client", () => ({ api: { availableToolVersions: vi.fn(), planToolInstall: vi.fn(), installToolVersion: vi.fn() } }));

async function mount() {
  vi.clearAllMocks();
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const render = async (path = "/a/project.sbproj") => act(async () => root.render(<VersionInstallPanel descriptorPath={path} beforeAction={async () => {}} />));
  await render();
  const button = (label: string) => [...host.querySelectorAll("button")].find(node => node.textContent === label)!;
  const select = async (label: string, value: string) => act(async () => {
    const node = [...host.querySelectorAll("label")].find(node => node.textContent?.startsWith(label))!.querySelector("select")!;
    node.value = value; node.dispatchEvent(new Event("change", { bubbles: true }));
  });
  return { host, render, button, select, close: async () => { await act(async () => root.unmount()); host.remove(); } };
}

it("discovers versions without installation and requires plan plus approval", async () => {
  const ui = await mount();
  vi.mocked(api.availableToolVersions).mockResolvedValue({ tool: "sta", package: "opensta", versions: ["2.6.0-1"], warning: "Repository cache only" });
  vi.mocked(api.planToolInstall).mockResolvedValue({ sha256: "abc", warning: "Shared runtime", repositoryVersions: "2.6.0-1", packageChanges: "Inst opensta", command: ["sudo", "apt-get"] });
  vi.mocked(api.installToolVersion).mockResolvedValue({ id: "install-1" } as Awaited<ReturnType<typeof api.installToolVersion>>);
  try {
    await act(async () => ui.button("Find available versions — no changes").click());
    expect(api.availableToolVersions).toHaveBeenCalledWith("/a/project.sbproj", "sta");
    expect(api.installToolVersion).not.toHaveBeenCalled();
    await ui.select("Available repository versions", "2.6.0-1");
    await act(async () => ui.button("Preview installation — no changes").click());
    expect(ui.button("Install reviewed package version").disabled).toBe(true);
    await act(async () => ui.host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await act(async () => ui.button("Install reviewed package version").click());
    expect(api.installToolVersion).toHaveBeenCalledWith(expect.objectContaining({ version: "2.6.0-1", approved: true, expectedPlanSha256: "abc" }));
  } finally { await ui.close(); }
});

it("explains missing packages without suggesting an unverified repository", async () => {
  const ui = await mount();
  vi.mocked(api.availableToolVersions).mockResolvedValue({ tool: "sta", package: "opensta", versions: [], warning: "cache" });
  try {
    await act(async () => ui.button("Find available versions — no changes").click());
    expect(ui.host.textContent).toContain("No opensta versions");
    expect(api.installToolVersion).not.toHaveBeenCalled();
  } finally { await ui.close(); }
});

it("discards late discovery when switching projects", async () => {
  const ui = await mount();
  let resolve!: (value: Awaited<ReturnType<typeof api.availableToolVersions>>) => void;
  vi.mocked(api.availableToolVersions).mockReturnValue(new Promise(done => { resolve = done; }));
  try {
    await act(async () => ui.button("Find available versions — no changes").click());
    await ui.render("/b/project.sbproj");
    await ui.render("/a/project.sbproj");
    await act(async () => resolve({ tool: "sta", package: "opensta", versions: ["old-version"], warning: "old" }));
    expect(ui.host.textContent).not.toContain("old-version");
    expect(ui.host.textContent).not.toContain("Choose an exact version");
    expect(api.installToolVersion).not.toHaveBeenCalled();
  } finally { await ui.close(); }
});

it("revokes approval before every new preview, including failed previews", async () => {
  const ui = await mount();
  vi.mocked(api.availableToolVersions).mockResolvedValue({ tool: "sta", package: "opensta", versions: ["2.6.0-1"], warning: "cache" });
  vi.mocked(api.planToolInstall).mockResolvedValue({ sha256: "first", warning: "review", repositoryVersions: "v", packageChanges: "Inst first", command: [] });
  try {
    await act(async () => ui.button("Find available versions — no changes").click());
    await ui.select("Available repository versions", "2.6.0-1");
    await act(async () => ui.button("Preview installation — no changes").click());
    await act(async () => ui.host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    vi.mocked(api.planToolInstall).mockResolvedValue({ sha256: "second", warning: "review", repositoryVersions: "v", packageChanges: "Inst second", command: [] });
    await act(async () => ui.button("Preview installation — no changes").click());
    expect(ui.host.textContent).toContain("Inst second");
    expect(ui.button("Install reviewed package version").disabled).toBe(true);
    vi.mocked(api.planToolInstall).mockRejectedValue(new Error("Repository unavailable"));
    await act(async () => ui.button("Preview installation — no changes").click());
    expect(ui.host.textContent).not.toContain("Install reviewed package version");
    expect(api.installToolVersion).not.toHaveBeenCalled();
  } finally { await ui.close(); }
});
