const NOW = "[nanomuck] Now: ";
/** Where a proof is, as a sentence, from the last line in which the service says it (daemon/nanomuckd/adapters/formal.py). Null for every other run. */
export function proofStep(logs: readonly string[]): string | null {
  for (let at = logs.length - 1; at >= 0; at -= 1) if (logs[at]!.startsWith(NOW)) {
    const said = logs[at]!.slice(NOW.length);
    return `${said.charAt(0).toUpperCase()}${said.slice(1)}.`;
  }
  return null;
}
