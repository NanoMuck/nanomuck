"""RTL → SPICE for several signals, and which results it makes old."""

import importlib
import json
from decimal import Decimal
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd import mixed_bridge
from nanomuckd.freshness import settings_digest, staleness
from nanomuckd.mixed_bridge import BridgeError, bridge_pwm, bridged
from nanomuckd.models import Job, JobArtifact
from nanomuckd.projects import ProjectService

VCD = """$timescale 1ps $end
$scope module dac_tb $end
$var wire 1 ! b1_n $end
$var wire 1 " b0_n $end
$var wire 4 # code $end
$scope module dut $end
$var wire 1 ! b1_n $end
$upscope $end
$upscope $end
$enddefinitions $end
#0
1!
1"
b0000 #
#10000
0"
#20000
1"
0!
#30000
0"
"""
LINE = "* BEGIN AUTO SIGNALS b1_n=B1N b0_n=B0N low=0 high=1.8 edge=1n"
DECK = f"* ladder\nVDD VDD 0 1.8\n{LINE}\n* END AUTO SIGNALS\nC1 OUT 0 1p\n.end\n"
PWM = "* BEGIN AUTO PWM - written by RTL to SPICE\nVPWM PWM 0 0\n* END AUTO PWM\n"


def sources(deck: str) -> dict[str, list[tuple[Decimal, Decimal]]]:
    """Each PWL source of the deck: its node and its points."""
    found: dict = {}
    for line in deck.splitlines():
        if line.startswith("VSB_"):
            name, node, ground, start = line.split()
            assert name == f"VSB_{node}" and (ground, start) == ("0", "PWL(")
            found[node] = []
        elif line.startswith("+ ") and line != "+ )":
            time, voltage = line[2:].split()
            found[node].append((Decimal(time), Decimal(voltage)))
    return found


def test_each_signal_gets_its_own_source_with_a_slope():
    deck, count = bridged(DECK, VCD)
    assert count == 2 + 4
    ns, high = Decimal("1e-9"), Decimal("1.8")
    assert sources(deck) == {
        "B1N": [(0, high), (20 * ns, high), (21 * ns, 0)],
        "B0N": [(0, high), (10 * ns, high), (11 * ns, 0), (20 * ns, 0), (21 * ns, high),
                (30 * ns, high), (31 * ns, 0)],
    }
    # Everything else is as it was, and a second time changes nothing.
    assert deck.startswith(f"* ladder\nVDD VDD 0 1.8\n{LINE}\nVSB_B1N ")
    assert deck.endswith("+ )\n* END AUTO SIGNALS\nC1 OUT 0 1p\n.end\n")
    assert bridged(deck, VCD) == (deck, count)


def test_the_marker_line_decides_which_signal_drives_which_node():
    swapped, _ = bridged(DECK.replace("b1_n=B1N b0_n=B0N", "b1_n=B0N b0_n=B1N"), VCD)
    straight, _ = bridged(DECK, VCD)
    assert sources(swapped)["B0N"] == sources(straight)["B1N"]
    assert sources(swapped)["B1N"] == sources(straight)["B0N"]
    by_full_name, _ = bridged(DECK.replace("b1_n=", "dac_tb.b1_n="), VCD)
    assert sources(by_full_name) == sources(straight)


@pytest.mark.parametrize(
    ("line", "message"),
    [
        ("b1_n=B1N b0_n=b1n low=0 high=1.8 edge=1n", "its own SPICE node"),
        ("low=0 high=1.8 edge=1n", "1 to 32 pairs"),
        (" ".join(f"s{i}=N{i}" for i in range(33)) + " low=0 high=1.8 edge=1n", "1 to 32 pairs"),
        ("b1_n=B1N low=0 high=1.8", "low, high and edge"),
        ("b1_n=B1N high=1.8 edge=1n", "low, high and edge"),
        ("b1_n=B1N low=0 low=0 high=1.8 edge=1n", "low, high and edge"),
        ("b1_n=B1N low=0 high=1.8 edge=fast", "low, high and edge"),
        ("b1_n=B1N low=0 high=1.8 edge=0n", "not allowed"),
        ("b1_n=B1N low=0 high=lots edge=1n", "not allowed"),
        ("b1_n=B1N low=0 high=nan edge=1n", "not allowed"),
        ("b1_n=B1N;quit low=0 high=1.8 edge=1n", "not allowed"),
        ("b1_n low=0 high=1.8 edge=1n", "not allowed"),
        ("b1_n=B1N low=1.8 high=0 edge=1n", "High voltage must exceed"),
        ("b0_n=B0N low=0 high=1.8 edge=10n", "shorter than each"),
        ("b9_n=B9N low=0 high=1.8 edge=1n", "b9_n: The run has no signal named b9_n. Near: b1_n"),
        ("code=B b1_n=B_2 low=0 high=1.8 edge=1n", "b1_n: The node B_2 would be driven twice"),
    ],
)
def test_a_line_that_cannot_be_right_is_refused(line, message):
    with pytest.raises(BridgeError, match=message):
        bridged(DECK.replace(LINE, f"* BEGIN AUTO SIGNALS {line}"), VCD)


def test_unknown_values_and_two_signals_with_one_name_are_refused():
    with pytest.raises(BridgeError, match="b0_n: .*unknown"):
        bridged(DECK, VCD + "#40000\nx\"\n")
    with pytest.raises(BridgeError, match="b1_n: .*time zero"):
        bridged(DECK, VCD.replace("#0\n1!\n", "#0\n"))
    inner = "module dut $end\n$var wire 1 "
    other = VCD.replace(inner + "!", inner + "%")
    with pytest.raises(BridgeError, match="b1_n: Ambiguous"):
        bridged(DECK, other)


def test_a_bundle_drives_one_node_for_each_wire():
    deck, count = bridged(DECK.replace("b1_n=B1N", "code=TRIM"), VCD)
    assert set(sources(deck)) == {"TRIM_0", "TRIM_1", "TRIM_2", "TRIM_3", "B0N"}
    assert count == 4 + 4  # four wires that stay at 0, and b0_n


# The way for a circuit without such a block, by the name that the command has in the window.
NO_BLOCK = ('. Without one, take the command "Use a digital signal in an analog circuit…": it '
            "makes a source from any recorded signal, and your netlist gets one line.")
MANY = (", and this file has {}. Keep one, from its line * BEGIN AUTO to its line * END AUTO, and "
        "take the rest out.")
NO_END = (". The line * END AUTO {} is missing here: write it below the block, at the start of a "
          "line.")


@pytest.mark.parametrize(("deck", "what"), [
    ("* no block\n.end\n", NO_BLOCK), ("* t\n " + PWM, NO_BLOCK), (DECK + PWM, MANY.format(2)),
    (DECK + DECK, MANY.format(2)), ("* three\n" + PWM * 3, MANY.format(3)),
    (DECK.replace("* END AUTO SIGNALS\n", "") + PWM, MANY.format(2)),
    (DECK.replace("* END AUTO SIGNALS", "* END AUTO PWM"), NO_END.format("SIGNALS")),
    (DECK.replace("* END AUTO SIGNALS\n", ""), NO_END.format("SIGNALS")),
    ("* END AUTO PWM\n" + PWM.replace("* END AUTO PWM\n", ""), NO_END.format("PWM")),
])
def test_a_deck_needs_exactly_one_block(deck, what):
    """The next step fits what is there: a copy of the block would only make one more."""
    needs = " needs one marked AUTO PWM or AUTO SIGNALS block"
    with pytest.raises(BridgeError) as refused:
        bridged(deck, VCD)
    assert str(refused.value) == f"The analog netlist{needs}{what}"
    with pytest.raises(BridgeError) as refused:
        bridged(deck, VCD, model="amp.cir")
    copy = ", as amp.cir has it. Copy the lines from * BEGIN AUTO to * END AUTO from there."
    assert str(refused.value) == ("The test circuit of the layout" + needs
                                  + (copy if what == NO_BLOCK else what))


def test_a_block_can_begin_on_the_first_line():
    """ngspice takes this line for the title, and it is a remark either way."""
    deck, _ = bridged(PWM + ".end\n", VCD.replace("b1_n", "pwm_out"))
    assert deck.startswith("* BEGIN AUTO PWM - written by RTL to SPICE\nVPWM PWM 0 PWL(\n")


def test_the_pwm_block_is_written_as_before():
    trace = VCD.replace("b1_n", "pwm_out")
    deck, count = bridged("* filter\n" + PWM + ".end\n", trace)
    assert count == 2
    assert deck == ("* filter\n* BEGIN AUTO PWM - written by RTL to SPICE\nVPWM PWM 0 PWL(\n"
                    "+ 0 1.8\n+ 1.9999E-8 1.8\n+ 2.0000E-8 0.0\n+ )\n* END AUTO PWM\n.end\n")


@pytest.fixture
def lab(tmp_path, monkeypatch):
    """A project with a digital part, a deck and a post-layout bench, and one simulation."""
    app_module = importlib.import_module("nanomuckd.app")
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Signals", "pwm-analog-chip")
    root = Path(project.root)
    decks = [project.descriptor["analog"]["netlist"],
             project.descriptor["layout"]["postLayout"]["bench"]]
    for name in decks:
        (root / name).write_text(DECK, encoding="utf-8")
    (root / "trace.vcd").write_text(VCD, encoding="utf-8")
    job = Job(
        id="sim-1", kind="simulation", projectRoot=project.root, projectName="Signals",
        status="succeeded", inputFingerprint=projects.input_fingerprint(project),
        settingsDigest=settings_digest(project.descriptor, "simulation"),
        artifacts=[JobArtifact(name="trace.vcd", path="trace.vcd",
                               mediaType="application/vnd.vcd")])
    monkeypatch.setattr(app_module, "projects", projects)
    monkeypatch.setattr(app_module.jobs, "list", lambda: [job])
    client = TestClient(app_module.app, base_url="http://127.0.0.1:8765",
                        headers={"Origin": "http://127.0.0.1:8765"})

    def press():
        return client.post("/api/v1/mixed/bridge-pwm",
                           json={"descriptorPath": project.descriptorPath})

    return project, projects, root, decks, job, press


def test_the_button_writes_both_decks_and_can_be_pressed_again(lab):
    project, projects, root, decks, job, press = lab
    for _ in range(2):
        answer = press()
        assert answer.status_code == 200, answer.text
        assert answer.json() == {"edges": 6, "paths": decks, "sourceJob": "sim-1"}
        assert [set(sources((root / name).read_text())) for name in decks] == [{"B1N", "B0N"}] * 2
    # The waveform that was just used is not out of date, a SPICE result of the old deck is.
    files = projects.input_fingerprint(project)
    assert staleness(job.model_dump(), project.descriptor, files) is None
    spice = job.model_dump() | {"kind": "analog_simulation", "settingsDigest": settings_digest(
        project.descriptor, "analog_simulation")}
    assert staleness(spice, project.descriptor, files) == "design files changed since"


def test_the_advice_of_a_refusal_is_about_the_file_that_it_names(lab):
    """The command puts its line into the circuit of Run SPICE. The test circuit of the layout is
    another file, and it needs the block that the first one has."""
    _, _, root, decks, _, press = lab
    command = '"Use a digital signal in an analog circuit…"'
    (root / decks[1]).write_text("* no block\n.end\n", encoding="utf-8")
    refused = press()
    assert refused.status_code == 400
    assert refused.json()["detail"] == (
        f"{decks[1]}: The test circuit of the layout needs one marked AUTO PWM or AUTO SIGNALS "
        f"block, as {decks[0]} has it. Copy the lines from * BEGIN AUTO to * END AUTO from there.")
    assert (root / decks[0]).read_text(encoding="utf-8") == DECK  # none is changed
    (root / decks[0]).write_text("* no block\n.end\n", encoding="utf-8")
    said = press().json()["detail"]
    assert said.startswith(f"{decks[0]}: The analog netlist needs one marked") and command in said


def test_a_drawing_as_the_test_of_the_layout_can_hold_the_block(tmp_path):
    before, after = 'v {xschem}\nC {code.sym} 0 0 0 0 {name=s1 value="\n', '"}\n'
    edges, decks = bridge(tmp_path, {"amp.cir": "* c\n" + PWM, "test.sch": before + PWM + after},
                          VCD.replace("b1_n", "pwm_out"))
    block = decks["amp.cir"].removeprefix("* c\n")
    assert edges == 2 and "VPWM PWM 0 PWL(" in block
    assert decks["test.sch"] == before + block + after


def test_the_pwm_block_has_the_voltage_of_the_chip(lab):
    project, _, root, decks, job, press = lab
    for name in decks:
        (root / name).write_text("* filter\n" + PWM + ".end\n", encoding="utf-8")
    (root / "trace.vcd").write_text(VCD.replace("b1_n", "pwm_out"), encoding="utf-8")
    path = Path(project.descriptorPath)
    descriptor = json.loads(path.read_text(encoding="utf-8"))
    descriptor["asic"] |= {"pdk": "gf180mcuD", "scl": "gf180mcu_fd_sc_mcu7t5v0"}
    path.write_text(json.dumps(descriptor), encoding="utf-8")
    assert press().status_code == 200
    assert "+ 0 5.0\n" in (root / decks[0]).read_text()


def bridge(root: Path, decks: dict[str, str], wave: str):
    """The decks after RTL to SPICE and the number of edges, or the refusal."""
    for name, text in {**decks, "trace.vcd": wave}.items():
        (root / name).write_text(text, encoding="utf-8")
    try:
        count = bridge_pwm(ProjectService(), str(root), list(decks), root / "trace.vcd", 3.3)
    except BridgeError as error:
        assert {name: (root / name).read_text() for name in decks} == decks
        return str(error)
    return count, {name: (root / name).read_text() for name in decks}


def pwm_waves():
    """Waves with ``pwm_out``, also what is refused."""
    one = VCD.replace("b1_n", "pwm_out")
    yield from (VCD, one, one.replace("wire 1 !", "tri 1 !"))
    yield one.replace("$endd", "$upscope $end\n" * 2 + "$endd")       # one scope too few
    yield one.replace("wire 4 # code", "wire 4 # pwm_out")            # another one with four wires
    yield one.replace("b0_n", "pwm_out")                              # two of one name
    yield one.replace(" # code", " 1! code").replace(" #\n", " 1!\n")  # a name like a value
    for wrong in ("x!\n", "#5\n", "#5x\n", "b1 !\n", "$dumpoff\nx!\n"):
        yield one + wrong
    yield one.replace("#0\n1!\n", "#0\n") + "1!\n"                  # nothing at time zero


def test_a_long_wave_is_read_in_pieces_and_says_the_same(tmp_path, monkeypatch):
    filter_deck, seen = "* filter\n" + PWM + ".end\n", set()
    for wave in pwm_waves():
        long = wave.replace("#10000\n", "$comment " + "1! " * 3000 + "$end\n#10000\n")
        for decks in ({"a.cir": filter_deck}, {"a.cir": filter_deck, "b.cir": DECK},
                      {"a.cir": DECK, "b.cir": DECK.replace("b1_n=B1N ", "")},
                      {"a.cir": DECK.replace("edge=1n", "")}):
            whole = bridge(tmp_path, decks, long)
            with monkeypatch.context() as patch:
                patch.setattr(mixed_bridge, "WHOLE_WAVE", 2000)
                patch.setattr(mixed_bridge, "PIECE", 100)
                patch.setattr(mixed_bridge, "signal_sources", lambda asked, text, real=(
                    mixed_bridge.signal_sources): short(text) and real(asked, text))
                patch.setattr(mixed_bridge, "pwm_edges", lambda text, real=(
                    mixed_bridge.pwm_edges): short(text) and real(text))
                assert bridge(tmp_path, decks, long) == whole, (decks, wave)
            seen.add(whole if isinstance(whole, str) else "written")
    assert "written" in seen and len(seen) > 6, seen


def short(text: str) -> bool:
    assert len(text) < 2000, "the whole file is in the memory"
    return True


def test_rtl_to_spice_has_the_limit_of_the_other_way(tmp_path, monkeypatch):
    """The same words, and no deck is changed."""
    decks = {"a.cir": DECK, "b.cir": "* filter\n" + PWM + ".end\n"}
    busy = VCD.replace("b1_n", "pwm_out", 1) + "".join(
        f"#{2 * tick}000\n{tick % 2}!\n" for tick in range(20, 180))
    monkeypatch.setattr(mixed_bridge, "WHOLE_WAVE", 700)
    assert "change too often" in bridge(tmp_path, decks, busy)
    monkeypatch.setattr(mixed_bridge, "LONGEST_WAVE", 1000)
    said = bridge(tmp_path, decks, busy)
    assert said == "This wave file has 0.0 MB. Up to 0 MB can be used. Record a shorter time"


def test_a_refused_deck_leaves_the_other_one_as_it_was(lab):
    _, _, root, decks, _, press = lab
    (root / decks[1]).write_text("* a bench without a block\n.end\n", encoding="utf-8")
    answer = press()
    assert answer.status_code == 400 and decks[1] in answer.json()["detail"]
    assert (root / decks[0]).read_text() == DECK
    with pytest.raises(BridgeError, match="missing"):
        bridge_pwm(ProjectService(), str(root), "analog/none.cir", root / "trace.vcd")


def test_a_waveform_of_changed_rtl_or_settings_is_refused(lab):
    project, projects, root, decks, job, press = lab
    source = root / project.descriptor["design"]["sources"][0]
    text = source.read_bytes()
    source.write_bytes(text + b"\n// changed\n")
    answer = press()
    assert answer.status_code == 400
    assert answer.json()["detail"] == ("The last digital simulation is out of date: design files "
                                       "changed since. Run it again.")
    assert (root / decks[0]).read_text() == DECK
    source.write_bytes(text)
    assert press().status_code == 200
    job.settingsDigest = "another simulator"
    assert "settings changed since" in press().json()["detail"]
    job.settingsDigest = None
    assert "before settings were tracked" in press().json()["detail"]
    job.kind = "digital_verification"  # its waveform is a counterexample, not the design at work
    assert press().json()["detail"] == "Run the digital simulation first. It must pass."


def test_a_deck_that_the_digital_part_names_too_still_counts(lab):
    project, projects, root, decks, job, _ = lab
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["design"]["dependencies"] = [decks[0]]
    record = job.model_dump() | {"settingsDigest": settings_digest(descriptor, "simulation")}
    (root / decks[0]).write_text(DECK + "* changed\n", encoding="utf-8")
    files = projects.input_fingerprint(project.model_copy(update={"descriptor": descriptor}))
    assert staleness(record, descriptor, files) == "design files changed since"


def test_a_changed_limit_makes_a_monte_carlo_result_old():
    descriptor = {"analog": {"netlist": "a.cir"}, "monteCarlo": {
        "samples": 25, "limits": [{"signal": "v(out)", "minimum": 0.4}]}}
    job = {"kind": "monte_carlo", "inputFingerprint": {"a.cir": "1"},
           "settingsDigest": settings_digest(descriptor, "monte_carlo")}
    assert staleness(job, descriptor, {"a.cir": "1"}) is None
    descriptor["monteCarlo"]["limits"][0]["minimum"] = 0.5
    assert staleness(job, descriptor, {"a.cir": "1"}) == "settings changed since"
    assert settings_digest(descriptor, "analog_simulation") == settings_digest(
        descriptor | {"monteCarlo": None}, "analog_simulation")
