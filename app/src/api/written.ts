/**
 * Somebody wants to know when the service was asked to change something: the Explorer reads the folder again, whichever panel wrote into it.
 * Every request that is no question counts (POST, PUT, DELETE). Some of them write nothing; one look too many costs a few milliseconds.
 */
const listeners = new Set<() => void>();

export function whenWritten(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Called by the clients of the service with each answer; hands it on. */
export function noteWrite(response: Response, init?: RequestInit): Response {
  if (response.ok && init?.method && init.method !== "GET") for (const listener of [...listeners]) listener();
  return response;
}
