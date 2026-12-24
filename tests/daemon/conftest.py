"""Shared test setup.

The daemon refuses requests whose Host header is not a loopback name (a defence against DNS
rebinding, see nanomuckd/trust.py). Starlette's TestClient addresses its requests to the host
name "testserver", so the tests list it as an additional trusted name. Tests of the guard itself
use a loopback base URL or clear this variable.

The tests never reach the managed Linux distribution of the NanoMuck on this PC, not even to ask
about it: they point at a distribution that does not exist, whatever the caller's environment says,
and the services that they start inherit that name. NANOMUCK_NATIVE_TESTS=1 opts in to the real
runtime for the tests marked as native.

The tests never read or write the settings of the NanoMuck on this PC either. The two variables
that lead to them are set for the whole session, whatever the caller's environment says, and the
services that the tests start inherit them.
"""

import atexit
import os
import shutil
import tempfile
from pathlib import Path

import pytest

os.environ.setdefault("NANOMUCK_ALLOWED_HOSTS", "testserver")
# Set before any test module imports the service (app/playwright.config.ts uses the same name).
if os.environ.get("NANOMUCK_NATIVE_TESTS") != "1":
    os.environ["NANOMUCK_WSL_DISTRO"] = "NanoMuck-e2e-not-installed"

SESSION_PROFILE = Path(tempfile.mkdtemp(prefix="nanomuck-tests-")).resolve()
atexit.register(shutil.rmtree, SESSION_PROFILE, ignore_errors=True)
for _name, _folder in (("LOCALAPPDATA", "local"), ("NANOMUCK_SETTINGS_DIR", "settings")):
    (SESSION_PROFILE / _folder).mkdir()
    os.environ[_name] = str(SESSION_PROFILE / _folder)


@pytest.fixture(autouse=os.environ.get("NANOMUCK_NATIVE_TESTS") != "1")
def linux_is_awake(monkeypatch) -> None:
    """The one small question before all others has tests of its own (test_first_question.py)."""
    from nanomuckd.runtime import wsl

    monkeypatch.setattr(wsl.FirstQuestion, "FRESH", float("inf"))
    monkeypatch.setattr(wsl, "first_question", wsl.FirstQuestion())
    wsl.first_question.answered(0.0)
