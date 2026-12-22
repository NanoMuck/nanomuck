#!/usr/bin/env python3
"""Generate the quantised inference lab's reference data (vectors, weight ROM, counts, report).

Reads the applied SB_* parameters, runs the bit-exact reference (ref/qref.py, integers only) and
writes four files into generated/ (LF line endings, no timestamps, so every run on every Python 3
version produces identical bytes):

  generated/vectors.svh          input vectors with expected accumulators, outputs and classes
  generated/weights.svh          the weight ROM (the model re-expressed with SB_DATA_BITS bits)
  generated/expected_counts.svh  expected overflow and saturation event counts
  generated/reference-report.json  parameters, counts, float vs quantised accuracy on the 24
                                   images, confusion matrices, predicted cycles, SHA-256 of
                                   every generated file and of the model

Parameters, strongest last: built-in defaults and the lab descriptor (ai/inference-lab.json), the
project's design.defines (the one *.sbproj next to this script's folder), SB_NAME=VALUE arguments
and --params '{"SB_LANES": 6}'. Invalid combinations are refused with a message naming each
problem (for example SB_LANES must divide SB_COLS) and nothing is written.

usage: python3 -I -B ref/gen_vectors.py [SB_NAME=VALUE ...] [--params JSON] [--stage ID]
                                         [--project DIR] [--out DIR] [--check]

--check regenerates in memory and compares with the files on disk (exit status 1 when any
differs); nothing is written. Run through the NanoMuck script runner this is an explicit
action: the script executes with your permissions inside the managed runtime.
"""

import argparse
import glob
import hashlib
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import qref  # noqa: E402

DEFAULT_ROOT = os.path.dirname(HERE)
OUTPUT_NAMES = ("vectors.svh", "weights.svh", "expected_counts.svh", "reference-report.json")
KNOWN_TOPS = {"inference_mac": "mac", "qmac": "qmac", "mv_accel": "mv_accel"}
NAME_PATTERN = re.compile(r"SB_[A-Z0-9_]+")
INT_PATTERN = re.compile(r"[+-]?[0-9]+")
PYTHON_NOTE = ("integer-only code: the interpreter version does not change a byte of the "
               "generated files; the version of a particular run is in the script runner's "
               "script-manifest.json")


class GenError(Exception):
    """A refusal that is reported to the user as a message, not a traceback."""


# --------------------------------------------------------------------------- inputs

def read_text(path):
    with open(path, "rb") as handle:
        return handle.read().decode("utf-8").replace("\r\n", "\n")


def read_json(path):
    return json.loads(read_text(path))


def sha256_text(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def project_state(root):
    """``(top, defines)`` of the single *.sbproj in ``root``; ``(None, {})`` when there is none."""
    found = sorted(glob.glob(os.path.join(root, "*.sbproj")))
    if len(found) != 1:
        return None, {}
    try:
        data = read_json(found[0])
    except (OSError, ValueError) as error:
        raise GenError(f"cannot read the project descriptor {os.path.basename(found[0])}") \
            from error
    design = data.get("design") or {}
    defines = design.get("defines") or {}
    if not isinstance(defines, dict):
        raise GenError("design.defines in the project descriptor must be an object")
    return design.get("top"), defines


def lab_descriptor(root):
    try:
        data = read_json(os.path.join(root, "ai", "inference-lab.json"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def descriptor_defaults(lab, stage):
    """Parameter defaults the lab descriptor states for a stage (only well-formed integers)."""
    values = {}
    for item in lab.get("parameters", []):
        if isinstance(item, dict) and item.get("id") in qref.PARAMETERS \
                and type(item.get("default")) is int:
            values[item["id"]] = item["default"]
    for item in lab.get("stages", []):
        if isinstance(item, dict) and item.get("id") == stage \
                and isinstance(item.get("defaults"), dict):
            for name, value in item["defaults"].items():
                if name in qref.PARAMETERS and type(value) is int:
                    values[name] = value
    return values


def stage_of(lab, top):
    """The lab stage a design top belongs to (None when it is not one of the lab's tops)."""
    for item in lab.get("stages", []):
        if isinstance(item, dict) and item.get("top") == top and isinstance(item.get("id"), str):
            return item["id"]
    return KNOWN_TOPS.get(top)


def parse_overrides(assignments, params_json):
    """SB_NAME=VALUE arguments and the --params JSON object as one dictionary of integers."""
    values = {}
    if params_json is not None:
        try:
            parsed = json.loads(params_json)
        except ValueError as error:
            raise GenError(f"--params is not valid JSON: {error}") from error
        if not isinstance(parsed, dict):
            raise GenError("--params must be a JSON object such as {\"SB_LANES\": 6}")
        for name, value in parsed.items():
            if type(value) is not int:
                raise GenError(f"--params {name} must be an integer, got {value!r}")
            values[name] = value
    for text in assignments:
        name, separator, value = text.partition("=")
        if not separator or not NAME_PATTERN.fullmatch(name):
            raise GenError(f"{text!r} is not of the form SB_NAME=VALUE")
        if not INT_PATTERN.fullmatch(value):
            raise GenError(f"{name}={value} is not an integer")
        values[name] = int(value)
    return values


def define_values(defines):
    """The integer SB_* entries of the project's design.defines (other defines are not ours)."""
    values = {}
    for name, raw in defines.items():
        if name in qref.PARAMETERS:
            if not isinstance(raw, str) or not INT_PATTERN.fullmatch(raw):
                raise GenError(f"design.defines {name}={raw!r} is not an integer")
            values[name] = int(raw)
    return values


def resolve(root, overrides, stage_hint):
    """Active stage and the validated parameter set of each stage.

    Returns ``(stage, {"qmac": Params, "mv_accel": Params})``. Both sections are always
    generated: a bench compares the values it is compiled with against the ones recorded in
    vectors.svh, so each section is built from that stage's own defaults, the project's defines
    and the explicit overrides."""
    top, defines = project_state(root)
    lab = lab_descriptor(root)
    stage = stage_hint or stage_of(lab, top) or "mv_accel"
    if stage == "mac":
        stage = "mv_accel"
    project = define_values(defines)
    problems = qref.check_values({**project, **overrides})
    if problems:
        raise GenError("invalid parameters: " + "; ".join(problems))
    sets = {}
    for name in ("qmac", "mv_accel"):
        used = qref.STAGE_PARAMETERS[name]
        values = {**qref.stage_defaults(name), **descriptor_defaults(lab, name)}
        values.update({key: value for key, value in project.items() if key in used})
        values.update({key: value for key, value in overrides.items() if key in used})
        try:
            sets[name] = qref.params_for(name, values)
        except qref.ParamError as error:
            raise GenError(f"invalid parameters for stage {name}: {error}") from error
    return stage, sets


def load_model(root, allow_edited):
    path = os.path.join(root, "model", "weights.json")
    try:
        text = read_text(path)
        model = json.loads(text)
    except (OSError, ValueError) as error:
        raise GenError(f"cannot read model/weights.json: {error}") from error
    weights = model.get("weights")
    full = (model.get("fullPrecision") or {}).get("weights")
    scale = (model.get("fullPrecision") or {}).get("scale")
    shape_ok = (isinstance(weights, list) and len(weights) == qref.PARAMETERS["SB_ROWS"][2]
                and all(isinstance(row, list) and len(row) == qref.PIXELS for row in weights))
    if not shape_ok or not isinstance(full, list) or type(scale) is not int or scale <= 0:
        raise GenError("model/weights.json does not have the expected 4 x 36 weights and the "
                       "full-precision copy with its scale")
    limit = 1 << (qref.IMAGE_BITS - 1)
    if any(type(w) is not int or not -limit <= w < limit for row in weights for w in row):
        raise GenError("model/weights.json holds weights outside the signed 8-bit range")
    edited = hashlib.sha256(json.dumps(weights, separators=(",", ":")).encode("utf-8")
                            ).hexdigest() != model.get("weightsSha256")
    if edited and not allow_edited:
        raise GenError("model/weights.json was edited: its weights no longer match the SHA-256 "
                       "recorded in the file. Restore it, retrain with ref/train.py --write, or "
                       "pass --allow-edited-model to use it anyway (the report then says so).")
    return {"weights": weights, "full": full, "scale": scale, "classes": model.get("classes"),
            "sha256": sha256_text(text), "weightsSha256": model.get("weightsSha256"),
            "edited": edited}


# --------------------------------------------------------------------------- SystemVerilog text

def sv_int(value):
    if not -(1 << 31) <= value < (1 << 31):
        raise GenError(f"{value} does not fit a 32-bit integer")
    return "(-2147483647 - 1)" if value == -(1 << 31) else str(value)


def sv_array(name, rows, comments=None):
    """``localparam int name [0:N-1] = '{...};`` with one row of values per line."""
    flat_count = sum(len(row) for row in rows)
    lines = [f"localparam int {name} [0:{flat_count - 1}] = '{{"]
    for index, row in enumerate(rows):
        last = index == len(rows) - 1
        if comments:
            lines.append(f"  // {comments[index]}")
        lines.append("  " + ", ".join(sv_int(value) for value in row) + ("" if last else ","))
    lines.append("};")
    return "\n".join(lines) + "\n"


def sv_vector(name, values, per_line=12):
    """A one-dimensional array, ``per_line`` values on each line."""
    return sv_array(name, [values[i:i + per_line] for i in range(0, len(values), per_line)])


def sv_scalar(name, value):
    return f"localparam int {name} = {sv_int(value)};\n"


def banner(title):
    return (f"// {title}\n"
            "// Generated by ref/gen_vectors.py with the reference model ref/qref.py.\n"
            "// DO NOT EDIT: change the SB_* parameters and run the script again; the bytes are\n"
            "// identical on every run. Not a certification beyond the listed vectors.\n")


def vectors_text(stage_sets, streams, stream_results, images_x, labels, names, mv_results):
    q, mv = stage_sets["qmac"], stage_sets["mv_accel"]
    out = [banner("vectors.svh: stimulus and expected results of the quantised inference lab")]
    out.append("// Parameters each section was generated for; the benches compare them with the\n"
               "// values they are compiled with and report a mismatch (stale vectors).\n")
    for key in ("data_bits", "acc_bits", "shift", "round_mode", "sat", "out_bits"):
        out.append(sv_scalar("SB_GEN_Q_" + {"round_mode": "ROUND"}.get(key, key.upper()),
                             getattr(q, key)))
    for name, field in qref.FIELD_OF.items():
        out.append(sv_scalar("SB_GEN_MV_" + name[3:], getattr(mv, field)))
    out.append("\n// ---- stage 2 (qmac): streams of (feature, weight) terms, "
               "one product per clock\n")
    lengths = [len(terms) for _, terms in streams]
    out.append(sv_scalar("SB_Q_STREAMS", len(streams)))
    out.append(sv_scalar("SB_Q_TERMS", sum(lengths)))
    out.append(sv_vector("SB_Q_LEN", lengths))
    comments = [f"stream {i}: {name} ({len(terms)} terms)"
                for i, (name, terms) in enumerate(streams)]
    out.append(sv_array("SB_Q_X", [[x for x, _ in terms] for _, terms in streams], comments))
    out.append(sv_array("SB_Q_W", [[w for _, w in terms] for _, terms in streams], comments))
    out.append("// expected accumulator and requantised output of every stream\n")
    out.append(sv_vector("SB_Q_ACC", [r[0] for r in stream_results]))
    out.append(sv_vector("SB_Q_OUT", [r[1] for r in stream_results]))
    out.append("\n// ---- stage 3 (mv_accel): input vectors; the first SB_NIMAGES are the 24 glyph "
               "images\n")
    out.append(sv_scalar("SB_NVEC", len(images_x)))
    out.append(sv_scalar("SB_NIMAGES", sum(1 for label in labels if label >= 0)))
    out.append("// class of each image, -1 for the directed edge-case vectors\n")
    out.append(sv_vector("SB_LABEL", labels))
    comments = [f"vector {i}: {name}" for i, name in enumerate(names)]
    out.append(sv_array("SB_X", images_x, comments))
    out.append("// expected accumulators (ROWS per vector), outputs (ROWS per vector) and class\n")
    out.append(sv_array("SB_EXP_ACC", [list(r.acc) for r in mv_results], comments))
    out.append(sv_array("SB_EXP_OUT", [list(r.out) for r in mv_results], comments))
    out.append(sv_vector("SB_EXP_CLASS", [r.argmax for r in mv_results]))
    return "".join(out)


def counts_text(q_ovf, q_sat, mv_ovf, mv_sat):
    return (banner("expected_counts.svh: event counts over one run of each bench") +
            "// ovf = accumulator overflow events (a group addition whose exact result did not\n"
            "// fit SB_ACC_BITS: wrapped or clamped); sat = requantised outputs that did not fit\n"
            "// SB_OUT_BITS (clamped when SB_SAT=1, wrapped when 0). Cumulative, like the RTL\n"
            "// counters.\n" +
            sv_scalar("SB_EXP_Q_OVF", q_ovf) + sv_scalar("SB_EXP_Q_SAT", q_sat) +
            sv_scalar("SB_EXP_MV_OVF", mv_ovf) + sv_scalar("SB_EXP_MV_SAT", mv_sat))


def weights_text(weights, p, model):
    """The ROM function, included inside the accelerator and the bench (module scope)."""
    rows, cols = len(weights), len(weights[0])
    lines = [banner("weights.svh: the weight ROM of mv_accel (SB_WEIGHT_MEM=0) and the bench"),
             f"// Model model/weights.json (sha256 {model['sha256']}),\n",
             f"// re-expressed with {p.data_bits} bits (8-bit weights shifted with half-up "
             "rounding and clamped when narrowing,\n// shifted left when widening). Index = "
             "row * COLS + column; row = class (bar, cross, ring, slash).\n",
             sv_scalar("SB_WGEN_DATA_BITS", p.data_bits),
             "if (SB_WGEN_DATA_BITS != DATA_BITS) begin : g_weights_match\n"
             "  $error(\"weights.svh was generated for SB_DATA_BITS=%0d but this build uses %0d: "
             "run ref/gen_vectors.py again\", SB_WGEN_DATA_BITS, DATA_BITS);\n"
             "end\n",
             "function automatic logic signed [`SB_DATA_BITS-1:0] sb_weight_rom("
             "input logic [`SB_WINDEX_BITS-1:0] index);\n  case (index)\n"]
    for row in range(rows):
        name = qref.CLASSES[row] if row < len(qref.CLASSES) else str(row)
        lines.append(f"    // row {row}: {name}\n")
        for start in range(0, cols, 6):
            items = [f"{row * cols + column}: sb_weight_rom = {sv_int(weights[row][column])};"
                     for column in range(start, min(start + 6, cols))]
            lines.append("    " + "  ".join(items) + "\n")
    lines.append("    default: sb_weight_rom = '0;\n  endcase\nendfunction\n")
    return "".join(lines)


# --------------------------------------------------------------------------- generation

def json_text(value):
    return json.dumps(value, indent=2) + "\n"


def generate(root, overrides, stage_hint=None, allow_edited=False):
    """``(files, summary)``: the bytes of every output and what the console should say."""
    stage, sets = resolve(root, overrides, stage_hint)
    q, mv = sets["qmac"], sets["mv_accel"]
    model = load_model(root, allow_edited)

    streams = qref.qmac_edge_streams(q)
    stream_results = [qref.qmac_run(terms, q) for _, terms in streams]
    q_ovf = sum(r[2] for r in stream_results)
    q_sat = sum(r[3] for r in stream_results)

    weights = qref.quantize_matrix(model["weights"], mv.data_bits)
    images, labels = qref.eval_set()
    images_x = [qref.quantize_vector(image, mv.data_bits) for image in images]
    names = [f"image {i} (class {label} {qref.CLASSES[label]})" for i, label in enumerate(labels)]
    edge = qref.mv_edge_vectors(weights, mv)
    all_labels = list(labels) + [-1] * len(edge)
    names += [name for name, _ in edge]
    images_x += [x for _, x in edge]
    mv_results = [qref.infer(x, weights, mv) for x in images_x]
    mv_ovf = sum(r.ovf for r in mv_results)
    mv_sat = sum(r.sat for r in mv_results)

    quantised = [r.argmax for r in mv_results[:len(images)]]
    floating = [qref.argmax(qref.float_scores(image, model["full"], model["scale"]))
                for image in images]
    files = {
        "vectors.svh": vectors_text(sets, streams, stream_results, images_x, all_labels, names,
                                    mv_results),
        "weights.svh": weights_text(weights, mv, model),
        "expected_counts.svh": counts_text(q_ovf, q_sat, mv_ovf, mv_sat),
    }
    hashes = {f"generated/{name}": sha256_text(text) for name, text in files.items()}
    hashes["model/weights.json"] = model["sha256"]

    active = sets[stage]
    cycles = (qref.predict_cycles(mv, len(images_x)) if stage != "qmac" else {
        "totalCycles": qref.qmac_cycles([len(terms) for _, terms in streams]),
        "formula": ("one clock per term, one idle clock after every stream and one extra idle "
                    "clock inside each stream whose index is 2 modulo 3 (and has two or more "
                    "terms): total = sum of the stream lengths + streams + gap streams")})
    report = {
        "schemaVersion": 1,
        "tool": "qref.py",
        "script": "ref/gen_vectors.py",
        "command": "python3 -I -B ref/gen_vectors.py [SB_NAME=VALUE ...]",
        "python": {"requires": "3.10 or newer", "verifiedWith": ["3.12", "3.13"],
                   "note": PYTHON_NOTE},
        "stage": stage,
        "params": {name: getattr(active, field) for name, field in qref.FIELD_OF.items()
                   if name in qref.STAGE_PARAMETERS[stage]},
        "stageParams": {"qmac": {name: getattr(q, qref.FIELD_OF[name])
                                 for name in qref.STAGE_PARAMETERS["qmac"]},
                        "mv_accel": mv.defines()},
        "model": {"path": "model/weights.json", "sha256": model["sha256"],
                  "classes": model["classes"], "weightsSha256": model["weightsSha256"],
                  "editedAfterTraining": model["edited"],
                  "note": "trained offline by ref/train.py; never retrained by this script"},
        "images": len(images),
        "vectors": len(streams) if stage == "qmac" else len(images_x),
        "vectorCounts": {"qmac": {"streams": len(streams),
                                  "terms": sum(len(terms) for _, terms in streams)},
                         "mv_accel": {"images": len(images), "edge": len(edge),
                                      "total": len(images_x)}},
        "qmacStreams": [name for name, _ in streams],
        "edgeVectors": [name for name, _ in edge],
        "accuracy": {
            "dataset": ("on this 24-image synthetic set: generated 6x6 glyph images, 4 classes x "
                        "6, never used for training; no claim is made for any other data"),
            "images": len(images),
            "float": {"correct": qref.correct_count(labels, floating), "total": len(images)},
            "quantised": {"correct": qref.correct_count(labels, quantised),
                          "total": len(images)},
        },
        "confusion": {"classes": list(qref.CLASSES),
                      "float": qref.confusion(labels, floating),
                      "quantised": qref.confusion(labels, quantised)},
        "expectedEvents": {"qmac": {"ovf": q_ovf, "sat": q_sat},
                           "mv_accel": {"ovf": mv_ovf, "sat": mv_sat}},
        "predicted": cycles,
        "files": hashes,
    }
    files["reference-report.json"] = json_text(report)
    summary = {"stage": stage, "params": report["params"], "report": report, "hashes": hashes}
    return files, summary


# --------------------------------------------------------------------------- command line

def build_parser():
    parser = argparse.ArgumentParser(
        prog="gen_vectors.py", add_help=True,
        description="Generate vectors, weight ROM, expected counts and the reference report "
                    "for the quantised inference lab (integers only, byte-reproducible).")
    parser.add_argument("assignments", nargs="*", metavar="SB_NAME=VALUE",
                        help="parameter overrides, for example SB_LANES=6 SB_DATA_BITS=4")
    parser.add_argument("--params", metavar="JSON", help="overrides as a JSON object")
    parser.add_argument("--stage", choices=("mac", "qmac", "mv_accel"),
                        help="active stage (default: from the project's design.top)")
    parser.add_argument("--project", metavar="DIR",
                        help="project folder holding model/, ai/ and the .sbproj "
                             "(default: the folder above ref/)")
    parser.add_argument("--out", metavar="DIR",
                        help="output folder (default: generated/ in the project)")
    parser.add_argument("--check", action="store_true",
                        help="compare with the files on disk instead of writing them")
    parser.add_argument("--allow-edited-model", action="store_true",
                        help="use a model/weights.json whose weights changed since training")
    return parser


def run(argv):
    args = build_parser().parse_args(argv)
    root = os.path.abspath(args.project) if args.project else DEFAULT_ROOT
    out = os.path.abspath(args.out) if args.out else os.path.join(root, "generated")
    try:
        overrides = parse_overrides(args.assignments, args.params)
        files, summary = generate(root, overrides, args.stage, args.allow_edited_model)
    except GenError as error:
        print(f"gen_vectors: {error}", file=sys.stderr)
        return 2
    if args.check:
        differing = 0
        for name in OUTPUT_NAMES:
            path = os.path.join(out, name)
            try:
                current = read_text(path)
            except OSError:
                print(f"generated/{name}: missing")
                differing += 1
                continue
            same = current == files[name]
            differing += 0 if same else 1
            state = "identical" if same else "DIFFERS from what the reference produces now"
            print(f"generated/{name}: {state}")
        return 1 if differing else 0
    os.makedirs(out, exist_ok=True)
    for name in OUTPUT_NAMES:
        data = files[name].encode("utf-8")
        with open(os.path.join(out, name), "wb") as handle:
            handle.write(data)
        digest = hashlib.sha256(data).hexdigest()
        print(f"wrote generated/{name} ({len(data)} bytes, sha256 {digest})")
    report = summary["report"]
    accuracy = report["accuracy"]
    print("reference qref.py (integers only), active stage " + summary["stage"] + ": " +
          " ".join(f"{name}={value}" for name, value in summary["params"].items()))
    print(f"vectors: {report['vectorCounts']['qmac']['streams']} stage-2 streams, "
          f"{report['vectorCounts']['mv_accel']['total']} stage-3 vectors "
          f"({report['vectorCounts']['mv_accel']['edge']} directed)")
    print("accuracy on this 24-image synthetic set: float baseline "
          f"{accuracy['float']['correct']}/{accuracy['float']['total']}, quantised reference "
          f"{accuracy['quantised']['correct']}/{accuracy['quantised']['total']}")
    print(f"expected events: stage 2 ovf {report['expectedEvents']['qmac']['ovf']} sat "
          f"{report['expectedEvents']['qmac']['sat']}; stage 3 ovf "
          f"{report['expectedEvents']['mv_accel']['ovf']} sat "
          f"{report['expectedEvents']['mv_accel']['sat']}")
    return 0


if __name__ == "__main__":
    sys.exit(run(sys.argv[1:]))
