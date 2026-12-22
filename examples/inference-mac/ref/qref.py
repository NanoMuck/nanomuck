"""qref: the bit-exact integer reference model of the quantised inference lab.

Everything in here is plain Python integers (the standard library only, no floating point except
the clearly marked float baseline column), so every Python 3 version produces identical numbers.
The RTL (src/qmac.sv, src/mv_accel.sv, src/sb_requant.sv) is checked against this file by
simulating the vectors that ref/gen_vectors.py derives from it.

Arithmetic specification (the contract between this file and the RTL)
---------------------------------------------------------------------
* Every value is a two's complement integer. ``bounds(b)`` is ``-2**(b-1) .. 2**(b-1)-1``.
* A product of two ``SB_DATA_BITS`` values is exact (it needs ``2*SB_DATA_BITS`` bits).
* Accumulation. The columns of a row are processed ``SB_LANES`` at a time. The products of one
  group are summed *exactly*, then added to the accumulator, then the sum is brought back into
  ``SB_ACC_BITS``: clamped to the bounds when ``SB_SAT`` is 1, wrapped (low bits kept) when it is
  0. The first group of a row starts from 0. An *overflow event* (``ovf``) is a group addition
  whose exact result did not fit ``SB_ACC_BITS``. Wrapping is associative, clamping is not: with
  ``SB_SAT=1`` the lane count changes where an accumulator clamps, so the reference takes
  ``lanes`` as an input and the RTL does the same grouping.
* Requantisation (accumulator to output): divide by ``2**SB_SHIFT`` with the rounding mode, then
  clamp (``SB_SAT=1``) or wrap (``SB_SAT=0``) to ``SB_OUT_BITS``. A *saturation event* (``sat``)
  is a requantised value that did not fit ``SB_OUT_BITS`` (clamped or wrapped).
* Rounding modes on NEGATIVE values follow the arithmetic (floor) shift, nothing is symmetric:

  - 0 truncate:      ``acc >> shift`` (floor).
  - 1 half up:       ``(acc + (1 << (shift-1))) >> shift``; ties go toward +infinity.
  - 2 nearest even:  floor plus one when the dropped bits exceed one half, and on an exact tie
                     the even neighbour. With ``shift == 0`` nothing is dropped in every mode.

  Worked examples (``acc / 2**shift`` is the exact quotient; every row is checked by the tests):

  ====  =====  ========  =====  ========  ============  =====================================
   acc  shift  quotient  trunc  half-up   nearest-even  note
  ====  =====  ========  =====  ========  ============  =====================================
     5      1       2.5      2         3             2  tie: even neighbour of 2 and 3 is 2
     7      1       3.5      3         4             4  tie: even neighbour is 4
    -5      1      -2.5     -3        -2            -2  tie: floor -3 is odd, so round up
    -3      1      -1.5     -2        -1            -2  tie: floor -2 is even, stay
    -1      1      -0.5     -1         0             0  tie: floor -1 is odd, so round up
     6      2       1.5      1         2             2  tie
    10      2       2.5      2         3             2  tie
   -10      2      -2.5     -3        -2            -2  tie
   -14      2      -3.5     -4        -3            -4  tie
     9      2      2.25      2         2             2  below the tie
    11      2      2.75      2         3             3  above the tie
    -9      2     -2.25     -3        -2            -2  below the tie (floor is -3)
   -11      2     -2.75     -3        -3            -3  above the tie
     8      4       0.5      0         1             0  tie
   -24      4      -1.5     -2        -1            -2  tie
  ====  =====  ========  =====  ========  ============  =====================================

* Argmax over the requantised outputs; the lowest index wins a tie (so two outputs that both
  clamp to the same maximum report the lower class).
* Weights and inputs are defined at 8 bits (the trained model and the glyph images). For another
  ``SB_DATA_BITS`` they are re-expressed with ``rescale_value``: a left shift when widening
  (exact), a half-up arithmetic shift followed by a clamp when narrowing.

Cycle behaviour of the accelerator (checked by the bench and the native tests)
-----------------------------------------------------------------------------
``cycles_per_inference = ROWS * (COLS // LANES) + 1``: one clock per group, plus one to publish the
result. It is counted from the clock edge after the one that samples ``start`` up to and including
the edge after which ``done`` is high. Weight loading (``SB_WEIGHT_MEM=1``) costs ``ROWS * COLS``
write cycles once, each input vector ``COLS`` write cycles, and the bench spends one more cycle
on the ``start`` pulse, so ``total = load + vectors * (COLS + 1 + cycles_per_inference)``.
"""

from __future__ import annotations

from dataclasses import dataclass

MASK32 = 0xFFFFFFFF
MULBERRY_INCREMENT = 0x6D2B79F5

ROUND_TRUNCATE = 0
ROUND_HALF_UP = 1
ROUND_NEAREST_EVEN = 2
ROUND_NAMES = ("truncate (floor)", "half up", "nearest even")

# name -> (minimum, maximum, default); SB_ROWS and SB_COLS are fixed by the trained model.
PARAMETERS = {
    "SB_DATA_BITS": (4, 12, 8),
    "SB_ACC_BITS": (12, 32, 24),
    "SB_LANES": (1, 12, 4),
    "SB_ROWS": (4, 4, 4),
    "SB_COLS": (36, 36, 36),
    "SB_SHIFT": (0, 16, 9),
    "SB_ROUND": (0, 2, 1),
    "SB_SAT": (0, 1, 1),
    "SB_OUT_BITS": (4, 12, 8),
    "SB_WEIGHT_MEM": (0, 1, 0),
}
# Per-stage defaults that differ from the table above, and the parameters each stage uses.
STAGE_DEFAULTS = {"mac": {}, "qmac": {"SB_ACC_BITS": 24}, "mv_accel": {"SB_ACC_BITS": 20}}
STAGE_PARAMETERS = {
    "mac": (),
    "qmac": ("SB_DATA_BITS", "SB_ACC_BITS", "SB_SHIFT", "SB_ROUND", "SB_SAT", "SB_OUT_BITS"),
    "mv_accel": tuple(PARAMETERS),
}
FIELD_OF = {
    "SB_DATA_BITS": "data_bits", "SB_ACC_BITS": "acc_bits", "SB_LANES": "lanes",
    "SB_ROWS": "rows", "SB_COLS": "cols", "SB_SHIFT": "shift", "SB_ROUND": "round_mode",
    "SB_SAT": "sat", "SB_OUT_BITS": "out_bits", "SB_WEIGHT_MEM": "weight_mem",
}

COUNTER_LIMIT = 0xFFFF  # the RTL event counters saturate at 16 bits

GRID = 6
PIXELS = GRID * GRID
CLASSES = ("bar", "cross", "ring", "slash")
IMAGE_BITS = 8
EVAL_SEED = 0x51B3C001
TRAIN_SEED = 0x51B3C002
EDGE_SEED = 0x51B3C003
EVAL_PER_CLASS = 6
TRAIN_PER_CLASS = 40
ON_LEVEL = 72
OFF_LEVEL = -40
NOISE = 24
FLIPS = 2


class ParamError(ValueError):
    """A parameter set that the lab refuses; the message names every problem."""


# --------------------------------------------------------------------------- integer PRNG

class Mulberry32:
    """The mulberry32 generator with integer-only output (the public-domain algorithm).

    ``next_u32`` returns the same 32-bit values as the original JavaScript implementation
    (``Math.imul`` based) for the same seed; ``below``, ``between`` and ``shuffle`` use only
    integer multiplications and shifts, so a run is reproducible on every platform."""

    def __init__(self, seed):
        self.state = seed & MASK32

    def next_u32(self):
        self.state = (self.state + MULBERRY_INCREMENT) & MASK32
        t = self.state
        t = ((t ^ (t >> 15)) * (t | 1)) & MASK32
        t ^= (t + (((t ^ (t >> 7)) * (t | 61)) & MASK32)) & MASK32
        return (t ^ (t >> 14)) & MASK32

    def below(self, n):
        """A value in 0 .. n-1 (multiply-shift, no float, no modulo bias worth the name)."""
        if n <= 0:
            raise ValueError("below() needs a positive bound")
        return (self.next_u32() * n) >> 32

    def between(self, low, high):
        """A value in low .. high inclusive."""
        return low + self.below(high - low + 1)

    def shuffle(self, items):
        """Fisher-Yates in place; returns the list for convenience."""
        for i in range(len(items) - 1, 0, -1):
            j = self.below(i + 1)
            items[i], items[j] = items[j], items[i]
        return items


# --------------------------------------------------------------------------- fixed-width helpers

def bounds(bits):
    """Smallest and largest signed value of ``bits`` bits."""
    return -(1 << (bits - 1)), (1 << (bits - 1)) - 1


def fits(value, bits):
    low, high = bounds(bits)
    return low <= value <= high


def saturate(value, bits):
    """Clamp to the signed range of ``bits`` bits."""
    low, high = bounds(bits)
    return low if value < low else high if value > high else value


def wrap(value, bits):
    """Keep the low ``bits`` bits and read them as a signed number."""
    modulus = 1 << bits
    value &= modulus - 1
    return value - modulus if value >= modulus >> 1 else value


def argmax(values):
    """Index of the largest value; the lowest index wins a tie."""
    best = 0
    for index in range(1, len(values)):
        if values[index] > values[best]:
            best = index
    return best


def round_shift(value, shift, mode):
    """``value / 2**shift`` rounded as ``mode`` says (see the module docstring)."""
    if shift == 0:
        return value
    floor = value >> shift  # Python's >> floors negative numbers: an arithmetic shift
    if mode == ROUND_TRUNCATE:
        return floor
    if mode == ROUND_HALF_UP:
        return (value + (1 << (shift - 1))) >> shift
    if mode == ROUND_NEAREST_EVEN:
        remainder = value - (floor << shift)  # 0 <= remainder < 2**shift
        half = 1 << (shift - 1)
        if remainder > half:
            return floor + 1
        if remainder < half:
            return floor
        return floor + (floor & 1)  # exact tie: the even neighbour
    raise ValueError(f"unknown rounding mode {mode}")


def requantize(acc, shift, mode, out_bits, sat):
    """Accumulator to output: ``(value, clipped)``; ``clipped`` is True when it did not fit."""
    rounded = round_shift(acc, shift, mode)
    if fits(rounded, out_bits):
        return rounded, False
    return (saturate(rounded, out_bits) if sat else wrap(rounded, out_bits)), True


def mac(acc, x, w, acc_bits, sat):
    """One multiply-accumulate: ``(new_accumulator, overflowed)``."""
    exact = acc + x * w
    if fits(exact, acc_bits):
        return exact, False
    return (saturate(exact, acc_bits) if sat else wrap(exact, acc_bits)), True


def accumulate(xs, ws, acc_bits, sat, lanes=1):
    """Dot product with the accelerator's lane grouping: ``(accumulator, overflow_events)``.

    The products of ``lanes`` consecutive terms are summed exactly and added to the accumulator
    in one step; a final partial group (only possible with ``lanes`` not dividing the length) is
    added the same way."""
    if len(xs) != len(ws):
        raise ValueError("feature and weight lists must have the same length")
    acc = 0
    events = 0
    for start in range(0, len(xs), lanes):
        group = sum(x * w for x, w in zip(xs[start:start + lanes], ws[start:start + lanes],
                                          strict=True))
        exact = acc + group
        if fits(exact, acc_bits):
            acc = exact
        else:
            events += 1
            acc = saturate(exact, acc_bits) if sat else wrap(exact, acc_bits)
    return acc, events


def rescale_value(value, from_bits, to_bits):
    """Re-express a signed ``from_bits`` number with ``to_bits`` bits (see the docstring)."""
    if to_bits >= from_bits:
        return value << (to_bits - from_bits)
    return saturate(round_shift(value, from_bits - to_bits, ROUND_HALF_UP), to_bits)


# --------------------------------------------------------------------------- parameters

@dataclass(frozen=True)
class Params:
    """One complete parameter set (the ten SB_* values)."""

    data_bits: int = 8
    acc_bits: int = 20
    lanes: int = 4
    rows: int = 4
    cols: int = 36
    shift: int = 9
    round_mode: int = ROUND_HALF_UP
    sat: int = 1
    out_bits: int = 8
    weight_mem: int = 0

    def defines(self):
        """The values keyed by their SB_* names, in the descriptor's order."""
        return {name: getattr(self, field) for name, field in FIELD_OF.items()}

    @classmethod
    def from_defines(cls, values):
        return cls(**{FIELD_OF[name]: value for name, value in values.items()})


def stage_defaults(stage):
    """Every parameter's default for a stage (``mac`` has none and is treated like ``mv_accel``)."""
    values = {name: item[2] for name, item in PARAMETERS.items()}
    values.update(STAGE_DEFAULTS.get(stage, STAGE_DEFAULTS["mv_accel"]))
    return values


def check_values(values):
    """Every problem with a complete or partial set of SB_* values (empty when valid)."""
    problems = []
    clean = {}
    for name, value in values.items():
        if name not in PARAMETERS:
            problems.append(f"{name} is not a parameter of this lab")
        elif type(value) is not int:
            problems.append(f"{name} must be an integer, got {value!r}")
        else:
            low, high, _ = PARAMETERS[name]
            if low == high and value != low:
                problems.append(f"{name} is fixed at {low} by the trained model, got {value}")
            elif not low <= value <= high:
                problems.append(f"{name} = {value} is outside {low}..{high}")
            else:
                clean[name] = value
    lanes, cols = clean.get("SB_LANES"), clean.get("SB_COLS", PARAMETERS["SB_COLS"][2])
    if lanes is not None and cols % lanes != 0:
        problems.append(f"SB_LANES ({lanes}) must divide SB_COLS ({cols}): every cycle consumes "
                        "whole groups of columns")
    data, acc = clean.get("SB_DATA_BITS"), clean.get("SB_ACC_BITS")
    if data is not None and acc is not None and acc < 2 * data:
        problems.append(f"SB_ACC_BITS ({acc}) must be at least 2 * SB_DATA_BITS ({2 * data}): "
                        "the accumulator has to hold one full product")
    return problems


def params_for(stage, overrides=None):
    """The validated ``Params`` of a stage: table defaults, stage defaults, then ``overrides``."""
    values = stage_defaults(stage)
    values.update(overrides or {})
    problems = check_values(values)
    if problems:
        raise ParamError("; ".join(problems))
    return Params.from_defines(values)


# --------------------------------------------------------------------------- inference

@dataclass(frozen=True)
class Inference:
    """Result of one matrix-vector product: accumulators, outputs, class and event counts."""

    acc: tuple
    out: tuple
    argmax: int
    ovf: int
    sat: int


def infer(x, weights, p):
    """The accelerator's result for one input vector.

    ``x`` has ``cols`` entries and ``weights`` is ``rows`` lists of ``cols`` entries, both already
    expressed with ``p.data_bits`` bits. ``ovf`` counts accumulator overflow events over all rows,
    ``sat`` the requantised outputs that did not fit ``p.out_bits``."""
    if p.lanes < 1 or len(x) % p.lanes != 0:
        raise ValueError("the lane count must divide the number of columns")
    accs, outs = [], []
    overflow_events = clipped_outputs = 0
    for row in weights:
        if len(row) != len(x):
            raise ValueError("every weight row needs one weight per input")
        acc, events = accumulate(x, row, p.acc_bits, p.sat, p.lanes)
        out, clipped = requantize(acc, p.shift, p.round_mode, p.out_bits, p.sat)
        accs.append(acc)
        outs.append(out)
        overflow_events += events
        clipped_outputs += 1 if clipped else 0
    return Inference(tuple(accs), tuple(outs), argmax(outs), overflow_events, clipped_outputs)


def qmac_run(terms, p):
    """The quantised MAC (stage 2) on one stream of ``(x, w)`` terms.

    Returns ``(accumulator, output, overflow_events, output_clipped)`` with the accumulator and
    the requantised output of the last term; one product is added per step (no lane grouping)."""
    acc = 0
    events = 0
    for x, w in terms:
        acc, overflowed = mac(acc, x, w, p.acc_bits, p.sat)
        events += 1 if overflowed else 0
    out, clipped = requantize(acc, p.shift, p.round_mode, p.out_bits, p.sat)
    return acc, out, events, 1 if clipped else 0


def predict_cycles(p, vectors):
    """The published cycle formulas for ``vectors`` inputs (see the module docstring)."""
    groups = p.cols // p.lanes
    per_inference = p.rows * groups + 1
    load = p.rows * p.cols if p.weight_mem else 0
    return {
        "cyclesPerInference": per_inference,
        "loadCycles": load,
        "inputCyclesPerVector": p.cols,
        "totalCycles": load + vectors * (p.cols + 1 + per_inference),
        "formula": (f"cycles per inference = ROWS * (COLS / LANES) + 1 = {p.rows} * "
                    f"({p.cols} / {p.lanes}) + 1 = {per_inference}; load cycles = ROWS * COLS "
                    "when SB_WEIGHT_MEM = 1 else 0; total = load + vectors * (COLS + 1 + "
                    "cycles per inference)"),
    }


QMAC_GAP_PERIOD = 3


def qmac_cycles(lengths):
    """Clock cycles the stage-2 bench spends on streams of the given lengths: one per term, one
    idle cycle after each stream, and one extra idle cycle inside every stream whose index is
    2 modulo ``QMAC_GAP_PERIOD`` and that has at least two terms (the gap proves ``valid=0``
    holds the accumulator)."""
    gaps = sum(1 for index, n in enumerate(lengths) if index % QMAC_GAP_PERIOD == 2 and n >= 2)
    return sum(lengths) + len(lengths) + gaps


# --------------------------------------------------------------------------- the glyph data

def glyph_mask(label, rng):
    """A 6x6 stroke pattern (row-major, 36 values 0/1) of one class with seeded jitter."""
    grid = [[0] * GRID for _ in range(GRID)]
    if label == 0:  # bar: a horizontal stroke two pixels thick, full width
        top = rng.between(1, 3)
        for row in (top, top + 1):
            for column in range(GRID):
                grid[row][column] = 1
    elif label == 1:  # cross: one full row and one full column
        column = rng.between(2, 3)
        row = rng.between(2, 3)
        for k in range(GRID):
            grid[row][k] = 1
            grid[k][column] = 1
    elif label == 2:  # ring: the outline of a centred 4x4 square (no position jitter)
        top = left = 1
        for k in range(4):
            grid[top][left + k] = grid[top + 3][left + k] = 1
            grid[top + k][left] = grid[top + k][left + 3] = 1
    elif label == 3:  # slash: an anti-diagonal stroke two pixels wide
        offset = rng.between(-1, 1)
        for row in range(GRID):
            for column in (GRID - 1 - row + offset, GRID - 2 - row + offset):
                if 0 <= column < GRID:
                    grid[row][column] = 1
    else:
        raise ValueError("a glyph class is 0..3")
    return [grid[row][column] for row in range(GRID) for column in range(GRID)]


def glyph_image(label, rng):
    """One 8-bit image: stroke pixels near ON_LEVEL, others near OFF_LEVEL, FLIPS random pixels
    inverted and uniform integer noise of +-NOISE on every pixel."""
    mask = glyph_mask(label, rng)
    for _ in range(FLIPS):
        mask[rng.below(PIXELS)] ^= 1
    return [(ON_LEVEL if lit else OFF_LEVEL) + rng.between(-NOISE, NOISE) for lit in mask]


def make_dataset(seed, per_class):
    """``per_class`` images of each class, interleaved (class = index modulo 4)."""
    rng = Mulberry32(seed)
    images, labels = [], []
    for _ in range(per_class):
        for label in range(len(CLASSES)):
            images.append(glyph_image(label, rng))
            labels.append(label)
    return images, labels


def eval_set():
    """The 24 evaluation images (4 classes x 6) and their labels. Never used for training."""
    return make_dataset(EVAL_SEED, EVAL_PER_CLASS)


def train_set():
    """The separate training images (4 classes x 40) and their labels."""
    return make_dataset(TRAIN_SEED, TRAIN_PER_CLASS)


def scale_to_bits(full_weights, bits):
    """Scale integer weights so that the largest magnitude becomes ``2**(bits-1) - 1`` (round half
    up, integers only). Returns ``(weights, scale)`` where ``scale`` is that largest magnitude."""
    scale = max(abs(value) for row in full_weights for value in row)
    if scale == 0:
        raise ValueError("cannot scale an all-zero model")
    limit = (1 << (bits - 1)) - 1
    scaled = [[(2 * value * limit + scale) // (2 * scale) for value in row] for row in full_weights]
    return scaled, scale


def quantize_vector(values, bits):
    """An 8-bit vector (weights or pixels) re-expressed with ``bits`` bits."""
    return [rescale_value(value, IMAGE_BITS, bits) for value in values]


def quantize_matrix(matrix, bits):
    return [quantize_vector(row, bits) for row in matrix]


def float_scores(image, full_weights, scale):
    """The float baseline: unscaled model weights divided by their scale against pixels divided by
    128, summed in a fixed order. Only + - * / on IEEE doubles, so every platform agrees. Used for
    the comparison column only, never for anything the RTL is checked against."""
    scores = []
    for row in full_weights:
        total = 0.0
        for weight, pixel in zip(row, image, strict=True):
            total += (weight / scale) * (pixel / 128.0)
        scores.append(total)
    return scores


def confusion(labels, predictions, classes=None):
    """``matrix[true][predicted]`` counts (four classes unless ``classes`` says otherwise)."""
    classes = len(CLASSES) if classes is None else classes
    matrix = [[0] * classes for _ in range(classes)]
    for label, guess in zip(labels, predictions, strict=True):
        matrix[label][guess] += 1
    return matrix


def correct_count(labels, predictions):
    return sum(1 for label, guess in zip(labels, predictions, strict=True) if label == guess)


# --------------------------------------------------------------------------- edge-case vectors

def stream_for_total(total, bits, max_terms=36):
    """A list of ``(x, w)`` terms (each within ``bits`` bits) whose exact dot product is ``total``,
    or None when more than ``max_terms`` terms would be needed."""
    _, high = bounds(bits)
    sign = 1 if total >= 0 else -1
    remaining = abs(total)
    terms = []
    while remaining:
        chunk = min(remaining, high * high)
        quotient, rest = divmod(chunk, high)
        if quotient:
            terms.append((high, sign * quotient))
        if rest:
            terms.append((rest, sign))
        remaining -= chunk
        if len(terms) > max_terms:
            return None
    return terms or [(0, 0)]


def qmac_edge_streams(p):
    """Directed streams for the quantised MAC: ``[(name, [(x, w), ...]), ...]``.

    They cover zero, single products of both signs, the all ``-2**(B-1)`` products that overflow
    a narrow accumulator, the largest positive and negative products, alternating extremes, a
    peak followed by a fall (clamping is not associative), exact rounding ties of both signs and
    both parities, and accumulators just below, at and just above the output clamp (with the
    rounding threshold on either side). A stream that needs more than 36 terms or an exact total
    outside the accumulator range is left out (for example ties at a very large shift)."""
    low, high = bounds(p.data_bits)
    streams = [
        ("zeros", [(0, 0)] * 4),
        ("single positive product", [(3, 5)]),
        ("single negative product", [(-3, 5)]),
        ("all -2^(B-1) products", [(low, low)] * 36),
        ("most negative products", [(low, high)] * 36),
        ("largest positive products", [(high, high)] * 36),
        ("alternating extremes",
         [((high, high) if i % 2 == 0 else (low, high)) for i in range(36)]),
        ("peak then fall", [(high, high)] * 18 + [(low, high)] * 18),
    ]
    half = (1 << (p.shift - 1)) if p.shift > 0 else 0
    out_low, out_high = bounds(p.out_bits)
    totals = []
    if p.shift > 0:
        for k in (-3, -2, -1, 0, 1, 2):
            totals.append((f"rounding tie {2 * k + 1}/2 ulp", (2 * k + 1) * half))
    for label, level in (("max-1", out_high - 1), ("max", out_high), ("max+1", out_high + 1),
                         ("min+1", out_low + 1), ("min", out_low), ("min-1", out_low - 1)):
        totals.append((f"output at clamp {label}", level << p.shift))
    if p.shift > 0:
        totals.extend([
            ("just below the tie above the clamp", (out_high << p.shift) + half - 1),
            ("on the tie above the clamp", (out_high << p.shift) + half),
            ("just above the tie above the clamp", (out_high << p.shift) + half + 1),
            ("just below the tie under the clamp", (out_low << p.shift) - half + 1),
            ("on the tie under the clamp", (out_low << p.shift) - half),
            ("just above the tie under the clamp", (out_low << p.shift) - half - 1),
        ])
    seen = set()
    for name, total in totals:
        if total in seen or not fits(total, p.acc_bits):
            continue
        seen.add(total)
        terms = stream_for_total(total, p.data_bits)
        if terms is not None:
            streams.append((name, terms))
    return streams


def mv_edge_vectors(weights, p, seed=EDGE_SEED, budget=6000):
    """Input vectors (already ``p.data_bits`` wide) that stress the accelerator for these weights.

    ``[(name, x), ...]``: zeros; per row the input that aligns every product with the largest
    positive and the largest negative sum (this overflows a narrow accumulator); all minimum and
    all maximum inputs; alternating extremes; the aligned input scaled down until the output sits
    just below and just above the clamp; and, found by a seeded search, inputs whose row
    accumulator lands exactly on a rounding tie of each sign and parity (none when SB_SHIFT is 0
    or the search budget is not enough)."""
    low, high = bounds(p.data_bits)
    cols = len(weights[0])
    vectors = [("zeros", [0] * cols)]
    aligned = []
    for index, row in enumerate(weights):
        up = [high if w >= 0 else low for w in row]
        down = [low if w >= 0 else high for w in row]
        aligned.append((up, down))
        vectors.append((f"row {index} aligned to the largest positive sum", up))
        vectors.append((f"row {index} aligned to the largest negative sum", down))
    vectors.append(("all -2^(B-1)", [low] * cols))
    vectors.append(("all 2^(B-1)-1", [high] * cols))
    vectors.append(("alternating extremes", [high if j % 2 == 0 else low for j in range(cols)]))

    out_low, out_high = bounds(p.out_bits)
    strongest = max(range(len(weights)), key=lambda r: (sum(abs(w) for w in weights[r]), -r))
    for name, source, beyond in (
            ("positive", aligned[strongest][0], lambda q: q > out_high),
            ("negative", aligned[strongest][1], lambda q: q < out_low)):
        found = None
        for factor in range(1, 65):
            scaled = [(value * factor) // 64 for value in source]
            acc, _ = accumulate(scaled, weights[strongest], p.acc_bits, p.sat, p.lanes)
            if beyond(round_shift(acc, p.shift, p.round_mode)):
                found = factor
                break
        if found is not None:
            for label, factor in (("just below", found - 1), ("just above", found)):
                if factor >= 1:
                    scaled = [(value * factor) // 64 for value in source]
                    vectors.append((f"row {strongest} {label} the {name} output clamp", scaled))

    if p.shift > 0:
        rng = Mulberry32(seed)
        mask = (1 << p.shift) - 1
        half = 1 << (p.shift - 1)
        wanted = [("positive", 0), ("positive", 1), ("negative", 0), ("negative", 1)]
        tiers = (max(high // 8, 1), max(high // 2, 1), high)
        found_ties = {}
        for attempt in range(budget):
            amplitude = tiers[attempt % 3]
            x = [saturate(rng.between(-amplitude, amplitude), p.data_bits) for _ in range(cols)]
            result = infer(x, weights, p)
            if result.ovf:
                continue
            for acc in result.acc:
                if (acc & mask) == half:  # a tie, for negative accumulators too (floor remainder)
                    key = ("positive" if acc > 0 else "negative", (acc >> p.shift) & 1)
                    if key not in found_ties:
                        found_ties[key] = x
            if len(found_ties) == len(wanted):
                break
        for key in wanted:
            if key in found_ties:
                parity = "odd" if key[1] else "even"
                vectors.append((f"rounding tie, {key[0]} accumulator, {parity} floor",
                                found_ties[key]))
    return vectors
