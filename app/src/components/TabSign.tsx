import { useEffect, useRef } from "react";
import { useTabLeaves, useTabSign } from "../editor/editorKeys";

/** The status bar says that Tab leaves the text, and a screen reader hears it both ways. Without a text on the screen it says nothing. */
export function TabSign() {
  const on = useTabSign(), leaves = useTabLeaves(), was = useRef(false);
  useEffect(() => { if (on) was.current = true; }, [on]);
  return <span role="status" className="status-tab">{on ? "Tab leaves the text (Ctrl+M)" : !leaves && was.current && <span className="ui-sr-only">Tab indents the text</span>}</span>;
}
