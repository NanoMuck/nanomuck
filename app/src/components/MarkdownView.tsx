import type { ReactNode } from "react";

/** How a viewer that can follow links draws one: the label as drawn, the target as written. */
export type MarkdownLink = (label: ReactNode, href: string, key: number) => ReactNode;

/** The anchor GitHub gives a heading, so that a "page.md#part" link finds it. */
export const headingAnchor = (text: string) => text.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/\s/g, "-");

/** Inline Markdown: `code`, **bold**, *italic* / _italic_ and [text](url). Links show their
 * target on hover; they never navigate the IDE window. A `link` renderer draws them instead. */
export function inline(text: string, link?: MarkdownLink): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)|(?<![\w*])\*([^*\s][^*]*)\*(?!\w)|(?<!\w)_([^_\s][^_]*)_(?!\w)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) out.push(text.slice(last, match.index));
    const key = out.length;
    if (match[1] !== undefined) out.push(<code key={key}>{match[1]}</code>);
    else if (match[2] !== undefined) out.push(<strong key={key}>{inline(match[2], link)}</strong>);
    else if (match[3] !== undefined) out.push(link ? link(inline(match[3]), match[4], key) : <span key={key} className="md-link" title={match[4]}>{inline(match[3])}</span>);
    else out.push(<em key={key}>{inline(match[5] ?? match[6], link)}</em>);
    last = match.index + match[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

// "\|" is a bar inside a cell, also in code, as on GitHub.
const cells = (row: string) => row.trim().replace(/^\||(?<!\\)\|$/g, "").split(/(?<!\\)\|/).map((cell) => cell.trim().replaceAll("\\|", "|"));

/** The opening or closing line of a code block, also one indented under a list item. */
const FENCE = /^\s*```/;
const BULLET = /^(\s*)([-*]|\d+\.)\s+/;
interface ListItem { indent: number; ordered: boolean; number: number; text: string }

/** The lines of one list as nested lists: an item indented further than the one above belongs to it. */
function listOf(items: readonly ListItem[], key: number, link?: MarkdownLink): ReactNode {
  const own: { item: ListItem; under: ListItem[] }[] = [];
  for (const item of items) {
    const last = own.at(-1);
    if (last && item.indent > last.item.indent) last.under.push(item);
    else own.push({ item, under: [] });
  }
  const first = own[0].item;
  const List = first.ordered ? "ol" : "ul";
  return <List key={key} start={first.ordered && first.number !== 1 ? first.number : undefined}>
    {own.map(({ item, under }, i) => <li key={i}>{inline(item.text, link)}{under.length > 0 && listOf(under, 0, link)}</li>)}
  </List>;
}

/** Read-only Markdown preview built as React elements: no HTML from the file is ever
 * injected, so a project's README cannot run script inside the IDE. */
export function MarkdownView({ source, link }: { source: string; link?: MarkdownLink }) {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let index = 0;
  const isBlockStart = (line: string) => /^(#{1,6}\s|\s*```|>|\s*[-*]\s|\s*\d+\.\s|\|)/.test(line) || /^(-{3,}|\*{3,})\s*$/.test(line);
  while (index < lines.length) {
    const line = lines[index];
    const key = blocks.length;
    if (!line.trim()) { index++; continue; }
    if (FENCE.test(line)) {
      const body: string[] = [], indent = new RegExp(`^\\s{0,${line.search(/\S/)}}`); // the block's own indent is not part of its text
      for (index++; index < lines.length && !FENCE.test(lines[index]); index++) body.push(lines[index].replace(indent, ""));
      index++;
      blocks.push(<pre key={key}><code>{body.join("\n")}</code></pre>);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const Tag = `h${heading[1].length}` as "h1";
      blocks.push(<Tag key={key} data-anchor={headingAnchor(heading[2])}>{inline(heading[2], link)}</Tag>);
      index++;
      continue;
    }
    if (/^(-{3,}|\*{3,})\s*$/.test(line)) { blocks.push(<hr key={key} />); index++; continue; }
    if (line.startsWith(">")) {
      const body: string[] = [];
      for (; index < lines.length && lines[index].startsWith(">"); index++) body.push(lines[index].replace(/^>\s?/, ""));
      blocks.push(<blockquote key={key}><MarkdownView source={body.join("\n")} link={link} /></blockquote>);
      continue;
    }
    if (line.trimStart().startsWith("|") && index + 1 < lines.length && /^\s*\|?\s*:?-{3,}/.test(lines[index + 1])) { // a table, also one indented under a list item
      const header = cells(line);
      const rows: string[][] = [];
      for (index += 2; index < lines.length && lines[index].trimStart().startsWith("|"); index++) rows.push(cells(lines[index]));
      blocks.push(<table key={key}><thead><tr>{header.map((cell, i) => <th key={i}>{inline(cell, link)}</th>)}</tr></thead>
        <tbody>{rows.map((row, r) => <tr key={r}>{row.map((cell, i) => <td key={i}>{inline(cell, link)}</td>)}</tr>)}</tbody></table>);
      continue;
    }
    if (BULLET.test(line)) {
      const items: ListItem[] = [];
      for (; index < lines.length && (BULLET.test(lines[index]) || (/^\s{2,}\S/.test(lines[index]) && !FENCE.test(lines[index]) && items.length)); index++) {
        const bullet = BULLET.exec(lines[index]);
        if (bullet) items.push({ indent: bullet[1].length, ordered: /\d/.test(bullet[2]), number: Number.parseInt(bullet[2], 10), text: lines[index].slice(bullet[0].length) });
        else items[items.length - 1].text += " " + lines[index].trim();
      }
      blocks.push(listOf(items, key, link));
      continue;
    }
    const paragraph: string[] = [];
    for (; index < lines.length && lines[index].trim() && !isBlockStart(lines[index]); index++) paragraph.push(lines[index].trim());
    if (!paragraph.length) { paragraph.push(line.trim()); index++; }
    blocks.push(<p key={key}>{inline(paragraph.join(" "), link)}</p>);
  }
  return <div className="markdown-view">{blocks}</div>;
}
