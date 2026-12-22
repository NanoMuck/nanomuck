"""HTTP routes of the toolchain model, as an APIRouter the daemon app includes.

    from nanomuckd.toolchains.api import build_router
    app.include_router(build_router(runtime, projects, project_busy=...))

Routes (``descriptorPath`` is the project file; docs/TOOLCHAIN_PINNING.md has the shapes):

* ``GET  /api/v1/toolchains[?refresh=true]``: the manifests this app knows (and the invalid ones
  with their exact problems), the toolchain installed in the runtime, and which manifest it
  matches exactly (the default bundle for new pins).
* ``GET  /api/v1/projects/lock?descriptorPath=``: the state of the project's pin: ``unpinned``,
  ``pinned-matches``, ``pinned-mismatch``, ``pinned-unavailable`` or ``invalid``, with the exact
  versions on both sides and the recovery options. Opening a project never writes a lock.
* ``POST /api/v1/projects/lock``: the explicit pin or migration. Refused while runs are active;
  writes ``nanomuck.lock.json`` atomically and touches no other file.
* ``POST /api/v1/projects/lock/custom-run``: allow the next refused run of the project to start
  once as a custom combination (recorded custom and unverified).

Channels and the staged install (TC-3, TC-4; ``staging.py`` has the engine):

* ``GET  /api/v1/toolchains/channels``: LTS, Preview and Custom with their bundles (tested, signed,
  installed, active, compatible, and why a button is disabled), the installed bundles, the active
  one, the previous one and the last known good, the install in progress or left over.
* ``POST /api/v1/toolchains/install {bundleId, activate?, allowUnverified?, appVersion?}``: start
  the staged install as a job of kind ``toolchain_install`` (202), or refuse (409, 404, 501).
* ``POST /api/v1/toolchains/activate {bundleId, appVersion?}``: make an installed or staged bundle
  the active one; refused while anything runs.
* ``POST /api/v1/toolchains/restore {}``: put the last known good bundle back.
* ``POST /api/v1/toolchains/custom/verdict {baseBundleId, overrides}``: what a bundle with your own
  tool versions amounts to (read-only).

A refusal answers ``{detail, code, reasons}``; ``detail`` is the sentence to show. The real backend
of this release only reads: install and activate answer 501 (``not-available``).
"""

from __future__ import annotations

from collections.abc import Callable, MutableMapping
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from nanomuckd.events import EventHub
from nanomuckd.models import Job, ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.toolchains.backend import (
    InstallBackend,
    NotAvailable,
    WslRuntimeBackend,
)
from nanomuckd.toolchains.channels import BundleFeed, DirectoryFeed
from nanomuckd.toolchains.installed import InstalledToolchain
from nanomuckd.toolchains.lock import LockConflict, LockError, UnknownBundle
from nanomuckd.toolchains.manifest import manifest_directories
from nanomuckd.toolchains.resolve import EnvironmentResolver
from nanomuckd.toolchains.signing import TrustedKeys
from nanomuckd.toolchains.staging import ChangeRefused, ToolchainManager, sentence

BUNDLE_ID = r"^[a-z0-9][a-z0-9._-]{0,63}$"
VERSION_TEXT = r"^[A-Za-z0-9][A-Za-z0-9 ._+-]{0,79}$"


class PinRequest(BaseModel):
    """Pin or migrate a project. ``bundleId`` omitted means the bundle the installed toolchain
    matches. ``expectedLockSha256`` is the ``lockSha256`` of the state the caller looked at
    (``"absent"``: the caller saw no lock); a lock that changed since is refused."""

    model_config = ConfigDict(extra="forbid")
    descriptorPath: str
    bundleId: str | None = Field(default=None, pattern=r"^[a-z0-9][a-z0-9._-]{0,63}$")
    expectedLockSha256: str | None = Field(default=None, pattern=r"^([0-9a-f]{64}|absent)$")
    replaceInvalid: bool = False
    createdByApp: str | None = Field(default=None, pattern=r"^[A-Za-z0-9][A-Za-z0-9 ._+-]{0,79}$")


class CustomRunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    descriptorPath: str


class InstallRequest(BaseModel):
    """Install a bundle. ``activate`` false stops after the checks (the bundle waits, verified, to
    be activated); ``allowUnverified`` is the explicit Custom opt-in for an unsigned bundle;
    ``appVersion`` is the window's own version, for the ranges a manifest asks for."""

    model_config = ConfigDict(extra="forbid")
    bundleId: str = Field(pattern=BUNDLE_ID)
    activate: bool = True
    allowUnverified: bool = False
    appVersion: str | None = Field(default=None, pattern=VERSION_TEXT)


class ActivateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    bundleId: str = Field(pattern=BUNDLE_ID)
    appVersion: str | None = Field(default=None, pattern=VERSION_TEXT)


class RestoreRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")


class VerdictRequest(BaseModel):
    """A bundle (``baseBundleId``) with the user's own versions of some tools."""

    model_config = ConfigDict(extra="forbid")
    baseBundleId: str | None = Field(default=None, pattern=BUNDLE_ID)
    overrides: dict[str, str] = Field(default_factory=dict, max_length=32)


class ToolchainRouter(APIRouter):
    """The router plus the resolver it created, which the run managers share, and the install
    engine (``manager``), which the job list and the resolver use."""

    resolver: EnvironmentResolver
    manager: ToolchainManager


def build_router(runtime: Any, projects: ProjectService, *,
                 project_busy: Callable[[str], bool] | None = None,
                 resolver: EnvironmentResolver | None = None,
                 manager: ToolchainManager | None = None, events: EventHub | None = None,
                 job_registry: MutableMapping[str, Any] | None = None,
                 activity: Callable[[], list[str]] | None = None, home: Path | None = None,
                 backend: InstallBackend | None = None, feed: BundleFeed | None = None,
                 keys: TrustedKeys | None = None) -> ToolchainRouter:
    router = ToolchainRouter()
    router.resolver = resolver or EnvironmentResolver(runtime, projects)

    async def detect() -> InstalledToolchain:
        return (await router.resolver.installed(None))[0]

    # The engine. With no backend given it is the real one of this release, which only reads (the
    # toolchain the runtime has, through the detection above) and refuses to install or activate.
    router.manager = manager or ToolchainManager(
        backend or WslRuntimeBackend(detect, router.resolver.manifest_set),
        feed or DirectoryFeed(*manifest_directories()), home=home, keys=keys, activity=activity,
        events=events)
    if router.resolver.bundles is None:
        router.resolver.bundles = router.manager
    if job_registry is not None:
        job_registry["toolchain"] = router.manager.jobs

    def open_project(descriptor_path: str) -> ProjectInfo:
        try:
            return projects.open(descriptor_path)
        except (ProjectError, OSError) as error:
            raise HTTPException(status_code=400, detail=str(error)) from error

    @router.get("/api/v1/toolchains")
    async def toolchains(refresh: bool = Query(default=False)) -> dict[str, Any]:
        """Known bundles, the installed toolchain and the bundle it matches exactly."""
        return await router.resolver.toolchains(refresh=refresh)

    @router.get("/api/v1/projects/lock")
    async def project_lock(descriptorPath: str = Query(),
                           refresh: bool = Query(default=False)) -> dict[str, Any]:
        """The state of the project's pin, both sides' exact versions and the recovery options."""
        return await router.resolver.lock_status(open_project(descriptorPath), refresh=refresh)

    @router.post("/api/v1/projects/lock")
    async def pin_project(request: PinRequest) -> dict[str, Any]:
        """Pin (or migrate) the project to a bundle. Writes only nanomuck.lock.json."""
        project = open_project(request.descriptorPath)
        if project_busy is not None and project_busy(project.root):
            raise HTTPException(
                status_code=409,
                detail="Wait for this project's active runs before changing its toolchain pin.")
        try:
            return await router.resolver.pin(
                project, request.bundleId, expected_lock_sha256=request.expectedLockSha256,
                replace_invalid=request.replaceInvalid, app=request.createdByApp)
        except UnknownBundle as error:
            raise HTTPException(status_code=404, detail=str(error)) from error
        except LockConflict as error:
            raise HTTPException(status_code=409, detail=str(error)) from error
        except (LockError, ProjectError, OSError) as error:
            raise HTTPException(status_code=400, detail=str(error)) from error

    @router.post("/api/v1/projects/lock/custom-run")
    async def allow_custom_run(request: CustomRunRequest) -> dict[str, Any]:
        """Allow the next refused run of this project to start once as a custom combination."""
        return router.resolver.allow_custom_once(open_project(request.descriptorPath))

    # --- channels and the staged install (TC-3, TC-4) --------------------------------------

    def refusal(error: ChangeRefused) -> JSONResponse:
        return JSONResponse(status_code=error.status, content={
            "detail": error.message, "code": error.code, "reasons": error.reasons})

    def unavailable(error: NotAvailable) -> JSONResponse:
        return JSONResponse(status_code=501, content={
            "detail": sentence(str(error)), "code": "not-available", "reasons": []})

    def unknown(error: UnknownBundle) -> JSONResponse:
        return JSONResponse(status_code=404, content={
            "detail": str(error), "code": "unknown-bundle", "reasons": []})

    @router.get("/api/v1/toolchains/channels")
    async def channels(appVersion: str | None = Query(default=None, pattern=VERSION_TEXT)
                       ) -> dict[str, Any]:
        """LTS, Preview and Custom with their bundles, the installed and the active bundle, the
        last known good and the install in progress. Reads only."""
        return await router.manager.channels_report(appVersion)

    @router.post("/api/v1/toolchains/install", status_code=202, response_model=Job)
    async def install(request: InstallRequest) -> Any:
        """Install a bundle as a job (progress, cancel through ``/api/v1/jobs/{id}/cancel``).
        Everything that can be refused is refused here, before a byte is downloaded."""
        try:
            return await router.manager.install(
                request.bundleId, activate=request.activate,
                allow_unverified=request.allowUnverified, app_version=request.appVersion)
        except ChangeRefused as error:
            return refusal(error)
        except NotAvailable as error:
            return unavailable(error)
        except UnknownBundle as error:
            return unknown(error)

    @router.post("/api/v1/toolchains/activate")
    async def activate(request: ActivateRequest) -> Any:
        """Make an installed (or staged) bundle the active one. Nothing is changed while anything
        runs, or when the bundle fails its checks."""
        try:
            action = await router.manager.activate(request.bundleId,
                                                   app_version=request.appVersion)
        except ChangeRefused as error:
            return refusal(error)
        except NotAvailable as error:
            return unavailable(error)
        except UnknownBundle as error:
            return unknown(error)
        return {"action": action, "channels": await router.manager.channels_report(
            request.appVersion)}

    @router.post("/api/v1/toolchains/restore")
    async def restore(request: RestoreRequest) -> Any:
        """Put the last known good bundle back."""
        try:
            action = await router.manager.restore()
        except ChangeRefused as error:
            return refusal(error)
        except NotAvailable as error:
            return unavailable(error)
        return {"action": action, "channels": await router.manager.channels_report()}

    @router.post("/api/v1/toolchains/custom/verdict")
    async def custom_verdict(request: VerdictRequest) -> Any:
        """The verdict on a bundle with your own tool versions: verified combination or custom
        combination (unverified). Changes nothing."""
        try:
            return await router.manager.custom_verdict(request.baseBundleId, request.overrides)
        except UnknownBundle as error:
            return unknown(error)

    return router
