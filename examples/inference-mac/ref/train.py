#!/usr/bin/env python3
"""Deterministic integer-only training of the glyph classifier (model/weights.json).

The committed model/weights.json is the product of this script and is NEVER retrained at run
time: by default the script only checks that training again reproduces the committed file byte
for byte (exit status 1 when it does not). ``--write`` replaces model/weights.json; that is a
deliberate act of whoever maintains the model, not a step of the lab workflow.

Algorithm: an averaged multi-class perceptron on integer pixels (no bias term, no floats):
for 12 epochs the 160 training images are visited in a seeded Fisher-Yates order; a wrongly
classified image adds its pixels to the true class and subtracts them from the guessed class;
the sum of the weight vectors after every step (proportional to their average) is the model.
The sums are scaled to signed 8 bits with integer arithmetic (round half up of
``W * 127 / max|W|``). The 24 evaluation images are a different generated set that training
never sees, and every accuracy figure in the file is "on this 24-image synthetic set".

usage: python3 -I -B ref/train.py [--check | --write]
"""

import hashlib
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import qref  # noqa: E402

ROOT = os.path.dirname(HERE)
MODEL_PATH = os.path.join(ROOT, "model", "weights.json")
SEED = 7
EPOCHS = 12
COMMAND = "python3 -I -B ref/train.py --write"


def train(images, labels, epochs, seed):
    """Summed weight vectors of the averaged perceptron (integers, one list per class)."""
    rng = qref.Mulberry32(seed)
    classes = len(qref.CLASSES)
    weights = [[0] * qref.PIXELS for _ in range(classes)]
    totals = [[0] * qref.PIXELS for _ in range(classes)]
    order = list(range(len(images)))
    for _ in range(epochs):
        rng.shuffle(order)
        for index in order:
            x, label = images[index], labels[index]
            scores = [sum(w * v for w, v in zip(row, x, strict=True)) for row in weights]
            guess = qref.argmax(scores)
            if guess != label:
                for column, value in enumerate(x):
                    weights[label][column] += value
                    weights[guess][column] -= value
            for row, total in zip(weights, totals, strict=True):
                for column in range(qref.PIXELS):
                    total[column] += row[column]
    return totals


def weights_digest(weights):
    """SHA-256 of the compact JSON of the weight matrix (what the file records about itself)."""
    return hashlib.sha256(json.dumps(weights, separators=(",", ":")).encode("utf-8")).hexdigest()


def accuracy(labels, predictions):
    return {"correct": qref.correct_count(labels, predictions), "total": len(labels)}


def build_model():
    """The model dictionary, including the evaluation on the 24 held-out images."""
    train_images, train_labels = qref.train_set()
    full = train(train_images, train_labels, EPOCHS, SEED)
    weights, scale = qref.scale_to_bits(full, qref.IMAGE_BITS)
    images, labels = qref.eval_set()
    float_guess = [qref.argmax(qref.float_scores(image, full, scale)) for image in images]
    exact_guess = [
        qref.argmax([sum(w * v for w, v in zip(row, image, strict=True)) for row in weights])
        for image in images]
    params = qref.params_for("mv_accel")
    hardware_guess = [qref.infer(image, weights, params).argmax for image in images]
    return {
        "schemaVersion": 1,
        "name": "Glyph classifier: 4 classes, 6x6 pixels, linear, no bias",
        "description": ("Original model for the quantised inference lab, trained by "
                        "ref/train.py on generated images; not a general character recogniser."),
        "classes": list(qref.CLASSES),
        "inputs": qref.PIXELS,
        "grid": [qref.GRID, qref.GRID],
        "layout": "weights[class][pixel] with pixel = 6 * row + column",
        "bias": "none: the class scores are pure dot products",
        "dataBits": qref.IMAGE_BITS,
        "weights": weights,
        "weightsSha256": weights_digest(weights),
        "weightsSha256Of": "the compact JSON of the weights array (separators , and :)",
        "fullPrecision": {
            "weights": full,
            "scale": scale,
            "note": ("the integer perceptron sums before scaling; the float baseline uses "
                     "weights / scale"),
        },
        "training": {
            "algorithm": "averaged multi-class perceptron, integer arithmetic only",
            "command": COMMAND,
            "seed": SEED,
            "epochs": EPOCHS,
            "trainImages": len(train_images),
            "trainDatasetSeed": qref.TRAIN_SEED,
            "shuffle": "Fisher-Yates with Mulberry32(seed), one shuffle per epoch",
            "scaling": "round half up of W * 127 / max|W|, integers only",
        },
        "evaluation": {
            "dataset": ("on this 24-image synthetic set: generated 6x6 glyph images, 4 classes x "
                        "6, never used for training; no claim is made for any other data"),
            "images": len(images),
            "evalDatasetSeed": qref.EVAL_SEED,
            "float": accuracy(labels, float_guess),
            "int8Exact": accuracy(labels, exact_guess),
            "defaultHardware": accuracy(labels, hardware_guess),
            "defaultHardwareParameters": params.defines(),
        },
    }


def render(model):
    """The file's text: indented JSON with every list of numbers on one line, LF, final newline."""
    text = json.dumps(model, indent=2)

    def collapse(match):
        return "[" + re.sub(r"\s+", " ", match.group(1)).strip() + "]"

    return re.sub(r"\[\s*(-?\d+(?:\s*,\s*-?\d+)*)\s*\]", collapse, text) + "\n"


def main(argv=None):
    args = list(sys.argv[1:] if argv is None else argv)
    if any(arg not in ("--check", "--write") for arg in args) or len(args) > 1:
        print(__doc__.strip().splitlines()[-1], file=sys.stderr)
        return 2
    text = render(build_model())
    if args == ["--write"]:
        os.makedirs(os.path.dirname(MODEL_PATH), exist_ok=True)
        with open(MODEL_PATH, "wb") as handle:
            handle.write(text.encode("utf-8"))
        print(f"wrote {os.path.relpath(MODEL_PATH, ROOT)} "
              f"(sha256 {hashlib.sha256(text.encode('utf-8')).hexdigest()})")
        return 0
    try:
        with open(MODEL_PATH, "rb") as handle:
            committed = handle.read().decode("utf-8").replace("\r\n", "\n")
    except OSError as error:
        print(f"cannot read {MODEL_PATH}: {error}", file=sys.stderr)
        return 1
    if committed != text:
        print("model/weights.json differs from what ref/train.py produces: the committed model "
              "was edited or the training code changed. Nothing was written; use --write only "
              "to retrain on purpose.", file=sys.stderr)
        return 1
    print("model/weights.json is exactly what ref/train.py produces "
          f"(seed {SEED}, {EPOCHS} epochs); nothing was retrained or written.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
