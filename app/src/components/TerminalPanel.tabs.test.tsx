// @vitest-environment jsdom
// The list of terminals: when it is there, and the one terminal that both help buttons use.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Terminal } from "@xterm/xterm";
import { api } from "../api/client";
import { TerminalPanel } from "./TerminalPanel";

vi.mock("@xterm/xterm", () => ({ Terminal: class { static typed: ((data: string) => void)[] = []; static shown: string[] = []; options = {}; cols = 80; rows = 24; loadAddon() {} open() {} focus() {} dispose() {}
  write(text: string) { (this.constructor as unknown as { shown: string[] }).shown.push(text); }
  onData(listener: (data: string) => void) { (this.constructor as unknown as { typed: unknown[] }).typed.push(listener); return { dispose() {} }; } } }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
vi.mock("../api/client", () => ({ WS_URL: "ws://127.0.0.1:1/ws/v1/events", api: { createTerminal: vi.fn(), closeTerminal: vi.fn(async () => ({ closed: true })) } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

class Socket {
  static OPEN = 1; static all: Socket[] = [];
  readyState = 0; sent: string[] = []; onopen: (() => void) | null = null; onmessage: ((event: { data: string }) => void) | null = null; onclose: ((event: { code: number }) => void) | null = null;
  constructor(readonly url: string) { Socket.all.push(this); }
  send(text: string) { const message = JSON.parse(text) as { type: string; data?: string }; if (message.type === "input") this.sent.push(message.data!); }
  close() { this.onclose?.({ code: 1005 }); }
  answer() { this.readyState = 1; this.onopen?.(); }
}
/** What the keyboard sends to each terminal, and what was written on their screens, in the order they were opened. */
const terminals = Terminal as unknown as { typed: ((data: string) => void)[]; shown: string[] };
let root: Root, host: HTMLElement;
beforeEach(async () => {
  vi.stubGlobal("WebSocket", Socket); vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} }); Socket.all = []; terminals.typed = []; terminals.shown = [];
  let made = 0;
  vi.mocked(api.createTerminal).mockReset().mockImplementation(async (_path, _cwd, command) => ({ id: `t${++made}`, token: "k", title: command ? "Help" : `Traffic Light ${made}`, cwd: "." }) as never);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<TerminalPanel descriptorPath="p.nanomuck" fontSize={12} request={{ cwd: "", command: "", nonce: 1 }} onClose={() => {}} onError={() => {}} />));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const list = () => host.querySelector<HTMLSelectElement>('[aria-label="Terminal session"]');
const press = (name: string) => act(async () => { [...host.querySelectorAll("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent) === name)!.click(); });
const commands = () => vi.mocked(api.createTerminal).mock.calls.map(call => call[2]);

it("has no empty list when the last terminal is closed", async () => {
  expect([...list()!.options].map(item => item.textContent)).toEqual(["Traffic Light 1"]);
  await press("Close terminal Traffic Light 1");
  expect(list()).toBeNull();
  expect(host.textContent).toContain("No terminal open.");
});
it("both help buttons use one terminal, which comes to the front again", async () => {
  await press("Where am I?");
  await press("What's running?"); // its shell has not answered yet: what is asked waits for it
  expect(commands()).toEqual(["", "sb-help"]);
  expect([...list()!.options].map(item => item.textContent)).toEqual(["Traffic Light 1", "Help"]);
  const help = Socket.all[1]!;
  expect(help.sent).toEqual([]);
  await act(async () => help.answer());
  expect(help.sent).toEqual(["\u0015sb-ps\r"]);
  await act(async () => { list()!.value = "t1"; list()!.dispatchEvent(new Event("change", { bubbles: true })); });
  await press("Where am I?");
  expect([list()!.value, help.sent.at(-1), commands().length]).toEqual(["t2", "\u0015sb-help\r", 2]);
});
it("opens a new help terminal when the old one has ended, and only one for two quick presses", async () => {
  await press("Where am I?");
  await act(async () => Socket.all[1]!.onmessage!({ data: JSON.stringify({ type: "exit", code: 0 }) }));
  await act(async () => { for (const name of ["Where am I?", "What's running?"]) [...host.querySelectorAll("button")].find(item => item.textContent === name)!.click(); });
  expect(commands()).toEqual(["", "sb-help", "sb-help"]);
  await act(async () => Socket.all[2]!.answer());
  expect(Socket.all[2]!.sent).toEqual(["\u0015sb-ps\r"]);
});
it("leaves a help terminal alone in which somebody has typed: a program may be running there", async () => {
  await press("Where am I?");
  const help = Socket.all[1]!;
  await act(async () => help.answer());
  await act(async () => terminals.typed[1]!("nano notes.txt\r"));
  await press("What's running?");
  expect(commands()).toEqual(["", "sb-help", "sb-ps"]);
  expect(help.sent).toEqual(["nano notes.txt\r"]);
  expect(list()!.value).toBe("t3");
  // The new one is used again, as long as only the buttons type in it.
  await act(async () => Socket.all[2]!.answer());
  await press("Where am I?");
  expect([commands().length, Socket.all[2]!.sent]).toEqual([3, ["\u0015sb-help\r"]]);
});
it("says that the connection of a terminal is closed, and the help buttons then open a new one", async () => {
  await press("Where am I?");
  await act(async () => Socket.all[1]!.answer());
  await act(async () => { Socket.all[1]!.readyState = 3; Socket.all[1]!.onclose!({ code: 1006 }); });
  expect(list()!.selectedOptions[0]!.textContent).toBe("Help (exited)");
  expect(terminals.shown.join()).toContain("[connection closed: this terminal has ended, + opens a new one]");
  await press("What's running?");
  expect(commands()).toEqual(["", "sb-help", "sb-ps"]);
  expect(Socket.all[1]!.sent).toEqual([]);
});
it("a shell that ends says so once, and a panel that is closed says nothing", async () => {
  await act(async () => Socket.all[0]!.onmessage!({ data: JSON.stringify({ type: "exit", code: 3 }) }));
  await act(async () => { Socket.all[0]!.onclose!({ code: 1000 }); });
  expect(terminals.shown).toEqual(["\r\n\x1b[90m[process exited with code 3]\x1b[0m\r\n"]);
  await press("New terminal");
  await act(async () => root.render(null));
  expect(terminals.shown).toHaveLength(1);
});
