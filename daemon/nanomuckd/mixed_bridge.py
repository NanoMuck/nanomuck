"""Project-local handoff from a digital waveform (VCD) to analog SPICE sources."""

from __future__ import annotations

import contextlib
import difflib
import hashlib
import json
import re
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from pathlib import Path
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from nanomuckd import pdks
from nanomuckd.projects import ProjectService
from nanomuckd.run_verdict import bench_files, verdict
from nanomuckd.targets import tinytapeout, wafer_space

TIME_UNITS = {
    "fs": Decimal("1e-15"),
    "ps": Decimal("1e-12"),
    "ns": Decimal("1e-9"),
    "us": Decimal("1e-6"),
    "ms": Decimal("1e-3"),
    "s": Decimal(1),
}
WIRES = {"wire", "reg", "logic", "bit"}  # the kinds of a signal that has wires
MAX_WIRES = 32  # of one handoff, and of one AUTO SIGNALS line
NO_VOLTAGE = "The voltage of a 1 is not known. Enter it."
WHOLE_WAVE = 16 * 1024 * 1024  # bytes that are looked at in one piece
LONGEST_WAVE = 256 * 1024 * 1024  # of a file: reading it takes about 20 seconds
PIECE = 1024 * 1024
PWM_VARIABLE = r"\$var\s+\w+\s+1\s+(\S+)\s+pwm_out\b"
ORDINARY = {b"$dumpvars", b"$dumpall", b"$dumpon", b"$end"}  # they change no value by themselves


class BridgeError(ValueError):
    pass


def core_voltage(descriptor: dict) -> float | None:
    """The voltage of a 1 in the digital part: from the target, else from the cell library, else
    from the process of the circuit. None when the project does not say it; nobody guesses then."""
    if target := wafer_space.target_of(descriptor):
        domain = wafer_space.DOMAINS.get(target.get("domain", "5v"))
        return domain.volts if domain else None
    if tinytapeout.target_of(descriptor):
        shuttle = tinytapeout.shuttle_of(descriptor)
        # The shuttle can run the cells of a kit at a lower voltage than the kit does.
        own = shuttle.extra_config.get("VDD_PIN_VOLTAGE")
        return own or pdks.library_volts(shuttle.pdk, shuttle.scl)
    asic = descriptor.get("asic") or {}
    if pdk := asic.get("pdk"):
        scl = asic.get("scl")
        other = next((one.volts for one in wafer_space.DOMAINS.values() if one.scl == scl), None)
        return pdks.library_volts(pdk, scl) or other
    node = pdks.node((descriptor.get("analog") or {}).get("pdk") or "")
    return node.core_volts if node else None


def pwm_voltage(descriptor: dict) -> float | None:
    """``core_voltage`` for the AUTO PWM block, which has no place for a voltage of its own. A
    project without any process keeps the 1.8 V that this block always had."""
    named = any((descriptor.get(part) or {}).get("pdk") for part in ("asic", "analog"))
    return core_voltage(descriptor) or (None if named or descriptor.get("target") else 1.8)


class SignalMapping(BaseModel):
    model_config = ConfigDict(extra="forbid")
    signal: str = Field(min_length=1, max_length=256)
    node: str = Field(pattern=r"^[A-Za-z][A-Za-z0-9_]{0,63}$")
    low: float = Field(default=0, ge=-100, le=100, allow_inf_nan=False)
    # None: the voltage of the project's digital part.
    high: float | None = Field(default=None, ge=-100, le=100, allow_inf_nan=False)
    transitionSeconds: float = Field(default=1e-12, gt=0, le=1, allow_inf_nan=False)


class SignalHandoffRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    descriptorPath: str
    sourceJob: str
    artifactPath: str
    mappings: list[SignalMapping] = Field(min_length=1, max_length=32)


@dataclass(frozen=True)
class Variable:
    """One $var line. ``wires`` are the numbers of a bundle in the order of its written value,
    the wire on the left first; None for a signal of one wire, and for a bundle of bundles."""

    full: str
    names: tuple[str, ...]  # all that it can be called by
    kind: str
    width: int
    symbol: str
    wires: tuple[int, ...] | None


def header_of(vcd: str) -> tuple[list[Variable], Decimal | None, int]:
    """The signals of a waveform, its time unit in seconds and where the values begin."""
    definitions_end = re.search(r"\$enddefinitions\s+\$end", vcd)
    if definitions_end is None:
        raise BridgeError("VCD enddefinitions is missing")
    header = re.sub(
        r"\$(comment|date|version)\b.*?\$end", "", vcd[: definitions_end.start()], flags=re.S
    )
    scopes, found = [], []
    scales = re.findall(r"\$timescale\s+(\d{1,9})\s*(fs|ps|ns|us|ms|s)\s+\$end", header)
    for kind, body in re.findall(r"\$(scope|upscope|var)\s*(.*?)\$end", header, re.S):
        words = body.split()
        if kind == "scope" and len(words) == 2:
            scopes.append(words[1])
        elif kind == "upscope":
            if not scopes:
                raise BridgeError("Malformed VCD scope hierarchy")
            scopes.pop()
        elif kind == "var" and len(words) >= 4 and words[1].isdigit():
            datatype, width, symbol, name = words[0], int(words[1]), words[2], words[3]
            written = "".join(words[4:])
            glued = re.fullmatch(r"(.+?)(\[-?\d+(?::-?\d+)?\])", name)
            if glued and not written:
                name, written = glued.groups()
            ends = [int(number) for number in re.findall(r"-?\d+", written)]
            wires = None
            if width > 1 and len(ends) in (0, 2):
                first, last = ends or (width - 1, 0)
                step = 1 if last > first else -1
                numbers = tuple(range(first, last + step, step))
                wires = numbers if len(numbers) == width else None
            path = ".".join([*scopes, name])
            own = f"[{ends[0]}]" if width == 1 and ends else ""  # one wire written for itself
            names = (path + own, name + own, *((path, name) if own else ()))
            found.append(Variable(path + own, names, datatype, width, symbol, wires))
    scale = None
    if len(scales) == 1:
        scale = Decimal(scales[0][0]) * TIME_UNITS[scales[0][1]]
        if scale <= 0:
            raise BridgeError("The waveform timescale must be positive")
    return found, scale, definitions_end.end()


def selected_wires(found: list[Variable], selected: str) -> tuple[Variable, tuple[int, ...]]:
    """The signal of this name and the wires that are meant: one of a bundle, or all of them."""
    one = re.fullmatch(r"(.+)\[(-?\d+)\]", selected)
    matches: dict[tuple, tuple[Variable, tuple[int, ...]]] = {}
    for item in found:
        whole = selected in item.names
        if not whole and not (one and item.width > 1 and one[1] in item.names):
            continue
        if item.kind not in WIRES:
            raise BridgeError(f"{selected} is a {item.kind}. Choose a signal with wires")
        if item.width > 1 and item.wires is None:
            raise BridgeError(f"{selected}: the wires of this signal have no plain numbers. "
                              "Choose another signal")
        wires = item.wires or ()
        if not whole:
            if int(one[2]) not in item.wires:
                low, high = min(item.wires), max(item.wires)
                raise BridgeError(f"{one[1]} has the wires {one[1]}[{low}] to {one[1]}[{high}]")
            wires = (int(one[2]),)
        # The same wires seen from two modules are one signal.
        matches.setdefault((item.symbol, item.wires, wires), (item, wires))
    if not matches:
        names = list(dict.fromkeys(name for item in found for name in item.names[:2]))
        wanted = one[1] if one else selected
        near = [name + (f"[{one[2]}]" if one and any(
                    name in item.names and int(one[2]) in (item.wires or ()) for item in found)
                    else "")
                for name in difflib.get_close_matches(wanted, names, 3, 0.7)]
        raise BridgeError(f"The run has no signal named {selected}."
                          + (f" Near: {', '.join(near)}." if near else ""))
    if len(matches) != 1:
        raise BridgeError("Ambiguous signal; use its complete hierarchical name: "
                          + " or ".join(sorted(item.full for item, _ in matches.values())[:3]))
    return next(iter(matches.values()))


def value_changes(body: str, item: Variable) -> tuple[list[tuple[int, str]], int]:
    """Each value of one signal with its tick, and the last tick of the recording."""
    body = re.sub(r"\$comment\b.*?\$end", "", body, flags=re.S)
    if "$dumpoff" in body:
        raise BridgeError("Dump-off intervals are not supported; export a continuous trace")
    tokens, tick = iter(body.split()), 0
    changes: list[tuple[int, str]] = []
    for token in tokens:
        if token.startswith("#"):
            if not re.fullmatch(r"#[0-9]{1,24}", token) or int(token[1:]) < tick:
                raise BridgeError("The waveform timestamps must be nonnegative and nondecreasing")
            tick = int(token[1:])
            continue
        if token in {"$dumpvars", "$dumpall", "$dumpon", "$end"}:
            continue
        if token.startswith("$"):
            raise BridgeError("Unsupported VCD directive in trace")
        if token[0].lower() in {"b", "r", "s"}:
            identifier = next(tokens, None)
            if identifier is None or (identifier == item.symbol
                                      and (item.wires is None or token[0].lower() != "b")):
                raise BridgeError("Selected signal uses unsupported vector/real/string values")
            value = token[1:]
        else:
            identifier, value = token[1:], token[0]
        if identifier != item.symbol:
            continue
        if not 1 <= len(value) <= item.width:
            raise BridgeError("The wave file has a value that does not fit its signal")
        # A shorter value is filled up on the left: with 0, or with its x or z.
        value = value.rjust(item.width, "0" if value[0] in "01" else value[0]).lower()
        if changes and changes[-1][0] == tick:
            changes[-1] = (tick, value)
        else:
            changes.append((tick, value))
    return changes, tick


def time_text(seconds: Decimal) -> str:
    unit = next((unit for unit in ("s", "ms", "us", "ns", "ps") if seconds >= TIME_UNITS[unit]),
                "fs")
    return f"{(seconds / TIME_UNITS[unit]).normalize():f} {unit}"


def wire_edges(changes: list[tuple[int, str]], place: int, scale: Decimal
               ) -> list[tuple[Decimal, int]]:
    """When one wire changes; ``place`` counts from the left of the written value."""
    edges: list[tuple[Decimal, int]] = []
    for tick, value in changes:
        if value[place] not in "01":
            raise BridgeError(f"the value is unknown ({value[place]}) at {time_text(scale * tick)}")
        if not edges or edges[-1][1] != int(value[place]):
            edges.append((scale * tick, int(value[place])))
        if len(edges) > 100000:
            raise BridgeError("Signal exceeds 100,000 edges; export a shorter trace")
    if not edges or edges[0][0] != 0:
        raise BridgeError("Selected signal must have a known value at time zero")
    return edges


def signal_traces(vcd: str, selected: str) -> tuple[list[tuple[str, list]], Decimal]:
    """The edges of a signal and the length of the recording. A bundle gives one entry for each
    wire, with the ending of its node (_0, _1, ...), the lowest number first."""
    found, scale, start = header_of(vcd)
    item, wires = selected_wires(found, selected)
    if scale is None:
        raise BridgeError("The wave file has no time unit")
    if len(wires) > MAX_WIRES:
        raise BridgeError(f"{selected} has {len(wires)} wires; at most {MAX_WIRES} can be used "
                          "at once. Choose single wires")
    changes, last = value_changes(vcd[start:], item)
    if item.wires is None:
        return [("", wire_edges(changes, 0, scale))], scale * last
    traces = []
    for number in sorted(wires):
        try:
            edges = wire_edges(changes, item.wires.index(number), scale)
        except BridgeError as error:
            raise BridgeError(f"{selected}[{number}]: {error}" if len(wires) > 1 else str(error)
                              ) from error
        ending = f"_{number}".replace("-", "m")
        traces.append((ending if len(wires) > 1 else "", edges))
    return traces, scale * last


def signal_trace(vcd: str, selected: str) -> tuple[list[tuple[Decimal, int]], Decimal]:
    """The edges of one wire: a signal by its exact name, or one wire of a bundle (code[3])."""
    traces, duration = signal_traces(vcd, selected)
    if len(traces) != 1:
        raise BridgeError(f"{selected} has {len(traces)} wires. Choose one, for example "
                          f"{selected}[{traces[0][0][1:].replace('m', '-')}]")
    return traces[0][1], duration


def signal_source(mapping: SignalMapping, edges: list[tuple[Decimal, int]]) -> list[str]:
    """The SPICE source of one signal, named after its node so that two blocks never collide."""
    if mapping.high is None:
        raise BridgeError(NO_VOLTAGE)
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


def signal_sources(mappings: list[SignalMapping], vcd: str
                   ) -> tuple[list[str], list[int], list[str], Decimal]:
    """The SPICE sources of these signals, the edges of each source, their nodes, and the length
    of the recording. A bundle drives one node for each wire: TRIM_0, TRIM_1, ..."""
    lines, counts, nodes, duration = [], [], {}, Decimal(0)
    for mapping in mappings:
        try:
            traces, duration = signal_traces(vcd, mapping.signal)
            for ending, edges in traces:
                node = mapping.node + ending
                if node.lower() in nodes:
                    raise BridgeError(f"The node {nodes[node.lower()]} would be driven twice")
                nodes[node.lower()] = node
                if len(nodes) > MAX_WIRES:
                    raise BridgeError(f"At most {MAX_WIRES} wires can be used at once")
                lines.extend(signal_source(mapping.model_copy(update={"node": node}), edges))
                counts.append(len(edges))
        except BridgeError as error:
            text = str(error)
            raise BridgeError(text if text.startswith(mapping.signal) or text == NO_VOLTAGE
                              else f"{mapping.signal}: {text}") from error
    return lines, counts, list(nodes.values()), duration


def signal_edges(vcd: str, selected: str) -> list[tuple[Decimal, int]]:
    return signal_trace(vcd, selected)[0]


def only_these(stream, mappings: list[SignalMapping], digest, pwm: bool = False) -> str:
    """A long wave without the values of all other signals, so that ``signal_sources``, and with
    ``pwm`` also ``pwm_edges``, say the same about it as about the whole one. It is read in pieces,
    and ``digest`` gets all of it."""
    head = b""
    while not re.search(rb"\$enddefinitions\s+\$end\s", head):
        piece = stream.read(max(PIECE, len(head)))  # twice as much each time
        digest.update(piece)
        head += piece
        if not piece or len(head) > WHOLE_WAVE:
            break
    found = re.search(rb"\$enddefinitions\s+\$end", head)
    if not found:
        return ""  # signal_sources says it
    text = head[:found.end()].decode("utf-8")
    symbols = {name.encode() for name in re.findall(PWM_VARIABLE, text)} if pwm else set()
    try:
        variables = header_of(text)[0]
    except BridgeError:
        variables = []  # this, too
    for one in mappings:
        with contextlib.suppress(BridgeError):  # and this, when it comes to this signal
            symbols.add(selected_wires(variables, one.signal)[0].symbol.encode())
    kept, size, tick, mark, told = [text], len(text), 0, b"", b""
    value, comment, rest = None, False, head[found.end():]

    def keep(*words: bytes) -> None:
        nonlocal size, told
        line = b" ".join(words).decode("utf-8")
        if told != mark:  # on a line of its own, as pwm_edges reads it
            line = f"{mark.decode()}\n{line}"
        told, size = mark, size + len(line) + 1
        if size > WHOLE_WAVE:
            raise BridgeError("These signals change too often in this long wave file. Record a "
                              "shorter time")
        kept.append(line)

    while True:
        piece = stream.read(PIECE)
        digest.update(piece)
        # The last word may go on in the next piece.
        words = (rest + piece).split()
        rest = words.pop() if piece and words and not (rest + piece)[-1:].isspace() else b""
        for word in words:
            if comment:
                comment = not word.endswith(b"$end")
            elif value is not None:
                if word in symbols:
                    keep(value, word)
                value = None
            elif word[1:] in symbols and word[:1] not in b"#$bBrRsS":
                keep(word)
            elif word[:1] == b"#":
                if not re.fullmatch(rb"#[0-9]{1,24}", word) or int(word[1:]) < tick:
                    keep(word)  # it is refused there
                else:
                    tick, mark = int(word[1:]), word
            elif word[:1] in b"bBrRsS":
                value = word
            elif word == b"$comment":
                comment = True
            elif word[:1] == b"$" and word not in ORDINARY:
                keep(word)
        if not piece:
            break
    keep(*([value] if value is not None else []))
    return "\n".join(kept)


def wave_text(vcd: Path, mappings: list[SignalMapping], digest, pwm: bool = False) -> str:
    """The wave file, or what these signals need of a long one. ``digest`` gets all of it."""
    size = vcd.stat().st_size
    if size > LONGEST_WAVE:
        raise BridgeError(f"This wave file has {size / 1024 ** 2:.1f} MB. Up to "
                          f"{LONGEST_WAVE // 1024 ** 2} MB can be used. Record a shorter time")
    with vcd.open("rb") as stream:
        if size > WHOLE_WAVE:
            return only_these(stream, mappings, digest, pwm)
        raw = stream.read(WHOLE_WAVE)
        digest.update(raw)
        return raw.decode("utf-8")


def export_signal_handoff(projects, project, request, vcd: Path) -> dict:
    """Create an include and manifest; never silently rewrite a user's SPICE deck."""
    digest = hashlib.sha256()
    text = wave_text(vcd, request.mappings, digest)
    volts = core_voltage(project.descriptor)
    mappings = [mapping if mapping.high is not None else mapping.model_copy(update={"high": volts})
                for mapping in request.mappings]
    sources, counts, nodes, duration = signal_sources(mappings, text)
    lines = ["* NanoMuck recorded digital-to-analog handoff; not live co-simulation", *sources]
    relative = f".wafersmith/handoffs/{uuid4().hex}"
    folder = projects._inside_root(project.root, relative)  # noqa: SLF001
    folder.mkdir(parents=True)
    manifest = {
        "schemaVersion": 1,
        "mode": "recorded-digital-to-analog",
        "sourceJob": request.sourceJob,
        "artifactPath": request.artifactPath,
        "vcdSha256": digest.hexdigest(),
        "inputFingerprint": projects.input_fingerprint(project),
        "provenanceScope": (
            "Hash of waveform bytes at export; not a stored simulation-time artifact hash"
        ),
        "mappings": [mapping.model_dump() for mapping in mappings],
        "nodes": nodes,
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


def signal_names(vcd: str) -> list[dict]:
    """The signals that can be used, each once: the same wires seen from two modules are one."""
    names: dict[str, dict] = {}
    for item in header_of(vcd)[0]:
        if item.kind in WIRES:
            names.setdefault(item.symbol, {"name": item.full, "width": item.width})
    return list(names.values())


def signal_defaults(projects, project, jobs: list, job: str | None = None,
                    artifact: str | None = None, limit: int = 2000) -> dict:
    """What the window needs for a handoff: the voltage of a 1, a recorded run (the one that is
    asked for, else the newest that passed) and the names of its signals. ``jobs``: newest first."""
    answer: dict = {"highVolts": core_voltage(project.descriptor), "run": None, "signals": [],
                    "more": 0}
    for one in jobs:
        if one.projectRoot != project.root or one.kind != "simulation" or one.status != "succeeded":
            continue
        wave = next((file for file in one.artifacts if file.path.lower().endswith(".vcd")
                     and artifact in (None, file.path)), None)
        if wave is None or job not in (None, one.id):
            continue
        said = None if job else verdict(one.model_dump(mode="json"), Path(project.root),
                                        bench_files(project.descriptor))
        if said and said.state == "failed":  # the test printed FAIL: only when it is asked for
            continue
        answer["run"] = {"job": one.id, "artifactPath": wave.path, "name": wave.name}
        try:
            with projects._inside_root(project.root, wave.path).open("rb") as stream:  # noqa: SLF001
                names = signal_names(stream.read(4 * 1024 * 1024).decode("utf-8", "replace"))
        except (OSError, BridgeError):
            break  # the export says what is wrong with the file
        answer |= {"signals": names[:limit], "more": max(0, len(names) - limit)}
        break
    return answer


def pwm_edges(vcd: str) -> list[tuple[Decimal, int]]:
    scale = re.search(r"\$timescale\s+(\d+)\s*(fs|ps|ns|us|ms|s)\s+\$end", vcd)
    symbols = re.findall(PWM_VARIABLE, vcd)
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


def pwm_source(edges: list[tuple[Decimal, int]], volts: Decimal = Decimal("1.8")) -> str:
    points = [(Decimal(0), volts * edges[0][1])]
    previous = edges[0][1]
    for time, value in edges[1:]:
        if value == previous:
            continue
        just_before = time - Decimal("1e-12")
        if just_before > points[-1][0]:
            points.append((just_before, volts * previous))
        points.append((time, volts * value))
        previous = value
    lines = ["VPWM PWM 0 PWL("]
    lines.extend(f"+ {time} {voltage}" for time, voltage in points)
    lines.append("+ )")
    return "\n".join(lines)


def signal_mappings(words: str) -> list[SignalMapping]:
    """The pairs of a SIGNALS marker line: ``b1_n=B1N b0_n=B0N low=0 high=1.8 edge=1n``.

    Left is the signal in the digital waveform (its full name works too), right the SPICE node.
    A bundle drives one node for each wire: ``code=TRIM`` gives TRIM_0, TRIM_1, ...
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


def bridged(deck: str, vcd: str, volts: float | None = 1.8, model: str = "") -> tuple[str, int]:
    """The deck with its one marked block written new, and the number of edges in it. ``volts`` is
    for the PWM block; the SIGNALS line says its own. ``model``: for the test circuit of the layout,
    the file whose block was right."""
    marker = re.compile(
        r"^(\* BEGIN AUTO (PWM|SIGNALS)\b([^\n]*)\n).*?^(\* END AUTO \2)\b", re.M | re.S
    )
    begins = re.findall(r"(?m)^\* BEGIN AUTO (PWM|SIGNALS)\b", deck)
    if len(begins) != 1 or not (block := marker.search(deck)):
        needs = (f"The {'test circuit of the layout' if model else 'analog netlist'} needs one "
                 "marked AUTO PWM or AUTO SIGNALS block")
        if len(begins) > 1:
            raise BridgeError(f"{needs}, and this file has {len(begins)}. Keep one, from its line "
                              "* BEGIN AUTO to its line * END AUTO, and take the rest out.")
        if begins:
            raise BridgeError(f"{needs}. The line * END AUTO {begins[0]} is missing here: write it "
                              "below the block, at the start of a line.")
        if model:
            raise BridgeError(f"{needs}, as {model} has it. Copy the lines from * BEGIN AUTO to "
                              "* END AUTO from there.")
        raise BridgeError(
            f'{needs}. Without one, take the command "Use a digital signal in an analog circuit…": '
            "it makes a source from any recorded signal, and your netlist gets one line.")
    if block[2] == "PWM":
        if volts is None:
            raise BridgeError(
                "The voltage of a 1 is not known: this process has more than one. Name it in an "
                "AUTO SIGNALS block instead, such as pwm_out=PWM low=0 high=3.3 edge=1n")
        edges = pwm_edges(vcd)
        source, count = pwm_source(edges, Decimal(str(volts))), len(edges)
    else:
        lines, counts, _, _ = signal_sources(signal_mappings(block[3]), vcd)
        source, count = "\n".join(lines), sum(counts)
    return deck[: block.end(1)] + source + "\n" + deck[block.start(4) :], count


def bridge_pwm(projects: ProjectService, root: str, netlists: str | list[str], vcd: Path,
               volts: float | None = 1.8) -> int:
    """Write the recorded waveform into each deck. If one deck is refused, none is changed."""
    decks, updated, count = {}, {}, 0
    for netlist in [netlists] if isinstance(netlists, str) else netlists:
        target = projects._inside_root(root, netlist)  # noqa: SLF001
        if not target.is_file():
            raise BridgeError(f"{netlist} is missing")
        decks[netlist] = target, target.read_text(encoding="utf-8")
    blocks = [block for _, text in decks.values() for block in re.findall(
        r"(?m)^\* BEGIN AUTO (PWM|SIGNALS)\b([^\n]*)", text)]
    asked: list[SignalMapping] = []
    for kind, words in blocks:
        with contextlib.suppress(BridgeError):  # ``bridged`` says it, with the name of the deck
            asked += signal_mappings(words) if kind == "SIGNALS" else []
    trace = wave_text(vcd, asked, hashlib.sha256(), any(kind == "PWM" for kind, _ in blocks))
    first = next(iter(decks), "")  # the circuit of Run SPICE; another one is that of the layout
    for netlist, (target, text) in decks.items():
        try:
            updated[target], count = bridged(
                text, trace, volts, "" if netlist == first else first)
        except BridgeError as error:
            raise BridgeError(f"{netlist}: {error}") from error
    for target, text in updated.items():
        # An unchanged deck keeps its bytes, so its earlier result stays up to date.
        if text != target.read_text(encoding="utf-8"):
            projects._atomic_write(target, text)  # noqa: SLF001
    return count
