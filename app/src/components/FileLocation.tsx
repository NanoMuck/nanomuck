import { useEffect, useId } from "react";
import { projectFilePath } from "../ide/desktop";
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
  useEffect(() => { reset(); }, [full, reset]);
  return <span className="file-location">
    <code id={id}>{full}</code>
    <Button aria-describedby={id} onClick={() => void copy(full)}>Copy path</Button>
    <span role="status">{state === "copied" ? "Copied the path." : state === "failed" ? "The clipboard is not available here. Select the path and press Ctrl+C." : ""}</span>
  </span>;
}
