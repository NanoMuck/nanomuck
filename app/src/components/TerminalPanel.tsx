import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { Plus, SquareTerminal, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, WS_URL } from "../api/client";
import { Popover } from "../ui";

export interface TerminalTab { id: string; token: string; title: string; cwd: string; exited: number | null }
export interface TerminalRequest { cwd: string; command: string; nonce: number }

export function terminalSocketUrl(id: string, token: string, eventsUrl = WS_URL): string {
  return eventsUrl.replace(/\/ws\/v1\/events$/, `/ws/v1/terminals/${encodeURIComponent(id)}`) + `?token=${encodeURIComponent(token)}`;
}

function TerminalView({ tab, fontSize, active, onExit }: { tab: TerminalTab; fontSize: number; active: boolean; onExit: (code: number) => void }) {
  const host = useRef<HTMLDivElement | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const term = useRef<Terminal | null>(null);
  const socket = useRef<WebSocket | null>(null);

  useEffect(() => {
    const terminal = new Terminal({
      fontFamily: "'Cascadia Code', 'Cascadia Mono', Consolas, 'DejaVu Sans Mono', monospace",
      fontSize, cursorBlink: true, scrollback: 10000, allowProposedApi: false,
      theme: { background: "#070b10", foreground: "#d9dee8", cursor: "#63e6be", selectionBackground: "#2b3a4e" },
    });
    const addon = new FitAddon();
    terminal.loadAddon(addon);
    terminal.open(host.current!);
    term.current = terminal; fit.current = addon;
    const ws = new WebSocket(terminalSocketUrl(tab.id, tab.token));
    socket.current = ws;
    const sendSize = () => {
      if (!usable(host.current)) return; // hidden, collapsed to a rail or squeezed: keep the grid the shell has, a tiny one garbles the prompt
      try { addon.fit(); } catch { /* not visible yet */ }
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "resize", cols: terminal.cols, rows: terminal.rows }));
    };
    ws.onopen = () => { sendSize(); terminal.focus(); };
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data as string) as { type: string; data?: string; code?: number };
      if (message.type === "output" && message.data) terminal.write(message.data);
      if (message.type === "exit") { terminal.write(`\r\n\x1b[90m[process exited with code ${message.code}]\x1b[0m\r\n`); onExit(message.code ?? 0); }
    };
    ws.onclose = (event) => { if (event.code === 4401 || event.code === 4403) terminal.write("\r\n\x1b[31m[terminal connection refused]\x1b[0m\r\n"); };
    const input = terminal.onData((data) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "input", data })); });
    let frame = 0;
    const observer = new ResizeObserver(() => { window.cancelAnimationFrame(frame); frame = window.requestAnimationFrame(sendSize); });
    observer.observe(host.current!);
    return () => { window.cancelAnimationFrame(frame); observer.disconnect(); input.dispose(); ws.close(); terminal.dispose(); };
    // The session is bound to this tab for its lifetime.
  }, [tab.id, tab.token]);

  useEffect(() => { if (term.current) { term.current.options.fontSize = fontSize; if (usable(host.current)) try { fit.current?.fit(); } catch { /* hidden */ } } }, [fontSize]);
  useEffect(() => { if (active) window.setTimeout(() => { if (usable(host.current)) try { fit.current?.fit(); } catch { /* hidden */ } term.current?.focus(); }, 30); }, [active]);

  return <div className="terminal-host" ref={host} hidden={!active} aria-label={`Terminal ${tab.title}`} />;
}

/** A terminal host that can hold a usable grid: attached, visible, at least about 20 columns by 3 rows. */
export const usable = (element: HTMLElement | null) => !!element && element.offsetParent !== null && element.clientWidth >= 120 && element.clientHeight >= 48;

export function TerminalPanel({ descriptorPath, fontSize, request, hidden, onError, onRequestHandled }: { descriptorPath: string; fontSize: number; request: TerminalRequest; hidden?: boolean; onClose: () => void; onError: (message: string) => void;
  /** A request is opened once: the owner then forgets its command, so a panel that is mounted again does not run it again. */
  onRequestHandled?: (nonce: number) => void }) {
    const [tabs, setTabs] = useState<TerminalTab[]>([]);
    const [active, setActive] = useState<string | null>(null);
    const open = useCallback(async (cwd = "", command = "") => {
      try {
        const session = await api.createTerminal(descriptorPath, cwd, command);
        const tab = { id: session.id, token: session.token, title: session.title, cwd: session.cwd, exited: null };
        setTabs((current) => [...current, tab]);
        setActive(session.id);
      } catch (error) { onError(error instanceof Error ? error.message : String(error)); }
    }, [descriptorPath, onError]);
    const handled = useRef<number | null>(null);
    useEffect(() => {
      if (handled.current === request.nonce) return;
      handled.current = request.nonce;
      void open(request.cwd, request.command);
      onRequestHandled?.(request.nonce);
    }, [request.nonce, request.cwd, request.command, open]);
    const close = async (id: string) => {
      await api.closeTerminal(id).catch(() => undefined);
      setTabs((current) => {
        const next = current.filter((tab) => tab.id !== id);
        setActive((selected) => selected === id ? next.at(-1)?.id ?? null : selected);
        return next;
      });
    };

    const current = tabs.find((tab) => tab.id === active);
    return <section className="terminal-panel" aria-label="Terminal" hidden={hidden}>
      <header>
        <div className="terminal-tabs" role="group" aria-label="Terminal sessions">
          <SquareTerminal size={14} aria-hidden="true" />
          <select aria-label="Terminal session" value={active ?? ""} disabled={tabs.length === 0} onChange={(event) => setActive(event.target.value)}>
            {tabs.map((tab) => <option key={tab.id} value={tab.id} title={tab.cwd}>{tab.title}{tab.exited !== null ? " (exited)" : ""}</option>)}
          </select>
          <button aria-label="New terminal" title="New terminal (Ctrl+Shift+`)" onClick={() => void open()}><Plus size={13} /></button>
          {current && <button aria-label={`Close terminal ${current.title}`} title={`Close terminal ${current.title}`} onClick={() => void close(current.id)}><X size={11} /></button>}
        </div>
        <span className="terminal-hint" title="Each tab is a Linux bash shell inside the NanoMuck runtime (WSL), started in the project folder. Windows drives are under /mnt (E: is /mnt/e).">Linux shell · NanoMuck runtime</span>
        <button className="terminal-help" onClick={() => void open("", "sb-help")} title="Where you are, how Windows and Linux paths map, and the helper commands (sb-help)">Where am I?</button>
        <button className="terminal-help" onClick={() => void open("", "sb-ps")} title="Every running process, grouped by build or simulation, with what each one does (sb-ps)">What's running?</button>
      </header>
      <div className="terminal-body">
        {tabs.map((tab) => <TerminalView key={tab.id} tab={tab} fontSize={fontSize} active={tab.id === active && !hidden} onExit={(code) => setTabs((current) => current.map((item) => item.id === tab.id ? { ...item, exited: code } : item))} />)}
        {!tabs.length && <div className="muted terminal-empty"><span>No terminal open. Use + to start a Linux shell.</span> <Popover label="Terminal help">The shell starts in the project. There, sb-help says where things are and sb-ps what is running.</Popover></div>}
      </div>
    </section>;
}
