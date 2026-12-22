"""What a person reads when a project file is refused, and what is checked only before a save."""

import json
from copy import deepcopy
from pathlib import Path

import pytest
from jsonschema import Draft202012Validator
from nanomuckd import pdks
from nanomuckd.adapters.waveform_checks import impossible
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.projects.refusal import PARTS, refusal
from nanomuckd.targets import wafer_space

ROOT = Path(__file__).resolve().parents[2]
SCHEMA = json.loads((ROOT / "schemas/project.schema.json").read_text(encoding="utf-8"))
ANALOG = {"engine": "ngspice", "netlist": "rc.spice",
          "analysis": {"type": "transient", "step": "1u", "stop": "1m", "signals": ["v(out)"]}}
CHECK = {"name": "Settled", "signal": "v(out)", "at": "1m", "minimum": 0.9}
LAYOUT = {"engine": "magic", "source": "a.mag", "cell": "a", "pdk": "sky130A",
          "reference": {"cell": "a", "spice": "a.spice"}}
ASIC = {"flow": "librelane", "pdk": "sky130A", "scl": "sky130_fd_sc_hd",
        "clock": {"port": "clk", "periodNs": 25}}
SIMULATION = {"engine": "verilator", "top": "tb", "trace": True}
MEASURED = {"name": "level", "signal": "v(out)"}
NOISE = {"distribution": "normal", "mean": 1, "sigma": 0.1}


def without(value: dict, *names: str, **more) -> dict:
    return {key: item for key, item in value.items() if key not in names} | more


def measured(**more) -> dict:
    return {"analog": ANALOG, "monteCarlo": {"samples": 5, "seed": 1,
                                             "measurements": [MEASURED | more]}}


def spread(value) -> dict:
    return {"analog": ANALOG, "monteCarlo": {"samples": 5, "seed": 1, "parameters": {"r": value},
                                             "measurements": [MEASURED]}}


def said(**parts) -> str:
    with pytest.raises(ProjectError) as refused:
        ProjectService()._validate({"schemaVersion": 1, "name": "P", **parts})
    prefix = "Invalid project descriptor at "
    assert str(refused.value).startswith(prefix)
    return str(refused.value).removeprefix(prefix)


@pytest.mark.parametrize(("parts", "sentence"), [
    ({"asic": ASIC}, "project: Digital ASIC build cannot work without RTL inputs, and this project "
                     "has none. Add RTL inputs in Project settings."),
    ({"asic": ASIC, "simulation": SIMULATION},
     "project: Digital simulation and Digital ASIC build cannot work without RTL inputs, and this "
     "project has none. Add RTL inputs in Project settings."),
    ({"analog": without(ANALOG, "netlist")}, 'analog: It needs "netlist", or "schematic".'),
    ({"analog": ANALOG | {"checks": [without(CHECK, "minimum")]}},
     'analog.checks.0 (Settled): It needs "minimum", or "maximum".'),
    ({"analog": ANALOG | {"checks": [CHECK, without(CHECK, "at", name="Later")]}},
     'analog.checks.1 (Later): It needs "at", or "from", "to" and "statistic".'),
    ({"analog": ANALOG | {"checks": [without(CHECK, "at", **{"from": "0", "to": "1m"})]}},
     'analog.checks.0 (Settled): It needs "statistic".'),
    ({"analog": ANALOG | {"checks": [CHECK | {"from": "0"}]}},
     'analog.checks.0 (Settled): It needs "at", or "from", "to" and "statistic", and not both.'),
    ({"layout": LAYOUT | {"reference": {"cell": "a"}}},
     'layout.reference: It needs "library", or "spice".'),
    ({"layout": LAYOUT | {"reference": {"cell": "a", "spice": "a.spice", "library": "cells"}}},
     'layout.reference: It needs "library", or "spice", and not both.'),
    (spread(without(NOISE, "sigma")),
     "monteCarlo.parameters.r: 'sigma' is a required property"),
    (spread(NOISE | {"sigma": 0}), "monteCarlo.parameters.r.sigma: It must be more than 0."),
    (spread(NOISE | {"distribution": "other"}),
     'monteCarlo.parameters.r: "distribution" must be "normal" or "uniform".'),
    (spread(3), "monteCarlo.parameters.r: It must be a group of settings."),
    (measured(statistic="maximum", at="1m"),
     'monteCarlo.measurements.0 (level): Use "at" alone, or "from" with "to" and a "statistic".'),
    (measured(**{"from": "1m"}), 'monteCarlo.measurements.0 (level): "from" needs "to" as well.'),
    (measured(to="1m"), 'monteCarlo.measurements.0 (level): "to" needs "from" as well.'),
    ({"analog": ANALOG | {"netlist": "../rc.spice"}},
     'analog.netlist: "../rc.spice" is not a place inside the project folder. Write it from the '
     'project folder on, for example src/top.sv, without ".." and without a drive.'),
    ({"analog": ANALOG | {"analysis": ANALOG["analysis"] | {"stop": "soon"}}},
     'analog.analysis.stop: "soon" is not in the accepted form. An example of this form: 10u'),
    ({"analog": ANALOG | {"analysis": ANALOG["analysis"] | {"stop": "10,5u"}}},
     'analog.analysis.stop: "10,5u" is not in the accepted form. Write the number with a point: '
     '10.5u'),
    ({"analog": ANALOG | {"analysis": ANALOG["analysis"] | {"stop": "-5u"}}},
     'analog.analysis.stop: "-5u" is not in the accepted form. An example of this form: 10u'),
    ({"analog": ANALOG | {"analysis": {"type": "ac", "source": "Vin", "start": "1", "stop": "-5",
                                       "points": 10, "signals": ["v(out)"]}}},
     'analog.analysis.stop: "-5" is not in the accepted form. An example of this form: 10u'),
    ({"analog": ANALOG | {"checks": []}}, "analog.checks: It needs at least 1 entry."),
    ({"analog": ANALOG | {"corner": {"a": 1}}},
     "analog.corner: This value is not possible here. Use one of these: tt, ss, ff, sf, fs."),
])
def test_a_refusal_names_the_place_and_what_is_missing(parts: dict, sentence: str) -> None:
    assert said(**parts) == sentence


def test_a_voltage_sweep_may_end_below_zero() -> None:
    sweep = {"type": "dc", "source": "Vin", "start": "-1.8", "stop": "-0.2", "step": "10m",
             "signals": ["v(out)"]}
    ProjectService()._validate({"schemaVersion": 1, "name": "P",
                                "analog": ANALOG | {"analysis": sweep}})


def test_the_sentences_the_documents_quote_stay() -> None:
    assert said(schemaVersion=2) == "schemaVersion: 1 was expected"
    assert said(futureField=1) == ("project: Additional properties are not allowed "
                                   "('futureField' was unexpected)")


def test_a_setting_that_takes_more_than_one_kind_names_them() -> None:
    error = next(Draft202012Validator({"type": ["integer", "number", "string"]}).iter_errors([]))
    assert refusal(error, []) == "project: It must be a number or text."


def places(value, path=()):
    yield path
    items = value.items() if isinstance(value, dict) else enumerate(value) if isinstance(
        value, list) else ()
    for key, item in items:
        yield from places(item, (*path, key))


@pytest.mark.parametrize("example", ["ttihp-mcu", "sky130-ota", "pwm-analog-lab", "rc-transient",
                                     "microfabrication-process", "chip-padframe", "chip-blocks",
                                     "digital-verification", "multi-block", "ws-chip"])
def test_no_refusal_prints_a_group_of_settings(example: str) -> None:
    """Every place of real projects, with every kind of wrong value in it."""
    [file] = (ROOT / "examples" / example).glob("*.sbproj")
    project = json.loads(file.read_text(encoding="utf-8"))
    service, refused = ProjectService(), 0
    for path in places(project):
        if not path:
            continue
        for wrong in ({"zz": {"in": "SECRET"}}, ["zz", {"in": "SECRET"}], [], "", "\u00e4" * 600,
                      -1, None):
            changed = deepcopy(project)
            at = changed
            for part in path[:-1]:
                at = at[part]
            at[path[-1]] = wrong
            try:
                service._validate(changed)
            except ProjectError as error:
                refused += 1
                assert "{" not in str(error) and "SECRET" not in str(error), (path, str(error))
                assert len(str(error)) < 420, (path, str(error))
    assert refused > 30


def test_the_parts_have_the_titles_of_the_settings_window() -> None:
    panel = (ROOT / "app/src/components/ProjectSettingsPanel.tsx").read_text(encoding="utf-8")
    for part, title in PARTS.items():
        assert f'{part}: ["{title}"' in panel


def test_the_suggested_kits_are_the_ones_nanomuck_knows() -> None:
    known = {node.id: list(node.scls) for node in pdks.NODES.values()}
    for domain in wafer_space.DOMAINS.values():  # this target has one library more
        if domain.scl not in known["gf180mcuD"]:
            known["gf180mcuD"].append(domain.scl)
    assert SCHEMA["properties"]["asic"]["x-kits"] == known


def bench(checks: list[dict]) -> dict:
    return {"layout": LAYOUT | {"postLayout": {
        "bench": "tb.spice", "corner": "tt", "checks": checks,
        "analysis": {"step": "1u", "stop": "1m", "signals": ["v(out)"]}}}}


@pytest.mark.parametrize("where", [lambda checks: {"analog": ANALOG | {"checks": checks}}, bench])
def test_a_limit_that_cannot_be_met_is_refused_when_saved_and_still_opens(
    tmp_path: Path, where
) -> None:
    service = ProjectService()
    file = tmp_path / "P.sbproj"
    good = {"schemaVersion": 1, "name": "P", **where([CHECK | {"maximum": 0.9}])}
    bad = {"schemaVersion": 1, "name": "P", **where([CHECK | {"minimum": 2, "maximum": 1}])}
    sentence = ("No circuit can meet the limit Settled: its minimum 2 is larger than its maximum "
                "1. Correct one of the two numbers.")
    file.write_text(json.dumps(good), encoding="utf-8")
    assert service.save_settings(str(file), good, good).descriptor == good  # equal can be met
    for save in (lambda: service.save_settings(str(file), good, bad),
                 lambda: service.write_file(str(tmp_path), "P.sbproj", json.dumps(bad))):
        with pytest.raises(ProjectError) as refused:
            save()
        assert str(refused.value) == sentence
        assert service.open(str(file)).descriptor == good
    file.write_text(json.dumps(bad), encoding="utf-8")
    assert service.open(str(file)).descriptor == bad
    assert service.save_settings(str(file), bad, good).descriptor == good


def test_the_refused_limit_keeps_every_digit() -> None:
    said = impossible([CHECK | {"minimum": 1000001, "maximum": 1000000}])
    assert said and "minimum 1000001 is larger than its maximum 1000000." in said


def test_a_project_with_a_kit_of_its_own_opens_and_saves(tmp_path: Path) -> None:
    service = ProjectService()
    project = service.create(str(tmp_path), "Own", "counter")
    draft = deepcopy(project.descriptor)
    draft["asic"].update(pdk="sky130", scl="my_cells")
    assert service.save_settings(project.descriptorPath, project.descriptor,
                                 draft).descriptor == draft
    assert service.open(project.descriptorPath).descriptor == draft
