"""User-owned LibreLane variables, validated against the installed LibreLane.

The catalogue is produced by the runtime's own LibreLane (`librelane-catalogue.py`),
so names, types, units and defaults follow the installed version. NanoMuck keeps
ownership of the fields it generates (design identity, sources, PDK, clock, die,
tuning, SDC, pads) and rejects overrides of them with a pointer to the right setting.
"""

from __future__ import annotations

import asyncio
import json
import re
import shutil
import tempfile
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime import Runtime, RuntimeUnavailable
from nanomuckd.runtime.base import nix_offline_reads
from nanomuckd.tool_ready import why_not

# Variable → where the user owns it instead.
OWNED_ELSEWHERE = {
    "DESIGN_NAME": "design.top",
    "VERILOG_FILES": "design.sources",
    "VERILOG_INCLUDE_DIRS": "design.includeDirs",
    "SYNTH_DEFINES": "design.defines",
    "PDK": "asic.pdk",
    "STD_CELL_LIBRARY": "asic.scl",
    "CLOCK_PORT": "asic.clock.port",
    "CLOCK_PERIOD": "asic.clock.periodNs",
    "DIE_AREA": "asic.dieArea",
    "FP_SIZING": "asic.dieArea",
    "FP_CORE_UTIL": "asic.tuning.FP_CORE_UTIL",
    "PL_TARGET_DENSITY_PCT": "asic.tuning.PL_TARGET_DENSITY_PCT",
    "SYNTH_STRATEGY": "asic.tuning.SYNTH_STRATEGY",
    "PNR_SDC_FILE": "asic.sdc",
    "SIGNOFF_SDC_FILE": "asic.sdc",
    "PAD_SOUTH": "chip.pins (pad planner)",
    "PAD_EAST": "chip.pins (pad planner)",
    "PAD_NORTH": "chip.pins (pad planner)",
    "PAD_WEST": "chip.pins (pad planner)",
    "PAD_LEFS": "chip (pad planner)",
    "PAD_GDS": "chip (pad planner)",
    "PAD_LIBS": "chip (pad planner)",
    "PAD_VERILOG_MODELS": "chip (pad planner)",
    "PAD_SITE_NAME": "chip (pad planner)",
    "PAD_CORNER_SITE_NAME": "chip (pad planner)",
    "MACROS": "asic.macros",
    "PDN_MACRO_CONNECTIONS": "asic.macros",
}
_NO_LIMIT = ("without a buffer, 0 for no limit. With 0, a wire with a slow edge or too much load "
             "gets a buffer all the same.")
# LibreLane's own text is wrong for these. Checked with 3.0.14: it describes the switch of the
# repair after routing with the text of the one after placement, calls the inputs of one signal the
# load of the output ports, and says that a wire length of 0 puts in no buffers. The first sentence
# alone is shown under Key parameters.
OWN_WORDS: dict[str, dict[str, Any]] = {
    "RUN_POST_GRT_DESIGN_REPAIR": {"description": (
        "The repair for slow wires after routing: it puts in buffers and changes the size of gates "
        "where an edge is too slow or a wire has too much load. LibreLane calls it experimental: "
        "the build can take longer, and the step can hang. It is the step "
        "OpenROAD.RepairDesignPostGRT.")},
    "MAX_FANOUT_CONSTRAINT": {"units": None, "description": (
        "How many inputs one signal may drive. The tools put amplifiers into a signal with more "
        "inputs. In a project with a timing file of its own, the line set_max_fanout in that file "
        "counts and not this number.")},
    "DESIGN_REPAIR_MAX_WIRE_LENGTH": {"description": (
        "The longest wire that the repair after placement leaves " + _NO_LIMIT)},
    "GRT_DESIGN_REPAIR_MAX_WIRE_LENGTH": {"description": (
        "The longest wire that the repair for slow wires after routing leaves " + _NO_LIMIT)},
}
NAME_PATTERN = re.compile(r"^[A-Z][A-Z0-9_]*$")
CATALOGUE_SCRIPT = "librelane-catalogue.py"
CATALOGUE_OUTPUT = "librelane-catalogue.json"
FLOWS = ("Classic", "Chip")
# The two limits and the marker apply with the offline reads only (runtime/base.py).
TIME_LIMIT = 180.0     # seconds the read may take inside the runtime
CANCEL_MARGIN = 15.0   # then the service stops waiting itself
# Printed once the LibreLane environment is up: a failure before it is a missing environment.
READY_MARKER = "nanomuck:librelane-environment-ready"
NOT_INSTALLED = "LibreLane environment is not installed. Run setup (Setup and health)."


class OverrideError(ValueError):
    pass


# --------------------------------------------------------------------- type parsing
def _split_arguments(text: str) -> list[str]:
    parts, depth, current, quote = [], 0, "", None
    for char in text:
        if quote:
            current += char
            if char == quote:
                quote = None
            continue
        if char in "'\"":
            quote = char
        elif char == "[":
            depth += 1
        elif char == "]":
            depth -= 1
        elif char == "," and depth == 0:
            parts.append(current.strip())
            current = ""
            continue
        current += char
    if current.strip():
        parts.append(current.strip())
    return parts


def parse_type(text: str) -> tuple[str, list[Any]]:
    """Return (kind, arguments) for LibreLane's printed type strings."""
    text = text.strip()
    match = re.fullmatch(r"([A-Za-z_.]+)\[(.*)\]", text, flags=re.S)
    if not match:
        base = text.split(".")[-1]
        return {"NoneType": "none", "bool": "bool", "int": "int", "Decimal": "decimal",
                "float": "decimal", "str": "str", "Path": "path"}.get(base, "unsupported"), [base]
    head, inner = match[1].split(".")[-1].lower(), match[2]
    arguments = _split_arguments(inner)
    if head == "literal":
        return "literal", [argument.strip("'\"") for argument in arguments]
    if head in {"optional", "union", "list", "tuple", "dict"}:
        return head, arguments
    return "unsupported", [text]


def editable(type_text: str) -> bool:
    kind, arguments = parse_type(type_text)
    if kind == "unsupported":
        return False
    if kind in {"optional", "union", "list", "tuple"}:
        return all(editable(argument) for argument in arguments if argument != "...")
    if kind == "dict":
        return arguments[0] == "str" and editable(arguments[1])
    return True


def _coerce(value: Any, type_text: str, name: str, paths: list[str],
            projects: ProjectService, root: str) -> Any:
    kind, arguments = parse_type(type_text)
    if kind == "optional":
        if value is None:
            return None
        return _coerce(value, arguments[0], name, paths, projects, root)
    if kind == "union":
        errors = []
        for option in arguments:
            try:
                return _coerce(value, option, name, paths, projects, root)
            except OverrideError as error:
                errors.append(str(error))
        raise OverrideError(f"{name}: value matches none of {type_text}")
    if kind == "none":
        if value is not None:
            raise OverrideError(f"{name}: expected null")
        return None
    if kind == "bool":
        if not isinstance(value, bool):
            raise OverrideError(f"{name}: expected true or false")
        return value
    if kind == "int":
        if isinstance(value, bool) or not isinstance(value, int):
            if isinstance(value, float) and value.is_integer():
                return int(value)
            raise OverrideError(f"{name}: expected an integer")
        return value
    if kind == "decimal":
        if isinstance(value, bool):
            raise OverrideError(f"{name}: expected a number")
        try:
            number = Decimal(str(value))
        except InvalidOperation as error:
            raise OverrideError(f"{name}: expected a number") from error
        if not number.is_finite():
            raise OverrideError(f"{name}: expected a finite number")
        return int(number) if number == number.to_integral_value() else float(number)
    if kind == "str":
        if not isinstance(value, str):
            raise OverrideError(f"{name}: expected text")
        return value
    if kind == "literal":
        if value not in arguments:
            raise OverrideError(f"{name}: expected one of {', '.join(arguments)}")
        return value
    if kind == "path":
        if not isinstance(value, str):
            raise OverrideError(f"{name}: expected a project-relative path")
        try:
            target = projects._inside_root(root, value)  # noqa: SLF001
        except ProjectError as error:
            raise OverrideError(f"{name}: {error}") from error
        if not target.is_file():
            raise OverrideError(f"{name}: {value} is not a file in the project")
        relative = Path(value).as_posix()
        paths.append(relative)
        return f"dir::{relative}"
    if kind == "list":
        if not isinstance(value, list):
            raise OverrideError(f"{name}: expected a list")
        return [_coerce(item, arguments[0], name, paths, projects, root) for item in value]
    if kind == "tuple":
        if not isinstance(value, list):
            raise OverrideError(f"{name}: expected a list of {len(arguments)} values")
        if len(arguments) == 2 and arguments[1] == "...":
            return [_coerce(item, arguments[0], name, paths, projects, root) for item in value]
        if len(value) != len(arguments):
            raise OverrideError(f"{name}: expected exactly {len(arguments)} values")
        return [_coerce(item, option, name, paths, projects, root)
                for item, option in zip(value, arguments, strict=True)]
    if kind == "dict":
        if not isinstance(value, dict) or arguments[0] != "str":
            raise OverrideError(f"{name}: expected an object")
        return {str(key): _coerce(item, arguments[1], name, paths, projects, root)
                for key, item in value.items()}
    raise OverrideError(
        f"{name}: type {type_text} is not editable from NanoMuck; use a native config file"
    )


def resolve_overrides(overrides: dict[str, Any], catalogue: dict[str, Any] | None,
                      flow: str, projects: ProjectService, root: str
                      ) -> tuple[dict[str, Any], list[str]]:
    """Validate overrides and convert them to LibreLane config values.

    Returns (config entries, project-relative files they reference).
    Raises OverrideError on the first problem.
    """
    paths: list[str] = []
    variables = {}
    if catalogue is not None:
        flow_data = catalogue.get("flows", {}).get(flow)
        if flow_data is None:
            raise OverrideError(f"The installed LibreLane has no {flow} flow")
        variables = {item["name"]: item for item in flow_data["variables"]}
    result = {}
    for name, value in overrides.items():
        if not NAME_PATTERN.fullmatch(name):
            raise OverrideError(f"{name}: not a LibreLane variable name")
        if name in OWNED_ELSEWHERE:
            raise OverrideError(f"{name} is owned by {OWNED_ELSEWHERE[name]}; set it there")
        if catalogue is None:
            raise OverrideError(
                "The LibreLane variable catalogue is unavailable, so overrides cannot be "
                "validated. Check the runtime, then refresh the catalogue."
            )
        if name not in variables:
            raise OverrideError(f"{name} is not a variable of the installed LibreLane {flow} flow")
        type_text = variables[name]["type"]
        if not editable(type_text):
            raise OverrideError(
                f"{name}: type {type_text} is not editable from NanoMuck; "
                "use a native config file"
            )
        result[name] = _coerce(value, type_text, name, paths, projects, root)
    return result, paths


# --------------------------------------------------------------------- catalogue
def _script_source() -> Path:
    packaged = Path(__file__).resolve().parent / "resources" / "runtime" / CATALOGUE_SCRIPT
    if packaged.is_file():
        return packaged
    return Path(__file__).resolve().parents[2] / "runtime" / "linux" / CATALOGUE_SCRIPT


def _read_command(offline: bool) -> list[str]:
    """The runtime command that runs the helper from the folder it was copied into, in the
    LibreLane environment when there is one.

    Without the offline reads Nix runs as in 0.5.0-beta.1. With them it may not download or
    build, the read stops after ``TIME_LIMIT`` seconds and ``READY_MARKER`` says the environment
    came up."""
    find = (
        'set -e; S="$1"; O="$2"; shift 2; '
        'N=/nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh; '
        'SRC="${NANOMUCK_LIBRELANE_SOURCE:-/opt/siliconbench/sources/librelane}"; '
        'if [ -f "$N" ] && [ -d "$SRC" ]; then . "$N"; '
    )
    if offline:
        limit = f"exec timeout -k 5 {int(TIME_LIMIT)} "
        script = (
            find + limit + 'nix develop --offline --max-jobs 0 --no-write-lock-file '
            '--accept-flake-config --quiet "$SRC" --command '
            f"bash -c 'echo {READY_MARKER}; " """exec python3 "$@"' sb "$S" --output "$O" "$@"; """
            f"else echo {READY_MARKER}; " + limit + 'python3 "$S" --output "$O" "$@"; fi'
        )
    else:
        script = (
            find + 'exec nix develop --accept-flake-config --quiet "$SRC" --command python3 "$S" '
            '--output "$O" "$@"; else exec python3 "$S" --output "$O" "$@"; fi'
        )
    return ["bash", "-c", script, "librelane-catalogue", CATALOGUE_SCRIPT, CATALOGUE_OUTPUT, *FLOWS]


class LibreLaneCatalogue:
    """Caches the installed LibreLane's variables per reported version."""

    def __init__(self, runtime: Runtime, projects: ProjectService) -> None:
        self.runtime = runtime
        self.projects = projects
        self._cache: dict[str, dict[str, Any]] = {}
        self._lock = asyncio.Lock()
        self.last_error: str | None = None

    def cached(self) -> dict[str, Any] | None:
        return next(iter(self._cache.values()), None)

    async def get(self, project_root: str, *, refresh: bool = False) -> dict[str, Any] | None:
        """The catalogue, or None with the reason in ``last_error``.

        A read-only request: opening a project asks for it. Nothing in the project is run or
        written (``project_root`` only says which project asked). With the offline reads
        (NANOMUCK_NIX_OFFLINE_READS=1) nothing is downloaded or built either, and the read
        gives up after ``TIME_LIMIT``."""
        async with self._lock:
            try:
                answer = await self.runtime.tool_answer("librelane")
                if answer.state != "ready":
                    self.last_error = (NOT_INSTALLED if answer.state == "missing"
                                       else why_not(self.runtime, "librelane", answer))
                    return None
                version = answer.version
                if not refresh and version in self._cache:
                    return self._cache[version]
                catalogue = await self._load()
            except (RuntimeUnavailable, OSError) as error:
                # The runtime refused or went away: a reason to show, like every other failure here.
                self.last_error = f"Could not read the LibreLane catalogue: {error}"
                return None
            if catalogue is not None:
                catalogue["reportedVersion"] = version
                self._cache = {version: catalogue}
            return catalogue

    async def _load(self) -> dict[str, Any] | None:
        source = _script_source()
        if not source.is_file():
            self.last_error = "librelane-catalogue.py is missing from this installation."
            return None
        # A folder this service creates and removes, never the project: Python imports from the
        # folder of the script it runs, so anything a project ships there would run too.
        with tempfile.TemporaryDirectory(prefix="nanomuck-catalogue-",
                                         ignore_cleanup_errors=True) as scratch:
            return await self._read(source, Path(scratch))

    async def _read(self, source: Path, work: Path) -> dict[str, Any] | None:
        shutil.copyfile(source, work / CATALOGUE_SCRIPT)
        output = work / CATALOGUE_OUTPUT
        lines: list[str] = []

        async def collect(line: str) -> None:
            if len(lines) < 200:
                lines.append(line)

        offline = nix_offline_reads()
        cancel = asyncio.Event()
        # With the offline reads the service also stops waiting, after the runtime's own limit.
        deadline = (asyncio.get_running_loop().call_later(TIME_LIMIT + CANCEL_MARGIN, cancel.set)
                    if offline else None)
        try:
            result = await self.runtime.run(_read_command(offline), work, collect, cancel)
        finally:
            if deadline:
                deadline.cancel()
        if cancel.is_set() or (offline and result.returncode == 124):
            self.last_error = ("Could not read the LibreLane catalogue: it did not finish within "
                               f"{TIME_LIMIT:.0f} s. Check Setup and health, then refresh.")
            return None
        if result.returncode != 0 or not output.is_file():
            said = [line for line in lines if line != READY_MARKER]
            detail = " ".join(said[-5:]) or f"exit code {result.returncode}"
            self.last_error = (
                f"{NOT_INSTALLED} The runtime said: {detail}"
                if offline and READY_MARKER not in lines
                and 0 < result.returncode < 256      # else wsl.exe itself failed
                else f"Could not read the LibreLane catalogue: {detail}")
            return None
        try:
            catalogue = json.loads(output.read_text(encoding="utf-8"))
        except ValueError as error:
            self.last_error = f"LibreLane catalogue was not valid JSON: {error}"
            return None
        for flow in catalogue.get("flows", {}).values():
            for variable in flow["variables"]:
                variable["editable"] = editable(variable["type"])
                variable["ownedBy"] = OWNED_ELSEWHERE.get(variable["name"])
                variable |= OWN_WORDS.get(variable["name"], {})
        self.last_error = None
        return catalogue
