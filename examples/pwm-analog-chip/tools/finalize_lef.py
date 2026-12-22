"""Correct native LEF header from the verified GDS boundary; preserve all pins."""

import re
from pathlib import Path

import pya

root = Path(__file__).resolve().parents[1]
layout = pya.Layout()
layout.read(str(root / "layout/combined/routed.gds"))
top = layout.top_cell()
bounds = top.dbbox()
if str(bounds) != "(0,0;161,225.76)":
    raise RuntimeError(f"Unexpected complete GDS bounds: {bounds}")
path = root / "layout/combined/routed.lef"
text = path.read_text()
text = text.replace("layout/combined/routed", top.name)
text = re.sub(
    r"SIZE [\d.]+ BY [\d.]+ ;",
    f"SIZE {bounds.width():.3f} BY {bounds.height():.3f} ;",
    text,
    count=1,
)
path.write_text(text)
