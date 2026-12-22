import { useCallback, useEffect, useState, type CSSProperties, type SyntheticEvent } from "react";
import { Maximize2, Minus, Plus } from "lucide-react";
import { isLayoutPath } from "../layout/viewers";
export { isLayoutPath } from "../layout/viewers";

const IMAGE = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;
const BINARY = /\.(bin|elf|o|a|so|dll|exe|gds|gds2|oas|odb|def\.gz|zip|gz|tar|7z|pdf|vcd\.gz|fst|hex\.gz)$/i;

/** Files the IDE shows as a picture instead of text. */
export function isImagePath(path: string): boolean { return IMAGE.test(path); }
/** Files that are not text: opened as a description, never read into the text editor. */
export function isBinaryPath(path: string): boolean { return BINARY.test(path); }
/** Waveforms the waveform viewer opens by URL (an FST shows the viewer's own state). */
export function isWavePath(path: string): boolean { return /\.(vcd|fst)$/i.test(path); }
/** Files the editor never reads as UTF-8 text. */
export function isViewOnlyPath(path: string): boolean { return isImagePath(path) || isBinaryPath(path) || isWavePath(path); }

/** A picture viewer's zoom. The percentage has one meaning: the width on screen against the picture's own width. While the
 * picture is fitted the panel decides the width (`fitted`) and the label says what that came to. */
export function usePictureZoom(fitted: CSSProperties, max: number) {
  const [zoom, setZoom] = useState<number | null>(null);
  const [size, setSize] = useState({ own: 0, drawn: 0 });
  const [picture, setPicture] = useState<HTMLImageElement | null>(null);
  // A hidden panel draws at width 0: the last measure stands.
  const measure = useCallback((image: HTMLImageElement) => { if (image.naturalWidth && image.clientWidth) setSize({ own: image.naturalWidth, drawn: image.clientWidth }); }, []);
  useEffect(() => {
    if (!picture || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => measure(picture));
    watch.observe(picture);
    return () => watch.disconnect();
  }, [picture, measure]);
  const percent = zoom ?? (size.own ? Math.round(size.drawn / size.own * 100) : null);
  // A step is a quarter of what is on screen, however large the picture is, and never turns around.
  const step = (factor: number) => { if (percent !== null) setZoom(Math.max(Math.min(1, percent), Math.min(Math.max(max, percent), percent * factor))); };
  return {
    label: percent === null ? "Fit" : `${Math.round(percent)}%`,
    zoomOut: () => step(0.8), zoomIn: () => step(1.25), fit: () => setZoom(null), actualSize: () => setZoom(100),
    image: {
      ref: setPicture, onLoad: (event: SyntheticEvent<HTMLImageElement>) => measure(event.currentTarget),
      style: zoom !== null && size.own ? { width: size.own * zoom / 100, maxWidth: "none", boxSizing: "content-box" } as CSSProperties : fitted,
    },
  };
}

export function ImageView({ src, name }: { src: string; name: string }) {
  const picture = usePictureZoom({ maxWidth: "100%" }, 800);
  const [failed, setFailed] = useState(false);
  return <div className="layout-workspace image-view">
    <div className="output-toolbar"><strong>Image</strong><span>{name}</span>
      <button aria-label="Zoom out" onClick={picture.zoomOut}><Minus size={13} /></button><span>{picture.label}</span>
      <button aria-label="Zoom in" onClick={picture.zoomIn}><Plus size={13} /></button>
      <button aria-label="Fit to window" title="Fit to window" onClick={picture.fit}><Maximize2 size={13} /></button>
      <button onClick={picture.actualSize}>Actual size</button></div>
    <div className="layout-scroll">{failed ? <p className="output-message">This image could not be displayed.</p>
      : <img src={src} alt={name} {...picture.image} onError={() => setFailed(true)} />}</div>
  </div>;
}

export function BinaryFileNotice({ path }: { path: string }) {
  const name = path.split("/").at(-1) ?? path;
  const hint = isLayoutPath(path) ? "This is a layout. The layout viewer draws it: open it from the Explorer."
    : /\.odb$/i.test(name) ? "This is a finished build of OpenROAD. Results opens it there."
    : /\.(bin|elf|hex\.gz|o|a)$/i.test(name) ? "A compiled program or object file. Its text form (.hex) or the source next to it is what you read and edit; the build script regenerates this file."
    : "Use a dedicated tool for this file type.";
  return <div className="output-message"><strong>{name} is a binary file</strong><span>The editor opens text files. {hint}</span><code>{path}</code></div>;
}
