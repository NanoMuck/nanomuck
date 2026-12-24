import asyncio
import os
import shutil
from pathlib import Path

import pytest
from nanomuckd.digital import timing_paths
from nanomuckd.runtime import detect_runtime
from nanomuckd.tools import timing_net_script


@pytest.mark.skipif(
    os.environ.get("NANOMUCK_SKY130_TESTS") != "1",
    reason="Requires native OpenROAD, SKY130 and a built Counter database",
)
@pytest.mark.asyncio
async def test_real_native_timing_cone(tmp_path):
    repo = Path(__file__).resolve().parents[2]
    databases = list((repo / "examples/counter/.wafersmith").rglob("final/odb/counter.odb"))
    if not databases:
        pytest.skip("Build Counter ASIC before running the native timing smoke test")
    shutil.copyfile(databases[0], tmp_path / "counter.odb")
    (tmp_path / "cone.tcl").write_text(
        "read_liberty {/opt/siliconbench/pdks/sky130A/libs.ref/sky130_fd_sc_hd/lib/"
        "sky130_fd_sc_hd__tt_025C_1v80.lib}\n"
        "set pins [get_pins *]\n"
        "if {[llength $pins] == 0} {error {No timing pins}}\n"
        "set pin [get_full_name [lindex $pins 0]]\n"
        "display_timing_cone $pin -fanin\nputs SB_CONE_SUCCESS\nexit\n"
    )
    lines = []

    async def capture(line):
        lines.append(line)

    result = await detect_runtime().run(
        ["env", "QT_QPA_PLATFORM=offscreen", "openroad", "-gui", "-db", "counter.odb", "cone.tcl"],
        tmp_path,
        capture,
        asyncio.Event(),
    )
    assert result.returncode == 0, "\n".join(lines[-20:])
    assert "SB_CONE_SUCCESS" in lines


@pytest.mark.skipif(
    os.environ.get("NANOMUCK_SKY130_TESTS") != "1", reason="Needs native OpenROAD"
)
@pytest.mark.asyncio
async def test_exact_reported_path_nets(tmp_path):
    repo = Path(__file__).resolve().parents[2]
    jobs = repo / "examples/counter/.wafersmith/runs"
    database = next(jobs.rglob("final/odb/counter.odb"), None)
    if database is None:
        pytest.skip("Build Counter first")
    job = database.parents[5]
    reports = [p for p in job.rglob("*.rpt") if "stapostpnr" in str(p)]
    if not reports:
        pytest.skip("No final detailed STA report")
    paths = [
        path for report in reports for path in timing_paths(report.read_text(encoding="utf-8"))
    ]
    assert paths
    nets = paths[0].get("nets", [])
    assert nets
    shutil.copyfile(database, tmp_path / "counter.odb")
    library = (
        "/opt/siliconbench/pdks/sky130A/libs.ref/sky130_fd_sc_hd/lib/"
        "sky130_fd_sc_hd__tt_025C_1v80.lib"
    )
    script = timing_net_script(library, nets)
    (tmp_path / "path.tcl").write_text(script + "exit\n")
    lines = []

    async def capture(line):
        lines.append(line)

    result = await detect_runtime().run(
        ["env", "QT_QPA_PLATFORM=offscreen", "openroad", "-gui", "-db", "counter.odb", "path.tcl"],
        tmp_path,
        capture,
        asyncio.Event(),
    )
    assert result.returncode == 0, "\n".join(lines[-20:])
    assert set(
        line.partition("=")[2] for line in lines if line.startswith("SB_TIMING_NET=")
    ) == set(nets)
    (tmp_path / "path.tcl").write_text(timing_net_script(library, ["nonexistent_net"]) + "exit\n")
    lines.clear()
    result = await detect_runtime().run(
        [
            "env",
            "QT_QPA_PLATFORM=offscreen",
            "openroad",
            "-gui",
            "-exit",
            "-db",
            "counter.odb",
            "path.tcl",
        ],
        tmp_path,
        capture,
        asyncio.Event(),
    )
    assert "SB_TIMING_PATH_READY" not in lines
    assert any("absent from database" in line for line in lines)


def test_a_bit_of_a_bus_is_also_asked_for_as_the_database_writes_it():
    """OpenROAD keeps state[2] as state\\[2\\]: without that a signal of the source is "absent"."""
    script = timing_net_script("/a.lib", ["state[2]"])
    second = script.index(r"string map {\[ \\\[ \] \\\]} $sb_name")
    assert script.index("findNet $sb_net") < second < script.index("SB_PROBE_ERROR")
    assert "gui::highlight_net $sb_net 1" in script and "SB_TIMING_NET=$sb_name" in script
