"""When Linux may be asleep, one small question goes first and all others wait for its answer."""

import asyncio
from types import SimpleNamespace

import pytest
from nanomuckd.models import RuntimeStatus
from nanomuckd.runtime import wsl
from nanomuckd.runtime.base import NoAnswer, ProcessResult


class Linux:
    """Starts of wsl.exe. ``true`` is answered as the test says, everything else at once, except
    a program of which ``silent`` says how many of its starts give no answer."""

    def __init__(self, *answers: bool) -> None:
        self.answers, self.asked, self.ended = list(answers), [], 0
        self.code, self.time, self.silent = 0, 0.05, {}
        self.refused: OSError | None = None    # what Windows says to the start of ``true``

    async def start(self, *command: str, **_: object) -> SimpleNamespace:
        words = " ".join(command[command.index("--exec") + 1:])
        self.asked.append(words)
        if words == "true" and self.refused:
            raise self.refused
        done, process = asyncio.Event(), SimpleNamespace(pid=0, returncode=None)
        loop = asyncio.get_running_loop()

        def end(code: int) -> None:
            process.returncode = code
            loop.call_soon_threadsafe(done.set)    # the end of the service is in another thread

        def kill() -> None:
            self.ended += 1
            end(1)

        async def wait() -> int:
            await done.wait()
            return process.returncode

        async def communicate() -> tuple[bytes, None]:
            return b"5.0" if await wait() == self.code else b"", None

        process.kill, process.wait, process.communicate = kill, wait, communicate
        tool = words.split()[0]
        if left := self.silent.get(tool, 0):
            self.silent[tool] = left - 1
        elif words != "true" or not self.answers or self.answers.pop(0):
            loop.call_later(self.time, end, self.code)
        return process


@pytest.fixture
def linux(monkeypatch):
    def with_answers(*answers: bool, patience: float = 5) -> tuple[Linux, object]:
        monkeypatch.setattr(wsl.FirstQuestion, "FRESH", 8.0)
        monkeypatch.setattr(wsl.FirstQuestion, "PATIENCE", (patience,))
        monkeypatch.setattr(wsl, "first_question", wsl.FirstQuestion())
        found = Linux(*answers)
        monkeypatch.setattr(wsl.asyncio, "create_subprocess_exec", found.start)
        runtime = found.runtime = wsl.WslRuntime("not-installed")
        monkeypatch.setattr(runtime, "status", lambda: RuntimeStatus(
            type="wsl", status="available", detail=""))
        # On the loop of the test, and not in the thread for the questions.
        ask = type(runtime)._capture.__wrapped__
        return found, lambda *words, limit=None: asyncio.create_task(
            ask(runtime, list(words), limit))
    return with_answers


async def test_the_others_wait_for_the_first_answer(linux) -> None:
    found, ask = linux()
    questions = [ask("yosys", "-V") for _ in range(30)]
    await asyncio.sleep(0.02)
    assert found.asked == ["true"], "thirty at once while Linux wakes up can block it"
    assert await asyncio.gather(*questions) == [(0, "5.0")] * 30
    assert found.asked == ["true", *["yosys -V"] * 30]
    # Linux has just answered: the next one goes at once.
    assert await ask("magic", "--version") == (0, "5.0")
    assert found.asked[-1] == "magic --version" and found.asked.count("true") == 1


async def test_a_first_question_without_an_answer_is_ended_and_asked_again(linux) -> None:
    found, ask = linux(False, False, patience=0.1)
    assert await asyncio.wait_for(ask("yosys", "-V"), 5) == (0, "5.0")
    assert found.asked == ["true", "true", "true", "yosys -V"] and found.ended == 2
    assert not wsl._open


async def test_after_a_rest_it_goes_first_again(linux, monkeypatch) -> None:
    found, ask = linux()
    await ask("yosys", "-V")
    monkeypatch.setattr(wsl.FirstQuestion, "FRESH", 0.0)
    await ask("yosys", "-V")
    assert found.asked == ["true", "yosys -V"] * 2


async def test_an_error_is_an_answer_too(linux) -> None:
    # ``test -f`` on a file that is not there, or a PC without the Linux part.
    found, ask = linux()
    found.code = 1
    for _ in range(3):
        assert await ask("test", "-f", "/no") == (1, "5.0")
    assert found.asked == ["true", *["test -f /no"] * 3]


async def test_a_question_that_was_ended_is_no_answer(linux, monkeypatch) -> None:
    found, ask = linux()
    await ask("yosys", "-V")
    monkeypatch.setattr(wsl.FirstQuestion, "FRESH", 0.0)
    question = ask("yosys", "-V")
    await asyncio.sleep(0.08)
    assert found.asked[-1] == "yosys -V" and not question.done()
    wsl.end_questions()
    await question
    monkeypatch.setattr(wsl.FirstQuestion, "FRESH", 0.05)
    await asyncio.sleep(0.06)
    await ask("yosys", "-V")
    assert found.asked == ["true", "yosys -V"] * 3


async def test_a_stop_ends_the_waiting_for_the_first_answer(linux) -> None:
    found, ask = linux(False)
    questions = [ask("yosys", "-V"), ask("magic", "--version", limit=50)]
    await asyncio.sleep(0.05)
    assert wsl.end_questions() == 1
    assert await asyncio.wait_for(asyncio.gather(*questions), 5) == [(-1, "")] * 2
    assert found.asked == ["true"] and not wsl._open
    assert await ask("yosys", "-V") == (0, "5.0"), "a new one is asked as ever"


async def test_one_that_gives_up_does_not_end_the_question_of_the_others(linux) -> None:
    found, ask = linux(False, patience=0.4)
    short, long = ask("command", limit=0.1), ask("yosys", "-V")
    assert await short == (-1, "")
    assert found.ended == 0
    assert await asyncio.wait_for(long, 5) == (0, "5.0")
    assert found.asked == ["true", "true", "yosys -V"]


# ------------------------------------------------------------- how long an answer counts, and when


def test_an_answer_counts_until_a_build_reads_its_memory_again() -> None:
    from nanomuckd.jobs.flow_manager import FlowJobManager

    every = FlowJobManager(SimpleNamespace(), None, None, []).memory_every
    assert wsl.ANSWER_COUNTS > every, "each reading would start two programs"


def test_the_patience_grows_with_each_try() -> None:
    patience = wsl.FirstQuestion.PATIENCE
    assert len(patience) > 2 and list(patience) == sorted(set(patience))


async def test_the_end_of_a_run_is_an_answer_too(linux, monkeypatch, tmp_path) -> None:
    found, ask = linux()

    async def a_while(*_: object):  # noqa: ANN202
        await asyncio.sleep(0.4)
        yield b"done\n"

    async def said(_: str) -> None:
        return None

    monkeypatch.setattr(wsl, "output_chunks", a_while)
    monkeypatch.setattr(wsl.FirstQuestion, "FRESH", 0.3)
    result = await found.runtime.run(["openroad"], tmp_path, said, asyncio.Event())
    assert result == ProcessResult(0)
    found.asked.clear()
    await ask("yosys", "-V")
    assert found.asked == ["yosys -V"], "Linux has just worked: it is awake"


async def test_after_linux_was_restarted_it_goes_first_again(linux) -> None:
    found, ask = linux()
    found.silent = {"nix": 1}
    question = ask("nix", "develop")
    await ask("yosys", "-V")
    wsl.linux_restarted()
    assert (await asyncio.wait_for(question, 5))[0] != 0, "its program went with Linux"
    found.asked.clear()
    await ask("yosys", "-V")
    assert found.asked == ["true", "yosys -V"]


async def test_nobody_waits_any_more_so_it_is_not_asked_again(linux) -> None:
    found, ask = linux(False, False, False, patience=0.2)
    assert await ask("yosys", "-V", limit=0.1) == (-1, "")
    await asyncio.sleep(0.5)
    assert found.asked == ["true"] and found.ended == 1 and not wsl._open
    assert await asyncio.wait_for(ask("yosys", "-V"), 5) == (0, "5.0"), "somebody new asks on"


async def test_when_it_cannot_start_the_others_go_on_their_own(linux) -> None:
    found, ask = linux()
    found.refused = OSError(8, "Not enough memory resources are available")
    both = await asyncio.gather(ask("yosys", "-V"), ask("magic", "--version"))
    assert both == [(0, "5.0")] * 2
    assert sorted(found.asked) == ["magic --version", "true", "yosys -V"]


async def test_a_limit_is_the_limit_of_the_whole_question(linux) -> None:
    found, ask = linux()
    found.time, found.silent = 0.4, {"yosys": 1}
    began = asyncio.get_running_loop().time()
    assert await ask("yosys", "-V", limit=0.5) == (-1, "")
    assert asyncio.get_running_loop().time() - began < 0.8
    assert found.asked == ["true", "yosys -V"] and not wsl._open


# ------------------------------------------------------------------- a later one without an answer


@pytest.mark.parametrize("ask", [
    lambda runtime, folder: runtime.path_is_file("/etc/os-release"),
    lambda runtime, folder: runtime.path_is_dir("/etc"),
    lambda runtime, folder: runtime.read_text("/proc/meminfo"),
    lambda runtime, folder: runtime.look(["/etc/os-release"], [], []),
    lambda runtime, folder: runtime._linux_path(folder)],
    ids=["file", "folder", "text", "look", "place"])
async def test_a_question_that_only_reads_is_ended_and_asked_again(
        linux, monkeypatch, tmp_path, ask) -> None:
    found, _ = linux()
    monkeypatch.setattr(wsl, "READ_PATIENCE", (0.1, 0.15))
    found.silent = dict.fromkeys(("test", "head", "sh", "wslpath"), 2)
    assert await asyncio.wait_for(ask(found.runtime, tmp_path), 5) is not None
    questions = [words for words in found.asked if words != "true"]
    assert len(questions) == 3 and len(set(questions)) == 1 and found.ended == 2
    assert not wsl._open


async def test_a_stop_ends_a_question_that_only_reads_for_good(linux, monkeypatch) -> None:
    found, _ = linux()
    monkeypatch.setattr(wsl, "READ_PATIENCE", (30,))
    found.silent = {"test": 9}
    question = asyncio.create_task(found.runtime.path_is_file("/etc/os-release"))
    await asyncio.sleep(0.3)
    wsl.end_questions()
    with pytest.raises(NoAnswer):          # Windows gives an ended program the code of a "no"
        await asyncio.wait_for(question, 5)
    assert found.asked == ["true", "test -f /etc/os-release"]


async def test_a_question_to_a_tool_is_never_ended_or_repeated(linux, monkeypatch) -> None:
    """It may be a first ``nix develop`` that builds the environment of the tool."""
    monkeypatch.delenv("NANOMUCK_NIX_OFFLINE_READS", raising=False)
    found, _ = linux(patience=0.1)
    monkeypatch.setattr(wsl, "READ_PATIENCE", (0.1,))
    found.silent = {"yosys": 9}
    with pytest.raises(TimeoutError):
        await asyncio.wait_for(found.runtime.tool_version("yosys"), 0.6)
    assert found.ended == 0 and [words.split()[0] for words in found.asked] == ["true", "yosys"]
    # Whoever asked has gone. The program goes on, and the end of the service can still end it.
    assert len(wsl._open) == 1
    assert wsl.end_questions() == 1 and found.ended == 1
    until = asyncio.get_running_loop().time() + 5
    while wsl._open and asyncio.get_running_loop().time() < until:
        await asyncio.sleep(0.01)
    assert not wsl._open


async def test_a_run_can_be_stopped_while_linux_does_not_answer(linux, tmp_path) -> None:
    found, _ = linux()
    found.silent = {"wslpath": 9}
    cancel = asyncio.Event()

    async def said(line: str) -> None:
        pytest.fail(line)

    run = asyncio.create_task(found.runtime.run(["openroad"], tmp_path, said, cancel))
    await asyncio.sleep(0.3)
    assert not run.done()
    cancel.set()
    assert await asyncio.wait_for(run, 5) == ProcessResult(-1, cancelled=True)
    assert not any("openroad" in words for words in found.asked)
