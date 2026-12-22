"""Contrast and consistency of the colour themes and families (docs/UI_DESIGN_V2.md section 3).

The semantic tokens are authored in scripts/generate-themes.py and generated into the THEME block
at the top of app/src/styles.css. These tests read that block, not the table, so they check what
ships. Contrast is WCAG 2.x: relative luminance of sRGB and the ratio (L1 + 0.05) / (L2 + 0.05).
The 42 pairs are the designer's reference set (ui-design/v1/tokens.mjs): text and syntax colours
need 4.5:1; control boundaries, focus rings, status lines and the accent as a graphic need 3:1.
A look is a theme, or a theme with a colour family on it: every one of them passes the same rules.
Standard library only.
"""

from __future__ import annotations

import importlib.util
import math
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
STYLES = ROOT / "app" / "src" / "styles.css"
END = "/* THEME:END */"
SELECTORS = {
    "dark": ":root {",
    "light": ':root[data-theme="light"] {',
    "contrast": ':root[data-theme="contrast"] {',
    "soft": ':root[data-theme="soft"] {',
}
THEMES = tuple(SELECTORS)
# Mint is the themes themselves. High contrast has no families.
FAMILIES = ("ocean", "violet", "paper", "rose", "graphite", "christmas")
FAMILY_THEMES = ("dark", "light", "soft")
LOOKS = (*THEMES, *(f"{theme} {family}" for theme in FAMILY_THEMES for family in FAMILIES))

# (foreground token, background token, minimum contrast ratio)
PAIRS: tuple[tuple[str, str, float], ...] = (
    # text on every surface
    ("text", "panel", 4.5), ("text", "panel-2", 4.5), ("text", "panel-3", 4.5),
    ("text", "bg", 4.5),
    ("muted", "panel", 4.5), ("muted", "panel-2", 4.5), ("muted", "panel-3", 4.5),
    ("muted", "bg", 4.5),
    # the accent as text, and the label on an accent button
    ("accent", "panel", 4.5), ("accent", "panel-2", 4.5), ("on-accent", "accent", 4.5),
    # status colours as text: on a panel, and on their own tint
    ("info", "panel", 4.5), ("ok", "panel", 4.5), ("warn", "panel", 4.5),
    ("danger", "panel", 4.5), ("idle", "panel", 4.5),
    ("ok", "ok-bg", 4.5), ("warn", "warn-bg", 4.5), ("danger", "danger-bg", 4.5),
    ("info", "info-bg", 4.5), ("idle", "idle-bg", 4.5),
    # text on a highlighted line and on the accent tint
    ("text", "hl-line", 4.5), ("text", "accent-bg", 4.5),
    # status lines: the border of a chip, a row or a field
    ("ok-line", "panel", 3), ("warn-line", "panel", 3), ("danger-line", "panel", 3),
    ("info-line", "panel", 3),
    ("ok-line", "ok-bg", 3), ("warn-line", "warn-bg", 3), ("danger-line", "danger-bg", 3),
    # control boundaries, focus rings and the accent as a graphic
    ("border-control", "panel", 3), ("border-control", "panel-2", 3),
    ("border-control", "panel-3", 3), ("border-control", "bg", 3),
    ("focus", "panel", 3), ("focus", "panel-2", 3), ("focus", "bg", 3),
    ("accent", "panel-2", 3),
    # code
    ("syn-keyword", "panel", 4.5), ("syn-type", "panel", 4.5), ("syn-number", "panel", 4.5),
    ("syn-comment", "panel", 4.5),
)

RGB_FUNCTION = re.compile(
    r"rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*(?:[/,]\s*([\d.]+)(%?)\s*)?\)")


def load_generator():
    spec = importlib.util.spec_from_file_location(
        "generate_themes", ROOT / "scripts" / "generate-themes.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


generator = load_generator()


def declarations(selector: str) -> dict[str, str]:
    """The declarations of one block of the generated region, comments removed."""
    text = STYLES.read_text(encoding="utf-8")
    generated = text[:text.index(END)]
    start = generated.index(selector)
    block = re.sub(r"/\*.*?\*/", "", generated[start:generated.index("}", start)], flags=re.S)
    return dict(re.findall(r"--([a-z0-9-]+):\s*([^;]+);", block))


def read_themes() -> dict[str, dict[str, str]]:
    return {theme: declarations(selector) for theme, selector in SELECTORS.items()}


def family_tokens(theme: str, family: str) -> dict[str, str]:
    """What a colour family replaces in a theme."""
    return declarations(f':root[data-theme="{theme}"][data-palette="{family}"] {{')


def read_look(look: str) -> dict[str, str]:
    """All tokens of a look, as the page computes them."""
    theme, _, family = look.partition(" ")
    return declarations(SELECTORS[theme]) | (family_tokens(theme, family) if family else {})


def parse_colour(value: str) -> tuple[float, float, float, float]:
    """(red, green, blue, alpha) with channels 0-255 and alpha 0-1; hex and rgb() forms."""
    value = value.strip().lower()
    hexa = re.fullmatch(r"#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})", value)
    if hexa:
        digits = hexa[1]
        if len(digits) <= 4:
            digits = "".join(ch * 2 for ch in digits)
        channels = [int(digits[i:i + 2], 16) for i in range(0, len(digits), 2)]
        return (*map(float, channels[:3]), channels[3] / 255 if len(channels) == 4 else 1.0)
    function = RGB_FUNCTION.fullmatch(value)
    if function:
        red, green, blue, alpha, percent = function.groups()
        opacity = 1.0 if alpha is None else float(alpha) / (100 if percent else 1)
        return float(red), float(green), float(blue), opacity
    raise ValueError(f"not a colour: {value!r}")


def flatten(colour: tuple[float, float, float, float],
            backdrop: tuple[float, float, float]) -> tuple[float, float, float]:
    """The colour composited over an opaque backdrop."""
    red, green, blue, alpha = colour
    return tuple(alpha * c + (1 - alpha) * b
                 for c, b in zip((red, green, blue), backdrop, strict=True))


def luminance(rgb: tuple[float, float, float]) -> float:
    def linear(channel: float) -> float:
        value = channel / 255
        return value / 12.92 if value <= 0.03928 else ((value + 0.055) / 1.055) ** 2.4

    red, green, blue = (linear(channel) for channel in rgb)
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue


def contrast_ratio(first: tuple[float, float, float], second: tuple[float, float, float]) -> float:
    lighter, darker = sorted((luminance(first), luminance(second)), reverse=True)
    return (lighter + 0.05) / (darker + 0.05)


def pair_ratio(tokens: dict[str, str], foreground: str, background: str) -> float:
    """A translucent background is composited over --bg, a translucent foreground over it."""
    canvas = parse_colour(tokens["bg"])[:3]
    behind = flatten(parse_colour(tokens[background]), canvas)
    return contrast_ratio(flatten(parse_colour(tokens[foreground]), behind), behind)


def failure_table(theme: str, rows: list[tuple[str, float, float, str, str]]) -> str:
    lines = [f"{'theme':<17}{'pair':<30}{'ratio':>8}{'needed':>9}  colours"]
    lines += [f"{theme:<17}{pair:<30}{ratio:>6.2f}:1{need:>7.1f}:1  {fg} on {bg}"
              for pair, ratio, need, fg, bg in sorted(rows, key=lambda row: row[1] / row[2])]
    return "\n".join(lines)


@pytest.mark.parametrize("theme", LOOKS)
def test_theme_meets_wcag_contrast(theme: str) -> None:
    tokens = read_look(theme)
    rows = [(f"{fg} on {bg}", pair_ratio(tokens, fg, bg), need, tokens[fg], tokens[bg])
            for fg, bg, need in PAIRS]
    pair, ratio, need, *_ = min(rows, key=lambda row: row[1] / row[2])
    print(f"{theme}: {len(rows)} pairs, tightest margin {pair} = {ratio:.2f}:1 (needs {need}:1)")
    failing = [row for row in rows if row[1] < row[2]]
    assert not failing, "contrast below the WCAG minimum:\n" + failure_table(theme, failing)


def test_pair_table_is_the_42_pair_reference_set() -> None:
    assert len(PAIRS) == 42
    assert len(set(PAIRS)) == len(PAIRS), "a pair is listed twice"


def test_contrast_maths_matches_known_wcag_values() -> None:
    white = (255.0, 255.0, 255.0)
    assert contrast_ratio((0.0, 0.0, 0.0), white) == pytest.approx(21.0)
    # the classic boundary: #767676 is the lightest grey that still gives 4.5:1 on white
    assert contrast_ratio((0x76,) * 3, white) >= 4.5 > contrast_ratio((0x77,) * 3, white)
    assert flatten((0, 0, 0, 0.5), white) == pytest.approx((127.5,) * 3)
    assert parse_colour("rgb(4 6 10 / .62)") == (4.0, 6.0, 10.0, 0.62)
    assert parse_colour("#0b0e14") == (11.0, 14.0, 20.0, 1.0)


SERIES = ("series-yellow", "series-purple", "series-cyan", "series-lime")


@pytest.mark.parametrize("theme", LOOKS)
def test_diagram_series_colours_read_on_a_panel(theme) -> None:
    """The categorical colours of drawings are also used as legend text, so they need 4.5:1. The
    traces of a waveform stand on a panel too."""
    tokens = read_look(theme)
    for name in (*SERIES, *(f"wave-trace-{number}" for number in range(1, 9))):
        ratio = contrast_ratio(parse_colour(tokens[name])[:3], parse_colour(tokens["panel"])[:3])
        assert ratio >= 4.5, f"{theme} {name} on panel is {ratio:.2f}:1"


@pytest.mark.parametrize("theme", LOOKS)
def test_accent_text_reads_on_every_surface(theme) -> None:
    """The accent is used for links and labels on all four surfaces, not only on panels."""
    tokens = read_look(theme)
    for surface in ("bg", "panel", "panel-2", "panel-3"):
        accent, behind = parse_colour(tokens["accent"])[:3], parse_colour(tokens[surface])[:3]
        ratio = contrast_ratio(accent, behind)
        assert ratio >= 4.5, f"{theme} accent on {surface} is {ratio:.2f}:1"


@pytest.mark.parametrize("theme", LOOKS)
def test_status_text_reads_on_every_surface(theme) -> None:
    """Good, warning, failure and info are words too: on the page (project overview), on a panel and
    on the surface of dialogs and of buttons (--panel-3)."""
    tokens = read_look(theme)
    rows = [(f"{name} on {surface}", pair_ratio(tokens, name, surface), 4.5, tokens[name],
             tokens[surface]) for name in ("ok", "warn", "danger", "info")
            for surface in ("bg", "panel", "panel-2", "panel-3")]
    failing = [row for row in rows if row[1] < row[2]]
    assert not failing, "contrast below the WCAG minimum:\n" + failure_table(theme, failing)


def cielab(value: str) -> tuple[float, float, float]:
    """CIELAB (D65) of a colour."""
    def linear(channel: float) -> float:
        part = channel / 255
        return part / 12.92 if part <= 0.04045 else ((part + 0.055) / 1.055) ** 2.4

    def root(part: float) -> float:
        return part ** (1 / 3) if part > 216 / 24389 else (24389 / 27 * part + 16) / 116

    red, green, blue = (linear(channel) for channel in parse_colour(value)[:3])
    x = root((0.4124564 * red + 0.3575761 * green + 0.1804375 * blue) / 0.95047)
    y = root(0.2126729 * red + 0.7151522 * green + 0.0721750 * blue)
    z = root((0.0193339 * red + 0.1191920 * green + 0.9503041 * blue) / 1.08883)
    return 116 * y - 16, 500 * (x - y), 200 * (y - z)


@pytest.mark.parametrize("look", LOOKS)
def test_the_accent_is_never_taken_for_a_warning_or_a_failure(look: str) -> None:
    """The accent says "chosen" or "press me". CIE76: 25 apart is another colour at a glance."""
    tokens = read_look(look)
    for name in ("warn", "danger"):
        distance = math.dist(cielab(tokens["accent"]), cielab(tokens[name]))
        assert distance >= 25, f"{look}: accent {tokens['accent']} is {distance:.0f} from {name}"


def test_a_family_changes_colours_and_no_meaning() -> None:
    """Red means wrong in every look, so a family leaves the colours with a meaning alone. In Soft
    light, whose surfaces are darker, their tints, one code and two diagram colours follow the
    surface: the hue stays. High contrast keeps its own colours, and nothing here is a size."""
    own = {"bg", "panel", "panel-2", "panel-3", "border", "border-control", "text", "muted",
           "text-disabled", "accent", "on-accent", "accent-bg", "focus",
           "idle", "idle-bg", "idle-line"}
    tinted = {"ok-bg", "warn-bg", "danger-bg", "info-bg", "hl-line",
              "syn-type", "series-yellow", "series-lime"}
    generated = STYLES.read_text(encoding="utf-8").split(END)[0]
    assert re.findall(r'\[data-theme="([a-z]+)"\]\[data-palette="([a-z]+)"\] \{', generated) == [
        (theme, family) for theme in FAMILY_THEMES for family in FAMILIES]
    assert generated.count("[data-palette=") == len(FAMILY_THEMES) * len(FAMILIES)
    for theme in FAMILY_THEMES:
        for family in FAMILIES:
            tokens = family_tokens(theme, family)
            assert {"bg", "panel", "text", "accent"} <= tokens.keys(), f"{theme} {family}"
            strange = tokens.keys() - own - (tinted if theme == "soft" else set())
            assert not strange, f"{theme} {family} changes {sorted(strange)}"
            for value in tokens.values():
                parse_colour(value)
            assert tokens["idle"] == tokens["muted"], f"{theme} {family}"
            assert tokens["idle-line"] == tokens["border-control"], f"{theme} {family}"


def test_soft_light_lies_between_dark_and_light_and_counts_as_light() -> None:
    """Medium bright in every family; the page's own scroll bars and fields are the light ones."""
    for family in ("", *(f" {name}" for name in FAMILIES)):
        for surface in ("bg", "panel", "panel-2", "panel-3"):
            dark, soft, light = (luminance(parse_colour(read_look(theme + family)[surface])[:3])
                                 for theme in ("dark", "soft", "light"))
            assert dark + 0.3 < soft < light - 0.1, f"{surface} of soft{family}"
    generated = STYLES.read_text(encoding="utf-8").split(END)[0]
    for rule in (':root:is([data-theme="light"], [data-theme="soft"]) { color-scheme: light; }',
                 ':root:not([data-theme="light"], [data-theme="soft"]) { color-scheme: dark; }'):
        assert rule in generated


def test_a_rule_for_the_light_theme_counts_for_soft_light_too() -> None:
    for sheet in sorted((ROOT / "app" / "src").rglob("*.css")):
        text = sheet.read_text(encoding="utf-8")
        if sheet == STYLES:
            text = text[text.index(END):]
        for selector in re.findall(r"([^{}]*)\{", re.sub(r"/\*.*?\*/", "", text, flags=re.S)):
            assert ('[data-theme="light"]' in selector) == ('[data-theme="soft"]' in selector), (
                f"{sheet.name}: {selector.strip()}")


def test_every_theme_holds_a_sample_of_each_family() -> None:
    """The choice in the settings shows a family before it is chosen, in the theme in force."""
    themes = read_themes()
    for theme, tokens in themes.items():
        for family in ("mint", *FAMILIES):
            shown = (read_look(f"{theme} {family}") if theme in FAMILY_THEMES and family != "mint"
                     else tokens)
            for name in ("bg", "panel", "accent"):
                assert tokens[f"sample-{family}-{name}"] == shown[name], f"{theme} {family} {name}"


def test_no_stylesheet_uses_a_legacy_colour_token() -> None:
    """The migration to semantic tokens is complete: a --c-* colour would bring back derived,
    unreviewed light and high-contrast values."""
    for sheet in sorted((ROOT / "app" / "src").rglob("*.css")):
        text = sheet.read_text(encoding="utf-8")
        if sheet == STYLES:
            text = text[text.index(END):]
        found = sorted(set(re.findall(r"--c-[0-9a-f]{8}", text)))
        assert not found, f"{sheet.name} uses legacy colour tokens: {found[:5]}"


def test_every_theme_defines_every_authored_token() -> None:
    themes = read_themes()
    names = {row[0] for _, rows in generator.SEMANTIC for row in rows}
    for theme in THEMES:
        missing = names - themes[theme].keys()
        assert not missing, f"{theme} lacks {sorted(missing)}: run scripts/generate-themes.py"
    scale = {name for _, rows in generator.SCALE for name, _ in rows}
    assert scale <= themes["dark"].keys(), "scale tokens are declared in the base :root block"
    for theme in ("light", "contrast", "soft"):
        repeated = scale & themes[theme].keys()
        assert not repeated, f"scale tokens are declared once, {theme} repeats {sorted(repeated)}"


def test_generated_block_is_current() -> None:
    text = STYLES.read_text(encoding="utf-8")
    rendered, _ = generator.render(text)
    if rendered != text:
        pytest.fail("app/src/styles.css is out of date: run python scripts/generate-themes.py")


def test_stylesheets_do_not_redeclare_authored_tokens() -> None:
    """A second declaration (later in the file, or in a component) would win over the generated
    one and silently skip the contrast check; change the table in the generator instead."""
    names = {row[0] for _, rows in generator.SEMANTIC for row in rows}
    for sheet in sorted((ROOT / "app" / "src").rglob("*.css")):
        text = sheet.read_text(encoding="utf-8")
        if sheet == STYLES:
            text = text[text.index(END):]
        text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
        redeclared = names & set(re.findall(r"(?<![\w-])--([a-z0-9-]+)\s*:", text))
        assert not redeclared, f"{sheet.name} redeclares {sorted(redeclared)}"
