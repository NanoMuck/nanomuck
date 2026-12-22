import type { Monaco } from "@monaco-editor/react";
import type * as MonacoApi from "monaco-editor";

/** Where each module of the open project is defined, from the design hierarchy index. The
 * editor uses it for Go to Definition (F12, Ctrl+click) and for hovers that show a
 * module's ports. */
export interface HdlDefinition { file: string; line: number; ports: { name: string; direction: string; range: string }[] }

let index: Record<string, HdlDefinition> = {};
let opener: ((file: string, line: number) => void) | null = null;
let registered = false;

export function setHdlIndex(next: Record<string, HdlDefinition>) { index = next; }
export function setHdlOpener(next: ((file: string, line: number) => void) | null) { opener = next; }
export function hdlDefinition(name: string): HdlDefinition | undefined { return Object.hasOwn(index, name) ? index[name] : undefined; }

/** Hover text for a module name: where it is defined and its ports. */
export function hdlHover(name: string): string[] | null {
  const definition = hdlDefinition(name);
  if (!definition) return null;
  const width = Math.max(0, ...definition.ports.map((port) => port.direction.length));
  const ports = definition.ports.map((port) => `${port.direction.padEnd(width)} ${port.range ? port.range + " " : ""}${port.name}`);
  return [`**module ${name}** — ${definition.file}:${definition.line} (F12 to open)`,
    ports.length ? "```systemverilog\n" + ports.slice(0, 40).join("\n") + (ports.length > 40 ? `\n… ${ports.length - 40} more` : "") + "\n```" : "_no ports_"];
}

/** The address of a file's Monaco model. Monaco decodes what it parses, so a bare path puts `a%41.txt` and `aA.txt` on one model:
 * each segment is encoded, and two files never share an address. */
export function modelUri(path: string): string { return "file:///" + path.replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/"); }
/** A project-relative path from the `path` of a model's URI, which Monaco has decoded already. */
export function pathOfUri(path: string): string { return path.replace(/^\/+/, ""); }

export function registerHdlNavigation(monaco: Monaco) {
  if (registered) return;
  registered = true;
  for (const language of ["verilog", "systemverilog"]) {
    monaco.languages.registerDefinitionProvider(language, {
      provideDefinition(model: MonacoApi.editor.ITextModel, position: MonacoApi.Position) {
        const word = model.getWordAtPosition(position);
        const definition = word && hdlDefinition(word.word);
        if (!definition) return null;
        return { uri: monaco.Uri.parse(modelUri(definition.file)), range: new monaco.Range(definition.line, 1, definition.line, 1) };
      },
    });
    monaco.languages.registerHoverProvider(language, {
      provideHover(model: MonacoApi.editor.ITextModel, position: MonacoApi.Position) {
        const word = model.getWordAtPosition(position);
        const lines = word && hdlHover(word.word);
        if (!word || !lines) return null;
        return { range: new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn), contents: lines.map((value: string) => ({ value })) };
      },
    });
  }
  // A definition in another file: open it through the IDE (the editor holds one model).
  monaco.editor.registerEditorOpener({
    openCodeEditor(_source: MonacoApi.editor.ICodeEditor, resource: MonacoApi.Uri, selectionOrPosition?: MonacoApi.IRange | MonacoApi.IPosition) {
      if (!opener) return false;
      const line = selectionOrPosition && "startLineNumber" in selectionOrPosition ? selectionOrPosition.startLineNumber
        : selectionOrPosition && "lineNumber" in selectionOrPosition ? selectionOrPosition.lineNumber : 1;
      opener(pathOfUri(resource.path), line);
      return true;
    },
  });
}
