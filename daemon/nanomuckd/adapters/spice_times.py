"""Whether the times of a transient analysis fit the sources of the circuit.

A new analog project is simulated from 0 to 30 ms. With a clock of 10 ns that is three million
periods: ngspice works on it for a very long time and says nothing. Two more cases end well and
show a wrong curve. Only what can be read for certain is judged: a source of the circuit itself
whose times are plain numbers.
"""

from __future__ import annotations

import re
from collections.abc import Iterator

from nanomuckd.adapters.spice_deck import statements
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.adapters.waveform_checks import readable
from nanomuckd.failures import Reason, sentence

WAVE = re.compile(r"(?<![\w.])(pulse|sin)(?![\w.])[\s(]*([^()\"]*)", re.I)
UNKNOWN = re.compile(r"\{[^{}]*\}|'[^']*'")  # a parameter or a formula: one value, not known here
NUMBER = re.compile(r"([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(meg|mil|[tgkmunpfa])?[a-z]*", re.I)
SCALE = {"t": 1e12, "g": 1e9, "meg": 1e6, "k": 1e3, "mil": 25.4e-6, "m": 1e-3, "u": 1e-6,
         "n": 1e-9, "p": 1e-12, "f": 1e-15, "a": 1e-18}
# Measured with ngspice 44: 24 to 28 points for a period of a pulse, about 7 for one of a sine, and
# 25,000 to 40,000 points a second for the smallest circuit. All of them stay in its memory.
POINTS = {"pulse": 25, "sin": 7}
TOO_MANY = 25_000_000  # points: 17 minutes and 1 GB for two parts, hours for a real circuit
SHOWN = 10  # periods in the times that are proposed


def _value(text: str) -> float | None:
    if not (match := NUMBER.fullmatch(text)):
        return None
    return float(match[1]) * SCALE.get((match[2] or "").lower(), 1.0)


def _waves(text: str) -> Iterator[tuple[int, str, str, list[float | None]]]:
    """The line, the name, the kind and the values of every source of the circuit that repeats."""
    depth = 0
    for number, line in statements(text):
        word = line.split()[0]
        depth += {".subckt": 1, ".ends": -1}.get(word.lower(), 0)
        if depth or number == 1 or word[0].lower() not in "vi":
            continue
        if found := WAVE.search(UNKNOWN.sub(" ? ", line)):
            values = re.split(r"[\s,]+", found[2].strip())
            yield number, word, found[1].lower(), [_value(value) for value in values]


def _period(kind: str, values: list[float | None]) -> tuple[float, float] | None:
    """When the source begins and how long one period is. None: once, or it cannot be read."""
    if kind == "pulse":
        # An eighth value is the number of pulses.
        delay, period = (values[2], values[6]) if len(values) == 7 else (None, None)
    else:
        delay = values[3] if len(values) > 3 else 0.0
        period = 1 / values[2] if len(values) > 2 and values[2] else None
        if period is None or not values[1] or len(values) > 4 and values[4] != 0:
            return None  # no swing, or one that fades away
    return (delay, period) if delay is not None and period and period > 0 else None


def _setting(seconds: float) -> str:
    """As it is written in the project settings: 100n."""
    return readable(seconds, "s").replace(" ", "")[:-1]


def _refuse(message: str, file: str, line: int, hint: str, drawn: bool) -> None:
    # The netlist of a drawing has line numbers that nobody sees; the part is named in any case.
    reason = Reason(message, file, None if drawn else line, hint, "settings.analog")
    raise SimulationFailed(sentence(reason), reason)


def refuse_times(text: str, file: str, step: float, stop: float, *, drawn: bool = False) -> None:
    """Stop the run before it begins when it could not come to its end in a useful time, or when
    its step would change a pulse into another one."""
    for line, name, kind, values in _waves(text):
        repeats = _period(kind, values)
        if repeats and (stop - repeats[0]) / repeats[1] * POINTS[kind] > TOO_MANY:
            delay, period = repeats
            count, end = (stop - delay) / period, max(delay, 0) + SHOWN * period
            _refuse(f"{name} repeats every {readable(period, 's')}, so 0 to {readable(stop, 's')} "
                    f"would be {count / 1e6:,.0f} million periods. That can take hours and "
                    "needs very much memory.", file, line,
                    f"Set the stop time to {_setting(end)} and the step to "
                    f"{_setting(end / 1000)}: that shows {SHOWN} periods.", drawn)
        if kind != "pulse" or len(values) < 6 or not (width := values[5]) or width < 0:
            continue
        # The shorter one of its two states. ngspice takes the step for a rise or fall time of 0.
        edges = values[3], values[4]
        short = min(width, repeats[1] - width - sum(edges)) if (
            repeats and None not in edges) else width
        if 0.0 in edges and 0 < short < step:
            _refuse(f"{name} has a rise or fall time of 0. ngspice takes the step for it, "
                    f"{readable(step, 's')}, and that is longer than the {readable(short, 's')} of "
                    "its pulse: the curve would be wrong.", file, line,
                    f"Write both times into PULSE, for example {_setting(short / 100)}, or set the "
                    f"step to {_setting(short / 100)}.", drawn)


def missed_wave(text: str, file: str, stop: float, points: int, *,
                drawn: bool = False) -> Reason | None:
    """A sine that the finished run stepped over. With fewer than two points in a period no curve
    can show it: a sine of 100 MHz was a flat line of 60 points, and the run succeeded."""
    for line, name, kind, values in _waves(text):
        if kind != "sin" or not (repeats := _period(kind, values)):
            continue
        count = (stop - max(repeats[0], 0)) / repeats[1]
        if count >= 1 and points < 2 * count:
            step = _setting(repeats[1] / 50)
            return Reason(f"{name} repeats every {readable(repeats[1], 's')}, but the run has only "
                          f"{points:,} points from 0 to {readable(stop, 's')}: the curve is wrong.",
                          file, None if drawn else line,
                          f"Set the step to {step}. A stop time of "
                          f"{_setting(max(repeats[0], 0) + SHOWN * repeats[1])} shows {SHOWN} "
                          "periods.", "settings.analog")
    return None
