import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client";
import type { DesignHierarchy, HierarchyNode, ProjectInfo } from "../types";
import { Modal } from "../ui";

const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const KIND_LABEL: Record<string, string> = { module: "module", macro: "hard macro", cell: "library cell", missing: "missing", recursive: "recursive" };

/** What is not right with the design: also that modules above the chosen top are left out. Nothing here means that it is connected. */
export function findingsIn({ issues, warnings, above, problems }: Pick<DesignHierarchy, "issues" | "warnings" | "above" | "problems">): string[] {
  const left = above?.length ? problems?.find(problem => problem.useTop && !warnings.includes(problem.message ?? ""))?.message ?? `Not in the design: ${above.join(", ")}.` : null;
  return [...issues, ...warnings, ...(left ? [left] : [])];
}

/** What the wafer.space template's chip_top connects a chip_core port to. */
export function waferSpacePadLink(port: string): string | undefined {
  const links: Record<string, string> = {
    clk: "clk_PAD (clock input pad)", rst_n: "rst_n_PAD (reset input pad)",
    input_in: "input_PAD[i]: value read from the pad", input_pu: "input_PAD[i]: pull-up enable", input_pd: "input_PAD[i]: pull-down enable",
    bidir_in: "bidir_PAD[i]: value read from the pad", bidir_out: "bidir_PAD[i]: value driven out", bidir_oe: "bidir_PAD[i]: output enable",
    bidir_cs: "bidir_PAD[i]: Schmitt-trigger input", bidir_sl: "bidir_PAD[i]: slow slew", bidir_ie: "bidir_PAD[i]: input enable",
    bidir_pu: "bidir_PAD[i]: pull-up enable", bidir_pd: "bidir_PAD[i]: pull-down enable", analog: "analog_PAD[i] (direct)",
    VDD: "core supply (VDD pads)", VSS: "core ground (VSS pads)",
  };
  return links[port];
}

/** Paths of nodes whose path, instance or module name matches the filter, plus their ancestors. */
export function matchingPaths(tree: HierarchyNode | null, filter: string): Set<string> | null {
  if (!tree || !filter.trim()) return null;
  const needle = filter.trim().toLowerCase();
  const keep = new Set<string>();
  const walk = (node: HierarchyNode, ancestors: string[]): boolean => {
    const own = node.path.toLowerCase().includes(needle) || node.module.toLowerCase().includes(needle);
    const child = node.children.map((item) => walk(item, [...ancestors, node.path])).some(Boolean);
    if (own || child) { keep.add(node.path); ancestors.forEach((path) => keep.add(path)); }
    return own || child;
  };
  walk(tree, []);
  return keep;
}

function findNode(tree: HierarchyNode | null, path: string): { node: HierarchyNode; parent: HierarchyNode | null } | null {
  if (!tree) return null;
  const stack: [HierarchyNode, HierarchyNode | null][] = [[tree, null]];
  while (stack.length) {
    const [node, parent] = stack.pop()!;
    if (node.path === path) return { node, parent };
    node.children.forEach((child) => stack.push([child, node]));
  }
  return null;
}

function TreeRow({ node, depth, open, toggle, selected, select, visible }: {
  node: HierarchyNode; depth: number; open: Set<string>; toggle: (path: string) => void;
  selected: string; select: (path: string) => void; visible: Set<string> | null;
}) {
  if (visible && !visible.has(node.path)) return null;
  const expanded = open.has(node.path) || Boolean(visible);
  return <>
    <li className={`hier-row ${selected === node.path ? "selected" : ""} hier-${node.kind}`} style={{ paddingLeft: 6 + depth * 14 }}>
      <button className="hier-twisty" aria-label={expanded ? `Collapse ${node.instance}` : `Expand ${node.instance}`} disabled={!node.children.length} onClick={() => toggle(node.path)}>{node.children.length ? (expanded ? "▾" : "▸") : "·"}</button>
      <button className="hier-name" onClick={() => select(node.path)} title={node.path}>
        <b>{node.instance}</b> <span>{node.module}</span>
        {node.kind !== "module" && <em>{KIND_LABEL[node.kind] ?? node.kind}</em>}
        {node.placement && <em className="hier-placed">placed</em>}
        {node.generated && <em>generate</em>}
        {node.children.length > 0 && <small>{node.children.length}</small>}
      </button>
    </li>
    {expanded && node.children.map((child) => <TreeRow key={child.path} node={child} depth={depth + 1} open={open} toggle={toggle} selected={selected} select={select} visible={visible} />)}
  </>;
}

/** The design's instance tree from its own RTL: navigate instances, see ports and how each
 * is connected, jump to definitions and instantiations, and see hard macros with their
 * placement. Integration problems (missing modules, SRAM placements that name no instance,
 * macros without a placement) are listed at the top. */
export function DesignHierarchyPanel({ project, initialPath, onOpenSource, onOpenTarget, onClose }: {
  project: ProjectInfo; initialPath?: string; onOpenSource: (path: string, line: number) => void; onOpenTarget?: () => void; onClose: () => void;
}) {
  const [view, setView] = useState<"synthesis" | "simulation">("synthesis");
  const [data, setData] = useState<DesignHierarchy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState(initialPath ?? "");
  const [filter, setFilter] = useState("");
  const shownTop = useRef("");
  const asked = useRef(0);

  const load = useCallback(async () => {
    const mine = ++asked.current;   // a late answer to an older question counts no more
    try {
      const next = await api.designHierarchy(project.descriptorPath, view);
      if (mine !== asked.current) return;
      setData(next); setError(null);
      if (next.tree) {
        // Open the root, and every ancestor of a requested instance so it is visible.
        const ancestors = (initialPath ?? "").split(".").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("."));
        const top = next.tree.path;
        if (shownTop.current !== top) {   // the other view can start at another module
          const first = !shownTop.current;
          shownTop.current = top;
          setOpen((current) => new Set([...current, top, ...ancestors]));
          setSelected((current) => current && (first || findNode(next.tree, current)) ? current : top);
        }
      }
    } catch (reason) { if (mine === asked.current) setError(message(reason)); }
  }, [project.descriptorPath, view, initialPath]);
  useEffect(() => { void load(); }, [load]);

  const visible = useMemo(() => matchingPaths(data?.tree ?? null, filter), [data, filter]);
  const found = findNode(data?.tree ?? null, selected);
  const node = found?.node;
  const toggle = (path: string) => setOpen((current) => { const next = new Set(current); if (next.has(path)) next.delete(path); else next.add(path); return next; });
  const expandAll = () => { const all = new Set<string>(); const walk = (item: HierarchyNode) => { all.add(item.path); item.children.forEach(walk); }; if (data?.tree) walk(data.tree); setOpen(all); };
  const ports = node?.ports ?? [];
  const waferSpace = String(project.descriptor.target?.profile ?? "").startsWith("wafer-space");
  const test = view === "simulation" && project.descriptor.simulation?.top;
  const unused = data?.unused.filter(name => !data.above?.includes(name)) ?? []; // what is above the top has its own words
  const connected = node ? Object.entries(node.connections) : [], findings = data ? findingsIn(data) : [];
  // Two files with a module of one name: Verilator takes the first one on the project's list, and so must this window. Icarus Verilog and Yosys stop.
  const listed = [...project.descriptor.design?.sources ?? [], ...project.descriptor.design?.testbenches ?? []];
  const named = (data?.problems ?? []).flatMap(({ choose }) => choose && choose.module === node?.module ? choose.files : []);
  const copies = listed.filter(file => named.includes(file)), used = copies.length > 1 ? copies[0]! : null;
  const place = used && used !== node?.file ? { file: used, line: 1 } : node?.file ? { file: node.file, line: node.line ?? 1 } : null;

  return <Modal open title="Design hierarchy" size={880} onClose={onClose}><div className="project-settings hier-panel">
    <div className="dialog-bar"><strong>{data?.top ?? project.descriptor.design?.top}</strong>
      <small>Indexed from your RTL sources{test ? " and test files" : ""} (no tools run). {data ? `${data.modules} modules, ${data.instances} instances.` : ""} Generate loops appear once; parameters are shown as written.</small></div>
    {error && <div className="flow-error"><strong>Error</strong><span>{error}</span></div>}
    <div className="hier-toolbar">
      <div className="layout-run-tabs" aria-label="Hierarchy view">
        <button className={view === "synthesis" ? "active" : ""} onClick={() => setView("synthesis")} title="SYNTHESIS defined, as the build sees the design">Synthesis view</button>
        <button className={view === "simulation" ? "active" : ""} onClick={() => setView("simulation")} title="As the simulator sees the project, from the test down">Simulation view</button>
      </div>
      <input aria-label="Filter instances" placeholder="Filter by instance or module…" value={filter} onChange={(event) => setFilter(event.target.value)} />
      <button disabled={!data?.tree} title={data?.tree ? undefined : "The design is still being read"} onClick={expandAll}>Expand all</button>
      <button onClick={() => void load()}>Refresh</button>
    </div>
    {data && view === "simulation" && !test && <p className="hier-ok hier-no-test">No test is set in Project settings, so this view starts at the design.</p>}
    {findings.length > 0 && <ul className="hier-issues tt-bad">{findings.map((item) => <li key={item}>{item}</li>)}</ul>}
    {data && findings.length === 0 && <p className="hier-ok tt-ok">Every instance resolves to a module or a known macro{view === "synthesis" && Array.isArray(project.descriptor.target?.srams) ? ", and every SRAM placement names a real macro instance" : ""}.</p>}
    {data && unused.length > 0 && <p className="hier-unused">{test ? "The test " : ""}{data.top} does not use these modules, so {test ? "this simulation does not test them" : "they are not checked and not built"}: {unused.map((name, index) => <span key={name}>{index ? ", " : ""}<code>{name}</code></span>)}. {test ? "If you want them tested, choose another test in Project settings." : "If one of them is your whole design, choose it as Top module in Project settings."} If not, you can leave them.</p>}
    {!data ? <p>Loading…</p> : !data.tree ? <p>{test ? "The top of the test is not defined in the test files." : "The design top is not defined in the sources."}</p> :
      <div className="hier-body">
        <ul className="hier-tree" aria-label="Instance tree"><TreeRow node={data.tree} depth={0} open={open} toggle={toggle} selected={selected} select={setSelected} visible={visible} /></ul>
        <div className="hier-detail">{node && <>
          <h3>{node.instance} <span>{node.module}</span></h3>
          <code className="hier-path">{node.path}</code>
          <p>{KIND_LABEL[node.kind] ?? node.kind}{node.generated ? " · inside a generate block" : ""}{node.children.length ? ` · ${node.children.length} child instance(s)` : ""}</p>
          <div className="ws-actions">
            {place && <button onClick={() => onOpenSource(place.file, place.line)}>Open definition ({place.file}:{place.line})</button>}
            {found?.parent?.file && node.instantiatedAt && <button onClick={() => onOpenSource(found.parent!.file!, node.instantiatedAt!)}>Open instantiation ({found.parent.file}:{node.instantiatedAt})</button>}
          </div>
          {used && <p className="hier-copies tt-bad">{copies.length === 2 ? "Two" : copies.length} files have a module {node.module}: {copies.join(", ")}. Verilator uses the one in {used}, the first in your list of files. Icarus Verilog and a chip build stop at this. Take the other {copies.length === 2 ? "file" : "files"} out of Circuit files in Project settings.</p>}
          {node.kind === "missing" && <p className="tt-bad">No source defines {node.module}. Add its file to the design sources{test ? ", or to the test files when only the test uses it" : ", or declare it as a macro of the target"}.</p>}
          {node.kind === "macro" && <p>{node.placement ? <>Placed at ({node.placement.location.join(", ")}) µm, orientation {node.placement.orientation ?? "N"}.</> : <span className="tt-bad">Not placed: add it to the target's SRAM macros.</span>} {onOpenTarget && <button onClick={onOpenTarget}>Open target settings</button>}</p>}
          {Object.keys(node.params).length > 0 && <><h4>Parameters</h4><table className="ws-table"><tbody>{Object.entries(node.params).map(([name, value]) => <tr key={name}><td>{name}</td><td><code>{value}</code></td></tr>)}</tbody></table></>}
          {(ports.length > 0 || connected.length > 0) && <><h4>Ports and connections</h4>
            <table className="ws-table hier-ports"><thead><tr><th>Port</th><th>Dir</th><th>Width</th><th>Connected to (in the parent)</th></tr></thead><tbody>
              {(ports.length ? ports : connected.map(([name]) => ({ name, direction: "", range: "" }))).map((port) => {
                const expression = node.connections[port.name] ?? (node.connections["*"] ? port.name + " (.*)" : undefined);
                return <tr key={port.name} className={expression === undefined && node.path !== data.tree!.path ? "hier-open" : ""}><td><code>{port.name}</code></td><td>{port.direction}</td><td>{port.range}</td>
                  <td>{node.path === data.tree!.path ? (waferSpace && waferSpacePadLink(port.name) ? <span className="hier-pad">chip_top → {waferSpacePadLink(port.name)}</span> : <small>top-level port</small>) : expression === undefined ? <span className="tt-bad">unconnected</span> : expression === "" ? <span className="tt-bad">left open ()</span> : <code>{expression}</code>}</td></tr>;
              })}
            </tbody></table></>}
        </>}</div>
      </div>}
  </div></Modal>;
}
