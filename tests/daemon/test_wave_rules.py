"""Rules for the waveform viewer v2 sources (docs/WAVEFORM_V2.md 5.8, 5.13, PRF-02; milestone W0,
acceptance W0-A2).

* No colour literal in a style or a draw call: no ``#rgb`` / ``#rrggbb[aa]``, ``rgb(``, ``rgba(``,
  ``hsl(``, ``hsla(`` and no named colour. Colours come only from the ``--wave-*`` theme tokens.
* No forbidden DOM sink: ``innerHTML``, ``outerHTML``, ``insertAdjacentHTML``,
  ``dangerouslySetInnerHTML``, ``eval(`` and ``new Function``. Signal and trace names are untrusted
  text.
* Every ``--wave-*`` name the code uses exists in every theme block (dark ``:root``, light,
  contrast, soft) of the generated region of app/src/styles.css, where scripts/generate-themes.py
  puts it.

The rules cover the production sources under app/src/wave/ (not the tests and fixtures, which assert
on such strings) and the two wrapper components. components/WaveformViewer.tsx and
AnalogWaveformViewer.tsx are still the legacy SVG viewers until W3b-1 and W5a replace them; each one
comes under the rules the moment it imports from ../wave (it is a wrapper then).
The scanner is itself tested below with snippets that must and must not be flagged, so the rule
cannot rot silently.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
APP = ROOT / "app" / "src"
WAVE = APP / "wave"
STYLES = APP / "styles.css"
WRAPPERS = (APP / "components" / "WaveformViewer.tsx",
            APP / "components" / "AnalogWaveformViewer.tsx")
THEMES = {"dark": ":root", "light": ':root[data-theme="light"]',
          "contrast": ':root[data-theme="contrast"]', "soft": ':root[data-theme="soft"]'}

NAMED = (
    "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue "
    "blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk "
    "crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki "
    "darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen "
    "darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue "
    "dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite "
    "gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki "
    "lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan "
    "lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen "
    "lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen "
    "linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen "
    "mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream "
    "mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid "
    "palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum "
    "powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown "
    "seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen "
    "steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow "
    "yellowgreen"
).split()
NAMED_ALT = "|".join(NAMED)
HEX = r"#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])"
PROPS = (r"(?:color|background|backgroundColor|background-color|borderColor|border-color|"
         r"outlineColor|outline-color|fill|stroke|stopColor|stop-color|caretColor|accentColor|"
         r"fillStyle|strokeStyle|shadowColor)")

SINKS = re.compile(r"\b(?:innerHTML|outerHTML|insertAdjacentHTML|dangerouslySetInnerHTML)\b|"
                   r"\beval\s*\(|\bnew\s+Function\b")
FUNCTIONS = re.compile(r"\b(?:rgb|rgba|hsl|hsla)\s*\(", re.IGNORECASE)
WHOLE_HEX = re.compile(r"""(["'`])""" + HEX + r"\1")
HEX_IN_STYLE = re.compile(PROPS + r"""\s*[:=]\s*["'`]?[^;"'`\n]*""" + HEX)
NAMED_IN_STYLE = re.compile(
    PROPS + r"""\s*[:=]\s*["'`]?\s*(?:""" + NAMED_ALT + r")(?![\w-])", re.IGNORECASE)
NAMED_STOP = re.compile(r"""addColorStop\(\s*[\d.]+\s*,\s*["'`](?:""" + NAMED_ALT
                        + r""")""" + r"""["'`]""", re.IGNORECASE)
NAMED_ATTR = re.compile(
    r"""setAttribute\(\s*["'](?:fill|stroke|color|stop-color)["']\s*,\s*["'](?:"""
    + NAMED_ALT + r""")["']""", re.IGNORECASE)
WAVE_VAR = re.compile(r"--wave-[a-z0-9-]+")


def strip_comments(text: str) -> str:
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return re.sub(r"(?<![:\"'\w])//[^\n]*", "", text)


def code_violations(text: str) -> list[str]:
    """Colour literals and DOM sinks in TypeScript or TSX text."""
    text = strip_comments(text)
    found = []
    for label, pattern in (
        ("DOM sink", SINKS), ("colour function", FUNCTIONS), ("hex colour string", WHOLE_HEX),
        ("hex colour in a style", HEX_IN_STYLE), ("named colour in a style", NAMED_IN_STYLE),
        ("named colour in a gradient", NAMED_STOP), ("named colour attribute", NAMED_ATTR),
    ):
        found += [f"{label}: {m.group(0).strip()[:60]}" for m in pattern.finditer(text)]
    return found


def css_violations(text: str) -> list[str]:
    """Colour literals in CSS text (values of declarations; custom property names are not
    values)."""
    text = strip_comments(text)
    found = []
    for match in re.finditer(r"([-\w]+)\s*:\s*([^;{}]+)", text):
        value = re.sub(r"var\(\s*--[\w-]+\s*(?:,[^)]*)?\)|--[\w-]+", " ", match.group(2))
        for hexed in re.finditer(HEX, value):
            found.append(f"hex colour: {match.group(1)}: {hexed.group(0)}")
        for func in FUNCTIONS.finditer(value):
            found.append(f"colour function: {match.group(1)}: {func.group(0)}")
        for word in re.findall(r"[A-Za-z]+", value):
            if word.lower() in NAMED:
                found.append(f"named colour: {match.group(1)}: {word}")
    return found


def is_production(path: Path) -> bool:
    parts = path.relative_to(WAVE).parts if WAVE in path.parents else ()
    if any(part in ("__tests__", "__fixtures__") for part in parts):
        return False
    return not re.search(r"\.test\.[jt]sx?$", path.name)


def scanned_files() -> list[Path]:
    files = [p for p in sorted(WAVE.rglob("*"))
             if p.suffix in (".ts", ".tsx", ".css") and is_production(p)]
    for wrapper in WRAPPERS:
        if wrapper.exists() and re.search(r"""from\s+["']\.\./wave(?:/|["'])""",
                                          wrapper.read_text(encoding="utf-8")):
            files.append(wrapper)
    return files


def theme_blocks() -> dict[str, set[str]]:
    text = STYLES.read_text(encoding="utf-8")
    generated = text[: text.index("/* THEME:END */")]
    blocks = {}
    for theme, selector in THEMES.items():
        start = generated.index(selector + " {")
        block = generated[start: generated.index("\n}", start)]
        blocks[theme] = set(re.findall(r"(--wave-[a-z0-9-]+)\s*:", block))
    return blocks


def test_w0_a2_no_colour_literal_in_style_or_draw_calls() -> None:
    offenders = {}
    for path in scanned_files():
        text = path.read_text(encoding="utf-8")
        problems = (css_violations(text) if path.suffix == ".css"
                    else [v for v in code_violations(text) if not v.startswith("DOM sink")])
        if problems:
            offenders[str(path.relative_to(ROOT))] = problems
    assert not offenders, f"colours come only from the --wave-* tokens: {offenders}"


def test_w0_a2_no_forbidden_dom_sink_or_dynamic_code() -> None:
    offenders = {}
    for path in scanned_files():
        if path.suffix == ".css":
            continue
        problems = [v for v in code_violations(path.read_text(encoding="utf-8"))
                    if v.startswith("DOM sink")]
        if problems:
            offenders[str(path.relative_to(ROOT))] = problems
    assert not offenders, f"signal and trace names are untrusted text: {offenders}"


def test_w0_a2_every_wave_token_used_exists_in_every_theme_block() -> None:
    blocks = theme_blocks()
    assert blocks["dark"] == blocks["light"] == blocks["contrast"] == blocks["soft"], (
        "the theme blocks define the same --wave-* names")
    used: dict[str, set[str]] = {}
    for path in scanned_files():
        for name in WAVE_VAR.findall(strip_comments(path.read_text(encoding="utf-8"))):
            used.setdefault(name, set()).add(str(path.relative_to(ROOT)))
    assert used, "wave.css uses the tokens"
    for theme, names in blocks.items():
        missing = {name: sorted(files) for name, files in used.items() if name not in names}
        assert not missing, (
            f"{theme} lacks {missing}: add them to the WAVE table of scripts/generate-themes.py")


def test_w0_a2_scan_covers_the_wave_sources_and_the_wrappers_once_they_wrap() -> None:
    names = {str(p.relative_to(WAVE)).replace("\\", "/")
             for p in scanned_files() if WAVE in p.parents}
    assert {"wave.css", "model/types.ts", "worker/protocol.ts", "render/contract.ts",
            "parse/vcd.ts"} <= names
    assert not any(
        part in ("__tests__", "__fixtures__") for name in names for part in name.split("/"))
    for wrapper in WRAPPERS:
        assert wrapper.exists(), f"{wrapper.name} still exists"


@pytest.mark.parametrize("snippet", [
    'ctx.fillStyle = "#fff";',
    "ctx.strokeStyle = '#1a2b3c';",
    'style={{ color: "#a1b2c3d4" }}',
    'const c = rgb(1, 2, 3);',
    'g.addColorStop(0, "red");',
    'ctx.fillStyle = "white";',
    'el.setAttribute("fill", "orange");',
    'row.innerHTML = name;',
    '<div dangerouslySetInnerHTML={{ __html: label }} />',
    "el.insertAdjacentHTML('beforeend', x);",
    "const f = eval(source);",
    "const g = new Function('a', 'return a');",
    'const css = "color: #abc";',
])
def test_w0_a2_scanner_flags_what_it_must(snippet: str) -> None:
    assert code_violations(snippet), snippet


@pytest.mark.parametrize("snippet", [
    "ctx.fillStyle = palette.trace1;",
    "const v = getComputedStyle(root).getPropertyValue('--wave-bg');",
    "// ctx.fillStyle = '#fff' is forbidden",
    "/* rgb(0, 0, 0) */ const a = 1;",
    'const label = "red flag";',
    "const url = 'https://example.com/#abc';",
    "el.textContent = name;",
])
def test_w0_a2_scanner_leaves_clean_code_alone(snippet: str) -> None:
    # A whole-string "#100" is a valid colour and is flagged on purpose: build a VCD time as
    # "#" + n.
    assert not code_violations(snippet), snippet


def test_w0_a2_css_scanner_flags_literals_and_accepts_tokens() -> None:
    assert css_violations(".a { color: #fff; }")
    assert css_violations(".a { background: rgba(0, 0, 0, .5); }")
    assert css_violations(".a { border: 1px solid red; }")
    assert not css_violations(
        ".a { color: var(--wave-text); background: var(--wave-bg); "
        "outline: 2px solid var(--wave-focus); }")
    assert not css_violations(
        "@media (forced-colors: active) { .a { --wave-bg: Canvas; color: CanvasText; } }")
    assert not css_violations("/* #fff red */ .a { color: var(--text); }")
