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
    review = portability(project, service)
    assert not any(f["code"] == "memory-file" for f in review["findings"])
    result = export_handoff(project, service)
    with ZipFile(tmp_path / result["path"]) as archive:
        assert {"core.sv", "bench.sv", "weights.hex", "width.svh", "Demo.nanomuck"} <= set(
            archive.namelist()
        )
        assert "secret.txt" not in archive.namelist()
        manifest = json.loads(archive.read("wafersmith-handoff-manifest.json"))
        assert manifest["readyForTapeout"] is False
        for name, digest in manifest["sha256"].items():
            assert hashlib.sha256(archive.read(name)).hexdigest() == digest


def test_scan_does_not_treat_comment_as_vendor_ip(tmp_path):
    project, service = imported(tmp_path)
    (tmp_path / "core.sv").write_text("// DSP48E1\n/* RAMB18E1 */\nmodule core; endmodule\n")
    assert portability(project, service)["status"] == "no-text-blockers"


def test_missing_include_reported(tmp_path):
    project, service = imported(tmp_path)
    (tmp_path / "core.sv").write_text('`include "missing.svh"\nmodule core; endmodule\n')
    assert any(f["code"] == "dependency" for f in portability(project, service)["findings"])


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
