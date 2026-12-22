"""Measurement import, immutable datasets, comparison, fit records and adoption.

The parser and the statistics are tested without a project (pure functions, hand-computed
numbers); datasets, comparison and adoption go through the router on a real project."""

from __future__ import annotations

import copy
import hashlib
import json
import math
from dataclasses import dataclass
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator
from nanomuckd import microfabrication_measurements as measurements
from nanomuckd.app import app
from nanomuckd.microfab_data_api import build_router
from nanomuckd.microfabrication_measurements import (
    MAX_ROWS,
    ImportRejected,
    next_revision,
    parse_csv,
    weighted_fit,
    weighted_median,
)
from nanomuckd.projects import ProjectService

HEADER = ("device_id,quantity,value,unit,uncertainty,instrument,temperature_c,"
          "calibration_ref,sample_id,operator,notes")
DEVICES = ["R01", "R02", "R03"]
# Squares of the nine teaching-coupon devices (widths 5/10/20 um x 2/4/6 legs; centreline
# length / width, with 80 um leads): 2 x 300 + 25 + 160 = 785 um over 5 um = 157 squares, ...
SQUARES = {"R01": 157, "R02": 287, "R03": 417, "R04": 79, "R05": 145, "R06": 211,
           "R07": 40, "R08": 74, "R09": 108}


def line(device: str, value: str, *, unit: str = "ohm", sigma: str = "10",
         quantity: str = "resistance", instrument: str = "DMM-1", temperature: str = "23",
         calibration: str = "CAL-1", sample: str = "S1", operator: str = "",
         notes: str = "") -> str:
    return ",".join([device, quantity, value, unit, sigma, instrument, temperature,
                     calibration, sample, operator, notes])


def csv_text(*rows: str, header: str = HEADER, newline: str = "\r\n") -> str:
    return newline.join([header, *rows]) + newline


def parse(text: str, devices: list[str] | None = None):
    return parse_csv(text.encode("utf-8"), devices or DEVICES)


def rejected(text: str | bytes, devices: list[str] | None = None) -> ImportRejected:
    raw = text if isinstance(text, bytes) else text.encode("utf-8")
    with pytest.raises(ImportRejected) as caught:
        parse_csv(raw, devices or DEVICES)
    return caught.value


def codes(error: ImportRejected) -> list[str]:
    return [item["code"] for item in error.problems]


# --------------------------------------------------------------------------- parser: accepted


def test_units_convert_exactly_to_si_with_a_bom_and_crlf() -> None:
    text = "\ufeff" + csv_text(
        line("R01", "4.7", unit="kohm", sigma="0.02", sample="a"),
        line("R01", "1.2", unit="Mohm", sigma="0.001", sample="b"),
        line("R01", "250", unit="mohm", sigma="1", sample="c"),
        line("R02", "1.5", unit="V", sigma="0.001", quantity="voltage"),
        line("R02", "750", unit="mV", sigma="2", quantity="voltage", sample="b"),
        line("R03", "0.5", unit="A", sigma="0.001", quantity="current"),
        line("R03", "2.5", unit="mA", sigma="0.01", quantity="current", sample="b"),
        line("R03", "40", unit="uA", sigma="0.5", quantity="current", sample="c"),
        line("R01", "25", unit="C", sigma="0.1", quantity="temperature", sample="t1"),
        line("R01", "300.15", unit="K", sigma="0.5", quantity="temperature", sample="t2"),
    )
    parsed = parse(text)
    assert parsed.bom and parsed.line_endings == "crlf" and parsed.delimiter == ","
    got = [(r["normalised"]["value"], r["normalised"]["uncertainty"], r["normalised"]["unit"])
           for r in parsed.rows]
    assert got == [
        (4700.0, 20.0, "ohm"), (1200000.0, 1000.0, "ohm"), (0.25, 0.001, "ohm"),
        (1.5, 0.001, "V"), (0.75, 0.002, "V"),
        (0.5, 0.001, "A"), (0.0025, 1e-05, "A"), (4e-05, 5e-07, "A"),
        (25.0, 0.1, "degC"),
        # A kelvin reading is offset by 273.15; its uncertainty is a difference and is not.
        (27.0, 0.5, "degC")]
    # The value and unit as supplied are kept next to the normalised numbers.
    assert (parsed.rows[0]["value"], parsed.rows[0]["unit"]) == (4.7, "kohm")


def test_semicolon_files_accept_a_decimal_comma_and_a_point() -> None:
    # A real semicolon file: the cells keep their decimal commas; a point is fine as well.
    cells = [HEADER.split(","),
             ["R01", "resistance", "4,7", "kohm", "0,02", "DMM", "23,5", "CAL", "S1", "", ""],
             ["R02", "resistance", "1.2", "kohm", "0.01", "DMM", "23.5", "CAL", "S1", "", ""]]
    parsed = parse("\n".join(";".join(row) for row in cells) + "\n")
    assert parsed.delimiter == ";" and parsed.decimal_comma_used
    assert [r["normalised"]["value"] for r in parsed.rows] == [4700.0, 1200.0]
    assert parsed.rows[0]["temperatureC"] == 23.5 and parsed.rows[1]["temperatureC"] == 23.5
    assert parsed.line_endings == "lf"


def test_a_decimal_comma_is_rejected_when_the_delimiter_is_a_comma() -> None:
    quoted = rejected(csv_text('R01,resistance,"4,7",kohm,0.02,DMM,23,CAL,S1,,'))
    assert codes(quoted) == ["bad_number"] and "semicolon" in quoted.problems[0]["message"]
    unquoted = rejected(csv_text("R01,resistance,4,7,kohm,0.02,DMM,23,CAL,S1,,"))
    assert "too_many_cells" in codes(unquoted)
    assert "decimal comma" in unquoted.problems[0]["message"]
    # Both separators in one number are ambiguous even in a semicolon file.
    both = rejected("device_id;quantity;value;unit;uncertainty;instrument;temperature_c;"
                    "calibration_ref;sample_id\nR01;resistance;1.234,5;ohm;1;DMM;23;C;S1\n")
    assert codes(both) == ["bad_number"]


def test_unit_spellings_are_exact_where_a_wrong_case_changes_the_value() -> None:
    def unit_of(unit: str, quantity: str = "resistance") -> float | str:
        try:
            return parse(csv_text(line("R01", "1", unit=unit, quantity=quantity))
                         ).rows[0]["normalised"]["value"]
        except ImportRejected as error:
            return error.problems[0]["code"]

    assert unit_of("mohm") == 0.001 and unit_of("Mohm") == 1e6 and unit_of("kohm") == 1e3
    omega, ohm_sign = "\N{GREEK CAPITAL LETTER OMEGA}", "\N{OHM SIGN}"
    assert unit_of(omega) == 1 and unit_of("k" + omega) == 1e3 and unit_of("M" + omega) == 1e6
    assert unit_of("m" + omega) == 0.001 and unit_of(ohm_sign) == 1 and unit_of(
        "M" + ohm_sign) == 1e6
    assert unit_of("Ohm") == 1 and unit_of("kOhm") == 1e3
    assert unit_of("ohm/sq", "sheet_resistance") == 1
    assert unit_of("kohm/square", "sheet_resistance") == 1e3
    assert unit_of(omega + "/\N{WHITE SQUARE}", "sheet_resistance") == 1
    assert unit_of("\N{MICRO SIGN}A", "current") == pytest.approx(1e-6)
    assert unit_of("\N{GREEK SMALL LETTER MU}A", "current") == pytest.approx(1e-6)
    assert unit_of("\N{DEGREE SIGN}C", "temperature") == 1
    for bad, quantity in (("KOhm", "resistance"), ("MOhms", "resistance"),
                          ("ohm/sq", "resistance"), ("V", "resistance"), ("mv", "voltage"),
                          ("MV", "voltage"), ("kV", "voltage"), ("ma", "current"),
                          ("MA", "current"), ("F", "temperature"), ("", "resistance")):
        assert unit_of(bad, quantity) == "bad_unit", (bad, quantity)


def test_blank_calibration_and_temperature_are_recorded_as_not_recorded() -> None:
    parsed = parse(csv_text(
        line("R01", "100", calibration="", temperature=""),
        line("R02", "200", sample="S2")))
    first, second = parsed.rows
    assert first["calibrationRef"] is None and first["temperatureC"] is None
    assert second["calibrationRef"] == "CAL-1" and second["temperatureC"] == 23.0
    assert parsed.summary["missingCalibration"] == 1
    assert parsed.summary["missingTemperature"] == 1
    assert parsed.summary["temperatureRangeC"] == [23.0, 23.0]


def test_optional_columns_may_be_absent_and_unknown_columns_are_warned_about() -> None:
    header = "device_id,quantity,value,unit,uncertainty,instrument,temperature_c," \
             "calibration_ref,sample_id,probe_id,pad_a_x_um,estimated_resistance_ohm"
    parsed = parse(csv_text("R01,resistance,5,ohm,0.1,DMM,23,C,S1,P7,0.0,314", header=header))
    assert parsed.rows[0]["operator"] is None and parsed.rows[0]["notes"] is None
    assert parsed.ignored_columns == ["probe_id"]  # template map columns are known, not warned
    assert "probe_id" in parsed.warnings[0] and "raw file" in parsed.warnings[0]


def test_unfilled_template_rows_are_skipped_and_reported_not_invented() -> None:
    template = ("device_id,pad_a_x_um,pad_a_y_um,pad_b_x_um,pad_b_y_um,estimated_resistance_ohm,"
                "quantity,value,unit,uncertainty,instrument,temperature_c,calibration_ref,"
                "sample_id,operator,notes")
    filled = "R01,0.0,-130.0,0.0,400.0,314,resistance,330,ohm,10,DMM,23,CAL,S1,,"
    blank = "R02,0.0,-130.0,0.0,400.0,574,resistance,,ohm,,,,,,,"
    parsed = parse(csv_text(filled, blank, header=template))
    assert [r["deviceId"] for r in parsed.rows] == ["R01"]
    assert [(item["line"], item["deviceId"]) for item in parsed.skipped] == [(3, "R02")]
    assert "unfilled template row" in parsed.skipped[0]["reason"]
    nothing = rejected(csv_text(blank, header=template))
    assert codes(nothing) == ["no_rows"] and "left blank" in nothing.problems[0]["message"]
    # A row with a value but without its uncertainty is a mistake, not an empty template row.
    partial = rejected(csv_text("R02,0,0,0,0,574,resistance,300,ohm,,DMM,23,CAL,S1,,",
                                header=template))
    assert codes(partial) == ["missing_value"] and partial.problems[0]["column"] == "uncertainty"


def test_the_row_limit_is_exactly_one_hundred_thousand() -> None:
    assert MAX_ROWS == 100_000
    rows = [line("R01", f"{1000 + i / 1000:.3f}", sample=f"S{i}") for i in range(MAX_ROWS)]
    assert len(parse(csv_text(*rows)).rows) == MAX_ROWS
    too_many = rejected(csv_text(*rows, line("R01", "5", sample="extra")))
    assert codes(too_many) == ["too_many_rows"] and "100000" in too_many.problems[0]["message"]


def test_a_flood_of_unfilled_template_rows_is_bounded_too() -> None:
    # A coupon template has at most 64 rows; a file of empty lines is not one, and its rows
    # would otherwise all be held in memory and written into the dataset.
    template = ("device_id,pad_a_x_um,pad_a_y_um,pad_b_x_um,pad_b_y_um,estimated_resistance_ohm,"
                "quantity,value,unit,uncertainty,instrument,temperature_c,calibration_ref,"
                "sample_id,operator,notes")
    blank = "R01,0.0,0.0,0.0,0.0,314,resistance,,ohm,,,,,,,"
    filled = "R02,0.0,0.0,0.0,0.0,574,resistance,300,ohm,10,DMM,23,CAL,S1,,"
    edge = parse(csv_text(filled, *[blank] * MAX_ROWS, header=template))
    assert len(edge.rows) == 1 and len(edge.skipped) == MAX_ROWS
    flood = rejected(csv_text(filled, *[blank] * (MAX_ROWS + 1), header=template))
    assert codes(flood) == ["too_many_rows"]
    assert "without any measurement data" in flood.problems[0]["message"]


# --------------------------------------------------------------------------- parser: rejected


@pytest.mark.parametrize("value", ["nan", "NaN", "inf", "-inf", "Infinity", "1e999", "-1e999"])
def test_non_finite_values_are_rejected(value: str) -> None:
    error = rejected(csv_text(line("R01", value)))
    assert codes(error) in (["non_finite"], ["bad_number"]) and error.problems[0]["line"] == 2
    assert "finite" in error.problems[0]["message"] or "range" in error.problems[0]["message"]
    assert error.problems[0]["column"] == "value"


def test_non_finite_and_malformed_uncertainties_are_rejected_too() -> None:
    for sigma in ("nan", "inf", "x", "1_0", "0x10", "\N{ARABIC-INDIC DIGIT THREE}"):
        error = rejected(csv_text(line("R01", "5", sigma=sigma)))
        assert error.problems[0]["column"] == "uncertainty", sigma


@pytest.mark.parametrize("cell,expected", [
    (line("R01", "5", unit="furlong"), "bad_unit"),
    (line("R01", "5", unit="V"), "bad_unit"),  # a voltage unit on a resistance
    (line("R01", "5", quantity="pressure"), "bad_quantity"),
    (line("R01", "5", quantity=""), "bad_quantity"),
    (line("R01", "-5"), "out_of_range"),  # negative resistance
    (line("R01", "-1", quantity="sheet_resistance"), "out_of_range"),
    (line("R01", "-300", unit="C", quantity="temperature"), "out_of_range"),  # below 0 K
    (line("R01", "-1", unit="K", quantity="temperature"), "out_of_range"),
    (line("R01", "5", temperature="-300"), "out_of_range"),
    (line("R01", "5", sigma="0"), "out_of_range"),
    (line("R01", "5", sigma="-1"), "out_of_range"),
    (line("R01", "5", sigma=""), "missing_value"),
    (line("R01", ""), "missing_value"),
    (line("R01", "5", sample=""), "missing_value"),
    (line("R01", "5", instrument=""), "missing_value"),
    (line("", "5"), "missing_value"),
    (line("R01", "5", sample="x" * 129), "bad_text"),
    (line("R01", "5 kohm"), "bad_number"),
])
def test_every_row_rejection_names_the_line_and_the_column(cell: str, expected: str) -> None:
    error = rejected(csv_text(line("R02", "1"), cell))
    assert expected in codes(error), error.problems
    assert all(item["line"] == 3 for item in error.problems if item["code"] == expected)
    assert "Nothing was written" in str(error)


def test_a_value_with_its_unit_inside_gets_a_helpful_message() -> None:
    error = rejected(csv_text(line("R01", "5 kohm")))
    assert "unit column" in error.problems[0]["message"]


@pytest.mark.parametrize("value,sigma,column", [
    ("5", "1e-200", "uncertainty"),  # 1 / sigma^2 would underflow to a division by zero
    ("5", "1e200", "uncertainty"),
    ("5", "1e-31", "uncertainty"),
    ("1e31", "1", "value"),
])
def test_absurd_magnitudes_are_rejected_before_they_can_break_the_statistics(
        value: str, sigma: str, column: str) -> None:
    error = rejected(csv_text(line("R01", value, sigma=sigma)))
    assert codes(error) == ["out_of_range"] and error.problems[0]["column"] == column
    assert "SI units" in error.problems[0]["message"]


def test_the_magnitude_limits_apply_in_si_units_after_conversion() -> None:
    # 1e-26 mohm is 1e-29 ohm (inside the 1e-30 .. 1e30 range); 1e-28 mohm is 1e-31 ohm (outside).
    assert len(parse(csv_text(line("R01", "5", sigma="1e-26", unit="mohm"))).rows) == 1
    assert codes(rejected(csv_text(line("R01", "5", sigma="1e-28", unit="mohm")))) == [
        "out_of_range"]
    assert codes(rejected(csv_text(line("R01", "5e25", sigma="1", unit="Mohm")))) == [
        "out_of_range"]  # 5e31 ohm


def test_a_negative_temperature_in_celsius_is_a_valid_reading() -> None:
    parsed = parse(csv_text(line("R01", "-40", unit="C", quantity="temperature"),
                            line("R02", "-12.5", unit="mV", quantity="voltage",
                                 temperature="-20")))
    assert parsed.rows[0]["normalised"]["value"] == -40.0
    assert parsed.rows[1]["normalised"]["value"] == -0.0125  # a voltage may be negative
    assert parsed.rows[1]["temperatureC"] == -20.0


def test_duplicate_sample_device_quantity_instrument_rows_are_rejected() -> None:
    error = rejected(csv_text(line("R01", "5"), line("R02", "6"), line("R01", "7")))
    assert codes(error) == ["duplicate_row"]
    assert error.problems[0]["line"] == 4 and "line 2" in error.problems[0]["message"]
    # Any one difference in the four-part key makes it a different measurement.
    for other in (line("R01", "7", sample="S2"), line("R01", "7", instrument="DMM-2"),
                  line("R01", "7", unit="V", quantity="voltage"),
                  line("R02", "7")):
        assert len(parse(csv_text(line("R01", "5"), other)).rows) == 2


def test_devices_not_in_the_coupon_are_listed_in_the_error() -> None:
    error = rejected(csv_text(line("R01", "5"), line("R77", "5"), line("X1", "5", sample="S2"),
                              line("r02", "5", sample="S3")))
    assert codes(error) == ["unknown_device"]
    message = error.problems[0]["message"]
    for name in ("R77", "X1", "r02"):  # listed; device IDs are case-sensitive
        assert name in message
    assert "R01, R02, R03" in message and "case-sensitive" in message
    assert "R77" in str(error)


def test_every_problem_of_a_file_is_reported_at_once() -> None:
    error = rejected(csv_text(line("R01", "nan"), line("R02", "5", unit="x"),
                              line("R99", "5"), line("R03", "-1", sample="S2")))
    assert error.total == 4
    assert sorted(codes(error)) == ["bad_unit", "non_finite", "out_of_range", "unknown_device"]
    assert [item["line"] for item in error.problems if item["line"]] == [2, 3, 5]


@pytest.mark.parametrize("header,expected", [
    ("device_id,quantity,value,unit,instrument,temperature_c,calibration_ref,sample_id",
     "uncertainty"),
    ("device,quantity,value,unit,uncertainty,instrument,temperature_c,calibration_ref,sample_id",
     "device_id"),
    ("device_id,quantity,value,unit,uncertainty,instrument,temperature_c,calibration_ref",
     "sample_id"),
])
def test_missing_columns_are_named(header: str, expected: str) -> None:
    error = rejected(header + "\r\nR01,resistance,5,ohm,1,DMM,23,C\r\n")
    assert codes(error) == ["missing_column"] and expected in error.problems[0]["message"]


def test_the_older_coupon_template_gets_a_pointer_to_the_current_one() -> None:
    old = ("device_id,pad_a_x_um,pad_a_y_um,pad_b_x_um,pad_b_y_um,estimated_resistance_ohm,"
           "measured_resistance_ohm,temperature_C,instrument,notes\r\nR01,0,0,0,0,,330,23,DMM,\r\n")
    error = rejected(old)
    assert "older coupon template" in error.problems[0]["message"]
    assert "value" in error.problems[0]["message"]


def test_duplicate_columns_and_a_header_that_is_not_a_header_are_rejected() -> None:
    twice = rejected(HEADER + ",value\r\nR01,resistance,5,ohm,1,DMM,23,C,S1,,,5\r\n")
    assert codes(twice) == ["duplicate_column"] and "value" in twice.problems[0]["message"]
    assert codes(rejected("hello world\r\nR01,5\r\n")) == ["missing_column"]
    # A tab-separated export (Excel's "Text (Tab delimited)") says what to do instead.
    tabbed = rejected(HEADER.replace(",", "\t") + "\r\n" + line("R01", "5").replace(",", "\t"))
    assert codes(tabbed) == ["missing_column"]
    assert "single column" in tabbed.problems[0]["message"]
    assert "CSV UTF-8" in tabbed.problems[0]["message"]


def test_files_that_are_not_utf8_text_csv_are_rejected_with_a_next_step() -> None:
    latin = csv_text(line("R01", "5", notes="caf\u00e9")).encode("latin-1")
    error = rejected(latin)
    assert codes(error) == ["bad_encoding"] and error.problems[0]["line"] == 2
    assert "CSV UTF-8" in error.problems[0]["message"]
    assert codes(rejected(csv_text(line("R01", "5")).encode("utf-8") + b"\x00")) == [
        "bad_encoding"]
    assert codes(rejected(b"")) == ["empty_file"]
    assert codes(rejected(b"\r\n\r\n   \r\n")) == ["empty_file"]
    assert codes(rejected(HEADER + "\r\n")) == ["no_rows"]


def test_rows_with_too_many_cells_name_the_likely_cause() -> None:
    error = rejected(csv_text(line("R01", "5") + ",extra,cells"))
    assert codes(error) == ["too_many_cells"] and "semicolon" in error.problems[0]["message"]
    # A trailing delimiter (an empty extra cell) is harmless.
    assert len(parse(csv_text(line("R01", "5") + ",")).rows) == 1


def test_quoted_text_may_contain_commas_and_newlines() -> None:
    parsed = parse(csv_text(line("R01", "5", operator='"Lovelace, A."',
                                 notes='"probe moved;\r\nre-measured"')))
    assert parsed.rows[0]["operator"] == "Lovelace, A."
    assert parsed.rows[0]["notes"] == "probe moved;\r\nre-measured"


# --------------------------------------------------------------------------------- statistics


def test_weighted_fit_known_answer_with_unequal_uncertainties() -> None:
    # R = 10 +- 1 and 20 +- 2 on one square each: weights 1 and 1/4.
    # Rs = (1*1*10 + 0.25*1*20) / (1 + 0.25) = 12, standard error 1/sqrt(1.25),
    # chi^2 = (10-12)^2/1 + (20-12)^2/4 = 4 + 16 = 20 on 1 degree of freedom, so the error
    # inflated by the scatter is 1/sqrt(1.25) * sqrt(20) = sqrt(16) = 4.
    fit = weighted_fit([(1.0, 10.0, 1.0), (1.0, 20.0, 2.0)])
    assert fit["sheetResistanceOhmSq"] == pytest.approx(12.0, abs=1e-12)
    assert fit["standardErrorOhmSq"] == pytest.approx(1 / math.sqrt(1.25), abs=1e-12)
    assert fit["chiSquared"] == pytest.approx(20.0, abs=1e-12)
    assert fit["degreesOfFreedom"] == 1 and fit["reducedChiSquared"] == pytest.approx(20.0)
    assert fit["standardErrorWithScatterOhmSq"] == pytest.approx(4.0, abs=1e-12)
    assert fit["standardisedResiduals"] == pytest.approx([-2.0, 4.0])
    assert fit["outlier"] == [False, False]  # two points cannot show an outlier


def test_weighted_fit_equal_uncertainties_by_hand() -> None:
    # squares 100, 200, 300; R 210, 410, 590; sigma 10 each.
    # sum(sR) = 21000 + 82000 + 177000 = 280000, sum(s^2) = 140000  ->  Rs = 2 exactly.
    # fitted 200, 400, 600: residuals 10, 10, -10 -> standardised 1, 1, -1, chi^2 = 3 on 2 dof.
    # standard error = 10 / sqrt(140000); with scatter x sqrt(1.5).
    fit = weighted_fit([(100.0, 210.0, 10.0), (200.0, 410.0, 10.0), (300.0, 590.0, 10.0)])
    assert fit["sheetResistanceOhmSq"] == pytest.approx(2.0, abs=1e-12)
    assert fit["fitted"] == pytest.approx([200.0, 400.0, 600.0])
    assert fit["standardisedResiduals"] == pytest.approx([1.0, 1.0, -1.0])
    assert fit["chiSquared"] == pytest.approx(3.0) and fit["degreesOfFreedom"] == 2
    assert fit["standardErrorOhmSq"] == pytest.approx(10 / math.sqrt(140000))
    assert fit["standardErrorWithScatterOhmSq"] == pytest.approx(
        10 / math.sqrt(140000) * math.sqrt(1.5))


def test_the_error_is_never_deflated_when_points_scatter_less_than_stated() -> None:
    fit = weighted_fit([(1.0, 2.0, 5.0), (2.0, 4.0, 5.0), (3.0, 6.0, 5.0)])  # exact data
    assert fit["reducedChiSquared"] == pytest.approx(0.0, abs=1e-24)
    assert fit["standardErrorWithScatterOhmSq"] == pytest.approx(fit["standardErrorOhmSq"])
    single = weighted_fit([(4.0, 8.0, 1.0)])
    assert single["sheetResistanceOhmSq"] == 2.0 and single["reducedChiSquared"] is None
    assert single["standardErrorWithScatterOhmSq"] is None


def test_outlier_flags_use_the_weighted_median_and_never_remove_a_point() -> None:
    # Four devices follow 2 ohm/sq within their uncertainty (10 ohm); the fifth (108 squares,
    # 400 ohm instead of 216) does not. Ratios R/s: 2.25, 1.772, 2.069, 2.102, 3.704.
    # Weighted median 2.1019; the fifth is 17 of its own uncertainties (10/108) away, the
    # other four are all under 3.
    points = [(40.0, 90.0, 10.0), (79.0, 140.0, 10.0), (145.0, 300.0, 10.0),
              (157.0, 330.0, 10.0), (108.0, 400.0, 10.0)]
    fit = weighted_fit(points)
    assert fit["outlier"] == [False, False, False, False, True]
    assert fit["medianOhmPerSquare"] == pytest.approx(330 / 157)
    assert fit["deviationInSigma"][4] == pytest.approx((400 / 108 - 330 / 157) / (10 / 108))
    assert fit["pointCount"] == 5  # the flagged point is still in the fit
    # The fit itself used every point: sum(sR)/sum(s^2).
    assert fit["sheetResistanceOhmSq"] == pytest.approx(
        (40 * 90 + 79 * 140 + 145 * 300 + 157 * 330 + 108 * 400)
        / (40**2 + 79**2 + 145**2 + 157**2 + 108**2))
    assert weighted_fit(points[:2])["outlier"] == [False, False]  # fewer than 3: no judgement


def test_weighted_median_splits_exactly_half_the_weight() -> None:
    assert weighted_median([1.0, 3.0], [1.0, 1.0]) == 2.0
    assert weighted_median([5.0, 1.0, 3.0], [1.0, 1.0, 1.0]) == 3.0
    assert weighted_median([1.0, 2.0, 9.0], [1.0, 1.0, 10.0]) == 9.0
    assert weighted_median([7.0], [3.0]) == 7.0


def test_adopted_revisions_advance_predictably() -> None:
    assert next_revision("0.1.0") == "0.1.1"
    assert next_revision("2.10.9") == "2.10.10"
    assert next_revision("lab-a") == "lab-a+fit1"
    assert next_revision("lab-a+fit1") == "lab-a+fit2"
    assert len(next_revision("x" * 64)) <= 64


# --------------------------------------------------------------------------- the project side


@dataclass
class Lab:
    main: TestClient
    api: TestClient
    path: str
    root: Path
    process: dict
    coupon: dict
    revisions: int = 0

    def post(self, route: str, **body):
        return self.api.post(f"/api/v1/microfabrication/{route}",
                             json={"descriptorPath": self.path, **body})

    def get(self, route: str, **params):
        return self.api.get(f"/api/v1/microfabrication/{route}",
                            params={"descriptorPath": self.path, **params})

    def import_text(self, text: str, filename: str = "bench.csv") -> dict:
        response = self.post("measurements/import", csvText=text, filename=filename)
        assert response.status_code == 200, response.text
        return response.json()

    def profile(self) -> dict:
        return self.main.get("/api/v1/microfabrication/profile",
                             params={"descriptorPath": self.path}).json()

    def folder(self, dataset_id: str) -> Path:
        return self.root / ".wafersmith" / "measurements" / dataset_id

    def save_coupon(self, edit) -> dict:
        spec = copy.deepcopy(self.coupon["coupon"])
        edit(spec)
        self.revisions += 1
        spec["revision"] = f"0.9.{self.revisions}"
        saved = self.main.put("/api/v1/microfabrication/coupon", json={
            "descriptorPath": self.path, "coupon": spec,
            "expectedSha256": self.coupon["sha256"]})
        assert saved.status_code == 200, saved.text
        self.coupon = saved.json()
        return self.coupon


def make_lab(tmp_path: Path, *, sheet: float | None = 2.0, name: str = "Measure") -> Lab:
    main = TestClient(app)
    api = FastAPI()
    api.include_router(build_router(ProjectService()))
    project = main.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": name, "template": "empty"}).json()
    path = project["descriptorPath"]
    process = main.post("/api/v1/microfabrication/profile", json={"descriptorPath": path}).json()
    spec = main.get("/api/v1/microfabrication/coupon", params={"descriptorPath": path}
                    ).json()["coupon"]
    if sheet is not None:
        for item in spec["devices"]:
            item["device"].update(sheetResistanceOhm=sheet, sheetSource="Teaching assumption")
    saved = main.put("/api/v1/microfabrication/coupon", json={
        "descriptorPath": path, "coupon": spec})
    assert saved.status_code == 200, saved.text
    return Lab(main, TestClient(api), path, Path(project["root"]), process, saved.json())


# Hand-chosen measurements at 2 ohm/sq (coupon estimate = 2 x squares), uncertainty 10 ohm:
#   R07 (40 sq):  estimate  80   measured 90 and a replicate 94  -> residual +10 and +14
#   R04 (79 sq):  estimate 158   measured 140                      -> -18
#   R05 (145 sq): estimate 290   measured 300                      -> +10
#   R01 (157 sq): estimate 314   measured 330                      -> +16
COMPARISON_CSV = csv_text(
    line("R07", "90"), line("R07", "94", sample="S2"), line("R04", "140"),
    line("R05", "300"), line("R01", "330"))


def test_squares_used_by_these_tests_are_the_generators_squares(tmp_path: Path) -> None:
    lab = make_lab(tmp_path)
    shown = lab.main.post("/api/v1/microfabrication/coupon/preview", json={
        "descriptorPath": lab.path, "coupon": lab.coupon["coupon"]}).json()
    assert {item["id"]: item["squares"] for item in shown["devices"]} == SQUARES


def test_import_makes_an_immutable_dataset_with_the_raw_file_byte_for_byte(tmp_path: Path) -> None:
    lab = make_lab(tmp_path)
    text = "\ufeff" + COMPARISON_CSV
    raw = text.encode("utf-8")
    result = lab.import_text(text, filename="C:\\bench\\run 1.csv")
    dataset_id = result["dataset"]["id"]
    folder = lab.folder(dataset_id)
    assert sorted(path.name for path in folder.iterdir()) == [
        "dataset.json", "raw.csv", "sha256.json"]
    assert (folder / "raw.csv").read_bytes() == raw  # BOM and CRLF included
    digest = hashlib.sha256(raw).hexdigest()
    dataset = json.loads((folder / "dataset.json").read_text("utf-8"))
    assert dataset["raw"]["sha256"] == digest and dataset["raw"]["bytes"] == len(raw)
    assert (dataset["raw"]["originalFilename"], dataset["raw"]["bom"],
            dataset["raw"]["lineEndings"], dataset["raw"]["delimiter"]) == (
        "run 1.csv", True, "crlf", ",")
    assert dataset["importer"] == measurements.IMPORTER and dataset["importedAt"]
    assert dataset["fabricationApproved"] is False and dataset["scope"]
    # The process-profile and coupon file hashes at import time.
    process = hashlib.sha256((lab.root / "process" / "process-profile.json").read_bytes())
    coupon = hashlib.sha256((lab.root / "process" / "coupon.json").read_bytes())
    assert dataset["process"]["profileSha256"] == process.hexdigest()
    assert dataset["coupon"]["couponSha256"] == coupon.hexdigest()
    assert dataset["coupon"]["devices"][0] == {"id": "R01", "squares": 157.0}
    assert len(dataset["rows"]) == 5
    assert dataset["rows"][0]["normalised"] == {"value": 90.0, "uncertainty": 10.0, "unit": "ohm"}
    manifest = json.loads((folder / "sha256.json").read_text("utf-8"))
    assert manifest == {"raw.csv": digest, "dataset.json": hashlib.sha256(
        (folder / "dataset.json").read_bytes()).hexdigest()}
    # The record validates against the published schema.
    schema = json.loads((Path(measurements.__file__).resolve().parents[2] / "schemas" /
                         "measurement-dataset.schema.json").read_text("utf-8"))
    Draft202012Validator.check_schema(schema)
    assert not list(Draft202012Validator(schema).iter_errors(dataset))
    assert result["dataset"]["immutable"] is True and result["duplicateOf"] == []
    assert result["fabricationApproved"] is False


def test_nothing_rewrites_a_dataset_and_a_second_import_is_a_new_dataset(tmp_path: Path) -> None:
    lab = make_lab(tmp_path)
    first = lab.import_text(COMPARISON_CSV)["dataset"]["id"]
    folder = lab.folder(first)

    def snapshot() -> dict[str, tuple[bytes, int]]:
        return {path.name: (path.read_bytes(), path.stat().st_mtime_ns)
                for path in folder.iterdir()}

    before = snapshot()
    again = lab.import_text(COMPARISON_CSV)
    second = again["dataset"]["id"]
    assert second != first and again["duplicateOf"] == [first]
    assert again["dataset"]["duplicateOf"] == [first]
    assert snapshot() == before  # importing the same file again did not touch the first dataset
    assert lab.folder(second).is_dir()
    assert (lab.folder(second) / "raw.csv").read_bytes() == (folder / "raw.csv").read_bytes()
    # Reading, listing, comparing (twice), validating and downloading never write the dataset.
    listing = lab.get("measurements").json()
    assert [item["id"] for item in listing["datasets"]] == [second, first]  # newest first
    lab.get(f"measurements/{first}")
    lab.get(f"measurements/{first}/raw")
    lab.post("measurements/validate", csvText=COMPARISON_CSV)
    lab.post("measurements/compare", datasetId=first)
    lab.post("measurements/compare", datasetId=first)
    after = snapshot()
    for name, content in before.items():
        assert after[name] == content, name
    assert sorted(set(after) - set(before)) == [
        name for name in sorted(after) if name.startswith("fit-")]
    assert len(set(after) - set(before)) == 1  # one fit record, not one per comparison


def test_comparison_numbers_against_hand_computed_values(tmp_path: Path) -> None:
    lab = make_lab(tmp_path, sheet=2.0)
    dataset_id = lab.import_text(COMPARISON_CSV)["dataset"]["id"]
    result = lab.post("measurements/compare", datasetId=dataset_id).json()
    assert result["status"] == "compared" and result["estimate"]["available"] is True
    assert result["fabricationApproved"] is False
    by_row = {(row["deviceId"], row["sampleId"]): row for row in result["rows"]}
    first = by_row[("R07", "S1")]
    assert (first["squares"], first["measured"], first["estimated"]) == (40, 90.0, 80.0)
    assert (first["residual"], first["relative"], first["residualInSigma"]) == (
        10.0, 0.125, 1.0)
    assert first["estimateBasis"]["kind"] == "coupon-device"
    assert first["estimateBasis"]["source"] == "Teaching assumption"
    expected = {"R04": (-18.0, -18 / 158, -1.8), "R05": (10.0, 10 / 290, 1.0),
                "R01": (16.0, 16 / 314, 1.6)}
    for device, (residual, relative, in_sigma) in expected.items():
        row = by_row[(device, "S1")]
        assert row["residual"] == pytest.approx(residual)
        assert row["relative"] == pytest.approx(relative)
        assert row["residualInSigma"] == pytest.approx(in_sigma)
    # One entry per device: R07 has a replicate, so its two readings are combined with
    # weights 1/sigma^2: mean (90 + 94) / 2 = 92 +- 10 / sqrt(2); estimate 80.
    devices = {item["deviceId"]: item for item in result["devices"]}
    assert sorted(devices) == ["R01", "R04", "R05", "R07"]
    r07 = devices["R07"]
    assert r07["n"] == 2 and r07["measuredOhm"] == pytest.approx(92.0)
    assert r07["uncertaintyOhm"] == pytest.approx(10 / math.sqrt(2))
    assert r07["residualOhm"] == pytest.approx(12.0)
    assert r07["residualInSigma"] == pytest.approx(12 / (10 / math.sqrt(2)))
    assert devices["R04"]["n"] == 1 and devices["R04"]["measuredOhm"] == 140.0
    # The fit: sum(sR) = 40*90 + 40*94 + 79*140 + 145*300 + 157*330 = 113730,
    # sum(s^2) = 1600 + 1600 + 6241 + 21025 + 24649 = 55115.
    fit = result["fit"]["result"]
    assert fit["sheetResistanceOhmSq"] == pytest.approx(113730 / 55115)
    assert fit["standardErrorOhmSq"] == pytest.approx(10 / math.sqrt(55115))
    assert fit["pointCount"] == 5 and fit["degreesOfFreedom"] == 4
    chi2 = (235436 - 113730**2 / 55115) / 100  # (sum R^2 - Rs sum sR) / sigma^2
    assert fit["chiSquared"] == pytest.approx(chi2)
    assert fit["reducedChiSquared"] == pytest.approx(chi2 / 4)
    assert fit["standardErrorWithScatterOhmSq"] == pytest.approx(
        10 / math.sqrt(55115) * math.sqrt(max(1.0, chi2 / 4)))
    assert not any(row["outlier"] for row in result["rows"])
    assert any("contact" in note["text"] and "lead" in note["text"]
               for note in result["caveats"] if note["id"] == "two_terminal")


def test_the_fit_record_is_saved_beside_the_dataset_once_and_never_in_the_profile(
        tmp_path: Path) -> None:
    lab = make_lab(tmp_path)
    dataset_id = lab.import_text(COMPARISON_CSV)["dataset"]["id"]
    profile_before = (lab.root / "process" / "process-profile.json").read_bytes()
    first = lab.post("measurements/compare", datasetId=dataset_id).json()["fit"]
    record = lab.folder(dataset_id) / f"{first['id']}.json"
    assert first["savedNow"] is True and first["path"].endswith(f"{dataset_id}/{first['id']}.json")
    saved = json.loads(record.read_text("utf-8"))
    assert saved["datasetId"] == dataset_id and saved["kind"] == "sheet-resistance-fit"
    assert saved["fabricationApproved"] is False and "path" not in saved
    schema = json.loads((Path(measurements.__file__).resolve().parents[2] / "schemas" /
                         "measurement-dataset.schema.json").read_text("utf-8"))
    checker = Draft202012Validator({"$ref": "#/$defs/fitRecord", "$defs": schema["$defs"]})
    assert not list(checker.iter_errors(saved))
    stamp = record.stat().st_mtime_ns
    content = record.read_bytes()
    second = lab.post("measurements/compare", datasetId=dataset_id).json()["fit"]
    assert second["id"] == first["id"] and second["savedNow"] is False
    assert record.read_bytes() == content and record.stat().st_mtime_ns == stamp
    # The profile was not touched by a comparison.
    assert (lab.root / "process" / "process-profile.json").read_bytes() == profile_before
    assert "fit from dataset" not in profile_before.decode("utf-8")
    # A fit record that was changed is not rewritten and not trusted.
    saved["result"]["sheetResistanceOhmSq"] = 9.0
    record.write_text(json.dumps(saved), encoding="utf-8")
    broken = lab.post("measurements/compare", datasetId=dataset_id)
    assert broken.status_code == 400 and "no longer matches" in broken.json()["detail"]


def test_long_answers_are_cut_but_every_number_uses_every_row(tmp_path: Path) -> None:
    lab = make_lab(tmp_path)
    dataset_id = lab.import_text(COMPARISON_CSV)["dataset"]["id"]
    cut = lab.post("measurements/compare", datasetId=dataset_id, rowLimit=2).json()
    assert len(cut["rows"]) == 2 and cut["rowsTotal"] == 5 and cut["rowsTruncated"] is True
    assert len(cut["fit"]["points"]) == 2 and cut["fit"]["pointsTruncated"] is True
    assert cut["fit"]["result"]["pointCount"] == 5  # the fit still used all five
    assert cut["fit"]["result"]["sheetResistanceOhmSq"] == pytest.approx(113730 / 55115)
    assert len(cut["devices"]) == 4  # the per-device summary is never cut
    full = lab.post("measurements/compare", datasetId=dataset_id).json()
    assert full["rowsTruncated"] is False and "pointsTruncated" not in full["fit"]
    assert len(full["rows"]) == 5 and len(full["fit"]["points"]) == 5
    saved = json.loads((lab.folder(dataset_id) / f"{full['fit']['id']}.json").read_text("utf-8"))
    assert len(saved["points"]) == 5  # the record on disk is complete
    assert lab.post("measurements/compare", datasetId=dataset_id, rowLimit=0).status_code == 422


def test_an_outlier_is_flagged_not_removed(tmp_path: Path) -> None:
    lab = make_lab(tmp_path)
    text = csv_text(line("R07", "90"), line("R04", "140"), line("R05", "300"),
                    line("R01", "330"), line("R09", "400"))  # R09 should read about 216
    result = lab.post("measurements/compare", datasetId=lab.import_text(text)["dataset"]["id"]
                      ).json()
    flagged = [row["deviceId"] for row in result["rows"] if row["outlier"]]
    assert flagged == ["R09"] and result["fit"]["result"]["pointCount"] == 5
    far = [row["deviceId"] for row in result["rows"] if row["farFromEstimate"]]
    assert far == ["R09"]  # |residual| = 184 ohm = 18.4 sigma; the others are under 3 sigma
    assert [item["deviceId"] for item in result["devices"] if item["outlier"]] == ["R09"]


def test_replicate_readings_that_disagree_are_called_out_with_their_real_spread(
        tmp_path: Path) -> None:
    lab = make_lab(tmp_path)
    text = csv_text(
        line("R07", "90", sigma="1"), line("R07", "130", sigma="1", sample="S2"),  # 40 sigma apart
        line("R04", "140"), line("R04", "142", sample="S2", instrument="DMM-2"),  # they agree
        line("R05", "300"))  # a single reading
    result = lab.post("measurements/compare", datasetId=lab.import_text(text)["dataset"]["id"]
                      ).json()
    devices = {item["deviceId"]: item for item in result["devices"]}
    r07 = devices["R07"]
    assert r07["measuredOhm"] == pytest.approx(110.0)
    assert r07["uncertaintyOhm"] == pytest.approx(1 / math.sqrt(2))
    # (90 - 110) / 1 = -20 and (130 - 110) / 1 = +20: chi^2 = 800 on one degree of freedom, so
    # the reduced chi^2 is 800 and the uncertainty inflated by the scatter is
    # (1 / sqrt 2) x sqrt(800) = 20: the 0.71 ohm above would claim far more than the data say.
    assert r07["reducedChiSquared"] == pytest.approx(800.0)
    assert r07["uncertaintyWithScatterOhm"] == pytest.approx(20.0)
    assert r07["largestReplicateResidualInSigma"] == pytest.approx(20.0)
    assert r07["replicatesDisagree"] is True and r07["samples"] == ["S1", "S2"]
    assert r07["residualOhm"] == pytest.approx(30.0)  # 110 - 2 x 40
    r04 = devices["R04"]
    # 140 and 142 (+-10): mean 141, standardised -0.1 and +0.1, chi^2 = 0.02. They scatter less
    # than stated, and the uncertainty is never deflated: it stays 10 / sqrt(2).
    assert r04["measuredOhm"] == pytest.approx(141.0)
    assert r04["reducedChiSquared"] == pytest.approx(0.02)
    assert r04["uncertaintyWithScatterOhm"] == pytest.approx(10 / math.sqrt(2))
    assert r04["replicatesDisagree"] is False and r04["instruments"] == ["DMM-1", "DMM-2"]
    r05 = devices["R05"]
    assert (r05["reducedChiSquared"], r05["uncertaintyWithScatterOhm"],
            r05["largestReplicateResidualInSigma"]) == (None, None, None)
    assert r05["replicatesDisagree"] is False and r05["samples"] == ["S1"]
    notes = {note["id"]: note["text"] for note in result["caveats"]}
    assert "R07 (20.0 sigma)" in notes["replicates_disagree"]
    assert "R04" not in notes["replicates_disagree"]
    assert "R07" in notes["samples_combined"] and "R04" in notes["samples_combined"]
    assert "R05" not in notes["samples_combined"] and "DMM-2" in notes["samples_combined"]
    assert "taken as exact" in notes["exploratory"]
    # Nothing to say when every device has one reading.
    single = lab.post("measurements/compare", datasetId=lab.import_text(
        csv_text(line("R05", "300"))).get("dataset")["id"]).json()
    assert {"replicates_disagree", "samples_combined"}.isdisjoint(
        note["id"] for note in single["caveats"])


def test_without_any_sheet_resistance_the_comparison_says_so_and_still_fits(
        tmp_path: Path) -> None:
    lab = make_lab(tmp_path, sheet=None)
    dataset_id = lab.import_text(COMPARISON_CSV)["dataset"]["id"]
    result = lab.post("measurements/compare", datasetId=dataset_id).json()
    assert result["status"] == "no_estimate" and result["estimate"]["available"] is False
    assert "no estimate to compare" in result["estimate"]["message"].lower()
    assert all(row["estimated"] is None and row["residual"] is None and row["relative"] is None
               and row["residualInSigma"] is None for row in result["rows"])
    assert all(item["estimatedOhm"] is None for item in result["devices"])
    # The fit needs the data and the geometry only: nothing is invented, nothing is hidden.
    assert result["fit"]["result"]["sheetResistanceOhmSq"] == pytest.approx(113730 / 55115)


def test_the_profile_fact_is_the_estimate_when_the_coupon_records_none(tmp_path: Path) -> None:
    lab = make_lab(tmp_path, sheet=None)
    dataset_id = lab.import_text(COMPARISON_CSV)["dataset"]["id"]
    profile = lab.profile()
    material = profile["profile"]["materials"][0]
    sheet = next(item for item in material["properties"]
                 if item["name"] == "sheet_resistance_ohm_sq")
    sheet.update(value=2.5, status="assumed", source="Teaching assumption", unit="ohm/sq")
    profile["profile"]["revision"] = "0.2.0"
    saved = lab.main.put("/api/v1/microfabrication/profile", json={
        "descriptorPath": lab.path, "profile": profile["profile"],
        "expectedSha256": profile["sha256"]})
    assert saved.status_code == 200, saved.text
    result = lab.post("measurements/compare", datasetId=dataset_id).json()
    assert result["status"] == "compared"
    row = next(item for item in result["rows"] if item["deviceId"] == "R07"
               and item["sampleId"] == "S1")
    assert row["estimated"] == pytest.approx(2.5 * 40)
    assert row["estimateBasis"]["kind"] == "process-profile"
    assert row["estimateBasis"]["materialId"] == "sensor-metal"
    assert result["changedSinceImport"]["profile"] is True
    # A coupon device's own sheet resistance outranks the material fact.
    def own_value(spec: dict) -> None:
        for item in spec["devices"]:
            item["device"].update(sheetResistanceOhm=3.0, sheetSource="Bench note")

    lab.save_coupon(own_value)
    again = lab.post("measurements/compare", datasetId=dataset_id).json()
    row = next(item for item in again["rows"] if item["deviceId"] == "R07"
               and item["sampleId"] == "S1")
    assert row["estimated"] == pytest.approx(3.0 * 40)
    assert row["estimateBasis"]["kind"] == "coupon-device"


def test_several_materials_with_a_sheet_resistance_need_a_choice(tmp_path: Path) -> None:
    lab = make_lab(tmp_path, sheet=None)
    dataset_id = lab.import_text(COMPARISON_CSV)["dataset"]["id"]
    state = lab.profile()
    profile = state["profile"]
    second = copy.deepcopy(profile["materials"][0])
    second["id"] = "adhesion-layer"
    for material, value in ((profile["materials"][0], 2.0), (second, 5.0)):
        sheet = next(item for item in material["properties"]
                     if item["name"] == "sheet_resistance_ohm_sq")
        sheet.update(value=value, status="assumed", source="Teaching assumption")
    profile["materials"].append(second)
    profile["revision"] = "0.2.0"
    assert lab.main.put("/api/v1/microfabrication/profile", json={
        "descriptorPath": lab.path, "profile": profile,
        "expectedSha256": state["sha256"]}).status_code == 200
    ambiguous = lab.post("measurements/compare", datasetId=dataset_id).json()
    assert ambiguous["status"] == "no_estimate"
    assert ambiguous["estimate"]["ambiguousMaterials"] == ["sensor-metal", "adhesion-layer"]
    assert "materialId" in ambiguous["estimate"]["message"]
    chosen = lab.post("measurements/compare", datasetId=dataset_id,
                      materialId="adhesion-layer").json()
    row = next(item for item in chosen["rows"] if item["deviceId"] == "R07")
    assert chosen["status"] == "compared" and row["estimated"] == pytest.approx(5.0 * 40)
    missing = lab.post("measurements/compare", datasetId=dataset_id, materialId="nope")
    assert missing.status_code == 400 and "nope" in missing.json()["detail"]


def test_sheet_resistance_rows_compare_against_the_sheet_resistance_itself(
        tmp_path: Path) -> None:
    lab = make_lab(tmp_path)
    text = csv_text(line("R01", "330"), line("R01", "2.1", unit="ohm", sigma="0.05",
                                              quantity="sheet_resistance", instrument="4pp"),
                    line("R02", "0.4", unit="V", sigma="0.01", quantity="voltage"))
    result = lab.post("measurements/compare", datasetId=lab.import_text(text)["dataset"]["id"]
                      ).json()
    direct = result["sheetResistanceRows"][0]
    assert (direct["unit"], direct["squares"], direct["estimated"]) == ("ohm/sq", 1.0, 2.0)
    assert direct["residual"] == pytest.approx(0.1)
    assert direct["residualInSigma"] == pytest.approx(2.0)
    assert result["fit"]["result"]["pointCount"] == 1  # two-terminal resistance rows only
    assert result["notCompared"] == {"voltage": 1}
    assert any(note["id"] == "not_compared" for note in result["caveats"])
    assert all(item["quantity"] != "voltage" for item in result["rows"])


# --------------------------------------------------------------------------------- adoption


def test_adopting_a_fit_records_an_assumed_fact_through_the_profile_save(tmp_path: Path) -> None:
    lab = make_lab(tmp_path)
    dataset_id = lab.import_text(COMPARISON_CSV)["dataset"]["id"]
    fit = lab.post("measurements/compare", datasetId=dataset_id).json()["fit"]
    before = lab.profile()
    profile_path = lab.root / "process" / "process-profile.json"
    stale = lab.post("measurements/adopt-fit", datasetId=dataset_id, fitId=fit["id"],
                     expectedSha256="0" * 64)
    assert stale.status_code == 400 and "changed on disk" in stale.json()["detail"]
    wrong = lab.post("measurements/adopt-fit", datasetId=dataset_id, fitId="fit-000000000000",
                     expectedSha256=before["sha256"])
    assert wrong.status_code == 400 and "out of date" in wrong.json()["detail"]
    for bad in ("../x", "fit-1", ""):
        assert lab.post("measurements/adopt-fit", datasetId=dataset_id, fitId=bad,
                        expectedSha256=before["sha256"]).status_code == 400
    assert hashlib.sha256(profile_path.read_bytes()).hexdigest() == before["sha256"]

    dataset_files = {path.name: path.read_bytes() for path in lab.folder(dataset_id).iterdir()}
    adopted = lab.post("measurements/adopt-fit", datasetId=dataset_id, fitId=fit["id"],
                       expectedSha256=before["sha256"])
    assert adopted.status_code == 200, adopted.text
    body = adopted.json()
    fact = body["adopted"]["fact"]
    assert fact["name"] == "sheet_resistance_ohm_sq" and fact["unit"] == "ohm/sq"
    assert fact["status"] == "assumed"  # never confirmed
    assert fact["source"] == f"fit from dataset {dataset_id}"
    assert fact["value"] == pytest.approx(113730 / 55115)
    assert "contact" in fact["note"] and fit["id"] in fact["note"]
    assert body["adopted"]["materialId"] == "sensor-metal" and body["fabricationApproved"] is False
    assert body["profile"]["revision"] == "0.1.1" == body["adopted"]["revision"]
    saved = json.loads(profile_path.read_text("utf-8"))
    material = saved["materials"][0]
    stored = next(item for item in material["properties"]
                  if item["name"] == "sheet_resistance_ohm_sq")
    assert stored == fact and body["counts"]["confirmed"] == 0
    # Everything else in the profile is as it was; the other six facts are still unknown.
    expected = copy.deepcopy(before["profile"])
    expected["revision"] = "0.1.1"
    next(item for item in expected["materials"][0]["properties"]
         if item["name"] == "sheet_resistance_ohm_sq").update(fact)
    assert saved == expected
    assert sum(item["status"] == "unknown" for item in material["properties"]) == 6
    # The dataset and its fit record were not changed by adopting.
    for name, content in dataset_files.items():
        assert (lab.folder(dataset_id) / name).read_bytes() == content
    # The same expected hash is now stale: a second adoption must reload first.
    again = lab.post("measurements/adopt-fit", datasetId=dataset_id, fitId=fit["id"],
                     expectedSha256=before["sha256"])
    assert again.status_code == 400 and "changed on disk" in again.json()["detail"]
    # Comparing again with the adopted value flags the circularity.
    def no_own_value(spec: dict) -> None:
        for item in spec["devices"]:
            item["device"].update(sheetResistanceOhm=None, sheetSource="")

    lab.save_coupon(no_own_value)
    after = lab.post("measurements/compare", datasetId=dataset_id).json()
    assert after["estimate"]["fromThisDataset"] is True
    assert any(note["id"] == "circular_estimate" for note in after["caveats"])
    assert after["fit"]["id"] == fit["id"]  # the same data and geometry: the same fit record


def test_a_confirmed_value_is_never_replaced_by_a_fit(tmp_path: Path) -> None:
    lab = make_lab(tmp_path)
    dataset_id = lab.import_text(COMPARISON_CSV)["dataset"]["id"]
    fit = lab.post("measurements/compare", datasetId=dataset_id).json()["fit"]
    state = lab.profile()
    profile = state["profile"]
    sheet = next(item for item in profile["materials"][0]["properties"]
                 if item["name"] == "sheet_resistance_ohm_sq")
    sheet.update(value=1.9, status="confirmed", source="Lab certificate 42 (test fixture)")
    profile["revision"] = "0.2.0"
    confirmed = lab.main.put("/api/v1/microfabrication/profile", json={
        "descriptorPath": lab.path, "profile": profile,
        "expectedSha256": state["sha256"]}).json()
    before = (lab.root / "process" / "process-profile.json").read_bytes()
    refused = lab.post("measurements/adopt-fit", datasetId=dataset_id, fitId=fit["id"],
                       expectedSha256=confirmed["sha256"])
    assert refused.status_code == 400 and "confirmed" in refused.json()["detail"]
    assert "Lab certificate 42" in refused.json()["detail"]
    assert (lab.root / "process" / "process-profile.json").read_bytes() == before


def test_adopting_names_the_material_when_the_profile_has_several(tmp_path: Path) -> None:
    lab = make_lab(tmp_path)
    dataset_id = lab.import_text(COMPARISON_CSV)["dataset"]["id"]
    fit = lab.post("measurements/compare", datasetId=dataset_id).json()["fit"]
    state = lab.profile()
    profile = state["profile"]
    second = copy.deepcopy(profile["materials"][0])
    second["id"] = "adhesion-layer"
    profile["materials"].append(second)
    profile["revision"] = "0.2.0"
    saved = lab.main.put("/api/v1/microfabrication/profile", json={
        "descriptorPath": lab.path, "profile": profile,
        "expectedSha256": state["sha256"]}).json()
    ambiguous = lab.post("measurements/adopt-fit", datasetId=dataset_id, fitId=fit["id"],
                         expectedSha256=saved["sha256"])
    assert ambiguous.status_code == 400 and "materialId" in ambiguous.json()["detail"]
    ok = lab.post("measurements/adopt-fit", datasetId=dataset_id, fitId=fit["id"],
                  expectedSha256=saved["sha256"], materialId="adhesion-layer", revision="1.0.0")
    assert ok.status_code == 200 and ok.json()["adopted"]["materialId"] == "adhesion-layer"
    assert ok.json()["profile"]["revision"] == "1.0.0"
    materials = {item["id"]: item for item in ok.json()["profile"]["materials"]}
    first_sheet = next(p for p in materials["sensor-metal"]["properties"]
                       if p["name"] == "sheet_resistance_ohm_sq")
    assert first_sheet["status"] == "unknown"  # only the chosen material changed


# ---------------------------------------------------------------- integrity and staleness


def test_a_dataset_changed_after_import_is_refused_as_evidence(tmp_path: Path) -> None:
    lab = make_lab(tmp_path)
    dataset_id = lab.import_text(COMPARISON_CSV)["dataset"]["id"]
    fit = lab.post("measurements/compare", datasetId=dataset_id).json()["fit"]
    raw = lab.folder(dataset_id) / "raw.csv"
    original = raw.read_bytes()
    raw.write_bytes(original.replace(b"330", b"331"))
    listed = lab.get("measurements").json()["datasets"][0]
    assert listed["integrity"]["ok"] is False
    assert "raw.csv" in listed["integrity"]["problems"][0]
    shown = lab.get(f"measurements/{dataset_id}").json()
    assert shown["integrity"]["ok"] is False and shown["rowsTotal"] == 5  # visible, not hidden
    for route, body in (("measurements/compare", {"datasetId": dataset_id}),
                        ("measurements/adopt-fit", {
                            "datasetId": dataset_id, "fitId": fit["id"],
                            "expectedSha256": lab.profile()["sha256"]})):
        refused = lab.post(route, **body)
        assert refused.status_code == 400 and "integrity" in refused.json()["detail"]
        assert "import the original file again" in refused.json()["detail"].lower()
    downloaded = lab.get(f"measurements/{dataset_id}/raw")
    assert downloaded.headers["X-Dataset-Integrity"] == "failed"
    assert downloaded.content == original.replace(b"330", b"331")
    raw.write_bytes(original)
    assert lab.get("measurements").json()["datasets"][0]["integrity"]["ok"] is True
    # The parsed record is covered too, and a missing manifest is reported, not ignored.
    parsed = lab.folder(dataset_id) / "dataset.json"
    parsed_original = parsed.read_bytes()
    parsed.write_bytes(parsed_original.replace(b'"value": 330.0', b'"value": 335.0', 1))
    assert "dataset.json" in lab.get("measurements").json()["datasets"][0][
        "integrity"]["problems"][0]
    parsed.write_bytes(parsed_original)
    (lab.folder(dataset_id) / "sha256.json").unlink()
    broken = lab.get("measurements").json()["datasets"][0]
    assert broken["integrity"]["ok"] is False


def test_an_incomplete_dataset_folder_is_listed_as_a_problem_not_hidden(tmp_path: Path) -> None:
    lab = make_lab(tmp_path)
    good = lab.import_text(COMPARISON_CSV)["dataset"]["id"]
    crashed = lab.root / ".wafersmith" / "measurements" / "meas-0123456789ab"
    crashed.mkdir()
    (crashed / "raw.csv").write_bytes(b"device_id\r\n")
    listing = lab.get("measurements").json()
    assert [item["id"] for item in listing["datasets"]] == [good]
    assert listing["problems"][0]["id"] == "meas-0123456789ab"
    assert lab.get("measurements/meas-0123456789ab").status_code == 400


def test_a_failed_write_leaves_no_half_dataset(tmp_path: Path, monkeypatch) -> None:
    lab = make_lab(tmp_path)
    original = measurements._write_new

    def flaky(path: Path, data: bytes) -> None:
        if path.name == "dataset.json":
            raise OSError("disk full (test)")
        original(path, data)

    monkeypatch.setattr(measurements, "_write_new", flaky)
    failed = lab.post("measurements/import", csvText=COMPARISON_CSV)
    assert failed.status_code == 400 and "disk full" in failed.json()["detail"]
    store = lab.root / ".wafersmith" / "measurements"
    assert not store.exists() or list(store.iterdir()) == []
    monkeypatch.setattr(measurements, "_write_new", original)
    assert lab.import_text(COMPARISON_CSV)["dataset"]["id"]


def test_a_coupon_changed_after_the_import_is_reported_by_the_comparison(tmp_path: Path) -> None:
    lab = make_lab(tmp_path)
    dataset_id = lab.import_text(COMPARISON_CSV)["dataset"]["id"]
    quiet = lab.post("measurements/compare", datasetId=dataset_id).json()
    assert quiet["changedSinceImport"] == {"coupon": False, "profile": False, "squares": []}
    assert not any(note["id"] == "changed_since_import" for note in quiet["caveats"])

    def widen(spec: dict) -> None:
        spec["devices"][0]["device"]["widthUm"] = 6  # R01: 157 squares become (785 + 1)/6

    lab.save_coupon(widen)
    result = lab.post("measurements/compare", datasetId=dataset_id).json()
    assert result["changedSinceImport"]["coupon"] is True
    assert result["changedSinceImport"]["squares"] == ["R01"]
    ids = {note["id"] for note in result["caveats"]}
    assert {"changed_since_import", "squares_changed"} <= ids
    r01 = next(item for item in result["rows"] if item["deviceId"] == "R01")
    assert r01["squares"] == pytest.approx((2 * 300 + 26 + 160) / 6)  # the current coupon
    assert result["fit"]["id"] != quiet["fit"]["id"]  # other geometry, another fit record
    assert len(list(lab.folder(dataset_id).glob("fit-*.json"))) == 2  # the old one is kept


def test_a_device_that_left_the_coupon_is_not_compared_or_fitted(tmp_path: Path) -> None:
    lab = make_lab(tmp_path)
    dataset_id = lab.import_text(COMPARISON_CSV)["dataset"]["id"]

    def drop(spec: dict) -> None:
        spec["devices"] = [item for item in spec["devices"] if item["id"] != "R01"]

    lab.save_coupon(drop)
    result = lab.post("measurements/compare", datasetId=dataset_id).json()
    gone = next(item for item in result["rows"] if item["deviceId"] == "R01")
    assert gone["estimated"] is None and "not in the current coupon" in gone["note"]
    assert result["fit"]["result"]["pointCount"] == 4  # R01 left out of the fit
    assert "R01" not in [item["deviceId"] for item in result["devices"]]


# ---------------------------------------------------------------------- routes and refusals


def test_a_rejected_import_lists_every_problem_and_writes_nothing(tmp_path: Path) -> None:
    lab = make_lab(tmp_path)
    text = csv_text(line("R01", "nan"), line("R02", "5", unit="x"), line("R99", "5"))
    response = lab.post("measurements/import", csvText=text)
    assert response.status_code == 400
    body = response.json()
    assert "not imported" in body["detail"] and "R99" in body["detail"]
    assert body["problemCount"] == 3 and len(body["problems"]) == 3
    assert {item["code"] for item in body["problems"]} == {
        "non_finite", "bad_unit", "unknown_device"}
    assert not (lab.root / ".wafersmith" / "measurements").exists()


def test_validate_is_a_dry_run_with_the_same_verdict(tmp_path: Path) -> None:
    lab = make_lab(tmp_path)
    ok = lab.post("measurements/validate", csvText=COMPARISON_CSV).json()
    assert ok["ok"] is True and ok["rowsChecked"] == 5 and ok["problems"] == []
    assert ok["summary"]["devices"] == ["R01", "R04", "R05", "R07"]
    bad = lab.post("measurements/validate", csvText=csv_text(line("R01", "-1"))).json()
    assert bad["ok"] is False and bad["problems"][0]["line"] == 2 and "Nothing" in bad["message"]
    assert not (lab.root / ".wafersmith" / "measurements").exists()
    first = lab.import_text(COMPARISON_CSV)["dataset"]["id"]
    again = lab.post("measurements/validate", csvText=COMPARISON_CSV).json()
    assert again["duplicateOf"] == [first]


def test_import_needs_a_profile_and_a_saved_coupon_and_says_what_to_do(tmp_path: Path) -> None:
    main = TestClient(app)
    api = FastAPI()
    api.include_router(build_router(ProjectService()))
    client = TestClient(api)
    project = main.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Bare", "template": "empty"}).json()
    path = project["descriptorPath"]
    body = {"descriptorPath": path, "csvText": COMPARISON_CSV}
    no_profile = client.post("/api/v1/microfabrication/measurements/import", json=body)
    assert no_profile.status_code == 400 and "process profile" in no_profile.json()["detail"]
    main.post("/api/v1/microfabrication/profile", json={"descriptorPath": path})
    no_coupon = client.post("/api/v1/microfabrication/measurements/import", json=body)
    assert no_coupon.status_code == 400 and "Save the test coupon" in no_coupon.json()["detail"]
    listed = client.get("/api/v1/microfabrication/measurements", params={"descriptorPath": path})
    assert listed.status_code == 200 and listed.json()["datasets"] == []


def test_csv_files_are_read_only_from_inside_the_project(tmp_path: Path) -> None:
    lab = make_lab(tmp_path)
    (lab.root / "data").mkdir()
    (lab.root / "data" / "bench.csv").write_bytes(COMPARISON_CSV.encode("utf-8"))
    outside = tmp_path / "outside.csv"
    outside.write_bytes(COMPARISON_CSV.encode("utf-8"))
    ok = lab.post("measurements/import", csvPath="data/bench.csv")
    assert ok.status_code == 200, ok.text
    dataset = ok.json()["dataset"]
    assert dataset["originalFilename"] == "bench.csv"
    assert (lab.folder(dataset["id"]) / "raw.csv").read_bytes() == COMPARISON_CSV.encode("utf-8")
    for path in ("../outside.csv", str(outside), "data/missing.csv", "data", "..\\outside.csv"):
        refused = lab.post("measurements/import", csvPath=path)
        assert refused.status_code == 400, path
    both = lab.post("measurements/import", csvPath="data/bench.csv", csvText="x")
    neither = lab.post("measurements/import")
    for response in (both, neither):
        assert response.status_code == 400 and "exactly one" in response.json()["detail"]


def test_dataset_ids_cannot_reach_other_folders(tmp_path: Path) -> None:
    lab = make_lab(tmp_path)
    lab.import_text(COMPARISON_CSV)
    for bad in ("..", "meas-../process", "process", "meas-XYZ", "meas-0123456789abc",
                "meas-0123456789ab", "%2e%2e"):
        for route in (f"measurements/{bad}", f"measurements/{bad}/raw"):
            assert lab.get(route).status_code in (400, 404), (route)
        assert lab.post("measurements/compare", datasetId=bad).status_code == 400


def test_a_damaged_record_with_matching_hashes_is_reported_not_a_server_error(
        tmp_path: Path) -> None:
    lab = make_lab(tmp_path)
    store = lab.root / ".wafersmith" / "measurements"
    for name, content in (("meas-0123456789ab", {"id": "meas-0123456789ab"}),
                          ("meas-0123456789ac", ["not", "an", "object"])):
        folder = store / name
        folder.mkdir(parents=True)
        raw = b"device_id\r\n"
        parsed = json.dumps(content).encode("utf-8")
        (folder / "raw.csv").write_bytes(raw)
        (folder / "dataset.json").write_bytes(parsed)
        (folder / "sha256.json").write_text(json.dumps({
            "raw.csv": hashlib.sha256(raw).hexdigest(),
            "dataset.json": hashlib.sha256(parsed).hexdigest()}), encoding="utf-8")
    good = lab.import_text(COMPARISON_CSV)["dataset"]["id"]
    listing = lab.get("measurements")
    assert listing.status_code == 200
    body = listing.json()
    assert [item["id"] for item in body["datasets"]] == [good]
    assert sorted(item["id"] for item in body["problems"]) == [
        "meas-0123456789ab", "meas-0123456789ac"]
    for name in ("meas-0123456789ab", "meas-0123456789ac"):
        assert lab.get(f"measurements/{name}").status_code == 400
        assert lab.post("measurements/compare", datasetId=name).status_code == 400


def test_the_raw_file_is_downloadable_byte_for_byte(tmp_path: Path) -> None:
    lab = make_lab(tmp_path)
    raw = COMPARISON_CSV.encode("utf-8")
    dataset_id = lab.import_text(COMPARISON_CSV)["dataset"]["id"]
    response = lab.get(f"measurements/{dataset_id}/raw")
    assert response.status_code == 200 and response.content == raw
    assert response.headers["X-Content-SHA256"] == hashlib.sha256(raw).hexdigest()
    assert response.headers["X-Dataset-Integrity"] == "ok"
    assert response.headers["content-type"].startswith("text/csv")


def test_rows_of_a_dataset_are_paged(tmp_path: Path) -> None:
    lab = make_lab(tmp_path)
    dataset_id = lab.import_text(COMPARISON_CSV)["dataset"]["id"]
    page = lab.get(f"measurements/{dataset_id}", offset=3, limit=5).json()
    assert page["rowsTotal"] == 5 and len(page["dataset"]["rows"]) == 2
    assert page["dataset"]["rows"][0]["deviceId"] == "R05" and page["offset"] == 3
    assert page["summary"]["rowCount"] == 5 and page["integrity"]["ok"] is True
    assert page["rawPath"].endswith(f"{dataset_id}/raw.csv")


def test_the_semicolon_decimal_comma_file_round_trips_through_an_import(tmp_path: Path) -> None:
    lab = make_lab(tmp_path)
    rows = [HEADER.replace(",", ";"),
            "R07;resistance;90,5;ohm;10;DMM;23,5;CAL;S1;;",
            "R04;resistance;140.25;ohm;10;DMM;23.5;CAL;S1;;"]
    text = "\n".join(rows) + "\n"
    result = lab.import_text(text, filename="de.csv")
    folder = lab.folder(result["dataset"]["id"])
    assert (folder / "raw.csv").read_bytes() == text.encode("utf-8")  # commas kept as written
    dataset = json.loads((folder / "dataset.json").read_text("utf-8"))
    assert dataset["raw"]["delimiter"] == ";" and dataset["raw"]["decimalComma"] is True
    assert [r["value"] for r in dataset["rows"]] == [90.5, 140.25]
    assert dataset["raw"]["lineEndings"] == "lf"


def test_property_catalogue_route_lists_names_units_and_plain_language(tmp_path: Path) -> None:
    lab = make_lab(tmp_path)
    body = lab.api.get("/api/v1/microfabrication/properties/catalogue").json()
    assert body["names"] == [
        "sheet_resistance_ohm_sq", "resistivity_ohm_m", "tcr_per_k",
        "thermal_conductivity_w_mk", "volumetric_heat_capacity_j_m3k", "density_kg_m3",
        "thickness_tolerance_nm"]
    assert body["statuses"] == ["unknown", "assumed", "confirmed"]
    tcr = next(item for item in body["properties"] if item["name"] == "tcr_per_k")
    assert tcr["allowsNegative"] is True and tcr["canonicalUnit"] == "1/K"
    assert {unit["unit"] for unit in tcr["units"]} == {"1/K", "ppm/K", "%/K"}
    assert all(item["label"] and item["description"] for item in body["properties"])
