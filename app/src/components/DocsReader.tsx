import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import { Button, ErrorState, Loading, Modal, modalOpen } from "../ui";
import { DOC_COMMAND, DOC_GO, DOC_PAGES, closeDoc, docReadTo, keepDocReadTo, loadDoc, resolveDocLink, useDocRequest, withOpenButtons, type DocPage } from "../ide/docs";
import { tour } from "../learning/tourStore";
import { DocsContents, DocsPages, chaptersOf } from "./DocsContents";
import { DocsFind } from "./DocsFind";
import { MarkdownView } from "./MarkdownView";
import "./docs-reader.css";

/**
 * The documentation page an (i) asked for, shown by the app itself in a dialog over whatever is open, a dialog included:
 * its typed work stays underneath. Mounted once, by App. Links between bundled pages are followed here; anything else is
 * written out, so it can be copied.
 */
export function DocsReader() {
  const request = useDocRequest();
  return request ? <Reader key={request.id} start={request.page} /> : null;
}

/** The name of a page: its first heading, without the marks of a code or bold word. */
const nameOf = (text?: string) => /^#\s+(.+?)\s*$/m.exec(text ?? "")?.[1]?.replace(/[`*]/g, "");

/** A page on the way here; `top` is how far down it was read, when the reader comes back to it. */
interface Place { page: DocPage; anchor?: string; top?: number }

function Reader({ start }: { start: DocPage }) {
  const [trail, setTrail] = useState<Place[]>(() => [{ page: start, top: docReadTo(start) || undefined }]);
  const place = trail[trail.length - 1];
  const [read, setRead] = useState<{ page: DocPage; text?: string; error?: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const top = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  /** The list that stands open under the bar. */
  const [list, setList] = useState<"Contents" | "All pages" | null>(null);
  /** Another dialog is open below: a command would open something behind it. Read before this dialog counts itself. */
  const [over] = useState(modalOpen);
  /** The page whose text is on screen: only then does the place in it mean something. */
  const drawn = useRef<DocPage | null>(null);
  const body = () => top.current?.closest<HTMLElement>(".ui-modal-body");

  useEffect(() => {
    let wanted = true;
    setRead(null);
    loadDoc(place.page).then(
      text => { if (wanted) setRead({ page: place.page, text }); },
      (reason: unknown) => { if (wanted) setRead({ page: place.page, error: reason instanceof Error ? reason.message : String(reason) }); });
    return () => { wanted = false; };
  }, [place.page, attempt]);
  const current = read?.page === place.page ? read : null;
  const chapters = useMemo(() => chaptersOf(current?.text ?? ""), [current?.text]);

  // Once the page is drawn: to the place where it was left, to the heading a link named, else to the top. After a link, focus goes
  // there too, because the control that was pressed is gone.
  useEffect(() => {
    if (current?.text === undefined) return;
    drawn.current = place.page;
    const heading = place.anchor ? [...top.current?.querySelectorAll<HTMLElement>("[data-anchor]") ?? []].find(item => item.dataset.anchor === place.anchor) : undefined;
    if (heading) heading.tabIndex = -1;
    const back = place.top === undefined ? undefined : body();
    if (moved.current) (back ? top.current : heading ?? top.current)?.focus({ preventScroll: true });
    if (back) back.scrollTop = place.top!;
    else (heading ?? top.current)?.scrollIntoView?.({ block: "start" });
  }, [current, place]);
  /** Notes how far the page on screen was read, for "Back" and for the next time it is opened. */
  const keep = (): number => {
    const read = body()?.scrollTop ?? 0;
    if (drawn.current) keepDocReadTo(drawn.current, read);
    return read;
  };
  const leaving = useRef(keep); leaving.current = keep;
  useLayoutEffect(() => () => { leaving.current(); }, []);

  const go = (next: Place[]) => { moved.current = true; setList(null); if (next.at(-1)!.page !== place.page) drawn.current = null; setTrail(next); };
  /** The command runs after the guide has closed and given the focus back, as the search box does it. */
  const run = (id: string) => { closeDoc(); window.setTimeout(() => tour.execute(id), 0); };
  const follow = (page: DocPage, anchor?: string) => go([...trail.slice(0, -1), { ...place, top: keep() }, { page, anchor }]);
  const link = (label: ReactNode, href: string, key: number): ReactNode => {
    if (href.startsWith(DOC_COMMAND)) {
      const id = href.slice(DOC_COMMAND.length), name = Object.keys(DOC_GO).find(item => DOC_GO[item] === id);
      return <span key={key}>{label}{!over && <> <Button className="docs-open" onClick={() => run(id)}>Open<span className="ui-sr-only"> {name}</span></Button></>}</span>;
    }
    const to = resolveDocLink(place.page, href);
    if (to.kind === "page") return <button key={key} type="button" className="docs-link" onClick={() => follow(to.page, to.anchor)}>{label}</button>;
    return <span key={key}>{label} <span className="docs-elsewhere">({to.kind === "web" ? <code>{to.url}</code> : <><code>{to.path}</code>, not part of the app</>})</span></span>;
  };

  return <Modal open title={nameOf(current?.text) ?? "Documentation"} size={880} onClose={closeDoc} initialFocus={top}>
    <div ref={top} className="docs-reader" tabIndex={-1}>
      <div className="docs-reader-bar" onKeyDown={event => {
        if (event.key !== "Escape" || !list || event.defaultPrevented) return;
        event.preventDefault(); event.stopPropagation(); // the list closes, the page stays
        event.currentTarget.querySelector<HTMLElement>('[aria-expanded="true"]')?.focus();
        setList(null);
      }}>
        {trail.length > 1 && <Button onClick={() => { keep(); go(trail.slice(0, -1)); }}><ChevronLeft size={14} aria-hidden="true" /> Back</Button>}
        {trail.length === 1 && Boolean(place.top) && <Button title="This page opened where you stopped reading." onClick={() => go([{ page: place.page, top: 0 }])}>To the top</Button>}
        {(["Contents", "All pages"] as const).map(name => (name === "All pages" || chapters.length > 0) && <Button key={name} aria-expanded={list === name} onClick={() => setList(open => open === name ? null : name)}>{name}</Button>)}
        <DocsFind key={place.page} page={top} text={current?.text} onSearch={() => setList(null)} />
        {list === "Contents" && <DocsContents chapters={chapters} onGo={anchor => follow(place.page, anchor)} />}
        {list === "All pages" && <DocsPages current={place.page} onGo={page => page === place.page ? setList(null) : follow(page)} />}
      </div>
      <p className="docs-reader-where">Shipped with this version: <code>docs/{DOC_PAGES[place.page]}</code></p>
      {place.page === "troubleshootingAll" && <p>The lines that start with <strong>Evidence</strong> are for the developers of NanoMuck. You can skip them.</p>}
      {current?.text !== undefined ? <MarkdownView source={withOpenButtons(current.text)} link={link} />
        : current?.error ? <ErrorState what="The page could not be shown" impact={current.error} next="It is part of the app; try again." onRetry={() => setAttempt(value => value + 1)} />
          : <Loading label="Loading the page…" rows={6} />}
    </div>
  </Modal>;
}
