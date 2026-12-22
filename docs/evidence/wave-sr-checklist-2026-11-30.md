# Waveform viewer v2: screen reader and window checklist (W8-A4, owner action)

Status: **not run**. The expected words below are derived from the roles, names and live-region text that the automated tests
assert (docs/WAVEFORM_V2.md 7.5); no screen reader has been run against this build. An agent cannot do this check: please run it
and write what you actually hear in the Result columns. Screen readers add words of their own (position, "grouping", hints); a
step passes when the listed name, role and value are spoken and the key does what the step says.

## Before you start

- Use a build of branch `feature/waveform-v2` (the installed beta does not contain this viewer). A throwaway copy of the counter
  example and one analog example project are enough.
- NVDA (current release, default settings) and Windows Narrator (Win+Ctrl+Enter). Run each table once with each.
- NVDA switches to focus mode by itself on the slider and the lists; if the arrows move the browse cursor instead, press
  NVDA+Space and note it.

## Digital (the counter, "S-BEG")

| # | Do | Expected speech (name, role, value) | NVDA result | Narrator result |
|---|---|---|---|---|
| 1 | Open the run's waveform from Run output ("Open waveform (wave.vcd)") | No dialog; nothing is announced on opening | | |
| 2 | Tab to the strip | "Waveform tools, toolbar", "Fit, button" | | |
| 3 | Tab to the signal list | "Signals, list", the selected row's name, for example "clk" | | |
| 4 | ArrowDown to `count` | "count [7:0], selected" | | |
| 5 | Press ArrowRight, then wait a moment | the cursor time and the changed values, for example "10 ns: count [7:0] = 0x00" (at most four, then "+n more") | | |
| 6 | Press R | the new value in the new radix, announced after a moment | | |
| 7 | Tab to the wave | "Cursor time, slider, <time>" (the value is the time with its unit) | | |
| 8 | ArrowRight and ArrowLeft on the slider | the new time each time; the arrows do not move the browse cursor | | |
| 9 | Browse to the canvas above the slider | "Simulation waveform, <n> signals over <span>, image" (it does not take focus) | | |
| 10 | Press C, then ArrowRight | the status text with "Δ", the frequency and the rising edges of clk | | |
| 11 | Tab to the overview | "Time overview, scroll bar" and a percentage | | |
| 12 | Press T | "Values at <time>, table", columns "Signal, Value, Changed, Next change"; the change list of the selected row is a second table whose times are buttons | | |
| 13 | Press T again, then ? | "Keyboard and pointer, dialog"; Escape closes it and the focus returns | | |
| 14 | Tab to Export and press Enter | "Export, menu"; "Image (PNG)" and the other items by arrows; Escape returns to the button | | |
| 15 | Press /, type `expected`, Tab to the result and press Enter | "Filter signals, edit"; the match count is announced; the row is added | | |
| 16 | Press M, then Shift+M | the marker table "Markers by time" with Name, Time, Δ previous, Δ cursor | | |

## A failed check ("S-FAIL")

| # | Do | Expected speech | NVDA result | Narrator result |
|---|---|---|---|---|
| 1 | Run review of a failed simulation: Tab to "Open waveform at failure", Enter | "Open waveform at failure, button"; the banner "Failed at <time>: <message>" (or "Run stopped at <time>" when the log names no time) is announced politely | | |
| 2 | Tab to the signal list | the group "Failure at <time>" with its expanded state, then the named signals | | |
| 3 | Press V, type a value, Enter | "Value to find, edit"; the match count, or "No match for <value>" | | |
| 4 | ArrowLeft / Shift+ArrowLeft | the earlier time and values | | |
| 5 | With Cross-probe on, Enter on a row | the source opens (the probe itself is not spoken) | | |

## Analog results ("S-ANA")

| # | Do | Expected speech | NVDA result | Narrator result |
|---|---|---|---|---|
| 1 | Open an analysis result | the canvas "Analog waveform, <n> traces over <span>, image" | | |
| 2 | Tab to the slider, arrows, C, arrows | "Cursor time, slider" with the x value (on a frequency sweep the name still says "time"; note if that misleads) | | |
| 3 | Tab to the legend | "Traces", each trace's name, unit and value at the cursor | | |
| 4 | Press K | "Window statistics, table" | | |
| 5 | Press X, type an expression, Enter | the expression field, then the new "n of m traces shown" | | |
| 6 | "Overlay run..." from the menu | "Overlay run, dialog" with a checkbox per run | | |

## Narrow panels and states

| # | Do | Expected speech | NVDA result | Narrator result |
|---|---|---|---|---|
| 1 | Make the window about 360 px wide, Tab to "Signals (n)", Enter | the filter takes the focus; Escape closes it and returns to the button | | |
| 2 | Make a panel narrower than 300 px | "Make this panel larger. The waveform needs 360 by 240 pixels." | | |

## Window checks that only the real application can do (owner or a private Tauri build)

The browser tests drive Chromium and the installed Edge (docs/evidence/wave-w3c-2026-11-29.md). In the SiliconBench window,
please confirm each key reaches the viewer and each action works.

| Check | Result |
|---|---|
| F3 and Shift+F3 after a value search move between matches (no find bar of the web view opens) | |
| Ctrl+G with rows selected groups them (no browser search opens) | |
| Backspace goes to the previous zoom (the page does not navigate back) | |
| Ctrl+ArrowLeft / Ctrl+ArrowRight step falling edges | |
| Ctrl+Z / Ctrl+Shift+Z undo and redo view edits; ? opens the sheet; [ ] , . move between markers on your keyboard layout | |
| Export > Image (PNG) saves a file; Copy image and Copy values reach the clipboard | |
| Display scaling 125 % and 150 %: text and lines are sharp, nothing is clipped | |
| A launch with the service token required still opens a waveform | |
| Ctrl+wheel and touchpad pinch zoom at the pointer at a comfortable speed | |
