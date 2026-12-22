/**
 * A file dragged in from outside is never opened by the page itself: the webview would leave the IDE for the file, with whatever
 * was unsaved. The desktop window's own drop handler is off (tauri.conf.json `dragDropEnabled`), as it would also swallow the
 * app's drags. Only drags that carry files are touched, so panel tabs and waveform signals drag as before.
 */
export function keepDroppedFilesOut(target: Window): () => void {
  const hold = (event: DragEvent) => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    if (event.type === "dragover") event.dataTransfer.dropEffect = "none"; // the cursor says no; a drop zone's own handler may still accept
  };
  // On the way down, so nothing that stops the event on the way can leave a drop to the webview.
  target.addEventListener("dragover", hold, true);
  target.addEventListener("drop", hold, true);
  return () => { target.removeEventListener("dragover", hold, true); target.removeEventListener("drop", hold, true); };
}
