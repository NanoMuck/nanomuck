from __future__ import annotations

import asyncio
import re
from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any

from nanomuckd.failures import Reason
from nanomuckd.models import FlowAdapterStatus, Job, ProjectInfo

# What a build does after the last step of its tool, and since when. FlowPanel.tsx (doingNow)
# looks for these words too.
NOW = "[nanomuck] Now: "
NOW_LINE = re.compile(re.escape(NOW) + r"(?P<text>.+) Since (?P<since>\S+Z)\.")


def now_line(doing: str) -> str:
    """The line in the log before a check that can take minutes."""
    return f"{NOW}{doing} Since {datetime.now(UTC):%Y-%m-%dT%H:%M:%SZ}."


def doing_now(job: dict[str, Any]) -> dict[str, str] | None:
    """What a saved build that runs does now, by the last such line of its log."""
    if job.get("status") != "running":
        return None
    said = (NOW_LINE.fullmatch(line) for line in reversed(job.get("logs") or []))
    found = next((one for one in said if one), None)
    return found.groupdict() if found else None


class FlowFailed(RuntimeError):
    def __init__(self, message: str, *, stage: str = "queued", category: str = "unknown",
                 reason: Reason | None = None, code: str | None = None) -> None:
        super().__init__(message)
        self.stage = stage
        self.category = category
        self.reason = reason
        self.code = code  # "librelane-exit-2": the tool itself ended with an error


def cannot_start(status: FlowAdapterStatus) -> FlowFailed:
    """The refusal of a build whose flow is not available. A tool that gave no answer is not
    missing: then the runtime is in the way."""
    return FlowFailed(status.detail, category=(
        "runtime" if getattr(status, "state", None) == "no_answer" else
        "pdk" if status.toolAvailable else "missing_dependency"))


class FlowAdapter(ABC):
    id: str
    name: str

    @abstractmethod
    async def probe(self, pdk: str, scl: str) -> FlowAdapterStatus:
        """Report tool and PDK readiness without changing the host."""

    @abstractmethod
    async def run(
        self,
        job: Job,
        project: ProjectInfo,
        cancel: asyncio.Event,
        on_stage: Callable[[str, str], Awaitable[None]],
        on_log: Callable[[str], Awaitable[None]],
    ) -> None:
        """Run a real flow and mutate the supplied job with confirmed outputs."""
