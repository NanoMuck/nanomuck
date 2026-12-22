"""The list of process steps that the window fills its fields from: it must say what the check of a
process asks for, or a step made in the window is refused for a reason that nobody was told."""

from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from nanomuckd.mnt import materials, process, step_kinds
from nanomuckd.mnt.api import build_router
from nanomuckd.projects import ProjectError, ProjectService

KINDS = {kind["kind"]: kind for kind in step_kinds.describe()["kinds"]}


def filled(field: dict, end: str) -> object:
    """A value that the field of the window takes: the smallest or the largest one."""
    if field["type"] == "number":
        if end == "largest":
            return field["maximum"]
        return field["minimum"] if field["above"] is None else field["above"] + 0.001
    return {
        "choice": lambda: field["choices"][0 if end == "smallest" else -1]["value"],
        "yesno": lambda: end == "largest",
        "material": lambda: "si",
        "mask": lambda: "m",
        "text": lambda: "x" * field["maximumLetters"],
    }[field["type"]]()


def check(step: dict) -> None:
    document = process.blank()
    document["masks"] = [{"id": "m", "intervalsAre": "clear", "intervals": [[1, 2]]}]
    document["steps"] = [{"id": "s", **step}]
    process.validate(document)


@pytest.mark.parametrize("end", ["smallest", "largest"])
@pytest.mark.parametrize("kind", KINDS)
def test_a_step_with_every_field_of_the_list_passes_the_check(kind: str, end: str) -> None:
    step = {"kind": kind, **{f["name"]: filled(f, end) for f in KINDS[kind]["fields"]}}
    if kind == "diffuse":
        step["backgroundCm3"] = step["surfaceCm3"] / 2  # no junction forms otherwise
    check(step)


@pytest.mark.parametrize("kind", [kind for kind in KINDS if kind not in ("oxidize", "diffuse")])
def test_the_fields_that_must_be_filled_are_enough(kind: str) -> None:
    fields = [field for field in KINDS[kind]["fields"] if field["required"]]
    check({"kind": kind, **{field["name"]: filled(field, "smallest") for field in fields}})


def test_a_step_with_two_ways_says_both() -> None:
    assert "thickness" in KINDS["oxidize"]["hint"] and "time" in KINDS["oxidize"]["hint"]
    check({"kind": "oxidize", "side": "front", "thicknessNm": 100})
    assert "dose" in KINDS["diffuse"]["hint"] and "surface" in KINDS["diffuse"]["hint"]


def test_every_field_of_the_check_is_in_the_list_and_has_words() -> None:
    assert set(KINDS) == set(process.STEP_SPECS)
    for kind, specs in process.STEP_SPECS.items():
        names = {field["name"] for field in KINDS[kind]["fields"]}
        known = set(specs["required"]) | set(specs["optional"])
        assert known <= names <= known | process.COMMON
        assert KINDS[kind]["title"] and KINDS[kind]["rule"]
        for field in KINDS[kind]["fields"]:
            assert field["label"] and field["label"] != field["name"]
            for choice in field["choices"]:
                assert choice["label"] and "-" not in choice["label"].split(" ")[0]


def test_the_limits_are_those_of_the_check() -> None:
    def field(kind: str, name: str) -> dict:
        return next(item for item in KINDS[kind]["fields"] if item["name"] == name)

    assert field("diffuse", "temperatureC")["minimum"] == 700
    assert field("oxidize", "temperatureC")["minimum"] == 600
    assert field("etch", "overetchPercent")["minimum"] == 0
    assert field("deposit", "thicknessNm")["above"] == 0
    with pytest.raises(ProjectError, match="at most"):
        most = field("deposit", "thicknessNm")["maximum"]
        check({"kind": "deposit", "material": "au", "mode": "conformal", "thicknessNm": most + 1})


def test_what_an_empty_side_means_is_said() -> None:
    """A strip without a side works on both sides of the wafer, every other step in front."""
    for kind, item in KINDS.items():
        side = next((f for f in item["fields"] if f["name"] == "side" and not f["required"]), None)
        if side:
            assert side["default"] == (None if kind == "strip" else "front")
            assert ("both" in (side["empty"] or "")) is (kind == "strip")


def test_the_route_gives_the_list_and_the_names_of_the_materials() -> None:
    api = FastAPI()
    api.include_router(build_router(ProjectService()))
    answer = TestClient(api).get("/api/v1/mnt/process/kinds")
    assert answer.status_code == 200
    assert answer.json() == step_kinds.describe()
    assert {"id": "au", "name": "Gold"} in answer.json()["materials"]
    assert len(answer.json()["materials"]) == len(materials.library()["materials"])
