"""Project-local handoff from a digital waveform (VCD) to analog SPICE sources."""

from __future__ import annotations

import hashlib
import json
import re
from decimal import Decimal, InvalidOperation
from pathlib import Path
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from nanomuckd.projects import ProjectService

TIME_UNITS = {
    "fs": Decimal("1e-15"),
    "ps": Decimal("1e-12"),
    "ns": Decimal("1e-9"),
    "us": Decimal("1e-6"),
    "ms": Decimal("1e-3"),
    "s": Decimal(1),
}


class BridgeError(ValueError):
    pass


class SignalMapping(BaseModel):
    model_config = ConfigDict(extra="forbid")
    signal: str = Field(min_length=1, max_length=256)
    node: str = Field(pattern=r"^[A-Za-z][A-Za-z0-9_]{0,63}$")
    low: float = Field(default=0, ge=-100, le=100, allow_inf_nan=False)
    high: float = Field(default=1.8, ge=-100, le=100, allow_inf_nan=False)
    transitionSeconds: float = Field(default=1e-12, gt=0, le=1, allow_inf_nan=False)


class SignalHandoffRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    descriptorPath: str
    sourceJob: str
    artifactPath: str
    mappings: list[SignalMapping] = Field(min_length=1, max_length=32)


def signal_trace(vcd: str, selected: str) -> tuple[list[tuple[Decimal, int]], Decimal]:
    """Select an exact hierarchical scalar name, rejecting ambiguous short names."""
    definitions_end = re.search(r"\$enddefinitions\s+\$end", vcd)
    if definitions_end is None:
        raise BridgeError("VCD enddefinitions is missing")
    header = re.sub(
        r"\$(comment|date|version)\b.*?\$end", "", vcd[: definitions_end.start()], flags=re.S
    )
    scopes, matches = [], set()
    scales = re.findall(r"\$timescale\s+(\d{1,9})\s*(fs|ps|ns|us|ms|s)\s+\$end", header)
    for directive in re.findall(r"\$(scope|upscope|var)\s*(.*?)\$end", header, re.S):
        kind, body = directive
        words = body.split()
        if kind == "scope" and len(words) == 2:
            scopes.append(words[1])
        elif kind == "upscope":
            if not scopes:
                raise BridgeError("Malformed VCD scope hierarchy")
            scopes.pop()
        elif kind == "var" and len(words) >= 4:
            datatype, width, symbol, name = words[:4]
            full = ".".join([*scopes, name])
            if selected in {full, name}:
                if (
                    width != "1"
                    or datatype not in {"wire", "reg", "logic", "bit"}
                    or len(words) != 4
                ):
                    raise BridgeError(
                        "Select a scalar signal; bus-to-voltage encoding is not supported"
                    )
                matches.add(symbol)
    if len(scales) != 1 or not matches:
        raise BridgeError("Selected scalar signal or VCD timescale is missing")
    if len(matches) != 1:
        raise BridgeError("Ambiguous signal; use its complete hierarchical name")
    symbol = next(iter(matches))
    multiplier, unit = scales[0]
    scale = Decimal(multiplier) * TIME_UNITS[unit]
    if scale <= 0:
        raise BridgeError("The waveform timescale must be positive")
    body = re.sub(r"\$comment\b.*?\$end", "", vcd[definitions_end.end() :], flags=re.S)
    if "$dumpoff" in body:
        raise BridgeError("Dump-off intervals are not supported; export a continuous trace")
    tokens = iter(body.split())
    tick, edges = 0, []
    for token in tokens:
        if token.startswith("#"):
            if not re.fullmatch(r"#[0-9]{1,24}", token) or int(token[1:]) < tick:
                raise BridgeError("The waveform timestamps must be nonnegative and nondecreasing")
            tick = int(token[1:])
        elif token in {"$dumpvars", "$dumpall", "$dumpon", "$end"}:
            continue
        elif token.startswith("$"):
            raise BridgeError("Unsupported VCD directive in trace")
        elif token[0].lower() in {"b", "r", "s"}:
            identifier = next(tokens, None)
            if identifier is None or identifier == symbol:
                raise BridgeError("Selected signal uses unsupported vector/real/string values")
        elif token[1:] == symbol:
            if token[0] not in "01":
                raise BridgeError("Selected signal contains unknown or unsupported values")
            edge = (scale * tick, int(token[0]))
            if edges and edges[-1][0] == edge[0]:
                edges[-1] = edge
            elif not edges or edges[-1][1] != edge[1]:
                edges.append(edge)
            if len(edges) > 100000:
                raise BridgeError("Signal exceeds 100,000 edges; export a shorter trace")
    if not edges or edges[0][0] != 0:
        raise BridgeError("Selected signal must have a known value at time zero")
    return edges, scale * tick


def signal_source(mapping: SignalMapping, edges: list[tuple[Decimal, int]]) -> list[str]:
    """The SPICE source of one signal, named after its node so that two blocks never collide."""
    if mapping.high <= mapping.low:
        raise BridgeError("High voltage must exceed low voltage")
    low, high, rise = (
        Decimal(str(value)) for value in (mapping.low, mapping.high, mapping.transitionSeconds)
    )
    if any(right[0] - left[0] <= rise for left, right in zip(edges, edges[1:], strict=False)):
        raise BridgeError("Transition time must be shorter than each selected edge interval")
    points = [(Decimal(0), high if edges[0][1] else low)]
    for timestamp, value in edges[1:]:
        points.append((timestamp, points[-1][1]))
        points.append((timestamp + rise, high if value else low))
    return [
        f"VSB_{mapping.node} {mapping.node} 0 PWL(",
        *(f"+ {time} {voltage}" for time, voltage in points),
        "+ )",
    ]


def signal_edges(vcd: str, selected: str) -> list[tuple[Decimal, int]]:
    return signal_trace(vcd, selected)[0]


def export_signal_handoff(projects, project, request, vcd: Path) -> dict:
    """Create an include and manifest; never silently rewrite a user's SPICE deck."""
    with vcd.open("rb") as stream:
        raw = stream.read(16 * 1024 * 1024 + 1)
    if len(raw) > 16 * 1024 * 1024:
        raise BridgeError("Waveform handoff is limited to 16 MiB; export a smaller trace")
    text = raw.decode("utf-8")
    nodes = [mapping.node.lower() for mapping in request.mappings]
    if len(nodes) != len(set(nodes)):
        raise BridgeError("Each mapping needs a unique SPICE node")
    lines, counts = (
        ["* NanoMuck recorded digital-to-analog handoff; not live co-simulation"],
        [],
    )
    for mapping in request.mappings:
        edges, duration = signal_trace(text, mapping.signal)
        lines.extend(signal_source(mapping, edges))
        counts.append(len(edges))
    relative = f".wafersmith/handoffs/{uuid4().hex}"
    folder = projects._inside_root(project.root, relative)  # noqa: SLF001
    folder.mkdir(parents=True)
    manifest = {
        "schemaVersion": 1,
        "mode": "recorded-digital-to-analog",
        "sourceJob": request.sourceJob,
        "artifactPath": request.artifactPath,
        "vcdSha256": hashlib.sha256(raw).hexdigest(),
        "inputFingerprint": projects.input_fingerprint(project),
        "provenanceScope": (
            "Hash of waveform bytes at export; not a stored simulation-time artifact hash"
        ),
        "mappings": [mapping.model_dump() for mapping in request.mappings],
        "edges": counts,
        "digitalDurationSeconds": str(duration),
        "warning": (
            "Edges begin at digital timestamps. Final rise can extend past dump duration; "
            "review analog stop time."
        ),
        "feedbackSupported": False,
        "readyForTapeout": False,
    }
    projects._atomic_write(folder / "signals.cir", "\n".join(lines) + "\n")  # noqa: SLF001
    projects._atomic_write(folder / "handoff.json", json.dumps(manifest, indent=2))  # noqa: SLF001
    return {
        "includePath": relative + "/signals.cir",
        "manifestPath": relative + "/handoff.json",
        **manifest,
    }


def pwm_edges(vcd: str) -> list[tuple[Decimal, int]]:
    scale = re.search(r"\$timescale\s+(\d+)\s*(fs|ps|ns|us|ms|s)\s+\$end", vcd)
    symbols = re.findall(r"\$var\s+\w+\s+1\s+(\S+)\s+pwm_out\b", vcd)
    if scale is None or not symbols:
        raise BridgeError("The digital waveform needs a timescale and one-bit pwm_out")
    if len(set(symbols)) != 1:
        raise BridgeError(
            "The waveform has ambiguous pwm_out signals; use one unique scalar signal"
        )
    tick_seconds = Decimal(scale.group(1)) * TIME_UNITS[scale.group(2)]
    if tick_seconds <= 0:
        raise BridgeError("The waveform timescale must be positive")
    symbol = symbols[0]
    tick = 0
    edges: list[tuple[Decimal, int]] = []
    for raw in vcd.splitlines():
        line = raw.strip()
        if line.startswith("#"):
            if not line[1:].isdigit() or int(line[1:]) < tick:
                raise BridgeError("The waveform timestamps must be nonnegative and nondecreasing")
            tick = int(line[1:])
        elif len(line) > 1 and line[0].lower() in "xz" and line[1:] == symbol:
            raise BridgeError(
                "pwm_out contains an unknown/high-impedance value; resolve it before analog handoff"
            )
        elif len(line) > 1 and line[0] in "01" and line[1:] == symbol:
            edge = (tick_seconds * tick, int(line[0]))
            if edges and edges[-1][0] == edge[0]:
                edges[-1] = edge
            elif not edges or edges[-1][1] != edge[1]:
                edges.append(edge)
    if not edges or edges[0][0] != 0:
        raise BridgeError("pwm_out must have a known value at time zero")
    return edges


def pwm_source(edges: list[tuple[Decimal, int]]) -> str:
    points = [(Decimal(0), Decimal("1.8") * edges[0][1])]
    previous = edges[0][1]
    for time, value in edges[1:]:
        if value == previous:
            continue
        just_before = time - Decimal("1e-12")
        if just_before > points[-1][0]:
            points.append((just_before, Decimal("1.8") * previous))
        points.append((time, Decimal("1.8") * value))
        previous = value
    lines = ["VPWM PWM 0 PWL("]
    lines.extend(f"+ {time} {voltage}" for time, voltage in points)
    lines.append("+ )")
    return "\n".join(lines)


def signal_mappings(words: str) -> list[SignalMapping]:
    """The pairs of a SIGNALS marker line: ``b1_n=B1N b0_n=B0N low=0 high=1.8 edge=1n``.

    Left is the signal in the digital waveform (its full name works too), right the SPICE node.
    """
    pairs = [word.partition("=")[::2] for word in words.split()]
    level = dict(pairs)
    edge = re.fullmatch(r"(\d+(?:\.\d+)?)([fpnum]?)s?", level.get("edge", "").lower())
    signals = [(signal, node) for signal, node in pairs if signal not in {"low", "high", "edge"}]
    if not edge or not {"low", "high"} <= level.keys() or len(pairs) != len(signals) + 3:
        raise BridgeError(
            "The AUTO SIGNALS line needs low, high and edge once each, such as "
            "low=0 high=1.8 edge=1n"
        )
    if not 1 <= len(signals) <= 32:
        raise BridgeError("The AUTO SIGNALS line needs 1 to 32 pairs, such as b0_n=B0N")
    if len({node.lower() for _, node in signals}) != len(signals):
        raise BridgeError("Each signal of the AUTO SIGNALS line needs its own SPICE node")
    try:
        return [
            SignalMapping(
                signal=signal,
                node=node,
                low=Decimal(level["low"]),
                high=Decimal(level["high"]),
                transitionSeconds=Decimal(edge[1]) * TIME_UNITS[edge[2] + "s"],
            )
            for signal, node in signals
        ]
    except (InvalidOperation, ValidationError) as error:
        raise BridgeError(
            "The AUTO SIGNALS line has a name or a number that is not allowed"
        ) from error


def bridged(deck: str, vcd: str) -> tuple[str, int]:
    """The deck with its one marked block written new, and the number of edges in it."""
    marker = re.compile(
        r"(?<=\n)(\* BEGIN AUTO (PWM|SIGNALS)\b([^\n]*)\n).*?(?<=\n)(\* END AUTO \2)\b", re.S
    )
    if len(re.findall(r"(?m)^\* BEGIN AUTO (?:PWM|SIGNALS)\b", deck)) != 1 or not (
        block := marker.search(deck)
    ):
        raise BridgeError("The analog netlist needs one marked AUTO PWM or AUTO SIGNALS block")
    if block[2] == "PWM":
        edges = pwm_edges(vcd)
        source, count = pwm_source(edges), len(edges)
    else:
        lines, count = [], 0
        for mapping in signal_mappings(block[3]):
            try:
                edges = signal_trace(vcd, mapping.signal)[0]
                lines.extend(signal_source(mapping, edges))
            except BridgeError as error:
                raise BridgeError(f"{mapping.signal}: {error}") from error
            count += len(edges)
        source = "\n".join(lines)
    return deck[: block.end(1)] + source + "\n" + deck[block.start(4) :], count


def bridge_pwm(projects: ProjectService, root: str, netlists: str | list[str], vcd: Path) -> int:
    """Write the recorded waveform into each deck. If one deck is refused, none is changed."""
    trace, updated, count = vcd.read_text(encoding="utf-8"), {}, 0
    for netlist in [netlists] if isinstance(netlists, str) else netlists:
        target = projects._inside_root(root, netlist)  # noqa: SLF001
        if not target.is_file():
            raise BridgeError(f"{netlist} is missing")
        try:
            updated[target], count = bridged(target.read_text(encoding="utf-8"), trace)
        except BridgeError as error:
            raise BridgeError(f"{netlist}: {error}") from error
    for target, text in updated.items():
        # An unchanged deck keeps its bytes, so its earlier result stays up to date.
        if text != target.read_text(encoding="utf-8"):
            projects._atomic_write(target, text)  # noqa: SLF001
    return count
