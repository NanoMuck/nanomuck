/** Where a link in a project's Markdown file leads. Anything that is not clearly one of the first three is only text. */
export type ProjectLink =
  | { kind: "file"; path: string }
  | { kind: "anchor"; anchor: string }
  | { kind: "web"; url: string }
  | { kind: "text" };

const TEXT: ProjectLink = { kind: "text" };

/**
 * A project can come from a stranger, so a link opens only a file that the project's own list names, reached from the folder of
 * the file it is written in. The target is decoded once, as a browser would, and judged after that: a path that leaves the project,
 * an absolute path, a drive, a \\server and every scheme but http(s) stay text, however they are spelled.
 */
export function resolveProjectLink(from: string, href: string, files: readonly { path: string }[]): ProjectLink {
  if (/^https?:\/\//i.test(href)) {
    try { return new URL(href).host ? { kind: "web", url: href } : TEXT; } catch { return TEXT; }
  }
  const hash = href.indexOf("#");
  let target: string; let anchor: string;
  try {
    target = decodeURIComponent(hash < 0 ? href : href.slice(0, hash));
    anchor = hash < 0 ? "" : decodeURIComponent(href.slice(hash + 1));
  } catch { return TEXT; }
  if (!target) return anchor ? { kind: "anchor", anchor } : TEXT;
  if (target.startsWith("/") || /[\\:]/.test(target)) return TEXT;
  const parts = from.split("/").slice(0, -1);
  for (const part of target.split("/")) {
    if (part === "..") { if (parts.pop() === undefined) return TEXT; }
    else if (part && part !== ".") parts.push(part);
  }
  const path = parts.join("/");
  return files.some(file => file.path === path) ? { kind: "file", path } : TEXT;
}
