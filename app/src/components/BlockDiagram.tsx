import { ArrowUp } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { blockDiagram, INPUTS, markOf, OUTPUTS, shortMarks, unseen, WIDTH, type Box, type Link } from "../ide/blockDiagram";
import type { HierarchyNode } from "../types";
import "./block-diagram.css";

/** Names beside a wire: the first ones, and how many more there are. */
const some = (nets: readonly string[], most = 2) => nets.length > most ? `${nets.slice(0, most).join(", ")} +${nets.length - most}` : nets.join(", ");
const short = (text: string, most: number) => text.length > most ? `${text.slice(0, most - 1)}…` : text;
/** A soft line through the places of a wire. */
const curve = ({ path }: Link) => path.map(({ x, y }, index) => { const last = path[index - 1], half = last && (last.x + x) / 2; return !last ? `M${x} ${y}` : last.y === y ? `L${x} ${y}` : `C${half} ${last.y} ${half} ${y} ${x} ${y}`; }).join("");
const counted = (count: number) => `${count} ${count === 1 ? "block" : "blocks"}`;

/** The blocks inside one module and the wires between them. Enter or a double click goes into a block, Backspace goes back. */
export function BlockDiagram({ way, own, selected, onSelect, onGo }: {
  /** From the top to the module that is shown. */
  way: HierarchyNode[]; /** The blocks that the project builds on their own, by their module. */ own?: Record<string, { sources: string[] }>; selected: string; onSelect: (path: string) => void; onGo: (path: string) => void;
}) {
  const module = way.at(-1)!, parent = way.at(-2), id = useId(), svg = useRef<SVGSVGElement>(null), sheet = useRef<HTMLDivElement>(null), moved = useRef(false);
  const [names, setNames] = useState(false), [said, setSaid] = useState<{ of: string; words: string } | null>(null);
  const { boxes, links, everywhere, selves, guessed, blocks, width, height } = useMemo(() => blockDiagram(module, names ? 180 : 84), [module, names]);
  const title = (box: string) => {
    if (box === INPUTS || box === OUTPUTS) return box === INPUTS ? "the inputs" : "the outputs";
    const { instance = box, branch } = boxes.find((one) => one.id === box)?.node ?? {}, twin = branch && boxes.some(({ id: other, node }) => other !== box && node?.instance === instance);
    return twin ? `${instance} [${branch}]` : instance;
  };
  /** The words below a name: its twins stay apart also when the words are cut. */
  const marked = (node: HierarchyNode) => { const twins = boxes.flatMap(({ node: one }) => one?.instance === node.instance ? [one] : []); return shortMarks(twins.map(markOf), 21)[twins.indexOf(node)]; };
  const branches = boxes.flatMap(({ node }) => node?.branch && !/^line \d+$/.test(node.branch) ? [node.branch] : []);
  const between = links.some(({ from, to }) => { const [a, b] = [from, to].map((id) => boxes.find((one) => one.id === id)?.node?.branch); return a && b && a !== b; });
  const go = (path: string) => { moved.current = true; setSaid(null); onGo(path); };
  // The block that had the focus is gone with its sheet: the new sheet takes the keys, and says what it is.
  useEffect(() => { if (moved.current) { moved.current = false; svg.current?.focus(); } }, [module]);
  // A sheet can be larger than its window: it opens at the chosen block, else at the first one.
  useLayoutEffect(() => {
    const at = sheet.current, box = boxes.find((one) => one.id === selected) ?? boxes[0];
    if (at && box) { at.scrollLeft = box.x + WIDTH / 2 - at.clientWidth / 2; at.scrollTop = box.y + box.h / 2 - at.clientHeight / 2; }
  }, [boxes]);
  const into = ({ node, inside }: Box) => {
    if (!node) return;
    const files = node.kind === "macro" && own?.[node.module]?.sources || [], why = unseen(node, files);
    if (inside) return go(node.path);
    onSelect(node.path); // the buttons below are those of the chosen block, and so are these words
    setSaid({ of: node.path, words: `${node.instance}${why ? `: ${why}` : " has no blocks inside."}${files.length ? ` The ${files.length > 1 ? "buttons below open" : "button below opens"} it.` : ""}` });
  };
  const onKeyDown = (event: KeyboardEvent, box?: Box) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key === "Backspace" && parent) go(parent.path); else if (event.key === "Enter" && box) into(box); else return;
    event.preventDefault(); event.stopPropagation();
  };
  const called = (node: HierarchyNode) => `${node.instance}, module ${node.module}${node.generated ? ", inside a generate block" : ""}${markOf(node) && `, ${markOf(node)}`}`;
  const about = ({ id, node, inside }: Box) => {
    const to = links.filter((link) => link.from === id && !link.open).map((link) => title(link.to)), from = links.filter((link) => link.to === id && !link.open).map((link) => title(link.from));
    const open = links.filter((link) => link.open && [link.from, link.to].includes(id)).map((link) => title(link.from === id ? link.to : link.from));
    return [called(node!), inside ? `${counted(inside)} inside` : !unseen(node!) && "no blocks inside", from.length && `gets wires from ${from.join(", ")}`, to.length && `gives wires to ${to.join(", ")}`, open.length && `shares wires with ${open.join(", ")}`].filter(Boolean).join("; ");
  };

  return <section className="blocks" aria-label="Block diagram">
    <div className="blocks-bar">
      <nav aria-label="Where you are">{way.map((node, index) => index < way.length - 1 ? <span key={node.path}><button type="button" onClick={() => go(node.path)}>{node.instance}</button> › </span> : <strong key={node.path} aria-current="location">{node.instance}</strong>)}</nav>
      {parent && <button type="button" title="Backspace" onClick={() => go(parent.path)}><ArrowUp size={13} /> Back to {parent.instance}</button>}
      <label><input type="checkbox" checked={names} onChange={(event) => setNames(event.target.checked)} /> Names of the wires</label>
    </div>
    <div className="blocks-sheet" ref={sheet}>{blocks === 0 ? <p>{module.instance} has no blocks inside.</p> :
      <svg ref={svg} width={width} height={height} viewBox={`0 0 ${width} ${height}`} tabIndex={0} role="group" aria-label={`Blocks in ${module.instance}`} aria-describedby={id} onKeyDown={(event) => onKeyDown(event)}>
        <defs><marker id={`${id}-tip`} viewBox="0 0 8 8" refX="8" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M0 0 L8 4 L0 8 z" /></marker></defs>
        {links.map((link) => { const tip = `url(#${id}-tip)`; return <g key={`${link.from} ${link.to}`} className={`block-wire${link.from === selected || link.to === selected ? " selected" : ""}`}>
          <path d={curve(link)} markerEnd={link.back || link.open ? undefined : tip} markerStart={link.back && !link.open ? tip : undefined}><title>{`${title(link.from)} ${link.open ? "–" : "→"} ${title(link.to)}: ${some(link.nets, 12)}`}</title></path>
          {names && <text x={link.path[0]!.x + 10} y={link.path[0]!.y - 3}>{short(some(link.nets), 24)}</text>}</g>; })}
        {boxes.map((box) => { const { node } = box, mark = node && marked(node), middle = box.y + box.h / 2 - (mark ? 8 : 0); return !node
          ? <g key={box.id} className="block-pins"><rect x={box.x} y={box.y} width={WIDTH} height={box.h} rx="4" /><text x={box.x + WIDTH / 2} y={middle + 4}>{box.id === INPUTS ? "Inputs" : "Outputs"}</text></g>
          : <g key={box.id} className={`block block-${node.kind}${selected === node.path ? " selected" : ""}`} tabIndex={0} role="button" aria-label={about(box)} aria-pressed={selected === node.path}
            onFocus={() => onSelect(node.path)} onClick={() => onSelect(node.path)} onDoubleClick={() => into(box)} onKeyDown={(event) => onKeyDown(event, box)}>
            <title>{called(node)}</title><rect x={box.x} y={box.y} width={WIDTH} height={box.h} rx="4" />{box.inside > 0 && <rect className="block-more" x={box.x + 4} y={box.y + 4} width={WIDTH - 8} height={box.h - 8} rx="2" />}
            <text x={box.x + WIDTH / 2} y={middle - 4}>{short(node.instance, 21)}</text><text className="block-module" x={box.x + WIDTH / 2} y={middle + 13}>{short(node.module, 21)}</text>{mark && <text className="block-mark" x={box.x + WIDTH / 2} y={middle + 29}>{mark}</text>}</g>; })}
      </svg>}</div>
    <div className="blocks-notes" id={id}>
      {blocks > 0 && <p>{boxes.some(({ inside }) => inside) && "A block with a double frame has blocks inside: a double click or Enter goes in. "}Only wires that go straight from block to block are drawn. What the code of {module.module} does between them stands in its source.{links.some(({ open }) => open) && " Where a line has no arrow, NanoMuck does not know in which direction the signal goes."}</p>}
      {branches.length > 0 && <p>Some blocks are built only under a condition, for example <code>{short(branches[0]!, 60)}</code>. NanoMuck does not work out which ones are built, so it shows all of them.{between && " A line between two such blocks is there only when both are built."}</p>}
      {blocks > boxes.filter(({ node }) => node).length && <p className="blocks-left">{module.instance} has {blocks} blocks. These are the {boxes.filter(({ node }) => node).length} largest; <b>Tree</b> lists all of them.</p>}
      {everywhere.length > 0 && <p>Not drawn, because they go to many blocks: {everywhere.slice(0, 12).map(({ net, blocks: count }) => `${net} (${count})`).join(", ")}{everywhere.length > 12 && ` and ${everywhere.length - 12} more`}.</p>}
      {selves.length > 0 && <p>Not drawn, because one block drives and reads the same wire: {selves.slice(0, 12).map(({ id: own, nets }) => `${title(own)} (${some(nets)})`).join(", ")}{selves.length > 12 && ` and ${selves.length - 12} more`}. In a generate loop such a wire can go from one copy to the next.</p>}
      {guessed.length > 0 && <p>The code has a name or a calculation in the brackets, such as [i] or [i+1], behind {some(guessed, 4)}. NanoMuck does not work out which bits that is, so it can draw a line too many there.</p>}
    </div>
    <p className="blocks-said" role="status">{said?.of === selected && said.words}</p>
  </section>;
}
