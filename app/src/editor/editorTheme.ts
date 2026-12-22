import type { editor } from "monaco-editor";

/**
 * The editor in the colours of the page: its surface, text, lines and menus, and the code colours of styles.css. Monaco takes no CSS
 * variables, so `colour` reads them ("panel" for --panel). Null while the page has no colours yet.
 */
export function editorTheme(light: boolean, colour: (name: string) => string): editor.IStandaloneThemeData | null {
  const names = ["panel", "panel-3", "text", "muted", "border", "border-control", "accent-bg", "danger", "syn-comment", "syn-keyword", "syn-type", "syn-number"] as const;
  const of = Object.fromEntries(names.map(name => [name, colour(name).trim()])) as Record<(typeof names)[number], string>;
  if (names.some(name => !/^#[0-9a-f]{6}$/i.test(of[name]))) return null;
  // Some words of Monaco's own grammars have a colour of their own, which is too faint on another surface.
  const words: [keyof typeof of, string[]][] = [["text", [""]], ["syn-comment", ["comment", "annotation", "metatag"]], ["syn-keyword", ["keyword", "keyword.flow"]],
    ["syn-type", ["type", "variable.predefined"]], ["syn-number", ["number", "attribute.name", "constant"]], ["danger", ["invalid"]]];
  return {
    base: light ? "vs" : "vs-dark", inherit: true,
    rules: words.flatMap(([name, tokens]) => tokens.map(token => ({ token, foreground: of[name].slice(1) }))),
    colors: {
      "editor.background": of.panel, "editor.foreground": of.text, "editorGutter.background": of.panel, "minimap.background": of.panel, "editorStickyScroll.background": of.panel,
      "editorLineNumber.foreground": of.muted, "editorLineNumber.activeForeground": of.text,
      "editor.lineHighlightBorder": of.border, "editorIndentGuide.background1": of.border, "editor.inactiveSelectionBackground": of.border,
      "menu.background": of["panel-3"], "menu.foreground": of.text, "menu.selectionBackground": of["accent-bg"], "menu.selectionForeground": of.text, "menu.border": of["border-control"], "menu.separatorBackground": of.border,
      "editorWidget.background": of["panel-3"], "editorWidget.foreground": of.text, "editorWidget.border": of["border-control"],
      "editorHoverWidget.background": of["panel-3"], "editorHoverWidget.foreground": of.text, "editorHoverWidget.border": of["border-control"],
      ...(light ? { "editorBracketHighlight.foreground2": of["syn-type"] } : {}),
    },
  };
}
