"""MNT milestone 1: the process cross-section against known answers.

Every expected number below is worked out by hand from the rule the step states (process_sim.RULES).
"""

from __future__ import annotations

import copy
import math
import time

import pytest
from nanomuckd.mnt import calculators, process, process_sim, showcase
from nanomuckd.projects import ProjectError


def doc(steps, masks=None, length=100.0, columns=1000, thickness=525.0, substrate="si"):
    return {
        "schemaVersion": 1,
        "id": "t",
        "name": "test",
        "revision": "1",
        "substrate": {"material": substrate, "thicknessUm": thickness, "orientation": "100"},
        "cut": {"lengthUm": length, "columns": columns},
        "masks": masks or [],
        "steps": steps,
    }


def run(document):
    """The final section after all steps."""
    process.validate(document)
    masks = {m["id"]: m for m in document["masks"]}
    section = process_sim.initial_section(document)
    for step in document["steps"]:
        process_sim.apply_step(section, step, masks, "100")
    return section


def stack(section, x):
    return [
        (seg.mat, round(seg.z0, 3), round(seg.z1, 3)) for seg in process_sim.column_at(section, x)
    ]


def test_fixed_oxide_grows_044_into_and_056_above_the_silicon() -> None:
    section = run(doc([{"id": "o", "kind": "oxidize", "side": "front", "thicknessNm": 100}]))
    # 100 nm oxide: interface at -44 nm, top at +56 nm
    assert stack(section, 50)[-1] == ("sio2", -44.0, 56.0)
    assert stack(section, 50)[0] == ("si", -525000.0, -44.0)


def test_deal_grove_step_uses_the_calculator_number() -> None:
    section = run(
        doc(
            [
                {
                    "id": "o",
                    "kind": "oxidize",
                    "side": "front",
                    "ambient": "dry",
                    "temperatureC": 1000,
                    "timeMin": 60,
                }
            ]
        )
    )
    expected = calculators.deal_grove("dry", "100", 1000, 1.0)["thickness_um"] * 1000
    seg = process_sim.column_at(section, 10)[-1]
    assert seg.mat == "sio2"
    assert math.isclose(seg.z1 - seg.z0, expected, rel_tol=1e-12)
    assert math.isclose(seg.z0, -0.44 * expected, rel_tol=1e-12)


def test_oxidation_on_both_sides_and_nitride_masks_it() -> None:
    steps = [
        {
            "id": "n",
            "kind": "deposit",
            "material": "si3n4",
            "thicknessNm": 100,
            "mode": "directional",
        },
        {"id": "o", "kind": "oxidize", "side": "both", "thicknessNm": 200},
    ]
    section = run(doc(steps))
    col = stack(section, 50)
    # back: oxide from -525000-0.56*200 to -525000+0.44*200; front: nitride untouched, no oxide
    assert col[0] == ("sio2", -525112.0, -524912.0)
    assert col[-1] == ("si3n4", 0.0, 100.0)


def test_lithography_and_dry_etch_open_exactly_the_mask_window() -> None:
    mask = {"id": "m", "intervalsAre": "clear", "intervals": [[40.0, 60.0]]}
    steps = [
        {"id": "d", "kind": "deposit", "material": "al", "thicknessNm": 200, "mode": "directional"},
        {
            "id": "s",
            "kind": "spin",
            "thicknessNm": 1000,
            "tone": "positive",
            "coverage": "follows-surface",
        },
        {"id": "e", "kind": "expose", "mask": "m"},
        {"id": "v", "kind": "develop"},
        {"id": "x", "kind": "etch", "material": "al", "method": "dry-anisotropic"},
        {"id": "r", "kind": "strip", "material": "resist"},
    ]
    section = run(doc(steps, [mask]))
    assert stack(section, 50) == [("si", -525000.0, 0.0)]  # aluminium gone in the window
    assert stack(section, 30)[-1] == ("al", 0.0, 200.0)  # kept under the resist
    assert stack(section, 70)[-1] == ("al", 0.0, 200.0)


def test_negative_resist_keeps_the_exposed_part() -> None:
    mask = {"id": "m", "intervalsAre": "clear", "intervals": [[40.0, 60.0]]}
    steps = [
        {
            "id": "s",
            "kind": "spin",
            "thicknessNm": 500,
            "tone": "negative",
            "coverage": "follows-surface",
        },
        {"id": "e", "kind": "expose", "mask": "m"},
        {"id": "v", "kind": "develop"},
    ]
    section = run(doc(steps, [mask]))
    assert stack(section, 50)[-1][0] == "resist"
    assert stack(section, 20)[-1][0] == "si"


def test_wet_isotropic_etch_undercuts_the_mask_by_the_depth() -> None:
    # 1 µm oxide, resist window 40..60 µm, etch through: undercut 1 µm under each mask edge
    mask = {"id": "m", "intervalsAre": "clear", "intervals": [[40.0, 60.0]]}
    steps = [
        {
            "id": "d",
            "kind": "deposit",
            "material": "sio2",
            "thicknessNm": 1000,
            "mode": "directional",
        },
        {
            "id": "s",
            "kind": "spin",
            "thicknessNm": 1000,
            "tone": "positive",
            "coverage": "follows-surface",
        },
        {"id": "e", "kind": "expose", "mask": "m"},
        {"id": "v", "kind": "develop"},
        {"id": "x", "kind": "etch", "material": "sio2", "method": "wet-isotropic"},
    ]
    section = run(doc(steps, [mask], length=100.0, columns=2000))  # dx = 50 nm
    # under the resist 0.5 µm from the edge: the oxide top part is gone (overhang)
    col = stack(section, 39.5)
    assert col[-1][0] == "resist" and all(m != "sio2" or z1 < 1000 for m, _, z1 in col)
    # 1.5 µm from the edge the oxide is complete
    assert ("sio2", 0.0, 1000.0) in stack(section, 38.5)
    # in the window the oxide is gone
    assert stack(section, 50) == [("si", -525000.0, 0.0)]


def test_koh_side_walls_are_at_54_74_degrees() -> None:
    # 200 µm window, 50 µm deep: bottom width 200 - 2*50/sqrt(2) = 129.29 µm
    mask = {"id": "m", "intervalsAre": "clear", "intervals": [[150.0, 350.0]]}
    steps = [
        {
            "id": "n",
            "kind": "deposit",
            "material": "si3n4",
            "thicknessNm": 100,
            "mode": "directional",
        },
        {
            "id": "s",
            "kind": "spin",
            "thicknessNm": 1000,
            "tone": "positive",
            "coverage": "follows-surface",
        },
        {"id": "e", "kind": "expose", "mask": "m"},
        {"id": "v", "kind": "develop"},
        {"id": "x", "kind": "etch", "material": "si3n4", "method": "dry-anisotropic"},
        {"id": "r", "kind": "strip", "material": "resist"},
        {
            "id": "k",
            "kind": "etch",
            "material": "si",
            "method": "koh-anisotropic",
            "depthNm": 50000,
        },
    ]
    # 4000 columns is the most a cut may have (process.MAX_COLUMNS), so dx = 0.125 µm
    section = run(doc(steps, [mask], length=500.0, columns=process.MAX_COLUMNS))
    bottom = [
        section.x(i)
        for i, col in enumerate(section.columns)
        if col and abs(col[-1].z1 + 50000) < 1e-6
    ]
    width = bottom[-1] - bottom[0] + section.dx_um
    assert width == pytest.approx(200 - 2 * 50 / math.sqrt(2), abs=2 * section.dx_um)
    # half way down the wall: depth = u * tan(54.74°)
    x = 150 + 10.0
    top = process_sim.top(process_sim.column_at(section, x))
    assert -top == pytest.approx((x - 150) * math.sqrt(2) * 1000, rel=0.02)


def test_narrow_koh_window_ends_in_a_v_groove() -> None:
    mask = {"id": "m", "intervalsAre": "clear", "intervals": [[45.0, 55.0]]}
    steps = [
        {
            "id": "n",
            "kind": "deposit",
            "material": "si3n4",
            "thicknessNm": 100,
            "mode": "directional",
        },
        {
            "id": "s",
            "kind": "spin",
            "thicknessNm": 1000,
            "tone": "positive",
            "coverage": "follows-surface",
        },
        {"id": "e", "kind": "expose", "mask": "m"},
        {"id": "v", "kind": "develop"},
        {"id": "x", "kind": "etch", "material": "si3n4", "method": "dry-anisotropic"},
        {"id": "r", "kind": "strip", "material": "resist"},
        {
            "id": "k",
            "kind": "etch",
            "material": "si",
            "method": "koh-anisotropic",
            "depthNm": 50000,
        },
    ]
    section = run(doc(steps, [mask], columns=2000))
    deepest = -min(process_sim.top(col) for col in section.columns)
    assert deepest == pytest.approx(5.0 * math.sqrt(2) * 1000, rel=0.02)  # 7.07 µm, not 50 µm


def test_liftoff_keeps_metal_only_in_the_resist_openings() -> None:
    showcase_doc = showcase.process_template("thin-film-resistor")
    section = run(showcase_doc)
    assert stack(section, 75)[-1][0] == "pt"  # inside the pad window 40..110
    assert stack(section, 125)[-1][0] == "sio2"  # between windows: oxide on top
    assert all(m != "resist" for col in section.columns for m in (s.mat for s in col))


def test_conformal_deposition_rounds_a_step() -> None:
    # 1 µm tall oxide line, conformal 500 nm nitride: 250 nm beside the step the surface rises
    mask = {"id": "m", "intervalsAre": "opaque", "intervals": [[40.0, 60.0]]}
    steps = [
        {
            "id": "d",
            "kind": "deposit",
            "material": "sio2",
            "thicknessNm": 1000,
            "mode": "directional",
        },
        {
            "id": "s",
            "kind": "spin",
            "thicknessNm": 1000,
            "tone": "positive",
            "coverage": "follows-surface",
        },
        {"id": "e", "kind": "expose", "mask": "m"},
        {"id": "v", "kind": "develop"},
        {"id": "x", "kind": "etch", "material": "sio2", "method": "dry-anisotropic"},
        {"id": "r", "kind": "strip", "material": "resist"},
        {
            "id": "c",
            "kind": "deposit",
            "material": "si3n4",
            "thicknessNm": 500,
            "mode": "conformal",
        },
    ]
    section = run(doc(steps, [mask], columns=4000))  # dx = 25 nm
    on_line = process_sim.top(process_sim.column_at(section, 50))
    far = process_sim.top(process_sim.column_at(section, 30))
    near = process_sim.top(process_sim.column_at(section, 60.25))
    assert on_line == pytest.approx(1500, abs=1e-6)
    assert far == pytest.approx(500, abs=1e-6)
    assert near > 1000  # sidewall coverage


def test_every_showcase_process_runs_and_draws_each_step() -> None:
    for item in showcase.projects():
        if not item["hasProcess"]:
            continue
        document = showcase.process_template(item["id"])
        result = process.simulate(document)
        assert len(result["steps"]) == len(document["steps"]) + 1
        assert all(snapshot["shapes"] for snapshot in result["steps"])
        # a showcase project teaches the normal case: no step may end in a warning
        assert [snap["warnings"] for snap in result["steps"] if snap["warnings"]] == []


def broken_metal(section: process_sim.Section) -> list[float]:
    """Positions (µm) where two neighbouring columns carry metal that does not touch."""
    metal = [
        [(seg.z0, seg.z1) for seg in col if seg.mat in process_sim.METALS]
        for col in section.columns
    ]
    return [
        (i + 1) * section.dx_um
        for i, (left, right) in enumerate(zip(metal, metal[1:], strict=False))
        if left
        and right
        and max(min(a[1], b[1]) - max(a[0], b[0]) for a in left for b in right) <= 0
    ]


@pytest.mark.parametrize("project_id", [item["id"] for item in showcase.projects()])
def test_no_metal_lead_of_an_example_is_cut_at_a_step(project_id: str) -> None:
    assert broken_metal(run(showcase.process_template(project_id))) == []


def test_the_aluminium_of_the_pressure_sensor_must_be_thicker_than_the_oxide_step() -> None:
    document = showcase.process_template("pressure-sensor")
    film = next(step for step in document["steps"] if step.get("material") == "al")
    assert film["thicknessNm"] == 1000
    section = run(document)
    film["thicknessNm"] = 500  # the step beside the resistor is 653 nm high: the lead breaks
    thin = run(document)
    assert broken_metal(thin) == pytest.approx([736, 838, 1962, 2064])

    def leads(of: process_sim.Section) -> list[bool]:
        return [any(seg.mat == "al" for seg in col) for col in of.columns]

    # the wet etch still clears the thicker film: four separate leads, the same ones as before
    assert leads(section) == leads(thin)
    row = leads(section)
    assert sum(right and not left for left, right in zip([False, *row], row, strict=False)) == 4


def test_pressure_sensor_membrane_is_20_um_and_its_edges_where_koh_puts_them() -> None:
    section = run(showcase.process_template("pressure-sensor"))
    centre = process_sim.column_at(section, 1400)
    si = [seg for seg in centre if seg.mat == "si"]
    assert sum(seg.z1 - seg.z0 for seg in si) == pytest.approx(
        20000, abs=1100
    )  # minus oxidation consumption
    edge = 400 + 505 / math.sqrt(2)
    assert len([s for s in process_sim.column_at(section, edge - 10) if s.mat == "si"]) >= 1
    thick = sum(s.z1 - s.z0 for s in process_sim.column_at(section, edge - 10) if s.mat == "si")
    assert thick > 30000


def test_ten_step_resistor_process_has_ten_steps_and_validates() -> None:
    document = showcase.process_template("thin-film-resistor")
    assert len(document["steps"]) == 10
    process.validate(document)


@pytest.mark.parametrize(
    "change, message",
    [
        (lambda d: d["steps"].append({"id": "s1", "kind": "clean"}), "used twice"),
        (lambda d: d["steps"].append({"id": "z", "kind": "melt"}), "unknown kind"),
        (lambda d: d["steps"].append({"id": "z", "kind": "expose", "mask": "nope"}), "not defined"),
        (lambda d: d["steps"].append({"id": "z", "kind": "oxidize", "side": "front"}), "Deal"),
        (
            lambda d: d["steps"].append(
                {
                    "id": "z",
                    "kind": "deposit",
                    "material": "al",
                    "thicknessNm": -1,
                    "mode": "directional",
                }
            ),
            "greater than zero",
        ),
        (
            lambda d: d["steps"].append(
                {
                    "id": "z",
                    "kind": "deposit",
                    "material": "al",
                    "thicknessNm": 1,
                    "mode": "directional",
                    "colour": "red",
                }
            ),
            "unknown fields",
        ),
        (lambda d: d["cut"].update(columns=5), "Cut columns"),
    ],
)
def test_invalid_processes_are_refused_with_the_place_named(change, message) -> None:
    document = copy.deepcopy(showcase.process_template("thin-film-resistor"))
    change(document)
    with pytest.raises(ProjectError, match=message):
        process.validate(document)


def test_a_furnace_step_with_resist_or_metal_is_refused() -> None:
    steps = [
        {
            "id": "s",
            "kind": "spin",
            "thicknessNm": 500,
            "tone": "positive",
            "coverage": "follows-surface",
        },
        {"id": "o", "kind": "oxidize", "side": "front", "thicknessNm": 100},
    ]
    with pytest.raises(ProjectError, match="photoresist"):
        process.simulate(doc(steps))
    steps = [
        {"id": "d", "kind": "deposit", "material": "al", "thicknessNm": 100, "mode": "directional"},
        {"id": "o", "kind": "oxidize", "side": "front", "thicknessNm": 100},
    ]
    with pytest.raises(ProjectError, match="furnace"):
        process.simulate(doc(steps))


def test_strip_refuses_covered_resist_without_liftoff() -> None:
    steps = [
        {
            "id": "s",
            "kind": "spin",
            "thicknessNm": 500,
            "tone": "positive",
            "coverage": "follows-surface",
        },
        {"id": "d", "kind": "deposit", "material": "al", "thicknessNm": 100, "mode": "directional"},
        {"id": "r", "kind": "strip", "material": "resist"},
    ]
    with pytest.raises(ProjectError, match="lift-off"):
        process.simulate(doc(steps))


def test_digest_changes_when_a_thickness_changes() -> None:
    document = showcase.process_template("thin-film-resistor")
    before = process.digest(document)
    document["steps"][6]["thicknessNm"] = 150
    assert process.digest(document) != before


# --- From the review of December 2026. All but the quarter circle and a few of the refused values
# --- failed on the first version.
def dep(name: str, material: str, nm: float, mode: str = "directional", **more) -> dict:
    return {
        "id": name,
        "kind": "deposit",
        "material": material,
        "thicknessNm": nm,
        "mode": mode,
        **more,
    }


def etch(name: str, material: str, method: str, **more) -> dict:
    return {"id": name, "kind": "etch", "material": material, "method": method, **more}


def litho(name: str, mask: str = "m", side: str = "front", nm: float = 1000) -> list[dict]:
    return [
        {
            "id": f"{name}-spin",
            "kind": "spin",
            "thicknessNm": nm,
            "tone": "positive",
            "coverage": "follows-surface",
            "side": side,
        },
        {"id": f"{name}-expose", "kind": "expose", "mask": mask, "side": side},
        {"id": f"{name}-develop", "kind": "develop", "side": side},
    ]


STRIP = {"id": "strip", "kind": "strip", "material": "resist"}
WINDOW = [{"id": "m", "intervalsAre": "clear", "intervals": [[40.0, 60.0]]}]
BORON = {
    "id": "b",
    "kind": "diffuse",
    "dopant": "boron",
    "temperatureC": 1000,
    "timeMin": 30,
    "profile": "constant-source",
    "surfaceCm3": 1e19,
    "backgroundCm3": 1e15,
}

OXIDE_60 = {
    "id": "o60",
    "kind": "oxidize",
    "side": "front",
    "ambient": "dry",
    "temperatureC": 1000,
    "timeMin": 60,
}


def messages(document: dict) -> tuple[list[str], list[str]]:
    """(warnings, notes) of the last step."""
    last = process.simulate(document)["steps"][-1]
    return last["warnings"], last["notes"]


def told(steps: list[dict], masks: list[dict] | None = None, **cut) -> list[list[str]]:
    """The warnings of each step."""
    result = process.simulate(doc(steps, masks if masks is not None else WINDOW, **cut))
    return [step["warnings"] for step in result["steps"][1:]]


LIFT = {"id": "lift", "kind": "strip", "material": "resist", "liftoff": True, "side": "front"}


@pytest.mark.parametrize("columns", [60, 600, 2000])
def test_a_conformal_film_never_lifts_off_whatever_the_columns(columns) -> None:
    # 200 nm on 1000 nm of resist: the columns of the coarse drawing are 1667 nm wide.
    flow = [*litho("l"), dep("cr", "cr", 200, "conformal"), LIFT]
    [text] = told(flow, columns=columns)[-1]
    assert "lift-off will fail" in text and "directional" in text
    flow[-2] = dep("cr", "cr", 200)
    assert told(flow, columns=columns) == [[]] * 5
    # A film that is as thick as the resist closes the opening as well.
    flow[-2] = dep("cr", "cr", 1000)
    assert "lift-off will fail" in told(flow, columns=columns)[-1][0]
    # What is below the resist is not lifted.
    flow = [dep("n", "si3n4", 200, "conformal"), *litho("l"), dep("cr", "cr", 200), LIFT]
    assert told(flow, columns=columns) == [[]] * 6


def test_a_lift_off_without_an_opening_is_named() -> None:
    spin, expose, develop = litho("l")
    film = [dep("cr", "cr", 50, "conformal"), dep("au", "au", 200)]
    warned = told([spin, expose, *film, LIFT])
    assert warned == [
        [],
        [],
        ["The resist was exposed and not developed. Add the step Develop before the film."],
        [],
        [
            "The lift-off takes all the cr and au away in this cut: the resist has no opening "
            "here. Was it developed?"
        ],
    ]
    negative = {**spin, "tone": "negative"}
    assert "not developed" in told([negative, expose, *film])[2][0]
    # Developed resist, resist that never saw light, and two resists of different kinds are fine.
    assert told([spin, expose, develop, dep("au", "au", 200), LIFT]) == [[]] * 5
    assert told([spin, dep("al", "al", 20)]) == [[], []]
    other = [{"id": "m2", "intervalsAre": "clear", "intervals": [[50.0, 100.0]]}]
    second = litho("k", "m2")
    second[0]["tone"] = "negative"
    left = [{"id": "m", "intervalsAre": "clear", "intervals": [[40.0, 100.0]]}]
    assert told([spin, expose, develop, *second, dep("al", "al", 20)], left + other)[-1] == []


def test_a_line_that_is_drawn_too_wide_is_named() -> None:
    line = [{"id": "m", "intervalsAre": "opaque", "intervals": [[1.0, 1.08], [2.0, 2.5]]}]
    assert told(litho("l"), line, length=3, columns=60) == [
        [],
        [
            "The mask feature from 1 to 1.08 µm is 0.08 µm wide and is drawn 0.1 µm wide, because "
            "one column is 0.05 µm. Use more columns or a shorter cut."
        ],
        [],
    ]
    assert told(litho("l"), line, length=3, columns=600) == [[]] * 3
    # A gap counts like a line, and only the worst place is named.
    lines = [[1.0, 1.5], [1.62, 2.0], [2.0, 9.0]]
    gap = [{"id": "m", "intervalsAre": "opaque", "intervals": lines}]
    [text] = told(litho("l"), gap, length=3, columns=60)[1]
    assert "from 1.5 to 1.62 µm is 0.12 µm wide and is drawn 0.1 µm wide" in text


def beam(distance: float | None, anchor: bool) -> list[dict]:
    """A polysilicon beam from 40 to 160 µm on 2 µm of oxide, with or without a foot."""
    foot = [
        *litho("f", "foot"),
        etch("hole", "sio2", "dry-anisotropic"),
        {**STRIP, "id": "s1"},
    ]
    return [
        dep("ox", "sio2", 2000),
        *(foot if anchor else []),
        dep("poly", "polysi", 2000, "conformal"),
        *litho("b", "beam"),
        etch("cut", "polysi", "dry-anisotropic"),
        STRIP,
        {"id": "r", "kind": "release", "material": "sio2"}
        | ({} if distance is None else {"depthNm": distance}),
        {"id": "again", "kind": "release", "material": "sio2", "depthNm": 10.0},
    ]


BEAM = [
    {"id": "beam", "intervalsAre": "opaque", "intervals": [[40.0, 160.0]]},
    {"id": "foot", "intervalsAre": "clear", "intervals": [[50.0, 70.0]]},
]


def test_a_beam_without_a_foot_is_named() -> None:
    warned = told(beam(110_000, anchor=False), BEAM, length=200, columns=800)
    assert warned[:-1] == [[]] * 7 + [
        [
            "The polysi from 40 to 160 µm is held by nothing in this cut. The cut shows only one "
            "line: the part may be held in front of it or behind it."
        ]
    ]
    assert not any("held by nothing" in text for text in warned[-1])  # said once
    assert told(beam(110_000, anchor=True), BEAM, length=200, columns=800)[:-1] == [[]] * 13
    # Fingers beside an anchored plate can hang on a spine that the cut does not show: no warning.
    comb = [{**BEAM[0], "intervals": [[40.0, 100.0], [110.0, 114.0], [120.0, 124.0]]}, BEAM[1]]
    steps = beam(110_000, anchor=True)[:-1]
    released = process.simulate(doc(steps, comb, length=200, columns=800))["steps"][-1]
    assert released["warnings"] == []
    assert released["notes"][0].startswith("The polysi from 110 to 114 µm is held by nothing")
    assert released["notes"][0].endswith("1 more part is loose as well.")
    assert "If it should have a foot here, open the layer below it before this film." in (
        released["notes"][0]
    )
    # A beam that goes on beyond the end of the cut is held there or not: the cut cannot tell.
    longer = [{**BEAM[0], "intervals": [[40.0, 300.0]]}]
    assert told(beam(110_000, anchor=False), longer, length=200, columns=800)[-2] == []


def test_a_release_without_a_distance_says_its_distance_and_what_stays() -> None:
    steps = beam(None, anchor=False)[:-1]
    result = process.simulate(doc(steps, BEAM, length=200, columns=800))["steps"][-1]
    assert result["notes"] == [
        "No distance given: 2000 nm is used, the thickness of the layer."
    ]
    assert result["warnings"] == [
        "The sio2 is not all gone: from 42 to 158 µm it still holds the layer above. Give a longer "
        "distance."
    ]
    # Nothing lies on the oxide any more, or the distance was a decision: no word.
    bare = [dep("ox", "sio2", 2000), {"id": "r", "kind": "release", "material": "sio2"}]
    assert told(bare, []) == [[], []]
    assert told(beam(5000, anchor=False)[:-1], BEAM, length=200, columns=800)[-1] == []


def test_a_release_speaks_only_of_the_oxide_that_it_etched() -> None:
    def released(steps, *intervals) -> list[str]:
        masks = [
            {**mask, "intervals": [list(at)]} for mask, at in zip(BEAM, intervals, strict=True)
        ]
        return process.simulate(doc(steps, masks))["steps"][-1]["warnings"]

    below = [dep("o", "sio2", 500), dep("n", "si3n4", 200)]
    back = [{"id": "o", "kind": "oxidize", "side": "back", "thicknessNm": 500}]
    steps = beam(None, anchor=True)[:-1]
    for before in ([], below, back):  # the oxide below the beam is gone; the other one is covered
        assert released(before + steps, (46, 54), (48, 52)) == []
    [text] = released(below + steps, (30, 70), (32, 36))
    assert text == (
        "The sio2 is not all gone: from 36 to 68 µm it still holds the layer above. Give a longer "
        "distance."
    )
    # Nothing was reached: a longer distance would not help.
    covered = [*below, {"id": "r", "kind": "release", "material": "sio2"}]
    assert told(covered, [])[-1] == ["No sio2 is uncovered here: nothing was etched."]


def test_undercut_is_a_quarter_circle() -> None:
    # An etch through a 1 µm film just reaches its bottom: the side of the cut is a circle of 1 µm
    # around the mask edge. At u beside the edge the film is gone above height 1 - sqrt(1 - u²).
    steps = [dep("d", "sio2", 1000), *litho("l"), etch("x", "sio2", "wet-isotropic")]
    section = run(doc(steps, WINDOW, length=100, columns=4000))
    for u in (0.2, 0.5, 0.8):
        index = int((40.0 - u) / section.dx_um)
        beside = 40.0 - section.x(index)
        oxide = [seg for seg in section.columns[index] if seg.mat == "sio2"]
        left = sum(seg.z1 - seg.z0 for seg in oxide)
        # one column of 25 nm is the accuracy of the drawing
        low = 1000 * (1 - math.sqrt(max(0.0, 1 - (beside - 0.025) ** 2)))
        high = 1000 * (1 - math.sqrt(1 - (beside + 0.025) ** 2))
        assert low - 1 <= left <= high + 1, (u, left, low, high)


def test_two_half_etches_give_the_same_drawing_as_one() -> None:
    film = [dep("d", "sio2", 1000), *litho("l")]
    one = run(doc([*film, etch("x", "sio2", "wet-isotropic", depthNm=1000)], WINDOW, columns=4000))
    half = [etch(name, "sio2", "wet-isotropic", depthNm=500) for name in ("x", "y")]
    two = run(doc([*film, *half], WINDOW, columns=4000))
    for x in (39.2, 39.5, 39.8, 50.0, 60.5):
        a = sum(z1 - z0 for mat, z0, z1 in stack(one, x) if mat == "sio2")
        b = sum(z1 - z0 for mat, z0, z1 in stack(two, x) if mat == "sio2")
        assert a == pytest.approx(b, abs=60), x  # the circle is steep: one column of 25 nm

    silicon = [
        dep("n", "si3n4", 100),
        *litho("l"),
        etch("e", "si3n4", "dry-anisotropic"),
        STRIP,
    ]
    one = run(doc([*silicon, etch("k", "si", "koh-anisotropic", depthNm=10000)], WINDOW))
    half = [etch(name, "si", "koh-anisotropic", depthNm=5000) for name in ("k", "k2")]
    two = run(doc([*silicon, *half], WINDOW))
    for x in (41.05, 45.05, 50.05, 58.05):
        assert stack(one, x)[0] == pytest.approx(stack(two, x)[0]), x


def test_a_wet_etch_does_not_pass_through_another_layer() -> None:
    steps = [
        dep("a", "sio2", 500),
        dep("n", "si3n4", 100),
        dep("b", "sio2", 1000),
        etch("x", "sio2", "wet-isotropic", overetchPercent=50),
    ]
    assert stack(run(doc(steps)), 50)[1:] == [("sio2", 0.0, 500.0), ("si3n4", 500.0, 600.0)]


def test_a_release_attacks_the_side_wall_that_a_dry_etch_opened() -> None:
    # 1 µm oxide under 0.5 µm polysilicon, both cut open between 40 and 60 µm; 2 µm of etching
    # removes the oxide up to 2 µm beside the hole and leaves the polysilicon hanging.
    steps = [
        dep("a", "sio2", 1000),
        dep("p", "polysi", 500),
        *litho("l"),
        etch("x", "polysi", "dry-anisotropic"),
        etch("y", "sio2", "dry-anisotropic"),
        STRIP,
        {"id": "z", "kind": "release", "material": "sio2", "depthNm": 2000},
    ]
    section = run(doc(steps, WINDOW))
    assert stack(section, 39.05)[1:] == [("polysi", 1000.0, 1500.0)]
    assert stack(section, 37.05)[1:] == [("sio2", 0.0, 1000.0), ("polysi", 1000.0, 1500.0)]


def test_oxidation_goes_on_below_a_shallow_junction_and_below_a_deposited_oxide() -> None:
    shallow = {**BORON, "dopant": "arsenic", "temperatureC": 950, "timeMin": 20}
    wet = {
        "id": "o",
        "kind": "oxidize",
        "side": "front",
        "ambient": "wet",
        "temperatureC": 1000,
        "timeMin": 60,
    }
    column = stack(run(doc([shallow, wet])), 50)
    expected = calculators.deal_grove("wet", "100", 1000, 1.0)["thickness_um"] * 1000
    assert column[-1][0] == "sio2"
    assert column[-1][2] - column[-1][1] == pytest.approx(expected, abs=0.01)

    steps = [
        {"id": "o1", "kind": "oxidize", "side": "front", "thicknessNm": 100},
        dep("d", "sio2", 100),
        {**wet, "ambient": "dry", "timeMin": 600},
    ]
    column = stack(run(doc(steps)), 50)
    oxide = sum(z1 - z0 for mat, z0, z1 in column if mat == "sio2")
    expected = calculators.deal_grove("dry", "100", 1000, 10.0, 0.2)["thickness_um"] * 1000
    assert oxide == pytest.approx(expected, abs=0.01)
    # silicon is used up only by the oxide that grew: the first 100 nm and the new part
    assert column[0][2] == pytest.approx(-0.44 * (expected - 100), abs=0.01)


def test_a_drive_in_is_measured_from_the_surface() -> None:
    first = {**BORON, "temperatureC": 950, "timeMin": 20}
    second = {
        "id": "d",
        "kind": "diffuse",
        "dopant": "boron",
        "temperatureC": 1100,
        "timeMin": 120,
        "profile": "limited-source",
        "doseCm2": 1e14,
        "backgroundCm3": 1e15,
    }
    column = run(doc([first, second])).columns[500]
    depth = calculators.diffusivity("boron", 1100)
    expected = calculators.junction_depth_gaussian(depth, 7200, 1e14, 1e15) * 1e7
    doped = [seg for seg in column if seg.info.get("doping")]
    assert sum(seg.z1 - seg.z0 for seg in doped) == pytest.approx(expected, abs=0.01)
    assert expected > 1000  # the old answer was the depth of the first step, about 0.12 µm


def test_light_from_the_front_does_not_reach_the_resist_on_the_back() -> None:
    front, back = litho("f"), litho("b", side="back")
    section = run(doc([front[0], back[0], front[1]], WINDOW))
    exposed = [bool(seg.info.get("exposed")) for seg in section.columns[500] if seg.mat == "resist"]
    assert exposed == [False, True]  # bottom to top: back, front


def test_furnace_steps_refuse_resist_and_every_metal() -> None:
    with pytest.raises(ProjectError, match="photoresist"):
        process.simulate(doc([*litho("l"), BORON], WINDOW))
    for metal in ("al", "au", "pt", "cr", "ti", "cu", "ag"):
        for hot in (BORON, {"id": "o", "kind": "oxidize", "side": "front", "thicknessNm": 50}):
            with pytest.raises(ProjectError, match="furnace"):
                process.simulate(doc([dep("d", metal, 10), hot]))


def test_over_etch_deepens_a_timed_dry_etch() -> None:
    steps = [
        dep("d", "al", 1000),
        etch("x", "al", "dry-anisotropic", depthNm=500, overetchPercent=50),
    ]
    assert stack(run(doc(steps)), 50)[-1] == ("al", 0.0, 250.0)
    assert any("750" in note for note in messages(doc(steps))[1])


def test_strip_keeps_to_its_side_and_never_removes_the_wafer() -> None:
    both = [dep("n", "si3n4", 100, side="both")]
    section = run(doc([*both, {"id": "s", "kind": "strip", "material": "si3n4", "side": "back"}]))
    assert [mat for mat, _, _ in stack(section, 50)] == ["si", "si3n4"]
    section = run(
        doc([dep("d", "si", 500), {"id": "s", "kind": "strip", "material": "si"}]),
    )
    assert stack(section, 50) == [("si", -525000.0, 0.0)]


@pytest.mark.parametrize(
    "steps, word",
    [
        ([dep("n", "si3n4", 100), OXIDE_60], "silicon"),
        ([dep("n", "si3n4", 100), BORON], "silicon"),
        (
            [{**OXIDE_60, "temperatureC": 900, "timeMin": 10}],
            "30 nm",
        ),
        (
            [{**OXIDE_60, "ambient": "wet", "temperatureC": 1250, "timeMin": 10}],
            "1200",
        ),
        ([*litho("l", "thin")], "column"),
        ([*litho("l"), etch("k", "si", "koh-anisotropic", depthNm=1000)], "resist"),
        ([{"id": "s", "kind": "strip", "material": "resist"}], "resist"),
    ],
)
def test_a_step_that_does_nothing_or_leaves_its_range_warns(steps, word) -> None:
    thin = {"id": "thin", "intervalsAre": "clear", "intervals": [[50.01, 50.04]]}
    result = process.simulate(doc(steps, [*WINDOW, thin]))
    warnings = [text for snap in result["steps"] for text in snap["warnings"]]
    assert any(word in text for text in warnings), warnings


@pytest.mark.parametrize(
    "change",
    [
        lambda d: d["masks"][0].update(intervals=[[float("nan"), 60]]),
        lambda d: d["masks"][0].update(intervals=[[0, float("inf")]]),
        lambda d: d["masks"][0].update(intervals=[[10**400, 60]]),
        lambda d: d["steps"][0].update(title={"x": 1}),
        lambda d: d["steps"][0].update(note=5),
        lambda d: d["steps"][0].update(thicknessNm=float("nan")),
        lambda d: d["steps"][0].update(thicknessNm=1e300),
        lambda d: d["steps"][0].update(thicknessNm=True),
        lambda d: d["steps"][0].update(thicknessNm=10**400),
        lambda d: d["steps"].append(etch("k", "al", "koh-anisotropic", depthNm=5)),
        lambda d: d["steps"].append(etch("k", "si", "dry-anisotropic", overetchPercent=-150)),
        lambda d: d["steps"].append({**BORON, "surfaceCm3": 1e14}),
        lambda d: d["steps"].append({**BORON, "temperatureC": 20}),
        lambda d: (d["substrate"].pop("orientation"), d["steps"].append(OXIDE_60)),
        lambda d: d["cut"].update(columns=process.MAX_COLUMNS + 1),
        lambda d: d.update(steps="none"),
        lambda d: d.update(steps=[5]),
        lambda d: d.update(masks=[None]),
        lambda d: d.update(substrate=[]),
    ],
)
def test_values_that_cannot_be_drawn_are_refused_with_a_message(change) -> None:
    document = doc([dep("d", "sio2", 100)], copy.deepcopy(WINDOW))
    process.validate(document)
    change(document)
    with pytest.raises(ProjectError):
        process.simulate(document)


def film(material: str, number: int = 1) -> dict:
    size = {"mode": "directional", "thicknessNm": 50}
    return {"id": f"f{number}", "kind": "deposit", "material": material, **size}


@pytest.mark.parametrize(
    ("typed", "meant"),
    [
        ("gold", "au (Gold)"),
        ("Au", "au (Gold)"),
        ("nitride", "si3n4 (Silicon nitride)"),
        ("aluminum", "al (Aluminium)"),
        ("polysilicon", "polysi (Polysilicon)"),
        # Other materials, not a slip of the name: the nearest letters would be a wrong advice.
        ("silicon oxide", "sio2 (Silicon dioxide)"),
        ("aluminium oxide", None),
        ("silicon carbide", None),
        ("silicon oxynitride", None),
        ("silicon nitrid", "si3n4 (Silicon nitride)"),
        ("oxide", "sio2 (Silicon dioxide)"),
        ("chrome", "cr (Chromium)"),
        ("TiN", None),
        ("SiN", None),
        ("tin", None),
        ("polyimide", None),
    ],
)
def test_a_material_that_the_library_does_not_have_is_said(typed: str, meant: str | None) -> None:
    answer = process.simulate(doc([film(typed), film(typed, 2)]))
    said = [note for note in answer["steps"][1]["notes"] if "library" in note]
    assert said == [
        f'"{typed}" is not in the materials library. '
        + (f"Did you mean {meant}?" if meant else "It is drawn, but no values are known for it.")
    ]
    assert not answer["steps"][1]["warnings"]
    assert not [note for note in answer["steps"][2]["notes"] if "library" in note]  # once


def test_an_unknown_material_that_is_only_etched_is_not_called_drawn() -> None:
    etch = {"id": "e", "kind": "etch", "material": "unobtanium",
            "method": "dry-anisotropic"}
    said = process.simulate(doc([etch]))["steps"][1]["notes"]
    assert ('"unobtanium" is not in the materials library. No step before this one puts it on.'
            in said)


def test_a_doping_that_is_a_slip_of_the_keys_is_asked_about() -> None:
    def warned(steps: list[dict]) -> list[str]:
        return process.simulate(doc(steps))["steps"][1]["warnings"]

    slip = warned([{**BORON, "backgroundCm3": 1016}])
    assert any("Doping of the wafer: 1016 per cm³ is outside the usual" in text
               and "Did you mean 1e16 per cm³?" in text for text in slip)
    assert not any("usual" in text for text in warned([BORON]))


def test_a_material_of_the_library_and_the_examples_get_no_such_note() -> None:
    assert not process.simulate(doc([film("au")]))["steps"][1]["notes"]
    wafer = process.simulate(doc([], substrate="Si"))["steps"][0]
    assert wafer["notes"] == ['"Si" is not in the materials library. Did you mean si (Silicon)?']
    for item in showcase.projects():
        if item["hasProcess"]:
            steps = process.simulate(showcase.process_template(item["id"]))["steps"]
            assert not [note for step in steps for note in step["notes"] if "library" in note]


def test_the_same_number_written_another_way_keeps_the_digest() -> None:
    # a browser writes 525 and 10000000000000000000 where Python wrote 525.0 and 1e+19
    a, b = doc([BORON]), doc([{**BORON, "surfaceCm3": 10**19, "timeMin": 30.0}])
    b["substrate"]["thicknessUm"] = 525
    assert process.digest(a) == process.digest(b)


def test_the_largest_drawing_stays_quick_and_a_larger_one_is_refused() -> None:
    steps = [
        dep("a", "sio2", 2000),
        *litho("l"),
        etch("x", "sio2", "dry-anisotropic"),
        STRIP,
        dep("c", "si3n4", 1e6, "conformal"),
        {"id": "z", "kind": "release", "material": "sio2", "depthNm": 1e6},
    ]
    started = time.perf_counter()
    process.simulate(doc(steps, WINDOW, columns=process.MAX_COLUMNS))
    # well below one second here; the first version took seconds for each of the two last steps
    assert time.perf_counter() - started < 20
    lines = [[x / 10, x / 10 + 0.05] for x in range(1000)]
    many = [{"id": "m", "intervalsAre": "clear", "intervals": lines}]
    steps = [step for k in range(process.MAX_STEPS // 3) for step in litho(f"l{k}", nm=100)]
    with pytest.raises(ProjectError, match="rectangles|calculation points"):
        process.simulate(doc(steps, many, columns=process.MAX_COLUMNS))


@pytest.mark.parametrize(
    "step",
    [
        {"kind": "deposit", "material": "sio2", "mode": "conformal", "side": "both"},
        {"kind": "spin", "tone": "positive", "coverage": "planarizing"},
    ],
)
def test_a_film_thinner_than_an_atom_is_asked_about(step) -> None:
    def warned(thickness: float) -> list[str]:
        document = doc([{"id": "film", **step, "thicknessNm": thickness}])
        warnings = process.simulate(document)["steps"][-1]["warnings"]
        return [text for text in warnings if "atom" in text]

    assert warned(0.0964) == ["0.0964 nm is thinner than an atom. Did you mean 96.4 nm?"]
    assert warned(0.0001) == ["0.0001 nm is thinner than an atom."]
    assert warned(0.3) == warned(96.4) == []


def test_the_films_of_the_process_are_read_from_the_top_down_as_light_meets_them() -> None:
    def films(steps: list[dict], **more) -> dict:
        return process.simulate(doc(steps, **more))["films"]

    coating = [dep("a", "al2o3", 82.1), dep("b", "zro2", 129.8), dep("c", "mgf2", 96.4)]
    assert films(coating, substrate="sio2") == {
        "xUm": 50.05,
        "everywhere": True,
        "layers": [
            {"material": "mgf2", "thicknessNm": 96.4},
            {"material": "zro2", "thicknessNm": 129.8},
            {"material": "al2o3", "thicknessNm": 82.1},
        ],
    }
    assert films([])["layers"] == []
    # Two films of one material are one film for the light, an oxide counts with its whole
    # thickness (0.44 of it lies below the old surface), and a film on the back does not count.
    oxide = {"id": "o", "kind": "oxidize", "thicknessNm": 100, "side": "front"}
    thick = [oxide, dep("a", "sio2", 50)]
    assert films([*thick, dep("m", "al", 200, side="back")])["layers"] == [
        {"material": "sio2", "thicknessNm": 150.0}
    ]
    # An open stretch in the middle: the films there are said, and that it is not so everywhere.
    masks = [{"id": "m", "intervalsAre": "clear", "intervals": [[40.0, 60.0]]}]
    steps = [dep("a", "sio2", 50), dep("b", "al", 20), *litho("l")]
    opened = films([*steps, etch("e", "al", "dry-anisotropic", depthNm=20)], masks=masks)
    assert opened["layers"][-1] == {"material": "sio2", "thicknessNm": 50.0}
    assert "al" not in {film["material"] for film in opened["layers"]}
    assert opened["everywhere"] is False


def test_an_open_gap_is_a_film_of_nothing_and_a_hole_in_the_wafer_has_no_films() -> None:
    seg, wafer = process_sim.Seg, {process_sim.SUBSTRATE: True}
    lifted = [seg(-1000, 0, "si", wafer), seg(500, 700, "au"), seg(700, 720, "ti")]
    assert process_sim.films(process_sim.Section(1.0, [lifted]))["layers"] == [
        {"material": "ti", "thicknessNm": 20.0},
        {"material": "au", "thicknessNm": 200.0},
        {"material": None, "thicknessNm": 500.0},
    ]
    assert process_sim.films(process_sim.Section(1.0, [[seg(0, 5, "au")]]))["layers"] is None
