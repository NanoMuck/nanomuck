"""Build independent full-chip golden SPICE from RTL-derived powered gates.

Uses the exact target PDK's published standard-cell circuits, never the GDS
extracted digital netlist as its own golden reference. Rejects unsupported
Verilog rather than guessing connections.
"""

import re
from pathlib import Path

root = Path(__file__).resolve().parents[1]
library = (root / "reference/sky130_fd_sc_hd.spice").read_text()
joined = re.sub(r"\n\s*\+", " ", library)
ports = {
    name: pins.split() for name, pins in re.findall(r"(?im)^\.subckt\s+(\S+)\s+([^\n]+)", joined)
}
verilog = (root / "layout/digital/evidence/pwm4.pnl.v").read_text()
if re.search(r"\b(assign|always|initial|generate)\b", verilog):
    raise ValueError("This converter requires fully mapped named-pin gates only")
instances = re.findall(r"(sky130_fd_sc_hd__\w+)\s+(\S+)\s*\((.*?)\);", verilog, re.S)
if len(instances) != len(re.findall(r"\bsky130_fd_sc_hd__\w+\s+", verilog)):
    raise ValueError("An instance was not parsed")
core = ".subckt pwm4 VGND VPWR clk duty[0] duty[1] duty[2] duty[3] pwm_out rst_n\n"
for model, instance, connections in instances:
    bindings = dict(re.findall(r"\.(\w+)\(\s*(\\?[^()]+?)\s*\)", connections))
    if set(bindings) != set(ports[model]):
        raise ValueError(f"Pin mismatch for {instance}: {bindings} vs {ports[model]}")
    nets = [bindings[p].strip().lstrip("\\") for p in ports[model]]
    core += f"X{instance} {' '.join(nets)} {model}\n"
core += ".ends pwm4\n"
golden = (root / "reference/combined.spice").read_text()
golden, count = re.subn(r"(?ims)^\.subckt pwm4 .*?^\.ends[^\n]*", core, golden)
if count != 1:
    raise ValueError("Expected exactly one digital boundary to replace")
(root / "reference/fullchip-golden.spice").write_text(library + "\n" + golden)
print(f"Independent golden circuit: {len(instances)} powered RTL-derived cell instances")
