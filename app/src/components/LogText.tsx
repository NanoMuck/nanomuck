import { useEffect, useRef } from "react";
import "./log-text.css";

/** So near to its end a log counts as read to the end. */
const NEAR = 24;
/** The log of a run. While the run goes on (`live`) it opens at its end and follows the new lines, until somebody scrolls up to read. */
export function LogText({ text, live }: { text: string; live: boolean }) {
  const box = useRef<HTMLPreElement>(null), follows = useRef(true), was = useRef(live);
  useEffect(() => {
    // The last lines come together with the end of the run, and they hold the result.
    if ((live || was.current) && follows.current && box.current) box.current.scrollTop = box.current.scrollHeight;
    was.current = live;
  }, [text, live]);
  useEffect(() => {
    const log = box.current, around = log?.closest("details");
    if (!live || !log || !around) return;
    const opened = () => { follows.current = true; log.scrollTop = log.scrollHeight; };
    around.addEventListener("toggle", opened);
    return () => around.removeEventListener("toggle", opened);
  }, [live]);
  return <pre ref={box} className="job-log log-text" tabIndex={0} role="region" aria-label="Run log" onScroll={event => { const log = event.currentTarget; follows.current = log.scrollHeight - log.scrollTop - log.clientHeight < NEAR; }}>{text}</pre>;
}
