"""viewer-4: a simulation job records which testbench it ran, so the viewer keeps one saved view per
bench."""

import pytest
from nanomuckd.jobs.manager import bench_id


@pytest.mark.parametrize(("kind", "descriptor", "expected"), [
    ("simulation", {"simulation": {"top": "counter_tb"}}, "counter_tb"),
    ("analog_simulation", {"analog": {"netlist": "analog/rc_tb.spice"}}, "analog/rc_tb.spice"),
    ("analog_simulation", {"analog": {"schematic": "analog/rc.sch"}}, "analog/rc.sch"),
    ("analog_simulation", {"analog": {"netlist": "a.spice", "schematic": "a.sch"}}, "a.sch"),
    ("simulation", {"simulation": None}, None),
    ("rtl_lint", {"simulation": {"top": "counter_tb"}}, None),
    ("analog_simulation", {}, None),
])
def test_bench_id(kind, descriptor, expected):
    assert bench_id(descriptor, kind) == expected
