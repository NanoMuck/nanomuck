"""ASAP7 through OpenROAD-flow-scripts: generated config, picosecond SDC, learning-only evidence."""

from __future__ import annotations

import asyncio
from pathlib import Path

from nanomuckd.adapters.orfs import OrfsAdapter
from nanomuckd.projects import ProjectService
from nanomuckd.runtime.base import ToolAnswer


def _descriptor(tmp_path: Path) -> dict:
    return ProjectService().create(str(tmp_path), "Seven", "asap7-counter").descriptor


def test_config_and_constraints_follow_orfs_conventions(tmp_path: Path) -> None:
    descriptor = _descriptor(tmp_path)
    assert descriptor["asic"]["flow"] == "orfs" and descriptor["asic"]["pdk"] == "asap7"
    config = OrfsAdapter.config_mk(descriptor)
    assert "export PLATFORM = asap7" in config
    assert "export DESIGN_NAME = counter" in config
    assert "$(dir $(DESIGN_CONFIG))src/counter.sv" in config
    sdc = OrfsAdapter.constraint_sdc(descriptor)
    assert "set clk_period 500" in sdc  # 0.5 ns in ASAP7's picoseconds
    assert "create_clock -name clk -period $clk_period [get_ports clk]" in sdc


def test_learning_evidence_is_never_a_tapeout() -> None:
    clean = OrfsAdapter.evidence({"detailedroute__route__drc_errors": 0,
                                  "finish__timing__setup__ws": 12.5,
                                  "finish__timing__hold__ws": 30.0})
    status = {check.id: check.status for check in clean.checks}
    assert clean.accepted and status["route_drc"] == "passed" and status["setup"] == "passed"
    assert status["signoff"] == "not_performed" and status["fabrication"] == "review"
    assert "never accepted for fabrication" in clean.policy and clean.scope == "learning"

    late = OrfsAdapter.evidence({"detailedroute__route__drc_errors": 0,
                                 "finish__timing__setup__ws": -33.1,
                                 "finish__timing__hold__ws": 29.3})
    setup = next(check for check in late.checks if check.id == "setup")
    assert not late.accepted and setup.status == "failed" and "-33.1 ps" in setup.detail
    assert not OrfsAdapter.evidence({}).accepted  # nothing recorded: missing, blocking


async def test_probe_is_asap7_only() -> None:
    class Runtime:
        async def tool_answer(self, name):
            return ToolAnswer("ready", "OpenROAD dcf36133")

    adapter = OrfsAdapter(Runtime(), ProjectService())
    assert (await adapter.probe("asap7", "asap7sc7p5t")).available
    assert not (await adapter.probe("sky130A", "sky130_fd_sc_hd")).available


async def test_a_running_learning_build_is_stopped_also_when_the_other_manager_has_read_its_record(
        monkeypatch) -> None:
    from nanomuckd import app as daemon
    from nanomuckd.jobs.manager import UNOWNED_STAGE
    from nanomuckd.models import Job

    running = Job(id="asic-orfs-1", kind="asic_flow", projectName="x", projectRoot="x",
                  status="running", stage="route", createdAt="2026-12-22T10:00:00Z")
    copy = running.model_copy(update={"status": "failed", "stage": UNOWNED_STAGE})
    monkeypatch.setitem(daemon.flow_jobs._jobs, running.id, copy)
    monkeypatch.setitem(daemon.orfs_jobs._jobs, running.id, running)
    stop = asyncio.Event()
    monkeypatch.setitem(daemon.orfs_jobs._cancel, running.id, stop)
    monkeypatch.setattr(daemon.orfs_jobs, "_append_log", _nothing)

    assert daemon.get_job(running.id).status == "running"
    assert (await daemon.cancel_job(running.id)).id == running.id
    assert stop.is_set()


async def _nothing(*_: object) -> None:
    return None
