"""Waveform files sized for viewing.

Verilator writes a timestamp at every evaluation, also when no traced signal changes, so
a long run with few traced signals is mostly empty timestamps (the RISC-V tutorial: 32,000
value changes in 3.7 million timestamp lines, 50 MB). ``compact`` drops every timestamp
that no value change follows, keeping the last one (the end time); the waveform shown is
identical. The result is cached next to the original and rebuilt when the original changes.
"""

from __future__ import annotations

from pathlib import Path


def compact_vcd(source: Path, target: Path) -> None:
    """Write ``source`` without timestamps that carry no value change."""
    pending: str | None = None
    with source.open(encoding="utf-8", errors="replace") as reader, \
            target.open("w", encoding="utf-8", newline="\n") as writer:
        definitions = True
        for line in reader:
            if definitions:
                writer.write(line)
                if line.lstrip().startswith("$enddefinitions"):
                    definitions = False
                continue
            if line.startswith("#"):
                pending = line          # a later timestamp replaces an empty one
                continue
            if pending is not None:
                writer.write(pending)
                pending = None
            writer.write(line)
        if pending is not None:
            writer.write(pending)       # the end of the simulation


def compacted(source: Path) -> Path:
    """The compact copy of ``source`` (``<name>.view.vcd`` beside it), made when missing or
    older than the source."""
    target = source.with_name(source.stem + ".view.vcd")
    if not target.is_file() or target.stat().st_mtime < source.stat().st_mtime:
        partial = target.with_name(target.name + ".part")
        compact_vcd(source, partial)
        partial.replace(target)
    return target
