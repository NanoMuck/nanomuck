import ts from "typescript";
import { expect, it } from "vitest";

// In the desktop window tauri-plugin-dialog replaces window.confirm with an asynchronous function (and window.alert with one
// that calls the plugin): `!window.confirm(...)` is then always false and the action goes on unasked. A webview may also
// suppress window.prompt. The app asks its own questions (ui Modal, AskDialog, NameDialog).
const BANNED = new Set(["confirm", "alert", "prompt"]);
const GLOBALS = new Set(["window", "globalThis", "self"]);
const sources = import.meta.glob(["./**/*.{ts,tsx}", "!./**/*.test.{ts,tsx}", "!./**/__tests__/**"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

function nativeDialogs(file: string, text: string): string[] {
  const parsed = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    const bare = ts.isCallExpression(node) && ts.isIdentifier(node.expression) && BANNED.has(node.expression.text);
    const member = ts.isPropertyAccessExpression(node) ? node.name.text
      : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : null;
    const global = member !== null && BANNED.has(member) && GLOBALS.has((node as ts.PropertyAccessExpression).expression.getText(parsed));
    if (bare || global) found.push(`${file}:${parsed.getLineAndCharacterOfPosition(node.getStart(parsed)).line + 1} ${node.getText(parsed).slice(0, 60)}`);
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return found;
}

it("recognises every way of calling them", () => {
  const calls = 'window.confirm("a"); globalThis.alert("b"); self["prompt"]("c"); confirm("d"); const ask = window.confirm;';
  expect(nativeDialogs("sample.ts", calls)).toHaveLength(5);
  expect(nativeDialogs("sample.ts", '// window.confirm("a")\nconst text = "alert(1)"; dialog.confirm();')).toEqual([]);
});

it("no source file of the app uses window.confirm, alert or prompt", () => {
  expect(Object.keys(sources)).toContain("./App.tsx");
  expect(Object.entries(sources).flatMap(([file, text]) => nativeDialogs(file, text))).toEqual([]);
});
