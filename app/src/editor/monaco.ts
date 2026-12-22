import { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import JsonWorker from "monaco-editor/language/json/json.worker?worker";
import { defineWithLook, monacoTheme } from "../ide/theme";
import { installEditorKeys } from "./editorKeys";
import { editorTheme } from "./editorTheme";

// The desktop app must work offline. @monaco-editor/react otherwise loads
// Monaco from a CDN, leaving the editor on "Loading..." when that is blocked.
self.MonacoEnvironment = {
  // JSON (project files, .json) asks its own worker for completion and syntax errors.
  getWorker(_workerId: string, label: string) {
    return label === "json" ? new JsonWorker() : new EditorWorker();
  },
};

defineWithLook(() => {
  const name = monacoTheme(), page = getComputedStyle(document.documentElement);
  const theme = name === "hc-black" ? null : editorTheme(!/^nanomuck-dark/.test(name), token => page.getPropertyValue(`--${token}`));
  if (theme) monaco.editor.defineTheme(name, theme);
});

installEditorKeys(monaco);
loader.config({ monaco });
