"""The calculator registry of the micro- and nanotechnology (MNT) workbench.

Every calculator states its formula, the limits inside which the formula holds and the sources it
comes from. Every number it returns carries a label: ``formula``, or ``simulated`` when a numerical
solver computed it. The other two labels, measured and confirmed, come from data and from the lab.
A missing input stops the calculation and is named; no input is ever filled in with a typical value.

A calculator is registered once (``register``) and is then available to the generic HTTP route
``POST /api/v1/mnt/calculators/{id}`` and to the generic calculator screen, which draws its form
from ``catalogue()``. Inputs are numbers (``kind="number"``), a choice from a fixed list
(``kind="choice"``) or a table of numbers (``kind="table"``, rows of the named columns, for
measured data).

The module has no third-party dependencies, so it works in the packaged service.
"""

from __future__ import annotations

import math
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

from nanomuckd.mnt import table_text
from nanomuckd.number_text import NumberText, plain_number

LABELS = ("formula", "simulated", "measured", "confirmed")
MAX_TABLE_ROWS = 100_000


class CalculatorError(ValueError):
    """An input the calculator cannot use; the message says which and why."""


class MissingInputs(CalculatorError):
    """Inputs without a value. ``missing`` lists their keys, ``labels`` their plain names."""

    def __init__(self, calculator: str, missing: list[str], labels: list[str]) -> None:
        self.calculator = calculator
        self.missing = missing
        self.labels = labels
        super().__init__(
            f"{calculator}: these inputs have no value: {', '.join(labels)}. Nothing is filled in "
            "for you; enter a value with its source or measure it."
        )


@dataclass(frozen=True)
class Input:
    key: str
    label: str
    unit: str = ""
    kind: str = "number"  # number | choice | table
    minimum: float | None = None
    maximum: float | None = None
    exclusive_minimum: bool = False
    choices: tuple[str, ...] = ()
    columns: tuple[str, ...] = ()  # table columns
    column_units: tuple[str, ...] = ()
    min_rows: int = 1
    optional: bool = False
    help: str = ""

    def describe(self) -> dict[str, Any]:
        return {
            "key": self.key,
            "label": self.label,
            "unit": self.unit,
            "kind": self.kind,
            "minimum": self.minimum,
            "maximum": self.maximum,
            "exclusiveMinimum": self.exclusive_minimum,
            "choices": list(self.choices),
            "columns": list(self.columns),
            "columnUnits": list(self.column_units),
            "minRows": self.min_rows,
            "optional": self.optional,
            "help": self.help,
        }


@dataclass(frozen=True)
class Output:
    key: str
    label: str
    unit: str = ""
    help: str = ""

    def describe(self) -> dict[str, Any]:
        return {"key": self.key, "label": self.label, "unit": self.unit, "help": self.help}


@dataclass(frozen=True)
class Example:
    """A known-answer case: inputs, expected outputs (relative tolerance) and where the answer comes
    from. Tests run every example; the screen offers them as "load example"."""

    title: str
    inputs: Mapping[str, Any]
    expected: Mapping[str, float]
    tolerance: float = 1e-3
    reference: str = ""


@dataclass(frozen=True)
class Calculator:
    id: str
    title: str
    area: str
    milestone: int
    formula: str
    limits: tuple[str, ...]
    sources: tuple[str, ...]
    inputs: tuple[Input, ...]
    outputs: tuple[Output, ...]
    compute: Callable[[dict[str, Any]], dict[str, Any]] = field(repr=False)
    examples: tuple[Example, ...] = ()
    summary: str = ""
    # "formula" for closed-form results; "simulated" for numerical solvers (for example the beam
    # FEM). "measured" and "confirmed" are never set by a calculator: they come from data and from
    # the lab.
    label: str = "formula"

    def describe(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "title": self.title,
            "area": self.area,
            "label": self.label,
            "milestone": self.milestone,
            "summary": self.summary,
            "formula": self.formula,
            "limits": list(self.limits),
            "sources": list(self.sources),
            "inputs": [item.describe() for item in self.inputs],
            "outputs": [item.describe() for item in self.outputs],
            "examples": [
                {
                    "title": ex.title,
                    "inputs": dict(ex.inputs),
                    "expected": dict(ex.expected),
                    "tolerance": ex.tolerance,
                    "reference": ex.reference,
                }
                for ex in self.examples
            ],
        }


REGISTRY: dict[str, Calculator] = {}
AREAS: dict[str, str] = {
    "film": "Thin films and resistors",
    "oxidation": "Thermal oxidation",
    "diffusion": "Doping and diffusion",
    "stress": "Film stress",
    "vacuum": "Vacuum",
    "litho": "Optical lithography",
    "ebeam": "Electron-beam lithography",
    "imprint": "Nanoimprint",
    "etch": "Etching",
    "mems": "Moving parts (MEMS)",
    "measure": "Measurement evaluation",
    "device": "Semiconductor devices",
    "optics": "Light and thin-film optics",
    "sensor": "Sensor and readout",
}


def register(calculator: Calculator) -> Calculator:
    if calculator.id in REGISTRY:
        raise ValueError(f"calculator {calculator.id!r} is registered twice")
    if calculator.area not in AREAS:
        raise ValueError(f"calculator {calculator.id!r} names unknown area {calculator.area!r}")
    if calculator.label not in ("formula", "simulated"):
        raise ValueError(
            f"calculator {calculator.id!r}: a calculator result is 'formula' or 'simulated'"
        )
    keys = [item.key for item in calculator.inputs]
    if len(set(keys)) != len(keys):
        raise ValueError(f"calculator {calculator.id!r} repeats an input key")
    REGISTRY[calculator.id] = calculator
    return calculator


def _load_all() -> None:
    """Import every module that registers calculators (once)."""
    from nanomuckd.mnt import calculators  # noqa: F401  (M1)

    for name in ("litho", "mems", "evaluation", "devices", "optics", "sensor"):
        try:
            __import__(f"nanomuckd.mnt.{name}")
        except ModuleNotFoundError as error:  # a module of a later milestone not present yet
            if error.name != f"nanomuckd.mnt.{name}":
                raise


def catalogue() -> dict[str, Any]:
    _load_all()
    return {
        "areas": [{"id": key, "title": title} for key, title in AREAS.items()],
        "calculators": [calc.describe() for calc in REGISTRY.values()],
        "labels": list(LABELS),
        "fabricationApproved": False,
    }


def get(calculator_id: str) -> Calculator:
    _load_all()
    calculator = REGISTRY.get(calculator_id)
    if calculator is None:
        raise CalculatorError(f"There is no calculator {calculator_id!r}")
    return calculator


def _empty(value: Any) -> bool:
    return value is None or (isinstance(value, str) and not value.strip())


def _number(calc: Calculator, spec: Input, value: Any) -> float:
    if isinstance(value, bool):
        raise CalculatorError(f"{calc.title}: {spec.label} must be a number")
    try:
        number = plain_number(value) if isinstance(value, str) else float(value)
    except NumberText as error:
        raise CalculatorError(f"{calc.title}: {spec.label}: {error}") from error
    except OverflowError as error:  # a whole number with hundreds of digits
        raise CalculatorError(
            f"{calc.title}: {spec.label} is too large for the computer to handle"
        ) from error
    except (TypeError, ValueError) as error:
        raise CalculatorError(
            f"{calc.title}: {spec.label} must be a number, not {str(value)[:40]!r}"
        ) from error
    if not math.isfinite(number):
        raise CalculatorError(f"{calc.title}: {spec.label} must be a finite number")
    unit = f" {spec.unit}" if spec.unit else ""
    if spec.minimum is not None:
        if spec.exclusive_minimum and number <= spec.minimum:
            raise CalculatorError(
                f"{calc.title}: {spec.label} must be greater than {spec.minimum:g}{unit}"
            )
        if not spec.exclusive_minimum and number < spec.minimum:
            raise CalculatorError(
                f"{calc.title}: {spec.label} must be at least {spec.minimum:g}{unit}"
            )
    if spec.maximum is not None and number > spec.maximum:
        raise CalculatorError(f"{calc.title}: {spec.label} must be at most {spec.maximum:g}{unit}")
    return number


def _table(calc: Calculator, spec: Input, value: Any) -> table_text.TableText:
    """Rows of numbers from a list of lists or dicts, or from text (``table_text``)."""
    rows: list[list[Any]]
    width = len(spec.columns)
    where = f"{calc.title}: {spec.label}"
    heading: str | None = None
    heading_line: int | None = None
    if isinstance(value, str):
        try:
            table = table_text.read(value, spec.columns, spec.column_units, MAX_TABLE_ROWS)
        except table_text.TableError as error:
            raise CalculatorError(f"{where}, {error}") from error
        rows = [list(row) for row in table.rows]
        heading, heading_line = table.heading, table.heading_line
    elif isinstance(value, list):
        rows = []
        for index, item in enumerate(value, start=1):
            if isinstance(item, dict):
                rows.append([item.get(col) for col in spec.columns])
            elif isinstance(item, (list, tuple)):
                rows.append(list(item))
            else:
                raise CalculatorError(
                    f"{calc.title}: {spec.label}, row {index} is not a row of numbers"
                )
    else:
        raise CalculatorError(f"{calc.title}: {spec.label} must be a table")
    if len(rows) > MAX_TABLE_ROWS:
        raise CalculatorError(f"{calc.title}: {spec.label} has more than {MAX_TABLE_ROWS} rows")
    if len(rows) < spec.min_rows:
        raise CalculatorError(
            f"{calc.title}: {spec.label} needs at least {spec.min_rows} rows, it has {len(rows)}"
        )
    result = []
    for index, row in enumerate(rows, start=1):
        if len(row) < width:
            raise CalculatorError(
                f"{calc.title}: {spec.label}, row {index} has {len(row)} values; "
                f"expected {width} ({', '.join(spec.columns)})"
            )
        if len(row) > width:
            raise CalculatorError(
                f"{calc.title}: {spec.label}, row {index} has {len(row)} values, "
                f"{width} are expected ({', '.join(spec.columns)})"
            )
        cells = []
        for col, cell in zip(spec.columns, row, strict=True):
            if isinstance(cell, bool):
                raise CalculatorError(
                    f"{calc.title}: {spec.label}, row {index}, column {col} must be a number"
                )
            try:
                number = plain_number(cell) if isinstance(cell, str) else float(cell)
            except OverflowError as error:
                raise CalculatorError(
                    f"{calc.title}: {spec.label}, row {index}, column {col} is too large for the "
                    "computer to handle"
                ) from error
            except NumberText as error:
                raise CalculatorError(
                    f"{calc.title}: {spec.label}, row {index}, column {col}: {error}"
                ) from error
            except (TypeError, ValueError) as error:
                raise CalculatorError(
                    f"{calc.title}: {spec.label}, row {index}, column {col}: "
                    f"{str(cell)[:30]!r} is not a number"
                ) from error
            if not math.isfinite(number):
                raise CalculatorError(
                    f"{calc.title}: {spec.label}, row {index}, column {col} is not finite"
                )
            cells.append(number)
        result.append(tuple(cells))
    return table_text.TableText(result, heading, heading_line)


def clean_inputs(
    calc: Calculator, values: Mapping[str, Any], tables: list[dict[str, Any]] | None = None
) -> dict[str, Any]:
    """The inputs as the calculator takes them. ``tables`` collects how each table was read."""
    missing = [spec for spec in calc.inputs if not spec.optional and _empty(values.get(spec.key))]
    if missing:
        raise MissingInputs(
            calc.title, [spec.key for spec in missing], [spec.label for spec in missing]
        )
    clean: dict[str, Any] = {}
    for spec in calc.inputs:
        value = values.get(spec.key)
        if _empty(value):
            clean[spec.key] = None
        elif spec.kind == "choice":
            if value not in spec.choices:
                raise CalculatorError(
                    f"{calc.title}: {spec.label} must be one of {', '.join(spec.choices)}"
                )
            clean[spec.key] = value
        elif spec.kind == "table":
            table = _table(calc, spec, value)
            clean[spec.key] = table.rows
            if tables is not None:
                tables.append(
                    {
                        "key": spec.key,
                        "label": spec.label,
                        "heading": table.heading,
                        "headingLine": table.heading_line,
                        "rows": len(table.rows),
                        "first": [list(row) for row in table.rows[:5]],
                    }
                )
        else:
            clean[spec.key] = _number(calc, spec, value)
    unknown = sorted(set(values) - {spec.key for spec in calc.inputs})
    if unknown:
        raise CalculatorError(f"{calc.title}: unknown inputs {', '.join(unknown)}")
    return clean


def _finite(value: Any) -> bool:
    """False if a number anywhere in the chart points or table rows is infinite or not a number."""
    if isinstance(value, float):
        return math.isfinite(value)
    if isinstance(value, (list, tuple)):
        return all(_finite(item) for item in value)
    return True


def run(calculator_id: str, values: Mapping[str, Any]) -> dict[str, Any]:
    """Run one calculator. The answer echoes the inputs with their units and gives every output with
    its unit and the calculator's label. ``series`` (curves for a chart) and ``table`` (rows) are
    passed through when the calculator returns them; ``warnings`` say where a limit is
    approached; ``tables`` says how the pasted tables were read."""
    calc = get(calculator_id)
    tables: list[dict[str, Any]] = []
    clean = clean_inputs(calc, values, tables)
    try:
        result = calc.compute(dict(clean))
    except ZeroDivisionError as error:
        raise CalculatorError(
            f"{calc.title}: the inputs make a quantity divide by zero; check them"
        ) from error
    except OverflowError as error:
        raise CalculatorError(
            f"{calc.title}: a number on the way to the result becomes too large to calculate with; "
            "check the values and their units"
        ) from error
    except ValueError as error:
        if isinstance(error, CalculatorError):
            raise
        raise CalculatorError(
            f"{calc.title}: the formula has no answer for these values ({error}); "
            "check the values and their units"
        ) from error
    outputs = []
    for spec in calc.outputs:
        value = result.get(spec.key)
        if value is None:
            outputs.append(
                {
                    **spec.describe(),
                    "value": None,
                    "valueLabel": calc.label,
                    "note": result.get("notes", {}).get(spec.key, "not defined for these inputs"),
                }
            )
            continue
        number = float(value)
        if not math.isfinite(number):
            raise CalculatorError(f"{calc.title}: {spec.label} is not finite for these inputs")
        outputs.append({**spec.describe(), "value": number, "valueLabel": calc.label})
    # NaN and infinity are not valid in the JSON answer, so a curve or table with one is refused.
    for curve in result.get("series") or []:
        if not _finite(curve.get("points")):
            raise CalculatorError(
                f"{calc.title}: the curve {curve.get('name', '')!r} has a point that is not finite "
                "for these inputs; check the values and their units"
            )
    if result.get("table") and not _finite(result["table"].get("rows")):
        raise CalculatorError(
            f"{calc.title}: the result table has a value that is not finite for these inputs; "
            "check the values and their units"
        )
    echo = []
    for spec in calc.inputs:
        item = clean[spec.key]
        echo.append(
            {
                "key": spec.key,
                "label": spec.label,
                "unit": spec.unit,
                "value": (
                    f"{len(item)} rows" if spec.kind == "table" and item is not None else item
                ),
            }
        )
    return {
        "calculator": calc.id,
        "title": calc.title,
        "area": calc.area,
        "formula": calc.formula,
        "limits": list(calc.limits),
        "sources": list(calc.sources),
        "inputs": echo,
        "outputs": outputs,
        "label": calc.label,
        "warnings": list(result.get("warnings", [])),
        "series": result.get("series", []),
        "table": result.get("table"),
        "tables": tables,
        "fabricationApproved": False,
    }


def check_examples(calculator_id: str) -> list[dict[str, Any]]:
    """Run the calculator's known-answer examples; each entry says passed or the difference."""
    calc = get(calculator_id)
    results = []
    for example in calc.examples:
        answer = run(calculator_id, example.inputs)
        values = {item["key"]: item["value"] for item in answer["outputs"]}
        problems = []
        for key, expected in example.expected.items():
            got = values.get(key)
            if got is None or not math.isclose(
                got,
                expected,
                rel_tol=example.tolerance,
                abs_tol=example.tolerance if expected == 0 else 0.0,
            ):
                problems.append({"output": key, "expected": expected, "got": got})
        results.append(
            {
                "title": example.title,
                "passed": not problems,
                "problems": problems,
                "reference": example.reference,
            }
        )
    return results
