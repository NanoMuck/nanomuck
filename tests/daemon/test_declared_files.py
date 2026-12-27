"""The list behind the share screen: what a project names, and what a default ZIP leaves out."""

import copy
import json
import os
from fnmatch import fnmatchcase
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd.app import app
from nanomuckd.declared_files import FIELDS, USED_AT, share_list, uses, with_path_changed
from nanomuckd.design_suite import DesignSuite
from nanomuckd.freshness import changed_files, settings_digest, staleness
from nanomuckd.projects import ProjectService
from nanomuckd.submission import prepare_submission

ROOT = Path(__file__).parents[2]
EXAMPLES = ROOT / "examples"
TEMPLATES = sorted(path.parent.relative_to(EXAMPLES).as_posix()
                   for path in EXAMPLES.rglob("*.sbproj"))

# Text places of schemas/project.schema.json without a pattern that name no file of the project.
NOT_A_FILE = {
    "name": "text", "description": "text",
    "design.includeDirs[]": "a folder; its HDL files are followed (hdl.dependencies)",
    "asic.pdk": "a PDK", "asic.scl": "a cell library", "asic.clock.port": "a port",
    "asic.macros.*.block": "a key of blocks", "blocks.*.clock.port": "a port",
    "chip.resetPin": "a pin", "chip.coreParameters.*": "a parameter value",
    "target.info.title": "text", "target.info.author": "text", "target.info.discord": "text",
    "target.info.description": "text", "target.info.language": "text",
    "target.info.externalHardware": "text",
    "analog.checks[].name": "text", "layout.postLayout.checks[].name": "text",
    "target.info.pinout.*": "text",
    "signoff.target": "text", "signoff.ruleReference": "text", "signoff.checks[].label": "text",
    "signoff.checks[].command[]": "free text: existing files in it are found (test below)",
    "signoff.checks[].passPattern": "a regular expression",
    "signoff.checks[].report": "the check writes it", "signoff.checks[].artifacts[]": "the same",
    "waivers[].reason": "text", "waivers[].author": "text", "waivers[].date": "text",
    "waivers[].label": "text",
}

# What the default selection leaves out of each template, and why that is right.
LEFT_OUT = {
    "pwm-analog-chip": {
        "TAPEOUT_READINESS.md": "reading", "submission/*": "records of one submission",
        "layout/combined/*": "saved results that the record of the finished chip does not name",
        "layout/passives/*.ext": "Magic writes them again",
    },
    "riscv-ooo": {
        "*.md": "reading", "scripts/*.py": "scripts run by hand", "verify/*": "run by hand",
        "sw/*": "firmware sources and other programs; the program the testbench loads is sent",
    },
    "gf180-node": {"layout/generate.py": "the script the layout was once made with"},
    "ihp-node": {"layout/generate.py": "the script the layout was once made with"},
    "sine-dac": {"layout/generate.py": "the script the layout was once made with"},
    "sky130-ota": {"layout/generate.tcl": "the script the layout was once made with"},
    "tiny8-processor": {"tiny8_cpu.vcd": "a saved waveform; a simulation writes a new one"},
    "ttihp-mcu": {
        "sw/*": "program sources, their assembler and other programs; what the bench loads is sent",
        "tb/unit/*": "benches of single modules, run by hand", "verify/*": "run by hand",
    },
    "mcu-chip": {
        "sw/*": "program sources, their assembler and other programs; what the bench loads is sent",
        "verify/*": "run by hand",
    },
}
# Needed, and named only inside another file.
NAMED_INSIDE = {"riscv-ooo": {"sw/images/00_selftest.hex", "rtl/ooo/ooo_defs.vh"},
                "inference-mac": {"src/sb_params.svh", "ref/qref.py"}}


@pytest.fixture
def projects(tmp_path, monkeypatch):
    monkeypatch.setenv("NANOMUCK_SETTINGS_DIR", str(tmp_path / "machine-settings"))
    return ProjectService()


def paths(shared, state=None):
    return {item.path for item in shared.files if state is None or item.state == state}


def change(project, projects, **sections):
    """The project with other sections in its descriptor, not validated: one place at a time."""
    descriptor = copy.deepcopy(project.descriptor) | sections
    return project.model_copy(update={"descriptor": descriptor})


def text_places(node, schema, place=""):
    """Every place of the schema that takes any text: no pattern, no fixed list of values."""
    if "$ref" in node:
        node = schema["$defs"][node["$ref"].removeprefix("#/$defs/")]
    if "string" in node.get("type", "") and not {"pattern", "enum", "const"} & set(node):
        yield place
    under = f"{place}." if place else ""
    for key, child in node.get("properties", {}).items():
        yield from text_places(child, schema, under + key)
    if isinstance(node.get("additionalProperties"), dict):
        yield from text_places(node["additionalProperties"], schema, f"{under}*")
    if isinstance(node.get("items"), dict):
        yield from text_places(node["items"], schema, f"{place}[]")
    for group in ("anyOf", "oneOf", "allOf"):
        for child in node.get(group, []):
            yield from text_places(child, schema, place)


def test_every_place_of_the_schema_that_can_name_a_file_is_covered():
    schema = json.loads((ROOT / "schemas" / "project.schema.json").read_text(encoding="utf-8"))
    found = set(text_places(schema, schema))
    assert {"design.sources[]", "asic.sdc", "layout.postLayout.bench"} <= found  # the walk works
    assert found - set(NOT_A_FILE) == set(FIELDS), (
        "a new place of the project file: add it to FIELDS in declared_files.py when it names a "
        "project file, else to NOT_A_FILE with the reason")


@pytest.mark.parametrize("place", FIELDS)
def test_a_file_named_at_each_place_is_listed(projects, tmp_path, place):
    project = projects.create(str(tmp_path), "Named", "empty")
    sections = at_place(place, "some folder/needed.txt")
    if simulated := sections.get("simulation"):  # without a top module it is no test
        for test in (simulated, *simulated.get("moreTests", [])):
            test["top"] = "needed"
    changed = change(project, projects, **sections)
    [item] = [item for item in share_list(changed, projects).files
              if item.path == "some folder/needed.txt"]
    assert (item.state, bool(item.why)) == ("missing", True)
    (tmp_path / "Named" / "some folder").mkdir()
    (tmp_path / "Named" / "some folder" / "needed.txt").write_text("x", encoding="utf-8")
    assert "some folder/needed.txt" in paths(share_list(changed, projects), "present")


@pytest.mark.parametrize("template", TEMPLATES)
def test_a_default_zip_of_every_template_arrives_whole(projects, tmp_path, template):
    service = DesignSuite(projects, None)
    name = template.rsplit("/", 1)[-1]
    project = projects.create(str(tmp_path), name, name)
    Path(project.root, "nanomuck.lock.json").write_text("{}", encoding="utf-8")
    shared = share_list(project, projects)
    default = paths(shared, "present")
    assert paths(shared) == default  # a shipped example names no file that is not there
    assert {"nanomuck.lock.json"} | NAMED_INSIDE.get(name, set()) <= default
    assert set(projects.input_fingerprint(project)) - {"descriptor"} <= default

    archive = Path(project.root, service.export(project, sorted(default), True)["path"])
    restored = service.import_bundle(str(archive), str(tmp_path / "received"))
    assert paths(share_list(restored, projects)) == default
    before, after = projects.input_fingerprint(project), projects.input_fingerprint(restored)
    after.pop("nanomuck-suite.json")  # the export always writes the tool requirements
    after.pop("toolBindings")
    assert after == before

    everything = {path.relative_to(EXAMPLES / template).as_posix()
                  for path in (EXAMPLES / template).rglob("*") if path.is_file()}
    left = {path for path in everything if path not in default and not path.endswith(".sbproj")}
    reasons = LEFT_OUT.get(name, {})
    unexplained = {path for path in left
                   if not any(fnmatchcase(path, pattern) for pattern in reasons)}
    assert not unexplained
    assert {pattern for pattern in reasons
            if not any(fnmatchcase(path, pattern) for path in left)} == set()


def test_what_the_service_writes_is_in_the_default_selection(projects, tmp_path):
    """The files people lost: the constraints made by the app, the lock and included headers."""
    project = projects.create(str(tmp_path), "Counter", "counter")
    root = Path(project.root)
    (root / "constraints").mkdir(exist_ok=True)
    (root / "constraints" / "timing.sdc").write_text("create_clock\n", encoding="utf-8")
    (root / "nanomuck.lock.json").write_text("{}", encoding="utf-8")
    (root / "inc").mkdir()
    (root / "inc" / "defs.vh").write_text("`define A 1\n", encoding="utf-8")
    changed = change(project, projects,
                     design=project.descriptor["design"] | {"includeDirs": ["inc"]},
                     asic=project.descriptor["asic"] | {"sdc": ".\\constraints\\timing.sdc"})
    assert {"constraints/timing.sdc", "nanomuck.lock.json", "inc/defs.vh"} <= paths(
        share_list(changed, projects), "present")


def test_files_named_inside_other_files_are_followed(projects, tmp_path):
    project = projects.create(str(tmp_path), "Inside", "counter")
    root = Path(project.root)
    files = {
        "tb/counter_tb.sv": 'module t; initial begin $readmemh("mem/boot.hex", m);\n'
                            'p = "../../../mem/run.hex"; q = "target/rom.hex";\n'
                            '$dumpfile("old.vcd"); end endmodule\n',
        "target/rom.hex": "02",  # a folder that the list of project files leaves out
        "mem/boot.hex": "00", "mem/run.hex": "01", "old.vcd": "$end",
        "flow/pins.cfg": "#N", "flow/rules.py": "pass",
        "spice/top.cir": '* top\n.include "models/dev ice.lib"\n.INC sub.cir\n.lib tt\n',
        "spice/models/dev ice.lib": ".lib tt\n.endl\n", "spice/sub.cir": "* sub\n",
        "sch/top.sch": "v {}\nC {gate.sym} 0 0 0 0 {}\nC {res.sym} 0 0 0 0 {}\n",
        "sch/gate.sym": "v {}\nK {type=subcircuit\nschematic=gate_fast.sch}\n",
        "sch/gate.sch": "v {}\nC {cell.sym} 0 0 0 0 {}\n",  # no file writes this name out
        "sch/gate_fast.sch": "v {}\n", "sch/cell.sym": "v {}\n",  # and cell has no circuit
    }
    for name, text in files.items():
        (root / name).parent.mkdir(exist_ok=True, parents=True)
        (root / name).write_text(text, encoding="utf-8")
    changed = change(
        project, projects, analog={"netlist": "spice/top.cir", "schematic": "sch/top.sch"},
        asic=project.descriptor["asic"] | {"overrides": {
            "FP_PIN_ORDER_CFG": "dir::flow/pins.cfg", "SYNTH_PARAMETERS": ["WIDTH=8"]}},
        signoff={"checks": [{"command": ["python3", "flow/rules.py", "--all"]}]})
    shared = share_list(changed, projects)
    assert paths(shared) == paths(shared, "present")  # tt and res.sym are no gaps of the project
    assert set(files) - {"old.vcd"} <= paths(shared)
    assert {item.path for item in shared.others} == {"old.vcd"}


MNT = {"mnt/process.json": "{}", "mnt/masks.json": "{}"}
DECKS = {
    "analog/top.cir": '* top\n.include "parts/filter.inc"\n.lib "kit.txt" tt\n'
                      ".include from_root.cir\n",
    "analog/parts/filter.inc": "* filter\n.INC 'deep er.sub'\n.include ../top.cir\n",
    "analog/parts/deep er.sub": "* deep\n", "analog/kit.txt": ".lib tt\n.endl tt\n",
    "from_root.cir": "* read from the project folder\n",
    "layout/cell.spice": ".include ../layout/cells.spice\n", "layout/cells.spice": "* cells\n",
    "tb/bench.cir": ".include ../../../tb/load.cir\n", "tb/load.cir": "* from a run's folder\n",
}
NOT_AN_INPUT = {"mnt/photos/step 3.jpg": "x", "mnt/step-height.csv": "x", "mnt/runs/notes.txt": "x",
                "mnt/lab.json": "{}", "mnt/runs/run-0123456789ab.json": "{}"}


@pytest.fixture
def mixed(projects, tmp_path):
    """A project with a mask process and with SPICE files that include others."""
    project = projects.create(str(tmp_path), "Mixed", "empty")
    for name, text in (MNT | DECKS | NOT_AN_INPUT).items():
        target = Path(project.root, name)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
    Path(project.root, "layout", "cell.mag").write_text("magic\n", encoding="utf-8")
    return projects.replace_descriptor(project, project.descriptor | {
        "analog": {"engine": "ngspice", "netlist": "analog/top.cir", "analysis": {
            "type": "transient", "step": "1n", "stop": "1u", "signals": ["v(out)"]}},
        "layout": {"engine": "magic", "source": "layout/cell.mag", "cell": "cell",
                   "pdk": "sky130A", "reference": {"spice": "layout/cell.spice", "cell": "cell"},
                   "postLayout": {"bench": "tb/bench.cir", "corner": "tt", "analysis": {
                       "step": "1n", "stop": "1u", "signals": ["v(out)"]}}}})


LOWER = {
    "sch/top.sch": "C {amp.sym} 0 0 0 0 {name=x1}\n", "sch/amp.sym": "K {type=subcircuit}\n",
    "sch/amp.sch": 'C {sky130_fd_pr/nfet.sym} 0 0 0 0 {}\nC {code.sym} 0 0 0 0 {value="\n'
                   '.include models.inc\n"}\n',
    "sch/models.inc": "* sizes\n"}


@pytest.mark.parametrize("name", LOWER)
def test_a_result_is_old_when_a_lower_schematic_or_its_model_file_changes(projects, mixed, name):
    for file, text in LOWER.items():
        Path(mixed.root, file).parent.mkdir(exist_ok=True)
        Path(mixed.root, file).write_text(text, encoding="utf-8")
    drawn = projects.replace_descriptor(mixed, mixed.descriptor | {
        "analog": mixed.descriptor["analog"] | {"schematic": "sch/top.sch"}})
    before = projects.input_fingerprint(drawn)
    assert set(LOWER) <= set(before)
    Path(drawn.root, name).write_text(LOWER[name] + "* other\n", encoding="utf-8")
    now = projects.input_fingerprint(drawn)
    assert {key for key in before if before[key] != now[key]} == {name}


def test_a_cace_result_is_old_when_the_process_changes():
    datasheet = {"characterization": {"datasheet": "cace/amp.yaml"}}
    digests = [settings_digest(datasheet | analog, "characterization") for analog in (
        {}, {"analog": {"netlist": "a.cir"}}, {"analog": {"pdk": "sky130A"}},
        {"analog": {"pdk": "sky130A", "netlist": "a.cir"}}, {"analog": {"pdk": "gf180mcuD"}})]
    assert digests[0] == digests[1] and digests[2] == digests[3]  # only the process counts
    assert len(set(digests)) == 3


def kind_reading(name: str) -> str:
    """A kind of run that reads this file of the mixed project."""
    return ("tapeout_signoff" if name in MNT else "layout_verification" if name[:7] == "layout/"
            else "post_layout_simulation" if name[:3] == "tb/" else "analog_simulation")


@pytest.mark.parametrize("name", [*MNT, *DECKS])
def test_a_result_is_old_when_a_mask_file_or_an_included_deck_changes(projects, mixed, name):
    before, kind = projects.input_fingerprint(mixed), kind_reading(name)
    job = {"kind": kind, "inputFingerprint": before,
           "settingsDigest": settings_digest(mixed.descriptor, kind)}
    assert changed_files(job, projects.input_fingerprint(mixed)) == []
    with Path(mixed.root, name).open("a", encoding="utf-8") as handle:
        handle.write(" ")
    now = projects.input_fingerprint(mixed)
    assert {key for key in before if before[key] != now[key]} == {name}
    assert staleness(job, mixed.descriptor, now) == "design files changed since"
    Path(mixed.root, name).unlink()  # a file that is gone is a change too
    assert staleness(job, mixed.descriptor, projects.input_fingerprint(mixed))


def test_a_shared_zip_carries_the_mask_files_and_the_included_decks(projects, mixed, tmp_path):
    Path(mixed.root, "mnt", ".hidden").write_text("x", encoding="utf-8")
    shared = share_list(mixed, projects)
    default = paths(shared, "present")
    assert paths(shared) == default  # tt is no gap, and a hidden file is none either
    assert {*MNT, *DECKS, *NOT_AN_INPUT} <= default
    assert [item.path for item in shared.others] == ["mnt/.hidden"]
    service = DesignSuite(projects, None)
    archive = Path(mixed.root, service.export(mixed, sorted(default), True)["path"])
    restored = service.import_bundle(str(archive), str(tmp_path / "received"))
    before, after = projects.input_fingerprint(mixed), projects.input_fingerprint(restored)
    assert {*MNT, *DECKS} <= set(before) and not {*NOT_AN_INPUT} & set(before)
    assert {name: after[name] for name in before} == before


def test_a_shared_zip_carries_what_only_a_drawing_or_a_datasheet_names(projects, mixed, tmp_path):
    files = {
        "sch/top.sch": 'C {code_shown.sym} 0 0 0 0 {name=s1 value=".include sizes.txt"}\n',
        "sch/sizes.txt": "* sizes\n.include more.txt\n", "sch/more.txt": "* more\n",
        "bench/load.sch": 'C {code_shown.sym} 0 0 0 0 {name=s1 value=".lib ../sch/kit.lib tt"}\n',
        "sch/kit.lib": ".lib tt\n.endl tt\n",
        "cace/amp.yaml": "name: amp\npaths:\n  root: ..\n  schematic: parts\n",
        "parts/amp.sch": "C {cell.sym} 0 0 0 0 {}\n", "parts/cell.sym": "v {}\n"}
    for name, text in files.items():
        Path(mixed.root, name).parent.mkdir(exist_ok=True)
        Path(mixed.root, name).write_text(text, encoding="utf-8")
    layout = mixed.descriptor["layout"]
    drawn = projects.replace_descriptor(mixed, mixed.descriptor | {
        "analog": mixed.descriptor["analog"] | {"schematic": "sch/top.sch"},
        "layout": layout | {"postLayout": layout["postLayout"] | {"bench": "bench/load.sch"}},
        "characterization": {"datasheet": "cace/amp.yaml"}})
    before = projects.input_fingerprint(drawn)
    default = paths(share_list(drawn, projects), "present")
    assert files.keys() <= before.keys() and files.keys() <= default
    service = DesignSuite(projects, None)
    archive = Path(drawn.root, service.export(drawn, sorted(default), True)["path"])
    after = projects.input_fingerprint(service.import_bundle(
        str(archive), str(tmp_path / "received")))
    assert {name: after[name] for name in before} == before


def test_an_include_never_leads_out_of_the_project(projects, mixed, tmp_path, monkeypatch):
    """A kit's models have their own version record; a server or a file of this PC is not asked."""
    root = Path(mixed.root)
    (tmp_path / "private.cir").write_text("* private\n", encoding="utf-8")
    before = projects.input_fingerprint(mixed)
    (root / "analog" / "kit.txt").write_text(
        '.include "//server/share/a.cir"\n.include ../../private.cir\n.include "x\0y"\n'
        f".include {tmp_path.as_posix()}/private.cir\n.lib /usr/share/pdk/sky130.lib.spice tt\n"
        ".include $PDK_ROOT/models.cir\n.include\n.include gone.cir\n", encoding="utf-8")
    asked = []
    is_file = Path.is_file
    monkeypatch.setattr(Path, "is_file", lambda self: asked.append(str(self)) or is_file(self))
    assert set(projects.input_fingerprint(mixed)) == set(before)
    assert str(root / "from_root.cir") in asked
    assert not [name for name in asked if ("server" in name or "private" in name)
                and root not in Path(name).parents]


@pytest.mark.parametrize("folder", ["parts", "mnt"])
def test_a_link_that_leads_out_of_the_project_is_no_input(projects, mixed, tmp_path, folder):
    """Such a project still opens. The share list says why the file cannot be sent."""
    root, outside = Path(mixed.root), tmp_path / "outside"
    moved = root / ("analog/parts" if folder == "parts" else "mnt")
    moved.rename(outside)
    if os.name == "nt":  # a junction needs no special right
        import _winapi

        _winapi.CreateJunction(str(outside), str(moved))
    else:
        moved.symlink_to(outside, target_is_directory=True)
    gone = {name for name in (MNT | DECKS) if name.startswith(moved.relative_to(root).as_posix())}
    assert gone and not gone & set(projects.input_fingerprint(mixed))
    states = {item.path: item.state for item in share_list(mixed, projects).files}
    assert states.get("analog/parts/filter.inc" if folder == "parts" else "mnt/process.json") == (
        "not-shareable")


DRAWN = {"layout/cell.mag": ("bias b0", "bias b1", "tail t0 passives", "gone g0", "far f0 lost",
                             "sky130_fd_sc_hd__inv_1 x0", "pnp Q1 $PDKPATH/libs.ref/mag"),
         "layout/bias.mag": ("mirror m0",), "layout/mirror.mag": (), "passives/tail.mag": ()}


@pytest.fixture
def drawn(mixed):
    for name, parts in DRAWN.items():
        Path(mixed.root, name).parent.mkdir(exist_ok=True)
        Path(mixed.root, name).write_text("magic\n" + "".join(
            f"use {part}\nbox 0 0 1 1\n" for part in parts) + "<< end >>\n", encoding="utf-8")
    Path(mixed.root, "layout", "old.mag").write_text("magic\n", encoding="utf-8")
    return mixed


def test_the_parts_of_a_drawing_are_shared(projects, drawn, tmp_path):
    shared = share_list(drawn, projects)
    why = {item.path: item.why for item in shared.files if item.state == "present"}
    assert {name: why.get(name) for name in DRAWN} == {
        name: "part of layout/cell.mag" for name in DRAWN} | {"layout/cell.mag": "layout"}
    assert "layout/old.mag" in {item.path for item in shared.others}  # no drawing names it
    service = DesignSuite(projects, None)
    archive = Path(drawn.root, service.export(drawn, sorted(why), True)["path"])
    restored = service.import_bundle(str(archive), str(tmp_path / "received"))
    before, after = projects.input_fingerprint(drawn), projects.input_fingerprint(restored)
    assert {name: after[name] for name in before} == before


@pytest.mark.parametrize("full", [False, True])
def test_a_part_in_another_folder_of_the_project_is_shared(projects, drawn, full):
    """Its line names ../cells, or the full address of that folder in the runtime."""
    cells = Path(drawn.root, "cells")
    cells.mkdir()
    (cells / "amp.mag").write_text("magic\n", encoding="utf-8")
    address = cells.resolve().as_posix()
    address = f"/mnt/{address[0].lower()}{address[2:]}" if address[1:2] == ":" else address
    folder = address if full else "../cells"
    Path(drawn.root, "layout", "cell.mag").write_text(
        f"magic\nuse amp a0 {folder}\nuse gone g0 {folder}\nuse far f0 ../../other\n",
        encoding="utf-8")
    states = {item.path: item.state for item in share_list(drawn, projects).files
              if item.path.endswith(".mag")}
    assert states == {"layout/cell.mag": "present", "cells/amp.mag": "present",
                      "cells/gone.mag": "missing", "../other/far.mag": "not-shareable"}
    before = projects.input_fingerprint(drawn)
    (cells / "amp.mag").write_text("magic\n<< end >>\n", encoding="utf-8")
    assert {name for name, digest in projects.input_fingerprint(drawn).items()
            if before[name] != digest} == {"cells/amp.mag"}


def test_a_missing_part_is_named(projects, drawn):
    """One of a library of the process kit is no gap: Magic finds it there by its name."""
    missing = {item.path: item.why for item in share_list(drawn, projects).files
               if item.state == "missing" and item.path.endswith(".mag")}
    assert missing == dict.fromkeys(("layout/gone.mag", "layout/lost/far.mag"),
                                    "part of layout/cell.mag")


@pytest.mark.parametrize("name", DRAWN)
def test_a_changed_part_makes_the_layout_check_old(projects, drawn, name):
    before = projects.input_fingerprint(drawn)
    job = {"kind": "layout_verification", "inputFingerprint": before,
           "settingsDigest": settings_digest(drawn.descriptor, "layout_verification")}
    assert staleness(job, drawn.descriptor, projects.input_fingerprint(drawn)) is None
    with Path(drawn.root, "layout", "old.mag").open("a", encoding="utf-8") as handle:
        handle.write("<< end >>\n")
    assert staleness(job, drawn.descriptor, projects.input_fingerprint(drawn)) is None
    with Path(drawn.root, name).open("a", encoding="utf-8") as handle:
        handle.write("\n")
    now = projects.input_fingerprint(drawn)
    assert {key for key in before if before[key] != now[key]} == {name}
    assert staleness(job, drawn.descriptor, now) == "design files changed since"


def test_a_part_that_was_put_in_later_makes_the_layout_check_old(projects, drawn):
    before = projects.input_fingerprint(drawn)
    Path(drawn.root, "layout", "gone.mag").write_text("magic\n", encoding="utf-8")
    now = projects.input_fingerprint(drawn)
    assert now.keys() - before.keys() == {"layout/gone.mag"}


def test_projects_without_such_files_keep_their_fingerprint(projects, tmp_path):
    """A recorded result of an older version stays current."""
    digital = projects.create(str(tmp_path), "Digital", "digital-mux")
    assert set(projects.input_fingerprint(digital)) == {
        "descriptor", *digital.descriptor["design"]["sources"],
        *digital.descriptor["design"]["testbenches"]}
    inverter = projects.create(str(tmp_path), "Layout", "sky130-inverter")
    assert set(projects.input_fingerprint(inverter)) == {
        "descriptor", inverter.descriptor["layout"]["source"],
        inverter.descriptor["layout"]["postLayout"]["bench"]}


def test_what_cannot_be_sent_is_named_with_the_reason(projects, tmp_path):
    project = projects.create(str(tmp_path), "Gaps", "counter")
    root = Path(project.root)
    (root / ".env").write_text("x", encoding="utf-8")
    (root / "notes.txt").write_text("x", encoding="utf-8")
    (root / "BUNDLE-README.md").write_text("x", encoding="utf-8")
    (root / "src" / "counter.sv").write_text('`include "gone.vh"\nmodule counter; endmodule\n',
                                             encoding="utf-8")
    changed = change(project, projects, design=project.descriptor["design"] | {
        "dependencies": ["../outside.v", ".hidden/a.v", "src/gone.v"], "includeDirs": ["none"]})
    shared = share_list(changed, projects)
    states = {item.path: (item.state, bool(item.reason)) for item in shared.files}
    assert states["../outside.v"] == states[".hidden/a.v"] == ("not-shareable", True)
    assert states["src/gone.v"] == states["none"] == states["gone.vh"] == ("missing", False)
    others = {item.path: item.state for item in shared.others}
    assert others == {".env": "not-shareable", "notes.txt": "present"}


def test_a_name_never_leads_out_of_the_project(projects, tmp_path, monkeypatch):
    """A project from somebody else can name a server or a file of this PC: neither is asked for."""
    project = projects.create(str(tmp_path), "Names", "counter")
    (tmp_path / "private.hex").write_text("00", encoding="utf-8")
    for name in ("a.hex", "private.hex"):  # names that the project has too are looked up
        Path(project.root, name).write_text("00", encoding="utf-8")
    Path(project.root, "tb", "counter_tb.sv").write_text(
        'a = "//server/share/a.hex"; b = "../../../../private.hex"; c = "bad*name?"; d = "x\0y";',
        encoding="utf-8")
    asked = []
    is_file = Path.is_file
    monkeypatch.setattr(Path, "is_file", lambda self: asked.append(str(self)) or is_file(self))
    shared = share_list(project, projects)
    assert paths(shared) == paths(shared, "present")
    assert asked and not [name for name in asked if not name.startswith(project.root)
                          and not name.startswith(str(ROOT))]


def test_a_source_full_of_texts_asks_the_disk_once_for_each_likely_name(
        projects, tmp_path, monkeypatch):
    """The receiver waits for this list after every import."""
    project = projects.create(str(tmp_path), "Texts", "counter")
    Path(project.root, "boot.hex").write_text("00", encoding="utf-8")
    texts = '"a" "boot.hex" ' * 2000 + " ".join(f'"value {n}"' for n in range(2000))
    Path(project.root, "tb", "counter_tb.sv").write_text(texts, encoding="utf-8")
    asked = []
    is_file = Path.is_file
    monkeypatch.setattr(Path, "is_file", lambda self: asked.append(self.name) or is_file(self))
    assert "boot.hex" in paths(share_list(project, projects))
    assert asked.count("boot.hex") < 10
    assert "a" not in asked and "value 7" not in asked
    # One file written in endless ways: no more of them are followed than a ZIP takes files.
    Path(project.root, "tb", "counter_tb.sv").write_text(
        " ".join(f'"{n}/../boot.hex"' for n in range(5000)), encoding="utf-8")
    asked.clear()
    assert "boot.hex" in paths(share_list(project, projects))
    assert asked.count("boot.hex") < 5 * 2000


def test_a_finished_chip_arrives_with_its_record(projects, tmp_path):
    """Prepare workspace gives the receiver the answer that it gives the sender."""
    project = projects.create(str(tmp_path), "Chip", "pwm-analog-chip")
    service = DesignSuite(projects, None)
    names = sorted(paths(share_list(project, projects), "present"))
    archive = Path(project.root, service.export(project, names, True)["path"])
    restored = service.import_bundle(str(archive), str(tmp_path / "received"))
    sent, received = (prepare_submission(item, projects) for item in (project, restored))
    assert sent["integration"] and received["integration"] == sent["integration"]
    assert received["blockers"] == sent["blockers"]

    def made(report):
        return {name: value for name, value in report["files"].items()
                if not name.startswith(("source_design/", "submission-manifest"))}
    assert made(received) == made(sent)


@pytest.mark.parametrize("record", ["{", "[]", '{"files": ["src/counter.sv"]}', '{"files": 3}',
                                    '{"files": {"../up.gds": 1, "gone.gds": 2}}',
                                    json.dumps({"files": dict.fromkeys(map(str, range(9000)))})],
                         ids=["cut off", "list", "list of files", "number", "gaps", "endless"])
def test_a_chip_record_of_another_shape_stops_nothing(projects, tmp_path, record):
    project = projects.create(str(tmp_path), "Record", "counter")
    target = Path(project.root, "layout", "combined", "verification.json")
    target.parent.mkdir(parents=True)
    target.write_text(record, encoding="utf-8")
    shared = share_list(project, projects)
    assert "layout/combined/verification.json" in paths(shared, "present")
    gaps = {item.path: item.state for item in shared.files if item.state != "present"}
    if len(record) > 9000:
        assert len(gaps) == 2000  # as many as a ZIP takes; the list does not take minutes
        return
    assert gaps == ({"../up.gds": "not-shareable", "gone.gds": "missing"}
                    if "gone" in record else {})


@pytest.mark.parametrize("person", ["O'Brien", "Jürgen"])
def test_the_route_reads_only(tmp_path, person):
    home = tmp_path / person
    home.mkdir()
    project = ProjectService().create(str(home), "Sent", "counter")
    before = {path: path.stat().st_mtime_ns for path in home.rglob("*")}
    client = TestClient(app)
    route = "/api/v1/projects/declared-files"
    answer = client.get(route, params={"descriptorPath": project.descriptorPath})
    assert answer.status_code == 200
    assert {"path": "src/counter.sv", "why": "design source", "state": "present",
            "reason": None} in answer.json()["files"]
    assert answer.json()["others"] == []
    assert {path: path.stat().st_mtime_ns for path in home.rglob("*")} == before
    missing = client.get(route, params={"descriptorPath": str(home / "no.sbproj")})
    assert missing.status_code == 400


@pytest.mark.skipif(os.name != "nt", reason="Windows finds a file by any capitals")
def test_capitals_follow_the_folder(projects, tmp_path):
    project = projects.create(str(tmp_path), "Capitals", "counter")
    changed = change(project, projects,
                     design=project.descriptor["design"] | {"sources": ["SRC/Counter.SV"]})
    shared = share_list(changed, projects)
    assert "src/counter.sv" in paths(shared, "present")
    assert shared.others == []


# ------------------------------------------------ a file that the settings name is renamed or goes


def at_place(place, value):
    """A document that names ``value`` at one place."""
    for key in reversed(place.split(".")):
        value = [value] if key.endswith("[]") else value
        value = {key.removesuffix("[]").replace("*", "any"): value}
    return value


@pytest.mark.parametrize("place", USED_AT)
def test_every_place_of_a_file_is_found_and_follows_a_rename(place):
    settings = at_place(place, "RTL/sub/Counter.v")
    for asked in ("RTL/sub/Counter.v", "rtl\\sub\\counter.v", "./rtl/sub", "RTL/"):
        [use] = uses(settings, asked, lambda descriptor: None)
        assert (use.place, use.path, bool(use.why)) == (place, "RTL/sub/Counter.v", True)
    for other in ("RTL/sub/Counter", "RTL/su", "Counter.v", "sub", "", "."):
        assert uses(settings, other, lambda descriptor: None) == []
    assert with_path_changed(settings, "rtl/sub", "hdl") == at_place(place, "hdl/Counter.v")
    assert with_path_changed(settings, "rtl/sub/counter.v", "a.v") == at_place(place, "a.v")
    assert settings == at_place(place, "RTL/sub/Counter.v")  # the given settings stay as they are


@pytest.fixture
def lab(projects, tmp_path):
    """A counter with a second source, and a layout check that needs its drawing."""
    project = projects.create(str(tmp_path), "Lab", "counter")
    settings = copy.deepcopy(project.descriptor)
    settings["design"]["sources"].append("rtl/extra.v")
    settings["layout"] = {"engine": "magic", "pdk": "sky130A", "cell": "cell",
                          "source": "layout/cell.mag",
                          "reference": {"spice": "layout/cell.spice", "cell": "cell"}}
    for name in ("rtl/extra.v", "layout/cell.mag"):
        Path(project.root, name).parent.mkdir(exist_ok=True)
        Path(project.root, name).write_text("x", encoding="utf-8")
    return projects.replace_descriptor(project, settings)


def file_op(project, op, path, **more):
    return TestClient(app).post("/api/v1/projects/file-ops", json={
        "descriptorPath": project.descriptorPath, "op": op, "path": path, **more})


def test_a_rename_changes_the_file_and_the_project_file_together(projects, lab):
    source = lab.descriptor["design"]["sources"][0]
    answer = TestClient(app).get("/api/v1/projects/file-uses", params={
        "descriptorPath": lab.descriptorPath, "path": source}).json()
    assert [use["place"] for use in answer["uses"]] == ["design.sources[]"]
    done = file_op(lab, "rename", source, newPath="hdl/first.v", updateSettings=True)
    assert done.status_code == 200, done.text
    assert done.json()["path"] == "hdl/first.v"
    assert Path(lab.root, "hdl/first.v").is_file()
    now = projects.open(lab.descriptorPath).descriptor
    assert now["design"]["sources"] == ["hdl/first.v", "rtl/extra.v"]
    assert done.json()["project"]["descriptor"] == now
    # A folder answers for its files; without the wish the settings stay as they are.
    assert file_op(lab, "rename", "hdl", newPath="a/b", updateSettings=True).status_code == 200
    assert file_op(lab, "rename", "rtl/extra.v", newPath="rtl/more.v").json() == {
        "path": "rtl/more.v"}
    assert projects.open(lab.descriptorPath).descriptor["design"]["sources"] == [
        "a/b/first.v", "rtl/extra.v"]


def test_settings_that_cannot_be_written_leave_the_file_where_it_was(projects, lab, monkeypatch):
    from nanomuckd.workspace_ops import WorkspaceOps

    work, before = WorkspaceOps(projects), Path(lab.descriptorPath).read_bytes()

    def full(*args):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(projects, "replace_descriptor", full)
    with pytest.raises(OSError, match="No space"):
        work.rename_with_settings(lab, "rtl/extra.v", "rtl/other.v")
    with pytest.raises(OSError, match="No space"):
        work.trash_with_settings(lab, "rtl/extra.v")
    monkeypatch.undo()
    monkeypatch.setattr(projects, "_validate", lambda descriptor: full())
    with pytest.raises(OSError, match="No space"):
        work.rename_with_settings(lab, "rtl/extra.v", "rtl/other.v")
    assert Path(lab.root, "rtl/extra.v").read_text(encoding="utf-8") == "x"
    assert not Path(lab.root, "rtl/other.v").exists()
    assert Path(lab.descriptorPath).read_bytes() == before


def test_settings_that_cannot_be_read_again_are_put_back_with_the_file(projects, lab, monkeypatch):
    """Written, and then another program holds the file for a moment: neither half may stay."""
    from nanomuckd.workspace_ops import WorkspaceOps

    work, before = WorkspaceOps(projects), Path(lab.descriptorPath).read_bytes()

    def held(path):
        raise PermissionError(13, "The file is used by another process")

    monkeypatch.setattr(projects, "open", held)
    with pytest.raises(PermissionError):
        work.rename_with_settings(lab, "rtl/extra.v", "rtl/other.v")
    assert Path(lab.root, "rtl/extra.v").is_file() and not Path(lab.root, "rtl/other.v").exists()
    assert Path(lab.descriptorPath).read_bytes() == before


def test_a_name_with_other_capitals_is_a_new_name(projects, lab):
    done = file_op(lab, "rename", "rtl/extra.v", newPath="rtl/Extra.v", updateSettings=True)
    assert done.status_code == 200, done.text
    assert done.json()["path"] == "rtl/Extra.v"
    assert [item.name for item in Path(lab.root, "rtl").iterdir()] == ["Extra.v"]
    assert "rtl/Extra.v" in projects.open(lab.descriptorPath).descriptor["design"]["sources"]
    same = file_op(lab, "rename", "rtl/Extra.v", newPath="rtl/Extra.v")
    assert same.status_code == 400 and "already exists" in same.text


def test_the_trash_takes_a_source_out_and_says_what_a_check_cannot_do_without(projects, lab):
    first, second = lab.descriptor["design"]["sources"]
    assert [(use.path, use.required) for use in uses(
        lab.descriptor, "layout", projects._validate)] == [
        ("layout/cell.mag", True), ("layout/cell.spice", True)]
    done = file_op(lab, "trash", second, updateSettings=True).json()
    assert done["left"] == []
    assert done["project"]["descriptor"]["design"]["sources"] == [first]
    done = file_op(lab, "trash", "layout/cell.mag", updateSettings=True).json()
    assert [(use["place"], use["path"], use["required"]) for use in done["left"]] == [
        ("layout.source", "layout/cell.mag", True)]
    assert done["project"]["descriptor"]["layout"]["source"] == "layout/cell.mag"
    assert Path(lab.root, done["trashed"]).is_file()
    assert not Path(lab.root, "layout/cell.mag").exists()


def test_a_test_file_keeps_its_test_when_it_is_renamed_and_leaves_it_with_the_trash(projects, lab):
    first, settings = "tb/counter_tb.sv", copy.deepcopy(lab.descriptor)
    settings["design"]["testbenches"] = [first, "tb/reset_tb.sv", "tb/bus.sv"]
    settings["simulation"] |= {"files": [first, "tb/bus.sv"], "moreTests": [
        {"name": "Reset", "top": "reset_tb", "files": ["tb/reset_tb.sv", "tb/bus.sv"]}]}
    for name in ("tb/reset_tb.sv", "tb/bus.sv"):
        Path(lab.root, name).write_text("x", encoding="utf-8")
    several = projects.replace_descriptor(lab, settings)
    assert [(use.place, use.required) for use in uses(
        settings, "tb/bus.sv", projects._validate)] == [
        ("design.testbenches[]", False), ("simulation.files[]", False),
        ("simulation.moreTests[].files[]", False)]
    now = file_op(several, "rename", "tb/reset_tb.sv", newPath="tb/reset.sv",
                  updateSettings=True).json()["project"]["descriptor"]
    assert now["design"]["testbenches"] == [first, "tb/reset.sv", "tb/bus.sv"]
    assert now["simulation"]["moreTests"][0]["files"] == ["tb/reset.sv", "tb/bus.sv"]
    done = file_op(several, "trash", "tb/bus.sv", updateSettings=True).json()
    now = done["project"]["descriptor"]
    assert (done["left"], now["design"]["testbenches"]) == ([], [first, "tb/reset.sv"])
    assert (now["simulation"]["files"], now["simulation"]["moreTests"]) == (
        [first], [{"name": "Reset", "top": "reset_tb", "files": ["tb/reset.sv"]}])


def test_a_running_job_keeps_the_settings_and_the_file(lab, monkeypatch):
    from nanomuckd import app as service

    monkeypatch.setattr(service, "project_jobs_active", lambda root: True)
    for op, more in (("rename", {"newPath": "rtl/other.v"}), ("trash", {})):
        refused = file_op(lab, op, "rtl/extra.v", updateSettings=True, **more)
        assert (refused.status_code, "active runs" in refused.json()["detail"]) == (409, True)
    assert Path(lab.root, "rtl/extra.v").is_file()
    assert file_op(lab, "rename", "rtl/extra.v", newPath="rtl/other.v").status_code == 200
