"""The one way in which a view or a run says whether it can use a tool, and what to do if not.

"Missing" makes a person install something. So only what the Linux side itself says is called that.
A question that failed or came too late is no answer, and the next step is to try again. How often
a run asks before it gives up: ``runtime.base.asked_again``."""

from __future__ import annotations

from collections.abc import Awaitable

from nanomuckd.design_suite import short_version, tool_title
from nanomuckd.models import ToolStatus
from nanomuckd.pdks import Magic
from nanomuckd.runtime.base import NoAnswer, Runtime, ToolAnswer
from nanomuckd.toolchain import TOOL_SENTENCES

NAMES = {"python3": "Python 3", "librelane": "LibreLane"}   # shorter than in Design suite
# The next step when the setup of the Linux runtime does not bring the tool. Every sentence has
# room for twelve words: it also stands on a grey button.
INSTALL = {
    "sta": "Install it in Design suite, under Tool versions.",
    "apt-get": "Without it NanoMuck cannot install a tool version.",
}


def why_not(runtime: Runtime, tool: str, answer: ToolAnswer) -> str:
    """Why the tool cannot be used now, and the next step."""
    name = NAMES.get(tool) or tool_title(tool)
    if answer.state == "missing":
        if runtime.project_wish(tool) == "own program":
            return (f"The program chosen for {name} was not found. Change that under Design "
                    "suite.")
        if (linux := runtime.known_status()).status != "available":
            return f"{linux.detail} {name} cannot start."
        return f"{name} was not found. {INSTALL.get(tool, 'Install it from Setup and health.')}"
    said = TOOL_SENTENCES[answer.state].format(
        name=name, version=f"{name} {short_version(answer.version)}", asked=answer.asked)
    return f"{said} " + (
        "Try again." if answer.state == "no_answer" else "Change that under Design suite.")


async def tool_status(runtime: Runtime, tool: str, ready: str,
                      known: Magic | None = None) -> ToolStatus:
    """The answer of ``probe`` for an adapter with one tool. ``ready``: what is said then.
    ``known``: what ``magic_for`` has asked already."""
    if known and known.version:
        answer = ToolAnswer("ready", known.version)
    else:
        answer = known and known.answer or await runtime.tool_answer(tool)
    return ToolStatus(
        name=tool, available=answer.state == "ready", version=answer.version, state=answer.state,
        asked=answer.asked,
        detail=ready if answer.state == "ready" else why_not(runtime, tool, answer))


async def kit_status(name: str, version: str | None, missing: Awaitable[str | None],
                     ready: str) -> ToolStatus:
    """The same for one that also needs files of a process kit, once its tools are there.
    ``missing``: what of the kit is not there, in words, or None."""
    try:
        trouble = await missing
    except NoAnswer as error:
        return silent(name, error, version)
    return ToolStatus(name=name, available=trouble is None, version=version,
                      state="missing" if trouble else "ready", detail=trouble or ready)


def silent(name: str, error: NoAnswer, version: str | None = None) -> ToolStatus:
    return ToolStatus(name=name, available=False, version=version, state="no_answer",
                      detail=str(error))
