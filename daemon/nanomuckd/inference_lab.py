"""The quantised inference lab: descriptor validation, parameter values, apply and summary.

``ai/inference-lab.json`` (schema: ``schemas/inference-lab.schema.json``, contract:
``docs/INFERENCE_LAB.md``) lists the lab's integer parameters with ranges, cross-parameter rules,
stages (design top and testbench), presets, scripts and the reference report. This module

* loads and validates it (JSON Schema first, then checks the schema cannot express: defaults in
  range, files that exist, modules that are defined, rules that parse and hold at the defaults),
* resolves the values in effect from the project's ``design.defines``,
* applies a stage and its values to the project through ``ProjectService.save_settings`` (stale
  settings are refused), writing only ``design.defines``, ``design.top`` and ``simulation.top``,
* builds the results summary from recorded job records and their artifacts only, with freshness.

Nothing here runs a tool: simulations, scripts, synthesis and ASIC runs are jobs started elsewhere.
"""

from __future__ import annotations

import ast
import copy
import functools
import json
import math
import operator
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from fnmatch import fnmatch
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator

from nanomuckd.build_evidence import _corners, timed_slack
from nanomuckd.freshness import staleness
from nanomuckd.guide import chip_build
from nanomuckd.job_records import read_record, readable
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.resource_files import shipped_file
from nanomuckd.synth_stats import TARGETS, parse_librelane_stat

LAB_PATH = "ai/inference-lab.json"
MAX_LAB_BYTES = 256_000
MAX_RESULT_BYTES = 1_000_000
MAX_SOURCE_CHARS = 4_000_000
MAX_HASH_BYTES = 64 * 1024 * 1024
MAX_HASH_TOTAL_BYTES = 256 * 1024 * 1024  # all the files one call of generated_files may hash
MAX_RULE_NODES = 80
HDL_INPUT_SUFFIXES = {".svh", ".vh", ".sv", ".v", ".mem", ".hex"}
JOB_ID = re.compile(r"[A-Za-z0-9_-]+")
DEFINE_INT = re.compile(r"-?[0-9]+")

Issue = dict[str, str]


def issue(path: str, message: str) -> Issue:
    return {"path": path, "message": message}


def describe(issues: list[Issue]) -> str:
    return "; ".join(f"{item['path']}: {item['message']}" if item["path"] else item["message"]
                     for item in issues[:8]) + ("; ..." if len(issues) > 8 else "")


@functools.lru_cache(maxsize=1)
def schema() -> dict:
    name = "inference-lab.schema.json"
    return json.loads(shipped_file(name, f"schemas/{name}").read_text("utf-8"))


# ----------------------------------------------------------------------------- rules

_BINARY = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul,
           ast.FloorDiv: operator.floordiv, ast.Mod: operator.mod,
           ast.LShift: operator.lshift, ast.RShift: operator.rshift}
_COMPARE = {ast.Eq: operator.eq, ast.NotEq: operator.ne, ast.Lt: operator.lt,
            ast.LtE: operator.le, ast.Gt: operator.gt, ast.GtE: operator.ge}
_STRUCTURE = (ast.Expression, ast.BoolOp, ast.UnaryOp, ast.BinOp, ast.Compare, ast.Name,
              ast.Constant, ast.Load, ast.And, ast.Or, ast.Not, ast.USub, ast.UAdd)


@dataclass(frozen=True)
class Rule:
    id: str
    message: str
    expr: str
    tree: ast.Expression
    names: frozenset[str]


def compile_rule(item: dict, known: set[str]) -> Rule:
    """Parse a rule's expression into a checked syntax tree; ValueError names the problem.

    Only integers, booleans, parameter ids, ``+ - * // % << >>``, unary minus, comparisons,
    ``and``/``or``/``not`` and parentheses are accepted; nothing is ever passed to ``eval``."""
    try:
        tree = ast.parse(item["expr"].strip(), mode="eval")
    except (SyntaxError, ValueError, RecursionError, MemoryError) as error:
        raise ValueError(f"expression is not valid: {error}") from error
    names: set[str] = set()
    nodes = list(ast.walk(tree))
    if len(nodes) > MAX_RULE_NODES:
        raise ValueError("expression is too long")
    for node in nodes:
        if isinstance(node, ast.Name):
            if node.id not in known:
                raise ValueError(f"{node.id} is not a parameter of this lab")
            names.add(node.id)
        elif isinstance(node, ast.Constant):
            if not isinstance(node.value, int):  # bool is an int; floats and strings are not
                raise ValueError("only integer constants are allowed")
        elif type(node) in _BINARY or type(node) in _COMPARE:
            continue
        elif not isinstance(node, _STRUCTURE):
            raise ValueError(f"{type(node).__name__} is not allowed in a rule")
    return Rule(item["id"], item["message"], item["expr"], tree, frozenset(names))


def _evaluate(node: ast.AST, values: dict[str, int]):
    if isinstance(node, ast.Expression):
        return _evaluate(node.body, values)
    if isinstance(node, ast.Constant):
        return node.value
    if isinstance(node, ast.Name):
        return values[node.id]
    if isinstance(node, ast.UnaryOp):
        operand = _evaluate(node.operand, values)
        if isinstance(node.op, ast.Not):
            return not operand
        return -operand if isinstance(node.op, ast.USub) else +operand
    if isinstance(node, ast.BinOp):
        left, right = _evaluate(node.left, values), _evaluate(node.right, values)
        if isinstance(node.op, ast.LShift | ast.RShift) and not 0 <= right <= 64:
            raise ValueError("shift distance must be between 0 and 64")
        return _BINARY[type(node.op)](left, right)
    if isinstance(node, ast.BoolOp):
        results = (_evaluate(value, values) for value in node.values)
        return all(results) if isinstance(node.op, ast.And) else any(results)
    if isinstance(node, ast.Compare):
        left = _evaluate(node.left, values)
        for op, comparator in zip(node.ops, node.comparators, strict=True):
            right = _evaluate(comparator, values)
            if not _COMPARE[type(op)](left, right):
                return False
            left = right
        return True
    raise ValueError(f"{type(node).__name__} is not allowed in a rule")


def rule_holds(rule: Rule, values: dict[str, int]) -> tuple[bool, str | None]:
    """Whether the rule holds for these values, and why not when it cannot be evaluated."""
    try:
        return bool(_evaluate(rule.tree, values)), None
    except (ArithmeticError, ValueError) as error:
        return False, f"cannot be evaluated ({error})"


# ----------------------------------------------------------------------------- the lab

class Lab:
    """A schema-valid descriptor with its rules compiled."""

    def __init__(self, data: dict) -> None:
        self.data = data
        self.parameters: dict[str, dict] = {}
        self.stages: dict[str, dict] = {}
        self.problems: list[Issue] = []
        for index, item in enumerate(data["parameters"]):
            if item["id"] in self.parameters:
                self.problems.append(issue(f"parameters.{index}.id", f"duplicate {item['id']}"))
            self.parameters.setdefault(item["id"], item)
        for index, item in enumerate(data["stages"]):
            if item["id"] in self.stages:
                self.problems.append(issue(f"stages.{index}.id", f"duplicate {item['id']}"))
            self.stages.setdefault(item["id"], item)
        self.rules: list[Rule] = []
        seen: set[str] = set()
        for index, item in enumerate(data.get("rules", [])):
            if item["id"] in seen:
                self.problems.append(issue(f"rules.{index}.id", f"duplicate {item['id']}"))
            seen.add(item["id"])
            try:
                self.rules.append(compile_rule(item, set(self.parameters)))
            except ValueError as error:
                self.problems.append(issue(f"rules.{index}.expr", str(error)))

    def stage_parameters(self, stage_id: str | None) -> list[str]:
        """Parameter ids in effect for a stage, in descriptor order (all when no stage)."""
        listed = self.stages[stage_id].get("parameters") if stage_id else None
        return [name for name in self.parameters if listed is None or name in listed]

    def default(self, name: str, stage_id: str | None) -> int:
        stage = self.stages.get(stage_id or "", {})
        return stage.get("defaults", {}).get(name, self.parameters[name]["default"])

    def defaults(self, stage_id: str | None) -> dict[str, int]:
        return {name: self.default(name, stage_id) for name in self.stage_parameters(stage_id)}

    def range_problem(self, name: str, value: Any) -> str | None:
        item = self.parameters[name]
        if type(value) is not int:
            return "must be an integer"
        if not item["min"] <= value <= item["max"]:
            return f"{value} is outside {item['min']}..{item['max']}"
        if "choices" in item and value not in item["choices"]:
            return f"{value} is not one of {', '.join(str(c) for c in item['choices'])}"
        return None

    def violations(self, stage_id: str | None, values: dict[str, int]) -> list[Issue]:
        """Rules (those naming only this stage's parameters) that do not hold for ``values``."""
        known = set(self.stage_parameters(stage_id))
        found = []
        for rule in self.rules:
            if rule.names <= known and rule.names <= set(values):
                holds, reason = rule_holds(rule, values)
                if not holds:
                    found.append(issue(f"rules.{rule.id}",
                                       f"{rule.message} ({rule.expr})" if reason is None
                                       else f"{rule.message}: rule {reason}"))
        return found

    def check_values(self, stage_id: str | None, values: dict[str, Any]) -> list[Issue]:
        """Range, choice and rule problems of a complete set of values for a stage."""
        problems: list[Issue] = []
        for name in self.stage_parameters(stage_id):
            if name not in values:
                problems.append(issue(name, "no value"))
            elif (problem := self.range_problem(name, values[name])) is not None:
                problems.append(issue(name, problem))
        if not problems:
            problems = self.violations(stage_id, values)
        return problems


@dataclass
class LabLoad:
    present: bool
    path: str = LAB_PATH
    sha256: str | None = None
    data: dict | None = None
    lab: Lab | None = None
    errors: list[Issue] = field(default_factory=list)
    warnings: list[Issue] = field(default_factory=list)


_COMMENT_START = re.compile(r"/\*|//")


def _strip_comments(text: str) -> str:
    """The text without ``/* */`` and ``//`` comments, in one pass over it.

    The regular expression this replaces (a lazy ``.*?`` between ``/*`` and ``*/``, DOTALL)
    rescanned to the end of the text for the closing marker of every opener that never closed,
    which is quadratic: a 64 KB file of ``/* a `` repeated took seconds of CPU on every read of
    the lab descriptor. An unterminated block comment is a comment to the end of the text, as in
    Verilog."""
    parts: list[str] = []
    position = 0
    while True:
        opener = _COMMENT_START.search(text, position)
        if opener is None:
            parts.append(text[position:])
            break
        parts.append(text[position:opener.start()])
        if opener[0] == "//":
            end = text.find("\n", opener.end())
            if end < 0:
                break
            position = end  # keep the newline
        else:
            end = text.find("*/", opener.end())
            if end < 0:
                break
            position = end + 2
    return "".join(parts)


def _defines_module(text: str, name: str) -> bool:
    return re.search(rf"\bmodule\s+(?:automatic\s+|static\s+)?{re.escape(name)}\b",
                     _strip_comments(text)) is not None


def read_source_text(path: Path) -> str:
    """The start of a stage file, enough to find its module declarations: a file in the project is
    the project author's, and one the size of a disk must not be read whole on every request."""
    try:
        with path.open(encoding="utf-8", errors="replace") as handle:
            return handle.read(MAX_SOURCE_CHARS)
    except OSError:
        return ""


def _project_file(projects: ProjectService, project: ProjectInfo, relative: str) -> Path | None:
    try:
        path = projects._inside_root(project.root, relative)  # noqa: SLF001
    except (ProjectError, OSError):
        return None
    return path if path.is_file() else None


def validate_semantics(lab: Lab, project: ProjectInfo, projects: ProjectService
                       ) -> tuple[list[Issue], list[Issue]]:
    """Errors and warnings the schema cannot express."""
    errors = list(lab.problems)
    warnings: list[Issue] = []
    names = set(lab.parameters)
    for index, item in enumerate(lab.data["parameters"]):
        where = f"parameters.{index}"
        if item["min"] > item["max"]:
            errors.append(issue(f"{where}.max", f"max {item['max']} is below min {item['min']}"))
        elif not item["min"] <= item["default"] <= item["max"]:
            errors.append(issue(
                f"{where}.default",
                f"default {item['default']} is outside {item['min']}..{item['max']}"))
        choices = item.get("choices")
        if choices:
            bad = [c for c in choices if not item["min"] <= c <= item["max"]]
            if bad:
                errors.append(issue(f"{where}.choices", f"{bad} lie outside min..max"))
            if item["default"] not in choices:
                errors.append(issue(f"{where}.default", "default is not one of the choices"))
    stage_ids = set(lab.stages)
    for index, stage in enumerate(lab.data["stages"]):
        where = f"stages.{index}"
        listed = stage.get("parameters")
        for name in listed or []:
            if name not in names:
                errors.append(issue(f"{where}.parameters", f"unknown parameter {name}"))
        for name, value in stage.get("defaults", {}).items():
            if name not in names:
                errors.append(issue(f"{where}.defaults.{name}", "unknown parameter"))
            elif listed is not None and name not in listed:
                errors.append(issue(f"{where}.defaults.{name}", "not a parameter of this stage"))
            elif (problem := lab.range_problem(name, value)) is not None:
                errors.append(issue(f"{where}.defaults.{name}", problem))
        texts = {}
        for number, relative in enumerate(stage["files"]):
            path = _project_file(projects, project, relative)
            if path is None:
                errors.append(issue(f"{where}.files.{number}", f"file does not exist: {relative}"))
            else:
                texts[relative] = read_source_text(path)
        for key in ("top", "testbench"):
            if texts and not any(_defines_module(text, stage[key]) for text in texts.values()):
                errors.append(issue(f"{where}.{key}",
                                    f"module {stage[key]} is not defined in the stage's files"))
        if not any(item["path"].startswith(f"{where}.") for item in errors):
            errors.extend(
                issue(f"{where}.defaults", f"{item['path']}: {item['message']}")
                for item in lab.check_values(stage["id"], lab.defaults(stage["id"])))
        design = project.descriptor.get("design") or {}
        declared = {*design.get("sources", []), *design.get("testbenches", [])}
        for relative in stage["files"]:
            header = Path(relative).suffix in {".svh", ".vh"}  # headers are found by -I
            if relative not in declared and not (header and any(
                    relative.startswith(f"{folder.rstrip('/')}/")
                    for folder in design.get("includeDirs", []))):
                warnings.append(issue(
                    f"{where}.files", f"{relative} is not in design.sources, design.testbenches "
                    "or design.includeDirs: this stage will not compile or synthesise as it is"))
    if not project.descriptor.get("design") or not project.descriptor.get("simulation"):
        warnings.append(issue("", "the project has no design or simulation section: "
                                  "apply needs both"))
    for index, preset in enumerate(lab.data.get("presets", [])):
        where = f"presets.{index}"
        if preset["stage"] not in stage_ids:
            errors.append(issue(f"{where}.stage", f"unknown stage {preset['stage']}"))
            continue
        allowed = set(lab.stage_parameters(preset["stage"]))
        values = lab.defaults(preset["stage"])
        failed = False
        for name, value in preset["values"].items():
            if name not in allowed:
                errors.append(issue(f"{where}.values.{name}",
                                    f"not a parameter of stage {preset['stage']}"))
                failed = True
            elif (problem := lab.range_problem(name, value)) is not None:
                errors.append(issue(f"{where}.values.{name}", problem))
                failed = True
            else:
                values[name] = value
        if not failed:
            errors.extend(issue(f"{where}.values", item["message"])
                          for item in lab.check_values(preset["stage"], values))
    ids = [item["id"] for item in lab.data.get("presets", [])]
    errors.extend(issue(f"presets.{i}.id", f"duplicate {name}") for i, name in enumerate(ids)
                  if name in ids[:i])
    script_ids = []
    covered = {*(project.descriptor.get("design") or {}).get("sources", []),
               *(project.descriptor.get("design") or {}).get("dependencies", [])}
    folders = [folder.rstrip("/") + "/"
               for folder in (project.descriptor.get("design") or {}).get("includeDirs", [])]
    for index, script in enumerate(lab.data.get("scripts", [])):
        where = f"scripts.{index}"
        if script["id"] in script_ids:
            errors.append(issue(f"{where}.id", f"duplicate {script['id']}"))
        script_ids.append(script["id"])
        if _project_file(projects, project, script["path"]) is None:
            errors.append(issue(f"{where}.path", f"script does not exist: {script['path']}"))
        errors.extend(issue(f"{where}.stages", f"unknown stage {name}")
                      for name in script.get("stages", []) if name not in stage_ids)
        for output in script.get("outputs", []):
            if (Path(output).suffix in HDL_INPUT_SUFFIXES and output not in covered
                    and not any(output.startswith(folder) for folder in folders)):
                warnings.append(issue(
                    f"{where}.outputs", f"{output} is generated but not listed in "
                    "design.includeDirs or design.dependencies: changing it will not mark "
                    "earlier results stale"))
    return errors, warnings


def schema_errors(data: Any) -> list[Issue]:
    found = sorted(Draft202012Validator(schema()).iter_errors(data),
                   key=lambda error: [str(part) for part in error.absolute_path])
    return [issue(".".join(str(part) for part in error.absolute_path), error.message[:300])
            for error in found[:40]]


def load_lab(projects: ProjectService, project: ProjectInfo) -> LabLoad:
    """Read, validate and compile the project's lab descriptor; never raises on bad content."""
    path = _project_file(projects, project, LAB_PATH)
    if path is None:
        return LabLoad(present=False)
    try:
        size = path.stat().st_size
        # The size is known before anything is read: a descriptor of a gigabyte is refused, not
        # read into memory and hashed to find out that it is too big.
        raw = path.read_bytes() if size <= MAX_LAB_BYTES else b""
    except OSError as error:
        return LabLoad(True, errors=[issue("", f"cannot read {LAB_PATH}: {error}")])
    if size > MAX_LAB_BYTES:
        return LabLoad(True, errors=[issue(
            "", f"{LAB_PATH} is larger than {MAX_LAB_BYTES // 1000} KB")])
    load = LabLoad(True, sha256=projects.file_sha256(project.root, LAB_PATH))
    try:
        load.data = json.loads(raw.decode("utf-8"))
    except (ValueError, RecursionError) as error:
        load.errors.append(issue("", f"{LAB_PATH} is not valid JSON: {error}"))
        return load
    load.errors = schema_errors(load.data)
    if load.errors:
        return load
    lab = Lab(load.data)
    load.errors, load.warnings = validate_semantics(lab, project, projects)
    if not load.errors:
        load.lab = lab
    return load


def require_lab(projects: ProjectService, project: ProjectInfo) -> Lab:
    load = load_lab(projects, project)
    if not load.present:
        raise ProjectError(f"This project has no inference lab descriptor ({LAB_PATH})")
    if load.lab is None:
        raise ProjectError(f"{LAB_PATH} is not valid: {describe(load.errors)}")
    return load.lab


# ----------------------------------------------------------------------------- values

def stage_of(lab: Lab, descriptor: dict) -> str | None:
    """The stage the project is currently set to (its design top and simulation top)."""
    top = (descriptor.get("design") or {}).get("top")
    bench = (descriptor.get("simulation") or {}).get("top")
    stages = list(lab.data["stages"])
    exact = [item for item in stages if item["top"] == top and item["testbench"] == bench]
    match = exact or [item for item in stages if item["top"] == top]
    return match[0]["id"] if match else None


def current_values(lab: Lab, descriptor: dict, stage_id: str | None) -> list[dict]:
    """The value of each parameter in effect: the project's define, else the stage default."""
    defines = (descriptor.get("design") or {}).get("defines") or {}
    result = []
    for name in lab.stage_parameters(stage_id):
        fallback = lab.default(name, stage_id)
        source = ("stageDefault" if name in lab.stages.get(stage_id or "", {}).get("defaults", {})
                  else "default")
        raw = defines.get(name)
        if raw is None:
            result.append({"id": name, "value": fallback, "source": source, "valid": True,
                           "message": None})
            continue
        value = int(raw) if DEFINE_INT.fullmatch(str(raw)) else None
        problem = "not an integer" if value is None else lab.range_problem(name, value)
        result.append({"id": name, "value": value, "source": "project", "raw": str(raw),
                       "valid": problem is None, "message": problem})
    return result


def plan_values(lab: Lab, descriptor: dict, stage_id: str, overrides: dict[str, Any]
                ) -> tuple[dict[str, Any], list[Issue]]:
    """The complete values a stage would get: current values, overridden by the request."""
    problems: list[Issue] = []
    allowed = set(lab.stage_parameters(stage_id))
    values: dict[str, Any] = {
        item["id"]: item["value"] if item["valid"] else lab.default(item["id"], stage_id)
        for item in current_values(lab, descriptor, stage_id)}
    for name, value in (overrides or {}).items():
        if name not in lab.parameters:
            problems.append(issue(name, "unknown parameter"))
        elif name not in allowed:
            problems.append(issue(name, f"not a parameter of stage {stage_id}"))
        else:
            values[name] = value
    return values, problems


def check(lab: Lab, descriptor: dict, stage_id: str, overrides: dict[str, Any]
          ) -> tuple[dict[str, Any], list[Issue]]:
    """Values a request would produce and every problem with them (nothing is written)."""
    if stage_id not in lab.stages:
        return {}, [issue("stage", f"unknown stage {stage_id!r}")]
    values, problems = plan_values(lab, descriptor, stage_id, overrides)
    return values, problems or lab.check_values(stage_id, values)


def apply(projects: ProjectService, project: ProjectInfo, stage: str, values: dict[str, Any],
          *, expected: dict | None = None) -> ProjectInfo:
    """Set the project to a lab stage and values through ``ProjectService.save_settings``.

    Validates the values (ranges, choices, cross-parameter rules) first, then writes
    ``design.defines`` (every parameter of the stage; other defines are kept), ``design.top`` and
    ``simulation.top``. ``expected`` is the caller's copy of the project descriptor: when it no
    longer matches the file the change is refused like a stale settings dialog. Nothing is
    written when nothing changes."""
    lab = require_lab(projects, project)
    resolved, problems = check(lab, project.descriptor, stage, values)
    if problems:
        raise ProjectError(f"Cannot apply stage {stage}: {describe(problems)}")
    descriptor = copy.deepcopy(project.descriptor)
    if not descriptor.get("design") or not descriptor.get("simulation"):
        raise ProjectError("The project needs a design and a simulation section to apply a stage")
    chosen = lab.stages[stage]
    defines = {name: value for name, value in (descriptor["design"].get("defines") or {}).items()
               if name not in lab.parameters}
    defines.update({name: str(resolved[name]) for name in lab.stage_parameters(stage)})
    if descriptor["design"].get("top") != chosen["top"]:
        descriptor["design"].pop("parameters", None)   # they belong to the module before
    descriptor["design"]["top"] = chosen["top"]
    if defines or "defines" in descriptor["design"]:
        descriptor["design"]["defines"] = defines
    descriptor["simulation"]["top"] = chosen["testbench"]
    if descriptor == project.descriptor and (expected is None or expected == project.descriptor):
        return project
    return projects.save_settings(
        project.descriptorPath, expected if expected is not None else project.descriptor,
        descriptor)


def generated_files(lab: Lab, projects: ProjectService, project: ProjectInfo,
                    stage_id: str | None = None) -> list[dict]:
    """Existence, size and SHA-256 of the files the lab's scripts (and reference report) write."""
    wanted: dict[str, str | None] = {}
    for script in lab.data.get("scripts", []):
        if stage_id and script.get("stages") and stage_id not in script["stages"]:
            continue
        for output in script.get("outputs", []):
            wanted.setdefault(output, script["id"])
    report = (lab.data.get("reference") or {}).get("report")
    if report:
        wanted.setdefault(report, None)
    files = []
    budget = MAX_HASH_TOTAL_BYTES  # the descriptor names the files, so it must not set the work
    for relative, script in wanted.items():
        path = _project_file(projects, project, relative)
        size = path.stat().st_size if path else None
        hashed = path is not None and size is not None and size <= min(MAX_HASH_BYTES, budget)
        if hashed:
            budget -= size
        files.append({
            "path": relative, "script": script, "exists": path is not None, "bytes": size,
            "sha256": projects.file_sha256(project.root, relative) if hashed else None})
    return files


# ----------------------------------------------------------------------------- summary

def names_folder(recorded: Any, root: Path) -> bool:
    """Whether a saved ``projectRoot`` is this project's folder."""
    try:
        return isinstance(recorded, str) and Path(recorded) == root
    except ValueError:  # an embedded NUL or similar: not a path
        return False


def recorded_jobs(root: Path, prefix: str, kind: str, limit: int = 24,
                  wanted: Callable[[dict], bool] | None = None) -> list[dict]:
    """Saved job records of one manager (``<prefix>-*``) written for this project folder, newest
    first. Reads job.json only (without its logs, see job_records.py).

    A record must name this folder as its ``projectRoot``, as the pipeline record and the job
    manager require: a ``.wafersmith/runs`` tree that came with a copied or shared project
    describes runs that never happened here, and used to be shown as verified results.

    ``wanted`` leaves records out before they are counted, so that they never hide an older one."""
    runs = root / ".wafersmith" / "runs"
    try:
        directories = [item for item in runs.glob(f"{prefix}-*") if (item / "job.json").is_file()]
        directories.sort(key=lambda item: (item / "job.json").stat().st_mtime_ns, reverse=True)
    except OSError:
        return []
    records = []
    for directory in directories if wanted else directories[:limit]:
        if len(records) == limit:
            break
        record = read_record(directory / "job.json")
        if (record is not None and record.get("kind") == kind
                and record.get("id") == directory.name and JOB_ID.fullmatch(directory.name)
                and names_folder(record.get("projectRoot"), root) and readable(record)
                and (wanted is None or wanted(record))):
            records.append(record)
    return sorted(records, key=lambda item: str(item.get("createdAt") or ""), reverse=True)


def effective_status(record: dict, live_ids: set[str] | None) -> str:
    """The status of a saved record. One that says queued or running but is not a job of this
    running daemon belongs to a daemon that stopped (``job.json`` is only rewritten by its owner),
    so its outcome is unknown: ``interrupted``, never "still in progress" and never a result.
    ``live_ids`` None means the caller cannot tell which jobs are live: the record is taken as
    saved."""
    status = str(record.get("status") or "unknown")
    if (live_ids is not None and status in {"queued", "running"}
            and record.get("id") not in live_ids):
        return "interrupted"
    return status


def pick_latest(records: list[dict], live_ids: set[str] | None
                ) -> tuple[dict | None, str, str | None]:
    """The newest record that can prove anything, its status, and the id of a newer record that
    was interrupted (it says nothing about the project as it is, and must not hide an older
    finished run of the same files). When every record was interrupted the newest is returned
    with status ``interrupted``."""
    skipped: str | None = None
    for record in records:
        status = effective_status(record, live_ids)
        if status != "interrupted":
            return record, status, skipped
        skipped = skipped or str(record.get("id"))
    if records:
        return records[0], "interrupted", None
    return None, "none", None


def read_artifact_json(projects: ProjectService, root: Path, record: dict, name: str
                       ) -> dict | None:
    """A JSON object a job recorded as an artifact of that name, or None."""
    for artifact in record.get("artifacts") or []:
        if not isinstance(artifact, dict) or artifact.get("name") != name:
            continue
        relative = str(artifact.get("path") or "")
        if not relative.startswith(f".wafersmith/runs/{record.get('id')}/"):
            return None
        return read_json_file(projects, root, relative)
    return None


def read_json_file(projects: ProjectService, root: Path, relative: str) -> dict | None:
    try:
        path = projects._inside_root(str(root), relative)  # noqa: SLF001
        if not path.is_file() or path.stat().st_size > MAX_RESULT_BYTES:
            return None
        value = json.loads(path.read_text(encoding="utf-8"))
    except (ProjectError, OSError, ValueError, RecursionError):
        return None
    return value if isinstance(value, dict) else None


def params_match(recorded: Any, params: dict[str, int]) -> bool | None:
    """Whether the parameters a result recorded equal the current ones (None: not recorded)."""
    values = recorded.get("params") if isinstance(recorded, dict) else None
    if not isinstance(values, dict):
        return None
    shared = [name for name in params if name in values]
    if not shared:
        return None
    return all(values[name] == params[name] for name in shared)


def freshness(record: dict, descriptor: dict, files: dict[str, str]) -> dict:
    reason = staleness(record, descriptor, files)
    return {"stale": reason is not None, "staleReason": reason}


def librelane_stat_path(root: Path, job_id: str) -> Path | None:
    base = root / ".wafersmith" / "runs" / job_id / "design" / "runs"
    try:
        found = sorted(base.glob("*/*-yosys-synthesis/reports/stat.json"))
    except OSError:
        return None
    return found[-1] if found else None


def number(value: Any) -> float | None:
    """A finite number from a recorded metric (a boolean or a text is not one)."""
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return float(value) if math.isfinite(value) else None


SETUP_CORNER = "timing__setup__ws__corner:"


def setup_summary(projects: ProjectService, root: Path, record: dict, final: dict) -> dict:
    """What the build's setup check judged, and what the corners it does not judge say.

    LibreLane times every corner, but the build policy (resolved.json: SETUP_VIOLATION_CORNERS, by
    default ``*tt*``) judges only some of them. A build can therefore be accepted with a positive
    slack at the judged corners and a negative one at the others: both numbers are kept apart here
    and none is called "the" slack. ``final`` is the run's final/metrics.json."""
    evidence = record.get("buildEvidence")
    checks = evidence.get("checks") if isinstance(evidence, dict) else None
    check = next((item for item in checks or []
                  if isinstance(item, dict) and item.get("id") == "setup"), None)
    per_corner = {key[len(SETUP_CORNER):]: slack for key, value in final.items()
                  if key.startswith(SETUP_CORNER) and (slack := timed_slack(value)) is not None}
    resolved = read_artifact_json(projects, root, record, "resolved.json")
    patterns = (_corners(resolved, "SETUP_VIOLATION_CORNERS", ["*tt*"])
                if resolved is not None else None)
    judged = timed_slack(check.get("value")) if check else None
    worst_corner, worst = (min(per_corner.items(), key=lambda item: item[1]) if per_corner
                           else (None, timed_slack((record.get("metrics") or {}).get("wns"))))
    if patterns is not None:
        below = [name for name, value in per_corner.items() if value < 0
                 and not any(fnmatch(name, pattern) for pattern in patterns)]
    elif judged is not None and judged >= 0:
        below = [name for name, value in per_corner.items() if value < 0]  # none can be judged
    else:
        below = []
    return {"status": check.get("status") if check else None, "judgedSlackNs": judged,
            "judgedCorners": patterns, "worstSlackNs": worst, "worstCorner": worst_corner,
            "corners": len(per_corner) or None, "unjudgedBelowZero": len(below)}


def describe_setup(setup: dict | None) -> str:
    """The setup timing of an accepted build in words, with the corners each number is about."""
    if not setup:
        return ""
    judged, worst = setup.get("judgedSlackNs"), setup.get("worstSlackNs")
    where = f" ({', '.join(setup['judgedCorners'])})" if setup.get("judgedCorners") else ""
    corner = f" at {setup['worstCorner']}" if setup.get("worstCorner") else ""
    below = setup.get("unjudgedBelowZero") or 0
    if judged is not None and judged >= 0 and below and worst is not None:
        return (f"Setup slack is {judged:+.2f} ns at the corners the build policy judges{where}. "
                f"{below} other corner{'s' if below != 1 else ''} the policy does not judge "
                f"{'are' if below != 1 else 'is'} below zero (worst {worst:+.2f} ns{corner}): "
                "timing is not closed there.")
    if judged is not None and judged >= 0:
        rest = (f"; the worst of every corner timed is {worst:+.2f} ns{corner}"
                if worst is not None else "")
        return (f"Setup slack is {judged:+.2f} ns at the corners the build policy judges"
                f"{where}{rest}.")
    if judged is not None:
        return f"Setup slack is {judged:+.2f} ns at a corner the build policy judges{where}."
    if worst is not None:
        return (f"The worst setup slack of every corner timed is {worst:+.2f} ns{corner}; which "
                "corners the build policy judges was not recorded.")
    return ""


def describe_area(asic: dict) -> str:
    """The area numbers of a build, each named for what it is: the instance area includes the fill
    cells (it equals the core area), so it is not the area of the logic."""
    instance, core = asic.get("areaUm2"), asic.get("coreAreaUm2")
    cells = asic.get("standardCellAreaUm2")
    parts = []
    if instance is not None:
        equal = core is not None and abs(instance - core) <= max(1.0, 0.005 * core)
        parts.append(f"instance area {instance:,.0f} um^2 (every placed instance, fill cells "
                     f"included{'; it equals the core area' if equal else ''})")
    if cells is not None:
        parts.append(f"standard cells {cells:,.0f} um^2")
    elif instance is not None:
        parts.append("the standard-cell area was not recorded")
    return ("Area: " + "; ".join(parts) + ".") if parts else ""


def _plain(value: Any, limit: int = 60) -> str | None:
    """A number or short text from a testbench's own output, without control characters."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int | float):
        return str(value)
    if isinstance(value, str):
        return "".join(ch for ch in value if ch.isprintable())[:limit] or None
    return None


def first_mismatch_text(result: Any) -> str:
    """The sentence naming the first mismatch a bench reported ("" when it names none).

    The bench prints ``"first_mismatch":{"vector":V,"field":"acc[0]","expected":E,"actual":A}``
    (vector -1 means the final counters). The values are the testbench's own output: they are
    shortened and stripped of control characters before they are shown."""
    item = result.get("first_mismatch") if isinstance(result, dict) else None
    if not isinstance(item, dict):
        return ""
    vector = item.get("vector", item.get("index"))
    field_name = _plain(item.get("field")) or _plain(item.get("detail"))
    expected = _plain(item.get("expected"))
    actual = _plain(item.get("actual", item.get("got")))
    head = "First mismatch"
    if isinstance(vector, int) and not isinstance(vector, bool):
        head += " in the final counters" if vector == -1 else f" at vector {vector}"
    pieces = [field_name] if field_name else []
    if expected is not None or actual is not None:
        pieces.append(f"reference {expected or '?'}, RTL {actual or '?'}")
    return head + (": " + ", ".join(pieces) if pieces else "") + "."


def summary(projects: ProjectService, project: ProjectInfo, lab: Lab,
            live_ids: set[str] | None = None) -> dict:
    """What the lab has measured for the project as it is now, from recorded runs only.

    Every block says whether its run is stale (design files or settings changed since) and, for
    the simulation, whether it ran with the parameters now in effect.

    ``live_ids`` are the ids of the jobs the running daemon owns (the app's ``live_job_ids()``).
    A saved record that says queued or running and is not among them was left by a daemon that
    stopped: it is ``interrupted`` (outcome unknown), not "in progress", and it does not hide an
    older finished run. None means the caller cannot tell; records are then taken as saved."""
    root = Path(project.root)
    descriptor = project.descriptor
    stage_id = stage_of(lab, descriptor)
    params = {item["id"]: item["value"] for item in current_values(lab, descriptor, stage_id)
              if item["value"] is not None}
    files = projects.input_fingerprint(project)

    simulation: dict = {"jobId": None, "status": "none", "stale": False, "staleReason": None,
                        "paramsMatch": None, "result": None, "error": None,
                        "interruptedJobId": None}
    record, status, interrupted = pick_latest(recorded_jobs(root, "sim", "simulation"), live_ids)
    if record is not None:
        result = read_artifact_json(projects, root, record, "sb-result.json")
        simulation = {"jobId": record["id"], "status": status,
                      **freshness(record, descriptor, files),
                      "paramsMatch": params_match(result, params), "result": result,
                      "error": record.get("error"), "completedAt": record.get("completedAt"),
                      "interruptedJobId": interrupted}

    reference_path = (lab.data.get("reference") or {}).get("report")
    report = read_json_file(projects, root, reference_path) if reference_path else None
    reference = {"report": report, "reportPath": reference_path,
                 "paramsMatch": params_match(report, params),
                 "files": generated_files(lab, projects, project, stage_id)}

    resources: list[dict] = []
    synth = recorded_jobs(root, "synth", "digital_verification")
    for target in TARGETS:
        mine = [item for item in synth if (item.get("runOptions") or {}).get("target") == target]
        chosen = next((item for item in mine if item.get("status") == "succeeded"),
                      mine[0] if mine else None)
        if chosen is None:
            continue
        data = (read_artifact_json(projects, root, chosen, "synth-stat.json")
                if chosen.get("status") == "succeeded" else None)
        resources.append({
            "target": target, "jobId": chosen["id"], "status": effective_status(chosen, live_ids),
            **freshness(chosen, descriptor, files),
            "top": data.get("top") if data else None,
            "cells": data.get("cells") if data else None,
            "byType": data.get("byType", {}) if data else {},
            "summary": data.get("summary") if data else None,
            "areaUm2": data.get("areaUm2") if data else None,
            "provenance": data.get("provenance") if data else None,
            "error": chosen.get("error")})

    asic = None
    # A timing check before the layout, one block and a trial of an experiment are no build of it.
    record, status, interrupted = pick_latest(
        recorded_jobs(root, "asic", "asic_flow", wanted=chip_build), live_ids)
    if record is not None:
        metrics = record.get("metrics") or {}
        evidence = record.get("buildEvidence")
        final = read_artifact_json(projects, root, record, "metrics.json") or {}
        asic = {"jobId": record["id"], "status": status,
                "accepted": bool(evidence.get("accepted")) if isinstance(evidence, dict) else None,
                # How many check results back that verdict: "accepted" with none is a claim only.
                "checks": (len(evidence["checks"]) if isinstance(evidence, dict)
                           and isinstance(evidence.get("checks"), list) else 0),
                # Instance area: every placed instance, fill included (design__instance__area).
                # After fill insertion it equals the core area; it is not the area of the logic.
                "areaUm2": metrics.get("areaUm2"),
                "coreAreaUm2": number(final.get("design__core__area")),
                "standardCellAreaUm2": number(final.get("design__instance__area__stdcell")),
                # The worst setup slack over every corner the flow timed. Whether the build policy
                # judges those corners is in "setup" below.
                "wns": timed_slack(metrics.get("wns")),
                "cellCount": metrics.get("cellCount"),
                "setup": setup_summary(projects, root, record, final),
                **freshness(record, descriptor, files),
                "error": record.get("error"), "interruptedJobId": interrupted}
        stat_path = librelane_stat_path(root, record["id"])
        if stat_path is not None:
            try:
                stat = parse_librelane_stat(stat_path, job=record)
            except ValueError:
                stat = None
            if stat is not None:
                resources.append({
                    "target": (descriptor.get("asic") or {}).get("pdk") or "asic",
                    "jobId": record["id"], "status": status,
                    **freshness(record, descriptor, files), "top": stat["top"],
                    "cells": stat["cells"], "byType": stat["byType"], "summary": None,
                    "areaUm2": stat["areaUm2"], "provenance": stat["provenance"],
                    "error": None})

    return {
        "stage": stage_id,
        "params": params,
        "reference": reference,
        "simulation": simulation,
        "resources": resources,
        "asic": asic,
        "verified": verified_rows(simulation, resources, asic),
    }


def verified_rows(simulation: dict, resources: list[dict], asic: dict | None) -> list[dict]:
    """The honest status of every claim the lab can make, with the reason."""
    rows = []

    def row(target: str, status: str, detail: str) -> None:
        rows.append({"target": target, "status": status, "detail": detail})

    result = simulation.get("result")
    mismatch = first_mismatch_text(result)
    count = result.get("mismatches") if isinstance(result, dict) else None
    count_text = (f"{count} mismatch{'es' if count != 1 else ''} against the reference."
                  if isinstance(count, int) and not isinstance(count, bool) and count > 0 else "")
    later = (f" A later run ({simulation['interruptedJobId']}) was interrupted when the daemon "
             "stopped and proves nothing." if simulation.get("interruptedJobId") else "")
    if simulation["jobId"] is None:
        row("simulation", "not_performed", "No Verilator simulation has been run for this project.")
    elif simulation["status"] == "interrupted":
        row("simulation", "not_performed",
            "The latest simulation was interrupted: the daemon stopped before it finished, so "
            "its outcome is unknown.")
    elif simulation["status"] in {"queued", "running"}:
        row("simulation", "not_performed", "A simulation is still in progress.")
    elif simulation["status"] != "succeeded":
        error = str(simulation["error"]).rstrip(".") if simulation.get("error") else ""
        verb = {"failed": "failed", "cancelled": "was cancelled"}.get(
            simulation["status"], f"ended as {simulation['status']}")
        row("simulation", "not_performed",
            " ".join(part for part in (
                f"The latest simulation {verb}" + (f": {error}." if error else "."),
                count_text, mismatch) if part))
    elif simulation["stale"]:
        row("simulation", "not_performed",
            f"The latest passing simulation is stale ({simulation['staleReason']}); run it again.")
    elif simulation["paramsMatch"] is False:
        row("simulation", "not_performed",
            "The latest simulation ran with different parameters than the ones now in effect.")
    elif isinstance(result, dict) and "error" in result and "bench" not in result:
        row("simulation", "not_performed", f"The bench's SB_RESULT line is unusable: "
                                           f"{result['error']}")
    elif isinstance(result, dict) and result.get("mismatches") not in (0, None):
        row("simulation", "not_performed", " ".join(part for part in (
            count_text or f"{result['mismatches']} mismatches against the reference.",
            mismatch) if part))
    elif (isinstance(result, dict) and result.get("mismatches") == 0
          and type(result.get("vectors")) is int and result["vectors"] <= 0):
        # Zero mismatches out of zero comparisons proves nothing.
        row("simulation", "not_performed",
            "The bench compared 0 vectors, so its 0 mismatches verify nothing.")
    elif isinstance(result, dict) and result.get("mismatches") == 0:
        row("simulation", "verified",
            f"Verilator: {result.get('vectors', '?')} vectors, 0 mismatches against the Python "
            f"reference, for the recorded parameters (RTL simulation only).{later}")
    else:
        row("simulation", "verified",
            f"Verilator: the self-checking bench passed (it reports no SB_RESULT numbers).{later}")

    by_target = {item["target"]: item for item in resources}
    for target in TARGETS:
        entry = by_target.get(target)
        name = f"synthesis-{target}"
        if entry is None or entry.get("cells") is None:
            row(name, "not_performed", "No Yosys synthesis estimate has been run for this target.")
        elif entry["stale"]:
            row(name, "not_performed",
                f"The last estimate is stale ({entry['staleReason']}); run it again.")
        else:
            kind = (entry.get("summary") or {}).get("logicKind", "cells")
            row(name, "estimate",
                f"{entry['cells']} cells by Yosys technology mapping ({kind}); an estimate: no "
                "placement, routing or timing, no vendor tool.")

    synthesis = next((item for item in resources if item["target"] not in TARGETS), None)
    if asic is None:
        row("asic", "not_performed", "No LibreLane run has been recorded for this project.")
    elif asic["status"] == "interrupted":
        row("asic", "not_performed",
            "The latest LibreLane run was interrupted: the daemon stopped before it finished, "
            "so its outcome is unknown.")
    elif asic["status"] in {"queued", "running"}:
        row("asic", "not_performed", "A LibreLane run is still in progress.")
    elif asic["stale"]:
        row("asic", "not_performed",
            f"The latest LibreLane run is stale ({asic['staleReason']}); run it again.")
    elif asic["status"] == "succeeded" and asic["accepted"] and not asic.get("checks"):
        # "Accepted" with not one check result recorded is a claim, not evidence: never "verified".
        row("asic", "not_performed",
            "The build is marked accepted, but no check result is recorded with it, so nothing "
            "here shows what was checked.")
    elif asic["status"] == "succeeded" and asic["accepted"]:
        row("asic", "verified", " ".join(part for part in (
            "LibreLane finished and the build checks accepted it: build checks only, not a "
            "tapeout or signoff certification.",
            describe_setup(asic.get("setup")), describe_area(asic),
            f"A later run ({asic['interruptedJobId']}) was interrupted when the daemon stopped "
            "and proves nothing." if asic.get("interruptedJobId") else "") if part))
    elif synthesis is not None and not synthesis["stale"]:
        row("asic", "estimate",
            f"Only the synthesis step produced numbers ({synthesis['cells']} standard cells, "
            f"{synthesis['areaUm2']} um^2 before placement); the run is {asic['status']}.")
    else:
        row("asic", "not_performed",
            f"The latest LibreLane run {asic['status']}"
            + (f": {asic['error']}" if asic.get("error") else "."))

    row("fpga", "not_performed",
        "FPGA place and route, timing closure and board bring-up are not performed: there is no "
        "Vivado, Quartus or nextpnr integration. FPGA figures above are Yosys estimates.")
    row("silicon", "not_performed",
        "Not applicable: this lab produces no silicon and no shuttle submission.")
    return rows
