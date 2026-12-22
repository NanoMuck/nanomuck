"""What the MNT workbench saved, in the project overview: also without a process profile."""

import json
from pathlib import Path

from nanomuckd.projects import ProjectService
from test_mnt_api import make


def read(main, path: str) -> dict:
    return main.get("/api/v1/projects/overview", params={"descriptorPath": path}).json()


def test_a_saved_process_is_the_target_of_the_project(tmp_path: Path) -> None:
    main, api, path, _ = make(tmp_path)
    assert read(main, path)["target"]["kind"] == "none"
    assert read(main, path)["mnt"] is None
    body = {"descriptorPath": path, "template": "thin-film-resistor"}
    process = api.post("/api/v1/mnt/process", json=body).json()["process"]
    found = read(main, path)
    assert found["target"] == {
        "kind": "microfabrication", "title": process["name"],
        "detail": "Exploratory—not approved for fabrication", "action": "tools.microfabrication"}
    assert found["mnt"] == {"process": {
        "name": process["name"], "revision": process["revision"], "steps": len(process["steps"])}}
    assert [row["kind"] for row in found["results"]] == []  # nothing was exported


def test_a_mask_export_without_a_profile_has_a_card(tmp_path: Path) -> None:
    main, api, path, _ = make(tmp_path)
    query = {"descriptorPath": path}
    doc = api.get("/api/v1/mnt/masks", params=query).json()["maskset"]
    doc["name"] = "Two bars"
    doc["drawn"] = [{"layer": "m1", "polygons": [[[0, 0], [4, 0], [4, 100], [0, 100]]]}]
    saved = api.put("/api/v1/mnt/masks", json={**query, "maskset": doc}).json()
    done = api.post("/api/v1/mnt/masks/export",
                    json={**query, "expectedSha256": saved["sha256"]}).json()
    found = read(main, path)
    [card] = found["results"]
    assert (card["kind"], card["job"], card["state"]) == ("microfabrication", done["id"], "review")
    assert card["detail"] == ("The mask file is written and read back. No rules were checked: this "
                              "mask set has none. Not approved for fabrication.")
    assert found["target"]["title"] == "Two bars"
    assert found["mnt"] == {"masks": {"name": "Two bars", "revision": "0.1.0", "devices": 0}}
    assert not found["counts"]["error"]


def test_a_damaged_file_of_the_workbench_is_named_and_stops_nothing(tmp_path: Path) -> None:
    main, api, path, root = make(tmp_path)
    api.post("/api/v1/mnt/process", json={"descriptorPath": path, "template": None})
    for text in ("{", "[]", '{"name": "a", "revision": "1", "steps": 4}', "[" * 100_000):
        (root / "mnt/process.json").write_text(text, encoding="utf-8")
        found = read(main, path)
        assert found["target"]["kind"] == "none" and found["mnt"] is None
        [problem] = [item for item in found["problems"] if item["source"] == "target"]
        assert (problem["severity"], problem["file"], problem["message"]) == (
            "info", "mnt/process.json", "The process of the MNT workbench cannot be read.")


def test_a_chip_project_keeps_its_own_target(tmp_path: Path) -> None:
    main, api, _, _ = make(tmp_path)
    project = main.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Counter", "template": "counter"}).json()
    path = project["descriptorPath"]
    before = read(main, path)["target"]
    api.post("/api/v1/mnt/process", json={"descriptorPath": path, "template": None})
    assert read(main, path)["target"] == before
    assert read(main, path)["mnt"]["process"]["steps"] == 0
    assert json.dumps(ProjectService().open(path).descriptor)  # the project still opens
