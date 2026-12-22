from __future__ import annotations

import asyncio

from nanomuckd.models import EventEnvelope


class EventHub:
    """Fan-out event broker for connected local clients."""

    def __init__(self) -> None:
        self._subscribers: set[asyncio.Queue[EventEnvelope]] = set()

    def subscribe(self) -> asyncio.Queue[EventEnvelope]:
        queue: asyncio.Queue[EventEnvelope] = asyncio.Queue(maxsize=500)
        self._subscribers.add(queue)
        return queue

    def unsubscribe(self, queue: asyncio.Queue[EventEnvelope]) -> None:
        self._subscribers.discard(queue)

    def count(self) -> int:
        """How many windows listen now."""
        return len(self._subscribers)

    async def publish(self, event: EventEnvelope) -> None:
        for queue in tuple(self._subscribers):
            if queue.full():
                try:
                    queue.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            queue.put_nowait(event)
