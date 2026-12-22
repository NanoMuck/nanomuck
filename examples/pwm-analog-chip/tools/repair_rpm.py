"""Native KLayout correction of the PCell's non-electrical RPM mask width.

The official SKY130 FEOL deck defines RPM as layer 86/20 and requires width
>=1.27um. This modifies only that marker, not resistor poly or terminals.
Run after compose_placement.py on routed.gds, then full DRC and LVS again.
"""

from pathlib import Path

import pya

root = Path(__file__).resolve().parents[1]
path = root / globals().get("input", "layout/combined/routed.gds")
layout = pya.Layout()
layout.read(str(path))
layer = layout.layer(86, 20)
print(
    [(c.name, c.shapes(layer).size()) for c in layout.each_cell() if not c.shapes(layer).is_empty()]
)
for name in ("pwm_filter_res", "pwm_bias_res"):
    cell = layout.cell(name)
    if cell is None:
        raise RuntimeError(f"Missing physical resistor: {name}")
    regions = pya.Region(cell.shapes(layer)).merged()
    if regions.count() != 1:
        raise RuntimeError(f"Unexpected RPM geometry in {name}: {regions.count()} regions")
    original = regions.bbox().to_dtype(layout.dbu)
    if not (0.74 <= original.width() <= 1.41):
        raise RuntimeError(f"Unexpected RPM width: {original.width()}")
    center = (original.left + original.right) / 2
    cell.shapes(layer).clear()
    cell.shapes(layer).insert(
        pya.DBox(center - 0.635, original.bottom, center + 0.635, original.top).to_itype(layout.dbu)
    )
layout.write(str(path))
