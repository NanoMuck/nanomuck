"""The update routes, as an APIRouter the daemon app includes (checklist UPD-1 to UPD-3).

    app.include_router(build_router(ActivityMonitor(manager_sources(...)), started_at=started_at))

Routes (docs/UPDATES.md has the shapes and the reasoning):

* ``GET  /api/v1/activity``: ``{idle, reasons: [{kind, id, summary}], checkedAt}``, read from the
  managers now. ``idle`` is true only when nothing runs and every source was read.
* ``GET  /api/v1/updates/pair``: the window reports its release (``appVersion``,
  ``appRevision``); the answer is ``match``, ``compatible``, ``restart``, ``repair`` or
  ``unknown``.
* ``GET  /api/v1/updates/settings``: the user-level settings, the last check and where they are
  stored. Settings come first in the answer: the desktop shell reads ``mode`` from it.
* ``PUT  /api/v1/updates/settings``: change ``mode`` and/or ``channel`` (partial).
* ``POST /api/v1/updates/last-check``: the app records how its last check went.
* ``POST /api/v1/updates/applying``: the app records the update it is about to install.
* ``POST /api/v1/updates/applying/clear``: ... and that it did not (POST, not DELETE: the window
  is another origin and only GET, POST and PUT pass the CORS layer).

The service never contacts an update server; it stores settings and answers questions.
"""

from __future__ import annotations

import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Query

from nanomuckd import __version__, build_info
from nanomuckd.updates import compat
from nanomuckd.updates.activity import ActivityMonitor, ActivityReport
from nanomuckd.updates.policy import (
    ApplyingRecord,
    CheckRecord,
    SettingsPatch,
    StoredUpdates,
    UpdateStore,
)


class UpdatesRouter(APIRouter):
    monitor: ActivityMonitor
    store: UpdateStore


def build_router(
    monitor: ActivityMonitor,
    store: UpdateStore | None = None,
    *,
    version: str = __version__,
    revision: Callable[[], str] = build_info.revision,
    api_version: int = compat.API_VERSION,
    started_at: float | None = None,
    clock: Callable[[], float] = time.monotonic,
    now: Callable[[], datetime] = lambda: datetime.now(UTC),
) -> UpdatesRouter:
    router = UpdatesRouter()
    router.monitor = monitor
    router.store = store = store or UpdateStore()
    began = started_at if started_at is not None else clock()

    @router.get("/api/v1/activity", response_model=ActivityReport)
    async def activity() -> ActivityReport:
        # Not a thread-pool route: the managers are changed by the event loop, and reading them
        # from this loop sees one consistent moment.
        return monitor.report()

    @router.get("/api/v1/updates/pair", response_model=compat.PairReport)
    def pair(
        appVersion: str | None = Query(None, max_length=64),
        appRevision: str | None = Query(None, max_length=64),
    ) -> compat.PairReport:
        moment = now()
        started = moment - timedelta(seconds=max(0.0, clock() - began))
        applying = store.read().applying
        return compat.assess_pair(
            app_version=appVersion, app_revision=appRevision, daemon_version=version,
            daemon_revision=revision(), api_version=api_version, started_at=started,
            applying=(applying.version, applying.at) if applying else None, now=moment)

    @router.get("/api/v1/updates/settings", response_model=StoredUpdates)
    def read_settings() -> StoredUpdates:
        return store.read()

    @router.put("/api/v1/updates/settings", response_model=StoredUpdates)
    def change_settings(patch: SettingsPatch) -> StoredUpdates:
        return store.update_settings(patch)

    @router.post("/api/v1/updates/last-check", response_model=StoredUpdates)
    def record_check(record: CheckRecord) -> StoredUpdates:
        return store.record_check(record)

    @router.post("/api/v1/updates/applying", response_model=StoredUpdates)
    def record_applying(record: ApplyingRecord) -> StoredUpdates:
        return store.record_applying(record)

    @router.post("/api/v1/updates/applying/clear", response_model=StoredUpdates)
    def clear_applying() -> StoredUpdates:
        return store.clear_applying()

    return router
