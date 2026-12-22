"""Generate the intended circuit independently of the extracted routed netlist.

The digital macro is a hierarchical LVS boundary. Its internal LVS must be
verified independently against RTL-derived gates, using matching GDS hashes.
This reference does not waive digital-core verification or target checks.
"""

import re
from pathlib import Path

root = Path(__file__).resolve().parents[1]
floorplan = (root / "submission/upstream/tt_analog_1x2.def").read_text()
pins = re.findall(r"^\s*- (\S+) \+ NET \S+ \+ DIRECTION", floorplan, re.M)
assert len(pins) == 51
text = (root / "reference/sky130_ota.spice").read_text()
text += "\n" + (root / "reference/pdk_passives.spice").read_text()
text += "\n* Hierarchical digital boundary, separately verified by LibreLane LVS.\n"
text += ".subckt pwm4 VGND VPWR clk duty[0] duty[1] duty[2] duty[3] pwm_out rst_n\n.ends\n"
text += ".subckt tt_um_siliconbench_pwm " + " ".join(pins + ["VGND", "VDPWR"]) + "\n"
text += "XCORE VGND VDPWR clk ui_in[0] ui_in[1] ui_in[2] ui_in[3] uo_out[0] rst_n pwm4\n"
text += "XAMP ua[1] ua[0] ua[0] VDPWR VGND IREF sky130_ota\n"
text += "XRF VGND uo_out[0] ua[1] pwm_filter_res\n"
text += "XRB VGND VDPWR IREF pwm_bias_res\n"
text += "XCF VGND ua[1] VGND ua[1] VGND ua[1] pwm_filter_cap\n"
for index, net in enumerate(
    ("clk", "rst_n", "ui_in[0]", "ui_in[1]", "ui_in[2]", "ui_in[3]", "ua[1]")
):
    # Independent 0.45 x 0.45 um PDK diode specification (PDK SPICE units).
    text += f"XANT{index} VGND {net} sky130_fd_pr__diode_pw2nd_05v5 perim=1.8e6 area=2.025e11\n"
for index, pin in enumerate(
    p for p in pins if p.startswith(("uo_out[", "uio_out[", "uio_oe[")) and p != "uo_out[0]"
):
    text += f"RTIE{index} {pin} VGND 0\n"
text += ".ends tt_um_siliconbench_pwm\n"
(root / "reference/combined.spice").write_text(text)
