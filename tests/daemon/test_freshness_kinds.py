"""A result is out of date when a file that its run reads changed, and only then."""

import copy
import hashlib
import json
import os
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from nanomuckd import project_tests, run_reads
from nanomuckd.declared_files import share_list
from nanomuckd.freshness import (
    FILES_CHANGED,
    READS,
    SECTIONS,
    SECTIONS_WHEN_PRESENT,
    Fingerprint,
    changed_files,
    read_by,
    same_inputs,
    settings_digest,
    staleness,
)
from nanomuckd.freshness import said as in_words
from nanomuckd.project_tests import view
from nanomuckd.projects import ProjectService

FILES = {
    "rtl/top.v": '`include "defs.vh"\nmodule top(input clk, output q); assign q = clk; endmodule\n',
    "rtl/defs.vh": "`define W 4\n", "rtl/rom.hex": "00\n",
    "rtl/block.v": "module block(input a, output y); assign y = a; endmodule\n",
    "tb/top_tb.v": '`include "wait.vh"\nmodule top_tb; endmodule\n', "tb/wait.vh": "`define N 9\n",
    "formal/top_props.sv": '`include "props.svh"\nmodule top_props; endmodule\n',
    "formal/props.svh": "`define P 1\n",
    "golden/top.v": "module golden(input clk, output q); assign q = clk; endmodule\n",
    "constraints/top.sdc": "create_clock -name clk -period 10 [get_ports clk]\n",
    "analog/cell.sch": "v {}\nC {part.sym} 0 0 0 0 {}\nC {probe.sym} 0 9 0 0 {}\n",
    "analog/part.sym": "v {}\n",
    "analog/cell.cir": '* cell\n.include "load.inc"\n.end\n', "analog/load.inc": "* load\n",
    "layout/cell.mag": "magic\ntech sky130A\nuse part  part_0\nbox 0 0 1 1\n<< end >>\n",
    "layout/part.mag": "magic\ntech sky130A\n<< end >>\n",
    "reference/cell.spice": '.include "models.inc"\n.subckt cell a\n.ends\n',
    "reference/models.inc": "* models\n",
    "bench/post.cir": '* post\n.include "wave.inc"\n', "bench/wave.inc": "* wave\n",
    "hard/pll.gds": "gds\n", "hard/pll.lef": "lef\n",
    "hard/pll.v": '`include "pll_defs.vh"\nmodule pll; endmodule\n', "hard/pll_defs.vh": "// pll\n",
    "cace/cell.yaml": "name: cell\npaths:\n  root: ..\n  schematic: analog\n  layout: layout\n"
                      "  templates: cace/tests\n",
    "cace/tests/step.sch": "v {}\nC {probe.sym} 0 0 0 0 {}\n", "analog/probe.sym": "v {}\n",
    "analog/probe.sch": "v {}\n",
    "mnt/masks.json": "{}", "mnt/process.json": "{}", "process/profile.json": "{}",
    "evidence/report.txt": "ok\n",
}
#: Each kind of run with every file it reads. All others leave it as it is. The four digital checks
#: share a kind: the id of a run begins with its name.
RTL = {"rtl/top.v", "rtl/defs.vh", "rtl/rom.hex", "rtl/block.v"}
FRAMES = {"hard/pll.v", "hard/pll_defs.vh"}  # the pins of an own hard block
BUILD = {"constraints/top.sdc", "hard/pll.gds", "hard/pll.lef"} | FRAMES
PROOF = {"formal/top_props.sv", "formal/props.svh"}
LAYOUT = {"layout/cell.mag", "layout/part.mag", "reference/cell.spice", "reference/models.inc"}
DRAWN = {"analog/cell.sch", "analog/part.sym", "analog/probe.sym", "analog/probe.sch"}
WRITTEN = {"analog/cell.cir", "analog/load.inc"}
TABLE = {
    "simulation": RTL | FRAMES | {"tb/top_tb.v", "tb/wait.vh"},
    "rtl_lint": RTL | FRAMES,
    "digital_verification:formal": PROOF | {"rtl/rom.hex"},  # data on the list of the design
    "digital_verification:equivalence": RTL | FRAMES | {"golden/top.v"},
    "digital_verification:cdc": RTL | FRAMES,
    "digital_verification:constraints": RTL | FRAMES,
    "digital_verification": RTL | BUILD | PROOF | {"golden/top.v"},  # another tool of this kind
    "asic_flow": RTL | BUILD,
    "analog_simulation": DRAWN,  # Run SPICE takes the drawing when there is one,
    "monte_carlo": WRITTEN,      # and Monte Carlo the netlist
    "conditions": DRAWN,         # the same circuit as Run SPICE
    "characterization": DRAWN | {"cace/cell.yaml", "cace/tests/step.sch"},
    "layout_verification": LAYOUT,
    "post_layout_simulation": LAYOUT | {"bench/post.cir", "bench/wave.inc"},
    "rc_transient": LAYOUT | {"bench/post.cir", "bench/wave.inc"},
    "microfabrication:mnt_mask_export": {"mnt/masks.json"},
}


@pytest.fixture
def projects():
    return ProjectService()


@pytest.fixture
def project(projects, tmp_path):
    made = projects.create(str(tmp_path), "All parts", "empty")
    for name, text in FILES.items():
        target = Path(made.root, name)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
    # The settings are put in as they are: what is asked here is which file belongs to which part.
    descriptor = made.descriptor | {
        "design": {"top": "top", "sources": ["rtl/top.v"], "testbenches": ["tb/top_tb.v"],
                   "dependencies": ["rtl/rom.hex"]},
        "simulation": {"engine": "verilator", "top": "top_tb"},
        "blocks": {"block": {"sources": ["rtl/block.v"]}},
        "digitalVerification": {
            "formal": {"top": "top_props", "sources": ["formal/top_props.sv"]},
            "equivalence": {"referenceTop": "golden", "referenceSources": ["golden/top.v"]}},
        "asic": {"flow": "librelane", "pdk": "sky130A", "sdc": "constraints/top.sdc"},
        "target": {"blocks": [{"gds": "hard/pll.gds", "lef": "hard/pll.lef",
                               "verilog": "hard/pll.v", "cell": "pll"}]},
        "analog": {"engine": "ngspice", "schematic": "analog/cell.sch",
                   "netlist": "analog/cell.cir"},
        "layout": {"engine": "magic", "source": "layout/cell.mag", "cell": "cell",
                   "reference": {"spice": "reference/cell.spice", "cell": "cell"},
                   "postLayout": {"bench": "bench/post.cir"}},
        "characterization": {"datasheet": "cace/cell.yaml"},
        "microfabrication": {"profile": "process/profile.json"},
        "signoff": {"inputs": ["evidence/report.txt"]}}
    return made.model_copy(update={"descriptor": descriptor})


def records(projects, project, kinds=TABLE) -> dict[str, dict]:
    """A finished run of each kind, as it is saved and read again: the parts of the project are not
    in a record."""
    files = json.loads(json.dumps(projects.input_fingerprint(project)))
    made = {}
    for kind in kinds:
        name, _, part = kind.partition(":")
        made[kind] = {"id": f"{part or 'x'}-1", "kind": name, "stage": part or None,
                      "inputFingerprint": files,
                      "settingsDigest": settings_digest(project.descriptor, name)}
    return made


def record(projects, project, kind: str) -> dict:
    return records(projects, project, [kind])[kind]


def old(jobs, project, now) -> set[str]:
    return {kind for kind, job in jobs.items() if staleness(job, project.descriptor, now)}


def with_settings(project, change):
    descriptor = copy.deepcopy(project.descriptor)
    change(descriptor)
    return project.model_copy(update={"descriptor": descriptor})


def files_that_count(projects, project, kinds=TABLE) -> dict[str, set[str]]:
    """For each kind of run every file whose change makes it old."""
    jobs, found = records(projects, project, kinds), {kind: set() for kind in kinds}
    assert not old(jobs, project, projects.input_fingerprint(project))
    for name, text in FILES.items():
        path = Path(project.root, name)
        path.write_text(text + " ", encoding="utf-8")
        now = projects.input_fingerprint(project)
        for kind, job in jobs.items():
            reason = staleness(job, project.descriptor, now)
            assert changed_files(job, now) == ([name] if reason else []), (kind, name)
            assert reason in {None, FILES_CHANGED}
            if reason:
                found[kind].add(name)
        path.write_text(text, encoding="utf-8")
    return found


def test_a_changed_symbol_of_the_compared_drawing_makes_the_layout_check_old(projects, project):
    for place, kind in (("reference", "layout_verification"), ("bench", "rc_transient")):
        folder = Path(project.root, "drawn", place)
        folder.mkdir(parents=True)
        (folder / "top.sch").write_text("C {part.sym} 0 0 0 0 {name=x1}\n", encoding="utf-8")
        (folder / "part.sym").write_text("one", encoding="utf-8")
        layout = project.descriptor["layout"]
        if place == "reference":
            layout["reference"]["spice"] = f"drawn/{place}/top.sch"
        else:
            layout["postLayout"]["bench"] = f"drawn/{place}/top.sch"
        job = record(projects, project, kind)
        (folder / "part.sym").write_text("two", encoding="utf-8")
        assert changed_files(job, projects.input_fingerprint(project)) == [
            f"drawn/{place}/part.sym"]


def test_the_table_of_this_test_is_the_table_of_the_program(projects, project):
    assert set(TABLE) == set(READS)
    assert set(FILES) <= set(projects.input_fingerprint(project))


def test_only_a_file_that_the_run_reads_makes_it_old(projects, project):
    assert files_that_count(projects, project) == TABLE


@pytest.mark.parametrize("kind,change,counts", [
    ("analog_simulation", lambda d: d["analog"].pop("schematic"), WRITTEN),
    ("analog_simulation", lambda d: d["analog"].pop("netlist"), DRAWN),
    ("monte_carlo", lambda d: d["analog"].pop("schematic"), WRITTEN),
    ("monte_carlo", lambda d: d["analog"].pop("netlist"), DRAWN),
    # Compared with files of its own, a check of equality does not read the design.
    ("digital_verification:equivalence",
     lambda d: d["digitalVerification"]["equivalence"].update(candidateSources=["hard/pll.v"]),
     {"golden/top.v", "rtl/rom.hex"} | FRAMES),
    # With the wires of the layout CACE reads the drawing with the polygons too.
    ("characterization", lambda d: d["characterization"].update(source="rcx"),
     TABLE["characterization"] | {"layout/cell.mag", "layout/part.mag"}),
    # The datasheet alone names the circuit, too.
    ("characterization", lambda d: d["analog"].pop("schematic"), TABLE["characterization"]),
    ("characterization", lambda d: (d.pop("analog"), d.pop("layout")), TABLE["characterization"]),
    ("characterization", lambda d: (d.pop("analog"), d.pop("layout"),
                                    d["characterization"].update(source="rcx")),
     TABLE["characterization"] | {"layout/cell.mag", "layout/part.mag"}),
])
def test_what_a_run_reads_follows_the_settings(projects, project, kind, change, counts):
    assert files_that_count(projects, with_settings(project, change), [kind]) == {kind: counts}


def put(monkeypatch, project, name: str, text: str) -> None:
    monkeypatch.setitem(FILES, name, text)
    Path(project.root, name).write_text(text, encoding="utf-8")


def shown(line: str) -> str:
    """The drawing with this line on the sheet. Xschem writes the text behind value= into the
    netlist."""
    return FILES["analog/cell.sch"] + (
        "C {devices/code_shown.sym} 0 20 0 0 {name=s1 only_toplevel=false "
        f'value="{line}"}}\n')


@pytest.mark.parametrize("netlist", [True, False])
@pytest.mark.parametrize("line,more", [
    (".include load.inc", {"analog/load.inc"}),
    (r'.include \\"load.inc\\"', {"analog/load.inc"}),
    (".lib load.inc tt", {"analog/load.inc"}),
    ("\n.include load.inc", {"analog/load.inc"}),
    # ngspice reads it from the Windows folder, which tells no capitals apart.
    (".include LOAD.INC", {"analog/load.inc"}),
    # The file belongs to another part of the project, and brings one itself.
    (".include ../reference/cell.spice", {"reference/cell.spice", "reference/models.inc"}),
])
def test_a_file_that_a_drawing_includes_in_one_line_makes_run_spice_old(
        projects, project, monkeypatch, line, more, netlist):
    """With ``netlist`` the circuit file of the settings includes load.inc too."""
    put(monkeypatch, project, "analog/cell.sch", shown(line))
    if not netlist:
        project = with_settings(project, lambda d: (d["analog"].pop("netlist"), d.pop("layout")))
    assert files_that_count(projects, project, ["analog_simulation", "monte_carlo"]) == {
        "analog_simulation": DRAWN | more, "monte_carlo": WRITTEN if netlist else DRAWN | more}


def test_a_netlist_as_the_circuit_of_a_datasheet_is_watched_with_what_it_includes(
        projects, project, monkeypatch):
    put(monkeypatch, project, "cace/cell.yaml",
        "name: cell\npaths:\n  root: ..\n  netlist: reference\n")
    alone = with_settings(project, lambda d: (d.pop("analog"), d.pop("layout")))
    assert files_that_count(projects, alone, ["characterization"]) == {"characterization": {
        "cace/cell.yaml", "cace/tests/step.sch", "reference/cell.spice", "reference/models.inc"}}


def earlier(job: dict, now: Fingerprint) -> dict:
    """This record as a version before 0.6.0 made it: without the files that it did not look for."""
    files = {name: digest for name, digest in job["inputFingerprint"].items()
             if name not in now.later}
    return job | {"inputFingerprint": files | {"descriptor": files["descriptor"][-64:]}}


@pytest.mark.parametrize("kind,change,name", [
    ("characterization", lambda d: (d.pop("analog"), d.pop("layout")), "analog/cell.sch"),
    ("analog_simulation", lambda d: (d["analog"].pop("netlist"), d.pop("layout")),
     "analog/load.inc"),
    ("monte_carlo", lambda d: (d["analog"].pop("netlist"), d.pop("layout")), "analog/load.inc"),
    ("layout_verification", lambda d: (d["analog"].pop("netlist"), d["layout"]["reference"].update(
        spice="analog/cell.sch")), "analog/load.inc"),
])
def test_a_record_that_does_not_name_a_file_is_asked_when_the_file_was_changed(
        projects, project, monkeypatch, kind, change, name):
    """Earlier versions did not look for these files, so their records are silent about them. Their
    results count as long as each of the files is older than the run."""
    put(monkeypatch, project, "analog/cell.sch", shown(".include load.inc"))
    project = with_settings(project, change)
    now, file = projects.input_fingerprint(project), Path(project.root, name)

    def run(hours: int | None) -> dict:
        """Asked for so many hours after the files were written."""
        when = {} if hours is None else {
            "createdAt": (datetime.now(UTC) + timedelta(hours=hours)).isoformat()}
        return earlier(record(projects, project, kind) | when, now)

    assert name in now.later and name not in run(1)["inputFingerprint"]
    assert staleness(run(1), project.descriptor, now) is None and same_inputs(run(1), now)
    # A copy of an old file has an old time of change, but it came into the folder later.
    os.utime(file, (0, 0))
    for job in (run(-1), run(None)):
        assert name in changed_files(job, now, project.descriptor) and not same_inputs(job, now)
    later = (datetime.now() + timedelta(hours=2)).timestamp()
    os.utime(file, (later, later))
    now = projects.input_fingerprint(project)  # it asks for the times once
    assert changed_files(run(1), now, project.descriptor) == [name]
    assert not same_inputs(run(1), now)
    file.unlink()
    assert name not in projects.input_fingerprint(project)


DRAWING_ONLY = ("analog_simulation", "monte_carlo", "characterization")


@pytest.mark.parametrize("version", ["now", "earlier"])
@pytest.mark.parametrize("line,name,moved", [
    ("", "analog/part.sym", "analog/part.sym"),              # every version looked for a symbol
    (".include models.inc", "analog/models.inc", "analog/models.inc"),
    (".include models/a.inc", "analog/models/a.inc", "analog/models"),  # with its whole folder
])
def test_a_file_that_is_moved_into_its_place_after_a_run_makes_it_old(
        projects, project, monkeypatch, line, name, moved, version):
    """Cut and paste keeps both times that Windows shows, so the file looked older than the run
    that was made without it."""
    if line:
        put(monkeypatch, project, "analog/cell.sch", shown(line))
        Path(project.root, name).parent.mkdir(exist_ok=True)
        Path(project.root, name).write_text("* models\n", encoding="utf-8")
    project = with_settings(project, lambda d: (d["analog"].pop("netlist"), d.pop("layout")))
    away, place = Path(project.root, "away"), Path(project.root, moved)
    os.rename(place, away)
    time.sleep(0.05)  # the clock of the disk is coarse
    jobs = {kind: job | {"createdAt": datetime.now(UTC).isoformat()}
            for kind, job in records(projects, project, DRAWING_ONLY).items()}
    time.sleep(0.05)
    os.rename(away, place)
    now = projects.input_fingerprint(project)
    if version == "earlier":
        jobs = {kind: earlier(job, now) for kind, job in jobs.items()}
    for job in jobs.values():
        assert name not in job["inputFingerprint"] and not same_inputs(job, now)
        assert changed_files(job, now, project.descriptor) == [name]


def test_a_new_file_beside_one_that_an_earlier_record_does_not_name_leaves_it_unproven(
        projects, project, monkeypatch):
    """A file that comes from another disk brings all its times along: only its folder tells it."""
    put(monkeypatch, project, "analog/cell.sch", shown(".include models.inc"))
    Path(project.root, "analog/models.inc").write_text("* models\n", encoding="utf-8")
    project = with_settings(project, lambda d: (d["analog"].pop("netlist"), d.pop("layout")))
    time.sleep(0.05)
    job = record(projects, project, "analog_simulation") | {
        "createdAt": datetime.now(UTC).isoformat()}
    before = earlier(job, projects.input_fingerprint(project))
    time.sleep(0.05)
    assert staleness(before, project.descriptor, projects.input_fingerprint(project)) is None
    Path(project.root, "analog/other.txt").write_text("x", encoding="utf-8")
    now = projects.input_fingerprint(project)
    assert staleness(before, project.descriptor, now) == FILES_CHANGED
    assert staleness(job, project.descriptor, now) is None  # it names the file


def test_a_file_that_an_earlier_version_found_in_another_way_is_not_a_new_one(
        projects, project, monkeypatch):
    """Silence about such a file says that it was not there. No time has to be asked."""
    put(monkeypatch, project, "analog/cell.sch", shown(".include load.inc"))
    assert not projects.input_fingerprint(project).later  # the netlist and the drawing name all
    alone = with_settings(project, lambda d: d["analog"].pop("netlist"))
    assert projects.input_fingerprint(alone).later == {"analog/load.inc"}
    sheet = with_settings(project, lambda d: d.pop("analog"))
    assert projects.input_fingerprint(sheet).later == DRAWN | {"analog/load.inc"}


def test_what_a_test_bench_of_cace_includes_is_watched_and_shared(projects, project, monkeypatch):
    for name in ("analog/corner.inc", "cace/tests/stim.inc", "cace/tests/more.inc"):
        put(monkeypatch, project, name, "* one\n")
    put(monkeypatch, project, "cace/tests/step.sch", FILES["cace/tests/step.sch"] +
        'C {code_shown.sym} 0 9 0 0 {name=s1 value=".include ../../analog/corner.inc"}\n'
        'C {code_shown.sym} 0 9 0 0 {name=s2 value=".include stim.inc"}\n')
    put(monkeypatch, project, "cace/tests/load.spice", ".include more.inc\n")
    beside = {"analog/corner.inc", "cace/tests/stim.inc", "cace/tests/more.inc",
              "cace/tests/load.spice"}
    assert files_that_count(projects, project, ["characterization"]) == {
        "characterization": TABLE["characterization"] | beside}
    assert beside <= {file.path for file in share_list(project, projects).files}


@pytest.mark.parametrize("line,counts", [
    (".include preload.inc", False), (".include load.inc.old", True),
    (r".include kit\load.inc", True), (r"* models:\nload.inc", True),
    (".include ./LOAD.INC", True)])
def test_a_name_inside_a_longer_name_is_another_file(projects, project, monkeypatch, line, counts):
    """The circuit file of the settings includes load.inc. In doubt the file counts."""
    put(monkeypatch, project, "analog/cell.sch", shown(line))
    job = record(projects, project, "analog_simulation")
    Path(project.root, "analog/load.inc").write_text("* other\n", encoding="utf-8")
    assert bool(changed_files(job, projects.input_fingerprint(project),
                              project.descriptor)) is counts


def test_for_a_sign_off_every_file_has_to_be_the_same(projects, project):
    job = record(projects, project, "simulation")
    assert same_inputs(job, projects.input_fingerprint(project))
    assert not same_inputs({"id": "sim-1"}, projects.input_fingerprint(project))
    Path(project.root, "mnt/masks.json").write_text("{} ", encoding="utf-8")
    now = projects.input_fingerprint(project)
    assert not same_inputs(job, now) and changed_files(job, now, project.descriptor) == []
    Path(project.root, "mnt/masks.json").unlink()
    assert not same_inputs(job, projects.input_fingerprint(project))


@pytest.mark.parametrize("text", ["name: [", "paths: {}\n", "- a\n", "", "name: cell\n",
                                  "name: cell\npaths:\n  root: ..\n"])
def test_a_datasheet_that_does_not_say_its_circuit_is_compared_with_every_file(
        projects, project, text):
    sheet = Path(project.root, "cace/cell.yaml")
    sheet.write_text(text, encoding="utf-8")
    job = record(projects, project, "characterization")
    Path(project.root, "tb/top_tb.v").write_text("module top_tb; endmodule\n", encoding="utf-8")
    assert changed_files(job, projects.input_fingerprint(project), project.descriptor) == [
        "tb/top_tb.v"]


@pytest.mark.parametrize("text", ["name: cell\npaths:\n  schematic: analog\n", "name: cell\n", ""])
def test_the_files_of_the_runs_are_no_input_of_a_datasheet_beside_them(projects, project, text):
    Path(project.root, "cell.yaml").write_text(text, encoding="utf-8")
    project = with_settings(project, lambda d: d["characterization"].update(datasheet="cell.yaml"))
    job = record(projects, project, "characterization")
    made = Path(project.root, ".wafersmith/runs/cace-1/cace/cell.spice")
    made.parent.mkdir(parents=True)
    made.write_text("* made by the run\n", encoding="utf-8")
    assert staleness(job, project.descriptor, projects.input_fingerprint(project)) is None


@pytest.mark.parametrize("text", [
    "name: cell\npaths:\n  schematic: //server/share\n  layout: ../layout\n",
    "name: //server/share/cell\npaths:\n  schematic: ../analog\n",
    "name: ../../../server/cell\npaths:\n  schematic: ../analog\n"])
def test_a_datasheet_that_names_a_server_asks_no_server(projects, project, monkeypatch, text):
    """To open a project never asks a computer in the network that the project names, and no folder
    outside the project."""
    asked, real, is_file = [], os.path.realpath, Path.is_file

    def realpath(path, **options):
        asked.append(str(path))
        return str(path) if "server" in str(path) else real(path, **options)

    def look(path, **options):
        asked.append(str(path))
        return "server" not in str(path) and is_file(path, **options)

    monkeypatch.setattr(os.path, "realpath", realpath)
    monkeypatch.setattr(Path, "is_file", look)
    Path(project.root, "cace/cell.yaml").write_text(text, encoding="utf-8")
    now = projects.input_fingerprint(project)
    assert "cace/cell.yaml" in now.of_runs(project.descriptor)["characterized"]
    assert asked and not [path for path in asked if "server" in path]


def test_a_folder_that_a_run_fills_holds_no_circuit(projects, project, monkeypatch):
    """The samples let CACE write its netlists there: a finished run made itself old."""
    put(monkeypatch, project, "cace/cell.yaml",
        FILES["cace/cell.yaml"] + "  netlist: .wafersmith/cace-netlist\n")
    before = set(projects.input_fingerprint(project))
    made = Path(project.root, ".wafersmith/cace-netlist/cell.spice")
    made.parent.mkdir(parents=True)
    made.write_text("* made by the run\n", encoding="utf-8")
    assert set(projects.input_fingerprint(project)) == before


CHECKS = {f"digital_verification:{mode}" for mode in ("formal", "equivalence", "cdc",
                                                      "constraints")}
WIDE = {"digital_verification"}


@pytest.mark.parametrize("change,kinds", [
    (lambda d: d["digitalVerification"]["formal"].update(depth=30),
     WIDE | {"digital_verification:formal"}),
    (lambda d: d["digitalVerification"]["equivalence"].update(referenceTop="other"),
     WIDE | {"digital_verification:equivalence"}),
    (lambda d: d["digitalVerification"].update(cdc={"inputDomains": {"a": "clk"}}),
     WIDE | {"digital_verification:cdc"}),
    (lambda d: d["digitalVerification"].update(constraints={"ioDelays": {}}),
     WIDE | {"digital_verification:constraints"}),
    (lambda d: d["asic"].update(clock={"port": "clk", "periodNs": 20}),
     {"asic_flow", "digital_verification:constraints"}),
    (lambda d: d["asic"].update(overrides={"MAX_FANOUT_CONSTRAINT": 8}),
     {"asic_flow", "digital_verification:constraints"}),
    (lambda d: d["asic"].update(overrides={"PL_TARGET_DENSITY_PCT": 50}), {"asic_flow"}),
    (lambda d: d["design"].update(defines={"FAST": "1"}),
     CHECKS | WIDE | {"simulation", "rtl_lint", "asic_flow"}),
    (lambda d: d["design"].update(top="other"),
     CHECKS - {"digital_verification:formal"} | WIDE | {"simulation", "rtl_lint", "asic_flow"}),
    (lambda d: d["design"].update(testbenches=["tb/top_tb.v", "rtl/top.v"]),
     WIDE | {"simulation", "asic_flow"}),
    (lambda d: d["target"]["blocks"][0].update(cell="pll2"),
     CHECKS - {"digital_verification:formal"} | {"simulation", "rtl_lint", "asic_flow"}),
    (lambda d: d["analog"].update(checks=[{"signal": "v(a)"}]),
     {"analog_simulation", "conditions"}),
    (lambda d: d["analog"].update(corner="ff"), {"analog_simulation", "monte_carlo"}),
    (lambda d: d["analog"].update(analysis={"type": "transient", "step": "1n", "stop": "1u"}),
     {"analog_simulation", "monte_carlo", "conditions"}),
    (lambda d: d["analog"].update(pdk="sky130B"),
     {"analog_simulation", "monte_carlo", "conditions", "characterization"}),
    (lambda d: d.update(monteCarlo={"samples": 9}), {"monte_carlo"}),
])
def test_only_a_setting_that_the_run_reads_makes_it_old(projects, project, change, kinds):
    jobs, changed = records(projects, project), with_settings(project, change)
    now = projects.input_fingerprint(changed)
    said = {kind: staleness(job, changed.descriptor, now) for kind, job in jobs.items()}
    assert {kind for kind, reason in said.items() if reason} == kinds
    assert {reason for reason in said.values() if reason} == {"settings changed since"}


def test_a_test_in_every_corner_does_not_read_the_corner_of_the_settings(projects, project):
    curve = {"type": "transient", "step": "1n", "stop": "1u"}
    before = with_settings(project, lambda d: d["analog"].update(corner="tt", analysis=curve))
    after = with_settings(before, lambda d: d["analog"].update(
        corner="ff", analysis=curve | {"temperature": 85}))
    now = projects.input_fingerprint(after)
    said = {kind: staleness(record(projects, before, kind), after.descriptor, now)
            for kind in ("analog_simulation", "conditions")}
    assert said == {"analog_simulation": "settings changed since", "conditions": None}


def test_a_record_of_an_earlier_version_is_not_old_by_itself(projects, project):
    """It holds one digest of all settings of its kind."""
    now = projects.input_fingerprint(project)
    for kind, job in records(projects, project).items():
        name = kind.partition(":")[0]
        held = {part: project.descriptor.get(part) for part in SECTIONS[name]}
        for part in SECTIONS_WHEN_PRESENT.get(name, ()):
            held[part] = project.descriptor[part]
        earlier = hashlib.sha256(json.dumps(held, sort_keys=True).encode()).hexdigest()
        assert staleness(job | {"settingsDigest": earlier}, project.descriptor, now) is None, kind
        assert staleness(job | {"settingsDigest": "0" * 64}, project.descriptor,
                         now) == "settings changed since", kind


def test_a_simulation_is_matched_by_the_files_that_it_reads(projects, project):
    """Of the hard blocks of a chip only their frames, and each file that no part names. A
    datasheet that cannot be read, so that every file counts for CACE, changes nothing here."""
    unnamed = {"src/older.v": "0", "toolBindings": "0"}
    for sheet in (FILES["cace/cell.yaml"], ""):
        Path(project.root, "cace/cell.yaml").write_text(sheet, encoding="utf-8")
        now = projects.input_fingerprint(project)
        for kind in ("simulation", "asic_flow"):
            assert set(read_by(kind, now | unnamed, now, project.descriptor)) == {
                *TABLE[kind], *unnamed}


def test_a_file_that_is_gone_makes_it_old(projects, project):
    jobs = records(projects, project)
    for name, text in FILES.items():
        Path(project.root, name).unlink()
        assert {kind for kind in TABLE if name in TABLE[kind]} <= old(
            jobs, project, projects.input_fingerprint(project)), name
        Path(project.root, name).write_text(text, encoding="utf-8")


@pytest.mark.parametrize("kind", ["tapeout_signoff", "a_new_kind"])
def test_a_kind_without_a_list_is_compared_with_every_file(projects, project, kind):
    job = record(projects, project, kind)
    for name, text in FILES.items():
        path = Path(project.root, name)
        path.write_text(text + " ", encoding="utf-8")
        assert changed_files(job, projects.input_fingerprint(project)) == [name]
        path.write_text(text, encoding="utf-8")


def test_the_tools_and_an_include_that_is_missing_count_for_every_kind(projects, project):
    now = projects.input_fingerprint(project)
    for job in records(projects, project).values():
        for key in ("runtimeGeneration", "toolBindings"):
            assert changed_files(job | {"inputFingerprint": {**now, key: "other"}}, now) == [key]
    job = record(projects, project, "simulation")
    top = Path(project.root, "rtl/top.v")
    top.write_text('`include "gone.vh"\n' + FILES["rtl/top.v"], encoding="utf-8")
    assert "include:rtl/top.v:gone.vh" in changed_files(job, projects.input_fingerprint(project))


def test_new_timing_rules_make_the_build_old_and_no_check_of_the_code(projects, project):
    """No digital check reads a timing file; a tool that shares their kind may."""
    before = with_settings(project, lambda d: d["asic"].pop("sdc"))
    jobs = records(projects, before)
    now = projects.input_fingerprint(project)
    assert {kind: reason for kind, job in jobs.items()
            if (reason := staleness(job, project.descriptor, now))} == {
        "asic_flow": FILES_CHANGED, "digital_verification": FILES_CHANGED}
    # Taken out of the settings again.
    jobs, now = records(projects, project), projects.input_fingerprint(before)
    assert old(jobs, before, now) == {"asic_flow", "digital_verification"}


@pytest.mark.parametrize("name,kinds", [("schematic", {"analog_simulation", "conditions"}),
                                        ("netlist", {"monte_carlo"})])
def test_another_circuit_makes_only_the_run_old_that_takes_it(projects, project, name, kinds):
    Path(project.root, "analog/other.sch").write_text("v {}\n", encoding="utf-8")
    jobs = records(projects, project)
    changed = with_settings(project, lambda d: d["analog"].update({name: "analog/other.sch"}))
    assert old(jobs, changed, projects.input_fingerprint(changed)) == kinds


def test_a_circuit_that_left_the_settings_makes_a_characterization_old_when_it_changed(
        projects, project):
    job = record(projects, project, "characterization")
    changed = with_settings(project, lambda d: d["analog"].pop("schematic"))
    assert staleness(job, changed.descriptor, projects.input_fingerprint(changed)) is None
    Path(project.root, "analog/cell.sch").write_text("v {}\n", encoding="utf-8")
    now = projects.input_fingerprint(changed)
    assert changed_files(job, now, changed.descriptor) == ["analog/cell.sch"]


def test_a_file_that_nothing_names_changes_nothing(projects, project):
    jobs = records(projects, project)
    Path(project.root, "analog/inverter.sch").write_text("v {}\n", encoding="utf-8")
    assert not old(jobs, project, projects.input_fingerprint(project))


def test_a_file_that_a_build_setting_names_counts_for_the_build(projects, project):
    asic = project.descriptor["asic"] | {"overrides": {"EXTRA_GDS": ["dir::layout/cell.mag"]}}
    project = project.model_copy(update={"descriptor": project.descriptor | {"asic": asic}})
    job = record(projects, project, "asic_flow")
    Path(project.root, "layout/cell.mag").write_text("magic\n", encoding="utf-8")
    assert "layout/cell.mag" in changed_files(job, projects.input_fingerprint(project))


def test_the_list_of_files_and_their_digests_is_as_before(projects, project):
    """A record of an earlier version is compared with it."""
    found = projects.input_fingerprint(project)
    assert isinstance(found, Fingerprint) and set(found) == {"descriptor", *FILES}
    assert all(found[name] == hashlib.sha256(Path(project.root, name).read_bytes()).hexdigest()
               for name in FILES)
    job = record(projects, project, "simulation")
    Path(project.root, "mnt/masks.json").write_text("{} ", encoding="utf-8")
    # Without the parts, as in a copy: every file counts.
    assert changed_files(job, dict(projects.input_fingerprint(project))) == ["mnt/masks.json"]


@pytest.mark.parametrize("names,words", [
    ([], FILES_CHANGED), (["rtl/a.v"], "rtl/a.v changed since"),
    (["a.v", "b.v"], "a.v and b.v changed since"),
    (["a.v", "b.v", "c.v"], "a.v, b.v and c.v changed since"),
    (["a.v", "b.v", "c.v", "d.v"], "a.v, b.v and 2 more files changed since"),
    (["runtimeGeneration"], "the installed tools changed since"),
    (["include:a.v:b.vh"], FILES_CHANGED)])
def test_the_changed_files_are_named(names, words):
    assert in_words(names) == words


# ------------------------------------------------------------------------ several tests


def with_tests(projects, project, **first):
    """The test of this project, and a second one with a file of its own that includes another."""
    for name, text in {"tb/more_tb.v": '`include "more.vh"\nmodule more_tb; endmodule\n',
                       "tb/more.vh": "`define M 1\n", "tb/model.v": "module model; endmodule\n",
                       }.items():
        Path(project.root, name).write_text(text, encoding="utf-8")

    def change(descriptor):
        descriptor["design"]["testbenches"] += ["tb/more_tb.v"]
        descriptor["simulation"] |= first | {"moreTests": [
            {"name": "More", "top": "more_tb", "files": ["tb/more_tb.v"]}]}
    return with_settings(project, change)


def of_each_test(projects, project) -> dict[str, dict]:
    """A finished run of each test: it knows the files of this test only."""
    return {test.name: record(projects, view(project, test), "simulation") | {
        "id": f"sim-{test.number}", "test": {"name": test.name}}
        for test in project_tests.tests_of(project.descriptor)}


def test_a_changed_file_of_one_test_leaves_the_other_results(projects, project) -> None:
    several = with_tests(projects, project, name="First", files=["tb/top_tb.v"])
    jobs = of_each_test(projects, several)
    assert old(jobs, several, projects.input_fingerprint(several)) == set()
    for name, test, included in (("tb/more_tb.v", "More", "tb/more.vh"),
                                 ("tb/top_tb.v", "First", "tb/wait.vh")):
        for file in (name, included):
            path = Path(several.root, file)
            before = path.read_bytes()
            path.write_bytes(before + b"// new\n")
            now = projects.input_fingerprint(several)
            assert old(jobs, several, now) == {test}, file
            # With and without the settings the same files are named.
            assert changed_files(jobs[test], now, several.descriptor) == [file]
            assert changed_files(jobs[test], now) == [file]
            path.write_bytes(before)
    Path(several.root, "rtl/top.v").write_text("module top; endmodule\n", encoding="utf-8")
    assert old(jobs, several, projects.input_fingerprint(several)) == {"First", "More"}


def test_a_shared_test_file_makes_every_test_old(projects, project) -> None:
    several = with_tests(projects, project, name="First", files=["tb/top_tb.v"])
    several.descriptor["design"]["testbenches"].append("tb/model.v")
    jobs = of_each_test(projects, several)
    assert old(jobs, several, projects.input_fingerprint(several)) == set()
    Path(several.root, "tb/model.v").write_text("module model; wire a; endmodule\n", "utf-8")
    assert old(jobs, several, projects.input_fingerprint(several)) == {"First", "More"}


def test_a_second_test_leaves_the_run_from_before_it_valid(projects, project) -> None:
    before = record(projects, project, "simulation") | {"id": "sim-0", "benchId": "top_tb"}
    several = with_tests(projects, project)
    now = projects.input_fingerprint(several)
    assert staleness(before, several.descriptor, now) is None
    # A file that no test names belongs to the first one, too.
    several.descriptor["design"]["testbenches"].append("tb/model.v")
    assert staleness(before, several.descriptor, projects.input_fingerprint(several))


def test_one_test_with_a_name_or_files_is_compared_as_it_sees_the_project(projects,
                                                                          project) -> None:
    """Its name is no setting that its run reads."""
    for more in ({"name": "First"}, {"files": ["tb/top_tb.v"]}):
        one = with_settings(project, lambda all_, more=more: all_["simulation"].update(more))
        jobs = of_each_test(projects, one)
        before = record(projects, project, "simulation")
        now = projects.input_fingerprint(one)
        assert old(jobs | {"before": before}, one, now) == set()
        top = with_settings(one, lambda all_: all_["simulation"].update(top="other_tb"))
        assert staleness(before, top.descriptor, now) == "settings changed since"


def test_the_view_of_a_test_is_made_once_and_shares_what_only_an_adapter_knows(
        projects, project, monkeypatch) -> None:
    several = with_tests(projects, project)
    jobs = of_each_test(projects, several)
    Path(several.root, "rtl/top.v").write_text("module top; endmodule\n", encoding="utf-8")
    now, asked = projects.input_fingerprint(several), []
    real = run_reads.files_of_runs
    monkeypatch.setattr(run_reads, "files_of_runs", lambda *said: asked.append(1) or real(*said))
    for _look in range(3):
        assert old(jobs, several, now) == set(jobs)
    assert len(asked) == 1 and len(now.views) == 2
    # A plain dictionary knows no parts, so each file counts, as for a project with one test.
    assert old(jobs, several, dict(now)) == set(jobs)


def test_a_new_option_makes_only_its_test_old(projects, project) -> None:
    several = with_tests(projects, project, name="First", files=["tb/top_tb.v"])
    jobs, now = of_each_test(projects, several), projects.input_fingerprint(several)
    for more in ({"plusargs": ["+LEN=20"]}, {"seed": 5}, {"seed": "new"}):
        asked = with_settings(several, lambda all_, more=more: all_["simulation"]["moreTests"][
            0].update(more))
        assert old(jobs, asked, now) == {"More"}, more
        assert old(jobs, with_settings(several, lambda all_, more=more: all_[
            "simulation"].update(more)), now) == {"First"}, more
