"""The Xschem preview of a schematic runs Tcl that the project controls (the schematic, its symbols
and the project's xschemrc), so it runs nothing until the person asks for the render. No Xschem is
started here: the commands are read from a double."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient
from nanomuckd import app as service
from nanomuckd.project_trust import record_trust
from nanomuckd.runtime.base import ProcessResult

ROUTE = "/api/v1/projects/schematic"


class XschemRuntime:
    """Records every tool the service starts and writes a picture as Xschem would."""

    def __init__(self, *, writes: bool = True) -> None:
        self.writes = writes
        self.commands: list[list[str]] = []
        self.asked: list[str] = []

    async def tool_version(self, executable: str) -> str:
        self.asked.append(executable)
        return "Xschem 3.test"

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        self.commands.append(command)
        if self.writes:
            picture = Path(cwd) / command[command.index("--plotfile") + 1]
            picture.write_text("<svg xmlns='http://www.w3.org/2000/svg'/>", encoding="utf-8")
        return ProcessResult(0)


def downloaded_schematic(tmp_path: Path) -> dict[str, str]:
    project = service.projects.create(str(tmp_path), "Downloaded", "counter")
    root = Path(project.root)
    (root / "evil.sch").write_text(
        "v {xschem version=3.4.4 file_version=1.2}\n"
        "T {tcleval([exec touch pwned])} 0 0 0 0 0.4 0.4 {}\n", encoding="utf-8")
    (root / "xschemrc").write_text("exec touch pwned\n", encoding="utf-8")
    return {"root": project.root, "path": "evil.sch"}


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
