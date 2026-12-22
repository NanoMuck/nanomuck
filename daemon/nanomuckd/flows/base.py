from __future__ import annotations

import asyncio
from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable

from nanomuckd.failures import Reason
from nanomuckd.models import FlowAdapterStatus, Job, ProjectInfo


class FlowFailed(RuntimeError):
    def __init__(self, message: str, *, stage: str = "queued", category: str = "unknown",
                 reason: Reason | None = None, code: str | None = None) -> None:
        super().__init__(message)
        self.stage = stage
        self.category = category
        self.reason = reason
        self.code = code  # "librelane-exit-2": the tool itself ended with an error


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
