from __future__ import annotations

import json
import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd import __version__
from nanomuckd import app as daemon
from nanomuckd.app import app
from nanomuckd.runtime.setup import WslSetupManager
from nanomuckd.runtime.wsl import WslRuntime

client = TestClient(app)


def test_health_contract() -> None:
    response = client.get("/api/v1/health")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["daemon"] == "nanomuckd"
    assert body["version"] == __version__
    assert body["apiVersion"] == 1
    # "unknown": WSL did not answer in time, as on a busy PC.
    assert body["runtime"]["status"] in {"available", "not_configured", "unsupported", "unknown"}


def test_desktop_project_open_preflight() -> None:
    response = client.options(
        "/api/v1/projects/open",
        headers={
            "Origin": "http://tauri.localhost",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "http://tauri.localhost"

    untrusted = client.options(
        "/api/v1/projects/open",
        headers={
            "Origin": "http://untrusted.localhost",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )
    # The trust boundary (nanomuckd/trust.py) refuses a foreign Origin before the CORS layer
    # would answer 400 "Disallowed CORS origin"; either way the page gets no usable answer.
    assert untrusted.status_code == 403
    assert "access-control-allow-origin" not in untrusted.headers


def test_runtime_setup_status_contract(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    # A setup folder of its own: a record in this PC's profile must not decide the answer.
    monkeypatch.setattr(daemon, "runtime_setup", WslSetupManager(tmp_path))
    response = client.get("/api/v1/runtime/wsl")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] in {"not_started", "ready", "failed", "reboot_required"}
    assert isinstance(body["supported"], bool)
    assert body["distributionName"] == WslRuntime().distribution


@pytest.mark.skipif(os.environ.get("NANOMUCK_NATIVE_TESTS") == "1",
                    reason="The native tests use the real managed runtime")
def test_the_tests_point_at_a_distribution_that_does_not_exist() -> None:
    assert WslRuntime().distribution == "NanoMuck-e2e-not-installed"
    assert daemon.runtime.status().status != "available"


def test_websocket_ready_and_ping() -> None:
    with client.websocket_connect("/ws/v1/events") as websocket:
        ready = websocket.receive_json()
        assert ready["type"] == "connection.ready"
        assert ready["payload"]["protocolVersion"] == 1
        assert ready["timestamp"]
        websocket.send_json({"type": "ping"})
        assert websocket.receive_json()["type"] == "connection.pong"


def test_websocket_rejects_malformed_json_without_crashing() -> None:
    with client.websocket_connect("/ws/v1/events") as websocket:
        assert websocket.receive_json()["type"] == "connection.ready"
        websocket.send_text("not-json")
        assert websocket.receive_json()["type"] == "client.error"
        websocket.send_json({"type": "ping"})
        assert websocket.receive_json()["type"] == "connection.pong"


def test_verilator_probe_contract() -> None:
    response = client.get("/api/v1/tools/verilator")
    assert response.status_code == 200
    assert response.json()["name"] == "verilator"
    assert isinstance(response.json()["available"], bool)


def test_ngspice_probe_contract() -> None:
    response = client.get("/api/v1/tools/ngspice")
    assert response.status_code == 200
    assert response.json()["name"] == "ngspice"
    assert isinstance(response.json()["available"], bool)


def test_yosys_probe_contract() -> None:
    response = client.get("/api/v1/tools/yosys")
    assert response.status_code == 200
    assert response.json()["name"] == "yosys"
    assert isinstance(response.json()["available"], bool)


def test_librelane_probe_and_registry_contract() -> None:
    response = client.get("/api/v1/tools/librelane")
    assert response.status_code == 200
    assert response.json()["id"] == "librelane"
    assert isinstance(response.json()["toolAvailable"], bool)
    assert isinstance(response.json()["pdkAvailable"], bool)

    adapters = client.get("/api/v1/flows/adapters")
    assert adapters.status_code == 200
    assert [adapter["id"] for adapter in adapters.json()] == ["librelane", "orfs"]


def test_create_open_read_and_atomic_write(tmp_path: Path) -> None:
    created = client.post(
        "/api/v1/projects",
        json={"parentPath": str(tmp_path), "name": "My Counter", "template": "counter"},
    )
    assert created.status_code == 201, created.text
    project = created.json()
    root = Path(project["root"])
    descriptor = Path(project["descriptorPath"])
    assert descriptor.name == "My Counter.nanomuck"
    assert project["descriptor"]["name"] == "My Counter"

    files = client.get("/api/v1/projects/files", params={"root": str(root)})
    assert {item["path"] for item in files.json()} >= {"src/counter.sv", "tb/counter_tb.sv"}

    source = client.get(
        "/api/v1/projects/file", params={"root": str(root), "path": "src/counter.sv"}
    )
    assert "module counter" in source.text

    replacement = source.text + "\n// saved\n"
    saved = client.put(
        "/api/v1/projects/file",
        json={"root": str(root), "path": "src/counter.sv", "content": replacement},
    )
    assert saved.status_code == 204
    assert (root / "src" / "counter.sv").read_text(encoding="utf-8") == replacement

    reopened = client.post("/api/v1/projects/open", json={"descriptorPath": str(descriptor)})
    assert reopened.status_code == 200


def test_a_save_never_replaces_text_the_window_has_not_seen(tmp_path: Path) -> None:
    source = tmp_path / "a.sv"

    def save(content: str, expected: str | None, path: str = "a.sv"):  # type: ignore[no-untyped-def]
        return client.put("/api/v1/projects/file", json={
            "root": str(tmp_path), "path": path, "content": content, "expected": expected})

    source.write_bytes(b"\xef\xbb\xbfone\r\ntwo\r\n")
    # A browser drops the byte order mark, and the service gives every line end as \n.
    read = client.get("/api/v1/projects/file", params={"root": str(tmp_path), "path": "a.sv"})
    assert save("mine\n", read.text.removeprefix("\ufeff")).status_code == 204
    assert save("mine\r\nmore\r\n", "mine\n").status_code == 204
    assert save("mine again\n", "mine\r\nmore\r\n").status_code == 204

    source.write_text("an hour of work in another window\n", encoding="utf-8")
    refused = save("x\n", "mine again\n")
    assert refused.status_code == 409
    assert refused.json()["detail"]["code"] == "file_changed"
    assert "Nothing was written" in refused.json()["detail"]["message"]
    assert source.read_text(encoding="utf-8") == "an hour of work in another window\n"
    assert save("x\n", None).status_code == 204  # the person chose their own text
    source.write_bytes(b"\xff\xfe not text")
    assert save("y\n", "x\n").status_code == 409
    source.unlink()
    assert save("y\n", "x\n").status_code == 204


def test_a_project_file_the_settings_wrote_is_not_a_change(tmp_path: Path) -> None:
    created = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Form", "template": "counter"}).json()
    descriptor = {**created["descriptor"], "name": "Zähler"}
    saved = client.put("/api/v1/projects/settings", json={
        "descriptorPath": created["descriptorPath"], "expectedDescriptor": created["descriptor"],
        "descriptor": descriptor})
    assert saved.status_code == 200, saved.text
    shown = json.dumps(descriptor, indent=2, ensure_ascii=False) + "\n"  # as the window writes it
    request = {"root": created["root"], "path": "Form.nanomuck", "content": shown + "\n"}
    write = {**request, "expected": shown}
    assert client.put("/api/v1/projects/file", json=write).status_code == 204
    other = {**request, "expected": shown.replace("Zähler", "Form")}
    assert client.put("/api/v1/projects/file", json=other).status_code == 409


def test_latest_synthesis_can_be_reopened_after_a_restart(tmp_path: Path) -> None:
    empty = client.get("/api/v1/projects/latest-synthesis", params={"root": str(tmp_path)})
    assert empty.json() is None
    netlist = (
        tmp_path
        / ".wafersmith/runs/asic-1/design/runs/asic-1/06-yosys-synthesis/design.nl.v"
    )
    netlist.parent.mkdir(parents=True)
    netlist.write_text("module design; endmodule\n", encoding="utf-8")
    response = client.get("/api/v1/projects/latest-synthesis", params={"root": str(tmp_path)})
    assert response.status_code == 200
    assert response.json()["path"] == netlist.relative_to(tmp_path).as_posix()


def test_latest_synthesis_finds_final_netlist(tmp_path: Path) -> None:
    netlist = tmp_path / ".wafersmith/runs/asic-2/design/runs/asic-2/final/nl/cpu.nl.v"
    netlist.parent.mkdir(parents=True)
    netlist.write_text("module cpu; endmodule\n", encoding="utf-8")
    response = client.get("/api/v1/projects/latest-synthesis", params={"root": str(tmp_path)})
    assert response.status_code == 200
    assert response.json()["path"] == netlist.relative_to(tmp_path).as_posix()


def test_create_analog_template(tmp_path: Path) -> None:
    created = client.post(
        "/api/v1/projects",
        json={"parentPath": str(tmp_path), "name": "RC Lab", "template": "rc-transient"},
    )
    assert created.status_code == 201, created.text
    project = created.json()
    assert project["descriptor"]["analog"]["engine"] == "ngspice"
    assert (Path(project["root"]) / "analog" / "rc_lowpass.cir").is_file()
    assert (Path(project["root"]) / "schematic" / "rc_lowpass.sch").is_file()


def test_create_sky130_layout_template(tmp_path: Path) -> None:
    created = client.post(
        "/api/v1/projects",
        json={"parentPath": str(tmp_path), "name": "Layout Lab", "template": "sky130-inverter"},
    )
    assert created.status_code == 201, created.text
    project = created.json()
    assert project["descriptor"]["layout"]["engine"] == "magic"
    assert project["descriptor"]["layout"]["postLayout"]["rcThresholdMilliohms"] == 0
    assert (Path(project["root"]) / "layout" / "sky130_inv.mag").is_file()
    assert (Path(project["root"]) / "tb" / "inverter.cir").is_file()


@pytest.mark.parametrize("path", ["../outside", "/absolute", "src/../../outside"])
def test_rejects_escaping_project_paths(tmp_path: Path, path: str) -> None:
    root = tmp_path / "project"
    root.mkdir()
    response = client.put(
        "/api/v1/projects/file",
        json={"root": str(root), "path": path, "content": "nope"},
    )
    assert response.status_code == 400


def test_rejects_invalid_descriptor_on_save(tmp_path: Path) -> None:
    root = tmp_path / "project"
    root.mkdir()
    descriptor = root / "broken.sbproj"
    descriptor.write_text(json.dumps({"schemaVersion": 1}), encoding="utf-8")
    response = client.put(
        "/api/v1/projects/file",
        json={"root": str(root), "path": "broken.sbproj", "content": descriptor.read_text()},
    )
    assert response.status_code == 400


def test_ui_mount_is_registered_last_so_api_routes_stay_reachable() -> None:
    """A catch-all mount at "/" shadows every route registered after it."""
    # Newer FastAPI keeps an included router as one lazily expanded entry without a path: it
    # routes only its own paths and falls through, so only real Mounts can shadow what follows.
    mounts = [index for index, route in enumerate(app.routes)
              if route.__class__.__name__ == "Mount"
              or (getattr(route, "path", None) == ""
                  and route.__class__.__name__ != "_IncludedRouter")]
    assert all(index == len(app.routes) - 1 for index in mounts), mounts


def test_tinytapeout_routes_over_http(tmp_path: Path) -> None:
    client = TestClient(app)
    created = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Tile", "template": "tt-counter"})
    assert created.status_code == 201, created.text
    path = created.json()["descriptorPath"]
    status = client.get("/api/v1/targets/tinytapeout", params={"descriptorPath": path})
    assert status.status_code == 200, status.text
    body = status.json()
    assert body["shuttle"] == "ttsky26d" and body["ready"] is False
    assert "assetsError" not in body and body["flowConfig"]["DIE_AREA"] == [0.0, 0.0, 161.0, 111.52]
    assert "Author is empty" in body["infoErrors"]
    refused = client.post("/api/v1/targets/tinytapeout/export", json={"descriptorPath": path})
    assert refused.status_code == 400 and "incomplete" in refused.text


def test_tinytapeout_route_recommends_the_shuttle_that_closes_last(tmp_path: Path) -> None:
    client = TestClient(app)
    path = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Plain", "template": "counter",
    }).json()["descriptorPath"]
    body = client.get("/api/v1/targets/tinytapeout", params={"descriptorPath": path}).json()
    assert body["target"] is None and body["reason"] == "This project has no Tiny Tapeout target."
    assert body["profile"] == "tinytapeout-ihp-ttihp27a"
    assert all({"pdk", "scl", "tiles"} <= set(item) for item in body["profiles"])
    assert body["deadline"] == max(item["deadline"] for item in body["profiles"])


def test_waferspace_route_reports_settings_and_build_over_http(tmp_path: Path) -> None:
    client = TestClient(app)
    created = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "RV", "template": "riscv-ooo"})
    assert created.status_code == 201, created.text
    path = created.json()["descriptorPath"]
    status = client.get("/api/v1/targets/waferspace", params={"descriptorPath": path})
    assert status.status_code == 200, status.text
    body = status.json()
    assert body["title"] == "wafer.space GF180MCU Run 3" and body["errors"] == []
    assert body["target"]["slot"] == "1x1" and len(body["target"]["srams"]) == 16
    assert body["config"]["CLOCK_PERIOD"] == 150
    assert body["config"]["DIE_AREA"] == [0, 0, 3932, 5122]
    assert {"name": "1x1", "dieArea": [0, 0, 3932, 5122], "coreArea": [442, 442, 3490, 4680],
            "pads": {"input": 12, "bidir": 40, "analog": 2}} in body["slots"]
    assert body["pads"][:2] == ["rst_n_PAD", "input_PAD[0]"] and len(body["pads"]) == 53
    assert body["assets"]["template"]["tag"] == "1.5.8"
    assert body["build"] == {"state": "none", "detail": "No build yet."}
    plain = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Plain", "template": "counter"})
    other = client.get("/api/v1/targets/waferspace",
                       params={"descriptorPath": plain.json()["descriptorPath"]}).json()
    assert other["target"] is None and "build" not in other and other["slots"]


def _finished_ws_build(root: Path, job_id: str, oe_driver: str) -> None:
    """A finished wafer.space build that failed only on the constraint check, with an STA
    report listing one unused pad and a final netlist whose pad OE is driven by oe_driver."""
    pin = "Z" if oe_driver == "tieh" else "ZN"
    run = root / ".wafersmith" / "runs" / job_id / "design" / "runs" / job_id
    sta = run / "54-openroad-stapostpnr" / "nom_tt"
    sta.mkdir(parents=True)
    (sta.parent / "COMMANDS").write_text("sta", encoding="utf-8")
    (sta / "checks.rpt").write_text(
        "check_setup -verbose\nWarning: There are 1 unconstrained endpoints.\n  bidir_PAD[12]\n",
        encoding="utf-8")
    (run / "resolved.json").write_text('{"PNR_SDC_FILE": "chip_top.sdc"}', encoding="utf-8")
    (run / "final" / "nl").mkdir(parents=True)
    (run / "final" / "nl" / "chip_top.nl.v").write_text(
        r" gf180mcu_fd_io__bi_24t \bidir[12].pad  (.A(n1), .OE(n2), .PAD(bidir_PAD[12]));"
        "\n"
        rf" gf180mcu_fd_sc_mcu7t5v0__{oe_driver} \bidir[12].pad_1  (.{pin}(n2));"
        "\n"
        rf" gf180mcu_fd_sc_mcu7t5v0__{oe_driver} \bidir[12].pad_2  (.{pin}(n1));"
        "\n",
        encoding="utf-8")
    job = {
        "id": job_id, "kind": "asic_flow", "status": "failed", "projectRoot": str(root),
        "projectName": "RV", "createdAt": "2026-10-10T20:10:20Z", "progress": 0.9,
        "error": "Build not accepted: Timing constraints failed",
        "errorDetails": {"stage": "drc_lvs", "tool": "librelane", "category": "evidence",
                         "message": "Build not accepted: Timing constraints failed"},
        "buildEvidence": {"accepted": False, "policy": "p", "checks": [
            {"id": "lvs", "label": "LVS", "status": "passed", "detail": "0 findings."},
            {"id": "constraints", "label": "Timing constraints", "status": "failed",
             "detail": "1 unconstrained endpoints (e.g. bidir_PAD[12])."}]},
    }
    (root / ".wafersmith" / "runs" / job_id / "job.json").write_text(json.dumps(job),
                                                                       encoding="utf-8")


def test_recheck_accepts_a_build_whose_unused_pads_the_netlist_proves_tied(tmp_path: Path) -> None:
    client = TestClient(app)
    created = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "RV", "template": "riscv-ooo"}).json()
    root, path = Path(created["root"]), created["descriptorPath"]
    _finished_ws_build(root, "asic-tied", "tiel")
    _finished_ws_build(root, "asic-driven", "dffq_1")      # OE driven by logic: not exempt
    _finished_ws_build(root, "asic-fixed", "tieh")         # switched on for good, data tied too
    tied = client.post("/api/v1/jobs/asic-tied/recheck", json={"descriptorPath": path})
    assert tied.status_code == 200, tied.text
    body = tied.json()
    assert body["status"] == "succeeded" and body["buildEvidence"]["accepted"] is True
    assert body["error"] is None and body["errorDetails"] is None
    check = next(c for c in body["buildEvidence"]["checks"] if c["id"] == "constraints")
    assert "never drive" in check["detail"] and "Re-checked" in check["detail"]
    assert body["buildEvidence"]["checks"][0]["detail"] == "0 findings."    # kept as recorded
    assert "nothing was built again" in body["logs"][-1]
    saved = json.loads((root / ".wafersmith/runs/asic-tied/job.json").read_text("utf-8"))
    assert saved["status"] == "succeeded"
    fixed = client.post("/api/v1/jobs/asic-fixed/recheck", json={"descriptorPath": path}).json()
    assert fixed["status"] == "succeeded" and fixed["buildEvidence"]["accepted"] is True
    check = next(c for c in fixed["buildEvidence"]["checks"] if c["id"] == "constraints")
    assert "fixed level" in check["detail"]
    driven = client.post("/api/v1/jobs/asic-driven/recheck", json={"descriptorPath": path})
    assert driven.json()["status"] == "failed"
    assert driven.json()["buildEvidence"]["accepted"] is False
    missing = client.post("/api/v1/jobs/asic-none/recheck", json={"descriptorPath": path})
    assert missing.status_code == 404


def test_raw_project_files_serve_images_only(tmp_path: Path) -> None:
    client = TestClient(app)
    created = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Img", "template": "counter"}).json()
    root = Path(created["root"])
    (root / "docs").mkdir()
    (root / "docs" / "block.png").write_bytes(b"\x89PNG\r\n\x1a\nfake")
    image = client.get("/api/v1/projects/raw", params={"root": str(root), "path": "docs/block.png"})
    assert image.status_code == 200 and image.headers["content-type"] == "image/png"
    assert image.content.startswith(b"\x89PNG")
    source = created["descriptor"]["design"]["sources"][0]
    refused = client.get("/api/v1/projects/raw", params={"root": str(root), "path": source})
    assert refused.status_code == 415
    escape = client.get("/api/v1/projects/raw", params={"root": str(root), "path": "../x.png"})
    assert escape.status_code == 400


def test_live_steps_and_log_tail_of_a_running_build(tmp_path: Path, monkeypatch) -> None:
    import nanomuckd.app as daemon
    from nanomuckd.flow_steps import list_steps, live_run_directory
    from nanomuckd.models import Job

    scratch = tmp_path / "scratch"
    run = scratch / "nanomuck-flow-asic-live" / "runs" / "asic-live"
    step = run / "43-openroad-detailedrouting"
    step.mkdir(parents=True)
    (step / "openroad-detailedrouting.log").write_text(
        "".join(f"line {n}\n" for n in range(2000)), encoding="utf-8", newline="\n")
    job = Job(id="asic-live", kind="asic_flow", status="running",
              projectRoot=str(tmp_path / "p"), projectName="P",
              createdAt="2026-10-11T00:00:00Z")
    live = live_run_directory(job, scratch)
    listing = list_steps(job, None, live)
    assert listing["live"] and listing["steps"][0]["status"] == "running"
    log = listing["steps"][0]["files"][0]["path"]
    assert log == "live/43-openroad-detailedrouting/openroad-detailedrouting.log"
    monkeypatch.setattr(daemon, "scratch_root", lambda: scratch)
    monkeypatch.setattr(daemon.flow_jobs, "get",
                        lambda job_id: job if job_id == "asic-live" else None)
    client = TestClient(app)
    tail = client.get(f"/api/v1/jobs/asic-live/artifacts/{log}", params={"tail": 40})
    assert tail.status_code == 200 and tail.text.endswith("line 1999\n")
    assert tail.text.splitlines()[0].startswith("line ")            # no partial first line
    escape = client.get("/api/v1/jobs/asic-live/artifacts/live/../../../../secret.txt")
    assert escape.status_code == 404


def test_empty_project_grows_one_section_at_a_time(tmp_path: Path) -> None:
    client = TestClient(app)
    created = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Mine", "template": "empty"})
    assert created.status_code == 201, created.text
    project = created.json()
    assert project["descriptor"] == {"schemaVersion": 1, "name": "Mine"}
    assert (Path(project["root"]) / "README.md").is_file()
    refused = client.post("/api/v1/simulations", json={"descriptorPath": project["descriptorPath"]})
    assert refused.status_code == 409 and "Project build settings" in refused.text
    # RTL inputs alone are valid (the guide adds the simulation section afterwards).
    descriptor = {**project["descriptor"],
                  "design": {"top": "top", "sources": [], "testbenches": []}}
    saved = client.put("/api/v1/projects/settings", json={
        "descriptorPath": project["descriptorPath"], "descriptor": descriptor,
        "expectedDescriptor": project["descriptor"]})
    assert saved.status_code == 200, saved.text
    # A simulation section without RTL is still refused.
    bad = {"schemaVersion": 1, "name": "Mine",
           "simulation": {"engine": "verilator", "top": "tb", "trace": True}}
    rejected = client.put("/api/v1/projects/settings", json={
        "descriptorPath": project["descriptorPath"], "descriptor": bad,
        "expectedDescriptor": saved.json()["descriptor"]})
    assert rejected.status_code == 400
