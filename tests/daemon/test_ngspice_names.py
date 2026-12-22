import asyncio
import os

import pytest
from nanomuckd.adapters.ngspice import spice_expression
from nanomuckd.runtime import detect_runtime


@pytest.mark.skipif(os.environ.get("NANOMUCK_NATIVE_TESTS") != "1", reason="Needs ngspice")
@pytest.mark.asyncio
async def test_ngspice_bracketed_extracted_node(tmp_path):
    (tmp_path / "test.cir").write_text(
        "Bracketed extracted node\n.subckt chip a\nR1 a ua[0].t0 1k\n"
        "C1 ua[0].t0 0 1n\n.ends\nV1 a 0 1\nXCHIP a chip\n"
        ".save v(xchip.ua[0].t0)\n.control\ntran 1n 10n\n"
        "set wr_vecnames\nset wr_singlescale\n"
        f"wrdata wave.dat {spice_expression('v(xchip.ua[0].t0)')}\nquit\n.endc\n.end\n"
    )
    lines = []

    async def log(line):
        lines.append(line)

    result = await detect_runtime().run(
        ["/usr/bin/ngspice", "-b", "test.cir"], tmp_path, log, asyncio.Event()
    )
    assert result.returncode == 0, lines
    assert (tmp_path / "wave.dat").is_file(), lines
