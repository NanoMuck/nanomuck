const escaped = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * What a tool answers to "which version are you", short enough to read: the number behind its name ("3.4.6"), or the start of a
 * build's 40-letter code. Another answer stays as it is. Null: there is none, or it names a folder of this PC, which is no version.
 */
export function shortVersion(name: string, raw: string | null | undefined): string | null {
  const line = raw?.trim().split("\n")[0]!.trim();
  if (!line) return null;
  if (/^[0-9a-f]{40}$/i.test(line)) return `build ${line.slice(0, 7)}`;
  const number = new RegExp(`${escaped(name)}(?: [a-z]+)?[ -]v?(\\d+(?:\\.\\d+)*(?:\\.?(?:rc|dev|a|b)\\d+)?)`, "i").exec(line)?.[1];
  if (number) return number;
  return /(^|[\s="'(])(~?\/|[a-z]:[\\/]|\\\\)\S/i.test(line) ? null : line;
}
