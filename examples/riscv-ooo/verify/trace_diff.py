#!/usr/bin/env python3
# =============================================================================
# trace_diff.py -- compare an RTL OOO_TRACE against the ISS golden trace.
#
# EXACT match required (line by line, byte by byte), with ONE auditable
# exception: C lines whose pc is listed in a --skip-pcs file are ignored on
# both sides. randgen.py emits <prog>.pcs listing the PCs of mcycle/cycle CSR
# reads, whose values are implementation-defined (ISS mcycle advances once per
# instruction; RTL mcycle counts clock cycles). Nothing else is tolerated.
#
# Usage:
#   trace_diff.py rtl_trace.txt iss_trace.txt [--skip-pcs prog.S.pcs]
#
# Exit code 0 = identical (modulo skipped pcs), 1 = divergence found.
# On divergence: prints line number (in each file), expected vs actual, and
# 3 lines of surrounding context from both traces, then a summary.
# =============================================================================
import argparse
import sys


def load(path):
    with open(path) as f:
        return [l.rstrip("\n") for l in f]


def main(argv=None):
    ap = argparse.ArgumentParser(description="Exact RTL-vs-ISS trace diff")
    ap.add_argument("rtl", help="RTL trace (actual)")
    ap.add_argument("iss", help="ISS trace (expected/golden)")
    ap.add_argument("--skip-pcs", help="file of pcs (hex, one per line) whose "
                    "C lines are excluded from comparison (mcycle reads)")
    args = ap.parse_args(argv)

    skip = set()
    if args.skip_pcs:
        with open(args.skip_pcs) as f:
            skip = {int(l.strip(), 16) for l in f if l.strip()}

    def filtered(lines):
        out = []
        for n, l in enumerate(lines, 1):
            if skip and l.startswith("C "):
                try:
                    pc = int(l.split()[1], 16)
                except (IndexError, ValueError):
                    pc = -1
                if pc in skip:
                    continue
            out.append((n, l))
        return out

    a = filtered(load(args.iss))    # expected
    b = filtered(load(args.rtl))    # actual

    n_cmp = min(len(a), len(b))
    div = -1
    for i in range(n_cmp):
        if a[i][1] != b[i][1]:
            div = i
            break
    if div < 0 and len(a) != len(b):
        div = n_cmp  # one trace is a strict prefix of the other

    if div < 0:
        c = sum(1 for _, l in a if l.startswith("C"))
        s = sum(1 for _, l in a if l.startswith("S"))
        t = sum(1 for _, l in a if l.startswith("T"))
        print("MATCH: %d lines identical "
              "(%d instructions, %d stores, %d traps; %d pcs skipped)"
              % (len(a), c, s, t, len(skip)))
        return 0

    print("DIVERGENCE at compared line %d:" % (div + 1))
    if div < len(a):
        print("  expected (iss:%d): %s" % (a[div][0], a[div][1]))
    else:
        print("  expected: <end of ISS trace>")
    if div < len(b):
        print("  actual   (rtl:%d): %s" % (b[div][0], b[div][1]))
    else:
        print("  actual:   <end of RTL trace>")
    print("  context (expected | actual):")
    lo = max(0, div - 3)
    for i in range(lo, min(div + 4, max(len(a), len(b)))):
        ea = a[i][1] if i < len(a) else "<eof>"
        eb = b[i][1] if i < len(b) else "<eof>"
        mark = ">>" if i == div else "  "
        print(" %s %-40s | %s" % (mark, ea, eb))
    c = sum(1 for _, l in a[:div] if l.startswith("C"))
    s = sum(1 for _, l in a[:div] if l.startswith("S"))
    print("  compared ok before divergence: %d instructions, %d stores"
          % (c, s))
    return 1


if __name__ == "__main__":
    sys.exit(main())
