// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { normalizePreferences } from "./preferences";
import { PALETTE_LABELS, THEME_LABELS, applyTheme, monacoTheme, resolveTheme } from "./theme";

describe("themes", () => {
  it("resolves the system theme from the Windows setting", () => {
    expect(resolveTheme("system", true)).toBe("light");
    expect(resolveTheme("system", false)).toBe("dark");
    expect(resolveTheme("contrast", true)).toBe("contrast");
    expect(resolveTheme("soft", false)).toBe("soft");
  });

  it("keeps only known themes in preferences", () => {
    expect(normalizePreferences({ theme: "light" }).theme).toBe("light");
    expect(normalizePreferences({ theme: "neon" }).theme).toBe("dark");
    expect(normalizePreferences({}).theme).toBe("dark");
    for (const theme of Object.keys(THEME_LABELS)) expect(normalizePreferences({ theme }).theme).toBe(theme);
  });

  it("keeps a known colour family and takes Mint for an unknown one or for settings from before", () => {
    expect(Object.values(PALETTE_LABELS)).toEqual(["Mint", "Ocean", "Violet", "Paper", "Rose", "Graphite", "Christmas"]);
    for (const palette of Object.keys(PALETTE_LABELS)) expect(normalizePreferences({ palette }).palette).toBe(palette);
    for (const palette of ["neon", "toString", "", null, 3, ["ocean"]]) expect(normalizePreferences({ palette }).palette).toBe("mint");
    expect(normalizePreferences({ theme: "light", tabSize: 4 })).toMatchObject({ theme: "light", tabSize: 4, palette: "mint" });
  });
});

describe("the look of the page", () => {
  const page = document.documentElement;
  beforeEach(() => { delete page.dataset.theme; delete page.dataset.palette; });

  it("has a theme, and a family unless it is Mint", () => {
    void applyTheme("soft", "ocean");
    expect([page.dataset.theme, page.dataset.palette]).toEqual(["soft", "ocean"]); // at once, not after the editor is loaded
    void applyTheme("dark", "mint");
    expect([page.dataset.theme, page.dataset.palette]).toEqual(["dark", undefined]);
  });

  it("keeps its family when only the theme changes", () => {
    void applyTheme("dark", "rose");
    void applyTheme("light");
    expect([page.dataset.theme, page.dataset.palette]).toEqual(["light", "rose"]);
  });

  it("gives the editor the theme that belongs to the look of the page", () => {
    for (const [theme, editor] of [["dark", "nanomuck-dark-rose"], ["soft", "nanomuck-soft-rose"], ["light", "nanomuck-light-rose"], ["contrast", "hc-black"]] as const) {
      void applyTheme(theme, "rose");
      expect(monacoTheme(), theme).toBe(editor);
    }
    void applyTheme("dark", "mint");
    expect(monacoTheme()).toBe("nanomuck-dark-mint");
  });
});
