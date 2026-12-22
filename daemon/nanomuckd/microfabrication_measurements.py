"""Measurements of fabricated test coupons: import, immutable datasets, comparison, fit records.

A coupon's first-order estimate (R = sheet resistance x squares) says what the design should
measure. This module brings real measurements in, keeps them exactly as supplied and says how
far they are from the estimate, with the uncertainty that was stated.

* **Import** reads a CSV (UTF-8; comma or semicolon; decimal comma only with a semicolon) with
  explicit units, uncertainty, instrument, calibration reference and sample identity. Every
  problem in the file is reported at once, with its line, and nothing is written unless the
  whole file is acceptable. Values are converted to SI exactly (decimal arithmetic).
* **A dataset is immutable**: ``.wafersmith/measurements/<id>/`` holds the raw file copied
  byte for byte (``raw.csv``), the parsed rows (``dataset.json``) and their SHA-256 values
  (``sha256.json``, written last). Files are created exclusively and never rewritten by
  anything in NanoMuck; a changed file is detected and the dataset is then refused as
  evidence. Importing the same file again makes a new dataset and reports the duplicate.
* **Comparison** computes per-measurement and per-device residuals against the coupon's
  estimate, a weighted least-squares fit of the sheet resistance with its standard error
  (saved as a *fit record* beside the dataset, never written into the process profile) and
  outlier flags (never removals). Without an estimate it says so and invents none.
* **Adopting** a fit is a separate, explicit action: it records an *assumed* sheet-resistance
  fact in the process profile, with the source ``fit from dataset <id>``, through the profile's
  own save path and its hash protection.

Two-terminal measurements include contact, pad and lead resistance, which the estimate does
not contain; nothing here turns a comparison into a qualification. ``fabricationApproved`` is
always false.
"""
from __future__ import annotations

import csv
import functools
import hashlib
import io
import json
import math
import os
import re
import threading
import uuid
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from decimal import Context, Decimal, InvalidOperation
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator

from nanomuckd.microfabrication import (
    PROPERTIES,
    get_property,
    set_property,
    to_canonical,
)
from nanomuckd.microfabrication import inspect as inspect_process
from nanomuckd.microfabrication import save as save_process
from nanomuckd.microfabrication_coupon import build_coupon
from nanomuckd.microfabrication_coupon_project import coupon_state
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.resource_files import shipped_file

IMPORTER = {"name": "wafersmith-measurement-importer", "version": "1.0.0"}
ALGORITHM = {
    "name": "weighted-least-squares-through-origin", "version": 1,
    "model": "R = Rs x squares, one parameter, no contact or lead resistance term",
    "weights": "1 / uncertainty^2 (the stated absolute uncertainty of each measurement)",
    "outlierRule": "a measurement is flagged when its resistance per square differs from the "
    "weighted median of all values by more than 3 times its own uncertainty per square; "
    "needs at least 3 measurements; flags never remove data",
    "outlierSigma": 3.0}
OUTLIER_SIGMA = ALGORITHM["outlierSigma"]
MAX_ROWS = 100_000
MAX_BYTES = 64 * 1024 * 1024
# Plausible magnitudes in SI units. Outside them the unit is almost certainly wrong, and the
# statistics (weights are 1 / uncertainty^2) would overflow or underflow.
SIGMA_RANGE = (1e-30, 1e30)
VALUE_LIMIT = 1e30
MAX_PROBLEMS = 100
MEASUREMENTS_DIR = ".wafersmith/measurements"
DATASET_ID = re.compile(r"meas-[0-9a-f]{12}")
FIT_ID = re.compile(r"fit-[0-9a-f]{12}")
SCOPE = ("Measurements are recorded exactly as supplied. NanoMuck does not authenticate "
         "instruments, calibration, samples or operators: a dataset is evidence only as far as "
         "its provenance is. Comparisons are exploratory and do not approve fabrication.")
MEAS_LOCK = threading.Lock()

REQUIRED_COLUMNS = ("device_id", "value", "unit", "quantity", "instrument", "temperature_c",
                    "uncertainty", "calibration_ref", "sample_id")
OPTIONAL_COLUMNS = ("operator", "notes")
# Columns of the measurement template exported with a coupon (the map): read-only reference,
# never trusted as data.
TEMPLATE_COLUMNS = ("pad_a_x_um", "pad_a_y_um", "pad_b_x_um", "pad_b_y_um",
                    "estimated_resistance_ohm")
QUANTITIES = ("resistance", "sheet_resistance", "voltage", "current", "temperature")
NORMALISED_UNIT = {"resistance": "ohm", "sheet_resistance": "ohm/sq", "voltage": "V",
                   "current": "A", "temperature": "degC"}
# Accepted units per quantity -> factor to the normalised unit, as exact decimal strings.
UNIT_FACTORS: dict[str, dict[str, str]] = {
    "resistance": {"ohm": "1", "kohm": "1000", "Mohm": "1000000", "mohm": "0.001"},
    "sheet_resistance": {"ohm": "1", "kohm": "1000", "Mohm": "1000000", "mohm": "0.001"},
    "voltage": {"V": "1", "mV": "0.001"},
    "current": {"A": "1", "mA": "0.001", "uA": "0.000001"},
    "temperature": {"C": "1", "K": "1"},
}
KELVIN_OFFSET = Decimal("273.15")
# Decimal arithmetic with room to spare; overflow becomes Infinity, which is then rejected.
_CONTEXT = Context(prec=60, traps=[InvalidOperation])
_NUMBER = re.compile(r"[+-]?(?:[0-9]+(?:[.,][0-9]*)?|[.,][0-9]+)(?:[eE][+-]?[0-9]+)?")
_NON_FINITE = {"nan", "inf", "+inf", "-inf", "infinity", "+infinity", "-infinity"}
_SHEET_SUFFIX = re.compile(r"(?:/sq|/square|_per_sq|_per_square|/\N{WHITE SQUARE})$",
                           re.IGNORECASE)


class ImportRejected(ProjectError):
    """The file was not accepted; ``problems`` lists every reason found, each with its line."""

    def __init__(self, problems: list[dict[str, Any]], total: int, checked_rows: int) -> None:
        self.problems = problems
        self.total = total
        self.checked_rows = checked_rows
        shown = [(f"line {item['line']}: " if item.get("line") else "") + item["message"]
                 for item in problems[:8]]
        more = total - len(shown)
        text = f"The measurement file was not imported ({total} problem{'s' * (total != 1)}):\n"
        text += "\n".join(f"- {line}" for line in shown)
        if more > 0:
            text += f"\n- ...and {more} more (see the full list in `problems`)."
        text += "\nNothing was written. Fix the file and import it again."
        super().__init__(text)


class _Problems:
    def __init__(self) -> None:
        self.items: list[dict[str, Any]] = []
        self.total = 0

    def add(self, code: str, message: str, *, line: int | None = None,
            column: str | None = None, row: int | None = None) -> None:
        self.total += 1
        if len(self.items) < MAX_PROBLEMS:
            self.items.append({"code": code, "message": message, "line": line,
                               "row": row, "column": column})

    def extend(self, other: _Problems) -> None:
        for item in other.items:
            self.add(item["code"], item["message"], line=item["line"], column=item["column"],
                     row=item["row"])

    def __bool__(self) -> bool:
        return self.total > 0


def _too_many(count: int, expected: int) -> str:
    return (f"The row has {count} cells but the header has {expected}, so its columns are "
            "shifted. A decimal comma needs a semicolon-delimited file, and a comma inside text "
            "must be quoted.")


@dataclass
class ParsedCsv:
    rows: list[dict[str, Any]]
    skipped: list[dict[str, Any]]
    warnings: list[str]
    delimiter: str
    decimal_comma_used: bool
    bom: bool
    line_endings: str
    columns: list[str]
    ignored_columns: list[str]
    summary: dict[str, Any] = field(default_factory=dict)


# ------------------------------------------------------------------- number and unit parsing


def _number(text: str, *, decimal_comma_ok: bool) -> tuple[Decimal, bool]:
    """A finite decimal number and whether it used a decimal comma. ValueError says why not."""
    cell = text.strip()
    if len(cell) > 64:
        raise ValueError("the number is too long")
    if not _NUMBER.fullmatch(cell):
        if cell.lower() in _NON_FINITE:
            raise ValueError(f"{cell!r} is not a finite number (NaN and infinity are rejected)")
        hint = (" The unit belongs in the unit column, not in the value."
                if re.search(r"[0-9]\s*[^\W\d_]", cell) else "")
        raise ValueError(f"{cell!r} is not a number.{hint}")
    comma = "," in cell
    if comma:
        if not decimal_comma_ok:
            raise ValueError(f"{cell!r} uses a decimal comma, which is accepted only when the "
                             "file is delimited by semicolons (;)")
        cell = cell.replace(",", ".")
    try:
        value = Decimal(cell)
    except InvalidOperation as error:
        raise ValueError(f"{text.strip()!r} is not a number") from error
    return value, comma


def _to_float(value: Decimal, what: str) -> float:
    result = float(value)
    if not math.isfinite(result):
        raise ValueError(f"{what} is outside the range of finite numbers")
    if result == 0.0 and value != 0:
        raise ValueError(f"{what} is too small to represent (it would silently become zero)")
    return result


def canonical_quantity(text: str) -> str | None:
    key = re.sub(r"[\s-]+", "_", text.strip().lower())
    return key if key in QUANTITIES else None


def canonical_unit(text: str, quantity: str) -> str | None:
    """The unit spelled as in UNIT_FACTORS, or None. Prefix case matters (mohm is milliohm,
    Mohm is megaohm); Greek omega, a micro sign and "per square" suffixes are understood."""
    unit = text.strip().replace("\N{GREEK CAPITAL LETTER OMEGA}", "ohm")
    unit = unit.replace("\N{OHM SIGN}", "ohm")
    unit = unit.replace("\N{MICRO SIGN}", "u").replace("\N{GREEK SMALL LETTER MU}", "u")
    if quantity in {"resistance", "sheet_resistance"}:
        if quantity == "sheet_resistance":
            unit = _SHEET_SUFFIX.sub("", unit)
        match = re.fullmatch(r"([kMm]?)(ohm|Ohm|OHM)", unit)
        return f"{match.group(1)}ohm" if match else None
    if quantity == "temperature":
        unit = {"\N{DEGREE SIGN}C": "C", "degC": "C", "deg C": "C"}.get(unit, unit)
    return unit if unit in UNIT_FACTORS[quantity] else None


def _accepted_units(quantity: str) -> str:
    return ", ".join(UNIT_FACTORS[quantity])


# ---------------------------------------------------------------------------------- CSV parsing


def _decode(raw: bytes) -> tuple[str, bool]:
    if len(raw) > MAX_BYTES:
        raise ImportRejected([{"code": "file_too_large", "line": None, "row": None,
                               "column": None, "message": f"The file is larger than "
                               f"{MAX_BYTES // (1024 * 1024)} MB"}], 1, 0)
    bom = raw.startswith(b"\xef\xbb\xbf")
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError as error:
        line = raw[:error.start].count(b"\n") + 1
        raise ImportRejected([{
            "code": "bad_encoding", "line": line, "row": None, "column": None,
            "message": "The file is not valid UTF-8 (byte "
            f"{error.start}). Save it as 'CSV UTF-8' and import it again."}], 1, 0) from error
    if "\x00" in text:
        raise ImportRejected([{"code": "bad_encoding", "line": None, "row": None, "column": None,
                               "message": "The file contains NUL characters: it is not a "
                               "text CSV file."}], 1, 0)
    return text, bom


def _normalise(name: str) -> str:
    return name.strip().lstrip("\N{ZERO WIDTH NO-BREAK SPACE}").strip().lower()


def _header(text: str, delimiter: str) -> list[str]:
    reader = csv.reader(io.StringIO(text, newline=""), delimiter=delimiter)
    try:
        for cells in reader:
            if any(cell.strip() for cell in cells):
                return [_normalise(cell) for cell in cells]
    except csv.Error:
        return []
    return []


def _detect_delimiter(text: str) -> str:
    best, delimiter = (-1, -1), ","
    for candidate in (",", ";"):
        names = _header(text, candidate)
        score = (len(set(REQUIRED_COLUMNS) & set(names)), len(names))
        if score > best:
            best, delimiter = score, candidate
    return delimiter


def _line_endings(text: str) -> str:
    crlf = text.count("\r\n")
    lf = text.count("\n") - crlf
    cr = text.count("\r") - crlf
    kinds = [name for name, count in (("crlf", crlf), ("lf", lf), ("cr", cr)) if count]
    return kinds[0] if len(kinds) == 1 else ("mixed" if kinds else "none")


def _text_cell(value: str, what: str, limit: int, *, multiline: bool = False) -> str:
    text = value.strip()
    if len(text) > limit:
        raise ValueError(f"{what} is longer than {limit} characters")
    if any(ord(char) < 32 and not (multiline and char in "\n\r\t") for char in text):
        raise ValueError(f"{what} contains a control character")
    return text


def parse_csv(raw: bytes, device_ids: Iterable[str]) -> ParsedCsv:
    """Parse and validate a measurement file against the coupon's device IDs. Pure: reads and
    writes nothing. Raises ImportRejected listing every problem (with line numbers)."""
    known_devices = set(device_ids)
    text, bom = _decode(raw)
    delimiter = _detect_delimiter(text)
    decimal_comma_ok = delimiter == ";"
    problems = _Problems()
    names = _header(text, delimiter)
    if not names:
        problems.add("empty_file", "The file has no header row. The first row must name the "
                     f"columns: {', '.join(REQUIRED_COLUMNS)} (operator and notes are optional).")
        raise ImportRejected(problems.items, problems.total, 0)
    missing = [name for name in REQUIRED_COLUMNS if name not in names]
    if missing:
        hint = ""
        if "measured_resistance_ohm" in names:
            hint = (" This looks like the older coupon template (measured_resistance_ohm): "
                    "export the coupon again for the current template, or add the missing "
                    "columns.")
        elif len([name for name in names if name]) <= 1:
            hint = (" The first row was read as a single column, so the delimiter is neither a "
                    "comma nor a semicolon (tab-, space- and pipe-separated files are not "
                    "accepted). Save the file as 'CSV UTF-8 (comma delimited)' and import it "
                    "again.")
        problems.add("missing_column", f"Missing column(s): {', '.join(missing)}. Required: "
                     f"{', '.join(REQUIRED_COLUMNS)}; optional: {', '.join(OPTIONAL_COLUMNS)}."
                     + hint, line=1)
    named = [name for name in names if name]
    duplicated = sorted({name for name in named if named.count(name) > 1})
    if duplicated:
        problems.add("duplicate_column", f"Column(s) appear twice: {', '.join(duplicated)}.",
                     line=1)
    if problems:
        raise ImportRejected(problems.items, problems.total, 0)
    known = {*REQUIRED_COLUMNS, *OPTIONAL_COLUMNS, *TEMPLATE_COLUMNS}
    ignored = [name for name in named if name not in known]
    warnings = []
    if ignored:
        warnings.append("Ignored column(s) that are not part of the measurement format: "
                        f"{', '.join(ignored)}. They stay in the preserved raw file.")

    reader = csv.reader(io.StringIO(text, newline=""), delimiter=delimiter, strict=True)
    rows: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    first_seen: dict[tuple[str, str, str, str], int] = {}
    unknown: dict[str, list[int]] = {}
    header_seen = False
    data_rows = 0
    comma_used = False
    iterator = iter(reader)
    while True:
        try:
            cells = next(iterator)
        except StopIteration:
            break
        except csv.Error as error:
            problems.add("bad_csv", f"The file is not valid CSV: {error}", line=reader.line_num)
            break
        line = reader.line_num
        if not any(cell.strip() for cell in cells):
            continue
        if not header_seen:
            header_seen = True
            continue
        count = len(cells)
        overflow = count > len(names)  # blank extra cells alone are a harmless trailing delimiter
        if any(value.strip() for value in cells[len(names):]):
            problems.add("too_many_cells", _too_many(count, len(names)), line=line)
            continue
        cells = [*cells[:len(names)], *([""] * (len(names) - count))]
        cell = {name: value.strip() for name, value in zip(names, cells, strict=True) if name}
        if not any(cell.get(name) for name in (
                "value", "uncertainty", "instrument", "sample_id", "calibration_ref",
                "temperature_c", "operator", "notes")):
            skipped.append({"line": line, "deviceId": cell.get("device_id") or None,
                            "reason": "No value, uncertainty, instrument or sample recorded: "
                            "an unfilled template row, not imported."})
            if len(skipped) > MAX_ROWS:  # a template has at most 64 rows: this is not one
                problems.add("too_many_rows", f"More than {MAX_ROWS} rows without any "
                             "measurement data. Remove the empty rows and import again.",
                             line=line)
                break
            continue
        data_rows += 1
        if data_rows > MAX_ROWS:
            problems.add("too_many_rows", f"More than {MAX_ROWS} data rows. Split the file.",
                         line=line)
            break
        local = _Problems()
        entry, used = _row(cell, line, data_rows, decimal_comma_ok, known_devices, local, unknown)
        comma_used = comma_used or used
        if local:
            if overflow:  # the columns are probably shifted: say why before the symptoms
                problems.add("too_many_cells", _too_many(count, len(names)), line=line)
            problems.extend(local)
            continue
        if entry is None:
            continue
        key = (entry["sampleId"], entry["deviceId"], entry["quantity"], entry["instrument"])
        if key in first_seen:
            problems.add("duplicate_row", "Duplicate measurement: sample_id, device_id, quantity "
                         f"and instrument are the same as on line {first_seen[key]}. Each "
                         "combination may appear once (use another sample_id or instrument "
                         "for a repeat measurement).", line=line, column="sample_id")
            continue
        first_seen[key] = line
        rows.append(entry)
    if unknown:
        listing = ", ".join(sorted(unknown)[:20]) + (
            f" and {len(unknown) - 20} more" if len(unknown) > 20 else "")
        where = sorted({line for lines in unknown.values() for line in lines})[:10]
        coupon = sorted(known_devices)
        problems.add("unknown_device", f"Device(s) not in the saved coupon: {listing} (line"
                     f"{'s' * (len(where) > 1)} {', '.join(map(str, where))}). The coupon's "
                     "devices are "
                     f"{', '.join(coupon[:12])}{'...' if len(coupon) > 12 else ''}. Device IDs "
                     "are case-sensitive.", column="device_id")
    if not rows and not problems:
        problems.add("no_rows", "The file has a header but no measurement rows"
                     + (f" ({len(skipped)} template row(s) were left blank)." if skipped else "."))
    if problems:
        raise ImportRejected(problems.items, problems.total, data_rows)
    return ParsedCsv(rows=rows, skipped=skipped, warnings=warnings, delimiter=delimiter,
                     decimal_comma_used=comma_used, bom=bom, line_endings=_line_endings(text),
                     columns=named, ignored_columns=ignored, summary=_summarise(rows))


def _row(cell: dict[str, str], line: int, number: int, decimal_comma_ok: bool,
         known_devices: set[str], problems: _Problems, unknown: dict[str, list[int]]
         ) -> tuple[dict[str, Any] | None, bool]:
    """One validated row (or None), and whether a decimal comma was used."""
    used_comma = False

    def fail(code: str, column: str, message: str) -> None:
        problems.add(code, message, line=line, column=column, row=number)

    def text(column: str, limit: int, *, required: bool, multiline: bool = False) -> str | None:
        value = cell.get(column, "")
        if not value:
            if required:
                fail("missing_value", column, f"{column} is empty.")
            return None
        try:
            return _text_cell(value, column, limit, multiline=multiline)
        except ValueError as error:
            fail("bad_text", column, str(error))
            return None

    device = text("device_id", 64, required=True)
    if device and device not in known_devices:
        unknown.setdefault(device, []).append(line)
    sample = text("sample_id", 128, required=True)
    instrument = text("instrument", 128, required=True)
    calibration = text("calibration_ref", 256, required=False)
    operator = text("operator", 128, required=False)
    notes = text("notes", 2000, required=False, multiline=True)

    quantity = canonical_quantity(cell.get("quantity", ""))
    if quantity is None:
        fail("bad_quantity", "quantity", f"Unknown quantity {cell.get('quantity', '')!r}. "
             f"Use one of: {', '.join(QUANTITIES)}.")
    unit = canonical_unit(cell.get("unit", ""), quantity) if quantity else None
    if quantity and unit is None:
        shown = cell.get("unit", "")
        why = "is empty" if not shown else f"{shown!r} is not a unit for {quantity}"
        fail("bad_unit", "unit", f"The unit {why}. Accepted for {quantity}: "
             f"{_accepted_units(quantity)}.")

    value = sigma = None
    for column in ("value", "uncertainty"):
        if not cell.get(column):
            fail("missing_value", column, f"{column} is empty."
                 + (" State the instrument's uncertainty in the unit of the value; if it is "
                    "unknown, ask the lab for the instrument specification." if
                    column == "uncertainty" else ""))
            continue
        try:
            number_value, comma = _number(cell[column], decimal_comma_ok=decimal_comma_ok)
        except ValueError as error:
            fail("non_finite" if "finite" in str(error) else "bad_number", column, str(error))
            continue
        used_comma = used_comma or comma
        if column == "value":
            value = number_value
        else:
            sigma = number_value
    temperature = None
    if cell.get("temperature_c"):
        try:
            temp, comma = _number(cell["temperature_c"], decimal_comma_ok=decimal_comma_ok)
            used_comma = used_comma or comma
            temperature = _to_float(temp, "temperature_c")
            if temperature < -273.15:
                fail("out_of_range", "temperature_c", "temperature_c is below absolute zero "
                     "(-273.15 degC).")
        except ValueError as error:
            fail("non_finite" if "finite" in str(error) else "bad_number", "temperature_c",
                 str(error))

    if (device is None or sample is None or instrument is None or quantity is None
            or unit is None or value is None or sigma is None):
        return None, used_comma
    factor = Decimal(UNIT_FACTORS[quantity][unit])
    try:
        shown_value = _to_float(value, "value")
        shown_sigma = _to_float(sigma, "uncertainty")
        if quantity == "temperature" and unit == "K":
            # An offset applies to a reading ...
            normal_value = _to_float(_CONTEXT.subtract(value, KELVIN_OFFSET), "value")
        else:
            normal_value = _to_float(_CONTEXT.multiply(value, factor), "value")
        # ... never to an uncertainty: a kelvin is a degree.
        normal_sigma = _to_float(_CONTEXT.multiply(sigma, factor), "uncertainty")
    except (ValueError, ArithmeticError) as error:
        fail("non_finite", "uncertainty" if "uncertainty" in str(error) else "value", str(error))
        return None, used_comma
    if shown_sigma <= 0:
        fail("out_of_range", "uncertainty", "uncertainty must be greater than zero (a measurement "
             "is never exact). Use the instrument's stated uncertainty or, at least, its "
             "resolution.")
    elif not SIGMA_RANGE[0] <= normal_sigma <= SIGMA_RANGE[1]:
        fail("out_of_range", "uncertainty", f"uncertainty is outside {SIGMA_RANGE[0]:g} to "
             f"{SIGMA_RANGE[1]:g} in SI units (ohm, V, A, degC): check its unit.")
    if abs(normal_value) > VALUE_LIMIT:
        fail("out_of_range", "value", f"value is larger than {VALUE_LIMIT:g} in SI units: "
             "check its unit.")
    if quantity in {"resistance", "sheet_resistance"} and normal_value < 0:
        fail("out_of_range", "value", f"A {quantity.replace('_', ' ')} cannot be negative "
             f"({cell['value']} {cell['unit']}): check the probe wiring and the instrument "
             "offset.")
    if quantity == "temperature" and normal_value < -273.15:
        fail("out_of_range", "value", "A temperature below absolute zero cannot be measured.")
    entry = {"row": number, "line": line, "deviceId": device, "sampleId": sample,
             "quantity": quantity, "instrument": instrument, "value": shown_value, "unit": unit,
             "uncertainty": shown_sigma,
             "normalised": {"value": normal_value, "uncertainty": normal_sigma,
                            "unit": NORMALISED_UNIT[quantity]},
             "temperatureC": temperature, "calibrationRef": calibration, "operator": operator,
             "notes": notes}
    return entry, used_comma


def _summarise(rows: list[dict[str, Any]]) -> dict[str, Any]:
    temperatures = [row["temperatureC"] for row in rows if row["temperatureC"] is not None]
    return {"rowCount": len(rows),
            "devices": sorted({row["deviceId"] for row in rows}),
            "samples": sorted({row["sampleId"] for row in rows}),
            "instruments": sorted({row["instrument"] for row in rows}),
            "quantities": {name: sum(row["quantity"] == name for row in rows)
                           for name in QUANTITIES if any(row["quantity"] == name for row in rows)},
            "missingCalibration": sum(row["calibrationRef"] is None for row in rows),
            "missingTemperature": sum(row["temperatureC"] is None for row in rows),
            "temperatureRangeC": [min(temperatures), max(temperatures)] if temperatures else None}


# ----------------------------------------------------------------------------- dataset storage


@functools.lru_cache(maxsize=1)
def dataset_schema() -> dict:
    """schemas/measurement-dataset.schema.json (or its packaged copy): the dataset and, under
    ``$defs/fitRecord``, the fit record."""
    name = "measurement-dataset.schema.json"
    source = shipped_file(name, f"schemas/{name}")
    if not source.exists():
        raise ProjectError(f"{name} is missing from this installation; reinstall NanoMuck")
    return json.loads(source.read_text("utf-8"))


_VALIDATED: set[str] = set()  # SHA-256 of dataset.json contents already checked against the schema


def _validate_against(definition: str | None, record: dict) -> None:
    spec = dataset_schema()
    target = spec if definition is None else {"$ref": f"#/$defs/{definition}",
                                              "$defs": spec["$defs"]}
    errors = sorted(Draft202012Validator(target).iter_errors(record), key=lambda e: list(e.path))
    if errors:
        where = ".".join(str(part) for part in errors[0].path) or "record"
        raise ProjectError(f"Invalid {definition or 'dataset'} record at {where}: "
                           f"{errors[0].message}")


def _json_bytes(value: object) -> bytes:
    return (json.dumps(value, indent=2, ensure_ascii=False, allow_nan=False) + "\n"
            ).encode("utf-8")


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _write_new(path: Path, data: bytes) -> None:
    """Create a file that must not exist yet (exclusive), flushed to disk."""
    with path.open("xb") as handle:
        handle.write(data)
        handle.flush()
        os.fsync(handle.fileno())


def _store(project: ProjectInfo, projects: ProjectService) -> Path:
    return projects._inside_root(project.root, MEASUREMENTS_DIR)  # noqa: SLF001


def _dataset_dir(project: ProjectInfo, projects: ProjectService, dataset_id: str) -> Path:
    if not isinstance(dataset_id, str) or not DATASET_ID.fullmatch(dataset_id):
        raise ProjectError(f"{dataset_id!r} is not a measurement dataset id (meas-<12 hex>)")
    directory = projects._inside_root(  # noqa: SLF001
        project.root, f"{MEASUREMENTS_DIR}/{dataset_id}")
    if not directory.is_dir():
        raise ProjectError(f"No measurement dataset {dataset_id} in this project")
    return directory


def _load(directory: Path) -> tuple[dict | None, dict[str, Any]]:
    """The parsed dataset (None when unreadable) and its integrity: every file present and the
    recorded SHA-256 values still true."""
    problems: list[str] = []
    contents: dict[str, bytes] = {}
    for name in ("raw.csv", "dataset.json", "sha256.json"):
        try:
            contents[name] = (directory / name).read_bytes()
        except OSError:
            problems.append(f"{name} is missing or unreadable")
    manifest: dict = {}
    if "sha256.json" in contents:
        try:
            manifest = json.loads(contents["sha256.json"])
        except ValueError:
            problems.append("sha256.json is not valid JSON")
    for name in ("raw.csv", "dataset.json"):
        if name in contents:
            if manifest.get(name) != _sha256(contents[name]):
                problems.append(f"{name} no longer matches the SHA-256 recorded when the dataset "
                                "was imported (it was changed after import)")
    dataset = None
    if "dataset.json" in contents:
        try:
            dataset = json.loads(contents["dataset.json"])
        except ValueError:
            problems.append("dataset.json is not valid JSON")
        if dataset is not None and not isinstance(dataset, dict):
            problems.append("dataset.json is not a JSON object")
            dataset = None
    if dataset is not None:
        if (dataset.get("raw") or {}).get("sha256") != manifest.get("raw.csv"):
            problems.append("dataset.json records a different raw-file SHA-256 than sha256.json")
        digest = _sha256(contents["dataset.json"])
        if digest not in _VALIDATED:  # the schema check is slow for large datasets: once each
            try:
                _validate_against(None, dataset)
            except ProjectError as error:
                problems.append(str(error))
            else:
                if len(_VALIDATED) > 64:
                    _VALIDATED.clear()
                _VALIDATED.add(digest)
    return dataset, {"ok": not problems, "problems": problems,
                     "checkedAt": datetime.now(UTC).isoformat(timespec="seconds")}


def load_dataset(project: ProjectInfo, projects: ProjectService, dataset_id: str, *,
                 require_integrity: bool = True) -> dict:
    """The dataset (every row), verified. With ``require_integrity`` a dataset that was changed
    after import raises: modified data is not evidence."""
    directory = _dataset_dir(project, projects, dataset_id)
    dataset, integrity = _load(directory)
    if dataset is None or (require_integrity and not integrity["ok"]):
        raise ProjectError(
            f"Measurement dataset {dataset_id} failed its integrity check: "
            f"{'; '.join(integrity['problems'])}. It was changed after import, so it is not "
            "used as evidence. Import the original file again as a new dataset.")
    return dataset


def _summary(dataset: dict, integrity: dict, fits: list[dict]) -> dict[str, Any]:
    try:
        return {"id": dataset["id"], "importedAt": dataset["importedAt"], "immutable": True,
                "originalFilename": dataset["raw"]["originalFilename"],
                "rawSha256": dataset["raw"]["sha256"], "rawBytes": dataset["raw"]["bytes"],
                "delimiter": dataset["raw"]["delimiter"], "importer": dataset["importer"],
                "rowCount": dataset["summary"]["rowCount"], "summary": dataset["summary"],
                "process": dataset["process"],
                "coupon": {key: dataset["coupon"][key]
                           for key in ("couponPath", "couponSha256", "couponRevision")},
                "warnings": dataset["warnings"], "skippedRows": dataset["skippedRows"],
                "duplicateOf": dataset["duplicateOf"], "integrity": integrity, "fits": fits,
                "fabricationApproved": False}
    except (KeyError, TypeError) as error:
        raise ProjectError(f"A measurement dataset record is incomplete (missing {error}); "
                           "it was not written by NanoMuck or it was damaged.") from error


def _fit_summaries(directory: Path) -> list[dict]:
    result = []
    for path in sorted(directory.glob("fit-*.json")):
        if not FIT_ID.fullmatch(path.stem):
            continue
        try:
            record = json.loads(path.read_text("utf-8"))
            result.append({"id": record["id"], "createdAt": record["createdAt"],
                           "sheetResistanceOhmSq": record["result"]["sheetResistanceOhmSq"],
                           "standardErrorOhmSq": record["result"]["standardErrorOhmSq"],
                           "pointCount": record["result"]["pointCount"],
                           "path": f"{MEASUREMENTS_DIR}/{directory.name}/{path.name}"})
        except (OSError, ValueError, KeyError):
            result.append({"id": path.stem, "createdAt": None, "unreadable": True})
    return sorted(result, key=lambda item: (str(item.get("createdAt")), item["id"]))


def list_datasets(project: ProjectInfo, projects: ProjectService) -> dict:
    """Every dataset of the project, newest first, each with its integrity and fit records.
    Directories that are not complete datasets are listed under ``problems``, not hidden."""
    store = _store(project, projects)
    datasets: list[dict] = []
    problems: list[dict] = []
    for directory in sorted(store.iterdir()) if store.is_dir() else []:
        if not (directory.is_dir() and DATASET_ID.fullmatch(directory.name)):
            continue
        dataset, integrity = _load(directory)
        if dataset is None:
            problems.append({"id": directory.name, "problems": integrity["problems"]})
            continue
        try:
            datasets.append(_summary(dataset, integrity, _fit_summaries(directory)))
        except ProjectError as error:
            problems.append({"id": directory.name, "problems": [*integrity["problems"],
                                                                 str(error)]})
    datasets.sort(key=lambda item: (item["importedAt"], item["id"]), reverse=True)
    return {"datasets": datasets, "problems": problems, "fabricationApproved": False}


def get_raw(project: ProjectInfo, projects: ProjectService, dataset_id: str
            ) -> tuple[bytes, dict[str, Any]]:
    """The raw file exactly as stored, and the dataset's integrity (a changed file is still
    shown, with the failure, so it can be inspected)."""
    directory = _dataset_dir(project, projects, dataset_id)
    _, integrity = _load(directory)
    try:
        return (directory / "raw.csv").read_bytes(), integrity
    except OSError as error:
        raise ProjectError(f"The raw file of {dataset_id} is missing or unreadable") from error


def get_dataset(project: ProjectInfo, projects: ProjectService, dataset_id: str, *,
                offset: int = 0, limit: int = 5000) -> dict:
    """One dataset with a page of its rows (all by default up to 5000) and its integrity.
    A dataset that failed its integrity check is returned with the failure, not hidden."""
    directory = _dataset_dir(project, projects, dataset_id)
    dataset, integrity = _load(directory)
    if dataset is None:
        raise ProjectError(f"Measurement dataset {dataset_id} cannot be read: "
                           f"{'; '.join(integrity['problems'])}")
    offset, limit = max(0, int(offset)), max(1, min(int(limit), 20000))
    summary = _summary(dataset, integrity, _fit_summaries(directory))  # refuses a damaged record
    rows = dataset.get("rows")
    if not isinstance(rows, list):
        raise ProjectError(f"Measurement dataset {dataset_id} has no list of rows: it was "
                           "damaged or not written by NanoMuck.")
    return {"dataset": {**dataset, "rows": rows[offset:offset + limit]},
            "summary": summary,
            "rowsTotal": len(rows), "offset": offset, "limit": limit,
            "rawPath": f"{MEASUREMENTS_DIR}/{dataset_id}/raw.csv", "integrity": integrity,
            "fabricationApproved": False}


# ------------------------------------------------------------------------------------- import


def _context(project: ProjectInfo, projects: ProjectService) -> dict[str, Any]:
    process = inspect_process(project, projects)
    if not process["configured"]:
        raise ProjectError("Create a process profile and save a test coupon first: measurements "
                           "are imported against the coupon's devices.")
    coupon = coupon_state(project, projects)
    if not coupon["configured"]:
        raise ProjectError("Save the test coupon first (Find an action > Microfabrication "
                           "process > Test coupon array > Save coupon): measurements are "
                           "imported against the saved coupon's devices and the dataset "
                           "records its hash.")
    _, review = build_coupon(coupon["coupon"])
    return {"process": process, "coupon": coupon,
            "devices": {item["id"]: item for item in review["devices"]}}


def read_project_file(project: ProjectInfo, projects: ProjectService, path: str) -> bytes:
    """The bytes of a CSV inside the project (never outside it, never larger than the limit)."""
    target = projects._inside_root(project.root, path)  # noqa: SLF001
    if not target.is_file():
        raise ProjectError(f"No such file in the project: {path}")
    if target.stat().st_size > MAX_BYTES:
        raise ProjectError(f"{path} is larger than {MAX_BYTES // (1024 * 1024)} MB")
    return target.read_bytes()


def _display_name(filename: str | None, default: str) -> str:
    name = re.sub(r"[\x00-\x1f]", "", Path(str(filename or "").replace("\\", "/")).name).strip()
    return name[:128] or default


def _same_raw(project: ProjectInfo, projects: ProjectService, digest: str) -> list[str]:
    store = _store(project, projects)
    found = []
    for directory in sorted(store.iterdir()) if store.is_dir() else []:
        if DATASET_ID.fullmatch(directory.name):
            try:
                if json.loads((directory / "sha256.json").read_text("utf-8")).get(
                        "raw.csv") == digest:
                    found.append(directory.name)
            except (OSError, ValueError):
                continue
    return found


def validate_import(project: ProjectInfo, projects: ProjectService, raw: bytes) -> dict:
    """A dry run: every problem of the file (or its summary), nothing written."""
    context = _context(project, projects)
    try:
        parsed = parse_csv(raw, context["devices"])
    except ImportRejected as error:
        return {"ok": False, "problems": error.problems, "problemCount": error.total,
                "rowsChecked": error.checked_rows, "message": str(error),
                "fabricationApproved": False}
    return {"ok": True, "problems": [], "problemCount": 0, "rowsChecked": len(parsed.rows),
            "summary": parsed.summary, "warnings": parsed.warnings, "skippedRows": parsed.skipped,
            "delimiter": parsed.delimiter, "duplicateOf": _same_raw(
                project, projects, _sha256(raw)), "fabricationApproved": False}


def import_dataset(project: ProjectInfo, projects: ProjectService, raw: bytes,
                   filename: str | None = None) -> dict:
    """Parse the file and, only if all of it is acceptable, create a new immutable dataset.
    ImportRejected carries every problem when it is not."""
    context = _context(project, projects)
    parsed = parse_csv(raw, context["devices"])
    digest = _sha256(raw)
    now = datetime.now(UTC).isoformat(timespec="microseconds")
    process, coupon = context["process"], context["coupon"]
    with MEAS_LOCK:
        duplicates = _same_raw(project, projects, digest)
        dataset_id = f"meas-{uuid.uuid4().hex[:12]}"
        dataset = {
            "schemaVersion": 1, "kind": "measurement-dataset", "id": dataset_id,
            "importedAt": now, "importer": dict(IMPORTER), "fabricationApproved": False,
            "scope": SCOPE,
            "raw": {"file": "raw.csv", "originalFilename": _display_name(filename, "pasted.csv"),
                    "sha256": digest, "bytes": len(raw), "delimiter": parsed.delimiter,
                    "decimalComma": parsed.decimal_comma_used, "bom": parsed.bom,
                    "lineEndings": parsed.line_endings, "columns": parsed.columns,
                    "ignoredColumns": parsed.ignored_columns},
            "process": {"profilePath": process["path"], "profileSha256": process["sha256"],
                        "profileRevision": process["profile"]["revision"]},
            "coupon": {"couponPath": coupon["path"], "couponSha256": coupon["sha256"],
                       "couponRevision": coupon["coupon"]["revision"],
                       "devices": [{"id": name, "squares": item["squares"]}
                                   for name, item in context["devices"].items()]},
            "rows": parsed.rows, "summary": parsed.summary, "warnings": parsed.warnings,
            "skippedRows": parsed.skipped, "duplicateOf": duplicates}
        _validate_against(None, dataset)
        content = _json_bytes(dataset)
        _VALIDATED.add(_sha256(content))  # validated above: later loads need not repeat it
        manifest = _json_bytes({"raw.csv": digest, "dataset.json": _sha256(content)})
        store = _store(project, projects)
        store.mkdir(parents=True, exist_ok=True)
        directory = store / dataset_id
        directory.mkdir(exist_ok=False)
        try:
            _write_new(directory / "raw.csv", raw)
            _write_new(directory / "dataset.json", content)
            _write_new(directory / "sha256.json", manifest)  # last: a dataset exists only now
        except BaseException:
            for leftover in directory.glob("*"):
                leftover.unlink(missing_ok=True)
            directory.rmdir()
            raise
    _, integrity = _load(directory)
    return {"dataset": _summary(dataset, integrity, []), "duplicateOf": duplicates,
            "warnings": parsed.warnings, "skippedRows": parsed.skipped,
            "fabricationApproved": False}


# ------------------------------------------------------------------------------------ numerics


def weighted_median(values: list[float], weights: list[float]) -> float:
    """The weighted median; exactly half the weight on each side gives the mean of the two."""
    order = sorted(range(len(values)), key=lambda i: values[i])
    half = math.fsum(weights) / 2
    running = 0.0
    for position, index in enumerate(order):
        running += weights[index]
        if running > half:
            return values[index]
        if running == half and position + 1 < len(order):
            return (values[index] + values[order[position + 1]]) / 2
    return values[order[-1]]


def weighted_fit(points: list[tuple[float, float, float]]) -> dict[str, Any]:
    """Weighted least squares of R = Rs x squares through the origin.

    ``points`` are (squares, resistance, absolute uncertainty), all in SI. With weights
    w = 1/sigma^2:  Rs = sum(w s R) / sum(w s^2),  standard error = 1/sqrt(sum(w s^2)).
    The standard error takes the stated uncertainties at their word; the reduced chi-squared
    (chi^2 over n - 1) says whether the scatter of the points around the fit agrees with them,
    and the scatter-inflated error multiplies by sqrt(max(1, reduced chi^2))."""
    if not points:
        raise ValueError("no points to fit")
    weights = [1.0 / (sigma * sigma) for _, _, sigma in points]
    sxx = math.fsum(w * s * s for w, (s, _, _) in zip(weights, points, strict=True))
    sxy = math.fsum(w * s * r for w, (s, r, _) in zip(weights, points, strict=True))
    sheet = sxy / sxx
    error = 1.0 / math.sqrt(sxx)
    fitted = [sheet * s for s, _, _ in points]
    standardised = [(r - f) / sigma for f, (_, r, sigma) in zip(fitted, points, strict=True)]
    chi2 = math.fsum(z * z for z in standardised)
    dof = len(points) - 1
    reduced = chi2 / dof if dof >= 1 else None
    ratios = [r / s for s, r, _ in points]
    ratio_sigma = [sigma / s for s, _, sigma in points]
    median = deviation = None
    flags = [False] * len(points)
    if len(points) >= 3:
        median = weighted_median(ratios, [1.0 / (u * u) for u in ratio_sigma])
        deviation = [(ratio - median) / u for ratio, u in zip(ratios, ratio_sigma, strict=True)]
        flags = [abs(d) > OUTLIER_SIGMA for d in deviation]
    return {"sheetResistanceOhmSq": sheet, "standardErrorOhmSq": error,
            "standardErrorWithScatterOhmSq":
            None if reduced is None else error * math.sqrt(max(1.0, reduced)),
            "chiSquared": chi2, "degreesOfFreedom": dof, "reducedChiSquared": reduced,
            "pointCount": len(points), "fitted": fitted, "standardisedResiduals": standardised,
            "medianOhmPerSquare": median, "deviationInSigma": deviation, "outlier": flags}


# ------------------------------------------------------------------------------- comparison


def _sheet_candidates(profile: dict) -> list[dict[str, Any]]:
    found = []
    for material in profile["materials"]:
        prop = get_property(profile, material["id"], "sheet_resistance_ohm_sq")
        if prop and prop.get("value") is not None and prop.get("status") != "unknown":
            found.append({"materialId": material["id"], "status": prop["status"],
                          "source": prop.get("source"),
                          "valueOhmSq": to_canonical("sheet_resistance_ohm_sq", prop["value"],
                                                     prop["unit"])})
    return found


def _choose_estimate(profile: dict, material_id: str | None
                     ) -> tuple[dict | None, list[str] | None]:
    candidates = _sheet_candidates(profile)
    if material_id is not None:
        if material_id not in {material["id"] for material in profile["materials"]}:
            raise ProjectError(f"The process profile has no material {material_id!r}")
        return next((item for item in candidates if item["materialId"] == material_id),
                    None), None
    if len(candidates) == 1:
        return candidates[0], None
    return None, [item["materialId"] for item in candidates] if candidates else None


def _basis(device: dict, profile_choice: dict | None) -> dict | None:
    if device["sheetResistanceOhm"] is not None:
        return {"kind": "coupon-device", "valueOhmSq": device["sheetResistanceOhm"],
                "status": "user-supplied", "source": device["sheetSource"], "materialId": None}
    if profile_choice is not None:
        return {"kind": "process-profile", **profile_choice}
    return None


def _fit_points(dataset: dict, devices: dict[str, dict]) -> list[dict[str, Any]]:
    points = []
    for index, row in enumerate(dataset["rows"]):
        if row["quantity"] == "resistance" and row["deviceId"] in devices:
            points.append({"rowIndex": index, "deviceId": row["deviceId"],
                           "sampleId": row["sampleId"], "instrument": row["instrument"],
                           "squares": devices[row["deviceId"]]["squares"],
                           "measuredOhm": row["normalised"]["value"],
                           "uncertaintyOhm": row["normalised"]["uncertainty"]})
    return points


def _fit_identity(dataset: dict, points: list[dict]) -> str:
    payload = json.dumps({"dataset": dataset["id"], "raw": dataset["raw"]["sha256"],
                          "algorithm": [ALGORITHM["name"], ALGORITHM["version"], OUTLIER_SIGMA],
                          "points": [[p["rowIndex"], p["deviceId"], p["sampleId"],
                                      p["instrument"], p["squares"], p["measuredOhm"],
                                      p["uncertaintyOhm"]] for p in points]},
                         sort_keys=True, separators=(",", ":"), allow_nan=False)
    return "fit-" + _sha256(payload.encode("utf-8"))[:12]


def _fit_caveats(count: int) -> list[str]:
    notes = ["Two-terminal resistance includes the contacts, pads and leads, which R = Rs x "
             "squares does not contain: the fitted sheet resistance can be biased by them. A "
             "four-terminal (Kelvin) structure separates them; this coupon has none yet.",
             "The standard error assumes the stated uncertainties are right and the model is "
             "right. If the reduced chi-squared is well above 1 the points scatter more than "
             "their stated uncertainties allow: use the scatter-inflated error."]
    if count < 3:
        notes.append("Fewer than 3 measurements: no outlier analysis is possible.")
    return notes


def _fit_record(dataset: dict, points: list[dict], context: dict[str, Any], identity: str,
                numbers: dict[str, Any]) -> dict[str, Any]:
    flags = numbers["outlier"]
    return {
        "schemaVersion": 1, "kind": "sheet-resistance-fit", "id": identity,
        "fabricationApproved": False, "datasetId": dataset["id"],
        "datasetRawSha256": dataset["raw"]["sha256"],
        "createdAt": datetime.now(UTC).isoformat(timespec="seconds"),
        "coupon": {"couponPath": context["coupon"]["path"],
                   "couponSha256": context["coupon"]["sha256"],
                   "couponRevision": context["coupon"]["coupon"]["revision"]},
        "profileSha256": context["process"]["sha256"], "algorithm": dict(ALGORITHM),
        "points": [{**point, "fittedOhm": numbers["fitted"][i],
                    "standardisedResidual": numbers["standardisedResiduals"][i],
                    "deviationInSigma": None if numbers["deviationInSigma"] is None
                    else numbers["deviationInSigma"][i], "outlier": flags[i]}
                   for i, point in enumerate(points)],
        "result": {key: numbers[key] for key in (
            "sheetResistanceOhmSq", "standardErrorOhmSq", "standardErrorWithScatterOhmSq",
            "chiSquared", "degreesOfFreedom", "reducedChiSquared", "pointCount",
            "medianOhmPerSquare")},
        "caveats": _fit_caveats(len(points))}


def _save_fit(project: ProjectInfo, projects: ProjectService, dataset: dict,
              record: dict) -> tuple[dict, bool]:
    """Write the fit record beside the dataset, once. A record that already exists is read, not
    rewritten, and must agree with the recomputed numbers (it is content-addressed, so it can
    only differ if it was changed). Returns the record on disk and whether it was new."""
    directory = _dataset_dir(project, projects, dataset["id"])
    path = directory / f"{record['id']}.json"
    with MEAS_LOCK:
        if not path.exists():
            _write_new(path, _json_bytes(record))
            return record, True
        try:
            existing = json.loads(path.read_text("utf-8"))
        except (OSError, ValueError) as error:
            raise ProjectError(f"Fit record {record['id']} exists but cannot be read; it was not "
                               "rewritten. Move it away to compute a new one.") from error
    same = (existing.get("points") == record["points"]
            and existing.get("result") == record["result"])
    if not same:
        raise ProjectError(f"Fit record {record['id']} no longer matches the recomputed fit "
                           "(it was changed, or written by another algorithm version); it was "
                           "not rewritten. Move it away to compute a new one.")
    return existing, False


def _caveats(dataset: dict, changed: dict[str, Any], estimate: dict[str, Any],
             fit: dict | None, uncompared: dict[str, int],
             devices: list[dict[str, Any]]) -> list[dict[str, str]]:
    notes = [{"id": "two_terminal", "severity": "info", "text":
              "Two-terminal resistance measurements include the resistance of the probe "
              "contacts, the contact pads and the narrow leads. The first-order estimate "
              "counts only the track (centreline length divided by width), so a difference "
              "between measured and estimated resistance is not, by itself, an error in the "
              "sheet resistance. A four-terminal (Kelvin) structure, or devices with different "
              "numbers of squares, is needed to separate contact resistance from the film."},
             {"id": "exploratory", "severity": "info", "text":
              "Exploratory comparison: NanoMuck does not verify instruments, calibration or "
              "sample identity, and this result does not qualify the process or approve "
              "fabrication (fabricationApproved stays false). Residuals are in units of each "
              "measurement's stated uncertainty; the estimate itself is taken as exact, because "
              "its sheet resistance carries no uncertainty of its own."}]
    summary = dataset["summary"]
    if changed["coupon"] or changed["profile"]:
        what = " and ".join(label for key, label in (("coupon", "coupon"),
                                                     ("profile", "process profile"))
                            if changed[key])
        notes.append({"id": "changed_since_import", "severity": "warning", "text":
                      f"The {what} changed since this dataset was imported. Squares and "
                      "estimates come from the current files; check that the fabricated "
                      "samples still match the current design."})
    if changed["squares"]:
        notes.append({"id": "squares_changed", "severity": "warning", "text":
                      "The number of squares differs from the import-time coupon for: "
                      f"{', '.join(changed['squares'])}."})
    if summary["missingCalibration"]:
        notes.append({"id": "no_calibration", "severity": "warning", "text":
                      f"{summary['missingCalibration']} measurement(s) have no calibration "
                      "reference recorded; their accuracy is whatever the instrument's own "
                      "specification says."})
    rng = summary["temperatureRangeC"]
    if summary["missingTemperature"]:
        notes.append({"id": "no_temperature", "severity": "warning", "text":
                      f"{summary['missingTemperature']} measurement(s) have no temperature "
                      "recorded; resistance changes with temperature (TCR), which the "
                      "estimate does not include."})
    elif rng and rng[1] - rng[0] > 1.0:
        notes.append({"id": "temperature_spread", "severity": "info", "text":
                      f"Measurements span {rng[0]:g} to {rng[1]:g} degC; the estimate has no "
                      "temperature dependence (TCR), so part of the scatter may be thermal."})
    if estimate["fromThisDataset"]:
        notes.append({"id": "circular_estimate", "severity": "warning", "text":
                      "The estimate in use was adopted from a fit to this same dataset, so "
                      "agreement here is not independent evidence."})
    if uncompared:
        listing = ", ".join(f"{count} {name}" for name, count in uncompared.items())
        notes.append({"id": "not_compared", "severity": "info", "text":
                      f"Stored but not compared in this version: {listing} row(s). Derive "
                      "resistance (V / I) before import if you want them compared."})
    disagree = [item for item in devices if item["replicatesDisagree"]]
    if disagree:
        listing = ", ".join(f"{item['deviceId']} ({item['largestReplicateResidualInSigma']:.1f} "
                            "sigma)" for item in disagree)
        notes.append({"id": "replicates_disagree", "severity": "warning", "text":
                      f"Repeated readings of {listing} differ from their combined value by more "
                      f"than {OUTLIER_SIGMA:g} stated uncertainties, so the stated uncertainty "
                      "understates their spread. Use the device's scatter-inflated uncertainty, "
                      "and check the probing, the contacts and the sample identity."})
    mixed = [item for item in devices if len(item["samples"]) > 1 or len(item["instruments"]) > 1]
    if mixed:
        listing = "; ".join(f"{item['deviceId']} (samples {', '.join(item['samples'])}; "
                            f"instruments {', '.join(item['instruments'])})" for item in mixed)
        notes.append({"id": "samples_combined", "severity": "info", "text":
                      "Readings of different samples or instruments are combined per device for "
                      f"{listing}. The combined uncertainty counts the stated instrument "
                      "uncertainties only: sample-to-sample variation of the process and "
                      "differences between instruments are not included."})
    if fit is None:
        notes.append({"id": "no_fit", "severity": "info", "text":
                      "No sheet-resistance fit: it needs resistance measurements of devices "
                      "that are in the current coupon."})
    return notes


def compare(project: ProjectInfo, projects: ProjectService, dataset_id: str, *,
            material_id: str | None = None, row_limit: int = 5000) -> dict:
    """Residuals of a dataset against the coupon's first-order estimates, a sheet-resistance fit
    (saved as a fit record beside the dataset) and outlier flags. The dataset is only read.

    Everything is computed from every row; only the lists in the answer are cut to
    ``row_limit`` entries (``rowsTruncated``): a 100000-row dataset would otherwise answer with
    80 MB. The per-device summary and the complete fit record (on disk, at ``fit.path``) are
    never cut."""
    dataset = load_dataset(project, projects, dataset_id)
    context = _context(project, projects)
    devices, profile = context["devices"], context["process"]["profile"]
    choice, ambiguous = _choose_estimate(profile, material_id)
    at_import = {item["id"]: item["squares"] for item in dataset["coupon"]["devices"]}
    changed = {
        "coupon": context["coupon"]["sha256"] != dataset["coupon"]["couponSha256"],
        "profile": context["process"]["sha256"] != dataset["process"]["profileSha256"],
        "squares": sorted(name for name, squares in at_import.items()
                          if name in devices and squares != devices[name]["squares"])}
    points = _fit_points(dataset, devices)
    numbers = weighted_fit([(p["squares"], p["measuredOhm"], p["uncertaintyOhm"])
                            for p in points]) if points else None
    record = saved = None
    if numbers is not None:
        identity = _fit_identity(dataset, points)
        record, saved = _save_fit(project, projects, dataset, _fit_record(
            dataset, points, context, identity, numbers))
        record = {**record, "path": f"{MEASUREMENTS_DIR}/{dataset_id}/{identity}.json",
                  "savedNow": saved}
    by_row = {point["rowIndex"]: index for index, point in enumerate(points)}

    entries, uncompared = [], {}
    for index, row in enumerate(dataset["rows"]):
        if row["quantity"] not in {"resistance", "sheet_resistance"}:
            uncompared[row["quantity"]] = uncompared.get(row["quantity"], 0) + 1
            continue
        device = devices.get(row["deviceId"])
        squares = None if device is None else (
            device["squares"] if row["quantity"] == "resistance" else 1.0)
        basis = None if device is None else _basis(device["device"], choice)
        measured, sigma = row["normalised"]["value"], row["normalised"]["uncertainty"]
        estimated = None if basis is None or squares is None else basis["valueOhmSq"] * squares
        residual = None if estimated is None else measured - estimated
        entry = {"rowIndex": index, "row": row["row"], "line": row["line"],
                 "deviceId": row["deviceId"], "sampleId": row["sampleId"],
                 "instrument": row["instrument"], "quantity": row["quantity"],
                 "unit": row["normalised"]["unit"], "squares": squares, "measured": measured,
                 "uncertainty": sigma, "estimated": estimated, "residual": residual,
                 "relative": None if not estimated else residual / estimated,
                 "residualInSigma": None if residual is None else residual / sigma,
                 "estimateBasis": basis, "fitted": None, "fitResidualInSigma": None,
                 "outlier": False,
                 "farFromEstimate": residual is not None and abs(residual / sigma) > OUTLIER_SIGMA,
                 "temperatureC": row["temperatureC"],
                 "note": None if device is not None else
                 "Device is not in the current coupon: not compared and not used in the fit."}
        if index in by_row and numbers is not None:
            at = by_row[index]
            entry.update(fitted=numbers["fitted"][at],
                         fitResidualInSigma=numbers["standardisedResiduals"][at],
                         outlier=numbers["outlier"][at])
        entries.append(entry)

    per_device = []
    grouped: dict[str, list[dict[str, Any]]] = {}
    for entry in entries:
        if entry["quantity"] == "resistance" and entry["squares"] is not None:
            grouped.setdefault(entry["deviceId"], []).append(entry)
    for name in sorted(grouped):
        rows = grouped[name]
        if len(rows) == 1:
            mean, sigma = rows[0]["measured"], rows[0]["uncertainty"]
        else:
            weights = [1.0 / (e["uncertainty"] ** 2) for e in rows]
            mean = math.fsum(w * e["measured"] for w, e in zip(weights, rows, strict=True)
                             ) / math.fsum(weights)
            sigma = 1.0 / math.sqrt(math.fsum(weights))
        # Do the repeated readings agree within their stated uncertainties? The combined
        # uncertainty 1 / sqrt(sum w) takes that for granted; the scatter-inflated one does not.
        reduced = scatter_sigma = worst = None
        if len(rows) > 1:
            standardised = [(e["measured"] - mean) / e["uncertainty"] for e in rows]
            reduced = math.fsum(z * z for z in standardised) / (len(rows) - 1)
            scatter_sigma = sigma * math.sqrt(max(1.0, reduced))
            worst = max(abs(z) for z in standardised)
        basis = rows[0]["estimateBasis"]
        estimated = None if basis is None else basis["valueOhmSq"] * rows[0]["squares"]
        residual = None if estimated is None else mean - estimated
        per_device.append({
            "deviceId": name, "squares": rows[0]["squares"], "n": len(rows),
            "rowIndexes": [e["rowIndex"] for e in rows], "measuredOhm": mean,
            "uncertaintyOhm": sigma, "estimatedOhm": estimated, "residualOhm": residual,
            "relative": None if not estimated else residual / estimated,
            "residualInSigma": None if residual is None else residual / sigma,
            "samples": sorted({e["sampleId"] for e in rows}),
            "instruments": sorted({e["instrument"] for e in rows}),
            "reducedChiSquared": reduced, "uncertaintyWithScatterOhm": scatter_sigma,
            "largestReplicateResidualInSigma": worst,
            "replicatesDisagree": worst is not None and worst > OUTLIER_SIGMA,
            "estimateBasis": basis, "outlier": any(e["outlier"] for e in rows),
            "farFromEstimate": residual is not None and abs(residual / sigma) > OUTLIER_SIGMA})
    sheet_rows = [e for e in entries if e["quantity"] == "sheet_resistance"]

    used = [e for e in entries if e["estimateBasis"] is not None]
    source_text = (choice or {}).get("source") or ""
    estimate = {
        "available": bool(used),
        "profile": choice, "ambiguousMaterials": ambiguous,
        "fromThisDataset": any(e["estimateBasis"]["kind"] == "process-profile"
                               for e in used) and source_text == f"fit from dataset {dataset_id}",
        "message": None if used else (
            "No estimate to compare: neither the coupon's devices nor the process profile "
            "records a sheet resistance"
            + (f" (the profile records one for several materials: {', '.join(ambiguous)}; choose "
               "one with materialId)" if ambiguous else "")
            + ". Record one (assumed, with a source, or confirmed) and compare again. The "
            "fit below needs no estimate.")}
    limit = max(1, int(row_limit))
    if record is not None and len(record["points"]) > limit:
        record = {**record, "points": record["points"][:limit], "pointsTruncated": True}
    return {
        "datasetId": dataset_id, "status": "compared" if used else "no_estimate",
        "estimate": estimate, "rows": entries[:limit], "rowsTotal": len(entries),
        "rowsTruncated": len(entries) > limit, "devices": per_device,
        "sheetResistanceRows": sheet_rows[:limit], "fit": record, "outlierSigma": OUTLIER_SIGMA,
        "changedSinceImport": changed, "notCompared": uncompared,
        "caveats": _caveats(dataset, changed, estimate, record, uncompared, per_device),
        "dataset": {"id": dataset_id, "rawSha256": dataset["raw"]["sha256"],
                    "rowCount": dataset["summary"]["rowCount"]},
        "fabricationApproved": False}


# --------------------------------------------------------------------------------- adoption


def next_revision(revision: str) -> str:
    """The profile revision after an adoption: 0.1.0 -> 0.1.1; other spellings get +fit<n>."""
    match = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)", revision)
    if match:
        major, minor, patch = map(int, match.groups())
        return f"{major}.{minor}.{patch + 1}"
    tagged = re.fullmatch(r"(.*)\+fit(\d+)", revision)
    base, count = (tagged.group(1), int(tagged.group(2))) if tagged else (revision, 0)
    return f"{base[:50]}+fit{count + 1}"


def adopt_fit(project: ProjectInfo, projects: ProjectService, dataset_id: str, fit_id: str,
              expected_profile_sha256: str, *, material_id: str | None = None,
              revision: str | None = None) -> dict:
    """Record the fitted sheet resistance as an ASSUMED fact of one material in the process
    profile, with the source ``fit from dataset <id>``. An explicit action; the profile is saved
    through its own save path (hash protection, validation, revision change). A confirmed value
    is never replaced by a fit. The dataset and the fit record are not modified."""
    if not isinstance(fit_id, str) or not FIT_ID.fullmatch(fit_id):
        raise ProjectError(f"{fit_id!r} is not a fit record id (fit-<12 hex>)")
    dataset = load_dataset(project, projects, dataset_id)
    context = _context(project, projects)
    profile = context["process"]["profile"]
    if context["process"]["sha256"] != expected_profile_sha256:
        raise ProjectError("Process profile changed on disk. Reload before adopting the fit.")
    points = _fit_points(dataset, context["devices"])
    if not points:
        raise ProjectError("The dataset has no resistance measurements of devices in the "
                           "current coupon, so there is no fit to adopt.")
    identity = _fit_identity(dataset, points)
    if identity != fit_id:
        raise ProjectError(f"Fit {fit_id} is out of date for the current coupon (the current "
                           f"fit is {identity}). Compare again and adopt the new fit.")
    numbers = weighted_fit([(p["squares"], p["measuredOhm"], p["uncertaintyOhm"])
                            for p in points])
    record, _ = _save_fit(project, projects, dataset,
                          _fit_record(dataset, points, context, identity, numbers))
    materials = [material["id"] for material in profile["materials"]]
    if material_id is None:
        if len(materials) != 1:
            raise ProjectError("Choose the material the sheet resistance belongs to "
                               f"(materialId): {', '.join(materials) or 'the profile has none'}.")
        material_id = materials[0]
    elif material_id not in materials:
        raise ProjectError(f"The process profile has no material {material_id!r}")
    previous = get_property(profile, material_id, "sheet_resistance_ohm_sq")
    if previous and previous.get("status") == "confirmed":
        raise ProjectError(
            f"{material_id} already has a confirmed sheet resistance ({previous['value']} "
            f"{previous['unit']}, source: {previous.get('source')}). A fit is never allowed to "
            "replace a confirmed value; change it deliberately in the process editor if the "
            "confirmation was wrong.")
    result = record["result"]
    note = (f"Weighted least-squares fit of R = Rs x squares to {result['pointCount']} "
            f"two-terminal resistance measurement(s): {result['sheetResistanceOhmSq']:.6g} "
            f"ohm/sq, standard error {result['standardErrorOhmSq']:.3g}"
            + ("" if result["reducedChiSquared"] is None else
               f", reduced chi-squared {result['reducedChiSquared']:.3g}")
            + f". Includes contact and lead resistance, so it can be biased. Fit record "
            f"{fit_id}; adopted as an assumption, not a confirmation.")
    if previous and previous.get("value") is not None:
        note += (f" Replaces the earlier {previous['status']} value {previous['value']} "
                 f"{previous['unit']} (source: {previous.get('source')}).")
    fact = {"name": "sheet_resistance_ohm_sq", "value": result["sheetResistanceOhmSq"],
            "unit": PROPERTIES["sheet_resistance_ohm_sq"]["canonicalUnit"], "status": "assumed",
            "source": f"fit from dataset {dataset_id}", "note": note}
    updated = set_property(profile, material_id, fact)
    updated["revision"] = revision or next_revision(profile["revision"])
    saved = save_process(project, projects, updated, expected_profile_sha256)
    return {**saved, "adopted": {"materialId": material_id, "fitId": fit_id,
                                 "datasetId": dataset_id, "fact": fact,
                                 "previous": previous, "revision": updated["revision"]}}
