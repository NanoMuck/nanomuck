"""The four film, MEMS and nano samples do what their GUIDE says.

The calculator steps are read out of the GUIDE: the names of the fields, the typed values and the
results that the reader should see. Each step goes through the service with exactly these values.
So a number in a GUIDE cannot differ from the program, and a warning or a note that the GUIDE does
not announce fails the test.
"""

from __future__ import annotations

import copy
import json
import math
import re
from pathlib import Path

import klayout.db as db
import pytest
from fastapi.testclient import TestClient
from nanomuckd.app import app
from nanomuckd.mnt import masks
from test_mnt_process import broken_metal, run

EXAMPLES = Path(__file__).resolve().parents[2] / "examples"
WORKBENCH = ("optical-filter", "pressure-sensor", "nanowire-sensor")
WITH_MASKS = WORKBENCH[1:]
MNT = "/api/v1/mnt"
MICRO = "/api/v1/microfabrication"


def not_approved(answer) -> None:
    """``fabricationApproved`` is false wherever an answer or a file has it."""
    if isinstance(answer, dict):
        assert answer.get("fabricationApproved", False) is False
        answer = list(answer.values())
    if isinstance(answer, list):
        for item in answer:
            not_approved(item)


class Sample:
    """A fresh copy of a sample, reached the way the window reaches it."""

    def __init__(self, name: str, folder: Path) -> None:
        self.name = name
        self.client = TestClient(app, headers={"Origin": "http://localhost:1420"})
        project = self.call("post", "/api/v1/projects", parentPath=str(folder), name="Mine",
                            template=name)
        self.path, self.root = project["descriptorPath"], Path(project["root"])
        self.guide = (self.root / "GUIDE.md").read_text(encoding="utf-8")

    def answer(self, method: str, route: str, **values):
        if method == "get":
            return self.client.get(route, params=values)
        return self.client.request(method, route, json=values)

    def call(self, method: str, route: str, **values):
        answer = self.answer(method, route, **values)
        assert answer.status_code in (200, 201), answer.text
        not_approved(answer.json())
        return answer.json()

    def mine(self, method: str, route: str, **values):
        return self.call(method, route, descriptorPath=self.path, **values)

    def says(self, *texts: str) -> None:
        guide = " ".join(self.guide.split())
        for text in texts:
            assert text in guide, text

    def problems(self) -> list[dict]:
        return self.mine("get", "/api/v1/projects/overview")["problems"]

    def calculate(self, calculator: str, **values) -> dict:
        return self.call("post", f"{MNT}/calculators/{calculator}", values=values)


@pytest.fixture
def sample(tmp_path):
    return lambda name: Sample(name, tmp_path)


# ------------------------------------------------------------------- the calculator steps


def shown(value: float, unit: str) -> str:
    """A result as the window shows it: six digits and the unit."""
    digits = f"{float(f'{value:.6g}'):.12f}".rstrip("0").rstrip(".")
    return f"{digits} {unit}".strip()


def tables(guide: str):
    """Each table of the GUIDE with the text since the table before it."""
    text: list[str] = []
    rows: list[list[str]] = []
    for line in [*guide.splitlines(), ""]:
        if line.startswith("|"):
            cells = re.split(r"(?<!\\)\|", line.strip())[1:-1]
            rows.append([cell.strip().replace("\\|", "|") for cell in cells])
            continue
        if rows:
            yield " ".join(" ".join(text).split()), rows[0], rows[2:]
            text, rows = [], []
        text.append(line)


def typed(sample: Sample, field: dict, cell: str) -> str | float:
    file = re.fullmatch(r"the text of `([\w.-]+)`( without its first line of numbers)?", cell)
    if not file:
        return float(cell) if field["kind"] == "number" else cell
    lines = (sample.root / "mnt" / "data" / file[1]).read_text(encoding="utf-8").splitlines()
    return "\n".join([lines[0], *lines[2:]] if file[2] else lines)


@pytest.mark.parametrize(("name", "steps"), [
    ("optical-filter", 8), ("pressure-sensor", 7), ("nanowire-sensor", 9)])
def test_every_calculator_step_gives_the_numbers_of_the_guide(sample, name, steps):
    lab = sample(name)
    catalogue = lab.call("get", f"{MNT}/calculators")
    areas = {area["id"]: area["title"] for area in catalogue["areas"]}
    by_title = {item["title"]: item for item in catalogue["calculators"]}
    area = calculator = values = None
    done = 0
    for text, heading, rows in tables(lab.guide):
        for named in re.findall(r"(?<!\*)\*([^*]+)\*(?!\*)", text):
            area = named if named in areas.values() else area
            calculator = by_title.get(named, calculator)
        if heading == ["Field", "Type or choose"]:
            fields = {item["label"] + (f" ({item['unit']})" if item["unit"] else ""): item
                      for item in calculator["inputs"]}
            values = {fields[label]["key"]: typed(lab, fields[label], cell)
                      for label, cell in rows}
            continue
        assert heading == ["Result", "Value"] and rows and values
        assert areas[calculator["area"]] == area  # the reader finds the calculator there
        answer = lab.calculate(calculator["id"], **values)
        assert answer["warnings"] == [], calculator["title"]
        results = [[item["label"], shown(item["value"], item["unit"])]
                   for item in answer["outputs"] if item["value"] is not None]
        assert [row for row in rows if row not in results] == [], results
        values, done = None, done + 1
    assert done == steps


# ------------------------------------------------------------------- process, masks, run card


@pytest.mark.parametrize("name", WORKBENCH)
def test_the_process_is_drawn_without_a_warning(sample, name):
    lab = sample(name)
    state = lab.mine("get", f"{MNT}/process")
    drawn = lab.call("post", f"{MNT}/process/simulate", process=state["process"])
    steps = drawn["steps"]
    assert drawn["digest"] == state["digest"]
    assert [step["title"] for step in steps if step["warnings"]] == []
    lab.says(f"{len(steps) - 1} steps")
    # Plain information under a step, not a warning. The GUIDE announces each one.
    assert {i: len(step["notes"]) for i, step in enumerate(steps) if step["notes"]} == (
        {8: 1, 10: 1, 15: 1, 21: 1, 37: 1} if name == "pressure-sensor" else {})
    if name == "optical-filter":
        lab.says(f"{shown(max(shape['z1'] for shape in steps[12]['shapes']), 'nm')} high together")
    if name == "pressure-sensor":
        assert "Boron" in steps[10]["title"] and "KOH" in steps[37]["title"]
        assert "dissolves aluminium" in steps[37]["notes"][0]
        assert all("Over-etch 10 %" in steps[i]["notes"][0] for i in (8, 15, 21))
        depth = re.search(r"Junction depth ([\d.]+) µm\. The formula holds while the doping stays "
                          r"below .* \(about 7·10¹⁸ per cm³", steps[10]["notes"][0])[1]
        lab.says(f"its depth: {depth} µm. It also says that the formula holds only for light",
                 "Steps 8, 15 and 21 etch 10 % longer", "reminds you that KOH dissolves aluminium")
        middle = [shape for shape in steps[-1]["shapes"]
                  if shape["material"] == "si" and shape["x0"] < 1400 < shape["x1"]]
        assert len(middle) == 1  # the etch stopped, and nothing else is left below
        thick = (middle[0]["z1"] - middle[0]["z0"]) / 1000
        lab.says(f"the membrane has {thick:.1f} µm of silicon")
    if name == "nanowire-sensor":
        def films(step):
            return {shape["material"] for shape in steps[step]["shapes"]} - {"si", "sio2"}
        assert films(9) == {"polysi", "cr"}
        ends = [shape for shape in steps[17]["shapes"] if shape["material"] == "au"]
        assert len({round(shape["z1"]) for shape in ends}) == 2  # on the oxide and on the wire


@pytest.mark.parametrize("name", WORKBENCH)
def test_no_metal_lead_of_a_sample_is_cut_at_a_step(sample, name):
    """A metal film that is thinner than the step below it is cut there."""
    assert broken_metal(run(sample(name).mine("get", f"{MNT}/process")["process"])) == []


def test_the_guide_names_the_step_that_the_aluminium_has_to_cover(sample):
    lab = sample("pressure-sensor")
    document = lab.mine("get", f"{MNT}/process")["process"]
    film = next(step for step in document["steps"] if step.get("material") == "al")
    before = document | {"steps": document["steps"][:document["steps"].index(film)]}
    tops = [column[-1].z1 for column in run(before).columns if column]
    step = max(abs(right - left) for left, right in zip(tops, tops[1:], strict=False)) / 1000
    assert film["thicknessNm"] / 1000 > step
    lab.says(f"The highest step in the oxide below is {step:.2f} µm")
    assert f"up to {step:.2f} µm high" in film["note"]


# Where the cut of the process lies on the chip: start x and y in µm.
CUTS = {"pressure-sensor": (600, 2000), "nanowire-sensor": (998, 1000)}


@pytest.mark.parametrize("name", WITH_MASKS)
def test_the_cut_of_the_process_is_a_cut_of_the_masks(sample, name):
    """The picture and the masks show the same device. In the pressure sensor the KOH window, the
    membrane and the resistors must fit each other, or the sensor would not work."""
    lab = sample(name)
    process = lab.mine("get", f"{MNT}/process")["process"]
    regions = masks.layer_regions(lab.mine("get", f"{MNT}/masks")["maskset"])
    x0, y = CUTS[name]
    unit = 1 / masks.DBU
    line = db.Region(db.Box(round(x0 * unit), round(y * unit) - 1,
                            round((x0 + process["cut"]["lengthUm"]) * unit), round(y * unit) + 1))
    for mask in process["masks"]:
        boxes = [polygon.bbox() for polygon in (regions[mask["id"]] & line).merged().each()]
        assert sorted([box.left / unit - x0, box.right / unit - x0] for box in boxes) == [
            pytest.approx(interval, abs=1e-6) for interval in mask["intervals"]], mask["id"]


def test_the_wires_of_the_pressure_sensor_make_a_bridge(sample):
    """Each resistor connects two of four separate metal nets, and neighbours share one net."""
    doc = sample("pressure-sensor").mine("get", f"{MNT}/masks")["maskset"]
    regions, unit = masks.layer_regions(doc), 1 / masks.DBU
    metal = list(regions["metal"].merged().each())
    pads = {device["id"]: db.Point(round((device["x"] + 75) * unit),
                                   round((device["y"] + 75) * unit))
            for device in doc["devices"] if device["type"] == "contact-pad"}

    def net(point: db.Point) -> int:
        return next(i for i, polygon in enumerate(metal) if polygon.inside(point))
    names = {net(point): pad.removeprefix("pad-") for pad, point in pads.items()}
    assert len(names) == 4  # no short between two pads
    ends = {"left": [(1490, 2000), (1570, 2000)], "right": [(2430, 2000), (2510, 2000)],
            "bottom": [(1960, 1510), (2040, 1510)], "top": [(1960, 2490), (2040, 2490)]}
    bridge = {side: {names[net(db.Point(round(x * unit), round(y * unit)))] for x, y in points}
              for side, points in ends.items()}
    assert bridge == {"left": {"vdd", "out1"}, "bottom": {"out1", "gnd"},
                      "top": {"vdd", "out2"}, "right": {"out2", "gnd"}}


@pytest.mark.parametrize("name", WITH_MASKS)
def test_the_masks_read_to_review_and_come_back_from_the_gds_file(sample, name):
    lab = sample(name)
    state = lab.mine("get", f"{MNT}/masks")
    preview = lab.call("post", f"{MNT}/masks/preview", maskset=state["maskset"])
    assert preview["warnings"] == [] and not any(d["unmappedRoles"] for d in preview["devices"])
    checks = preview["checks"]
    assert {(check["status"], check["count"]) for check in checks} == {("review", 0)}
    number = {"pressure-sensor": "nine", "nanowire-sensor": "four"}[name]
    assert len(checks) == {"nine": 9, "four": 4}[number]
    lab.says(f"all {number} rules say **to review**, with 0 findings",
             f"{preview['wafer']['count']} whole chips fit")
    if name == "nanowire-sensor":
        area = masks.layer_regions(state["maskset"])["nanowire"].merged().area() * masks.DBU**2
        lab.says(f"an area of {shown(area, 'µm²')}")
    done = lab.mine("post", f"{MNT}/masks/export", expectedSha256=state["sha256"])
    assert done["readbackIdentical"] is True
    gds = next(item["path"] for item in done["artifacts"] if item["name"] == "maskset.gds")
    layout = db.Layout()
    layout.read(str(lab.root / gds))
    assert {(info.layer, info.datatype) for info in layout.layer_infos()} == {
        tuple(layer["gds"]) for layer in preview["layers"]}
    assert any(run["id"] == done["id"] for run in
               lab.mine("get", "/api/v1/projects/overview")["runs"])  # the Results library
    assert [item for item in lab.problems() if item["severity"] in ("error", "warning")] == []


@pytest.mark.parametrize("name", WORKBENCH)
def test_a_run_card_is_made_filled_in_and_printed(sample, name):
    lab = sample(name)
    count = len(lab.mine("get", f"{MNT}/process")["process"]["steps"])
    state = lab.mine("post", f"{MNT}/runs", title="First run", samples=["W1"])
    rows = state["card"]["rows"]
    assert len(rows) == count and state["outOfDate"] is False
    assert [warning for row in rows for warning in row["labWarnings"]] == []
    assert all(row["equipment"] for row in rows)
    if name != "optical-filter":
        lab.says(f"{count} rows")
    run = f"{MNT}/runs/{state['card']['id']}"
    state = lab.mine("put", f"{run}/row", number=1, changes={"status": "done", "operator": "me"},
                     expectedSha256=state["sha256"])
    assert state["progress"]["done"] == 1
    page = lab.answer("get", f"{run}/print", descriptorPath=lab.path)
    assert page.status_code == 200 and "First run" in page.text


def test_the_filled_in_run_card_of_the_optical_filter(sample):
    lab = sample("optical-filter")
    (entry,) = lab.mine("get", f"{MNT}/runs")["cards"]
    state = lab.mine("get", f"{MNT}/runs/{entry['id']}")
    rows = state["card"]["rows"]
    assert state["outOfDate"] is False  # it was made from the process of the sample
    assert "made up for this lesson" in state["card"]["title"]
    done = len(rows) - state["progress"]["pending"]
    lab.says(f"{done} of {len(rows)} steps are filled in", f"mnt/runs/{entry['id']}.json",
             "80.7 nm thick instead of 79.1 nm")
    assert (rows[1]["planned"]["thicknessNm"], rows[1]["actual"]["thickness_nm"]) == (79.1, 80.7)
    # The last row is left for the reader.
    state = lab.mine("put", f"{MNT}/runs/{entry['id']}/row", number=14,
                     changes={"actual": {"peak_nm": 640}, "status": "done"},
                     expectedSha256=state["sha256"])
    assert state["progress"]["pending"] == 0


# ------------------------------------------------------------------- honest, clean, shareable


@pytest.mark.parametrize("name", WORKBENCH)
def test_nothing_claims_to_be_confirmed_or_measured(sample, name):
    lab = sample(name)

    def facts(value):
        if isinstance(value, dict):
            if {"value", "status", "source"} <= set(value):
                yield value
            value = list(value.values())
        if isinstance(value, list):
            for item in value:
                yield from facts(item)
    documents = [json.loads(path.read_text("utf-8")) for path in lab.root.glob("mnt/**/*.json")]
    not_approved(documents)
    found = [fact for document in documents for fact in facts(document)]
    assert found and all(fact["status"] == "assumed" for fact in found)
    assert all(fact["source"].startswith("Teaching value") for fact in found)
    data = {path.name: path.read_text("utf-8").splitlines()[0]
            for path in (lab.root / "mnt" / "data").iterdir()}
    design = {"film-stack.csv"}  # the planned films; everything else plays a measurement
    assert design & set(data) == ({"film-stack.csv"} if name == "optical-filter" else set())
    for file, heading in data.items():
        assert ("(example data made for this lesson)" in heading) is (file not in design), file
        lab.says(f"](mnt/data/{file})")
    lab.says("**teaching values**", "made for this lesson**")
    readme = " ".join((lab.root / "README.md").read_text("utf-8").split())
    assert "teaching values" in readme and "not a real measurement" in readme


def test_the_sources_named_in_the_guides_are_those_of_the_program(sample):
    lab = sample("pressure-sensor")
    listed = {(material["id"], item["value"], item["sourceText"])
              for material in lab.call("get", f"{MNT}/materials")["materials"]
              for item in material["properties"]}
    named = [
        ("optical-filter", "1.457 of silicon dioxide is from Malitson (1965)", "sio2", 1.457),
        ("pressure-sensor", "169 GPa, Hopcroft 2010", "si", 169e9),
        ("pressure-sensor", "1 − 169 / 180.5 = 0.064", "si", 180.5e9),
        ("nanowire-sensor", "permittivity 11.9 of silicon (Sze)", "si", 11.9),
        ("nanowire-sensor", "(2.214 µΩ·cm, CRC Handbook)", "au", 2.214e-8),
        ("microfabrication-process", "2.65e-8 Ω·m (CRC Handbook)", "al", 2.65e-8)]
    for name, text, material, value in named:
        guide = (EXAMPLES / name / "GUIDE.md").read_text(encoding="utf-8")
        assert text in " ".join(guide.split()), text
        author = re.search("Malitson|Hopcroft|Sze|CRC Handbook", text)
        assert [source for where, number, source in listed if (where, number) == (material, value)
                and (author is None or author[0] in source)], text
    assert round(1 - 169 / 180.5, 3) == 0.064
    lab.says("71.8 and −66.3, Smith 1954")
    bridge = next(item for item in lab.call("get", f"{MNT}/calculators")["calculators"]
                  if item["id"] == "mems-piezoresistive-bridge")
    helps = " ".join(item["help"] for item in bridge["inputs"])
    assert "Smith (1954)" in helps and "71.8" in helps and "-66.3" in helps


@pytest.mark.parametrize("name", [*WORKBENCH, "microfabrication-process"])
def test_a_fresh_sample_has_no_error_and_no_warning(sample, name):
    lab = sample(name)
    problems = lab.problems()
    assert [item for item in problems if item["severity"] in ("error", "warning")] == []
    lab.says("shows 0 errors and 0 warnings")
    if name == "microfabrication-process":
        standing = [item["message"] for item in problems if "unconfirmed values" in item["message"]]
        assert standing == ["Microfabrication process has 9 unconfirmed values. No fabrication "
                            "authorization has been established."]
        lab.says("9 unconfirmed values")


@pytest.mark.parametrize("name", WORKBENCH)
def test_a_shared_sample_arrives_whole(sample, name, tmp_path):
    lab = sample(name)
    files = [item["path"] for item in
             lab.mine("get", "/api/v1/projects/declared-files")["files"]
             if item["state"] == "present"]
    archive = lab.mine("post", "/api/v1/suite/export", files=files, acknowledged=True)["path"]
    received = lab.call("post", "/api/v1/suite/import", archivePath=str(lab.root / archive),
                        destination=str(tmp_path / "received"))

    def everything(root: Path) -> dict[str, bytes]:
        return {path.relative_to(root).as_posix(): path.read_bytes()
                for path in (root / "mnt").rglob("*") if path.is_file()}
    sent = everything(lab.root)
    assert "mnt/process.json" in sent and everything(Path(received["root"])) == sent
    process = lab.call("get", f"{MNT}/process", descriptorPath=received["descriptorPath"])
    assert process["digest"] == lab.mine("get", f"{MNT}/process")["digest"]
    cards = lab.call("get", f"{MNT}/runs", descriptorPath=received["descriptorPath"])["cards"]
    assert not any(card["outOfDate"] for card in cards)


# ------------------------------------------------------------------- the experiments


def output(answer: dict, key: str) -> float:
    return next(item["value"] for item in answer["outputs"] if item["key"] == key)


def test_the_experiments_of_the_optical_filter(sample):
    lab = sample("optical-filter")
    glass = lab.calculate("optics-quarter-wave", n_incident=1, n_substrate=1.457,
                          design_wavelength=633, n_coating=2.0)
    assert len(glass["warnings"]) == 1 and "more than the bare substrate" in glass["warnings"][0]
    # The result of step 3 again, by the formula that the GUIDE gives for the hand calculation.
    ratio = 2.0**2 * (2.0 / 1.457) ** 10 / 1.457
    assert f"{ratio:.1f}" == "65.2" and round(((1 - ratio) / (1 + ratio)) ** 2, 2) == 0.94


def test_the_experiments_of_the_pressure_sensor(sample):
    lab = sample("pressure-sensor")
    plate = {"side": 1000, "youngs_modulus": 169, "poisson_ratio": 0.064}
    high = lab.calculate("mems-membrane-square", thickness=20, pressure=100, **plate)
    bridge = lab.calculate(
        "mems-piezoresistive-bridge", supply_voltage=5, pi_longitudinal=71.8,
        pi_transverse=-66.3, stress_normal=output(high, "edge_stress"),
        stress_parallel=output(high, "edge_stress_parallel"), pressure=100)
    assert len(bridge["warnings"]) == 1 and "more than 5 %" in bridge["warnings"][0]
    thick = lab.calculate("mems-membrane-square", thickness=25, pressure=50, **plate)
    lab.says(f"falls from 38.475 to {shown(output(thick, 'edge_stress'), 'MPa')}")
    depth = lab.calculate("diffusion-junction-depth", dopant="boron", profile="constant-source",
                          temperature_c=1050, time_min=30, background_cm3=1e15, surface_cm3=5e18)
    lab.says(f"gives the same {output(depth, 'junction_depth_um'):.3f} µm as the picture")
    assert len(depth["warnings"]) == 1 and "Heavily doped" in depth["warnings"][0]
    doc = copy.deepcopy(lab.mine("get", f"{MNT}/masks")["maskset"])
    next(d for d in doc["devices"] if d["id"] == "bridge")["params"]["resistorWidthUm"] = 4
    checks = lab.call("post", f"{MNT}/masks/preview", maskset=doc)["checks"]
    assert any(check["status"] == "failed" and check["markers"] for check in checks)
    # The window of the back side and the membrane, by hand.
    assert math.isclose(1000 + math.sqrt(2) * 505, 1714.18, abs_tol=0.005)


def test_the_experiments_of_the_nanowire(sample):
    lab = sample("nanowire-sensor")
    wire = {"doping": 1e18, "eps_r": 11.9, "temperature": 300, "mobility": 30, "length": 5}
    thin = lab.calculate("device-nanowire-depletion", radius=35, surface_potential=0.5, **wire)
    assert any("Fully depleted" in text for text in thin["warnings"])
    assert output(thin, "conductance") == 0
    low, high = (output(lab.calculate("device-nanowire-depletion", radius=50,
                                      surface_potential=phi, **wire), "conductance")
                 for phi in (0.5, 0.55))
    lab.says(f"falls by {round(100 * (1 - high / low))} %", f"= {1 / low:.1f} MΩ")
    coarse = lab.calculate("ebeam-dose-test", dose_first=200, dose_last=400, fields=3,
                           spacing="linear")
    assert len(coarse["warnings"]) == 1


# ------------------------------------------------------------------- the resistor from one film


def test_the_walk_through_the_resistor(sample):
    lab = sample("microfabrication-process")
    profile = lab.mine("get", f"{MICRO}/profile")
    lab.says("**{unknown} unknown · {assumed} assumed · {confirmed} confirmed**".format(
        **profile["counts"]))
    state = lab.mine("get", f"{MICRO}/device")

    def look(**changes) -> tuple[dict, dict]:
        answer = lab.mine("post", f"{MICRO}/preview", device={**state["device"], **changes})
        return answer["metrics"], {check["id"]: check for check in answer["checks"]}
    metrics, checks = look()
    assert metrics["resistanceOhm"] is None  # shown as "Unknown"
    assert {check["status"] for check in checks.values()} == {"not_run"}
    lab.says(f"{metrics['trackLengthUm']:.1f} µm long and has **{metrics['squares']:.2f}** squares")
    metrics, _ = look(widthUm=20)
    lab.says(f"there are **{metrics['squares']:.2f}** squares",
             f"the track is {metrics['trackLengthUm']:.1f} µm long now")

    lab.says("*Sheet resistance*: 0.265", "*Device revision*: 0.2.0")
    changes = {"widthUm": 20, "sheetResistanceOhm": 0.265, "revision": "0.2.0", "sheetSource":
               "Assumed: aluminium 100 nm, bulk value 2.65e-8 ohm m from the CRC Handbook"}
    lab.says(changes["sheetSource"])
    metrics, _ = look(**changes)
    lab.says(f"The estimate is **{metrics['resistanceOhm']:.2f} Ω**")
    state = lab.mine("put", f"{MICRO}/device", device={**state["device"], **changes},
                     expectedSha256=state["sha256"])

    facts = copy.deepcopy(profile["profile"]) | {"revision": "0.2.0"}
    for rule in facts["rules"][:2]:
        rule["valueUm"] |= {"value": 4, "status": "assumed", "source":
                            "Teaching value for this lesson"}
        lab.says(f"*{rule['description']}*")
    profile = lab.mine("put", f"{MICRO}/profile", profile=facts, expectedSha256=profile["sha256"])
    lab.says("**{unknown} unknown · {assumed} assumed · {confirmed} confirmed**".format(
        **profile["counts"]))
    _, checks = look()
    assert [(check["status"], check.get("count")) for check in checks.values()] == [
        ("review", 0), ("review", 0), ("not_run", None)]
    _, checks = look(widthUm=3)
    assert checks["minimum-width"]["status"] == "failed"
    lab.says(f"names {checks['minimum-width']['count']} places")

    coupon = lab.mine("get", f"{MICRO}/coupon")["coupon"]
    devices = lab.mine("post", f"{MICRO}/coupon/preview", coupon=coupon)["devices"]
    squares = {item["id"]: f"**{item['squares']:.1f}**" for item in devices}
    lab.says("Nine resistors", f"R01 (5 µm, 2 legs) has {squares['R01']}",
             f"R09 (20 µm, 6 legs) has {squares['R09']}")
    assert len(devices) == 9
    saved = lab.mine("put", f"{MICRO}/coupon", coupon=coupon)
    done = lab.mine("post", f"{MICRO}/coupon/export", profileSha256=profile["sha256"],
                    couponSha256=saved["sha256"])
    names = [item["name"] for item in done["artifacts"]]
    assert len(names) == 5
    lab.says("five files", *(f"`{name}`" for name in names))
    overview = lab.mine("get", "/api/v1/projects/overview")
    assert [p for p in overview["problems"] if p["severity"] in ("error", "warning")] == []
    assert [result["state"] for result in overview["results"]] == ["review"]  # never "passed"
    assert any(run["id"] == done["id"] for run in overview["runs"])
