import { useEffect, useState, type ReactNode } from "react";
import { CircleDashed, type LucideIcon } from "lucide-react";
import { Button } from "./Button";
import { Chip } from "./Chip";
import "./ui.css";

/** Skeleton rows appear only when reading takes longer than this (specification section 3). */
export const SKELETON_DELAY_MS = 300;

/** Empty: icon, one line, one action. The title says what is missing; the line says what would fill it. */
export function EmptyState({ icon: Icon = CircleDashed, title, line, action }: { icon?: LucideIcon; title: string; line?: string; action?: ReactNode }) {
  return <div className="ui-empty">
    <Icon size={24} aria-hidden="true" />{" "}
    <strong className="ui-empty-title">{title}</strong>{" "}
    {line && <p className="ui-empty-line">{line}</p>}
    {action}
  </div>;
}

/** Loading: a busy status that screen readers hear at once, and skeleton rows once it takes longer than 300 ms. */
export function Loading({ label, rows = 3 }: { label: string; rows?: number }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setLate(true), SKELETON_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return <div className="ui-loading" role="status" aria-busy="true">
    <span className="ui-sr-only">{label}</span>
    {late && <span className="ui-skeleton" aria-hidden="true">{Array.from({ length: rows }, (_, index) => <span key={index} />)}</span>}
  </div>;
}

/** Error, inline: what happened, what it affects and what to do, Retry, and the raw text behind "Show raw output". */
export function ErrorState({ what, impact, next, onRetry, raw }: { what: string; impact?: string; next?: string; onRetry?: () => void; raw?: string | null }) {
  return <div className="ui-error" role="alert">
    <p className="ui-error-head"><Chip status="failed" />{" "}<strong>{what}</strong></p>{" "}
    {impact && <p>{impact}</p>}{" "}
    {next && <p>{next}</p>}{" "}
    {onRetry && <Button variant="secondary" size={28} onClick={onRetry}>Retry</Button>}
    {raw && <details><summary>Show raw output</summary><pre>{raw}</pre></details>}
  </div>;
}
