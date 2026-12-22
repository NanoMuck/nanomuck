"""The release pair (checklist UPD-1): the app and this service are one release.

NanoMuck is two programs in one installer: the app (the desktop shell with its window) and this
background service. They talk through an API that may change between releases, so a window must
not silently drive a service of another release. Three pieces make that checkable:

* ``GET /api/v1/health`` carries a ``release`` block: the release this service belongs to, its
  revision, its API version and the range of shell releases it works with (``ShellRange``);
* ``GET /api/v1/updates/pair`` lets the window say which release and build it is and answers with a
  verdict: ``match``, ``compatible``, ``restart``, ``repair`` or ``unknown``;
* the shell compares its own version with the service on the port (src-tauri/src/updates.rs).

The comparison of the two builds is the readiness report's ``app`` component
(``nanomuckd.readiness.app_component``), reused as it is, so the two screens can never disagree
about whether the window and the service are the same build; this module adds what readiness does
not know: the compatible range and whether an update was applied after this service started.

Policy. Until 1.0 (and for every pre-release) a window works only with the service of exactly its
own release (``exact``). From 1.0 a window works with any service of the same major and minor
release (``minor``). ``restart`` means an update was applied after this service started and the
window already is the new release: quitting NanoMuck completely and starting it again finishes
the update. ``repair`` means the two do not match and no update explains it: reinstall.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Literal

from pydantic import BaseModel, Field

from nanomuckd import __version__, readiness
from nanomuckd.models import HealthResponse

API_VERSION = 1

Policy = Literal["exact", "minor"]
PairState = Literal["match", "compatible", "restart", "repair", "unknown"]

# Semantic Versioning 2.0.0, section 2: three numbers, optional pre-release, optional build.
_IDENTIFIER = r"(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)"
SEMVER = re.compile(
    rf"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)"
    rf"(?:-({_IDENTIFIER}(?:\.{_IDENTIFIER})*))?"
    rf"(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$"
)


@dataclass(frozen=True)
class Version:
    major: int
    minor: int
    patch: int
    pre: tuple[int | str, ...]

    @classmethod
    def parse(cls, text: str | None) -> Version | None:
        """A version in the form NanoMuck uses everywhere (``0.4.0-alpha.5``), else ``None``."""
        match = SEMVER.match((text or "").strip())
        if not match:
            return None
        pre = tuple(int(part) if part.isdecimal() else part
                    for part in (match.group(4).split(".") if match.group(4) else ()))
        return cls(int(match.group(1)), int(match.group(2)), int(match.group(3)), pre)

    def key(self) -> tuple:
        """Precedence (SemVer section 11): a release is above its own pre-releases, numeric
        identifiers sort below alphanumeric ones, a longer pre-release is above its prefix. Build
        metadata is not part of it."""
        identifiers = tuple((0, part, "") if isinstance(part, int) else (1, 0, part)
                            for part in self.pre)
        return (self.major, self.minor, self.patch, 0 if self.pre else 1, identifiers)


def compare_versions(first: str | None, second: str | None) -> int | None:
    """-1, 0 or 1; ``None`` when either is not a version NanoMuck knows how to compare."""
    left, right = Version.parse(first), Version.parse(second)
    if left is None or right is None:
        return None
    return (left.key() > right.key()) - (left.key() < right.key())


class ShellRangeModel(BaseModel):
    min: str
    max: str
    policy: Policy


@dataclass(frozen=True)
class ShellRange:
    """The shell releases a service works with. ``max`` may end in ``.*`` (any patch)."""

    min: str
    max: str
    policy: Policy

    def contains(self, version: str | None) -> bool | None:
        """Whether ``version`` is inside the range; ``None`` when it cannot be compared."""
        candidate = Version.parse(version)
        base = Version.parse(self.min)
        if candidate is None or base is None:
            return None
        if self.policy == "exact":
            return candidate.key() == base.key()
        return (candidate.major, candidate.minor) == (base.major, base.minor)

    def model(self) -> ShellRangeModel:
        return ShellRangeModel(min=self.min, max=self.max, policy=self.policy)


def compatible_shell_range(version: str) -> ShellRange:
    """The range of shells that work with a service of this release (see the module docstring)."""
    parsed = Version.parse(version)
    if parsed is None or parsed.pre or parsed.major == 0:
        return ShellRange(version, version, "exact")
    return ShellRange(f"{parsed.major}.{parsed.minor}.0", f"{parsed.major}.{parsed.minor}.*",
                      "minor")


# ------------------------------------------------------------------------------------ health


class ReleaseInfo(BaseModel):
    """What ``GET /api/v1/health`` says about the pair, in one block the shell can read."""

    appVersion: str = Field(description="The app release this service was built to run with.")
    daemonVersion: str
    revision: str
    apiVersion: int
    compatibleShell: ShellRangeModel


class ReleaseHealth(HealthResponse):
    """The health answer plus the ``release`` block (the existing fields are unchanged)."""

    release: ReleaseInfo


def release_info(*, version: str = __version__, revision: str = "unknown",
                 api_version: int = API_VERSION) -> ReleaseInfo:
    # The app and the service are built from one tree and one version (tests/daemon/
    # test_packaging.py keeps every manifest equal), so the app release this service belongs to
    # is its own version. The service cannot see the window: the window reports itself to
    # /api/v1/updates/pair.
    return ReleaseInfo(appVersion=version, daemonVersion=version, revision=revision,
                       apiVersion=api_version,
                       compatibleShell=compatible_shell_range(version).model())


# ------------------------------------------------------------------------------------- pair


class PartInfo(BaseModel):
    version: str | None
    revision: str | None
    reported: bool


class ServiceInfo(BaseModel):
    version: str
    revision: str
    apiVersion: int
    startedAt: datetime | None


class ReadinessEcho(BaseModel):
    """The readiness report's ``app`` component, unchanged (nanomuckd.readiness)."""

    state: str
    summary: str
    detail: str = ""


class PairReport(BaseModel):
    state: PairState
    title: str
    message: str
    nextStep: str
    app: PartInfo
    daemon: ServiceInfo
    compatibleShell: ShellRangeModel
    inRange: bool | None
    readiness: ReadinessEcho
    checkedAt: datetime


TITLES: dict[str, str] = {
    "match": "The window and the background service are the same release",
    "compatible": "The window and the background service are compatible releases",
    "restart": "Restart to finish the update",
    "repair": "Repair the installation",
    "unknown": "The window and the background service were not compared",
}
NEXT_STEPS: dict[str, str] = {
    "match": "Nothing to do.",
    "compatible": ("Nothing is needed. Restart NanoMuck when it suits you so both parts run "
                   "the same release."),
    "restart": ("Quit NanoMuck completely and start it again. The update then finishes; your "
                "projects, results and Linux runtime are not touched. If this message comes "
                "back, restart the computer once: that stops the old background service."),
    "repair": ("Quit NanoMuck completely and start it again. If this message comes back, "
               "restart the computer, and if it still does, install the newest build again: "
               "that replaces the app and the service together and keeps your projects, "
               "results and Linux runtime."),
    "unknown": ("Nothing wrong was seen, but the two were not confirmed to match. Setup readiness "
                "shows the evidence."),
}


def _update_explains(app_version: str | None, applying: tuple[str, datetime] | None,
                     started_at: datetime | None) -> bool:
    """An update to the window's release was applied after this service started."""
    if applying is None or started_at is None or not app_version:
        return False
    version, applied_at = applying
    return compare_versions(version, app_version) == 0 and applied_at >= started_at


def assess_pair(
    *,
    app_version: str | None,
    app_revision: str | None,
    daemon_version: str = __version__,
    daemon_revision: str = "unknown",
    api_version: int = API_VERSION,
    started_at: datetime | None = None,
    applying: tuple[str, datetime] | None = None,
    now: datetime | None = None,
) -> PairReport:
    """Judge the window against this service. ``applying`` is the update the app last started
    installing (version, when); ``started_at`` is when this service started."""
    app_version = (app_version or "").strip() or None
    app_revision = (app_revision or "").strip() or None
    facts = readiness.Facts(
        daemon=readiness.DaemonInfo(version=daemon_version, revision=daemon_revision,
                                    api_version=api_version, uptime_seconds=0.0, python="",
                                    system=""),
        app_version=app_version, app_revision=app_revision,
        runtime=readiness.Outcome(None, "was not read"),
        setup=readiness.Outcome(None, "was not read"), tools=None, pdk=None,
        pdk_id=readiness.DEFAULT_PDK)
    component = readiness.app_component(facts)  # the one comparison of the two builds
    shell_range = compatible_shell_range(daemon_version)
    in_range = shell_range.contains(app_version) if app_version else None
    if component.state == "ready":
        state: PairState = "match"
    elif component.state == "unknown":
        state = "unknown"
    elif in_range and compare_versions(app_version, daemon_version) != 0:
        state = "compatible"
    elif _update_explains(app_version, applying, started_at):
        state = "restart"
    else:
        state = "repair"
    message = component.summary
    if state == "restart":
        message = (f"The update to {app_version} is installed, but the background service that "
                   f"is running is still {daemon_version}.")
    elif state == "compatible":
        message = (f"This window is {app_version} and the background service is "
                   f"{daemon_version}: different releases of one compatible line "
                   f"({shell_range.min} to {shell_range.max}).")
    return PairReport(
        state=state, title=TITLES[state], message=message, nextStep=NEXT_STEPS[state],
        app=PartInfo(version=app_version, revision=app_revision,
                     reported=bool(app_version or app_revision)),
        daemon=ServiceInfo(version=daemon_version, revision=daemon_revision,
                           apiVersion=api_version, startedAt=started_at),
        compatibleShell=shell_range.model(), inRange=in_range,
        readiness=ReadinessEcho(state=component.state, summary=component.summary,
                                detail=component.detail),
        checkedAt=now or datetime.now(UTC))
