import ts from "typescript";
import { expect, it } from "vitest";

/** Children of one element that are written with the same key: React forgets all but the last of them, and one that should go stays on the screen. */
function sameKeys(name: string, source: string): string[] {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX), found: string[] = [];
  const keyOf = (node: ts.Node): string | undefined => {
    if (ts.isJsxElement(node)) return keyOf(node.openingElement);
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const key = node.attributes.properties.find(item => ts.isJsxAttribute(item) && item.name.getText() === "key") as ts.JsxAttribute | undefined;
      return key?.initializer?.getText();
    }
    return undefined;
  };
  /** What a child can show: the element itself, or what stands behind && and in the branches of a condition. A list has its own keys. */
  const shown = (node: ts.Node): ts.Node[] => ts.isJsxExpression(node) ? node.expression ? shown(node.expression) : []
    : ts.isParenthesizedExpression(node) ? shown(node.expression)
    : ts.isBinaryExpression(node) ? shown(node.right)
    : ts.isConditionalExpression(node) ? [...shown(node.whenTrue), ...shown(node.whenFalse)] : [node];
  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
      const seen = new Map<string, number>();
      node.children.forEach((child, index) => {
        for (const key of new Set(shown(child).map(keyOf))) {
          if (key === undefined) continue;
          if (seen.has(key)) found.push(`${name}:${file.getLineAndCharacterOfPosition(child.getStart()).line + 1} ${key}`);
          else seen.set(key, index);
        }
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

it("sees two children with one key, and not one place with two forms", () => {
  expect(sameKeys("a.tsx", "const a = <>{x && <A key={p} />}{y ? <B key={p}>b</B> : null}</>;")).toEqual(["a.tsx:1 {p}"]);
  expect(sameKeys("a.tsx", "const a = <div>{x ? <A key={p} /> : <B key={p} />}<C key=\"c\" /><ul key={q}><li key={p} /></ul>{list.map(i => <D key={p} />)}</div>;")).toEqual([]);
});

it("no two children of one element have the same key", () => {
  const files = Object.entries(import.meta.glob(["./**/*.tsx", "!./**/*.test.tsx"], { query: "?raw", import: "default", eager: true }) as Record<string, string>);
  expect(files.length).toBeGreaterThan(100);
  expect(files.flatMap(([name, source]) => sameKeys(name, source))).toEqual([]);
});
