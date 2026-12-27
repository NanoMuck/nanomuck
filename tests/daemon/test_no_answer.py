"""A tool or a file that Linux says nothing about is never called missing.

One table over everything that asks before a run. Each question that it asks is silent once, then
for ever, and each tool is gone, so a new adapter cannot forget one of the three."""

import ast
import asyncio
import re
from pathlib import Path
from types import SimpleNamespace

import pytest
from nanomuckd import pdks
from nanomuckd.adapters import layout
from nanomuckd.adapters.cace import CaceAdapter
from nanomuckd.adapters.digital import DigitalAdapter
from nanomuckd.adapters.icarus import IcarusAdapter
from nanomuckd.adapters.librelane import LibreLaneAdapter
from nanomuckd.adapters.monte_carlo import MonteCarloAdapter
from nanomuckd.adapters.ngspice import NgSpiceAdapter
from nanomuckd.adapters.opensta import OpenStaAdapter
from nanomuckd.adapters.orfs import OrfsAdapter
from nanomuckd.adapters.postlayout import PostLayoutAdapter
from nanomuckd.adapters.rc_transient import RcTransientAdapter
from nanomuckd.adapters.verilator import VerilatorAdapter
from nanomuckd.chip import service as chip_service
from nanomuckd.librelane_vars import LibreLaneCatalogue
from nanomuckd.models import Job, RuntimeStatus
from nanomuckd.runtime import base, wsl
from nanomuckd.runtime.base import NoAnswer, ProcessResult, a_person_started, stops_with_run
from nanomuckd.runtime.suite import SuiteRuntime
from nanomuckd.runtime.wsl import IS_THERE, WslRuntime
from nanomuckd.schematic_preview import SheetNotDrawn, render
from nanomuckd.script_runner import ScriptRunner
from nanomuckd.synth_stats import SynthStatsAdapter
from nanomuckd.version_install import VersionInstallAdapter

DAEMON = Path(pdks.__file__).parent
PIN = "open_pdks 8afc8346a57fe1ab7934ba5a6056ea8b43078e71"
ERROR = (4294967295, "Error code: Wsl/Service/E_UNEXPECTED")
MISSING = re.compile("missing|unavailable|not (installed|available|found|there)|[Ii]nstall")
SILENT = "Linux gave no answer. It may be busy. Try again."


class Linux(WslRuntime):
    """Answers every small question. ``silent``: how often a question fails first."""

    def __init__(self, gone=(), silent=None, failure=ERROR):
        super().__init__("Test")
        self.asked, self.gone, self.silent = [], set(gone), dict(silent or {})
        self.failure, self.state = failure, "available"

    def status(self):
        return RuntimeStatus(type="wsl", status=self.state, detail="The Linux environment.")

    known_status = status

    async def _capture(self, command, limit=None):
        words = " ".join(command)
        self.asked.append(words)
        if self.silent.get(words, 0) > 0:
            self.silent[words] -= 1
            return self.failure
        if command[0] == "test":
            return int(command[2] in self.gone), ""
        if command[:3] == ["sh", "-c", IS_THERE]:
            return 0, "gone" if command[-1] in self.gone else "there"
        if command[0] == "sh":
            return 0, "\n".join(
                f"{ask[0]}{place}" + (f"\nt{place} {PIN}" if ask[0] == "t" else "")
                for place, ask in enumerate(command[4:]) if ask[1:] not in self.gone)
        if command[0] == "head":
            return 0, PIN
        if command[0] == "find":
            return 0, "/kit/pnp.mag"
        return (127, "not found") if command[0] in self.gone else (0, f"{command[0]} 8.3.623")

    _read = _capture           # the one that asks again for ever when a question hangs

    async def run(self, command, cwd, on_output, cancel):
        code, said = await self._capture(command)
        await on_output(said)
        return ProcessResult(code)


async def pads(runtime):
    await chip_service.ChipService(runtime, None).pad_lef("sky130A")


async def after_yosys(runtime):
    await chip_service.ChipService(runtime, None)._installed(
        ProcessResult(1), ["bash: broken"], chip_service.NO_YOSYS)


async def catalogue(runtime):
    kept = LibreLaneCatalogue(runtime, None)
    kept._cache = {"librelane 8.3.623": {}}
    if await kept.get("/project") is None:
        raise LookupError(kept.last_error)


async def kits(runtime):
    await pdks.installation(pdks.NODES["ihp-sg13g2"], runtime)


async def part_of_the_kit(runtime):
    if names := await layout._not_in_the_kit(
            "sky130A", "/kit", ["pnp"], runtime, Path("."), asyncio.Event()):
        raise LookupError(f"{names} missing")


JOBS = SimpleNamespace(list=lambda: [])
def layouts(runtime, pdk):
    return layout.LayoutVerificationAdapter(runtime, None).probe(pdk)


def wires(runtime, pdk):
    return RcTransientAdapter(runtime, None, JOBS).probe(pdk)


ADAPTERS = {
    VerilatorAdapter: lambda r: VerilatorAdapter(r, None).probe(),
    IcarusAdapter: lambda r: IcarusAdapter(r, None).probe(),
    CaceAdapter: lambda r: CaceAdapter(r, None).probe(),
    DigitalAdapter: lambda r: DigitalAdapter(r, None, "formal").probe(),
    NgSpiceAdapter: lambda r: NgSpiceAdapter(r, None).probe(),
    OpenStaAdapter: lambda r: OpenStaAdapter(r, None).probe(),
    ScriptRunner: lambda r: ScriptRunner(r, None).probe(),
    SynthStatsAdapter: lambda r: SynthStatsAdapter(r, None).probe(),
    VersionInstallAdapter: lambda r: VersionInstallAdapter(r, None).probe(),
    OrfsAdapter: lambda r: OrfsAdapter(r, None).probe("asap7", "asap7sc7p5t"),
    LibreLaneAdapter: lambda r: LibreLaneAdapter(r, None).probe("sky130A", "sky130_fd_sc_hd"),
    PostLayoutAdapter: lambda r: PostLayoutAdapter(r, None, JOBS).probe("ihp-sg13g2"),
    layout.LayoutVerificationAdapter: lambda r: layouts(r, "sky130A"),
    RcTransientAdapter: lambda r: wires(r, "sky130A"),
}
PLACES = {
    **{adapter.__name__: probe for adapter, probe in ADAPTERS.items()},
    "LibreLane of its own": lambda r: LibreLaneAdapter(r, None).probe(
        "ihp-sg13cmos5l", "sg13cmos5l_stdcell"),
    "pads": pads, "after a failed Yosys": after_yosys, "catalogue": catalogue, "kits": kits,
    "part of the kit": part_of_the_kit,
    **{f"{probe.__name__} of {pdk}": lambda r, probe=probe, pdk=pdk: probe(r, pdk)
       for probe in (layouts, wires) for pdk in ("gf180mcuD", "ihp-sg13g2", "ihp-sg13cmos5l")},
}


async def said(place, linux):
    """None: the run goes on. Else the words that stop it."""
    try:
        with a_person_started():
            status = await asyncio.wait_for(PLACES[place](SuiteRuntime(linux)), 20)
    except (chip_service.ChipSetupError, LookupError, NoAnswer) as error:
        return str(error)
    if status is not None and hasattr(status, "state"):
        assert status.available == (status.state == "ready")
    return None if status is None or status.available else status.detail


async def questions(place):
    linux = Linux()
    assert await said(place, linux) is None
    return list(dict.fromkeys(linux.asked))


@pytest.fixture(autouse=True)
def no_pauses(monkeypatch):
    monkeypatch.setattr(base, "ASK_AGAIN_PAUSES", (0.0, 0.0, 0.0), raising=False)


@pytest.mark.parametrize("failure", [ERROR, (-1, ""), (1, "Error code: Wsl/Service/0x8007274c")],
                         ids=["code", "nothing", "one"])
@pytest.mark.parametrize("place", PLACES)
async def test_a_question_that_fails_once_does_not_stop_the_run(place, failure):
    for question in await questions(place):
        linux = Linux(silent={question: 1}, failure=failure)
        assert await said(place, linux) is None, question
        assert linux.asked.count(question) == 2


@pytest.mark.parametrize("place", PLACES)
async def test_a_question_without_any_answer_is_not_a_missing_tool(place):
    for question in await questions(place):
        linux = Linux(silent={question: 999, f"sh -c {IS_THERE} nanomuck x": 999})
        words = await said(place, linux)
        assert words and "gave no answer" in words, (question, words)
        assert "Try again." in words and words.count("Try again") == 1
        assert not MISSING.search(words), (question, words)
        assert linux.asked.count(question) <= 5


@pytest.mark.parametrize("place", PLACES)
async def test_a_tool_that_is_gone_is_said_at_once(place):
    tools = {words.split()[0] for words in await questions(place)} - {"sh", "test", "head", "find"}
    for tool in tools:
        linux = Linux(gone={tool})
        words = await said(place, linux)
        assert words and "no answer" not in words, (tool, words)
        assert MISSING.search(words) or place == "VerilatorAdapter"      # "... cannot start."
        assert sum(asked.split()[0] == tool for asked in linux.asked) == 1


@pytest.mark.parametrize("probe, question", [
    (lambda r: layout.LayoutVerificationAdapter(r, None).probe(), "netgen -batch quit"),
    (lambda r: PostLayoutAdapter(r, None, JOBS).probe(), "ngspice --version"),
    (lambda r: RcTransientAdapter(r, None, JOBS).probe(), "ngspice --version"),
], ids=["layout check", "C transient", "RC transient"])
async def test_a_silent_tool_is_not_asked_again_for_every_kit(probe, question):
    linux = Linux(silent={question: 999})
    with a_person_started():
        status = await probe(SuiteRuntime(linux))
    assert (status.available, status.state) == (False, "no_answer")
    assert linux.asked.count(question) == 1 + len(base.ASK_AGAIN_PAUSES)


async def test_a_file_of_a_kit_that_is_gone_is_said_at_once():
    path = pdks.analog_requirements("ihp-sg13g2", "/opt/siliconbench/pdks")["model library"]
    linux = Linux(gone={path})
    words = await said("PostLayoutAdapter", linux)
    assert path in words and "is missing" in words and "How to install" in words
    assert len(linux.asked) == 2


async def test_a_view_asks_once_and_says_the_same():
    linux = Linux(silent={"cace --version": 9})
    status = await CaceAdapter(SuiteRuntime(linux), None).probe()
    assert status.detail == "CACE gave no answer. Linux may be busy. Try again."
    assert linux.asked.count("cace --version") == 1


async def test_every_adapter_is_in_the_table():
    """An adapter with a ``probe`` that is not in the table could call silence missing again."""
    with_probe = {
        item.name for file in DAEMON.rglob("*.py")
        for item in ast.walk(ast.parse(file.read_text(encoding="utf-8")))
        if isinstance(item, ast.ClassDef) and any(
            isinstance(part, ast.AsyncFunctionDef) and part.name == "probe" for part in item.body)}
    # The base class, and the one that asks for no tool.
    assert with_probe - {"FlowAdapter", "SignoffAdapter"} == {one.__name__ for one in ADAPTERS}


def test_only_the_record_of_a_run_asks_for_a_version_without_a_reason():
    """``tool_version`` has one word for missing and for busy: None. For a record that is enough."""
    allowed = {"adapters/digital.py", "adapters/librelane.py", "adapters/lint.py",
               "script_runner.py", "synth_stats.py", "runtime/base.py", "runtime/suite.py",
               "toolchains/draft.py", "toolchains/installed.py"}
    found = {file.relative_to(DAEMON).as_posix() for file in DAEMON.rglob("*.py")
             if ".tool_version(" in file.read_text(encoding="utf-8")}
    assert found <= allowed


# ------------------------------------------------------------------------------- one question


@pytest.mark.parametrize("answer, there", [
    ((0, ""), True), ((1, ""), False), ((1, "wsl: a proxy was found and not used"), False),
    ((1, "Error code: Wsl/Service/CreateInstance/E_FAIL"), None), ((2, ""), None),
    ((127, "test: not found"), None), (ERROR, None), ((-1, ""), None)])
async def test_only_the_answer_of_linux_itself_is_a_no(answer, there):
    linux = Linux(silent={"test -f /a": 99, "test -d /a": 99}, failure=answer)
    for ask in (linux.path_is_file, linux.path_is_dir):
        if there is None:
            with pytest.raises(NoAnswer) as told:
                await ask("/a")
            assert str(told.value) == SILENT
        else:
            assert await ask("/a") is there


async def test_windows_says_for_certain_that_there_is_no_linux():
    linux = Linux(silent={"test -f /a": 99})
    linux.state = "not_configured"
    assert await linux.path_is_file("/a") is False
    assert linux.asked == ["test -f /a"]
    assert await linux.look(["/a"], [], []) == ({"/a"}, {})


async def test_a_file_question_that_hangs_ends_in_a_known_time(monkeypatch):
    assert wsl.SURE_PATIENCE == 300 and sum(base.ASK_AGAIN_PAUSES) <= 7.5

    async def hang(command):
        await asyncio.Event().wait()

    linux = Linux()
    monkeypatch.setattr(wsl, "SURE_PATIENCE", 0.05)
    monkeypatch.setattr(linux, "_read", hang)
    with pytest.raises(NoAnswer):
        await asyncio.wait_for(linux.path_is_file("/a"), 5)


async def test_a_long_wait_is_not_made_four_times_as_long(monkeypatch):
    monkeypatch.setattr(base, "ASK_AGAIN_LIMIT", 0.0)
    linux = Linux(silent={"cace --version": 9})
    with a_person_started():
        assert (await linux.tool_answer("cace")).state == "no_answer"
    assert linux.asked.count("cace --version") == 1


# --------------------------------------------------------------------------- Stop and the end


@pytest.mark.parametrize("hangs", [False, True], ids=["in the pause", "in the question"])
async def test_stop_ends_the_waiting_of_a_run(hangs, monkeypatch):
    monkeypatch.setattr(base, "ASK_AGAIN_PAUSES", (30.0,))
    linux, cancel = Linux(silent={"cace --version": 9}), asyncio.Event()
    if hangs:
        async def hang(executable):
            await asyncio.Event().wait()

        monkeypatch.setattr(linux, "tool_version", hang)

    class Adapter:
        @stops_with_run
        async def run(self, job, project, cancel):
            pytest.fail(str(await linux.tool_answer("cace")))

    with a_person_started():
        run = asyncio.create_task(Adapter().run(None, None, cancel))
    await asyncio.sleep(0.1)
    assert not run.done()
    cancel.set()
    assert await asyncio.wait_for(run, 2) == []


@pytest.mark.parametrize("hangs", [False, True], ids=["in the pause", "in the question"])
@pytest.mark.parametrize("adapter", [NgSpiceAdapter, MonteCarloAdapter])
async def test_stop_ends_the_questions_about_a_drawing(adapter, hangs, monkeypatch, tmp_path):
    """The run is there already, and it asks for the files of the kit before Xschem starts."""
    monkeypatch.setattr(base, "ASK_AGAIN_PAUSES", (30.0,))
    linux, cancel = Linux(), asyncio.Event()

    async def silent(command):
        linux.asked.append(" ".join(command))
        if hangs:
            await asyncio.Event().wait()
        return ERROR

    async def quiet(*_):
        pass

    monkeypatch.setattr(linux, "_read", silent)
    project = SimpleNamespace(root=str(tmp_path), descriptor={
        "name": "p", "monteCarlo": {"samples": 2, "measurements": []},
        "analog": {"engine": "ngspice", "pdk": "sky130A", "schematic": "a.sch", "corner": "tt",
                   "analysis": {"type": "transient", "signals": ["v(a)"]}}})
    with a_person_started():
        run = asyncio.create_task(adapter(SuiteRuntime(linux), None).run(
            Job(id="mc-1", projectRoot=str(tmp_path), projectName="p"), project, cancel, quiet,
            quiet))
    await asyncio.sleep(0.2)
    assert linux.asked and not run.done()
    cancel.set()
    assert await asyncio.wait_for(run, 2) == []


def test_every_run_that_can_wait_for_linux_hears_its_stop():
    """Without ``stops_with_run`` a run goes on asking after Stop, and then it says that Linux is
    busy. Those that have none ask Linux nothing: they only start their tool."""
    asks = {"probe", "tool_answer", "tool_status", "path_is_file", "path_is_dir", "look",
            "magic_for", "missing_analog_files", "export_drawing"}
    bare = set()
    for file in DAEMON.rglob("*.py"):
        for item in ast.walk(ast.parse(file.read_text(encoding="utf-8"))):
            for part in item.body if isinstance(item, ast.ClassDef) else ():
                if (isinstance(part, ast.AsyncFunctionDef) and part.name == "run"
                        and {"job", "cancel"} <= {one.arg for one in part.args.args}
                        and "stops_with_run" not in map(ast.unparse, part.decorator_list)):
                    bare.add(item.name)
                    used = {getattr(one, "attr", getattr(one, "id", "")) for one in ast.walk(part)}
                    assert not used & asks, (item.name, used & asks)
    assert bare == {"FlowAdapter", "VerilatorAdapter", "IcarusAdapter", "RtlLintAdapter",
                    "SignoffAdapter"}


async def test_nobody_asks_again_when_the_service_ends(monkeypatch):
    linux = Linux(silent={"cace --version": 9})
    monkeypatch.setattr(linux, "questions_ended", lambda since: True)
    with a_person_started():
        assert (await SuiteRuntime(linux).tool_answer("cace")).state == "no_answer"
    assert linux.asked.count("cace --version") == 1


# ------------------------------------------------------------------------- words of single places


@pytest.mark.parametrize("linux, words", [
    (dict(silent={"xschem --version": 9}), "Xschem gave no answer. Linux may be busy. Try again."),
    (dict(gone={"xschem"}), "Xschem was not found. Install it from Setup and health.")])
async def test_the_picture_of_a_drawing_says_why_there_is_none(linux, words, tmp_path):
    (tmp_path / "a.sch").write_text("v {}", encoding="utf-8")
    inside = SimpleNamespace(_inside_root=lambda root, path: Path(root) / path)
    with pytest.raises(SheetNotDrawn) as told:
        await render(SuiteRuntime(Linux(**linux)), inside, str(tmp_path), "a.sch")
    assert str(told.value) == words


async def test_the_list_of_kits_says_that_linux_is_silent(monkeypatch):
    """The window shows the reason with "Try again", and no list in which every kit is missing."""
    async def fails(self, command):
        return ERROR

    monkeypatch.setattr(Linux, "_read", fails)
    with pytest.raises(Exception, match="Linux gave no answer") as told:
        await pdks.installations(Linux())
    assert told.value.status_code == 503


def test_the_way_to_a_kit_needs_only_the_installed_program():
    """No file of the source tree: the installed program shows none. What the sentences name is in
    the window."""
    window = DAEMON.parents[1] / "app" / "src"
    for node in pdks.NODES.values():
        for label in ("", "compiled model x.osdi"):
            words = pdks.install_hint(node, label)
            assert ".sh" not in words and "docs/" not in words
    panel = (window / "components" / "ProcessNodesPanel.tsx").read_text(encoding="utf-8")
    assert "All details" in panel and "How to install" in panel
    pages = (window / "ide" / "docs.ts").read_text(encoding="utf-8")
    reader = (window / "components" / "DocsReader.tsx").read_text(encoding="utf-8")
    commands = (window / "ide" / "commands.ts").read_text(encoding="utf-8")
    assert '"Process nodes (PDKs)"' in pages and '"All pages"' in reader
    assert '"First run guide"' in commands and '"Process nodes (PDKs)…"' in commands
