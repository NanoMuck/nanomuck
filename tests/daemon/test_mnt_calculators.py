"""MNT milestone 1 calculators and the registry rules.

A missing input is named and never filled in. Expected numbers are hand calculations, with the
arithmetic next to the assertion."""

from __future__ import annotations

import math
import re
from pathlib import Path

import pytest
from nanomuckd.mnt import calculators, materials, registry, table_text

M1 = [
    "film-sheet-resistance",
    "film-resistor-design",
    "film-tcr",
    "film-deposition-time",
    "oxidation-deal-grove",
    "diffusion-junction-depth",
    "stress-stoney",
    "stress-thermal-mismatch",
    "vacuum-mean-free-path",
    "vacuum-pump-down",
]


@pytest.mark.parametrize("calculator_id", M1)
def test_every_known_answer_example_passes(calculator_id: str) -> None:
    results = registry.check_examples(calculator_id)
    assert results, "every M1 calculator has at least one example"
    assert all(item["passed"] for item in results), results


def test_every_registered_calculator_has_formula_limits_sources_and_examples() -> None:
    catalogue = registry.catalogue()
    assert catalogue["fabricationApproved"] is False
    for calc in catalogue["calculators"]:
        assert calc["formula"] and calc["limits"] and calc["sources"], calc["id"]
        assert calc["examples"], f"{calc['id']} has no known-answer example"


def test_all_examples_of_all_modules_pass() -> None:
    failures = []
    for calc in registry.catalogue()["calculators"]:
        for result in registry.check_examples(calc["id"]):
            if not result["passed"]:
                failures.append((calc["id"], result))
    assert not failures, failures


def test_missing_inputs_are_named_and_nothing_is_filled_in() -> None:
    with pytest.raises(registry.MissingInputs) as caught:
        registry.run("film-sheet-resistance", {"resistivity_uohm_cm": 2.65, "length_um": 10})
    assert set(caught.value.missing) == {"thickness_nm", "width_um"}
    assert "Film thickness" in str(caught.value)


def test_a_decimal_comma_is_refused_as_ambiguous() -> None:
    with pytest.raises(registry.CalculatorError, match="decimal point"):
        registry.run(
            "vacuum-pump-down",
            {"volume_l": "1,000", "speed_l_s": 10, "start_mbar": 1000, "end_mbar": 1},
        )


def test_a_decimal_comma_is_read_as_a_point() -> None:
    pump = {"volume_l": 10.5, "speed_l_s": 10, "start_mbar": 1000, "end_mbar": 1}
    typed = registry.run("vacuum-pump-down", pump | {"volume_l": "10,5", "end_mbar": "10^0"})
    assert typed == registry.run("vacuum-pump-down", pump)
    for wrong, words in (("1.234,5", "Chamber volume.*more than one separator"),
                         ("about 5", 'Chamber volume.*"about 5" is not a number')):
        with pytest.raises(registry.CalculatorError, match=words):
            registry.run("vacuum-pump-down", pump | {"volume_l": wrong})


def test_unknown_inputs_and_out_of_range_values_are_refused() -> None:
    with pytest.raises(registry.CalculatorError, match="unknown inputs"):
        registry.run(
            "vacuum-pump-down",
            {"volume_l": 1, "speed_l_s": 1, "start_mbar": 10, "end_mbar": 1, "colour": 3},
        )
    with pytest.raises(registry.CalculatorError, match="greater than 0"):
        registry.run(
            "film-sheet-resistance",
            {"resistivity_uohm_cm": 2.65, "thickness_nm": 0, "length_um": 1, "width_um": 1},
        )


def test_every_output_is_labelled_formula() -> None:
    answer = registry.run(
        "stress-stoney",
        {"biaxial_modulus_gpa": 180.5, "substrate_um": 525, "film_nm": 500, "radius_after_m": 50},
    )
    assert answer["label"] == "formula"
    assert all(item["valueLabel"] == "formula" for item in answer["outputs"])


def test_oxidation_time_and_thickness_are_inverse() -> None:
    hours = calculators.deal_grove_time("wet", "100", 1100, 1.0, 0.1)
    grown = calculators.deal_grove("wet", "100", 1100, hours, 0.1)["thickness_um"]
    assert grown == pytest.approx(1.0, rel=1e-12)


def test_wet_oxidation_is_faster_than_dry_and_111_faster_than_100() -> None:
    dry = calculators.deal_grove("dry", "100", 1000, 1)["thickness_um"]
    wet = calculators.deal_grove("wet", "100", 1000, 1)["thickness_um"]
    o111 = calculators.deal_grove("dry", "111", 1000, 1)["thickness_um"]
    assert wet > 5 * dry and o111 > dry


@pytest.mark.parametrize(
    "dopant, two_or_three_terms, one_term",
    [
        # kT = 8.617333e-5 eV/K · 1273.15 K = 0.109713 eV. First number: sum over the charge states
        # (Plummer, Deal and Griffin, concentration-dependent table at n = ni). Second number: the
        # same authors' single Arrhenius fit, an independent check that must agree within 10 %.
        ("boron", 1.3970e-14, 1.3970e-14),  # (0.05 + 0.95)·e^(-3.5/kT); 1.0·e^(-3.5/kT)
        ("phosphorus", 1.3384e-14, 1.2729e-14),  # 3.85/3.66 + 4.44/4.00 + 44.2/4.37; 4.70/3.68
        ("arsenic", 1.4231e-15, 1.4720e-15),  # 0.011/3.44 + 31.0/4.15; 9.17/3.99
        ("antimony", 1.8220e-15, 2.0037e-15),  # 0.214/3.65 + 15.0/4.08; 4.58/3.88
    ],
)
def test_intrinsic_diffusivities_at_1000c_match_the_cited_book(
    dopant: str, two_or_three_terms: float, one_term: float
) -> None:
    # abs=0: by default pytest.approx also allows an absolute error of 1e-12, more than the values.
    value = calculators.diffusivity(dopant, 1000)
    assert value == pytest.approx(two_or_three_terms, rel=1e-4, abs=0)
    assert value == pytest.approx(one_term, rel=0.1, abs=0)


def test_erfc_inverse() -> None:
    for y in (1e-200, 1e-30, 1e-18, 1e-6, 1e-4, 0.1, 0.5, 1.0, 1.5):
        assert math.erfc(calculators.erfc_inv(y)) == pytest.approx(y, rel=1e-9, abs=0)


def test_stoney_doubles_with_curvature_and_is_zero_for_no_change() -> None:
    base = {"biaxial_modulus_gpa": 180.5, "substrate_um": 525, "film_nm": 500}
    a = registry.run("stress-stoney", {**base, "radius_after_m": 50})["outputs"][0]["value"]
    b = registry.run("stress-stoney", {**base, "radius_after_m": 25})["outputs"][0]["value"]
    c = registry.run("stress-stoney", {**base, "radius_after_m": 50, "radius_before_m": 50})[
        "outputs"
    ][0]["value"]
    assert b == pytest.approx(2 * a) and c == 0


def test_materials_library_names_a_source_for_every_value() -> None:
    data = materials.listing()
    assert data["fabricationApproved"] is False
    for item in data["materials"]:
        for prop in item["properties"]:
            assert prop["sourceText"], (item["id"], prop["name"])
            assert prop["status"] == "assumed"
    adoptable = [p for m in data["materials"] for p in m["properties"] if p["adoptable"]]
    assert adoptable, "some library values can be adopted into a process profile"


def test_every_material_value_is_shown_with_words_and_a_readable_unit() -> None:
    texts = {}
    for item in materials.listing()["materials"]:
        for prop in item["properties"]:
            texts[item["id"], prop["name"]] = f"{prop['label']}: {prop['shown']}"
            assert "_" not in prop["label"] and not set("^*_") & set(prop["shown"])
            # nothing is rounded away: every shown number is the stored value in another unit
            for (_unit, factor), text in zip(
                materials.WORDS[prop["name"]][2], prop["shown"].split(" ("), strict=True
            ):
                assert float(text.split()[0]) == pytest.approx(
                    prop["value"] * float(factor), rel=1e-12
                )
    assert texts["si", "density_kg_m3"] == "Density: 2.329 g/cm³ (2329 kg/m³)"
    assert texts["si", "youngs_modulus_100_pa"] == "Young's modulus <100>: 130 GPa"
    assert texts["si", "intrinsic_carrier_cm3"] == "Intrinsic carrier density: 9.65e9 per cm³"
    assert texts["au", "resistivity_ohm_m"] == "Resistivity: 2.214 µΩ·cm"
    assert texts["pt", "tcr_per_k"] == "Temperature coefficient of resistance: 3850 ppm/K"
    assert texts["sio2", "refractive_index"] == "Refractive index: 1.457"
    # the stored names and values stay as they are: the process profile uses them
    stored = {p["name"]: (p["value"], p["unit"]) for p in materials.material("si")["properties"]}
    assert stored["density_kg_m3"] == (2329, "kg/m^3")


def test_a_library_value_without_a_readable_label_is_refused() -> None:
    data = materials.library()
    data["materials"][0]["properties"][0]["unit"] = "g/cm^3"  # the factor would be wrong
    with pytest.raises(ValueError, match="no readable label"):
        materials._check(data)


def test_the_resist_note_names_a_calculator_that_exists() -> None:
    area, title = re.findall(r'"([^"]+)"', materials.material("resist")["notes"])
    areas = {item["title"]: item["area"] for item in registry.catalogue()["calculators"]}
    assert registry.AREAS[areas[title]] == area


def test_an_empty_table_is_an_answer_only_where_a_calculator_takes_one() -> None:
    tables = {
        (calc["id"], item["key"]): item["minRows"]
        for calc in registry.catalogue()["calculators"]
        for item in calc["inputs"]
        if item["kind"] == "table"
    }
    assert [key for key, rows in tables.items() if rows == 0] == [("optics-film-stack", "layers")]
    example = dict(registry.get("optics-film-stack").examples[0].inputs)
    assert example["layers"] == []
    answer = registry.run("optics-film-stack", example)
    assert answer["outputs"][0]["value"] == pytest.approx(0.04)
    for nothing in ({}, {"layers": None}, {"layers": " "}):
        rest = {key: value for key, value in example.items() if key != "layers"}
        with pytest.raises(registry.MissingInputs, match="Layers"):
            registry.run("optics-film-stack", {**rest, **nothing})


# --------------------------------------------------------------------------------------------
# Wrong, extreme and out-of-range inputs
# --------------------------------------------------------------------------------------------


def values(calculator_id: str, inputs: dict) -> dict:
    return {item["key"]: item["value"] for item in registry.run(calculator_id, inputs)["outputs"]}


def table_calculator() -> registry.Calculator:
    """A calculator with one table input that is not in the catalogue."""
    rows = registry.Input("rows", "Rows", kind="table", columns=("a", "b"))
    return registry.Calculator(
        "t", "Table", "film", 1, "f", ("l",), ("s",), (rows,), (), lambda _values: {}
    )


def read_table(value) -> list:
    return registry.clean_inputs(table_calculator(), {"rows": value})["rows"]


PUMP = {"volume_l": 100, "speed_l_s": 10, "start_mbar": 1000, "end_mbar": 0.1}


def test_a_whole_number_too_large_for_the_computer_is_refused() -> None:
    with pytest.raises(registry.CalculatorError, match="too large"):
        registry.run("vacuum-pump-down", {**PUMP, "volume_l": 10**400})
    with pytest.raises(registry.CalculatorError, match="row 1, column a.*too large"):
        read_table([[10**400, 1]])


def test_an_overflow_is_explained_in_plain_words() -> None:
    wafer = {"biaxial_modulus_gpa": 180, "substrate_um": 525, "film_nm": 500}
    oxide = {"ambient": "wet", "orientation": "100", "temperature_c": 1000, "time_min": 60}
    with pytest.raises(registry.CalculatorError, match="check the values and their units"):
        registry.run("oxidation-deal-grove", {**oxide, "initial_nm": 1e200})
    # The thickness itself becomes "not a number" here, in the answer or only in its chart.
    with pytest.raises(registry.CalculatorError, match="finite|check the values"):
        registry.run("oxidation-deal-grove", {**oxide, "initial_nm": 0, "time_min": 1.7e308})
    with pytest.raises(registry.CalculatorError, match="flat wafer"):
        registry.run("stress-stoney", {**wafer, "radius_after_m": 0})


def test_an_answer_with_a_number_that_is_not_finite_is_never_returned() -> None:
    def broken(_values: dict) -> dict:
        return {"x": 1.0, "series": [{"name": "Curve", "points": [[0, 1], [1, math.nan]]}]}

    output = registry.Output("x", "X")
    calc = registry.Calculator(
        "t-broken", "Broken", "film", 1, "f", ("l",), ("s",), (), (output,), broken
    )
    registry.REGISTRY[calc.id] = calc
    try:
        with pytest.raises(registry.CalculatorError, match="Curve"):
            registry.run(calc.id, {})
    finally:
        del registry.REGISTRY[calc.id]


def test_tables_never_drop_or_misread_a_row_silently() -> None:
    assert read_table("time,thickness\n1,2\n3,4") == [(1, 2), (3, 4)]
    assert read_table("time;thickness\n1,5;2,25") == [(1.5, 2.25)]
    assert read_table("1,2,\n3,4,") == [(1, 2), (3, 4)]
    assert read_table("time,thickness,remark\n1,2,5\n3,4,6") == [(1, 2), (3, 4)]
    # A typing error in the first row is an error, not a heading.
    with pytest.raises(registry.CalculatorError, match="row 1, column a: '1O'"):
        read_table("1O,5\n3,4")
    with pytest.raises(registry.CalculatorError, match="row 1, column b"):
        read_table("10,\n3,4")
    # 1,5 and 2,5 written with decimal commas AND commas between the columns: four values per row.
    with pytest.raises(registry.CalculatorError, match="semicolon"):
        read_table("time,thickness\n1,5,2,5\n3,0,4,0")
    with pytest.raises(registry.CalculatorError, match="semicolon.*heading"):
        read_table("1,5,2,5\n3,0,4,0")
    for wrong in ([1, 2], ["12", "34"], [None], [[True, False]]):
        with pytest.raises(registry.CalculatorError, match="row 1"):
            read_table(wrong)


def test_a_row_of_a_table_is_never_cut() -> None:
    for wrong in ("4, 0,550", "1,2,3", "1;2;3", "1\t2\t3", "1 2 3"):
        with pytest.raises(registry.CalculatorError, match="row 1 .*semicolon"):
            read_table(wrong)
    with pytest.raises(registry.CalculatorError, match=r"row 1 \(line 2\) has 3 values.*semicolon"):
        read_table("a;b\n1;2;3")
    with pytest.raises(registry.CalculatorError, match="row 1 has 3 values"):
        read_table([[1, 2, 3]])
    assert read_table("1 2\n3\t4\n5;6") == [(1, 2), (3, 4), (5, 6)]
    with pytest.raises(registry.CalculatorError, match="row 1 .*point, or put a semicolon"):
        registry.run("optics-film-stack", {**film_stack(), "layers": "1,38, 96"})
    answer = registry.run("optics-film-stack", {**film_stack(), "layers": "1.38 0 96.377"})
    assert answer["tables"][0]["first"] == [[1.38, 0.0, 96.377]]


def test_the_advice_for_a_refused_row_leads_to_a_row_that_is_read() -> None:
    def refusal(text: str) -> str:
        with pytest.raises(registry.CalculatorError) as refused:
            registry.run("optics-film-stack", {**film_stack(), "layers": text})
        return str(refused.value)

    # 96,377 stays refused behind a semicolon as well, so the semicolon is no way out.
    for wrong in ("1,38, 0, 96,377", "1,38,0,96,377", "1,38, 0, 96,4\n1,38, 0, 96,377"):
        said = refusal(wrong)
        assert "row 1 " in said and "Write decimals with a point." in said
        assert "semicolon" not in said
    assert "can mean 96.377 or 96377" in refusal("1,38; 0; 96,377")
    first = registry.run("optics-film-stack", {**film_stack(), "layers": "1.38, 0, 96.377"})
    assert first["tables"][0]["first"] == [[1.38, 0.0, 96.377]]
    # Without such a number the semicolon helps, also behind a lone 0.
    assert "semicolon" in refusal("1,38, 0,265, 96,4")
    second = registry.run("optics-film-stack", {**film_stack(), "layers": "1,38; 0,265; 96,4"})
    assert second["tables"][0]["first"] == [[1.38, 0.265, 96.4]]


def test_commas_between_numbers_with_points_are_only_separators() -> None:
    table = "n,k,d,name\n1.38,0.1,96.4, glass"
    answer = registry.run("optics-film-stack", {**film_stack(), "layers": table})
    assert answer["tables"][0]["first"] == [[1.38, 0.1, 96.4]]
    with pytest.raises(registry.CalculatorError, match='two uses of the comma \\("96,4" and ", "'):
        registry.run("optics-film-stack", {**film_stack(), "layers": "1.38,0, 96,4"})


def film_stack() -> dict:
    return dict(registry.get("optics-film-stack").examples[0].inputs)


def film_readings(text: str) -> dict:
    example = registry.get("measure-film-thickness").examples[0].inputs
    return registry.run("measure-film-thickness", {**example, "readings": text})


def test_a_number_is_never_a_heading() -> None:
    answer = film_readings("99.0 nm\n101.0\n102.0")
    assert answer["tables"] == [
        {
            "key": "readings",
            "label": "Repeated thickness readings",
            "heading": None,
            "headingLine": None,
            "rows": 3,
            "first": [[99.0], [101.0], [102.0]],
        }
    ]
    assert answer["outputs"][0]["value"] == pytest.approx(100.6667, abs=1e-3)
    wrong_unit = 'row 2, column thickness is in nm, "101.0 um" is not'
    with pytest.raises(registry.CalculatorError, match=wrong_unit):
        film_readings("99.0 nm\n101.0 um\n102")
    # Not a number and no heading either: these rows were left out before.
    for wrong in ("nan;nan\n1;2", ";\n1;2", "-;1O\n1;2", "\ufeff1O;2O\n1;2"):
        with pytest.raises(registry.CalculatorError, match="row 1, column a"):
            read_table(wrong)
    for heading in ("2θ;counts", "2theta (deg);counts", "a b", "a;b;2nd run"):
        assert read_table(f"{heading}\n1;2") == [(1, 2)]


def test_the_answer_says_which_line_was_read_as_the_heading() -> None:
    text = "# 22 December\n# lamp 2\n\nthickness (nm);remark\n99,5;ok\n101,5;ok\n0,265;thin"
    table = film_readings(text)["tables"][0]
    assert (table["heading"], table["headingLine"]) == ("thickness (nm), remark", 4)
    assert (table["rows"], table["first"]) == (3, [[99.5], [101.5], [0.265]])
    # A list instead of a text has no heading.
    rows = registry.run("optics-film-stack", film_stack())["tables"][0]
    assert (rows["heading"], rows["rows"]) == (None, len(film_stack()["layers"]))


def test_a_kept_result_can_be_pasted_as_a_table() -> None:
    """The file that the window writes for the same calculation (keptResult.test.ts)."""
    kept = (Path(__file__).parents[1] / "kept-result.csv").read_text(encoding="utf-8")
    table = table_text.read(kept, ("field", "dose"), ("", "µC/cm²"), 100)
    assert table.heading == "field, dose, first (µC/cm²), remark"
    assert table.rows == [(1, 10.5), (2, 0.1234567890123), (3, 1e-7)]


def test_one_column_has_one_value_in_each_line() -> None:
    assert film_readings("99,5\n101,5,")["tables"][0]["first"] == [[99.5], [101.5]]
    with pytest.raises(registry.CalculatorError, match="row 2, .*can mean 1 or 1000"):
        film_readings("99,5\n1,000")
    for wrong in ("99.0, 101.0", "99.0 101.0", "98,102,99", "99.0,101.0"):
        with pytest.raises(registry.CalculatorError, match="row 1.*[Oo]ne value per line"):
            film_readings(wrong)


def test_a_table_with_too_many_rows_is_refused_before_it_is_read() -> None:
    full = "\n".join(["1,2"] * registry.MAX_TABLE_ROWS)
    assert len(read_table("a,b\n" + full)) == registry.MAX_TABLE_ROWS
    # Row 1 is damaged: the answer must still be about the number of rows.
    with pytest.raises(registry.CalculatorError, match="more than 100000 rows"):
        read_table("a,b\nwrong,row\n1,2\n" + full)


def test_a_bridge_amplifier_with_almost_no_gain_is_refused_in_plain_words() -> None:
    chain = {
        "excitation_v": 5,
        "full_scale_mv_v": 20,
        "full_scale_value": 100,
        "bridge_ohm": 5000,
        "adc_span_v": 2.5,
        "adc_bits": 16,
        "amp_noise_nv_rthz": 10,
        "bandwidth_hz": 100,
        "temperature_k": 300,
    }
    assert registry.run("sensor-bridge-amplifier", {**chain, "adc_fraction": 0.8})["outputs"]
    with pytest.raises(registry.CalculatorError, match="gain comes out far too small"):
        registry.run("sensor-bridge-amplifier", {**chain, "adc_fraction": 5e-324})


def test_resistance_never_falls_below_zero_and_temperatures_stay_above_absolute_zero() -> None:
    sensor = {"r0_ohm": 100, "t0_c": 20, "tcr_ppm_per_k": -5000}
    # 1 + (-0.005)·(260 - 20) = -0.2
    with pytest.raises(registry.CalculatorError, match="below zero"):
        registry.run("film-tcr", {**sensor, "temperature_c": 260})
    # T = 20 + (300/100 - 1)/(-0.005) = -380 °C
    with pytest.raises(registry.CalculatorError, match="absolute zero"):
        registry.run("film-tcr", {**sensor, "temperature_c": 20, "measured_ohm": 300})


def test_the_linear_tcr_model_warns_outside_100_k() -> None:
    sensor = {"r0_ohm": 100, "t0_c": 0, "tcr_ppm_per_k": 3850}
    at_100 = {**sensor, "temperature_c": 100, "measured_ohm": 138.5}
    assert registry.run("film-tcr", at_100)["warnings"] == []
    assert registry.run("film-tcr", {**sensor, "temperature_c": 150})["warnings"]
    # 200 Ω is read as 100/0.385 = 260 °C
    far = registry.run("film-tcr", {**sensor, "temperature_c": 20, "measured_ohm": 200})
    assert any("100 K" in text for text in far["warnings"])


DRY = {"ambient": "dry", "orientation": "100", "temperature_c": 1000, "time_min": 60}


def test_dry_oxidation_of_bare_silicon_says_that_the_first_20_nm_grow_faster() -> None:
    answer = registry.run("oxidation-deal-grove", {**DRY, "initial_nm": 0})
    # 23 nm to start with: x² + 0.232518x = 0.0104404 + 0.023² + 0.232518·0.023 = 0.0163173 µm²,
    # x = (-0.232518 + √(0.0540646 + 0.0652692))/2 = 0.05646 µm.
    assert any("23 nm" in text and "56.5 nm" in text for text in answer["warnings"])
    started = registry.run("oxidation-deal-grove", {**DRY, "initial_nm": 23})
    assert started["warnings"] == []
    assert started["outputs"][0]["value"] == pytest.approx(56.46, abs=0.01)
    wet = registry.run("oxidation-deal-grove", {**DRY, "ambient": "wet", "initial_nm": 0})
    assert wet["warnings"] == []


def test_no_time_in_the_furnace_consumes_no_silicon() -> None:
    for initial in (0.7, 2, 33.3, 1000):
        got = values("oxidation-deal-grove", {**DRY, "time_min": 0, "initial_nm": initial})
        assert got["thickness_nm"] == pytest.approx(initial, rel=1e-9)
        assert 0 <= got["silicon_consumed_nm"] < 1e-9


def test_wet_constants_give_the_published_640_torr_steam_rates() -> None:
    # Deal's table for H2O at 640 Torr: B = 0.314 µm²/h at 1000 °C and 0.521 at 1100 °C;
    # B/A for (111) is 1.68 times B/A for (100).
    for temperature, published in ((1000, 0.314), (1100, 0.521)):
        b, linear_100 = calculators.deal_grove_constants("wet", "100", temperature)
        _, linear_111 = calculators.deal_grove_constants("wet", "111", temperature)
        assert b == pytest.approx(published, rel=0.03)
        assert linear_111 / linear_100 == pytest.approx(1.68, rel=1e-12)


DIFFUSION = {
    "profile": "constant-source",
    "temperature_c": 1000,
    "time_min": 60,
    "background_cm3": 1e16,
}


def test_a_custom_dopant_names_only_the_value_that_is_missing() -> None:
    with pytest.raises(registry.MissingInputs) as caught:
        registry.run(
            "diffusion-junction-depth",
            {**DIFFUSION, "dopant": "custom", "surface_cm3": 1e20, "d0_cm2_s": 1.0},
        )
    assert caught.value.missing == ["ea_ev"]


def test_more_dopant_than_silicon_atoms_is_refused() -> None:
    boron = {**DIFFUSION, "dopant": "boron"}
    with pytest.raises(registry.CalculatorError, match="5e\\+22"):
        registry.run("diffusion-junction-depth", {**boron, "surface_cm3": 1e23})
    # √(π·1.397e-14·3600) = 1.257e-5 cm, so 1e18 cm⁻² would give 8e22 cm⁻³ at the surface.
    with pytest.raises(registry.CalculatorError, match="silicon atoms"):
        registry.run(
            "diffusion-junction-depth", {**boron, "profile": "limited-source", "dose_cm2": 1e18}
        )


def test_warnings_appear_only_when_a_limit_is_near() -> None:
    assert registry.run("vacuum-pump-down", PUMP)["warnings"] == []
    high_vacuum = registry.run("vacuum-pump-down", {**PUMP, "end_mbar": 1e-6})
    assert any("gas" in text for text in high_vacuum["warnings"])
    sheet = {"resistivity_uohm_cm": 2.65, "length_um": 1000, "width_um": 10}
    assert registry.run("film-sheet-resistance", {**sheet, "thickness_nm": 100})["warnings"] == []
    assert registry.run("film-sheet-resistance", {**sheet, "thickness_nm": 20})["warnings"]


def test_library_values_match_the_sources_they_name() -> None:
    library = {item["id"]: item for item in materials.listing()["materials"]}

    def value(material: str, name: str) -> float:
        return next(p["value"] for p in library[material]["properties"] if p["name"] == name)

    assert value("si", "relative_permittivity") == 11.9  # Sze, table of Si at 300 K
    assert value("cr", "density_kg_m3") == 7150  # CRC Handbook: 7.15 g/cm³
    assert value("cr", "thermal_conductivity_w_mk") == 93.7  # CRC Handbook: 0.937 W/(cm·K)
    # Biaxial modulus of the (100) plane from the elastic constants of silicon (Mason, 1958):
    # c11 + c12 - 2·c12²/c11 = 165.7 + 63.9 - 2·63.9²/165.7 = 180.3 GPa.
    assert value("si", "biaxial_modulus_pa") == pytest.approx(180.3e9, rel=0.002)


def usual(calculator_id: str, **changes) -> list[str]:
    """The questions about values outside the usual range, for the first example with changes."""
    calc = registry.get(calculator_id)
    answer = registry.run(calculator_id, {**calc.examples[0].inputs, **changes})
    return [text for text in answer["warnings"] if "outside the usual" in text]


def test_micrometres_typed_as_nanometres_are_asked_about() -> None:
    assert usual("optics-quarter-wave", design_wavelength=532.0) == []
    first = "Design wavelength λ0: 0.532 nm is outside the usual 100 to 20000 nm."
    asked = [f"{first} Did you mean 532 nm?"]
    assert usual("optics-quarter-wave", design_wavelength=0.532) == asked
    answer = registry.run(
        "optics-quarter-wave",
        {**registry.get("optics-quarter-wave").examples[0].inputs, "design_wavelength": 0.532},
    )
    assert answer["warnings"][0].startswith(first)  # before the calculator's own warnings
    film = usual("optics-film-stack", layers="1.38, 0, 96.4\n2.3, 0, 0.096377")
    assert film == [
        "Layers (first row next to the incident medium), row 2, thickness: 0.096377 nm is outside "
        "the usual 0.3 nm and more. Did you mean 96.377 nm?"
    ]
    # A layer of 0 nm is a layer that is not there. No question where no slip explains the value.
    assert usual("optics-film-stack", layers=[[1.38, 0.0, 0.0]]) == []
    assert usual("optics-quarter-wave", design_wavelength=50.0) == [
        "Design wavelength λ0: 50 nm is outside the usual 100 to 20000 nm."
    ]
    assert usual("optics-quarter-wave", design_wavelength=532_000) == [
        "Design wavelength λ0: 532000 nm is outside the usual 100 to 20000 nm. "
        "Did you mean 532 nm?"
    ]


def test_a_doping_without_its_power_of_ten_is_asked_about() -> None:
    def doping(value: float) -> list[str]:
        return usual("device-nanowire-depletion", doping=value)

    assert doping(1e18) == []
    said = "is outside the usual 1e13 to 1e21 cm⁻³."
    assert doping(1018) == [f"Doping N: 1018 cm⁻³ {said} Did you mean 1e18 cm⁻³?"]
    assert doping("1018") == doping(1018)
    assert doping(1e25) == [f"Doping N: 1e25 cm⁻³ {said}"]
    assert doping(1050) == [f"Doping N: 1050 cm⁻³ {said}"]  # 1e50 is no doping either


def test_the_slip_is_asked_about_where_a_dopant_diffuses_too() -> None:
    def depth(**values: float) -> list[str]:
        return usual("diffusion-junction-depth", **values)

    background = "Background doping N_B: 1016 cm⁻³ is outside the usual 1e13 to 1e21 cm⁻³."
    surface = "Surface concentration Cs (constant source): 1020 cm⁻³ is outside the usual"
    assert depth(background_cm3=1016) == [f"{background} Did you mean 1e16 cm⁻³?"]
    assert depth(background_cm3=1016, surface_cm3=1020) == [
        f"{background} Did you mean 1e16 cm⁻³?",
        f"{surface} 1e13 to 5e22 cm⁻³. Did you mean 1e20 cm⁻³?",
    ]
    assert depth(background_cm3=1e15, surface_cm3=2e21) == []  # what can dissolve is no slip


def test_no_example_of_any_calculator_is_called_unusual() -> None:
    for calc in registry.catalogue()["calculators"]:
        for example in calc["examples"]:
            warnings = registry.run(calc["id"], example["inputs"])["warnings"]
            assert not [text for text in warnings if "outside the usual" in text], calc["id"]


def test_the_doping_depth_says_which_fields_its_choices_do_not_use() -> None:
    calc = registry.get("diffusion-junction-depth")
    used = {item["key"]: item["usedWhen"] for item in calc.describe()["inputs"]}
    assert {key: when and tuple(when.values()) for key, when in used.items()} == {
        **dict.fromkeys(used),
        "surface_cm3": ("profile", "constant-source"),
        "dose_cm2": ("profile", "limited-source"),
        "d0_cm2_s": ("dopant", "custom"),
        "ea_ev": ("dopant", "custom"),
    }
    values = {"dopant": "boron", "profile": "constant-source", "temperature_c": 1000,
              "time_min": 60, "background_cm3": 1e16, "surface_cm3": 1e20}
    alone = registry.run(calc.id, values)
    assert registry.run(calc.id, {**values, "dose_cm2": "abc", "d0_cm2_s": 5, "ea_ev": 3}) == alone
    with pytest.raises(registry.MissingInputs, match="Dose"):
        registry.run(calc.id, {**values, "profile": "limited-source"})
