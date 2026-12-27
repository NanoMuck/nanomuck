# Waveforms

The waveform viewer shows the signals of a simulation (a VCD file) as rows of waves with a cursor that reads every value.
This page describes the viewer as it stands after milestone W6 of the [specification](../WAVEFORM_V2.md); how it differs
from the old viewer is listed at the end.

## Opening a waveform

- **A run's output** (`wave.vcd`) opens from the run panel or Results; **a project file** (`.vcd`) opens from the Explorer. Both are
  read straight from the file, so a large trace is not loaded as text. A `.vcd` from the Explorer opens in the viewer, not in
  the text editor.
- **Raw output** in the document's strip shows the file's text, read only when you ask and only up to 64 MB. The limit is for
  that text only: a larger `waveforms.csv` is still plotted. In a browser **Open the file** downloads the file itself; in the
  desktop app that link does not work, and the view shows where the file is on your PC instead, with **Copy path**.
- **Memory**: the open waveform documents and overlaid runs share one budget (an eighth of the free memory, 512 MB to 2 GB). A
  new trace gets what the others leave, and never less than 128 MB; closing tabs frees it. An overlaid run or a phase file
  that does not fit is named as not loaded: close other waveforms, then choose the run (or open the result) again.
- **FST files** are not read here: the viewer says so and offers **Open in GTKWave**.
- **Cross-probe**: turn on Cross-probe in the strip, then click a signal name, or press `Enter` on its row, to find it in the
  design. The places stand beside the waves, or below them when the document is narrower than 720 px.

## What you see

- **Names** on the left, **values** next to them, the **waves** and a **time ruler** on the right. The names and values stay in
  view while you zoom and pan; only the rows scroll vertically.
- A **scope badge** (`in TOP.tb`) when every signal comes from one scope; rows from different scopes show the shortest name that
  tells them apart.
- A **status line** with the cursor time and up to four `name = value` pairs (the selected rows first), then `+N more`. A narrow
  window leaves whole items out, never part of a value: `+N more` counts the values that do not fit, and the clock chip stays.
- The first time a file opens, the viewer chooses the rows itself: the clock, the reset and the signals that change, at most 24,
  from the outermost scope that holds the clock: usually the testbench, with the pins of the block it tests. A clock is known by its
  name (`clk`, `wclk`, `sys_clock`) or by being the same wire as one with such a name.
  The status says how many signals are shown and how many that never change are hidden,
  for example `24 of 145 signals shown (121 that never change are hidden)`.

## Reading a value

Click the wave to place the cursor. With **snap** on (`S`) the cursor jumps to a change within 6 pixels. The value column shows each
row's value at the cursor: `0x1` for a bus, `1` for a bit, `x` for unknown and `z` for high impedance. An unknown value is never
shown as 0. The head of the column says which cursor it reads (`Value at A`, `Value at B`). A value wider than the column is
shortened in the middle; point at it, or put the keyboard focus on its row, to see all of it. Hover a row for half a second to see the time, the value, how long ago it changed and whether several changes share one
timestamp (a glitch).

The arrow keys step the cursor: `Left` and `Right` move to the previous and next change of the selected rows, or of every row when
none is selected.

## Keys

Keys work while the viewer has focus, never while you type in a text field, and never during an input-method composition.

| Group | Keys |
|---|---|
| Time | `F` fit, `+` or `=` zoom in, `-` zoom out, `Backspace` and `Shift+Backspace` previous and next view, `Z` zoom to the cursors, `Shift+Z` region mode, `PageUp` and `PageDown` pan, `Home` and `End`, `G` go to time |
| Cursor | `Left` and `Right` previous and next change, `Shift+Left` and `Shift+Right` previous and next rising edge, `Ctrl+Left` and `Ctrl+Right` falling edge, `S` snap, `C` second cursor and then swap the active one, `Shift+C` remove the second, `V` find a value, `F3` and `Shift+F3` later and earlier match |
| Markers | `M` add at the cursor, `[` and `]` (or `,` and `.`) previous and next, `Shift+M` marker table, `F2` rename, `Delete` remove |
| Rows | `Up` and `Down` select, `Shift+Up` and `Shift+Down` extend, `Alt+Up` and `Alt+Down` move, `Delete` remove from the view, `R` and `Shift+R` change the radix, `D` bus as numbers or as a curve, `Shift+D` curve with sign or without, `H` and `Shift+H` higher and lower curve, `E` expand a bus, `Ctrl+G` group, `F2` rename a group or divider, `A` add signals, `/` filter signals |
| View | `K` measure panel, `T` values table, `?` shortcut sheet, `Ctrl+Z` undo, `Ctrl+Shift+Z` redo, `Esc` cancel |

Esc cancels one thing at a time: a drag, an open tooltip, menu or find box, the second cursor, the selected marker, the selection. When there is nothing to cancel it
reaches the rest of the application.

With the pointer: `Ctrl` and the wheel zoom at the pointer, `Shift` and the wheel (or a sideways wheel) pan, the plain wheel scrolls
the rows (and zooms when every row fits), a drag pans, and in region mode (or with `Ctrl`) a drag zooms to the box.

## Rows, radix and colour

Click a name to select a row, `Ctrl` and click to add one, `Shift` and click for a range. Right-click a row (or press the menu key)
for its menu: radix (hex, unsigned decimal, signed decimal, binary, octal, ASCII), a row of colour swatches (the default and eight
colours; the left and right arrow keys move along it), copy path, how a bus is drawn, and remove. Radix and colour apply to the whole selection. A signal keeps its colour when you move it or
take other rows away. Removing a row only takes it out of the view, never out of the file. Press Enter or
click a name to find it in the design (with the strip's Cross-probe toggle on).

Row edits (rows, order, radix, colour, names, curves) can be undone 50 steps back with `Ctrl+Z`. Moving the cursor, zooming and scrolling are not
part of that history.

## A bus as a curve

A bus that holds a number, such as the output of a converter or a filter, is easier to read as a curve. Select its row and press `D`:
the first press draws steps, the second straight lines, the third the numbers again. The row menu has the same three choices under
**Draw as** (**Numbers**, **Curve with steps**, **Curve with lines**). It works for buses of 2 to 256 bits.

- **Curve with steps** shows what the signal does: it holds each value until the next change. **Curve with lines** goes straight from
  change to change. That makes a slow wave easier to see, but the signal does not have the values between two changes.
- `Shift+D`, or **With sign** in the menu, reads the highest bit as a sign (two's complement): `0xC8` of 8 bits is then -56, not 200.
- `H` and `Shift+H`, or **Higher row** and **Lower row**, change the height in steps from 48 to 256 pixels.
- The value column shows the highest value in view at the top and the lowest at the bottom, with the value at the cursor between them.
  The curve always fills its row from the one to the other, so its scale changes when you zoom or pan. With lines an end can lie between
  two changes, where the line crosses the edge of the view (`79.5833`). A number too long for the column
  is written with six digits and a power of ten (`1.84467e19`). The cursor value is decimal unless you choose another radix.
- Unknown values are never drawn as 0: `x` is hatched and `z` has a dashed outline, as in a bus row.
- With more than one change in a pixel the curve reaches from the lowest to the highest of them, so a short spike stays visible.

Kind, sign and height belong to the saved view and to the exported image. A row that shows numbers again remembers the sign and the
height: the next `D` draws steps with both of them. When you chose a decimal radix, that radix decides about the sign.

## Finding and adding signals

`A` (or the Add signals button) opens the signal browser: a drawer beside the rows on a wide panel, a sheet below on a narrow one. It lists
the scopes of the file as a tree, with the number of signals in each scope and in all of it, and every signal with its path and change
count in the tooltip. A signal that is another name of the same wire (an alias) says so, there and in the tooltip of its row. The tree only builds the rows you can see, so a scope
of 100,000 signals opens at once.

`/` jumps to the filter. Plain text matches the names of signals and of scopes: `cnt` finds the signals with that word, `u_regs` the scope
`u_regs` with all signals in it, and `dut.cnt` the signals `cnt` in `dut`. A scope that holds the whole file counts only when nothing else
matches. `*` and `?` are wildcards (`cnt*`); text between slashes is a regular expression (`/^cnt\d+$/`). The field says how many signals match (`12 of 1,798`), an invalid pattern says
`Not a valid pattern`, and no match says `No signals match` with a Clear filter button. Hide constants (on to begin with, and remembered)
leaves out signals that never change after the first values; the status says how many it hid.

Double-click a signal, press Enter on it, or drag it onto the rows to add it after the selected row. A signal that is already shown is
selected instead and the status says `Already shown`. For a scope, Add scope adds its own signals (at most 200 at a time) and Add
recursively adds everything below it (at most 500 at a time). When signals are left the status says so: `Added 500 of 1,676. At most 500 at
once: choose a smaller scope, or add again.` Adding again takes the next ones. A row's path and range
text make its key, so `q [5]` and `q [6]` are two rows. Drag a row to reorder it, or press `Alt+Up` and `Alt+Down`.

A file that is too large for memory opens with its header only. Choose signals lists the scopes with check boxes (the top scope and the
clock rows are chosen to begin with), says how much the choice needs, and loads only those signals; Load stays disabled with `Over the
memory limit` until the choice fits. Adding a signal that was not loaded offers `Load {n} more signals`, which reads the file again and
keeps what was loaded: the rows, zoom, cursors and markers stay as they are, and the added signals join them.

## Groups, dividers and buses

`Ctrl+G` moves the selected rows into a group (`Group 1`, `Group 2`...); `F2` or a double click on its name renames it in place. A group has a chevron button with
`aria-expanded`; closed, it shows one line with its name and `n signals` and nothing is drawn for its rows. A divider (Rows menu, Add
divider) is a labelled blank row. Groups, dividers and their open or closed state are part of the view and of undo. One level only.

`E` (or the chevron of a bus row) expands a bus into one single-bit row per bit, most significant first, drawn from the bus data:
`count[7]` to `count[0]`; a range such as `[0:7]` or `[11:4]` keeps its own numbers. A bus wider than 64 bits expands its 64 low
bits and the status says `Showing bits 63..0 of 512`. Press `E` again, or on one of the bit rows, to collapse it.

## Two cursors, edges and markers

`Shift+Left` and `Shift+Right` jump to the previous and next rising edge of the selected single-bit row, `Ctrl+Left` and `Ctrl+Right`
to the falling edge. Verilog files count 0 to x, z and x, z to 1 as edges; files with the VHDL states use `rising_edge`. An edge that
involves x or z is announced (`rising edge from x`), and a row that changes several times at one time says `glitch, 3 changes`.

`C` places a second cursor one clock period after the first (or on the next change). The flags on the ruler say `A` and `B` with
their times, below the tick labels. The status reads
`A 100 ns  B 110 ns  Δ 10 ns · 100 MHz · 1 rising edge of clk`. The clock is the first single-bit row with a clock name; the chip
`clock: clk` in the status line changes it. A fraction (`= 1.25 cycles`) follows only when every period of the clock around the span is
within 1 % of the median; a gated or irregular clock gets the edge count alone. `Shift+C` or `Esc` removes the second cursor.

`M` adds a marker (`M1`, `M2`...) at the cursor, at most 200. `[` and `]` or `,` and `.` jump between them, `F2` renames the selected
marker and `Delete` removes it; drag a marker's flag on the ruler to move it, click it to select it. `Shift+M` opens the marker table: name, time, Δ to the previous marker and Δ to the cursor, at most 100
rows with `Show more`, and Copy as text puts tab-separated lines on the clipboard. `G` goes to a time: `120 ns`, `1.5us`, `1.5 µs`, a
plain number in the unit of the ruler (the line behind the field names it), or a marker name. A time after the end is not taken: the
line then says where the wave ends.

## Finding a value and naming values

`V` opens the find box for the selected row. `Enter` jumps to the next change into the value. Values with `0x`, `0o` or `0b` and
value names work in every row; a number without them is read as the row shows its values, and `x`, `z` and `?` stand for one digit.
`Shift+Enter` goes the other way, and `F3` and `Shift+F3` go to the later and the earlier match even with the box closed. The box
counts the matches (`3 matches`, `999+ matches`), says `Wrapped to the first match` or `No match for 0x0F`. With All rows it
searches every shown row and names the row of the first change into x or z.

Rows menu, Value names (or the row menu) takes a table of value and name pairs (`0 IDLE`, `1 FETCH`; decimal, `0x` or `0b`) or a
small JSON file (`{"TOP.cpu.state": {"0": "IDLE"}}`). The names show in the value column, bus labels, the cursor bar, the hover
tooltip and the find box; a value without a name keeps the row's radix, x and z are never named, and a row has at most 256 names.
`2 = TWO` and `2: TWO` are read like `2 TWO`. A line that is not understood, or a value that the signal can never have, is named
with its line number while you type.

## Measuring a clock and the overview strip

`K` opens the measure panel for the selected single-bit row. With two cursors it measures between the rising edges from A to B
(both included): cycles are the complete periods from the first of them to the last, and period, frequency, duty, high and low
time are taken over those periods. It needs two rising edges between the cursors. The status line's fraction of cycles is something
else: the distance Δ in clock periods. With one cursor the panel shows the width of the pulse under it; with none the period
statistics of the view. Edges that involve x or z are not counted and the panel says how many there were. The (i) in the panel
says what the numbers mean. The ruler and three rows stay in view while a panel is open, and so does the row you chose.

Under the rows a 28 px overview strip shows the whole trace with the changes per bucket (taller bars are busier), the visible window and the cursors and
markers as ticks. Click it to centre the view, drag the window to pan, drag its ends to zoom. It is one control with the role
`scrollbar`: the arrow keys pan, `PageUp` and `PageDown` pan by a window, `Home` and `End` go to the ends. It is hidden when the
viewer is lower than 300 px.

## Tables, the shortcut sheet and the status line

`T` (or the Table button) replaces the canvas by two real tables: the values of every shown row at the cursor (signal, value, when it last
changed, when it changes next) and the changes of the selected row inside the view, each time a button that moves the cursor. Each table
shows 100 rows and a Show more button. `T` again brings the canvas back. `?` opens the shortcut sheet: every command with its keys on your
keyboard layout, then the pointer gestures. The status line announces the cursor time and the values that changed once the cursor has
been still for 300 ms.
## For screen readers and the keyboard

The waveform canvas is an image with a name such as `Simulation waveform, 2 signals over 10 ns`. The one focusable control of the wave
pane is the time cursor, a slider named `Cursor time` whose value text is the time (`120 ns`); the arrow keys keep their slider meaning. The values table and the change list are the primary path: everything the canvas shows can
be read and operated there, and a polite live region says the cursor time and the values that changed. The strip is one toolbar; at a
narrow width the less used tools move into its `...` menu.
In the app a viewer's header has one (i), which holds the viewer's help with the run, file and time, and one `...` menu, the panel
menu: the viewer's commands that have no button come first in it, under `Viewer`, then the panel's own entries. A `.vcd` or waveform
`.csv` opened from the Explorer is only looked at, so there is no editor Save or Simulate beside the viewer's tools.
In the app the tools of a digital waveform are in the tab strip of its document (analog results keep theirs in the document). Where
the strip is short of room it keeps Fit, zoom, Add signals and Export, and the rest (Save view and Revert view too) is in the panel
menu; with hardly any room the toolbar is drawn in the document instead. A message in the status line is never cut: it takes a line
of its own, or wraps, when there is no room beside the readout.
Every command also has a menu entry and a tooltip that says why it is disabled when it is.

By keyboard, `Tab` walks the strip, the signal list, the wave, the overview and then any open table (markers, measure), and leaves the
viewer again; nothing traps the focus. The overview sits directly under the wave. In a panel narrower than 720 px the signal list covers
the wave: it takes the focus when it opens, and `Escape` closes it and returns to its button. What NVDA and Windows Narrator actually say
has not been checked yet (`docs/evidence/wave-sr-checklist-2026-11-30.md`).

## Messages

A file that cannot be shown says why and what to do: `This file is empty`, `No signals in this file`, `Not a VCD file`, `Could not read {name}`,
`{name} is large (…)` and the others listed in the specification. Warnings
(`Incomplete file`, `{n} lines skipped`, `Time order fixed`) are buttons in the status line that open an explanation; the data that was
valid is shown. A panel of less than 300 by 160 pixels asks to be made larger. If the viewer
itself fails to draw, its document says `The waveform viewer stopped` and offers `Reload viewer`; the rest of the app, unsaved
editor text included, is not affected.

## Analog results (CSV)

Transient, DC sweep and AC results open as a plot with one lane per unit (V, A, dB, degrees, other).

- **Traces.** The list at the left shows every trace: a checkbox, its colour and line style, the unit and the values at the cursors. A file with more than 8 traces starts with the first 8 names without a dot. More than 12 traces add a filter. Below 480 px the list is the `Traces` button.
- **Lanes.** The menu of a trace has `Move to new lane`, `Move to lane N`, `One lane per trace`, `Remove lane`, `Show as logic`, `Plot |y|` and `Axis range`.
- **Axes.** An AC result opens with a logarithmic frequency axis, in dB and degrees; a curve over time opens linear. `L` changes x between logarithmic and linear, `Shift+L` the y axis of the focused lane, `D` shows `mag()` traces in dB, and `Bode view` sets up an AC result. Points a log axis cannot show are counted. `A` autoscales. Click an axis to type a range and lock it.
- **Zoom and pan.** Ctrl+wheel or pinch zooms x at the pointer. A plain wheel zooms x while the lanes fit and scrolls them otherwise. The wheel over an axis zooms that lane. Shift+wheel pans. `Shift+Z` switches between Pan and Zoom mode; Ctrl+drag always draws a zoom box. Double-click autoscales and fits. `F` fits, `Backspace` goes back through 50 views.
- **Cursors.** Click places A, Shift+click or `C` places B. Drag them, or step one sample with the arrow keys. The readout gives A, B and the differences, 1/Δx and the slope; on a log axis the ratio, decades, octaves and the slope per decade. A value between samples says `interpolated`. Where the viewer is low, the values stand in one line below the curves and `All values` opens the table.
- **Keyboard.** Up and Down choose a trace and Space shows or hides it. `T` opens the values table, `?` the shortcut sheet.

### Measuring

`Measure` above the plot lists the measurements that suit the x axis: rise time, overshoot, settling time, delay and period over time, gain, bandwidth and margins over frequency. A narrow plot has them in its `...` menu. The answer comes into view and is marked. `K` opens and closes the Measure panel. The panel shows the
numbers first, each with the levels it used; the span and the definitions stand under them. The span is cursor A to cursor B, or the visible window when there is one cursor. Every number prints the levels and thresholds it used, and the levels are drawn on the plot.

- **Window statistics:** minimum, maximum, peak to peak, mean, RMS and integral, for every shown trace.
- **Time:** level crossings (`N` and `Shift+N` move cursor A through them), rise and fall time, overshoot, settling time, delay between two traces, period, frequency and duty.
- **Frequency response** (AC results): gain at cursor A, -3 dB bandwidth, unity-gain frequency, gain and phase margin. Phase margin is 180 degrees + phase at the unity-gain frequency - the DC phase; the panel prints the DC phase and `Loop sign` flips it by 180 degrees. Phase values need the run's `phase.csv`; a phase file from another sweep is reported (`Phase file does not match`) and ignored. The phase used is the one of the gain's own signal (`db(mag(v(out)))` uses the phase of `v(out)`). A gain made from two signals, such as `db(mag(v(out))/mag(v(in)))`, has none unless the file holds just one signal and its phase: the panel then says `No phase trace belongs to` that gain.
- A value the data does not reach is never extrapolated: `Not reached in this sweep`, `Level not reached in this span` or `No settled level in the span`.
- With `Base and top: Settled tail` the top is the time-weighted median of the last 20 % of the span. It is a settled level when that whole stretch stays within top ± the chosen `Settling band` (1, 2 or 5 % of the amplitude; 2 % unless you change it), the same band the settling time is read with. If it does not, move cursor B later, widen the band or choose `Histogram`. The step from base to top must also cover at least 40 % of the span's range: pulses that start at 0 V and end flat at 2 mV give `No edge in this span` there, and the default level of the crossing and pulse measurements then comes from the histogram.

### Computed traces and FFT

`X` opens the expression field, for example `v(outp)-v(outn)`, `v(out)/v(in)` or `db(v(out)/v(in))`. It knows `+ - * / ^`, parentheses, numbers with SI suffixes and `abs`, `sqrt`, `log10`, `db`, `deriv` and `integ`. A click on a name below the field writes it into the expression. A computed trace is marked `ƒ`; an error names its character position. An AC result has the size and the phase of a signal as two traces, so the gain of a filter in dB is `db(mag(v(out))/mag(v(in)))` there. The size of a sum or a difference, such as `v(outp)-v(outn)`, needs the phase too and cannot be made from them: add a source to the circuit that makes it, for example `Ediff diff 0 outp outn 1`, and record `v(diff)`. In an AC result an expression reads the phase unwrapped, as the plot draws it, so `phase_deg(v(out)) - phase_deg(v(in))` has no 360 degree steps. `FFT of the selected trace` (menu, transient results) shows the spectrum of the span with a Hann or rectangular window. The DC level (the mean of the span) is taken out before the window and shown at 0 Hz, so a bias does not pass for the fundamental. In a span of fewer than about eight periods the fundamental is the sine that fits the samples best, and the harmonics are read with that sine taken out, so the window's leakage does not count as distortion. With the Hann window, a span of less than about two periods gives no THD: its harmonics cannot be told from the fundamental. A short span that no sine fits, such as a single step, gives none either. With the rectangular window, a longer span that is not a whole number of periods leaks into the harmonics: use Hann there.

### Comparing runs

- `Compare circuit and drawing` stands above the curve of a circuit simulation over time when the project also has a finished **C transient** or **RC transient**, and above the curve of these two when it has a circuit simulation. One press draws the newest run of the other side over this one; a run of the same corner goes before a newer one of another corner. A table of both opens too, with the frequency when the chosen trace swings: it shows what the wires of the drawing cost. The next press takes the other run away. Curves belong together when their signals have the same name (capital letters do not count); signals that the other run has and this one does not have are listed. The project does not record which circuit a drawing belongs to: with several circuits, read the name of the run, and choose another one with `Overlay run...`.
- `Overlay run...` adds up to 64 other runs of the same analysis. With one or two traces shown the colour keeps the run, with three or more it keeps the trace (`Colour by` changes it); the line style always keeps the run. From seven runs on screen a min-max band and the worst-case run appear. A table gives each run's values at cursor A and the spread. A run with a different x axis, or without a shown trace, is listed.
- `Measure across runs` lists the chosen measurements for every run, with `Copy` and `CSV`; `Frequency` reads a curve over time. It reads the same values as the plot: AC phase unwrapped, and a value between samples on the plot's axes. `Export overlay CSV` writes `run,x,trace,value` lines with the files' own values.
- The list holds the other CSV results of this run, then those of the project's other finished runs of that analysis, the newest first. For a curve over time these are also the simulations of the drawing. Each of these has a name of its own, such as `AC, circuit.cir, 22 Dec 14:05` or `Drawing with wire capacitance, ring, tt, 22 Dec 14:10`. To compare two circuits or two corners, simulate one, change the project and simulate again, then lay the first run over the second.

## Saved views, export and failed runs

- **Save view** writes `waveform-views/<name>.sbview.json` in the project: rows, radices, curves, markers, cursors and zoom (analog: lanes,
  hidden traces, the window, computed traces and overlaid runs). Without saving, the last view is remembered on this PC; a teammate's
  newer view file wins over that memory. A re-run opens with the same view: signals it no longer has stay as dimmed rows (analog
  results name them in a chip). Each testbench keeps its own view of a run's output, although two benches write the same file
  name; a view saved before this is still read until the bench saves its own. A view file written by a newer version of
  NanoMuck is not applied, and Save view leaves it as it is.
- A saved view of a Verilator run also fits the same test with Icarus, and the other way round, though only Verilator writes an
  outer scope `TOP`.
- **Revert view** goes back to the saved view; without one, the whole default view returns (rows, zoom, cursors, markers and
  column widths). It stands beside Save view while there are unsaved changes and is also in Export.
- **Export** offers Image (PNG), Copy image, CSV (view range or whole trace) and Copy values at the cursors. CSV files of more than
  1,000,000 lines are refused. An analog picture leaves out overlaid runs.
- **Follow selection** (shown while Cross-probe is on) probes the selected signal in the source.
- **Open waveform at failure** in Run review, and beside a failed run's first finding in the Problems panel, opens the run at its first
  failure; choosing it again jumps back there. The top bar's **Open failing check** does the same when the log names a failure time
  (without one it opens the source line the log names, else the trace). For an aborted run whose log gives no time, it opens at the end and says
  `Run stopped at` with the last time in the trace. The action appears only when the run lists a trace and its log names a
  failure: `$fatal`, `$error`, a failed assertion or `$stop`. A time is used only where the log prints it with its unit, in the
  simulator's own line or in the message (`at 1230 ns`, then marked `time from message`); a time the message gives for
  something earlier (`last good sample at`, `released at`) or after a capital `T=` (a period) is not used; a testbench's `FAIL`
  text alone is not a failure. These log formats are not yet confirmed against recorded runs. A Verilator or Icarus run that ends with an error
  lists the trace it wrote, if it wrote one; a trace left by an earlier run is never listed. This is tested with a stand-in for the
  simulators, not yet with recorded runs of the real ones.
- **Open in GTKWave** (in the viewer's help, behind the (i)) offers Set up tools when GTKWave is missing.

## Not in this version yet

Compared with the old viewer: the cursor no longer follows the mouse (click to place it, hover for a tooltip), not every signal is
shown at first, and a click on a name looks for it in the design only while Cross-probe is on.

## Not planned for version 2.0

These are decisions, not delays in this release; the specification (`docs/WAVEFORM_V2.md`, 1.2) records them.

- No reading of FST, `.raw`, GHW, LXT, VPD or FSDB files in NanoMuck: **Open in GTKWave** stays the way to read FST. `.vcd.gz` is a later item.
- No live view of a running simulation, no split time windows, no animated zoom.
- No eye diagrams, Smith or polar charts, scripted translators or protocol decoders (UART, SPI, I2C), no multi-page printing.
- No comparison of two digital runs. Analog corners and runs can be overlaid.
- No editing of waveforms or testbenches from the viewer, and no probing from a schematic net back into the viewer.
- Digital and analog traces are not shown on one shared time axis, and a file outside the project cannot be opened directly.
- The viewer does not replace GTKWave, which stays the answer for FST and for files too large for the viewer.
