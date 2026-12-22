import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import { Button, ErrorState, Loading, Modal } from "../ui";
import { DOC_PAGES, closeDoc, loadDoc, resolveDocLink, useDocRequest, type DocPage } from "../ide/docs";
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

interface Place { page: DocPage; anchor?: string }

function Reader({ start }: { start: DocPage }) {
  const [trail, setTrail] = useState<Place[]>([{ page: start }]);
  const place = trail[trail.length - 1];
  const [read, setRead] = useState<{ page: DocPage; text?: string; error?: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const top = useRef<HTMLDivElement>(null);
  const moved = useRef(false);

  useEffect(() => {
    let wanted = true;
    setRead(null);
    loadDoc(place.page).then(
      text => { if (wanted) setRead({ page: place.page, text }); },
      (reason: unknown) => { if (wanted) setRead({ page: place.page, error: reason instanceof Error ? reason.message : String(reason) }); });
    return () => { wanted = false; };
  }, [place.page, attempt]);
  const current = read?.page === place.page ? read : null;

  // Once the page is drawn: to the heading a link named, else to the top. After a link, focus goes there too, because the
  // control that was pressed is gone.
  useEffect(() => {
    if (current?.text === undefined) return;
    const heading = place.anchor ? [...top.current?.querySelectorAll<HTMLElement>("[data-anchor]") ?? []].find(item => item.dataset.anchor === place.anchor) : undefined;
    if (heading) heading.tabIndex = -1;
    if (moved.current) (heading ?? top.current)?.focus({ preventScroll: true });
    (heading ?? top.current)?.scrollIntoView?.({ block: "start" });
  }, [current, place]);

  const go = (next: Place[]) => { moved.current = true; setTrail(next); };
  const link = (label: ReactNode, href: string, key: number): ReactNode => {
    const to = resolveDocLink(place.page, href);
    if (to.kind === "page") return <button key={key} type="button" className="docs-link" onClick={() => go([...trail, { page: to.page, anchor: to.anchor }])}>{label}</button>;
    return <span key={key}>{label} <span className="docs-elsewhere">({to.kind === "web" ? <code>{to.url}</code> : <><code>{to.path}</code>, not part of the app</>})</span></span>;
  };

  return <Modal open title="Documentation" size={880} onClose={closeDoc} initialFocus={top}>
    <div ref={top} className="docs-reader" tabIndex={-1}>
      <p className="docs-reader-where">
        {trail.length > 1 && <Button onClick={() => go(trail.slice(0, -1))}><ChevronLeft size={14} aria-hidden="true" /> Back</Button>}
        <span>Shipped with this version: <code>docs/{DOC_PAGES[place.page]}</code></span>
      </p>
      {place.page === "troubleshootingAll" && <p>The lines that start with <strong>Evidence</strong> are for the developers of NanoMuck. You can skip them.</p>}
      {current?.text !== undefined ? <MarkdownView source={current.text} link={link} />
        : current?.error ? <ErrorState what="The page could not be shown" impact={current.error} next="It is part of the app; try again." onRetry={() => setAttempt(value => value + 1)} />
          : <Loading label="Loading the page…" rows={6} />}
    </div>
  </Modal>;
}
