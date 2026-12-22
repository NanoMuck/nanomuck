import { useSyncExternalStore } from "react";
import { getTokenNotice, subscribeTokenNotice, tokenAdvice } from "../api/token";
import "./token-notice.css";

/**
 * What to do when the service wants an access token (SEC-2, docs/LOCAL_TRUST.md) and this window has none, or
 * has one the service refused. Renders nothing at all otherwise, which is every window of a build whose service
 * was started without a token (the shipped default).
 */
export function TokenNotice() {
  const state = useSyncExternalStore(subscribeTokenNotice, getTokenNotice, () => null);
  const advice = tokenAdvice(state);
  if (!advice) return null;
  return (
    <div className="tn-notice" role="alert" data-state={state}>
      <strong>{state === "missing" ? "This window has no access token" : "The service refused this window's access token"}</strong>
      <p>{advice}</p>
    </div>
  );
}
