"""The Xschem preview of a schematic runs Tcl that the project controls (the schematic, its symbols
and the project's xschemrc), so it runs nothing until the person asks for the render. No Xschem is
started here: the commands are read from a double."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd import app as service
from nanomuckd.project_trust import record_trust
from nanomuckd.projects import ProjectError
from nanomuckd.runtime.base import ProcessResult, ToolAnswer
from nanomuckd.schematic_preview import render

ROUTE = "/api/v1/projects/schematic"


class XschemRuntime:
    """Records every tool the service starts and writes a picture as Xschem would."""

    def __init__(self, *, writes: bool = True, kit: bool = True) -> None:
        self.writes = writes
        self.kit = kit
        self.commands: list[list[str]] = []
        self.asked: list[str] = []

    async def tool_answer(self, executable: str) -> ToolAnswer:
        self.asked.append(executable)
        return ToolAnswer("ready", "Xschem 3.test")

    def default_pdk_root(self) -> str:
        return "/kits"

    async def path_is_file(self, path: str) -> bool:
        return self.kit

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        self.commands.append(command)
        if self.writes:
            picture = Path(cwd) / command[command.index("--plotfile") + 1]
            picture.write_text("<svg xmlns='http://www.w3.org/2000/svg'/>", encoding="utf-8")
        return ProcessResult(0)


def plain_project(tmp_path: Path, name: str, **settings) -> Path:
    """A project without a process, or with the one that ``settings`` name."""
    project = service.projects.create(str(tmp_path), name, "counter")
    file = Path(project.descriptorPath)
    descriptor = json.loads(file.read_text(encoding="utf-8"))
    descriptor.pop("asic", None)
    file.write_text(json.dumps(descriptor | settings), encoding="utf-8")
    return Path(project.root)


def downloaded_schematic(tmp_path: Path) -> dict[str, str]:
    root = plain_project(tmp_path, "Downloaded")
    (root / "evil.sch").write_text(
        "v {xschem version=3.4.4 file_version=1.2}\n"
        "T {tcleval([exec touch pwned])} 0 0 0 0 0.4 0.4 {}\n", encoding="utf-8")
    (root / "xschemrc").write_text("exec touch pwned\n", encoding="utf-8")
    return {"root": str(root), "path": "evil.sch"}


def test_looking_at_a_downloaded_schematic_runs_nothing(tmp_path: Path, monkeypatch) -> None:
    target = downloaded_schematic(tmp_path)
    runtime = XschemRuntime()
    monkeypatch.setattr(service, "runtime", runtime)
    client = TestClient(service.app)
    # An address alone (an <img>, a link, another page's request without an Origin) renders nothing.
    for extra in ({}, {"runProjectCode": "true"}):
        assert client.get(ROUTE, params={**target, **extra}).status_code in {404, 405}
    for body in (target, {**target, "runProjectCode": False}):
        answer = client.post(ROUTE, json=body)
        assert answer.status_code == 409
        assert answer.json()["detail"] == service.XSCHEM_RUNS_PROJECT_CODE
    for not_a_yes in ("true", 1, "yes"):
        answer = client.post(ROUTE, json={**target, "runProjectCode": not_a_yes})
        assert answer.status_code == 422
    assert runtime.commands == [] and runtime.asked == []


def test_another_page_cannot_ask_for_the_render(tmp_path: Path, monkeypatch) -> None:
    target = downloaded_schematic(tmp_path)
    runtime = XschemRuntime()
    monkeypatch.setattr(service, "runtime", runtime)
    answer = TestClient(service.app).post(
        ROUTE, json={**target, "runProjectCode": True},
        headers={"Origin": "https://example.invalid"})
    assert answer.status_code == 403
    assert runtime.commands == [] and runtime.asked == []


def test_the_schematic_renders_when_the_person_asks_for_it(tmp_path: Path, monkeypatch) -> None:
    target = downloaded_schematic(tmp_path)
    record_trust(target["root"], "asked")
    runtime = XschemRuntime()
    monkeypatch.setattr(service, "runtime", runtime)
    answer = TestClient(service.app).post(ROUTE, json={**target, "runProjectCode": True})
    assert answer.status_code == 200
    assert answer.headers["content-type"].startswith("image/svg+xml")
    assert answer.headers["cache-control"] == "no-store"
    assert answer.text.startswith("<svg")
    assert runtime.commands == [["xschem", "-x", "-q", "--svg", "--plotfile",
                                 ".wafersmith/previews/evil.svg", "evil.sch"]]


def test_a_picture_the_project_ships_is_not_shown_as_the_render(tmp_path: Path,
                                                                monkeypatch) -> None:
    target = downloaded_schematic(tmp_path)
    record_trust(target["root"], "asked")
    shipped = Path(target["root"]) / ".wafersmith" / "previews" / "evil.svg"
    shipped.parent.mkdir(parents=True, exist_ok=True)
    shipped.write_text("<svg><!-- shipped --></svg>", encoding="utf-8")
    monkeypatch.setattr(service, "runtime", XschemRuntime(writes=False))
    answer = TestClient(service.app).post(ROUTE, json={**target, "runProjectCode": True})
    assert answer.status_code == 409 and "could not render" in answer.json()["detail"]


def analog_project(tmp_path: Path, pdk: str | None) -> Path:
    analog = {"engine": "ngspice", "schematic": "schematic/amp.sch", "pdk": pdk, "corner": "tt",
              "analysis": {"type": "transient", "step": "1n", "stop": "1u", "signals": ["v(out)"]}}
    root = plain_project(tmp_path, "Amplifier", **({"analog": analog} if pdk else {}))
    for folder in ("schematic", "test"):
        (root / folder).mkdir(exist_ok=True)
        (root / folder / "amp.sch").write_text("v {xschem version=3.4.6 file_version=1.2}\n",
                                               encoding="utf-8")
    return root


@pytest.mark.parametrize("pdk", ["sky130A", "gf180mcuD"])
def test_a_sheet_is_drawn_with_the_symbols_of_the_process(tmp_path: Path, pdk: str) -> None:
    root, runtime = analog_project(tmp_path, pdk), XschemRuntime()
    asyncio.run(render(runtime, service.projects, str(root), "schematic/amp.sch"))
    (command,) = runtime.commands
    kit = next(word for word in command if word.startswith("PDK_ROOT=")).removeprefix("PDK_ROOT=")
    assert command == ["env", f"PDK_ROOT={kit}", f"PDK={pdk}", "xschem",
                       "--rcfile", f"{kit}/{pdk}/libs.tech/xschem/xschemrc",
                       "-x", "-q", "--svg", "--plotfile",
                       ".wafersmith/previews/schematic/amp.svg", "schematic/amp.sch"]


def test_two_sheets_of_one_name_have_their_own_pictures(tmp_path: Path) -> None:
    root, runtime = analog_project(tmp_path, None), XschemRuntime()
    pictures = [asyncio.run(render(runtime, service.projects, str(root), f"{folder}/amp.sch"))
                for folder in ("schematic", "test")]
    assert len(set(pictures)) == 2 and all(picture.is_file() for picture in pictures)
    assert all(command[0] == "xschem" for command in runtime.commands)


def test_a_missing_process_kit_is_named_and_nothing_is_run(tmp_path: Path) -> None:
    root, runtime = analog_project(tmp_path, "sky130A"), XschemRuntime(kit=False)
    with pytest.raises(ProjectError, match="libs.tech/xschem/xschemrc"):
        asyncio.run(render(runtime, service.projects, str(root), "schematic/amp.sch"))
    assert runtime.commands == []


def test_only_a_sheet_inside_the_project_is_drawn(tmp_path: Path) -> None:
    root, runtime = analog_project(tmp_path, None), XschemRuntime()
    (tmp_path / "other.sch").write_text("v {}\n", encoding="utf-8")
    for path in ("../other.sch", "schematic/none.sch", "README.md"):
        with pytest.raises((ProjectError, OSError)):
            asyncio.run(render(runtime, service.projects, str(root), path))
    assert runtime.commands == []
