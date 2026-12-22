import { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import JsonWorker from "monaco-editor/language/json/json.worker?worker";
import { SOFT_EDITOR_THEME } from "../ide/theme";

// The desktop app must work offline. @monaco-editor/react otherwise loads
// Monaco from a CDN, leaving the editor on "Loading..." when that is blocked.
self.MonacoEnvironment = {
  // JSON (project files, .json) asks its own worker for completion and syntax errors.
  getWorker(_workerId: string, label: string) {
    return label === "json" ? new JsonWorker() : new EditorWorker();
  },
};

// The colours of Soft light in styles.css (--panel, --text, --muted, --syn-*); monaco.test.ts keeps them in step. The other
// rules replace colours of the white theme that are too faint on this surface.
monaco.editor.defineTheme(SOFT_EDITOR_THEME, {
  base: "vs", inherit: true,
  rules: [
    { token: "", foreground: "171c26" },
    { token: "comment", foreground: "525c6d" }, { token: "annotation", foreground: "525c6d" }, { token: "metatag", foreground: "525c6d" },
    { token: "keyword", foreground: "0a4fb4" }, { token: "keyword.flow", foreground: "0a4fb4" },
    { token: "type", foreground: "0b694e" }, { token: "variable.predefined", foreground: "0b694e" },
    { token: "number", foreground: "7a4f00" }, { token: "attribute.name", foreground: "7a4f00" }, { token: "constant", foreground: "7a4f00" },
    { token: "invalid", foreground: "9f0f27" },
  ],
  colors: {
    "editor.background": "#d4d9e1", "editor.foreground": "#171c26", "editorLineNumber.foreground": "#444e60",
    "editor.lineHighlightBorder": "#bec3ca", "editorIndentGuide.background1": "#bec3ca", "editor.inactiveSelectionBackground": "#bec3ca",
    "editorBracketHighlight.foreground2": "#0b694e",
  },
});

loader.config({ monaco });
