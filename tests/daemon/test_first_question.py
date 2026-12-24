"""When Linux may be asleep, one small question goes first and all others wait for its answer."""

import asyncio
from types import SimpleNamespace

import pytest
from nanomuckd.runtime import wsl


class Linux:
    """Starts of wsl.exe. ``true`` is answered as the test says, everything else at once."""

    def __init__(self, *answers: bool) -> None:
        self.answers, self.asked, self.ended = list(answers), [], 0
        self.code = 0

    async def start(self, *command: str, **_: object) -> SimpleNamespace:
        words = " ".join(command[command.index("--exec") + 1:])
        self.asked.append(words)
        done, process = asyncio.Event(), SimpleNamespace(pid=0, returncode=None)

        def end(code: int) -> None:
            process.returncode = code
            done.set()

        def kill() -> None:
            self.ended += 1
            end(1)

        async def wait() -> int:
            await done.wait()
            return process.returncode

        async def communicate() -> tuple[bytes, None]:
            await wait()
            return b"5.0", None

        process.kill, process.wait, process.communicate = kill, wait, communicate
        if words != "true" or not self.answers or self.answers.pop(0):
            asyncio.get_running_loop().call_later(0.05, end, self.code)
        return process


@pytest.fixture
def linux(monkeypatch):
    def with_answers(*answers: bool, patience: float = 5) -> tuple[Linux, object]:
        monkeypatch.setattr(wsl.FirstQuestion, "FRESH", 8.0)
        monkeypatch.setattr(wsl.FirstQuestion, "PATIENCE", (patience,))
        monkeypatch.setattr(wsl, "first_question", wsl.FirstQuestion())
        found = Linux(*answers)
        monkeypatch.setattr(wsl.asyncio, "create_subprocess_exec", found.start)
        runtime = wsl.WslRuntime("not-installed")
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
