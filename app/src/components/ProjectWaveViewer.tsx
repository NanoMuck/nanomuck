// A project's .vcd or .fst opened from the Explorer (docs/WAVEFORM_V2.md 5.10): the waveform viewer reads it by URL through
// the raw route, never into the editor, and with no token in a URL (the fetch wrapper of api/token.ts adds the header).
import { useMemo } from "react";
import { api } from "../api/client";
import { projectViewStore } from "../wave/integration/projectStore";
import { isFstName, useWaveRaw } from "./OutputViewer";
import { EDITOR_DOCUMENT_ID, ViewerDocument, useProbeSelect } from "./ViewerDocument";
import { WaveformViewer } from "./WaveformViewer";

export function ProjectWaveViewer({ root, path, onOpenNative, onSetupTools }: { root: string; path: string; onOpenNative?: () => void | Promise<unknown>; onSetupTools?: () => void }) {
  const probe = useProbeSelect(EDITOR_DOCUMENT_ID);
  const views = useMemo(() => projectViewStore(root), [root]);
  const source = useMemo(() => ({ url: api.rawFileRequest(root, path).url, name: path.split("/").at(-1) ?? path, key: path }), [root, path]);
  // The raw route refuses an .fst, so there is no file link for it; the desktop app still says where the file is.
  const raw = useWaveRaw(source.url, source.name, { href: isFstName(path) ? undefined : api.rawFileUrl(root, path), place: { root, path } });
  return <ViewerDocument id={EDITOR_DOCUMENT_ID} kind="waveform" info={{ file: path }} raw={raw} probeable>
    <WaveformViewer src={source} project={root} viewStore={views} onProbe={probe} onOpenNative={onOpenNative} onSetupTools={onSetupTools} />
  </ViewerDocument>;
}
