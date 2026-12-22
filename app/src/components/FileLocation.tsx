import { useEffect, useId, useState } from "react";
import { inDesktopApp, projectFilePath, showInFolder } from "../ide/desktop";
import { Button } from "../ui";
import { useCopy } from "./CopyCommand";
import "./file-location.css";

/**
 * Where a file or a folder of a project is on this PC: the full path, ready to copy. `path` is written as in the project
 * ("rtl/top.v"); `full` is only for a place whose full path is known already.
 */
export function FileLocation({ root, path, full = projectFilePath(root, path) }: { root: string; path: string; full?: string }) {
  const { state, copy, reset } = useCopy();
  const id = useId();
  const [refused, setRefused] = useState("");
  useEffect(() => { reset(); setRefused(""); }, [full, reset]);
  const show = () => { reset(); setRefused(""); void showInFolder(root, path).catch(reason => setRefused(reason instanceof Error ? reason.message : String(reason))); };
  return <span className="file-location">
    <code id={id}>{full}</code>
    {inDesktopApp() && full === projectFilePath(root, path) && <Button aria-describedby={id} onClick={show}>Show in folder</Button>}
    <Button aria-describedby={id} onClick={() => { setRefused(""); void copy(full); }}>Copy path</Button>
    <span role="status">{refused || (state === "copied" ? "Copied the path." : state === "failed" ? "The clipboard is not available here. Select the path and press Ctrl+C." : "")}</span>
  </span>;
}
