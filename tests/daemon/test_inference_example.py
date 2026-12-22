"""The quantised inference lab's example (examples/inference-mac): the bit-exact Python reference,
vector generation, the lab descriptor, and (opt-in, real WSL tools) the RTL simulated against the
reference in several settings with negative controls.

Always run, host Python only: the reference functions against hand-derived examples (rounding of
negative values, ties, saturation, lane grouping), PRNG golden values taken from the original
JavaScript mulberry32, byte-identical vector generation across runs and hash seeds, parameter
validation, recorded hashes, the descriptor against the daemon's own validator, the guide checks.

Native (NANOMUCK_NATIVE_TESTS=1, the managed WSL runtime through the daemon's own adapters):
the accelerator bench passes with mismatches 0 in eight settings (8-bit x 4 lanes, 4-bit x 1 lane,
12-bit x 12 lanes, saturation stress, wrap-around, weights in RAM, and the quantised MAC twice);
measured cycles equal the published formula; WSL Python 3.12 generates the same bytes as the host;
the negative controls fail (a changed expected constant, a changed define, a changed RTL rounding
rule, stale weights); the RTL refuses invalid parameters at elaboration; Yosys reads and
synthesises both tops; the IDE's RTL lint (verilator -Wall) stays "clean" at every stage; and the
structural clock/reset review reads the project's include folders (it skips itself with a stated
reason while adapters/digital.py still quotes -I options, which Yosys keeps).

NANOMUCK_INFERENCE_EXAMPLE=<folder> points the tests at another copy of the example (for
example a staging copy before it is installed); without the files the module is skipped.
"""

import asyncio
import hashlib
import importlib.util
import json
import os
import random
import re
import shutil
import subprocess
import sys
from fractions import Fraction
from math import floor
from pathlib import Path

import pytest
from nanomuckd.adapters.digital import DigitalAdapter
from nanomuckd.adapters.lint import RtlLintAdapter
from nanomuckd.adapters.verilator import SimulationFailed, VerilatorAdapter
from nanomuckd.events import EventHub
from nanomuckd.inference_lab import apply, describe, load_lab, stage_of, summary
from nanomuckd.jobs import JobManager
from nanomuckd.models import Job
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime import detect_runtime
from nanomuckd.runtime.wsl import WslRuntime
from nanomuckd.script_runner import ScriptRequest, ScriptRunner

sys.dont_write_bytecode = True  # never leave a __pycache__ in the example (templates are copied)

REPO = Path(__file__).resolve().parents[2]
EXAMPLE = Path(os.environ.get("NANOMUCK_INFERENCE_EXAMPLE")
               or REPO / "examples" / "inference-mac").resolve()
INSTALLED = EXAMPLE == (REPO / "examples" / "inference-mac").resolve()

pytestmark = pytest.mark.skipif(
    not (EXAMPLE / "ref" / "qref.py").is_file(),
    reason="the quantised inference lab example is not installed (examples/inference-mac/ref)")

native = pytest.mark.skipif(os.environ.get("NANOMUCK_NATIVE_TESTS") != "1",
                            reason="Requires native tools (NANOMUCK_NATIVE_TESTS=1)")

GENERATED = ("vectors.svh", "weights.svh", "expected_counts.svh", "reference-report.json")
JOB_IDS = []  # simulation jobs of this run: their object folders in the WSL /tmp are removed after

# SHA-256 of the 24 evaluation images and labels as compact JSON. A regression pin of the
# generator's output, not a derived value: the bytes are the same on Python 3.12 and 3.13.
EVAL_SET_SHA256 = "f102d4af29ef898071a1ada61273fb7c62ce92831df92e73960c98182da580d5"


def load_module(name):
    path = EXAMPLE / "ref" / f"{name}.py"
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module  # dataclasses look their module up here
    spec.loader.exec_module(module)
    return module


@pytest.fixture(scope="session")
def qref():
    return load_module("qref")


@pytest.fixture(scope="session")
def train(qref):
    return load_module("train")


@pytest.fixture(scope="session", autouse=True)
def remove_wsl_object_folders():
    yield
    if JOB_IDS:
        folders = [f"/tmp/nanomuck-{job}-obj" for job in JOB_IDS]
        subprocess.run(["wsl.exe", "--distribution", WslRuntime().distribution, "--user",
                        "siliconbench", "--exec", "rm", "-rf", *folders],
                       check=False, capture_output=True)


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def copy_example(tmp_path, name="lab"):
    root = tmp_path / name
    shutil.copytree(EXAMPLE, root,
                    ignore=shutil.ignore_patterns(".wafersmith", "__pycache__", "*.vcd"))
    return root


def run_generator(root, *args, hash_seed="0", check=True):
    """The reference script exactly as the script runner starts it: python -I -B, in the project."""
    env = {**os.environ, "PYTHONHASHSEED": hash_seed}
    done = subprocess.run([sys.executable, "-I", "-B", "ref/gen_vectors.py", *args], cwd=root,
                          capture_output=True, text=True, env=env, check=False)
    if check:
        assert done.returncode == 0, done.stdout + done.stderr
    return done


def report_of(root):
    return json.loads((Path(root) / "generated" / "reference-report.json").read_text("utf-8"))


def model_of():
    return json.loads((EXAMPLE / "model" / "weights.json").read_text("utf-8"))


# ------------------------------------------------------------------ PRNG

# First six 32-bit outputs of the original JavaScript mulberry32 (Math.imul, `>>> 0`), run with
# Node 24 for these seeds: an independent oracle, not produced by the Python code.
JAVASCRIPT_MULBERRY32 = {
    0: [1144304738, 1416247, 958946056, 627933444, 2007157716, 2340967985],
    1: [2693262067, 11749833, 2265367787, 4213581821, 4159151403, 1207330352],
    305419896: [455919406, 4042750857, 4036713555, 1004527575, 3885174651, 3342903291],
    4294967295: [3850105811, 813802916, 3073704848, 4054706436, 3630262831, 2315588663],
}


@pytest.mark.parametrize("seed", sorted(JAVASCRIPT_MULBERRY32))
def test_prng_matches_the_original_javascript_golden_values(qref, seed):
    rng = qref.Mulberry32(seed)
    assert [rng.next_u32() for _ in range(6)] == JAVASCRIPT_MULBERRY32[seed]


def test_prng_helpers_use_only_integer_multiply_and_shift(qref):
    gold = JAVASCRIPT_MULBERRY32[1]
    rng = qref.Mulberry32(1)
    assert [rng.below(10) for _ in range(6)] == [(value * 10) >> 32 for value in gold]
    rng = qref.Mulberry32(1)
    assert [rng.between(-5, 5) for _ in range(6)] == [-5 + ((value * 11) >> 32) for value in gold]
    # Fisher-Yates from the top: i = 4, 3, 2, 1 take j = (u32 * (i + 1)) >> 32 from the stream
    expected = list(range(5))
    for i, value in zip(range(4, 0, -1), gold, strict=False):
        j = (value * (i + 1)) >> 32
        expected[i], expected[j] = expected[j], expected[i]
    assert qref.Mulberry32(1).shuffle(list(range(5))) == expected
    # the same seed replays; a seed above 32 bits is folded to 32 bits like Math.imul would
    assert qref.Mulberry32(1).next_u32() == qref.Mulberry32(1 + (1 << 32)).next_u32()
    with pytest.raises(ValueError, match="positive"):
        qref.Mulberry32(1).below(0)


# ------------------------------------------------------------------ arithmetic, by hand

@pytest.mark.parametrize("value,bits,saturated,wrapped", [
    (300, 8, 127, 44), (-300, 8, -128, -44), (127, 8, 127, 127), (-128, 8, -128, -128),
    (128, 8, 127, -128), (-129, 8, -128, 127), (255, 8, 127, -1), (256, 8, 127, 0),
    (-256, 8, -128, 0), (0, 4, 0, 0), (5, 4, 5, 5), (8, 4, 7, -8), (-9, 4, -8, 7),
    (2**31, 32, 2**31 - 1, -2**31),
])
def test_saturate_and_wrap_worked_examples(qref, value, bits, saturated, wrapped):
    assert qref.saturate(value, bits) == saturated
    assert qref.wrap(value, bits) == wrapped
    assert qref.fits(value, bits) == (-(2 ** (bits - 1)) <= value <= 2 ** (bits - 1) - 1)


# (accumulator, shift, truncate, half up, nearest even), derived by hand from the specification:
# truncate = floor(acc / 2**shift), half up = floor((acc + 2**(shift-1)) / 2**shift), nearest
# even = the closest integer with an exact tie going to the even neighbour.
ROUNDING_TABLE = [
    (5, 1, 2, 3, 2), (7, 1, 3, 4, 4), (-5, 1, -3, -2, -2), (-3, 1, -2, -1, -2),
    (-1, 1, -1, 0, 0), (1, 1, 0, 1, 0), (3, 1, 1, 2, 2), (-7, 1, -4, -3, -4),
    (6, 2, 1, 2, 2), (10, 2, 2, 3, 2), (-10, 2, -3, -2, -2), (-14, 2, -4, -3, -4),
    (9, 2, 2, 2, 2), (11, 2, 2, 3, 3), (-9, 2, -3, -2, -2), (-11, 2, -3, -3, -3),
    (8, 4, 0, 1, 0), (24, 4, 1, 2, 2), (-8, 4, -1, 0, 0), (-24, 4, -2, -1, -2),
    (7, 0, 7, 7, 7), (-7, 0, -7, -7, -7), (0, 5, 0, 0, 0),
    (1, 16, 0, 0, 0), (-1, 16, -1, 0, 0), (32768, 16, 0, 1, 0), (-32768, 16, -1, 0, 0),
]


@pytest.mark.parametrize("acc,shift,truncated,half_up,even", ROUNDING_TABLE)
def test_rounding_worked_examples_including_negative_values_and_ties(
        qref, acc, shift, truncated, half_up, even):
    assert qref.round_shift(acc, shift, qref.ROUND_TRUNCATE) == truncated
    assert qref.round_shift(acc, shift, qref.ROUND_HALF_UP) == half_up
    assert qref.round_shift(acc, shift, qref.ROUND_NEAREST_EVEN) == even


def test_the_hand_table_and_the_reference_agree_with_exact_fraction_arithmetic(qref):
    """Independent oracles: floor of a Fraction, floor(x + 1/2), and Fraction's round-half-even."""
    for acc, shift, truncated, half_up, even in ROUNDING_TABLE:
        exact = Fraction(acc, 1 << shift)
        assert (floor(exact), floor(exact + Fraction(1, 2)), round(exact)) == (
            truncated, half_up, even), (acc, shift)
    rng = random.Random(2026)
    for _ in range(4000):
        shift = rng.randint(1, 16)
        acc = rng.randint(-(1 << 31), (1 << 31) - 1)
        if rng.random() < 0.3:  # land exactly on a tie
            acc = (rng.randint(-1000, 1000) << shift) | (1 << (shift - 1))
        exact = Fraction(acc, 1 << shift)
        assert qref.round_shift(acc, shift, 0) == floor(exact)
        assert qref.round_shift(acc, shift, 1) == floor(exact + Fraction(1, 2))
        assert qref.round_shift(acc, shift, 1) == (acc + (1 << (shift - 1))) >> shift
        assert qref.round_shift(acc, shift, 2) == round(exact)  # Fraction rounds half to even
    with pytest.raises(ValueError, match="rounding mode"):
        qref.round_shift(5, 1, 3)


@pytest.mark.parametrize("acc,shift,mode,bits,sat,value,clipped", [
    (1000, 2, 0, 8, 1, 127, True), (1000, 2, 0, 8, 0, -6, True),
    (-1000, 2, 0, 8, 1, -128, True), (-1000, 2, 0, 8, 0, 6, True),
    (508, 2, 1, 8, 1, 127, False), (510, 2, 0, 8, 1, 127, False),
    (510, 2, 1, 8, 1, 127, True), (510, 2, 2, 8, 1, 127, True),
    (-512, 2, 0, 8, 1, -128, False), (-514, 2, 0, 8, 1, -128, True),
    (-514, 2, 1, 8, 1, -128, False), (-514, 2, 2, 8, 1, -128, False),
    (8, 0, 0, 4, 1, 7, True), (8, 0, 0, 4, 0, -8, True), (-9, 0, 1, 4, 1, -8, True),
    (-9, 0, 1, 4, 0, 7, True), (7, 0, 2, 4, 1, 7, False), (-8, 0, 2, 4, 0, -8, False),
])
def test_requantize_clamps_or_wraps_and_flags_the_clipped_values(
        qref, acc, shift, mode, bits, sat, value, clipped):
    assert qref.requantize(acc, shift, mode, bits, sat) == (value, clipped)


@pytest.mark.parametrize("acc,x,w,bits,sat,expected", [
    (0, -128, -128, 24, 1, (16384, False)),
    (2000, 10, 10, 12, 1, (2047, True)), (2000, 10, 10, 12, 0, (-1996, True)),
    (-2000, -10, 10, 12, 1, (-2048, True)), (-2000, -10, 10, 12, 0, (1996, True)),
    (2047, 0, 5, 12, 1, (2047, False)), (2047, 1, 1, 12, 1, (2047, True)),
    (-2048, 0, 1, 12, 0, (-2048, False)),
])
def test_mac_worked_examples(qref, acc, x, w, bits, sat, expected):
    assert qref.mac(acc, x, w, bits, sat) == expected


@pytest.mark.parametrize("lanes,sat,expected", [
    (1, 1, (1047, 1)),   # 1500, 3000 clamps to 2047, then -1000
    (2, 1, (1047, 1)),   # [150, 150] clamps, then the partial group [-100]
    (3, 1, (2000, 0)),   # one group of 1500 + 1500 - 1000 never overflows
    (1, 0, (2000, 2)),   # wrapping gives the lane-independent result, with more events
    (3, 0, (2000, 0)),
])
def test_clamping_is_not_associative_so_the_lane_grouping_matters(qref, lanes, sat, expected):
    assert qref.accumulate([150, 150, -100], [10, 10, 10], 12, sat, lanes) == expected


def test_wrapping_accumulation_is_independent_of_the_lane_count(qref):
    rng = random.Random(11)
    for _ in range(200):
        xs = [rng.randint(-128, 127) for _ in range(36)]
        ws = [rng.randint(-128, 127) for _ in range(36)]
        results = {qref.accumulate(xs, ws, 14, 0, lanes)[0] for lanes in (1, 2, 3, 4, 6, 9, 12)}
        assert results == {qref.wrap(sum(x * w for x, w in zip(xs, ws, strict=True)), 14)}


def toy(qref, **changes):
    values = {"data_bits": 8, "acc_bits": 16, "lanes": 2, "rows": 2, "cols": 4, "shift": 2,
              "round_mode": 1, "sat": 1, "out_bits": 8, "weight_mem": 0, **changes}
    return qref.Params(**values)


def test_infer_on_a_toy_matrix_worked_by_hand(qref):
    weights = [[1, 2, 3, 4], [-1, -2, -3, -4]]
    x = [10, 20, 30, 40]  # 10 + 40 + 90 + 160 = 300 and -300
    result = qref.infer(x, weights, toy(qref))
    assert (result.acc, result.out, result.argmax, result.ovf, result.sat) == (
        (300, -300), (75, -75), 0, 0, 0)  # (300 + 2) >> 2 = 75, (-300 + 2) >> 2 = floor(-74.5)
    shifted = qref.infer(x, weights, toy(qref, shift=1))
    assert (shifted.out, shifted.sat, shifted.argmax) == ((127, -128), 2, 0)  # 150 and -150 clip
    tied = qref.infer([1, 1, 1, 1], [[1, 1, 1, 1], [1, 1, 1, 1]], toy(qref))
    assert tied.argmax == 0 and tied.acc == (4, 4)  # the lowest index wins a tie
    clamped = qref.infer([127] * 4, [[127] * 4, [100] * 4], toy(qref, shift=0, acc_bits=20))
    assert clamped.out == (127, 127) and clamped.argmax == 0 and clamped.sat == 2
    big = [[100] * 4]
    one = qref.infer([120, 120, 120, -120], big, toy(qref, lanes=1))
    two = qref.infer([120, 120, 120, -120], big, toy(qref))
    assert (one.acc, one.ovf) == ((20767,), 1)  # 12000, 24000, 36000 clamps to 32767, minus 12000
    assert (two.acc, two.ovf) == ((24000,), 0)  # 24000 then 12000 - 12000
    with pytest.raises(ValueError, match="lane"):
        qref.infer([1, 2, 3], [[1, 2, 3]], toy(qref))
    with pytest.raises(ValueError, match="one weight per input"):
        qref.infer([1, 2, 3, 4], [[1, 2, 3]], toy(qref))


def test_qmac_run_matches_the_stepwise_mac_and_requantize(qref):
    p = qref.Params(data_bits=6, acc_bits=12, shift=1, round_mode=2, sat=1, out_bits=8)
    # products 961, 961, -100: 1822 exactly, 911 after the shift, which clips to 127
    assert qref.qmac_run([(31, 31), (31, 31), (-10, 10)], p) == (1822, 127, 0, 1)
    # 961 three times reaches 2883, clamps to 2047 (one event); 2047 - 100 = 1947; 973.5 is a tie
    # whose floor 973 is odd, so nearest-even rounds up to 974, which clips to 127
    assert qref.qmac_run([(31, 31)] * 3 + [(-10, 10)], p) == (1947, 127, 1, 1)
    assert qref.qmac_run([(0, 0)] * 4, p) == (0, 0, 0, 0)


# ------------------------------------------------------------------ parameters

def test_parameter_table_defaults_and_stage_defaults(qref):
    assert {name: item[2] for name, item in qref.PARAMETERS.items()} == {
        "SB_DATA_BITS": 8, "SB_ACC_BITS": 24, "SB_LANES": 4, "SB_ROWS": 4, "SB_COLS": 36,
        "SB_SHIFT": 9, "SB_ROUND": 1, "SB_SAT": 1, "SB_OUT_BITS": 8, "SB_WEIGHT_MEM": 0}
    assert qref.params_for("qmac").acc_bits == 24
    assert qref.params_for("mv_accel").acc_bits == 20
    assert qref.params_for("mv_accel", {"SB_ACC_BITS": 28}).acc_bits == 28


@pytest.mark.parametrize("values,message", [
    ({"SB_LANES": 5}, "SB_LANES (5) must divide SB_COLS (36)"),
    ({"SB_LANES": 0}, "SB_LANES = 0 is outside 1..12"),
    ({"SB_LANES": 36}, "SB_LANES = 36 is outside 1..12"),
    ({"SB_DATA_BITS": 13}, "SB_DATA_BITS = 13 is outside 4..12"),
    ({"SB_DATA_BITS": 3}, "SB_DATA_BITS = 3 is outside 4..12"),
    ({"SB_DATA_BITS": 12, "SB_ACC_BITS": 20},
     "SB_ACC_BITS (20) must be at least 2 * SB_DATA_BITS (24)"),
    ({"SB_SHIFT": 17}, "SB_SHIFT = 17 is outside 0..16"),
    ({"SB_ROUND": 3}, "SB_ROUND = 3 is outside 0..2"),
    ({"SB_SAT": 2}, "SB_SAT = 2 is outside 0..1"),
    ({"SB_OUT_BITS": 3}, "SB_OUT_BITS = 3 is outside 4..12"),
    ({"SB_WEIGHT_MEM": 2}, "SB_WEIGHT_MEM = 2 is outside 0..1"),
    ({"SB_COLS": 35}, "SB_COLS is fixed at 36 by the trained model"),
    ({"SB_ROWS": 5}, "SB_ROWS is fixed at 4 by the trained model"),
    ({"SB_LANES": 4.0}, "SB_LANES must be an integer"),
    ({"SB_LANES": True}, "SB_LANES must be an integer"),
    ({"SB_NOPE": 1}, "SB_NOPE is not a parameter of this lab"),
])
def test_invalid_parameter_sets_are_refused_with_a_message(qref, values, message):
    assert any(message in problem for problem in qref.check_values(values)), values
    with pytest.raises(qref.ParamError, match="must|outside|fixed|not a parameter"):
        qref.params_for("mv_accel", values)


def test_every_valid_lane_count_divides_the_columns(qref):
    assert [lanes for lanes in range(1, 13) if not qref.check_values({"SB_LANES": lanes})] == [
        1, 2, 3, 4, 6, 9, 12]


# ------------------------------------------------------------------ edge-case builders

def test_stream_for_total_hits_the_total_exactly_within_range(qref):
    for bits in (4, 6, 8, 12):
        low, high = qref.bounds(bits)
        for total in (0, 1, -1, 17, -17, 96, -96, 1000, -1000, 16129, -16129, 40000, -40000):
            terms = qref.stream_for_total(total, bits)
            if terms is None:
                assert abs(total) > 1000  # only large totals can need more than 36 terms
                continue
            assert sum(x * w for x, w in terms) == total
            assert len(terms) <= 36
            assert all(low <= x <= high and low <= w <= high for x, w in terms)
    assert qref.stream_for_total(10**6, 4) is None


def test_the_directed_streams_cover_ties_clamps_and_overflow_at_the_defaults(qref):
    p = qref.params_for("qmac")
    streams = dict(qref.qmac_edge_streams(p))
    for name in ("zeros", "all -2^(B-1) products", "alternating extremes", "peak then fall",
                 "output at clamp max", "output at clamp min", "on the tie above the clamp",
                 "on the tie under the clamp"):
        assert name in streams
    half = 1 << (p.shift - 1)
    totals = {name: sum(x * w for x, w in terms) for name, terms in streams.items()}
    ties = [total for total in totals.values() if total % (1 << p.shift) == half]
    assert any(t > 0 for t in ties) and any(t < 0 for t in ties)
    assert {(t >> p.shift) & 1 for t in ties} == {0, 1}  # even and odd floors, both signs
    assert totals["all -2^(B-1) products"] == 36 * 128 * 128


def test_the_directed_streams_overflow_a_narrow_accumulator(qref):
    p = qref.params_for("qmac", {"SB_DATA_BITS": 4, "SB_ACC_BITS": 12, "SB_SHIFT": 2})
    results = [qref.qmac_run(terms, p) for _, terms in qref.qmac_edge_streams(p)]
    assert sum(r[2] for r in results) > 0  # 36 * 64 = 2304 > 2047
    assert sum(r[3] for r in results) > 0


def test_the_matrix_vector_edge_vectors_contain_each_rounding_tie_kind(qref):
    p = qref.params_for("mv_accel")
    weights = qref.quantize_matrix(model_of()["weights"], p.data_bits)
    vectors = dict(qref.mv_edge_vectors(weights, p))
    kinds = {name for name in vectors if name.startswith("rounding tie")}
    assert kinds == {f"rounding tie, {sign} accumulator, {parity} floor"
                     for sign in ("positive", "negative") for parity in ("even", "odd")}
    mask, half = (1 << p.shift) - 1, 1 << (p.shift - 1)
    for name in kinds:
        result = qref.infer(vectors[name], weights, p)
        assert result.ovf == 0
        ties = [acc for acc in result.acc if (acc & mask) == half]
        assert ties, name
        assert all((acc > 0) == ("positive" in name) for acc in ties)
        assert all((((acc >> p.shift) & 1) == 1) == ("odd" in name) for acc in ties)
    # the aligned vectors push at least one output to each clamp; zeros stay at zero
    results = [qref.infer(x, weights, p) for x in vectors.values()]
    assert any(max(r.out) == 127 for r in results) and any(min(r.out) == -128 for r in results)
    assert qref.infer(vectors["zeros"], weights, p).acc == (0, 0, 0, 0)
    assert "row 0 aligned to the largest positive sum" in vectors


def test_a_narrow_accumulator_overflows_on_the_aligned_vectors(qref):
    p = qref.params_for("mv_accel", {"SB_ACC_BITS": 16, "SB_SHIFT": 4})
    weights = qref.quantize_matrix(model_of()["weights"], 8)
    assert sum(qref.infer(x, weights, p).ovf for _, x in qref.mv_edge_vectors(weights, p)) > 0


# ------------------------------------------------------------------ the glyph data and model

def test_the_glyph_set_is_24_images_of_four_classes_and_is_reproducible(qref):
    images, labels = qref.eval_set()
    assert len(images) == 24 and labels == [0, 1, 2, 3] * 6
    assert all(len(image) == 36 for image in images)
    assert all(-128 <= value <= 127 for image in images for value in image)
    assert qref.eval_set() == (images, labels)
    train_images, train_labels = qref.train_set()
    assert len(train_images) == 160 and sorted(set(train_labels)) == [0, 1, 2, 3]
    assert not any(image in train_images for image in images)  # held out from training
    flat = json.dumps([images, labels], separators=(",", ":")).encode("utf-8")
    assert hashlib.sha256(flat).hexdigest() == EVAL_SET_SHA256


def test_the_glyph_masks_have_their_class_shape(qref):
    rng = qref.Mulberry32(5)
    for _ in range(30):
        bar, cross, ring, slash = (qref.glyph_mask(label, rng) for label in range(4))
        assert sum(bar) == 12 and sum(ring) == 12 and sum(cross) == 11
        assert all(value in (0, 1) for mask in (bar, cross, ring, slash) for value in mask)
        assert 9 <= sum(slash) <= 11
    with pytest.raises(ValueError, match="class"):
        qref.glyph_mask(4, rng)


def test_the_model_file_is_consistent_and_training_reproduces_it(qref, train):
    text = (EXAMPLE / "model" / "weights.json").read_bytes().decode("utf-8")
    assert "\r" not in text
    model = json.loads(text)
    weights = model["weights"]
    assert len(weights) == 4 and all(len(row) == 36 for row in weights)
    assert all(-128 <= w <= 127 for row in weights for w in row)
    assert model["classes"] == ["bar", "cross", "ring", "slash"] and "no bias" in model["name"]
    digest = hashlib.sha256(json.dumps(weights, separators=(",", ":")).encode("utf-8")).hexdigest()
    assert model["weightsSha256"] == digest
    assert model["training"]["seed"] == train.SEED and model["training"]["epochs"] == train.EPOCHS
    assert "python3 -I -B ref/train.py" in model["training"]["command"]
    assert model["evaluation"]["images"] == 24
    assert "on this 24-image synthetic set" in model["evaluation"]["dataset"]
    assert train.render(train.build_model()) == text  # byte for byte
    assert train.main(["--check"]) == 0


def test_train_check_does_not_write_and_refuses_unknown_arguments(tmp_path):
    root = copy_example(tmp_path)
    before = (root / "model" / "weights.json").read_bytes()
    command = [sys.executable, "-I", "-B", "ref/train.py"]
    done = subprocess.run(command, cwd=root, check=False, capture_output=True, text=True)
    assert done.returncode == 0 and "nothing was retrained" in done.stdout
    assert (root / "model" / "weights.json").read_bytes() == before
    (root / "model" / "weights.json").write_bytes(before.replace(b'"seed": 7', b'"seed": 8'))
    done = subprocess.run([*command, "--check"], cwd=root, check=False, capture_output=True,
                          text=True)
    assert done.returncode == 1 and "differs" in done.stderr
    assert subprocess.run([*command, "--bogus"], cwd=root, check=False, capture_output=True,
                          text=True).returncode == 2


# ------------------------------------------------------------------ vector generation

def test_generation_is_byte_identical_across_runs_and_hash_seeds_and_equals_the_committed_files(
        tmp_path):
    first = copy_example(tmp_path, "first")
    second = copy_example(tmp_path, "second")
    for folder in (first, second):
        shutil.rmtree(folder / "generated")
    run_generator(first, hash_seed="0")
    run_generator(second, hash_seed="12345")
    for name in GENERATED:
        a = (first / "generated" / name).read_bytes()
        assert a == (second / "generated" / name).read_bytes(), name
        assert a == (EXAMPLE / "generated" / name).read_bytes(), f"{name} is out of date"
        assert b"\r" not in a and a.endswith(b"\n")
    run_generator(first, hash_seed="7")  # a third run over its own output changes nothing
    assert (first / "generated" / "vectors.svh").read_bytes() == (
        second / "generated" / "vectors.svh").read_bytes()


def test_generated_files_carry_the_recorded_hashes():
    report = report_of(EXAMPLE)
    assert sorted(report["files"]) == sorted(
        [f"generated/{name}" for name in GENERATED[:3]] + ["model/weights.json"])
    for relative, recorded in report["files"].items():
        assert sha256(EXAMPLE / relative) == recorded, relative
    assert report["tool"] == "qref.py" and report["script"] == "ref/gen_vectors.py"
    assert "script-manifest.json" in report["python"]["note"]


def test_the_report_has_the_documented_shape_and_honest_wording(qref):
    report = report_of(EXAMPLE)
    assert report["stage"] == "mv_accel" and report["images"] == 24
    assert report["params"] == qref.params_for("mv_accel").defines()
    assert report["stageParams"]["qmac"]["SB_ACC_BITS"] == 24
    assert report["stageParams"]["mv_accel"]["SB_ACC_BITS"] == 20
    assert "on this 24-image synthetic set" in report["accuracy"]["dataset"]
    assert "no claim is made for any other data" in report["accuracy"]["dataset"]
    for kind in ("float", "quantised"):
        assert report["accuracy"][kind]["total"] == 24
        assert 0 <= report["accuracy"][kind]["correct"] <= 24
    matrix = report["confusion"]["quantised"]
    assert sum(map(sum, matrix)) == 24 and all(sum(row) == 6 for row in matrix)
    assert report["confusion"]["classes"] == ["bar", "cross", "ring", "slash"]
    predicted = report["predicted"]
    assert predicted["cyclesPerInference"] == 4 * (36 // 4) + 1 == 37
    assert predicted["loadCycles"] == 0
    assert predicted["totalCycles"] == report["vectors"] * (36 + 1 + 37)
    assert report["vectors"] == report["vectorCounts"]["mv_accel"]["total"]
    assert report["vectorCounts"]["mv_accel"]["images"] == 24
    assert report["model"]["sha256"] == sha256(EXAMPLE / "model" / "weights.json")
    assert not re.search(r"\d{4}-\d{2}-\d{2}T", json.dumps(report))  # no timestamps


def test_generation_for_other_parameters_is_valid_and_consistent(qref, tmp_path):
    root = copy_example(tmp_path)
    arguments = ["SB_DATA_BITS=6", "SB_LANES=3", "SB_ROUND=2", "SB_SHIFT=5", "SB_ACC_BITS=14"]
    run_generator(root, *arguments)
    report = report_of(root)
    assert report["params"]["SB_DATA_BITS"] == 6 and report["params"]["SB_LANES"] == 3
    assert report["predicted"]["cyclesPerInference"] == 4 * 12 + 1
    assert report["stageParams"]["qmac"]["SB_ACC_BITS"] == 14  # an explicit value reaches both
    text = (root / "generated" / "weights.svh").read_text("utf-8")
    assert "SB_WGEN_DATA_BITS = 6" in text and "re-expressed with 6 bits" in text
    values = [int(v) for v in re.findall(r"sb_weight_rom = (-?\d+);", text)]
    assert len(values) == 144 and all(-32 <= v <= 31 for v in values)
    flat = [w for row in model_of()["weights"] for w in row]
    assert values == [qref.rescale_value(w, 8, 6) for w in flat]
    # --params JSON and KEY=VALUE give the same bytes
    other = copy_example(tmp_path, "other")
    run_generator(other, "--params", '{"SB_DATA_BITS": 6, "SB_LANES": 3, "SB_ROUND": 2, '
                                     '"SB_SHIFT": 5, "SB_ACC_BITS": 14}')
    for name in GENERATED:
        assert (root / "generated" / name).read_bytes() == (other / "generated" / name).read_bytes()


def test_generation_reads_the_projects_applied_defines(tmp_path):
    root = copy_example(tmp_path)
    projects = ProjectService()
    info = projects.open(str(root / "inference-mac.sbproj"))
    apply(projects, info, "mv_accel", {"SB_LANES": 6, "SB_WEIGHT_MEM": 1})
    run_generator(root)
    report = report_of(root)
    assert report["stage"] == "mv_accel"
    assert report["params"]["SB_LANES"] == 6 and report["params"]["SB_WEIGHT_MEM"] == 1
    assert report["predicted"]["loadCycles"] == 144
    assert report["predicted"]["totalCycles"] == 144 + report["vectors"] * (36 + 1 + 25)
    info = projects.open(str(root / "inference-mac.sbproj"))
    apply(projects, info, "qmac", {})
    run_generator(root)
    report = report_of(root)
    assert report["stage"] == "qmac" and "SB_LANES" not in report["params"]
    assert report["vectors"] == report["vectorCounts"]["qmac"]["streams"]
    assert report["predicted"]["totalCycles"] > 0 and "formula" in report["predicted"]
    run_generator(root, "SB_SHIFT=3")  # an explicit KEY=VALUE beats the project's define
    assert report_of(root)["params"]["SB_SHIFT"] == 3


@pytest.mark.parametrize("args,message", [
    (["SB_LANES=5"], "SB_LANES (5) must divide SB_COLS (36)"),
    (["SB_DATA_BITS=13"], "SB_DATA_BITS = 13 is outside 4..12"),
    (["SB_DATA_BITS=12", "SB_ACC_BITS=20"], "SB_ACC_BITS (20) must be at least 2 * SB_DATA_BITS"),
    (["SB_COLS=35"], "SB_COLS is fixed at 36"),
    (["SB_SHIFT=17"], "SB_SHIFT = 17 is outside 0..16"),
    (["SB_SHIFT=x"], "SB_SHIFT=x is not an integer"),
    (["SB_SHIFT"], "is not of the form SB_NAME=VALUE"),
    (["LANES=4"], "is not of the form SB_NAME=VALUE"),
    (["SB_UNKNOWN=1"], "SB_UNKNOWN is not a parameter of this lab"),
    (["--params", "{not json"], "--params is not valid JSON"),
    (["--params", "[1]"], "--params must be a JSON object"),
    (["--params", '{"SB_LANES": 2.5}'], "must be an integer"),
])
def test_invalid_parameters_are_refused_and_nothing_is_written(tmp_path, args, message):
    root = copy_example(tmp_path)
    before = {name: (root / "generated" / name).read_bytes() for name in GENERATED}
    done = run_generator(root, *args, check=False)
    assert done.returncode == 2, done.stdout + done.stderr
    assert message in done.stderr
    assert {name: (root / "generated" / name).read_bytes() for name in GENERATED} == before


def test_a_project_define_that_is_not_valid_is_refused(tmp_path):
    root = copy_example(tmp_path)
    descriptor = json.loads((root / "inference-mac.sbproj").read_text("utf-8"))
    descriptor["design"]["defines"] = {"SB_LANES": "5", "OTHER": "1"}
    (root / "inference-mac.sbproj").write_text(json.dumps(descriptor), encoding="utf-8")
    done = run_generator(root, check=False)
    assert done.returncode == 2 and "must divide SB_COLS" in done.stderr
    descriptor["design"]["defines"] = {"SB_LANES": "four"}
    (root / "inference-mac.sbproj").write_text(json.dumps(descriptor), encoding="utf-8")
    done = run_generator(root, check=False)
    assert done.returncode == 2 and "is not an integer" in done.stderr


def test_check_mode_compares_and_never_writes(tmp_path):
    root = copy_example(tmp_path)
    done = run_generator(root, "--check")
    assert done.stdout.count("identical") == 4
    (root / "generated" / "vectors.svh").write_bytes(b"// edited\n")
    (root / "generated" / "weights.svh").unlink()
    done = run_generator(root, "--check", check=False)
    assert done.returncode == 1
    assert "vectors.svh: DIFFERS" in done.stdout and "weights.svh: missing" in done.stdout
    assert (root / "generated" / "vectors.svh").read_bytes() == b"// edited\n"
    assert not (root / "generated" / "weights.svh").exists()
    out = tmp_path / "elsewhere"
    run_generator(root, "--out", str(out), "SB_LANES=2")
    assert sorted(path.name for path in out.iterdir()) == sorted(GENERATED)
    assert (root / "generated" / "vectors.svh").read_bytes() == b"// edited\n"


def test_an_edited_model_is_refused_unless_explicitly_allowed(tmp_path):
    root = copy_example(tmp_path)
    path = root / "model" / "weights.json"
    text = path.read_text("utf-8")
    first = re.search(r'"weights": \[\n    \[(-?\d+),', text)
    edited = first.group(0).replace(first.group(1) + ",", str(int(first.group(1)) + 1) + ",", 1)
    path.write_text(text.replace(first.group(0), edited, 1), encoding="utf-8")
    done = run_generator(root, check=False)
    assert done.returncode == 2 and "model/weights.json was edited" in done.stderr
    run_generator(root, "--allow-edited-model")
    assert report_of(root)["model"]["editedAfterTraining"] is True


def test_the_generated_headers_have_the_documented_structure():
    vectors = (EXAMPLE / "generated" / "vectors.svh").read_text("utf-8")
    for name in ("SB_GEN_Q_DATA_BITS", "SB_GEN_MV_WEIGHT_MEM", "SB_Q_STREAMS", "SB_Q_X", "SB_Q_W",
                 "SB_Q_ACC", "SB_Q_OUT", "SB_NVEC", "SB_NIMAGES", "SB_LABEL", "SB_X",
                 "SB_EXP_ACC", "SB_EXP_OUT", "SB_EXP_CLASS"):
        assert re.search(rf"localparam int {name}\b", vectors), name
    counts = (EXAMPLE / "generated" / "expected_counts.svh").read_text("utf-8")
    for name in ("SB_EXP_Q_OVF", "SB_EXP_Q_SAT", "SB_EXP_MV_OVF", "SB_EXP_MV_SAT"):
        assert re.search(rf"localparam int {name} = \d+;", counts), name
    weights = (EXAMPLE / "generated" / "weights.svh").read_text("utf-8")
    assert "function automatic logic signed" in weights and "$error(" in weights
    for text in (vectors, counts, weights):
        assert text.startswith("//") and "DO NOT EDIT" in text


# ------------------------------------------------------------------ descriptor and project

def test_the_descriptor_validates_with_the_daemons_own_code_and_every_stage_applies(tmp_path):
    root = copy_example(tmp_path)
    projects = ProjectService()
    info = projects.open(str(root / "inference-mac.sbproj"))
    load = load_lab(projects, info)
    assert load.errors == [], describe(load.errors)
    assert load.warnings == [], describe(load.warnings)
    lab = load.lab
    assert list(lab.stages) == ["mac", "qmac", "mv_accel"]
    assert stage_of(lab, info.descriptor) == "mac"
    for stage_id in lab.stages:
        info = apply(projects, info, stage_id, {})
        assert stage_of(lab, info.descriptor) == stage_id
        assert summary(projects, info, lab)["stage"] == stage_id
    for preset in lab.data["presets"]:  # each from the project as the previous one left it
        info = apply(projects, info, preset["stage"], preset["values"])
        defines = info.descriptor["design"]["defines"]
        assert {name: int(defines[name]) for name in preset["values"]} == preset["values"]
    assert [item["id"] for item in lab.data["presets"]] == [
        "baseline", "narrow", "wide", "serial", "stress", "weight-ram"]
    with pytest.raises(ProjectError, match="must divide SB_COLS"):
        apply(projects, info, "mv_accel", {"SB_LANES": 5})
    fingerprint = projects.input_fingerprint(info)
    assert [name for name, value in fingerprint.items() if value == "missing"] == []
    assert {"src/sb_params.svh", "generated/vectors.svh", "model/weights.json"} <= set(fingerprint)


def test_the_descriptor_agrees_with_the_reference_parameter_table(qref):
    data = json.loads((EXAMPLE / "ai" / "inference-lab.json").read_text("utf-8"))
    table = {item["id"]: item for item in data["parameters"]}
    assert list(table) == list(qref.PARAMETERS)
    for name, (low, high, default) in qref.PARAMETERS.items():
        assert (table[name]["min"], table[name]["max"], table[name]["default"]) == (
            low, high, default)
        assert table[name]["type"] == "int"
        assert table[name]["description"] and table[name]["label"]
    stages = {item["id"]: item for item in data["stages"]}
    for stage, defaults in qref.STAGE_DEFAULTS.items():
        assert stages[stage].get("defaults", {}) == defaults, stage
    for stage, names in qref.STAGE_PARAMETERS.items():
        listed = stages[stage].get("parameters")
        assert (list(names) if listed is None else listed) == list(names), stage
    for preset in data["presets"]:  # every preset is a valid parameter set for the reference
        qref.params_for(preset["stage"], preset["values"])
    rules = {rule["id"]: rule["expr"] for rule in data["rules"]}
    assert rules == {"lanes-divide-cols": "SB_COLS % SB_LANES == 0",
                     "acc-holds-a-product": "SB_ACC_BITS >= 2 * SB_DATA_BITS"}
    scripts = {item["id"]: item for item in data["scripts"]}
    assert scripts["vectors"]["path"] == "ref/gen_vectors.py"
    assert data["reference"]["report"] in scripts["vectors"]["outputs"]
    assert set(scripts["vectors"]["outputs"]) == {f"generated/{name}" for name in GENERATED}
    assert scripts["verify-model"]["args"] == ["--check"]
    assert not scripts["verify-model"].get("outputs")


def test_the_project_keeps_the_stage_one_settings_and_lists_every_input():
    descriptor = json.loads((EXAMPLE / "inference-mac.sbproj").read_text("utf-8"))
    assert descriptor["simulation"] == {"engine": "verilator", "top": "inference_mac_tb",
                                        "trace": True}
    assert descriptor["design"]["top"] == "inference_mac"
    assert descriptor["asic"]["clock"] == {"port": "clk", "periodNs": 25}
    assert descriptor["asic"]["pdk"] == "sky130A" and "defines" not in descriptor["design"]
    design = descriptor["design"]
    assert design["sources"][0] == "src/inference_mac.sv"
    assert design["testbenches"][0] == "tb/inference_mac_tb.sv"
    assert design["includeDirs"] == ["src", "generated"]
    assert {"src/qmac.sv", "src/mv_accel.sv", "src/sb_requant.sv"} <= set(design["sources"])
    assert {"tb/qmac_tb.sv", "tb/mv_accel_tb.sv"} <= set(design["testbenches"])
    for relative in design["sources"] + design["testbenches"] + design["dependencies"]:
        assert (EXAMPLE / relative).is_file(), relative
    assert {"model/weights.json", "generated/vectors.svh", "generated/weights.svh",
            "generated/expected_counts.svh"} <= set(design["dependencies"])


def test_the_original_stage_one_files_are_unchanged():
    for relative in ("src/inference_mac.sv", "tb/inference_mac_tb.sv"):
        committed = subprocess.run(
            ["git", "show", f"HEAD:examples/inference-mac/{relative}"], cwd=REPO, check=False,
            capture_output=True)
        if committed.returncode != 0:
            pytest.skip("git history is not available")
        assert (EXAMPLE / relative).read_bytes().replace(b"\r\n", b"\n") == (
            committed.stdout.replace(b"\r\n", b"\n")), relative


@pytest.mark.skipif(not INSTALLED, reason="the template is created from the installed example")
def test_the_template_still_creates_a_valid_project(tmp_path):
    project = ProjectService().create(str(tmp_path), "Lab Copy", "inference-mac")
    root = Path(project.root)
    assert (root / "README.md").is_file() and (root / "GUIDE.md").is_file()
    assert project.descriptor["simulation"]["trace"] and project.descriptor["design"]["testbenches"]
    assert not (root / ".wafersmith").exists() and not list(root.rglob("__pycache__"))
    assert (root / "ref" / "qref.py").is_file() and (root / "ai" / "inference-lab.json").is_file()
    service = ProjectService()
    assert load_lab(service, service.open(project.descriptorPath)).errors == []


def test_readme_and_guide_keep_the_required_structure_and_link_every_input():
    guide = (EXAMPLE / "GUIDE.md").read_text("utf-8")
    readme = (EXAMPLE / "README.md").read_text("utf-8")
    for heading in ("Before you start", "File map", "Step-by-step workflow",
                    "Expected observations", "Parameters and safe experiments",
                    "Troubleshooting", "Completion checklist and limits"):
        assert f"## {heading}" in guide
    assert "not tapeout-ready certification" in guide and "[GUIDE.md](GUIDE.md)" in readme
    descriptor = json.loads((EXAMPLE / "inference-mac.sbproj").read_text("utf-8"))
    design = descriptor["design"]
    extras = ["ref/qref.py", "ref/gen_vectors.py", "ref/train.py", "ai/inference-lab.json"]
    for relative in design["sources"] + design["testbenches"] + design["dependencies"] + extras:
        assert f"]({relative})" in guide, relative
    for target in re.findall(r"\[[^\]]+\]\(([^)]+)\)", guide + readme):
        assert not target.startswith(("http:", "https:")), target
        assert (EXAMPLE / target).is_file(), target
    assert "What is in this sample" in readme[:2000]


def test_the_documents_quote_the_accuracy_and_cycles_the_files_record():
    report = report_of(EXAMPLE)
    readme = (EXAMPLE / "README.md").read_text("utf-8")
    accuracy = report["accuracy"]
    sentence = (f"float baseline {accuracy['float']['correct']} of {accuracy['float']['total']}, "
                f"quantised reference {accuracy['quantised']['correct']} of "
                f"{accuracy['quantised']['total']} on this 24-image synthetic set")
    assert sentence in readme
    assert f"{report['predicted']['cyclesPerInference']} cycles" in readme
    lowered = readme.lower()
    assert "not performed" in lowered and "tapeout" in lowered
    assert "place and route" in lowered  # the FPGA limits are stated


# ================================================================== native, real tools

CASES = {
    "baseline": ("mv_accel", {}),
    "four-bit-serial": ("mv_accel", {"SB_DATA_BITS": 4, "SB_ACC_BITS": 12, "SB_LANES": 1,
                                     "SB_SHIFT": 1}),
    "twelve-bit-twelve-lanes": ("mv_accel", {"SB_DATA_BITS": 12, "SB_ACC_BITS": 28,
                                             "SB_LANES": 12, "SB_SHIFT": 14,
                                             "SB_OUT_BITS": 12}),
    "saturation-stress": ("mv_accel", {"SB_ACC_BITS": 16, "SB_SHIFT": 4, "SB_ROUND": 2}),
    "wrap-six-lanes-truncate": ("mv_accel", {"SB_ACC_BITS": 16, "SB_SAT": 0, "SB_LANES": 6,
                                            "SB_ROUND": 0, "SB_SHIFT": 5}),
    "weight-ram-two-lanes-even": ("mv_accel", {"SB_WEIGHT_MEM": 1, "SB_LANES": 2,
                                               "SB_ROUND": 2}),
    "qmac-default": ("qmac", {}),
    "qmac-narrow-saturating": ("qmac", {"SB_DATA_BITS": 4, "SB_ACC_BITS": 12, "SB_SHIFT": 2,
                                        "SB_ROUND": 2}),
}


def prepare(tmp_path, name, stage, values, generate=True):
    root = copy_example(tmp_path, name)
    projects = ProjectService()
    info = projects.open(str(root / "inference-mac.sbproj"))
    info = apply(projects, info, stage, values)
    if generate:
        run_generator(root)
    return projects, info, root


def edit_defines(root, changes):
    path = root / "inference-mac.sbproj"
    descriptor = json.loads(path.read_text("utf-8"))
    descriptor["design"]["defines"].update(changes)
    path.write_text(json.dumps(descriptor, indent=2), encoding="utf-8")


async def simulate(projects, info):
    """One simulation through the daemon's own job manager and adapter, on the real runtime."""
    manager = JobManager(VerilatorAdapter(detect_runtime(), projects), EventHub(), projects)
    created = await manager.create_simulation(info)
    JOB_IDS.append(created.id)
    job = await asyncio.wait_for(manager.wait(created.id), timeout=900)
    artifact = next((item for item in job.artifacts if item.name == "sb-result.json"), None)
    result = (json.loads((Path(info.root) / artifact.path).read_text("utf-8"))
              if artifact else None)
    return job, result


def explain(job):
    return f"{job.status}: {job.error}\n" + "\n".join(job.logs[-25:])


@native
@pytest.mark.parametrize("case", sorted(CASES))
async def test_the_bench_passes_bit_exactly_and_cycles_equal_the_formula(tmp_path, case):
    stage, values = CASES[case]
    projects, info, root = prepare(tmp_path, case, stage, values)
    job, result = await simulate(projects, info)
    assert job.status == "succeeded", explain(job)
    assert result["mismatches"] == 0 and result["params_match"] is True, result
    report = report_of(root)
    applied = {name: int(value) for name, value in info.descriptor["design"]["defines"].items()}
    assert result["params"] == {name: applied[name] for name in result["params"]}
    events = report["expectedEvents"][stage if stage == "qmac" else "mv_accel"]
    assert (result["ovf"], result["sat"]) == (events["ovf"], events["sat"])
    assert (result["expected_ovf"], result["expected_sat"]) == (events["ovf"], events["sat"])
    if stage == "qmac":
        assert result["vectors"] == report["vectorCounts"]["qmac"]["streams"]
        assert result["total_cycles"] == report["predicted"]["totalCycles"]
        if case == "qmac-narrow-saturating":
            assert result["ovf"] > 0 and result["sat"] > 0  # the 12-bit accumulator overflows
        return
    per_inference = 4 * (36 // applied["SB_LANES"]) + 1  # the published formula, written out
    load = 144 if applied["SB_WEIGHT_MEM"] else 0
    assert result["cycles_per_inference"] == result["predicted_cycles_per_inference"]
    assert result["cycles_per_inference"] == per_inference
    assert result["cycles_per_inference"] == report["predicted"]["cyclesPerInference"]
    assert result["load_cycles"] == load == report["predicted"]["loadCycles"]
    assert result["total_cycles"] == load + result["vectors"] * (36 + 1 + per_inference)
    assert result["total_cycles"] == report["predicted"]["totalCycles"]
    # 24 images plus the directed vectors that exist for these parameters (44 at the baseline)
    assert result["vectors"] == report["vectors"] >= 24 + 16 and result["images"] == 24
    assert result["vectors"] == report["vectorCounts"]["mv_accel"]["total"]
    # the RTL classifies the 24 images exactly as the reference does
    assert result["rtlAccuracy"] == {"correct": report["accuracy"]["quantised"]["correct"],
                                     "total": 24}
    if case == "saturation-stress":
        assert result["ovf"] > 0 and result["sat"] > 0  # accumulators and outputs both clamp
    if case == "wrap-six-lanes-truncate":
        assert result["ovf"] > 0  # the accumulator wraps instead of clamping
    if case == "baseline":
        assert result["vectors"] == 44 and result["cycles_per_inference"] == 37
        assert result["ovf"] == 0 and result["sat"] > 0  # only the directed vectors clamp


@native
async def test_the_lab_workflow_through_the_script_runner_and_the_summary(tmp_path):
    """Apply, generate with the daemon's script runner (WSL Python), simulate, read the summary."""
    root = copy_example(tmp_path, "workflow")
    projects = ProjectService()
    info = projects.open(str(root / "inference-mac.sbproj"))
    info = apply(projects, info, "mv_accel", {"SB_LANES": 6})
    runtime = detect_runtime()
    scripts = JobManager(ScriptRunner(runtime, projects), EventHub(), projects,
                         job_prefix="script", job_kind="digital_verification")
    request = ScriptRequest(descriptorPath=info.descriptorPath, script="ref/gen_vectors.py")
    created = await scripts.create_simulation(
        info, adapter=ScriptRunner(runtime, projects, request))
    job = await asyncio.wait_for(scripts.wait(created.id), timeout=300)
    assert job.status == "succeeded", explain(job)
    manifest = json.loads((root / ".wafersmith" / "runs" / job.id
                           / "script-manifest.json").read_text("utf-8"))
    assert manifest["exitCode"] == 0 and manifest["interpreter"]["version"]
    changed = {item["path"] for item in manifest["files"]["changed"]}
    assert {"generated/vectors.svh", "generated/reference-report.json"} <= changed
    # what WSL's Python 3.12 wrote equals what the host's Python generates for the same project
    host = copy_example(tmp_path, "host")
    host_projects = ProjectService()
    apply(host_projects, host_projects.open(str(host / "inference-mac.sbproj")), "mv_accel",
          {"SB_LANES": 6})
    run_generator(host)
    for name in GENERATED:
        assert (root / "generated" / name).read_bytes() == (host / "generated" / name).read_bytes()
    reopened = projects.open(info.descriptorPath)
    job, result = await simulate(projects, reopened)
    assert job.status == "succeeded", explain(job)
    lab = load_lab(projects, reopened).lab
    after = summary(projects, projects.open(info.descriptorPath), lab)
    row = next(item for item in after["verified"] if item["target"] == "simulation")
    assert row["status"] == "verified" and "0 mismatches" in row["detail"]
    assert after["simulation"]["paramsMatch"] is True and after["simulation"]["stale"] is False
    assert after["reference"]["report"]["predicted"]["cyclesPerInference"] == 25
    assert result["cycles_per_inference"] == 25


@native
async def test_wsl_python_generates_the_same_bytes_as_the_host(tmp_path):
    runtime = detect_runtime()
    cases = (("default", []),
             ("other", ["SB_DATA_BITS=5", "SB_LANES=9", "SB_ROUND=0", "SB_SHIFT=3",
                        "SB_ACC_BITS=16"]))
    for name, args in cases:
        host = copy_example(tmp_path, f"host-{name}")
        wsl = copy_example(tmp_path, f"wsl-{name}")
        for folder in (host, wsl):
            shutil.rmtree(folder / "generated")
        run_generator(host, *args)
        lines = []

        async def collect(line, lines=lines):
            lines.append(line)

        result = await runtime.run(["python3", "-I", "-B", "ref/gen_vectors.py", *args], wsl,
                                   collect, asyncio.Event())
        assert result.returncode == 0, "\n".join(lines)
        for file in GENERATED:
            assert (wsl / "generated" / file).read_bytes() == (
                host / "generated" / file).read_bytes(), (name, file)
    versions = []

    async def keep(line):
        versions.append(line)

    await runtime.run(["python3", "--version"], wsl, keep, asyncio.Event())
    assert versions and versions[0].startswith("Python 3."), versions


@native
async def test_the_model_check_script_finds_the_committed_model_under_the_runtimes_python(
        tmp_path):
    """The descriptor's second script (ref/train.py --check) retrains in memory under WSL's
    Python 3.12 and must find exactly the committed weights; it writes nothing."""
    root = copy_example(tmp_path, "model-check")
    lines = []

    async def collect(line):
        lines.append(line)

    result = await detect_runtime().run(["python3", "-I", "-B", "ref/train.py", "--check"], root,
                                        collect, asyncio.Event())
    assert result.returncode == 0, "\n".join(lines)
    assert any("nothing was retrained" in line for line in lines), lines
    assert (root / "model" / "weights.json").read_bytes() == (
        EXAMPLE / "model" / "weights.json").read_bytes()


@native
async def test_negative_control_one_changed_expected_constant_fails_the_bench(tmp_path):
    projects, info, root = prepare(tmp_path, "control-constant", "mv_accel", {})
    path = root / "generated" / "vectors.svh"
    text = path.read_text("utf-8")
    match = re.search(r"(localparam int SB_EXP_ACC \[0:\d+\] = '\{\n  // [^\n]*\n  )(-?\d+)", text)
    changed = text.replace(match.group(0), match.group(1) + str(int(match.group(2)) + 1), 1)
    assert changed != text
    path.write_bytes(changed.encode("utf-8"))
    job, result = await simulate(projects, projects.open(info.descriptorPath))
    assert job.status == "failed" and "Simulation failed" in (job.error or ""), explain(job)
    assert result is not None and result["mismatches"] >= 1
    first = result["first_mismatch"]
    assert first["field"] == "acc[0]" and first["vector"] == 0
    assert first["expected"] - first["actual"] == 1
    assert any(line.startswith("FAIL:") for line in job.logs)
    assert len([line for line in job.logs if line.startswith("SB_RESULT ")]) == 1  # before $fatal


@native
async def test_negative_control_a_changed_rounding_define_is_caught_as_stale_vectors(tmp_path):
    projects, info, root = prepare(tmp_path, "control-define", "mv_accel", {})
    edit_defines(root, {"SB_ROUND": "2"})  # the RTL changes, the reference does not
    job, result = await simulate(projects, projects.open(info.descriptorPath))
    assert job.status == "failed", explain(job)
    assert result["params_match"] is False and result["params"]["SB_ROUND"] == 2
    assert any("generated for other parameters" in line and "SB_ROUND" in line
               for line in job.logs)
    # the stale-parameter report is not the only finding: the comparison runs on and counts the
    # vectors whose rounding really differs (the ties with an even floor)
    assert result["mismatches"] >= 1


MUTATIONS = {
    "half-up-behaves-like-nearest-even": (
        1, "(ROUND == 1) ? half_bit\n", "(ROUND == 1) ? (half_bit & (rest_set | floor_odd))\n"),
    "nearest-even-behaves-like-half-up": (
        2, "(half_bit & (rest_set | floor_odd))\n                  : 1'b0;",
        "half_bit\n                  : 1'b0;"),
}


@native
@pytest.mark.parametrize("name", sorted(MUTATIONS))
async def test_negative_control_a_changed_rtl_rounding_rule_is_caught(tmp_path, name):
    mode, old, new = MUTATIONS[name]
    projects, info, root = prepare(tmp_path, "control-rtl", "mv_accel", {"SB_ROUND": mode})
    path = root / "src" / "sb_requant.sv"
    text = path.read_text("utf-8")
    assert old in text, "the mutation no longer matches the RTL"
    path.write_text(text.replace(old, new, 1), encoding="utf-8")  # the reference is untouched
    job, result = await simulate(projects, projects.open(info.descriptorPath))
    assert job.status == "failed", explain(job)
    assert result["mismatches"] >= 1 and result["params_match"] is True
    assert result["first_mismatch"]["field"].startswith(("out", "class"))


@native
async def test_negative_control_stale_weights_stop_the_compile_with_a_clear_message(tmp_path):
    projects, info, root = prepare(tmp_path, "control-weights", "mv_accel", {})
    edit_defines(root, {"SB_DATA_BITS": "6"})  # weights.svh is for 8 bits
    job, result = await simulate(projects, projects.open(info.descriptorPath))
    assert job.status == "failed" and "compilation failed" in (job.error or "")
    assert result is None
    assert any("weights.svh was generated for SB_DATA_BITS=8 but this build uses 6" in line
               for line in job.logs), explain(job)


@native
@pytest.mark.parametrize("define,value,message", [
    ("SB_LANES", "5", "SB_LANES (5) must divide SB_COLS (36)"),
    ("SB_ACC_BITS", "14", "SB_ACC_BITS (14) must be at least 2 * SB_DATA_BITS (16)"),
    ("SB_SHIFT", "20", "SB_SHIFT must be 0..16, got 20"),
    ("SB_ROUND", "3", "SB_ROUND must be 0 (truncate), 1 (half up) or 2 (nearest even)"),
])
async def test_the_rtl_refuses_invalid_parameters_at_elaboration(tmp_path, define, value, message):
    projects, info, root = prepare(tmp_path, "elaboration", "mv_accel", {})
    edit_defines(root, {define: value})
    job, _ = await simulate(projects, projects.open(info.descriptorPath))
    assert job.status == "failed" and "compilation failed" in (job.error or "")
    assert any(message in line for line in job.logs), explain(job)


@native
async def test_stage_one_still_passes_with_the_new_sources_in_the_project(tmp_path):
    root = copy_example(tmp_path, "stage-one")
    projects = ProjectService()
    info = projects.open(str(root / "inference-mac.sbproj"))
    job, result = await simulate(projects, info)
    assert job.status == "succeeded", explain(job)
    assert result is None  # the original bench prints no SB_RESULT line
    assert any("PASS: portable signed MAC" in line for line in job.logs)


async def review(adapter, info, name):
    """One of the daemon's review adapters (lint, structural review) on the real runtime:
    ``(SimulationFailed or None, log lines)``."""
    job = Job(id=name, kind="digital_verification", projectRoot=info.root, projectName=name)
    logs = []

    async def stage(*args):
        pass

    async def log(line):
        logs.append(line)

    try:
        await adapter.run(job, info, asyncio.Event(), stage, log)
    except SimulationFailed as error:
        return error, logs
    return None, logs


LINT_CASES = {
    "stage-one": ("mac", {}),
    "quantised-mac": ("qmac", {}),
    "accelerator-rom": ("mv_accel", {}),
    "accelerator-ram-serial": ("mv_accel", {"SB_WEIGHT_MEM": 1, "SB_LANES": 1}),
    "narrow-wrap-shift-beyond-the-width": ("mv_accel", {
        "SB_DATA_BITS": 4, "SB_ACC_BITS": 12, "SB_SHIFT": 16, "SB_ROUND": 2, "SB_SAT": 0}),
}


@native
@pytest.mark.parametrize("case", sorted(LINT_CASES))
async def test_the_ide_rtl_lint_is_clean_at_every_stage(tmp_path, case):
    """Run -> RTL lint (verilator --lint-only -Wall over every design source) said 'clean' for the
    original stage-1 project; the lab's files must not change that for any stage."""
    stage, values = LINT_CASES[case]
    projects, info, root = prepare(tmp_path, case, stage, values)
    failure, logs = await review(RtlLintAdapter(detect_runtime(), projects),
                                 projects.open(info.descriptorPath), "lint")
    assert failure is None, logs[-10:]
    report = json.loads((root / ".wafersmith" / "runs" / "lint" / "rtl-lint.json"
                         ).read_text("utf-8"))
    assert "-Wall" in report["command"] and "src/mv_accel.sv" in report["command"]
    assert report["status"] == "clean" and report["diagnostics"] == [], report["diagnostics"][:5]


@native
async def test_the_structural_review_reads_the_project_with_its_include_folders(tmp_path):
    """File -> structural clock/reset review (Yosys read_verilog + prep) of the stage-1 project
    whose design.includeDirs now holds src and generated."""
    projects, info, root = prepare(tmp_path, "review", "mac", {})
    failure, logs = await review(DigitalAdapter(detect_runtime(), projects, "cdc"),
                                 projects.open(info.descriptorPath), "review")
    # adapters/digital.py passes -I and -D unquoted (Yosys keeps the quotes of a quoted option), so
    # a project with design.includeDirs can be reviewed at all.
    assert failure is None, logs[-10:]
    report = json.loads((root / ".wafersmith" / "runs" / "review" / "cdc-report.json"
                         ).read_text("utf-8"))
    # The review ran and read the design: three registers, one clock domain, nothing crossing.
    # 'review_required' is the honest verdict while the external inputs have no declared domain.
    assert report["exitCode"] == 0 and report["status"] in {"completed", "review_required"}, report
    assert report["registerCount"] == 3 and report["crossings"] == [], report
    assert len(report["clockDomains"]) == 1 and report["readyForTapeout"] is False, report


YOSYS_CASES = {
    "baseline": {},
    "wide-ram": {"SB_DATA_BITS": 12, "SB_ACC_BITS": 28, "SB_LANES": 12, "SB_SHIFT": 14,
                 "SB_OUT_BITS": 12, "SB_WEIGHT_MEM": 1},
    "narrow-wrap": {"SB_DATA_BITS": 4, "SB_ACC_BITS": 12, "SB_LANES": 1, "SB_SHIFT": 0,
                    "SB_SAT": 0, "SB_ROUND": 2},
}


@native
@pytest.mark.parametrize("case", sorted(YOSYS_CASES))
async def test_yosys_reads_and_synthesises_the_rtl(tmp_path, case):
    """read_verilog -sv, hierarchy, synth -flatten for both tops, as the synthesis statistics and
    LibreLane read the project (include folders, defines)."""
    projects, info, root = prepare(tmp_path, case, "mv_accel", YOSYS_CASES[case])
    defines = " ".join(f"-D{name}={value}"
                       for name, value in info.descriptor["design"]["defines"].items())
    runtime = detect_runtime()
    for top in ("mv_accel", "qmac"):
        (root / f"{top}.ys").write_text(
            f"read_verilog -sv -Isrc -Igenerated {defines} src/sb_requant.sv src/qmac.sv "
            f"src/mv_accel.sv\nhierarchy -check -top {top}\nsynth -flatten -top {top}\nstat\n",
            encoding="utf-8")
        lines = []

        async def collect(line, lines=lines):
            lines.append(line)

        result = await runtime.run(["yosys", "-q", f"{top}.ys"], root, collect, asyncio.Event())
        assert result.returncode == 0, (top, lines[-20:])
        assert not [line for line in lines if "ERROR" in line], (top, lines[-20:])
