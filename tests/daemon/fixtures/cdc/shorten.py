"""The netlists of Yosys in a short form, and back: only what the clock analyses read of them.

A line is a design with its kind, a port, a net or a cell. Nets are numbers; a repeated one has its
count behind a star: ``0*32``.
"""

import json
import re
import sys
from itertools import groupby
from pathlib import Path

READ = {"MEMID", "WIDTH", "ABITS", "RD_PORTS", "WR_PORTS", "RD_CLK_ENABLE", "WR_CLK_ENABLE",
        "CLK_ENABLE"}
AT_RESET = {"CLK_POLARITY", "ARST_POLARITY", "ARST_VALUE"}  # of a register with such a reset


def packed(bits):
    return " ".join(str(bit) + (f"*{count}" if count > 1 else "")
                    for bit, group in groupby(bits) for count in [len(list(group))])


def unpacked(text):
    return [int(bit) if bit.isdigit() and int(bit) > 1 else bit
            for word in text.split() for bit, _, count in [word.partition("*")]
            for _ in range(int(count or 1))]


def shorten(name, module):
    def line(kind, item, src, **more):
        return json.dumps([kind, item, src.split("|")[0], more], separators=(",", ":"))

    yield f"# {name}"
    for port, info in module["ports"].items():
        yield line(info["direction"], port, "", bits=packed(info["bits"]))
    for net, info in module["netnames"].items():
        if not info["hide_name"] and net not in module["ports"]:
            start = info["attributes"].get("init")
            yield line("net", net, "", bits=packed(info["bits"]),
                       **({"init": start} if start else {}))
    for memory, info in module.get("memories", {}).items():
        yield line("memory", memory, info["attributes"]["src"])
    for cell, info in module["cells"].items():
        if info["type"] == "$scopeinfo" or not info["connections"]:
            continue
        ways = info["port_directions"]
        yield line(info["type"], cell, info["attributes"].get("src", ""),
                   **{"in": {port: packed(bits) for port, bits in info["connections"].items()
                             if ways[port] == "input"},
                      "out": {port: packed(bits) for port, bits in info["connections"].items()
                              if ways[port] != "input"},
                      "set": {key: re.sub(r"^0+(?=.)", "", value)
                              if "ENABLE" not in key and key != "ARST_VALUE" else value
                              for key, value in info["parameters"].items() if key in READ
                              or key in AT_RESET and "ARST_VALUE" in info["parameters"]}})


def designs(text):
    """Each design by its name, as ``write_json`` gives its module."""
    found = {}
    for row in text.splitlines():
        if row.startswith("# "):
            module = found[row[2:]] = {"ports": {}, "netnames": {}, "memories": {}, "cells": {}}
            continue
        kind, name, src, more = json.loads(row)
        if kind in {"input", "output", "inout"}:
            module["ports"][name] = {"direction": kind, "bits": unpacked(more["bits"])}
        if "bits" in more:
            module["netnames"][name] = {"hide_name": 0, "bits": unpacked(more["bits"]),
                                        "attributes": {key: more[key] for key in ("init",)
                                                       if key in more}}
        elif kind == "memory":
            module["memories"][name] = {"attributes": {"src": src}}
        else:
            module["cells"][name] = {
                "type": kind, "attributes": {"src": src}, "parameters": more["set"],
                "port_directions": {port: way for way, short in (("input", "in"), ("output", "out"))
                                    for port in more[short]},
                "connections": {port: unpacked(bits)
                                for way in ("in", "out") for port, bits in more[way].items()}}
    return found


if __name__ == "__main__":
    for path in sorted(Path(sys.argv[1]).glob("*.json")):
        (body,) = (body for body in json.loads(path.read_text())["modules"].values()
                   if "blackbox" not in body["attributes"])
        print(*shorten(path.name.removesuffix(".json").replace(".", " "), body), sep="\n")
