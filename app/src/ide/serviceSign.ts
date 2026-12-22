import type { ConnectionState, Health } from "../types";

/** The background service in the status bar: green only while it answers. */
export function serviceSign(connection: ConnectionState, health: Health | null): { status: "passed" | "needs-review" | "running" | "not-run" | "failed"; label: string } {
  if (connection === "offline") return { status: "failed", label: "Service stopped" };
  if (connection === "reconnecting") return { status: "not-run", label: "No answer, trying again" };
  if (connection === "connecting" || !health) return { status: "running", label: "Looking for the service" };
  return health.status === "ok" ? { status: "passed", label: "Service running" } : { status: "needs-review", label: "Service needs attention" };
}
