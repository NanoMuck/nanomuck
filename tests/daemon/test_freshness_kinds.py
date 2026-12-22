"""A result is out of date when a file that its run reads changed, and only then."""

import hashlib
import json
from pathlib import Path

import pytest
from nanomuckd.freshness import (
    FILES_CHANGED,
    READS,
    Fingerprint,
    changed_files,
    settings_digest,
    staleness,
)
from nanomuckd.freshness import said as in_words
from nanomuckd.projects import ProjectService

FILES = {
    "rtl/top.v": '`include "defs.vh"\nmodule top(input clk, output q); assign q = clk; endmodule\n',
    "rtl/defs.vh": "`define W 4\n", "rtl/rom.hex": "00\n",
    "rtl/block.v": "module block(input a, output y); assign y = a; endmodule\n",
    "tb/top_tb.v": '`include "wait.vh"\nmodule top_tb; endmodule\n', "tb/wait.vh": "`define N 9\n",
    "formal/top_props.sv": '`include "props.svh"\nmodule top_props; endmodule\n',
    "formal/props.svh": "`define P 1\n",
    "constraints/top.sdc": "create_clock -name clk -period 10 [get_ports clk]\n",
    "analog/cell.sch": "v {}\nC {part.sym} 0 0 0 0 {}\n", "analog/part.sym": "v {}\n",
    "analog/cell.cir": '* cell\n.include "load.inc"\n.end\n', "analog/load.inc": "* load\n",
    "layout/cell.mag": "magic\ntech sky130A\nuse part  part_0\nbox 0 0 1 1\n<< end >>\n",
    "layout/part.mag": "magic\ntech sky130A\n<< end >>\n",
    "reference/cell.spice": '.include "models.inc"\n.subckt cell a\n.ends\n',
    "reference/models.inc": "* models\n",
    "bench/post.cir": '* post\n.include "wave.inc"\n', "bench/wave.inc": "* wave\n",
    "hard/pll.gds": "gds\n", "hard/pll.lef": "lef\n",
    "hard/pll.v": '`include "pll_defs.vh"\nmodule pll; endmodule\n', "hard/pll_defs.vh": "// pll\n",
    "mnt/masks.json": "{}", "mnt/process.json": "{}", "process/profile.json": "{}",
    "evidence/report.txt": "ok\n",
}
#: Each kind with every file it reads. All others leave it as it is.
RTL = {"rtl/top.v", "rtl/defs.vh", "rtl/rom.hex", "rtl/block.v"}
LAYOUT = {"layout/cell.mag", "layout/part.mag", "reference/cell.spice", "reference/models.inc"}
SPICE = {"analog/cell.sch", "analog/part.sym", "analog/cell.cir", "analog/load.inc"}
BUILD = {"constraints/top.sdc", "hard/pll.gds", "hard/pll.lef", "hard/pll.v", "hard/pll_defs.vh"}
TABLE = {
    "simulation": RTL | {"tb/top_tb.v", "tb/wait.vh"},
    "rtl_lint": RTL,
    "digital_verification": RTL | BUILD | {"formal/top_props.sv", "formal/props.svh"},
    "asic_flow": RTL | BUILD,
    "analog_simulation": SPICE,
    "monte_carlo": SPICE,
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
        "digitalVerification": {"formal": {"top": "top_props", "sources": ["formal/top_props.sv"]}},
        "asic": {"flow": "librelane", "pdk": "sky130A", "sdc": "constraints/top.sdc"},
        "target": {"blocks": [{"gds": "hard/pll.gds", "lef": "hard/pll.lef",
                               "verilog": "hard/pll.v"}]},
        "analog": {"engine": "ngspice", "schematic": "analog/cell.sch",
                   "netlist": "analog/cell.cir"},
        "layout": {"engine": "magic", "source": "layout/cell.mag", "cell": "cell",
                   "reference": {"spice": "reference/cell.spice", "cell": "cell"},
                   "postLayout": {"bench": "bench/post.cir"}},
        "microfabrication": {"profile": "process/profile.json"},
        "signoff": {"inputs": ["evidence/report.txt"]}}
    return made.model_copy(update={"descriptor": descriptor})


def record(projects, project, kind: str) -> dict:
    name, _, stage = kind.partition(":")
    # As it is saved and read again: the parts of the project are not in a record.
    files = json.loads(json.dumps(projects.input_fingerprint(project)))
    return {"kind": name, **({"stage": stage} if stage else {}), "inputFingerprint": files,
            "settingsDigest": settings_digest(project.descriptor, name)}


def test_the_table_of_this_test_is_the_table_of_the_program(projects, project):
    assert set(TABLE) == set(READS)
    assert set(FILES) <= set(projects.input_fingerprint(project))


@pytest.mark.parametrize("kind", TABLE)
def test_only_a_file_that_the_run_reads_makes_it_old(projects, project, kind):
    job = record(projects, project, kind)
    assert staleness(job, project.descriptor, projects.input_fingerprint(project)) is None
    for name, text in FILES.items():
        path = Path(project.root, name)
        path.write_text(text + " ", encoding="utf-8")
        now = projects.input_fingerprint(project)
        read = name in TABLE[kind]
        assert changed_files(job, now) == ([name] if read else []), name
        assert staleness(job, project.descriptor, now) == (FILES_CHANGED if read else None), name
        path.write_text(text, encoding="utf-8")


@pytest.mark.parametrize("kind", TABLE)
def test_a_file_that_is_gone_makes_it_old(projects, project, kind):
    job = record(projects, project, kind)
    for name in TABLE[kind]:
        path = Path(project.root, name)
        path.unlink()
        assert name in changed_files(job, projects.input_fingerprint(project)), name
        path.write_text(FILES[name], encoding="utf-8")


@pytest.mark.parametrize("kind", ["tapeout_signoff", "characterization", "a_new_kind"])
def test_a_kind_without_a_list_is_compared_with_every_file(projects, project, kind):
    job = record(projects, project, kind)
    for name, text in FILES.items():
        path = Path(project.root, name)
        path.write_text(text + " ", encoding="utf-8")
        assert changed_files(job, projects.input_fingerprint(project)) == [name]
        path.write_text(text, encoding="utf-8")


def test_the_tools_and_an_include_that_is_missing_count_for_every_kind(projects, project):
    for kind in TABLE:
        job = record(projects, project, kind)
        for key in ("runtimeGeneration", "toolBindings"):
            job["inputFingerprint"] = {**projects.input_fingerprint(project), key: "other"}
            assert changed_files(job, projects.input_fingerprint(project)) == [key]
    job = record(projects, project, "simulation")
    top = Path(project.root, "rtl/top.v")
    top.write_text('`include "gone.vh"\n' + FILES["rtl/top.v"], encoding="utf-8")
    assert "include:rtl/top.v:gone.vh" in changed_files(job, projects.input_fingerprint(project))


def test_new_timing_rules_leave_the_simulation_and_make_the_build_old(projects, project):
    asic = {key: value for key, value in project.descriptor["asic"].items() if key != "sdc"}
    before = project.model_copy(update={"descriptor": project.descriptor | {"asic": asic}})
    simulation, build, review = (record(projects, before, kind) for kind in
                                 ("simulation", "asic_flow", "digital_verification"))
    now = projects.input_fingerprint(project)
    assert staleness(simulation, project.descriptor, now) is None
    assert staleness(build, project.descriptor, now) == FILES_CHANGED
    assert staleness(review, project.descriptor, now) == FILES_CHANGED
    # Taken out of the settings again: the clock review was made with it.
    review = record(projects, project, "digital_verification")
    assert staleness(review, before.descriptor, projects.input_fingerprint(before)) == FILES_CHANGED


def test_another_sheet_leaves_the_layout_checks_and_makes_the_spice_run_old(projects, project):
    Path(project.root, "analog/other.sch").write_text("v {}\n", encoding="utf-8")
    jobs = {kind: record(projects, project, kind) for kind in TABLE}
    analog = project.descriptor["analog"] | {"schematic": "analog/other.sch"}
    descriptor = project.descriptor | {"analog": analog}
    now = projects.input_fingerprint(project.model_copy(update={"descriptor": descriptor}))
    old = {kind for kind, job in jobs.items() if staleness(job, descriptor, now)}
    assert old == {"analog_simulation", "monte_carlo"}


def test_a_file_that_nothing_names_changes_nothing(projects, project):
    jobs = [record(projects, project, kind) for kind in TABLE]
    Path(project.root, "analog/inverter.sch").write_text("v {}\n", encoding="utf-8")
    now = projects.input_fingerprint(project)
    assert not any(staleness(job, project.descriptor, now) for job in jobs)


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
