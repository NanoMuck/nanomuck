from __future__ import annotations

from nanomuckd.flows.base import FlowAdapter


class FlowRegistry:
    def __init__(self) -> None:
        self._adapters: dict[str, FlowAdapter] = {}

    def register(self, adapter: FlowAdapter) -> None:
        if adapter.id in self._adapters:
            raise ValueError(f"Flow adapter already registered: {adapter.id}")
        self._adapters[adapter.id] = adapter

    def get(self, adapter_id: str) -> FlowAdapter | None:
        return self._adapters.get(adapter_id)

    def list(self) -> list[FlowAdapter]:
        return list(self._adapters.values())
