import { DOC_GROUPS, type DocPage } from "../ide/docs";
import { headingAnchor } from "./MarkdownView";

/** A chapter (level 2) or a part of one (level 3) of a page, with the anchor that its heading has on screen. */
export interface Chapter { level: 2 | 3; name: string; anchor: string }

/** The headings of a page in their order. A line of a code block that begins with # is none. */
export function chaptersOf(text: string): Chapter[] {
  const chapters: Chapter[] = [];
  let code = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) { code = !code; continue; }
    const heading = code ? null : /^(##|###)\s+(.*)$/.exec(line);
    if (heading) chapters.push({ level: heading[1]!.length as 2 | 3, name: heading[2]!.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*]/g, ""), anchor: headingAnchor(heading[2]!) });
  }
  return chapters;
}

/** The chapters of the page on screen, to go to one. */
export function DocsContents({ chapters, onGo }: { chapters: Chapter[]; onGo: (anchor: string) => void }) {
  return <nav className="docs-list" aria-label="Contents"><ul>
    {chapters.map((chapter, index) => <li key={index} data-level={chapter.level}><button type="button" className="docs-link" onClick={() => onGo(chapter.anchor)}>{chapter.name}</button></li>)}
  </ul></nav>;
}

/** Every page of the app in its group, to open one. */
export function DocsPages({ current, onGo }: { current: DocPage; onGo: (page: DocPage) => void }) {
  return <nav className="docs-list docs-pages" aria-label="All pages">
    {DOC_GROUPS.map(group => <section key={group.name}><strong>{group.name}</strong><ul>
      {group.pages.map(([page, name]) => <li key={page}><button type="button" className="docs-link" aria-current={page === current ? "page" : undefined} onClick={() => onGo(page)}>{name}</button></li>)}
    </ul></section>)}
  </nav>;
}
