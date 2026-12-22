import hashlib
import json
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient
from nanomuckd.app import app
from nanomuckd.interop import export_handoff, import_rtl, portability
from nanomuckd.models import RtlImportRequest
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.projects.project_file import project_files


def imported(tmp_path, **changes):
    (tmp_path / "core.sv").write_text("module core(input clk); endmodule\n")
    (tmp_path / "bench.sv").write_text("module bench; endmodule\n")
    config = dict(
        root=str(tmp_path),
        name="Demo",
        top="core",
        sources=["core.sv"],
        testbenches=["bench.sv"],
        testbenchTop="bench",
        clockPort="clk",
        clockPeriodNs=10,
    )
    config.update(changes)
    service = ProjectService()
    return import_rtl(RtlImportRequest(**config), service), service


def test_import_preserves_sources_and_refuses_overwrite(tmp_path):
    project, service = imported(tmp_path)
    assert project.descriptor["simulation"]["top"] == "bench"
    assert project.descriptor["design"]["sources"] == ["core.sv"]
    assert (tmp_path / "core.sv").read_text() == "module core(input clk); endmodule\n"
    with pytest.raises(ProjectError, match="Open it instead"):
        import_rtl(
            RtlImportRequest(root=str(tmp_path), name="Demo", top="core", sources=["core.sv"]),
            service,
        )


@pytest.mark.parametrize(
    "changes",
    [
        {"sources": ["../outside.sv"]},
        {"sources": ["missing.sv"]},
        {"sources": ["core.sv", "core.sv"]},
        {"includeDirs": ["missing"]},
        {"testbenchTop": None},
        {"testbenches": ["core.sv"]},
        {"clockPeriodNs": None},
        {"defines": {"INJECT": "1;exec"}},
    ],
)
def test_import_rejects_invalid_inputs_without_descriptor(tmp_path, changes):
    with pytest.raises((ProjectError, OSError)):
        imported(tmp_path, **changes)
    assert project_files(tmp_path) == []


def test_a_project_made_in_the_same_moment_is_named(tmp_path, monkeypatch):
    path = type(tmp_path)
    real = path.open

    def somebody_was_faster(self, mode="r", *rest, **more):
        if mode == "x":
            raise FileExistsError(17, "File exists", str(self))
        return real(self, mode, *rest, **more)

    monkeypatch.setattr(path, "open", somebody_was_faster)
    with pytest.raises(ProjectError, match="holds a project with this name already"):
        imported(tmp_path)


@pytest.mark.parametrize("changes, words", [
    ({"top": "cor"}, "There is no module cor in core.sv. Found: core."),
    ({"testbenchTop": "tb"}, "There is no module tb in core.sv and bench.sv. Found: bench, core."),
])
def test_a_top_module_that_does_not_exist_is_refused_with_the_names_found(
        tmp_path, changes, words):
    with pytest.raises(ProjectError) as refused:
        imported(tmp_path, **changes)
    assert str(refused.value) == words
    assert project_files(tmp_path) == []


@pytest.mark.parametrize("text", [
    '`include "all_modules.vh"\nmodule other; endmodule\n',   # may stand in the other file
    "`define TOP(x) x``_core\nmodule `TOP(my); endmodule\n",   # a macro makes the name
    "`ifdef FPGA\nmodule blinky; endmodule\n`else\nmodule other; endmodule\n`endif\n",
    "// only a package\npackage p; endpackage\n",
    "module // the top of the chip\n  blinky (input clk); endmodule\n",
    "module other; endmodule\nmodule /* top */ blinky (input clk); endmodule\n",
    "`define MOD(n) \\\n  module n\n`MOD(blinky); endmodule\nmodule other; endmodule\n",
])
def test_a_top_module_that_may_be_there_is_not_refused(tmp_path, text):
    (tmp_path / "blinky.sv").write_text(text)
    project, service = imported(tmp_path, top="blinky", sources=["blinky.sv"])
    assert project.descriptor["design"]["top"] == "blinky"


def test_the_review_names_a_top_module_that_was_not_found(tmp_path):
    (tmp_path / "inc").mkdir()
    (tmp_path / "inc/all.vh").write_text("`define WIDTH 8\n")
    (tmp_path / "blinky.sv").write_text('`include "all.vh"\nmodule other; endmodule\n')
    project, service = imported(tmp_path, top="blinky", sources=["blinky.sv"], includeDirs=["inc"])
    found = [one for one in portability(project, service)["findings"] if one["code"] == "top"]
    assert [one["detail"] for one in found] == [
        "The top module blinky was not found in the chosen files."]
    (tmp_path / "bench.sv").write_text('`include "gone.vh"\nmodule bench; endmodule\n')
    project.descriptor["design"]["testbenches"] = ["bench.sv"]   # says nothing about the design
    assert "top" in [one["code"] for one in portability(project, service)["findings"]]
    project, service = imported(tmp_path, name="Right")
    assert not [one for one in portability(project, service)["findings"] if one["code"] == "top"]


@pytest.mark.parametrize("text", [
    "module // the top of the chip\n  blinky (input clk); endmodule\n",
    "module /* top */ blinky (input clk); endmodule\n",
    "module \\blinky (input clk); endmodule\n",
    "`define MOD(n) module n\n`MOD(blinky); endmodule\n",
    "`define TOP blinky\nmodule `TOP; endmodule\n",
    '`include "not_there.v"\nmodule other; endmodule\n',
    pytest.param(f"module blinky; endmodule\n// {'x' * (4 * 1024 * 1024)}\n", id="too large"),
])
def test_the_review_does_not_miss_a_top_module_that_may_be_there(tmp_path, text):
    (tmp_path / "blinky.sv").write_text(text)
    project, service = imported(tmp_path, top="blinky", sources=["core.sv", "blinky.sv"])
    assert not [one for one in portability(project, service)["findings"] if one["code"] == "top"]


def test_the_review_finds_a_top_module_with_a_dollar_sign(tmp_path):
    project, service = imported(tmp_path)
    for text, top, missing in (("module chip$(input a); endmodule\n", "chip$", False),
                               ("module chip$2; endmodule\n", "chip", True)):
        (tmp_path / "core.sv").write_text(text)
        project.descriptor["design"]["top"] = top
        codes = [one["code"] for one in portability(project, service)["findings"]]
        assert ("top" in codes) is missing


def test_vhdl_not_silently_imported(tmp_path):
    (tmp_path / "core.vhd").write_text("entity core is end;")
    with pytest.raises(ProjectError, match="VHDL"):
        imported(tmp_path, sources=["core.vhd"])


def test_windows_import_paths_are_portable(tmp_path):
    (tmp_path / "rtl").mkdir()
    (tmp_path / "rtl/core.sv").write_text("module core; endmodule\n")
    (tmp_path / "rtl/width.svh").write_text("`define WIDTH 8\n")
    project, service = imported(tmp_path, sources=[r"rtl\core.sv"], includeDirs=["rtl"])
    assert project.descriptor["design"]["sources"] == ["rtl/core.sv"]
    result = export_handoff(project, service)
    with ZipFile(tmp_path / result["path"]) as archive:
        assert "rtl/core.sv" in archive.namelist()
        assert "rtl/width.svh" in archive.namelist()
        assert not any("\\" in name for name in archive.namelist())


def test_review_reports_vendor_and_memory_dependencies(tmp_path):
    project, service = imported(tmp_path)
    (tmp_path / "core.sv").write_text(
        'module core;\nDSP48E1 dsp();\ninitial $readmemh("weights.hex", weights);\nendmodule\n'
    )
    review = portability(project, service)
    assert review["status"] == "needs-review"
    assert review["readyForTapeout"] is False
    assert {f["code"] for f in review["findings"]} >= {"vendor-ip", "memory-file"}
    assert next(f for f in review["findings"] if f["code"] == "vendor-ip")["line"] == 2


def test_start_values_are_named_with_their_line(tmp_path):
    project, service = imported(tmp_path)
    (tmp_path / "core.sv").write_text(
        "module core(input clk, output reg led = 0);\n"
        "  // reg old = 1;\n  reg [7:0] step = 0, now = 8'h1F;\n  logic plain;\n"
        "  localparam logic WIDE = 1;\n  wire w = 1;\n"
        "  initial begin\n    plain = 1'b1;\n    for (i = 0; i < 4; i = i + 1) mem[i] = 0;\n"
        "  end\nendmodule\n")
    [found] = [f for f in portability(project, service)["findings"] if f["code"] == "start-value"]
    assert (found["severity"], found["path"], found["line"]) == ("warning", "core.sv", 1)
    assert found["detail"] == ("The start values of led, step, now and 2 more work only in an "
                               "FPGA. In a chip a reset must set them.")


def test_a_design_without_start_values_has_no_such_finding(tmp_path):
    project, service = imported(tmp_path)
    (tmp_path / "core.sv").write_text(
        "module core(input clk, input rst, output reg led);\n"
        "  always @(posedge clk) if (rst) led <= 0; else led <= ~led;\n"
        "`ifndef SYNTHESIS\n  initial $display(\"on\");\n  initial led = 1;\n`endif\n"
        "endmodule\n")
    assert not any(f["code"] == "start-value" for f in portability(project, service)["findings"])


def test_declared_memory_and_headers_in_archive(tmp_path):
    (tmp_path / "weights.hex").write_text("01\n02\n")
    (tmp_path / "width.svh").write_text("`define WIDTH 8\n")
    project, service = imported(tmp_path, dependencies=["weights.hex"])
    (tmp_path / "core.sv").write_text(
        '`include "width.svh"\nmodule core;\ninitial $readmemh("weights.hex", w);\nendmodule\n'
    )
    (tmp_path / "secret.txt").write_text("do not export")
    for board in ("constraints/board.xdc", "quartus/top.QSF", "build/board.xdc", ".old/board.xdc"):
        (tmp_path / board).parent.mkdir(exist_ok=True)
        (tmp_path / board).write_text("set_property PACKAGE_PIN W5 [get_ports clk]\n")
    review = portability(project, service)
    assert not any(f["code"] == "memory-file" for f in review["findings"])
    result = export_handoff(project, service)
    with ZipFile(tmp_path / result["path"]) as archive:
        assert {"core.sv", "bench.sv", "weights.hex", "width.svh", "Demo.nanomuck"} <= set(
            archive.namelist()
        )
        assert "secret.txt" not in archive.namelist()
        manifest = json.loads(archive.read("nanomuck-handoff-manifest.json"))
        assert not any("wafersmith" in name for name in archive.namelist())
        assert manifest["readyForTapeout"] is False
        # The files of the board are named, here and in the archive, and none is in it.
        assert result["leftOut"] == manifest["leftOut"] == [
            "build/board.xdc", "constraints/board.xdc", "quartus/top.QSF"]
        assert result["included"] == sorted(manifest["sha256"]) and result["files"] == 5
        assert not any(name.lower().endswith((".xdc", ".qsf")) for name in archive.namelist())
        for name, digest in manifest["sha256"].items():
            assert hashlib.sha256(archive.read(name)).hexdigest() == digest


@pytest.mark.parametrize("name", ["wafersmith-handoff-manifest.json",
                                  "nanomuck-handoff-manifest.json"])
def test_the_names_of_the_list_stay_reserved(tmp_path, name):
    (tmp_path / name).write_text("{}")
    project, service = imported(tmp_path, dependencies=[name])
    with pytest.raises(ProjectError, match="reserved"):
        export_handoff(project, service)


def test_a_board_file_that_the_project_lists_is_in_the_archive(tmp_path):
    (tmp_path / "board.xdc").write_text("# pins\n")
    project, service = imported(tmp_path, dependencies=["board.xdc"])
    result = export_handoff(project, service)
    assert result["leftOut"] == [] and "board.xdc" in result["included"]


def data_findings(tmp_path, name, source="rtl/core.sv", **changes):
    """What the review says about ``$readmemh`` with this name: the words and the file to list."""
    for file in ("rtl/level.mem", "data/table.hex", "a/same.mem", "b/same.mem"):
        (tmp_path / file).parent.mkdir(exist_ok=True)
        (tmp_path / file).write_text("01\n")
    (tmp_path / source).write_text(f'module core;\ninitial $readmemh("{name}", w);\nendmodule\n')
    project, service = imported(tmp_path, sources=[source], **changes)
    found = [one for one in portability(project, service)["findings"]
             if one["code"] == "memory-file"]
    assert all((one["path"], one["line"], one["severity"]) == (source, 2, "blocker")
               for one in found)
    return [(one["detail"], one.get("declare")) for one in found]


@pytest.mark.parametrize("name, listed", [
    ("level.mem", ["rtl/level.mem"]),         # copied to a run under its bare name, too
    ("rtl/level.mem", ["rtl\\level.mem"]), ("./level.mem", ["rtl/level.mem"]),
    ("a/same.mem", ["a/same.mem", "b/same.mem"]),
])
def test_a_listed_data_file_that_a_run_finds_is_no_finding(tmp_path, name, listed):
    assert data_findings(tmp_path, name, dependencies=listed) == []


@pytest.mark.parametrize("name, file", [
    ("level.mem", "rtl/level.mem"), ("rtl/level.mem", "rtl/level.mem"),
])
def test_a_data_file_that_is_not_on_the_list_is_named_and_can_be_added(tmp_path, name, file):
    assert data_findings(tmp_path, name) == [(
        f"The data file {file} is in the project folder, but not on the project's list, so a "
        "simulation does not find it. Add it to the list.", file)]


@pytest.mark.parametrize("name, listed, words, declare", [
    ("gone.mem", [], "The data file gone.mem was not found. Put it beside rtl/core.sv.", None),
    *(("same.mem", listed, "More than one file has the name same.mem: a/same.mem, b/same.mem. "
       'Write it with its folder, for example "a/same.mem".', None)
      for listed in ([], ["a/same.mem", "b/same.mem"])),
    ("../data/table.hex", ["data/table.hex"], 'Not every tool finds "../data/table.hex". '
     'Write "data/table.hex" there, the path from the project folder.', None),
    ("../data/table.hex", [], 'Not every tool finds "../data/table.hex". '
     'Write "data/table.hex" there, the path from the project folder.', "data/table.hex"),
    # Only a program that starts in the folder of a run finds this one.
    ("../../../data/table.hex", ["data/table.hex"], "Not every tool finds", None),
    # The chip build gets a file only under its path. Nothing but a simulation finds the bare name.
    ("table.hex", ["data/table.hex"], "A simulation finds table.hex, the chip build does not: it "
     "lies in data/. Move it beside rtl/core.sv.", None),
    ("table.hex", [], "The data file table.hex lies in data/, and the chip build does not look "
     "there. Move it beside rtl/core.sv, then put it on the project's list.", None),
    # The name in the source is what is wrong.
    ("C:/share/table.hex", [], 'The project has data/table.hex. Write "data/table.hex" in place of '
     "C:/share/table.hex.", "data/table.hex"),
    ("C:/old/place/level.mem", ["rtl/level.mem"], 'The project has rtl/level.mem. Write '
     '"level.mem" in place of C:/old/place/level.mem.', None),
    ("../../x/level.mem", ["rtl/level.mem"], 'The project has rtl/level.mem. Write "level.mem"',
     None),
    ("//nas/x/same.mem", [], "The project has a/same.mem, b/same.mem. Write the one you mean in "
     'place of //nas/x/same.mem, for example "a/same.mem".', None),
    ("C:/share/gone.hex", [], "The data file C:/share/gone.hex was not found. Put it beside "
     'rtl/core.sv, and write "gone.hex" there.', None),
])
def test_a_name_that_a_run_does_not_find_says_what_to_write(tmp_path, name, listed, words, declare):
    [(detail, file)] = data_findings(tmp_path, name, dependencies=listed)
    assert (detail.startswith(words), file) == (True, declare), detail


def read_by(tmp_path, design, test="", listed=(), **changes):
    """The findings about data files, for a design and a test with these lines."""
    for file, text in (("data/table.hex", "01\n"), ("rtl/core.sv", f"module core;\n{design}\n"
                       "endmodule\n"), ("tb/bench.sv", f"module bench;\n{test}\nendmodule\n")):
        (tmp_path / file).parent.mkdir(exist_ok=True)
        (tmp_path / file).write_text(text)
    project, service = imported(tmp_path, sources=["rtl/core.sv"], testbenches=["tb/bench.sv"],
                                dependencies=list(listed), **changes)
    return [one for one in portability(project, service)["findings"]
            if one["code"] in {"memory-file", "memory-mapping", "start-value"}]


def test_a_listed_data_file_that_is_gone_is_said_once(tmp_path):
    read_by(tmp_path, 'initial $readmemh("table.hex", w);', listed=["data/table.hex"])
    (tmp_path / "data/table.hex").unlink()
    service = ProjectService()
    found = portability(service.open(str(tmp_path / "Demo.nanomuck")), service)["findings"]
    assert {one["code"] for one in found} & {"memory-file", "missing-file"} == {"missing-file"}


def test_what_only_the_test_reads_is_no_part_of_the_chip(tmp_path):
    lines = 'reg go = 1;\ninitial $readmemh("table.hex", w);'
    assert read_by(tmp_path, "", lines, ["data/table.hex"]) == []


def test_a_test_in_an_include_folder_is_no_part_of_the_chip_either(tmp_path):
    lines = 'reg go = 1;\ninitial $readmemh("table.hex", w);'
    assert read_by(tmp_path, "", lines, ["data/table.hex"], includeDirs=["tb"]) == []


@pytest.mark.parametrize("line, words", [
    ("initial $readmemh(INIT, w);", "The name of the data file comes from INIT, so it was not "
     "looked for. Make sure that the file is on the project's list."),
    ("initial $readmemb(`ROM , w);", "The name of the data file comes from `ROM, so"),
    ('initial $readmemh({PLACE, "rom.hex"}, w);', "The name of the data file is put together here, "
     "so it was not looked for. Make sure that every file it can be is on the project's list."),
])
def test_a_name_that_is_not_written_out_is_no_blocker_once_files_are_listed(tmp_path, line, words):
    for listed, severity in (((), "blocker"), (["data/table.hex"], "warning")):
        folder = tmp_path / severity
        folder.mkdir()
        [found, mapping] = read_by(folder, f"\n{line}", listed=listed)
        assert (found["severity"], found["path"], found["line"]) == (severity, "rtl/core.sv", 3)
        assert found["detail"].startswith(words)
        assert mapping["code"] == "memory-mapping"


def test_a_data_file_on_the_next_line_is_found(tmp_path):
    [found] = read_by(tmp_path, 'initial $readmemh(\n  "data/table.hex", w);',
                      listed=["data/table.hex"])
    assert (found["code"], found["line"]) == ("memory-mapping", 2)


def test_a_finding_says_what_to_do_in_plain_words(tmp_path):
    project, service = imported(tmp_path, testbenches=[], testbenchTop=None, clockPort=None,
                                clockPeriodNs=None)
    (tmp_path / "core.sv").write_text('`include "gone.svh"\nmodule core;\nDSP48E1 dsp();\n'
                                      "initial $readmemh(NAME, w);\n"
                                      'initial $readmemh("a.mem", v);\n'
                                      "`pragma protect\nendmodule\n")
    project.descriptor["design"].update(dependencies=["gone.hex", "pll.xci"], includeDirs=["inc"])
    (tmp_path / "pll.xci").write_text("")
    found = portability(project, service)["findings"]
    assert {one["code"] for one in found} >= {
        "dependency", "testbench", "asic-config", "missing-file", "unsupported-input", "vendor-ip",
        "encrypted-ip", "memory-file", "memory-mapping", "coverage", "licenses"}
    said = {one["detail"] for one in found if one["code"] == "dependency"}
    assert said == {"core.sv includes gone.svh, which was not found. Put the file into the "
                    "project, or its folder on the list of include folders.",
                    "The include folder inc is not there. Take it off the list, or put it back."}
    for one in found:
        assert "design.dependencies" not in one["detail"], one
        assert one["detail"].count(". ") >= 1 and one["detail"].endswith("."), one


def test_scan_does_not_treat_comment_as_vendor_ip(tmp_path):
    project, service = imported(tmp_path)
    (tmp_path / "core.sv").write_text("// DSP48E1\n/* RAMB18E1 */\nmodule core; endmodule\n")
    assert portability(project, service)["status"] == "no-text-blockers"


def test_missing_include_reported(tmp_path):
    project, service = imported(tmp_path)
    (tmp_path / "core.sv").write_text('`include "missing.svh"\nmodule core; endmodule\n')
    assert any(f["code"] == "dependency" for f in portability(project, service)["findings"])


def test_an_include_written_from_the_project_folder_says_what_to_write(tmp_path):
    for file, text in (("rtl/core.sv", '`include "rtl/defs.vh"\n`include "inc/more.vh"\n'
                                       '`include "root.vh"\nmodule core(input clk); endmodule\n'),
                       ("rtl/defs.vh", ""), ("inc/more.vh", ""), ("root.vh", "")):
        (tmp_path / file).parent.mkdir(exist_ok=True)
        (tmp_path / file).write_text(text)
    project, service = imported(tmp_path, sources=["rtl/core.sv"], includeDirs=["inc"])
    said = [one["detail"] for one in portability(project, service)["findings"]
            if one["code"] == "dependency"]
    assert said == [
        f"rtl/core.sv includes {name}. The file is there, but an include counts from an include "
        f'folder, not from the project folder. Write "{right}" in rtl/core.sv{more}.'
        for name, right, more in (
            ("inc/more.vh", "more.vh", ""),
            ("root.vh", "../root.vh", ", and put rtl on the list of include folders"),
            ("rtl/defs.vh", "defs.vh", ", and put rtl on the list of include folders"))]
    (tmp_path / "rtl/core.sv").write_text('`include "defs.vh"\n`include "more.vh"\n'
                                          '`include "../root.vh"\n'
                                          "module core(input clk); endmodule\n")
    project.descriptor["design"]["includeDirs"].append("rtl")
    assert not any(one["code"] == "dependency"
                   for one in portability(project, service)["findings"])


def test_import_api_and_handoff_contract(tmp_path):
    (tmp_path / "core.sv").write_text("module core; endmodule\n")
    client = TestClient(app)
    response = client.post(
        "/api/v1/projects/import-rtl",
        json=dict(root=str(tmp_path), name="API", top="core", sources=["core.sv"]),
    )
    assert response.status_code == 201
    descriptor = response.json()["descriptorPath"]
    review = client.get("/api/v1/projects/portability", params={"descriptorPath": descriptor})
    assert review.status_code == 200
    assert review.json()["status"] == "needs-review"
    result = client.post("/api/v1/projects/handoff", json={"descriptorPath": descriptor})
    assert result.status_code == 200
    assert result.json()["readyForTapeout"] is False
    assert (
        client.post(
            "/api/v1/projects/import-rtl",
            json=dict(root=str(tmp_path), name="API", top="core", sources=["core.sv"]),
        ).status_code
        == 400
    )


def test_vendor_scan_flags_ice40_primitives_but_not_a_projects_own_sb_macros():
    """The scan looks for FPGA primitives. It once flagged every SB_* word, so the inference lab's
    own macros (SB_DATA_BITS ...) and its SB_RESULT line read as 196 'vendor IP' blockers."""
    from nanomuckd.interop import VENDOR

    for primitive in ("SB_LUT4", "SB_CARRY", "SB_DFFESR", "SB_RAM40_4K", "SB_IO", "SB_PLL40_CORE",
                      "SB_SPRAM256KA", "SB_MAC16", "DSP48E1", "RAMB36E1", "altsyncram"):
        assert VENDOR.search(f"  {primitive} u0 (.a(x));"), primitive
    for ours in ("`define SB_DATA_BITS 8", "SB_ACC_BITS", "SB_LANES", "SB_ROWS", "SB_COLS",
                 "SB_SHIFT", "SB_ROUND", "SB_SAT", "SB_OUT_BITS", "SB_WEIGHT_MEM",
                 '$display("SB_RESULT {}");'):
        assert not VENDOR.search(ours), ours


def test_the_handoff_guide_says_fpga_place_and_route_was_not_performed():
    from nanomuckd.interop import GUIDE

    flat = " ".join(GUIDE.split())
    assert "FPGA place and route, FPGA timing closure and board bring-up were NOT performed" in flat
    assert "not a bitstream or a tapeout certificate" in flat


def test_a_loop_without_begin_names_the_memory_and_not_its_counter() -> None:
    from nanomuckd.interop import start_values

    assert start_values("module m;\ninitial for (i = 0; i < 16; i = i + 1) mem[i] = 0;\n"
                        "initial begin if (a == b) c = 1; end\nendmodule") == [("mem", 2), ("c", 3)]
