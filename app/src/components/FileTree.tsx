import { ChevronDown, ChevronRight, FileCode2, Folder, FolderOpen } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { ProjectFile } from "../types";
import { buildTree, type TreeNode } from "../project/tree";
import { openAt } from "../wave/ui/ContextMenu";
import { inDesktopApp } from "../ide/desktop";
import { canStandBeside } from "./SideFile";

export type TreeAction = "add-files" | "new-file" | "new-folder" | "rename" | "trash" | "trash-list" | "refresh" | "terminal" | "copy-path" | "show" | "side";
export interface TreeMenuTarget { path: string; kind: "file" | "directory" | "root" }

/** Where the menu opens: at the mouse, or under the row when a key asked for it. */
const placeOf = (event: { clientX: number; clientY: number; currentTarget: Element }): [number, number] => {
  if (event.clientX || event.clientY) return [event.clientX, event.clientY];
  const row = event.currentTarget.getBoundingClientRect();
  return [row.left + 24, row.bottom];
};

function Node({ node, selected, onOpen, onMenu }: { node: TreeNode; selected: string | null; onOpen: (path: string) => void; onMenu?: (target: TreeMenuTarget, x: number, y: number) => void }) {
  const [expanded, setExpanded] = useState(true);
  const directory = node.kind === "directory";
  return (
    <li>
      <button
        className={`tree-row ${selected === node.path ? "selected" : ""}`} data-path={node.path} data-kind={directory ? "directory" : "file"} aria-expanded={directory ? expanded : undefined}
        onClick={() => (directory ? setExpanded(!expanded) : onOpen(node.path))}
        onContextMenu={(event) => { if (!onMenu) return; event.preventDefault(); event.stopPropagation(); onMenu({ path: node.path, kind: directory ? "directory" : "file" }, ...placeOf(event)); }}
        title={node.path}
      >
        {directory ? expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} /> : <span className="tree-spacer" />}
        {directory ? expanded ? <FolderOpen size={15} /> : <Folder size={15} /> : <FileCode2 size={14} />}
        <span>{node.name}</span>
      </button>
      {directory && expanded && node.children.length > 0 && (
        <ul className="tree-children">
          {node.children.map((child) => <Node key={child.path} node={child} selected={selected} onOpen={onOpen} onMenu={onMenu} />)}
        </ul>
      )}
    </li>
  );
}

/** `problem`: the folder could not be read, so the shown list may be old. */
export function FileTree({ files, problem = false, selected, onOpen, onAction }: { files: ProjectFile[]; problem?: boolean; selected: string | null; onOpen: (path: string) => void; onAction?: (action: TreeAction, target: TreeMenuTarget) => void }) {
  const tree = useMemo(() => buildTree(files), [files]);
  const [menu, setMenu] = useState<{ target: TreeMenuTarget; x: number; y: number } | null>(null);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("resize", close);
    return () => { window.removeEventListener("click", close); window.removeEventListener("resize", close); };
  }, [menu]);
  const wrap = useRef<HTMLDivElement>(null), list = useRef<HTMLDivElement>(null), from = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!menu || !list.current) return;
    openAt(list.current, menu.x, menu.y);
    from.current = document.activeElement as HTMLElement | null;
    list.current.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
  }, [menu]);
  const step = (items: HTMLElement[], key: string) => {
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[key === "Home" ? 0 : key === "End" ? items.length - 1 : key === "ArrowDown" ? Math.min(items.length - 1, at + 1) : Math.max(0, at - 1)]?.focus();
  };
  const menuKeys = (event: KeyboardEvent) => {
    event.stopPropagation();
    if (event.key === "Escape" || event.key === "Tab") { event.preventDefault(); setMenu(null); from.current?.focus(); return; }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    step([...list.current!.querySelectorAll<HTMLElement>("button:not(:disabled)")], event.key);
  };
  /** The arrows walk through the rows and open and close folders; F2 renames, Delete moves to the project trash. */
  const treeKeys = (event: KeyboardEvent) => {
    const row = (event.target as Element).closest<HTMLElement>(".tree-row");
    if (!row || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    const target = { path: row.dataset.path!, kind: row.dataset.kind as TreeMenuTarget["kind"] }, open = row.getAttribute("aria-expanded");
    const rows = [...wrap.current!.querySelectorAll<HTMLElement>(".tree-row")];
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) step(rows, event.key);
    else if (event.key === "ArrowRight" && open === "false" || event.key === "ArrowLeft" && open === "true") row.click();
    else if (event.key === "ArrowRight" && open === "true") step(rows, "ArrowDown");
    else if (event.key === "ArrowLeft") row.closest("ul")!.closest("li")?.querySelector<HTMLElement>(".tree-row")?.focus();
    else if (event.key === "F2" && onAction) onAction("rename", target);
    else if (event.key === "Delete" && onAction) onAction("trash", target);
    else return;
    event.preventDefault();
  };
  const openMenu = onAction ? (target: TreeMenuTarget, x: number, y: number) => setMenu({ target, x, y }) : undefined;
  const item = (action: TreeAction, label: string, enabled = true) => <button role="menuitem" disabled={!enabled} onClick={() => { setMenu(null); onAction?.(action, menu!.target); }}>{label}</button>;
  return <div ref={wrap} className="file-tree-wrap" onKeyDown={treeKeys} onContextMenu={(event) => { if (!openMenu) return; event.preventDefault(); openMenu({ path: "", kind: "root" }, event.clientX, event.clientY); }}>
    {problem && <p role="status" className="file-tree-problem">The project folder cannot be read now. This list may be old.</p>}
    <ul className="file-tree">{tree.map((node) => <Node key={node.path} node={node} selected={selected} onOpen={onOpen} onMenu={openMenu} />)}</ul>
    {menu && createPortal(<div ref={list} className="tree-menu" role="menu" aria-label={menu.target.path || "Project folder"} onKeyDown={menuKeys} onClick={(event) => event.stopPropagation()} onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); }}>
      {menu.target.kind === "file" && item("side", "Open to the side", canStandBeside(menu.target.path))}
      {item("new-file", "New file…", menu.target.kind !== "file")}
      {item("new-folder", "New folder…", menu.target.kind !== "file")}
      {item("rename", "Rename / move…", menu.target.kind !== "root")}
      {item("trash", "Move to project trash", menu.target.kind !== "root")}
      <div className="menu-separator" />
      {item("trash-list", "Project trash…")}
      {item("refresh", "Refresh the file list")}
      {item("terminal", "Open terminal here")}
      {inDesktopApp() && item("show", "Show in folder")}
      {item("copy-path", "Copy relative path", menu.target.kind !== "root")}
    </div>, document.body)}
  </div>;
}
