"""What the service asks before a simulation, a lint, a timing check and a chip build: one question
with the most serious point first. Nothing is asked for a project in order, and with ``anyway`` the
run starts all the same."""

from __future__ import annotations

import json
from copy import deepcopy
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from nanomuckd import app as service
from nanomuckd.design_hierarchy import hierarchy, wrong_clock
from nanomuckd.freshness import settings_digest
from nanomuckd.models import Job
from nanomuckd.run_verdict import verdict
from nanomuckd.start_checks import kept, open_points, remarks, start_question

ALU = ("module alu(input wire clk, input wire a, output reg y);\n"
       "  always @(posedge clk) y <= a;\nendmodule\n")
CORE = ("module core(input wire clk, input wire a, output wire y);\n"
        "  alu u_alu(.clk(clk), .a(a), .y(y));\nendmodule\n")
TOP = ("module board(input wire clk, input wire a, output wire y, output wire z);\n"
       "  core u_core(.clk(clk), .a(a), .y(y));\n  lamp u_lamp(.clk(clk), .z(z));\nendmodule\n")
LAMP = "module lamp(input wire clk, output reg z);\n  always @(posedge clk) z <= !z;\nendmodule\n"
TEST = ("module core_tb;\n  reg clk = 0, a = 0; wire y;\n  core dut(.clk(clk), .a(a), .y(y));\n"
        "  initial $finish;\nendmodule\n")
ASIC = {"flow": "librelane", "pdk": "sky130A", "scl": "sky130_fd_sc_hd",
        "clock": {"port": "clk", "periodNs": 10}, "dieArea": [0, 0, 100, 100]}


class Lab:
    """A project of a person's own: core with alu below it, and a test of core."""

    def __init__(self, folder: Path) -> None:
        made = TestClient(service.app).post("/api/v1/projects", json={
            "parentPath": str(folder), "name": "Lab", "template": "counter"}).json()
        self.root, self.path = Path(made["root"]), Path(made["descriptorPath"])
        self.descriptor = {
            "schemaVersion": 1, "name": "Lab",
            "design": {"top": "core", "sources": ["src/core.v", "src/alu.v"],
                       "testbenches": ["tb/core_tb.v"]},
            "simulation": {"engine": "verilator", "top": "core_tb", "trace": False},
            "asic": deepcopy(ASIC)}
        for name, text in {"src/core.v": CORE, "src/alu.v": ALU, "tb/core_tb.v": TEST}.items():
            self.file(name, text)
        self.save()

    def file(self, name: str, text: str) -> None:
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")

    def save(self, **design) -> None:
        self.descriptor["design"] |= design
        self.path.write_text(json.dumps(self.descriptor), encoding="utf-8")

    @property
    def project(self):
        return service.projects.open(str(self.path))

    def asked(self, kind: str = "asic_flow") -> list[str]:
        return [point["id"] for point in start_question(self.project, service.projects, kind)]

    def point(self, name: str, kind: str = "asic_flow") -> dict:
        return next(one for one in start_question(self.project, service.projects, kind)
                    if one["id"] == name)

    def run(self, kind: str, status: str = "succeeded", report: dict | None = None, **more) -> str:
        """A saved run on the files and settings of now."""
        name = f"{'asic' if kind == 'asic_flow' else 'sim' if kind == 'simulation' else 'lint'}-1"
        folder = self.root / ".wafersmith" / "runs" / name
        folder.mkdir(parents=True, exist_ok=True)
        job = Job(id=name, kind=kind, projectRoot=str(self.root.resolve()), projectName="Lab",
                  status=status, stage="complete", completedAt=datetime.now(UTC),
                  inputFingerprint=service.projects.input_fingerprint(self.project),
                  settingsDigest=settings_digest(self.descriptor, kind), **more)
        (folder / "job.json").write_text(job.model_dump_json(), encoding="utf-8")
        if report is not None:
            (folder / "simulation-report.json").write_text(json.dumps(report), encoding="utf-8")
        return name


@pytest.fixture
def lab(tmp_path: Path) -> Lab:
    return Lab(tmp_path)


KINDS = ("simulation", "rtl_lint", "timing", "asic_flow")


def test_nothing_is_asked_for_a_project_in_order(lab: Lab) -> None:
    assert [lab.asked(kind) for kind in KINDS] == [[], [], [], []]
    assert open_points(lab.project, service.projects) == []


def test_no_sample_project_is_asked() -> None:
    """The samples build and simulate; each point here would be a false one."""
    seen = 0
    for path in sorted((Path(__file__).parents[2] / "examples").glob("*/*.sbproj")):
        project = service.projects.open(str(path))
        for kind, needs in (("simulation", "simulation"), ("rtl_lint", "design"),
                            ("asic_flow", "asic")):
            if project.descriptor.get("design") and project.descriptor.get(needs):
                assert start_question(project, service.projects, kind) == [], (path.name, kind)
                assert remarks(project, service.projects, kind) == [], (path.name, kind)
                seen += 1
    assert seen > 30


# ------------------------------------------------------------------------ a module in two files


@pytest.fixture
def two_alus(lab: Lab) -> Lab:
    lab.file("src/alu_new.v", ALU.replace("y <= a", "y <= !a"))
    lab.save(sources=["src/core.v", "src/alu.v", "src/alu_new.v"])
    return lab


def test_two_different_modules_of_one_name_are_asked_before_every_run(two_alus: Lab) -> None:
    assert [two_alus.asked(kind) for kind in KINDS] == [["double"]] * 4
    point = two_alus.point("double", "simulation")
    assert point["message"] == ("The module alu stands in src/alu.v and src/alu_new.v, and the two "
                                "are different. This run takes the first one, src/alu.v.")
    assert point["choose"] == {"module": "alu", "files": ["src/alu.v", "src/alu_new.v"],
                               "used": "src/alu.v", "also": {}}
    assert two_alus.point("double")["message"].endswith("The chip build stops at this.")
    [icarus] = start_question(two_alus.project, service.projects, "simulation", tool="icarus")
    assert icarus["message"].endswith("Icarus Verilog stops at this.")


def test_the_index_takes_the_first_one_as_the_simulator_does(two_alus: Lab) -> None:
    found = hierarchy(two_alus.project, service.projects)
    assert found["definitions"]["alu"]["file"] == "src/alu.v"
    [row] = [one for one in found["problems"] if "alu" in one["message"]]
    assert row["severity"] == "warning" and row["choose"]["files"] == [
        "src/alu.v", "src/alu_new.v"]
    assert row["message"].startswith("The module alu stands in src/alu.v and src/alu_new.v")


@pytest.mark.parametrize("second", [
    ALU, f"// a copy\n{ALU}".replace("  always", "\n     always"),
    f"`ifdef NEVER\n{ALU.replace('<= a', '<= !a')}`endif\n",
    "// module alu was here\n"], ids=["same", "spaces", "ifdef", "comment"])
def test_the_same_text_or_no_module_is_no_question(lab: Lab, second: str) -> None:
    lab.file("src/alu_new.v", second)
    lab.save(sources=["src/core.v", "src/alu.v", "src/alu_new.v"])
    assert [lab.asked(kind) for kind in KINDS] == [[], [], [], []]


def test_an_include_guard_keeps_the_second_one_out(lab: Lab) -> None:
    guard = "`ifndef ALU_V\n`define ALU_V\n{}`endif\n"
    lab.file("src/alu.v", guard.format(ALU))
    lab.file("src/alu_new.v", guard.format(ALU.replace("<= a", "<= !a")))
    lab.save(sources=["src/core.v", "src/alu.v", "src/alu_new.v"])
    assert [lab.asked(kind) for kind in KINDS] == [[], [], [], []]


def test_two_tests_of_one_name_count_only_for_the_simulation_that_uses_them(lab: Lab) -> None:
    lab.file("tb/a_tb.v", TEST.replace("core_tb", "tb"))
    lab.file("tb/b_tb.v", TEST.replace("core_tb", "tb").replace("a = 0", "a = 1"))
    lab.save(testbenches=["tb/core_tb.v", "tb/a_tb.v", "tb/b_tb.v"])
    assert [lab.asked(kind) for kind in KINDS] == [[], [], [], []]   # it runs core_tb
    lab.descriptor["simulation"]["top"] = "tb"
    lab.save()
    assert [lab.asked(kind) for kind in KINDS] == [["double"], [], [], []]


PACKAGE = "package my_pkg;\n  localparam int N = {};\nendpackage\n"
BUS = "interface bus(input logic clk);\n  logic {};\nendinterface\n"
USES = {PACKAGE: "module alu(input wire clk, input wire a, output reg y);\n  import my_pkg::*;\n"
                 "  always @(posedge clk) y <= a;\nendmodule\n",
        BUS: "module alu(input wire clk, input wire a, output reg y);\n  bus b(.clk(clk));\n"
             "  always @(posedge clk) y <= a;\nendmodule\n"}
TAKE = ("Take the other file out of the list in Project settings, RTL inputs. The file itself "
        "stays in the project. If you need both, give one {} another name, there and where it is "
        "used.")


def two(lab: Lab, first: str, second: str, uses: str = ALU, **more: str) -> dict[str, list[dict]]:
    """The question before each run, for two files in front of the design. "icarus" is the
    simulation with the second simulator."""
    for name, text in {"src/a.sv": first, "src/b.sv": second, "src/alu.v": uses}.items():
        lab.file(name, text)
    for name, text in more.items():
        lab.file(f"src/{name}.vh", text)
    lab.save(sources=["src/a.sv", "src/b.sv", "src/core.v", "src/alu.v"])
    return questions(lab)


def questions(lab: Lab) -> dict[str, list[dict]]:
    return {"icarus": start_question(lab.project, service.projects, "simulation", tool="icarus"),
            **{kind: start_question(lab.project, service.projects, kind) for kind in KINDS}}


@pytest.mark.parametrize("text,said", [(PACKAGE, "package my_pkg"), (BUS, "interface bus")])
def test_a_package_or_an_interface_in_two_files_is_asked_with_both_names(
        lab: Lab, text: str, said: str) -> None:
    """Icarus says only "syntax error" and the first line of the second file."""
    asked = two(lab, text.format("x"), text.format("y"), USES[text])
    start = f"The {said} stands in src/a.sv and src/b.sv, and the two are different. "
    word, name = said.split()
    depends = start + "It is not certain which one a run takes."
    assert {kind: [one["message"] for one in points] for kind, points in asked.items()} == {
        "icarus": [start + "Icarus Verilog stops at this."], **{kind: [depends] for kind in KINDS}}
    for [point] in asked.values():
        assert point["hint"] == f"Which one is right? {TAKE.format(word)}"
        assert (point["id"], point["action"], point["choose"]) == ("double", "settings.design", {
            "module": name, "files": ["src/a.sv", "src/b.sv"], "used": "src/a.sv", "also": {}})
    # "Start all the same" is kept only where the run does not stop at it anyway.
    assert kept(lab.project, asked["icarus"][0]) is None and kept(
        lab.project, asked["simulation"][0])
    # Problems says it once, and so does a chip build that simulates first.
    [row] = open_points(lab.project, service.projects)
    assert (row["message"], row["severity"], row["file"], row["choose"]) == (
        depends, "warning", "src/b.sv", point["choose"])
    [both] = start_question(lab.project, service.projects, "asic_flow", simulate=True)
    assert both["message"] == depends
    # What the hint says is a way out.
    lab.save(sources=["src/b.sv", "src/core.v", "src/alu.v"])
    assert not any(questions(lab).values())
    assert open_points(lab.project, service.projects) == []


def test_the_same_text_twice_stops_only_icarus(lab: Lab) -> None:
    for text, uses, said in ((PACKAGE.format(3), USES[PACKAGE], "package my_pkg"),
                             (BUS.format("x"), USES[BUS], "interface bus"),
                             (LAMP, ALU, "module lamp")):   # used or not
        asked = two(lab, text, f"// a copy\n{text}", uses)
        assert [len(points) for points in asked.values()] == [1, 0, 0, 0, 0]
        [point] = asked["icarus"]
        assert (point["message"], point["hint"]) == (
            f"The {said} stands in src/a.sv and src/b.sv, with the same text. Icarus Verilog stops "
            "at this.", TAKE.format(said.split()[0]))
        assert open_points(lab.project, service.projects) == []


def test_a_module_with_two_texts_is_said_once(two_alus: Lab) -> None:
    [point] = questions(two_alus)["icarus"]
    assert point["message"].endswith("the two are different. Icarus Verilog stops at this.")
    # Icarus stops also at one that this run does not use.
    two_alus.file("src/lamp.v", LAMP)
    two_alus.file("src/lamp_new.v", LAMP.replace("!z", "z"))
    two_alus.save(sources=["src/core.v", "src/alu.v", "src/lamp.v", "src/lamp_new.v"])
    assert [len(points) for points in questions(two_alus).values()] == [1, 0, 0, 0, 0]


GUARD = "`ifndef GUARD\n`define GUARD\n{}`endif\n"


@pytest.mark.parametrize("first,second,more", [
    ('`include "p.vh"\n', '`include "p.vh"\n', {"p": PACKAGE.format(3)}),       # the same file
    (GUARD.format(PACKAGE.format(3)), GUARD.format(PACKAGE.format(4)), {}),
    (GUARD.format(ALU), GUARD.format(ALU.replace("<= a", "<= !a")), {}),
    ("`define FAST\n", f"`ifdef FAST\n{PACKAGE.format(3)}`else\n{PACKAGE.format(4)}`endif\n", {}),
    # The settings file decides which of the two has it.
    (f'`include "cfg.vh"\n`ifndef FAST\n{PACKAGE.format(3)}`endif\n',
     f"`ifdef FAST\n{PACKAGE.format(4)}`endif\n", {"cfg": "`define FAST\n"}),
    (f'`include "cfg.vh"\n`ifndef FAST\n{LAMP}`endif\n', LAMP.replace("!z", "z"),
     {"cfg": "`define FAST\n"}),
    (PACKAGE.format(3), f"`ifdef NEVER\n{PACKAGE.format(4)}`endif\n", {}),
    (PACKAGE.format(3), "// package my_pkg;\n/* package my_pkg; endpackage */\n", {}),
    (PACKAGE.format(3), 'module x;\n  initial $display("package my_pkg; endpackage");\nendmodule\n',
     {}),
    # A port and a variable of an interface, a module that is only announced, one inside another.
    (BUS.format("x"), "module x(bus b, interface c);\n  virtual interface bus v;\nendmodule\n"
     "extern module lamp(input clk);\ntypedef interface class bus_t;\n", {}),
    (f"module x;\n{LAMP}endmodule\n", f"module y;\n{LAMP.replace('!z', 'z')}endmodule\n", {}),
    # Not known from here.
    (PACKAGE.format(3), f"`undefineall\n{PACKAGE.format(4)}", {}),
    (PACKAGE.format(3), f"`include `CFG\n{PACKAGE.format(4)}", {}),
])
def test_what_is_perhaps_not_there_twice_is_no_question(
        lab: Lab, first: str, second: str, more: dict[str, str]) -> None:
    uses = "// my_pkg bus lamp\n" if "module alu" in first else USES[BUS] if "bus" in first else (
        USES[PACKAGE].replace("import", "lamp l(.clk(clk));\n  import"))
    double = [one for points in two(lab, first, second, uses, **more).values()
              for one in points if one["id"] == "double"]
    assert double == []


@pytest.mark.parametrize("label", ["", " : my_pkg", ":my_pkg  // the end", "\n  : my_pkg"])
def test_a_package_that_the_run_does_not_use_is_no_question_for_the_others(
        lab: Lab, label: str) -> None:
    """The name behind the end of the package is no use of it."""
    first, second = (PACKAGE.format(size).replace("endpackage", f"endpackage{label}")
                     for size in (3, 4))
    asked = two(lab, first, second, ALU)
    assert [len(points) for points in asked.values()] == [1, 0, 0, 0, 0]
    assert remarks(lab.project, service.projects, "simulation") == []
    assert open_points(lab.project, service.projects) == []
    asked = two(lab, first, second, USES[PACKAGE])
    assert [len(points) for points in asked.values()] == [1, 1, 1, 1, 1]


def test_a_name_behind_the_end_makes_no_other_text(lab: Lab) -> None:
    for text, uses, name in ((PACKAGE.format(3), USES[PACKAGE], "my_pkg"),
                             (BUS.format("x"), USES[BUS], "bus"), (LAMP, ALU, "lamp")):
        asked = two(lab, text, f"{text.rstrip()} : {name}\n", uses)
        assert [len(points) for points in asked.values()] == [1, 0, 0, 0, 0]
        assert "with the same text" in asked["icarus"][0]["message"]


def test_a_result_with_two_packages_says_it(lab: Lab) -> None:
    two(lab, PACKAGE.format(3), PACKAGE.format(4), USES[PACKAGE])
    assert remarks(lab.project, service.projects, "simulation") == [{"id": "double", "text": (
        "The package my_pkg stands in src/a.sv and src/b.sv, and the two are different. It is not "
        "certain which one a run takes.")}]


def test_the_offer_names_what_would_go_with_a_file(two_alus: Lab) -> None:
    two_alus.file("src/alu_new.v", ALU.replace("y <= a", "y <= !a") + LAMP)
    assert two_alus.point("double")["choose"]["also"] == {"src/alu_new.v": ["lamp"]}


def test_the_offer_names_the_packages_and_interfaces_too(lab: Lab) -> None:
    """A run without the file would lack them, too. A module has its name alone."""
    types = "package types_pkg;\n  typedef logic [3:0] n_t;\nendpackage : types_pkg\n"
    more = types + BUS.format("x") + LAMP + (
        "// package gone_pkg; endpackage\n`ifdef NEVER\npackage never_pkg;\nendpackage\n`endif\n"
        "`ifdef FAST\npackage fast_pkg;\nendpackage\n`endif\n")
    asked = two(lab, PACKAGE.format(3), PACKAGE.format(4) + more, USES[PACKAGE])
    held = ["interface bus", "lamp", "package types_pkg"]
    for [point] in asked.values():
        assert point["choose"]["also"] == {"src/b.sv": held}
    [row] = open_points(lab.project, service.projects)
    assert row["choose"] == point["choose"]
    lab.save(defines={"FAST": "1"})
    [point] = questions(lab)["simulation"]
    assert point["choose"]["also"] == {
        "src/b.sv": ["interface bus", "lamp", "package fast_pkg", "package types_pkg"]}
    # Two modules of one name: what the index says about them has the same names.
    lab.save(defines={}, sources=["src/core.v", "src/alu.v", "src/alu_new.v"])
    lab.file("src/alu_new.v", USES[PACKAGE].replace("y <= a", "y <= !a") + PACKAGE.format(3))
    [row] = [one for one in hierarchy(lab.project, service.projects)["problems"]
             if "choose" in one]
    assert row["choose"]["also"] == {"src/alu_new.v": ["package my_pkg"]}


def test_a_run_that_began_all_the_same_names_the_file_and_is_not_plainly_passed(
        two_alus: Lab) -> None:
    said = remarks(two_alus.project, service.projects, "simulation")
    assert said == [{"id": "double", "text": "The module alu stands in src/alu.v and "
                     "src/alu_new.v, and the two are different. This run used src/alu.v."}]
    job = {"id": "sim-9", "kind": "simulation", "status": "succeeded", "remarks": said}
    folder = two_alus.root / ".wafersmith" / "runs" / "sim-9"
    folder.mkdir(parents=True)
    (folder / "simulation-report.json").write_text(json.dumps(
        {"passes": 1, "failures": 0, "finish": True}), encoding="utf-8")
    plain = verdict({**job, "remarks": []}, two_alus.root)
    found = verdict(job, two_alus.root)
    assert plain is not None and found is not None
    assert found.state == ("review" if plain.state == "passed" else plain.state)
    # The reason stands first: a line in a list shows only the first sentence.
    assert found.detail == f"{said[0]['text']} {plain.detail}"


# ------------------------------------------------------------------------------- the wrong top


@pytest.fixture
def low_top(lab: Lab) -> Lab:
    lab.file("src/board.v", TOP)
    lab.file("src/lamp.v", LAMP)
    lab.save(sources=["src/core.v", "src/alu.v", "src/board.v", "src/lamp.v"])
    return lab


def test_a_top_that_another_module_holds_is_asked_before_a_build(low_top: Lab) -> None:
    assert [low_top.asked(kind) for kind in KINDS] == [[], [], [], ["top"]]
    point = low_top.point("top")
    assert point["message"] == (
        "The top of the design is core, but board (src/board.v) uses it. Only core and what is "
        "below it gets into the chip. board and lamp are not part of it.")
    assert point["useTop"] == {"at": "design.top", "names": ["board"]}
    low_top.save(top="board")
    assert low_top.asked() == []


def test_problems_say_it_and_nobody_advises_to_remove_the_real_top(low_top: Lab) -> None:
    found = hierarchy(low_top.project, service.projects)
    rows = [one for one in found["problems"] if "board" in one["message"]]
    assert [one["severity"] for one in rows] == ["warning"]
    assert rows[0]["useTop"] == {"at": "design.top", "names": ["board"]}
    assert found["above"] == ["board", "lamp"]
    assert found["unused"] == ["board", "lamp"]
    # A module that nothing uses and that does not use the top is ordinary.
    low_top.file("src/board.v", TOP.replace("core u_core", "alu u_core"))
    found = hierarchy(low_top.project, service.projects)
    assert found["above"] == [] and {one["severity"] for one in found["problems"]} == {"info"}
    assert low_top.asked() == []


def test_a_test_in_the_sources_is_no_top(lab: Lab) -> None:
    lab.save(sources=["src/core.v", "src/alu.v", "tb/core_tb.v"], testbenches=[])
    assert lab.asked() == [] and hierarchy(lab.project, service.projects)["above"] == []


def test_the_test_of_another_design_than_the_one_of_the_build(lab: Lab) -> None:
    lab.file("src/cpu.v", LAMP.replace("lamp", "cpu"))
    lab.file("tb/core_tb.v", "module core_tb;\n  reg clk = 0; wire z;\n"
             "  cpu dut(.clk(clk), .z(z));\nendmodule\n")
    lab.save(sources=["src/core.v", "src/alu.v", "src/cpu.v"])
    point = lab.point("top")
    assert point["message"] == (
        "The test core_tb tests cpu, but the top of the design is core. Only core and what is "
        "below it gets into the chip. cpu is not part of it.")
    assert point["useTop"] == {"at": "design.top", "names": ["cpu"]}
    assert [one["useTop"] for one in hierarchy(lab.project, service.projects)["problems"]
            if one["severity"] == "warning"] == [point["useTop"]]
    # A test of a part below the top is ordinary.
    lab.file("tb/core_tb.v", "module core_tb;\n  reg clk = 0, a = 0; wire y;\n"
             "  alu dut(.clk(clk), .a(a), .y(y));\nendmodule\n")
    assert lab.asked() == []


def test_a_run_names_what_is_not_part_of_it(low_top: Lab) -> None:
    for kind in ("rtl_lint", "simulation", "asic_flow"):
        assert remarks(low_top.project, service.projects, kind) == [
            {"id": "top", "text": "board and lamp are not part of this."}], kind
    # The test uses the real top: then the simulation has all of it.
    low_top.file("tb/core_tb.v", TEST.replace("core dut", "board dut"))
    assert remarks(low_top.project, service.projects, "simulation") == []
    job = {"id": "lint-9", "kind": "rtl_lint", "status": "succeeded",
           "remarks": [{"id": "top", "text": "board and lamp are not part of this."}]}
    folder = low_top.root / ".wafersmith" / "runs" / "lint-9"
    folder.mkdir(parents=True)
    (folder / "rtl-lint.json").write_text('{"warnings": 0, "findings": []}', encoding="utf-8")
    plain, found = verdict({**job, "remarks": []}, low_top.root), verdict(job, low_top.root)
    assert found.state == plain.state and found.detail.endswith("are not part of this.")


# -------------------------------------------------------------------------- the newest results


def test_a_failed_test_comes_first(low_top: Lab) -> None:
    low_top.run("simulation", "failed", error="y is 0 and not 1")
    assert low_top.asked() == ["test", "top"]
    point = low_top.point("test")
    assert point["message"].startswith("The newest simulation failed: y is 0 and not 1")
    assert point["job"] == "sim-1"
    assert low_top.asked("timing") == low_top.asked("simulation") == []
    # Another state of the files: nobody knows what the test says now.
    low_top.file("src/alu.v", ALU.replace("<= a", "<= !a"))
    assert low_top.asked() == ["top"]


@pytest.mark.parametrize("status", ["succeeded", "cancelled"])
def test_a_test_that_did_not_fail_asks_nothing(lab: Lab, status: str) -> None:
    lab.run("simulation", status, report={"passes": 1, "failures": 0, "finish": True})
    assert lab.asked() == []


def test_errors_of_the_lint_are_asked(lab: Lab) -> None:
    lab.run("rtl_lint", "failed", error="src/alu.v: syntax error")
    assert lab.asked() == ["lint"]


def test_what_the_timing_check_left_without_a_time(lab: Lab, monkeypatch) -> None:
    row = {"id": "asic-7", "state": "review", "untimed": "18 inputs have no arrival time. A build "
           "will not pass."}
    monkeypatch.setattr("nanomuckd.timing_check.result", lambda *_: dict(row))
    lab.run("asic_flow", runOptions={"toStep": "OpenROAD.STAPrePNR"})
    point = lab.point("timing")
    assert point["message"] == ("Timing before layout: 18 inputs have no arrival time. A build "
                                "will not pass.")
    row["state"] = "stale"
    assert lab.asked() == []


# ------------------------------------------------------------------- size, processes and clock


def test_gates_that_do_not_fit_are_asked_with_a_size(lab: Lab) -> None:
    lab.descriptor["asic"]["dieArea"] = [0, 0, 55, 55]
    lab.save()
    name = lab.run("asic_flow", "failed", error="too full")
    steps = lab.root / ".wafersmith" / "runs" / name / "design" / "runs" / name
    (steps / "06-yosys-synthesis").mkdir(parents=True)
    (steps / "06-yosys-synthesis" / "state_out.json").write_text(json.dumps(
        {"metrics": {"design__instance__area": 1129.0}}), encoding="utf-8")
    resolved = {"DESIGN_NAME": "core", "PDK": "sky130A", "STD_CELL_LIBRARY": "sky130_fd_sc_hd"}
    (steps / "resolved.json").write_text(json.dumps(resolved), encoding="utf-8")
    point = lab.point("size")
    assert "need about 1,130 µm²" in point["message"] and point["useSize"] == [100, 100]
    lab.descriptor["asic"]["dieArea"] = [0, 0, 90, 90]
    lab.save()
    assert lab.asked() == []
    # The gates of another text, another top or another library say nothing about this chip.
    lab.descriptor["asic"]["dieArea"] = [0, 0, 55, 55]
    lab.save()
    (steps / "resolved.json").write_text(json.dumps(resolved | {"DESIGN_NAME": "alu"}),
                                         encoding="utf-8")
    assert lab.asked() == []
    (steps / "resolved.json").write_text(json.dumps(resolved), encoding="utf-8")
    lab.file("src/alu.v", ALU.replace("<= a", "<= !a"))
    assert lab.asked() == []


def analog(pdk: str) -> dict:
    return {"engine": "ngspice", "pdk": pdk, "netlist": "analog/a.cir",
            "analysis": {"type": "transient", "step": "1u", "stop": "1m", "signals": ["v(out)"]}}


def test_two_processes_in_one_project(lab: Lab) -> None:
    lab.file("analog/a.cir", "* rc\n.end\n")
    lab.descriptor["analog"] = analog("ihp-sg13cmos5l")
    lab.save()
    [point] = open_points(lab.project, service.projects)
    assert point["message"] == ("The analog circuit uses IHP SG13CMOS5L, the chip build SkyWater "
                                "SKY130. One chip has one process.")
    assert point["severity"] == "warning" and point["processes"] == {
        "analog": "ihp-sg13cmos5l", "chip": "sky130A"}
    assert lab.asked() == ["processes"]
    lab.descriptor["analog"] = analog("sky130A")
    lab.save()
    assert lab.asked() == [] and open_points(lab.project, service.projects) == []


SDC = "create_clock -name clk -period 10 [get_ports clk]\n{}"
DRIVER = "set_driving_cell -lib_cell {} -pin Y [all_inputs]\n"


@pytest.mark.parametrize(("pdk", "scl", "gate", "said"), [
    ("ihp-sg13cmos5l", "sg13cmos5l_stdcell", "sky130_fd_sc_hd__inv_2",
     "a gate of SkyWater SKY130, and the chip uses IHP SG13CMOS5L."),
    ("sky130A", "sky130_fd_sc_hd", "sg13cmos5l_buf_4",
     "a gate of IHP SG13CMOS5L, and the chip uses SkyWater SKY130."),
    ("ihp-sg13cmos5l", "sg13cmos5l_stdcell", "sg13g2_buf_4",
     "a gate of IHP SG13G2, and the chip uses IHP SG13CMOS5L."),
    ("gf180mcuD", "gf180mcu_fd_sc_mcu7t5v0", "{sky130_fd_sc_hd__inv_2}",
     "a gate of SkyWater SKY130, and the chip uses GlobalFoundries GF180MCU (variant D)."),
    ("gf180mcuD", "gf180mcu_fd_sc_mcu7t5v0", "gf180mcu_fd_sc_mcu9t5v0__inv_1",
     "a gate of gf180mcu_fd_sc_mcu9t5v0, and the chip uses gf180mcu_fd_sc_mcu7t5v0.")])
def test_a_timing_file_with_a_gate_of_another_process_is_asked(
        lab: Lab, pdk, scl, gate, said) -> None:
    lab.file("constraints/core.sdc",
             SDC.format("# sky130_fd_sc_hvl__inv_1\n") + DRIVER.format(gate))
    lab.descriptor["asic"] |= {"pdk": pdk, "scl": scl, "sdc": "constraints/core.sdc"}
    lab.save()
    # Both the check before the layout and the build read the file, and both stop at it.
    assert [lab.asked(kind) for kind in KINDS] == [[], [], ["timing"], ["timing"]]
    point = lab.point("timing", "timing")
    assert point["message"] == ("constraints/core.sdc does not fit this chip: it names "
                                f"{gate.strip('{}')}, {said}")
    assert point["newTiming"] and (point["file"], point["line"]) == ("constraints/core.sdc", 3)
    [row] = open_points(lab.project, service.projects)
    assert row["severity"] == "error"


@pytest.mark.parametrize("line", [
    DRIVER.format("sky130_fd_sc_hd__inv_2"), DRIVER.format("my_gate"), "# " + DRIVER.format(
        "sg13g2_buf_4"), DRIVER.format("$::env(SYNTH_DRIVING_CELL)"),
    f"if {{$ihp}} {{ {DRIVER.format('sg13g2_buf_4').strip()} }}\n",
    "set_dont_use [get_lib_cells -quiet */sg13g2_buf_16]\n"])
def test_a_gate_that_can_be_right_is_no_question(lab: Lab, line: str) -> None:
    lab.file("constraints/core.sdc", SDC.format(line))
    lab.descriptor["asic"]["sdc"] = "constraints/core.sdc"
    lab.save()
    assert [lab.asked(kind) for kind in KINDS] == [[], [], [], []]


def test_a_chip_with_pads_gets_no_button_for_its_timing_file(lab: Lab) -> None:
    """The command writes a file for the ports of the design, not for the pins of the chip."""
    from nanomuckd.port_timing import wrong_gate

    lab.file("constraints/chip.sdc", "create_clock -name clk -period 10 [get_ports clk_pad]\n"
             + DRIVER.format("sg13g2_buf_4"))
    project = lab.project
    project.descriptor["asic"]["sdc"] = "constraints/chip.sdc"
    project.descriptor["chip"] = {"pins": [{"name": "clk"}]}
    point = wrong_gate(project)
    assert "newTiming" not in point and point["line"] == 2
    assert point["hint"] == ("Write a gate of this process into the line, for example "
                             "sky130_fd_sc_hd__inv_2 with the pin Y.")


@pytest.mark.parametrize("port", ["clktiming before", "clock", "clk before"])
def test_a_clock_that_is_no_pin_is_said_also_with_a_space_or_a_timing_file(
        lab: Lab, port: str) -> None:
    lab.descriptor["asic"]["clock"]["port"] = port
    lab.save()
    said = wrong_clock(lab.project, service.projects)
    assert bool(said) == (port != "clk before")   # the first word is the clock that counts
    [point] = [one for one in open_points(lab.project, service.projects) if one.get("clockPort")]
    assert point["clockPort"] == {"port": port, "inputs": ["clk"], "used": True}   # a is no clock
    assert point["severity"] == ("error" if said else "warning")
    # A timing file that sets the right clock: the build works, and the name is still wrong.
    lab.file("constraints/core.sdc", "create_clock -name clk -period 10 [get_ports clk]\n")
    lab.descriptor["asic"]["sdc"] = "constraints/core.sdc"
    lab.save()
    assert wrong_clock(lab.project, service.projects) is None and lab.asked() == []
    [point] = open_points(lab.project, service.projects)
    assert point["severity"] == "warning" and "core has no pin" in point["message"]


@pytest.mark.parametrize("body, offered", [
    ("  always @(posedge ck or negedge rst_n) if (!rst_n) y <= 0; else y <= a;\n", ["ck"]),
    ("  always @(posedge rst_n or posedge ck) y <= rst_n ? 1'b0 : a;\n", ["ck"]),
    ("  always @(posedge rst_n or posedge ck) begin y <= a; if (rst_n) y <= 0; end\n", ["ck"]),
    # What clocks the register is not known in these. The likely one comes first.
    ("  wire c; other u(.x(c), .a(ck));\n  always @(posedge c) y <= a;\n", ["ck", "a"]),
    ("  wire g = ck & a;\n  always @(posedge g) y <= a;\n", ["ck", "a"]),
    ("  `define FF(q, d) always @(posedge ck) q <= d;\n  `FF(y, a)\n", ["ck", "a"]),
])
def test_a_reset_is_never_offered_as_the_clock(lab: Lab, body: str, offered: list[str]) -> None:
    """The button said "Use rst_n", and for a clock behind a gate there was no button at all."""
    lab.file("src/core.v", "module core(input wire rst_n, input wire a, input wire ck, "
                           f"output reg y);\n{body}endmodule\n")
    lab.save(sources=["src/core.v"])
    [point] = [one for one in open_points(lab.project, service.projects) if one.get("clockPort")]
    assert point["clockPort"] == {"port": "clk", "inputs": offered, "used": True}


def test_the_inputs_that_clock_registers_come_before_a_likely_name(lab: Lab) -> None:
    """One clock is seen in the source. Another one can go through a gate, so its name stays."""
    lab.file("src/core.v", "module core(input wire a, input wire clk_en, input wire clk_i, input "
             "wire osc, input wire clk_rst_n, input wire rst_clk, output reg y, output reg z);\n"
             "  wire g = clk_i & a & rst_clk;\n  always @(posedge osc) y <= a & clk_en;\n"
             "  always @(posedge g) z <= y & clk_rst_n;\nendmodule\n")
    lab.save(sources=["src/core.v"])
    [point] = [one for one in open_points(lab.project, service.projects) if one.get("clockPort")]
    assert point["clockPort"]["inputs"] == ["osc", "clk_i", "rst_clk"]


def test_a_timing_file_that_takes_the_wrong_name_from_the_settings_is_asked(lab: Lab) -> None:
    lab.descriptor["asic"]["clock"]["port"] = "clock"
    lab.descriptor["asic"]["sdc"] = "constraints/core.sdc"
    lab.file("constraints/core.sdc",
             "create_clock -name c -period 10 [get_ports $::env(CLOCK_PORT)]\n")
    lab.save()
    assert lab.asked() == ["clock"]


def test_two_clocks_with_a_space_between_are_two_pins(lab: Lab) -> None:
    lab.descriptor["asic"]["clock"]["port"] = "clk a"
    lab.save()
    assert wrong_clock(lab.project, service.projects) is None
    assert open_points(lab.project, service.projects) == [] and lab.asked() == []


# -------------------------------------------------------------------------------- the service


@pytest.fixture
def ready(monkeypatch):
    """The tools are there, and a run that starts does nothing."""
    async def probe(*_words):
        return SimpleNamespace(available=True, name="tool", version="1", detail="",
                               toolAvailable=True)

    async def nothing(*_words):
        return None

    for manager in (service.jobs, service.lint_jobs, service.flow_jobs):
        monkeypatch.setattr(manager.adapter, "probe", probe)
        monkeypatch.setattr(manager, "_run", nothing)
    monkeypatch.setattr(service.flow_jobs, "environment", None)
    monkeypatch.setattr(service.librelane_catalogue, "get", nothing)
    yield
    for manager in (service.jobs, service.lint_jobs, service.flow_jobs):
        manager._jobs.clear()  # noqa: SLF001
        manager._tasks.clear()  # noqa: SLF001
    service.ANSWERED.clear()


@pytest.mark.parametrize(("route", "more"), [
    ("simulations", {}), ("engineering/rtl-lint", {}), ("flows/asic", {}),
    ("flows/asic", {"toStep": "OpenROAD.STAPrePNR"})])
def test_the_start_asks_once_and_goes_on_with_anyway(two_alus: Lab, ready, route, more) -> None:
    client = TestClient(service.app)
    body = {"descriptorPath": str(two_alus.path), **more}
    asked = client.post(f"/api/v1/{route}", json=body)
    assert asked.status_code == 409, asked.text
    said = asked.json()["detail"]
    assert said["code"] == "ask_before_start" and [one["id"] for one in said["points"]] == [
        "double"]
    assert said["message"] == said["points"][0]["message"]
    started = client.post(f"/api/v1/{route}", json={**body, "anyway": True})
    assert started.status_code == 202, started.text
    # Yosys stops at it, so only a run with Verilator has something to say about its result.
    assert [one["id"] for one in started.json().get("remarks", [])] == (
        [] if route == "flows/asic" else ["double"])


def test_a_top_that_the_person_keeps_is_not_asked_again(low_top: Lab, ready) -> None:
    client, body = TestClient(service.app), {"descriptorPath": str(low_top.path), "again": True}
    assert client.post("/api/v1/flows/asic", json=body).status_code == 409
    assert client.post("/api/v1/flows/asic", json={**body, "anyway": True}).status_code == 202
    assert client.post("/api/v1/flows/asic", json=body).status_code == 202
    # Another point is still asked, and so is another top.
    low_top.run("simulation", "failed", error="y is 0 and not 1")
    asked = client.post("/api/v1/flows/asic", json=body).json()["detail"]
    assert [one["id"] for one in asked["points"]] == ["test"]


def test_a_choice_of_two_files_is_kept_until_one_of_them_changes(two_alus: Lab, ready) -> None:
    client, body = TestClient(service.app), {"descriptorPath": str(two_alus.path)}
    assert client.post("/api/v1/simulations", json=body).status_code == 409
    assert client.post("/api/v1/simulations", json={**body, "anyway": True}).status_code == 202
    again = client.post("/api/v1/simulations", json=body)
    assert again.status_code == 202, again.text
    assert [one["id"] for one in again.json()["remarks"]] == ["double"]   # the result says it
    # The chip build stops at it, so there it is asked each time: the question has the way out.
    build = {**body, "again": True}
    assert client.post("/api/v1/flows/asic", json=build).status_code == 409
    assert client.post("/api/v1/flows/asic", json={**build, "anyway": True}).status_code == 202
    assert client.post("/api/v1/flows/asic", json=build).status_code == 409
    two_alus.file("src/alu_new.v", ALU.replace("y <= a", "y <= a ^ y"))
    assert client.post("/api/v1/simulations", json=body).status_code == 409


def test_a_tight_size_is_not_asked_again_while_the_gates_are_the_same(
        lab: Lab, ready, monkeypatch) -> None:
    from nanomuckd import start_checks

    said = {"id": "size", "message": "The gates need 90 % of the chip.", "useSize": [40, 40]}
    monkeypatch.setattr(start_checks, "_gates_point", lambda *_words: dict(said))
    client, body = TestClient(service.app), {"descriptorPath": str(lab.path), "again": True}
    assert client.post("/api/v1/flows/asic", json=body).status_code == 409
    assert client.post("/api/v1/flows/asic", json={**body, "anyway": True}).status_code == 202
    assert client.post("/api/v1/flows/asic", json=body).status_code == 202
    said["message"] = "The gates need 95 % of the chip."
    assert client.post("/api/v1/flows/asic", json=body).status_code == 409


def test_other_work_is_never_asked(low_top: Lab, ready) -> None:
    answer = TestClient(service.app).post("/api/v1/flows/asic", json={
        "descriptorPath": str(low_top.path), "toStep": "Yosys.Synthesis"})
    assert answer.status_code == 202, answer.text


def test_a_size_without_room_cannot_go_on(lab: Lab, ready) -> None:
    lab.descriptor["asic"]["dieArea"] = [0, 0, 10, 10]
    lab.save()
    answer = TestClient(service.app).post("/api/v1/flows/asic", json={
        "descriptorPath": str(lab.path), "anyway": True})
    assert answer.status_code == 400 and "The chip is too small" in answer.json()["detail"]


def said_in_problems(lab: Lab, answer) -> str:
    """The id-like name of the setting that a refusal is about. The window shows its dialog with
    the way out only for the very words of a line of Problems (app/src/ide/startQuestion.ts)."""
    assert answer.status_code == 400, answer.text
    [row] = [one for one in open_points(lab.project, service.projects)
             if f"{one['message']} {one['hint']}" == answer.json()["detail"]]
    assert row["action"].startswith("settings.")
    return "clock" if row.get("clockPort") else "size"


@pytest.mark.parametrize("more", [{}, {"toStep": "OpenROAD.STAPrePNR"}])
def test_a_clock_that_is_no_pin_is_said_before_any_question(two_alus: Lab, ready, more) -> None:
    """A question with "Start all the same" first would end in a refusal without a way out."""
    two_alus.descriptor["asic"]["clock"]["port"] = "clock"
    two_alus.save()
    answer = TestClient(service.app).post("/api/v1/flows/asic", json={
        "descriptorPath": str(two_alus.path), **more})
    assert said_in_problems(two_alus, answer) == "clock"


# ----------------------------------------------------------- Simulate, then build: two runs in one


@pytest.fixture
def both(ready, monkeypatch):
    """The service starts a run of both kinds, and the run itself does nothing."""
    async def begun(project, manifest, _simulate):
        service.pipelines._release(project.root, manifest["id"])  # noqa: SLF001

    monkeypatch.setattr(service.pipelines, "_run", begun)
    monkeypatch.setattr(service.pipelines, "environment", None)

    def press(lab: Lab, **more):
        with TestClient(service.app) as client:
            return client.post("/api/v1/pipelines", json={"descriptorPath": str(lab.path), **more})
    return press


def ids(answer) -> list[str]:
    assert answer.status_code == 409, answer.text
    said = answer.json()["detail"]
    assert said["code"] == "ask_before_start"
    assert said["message"] == " ".join(one["message"] for one in said["points"])
    return [one["id"] for one in said["points"]]


def test_simulate_then_build_asks_once_and_goes_on_with_anyway(two_alus: Lab, both) -> None:
    asked = both(two_alus)
    # The simulation and the build find the same two files: that is one thing to correct.
    assert ids(asked) == ["double"]
    assert asked.json()["detail"]["points"][0]["message"].endswith("The chip build stops at this.")
    assert not (two_alus.root / ".wafersmith" / "pipelines").exists()
    started = both(two_alus, anyway=True)
    assert started.status_code == 202 and started.json()["options"]["simulate"], started.text


def test_what_makes_the_build_impossible_is_said_before_the_simulation(
        two_alus: Lab, both) -> None:
    two_alus.descriptor["asic"]["dieArea"] = [0, 0, 10, 10]
    two_alus.save()
    for more in ({}, {"anyway": True}, {"toStep": "OpenROAD.Floorplan"}):
        assert said_in_problems(two_alus, both(two_alus, **more)) == "size"
    assert not (two_alus.root / ".wafersmith" / "pipelines").exists()
    # The timing check ends before the size counts, and it needs the clock.
    timing = {"toStep": "OpenROAD.STAPrePNR", "anyway": True}
    assert both(two_alus, **timing).status_code == 202
    two_alus.descriptor["asic"]["clock"]["port"] = "clock"
    two_alus.save()
    assert said_in_problems(two_alus, both(two_alus, **timing)) == "clock"


def test_the_points_of_the_simulation_and_of_the_build_are_one_list(low_top: Lab, both) -> None:
    """A second model of a part in the test folder: only the simulation reads it."""
    model = "module model(input wire a);\n  wire b = a;\nendmodule\n"
    low_top.file("tb/model.v", model)
    low_top.file("tb/model_new.v", model.replace("= a", "= !a"))
    low_top.file("tb/core_tb.v", TEST.replace("  initial", "  model m(.a(a));\n  initial"))
    low_top.save(testbenches=["tb/core_tb.v", "tb/model.v", "tb/model_new.v"])
    low_top.run("simulation", "failed", error="y is 0 and not 1")
    asked = both(low_top)
    assert ids(asked) == ["test", "double", "top"]
    double = asked.json()["detail"]["points"][1]
    assert double["choose"]["module"] == "model"
    assert double["message"].endswith("This run takes the first one, tb/model.v.")
    # Without the simulation only the build asks.
    assert ids(both(low_top, simulate=False)) == ["test", "top"]


def test_a_run_up_to_a_step_asks_only_for_what_runs(low_top: Lab, both) -> None:
    assert both(low_top, toStep="OpenROAD.Floorplan").status_code == 202


def test_a_run_up_to_a_step_still_asks_for_its_simulation(two_alus: Lab, both) -> None:
    step = {"toStep": "OpenROAD.Floorplan"}
    asked = both(two_alus, **step)
    assert ids(asked) == ["double"]
    assert "This run takes the first one" in asked.json()["detail"]["message"]
    assert both(two_alus, simulate=False, **step).status_code == 202
    # The timing check is asked for in the same way as when it starts alone.
    assert ids(both(two_alus, simulate=False, toStep="OpenROAD.STAPrePNR")) == ["double"]


def test_a_top_kept_before_a_build_is_kept_for_both(low_top: Lab, both) -> None:
    assert ids(both(low_top)) == ["top"]
    assert both(low_top, anyway=True).status_code == 202
    assert both(low_top).status_code == 202


def test_what_cannot_run_is_refused_before_anything_is_asked(two_alus: Lab, both) -> None:
    root = two_alus.project.root
    service.pipelines._reserved[root] = "pl-1"  # noqa: SLF001
    try:
        busy = both(two_alus)
    finally:
        del service.pipelines._reserved[root]  # noqa: SLF001
    assert (busy.status_code, busy.json()["detail"]) == (
        409, "A pipeline run is already active in this project")
    del two_alus.descriptor["asic"]
    two_alus.save()
    refused = both(two_alus)
    assert refused.status_code == 400 and "needs RTL inputs and an ASIC build" in refused.text
