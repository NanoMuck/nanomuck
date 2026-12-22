import { useState } from "react";
import { inDesktopApp, openWeb, opensInBrowser } from "../ide/desktop";
import { useCopy } from "./CopyCommand";

/**
 * A link to a page on the web. In the desktop window a page that this program knows (ide/webHosts.json) opens in the browser; for every other
 * one, and when the browser does not open, the address itself is shown with a button that copies it.
 * `name` says which link a Copy button belongs to where several read the same; `arrow` marks it as leaving the app in a browser.
 */
export function ExternalLink({ url, label, name = label, className, arrow = false }: { url: string; label: string; name?: string; className?: string; arrow?: boolean }) {
  const { state, copy } = useCopy();
  const [failed, setFailed] = useState(false);
  const desktop = inDesktopApp(), known = opensInBrowser(url);
  if (!desktop) return <a className={className} href={url} target="_blank" rel="noopener noreferrer">{label}{arrow ? " ↗" : ""}</a>;
  if (known && !failed) return <a className={className} href={url} title={`Opens in your browser: ${url}`} onClick={event => { event.preventDefault(); void openWeb(url).catch(() => setFailed(true)); }}>{label}{arrow ? " ↗" : ""}</a>;
  return <span className="external-link">
    {failed && <span role="status">The browser did not open. Copy the link instead. </span>}
    {label !== url && <>{label}: </>}<code>{url}</code>{" "}
    <button type="button" aria-label={`Copy link: ${name}`} onClick={() => void copy(url)}>{state === "copied" ? "Link copied" : "Copy link"}</button>
    {state === "failed" && <span role="status"> The clipboard is not available here: select the address and copy it with Ctrl+C.</span>}
  </span>;
}
