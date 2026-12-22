import { Children, isValidElement, useRef, type ReactNode } from "react";
import { resolveProjectLink } from "../ide/projectLink";
import { ExternalLink } from "./ExternalLink";
import { MarkdownView } from "./MarkdownView";

/** The words of a drawn label, for a link that needs them as text. */
const words = (node: ReactNode): string => Children.toArray(node).map(child =>
  isValidElement<{ children?: ReactNode }>(child) ? words(child.props.children) : String(child)).join("");

/** A project's Markdown file. Its links open the project's own files in the editor; what cannot be opened stays text. */
export function ProjectMarkdown({ path, source, files, onOpenFile }: { path: string; source: string; files: readonly { path: string }[]; onOpenFile: (path: string) => void }) {
  const page = useRef<HTMLDivElement>(null);
  const toHeading = (anchor: string) => {
    const heading = [...page.current?.querySelectorAll<HTMLElement>("[data-anchor]") ?? []].find(item => item.dataset.anchor === anchor);
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView?.({ block: "start" });
  };
  return <div ref={page} className="project-markdown"><MarkdownView source={source} link={(label, href, key) => {
    const to = resolveProjectLink(path, href, files);
    if (to.kind === "web") return <ExternalLink key={key} url={to.url} label={words(label)} />;
    if (to.kind === "text") return <span key={key} title={href}>{label}</span>;
    return <button key={key} type="button" className="project-link" title={to.kind === "file" ? `Open ${to.path}` : undefined}
      onClick={() => to.kind === "file" ? onOpenFile(to.path) : toHeading(to.anchor)}>{label}</button>;
  }} /></div>;
}
