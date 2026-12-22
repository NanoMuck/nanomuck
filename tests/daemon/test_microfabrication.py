from __future__ import annotations

import copy
import json
import math
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd.app import app
from nanomuckd.microfabrication import (
    PROPERTIES,
    PROPERTY_NAMES,
    RESOURCES,
    MissingFactsError,
    facts,
    property_catalogue,
    require_properties,
    schema,
    set_property,
    to_canonical,
    validate,
)
from nanomuckd.projects import ProjectError


def starter() -> dict:
    return json.loads((RESOURCES / "microfabrication-starter.json").read_text("utf-8"))


def test_starter_is_explicitly_exploratory() -> None:
    profile = starter()
    validate(profile)
    assert profile["laboratory"] is None
    assert all(rule["valueUm"]["value"] is None for rule in profile["rules"])


def test_rows_that_the_window_adds_are_valid_before_anything_is_known() -> None:
    profile = starter()
    unknown = {"value": None, "status": "unknown", "source": None, "note": ""}
    for number in (2, 3):  # two masks without a layer number do not share one
        profile["materials"].append({"id": f"layer-{number}", "material": dict(unknown),
                                     "thicknessNm": dict(unknown)})
        profile["masks"].append({"id": f"mask-{number}", "purpose": "", "layer": dict(unknown),
                                 "datatype": dict(unknown), "polarity": dict(unknown)})
    validate(profile)


@pytest.mark.parametrize("change", ["confirmed-source", "negative-thickness", "duplicate-mask",
                                    "unknown-value", "future-version"])
def test_rejects_invalid_process_knowledge(change: str) -> None:
    profile = starter()
    if change == "confirmed-source":
        profile["substrate"].update(status="confirmed", source="  ")
    elif change == "negative-thickness":
        profile["materials"][0]["thicknessNm"].update(status="assumed", value=-1)
    elif change == "duplicate-mask":
        mask = copy.deepcopy(profile["masks"][0])
        mask["id"] = "another-mask"
        profile["masks"].append(mask)
    elif change == "unknown-value":
        profile["substrate"].update(status="unknown")
    else:
        profile["schemaVersion"] = 2
    with pytest.raises(ProjectError):
        validate(profile)


def test_a_confirmed_fact_without_a_source_is_named_in_plain_words() -> None:
    profile = json.loads((RESOURCES / "microfabrication-starter.json").read_text("utf-8"))
    profile["substrate"].update(status="confirmed", value="silicon", source=None)
    with pytest.raises(ProjectError) as error:
        validate(profile)
    assert str(error.value) == (
        "Substrate: a confirmed fact needs its source (a document or a person)")
    layer = profile["materials"][0]
    layer["thicknessNm"].update(status="confirmed", value=100, source=" ")
    with pytest.raises(ProjectError, match=f"^Substrate, {layer['id']} / thickness: a confirmed"):
        validate(profile)
    profile["substrate"]["source"] = layer["thicknessNm"]["source"] = "Data sheet 7"
    validate(profile)
    del profile["materials"][0]["thicknessNm"]  # a damaged profile still gets the schema's answer
    with pytest.raises(ProjectError, match="Invalid process profile at materials.0"):
        validate(profile)


def test_a_refused_value_of_the_profile_is_named_with_its_place_in_the_text() -> None:
    def said(change) -> str:
        profile = json.loads((RESOURCES / "microfabrication-starter.json").read_text("utf-8"))
        change(profile)
        with pytest.raises(ProjectError) as refused:
            validate(profile)
        return str(refused.value)

    starter = json.loads((RESOURCES / "microfabrication-starter.json").read_text("utf-8"))
    layer, mask, rule = (starter[group][0] for group in ("materials", "masks", "rules"))
    assert said(lambda p: p["materials"][0]["thicknessNm"].update(status="assumed", value=-5)) == (
        f"{layer['id']} thickness: It must be more than 0. In the text: "
        "materials.0.thicknessNm.value")
    assert said(lambda p: p["masks"][0]["layer"].update(status="assumed", value=1.5)) == (
        f"{mask['id']} layer: It must be a whole number or null. In the text: masks.0.layer.value")
    assert said(lambda p: p["rules"][0]["valueUm"].update(status="unknown", value=3)) == (
        f"{rule['description']}: It must be null. In the text: rules.0.valueUm.value")
    assert said(lambda p: p.update(name="")) == (
        "Name of the process: It is empty. In the text: name")
    assert said(lambda p: p.update(id="A B")).startswith("Invalid process profile at id: ")


def test_profile_api_roundtrip_conflict_and_provenance(tmp_path: Path) -> None:
    client = TestClient(app)
    project = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Process Lab", "template": "empty"}).json()
    path = project["descriptorPath"]
    assert not client.get("/api/v1/microfabrication/profile",
                          params={"descriptorPath": path}).json()["configured"]
    created = client.post("/api/v1/microfabrication/profile", json={"descriptorPath": path})
    assert created.status_code == 200, created.text
    state = created.json()
    assert not state["fabricationApproved"] and state["counts"]["confirmed"] == 0
    assert client.post("/api/v1/microfabrication/profile",
                       json={"descriptorPath": path}).json()["sha256"] == state["sha256"]
    profile = state["profile"]
    profile["notes"].append("Changed process knowledge")
    unchanged_revision = client.put("/api/v1/microfabrication/profile", json={
        "descriptorPath": path, "profile": profile, "expectedSha256": state["sha256"]})
    assert unchanged_revision.status_code == 400 and "revision" in unchanged_revision.text
    profile["revision"] = "0.2.0"
    profile["substrate"].update(status="confirmed", source="Test fixture, not lab approval")
    saved = client.put("/api/v1/microfabrication/profile", json={
        "descriptorPath": path, "profile": profile, "expectedSha256": state["sha256"]})
    assert saved.status_code == 200, saved.text
    assert saved.json()["counts"]["confirmed"] == 1
    assert not saved.json()["fabricationApproved"]
    stale = client.put("/api/v1/microfabrication/profile", json={
        "descriptorPath": path, "profile": profile, "expectedSha256": state["sha256"]})
    assert stale.status_code == 400 and "changed on disk" in stale.text
    descriptor = json.loads(Path(path).read_text("utf-8"))
    assert descriptor["microfabrication"]["profile"] == "process/process-profile.json"
    overview = client.get("/api/v1/projects/overview",
                          params={"descriptorPath": path}).json()
    assert overview["target"]["kind"] == "microfabrication"
    assert overview["guide"][0]["status"] == "blocked"
    assert any(item["action"] == "tools.microfabrication" for item in overview["problems"])
    (Path(project["root"]) / descriptor["microfabrication"]["profile"]).write_text(
        "invalid JSON", encoding="utf-8")
    broken = client.get("/api/v1/projects/overview",
                        params={"descriptorPath": path}).json()
    assert broken["guide"][0]["status"] == "blocked"
    assert broken["guide"][0]["title"] == "Repair the process profile"


def test_profile_reference_cannot_escape_project(tmp_path: Path) -> None:
    client = TestClient(app)
    project = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Safe Lab", "template": "empty"}).json()
    descriptor = {**project["descriptor"], "microfabrication": {"profile": "../outside.json"}}
    result = client.put("/api/v1/projects/settings", json={
        "descriptorPath": project["descriptorPath"],
        "expectedDescriptor": project["descriptor"], "descriptor": descriptor})
    assert result.status_code == 400


# ------------------------------------------------------------------ material property facts


def prop(profile: dict, name: str, material: int = 0) -> dict:
    return next(item for item in profile["materials"][material]["properties"]
                if item["name"] == name)


def test_starter_lists_every_material_property_as_unknown_without_invented_numbers() -> None:
    profile = starter()
    validate(profile)
    listed = profile["materials"][0]["properties"]
    assert [item["name"] for item in listed] == list(PROPERTY_NAMES)
    for item in listed:
        assert (item["value"], item["status"], item["source"]) == (None, "unknown", None), item
        assert item["unit"] == PROPERTIES[item["name"]]["canonicalUnit"] and item["note"]
    # Nothing in the starter is confirmed, and no property carries a number.
    assert all(row["fact"]["status"] != "confirmed" for row in facts(profile))
    labels = [row["label"] for row in facts(profile)]
    assert "sensor-metal / thermal_conductivity_w_mk" in labels
    assert next(row for row in facts(profile)
                if row["label"] == "sensor-metal / density_kg_m3")["unit"] == "kg/m^3"


def test_profiles_without_property_facts_keep_validating() -> None:
    old = starter()
    for material in old["materials"]:
        del material["properties"]  # a profile written before property facts existed
    validate(old)
    assert len(facts(old)) == len(facts(starter())) - len(PROPERTY_NAMES)
    # The teaching example project's profile is such a file: it must still validate.
    example = Path(__file__).resolve().parents[2] / "examples" / "microfabrication-process" / \
        "process" / "process-profile.json"
    validate(json.loads(example.read_text("utf-8")))
    with pytest.raises(MissingFactsError) as caught:
        require_properties(old, "sensor-metal", ["density_kg_m3"])
    assert caught.value.missing == [
        {"material": "sensor-metal", "name": "density_kg_m3", "reason": "not_recorded"}]


@pytest.mark.parametrize("name,change,fragment", [
    ("sheet_resistance_ohm_sq", {"status": "assumed", "value": -1.0, "source": "x"},
     "cannot be negative"),
    ("resistivity_ohm_m", {"status": "assumed", "value": -1e-7, "source": "x"},
     "cannot be negative"),
    ("thermal_conductivity_w_mk", {"status": "assumed", "value": -5.0, "source": "x"},
     "cannot be negative"),
    ("volumetric_heat_capacity_j_m3k", {"status": "assumed", "value": -1.0, "source": "x"},
     "cannot be negative"),
    ("density_kg_m3", {"status": "assumed", "value": -2330.0, "source": "x"},
     "cannot be negative"),
    ("thickness_tolerance_nm", {"status": "assumed", "value": -2.0, "source": "x"},
     "cannot be negative"),
    ("tcr_per_k", {"status": "assumed", "value": float("nan"), "source": "x"}, "finite"),
    ("tcr_per_k", {"status": "assumed", "value": float("inf"), "source": "x"}, "finite"),
    ("density_kg_m3", {"status": "assumed", "value": True, "source": "x"}, "not a number"),
    ("density_kg_m3", {"status": "assumed", "value": "2330", "source": "x"}, "not a number"),
    ("density_kg_m3", {"status": "assumed", "value": None, "source": "x"}, "not a number"),
    ("density_kg_m3", {"status": "unknown", "value": 2330.0}, "must have a null value"),
    ("density_kg_m3", {"status": "confirmed", "value": 2330.0, "source": None},
     "needs its source"),
    ("density_kg_m3", {"status": "confirmed", "value": 2330.0, "source": "   "},
     "needs its source"),
    ("density_kg_m3", {"status": "believed", "value": 2330.0}, "not one of"),
    ("density_kg_m3", {"unit": "W/(m*K)"}, "allowed unit"),
    ("density_kg_m3", {"unit": "kg/m3"}, "allowed unit"),
    ("tcr_per_k", {"unit": "kg/m^3"}, "allowed unit"),
    ("sheet_resistance_ohm_sq", {"unit": "ohm"}, "allowed unit"),
    # Hand-edited files with the wrong kind of JSON value: a plain-language 400, never a raw
    # TypeError / OverflowError (an HTTP 500).
    ("density_kg_m3", {"unit": ["kg/m^3"]}, "allowed unit"),
    ("density_kg_m3", {"unit": {"kg": 1}}, "allowed unit"),
    ("density_kg_m3", {"unit": None}, "allowed unit"),
    ("density_kg_m3", {"status": "assumed", "value": 10**400, "source": "x"}, "finite number"),
    ("density_kg_m3", {"status": "assumed", "value": -(10**400), "source": "x"}, "finite number"),
    # Finite as recorded, but not expressible in the unit calculations use.
    ("density_kg_m3", {"status": "assumed", "value": 1e308, "unit": "g/cm^3", "source": "x"},
     "outside the range"),
    ("resistivity_ohm_m", {"status": "assumed", "value": 5e-324, "unit": "uohm*cm",
                           "source": "x"}, "outside the range"),
])
def test_invalid_property_facts_are_rejected_with_a_reason(name: str, change: dict,
                                                           fragment: str) -> None:
    profile = starter()
    prop(profile, name).update(change)
    with pytest.raises(ProjectError, match=fragment):
        validate(profile)


def test_a_value_that_cannot_be_converted_never_reaches_a_calculation() -> None:
    # The recorded unit is allowed and the number is finite, but the canonical value is not.
    with pytest.raises(ProjectError, match="outside the range"):
        to_canonical("density_kg_m3", 1e308, "g/cm^3")  # 1e311 kg/m^3: not a float
    with pytest.raises(ProjectError, match="outside the range"):
        to_canonical("resistivity_ohm_m", 5e-324, "uohm*cm")  # would silently become 0 ohm*m
    with pytest.raises(ProjectError, match="too large"):
        to_canonical("density_kg_m3", 10**400, "kg/m^3")
    with pytest.raises(ProjectError, match="not allowed"):
        to_canonical("density_kg_m3", 1.0, ["kg/m^3"])  # type: ignore[arg-type]
    assert to_canonical("resistivity_ohm_m", 0.0, "uohm*cm") == 0.0  # a true zero is a value
    assert to_canonical("density_kg_m3", 1.7e308, "kg/m^3") == 1.7e308  # the largest still fits


def test_property_names_must_be_known_unique_and_complete() -> None:
    profile = starter()
    prop(profile, "density_kg_m3")["name"] = "melting_point_k"
    with pytest.raises(ProjectError, match="not a known material property"):
        validate(profile)
    profile = starter()
    profile["materials"][0]["properties"].append(copy.deepcopy(
        prop(profile, "density_kg_m3")))
    with pytest.raises(ProjectError, match="recorded twice"):
        validate(profile)
    profile = starter()
    del prop(profile, "density_kg_m3")["unit"]  # a missing key is the schema's to report
    with pytest.raises(ProjectError, match="unit"):
        validate(profile)
    profile = starter()
    profile["materials"][0]["properties"] = [{"name": "density_kg_m3", "value": None,
                                              "unit": "kg/m^3", "status": "unknown",
                                              "source": None, "note": "", "extra": 1}]
    with pytest.raises(ProjectError, match="extra"):
        validate(profile)


def test_property_values_follow_the_status_rules() -> None:
    profile = starter()
    # A temperature coefficient may be negative (NTC) or zero; the others cannot be negative.
    prop(profile, "tcr_per_k").update(status="assumed", value=-0.004, source="teaching assumption")
    prop(profile, "thickness_tolerance_nm").update(status="assumed", value=0,
                                                   source="teaching assumption")
    prop(profile, "density_kg_m3").update(status="confirmed", value=2330,
                                          source="Lab data sheet 7 (test fixture)")
    validate(profile)
    # Every allowed unit of every property validates.
    for name, spec in PROPERTIES.items():
        for unit in spec["units"]:
            candidate = starter()
            prop(candidate, name).update(status="assumed", value=1.0, unit=unit,
                                         source="teaching assumption")
            validate(candidate)


def test_the_schema_and_the_catalogue_list_the_same_units_and_bounds() -> None:
    definition = schema()["$defs"]["propertyFact"]
    assert definition["properties"]["name"]["enum"] == list(PROPERTY_NAMES)
    per_name = {clause["if"]["properties"]["name"]["const"]: clause["then"]["properties"]
                for clause in definition["allOf"]
                if "name" in clause["if"]["properties"]}
    assert sorted(per_name) == sorted(PROPERTY_NAMES)
    for name, spec in PROPERTIES.items():
        assert per_name[name]["unit"]["enum"] == list(spec["units"]), name
        bound = per_name[name].get("value", {}).get("minimum")
        assert bound == spec["minimum"], name  # None when the property may be negative
        assert spec["canonicalUnit"] == next(iter(spec["units"])) and spec["units"][
            spec["canonicalUnit"]] == "1"


def test_units_convert_exactly_to_the_canonical_unit() -> None:
    assert to_canonical("resistivity_ohm_m", 5.0, "uohm*cm") == 5e-8
    assert to_canonical("resistivity_ohm_m", 2.0, "ohm*cm") == 0.02
    assert to_canonical("tcr_per_k", 3900, "ppm/K") == 0.0039
    assert to_canonical("tcr_per_k", 0.39, "%/K") == 0.0039
    assert to_canonical("density_kg_m3", 2.33, "g/cm^3") == 2330.0
    assert to_canonical("thermal_conductivity_w_mk", 1.5, "W/(cm*K)") == 150.0
    assert to_canonical("volumetric_heat_capacity_j_m3k", 1.65, "MJ/(m^3*K)") == 1650000.0
    assert to_canonical("sheet_resistance_ohm_sq", 12.0, "kohm/sq") == 12000.0
    assert to_canonical("thickness_tolerance_nm", 0.05, "um") == 50.0
    with pytest.raises(ProjectError, match="not allowed"):
        to_canonical("density_kg_m3", 1.0, "kg")


def test_require_properties_returns_canonical_values_and_keeps_the_status() -> None:
    profile = starter()
    prop(profile, "resistivity_ohm_m").update(status="assumed", value=5.0, unit="uohm*cm",
                                              source="teaching assumption")
    prop(profile, "tcr_per_k").update(status="confirmed", value=3900, unit="ppm/K",
                                      source="Lab data sheet 7 (test fixture)")
    got = require_properties(profile, ["sensor-metal"], ["resistivity_ohm_m", "tcr_per_k"])
    resistivity, tcr = got["sensor-metal"]["resistivity_ohm_m"], got["sensor-metal"]["tcr_per_k"]
    assert (resistivity["value"], resistivity["unit"], resistivity["status"]) == (
        5e-8, "ohm*m", "assumed")
    assert resistivity["recorded"] == {"value": 5.0, "unit": "uohm*cm"}
    assert resistivity["source"] == "teaching assumption"
    assert (tcr["value"], tcr["unit"], tcr["status"]) == (0.0039, "1/K", "confirmed")
    # A single material and a single name may be given as plain strings.
    assert require_properties(profile, "sensor-metal", "tcr_per_k")["sensor-metal"].keys() == {
        "tcr_per_k"}
    # confirmed_only refuses what is only assumed.
    with pytest.raises(MissingFactsError) as caught:
        require_properties(profile, "sensor-metal", ["resistivity_ohm_m", "tcr_per_k"],
                           confirmed_only=True)
    assert caught.value.missing == [
        {"material": "sensor-metal", "name": "resistivity_ohm_m", "reason": "not_confirmed"}]


def test_require_properties_names_every_missing_fact_and_defaults_nothing() -> None:
    profile = starter()
    profile["materials"][0]["properties"].remove(prop(profile, "density_kg_m3"))
    prop(profile, "tcr_per_k").update(status="assumed", value=0.003, source="teaching assumption")
    with pytest.raises(MissingFactsError) as caught:
        require_properties(profile, ["sensor-metal", "ghost-layer"],
                           ["tcr_per_k", "density_kg_m3", "thermal_conductivity_w_mk"])
    error = caught.value
    assert isinstance(error, ProjectError)  # existing handlers turn it into an HTTP 400
    assert error.missing == [
        {"material": "sensor-metal", "name": "density_kg_m3", "reason": "not_recorded"},
        {"material": "sensor-metal", "name": "thermal_conductivity_w_mk", "reason": "unknown"},
        {"material": "ghost-layer", "name": "tcr_per_k", "reason": "material_not_found"},
        {"material": "ghost-layer", "name": "density_kg_m3", "reason": "material_not_found"},
        {"material": "ghost-layer", "name": "thermal_conductivity_w_mk",
         "reason": "material_not_found"}]
    message = str(error)
    assert "sensor-metal / density_kg_m3 (not recorded in the profile)" in message
    assert "sensor-metal / thermal_conductivity_w_mk (unknown, no value)" in message
    assert "ghost-layer / tcr_per_k (no such material in the profile)" in message
    assert "sensor-metal / tcr_per_k" not in message  # what is recorded is not reported
    assert "nothing is defaulted" in message
    with pytest.raises(ProjectError, match="Unknown material property name: boiling_point"):
        require_properties(profile, "sensor-metal", ["boiling_point"])


def test_set_property_returns_a_copy_and_keeps_the_catalogue_order() -> None:
    profile = starter()
    before = copy.deepcopy(profile)
    fact = {"name": "density_kg_m3", "value": 2330.0, "unit": "kg/m^3", "status": "assumed",
            "source": "teaching assumption", "note": "test"}
    updated = set_property(profile, "sensor-metal", fact)
    assert profile == before  # the argument is untouched
    assert [item["name"] for item in updated["materials"][0]["properties"]] == list(
        PROPERTY_NAMES)
    assert prop(updated, "density_kg_m3") == fact
    validate(updated)
    # A property that is not there yet is added in catalogue order.
    trimmed = copy.deepcopy(profile)
    trimmed["materials"][0]["properties"] = []
    added = set_property(set_property(trimmed, "sensor-metal", fact), "sensor-metal", {
        **fact, "name": "sheet_resistance_ohm_sq", "unit": "ohm/sq", "value": 3.0})
    assert [item["name"] for item in added["materials"][0]["properties"]] == [
        "sheet_resistance_ohm_sq", "density_kg_m3"]
    with pytest.raises(ProjectError, match="no material"):
        set_property(profile, "ghost-layer", fact)


def test_property_catalogue_has_plain_language_text_for_every_property() -> None:
    catalogue = property_catalogue()
    assert [item["name"] for item in catalogue] == list(PROPERTY_NAMES)
    for item in catalogue:
        assert item["label"] and len(item["description"]) > 30 and item["ask"]
        assert item["units"][0]["canonical"] is True and item["units"][0][
            "factorToCanonical"] == 1.0
        assert math.isfinite(item["units"][-1]["factorToCanonical"])
    assert next(item for item in catalogue if item["name"] == "tcr_per_k")["allowsNegative"]
    assert not next(item for item in catalogue if item["name"] == "density_kg_m3")[
        "allowsNegative"]


def test_property_facts_round_trip_through_the_profile_api(tmp_path: Path) -> None:
    client = TestClient(app)
    project = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Facts", "template": "empty"}).json()
    path = project["descriptorPath"]
    state = client.post("/api/v1/microfabrication/profile", json={"descriptorPath": path}).json()
    before = state["counts"]
    assert before["confirmed"] == 0 and before["unknown"] >= len(PROPERTY_NAMES)
    assert not state["fabricationApproved"]
    profile = state["profile"]
    prop(profile, "density_kg_m3").update(status="assumed", value=2.33, unit="g/cm^3",
                                          source="teaching assumption")
    prop(profile, "tcr_per_k").update(status="confirmed", value=3900, unit="ppm/K",
                                      source="Lab data sheet 7 (test fixture)")
    unchanged = client.put("/api/v1/microfabrication/profile", json={
        "descriptorPath": path, "profile": profile, "expectedSha256": state["sha256"]})
    assert unchanged.status_code == 400 and "revision" in unchanged.json()["detail"]
    profile["revision"] = "0.2.0"
    saved = client.put("/api/v1/microfabrication/profile", json={
        "descriptorPath": path, "profile": profile, "expectedSha256": state["sha256"]})
    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert body["counts"]["assumed"] == before["assumed"] + 1
    assert body["counts"]["confirmed"] == 1
    assert body["counts"]["unknown"] == before["unknown"] - 2
    assert not body["fabricationApproved"]  # a confirmed fact never approves fabrication
    row = next(item for item in body["facts"] if item["label"] == "sensor-metal / density_kg_m3")
    assert row["unit"] == "g/cm^3" and row["fact"]["status"] == "assumed"
    assert row["fact"]["source"] == "teaching assumption" and row["fact"]["value"] == 2.33
    stored = json.loads((Path(project["root"]) / "process" / "process-profile.json").read_text(
        "utf-8"))
    assert prop(stored, "tcr_per_k")["status"] == "confirmed"
    # An invalid fact is refused with its reason and the file is left as it was.
    bad = copy.deepcopy(body["profile"])
    bad["revision"] = "0.3.0"
    prop(bad, "density_kg_m3")["value"] = -1
    refused = client.put("/api/v1/microfabrication/profile", json={
        "descriptorPath": path, "profile": bad, "expectedSha256": body["sha256"]})
    assert refused.status_code == 400 and "cannot be negative" in refused.json()["detail"]
    assert client.get("/api/v1/microfabrication/profile", params={
        "descriptorPath": path}).json()["sha256"] == body["sha256"]
