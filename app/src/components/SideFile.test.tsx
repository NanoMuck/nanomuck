// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ props: null as Record<string, any> | null, mounted: 0, view: { top: 40 }, restored: [] as unknown[] }));
vi.mock("@monaco-editor/react", async () => {
  const { useEffect } = await import("react");
  return { default: (props: Record<string, any>) => {
    h.props = props;
    useEffect(() => { h.mounted += 1; props.onMount?.({ saveViewState: () => h.view, restoreViewState: (view: unknown) => h.restored.push(view) }); }, []);
    return <pre>{props.value}</pre>;
  } };
});
vi.mock("../editor/registerHdl", () => ({ registerHdlLanguages: () => undefined }));
import { SideFile, canStandBeside } from "./SideFile";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mount = async (first: Partial<Parameters<typeof SideFile>[0]> = {}) => {
  const host = document.createElement("div"), root = createRoot(host);
  let props = { root: "D:/a", path: "tb/a_tb.v", look: 0, theme: "vs", read: vi.fn(async (_: string, path: string) => `text of ${path}`), ...first } as Parameters<typeof SideFile>[0];
  const show = (next: Partial<typeof props> = {}) => act(async () => { props = { ...props, ...next }; root.render(<SideFile {...props} />); });
  await show();
  return { host, show, read: props.read as ReturnType<typeof vi.fn> };
};

it("shows the file to read only, under an address of its own", async () => {
  const { host } = await mount();
  expect(host.textContent).toBe("text of tb/a_tb.v");
  expect(h.props!.options).toMatchObject({ readOnly: true, domReadOnly: true });
  expect(h.props!.onChange).toBeUndefined();
  expect(h.props!.path).toBe("side:/tb/a_tb.v"); // never the model of the editor
  expect(h.props!.language).toBe("verilog");
});

it("reads the file again when it may be newer, and keeps the place", async () => {
  const read = vi.fn(async () => "one"), { host, show } = await mount({ read });
  h.restored = [];
  read.mockResolvedValue("two"); await show({ look: 1 });
  expect(host.textContent).toBe("two");
  expect(h.restored).toEqual([h.view]);
});

it("shows what is typed when both sides have the same file, and the saved text afterwards", async () => {
  const read = vi.fn(async () => "saved"), { host, show } = await mount({ read, live: "typed" });
  expect(host.textContent).toBe("typed"); expect(read).not.toHaveBeenCalled();
  await show({ live: "typed on" }); expect(host.textContent).toBe("typed on");
  await show({ live: undefined }); expect(host.textContent).toBe("saved");
});

it("an answer for the file from before is dropped, and a missing file is said", async () => {
  let answer: (text: string) => void = () => undefined;
  const { host, show } = await mount({ read: () => new Promise<string>(done => { answer = done; }) });
  expect(host.textContent).toContain("Reading the file");
  const late = answer;
  await show({ path: "b.v", read: async () => { throw new Error("b.v does not exist"); } });
  await act(async () => late("old"));
  expect(host.textContent).toBe(" This file cannot be shown b.v does not exist");
});

it("only texts stand beside the open file", () => {
  expect(["a.v", "tb/a.sv", "x.sdc", "README.md", "a.cir", "a.nanomuck"].filter(canStandBeside)).toHaveLength(6);
  expect(["a.sch", "a.mag", "a.gds", "wave.vcd", "p.png", "runs/a.nl.v"].filter(canStandBeside)).toEqual([]);
});
