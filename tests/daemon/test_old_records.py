"""What the window says about the result of an earlier version, whose record does not name every
file that the run read."""

import time
from datetime import UTC, datetime
from pathlib import Path

import pytest
from nanomuckd.overview import _result
from test_freshness_kinds import (  # noqa: F401 - the fixtures
    earlier,
    project,
    projects,
    put,
    record,
    shown,
    with_settings,
)

BESIDE = ("it is from an earlier version, which did not record every file, and something in the "
          "folder analog/models changed since. Run it again")


@pytest.mark.parametrize("change,reason,why", [
    (lambda root: Path(root, "analog/models/notes.txt").write_text("x"), BESIDE, BESIDE),
    (lambda root: Path(root, "analog/models/load.inc").write_text("* other\n"),
     "design files changed since", "analog/models/load.inc changed since"),
    (lambda root: Path(root, "analog/probe.sym").write_text("v {} \n"),
     "design files changed since", "analog/probe.sym changed since"),
], ids=["a note beside it", "the file", "another file"])
def test_a_new_file_beside_a_watched_one_is_not_called_a_changed_design(
        projects, project, monkeypatch, change, reason, why):  # noqa: F811
    """No file of the design was changed, and a person looked for one that was."""
    put(monkeypatch, project, "analog/cell.sch", shown(".include models/load.inc"))
    Path(project.root, "analog/models").mkdir()
    Path(project.root, "analog/models/load.inc").write_text("* models\n", encoding="utf-8")
    project = with_settings(project, lambda d: (d["analog"].pop("netlist"), d.pop("layout")))
    time.sleep(0.05)
    job = record(projects, project, "analog_simulation") | {
        "status": "succeeded", "createdAt": datetime.now(UTC).isoformat()}
    job = earlier(job, projects.input_fingerprint(project))
    time.sleep(0.05)
    change(project.root)
    row = _result(job, "analog_simulation", project.descriptor,
                  projects.input_fingerprint(project), Path(project.root))
    assert (row["state"], row["staleReason"]) == ("stale", reason)
    assert row["detail"].endswith(f" Out of date: {why}.")
