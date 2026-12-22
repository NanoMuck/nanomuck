/**
 * The 12-word rule (specification section 3, microcopy): nothing a person meets without asking for it is longer than
 * this. Longer explanations sit behind an (i) popover of 40 words at most, or in the documentation.
 */
export const MAX_LINE_WORDS = 12;

const isWord = (token: string): boolean => /[\p{L}\p{N}]/u.test(token);

/** Words as a reader counts them: a bullet, an arrow or a lone dash is not a word. */
export function countWords(text: string): number {
  return text.split(/\s+/).filter(isWord).length;
}

/**
 * Text that comes from a run record or a tool can be any length. This keeps the whole sentences that fit in `limit` words
 * (or, when the first sentence is longer, its first `limit` words and an ellipsis); the caller puts the whole text behind an
 * (i) when `clipped` is true. Nothing is lost: the line is always the start of the text. `whole` keeps the first sentence
 * whole, however long it is: for a text that says what is wrong, where half a sentence helps nobody.
 */
export function clampWords(text: string, limit: number = MAX_LINE_WORDS, whole = false): { line: string; clipped: boolean } {
  const flat = text.replace(/\s+/g, " ").trim();
  if (countWords(flat) <= limit) return { line: flat, clipped: false };
  let line = "";
  for (const sentence of flat.replace(/([.!?])\s+/g, "$1\u0000").split("\u0000")) {
    const next = line ? `${line} ${sentence}` : sentence;
    if (countWords(next) > limit && (line || !whole)) break;
    line = next;
  }
  if (line) return { line, clipped: line !== flat };
  const kept: string[] = [];
  let words = 0;
  for (const token of flat.split(" ")) {
    if (isWord(token) && words === limit) break;
    if (isWord(token)) words += 1;
    kept.push(token);
  }
  return { line: `${kept.join(" ").replace(/[\s,;:(\-–—]+$/, "")}…`, clipped: true };
}
