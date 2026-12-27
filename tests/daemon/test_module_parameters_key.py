"""``design.parameters`` in a project file: what it can hold, what every kind of run does with it,
and which results it makes old. A project without it is as before in every way."""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
from nanomuckd.adapters.librelane import STAGES, LibreLaneAdapter
from nanomuckd.adapters.orfs import OrfsAdapter
from nanomuckd.events import EventHub
from nanomuckd.freshness import settings_digest
from nanomuckd.jobs import FlowJobManager
from nanomuckd.models import ProjectInfo
from nanomuckd.module_parameters import refusal
from nanomuckd.projects import ProjectError, ProjectService
from test_flow_jobs import StoppedRuntime, sky130
from test_module_parameters import COUNTER, FIFO, Lab, lab  # noqa: F401 - the fixture
from test_module_parameters_checks import REFERENCE, Tools
from test_module_parameters_checks import run as checked
from test_module_parameters_runs import HANDED, OWN
from test_synth_stats import FakeYosys, run_synth

SIXTEEN = {"WIDTH": 16}


# ----------------------------------------------------------------- the project file


def written(lab: Lab, given: object) -> ProjectInfo:  # noqa: F811
    """The project file as a person writes it by hand, and as the service reads it."""
    descriptor = json.loads(Path(lab.path).read_text(encoding="utf-8"))
    descriptor["design"]["parameters"] = given
    Path(lab.path).write_text(json.dumps(descriptor), encoding="utf-8")
    return ProjectService().open(lab.path)


@pytest.mark.parametrize("given", [{"WIDTH": 16}, {"_W1": 0, "DEPTH": 2147483647}, {}])
def test_a_project_can_have_values(lab: Lab, given: dict) -> None:  # noqa: F811
    held = written(lab, given)
    assert held.descriptor["design"]["parameters"] == given
    changed = held.descriptor | {"description": "changed"}
    seen = ProjectService().save_settings(lab.path, held.descriptor, changed)
    assert seen.descriptor == changed == json.loads(Path(lab.path).read_text(encoding="utf-8"))


@pytest.mark.parametrize(("given", "said"), [
    ({"WIDTH": -1}, "design.parameters.WIDTH: It must be at least 0."),
    ({"WIDTH": 2147483648}, "design.parameters.WIDTH: It must be at most 2147483647."),
    ({"WIDTH": 1.5}, "design.parameters.WIDTH: It must be a whole number."),
    ({"WIDTH": "16"}, "design.parameters.WIDTH: It must be a whole number."),
    ({"WIDTH": True}, "design.parameters.WIDTH: It must be a whole number."),
    ({"WIDTH": None}, "design.parameters.WIDTH: It must be a whole number."),
    ({"2W": 1}, '"2W" is not in the accepted form.'), ({"W W": 1}, '"W W" is not in the accepted'),
    ({"W;x": 1}, '"W;x" is not in the accepted form.'),
    ({"W\n": 1}, "is not in the accepted form."),
    ([16], "design.parameters: It must be a group of settings.")])
def test_what_is_no_value_is_named_with_its_place(lab: Lab, given: object, said: str) -> None:  # noqa: F811
    with pytest.raises(ProjectError) as refused:
        written(lab, given)
    assert said in str(refused.value)


def test_a_value_that_no_run_can_use_is_no_reason_to_keep_a_project_shut(lab: Lab) -> None:  # noqa: F811
    held = written(lab, {"DEPTH": 4})
    assert refusal(held, ProjectService()).message == "counter has no parameter DEPTH."
    changed = held.descriptor | {"description": "changed"}
    ProjectService().save_settings(lab.path, held.descriptor, changed)
    assert ProjectService().open(lab.path).descriptor == changed


def test_a_project_without_values_gets_no_new_key(tmp_path: Path) -> None:
    """Old versions refuse a file with a key they do not know: they still open every such project,
    also after its settings were saved again."""
    for path in sorted((Path(__file__).parents[2] / "examples").rglob("*.sbproj")):
        design = json.loads(path.read_text(encoding="utf-8")).get("design") or {}
        assert "parameters" not in design, path.name
    made = ProjectService().create(str(tmp_path), "Plain", "counter")
    held = ProjectService().open(made.descriptorPath)
    ProjectService().save_settings(made.descriptorPath, held.descriptor,
                                   held.descriptor | {"description": "changed"})
    text = Path(made.descriptorPath).read_text(encoding="utf-8")
    assert "parameters" not in json.loads(text)["design"]


# ----------------------------------------------------------------- every kind of run

# What reaches the tool, or why the tool does not start.
WITH_SIXTEEN = {
    "verilator": "-GWIDTH=16", "icarus": "-Pcounter_tb.WIDTH=16", "lint": "-GWIDTH=16",
    "cdc": "-chparam WIDTH 16", "constraints": "-chparam WIDTH 16",
    "build": '"SYNTH_PARAMETERS": ["WIDTH=16"]', "timing": '"SYNTH_PARAMETERS": ["WIDTH=16"]',
    "equivalence": "The comparison cannot use WIDTH 16 yet",
    "formal": "The proof cannot use WIDTH 16 yet",
    "estimate": "The estimate of the gates cannot use WIDTH 16 yet."}
NOWHERE = {
    "Tiny Tapeout": ({"target": {"profile": "tinytapeout-sky130-ttsky26d"}},
                     "Tiny Tapeout builds from your source and does not know WIDTH 16."),
    "wafer.space": ({"target": {"profile": "wafer-space-gf180-run3"}},
                    "The build for wafer.space does not know WIDTH 16."),
    "ORFS": ({"asic": {"flow": "orfs", "pdk": "asap7"}},
             "The build with ORFS cannot set parameters yet.")}


class Recorded(StoppedRuntime):
    def __init__(self) -> None:
        super().__init__()
        self.started: list[list[str]] = []

    async def tool_version(self, executable: str) -> str | None:
        return "OpenROAD test" if executable == "openroad" else await super().tool_version(
            executable)

    async def run(self, command, cwd, on_output, cancel):  # noqa: ANN001, ANN201
        self.started.append(command)
        return await super().run(command, cwd, on_output, cancel)


async def outcome(lab: Lab, kind: str) -> tuple[str, bool]:  # noqa: F811
    """What this run gave its tool or said, and whether a tool was started."""
    if kind == "estimate":
        yosys = FakeYosys()
        job = (await run_synth(lab.projects, yosys, lab.project))[1]
        return f"{job.error}", bool(yosys.commands)
    if kind in {"build", "timing", "ORFS"}:
        adapter = (OrfsAdapter if kind == "ORFS" else LibreLaneAdapter)(
            runtime := Recorded(), lab.projects)
        builds = FlowJobManager(adapter, EventHub(), lab.projects, STAGES)
        options = {"toStep": "OpenROAD.STAPrePNR"} if kind == "timing" else None
        try:
            job = await builds.wait((await builds.create(lab.project, options=options)).id)
        except ProjectError as error:
            return str(error), bool(runtime.started)
        return json.dumps(json.loads((lab.root / job.generatedConfig).read_text(
            encoding="utf-8"))), bool(runtime.started)
    error, script, _log, _report = await checked(
        lab, kind, tools := Tools(ends=int(kind == "formal")))
    return f"{error} {tools.commands} {script}", bool(tools.commands)


def every_check(lab: Lab) -> None:  # noqa: F811
    lab.test(HANDED, OWN)
    lab.file("formal/gold.v", FIFO.replace("fifo", "gold"))
    lab.descriptor["digitalVerification"] = {
        "equivalence": REFERENCE, "formal": {"sources": [COUNTER], "top": "counter", "depth": 4}}


@pytest.mark.parametrize("kind", WITH_SIXTEEN)
async def test_every_run_uses_a_value_or_says_that_it_cannot(
        lab: Lab, kind: str, tmp_path: Path, monkeypatch) -> None:  # noqa: F811
    sky130(tmp_path, monkeypatch)
    every_check(lab)
    said, started = await outcome(lab, kind)
    assert "WIDTH=" not in said and "chparam" not in said and "yet" not in said
    assert started
    said, started = await outcome(lab.set(**SIXTEEN), kind)
    assert WITH_SIXTEEN[kind] in said.replace("'", '"')
    assert started is ("cannot use" not in WITH_SIXTEEN[kind])


@pytest.mark.parametrize(("where", "kind"), [("ORFS", "ORFS"), *(
    (where, kind) for where in NOWHERE for kind in WITH_SIXTEEN
    if where != "ORFS" or kind not in {"build", "timing"})])   # it has a build of its own
async def test_no_run_uses_a_value_that_the_build_cannot_take(
        lab: Lab, where: str, kind: str, tmp_path: Path, monkeypatch) -> None:  # noqa: F811
    sky130(tmp_path, monkeypatch)
    every_check(lab)
    settings, words = NOWHERE[where]
    for part, given in settings.items():
        lab.descriptor[part] = (lab.descriptor.get(part) or {}) | given
    if kind in {"equivalence", "formal"}:   # these can use no value, wherever the chip is made
        words = WITH_SIXTEEN[kind]
    said, started = await outcome(lab.set(**SIXTEEN), kind)
    assert words in said and not started


def test_the_table_has_every_run_that_reads_the_design() -> None:
    """A new one has to say what it does with the values."""
    package = Path(refusal.__code__.co_filename).parent
    found = {path.stem for path in package.rglob("*.py") if re.search(
        r'\["sources"\]|check_sources\(', text := path.read_text(encoding="utf-8"))
        and "async def run(" in text}
    assert found == {"verilator", "icarus", "lint", "digital", "librelane", "orfs", "synth_stats"}


async def test_the_estimate_says_what_can_be_used_instead(lab: Lab) -> None:  # noqa: F811
    job = (await run_synth(lab.projects, yosys := FakeYosys(), lab.set(**SIXTEEN).project))[1]
    assert (job.status, job.error, yosys.commands) == (
        "failed", "The estimate of the gates cannot use WIDTH 16 yet. (Nothing was started)", [])
    assert (job.errorDetails.hint, job.errorDetails.action) == (
        "Use the timing check before the layout: it can.", "settings.design.parameters")
    # What no run can use is said first, and a file that is not there before both.
    job = (await run_synth(lab.projects, yosys, lab.set(DEPTH=4).project))[1]
    assert "counter has no parameter DEPTH." in job.error
    (lab.root / COUNTER).unlink()
    job = (await run_synth(lab.projects, yosys, lab.project))[1]
    assert f"Missing digital input: {COUNTER}" in job.error


# ----------------------------------------------------------------- results that are old now

OLD = {"schemaVersion": 1, "name": "Old",
       "design": {"top": "counter", "sources": [COUNTER], "testbenches": ["tb/counter_tb.sv"],
                  "includeDirs": ["inc"], "dependencies": ["src/rom.hex"],
                  "defines": {"FAST": "1"}},
       "simulation": {"engine": "verilator", "top": "counter_tb"},
       "digitalVerification": {"formal": {"sources": [COUNTER], "top": "counter", "depth": 4}},
       "asic": {"flow": "librelane", "pdk": "sky130A", "clock": {"port": "clk", "periodNs": 10}}}
# As the versions without values recorded them.
RECORDED = {
    "simulation": "127ef854679b9ae537b16c076bbd4fe51acef538dba10107f75b33292a1697bf",
    "rtl_lint": "dbce793d5701eae45102139c5063ecfe9c1d8f9ae2b31c801a919704b453cf64",
    "digital_verification": "6776bf9b027a22c04bf043c405de3436d2b3938e6e0a758636b1e30e4a2092c3 "
                            "formal:48433e57599c16c4 equivalence:589f1cc192d303eb "
                            "cdc:589f1cc192d303eb constraints:8432c6cc695ee826",
    "asic_flow": "06e5006b6b3735555c7e4dca400b25b7aba99385e5cc342b59e5a8cddb4ec7c0"}


def digests(formal_top: str = "counter", **design: object) -> dict[str, str]:
    settings = json.loads(json.dumps(OLD))
    settings["design"] |= design
    settings["digitalVerification"]["formal"]["top"] = formal_top
    made = {kind: settings_digest(settings, kind) for kind in RECORDED}
    checks = made.pop("digital_verification").split()[1:]
    return made | dict(one.split(":") for one in checks)


def test_a_project_without_values_keeps_every_result() -> None:
    assert {kind: settings_digest(OLD, kind) for kind in RECORDED} == RECORDED


def test_a_value_makes_every_result_old_that_is_about_the_design() -> None:
    plain, given = digests(), digests(parameters=SIXTEEN)
    assert {kind for kind in plain if plain[kind] != given[kind]} == {*plain}
    assert digests(parameters={"WIDTH": 17})["formal"] != given["formal"]
    assert digests(parameters={})["formal"] == plain["formal"]   # and green again without one


def test_a_proof_of_its_own_module_stays() -> None:
    plain, given = digests("rules"), digests("rules", parameters=SIXTEEN)
    assert {kind for kind in plain if plain[kind] == given[kind]} == {"formal"}
