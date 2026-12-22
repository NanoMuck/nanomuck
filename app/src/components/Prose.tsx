import type { ReactNode } from "react";
import { Popover } from "../ui";
import { openDoc, type DocPage } from "../ide/docs";
import { clampWords } from "../ide/prose";

/**
 * The (i) of a line or a field: the explanation (40 words at most, kit Popover) and, when the documentation has a page for
 * it, the button that shows the rest in the app. Put it after a short visible line; the line says what, the (i) says why.
 */
export function Explain({ label, docs, strip, children }: { label: string; docs?: DocPage; strip?: boolean; children: ReactNode }) {
  return <Popover label={label} onDocs={docs ? () => openDoc(docs) : undefined} className={strip ? "strip-btn" : undefined}>{children}</Popover>;
}

/**
 * Text from a run record or a tool, whatever its length: the sentences that fit in 12 words, then an (i) holding the whole
 * text. It renders inline, inside the caller's own paragraph, so the paragraph keeps its class and role. `whole`: the first
 * sentence is never cut.
 */
export function Clamp({ text, label, docs, limit, whole }: { text: string; label: string; docs?: DocPage; limit?: number; whole?: boolean }) {
  const { line, clipped } = clampWords(text, limit, whole);
  return <>{line}{clipped && <> <Popover label={label} onDocs={docs ? () => openDoc(docs) : undefined}>{text}</Popover></>}</>;
}
